// R14 AbortSignal 协作式中断 + R15 取消 vs 失败分流
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { HandlerRegistry } from '../../src/handlers/registry.ts';
import { AbortRegistry } from '../../src/core/abort-registry.ts';
import { Executor } from '../../src/core/executor.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { JobAbortedError } from '../../src/core/errors.ts';
import { resolveConfig } from '../../src/config.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const storage = new MemoryStorage();
  const registry = new HandlerRegistry();
  const clock = new ManualClock();
  const cfg = resolveConfig({ heartbeatMs: 0, lockDurationMs: 300_000 });
  const abortRegistry = new AbortRegistry();
  const executor = new Executor(registry, storage, abortRegistry, clock, cfg);
  return { storage, registry, clock, cfg, abortRegistry, executor };
}

async function acquireOne(storage: MemoryStorage, cfg: ReturnType<typeof resolveConfig>, clock: ManualClock) {
  const jobs = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: cfg.lockDurationMs, now: clock.now() });
  return jobs[0];
}

describe('R14 AbortSignal', () => {
  it('R14-U01：handler 检查点 throwIfAborted，abort 命中→AbortError→CANCELLED', async () => {
    const { storage, registry, cfg, clock, abortRegistry, executor } = setup();
    const started = deferred();
    registry.register({
      type: 'loop',
      async execute(ctx) {
        started.resolve();
        for (;;) {
          ctx.signal.throwIfAborted();
          await sleep(5);
        }
      },
    });
    const { job } = await storage.createJob({ handlerType: 'loop', retries: 3 });
    const acquired = await acquireOne(storage, cfg, clock);
    const p = executor.execute(acquired);
    await started.promise;
    const hit = abortRegistry.abort(job.id, 'stop');
    assert.equal(hit, true);
    await p;
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'CANCELLED');
    assert.equal(dl[0].cancelReason, 'stop');
    assert.equal((await storage.countByStatus()).timer, 0);
  });

  it('R14-U02：abort 未在本机跑的 job → registry.abort 返回 false（无害）', () => {
    const { abortRegistry } = setup();
    assert.equal(abortRegistry.abort('not-running', 'x'), false);
  });

  it('R14-U03：handler 从不查 signal 但已被 abort → 执行器兜底按取消处理', async () => {
    const { storage, registry, cfg, clock, abortRegistry, executor } = setup();
    const started = deferred();
    registry.register({
      type: 'ignore',
      async execute() {
        started.resolve();
        await sleep(30);
      },
    });
    const { job } = await storage.createJob({ handlerType: 'ignore', retries: 3 });
    const acquired = await acquireOne(storage, cfg, clock);
    const p = executor.execute(acquired);
    await started.promise;
    abortRegistry.abort(job.id, 'stop');
    await p;
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'CANCELLED');
  });
});

describe('R15 取消 vs 失败分流', () => {
  it('R15-U01：抛 AbortError → CANCELLED 终态、不重试', async () => {
    const { storage, registry, cfg, clock, executor } = setup();
    registry.register({ type: 'abrt', async execute() { throw new JobAbortedError('manual'); } });
    await storage.createJob({ handlerType: 'abrt', retries: 3 });
    const acquired = await acquireOne(storage, cfg, clock);
    await executor.execute(acquired);
    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 0, '取消不进退避重试');
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'CANCELLED');
  });

  it('R15-U02：抛普通异常 → 走退避重试（对比 R6）', async () => {
    const { storage, registry, cfg, clock, executor } = setup();
    registry.register({ type: 'err', async execute() { throw new Error('boom'); } });
    await storage.createJob({ handlerType: 'err', retries: 3 });
    const acquired = await acquireOne(storage, cfg, clock);
    await executor.execute(acquired);
    const counts = await storage.countByStatus();
    assert.equal(counts.timer, 1, '普通异常进退避重试');
    assert.equal(counts.deadletter, 0);
  });
});
