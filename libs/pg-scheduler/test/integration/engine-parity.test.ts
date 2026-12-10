// 07 引擎接入可行性验证：证明 pg-scheduler 能满足 bpmn 引擎 job 子系统的关键语义。
// 覆盖：事务性入队（原子）、独占串行（per-processInstance）、优先级取件、
//       unacquire/simulate-crash 管理对齐、注入时钟驱动 timer（ClockService offset 对齐）。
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
import { ManualClock } from '../../src/core/clock.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';
const T0 = new Date('2026-06-01T00:00:00.000Z');

describe('07 引擎接入可行性', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('P1：事务性入队 — 入队与宿主写在同一事务，回滚则一起消失（原子）', async () => {
    const storage = new PgStorage(getPool());
    const client = await getPool().connect();
    let jobId = '';
    try {
      await client.query('CREATE TEMP TABLE _parity_sib(x int)');
      await client.query('BEGIN');
      await client.query('INSERT INTO _parity_sib VALUES (1)');
      const { job } = await storage.enqueueInTx(client, { handlerType: 't' });
      jobId = job.id;
      await client.query('ROLLBACK'); // 宿主事务回滚
    } finally {
      client.release();
    }
    const { rows } = await getPool().query('SELECT count(*)::int AS n FROM pgsch_job WHERE id=$1', [jobId]);
    assert.equal(rows[0].n, 0, '回滚后 job 不应残留');
  });

  it('P1b：事务性入队 — 提交则 job 落库（与宿主写同生共死）', async () => {
    const storage = new PgStorage(getPool());
    const client = await getPool().connect();
    let jobId = '';
    try {
      await client.query('BEGIN');
      const { job } = await storage.enqueueInTx(client, { handlerType: 't' });
      jobId = job.id;
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const got = await storage.getJob(jobId);
    assert.equal(got?.status, 'READY');
  });

  it('P2：独占串行 — 同一宿主串行键同时只 1 个独占 job 被取；不同键并行', async () => {
    const storage = new PgStorage(getPool());
    // 键 A 三个独占 job（exclusiveKey 由宿主自定，如流程实例 id），键 B 一个
    await storage.createJob({ handlerType: 't', exclusiveKey: 'pi-A' });
    await storage.createJob({ handlerType: 't', exclusiveKey: 'pi-A' });
    await storage.createJob({ handlerType: 't', exclusiveKey: 'pi-A' });
    await storage.createJob({ handlerType: 't', exclusiveKey: 'pi-B' });

    const first = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    // A 只 1 个 + B 1 个 = 2
    assert.equal(first.length, 2);
    const keys = first.map((j) => j.exclusiveKey).sort();
    assert.deepEqual(keys, ['pi-A', 'pi-B']);

    // A 的锁未释放前，A 的其它独占 job 取不到
    const second = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    assert.equal(second.length, 0);

    // 完成 A 的第一个 → A 下一个可取
    const aJob = first.find((j) => j.exclusiveKey === 'pi-A')!;
    await storage.completeJob(aJob.id);
    const third = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    assert.equal(third.length, 1);
    assert.equal(third[0].exclusiveKey, 'pi-A');
  });

  it('P2b：非独占 job 不受串行限制，可并行取', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    await storage.createJob({ handlerType: 't' });
    await storage.createJob({ handlerType: 't' });
    const got = await storage.acquireJobs({ limit: 10, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    assert.equal(got.length, 3);
  });

  it('P3：优先级取件 — boundary(0) > ESP(1) > 其它(2)', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 'other', priority: 2, handlerCfg: { tag: 'o1' } });
    await storage.createJob({ handlerType: 'boundary', priority: 0, handlerCfg: { tag: 'b' } });
    await storage.createJob({ handlerType: 'other', priority: 2, handlerCfg: { tag: 'o2' } });
    await storage.createJob({ handlerType: 'esp', priority: 1, handlerCfg: { tag: 'e' } });

    const got = await storage.acquireJobs({ limit: 4, lockOwner: 'n', lockDurationMs: 300_000, now: T0 });
    assert.deepEqual(got.map((j) => j.priority), [0, 1, 2, 2]);
    assert.equal(got[0].handlerCfg.tag, 'b');
    assert.equal(got[1].handlerCfg.tag, 'e');
  });

  it('P5：unacquire — 优雅停机释放本节点持有的全部锁', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 10, lockOwner: 'nodeX', lockDurationMs: 300_000, now: T0 });
    const released = await storage.unacquire('nodeX');
    assert.equal(released, 2);
    const back = await storage.acquireJobs({ limit: 10, lockOwner: 'nodeY', lockDurationMs: 300_000, now: T0 });
    assert.equal(back.length, 2);
  });

  it('P6：simulate-crash + resetExpired — 崩溃残留锁可被回收', async () => {
    const storage = new PgStorage(getPool());
    const { job } = await storage.createJob({ handlerType: 't' });
    await storage.acquireJobs({ limit: 10, lockOwner: 'crashed', lockDurationMs: 300_000, now: T0 });
    await storage.simulateCrash(job.id, T0);
    const released = await storage.resetExpired(T0);
    assert.equal(released, 1);
    const back = await storage.getJob(job.id);
    assert.equal(back?.status, 'READY');
  });

  it('P7：注入时钟驱动 timer — 对齐引擎 ClockService.setOffset（时间前进才到期）', async () => {
    const storage = new PgStorage(getPool());
    const clock = new ManualClock(T0);
    const sched = new Scheduler({ storage, clock, config: { heartbeatMs: 0 } });
    let fires = 0;
    sched.handlers.register({ type: 't', async execute() { fires++; } });
    await storage.createJob({ handlerType: 't', dueTime: new Date(T0.getTime() + 10_000) });
    // 未快进 → 不到期
    await sched.acquireAndExecute();
    assert.equal(fires, 0);
    // 快进时钟（= 引擎 setOffset）→ 到期取件执行
    clock.advance(10_000);
    await sched.acquireAndExecute();
    assert.equal(fires, 1);
  });
});
