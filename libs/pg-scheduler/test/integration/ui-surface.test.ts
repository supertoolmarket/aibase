// 08 定时任务管理 UI 底层服务完备性验证：证明后端能提供 UI 交互规格所需的全部数据面。
// 覆盖：运行态三时间（elapsed/心跳/锁到期）、疑似僵死检测、需处理聚合、执行生命线、
//       timer 预览列表、死信错误摘要 —— 全部经 Scheduler.monitor() 门面。
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { Scheduler } from '../../src/scheduler.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';
const T0 = new Date('2026-06-01T00:00:00.000Z');

describe('08 UI 底层服务完备性', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('痛点1：运行态三时间 — running job 暴露 lockedAt/heartbeatAt/lockUntil/节点', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { nodeId: 'node-1' } });
    await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'node-1', lockDurationMs: 300_000, now: T0 });

    const running = await sched.monitor().runningJobs();
    assert.equal(running.length, 1);
    const r = running[0];
    assert.equal(r.lockOwner, 'node-1');
    assert.equal(r.lockedAt?.getTime(), T0.getTime());
    assert.equal(r.heartbeatAt?.getTime(), T0.getTime());
    assert.equal(r.lockUntil?.getTime(), T0.getTime() + 300_000);
  });

  it('痛点1：疑似僵死检测 — 心跳超阈值→命中；续期后→不再命中', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { nodeId: 'node-1' } });
    const { job } = await storage.createJob({ handlerType: 't' });
    const [locked] = await storage.acquireJobs({ limit: 1, lockOwner: 'node-1', lockDurationMs: 300_000, now: T0 });

    // 心跳 = T0；60s 阈值下，T0+61s 判定 → 疑似僵死
    const dead = await sched.monitor().suspectedDead(new Date(T0.getTime() + 61_000), 60_000);
    assert.equal(dead.length, 1);
    assert.equal(dead[0].id, job.id);
    // T0+30s 判定 → 未僵死
    const alive = await sched.monitor().suspectedDead(new Date(T0.getTime() + 30_000), 60_000);
    assert.equal(alive.length, 0);
    // 续心跳到 T0+61s → 再判定不命中
    await storage.heartbeatJob(job.id, new Date(T0.getTime() + 400_000), locked.lockToken!, new Date(T0.getTime() + 61_000));
    const afterHb = await sched.monitor().suspectedDead(new Date(T0.getTime() + 61_000), 60_000);
    assert.equal(afterHb.length, 0);
  });

  it('误区1：需要我处理聚合 — 死信/疑似僵死/重试中三类计数', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { nodeId: 'node-1' } });

    // 死信 1
    const { job: dl } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'node-1', lockDurationMs: 1000, now: T0 });
    await storage.moveToDeadletter(dl.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });
    // 疑似僵死 1（心跳 T0）
    await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'node-1', lockDurationMs: 300_000, now: T0 });
    // 重试中（scheduled）1
    await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 5000) });

    const summary = await sched.monitor().attentionSummary(new Date(T0.getTime() + 61_000), 60_000);
    assert.equal(summary.deadletter, 1);
    assert.equal(summary.suspectedDead, 1);
    assert.equal(summary.retrying, 1);
  });

  it('痛点2：执行生命线 — 一次执行的状态轨迹可聚合（READY→LOCKED→READY→终态）', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    const { job } = await storage.createJob({ handlerType: 't', retries: 2 });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    await storage.moveToTimer(job.id, new Date(T0.getTime() + 10_000), 1);
    await storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });

    const timeline = await sched.monitor().timeline(job.id);
    const trail = timeline.map((h) => `${h.fromStatus ?? '∅'}→${h.toStatus}`);
    assert.deepEqual(trail, ['∅→READY', 'READY→LOCKED', 'LOCKED→READY', 'READY→RETRY_EXHAUSTED']);
  });

  it('场景1：timer 预览列表 — 暴露 dueTime/repeat 供 UI cron 预览', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 5000), repeat: 'R3/PT1S' });

    const timers = await sched.monitor().timers();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].repeat, 'R3/PT1S');
    assert.equal(timers[0].dueTime.getTime(), T0.getTime() + 5000);
    assert.equal(timers[0].cancelRequested, false);
  });

  it('场景3/日志页：死信错误摘要可读', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    await storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', { errorMsg: 'ConnectionTimeout: 下游超时' });

    const dl = await sched.monitor().deadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].errorMsg, 'ConnectionTimeout: 下游超时');
    assert.equal(dl[0].terminalReason, 'RETRY_EXHAUSTED');
  });

  it('场景3：死信「标记已处理」→ discardDeadletter 删除不重入', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    await storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });

    assert.equal(await sched.discardDeadletter(job.id), true);
    assert.equal((await sched.monitor().deadletter()).length, 0);
    // 已删除 → 再次 discard 返回 false
    assert.equal(await sched.discardDeadletter(job.id), false);
  });

  it('日志页：失败重试中「立即重试」→ retryNow 把退避 timer 重排到当前时刻', async () => {
    const storage = new PgStorage(getPool());
    const clock = new (await import('../../src/core/clock.ts')).ManualClock(T0);
    const sched = new Scheduler({ storage, clock });
    // 模拟退避中的 timer（未到期）
    const { job: timer } = await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 60_000) });
    await sched.retryNow(timer.id);
    // 立即重试后 due_time 重排到当前时刻
    const back = await storage.getJob(timer.id);
    assert.equal(back?.dueTime?.getTime(), T0.getTime());
  });
});
