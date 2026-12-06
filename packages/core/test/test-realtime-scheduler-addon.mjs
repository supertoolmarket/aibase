import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { RealtimeService } from '../dist/realtime/realtime.service.js';
import { JobReconciliationService } from '../dist/scheduler/job-reconciliation.service.js';
import { PluginSchemaInstaller } from '../dist/database/plugin-schema-installer.js';
import {
  snapshotQueryValues,
  cloneParameterValue,
  createSafeDrizzleProxy,
  createSafeClient,
  TenantContextService,
  issueWorkerCapability,
} from '../dist/database/tenant-context.service.js';
import { runWithSecurityContext, setInternalContextSecret } from '../dist/database/internal-security-context.js';
setInternalContextSecret('test_secret_12345678901234567890');
import { verify, checkAndRunVerifyCli } from '../scripts/verify-admin2-schema.mjs';

console.log('--- Testing RealtimeService Edge Branches ---');
{
  const mockBus = { subscribe: () => {}, publish: async () => {} };
  const mockCompliance = { getConfig: () => ({ session: { maxSessionsPerAccount: 5 } }) };
  const realtime = new RealtimeService(mockBus, mockCompliance);

  // Lifespan timer trigger (L61, L62)
  let closed = false;
  const mockRes = {
    write: () => true,
    end: () => { closed = true; },
    on: () => {},
  };
  await realtime.connect('sess1', 'acc1', 't1', mockRes, async () => true);

  const sessionSet = realtime['connections'].get('sess1');
  const conn = Array.from(sessionSet)[0];
  assert.ok(conn.lifespanTimer);
  // Trigger lifespan timer
  conn.lifespanTimer._onTimeout();
  assert.equal(closed, true);

  // Kick event targeting session but targetAccountId does not match conn.accountId (L151 continue)
  let kickWritten = false;
  const res2 = {
    write: () => { kickWritten = true; return true; },
    end: () => {},
    on: () => {},
  };
  await realtime.connect('sess2', 'acc2', 't1', res2, async () => true);
  kickWritten = false;
  realtime.dispatch({
    topic: 'session.kicked',
    targetType: 'session',
    targetSessionId: 'sess2',
    targetAccountId: 'other_acc', // does not match acc2!
    tenantId: '*',
  });
  assert.equal(kickWritten, false);

  // Regular event when conn is pending (conn.status !== 'active') (L163 continue)
  const resPending = {
    write: () => true,
    end: () => {},
    on: () => {},
  };
  // Pending connection without calling verifySessionFn
  const pendingConn = {
    res: resPending,
    sessionId: 'sess_pending',
    accountId: 'acc_pending',
    tenantId: 't1',
    status: 'pending',
    createdAt: Date.now(),
  };
  realtime['connections'].set('sess_pending', new Set([pendingConn]));

  // Regular event when tenant does not match (L167 continue)
  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'all',
    tenantId: 't_other', // does not match t1!
  });

  // Regular event with unknown targetType (L198, L200 else continue)
  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'unknown_target',
    tenantId: 't1',
  });

  // 1. Kick event targeting session when sid does NOT match (line 151 else)
  realtime.dispatch({
    topic: 'session.kicked',
    targetType: 'session',
    targetSessionId: 'non_existent_session',
    tenantId: '*',
  });

  // 2. Kick event targeting account with matching vs non-matching account (line 167)
  let kickWrittenAccount = false;
  const resAccount = {
    write: () => { kickWrittenAccount = true; return true; },
    end: () => {},
    on: () => {},
  };
  await realtime.connect('sess_acc_1', 'acc_target', 't1', resAccount, async () => true);
  kickWrittenAccount = false;

  // Non-matching account
  realtime.dispatch({
    topic: 'session.kicked',
    targetType: 'account',
    targetAccountId: 'acc_other_non_match',
    tenantId: '*',
  });
  assert.equal(kickWrittenAccount, false);

  // Matching account
  realtime.dispatch({
    topic: 'session.kicked',
    targetType: 'account',
    targetAccountId: 'acc_target',
    tenantId: '*',
  });
  assert.equal(kickWrittenAccount, true);

  // 3. Regular event targeting account
  let acctEventWritten = false;
  const resBiz = {
    write: () => { acctEventWritten = true; return true; },
    end: () => {},
    on: () => {},
  };
  await realtime.connect('sess_biz', 'acc_biz', 't1', resBiz, async () => true);
  acctEventWritten = false;

  // Account does not match
  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'account',
    targetAccountId: 'acc_other',
    tenantId: 't1',
  });
  assert.equal(acctEventWritten, false);

  // Account matches
  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'account',
    targetAccountId: 'acc_biz',
    tenantId: 't1',
  });
  assert.equal(acctEventWritten, true);

  // Regular event targeting session
  let sessEventWritten = false;
  const resSess = {
    write: () => { sessEventWritten = true; return true; },
    end: () => {},
    on: () => {},
  };
  await realtime.connect('sess_target', 'acc_s', 't1', resSess, async () => true);
  sessEventWritten = false;

  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'session',
    targetSessionId: 'sess_other',
    tenantId: 't1',
  });
  assert.equal(sessEventWritten, false);

  realtime.dispatch({
    topic: 'biz.event',
    targetType: 'session',
    targetSessionId: 'sess_target',
    tenantId: 't1',
  });
  assert.equal(sessEventWritten, true);

  // dispatchAllActive
  realtime.dispatchAllActive({
    topic: 'realtime:resync',
    tenantId: '*',
    targetType: 'all',
  });

  // Clean up timers
  for (const set of realtime['connections'].values()) {
    for (const c of set) {
      if (c.lifespanTimer) clearTimeout(c.lifespanTimer);
    }
  }
  if (realtime['heartbeatTimer']) clearInterval(realtime['heartbeatTimer']);

  console.log('✓ RealtimeService edge branches passed');
}

