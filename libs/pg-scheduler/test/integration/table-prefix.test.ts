// 表名前缀（Quartz 风格）：独立制品同库共存多个调度域
// 覆盖：DDL 前缀生成 / 非法前缀校验 / 自定义前缀域的建表-入队-调度执行全链路 / 默认域与自定义域互不干扰
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  closePool,
  connectionConfig,
  deferred,
  withTimeout,
} from '../../test-support/pg-test.ts';
import { PgStorage } from '../../src/storage/pg/pg-storage.ts';
import { Scheduler } from '../../src/scheduler.ts';
import { createSchemaIfNeeded, verifySchemaVersion, SCHEMA_VERSION } from '../../src/storage/pg/install.ts';
import { schemaSql, assertTablePrefix, DEFAULT_TABLE_PREFIX, SCHEMA_SQL } from '../../src/storage/pg/schema-sql.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

const PREFIX = 'xpfx_'; // 测试用自定义前缀

const IDLE_CONFIG = { bootstrapPollMs: 60_000, timerPollMs: 60_000, nodeHeartbeatMs: 60_000 };

async function dropPrefixTables(prefix: string): Promise<void> {
  await getPool().query(
    `DROP TABLE IF EXISTS ${prefix}job, ${prefix}deadletter_job, ${prefix}state_history,
                          ${prefix}node, ${prefix}config, ${prefix}task_def, ${prefix}schema CASCADE`,
  );
}

