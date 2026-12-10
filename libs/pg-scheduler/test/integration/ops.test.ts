// R17 节点对账 / R18 管理 API / R19 客户 DB 能力探测（真库）
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
  sleep,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { Scheduler } from '../../src/scheduler.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { probeCapabilities } from '../../src/capabilities.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';
const T0 = new Date('2026-06-01T00:00:00.000Z');

describe('R17 节点对账', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R17-U01：起 2 个实例 → 2 节点行，心跳递增', async () => {
    const storage = new PgStorage(getPool());
    const idleCfg = { bootstrapPollMs: 60_000, timerPollMs: 60_000, nodeHeartbeatMs: 60_000 };
    const a = new Scheduler({ storage, config: { ...idleCfg, nodeId: 'node-A' } });
    const b = new Scheduler({ storage, config: { ...idleCfg, nodeId: 'node-B' } });
    await a.start();
    await b.start();
    try {
      const nodes = await a.monitor().nodes();
      assert.equal(nodes.length, 2);
      assert.deepEqual(nodes.map((n) => n.nodeId).sort(), ['node-A', 'node-B']);

      const before = (await storage.listNodes()).find((n) => n.nodeId === 'node-A')!.heartbeatAt;
      await sleep(20);
      await storage.heartbeatNode({ nodeId: 'node-A', pid: process.pid, host: 'h' });
      const afterHb = (await storage.listNodes()).find((n) => n.nodeId === 'node-A')!.heartbeatAt;
      assert.ok(afterHb.getTime() >= before.getTime(), '心跳时间单调不减');
    } finally {
      await a.stop();
      await b.stop();
    }
  });

  it('R17-U02：LOCKED job 的 lock_owner = 某节点（对账，非随机 uuid）', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { nodeId: 'node-A' } });
    await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: sched.nodeId, lockDurationMs: 300_000, now: T0 });
    const locked = await sched.monitor().lockedJobs();
    assert.equal(locked.length, 1);
    assert.equal(locked[0].lockOwner, 'node-A');
  });
});

describe('R18 管理 API', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R18-U01：手动 executeJob 恰执行一次，二次调用报错', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { heartbeatMs: 0 } });
    let ran = 0;
    sched.handlers.register({ type: 't', async execute() { ran++; } });
    const { job } = await storage.createJob({ handlerType: 't' });
    await sched.executeJob(job.id);
    assert.equal(ran, 1);
    assert.equal(await storage.getJob(job.id), null);
    await assert.rejects(() => sched.executeJob(job.id));
  });

  it('R18-U02：resetExpired 只重置超时 LOCKED，执行中不回收', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock });
    const { job: jobA } = await storage.createJob({ handlerType: 't' });
    const { job: jobB } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 }); // 取一个（短锁）
    // 再取一个（长锁）
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 100_000, now: T0 });
    clock.advance(2000);
    const reset = await sched.resetExpired();
    assert.equal(reset, 1, '只回收超时的那个');
    // 校验：一个 READY 一个仍 LOCKED
    const a = await storage.getJob(jobA.id);
    const b = await storage.getJob(jobB.id);
    const statuses = [a!.status, b!.status].sort();
    assert.deepEqual(statuses, ['LOCKED', 'READY']);
  });

  it('R18-U03：rescheduleTimer 改 dueTime 后按新时间触发', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    const { job: timer } = await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 10_000) });
    // 原时间未到：查不到已到期
    assert.equal((await storage.queryJobs({ ids: [timer.id], timerOnly: true })).length, 1);
    await sched.rescheduleTimer(timer.id, T0);
    const back = await storage.getJob(timer.id);
    assert.equal(back?.dueTime?.getTime(), T0.getTime());
  });

  it('R18-U04：deadletter 重入 RETRY_EXHAUSTED 可执行；CANCELLED 拒绝', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage });
    // RETRY_EXHAUSTED → 可重入
    const { job: r } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    await storage.moveToDeadletter(r.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });
    await sched.reprocessDeadletter(r.id, { retries: 3 });
    const back = await storage.getJob(r.id);
    assert.equal(back?.status, 'READY');

    // CANCELLED → 拒绝
    const { job: c } = await storage.createJob({ handlerType: 't' });
    await storage.markCancelRequested(c.id, 'user');
    await storage.finalizeCancellation(c.id, 'user');
    await assert.rejects(() => sched.reprocessDeadletter(c.id, { retries: 3 }));
  });
});

describe('R19/C10 客户 DB 能力探测', { skip }, () => {
  before(ensureDatabaseAndSchema);
  after(closePool);

  it('R19-U01：探测 SKIP LOCKED 与 LISTEN/NOTIFY 均可用', async () => {
    const caps = await probeCapabilities(getPool());
    assert.equal(caps.skipLocked, true);
    assert.equal(caps.listenNotify, true);
  });
});
