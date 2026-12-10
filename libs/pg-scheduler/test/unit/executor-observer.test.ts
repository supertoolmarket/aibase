// 验证 JobExecutionObserver 异常隔离、持锁终局守卫与延后配置元数据保护
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { HandlerRegistry } from '../../src/handlers/registry.ts';
import { AbortRegistry } from '../../src/core/abort-registry.ts';
import { Executor, type JobExecutionObserver } from '../../src/core/executor.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { resolveConfig } from '../../src/config.ts';

const T0 = new Date('2026-01-01T00:00:00.000Z');

function setup(observer?: JobExecutionObserver) {
  const storage = new MemoryStorage();
  const registry = new HandlerRegistry();
  const clock = new ManualClock(T0);
  const cfg = resolveConfig({ heartbeatMs: 0, lockDurationMs: 300_000, backoffBaseSeconds: 10 });
  const executor = new Executor(registry, storage, new AbortRegistry(), clock, cfg, observer);
  return { storage, registry, clock, cfg, executor };
}

describe('JobExecutionObserver 异常隔离与持锁终局守卫', () => {
  it('P1-U01：onJobCompleted 观测器抛错时不影响作业完成落库，且不触发重试或转死信', async () => {
    let completedNotified = false;
    let errorRecorded = false;
    const observer: JobExecutionObserver = {
      observe: async (_job, execute) => { await execute(); },
      recordError: () => { errorRecorded = true; },
      onJobCompleted: async () => {
        completedNotified = true;
        throw new Error('observer completed boom');
      },
    };

    const { storage, registry, clock, cfg, executor } = setup(observer);
    registry.register({
      type: 'test-success',
      execute: async () => ({ stopRepeating: true }),
    });

    await storage.createJob({ handlerType: 'test-success', retries: 3 });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    // 执行作业，断言不会向外抛错
    await executor.execute(jobs[0]);

    assert.equal(completedNotified, true);
    assert.equal(errorRecorded, false, '观测器异常严禁被记录为作业失败');

    const counts = await storage.countByStatus();
    assert.equal(counts.ready, 0);
    assert.equal(counts.timer, 0);
    assert.equal(counts.deadletter, 0, '作业已成功完成，绝不应进死信');
  });

  it('P1-U02：onJobDeferred 观测器抛错时不影响延后终局，且不触发重试或转死信', async () => {
    let deferredNotified = false;
    let errorRecorded = false;
    const observer: JobExecutionObserver = {
      observe: async (_job, execute) => { await execute(); },
      recordError: () => { errorRecorded = true; },
      onJobDeferred: async () => {
        deferredNotified = true;
        throw new Error('observer deferred boom');
      },
    };

    const { storage, registry, clock, cfg, executor } = setup(observer);
    registry.register({
      type: 'test-defer',
      execute: async () => ({ outcome: 'DEFERRED', reason: 'waiting' }),
    });

    await storage.createJob({ handlerType: 'test-defer', retries: 3 });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    await executor.execute(jobs[0]);

    assert.equal(deferredNotified, true);
    assert.equal(errorRecorded, false, '延后观测器异常严禁被记录为作业失败');

    const counts = await storage.countByStatus();
    assert.equal(counts.ready, 1, '作业应保持 READY 挂起状态');
    assert.equal(counts.deadletter, 0, '延后作业绝不应进死信');
  });

  it('P2-U01：锁被接管（lockToken 失效）时，completeJob 拒绝发布虚假的 onJobCompleted', async () => {
    let completedNotified = false;
    const observer: JobExecutionObserver = {
      observe: async (_job, execute) => { await execute(); },
      recordError: () => {},
      onJobCompleted: async () => { completedNotified = true; },
    };

    const { storage, registry, clock, cfg, executor } = setup(observer);
    registry.register({
      type: 'test-lost-lock',
      execute: async () => {
        // 模拟执行期间锁超时被另一节点接管
        await storage.unacquire('node-1');
        await storage.acquireJobs({ limit: 10, lockOwner: 'node-2', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
        return { stopRepeating: true };
      },
    });

    await storage.createJob({ handlerType: 'test-lost-lock', retries: 3 });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    await executor.execute(jobs[0]);

    assert.equal(completedNotified, false, '锁已失效时严禁发布完成观测通知');
  });

  it('P2-U02：锁被接管（lockToken 失效）时，deferJob 拒绝发布虚假的 onJobDeferred', async () => {
    let deferredNotified = false;
    const observer: JobExecutionObserver = {
      observe: async (_job, execute) => { await execute(); },
      recordError: () => {},
      onJobDeferred: async () => { deferredNotified = true; },
    };

    const { storage, registry, clock, cfg, executor } = setup(observer);
    registry.register({
      type: 'test-defer-lost-lock',
      execute: async () => {
        await storage.unacquire('node-1');
        await storage.acquireJobs({ limit: 10, lockOwner: 'node-2', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
        return { outcome: 'DEFERRED', reason: 'waiting' };
      },
    });

    await storage.createJob({ handlerType: 'test-defer-lost-lock', retries: 3 });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    await executor.execute(jobs[0]);

    assert.equal(deferredNotified, false, '锁已失效时严禁发布延后观测通知');
  });

  it('P2-U03：延后作业更新配置时，严格保留内部调度保护标记 (__taskCode, __cronOrRepeat, __manual)', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    registry.register({
      type: 'test-preserve-meta',
      execute: async () => ({
        outcome: 'DEFERRED',
        reason: 'step-done',
        handlerCfg: { businessKey: 'biz-123', step: 2 }, // 业务没有回传内部下划线标记
      }),
    });

    await storage.createJob({
      handlerType: 'test-preserve-meta',
      handlerCfg: {
        __taskCode: 'sync-data',
        __cronOrRepeat: '*/5 * * * *',
        __manual: true,
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    await executor.execute(jobs[0]);

    // 读取延后落库后的作业，验证元数据标记与业务新配置共存
    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal(updatedCfg['__taskCode'], 'sync-data');
    assert.equal(updatedCfg['__cronOrRepeat'], '*/5 * * * *');
    assert.equal(updatedCfg['__manual'], true);
    assert.equal(updatedCfg['businessKey'], 'biz-123');
    assert.equal(updatedCfg['step'], 2);
  });

  it('P2-U04：锁被接管（lockToken 失效）时，handleFailure 拒绝向 Observer 写入虚假的 failed 状态', async () => {
    let errorNotified = false;
    const observer: JobExecutionObserver = {
      observe: async (_job, execute) => { await execute(); },
      recordError: () => { errorNotified = true; },
    };

    const { storage, registry, clock, cfg, executor } = setup(observer);
    registry.register({
      type: 'test-fail-lost-lock',
      execute: async () => {
        // 执行中锁被接管
        await storage.unacquire('node-1');
        await storage.acquireJobs({ limit: 10, lockOwner: 'node-2', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
        throw new Error('fail after lock lost');
      },
    });

    await storage.createJob({ handlerType: 'test-fail-lost-lock', retries: 3 });
    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    assert.equal(jobs.length, 1);

    await executor.execute(jobs[0]);

    assert.equal(errorNotified, false, '锁已失效的 Worker 抛错时严禁向 Observer 发布失败状态通知');
  });

  it('P2-U05：延后作业支持业务配置替换语义（省略旧业务字段时，旧字段确实被移除）', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    registry.register({
      type: 'test-replace-biz-cfg',
      execute: async () => ({
        outcome: 'DEFERRED',
        reason: 'step-advanced',
        handlerCfg: { step: 2 }, // 显式省略旧字段 cursor: 'old'
      }),
    });

    await storage.createJob({
      handlerType: 'test-replace-biz-cfg',
      handlerCfg: {
        __taskCode: 'export-task',
        __cronOrRepeat: '0 * * * *',
        cursor: 'old',
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal(updatedCfg['step'], 2);
    assert.equal('cursor' in updatedCfg, false, '旧业务字段 cursor 应当被成功移除（替换语义）');
    assert.equal(updatedCfg['__taskCode'], 'export-task', '调度元数据必须保留');
    assert.equal(updatedCfg['__cronOrRepeat'], '0 * * * *', '调度元数据必须保留');
  });

  it('P2-U06：原作业不存在的内部标记，严禁由业务返回配置非法引入（例如返回配置伪造 __manual 企图逃逸周期更新）', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    registry.register({
      type: 'test-tamper-prevention',
      execute: async () => ({
        outcome: 'DEFERRED',
        reason: 'step-done',
        handlerCfg: {
          step: 2,
          __manual: true, // 原作业不是 manual，返回配置试图伪造 __manual
          __cronOrRepeat: '*/1 * * * *', // 返回配置试图篡改调度频率
        },
      }),
    });

    await storage.createJob({
      handlerType: 'test-tamper-prevention',
      handlerCfg: {
        __taskCode: 'report-task',
        __cronOrRepeat: '0 0 * * *',
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal(updatedCfg['step'], 2);
    assert.equal('__manual' in updatedCfg, false, '原作业未持有的 __manual 严禁被业务返回配置非法引入');
    assert.equal(updatedCfg['__cronOrRepeat'], '0 0 * * *', '原频率标记严禁被业务返回配置篡改');
    assert.equal(updatedCfg['__taskCode'], 'report-task');
  });

  it('P2-U07：延后作业完整保留 __executionToken，并在恢复执行时通过令牌校验', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    registry.register({
      type: 'test-token-preserve',
      execute: async () => ({
        outcome: 'DEFERRED',
        reason: 'step-1-done',
        handlerCfg: { step: 2 }, // 业务返回新配置未回传 __executionToken
      }),
    });

    await storage.createJob({
      handlerType: 'test-token-preserve',
      handlerCfg: {
        __taskCode: 'token-task',
        __executionToken: 'token-secret-123',
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal(updatedCfg['step'], 2);
    assert.equal(updatedCfg['__executionToken'], 'token-secret-123', '合法执行令牌必须保留');

    // 验证后续使用正确的 expectedExecutionToken 能成功再次取锁
    const reacquired = await storage.acquireJobById(readyJobs[0].id, 'node-2', cfg.lockDurationMs, clock.now(), 'token-secret-123');
    assert.ok(reacquired, '延后后的作业应当能通过原执行令牌成功再次取锁');
  });

  it('P2-U08：处理器通过 ctx.handlerCfg 与 ctx.job 原地修改调度元数据时，延后落库严格按执行前快照恢复', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    let ctxJobFrozen = false;
    let ctxHandlerCfgFrozen = false;

    registry.register({
      type: 'test-inplace-mutation',
      execute: async (ctx) => {
        // 断言 ctx.job 与其 handlerCfg 均为冻结对象
        if (ctx.job) {
          ctxJobFrozen = Object.isFrozen(ctx.job);
          ctxHandlerCfgFrozen = Object.isFrozen(ctx.job.handlerCfg);
          try {
            (ctx.job.handlerCfg as any)['__manual'] = true;
            (ctx.job.handlerCfg as any)['__cronOrRepeat'] = '*/1 * * * *';
          } catch {
            // Object.freeze 在严格模式下抛出 TypeError
          }
        }
        // 处理器试图原地修改 ctx.handlerCfg 逃逸
        if (ctx.handlerCfg) {
          (ctx.handlerCfg as any)['__manual'] = true;
          (ctx.handlerCfg as any)['__cronOrRepeat'] = '*/1 * * * *';
        }
        return {
          outcome: 'DEFERRED',
          reason: 'mutated',
          handlerCfg: ctx.handlerCfg,
        };
      },
    });

    await storage.createJob({
      handlerType: 'test-inplace-mutation',
      handlerCfg: {
        __taskCode: 'inplace-task',
        __cronOrRepeat: '0 0 * * *',
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    assert.equal(ctxJobFrozen, true, 'ctx.job 必须为冻结的只读快照');
    assert.equal(ctxHandlerCfgFrozen, true, 'ctx.job.handlerCfg 必须为冻结的只读快照');

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal('__manual' in updatedCfg, false, '处理器原地修改伪造的 __manual 必须被彻底剥离');
    assert.equal(updatedCfg['__cronOrRepeat'], '0 0 * * *', '处理器原地修改的频率必须按快照强制恢复为原频率');
    assert.equal(updatedCfg['__taskCode'], 'inplace-task');
  });

  it('P2-U09：返回配置尝试显式伪造或清空 __executionToken (如 null 或 fake) 时，原令牌绝对防覆盖', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    registry.register({
      type: 'test-token-overwrite',
      execute: async () => ({
        outcome: 'DEFERRED',
        reason: 'step-done',
        // 尝试恶意伪造或清空执行令牌
        handlerCfg: { step: 2, __executionToken: 'fake-token-attempt' },
      }),
    });

    await storage.createJob({
      handlerType: 'test-token-overwrite',
      handlerCfg: {
        __taskCode: 'token-overwrite-task',
        __executionToken: 'original-secret-888',
        step: 1,
      },
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    const updatedCfg = readyJobs[0].handlerCfg as Record<string, unknown>;

    assert.equal(updatedCfg['step'], 2);
    assert.equal(updatedCfg['__executionToken'], 'original-secret-888', '伪造的 __executionToken 必须被剔除并强制恢复原始令牌');

    // 验证使用原令牌成功取锁，而使用 fake 令牌必然取锁失败
    const fakeAcquire = await storage.acquireJobById(readyJobs[0].id, 'node-3', cfg.lockDurationMs, clock.now(), 'fake-token-attempt');
    assert.equal(fakeAcquire, null, '使用被篡改的 fake 令牌必须取锁失败');

    const realAcquire = await storage.acquireJobById(readyJobs[0].id, 'node-3', cfg.lockDurationMs, clock.now(), 'original-secret-888');
    assert.ok(realAcquire, '使用原真实令牌必须成功再次取锁');
  });

  it('P2-U10：处理器试图通过 setTime() 修改 ctx.job.scheduledTime 与 dueTime，实际重排时间严格对齐原相位不受干扰', async () => {
    const { storage, registry, clock, cfg, executor } = setup();
    clock.advance(1700000000000 - clock.now().getTime()); // 设置固定基准时间
    const baseTime = clock.now();

    registry.register({
      type: 'test-date-mutation',
      execute: async (ctx) => {
        // 尝试通过可变 Date API 篡改时间基准
        if (ctx.job) {
          if (ctx.job.scheduledTime) ctx.job.scheduledTime.setTime(0);
          if (ctx.job.dueTime) ctx.job.dueTime.setTime(0);
        }
        return { outcome: 'COMPLETED' };
      },
    });

    await storage.createJob({
      handlerType: 'test-date-mutation',
      repeat: 'R/PT5M',
      dueTime: baseTime,
      scheduledTime: baseTime,
    });

    const jobs = await storage.acquireJobs({ limit: 10, lockOwner: 'node-1', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
    await executor.execute(jobs[0]);

    const readyJobs = await storage.listJobs();
    assert.equal(readyJobs.length, 1);
    // 预期下次时间严格对齐为 baseTime + 5 分钟 (300,000ms)，绝非受到 setTime(0) 污染
    const expectedNext = new Date(baseTime.getTime() + 300_000);
    assert.equal(readyJobs[0].dueTime?.getTime(), expectedNext.getTime(), '重排时间必须严格保持原始相位');
  });
});
