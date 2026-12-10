// R11 配置落 DB / R12 防锁超时双执行 / R13 取消堵复活（真库）
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
  newPool,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { CancelledJobReprocessError } from '../../src/core/errors.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';
const T0 = new Date('2026-06-01T00:00:00.000Z');

describe('R11 配置落 DB', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R11-U01：enabled_job_categories 改 DB → 各实例取件一致过滤', async () => {
    const storA = new PgStorage(getPool());
    const poolB = newPool();
    const storB = new PgStorage(poolB);
    try {
      await storA.setEnabledCategories(['allowed']);
      const jobA = await storA.createJob({ handlerType: 't', category: 'allowed' });
      await storA.createJob({ handlerType: 't', category: 'blocked' });

      const now = new Date();
      const catsA = await storA.getEnabledCategories();
      const gotA = await storA.acquireJobs({ limit: 10, lockOwner: 'A', lockDurationMs: 300_000, now, onlyCategories: catsA });
      assert.deepEqual(gotA.map((j) => j.id), [jobA.job.id]);

      // 第二实例读同一 DB 配置 → 同样只认 allowed（blocked 永不被取）
      const catsB = await storB.getEnabledCategories();
      assert.deepEqual(catsB, ['allowed']);
      const gotB = await storB.acquireJobs({ limit: 10, lockOwner: 'B', lockDurationMs: 300_000, now, onlyCategories: catsB });
      assert.equal(gotB.length, 0);

      // blocked 作业始终 READY，从未被任何实例取到
      const counts = await storB.countByStatus();
      assert.equal(counts.ready, 1);
    } finally {
      await poolB.end();
    }
  });
});

describe('R12 防锁超时双执行', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R12-U01：心跳续期 → resetExpired 不回收，无重跑', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    const [job] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    // 心跳续租到 T0+5s
    const alive = await storage.heartbeatJob(job.id, new Date(T0.getTime() + 5000), job.lockToken!);
    assert.equal(alive, true);
    // 在 T0+3s 判定：lock_until=T0+5s 未过期 → 不回收
    const released = await storage.resetExpired(new Date(T0.getTime() + 3000));
    assert.equal(released, 0);
    const still = await storage.getJob(job.id);
    assert.equal(still?.status, 'LOCKED');
  });

  it('R12-U02：无心跳超时 → 恰好恢复一次可执行', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    const [job] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    const released = await storage.resetExpired(new Date(T0.getTime() + 2000));
    assert.equal(released, 1);
    const back = await storage.getJob(job.id);
    assert.equal(back?.status, 'READY');
    const again = await storage.acquireJobs({ limit: 1, lockOwner: 'n2', lockDurationMs: 1000, now: new Date(T0.getTime() + 2000) });
    assert.equal(again.length, 1);
  });

  it('R12-U03：执行成功删除后 resetExpired 不复活（终态守卫）', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    const [job] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    await storage.completeJob(job.id);
    const released = await storage.resetExpired(new Date(T0.getTime() + 9999));
    assert.equal(released, 0);
    assert.equal(await storage.getJob(job.id), null);
  });

  it('R12-U04：锁归属不符 → 心跳返回 false 且不续租（幽灵心跳防护）', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    const [job] = await storage.acquireJobs({ limit: 1, lockOwner: 'A', lockDurationMs: 1000, now: T0 });
    // 锁超时被 reset，B 重新取到同一 job
    await storage.resetExpired(new Date(T0.getTime() + 2000));
    const [taken] = await storage.acquireJobs({ limit: 1, lockOwner: 'B', lockDurationMs: 1000, now: new Date(T0.getTime() + 2000) });
    assert.equal(taken.id, job.id);
    // A 的幽灵心跳：lock_token 已变（B 重新取锁）→ 返回 false，且不篡改 B 的锁
    const alive = await storage.heartbeatJob(job.id, new Date(T0.getTime() + 99_999), job.lockToken!);
    assert.equal(alive, false);
    const after = await storage.getJob(job.id);
    assert.equal(after?.lockOwner, 'B');
    assert.equal(after?.lockUntil?.getTime(), T0.getTime() + 3000);
  });
});

describe('R13 取消堵复活', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R13-U01：取消 READY job → 取件跳过 + 移 CANCELLED 终态', async () => {
    const storage = new PgStorage(getPool());
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.markCancelRequested(job.id, 'user');
    const got = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    assert.equal(got.length, 0, '取消后取件跳过');
    const outcome = await storage.finalizeCancellation(job.id, 'user');
    assert.equal(outcome, 'READY');
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'CANCELLED');
    assert.equal(dl[0].cancelReason, 'user');
  });

  it('R13-U02：取消退避中的 timer（scheduled READY）→ 直接移 CANCELLED 终态', async () => {
    const storage = new PgStorage(getPool());
    const { job: timer } = await storage.createJob({ handlerType: 't', dueTime: T0 });
    await storage.markCancelRequested(timer.id, 'user');
    const outcome = await storage.finalizeCancellation(timer.id, 'user');
    assert.equal(outcome, 'READY', 'scheduled READY 取消 → 终态');
    const counts = await storage.countByStatus();
    assert.equal(counts.ready, 0);
    assert.equal(counts.timer, 0);
    const dl = await storage.listDeadletter();
    assert.equal(dl.length, 1);
    assert.equal(dl[0].terminalReason, 'CANCELLED');
  });

  it('R13-U03：取消执行中 job → resetExpired 跳过 cancel_requested（不复活）', async () => {
    const storage = new PgStorage(getPool());
    const { job } = await storage.createJob({ handlerType: 't' });
    const [locked] = await storage.acquireJobs({ limit: 1, lockOwner: 'n', lockDurationMs: 1000, now: T0 });
    assert.equal(locked.id, job.id);
    await storage.markCancelRequested(job.id, 'user');
    const released = await storage.resetExpired(new Date(T0.getTime() + 5000));
    assert.equal(released, 0, '取消的锁不被 reset 复活');
    const still = await storage.getJob(job.id);
    assert.equal(still?.status, 'LOCKED');
  });

  it('R13-U04：对 CANCELLED 终态调重入 → 拒绝（永不复发）', async () => {
    const storage = new PgStorage(getPool());
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.markCancelRequested(job.id, 'user');
    await storage.finalizeCancellation(job.id, 'user');
    await assert.rejects(
      () => storage.reprocessDeadletter(job.id, { retries: 3 }),
      (e: unknown) => e instanceof CancelledJobReprocessError,
    );
  });
});
