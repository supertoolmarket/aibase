// R5 通知驱动 + 低频兜底轮询 + 回滚不白醒 + 断线重连补偿 + idle 不空转
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
  connectionConfig,
  deferred,
  withTimeout,
  sleep,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { Scheduler } from '../../src/scheduler.ts';
import type { AcquireOptions } from '../../src/storage/storage.ts';
import type { Job } from '../../src/types.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

const IDLE_CONFIG = { bootstrapPollMs: 60_000, timerPollMs: 60_000, nodeHeartbeatMs: 60_000 };

async function insertReadyRaw(handlerType = 't'): Promise<string> {
  const id = randomUUID();
  await getPool().query(
    `INSERT INTO pgsch_job (id,status,handler_type,handler_cfg,retries) VALUES ($1,'READY',$2,'{}'::jsonb,3)`,
    [id, handlerType],
  );
  return id;
}

describe('R5 通知驱动 + 兜底', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R5-U01：入队即 notify → 毫秒级取件执行（不等 30s 兜底）', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({
      storage,
      config: IDLE_CONFIG,
      signalSource: { ...connectionConfig(), application_name: 'pgsch-r5-1' },
    });
    const done = deferred();
    sched.handlers.register({ type: 't', async execute() { done.resolve(); } });
    await sched.start();
    try {
      await sched.enqueue({ handlerType: 't' });
      await withTimeout(done.promise, 3000, 'fast exec');
    } finally {
      await sched.stop();
    }
  });

  it('R5-U02：notify 丢失（直插库不通知）→ 低频兜底轮询内必被执行', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { ...IDLE_CONFIG, bootstrapPollMs: 500 } });
    const done = deferred();
    sched.handlers.register({ type: 't', async execute() { done.resolve(); } });
    await sched.start();
    try {
      await insertReadyRaw('t'); // 绕过 enqueue：无 notify、无本机 trigger
      await withTimeout(done.promise, 4000, 'bootstrap exec');
    } finally {
      await sched.stop();
    }
  });

  it('R5-U03：事务回滚 → 监听不白醒（无 job 可取、无副作用）', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({
      storage,
      config: IDLE_CONFIG,
      signalSource: { ...connectionConfig(), application_name: 'pgsch-r5-3' },
    });
    let ran = 0;
    sched.handlers.register({ type: 't', async execute() { ran++; } });
    await sched.start();
    try {
      const c = await getPool().connect();
      try {
        await c.query('BEGIN');
        await c.query(
          `INSERT INTO pgsch_job (id,status,handler_type,handler_cfg,retries) VALUES ($1,'READY','t','{}'::jsonb,3)`,
          [randomUUID()],
        );
        await c.query('SELECT pg_notify($1,$2)', ['pgsch_job', '']);
        await c.query('ROLLBACK');
      } finally {
        c.release();
      }
      await sleep(600);
      assert.equal(ran, 0);
      assert.equal((await storage.countByStatus()).ready, 0);
    } finally {
      await sched.stop();
    }
  });

  it('R5-U04：监听断线重连 → 重连后立即排空补偿漏掉的 job', async () => {
    const app = 'pgsch-r5-recon';
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({
      storage,
      config: IDLE_CONFIG, // 兜底/timer 关，只有重连能触发
      signalSource: { ...connectionConfig(), application_name: app },
    });
    const done = deferred();
    sched.handlers.register({ type: 't', async execute() { done.resolve(); } });
    await sched.start();
    try {
      await sleep(300); // 确保 LISTEN 建立、初始排空已完成
      await insertReadyRaw('t'); // down 期间积压（无 notify、无 trigger）
      // 杀掉监听连接 → 触发自愈重连 → 重连成功 emit('') → 排空
      await getPool().query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name=$1`, [app]);
      await withTimeout(done.promise, 6000, 'reconnect drain');
    } finally {
      await sched.stop();
    }
  });

  it('R5-U05：idle 持续 1s，取件查询次数仅兜底级别（不高频空转）', async () => {
    let acquireCalls = 0;
    class CountingStorage extends PgStorage {
      override async acquireJobs(opts: AcquireOptions): Promise<Job[]> {
        acquireCalls++;
        return super.acquireJobs(opts);
      }
    }
    const storage = new CountingStorage(getPool());
    const sched = new Scheduler({ storage, config: { ...IDLE_CONFIG, bootstrapPollMs: 300 } });
    await sched.start();
    try {
      await sleep(1000);
    } finally {
      await sched.stop();
    }
    // 初始 1 次 + ~3 次兜底；断言远低于高频空转
    assert.ok(acquireCalls >= 1, `expected >=1 acquire, got ${acquireCalls}`);
    assert.ok(acquireCalls <= 8, `idle 空转过多：${acquireCalls}`);
  });
});