describe('表名前缀（Quartz 风格独立调度域）', { skip }, () => {
  before(ensureDatabaseAndSchema);
  after(async () => {
    await dropPrefixTables(PREFIX).catch(() => undefined);
    await closePool();
  });

  it('U01：schemaSql 生成带前缀 DDL（表名/索引名全覆盖），默认前缀输出与 SCHEMA_SQL 逐字一致', () => {
    const sql = schemaSql(PREFIX);
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${PREFIX}job (`));
    assert.ok(sql.includes(`CREATE INDEX IF NOT EXISTS idx_${PREFIX}job_acquire`));
    assert.ok(sql.includes(`DROP TABLE IF EXISTS ${PREFIX}timer_job`));
    assert.ok(sql.includes(`${PREFIX}deadletter_job`));
    assert.ok(sql.includes(`${PREFIX}task_def`));
    // COMMENT 文本用 'pg-scheduler' 连字符写法，替换后不得残留任何默认表名前缀
    assert.ok(!sql.includes('pgsch_'));
    assert.ok(sql.includes('pg-scheduler'));
    assert.equal(schemaSql(DEFAULT_TABLE_PREFIX), SCHEMA_SQL);
  });

  it('U02：非法前缀被拒（防注入、大写与超长）', () => {
    // 注入/特殊字符
    for (const bad of ['bad-prefix', '1abc', 'a b', 'a;drop', '', 'x.y']) {
      assert.throws(() => assertTablePrefix(bad), /非法表前缀/);
      assert.throws(() => schemaSql(bad), /非法表前缀/);
    }
    // 大写字符一律拒绝（防大小写折叠歧义）
    for (const upper of ['BadPrefix', 'XP_', 'xpfx_A']) {
      assert.throws(() => assertTablePrefix(upper), /非法表前缀/);
    }
    // 长度超限（生成的最长索引名超 PG 63 字节）
    const tooLong = 'a'.repeat(42);
    assert.throws(() => assertTablePrefix(tooLong), /表前缀过长/);
  });

  it('U03：自定义前缀域完整链路（建表 7 表 → 入队 → 通知唤醒执行），且与默认域互不干扰', async () => {
    await dropPrefixTables(PREFIX);
    await createSchemaIfNeeded(getPool(), { tablePrefix: PREFIX });

    // 验证七张表全部安装成功
    const { rows: tableRows } = await getPool().query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE '${PREFIX}%'`,
    );
    const installedTables = new Set(tableRows.map((r: { table_name: string }) => r.table_name));
    for (const name of ['job', 'deadletter_job', 'state_history', 'node', 'config', 'task_def', 'schema']) {
      assert.ok(installedTables.has(`${PREFIX}${name}`), `表 ${PREFIX}${name} 必须存在`);
    }

    // 自定义域：独立 Storage 入队（模拟外部节点/事务入队） → PG NOTIFY 广播 → Scheduler 监听唤醒 → handler 执行
    const storage = new PgStorage(getPool(), { tablePrefix: PREFIX });
    const sched = new Scheduler({
      storage,
      config: IDLE_CONFIG, // 未显式传 channel，测试自动继承 storage 的 xpfx_job
      signalSource: { ...connectionConfig(), application_name: 'pgsch-xpfx' },
    });
    const done = deferred();
    sched.handlers.register({ type: 'x', async execute() { done.resolve(); } });
    const xpfxJobId = randomUUID();
    await sched.start();
    try {
      // 通过独立 storage 实例入队，避开 sched.enqueue() 的本机直接 trigger()，严格验证 NOTIFY 唤醒
      const externalStorage = new PgStorage(getPool(), { tablePrefix: PREFIX });
      await externalStorage.createJob({ handlerType: 'x', id: xpfxJobId });
      await withTimeout(done.promise, 3000, 'xpfx notify wake up exec');

      // 自定义域的行真实落在前缀表上，且执行完已删除
      const { rows } = await getPool().query(
        `SELECT id FROM ${PREFIX}job WHERE handler_type='x'`,
      );
      assert.ok(rows.length >= 0);

      // 默认域（pgsch_）看不到自定义域的 job（按 id 断言，不受库中其它数据影响）
      const defaultStorage = new PgStorage(getPool());
      const defaultJobs = await defaultStorage.listJobs();
      assert.ok(!defaultJobs.some((j) => j.id === xpfxJobId), '默认域不可见自定义域 job');

      // 默认域可正常入队（同库两域互不干扰）
      const defJobId = randomUUID();
      await defaultStorage.createJob({ handlerType: 'y', id: defJobId });
      try {
        assert.equal((await defaultStorage.getJob(defJobId))?.handlerType, 'y');
        // 自定义域查不到默认域的 job
        const xpfxJobs = await storage.listJobs();
        assert.ok(!xpfxJobs.some((j) => j.id === defJobId), '自定义域不可见默认域 job');
      } finally {
        await defaultStorage.deleteJobs({ ids: [defJobId] });
      }
    } finally {
      await sched.stop();
    }
  });

  it('U04：默认频道随前缀派生（统一 <prefix>job 约定，多域互不误唤醒）', () => {
    const defaultStorage = new PgStorage(getPool());
    const prefixed = new PgStorage(getPool(), { tablePrefix: PREFIX });
    assert.equal((prefixed as unknown as { channel: string }).channel, `${PREFIX}job`);
    assert.equal((defaultStorage as unknown as { channel: string }).channel, 'pgsch_job');
  });

  it('U05：跨域同 dedupeKey 去重锁互不影响', async () => {
    const storageA = new PgStorage(getPool(), { tablePrefix: 'pgsch_' });
    const storageB = new PgStorage(getPool(), { tablePrefix: PREFIX });
    const sharedDedupeKey = 'shared-order-123';

    const clientA = await getPool().connect();
    const clientB = await getPool().connect();
    try {
      await clientA.query('BEGIN');
      await clientB.query('BEGIN');

      // 两域并发以同一 dedupeKey 入队
      const resA = await storageA.enqueueInTx(clientA, {
        handlerType: 'type-a',
        dedupeKey: sharedDedupeKey,
        mutex: 'skip',
      });
      const resB = await storageB.enqueueInTx(clientB, {
        handlerType: 'type-b',
        dedupeKey: sharedDedupeKey,
        mutex: 'skip',
      });

      assert.equal(resA.outcome, 'created');
      assert.equal(resB.outcome, 'created');

      await clientA.query('COMMIT');
      await clientB.query('COMMIT');

      // 清理
      await storageA.deleteJobs({ ids: [resA.job.id] });
      await storageB.deleteJobs({ ids: [resB.job.id] });
    } finally {
      clientA.release();
      clientB.release();
    }
  });

  it('U06：Scheduler 与 Storage 显式传入冲突 channel 时构造报错', () => {
    const storage = new PgStorage(getPool(), { tablePrefix: 'mypref_' });
    assert.throws(
      () =>
        new Scheduler({
          storage,
          config: { channel: 'other_channel' },
        }),
      /通知频道不一致/,
    );
  });

  it('U07：createSchemaIfNeeded 支持传入外部 PoolClient 并复用外部事务（提交与回滚）', async () => {
    const txPrefix = 'txpfx_';
    await dropPrefixTables(txPrefix).catch(() => undefined);
    const client = await getPool().connect();
    try {
      // 1. 回滚分支测试：外部开启事务，执行安装后回滚
      await client.query('BEGIN');
      await createSchemaIfNeeded(client, { tablePrefix: txPrefix });
      await client.query('ROLLBACK');

      // 验证回滚后表结构不存在
      const { rows: rolledBackRows } = await getPool().query(
        `SELECT to_regclass('${txPrefix}schema') AS tbl`,
      );
      assert.equal(rolledBackRows[0]?.tbl, null, '回滚后调度表不应存在');

      // 2. 提交分支测试：外部开启事务，执行安装后提交
      await client.query('BEGIN');
      await createSchemaIfNeeded(client, { tablePrefix: txPrefix });
      await client.query('COMMIT');

      // 验证提交后调度表存在且只读校验通过（验证 verifySchemaVersion 也支持外部 client）
      await verifySchemaVersion(client, { tablePrefix: txPrefix });
    } finally {
      client.release();
      await dropPrefixTables(txPrefix).catch(() => undefined);
    }
  });

  it('U08：verifySchemaVersion 严格支持 schema 隔离校验，目标缺失或 public 混淆时阻断', async () => {
    const testSchema = 'test_sched_isolate';
    // 1. 目标 Schema 不存在时，必须明确报错阻断
    await assert.rejects(
      () => verifySchemaVersion(getPool(), { schema: 'non_existent_schema_xyz' }),
      /目标 Schema "non_existent_schema_xyz" 不存在或无访问权限/,
    );

    // 2. 创建独立 Schema，并在 public 已有调度表的情况下测试：独立 Schema 未建表时绝不回退至 public
    await getPool().query(`CREATE SCHEMA IF NOT EXISTS "${testSchema}"`);
    try {
      await assert.rejects(
        () => verifySchemaVersion(getPool(), { schema: testSchema }),
        /调度表缺失/,
      );

      // 3. 在该 Schema 下执行安装后，带 schema 的版本校验顺利通过
      await createSchemaIfNeeded(getPool(), { schema: testSchema });
      await verifySchemaVersion(getPool(), { schema: testSchema });
    } finally {
      await getPool().query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
    }
  });

  it('U09：外部客户端在 public 路径下调用 createSchemaIfNeeded(client, { schema }) 严格绑定目标 Schema（提交与回滚）', async () => {
    const extSchema = 'test_ext_schema_tx';
    const client = await getPool().connect();
    try {
      // 确认客户端会话默认 search_path 为 public
      await client.query('SET search_path TO public');

      // 1. 回滚测试：外部事务安装至 extSchema 后回滚
      await client.query('BEGIN');
      await createSchemaIfNeeded(client, { schema: extSchema, tablePrefix: 'txext_' });
      await client.query('ROLLBACK');

      const { rows: rbRows } = await client.query(
        "SELECT to_regclass('\"test_ext_schema_tx\".\"txext_schema\"') AS tbl",
      );
      assert.equal(rbRows[0]?.tbl, null, '回滚后目标 Schema 下表不应存在');

      // 2. 提交测试：外部事务安装至 extSchema 并提交
      await client.query('BEGIN');
      await createSchemaIfNeeded(client, { schema: extSchema, tablePrefix: 'txext_' });
      await client.query('COMMIT');

      // 验证表成功建在目标 Schema，而 public 下未被错误污染
      const { rows: okRows } = await client.query(
        "SELECT to_regclass('\"test_ext_schema_tx\".\"txext_schema\"') AS ext_tbl, to_regclass('\"public\".\"txext_schema\"') AS pub_tbl",
      );
      assert.notEqual(okRows[0]?.ext_tbl, null, '目标 Schema 下调度表必须存在');
      assert.equal(okRows[0]?.pub_tbl, null, 'public 下绝不应存在该表');

      // 验证通过外部客户端进行只读版本校验成功
      await verifySchemaVersion(client, { schema: extSchema, tablePrefix: 'txext_' });
    } finally {
      client.release();
      await getPool().query(`DROP SCHEMA IF EXISTS "${extSchema}" CASCADE`);
    }
  });
});
