// R4/R10 原子取件：FOR UPDATE SKIP LOCKED 并发不重复（真库）
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  cleanDatabase,
  closePool,
  newPool,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

async function seedReady(storage: PgStorage, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await storage.createJob({ handlerType: 't', handlerCfg: { i } });
  }
}

describe('R4/R10 原子取件', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R4-U01：两实例并发多轮 acquire(10)，每 job 恰取一次、并集 = 20', async () => {
    const storA = new PgStorage(getPool());
    const poolB = newPool();
    const storB = new PgStorage(poolB);
    try {
      await seedReady(storA, 20);
      const collected = new Set<string>();
      const dupes: string[] = [];
      const now = new Date();
      const round = async (s: PgStorage): Promise<number> => {
        const jobs = await s.acquireJobs({ limit: 10, lockOwner: 'x', lockDurationMs: 300_000, now });
        for (const j of jobs) {
          if (collected.has(j.id)) dupes.push(j.id);
          collected.add(j.id);
        }
        return jobs.length;
      };
      // 交错并发多轮，直到取尽
      await Promise.all([round(storA), round(storB), round(storA), round(storB)]);
      await Promise.all([round(storA), round(storB)]);
      assert.equal(collected.size, 20);
      assert.equal(dupes.length, 0);
    } finally {
      await poolB.end();
    }
  });

  it('R4-U02：单轮两实例同取一批，无同一 job 被两实例取到', async () => {
    const storA = new PgStorage(getPool());
    const poolB = newPool();
    const storB = new PgStorage(poolB);
    try {
      await seedReady(storA, 5);
      const now = new Date();
      const [a, b] = await Promise.all([
        storA.acquireJobs({ limit: 5, lockOwner: 'A', lockDurationMs: 300_000, now }),
        storB.acquireJobs({ limit: 5, lockOwner: 'B', lockDurationMs: 300_000, now }),
      ]);
      const ids = new Set([...a, ...b].map((j) => j.id));
      assert.equal(ids.size, a.length + b.length, '两实例取到的 job 不重叠');
      assert.equal(a.length + b.length, 5);
    } finally {
      await poolB.end();
    }
  });

  it('R4-U03：LOCKED 残留（模拟崩溃）→ resetExpired 后恰好重新可取一次', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't' });
    const now = new Date();
    // 用 1s 锁窗口取走
    const first = await storage.acquireJobs({ limit: 10, lockOwner: 'crashed', lockDurationMs: 1000, now });
    assert.equal(first.length, 1);
    // 锁未超时前不可再取
    const midway = await storage.acquireJobs({ limit: 10, lockOwner: 'y', lockDurationMs: 1000, now });
    assert.equal(midway.length, 0);
    // 释放超时锁（用未来时刻判定）
    const released = await storage.resetExpired(new Date(now.getTime() + 2000));
    assert.equal(released, 1);
    const again = await storage.acquireJobs({ limit: 10, lockOwner: 'y', lockDurationMs: 1000, now: new Date(now.getTime() + 2000) });
    assert.equal(again.length, 1);
  });
});