console.log('--- Testing JobReconciliationService Edge Branches ---');
{
  const handleQuery = async (sql) => {
    const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
    if (sqlText.includes('to_regclass')) {
      return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
    }
    if (sqlText.includes('admin_sch_schema')) {
      return { rows: [{ version: 5 }] };
    }
    if (sqlText.includes('admin_sch_task_def') && sqlText.includes('SELECT')) {
      return { rows: [] }; // no existing task
    }
    return { rows: [] };
  };

  const mockPool = {
    query: handleQuery,
    connect: async () => ({
      query: handleQuery,
      release: () => {},
    }),
  };

  class FullMetaJob {
    execute() { return 'ok'; }
    afterExecute() {}
  }
  Reflect.defineMetadata('gocats:platform-job-meta', {
    code: 'full_meta_job',
    cronOrRepeat: '*/5 * * * *',
    remark: 'Full Remark',
    category: 'custom-cat',
    priority: 1,
  }, FullMetaJob);

  class DefaultMetaJob {
    execute() { return 'ok'; }
  }
  Reflect.defineMetadata('gocats:platform-job-meta', {
    code: 'default_meta_job',
    cronOrRepeat: '*/10 * * * *',
  }, DefaultMetaJob);

  const mockPluginService = {
    getPlugins: () => [
      {
        name: 'test-plugin',
        jobs: [
          FullMetaJob,
          DefaultMetaJob,
          // Function jobToken with execute & afterExecute
          class TestJob {
            static code = 'test_job_1';
            execute() {}
            afterExecute() {}
          },
          // Object jobToken with type
          {
            type: 'test_job_2',
            execute: () => {},
          },
        ],
      },
    ],
  };

  const reconciler = new JobReconciliationService(mockPool, mockPluginService);
  reconciler['moduleRef'] = {
    get: (token) => {
      if (token === FullMetaJob) return new FullMetaJob();
      return undefined;
    },
  };
  reconciler['registry'] = {
    register: () => {},
  };
  await reconciler.onApplicationBootstrap();
  if (reconciler['worker']?.stop) {
    await reconciler['worker'].stop().catch(() => {});
  }

  // JobReconciliationService without moduleRef and registry (L107 & L128 false branches)
  const reconcilerNoReg = new JobReconciliationService(mockPool, mockPluginService);
  reconcilerNoReg['moduleRef'] = null;
  reconcilerNoReg['registry'] = null;
  await reconcilerNoReg.onApplicationBootstrap();
  if (reconcilerNoReg['worker']?.stop) {
    await reconcilerNoReg['worker'].stop().catch(() => {});
  }

  console.log('✓ JobReconciliationService edge branches passed');
}

