// R9 任务级互斥：coalesce 合并 / skip 拒绝 / 异 key 并行（advisory lock，真库）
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
import type { EnqueueResult } from '../../src/storage/storage.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

function tally(results: EnqueueResult[]): Record<string, number> {
  const t: Record<string, number> = { created: 0, coalesced: 0, skipped: 0 };
  for (const r of results) t[r.outcome]++;
  return t;
}

describe('R9 任务级互斥', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('R9-U01：同 key 并发入队 3 个（coalesce）→ 只 1 个入库', async () => {
    const storage = new PgStorage(getPool());
    const results = await Promise.all([
      storage.createJob({ handlerType: 't', dedupeKey: 'k1', mutex: 'coalesce' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'k1', mutex: 'coalesce' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'k1', mutex: 'coalesce' }),
    ]);
    const t = tally(results);
    assert.equal(t.created, 1);
    assert.equal(t.coalesced, 2);
    assert.equal((await storage.countByStatus()).ready, 1);
  });

  it('R9-U02：同 key 并发入队（skip）→ 后到者拒绝，只 1 个入库', async () => {
    const storage = new PgStorage(getPool());
    const results = await Promise.all([
      storage.createJob({ handlerType: 't', dedupeKey: 'k2', mutex: 'skip' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'k2', mutex: 'skip' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'k2', mutex: 'skip' }),
    ]);
    const t = tally(results);
    assert.equal(t.created, 1);
    assert.equal(t.skipped, 2);
    assert.equal((await storage.countByStatus()).ready, 1);
  });

  it('R9-U03：异 key 各 1 个 → 全部入库（互斥不影响不同 key）', async () => {
    const storage = new PgStorage(getPool());
    const results = await Promise.all([
      storage.createJob({ handlerType: 't', dedupeKey: 'a', mutex: 'coalesce' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'b', mutex: 'coalesce' }),
      storage.createJob({ handlerType: 't', dedupeKey: 'c', mutex: 'coalesce' }),
    ]);
    assert.equal(tally(results).created, 3);
    assert.equal((await storage.countByStatus()).ready, 3);
  });

  it('无 mutex 时同 key 不去重（互斥仅在显式声明时生效）', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 't', dedupeKey: 'x' });
    await storage.createJob({ handlerType: 't', dedupeKey: 'x' });
    assert.equal((await storage.countByStatus()).ready, 2);
  });
});
