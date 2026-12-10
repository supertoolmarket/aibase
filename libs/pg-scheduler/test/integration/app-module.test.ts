// app-module 应用模块归属：接入时声明（引擎=bpmn / admin=admin），同域区分第一维度（真库）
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
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { PgTaskDefStore } from '../../src/task-def/task-def-store.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

describe('app-module 应用模块归属', { skip }, () => {
  before(ensureDatabaseAndSchema);
  beforeEach(cleanDatabase);
  after(closePool);

  it('AM-U01：Scheduler 默认 appModule 注入 — config.appModule=bpmn，enqueue 不带 → 落库 app_module=bpmn', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { appModule: 'bpmn' } });
    const r = await sched.enqueue({ handlerType: 'bpmn-async-continue', handlerCfg: { x: 1 } });
    assert.equal(r.job.appModule, 'bpmn');
    // enqueue 会立即触发取件循环（job 可能仍在活跃表，或无 handler 已移入死信），查两表断言落库
    const { rows } = await getPool().query('SELECT app_module FROM pgsch_job UNION ALL SELECT app_module FROM pgsch_deadletter_job');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].app_module, 'bpmn');
  });

  it('AM-U02：job 级显式 appModule 覆盖 Scheduler 默认（admin 装配器经共享 Scheduler 注入 admin）', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { appModule: 'bpmn' } });
    const r = await sched.enqueue({ handlerType: 'platform-sse-presence-cleanup', appModule: 'admin' });
    assert.equal(r.job.appModule, 'admin');
    const r2 = await sched.schedule({ handlerType: 'platform-api-key-cleanup', appModule: 'admin', dueTime: new Date() });
    assert.equal(r2.appModule, 'admin');
  });

  it('AM-U03：未配置默认且未显式传入 → app_module 为 null（兼容旧宿主）', async () => {
    const storage = new PgStorage(getPool());
    const r = await storage.createJob({ handlerType: 't' });
    assert.equal(r.job.appModule, null);
  });

  it('AM-U04：死信迁移保留 appModule；reprocess 重入后仍保留', async () => {
    const storage = new PgStorage(getPool());
    const sched = new Scheduler({ storage, config: { appModule: 'bpmn' } });
    const r = await sched.enqueue({ handlerType: 'bpmn-async-continue', retries: 0 });
    await storage.moveToDeadletter(r.job.id, 'RETRY_EXHAUSTED', { errorMsg: 'boom' });
    const dls = await storage.listDeadletter();
    assert.equal(dls.length, 1);
    assert.equal(dls[0]!.appModule, 'bpmn');
    await storage.reprocessDeadletter(r.job.id, { retries: 3 });
    const back = await storage.listReadyJobs();
    assert.equal(back.length, 1);
    assert.equal(back[0]!.appModule, 'bpmn');
  });

  it('AM-U05：PgTaskDefStore ensureDefault 写入 appModule，且不覆盖已有值', async () => {
    const store = new PgTaskDefStore(getPool(), { tablePrefix: 'pgsch_' });
    await store.ensureDefault({
      code: 'platform-sse-presence-cleanup',
      cronOrRepeat: 'R/PT1M',
      handlerType: 'platform-sse-presence-cleanup',
      appModule: 'admin',
      category: 'platform-maintenance',
    });
    let def = await store.get('platform-sse-presence-cleanup');
    assert.equal(def!.appModule, 'admin');
    // 二次 seed（不同 appModule 的默认值）不覆盖表内值
    await store.ensureDefault({
      code: 'platform-sse-presence-cleanup',
      cronOrRepeat: 'R/PT1M',
      handlerType: 'platform-sse-presence-cleanup',
      appModule: 'other',
      category: 'platform-maintenance',
    });
    def = await store.get('platform-sse-presence-cleanup');
    assert.equal(def!.appModule, 'admin');
  });

  it('AM-U06：内存存储同样读写 appModule（单测面）', async () => {
    const mem = new MemoryStorage();
    const r = await mem.createJob({ handlerType: 't', appModule: 'admin' });
    assert.equal(r.job.appModule, 'admin');
  });

  it('AM-U07：JobFilter.tenantIds 租户隔离查询（queryJobs/queryDeadletter）', async () => {
    const storage = new PgStorage(getPool());
    await storage.createJob({ handlerType: 'bpmn-async-continue', tenantId: 'tnt_a', appModule: 'bpmn' });
    await storage.createJob({ handlerType: 'bpmn-async-continue', tenantId: 'tnt_b', appModule: 'bpmn' });
    await storage.createJob({ handlerType: 'platform-x', appModule: 'admin' }); // tenant null
    const a = await storage.queryJobs({ tenantIds: ['tnt_a'] });
    assert.equal(a.length, 1);
    assert.equal(a[0]!.tenantId, 'tnt_a');
    const none = await storage.queryJobs({ tenantIds: ['tnt_c'] });
    assert.equal(none.length, 0);
    // 死信按租户
    await storage.moveToDeadletter(a[0]!.id, 'RETRY_EXHAUSTED');
    const dl = await storage.queryDeadletter(undefined, ['tnt_a']);
    assert.equal(dl.length, 1);
    assert.equal(dl[0]!.tenantId, 'tnt_a');
    const dlOther = await storage.queryDeadletter(undefined, ['tnt_b']);
    assert.equal(dlOther.length, 0);
  });
});