console.log('--- Testing TenantContextService & Schema Verification Edge Branches ---');
{
  // snapshotQueryValues with toPostgres object (L706)
  const customObj = {
    toPostgres: (prepare) => prepare('custom_pg_val'),
  };
  const snap = snapshotQueryValues([customObj, undefined]);
  assert.equal(snap[0], 'custom_pg_val');
  assert.equal(snap[1], undefined);

  // cloneParameterValue all branches
  assert.equal(cloneParameterValue(null), null);
  assert.equal(cloneParameterValue(123), 123);
  assert.equal(cloneParameterValue('str'), 'str');
  assert.equal(cloneParameterValue(true), true);
  assert.equal(cloneParameterValue(123n), 123n);

  const buf = Buffer.from('buf');
  assert.deepEqual(cloneParameterValue(buf), buf);

  const u8 = new Uint8Array([1, 2, 3]);
  assert.deepEqual(cloneParameterValue(u8), Buffer.from(u8));

  const d = new Date('2026-01-01');
  assert.equal(cloneParameterValue(d).getTime(), d.getTime());

  const arr = [1, 'str', new Date()];
  assert.equal(cloneParameterValue(arr).length, 3);

  const plainObj = { a: 1, b: 'text', c: { nested: true } };
  assert.equal(cloneParameterValue(plainObj), JSON.stringify(plainObj));

  // createSafeDrizzleProxy traps
  const mockOrm = {
    select: () => ({ execute: () => Promise.resolve([]) }),
    execute: () => Promise.resolve([]),
    foo: 'bar',
    get getterProp() {
      return { child: 1 };
    },
  };
  const proxy = createSafeDrizzleProxy(mockOrm);

  // deleteProperty trap: returns false, throwing TypeError in strict mode
  assert.throws(() => {
    delete proxy.foo;
  }, /deleteProperty/);

  // defineProperty trap: throws BusinessException
  assert.throws(() => {
    Object.defineProperty(proxy, 'newProp', { value: 123 });
  }, /禁止重新定义 ORM 属性/);

  // setPrototypeOf trap: throws BusinessException
  assert.throws(() => {
    Object.setPrototypeOf(proxy, {});
  }, /禁止修改 ORM 实例或查询对象原型/);

  // getPrototypeOf trap: calls Reflect.getPrototypeOf
  assert.equal(Object.getPrototypeOf(proxy), Object.getPrototypeOf(mockOrm));

  // getOwnPropertyDescriptor getter trap
  const descGetter = Object.getOwnPropertyDescriptor(proxy, 'getterProp');
  assert.ok(descGetter.get);
  assert.equal(descGetter.get().child, 1);
  assert.equal(Object.getOwnPropertyDescriptor(proxy, 'missing_prop'), undefined);

  // execute trap on root: throws BusinessException
  assert.throws(() => {
    proxy.execute();
  }, /受限租户上下文禁止执行原生底层 SQL/);

  // in operator (has trap)
  assert.equal('session' in proxy, false);
  assert.equal('foo' in proxy, true);

  // cloneParameterValue edge branches: toJSON returns undefined & function returns original
  assert.equal(cloneParameterValue({ toJSON: () => undefined }), undefined);
  assert.equal(typeof cloneParameterValue(() => {}), 'function');

  // createSafeClient callback as 2nd param
  let safeCbInvoked = false;
  const mockDummyClient = {
    query: (sql, cb) => {
      if (typeof cb === 'function') cb(null, { rows: [1] });
      return Promise.resolve({ rows: [1] });
    },
  };
  const safeC = createSafeClient(mockDummyClient);
  safeC.query('SELECT 1', (err, res) => {
    safeCbInvoked = true;
  });
  assert.equal(safeCbInvoked, true);

  // proxy ownKeys filters
  const mockRootWrapper = {
    childObj: {
      query: { findMany: () => {} },
      select: undefined,
      execute: () => {},
      foo: 1,
    },
  };
  const safeRootWrapper = createSafeDrizzleProxy(mockRootWrapper);
  const safeChild = safeRootWrapper.childObj;
  const keysChild = Reflect.ownKeys(safeChild);
  assert.ok(!keysChild.includes('query'));
  assert.equal('query' in safeChild, false);

  const mockTargetRootSelect = {
    select: () => {},
    execute: () => {},
    bar: 2,
  };
  const safeRootSelect = createSafeDrizzleProxy(mockTargetRootSelect);
  const keysRootSelect = Reflect.ownKeys(safeRootSelect);
  assert.ok(!keysRootSelect.includes('execute'));

  // PluginSchemaInstaller with empty privileges array & runtimeRole === schedulerRole
  const mockPoolInstaller = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('information_schema.columns')) {
          return { rows: [{ column_name: 'id' }, { column_name: 'tenant_id' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  await PluginSchemaInstaller.installPluginSchema(mockPoolInstaller, {
    name: 'plugin_priv_empty',
    version: '1.0.0',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS custom_priv_table (
        id varchar(64) PRIMARY KEY,
        tenant_id varchar(64) NOT NULL
      );
    `,
    tablePrivileges: {
      custom_priv_table: [],
    },
    runtimeRole: 'app_user',
    schedulerRole: 'app_user',
  });

  // PluginSchemaInstaller with schedulerRole !== runtimeRole on scheduler table
  const mockPoolSchedulerDiff = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('information_schema.columns')) {
          return {
            rows: [
              { column_name: 'id' },
              { column_name: 'tenant_id' },
              { column_name: 'status' },
              { column_name: 'lock_token' },
            ],
          };
        }
        if (typeof sql === 'string' && sql.includes('pg_policies')) {
          return { rows: [{ policyname: 'custom_perm', roles: ['app_user'] }] };
        }
        if (typeof sql === 'string' && sql.includes('pg_class') && sql.includes("relkind = 'S'")) {
          return { rows: [{ sequence_name: 'custom_seq' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  await PluginSchemaInstaller.installPluginSchema(mockPoolSchedulerDiff, {
    name: 'plugin_priv_scheduler',
    version: '1.0.0',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS custom_sch_queue (
        id varchar(64) PRIMARY KEY,
        tenant_id varchar(64) NOT NULL,
        status varchar(32),
        lock_token varchar(64)
      );
    `,
    tablePrivileges: {
      custom_sch_queue: ['SELECT', 'UPDATE'],
    },
    runtimeRole: 'app_user',
    schedulerRole: 'app_scheduler',
  });

  // JobReconciliationService with job containing cronOrRepeat, remark, category, priority, afterExecute
  const clientForJobBootstrap = {
    query: async (sql) => {
      if (typeof sql === 'string') {
        if (sql.includes('to_regclass')) return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
        if (sql.includes('admin_sch_schema')) return { rows: [{ version: 5 }] };
        if (sql.includes('information_schema.tables')) return { rows: [{ 1: 1 }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const bootstrapJobPool = {
    connect: async () => clientForJobBootstrap,
    query: clientForJobBootstrap.query,
  };
  const mockSchedulerForBootstrap = {
    start: async () => {},
    stop: async () => {},
  };
  let registeredHandler = null;
  const mockRegistry = {
    register: (h) => { registeredHandler = h; },
  };
  class CustomDecoratedJob {
    static code = 'custom_job_code';
    static cronOrRepeat = '0 */2 * * *';
    static remark = 'custom remark';
    static category = 'custom-cat';
    static priority = 5;
    execute(ctx) { return 'executed'; }
    afterExecute(ctx) { return 'after_executed'; }
  }
  const mockPluginExtensionService = {
    getPlugins: () => [{ name: 'custom_plugin', jobs: [CustomDecoratedJob] }],
  };
  const jobServiceDecorated = new JobReconciliationService(
    bootstrapJobPool,
    null, // null moduleRef
    mockSchedulerForBootstrap,
    mockRegistry,
    mockPluginExtensionService,
  );
  await jobServiceDecorated.onApplicationBootstrap();
  assert.ok(registeredHandler?.afterExecute);
  assert.equal(registeredHandler.afterExecute({}), 'after_executed');

  // JobReconciliationService with null registry
  const jobServiceNoReg = new JobReconciliationService(
    bootstrapJobPool,
    null,
    mockSchedulerForBootstrap,
    null, // null registry
    mockPluginExtensionService,
  );
  await jobServiceNoReg.onApplicationBootstrap();

  // TenantContextService withPluginSecurityContext edge branches
  const mockTenantPool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT fn_admin2_set_security_context')) {
          return { rows: [{ fn_admin2_set_security_context: true }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    end: async () => {},
  };
  const tenantCtxSvc = new TenantContextService(mockTenantPool, mockTenantPool);
  // 1. Missing security context
  await assert.rejects(
    () => tenantCtxSvc.withPluginSecurityContext('t1', async () => {}),
    /安全上下文缺失：未通过身份认证的请求禁止建立租户数据库上下文/,
  );
  // 2. Missing sessionId
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(
      () => tenantCtxSvc.withPluginSecurityContext('t1', async () => {}),
      /安全上下文缺失：租户数据库上下文必须绑定有效活跃会话/,
    );
  });
  // 3. Cross-tenant mismatch
  await runWithSecurityContext({ accountId: 'a1', sessionId: 's1', tenantId: 't1' }, async () => {
    await assert.rejects(
      () => tenantCtxSvc.withPluginSecurityContext('t2', async () => {}),
      /禁止越权访问未授权租户/,
    );
  });

  // verify-admin2-schema options default & error paths
  const mockClient = {
    query: async (sql) => {
      if (sql.includes('information_schema.tables')) {
        return { rows: [{ table_name: 'admin_tenants' }] };
      }
      if (sql.includes('information_schema.columns')) {
        return {
          rows: [
            { table_name: 'admin_tenants', column_name: 'id', data_type: 'integer', is_nullable: 'YES' },
            { table_name: 'admin_tenants', column_name: 'name', data_type: 'text', is_nullable: 'NO' },
            { table_name: 'admin_tenants', column_name: 'ref_id', data_type: 'text', is_nullable: 'NO' },
          ],
        };
      }
      if (sql.includes('pg_constraint') && sql.includes("'p'")) {
        return { rows: [{ table_name: 'admin_tenants', cols: 'other_col' }] };
      }
      if (sql.includes('pg_constraint')) {
        return {
          rows: [
            { conname: 'pk', contype: 'p', def: 'PRIMARY KEY (other_col)' },
            { conname: 'fk_ref', contype: 'f', def: 'FOREIGN KEY (ref_id) REFERENCES other_table (id) ON DELETE RESTRICT ON UPDATE RESTRICT' },
          ],
        };
      }
      if (sql.includes('pg_indexes') || sql.includes('pg_class') || sql.includes('am.amname') || sql.includes('pg_index')) {
        return {
          rows: [
            { index_name: 'uq_filtered', cols: 'name', indisvalid: true, predicate: null },
            { index_name: 'uq_uncond', cols: 'id', indisvalid: true, predicate: 'id IS NOT NULL' },
            { index_name: 'uq_expect_pred', cols: 'ref_id', indisvalid: true, predicate: null },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const verifyRes = await verify({
    client: mockClient,
    sqlContent: `
      CREATE TABLE admin_tenants (
        id text NOT NULL,
        name text NOT NULL,
        ref_id text NOT NULL,
        missing_col text NOT NULL,
        missing_fk_col text NOT NULL,
        PRIMARY KEY (id)
      );
      ALTER TABLE admin_tenants ADD CONSTRAINT fk_ref FOREIGN KEY (ref_id) REFERENCES other_table (id) ON DELETE CASCADE ON UPDATE CASCADE;
      ALTER TABLE admin_tenants ADD CONSTRAINT fk_missing FOREIGN KEY (missing_fk_col) REFERENCES other_table (id) ON DELETE CASCADE ON UPDATE CASCADE;
      CREATE UNIQUE INDEX uq_filtered ON admin_tenants (name) WHERE name <> 'system';
      CREATE UNIQUE INDEX uq_uncond ON admin_tenants (id);
      CREATE UNIQUE INDEX uq_expect_pred ON admin_tenants (ref_id) WHERE ref_id <> '';
      COMMENT ON TABLE admin_tenants IS '租户表';
      COMMENT ON COLUMN admin_tenants.id IS 'ID';
    `,
  });
  assert.equal(verifyRes.success, false);
  assert.ok(verifyRes.errors.length > 0);

  // verify success with silent: false (covers lines 339-342)
  const mockSuccessClient = {
    query: async (sql) => {
      if (sql.includes('information_schema.tables')) return { rows: [{ table_name: 't1' }] };
      if (sql.includes('information_schema.columns')) return { rows: [{ table_name: 't1', column_name: 'id', data_type: 'text', is_nullable: 'NO' }] };
      if (sql.includes('pg_constraint') && sql.includes("'p'")) return { rows: [{ table_name: 't1', cols: 'id' }] };
      return { rows: [] };
    },
  };
  const successRes = await verify({
    client: mockSuccessClient,
    silent: false,
    sqlContent: `
      CREATE TABLE t1 (
        id text NOT NULL,
        CONSTRAINT pk_t1 PRIMARY KEY (id)
      );
    `,
  });
  assert.equal(successRes.success, true);

  // verify() with default argument options = {} (covers line 227 default-arg)
  const origClientClass = pg.Client;
  const origEnvHost = process.env.DB_HOST;
  const origEnvPort = process.env.DB_PORT;
  const origEnvName = process.env.DB_NAME;
  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '55432';
  process.env.DB_NAME = 'bpmn2_m13_test_cov';
  pg.Client = function () {
    return {
      connect: async () => {},
      query: mockSuccessClient.query,
      end: async () => {},
    };
  };
  try {
    const resDefaultOptions = await verify();
    assert.ok(resDefaultOptions);
  } finally {
    pg.Client = origClientClass;
    if (origEnvHost === undefined) delete process.env.DB_HOST;
    else process.env.DB_HOST = origEnvHost;
    if (origEnvPort === undefined) delete process.env.DB_PORT;
    else process.env.DB_PORT = origEnvPort;
    if (origEnvName === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = origEnvName;
  }

  // checkAndRunVerifyCli CLI entry tests
  const mockCliSuccess = async () => ({ success: true, errors: [] });
  await checkAndRunVerifyCli('scripts/verify-admin2-schema.mjs', mockCliSuccess);

  const origExit = process.exit;
  let exitCode = null;
  process.exit = (code) => { exitCode = code; };
  try {
    const mockCliFail = async () => ({ success: false, errors: ['err1'] });
    await checkAndRunVerifyCli('scripts/verify-admin2-schema.mjs', mockCliFail);
    assert.equal(exitCode, 1);

    exitCode = null;
    const mockCliErr = async () => { throw new Error('CLI_FAIL'); };
    await checkAndRunVerifyCli('scripts/verify-admin2-schema.mjs', mockCliErr);
    assert.equal(exitCode, 1);
  } finally {
    process.exit = origExit;
  }

  // PluginSchemaInstaller with trigger function, scheduler function, and postInstallSql function
  const mockPoolInstallerTrigger = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string') {
          if (sql.includes('information_schema.columns')) {
            return { rows: [{ column_name: 'id' }, { column_name: 'tenant_id' }] };
          }
          if (sql.includes('pg_proc')) {
            return {
              rows: [
                { proname: 'trg_fn', identity_args: '', is_trigger: true },
                { proname: 'sch_fn', identity_args: 'val integer', is_trigger: false },
                { proname: 'unrelated_fn', identity_args: '', is_trigger: false },
              ],
            };
          }
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  await PluginSchemaInstaller.installPluginSchema(mockPoolInstallerTrigger, {
    name: 'plugin_with_trigger_fn',
    version: '1.0.0',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS trg_test (id varchar(64) PRIMARY KEY, tenant_id varchar(64) NOT NULL);
      CREATE FUNCTION trg_fn() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;
      CREATE FUNCTION sch_fn(val integer) RETURNS void AS $$ BEGIN END; $$ LANGUAGE plpgsql;
    `,
    functionGrants: {
      sch_fn: ['scheduler'],
    },
    postInstallSql: ({ runtimeRole, schedulerRole, ownerRole }) => `SELECT 1;`,
    runtimeRole: 'app_user',
    schedulerRole: 'app_scheduler',
  });

  // TenantContextService onModuleInit audit error branches in production
  const mockAuditPoolInvalidJson = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT')) {
        return {
          rows: [{
            rolname: 'app_user',
            rolsuper: false,
            rolbypassrls: false,
            assumed_privileged_roles: 'invalid_json_str',
            owned_rls_tables: '[]',
          }],
        };
      }
      return { rows: [] };
    },
  };
  Object.setPrototypeOf(mockAuditPoolInvalidJson, pg.Pool.prototype);

  const origEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const svcAuditErr1 = new TenantContextService(mockAuditPoolInvalidJson, mockAuditPoolInvalidJson);
    await assert.rejects(
      () => svcAuditErr1.onModuleInit(),
      /could not be parsed as array/,
    );

    const mockAuditPoolNonArray = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT')) {
          return {
            rows: [{
              rolname: 'app_user',
              rolsuper: false,
              rolbypassrls: false,
              assumed_privileged_roles: 123,
              owned_rls_tables: '[]',
            }],
          };
        }
        return { rows: [] };
      },
    };
    Object.setPrototypeOf(mockAuditPoolNonArray, pg.Pool.prototype);
    const svcAuditErr2 = new TenantContextService(mockAuditPoolNonArray, mockAuditPoolNonArray);
    await assert.rejects(
      () => svcAuditErr2.onModuleInit(),
      /expected array or JSON array string/,
    );

    const mockAuditPoolJsonNonArray = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT')) {
          return {
            rows: [{
              rolname: 'app_user',
              rolsuper: false,
              rolbypassrls: false,
              assumed_privileged_roles: '{"not":"array"}',
              owned_rls_tables: '[]',
            }],
          };
        }
        return { rows: [] };
      },
    };
    Object.setPrototypeOf(mockAuditPoolJsonNonArray, pg.Pool.prototype);
    const svcAuditErr3 = new TenantContextService(mockAuditPoolJsonNonArray, mockAuditPoolJsonNonArray);
    await assert.rejects(
      () => svcAuditErr3.onModuleInit(),
      /expected array or JSON array string/,
    );
  } finally {
    process.env.NODE_ENV = origEnv;
  }

  // onModuleDestroy with internal default pools
  const svcSchedDestroy = new TenantContextService();
  await svcSchedDestroy.onModuleDestroy();

  // TenantContextService runAsSystem edge branches
  const mockCapPool = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT rolsuper, rolbypassrls')) {
        return {
          rows: [{
            rolname: 'app_user',
            rolsuper: true,
            rolbypassrls: true,
            assumed_privileged_roles: '[]',
            owned_rls_tables: '[]',
          }],
        };
      }
      return { rows: [] };
    },
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string') {
          if (sql.includes('SELECT rolsuper, rolbypassrls')) {
            return {
              rows: [{
                rolname: 'app_user',
                rolsuper: true,
                rolbypassrls: true,
                assumed_privileged_roles: '[]',
                owned_rls_tables: '[]',
              }],
            };
          }
          if (sql.includes('fn_admin2_ensure_system_session')) {
            return { rows: [{ session_id: 'sys_sess_1' }] };
          }
          if (sql.includes('fn_admin2_set_security_context')) {
            return { rows: [{ fn_admin2_set_security_context: true }] };
          }
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const tenantCtxSys = new TenantContextService(mockCapPool, mockCapPool);
  // Missing workerCapability
  await assert.rejects(
    () => tenantCtxSys.runAsSystem('t_sys', async () => {}),
    /系统执行身份必须提供合法的 Worker Capability 凭据/,
  );
  // Capability tenant mismatch
  const fakeCap = {
    workerId: 'w1',
    tenantId: 't_other',
    signature: 'sig',
    expiresAt: new Date(Date.now() + 60000),
  };
  await assert.rejects(
    () => tenantCtxSys.runAsSystem('t_sys', async () => {}, { workerCapability: fakeCap }),
    /系统执行身份必须提供合法的 Worker Capability 凭据/,
  );

  // JobReconciliationService onApplicationShutdown, reconcileSingleTask, error rollback
  let shutdownEnded = false;
  const mockShutdownPool = {
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    query: async () => ({ rows: [] }),
    end: async () => { shutdownEnded = true; },
  };
  const mockSchedShutdown = {
    start: async () => {},
    stop: async () => {},
  };
  const jobSvcShutdown = new JobReconciliationService(
    mockShutdownPool,
    null,
    mockSchedShutdown,
    null,
    null,
  );
  jobSvcShutdown['isInternalPool'] = true;
  await jobSvcShutdown.onApplicationShutdown();
  assert.equal(shutdownEnded, true);

  // JobReconciliationService reconcileSingleTask branches
  const mockSinglePool = {
    connect: async () => ({
      query: async (sql, params) => {
        if (typeof sql === 'string') {
          if (sql.includes('SELECT') && sql.includes('admin_sch_task_def')) {
            if (params?.[0] === 'not_found_task') return { rows: [] };
            if (params?.[0] === 'err_task') throw new Error('RECON_FAIL');
            return {
              rows: [{
                code: 'single_task_1',
                app_module: 'test-plugin',
                category: 'cat',
                priority: 1,
                enabled: true,
                handler_type: 'single_task_1',
                cron_or_repeat: '*/5 * * * *',
                next_run_at: new Date().toISOString(),
              }],
            };
          }
          if (sql.includes('SELECT') && sql.includes('admin_sch_job')) {
            // Returns > 1 existing jobs to trigger orphan timer cleanup
            return {
              rows: [
                { id: 'job_active', handler_type: 'single_task_1', is_timer: true, status: 'WAITING' },
                { id: 'job_orphan', handler_type: 'single_task_1', is_timer: true, status: 'WAITING' },
              ],
            };
          }
          if (sql.includes('DELETE FROM admin_sch_job')) {
            return { rowCount: 1 };
          }
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const jobSvcSingle = new JobReconciliationService(mockSinglePool, null, mockSchedShutdown, null, null);
  await jobSvcSingle.reconcileSingleTask('not_found_task');
  await jobSvcSingle.reconcileSingleTask('single_task_1');
  await assert.rejects(() => jobSvcSingle.reconcileSingleTask('err_task'), /RECON_FAIL/);

  // JobReconciliationService reconcile error rollback
  const mockReconcileErrPool = {
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT') && sql.includes('admin_sch_task_def')) {
          throw new Error('RECONCILE_TX_ERROR');
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const jobSvcErr = new JobReconciliationService(mockReconcileErrPool, null, mockSchedShutdown, null, null);
  await assert.rejects(
    () => jobSvcErr.reconcileDisabledPlugins([], []),
    /RECONCILE_TX_ERROR/,
  );

  // --- Deep Branch Coverage: PluginSchemaInstaller runtimeRole === schedulerRole ---
  await PluginSchemaInstaller.installPluginSchema(
    mockSinglePool,
    { pluginName: 'same_role_plugin', schemaSql: 'CREATE TABLE IF NOT EXISTS test_same (id text);' },
    { runtimeRole: 'app_user', schedulerRole: 'app_user' },
  );

  // --- Deep Branch Coverage: TenantContextService runAsSystem with invalid capability ---
  const mockSysPoolMismatch = {
    query: async (sql, params) => {
      return { rows: [{ session_id: 'sys_sess_1' }] };
    },
  };
  const tenantCtxSysMismatch = new TenantContextService(mockSysPoolMismatch, mockSysPoolMismatch);
  await assert.rejects(
    () => tenantCtxSysMismatch.runAsSystem('tenant_actual_diff', async () => {}, {
      workerCapability: { workerId: 'w1', tenantId: 'tenant_other', expiresAt: Date.now() + 100000, signature: 'bad_sig' },
    }),
    /系统执行身份必须提供合法的 Worker Capability 凭据/,
  );

  // TenantContextService runJobInUserContext / runJobInSystemContext with default pool fallback
  const mockJobPool = {
    query: async (sql) => {
      if (typeof sql === 'string') {
        if (sql.includes('fn_admin2_verify_job_execution')) {
          return { rows: [{ tenant_id: 't_job_1' }] };
        }
        if (sql.includes('fn_admin2_ensure_system_session')) {
          return { rows: [{ session_id: 'sys_sess_1' }] };
        }
        if (sql.includes('fn_admin2_is_session_active')) {
          return { rows: [{ active: true, is_active: true }] };
        }
      }
      return { rows: [] };
    },
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('fn_admin2_is_session_active')) {
          return { rows: [{ active: true, is_active: true }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  Object.setPrototypeOf(mockJobPool, pg.Pool.prototype);
  const tenantCtxNoSchedPool = new TenantContextService(mockJobPool, null);
  await runWithSecurityContext({ accountId: 'a1', sessionId: 'sess1', tenantId: 't_job_1' }, async () => {
    await tenantCtxNoSchedPool.runJobInUserContext(
      { jobId: 'j1', lockToken: 'tok1', tenantId: 't_job_1', tablePrefix: 'admin_sch_' },
      async (client) => {
        assert.ok(client);
      },
    );
  });
  await runWithSecurityContext(null, async () => {
    await tenantCtxNoSchedPool.runJobInSystemContext(
      { jobId: 'j1', lockToken: 'tok1', tenantId: 't_job_1', tablePrefix: 'admin_sch_' },
      async (client) => {
        assert.ok(client);
      },
    );
  });

  // JobReconciliationService onModuleInit with moduleRef and ensureDefault
  let ensureDefaultCalled = false;
  const mockTaskDefStore = {
    ensureDefault: async (def) => {
      ensureDefaultCalled = true;
    },
  };
  class TestJobClass {
    execute(ctx) {}
    afterExecute(ctx) {}
  }
  Reflect.defineMetadata('platform:job', {
    code: 'cron_job_1',
    cronOrRepeat: '0 0 * * *',
    remark: 'test remark',
    category: 'custom_cat',
    priority: 1,
  }, TestJobClass);

  class TestJobClassNoCron {
    execute(ctx) {}
  }
  Reflect.defineMetadata('platform:job', { code: 'job_no_cron' }, TestJobClassNoCron);

  const mockModRef = {
    get: (token) => token === TestJobClassNoCron ? new TestJobClassNoCron() : new TestJobClass(),
  };
  const mockExtPluginSvc = {
    getPlugins: () => [{
      name: 'plugin_with_jobs',
      jobs: [TestJobClass, TestJobClassNoCron],
    }],
  };
  const mockSchedInstance = {
    start: async () => {},
    stop: async () => {},
  };
  const mockJobFullPool = {
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string') {
          if (sql.includes('to_regclass')) {
            return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
          }
          if (sql.includes('SELECT version FROM')) {
            return { rows: [{ version: 5 }] };
          }
          if (sql.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_multi',
                app_module: 'plugin_with_jobs',
                handler_type: 'cron_job_1',
                cron_or_repeat: '0 0 * * *',
                is_active: true,
                handler_cfg: { plugin_missing: true },
              }],
            };
          }
          if (sql.includes('FROM admin_sch_job') && sql.includes('FOR UPDATE')) {
            return {
              rows: [{ id: 'job_1', status: 'READY', due_time: new Date().toISOString() }, { id: 'job_orphan_2', status: 'READY' }],
            };
          }
          if (sql.includes('DELETE FROM admin_sch_job')) {
            return { rowCount: 1 };
          }
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async (sql) => {
      if (typeof sql === 'string') {
        if (sql.includes('to_regclass')) {
          return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
        }
        if (sql.includes('SELECT version FROM')) {
          return { rows: [{ version: 5 }] };
        }
      }
      return { rows: [] };
    },
    end: async () => {},
  };
  registeredHandler = null;
  const mockRegistryBootstrap = {
    register: (h) => { registeredHandler = h; },
    types: () => ['cron_job_1'],
  };
  const jobSvcFull = new JobReconciliationService(
    mockJobFullPool,
    mockModRef,
    mockSchedInstance,
    mockRegistryBootstrap,
    mockExtPluginSvc,
    true,
  );
  await jobSvcFull.onApplicationBootstrap();
  if (registeredHandler) {
    await registeredHandler.execute({});
    if (registeredHandler.afterExecute) await registeredHandler.afterExecute({});
  }

  // onApplicationShutdown
  await jobSvcFull.onApplicationShutdown();

  // reconcileSingleTask with existingJobs > 1
  await jobSvcFull.reconcileSingleTask('task_multi');

  // ==========================================
  // Additional TenantContextService & PluginSchemaInstaller Edge Tests
  // ==========================================

  // 1. onModuleDestroy with customSchedulerPool and null schedulerPool (L1001)
  const tenantCtxCustomPools = new TenantContextService(mockJobPool, null, { isCustomPool: true, isCustomSchedulerPool: true });
  await tenantCtxCustomPools.onModuleDestroy();

  // 2. withSecurityContext with empty tenantId (L1113)
  const tenantCtxEmptyTid = new TenantContextService(mockJobPool, null);
  await runWithSecurityContext({ accountId: 'a1', sessionId: 'sess1', tenantId: '' }, async () => {
    await tenantCtxEmptyTid.withSecurityContext(undefined, async (db) => {});
  });

  // 3. runAsSystem when fn throws (L1368, L1371, L1383)
  const capFail = issueWorkerCapability('w_fail', 't_fail', 60000);
  await assert.rejects(
    () => tenantCtxEmptyTid.runAsSystem('t_fail', async () => { throw new Error('SYSTEM_FN_FAIL'); }, { workerCapability: capFail }),
    /SYSTEM_FN_FAIL/,
  );

  // 4. PluginSchemaInstaller edge branches: L330 roles is array, L361 other table name, L410 schedulerRole null, L538 is_trigger with schedulerRole, L546 overload fallback, L576 empty postSql
  const mockDdlClient = {
    query: async (sql, params) => {
      const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
      if (sqlText.includes('pg_policy')) {
        return { rows: [{ policyname: 'p1', roles: ['app_user'] }] };
      }
      if (sqlText.includes('information_schema.columns')) {
        return { rows: [{ column_name: 'tenant_id' }, { column_name: 'status' }, { column_name: 'lock_token' }] };
      }
      if (sqlText.includes('pg_proc')) {
        return {
          rows: [
            { proname: 'fn_trg', identity_args: '', is_trigger: true },
            { proname: 'fn_single', identity_args: 'int', is_trigger: false },
          ],
        };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const mockDdlPool = {
    connect: async () => mockDdlClient,
  };
  await PluginSchemaInstaller.installPluginSchema(
    mockDdlPool,
    {
      pluginName: 'edge_plugin',
      schemaSql: `
        CREATE TABLE IF NOT EXISTS test_non_sch_table (
          id varchar(36) PRIMARY KEY,
          tenant_id varchar(36) NOT NULL,
          status varchar(20),
          lock_token varchar(64)
        );
        CREATE OR REPLACE FUNCTION fn_trg() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;
        CREATE OR REPLACE FUNCTION fn_single(x int) RETURNS int AS $$ BEGIN RETURN x; END; $$ LANGUAGE plpgsql;
      `,
      functionGrants: {
        'fn_single': ['runtime', 'scheduler'],
      },
      postInstallSql: '   ',
    },
    { runtimeRole: 'app_user', schedulerRole: 'sch_user' },
  );

  // PluginSchemaInstaller without schedulerRole
  await PluginSchemaInstaller.installPluginSchema(
    mockDdlPool,
    {
      pluginName: 'no_sched_role_plugin',
      schemaSql: `
        CREATE TABLE IF NOT EXISTS test_plain_table (
          id varchar(36) PRIMARY KEY,
          tenant_id varchar(36) NOT NULL
        );
      `,
    },
    { runtimeRole: 'app_user', schedulerRole: null },
  );

  // TenantContextService withSecurityContext without tenantId (L1113)
  await runWithSecurityContext(
    { accountId: 'a1', sessionId: 'sess1', tokenType: 'access', tenantId: undefined },
    () => tenantCtxNoSchedPool.withSecurityContext(undefined, async (db) => {}),
  );
  await runWithSecurityContext(
    { accountId: 'a1', sessionId: 'sess1', tokenType: 'access', tenantId: 't1' },
    () => tenantCtxNoSchedPool.withSecurityContext(undefined, async (db) => {}),
  );

  // JobReconciliationService runNow without app_module and without handler_type (L567, L578)
  const mockPoolRunNowEdge = {
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT') && sql.includes('admin_sch_task_def')) {
        return {
          rows: [{
            code: 'task_no_mod',
            app_module: null,
            handler_type: null,
            enabled: true,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const jobSvcRunNowEdge = new JobReconciliationService(
    mockPoolRunNowEdge,
    null,
    null,
    { types: () => ['task_no_mod'] },
    null,
  );
  const runNowRes = await jobSvcRunNowEdge.runNow('task_no_mod', [], new Set(['task_no_mod']));
  assert.ok(runNowRes.jobId);

  // JobReconciliationService reconcileSingleTask with multiple existing jobs (L470, L471, L481)
  const mockPoolMultiJobs = {
    connect: async () => ({
      query: async (sql, params) => {
        if (typeof sql === 'string') {
          if (sql.includes('SELECT') && sql.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_multi',
                app_module: 'test-plugin',
                category: 'cat',
                priority: 1,
                enabled: true,
                handler_type: 'task_multi',
                cron_or_repeat: '*/5 * * * *',
                next_run_at: new Date().toISOString(),
              }],
            };
          }
          if (sql.includes('SELECT') && sql.includes('admin_sch_job')) {
            return {
              rows: [
                { id: 'job_active', handler_type: 'task_multi', is_timer: true, status: 'WAITING' },
                { id: 'job_orphan_1', handler_type: 'task_multi', is_timer: true, status: 'WAITING' },
                { id: 'job_orphan_2', handler_type: 'task_multi', is_timer: true, status: 'WAITING' },
              ],
            };
          }
          if (sql.includes('DELETE FROM admin_sch_job')) {
            return { rowCount: 2 };
          }
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const jobSvcMulti = new JobReconciliationService(mockPoolMultiJobs, null, null, null, null);
  await jobSvcMulti.reconcileSingleTask('task_multi');

  {
    // JobReconciliationService onApplicationShutdown (L166, L169)
    let schedStopped = false;
    let poolEnded = false;
    const mockSchedShutdown = { stop: async () => { schedStopped = true; } };
    const mockPoolShutdown = { end: async () => { poolEnded = true; } };
    const jobSvcShutdown = new JobReconciliationService(mockPoolShutdown, null, mockSchedShutdown, null, null, true);
    await jobSvcShutdown.onApplicationShutdown();
    assert.equal(schedStopped, true);
    assert.equal(poolEnded, true);

    // JobReconciliationService task with no handler_type and no app_module (L292, L293)
    const mockPoolReconcileNoMod = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('SELECT') && sql.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_bare',
                app_module: null,
                handler_type: null,
                enabled: true,
                cron_or_repeat: '*/10 * * * *',
              }],
            };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const jobSvcBare = new JobReconciliationService(mockPoolReconcileNoMod, null, null, null, null);
    await jobSvcBare.reconcileDisabledPlugins([], []);

    // TenantContextService withPluginSecurityContext with empty string tenantId (L1113)
    const mockPoolPluginSec = Object.create(pg.Pool.prototype);
    mockPoolPluginSec.connect = async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && (sql.includes('admin_internal_context_keys') || sql.includes('fn_admin2_set_security_context'))) {
          return { rows: [{ secret: 'test_sec_key_12345678901234567890', fn_admin2_set_security_context: true }] };
        }
        return { rows: [] };
      },
      release: () => {},
    });
    mockPoolPluginSec.query = async (sql) => {
      if (typeof sql === 'string' && sql.includes('admin_internal_context_keys')) {
        return { rows: [{ secret: 'test_sec_key_12345678901234567890' }] };
      }
      return { rows: [] };
    };
    mockPoolPluginSec.end = async () => {};
    const tenantCtxPluginSec = new TenantContextService(mockPoolPluginSec, mockPoolPluginSec);
    await runWithSecurityContext(
      { accountId: 'acc1', sessionId: 'sess1', tenantId: 't_current' },
      () => tenantCtxPluginSec.withPluginSecurityContext('', async (client) => {
        assert.ok(client);
      }),
    );
    await runWithSecurityContext(
      { accountId: 'acc1', sessionId: 'sess1', tenantId: undefined },
      () => tenantCtxPluginSec.withPluginSecurityContext('', async (client) => {
        assert.ok(client);
      }),
    );

    // PluginSchemaInstaller roles non-array & scheduler table edge branches (L169, L330, L361, L410, L487, L538, L548, L559)
    const installerMockPool = {
      connect: async () => ({
        query: async (sql, params) => {
          if (typeof sql === 'string') {
            if (sql.includes('information_schema.tables')) {
              return { rows: [{ table_name: 'bpm_job_ref' }] }; // L361: does not match _sch_, triggers fallback prefix
            }
            if (sql.includes('pg_policy')) {
              return {
                rows: [
                  { policyname: 'p_custom', roles: ['app_user'] }, // L330 row.roles is array
                ],
              };
            }
            if (sql.includes('pg_class') && sql.includes('relkind = \'S\'')) {
              return { rows: [{ sequence_name: 'seq_sch_tbl' }] }; // L487: sequence on scheduler table
            }
            if (sql.includes('information_schema.columns')) {
              return {
                rows: [
                  { column_name: 'tenant_id' },
                  { column_name: 'status' },
                  { column_name: 'lock_token' },
                ],
              };
            }
            if (sql.includes('pg_proc')) {
              return {
                rows: [
                  { proname: 'fn_trig', identity_args: '', is_trigger: true }, // L538 trigger with schedulerRole
                  { proname: 'fn_overload', identity_args: 'p_arg text', is_trigger: false }, // L548 overload
                ],
              };
            }
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    await PluginSchemaInstaller.installPluginSchema(
      installerMockPool,
      {
        pluginName: 'test_installer_edge',
        targetSchema: 'public',
        schemaSql: `
          CREATE TABLE IF NOT EXISTS "bpm_job_ref" (
            id text PRIMARY KEY,
            tenant_id text NOT NULL,
            status text,
            lock_token text
          );
          CREATE OR REPLACE FUNCTION fn_trig() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;
          CREATE OR REPLACE FUNCTION fn_overload(p_arg text) RETURNS text AS $$ BEGIN RETURN p_arg; END; $$ LANGUAGE plpgsql;
        `,
        functionGrants: {
          fn_overload: ['runtime', 'scheduler'], // L546, L548 base name match for unique overload
        },
      },
      {
        runtimeRole: 'app_user',
        schedulerRole: 'app_scheduler', // L410, L487, L538, L559
        ownerRole: 'admin_owner',
      },
    );

    // JobReconciliationService onApplicationBootstrap & reconcileSingleTask remaining branches
    const mockTaskDefStore = {
      ensureDefault: async () => {},
    };
    const mockModuleRefBootstrap = {
      get: (token) => {
        if (typeof token === 'string' && token.includes('TaskDefStore')) {
          return mockTaskDefStore;
        }
        return {
          execute: async () => {},
        };
      },
    };
    class Job1 { execute() {} }
    Reflect.defineMetadata('gocats:platform-job-meta', {
      code: 'job_full_meta',
      cronOrRepeat: '*/5 * * * *',
      remark: 'Remark',
      category: 'cat',
      priority: 1,
    }, Job1);

    class Job2 { execute() {} afterExecute() {} }
    Reflect.defineMetadata('gocats:platform-job-meta', {
      code: 'job_fallback_meta',
      cronOrRepeat: '0 * * * *',
    }, Job2);

    const mockPluginBootstrap = {
      name: 'plugin_recon_boot',
      jobs: [Job1, Job2],
    };
    const mockRegistryBootstrap = {
      register: () => {},
    };
    const mockPluginExtBootstrap = {
      getPlugins: () => [mockPluginBootstrap],
      onPluginLifecycle: () => {},
    };
    const mockPoolBootstrap = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('to_regclass')) {
            return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
          }
          if (s.includes('SELECT version FROM')) {
            return { rows: [{ version: 5 }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async (sql) => {
        const s = typeof sql === 'string' ? sql : sql?.text || '';
        if (s.includes('to_regclass')) {
          return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
        }
        if (s.includes('SELECT version FROM')) {
          return { rows: [{ version: 5 }] };
        }
        return { rows: [] };
      },
    };
    const mockSchedBootstrap = {
      start: async () => {},
      stop: async () => { throw new Error('STOP_FAIL'); },
    };
    const jobSvcBootstrap = new JobReconciliationService(
      mockPoolBootstrap,
      mockModuleRefBootstrap,
      mockSchedBootstrap,
      mockRegistryBootstrap,
      mockPluginExtBootstrap,
      true,
    );
    await jobSvcBootstrap.onApplicationBootstrap();
    await jobSvcBootstrap.onApplicationShutdown();

    // ReconcileSingleTask with existingJobs.length > 1 (L470, L481) and null priority/category/app_module (L429, L461, L463, L509, L511)
    let orphanStep = 0;
    const mockPoolOrphanJobs = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          orphanStep++;
          if (s.includes('SELECT') && s.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_orphan_test',
                enabled: true,
                cron_or_repeat: '*/5 * * * *',
                priority: null, // L429, L461, L509 null fallbacks
                category: null,
                app_module: null, // L463, L511 null fallbacks
              }],
            };
          }
          if (s.includes('SELECT') && s.includes('admin_sch_job')) {
            return {
              rows: [
                { id: 'j_active', handler_type: 'task_orphan_test', status: 'READY', is_timer: true },
                { id: 'j_extra', handler_type: 'task_orphan_test', status: 'WAITING', is_timer: true },
              ],
            };
          }
          if (s.includes('DELETE FROM admin_sch_job')) {
            return { rowCount: 1 }; // L471, L481
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const mockRegistryWithTypes = {
      types: () => ['task_orphan_test', 'task_insert_test', 'task_locked_test'],
    };
    const jobSvcOrphan = new JobReconciliationService(mockPoolOrphanJobs, null, null, mockRegistryWithTypes, null);
    await jobSvcOrphan.reconcileSingleTask('task_orphan_test');

    // Case 1: 0 existing jobs -> INSERT branch (L487-518)
    const mockPoolNoJobs = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('SELECT') && s.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_insert_test',
                enabled: true,
                cron_or_repeat: '*/5 * * * *',
                priority: null,
                category: null,
                app_module: null,
              }],
            };
          }
          if (s.includes('SELECT') && s.includes('admin_sch_job')) return { rows: [] };
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const jobSvcInsert = new JobReconciliationService(mockPoolNoJobs, null, null, mockRegistryWithTypes, null);
    await jobSvcInsert.reconcileSingleTask('task_insert_test');

    // Case 2: 1 job with LOCKED status -> UPDATE branch (L420-438)
    const mockPoolLockedJob = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('SELECT') && s.includes('admin_sch_task_def')) {
            return {
              rows: [{
                code: 'task_locked_test',
                enabled: true,
                cron_or_repeat: '*/5 * * * *',
                priority: null,
                category: null,
                app_module: null,
              }],
            };
          }
          if (s.includes('SELECT') && s.includes('admin_sch_job')) {
            return {
              rows: [{ id: 'j_locked', status: 'LOCKED', lock_until: new Date(Date.now() + 60000).toISOString(), is_timer: true, handler_type: 'task_locked_test' }],
            };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const jobSvcLocked = new JobReconciliationService(mockPoolLockedJob, null, null, mockRegistryWithTypes, null);
    await jobSvcLocked.reconcileSingleTask('task_locked_test');
  }

  console.log('✓ TenantContextService & Schema Verification edge branches passed');
}
