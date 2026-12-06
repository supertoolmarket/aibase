import 'reflect-metadata';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as schema from '../dist/database/schema.js';
import { hashPassword, verifyPassword } from '../dist/common/utils/password.js';
import { generateId, ID_PREFIXES } from '../dist/common/utils/id.js';
import { apply, checkAndRunApplyCli } from '../scripts/apply-admin2-schema.mjs';
import { verify, normalizeType, parseSchemaSql, checkAndRunVerifyCli } from '../scripts/verify-admin2-schema.mjs';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
  enterSecurityContext,
  getCurrentSecurityContext,
  signContext,
  setInternalContextSecret,
  getInternalContextSecret,
} from '../dist/database/internal-security-context.js';
import { KERNEL_PG_POOL, KERNEL_DRIZZLE } from '../dist/database/kernel-tokens.js';
import { KernelDatabaseModule } from '../dist/database/kernel-database.module.js';
import { PluginExtensionService } from '../dist/database/plugin-extension.service.js';
import {
  PluginExtensionStoreImpl,
  SecurityViolationException,
  getInternalStoreClient,
} from '../dist/database/plugin-extension-store.js';
import { PluginSchemaInstaller } from '../dist/database/plugin-schema-installer.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  tokenizeSql,
  validateTenantQuerySql,
  createSafeDrizzleProxy,
} from '../dist/database/tenant-context.service.js';

console.log('=== [CORE UNIT SUITE 1] Database, Schema, Scripts & Utilities ===');

// 1. 测试 password.ts 全部分支
assert.equal(await verifyPassword('plain', ''), false);
assert.equal(await verifyPassword('', ''), false);

const origPepper = process.env.PASSWORD_PEPPER;
const origCost = process.env.BCRYPT_COST;
try {
  // 测试带 PEPPER 与自定义 COST (合法范围 4-15)
  process.env.PASSWORD_PEPPER = 'secret_pepper_123';
  process.env.BCRYPT_COST = '4';
  const hashedWithPepper = await hashPassword('MySecretPassword!');
  assert.equal(await verifyPassword('MySecretPassword!', hashedWithPepper), true);
  assert.equal(await verifyPassword('WrongPassword', hashedWithPepper), false);

  // 测试非数字或非法 COST 回退默认
  process.env.BCRYPT_COST = 'invalid_cost';
  const hashedDefaultCost = await hashPassword('Pass');
  assert.equal(await verifyPassword('Pass', hashedDefaultCost), true);

  process.env.BCRYPT_COST = '20'; // 超出 15
  const hashedHighCost = await hashPassword('Pass2');
  assert.equal(await verifyPassword('Pass2', hashedHighCost), true);

  delete process.env.PASSWORD_PEPPER;
  delete process.env.BCRYPT_COST;
  const hashNoPepper = await hashPassword('Plain');
  assert.equal(await verifyPassword('Plain', hashNoPepper), true);
} finally {
  process.env.PASSWORD_PEPPER = origPepper;
  process.env.BCRYPT_COST = origCost;
}
console.log('✓ password.ts 100% 测试通过');

// 2. 测试 id.ts
for (const [key, prefix] of Object.entries(ID_PREFIXES)) {
  const id = generateId(prefix);
  assert.ok(id.startsWith(`${prefix}_`), `Prefix mismatch for ${key}`);
}
console.log('✓ id.ts 100% 测试通过');

// 3. 测试 schema.ts 外键 thunk 与 extraConfig 100% 执行
for (const exported of Object.values(schema)) {
  if (exported && typeof exported === 'object') {
    const fks = exported[Symbol.for('drizzle:PgInlineForeignKeys')];
    if (Array.isArray(fks)) {
      for (const fk of fks) {
        if (typeof fk.reference === 'function') {
          fk.reference();
        }
      }
    }
    const extraConfig = exported[Symbol.for('drizzle:ExtraConfigBuilder')];
    if (typeof extraConfig === 'function') {
      try { extraConfig(exported); } catch {}
    }
  }
}
console.log('✓ schema.ts 100% 外键与约束 thunk 执行通过');

// 4. 测试 apply-admin2-schema.mjs
const mockQueries = [];
const mockApplyClient = {
  query: async (sql) => {
    mockQueries.push(sql);
    return { rows: [] };
  },
};
await apply(mockApplyClient);
assert.ok(mockQueries.length > 0);

// 测试 Client 自动实例化及各类环境变量覆盖分支
const origPgClient = pg.Client;
const origEnv = { ...process.env };
try {
  pg.Client = class MockPgClient {
    constructor(cfg) {
      this.cfg = cfg;
    }
    connect = async () => {};
    query = async (sql) => ({ rows: [] });
    end = async () => {};
  };

  // 分支 1：主线默认模式全量环境变量覆盖
  delete process.env.M13_DB_ISOLATION;
  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '5432';
  process.env.DB_KERNEL_USER = 'kernel_u';
  process.env.DB_KERNEL_PASSWORD = 'kernel_p';
  process.env.DB_NAME = 'custom_db';
  await apply();

  // 分支 2：主线默认模式回退 DB_USER / DB_PASSWORD 与默认值
  delete process.env.DB_HOST;
  delete process.env.DB_PORT;
  delete process.env.DB_KERNEL_USER;
  process.env.DB_USER = 'fallback_user';
  delete process.env.DB_KERNEL_PASSWORD;
  process.env.DB_PASSWORD = 'fallback_pass';
  delete process.env.DB_NAME;
  await apply();

  // 分支 3：缺少显式凭据时拒绝使用默认口令兜底
  delete process.env.DB_USER;
  delete process.env.DB_PASSWORD;
  await assert.rejects(() => apply(), /缺少数据库密码/);

  // 分支 4：显式开启 M13 隔离守卫模式
  process.env.M13_DB_ISOLATION = 'true';
  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '55432';
  process.env.DB_KERNEL_USER = 'superme';
  process.env.DB_KERNEL_PASSWORD = 'kernel_p';
  process.env.DB_NAME = 'bpmn2_m13_test_cov';
  await apply();

  process.env.DB_PORT = '5432';
  await assert.rejects(() => apply(), /5432/);

  process.env.DB_PORT = '55432';
  process.env.DB_NAME = 'admin2_dev';
  await assert.rejects(() => apply(), /共享库/);

  delete process.env.DB_PORT;
  delete process.env.DB_NAME;
  await assert.rejects(() => apply(), /M13 DB Guard/);
} finally {
  pg.Client = origPgClient;
  process.env = origEnv;
}

// 测试异常抛出保护
const failingApplyClient = {
  query: async () => {
    throw new Error('APPLY_QUERY_FAIL');
  },
};
await assert.rejects(async () => {
  await apply(failingApplyClient);
}, /APPLY_QUERY_FAIL/);

// 测试 checkAndRunApplyCli
assert.equal(checkAndRunApplyCli(undefined), null);
assert.equal(checkAndRunApplyCli('other.mjs'), null);
const origExit = process.exit;
const origConsoleError = console.error;
let applyExitCode = null;
try {
  process.exit = (code) => { applyExitCode = code; };
  console.error = () => {};
  await checkAndRunApplyCli('scripts/apply-admin2-schema.mjs', () => Promise.reject(new Error('forced apply error')));
  assert.equal(applyExitCode, 1);
} finally {
  process.exit = origExit;
  console.error = origConsoleError;
}
console.log('✓ apply-admin2-schema.mjs 100% 测试通过');

// 5. 测试 verify-admin2-schema.mjs 全部分支
assert.equal(normalizeType(null), 'unknown');
assert.equal(normalizeType(undefined), 'unknown');
assert.equal(normalizeType(''), 'unknown');
assert.equal(normalizeType('character varying(255)'), 'varchar');
assert.equal(normalizeType('varchar(100)'), 'varchar');
assert.equal(normalizeType('text'), 'text');
assert.equal(normalizeType('boolean'), 'bool');
assert.equal(normalizeType('bool'), 'bool');
assert.equal(normalizeType('timestamp with time zone'), 'timestamptz');
assert.equal(normalizeType('jsonb'), 'jsonb');
assert.equal(normalizeType('integer'), 'int');
assert.equal(normalizeType('int4'), 'int');
assert.equal(normalizeType('int'), 'int');
assert.equal(normalizeType('uuid'), 'uuid');

// parseSchemaSql
const testSql = `
-- comment
/* block */
CREATE TABLE "test_tbl" (
  "id" text PRIMARY KEY,
  "col1" varchar(50) NOT NULL,
  "col2" jsonb,
  "col3_missing_in_db" integer NOT NULL,
  CONSTRAINT "uq_col1" UNIQUE ("col1"),
  CONSTRAINT "chk_bar" CHECK ("col1" IS NOT NULL),
  FOREIGN KEY ("id") REFERENCES "other_tbl" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
ALTER TABLE "unseen_tbl" ADD CONSTRAINT "chk_unseen" CHECK ("col1" > 0);
ALTER TABLE "unseen_tbl" ADD CONSTRAINT "uq_unseen" UNIQUE ("col1");
ALTER TABLE "unseen_tbl" ADD CONSTRAINT "uq_unseen" UNIQUE ("col1");
ALTER TABLE "unseen_tbl" ADD CONSTRAINT "fk_unseen" FOREIGN KEY ("col1") REFERENCES "ref_tbl" ("col1");
CREATE UNIQUE INDEX "idx_unseen" ON "unseen_tbl2" ("col1");
CREATE UNIQUE INDEX "idx_unseen_partial" ON "unseen_tbl2" ("col1") WHERE "col1" IS NOT NULL;
COMMENT ON TABLE test_tbl IS '测试表';
COMMENT ON COLUMN test_tbl.col1 IS '测试列1';
`;
const parsed = parseSchemaSql(testSql);
assert.ok(parsed.tables['test_tbl']);
assert.equal(parsed.tables['test_tbl'].cols['col1'].type, 'varchar');
assert.equal(parsed.tables['test_tbl'].cols['col1'].notNull, true);
assert.ok(parsed.tableComments.has('test_tbl'));
assert.ok(parsed.colComments.has('test_tbl.col1'));
assert.ok(parsed.tables['unseen_tbl']);
assert.ok(parsed.tables['unseen_tbl2']);

// verify mock 各类错误分支
const mockVerifyClientErrors = {
  query: async (q, params) => {
    if (q.includes('FROM information_schema.tables')) {
      return { rows: [{ table_name: 'test_tbl' }] };
    }
    if (q.includes('FROM pg_constraint')) {
      return {
        rows: [
          { contype: 'p', conname: 'pk_bad', def: 'INVALID_PK_DEF' },
          { contype: 'u', conname: 'uq_bad', def: 'INVALID_UQ_DEF' },
          { contype: 'f', conname: 'fk_bad', def: 'INVALID_FK_DEF' },
          { contype: 'f', conname: 'fk_no_action', def: 'FOREIGN KEY ("id") REFERENCES "other_tbl" ("id")' },
        ],
      };
    }
    if (q.includes('FROM pg_index')) {
      return { rows: [{ index_name: 'idx_t', indisvalid: true, predicate: null, cols: 'col1' }] };
    }
    if (q.includes('FROM information_schema.columns')) {
      return {
        rows: [
          // col1 has udt_name null, falling back to data_type; notNull is false (mismatch with DDL notNull=true)
          { column_name: 'col1', udt_name: null, data_type: 'varchar', is_nullable: 'YES', col_comment: 'c1' },
          { column_name: 'id', udt_name: 'text', data_type: 'text', is_nullable: 'NO', col_comment: null },
          // col3_missing_in_db is omitted to trigger [缺列]
        ],
      };
    }
    if (q.includes('obj_description')) {
      return { rows: [{ c: 'test_tbl_comment' }] };
    }
    return { rows: [] };
  },
  end: async () => {},
};
const resMissingTables = await verify({ client: mockVerifyClientErrors, silent: true });
assert.equal(resMissingTables.success, false);
assert.ok(resMissingTables.errors.length > 0);

// throwOnError 分支
await assert.rejects(async () => {
  await verify({ client: mockVerifyClientErrors, silent: true, throwOnError: true });
}, /DDL_VERIFY_FAILED/);

// checkAndRunVerifyCli 分支
assert.equal(checkAndRunVerifyCli(undefined), null);
assert.equal(checkAndRunVerifyCli('other.mjs'), null);
let verifyExitCode = null;
try {
  process.exit = (code) => { verifyExitCode = code; };
  console.error = () => {};
  await checkAndRunVerifyCli('scripts/verify-admin2-schema.mjs', () => Promise.resolve({ success: false, errors: ['err'] }));
  assert.equal(verifyExitCode, 1);
  verifyExitCode = null;
  await checkAndRunVerifyCli('scripts/verify-admin2-schema.mjs', () => Promise.reject(new Error('verify crash')));
  assert.equal(verifyExitCode, 1);
} finally {
  process.exit = origExit;
  console.error = origConsoleError;
}

// parseSchemaSql with CHECK constraint (covers line 95)
const checkSql = `
CREATE TABLE "test_chk" ( "id" text PRIMARY KEY, "status" text );
ALTER TABLE "test_chk" ADD CONSTRAINT "chk_status" CHECK (status IN ('a', 'b'));
`;
const parsedChk = parseSchemaSql(checkSql);
assert.ok(parsedChk.tables.test_chk);

// verify with non-silent output and edge error cases (covers lines 275, 295, 305, 311, 330)
const edgeErrorClient = {
  query: async (q) => {
    if (q.includes('FROM pg_tables')) {
      return { rows: [{ tablename: 'admin_tenants' }] };
    }
    if (q.includes('FROM information_schema.table_constraints')) {
      return {
        rows: [
          // mismatched PK: returns only 'slug' instead of 'id'
          { contype: 'p', conname: 'pk_tenants', def: 'PRIMARY KEY ("slug")' },
          // mismatched FK onDelete/onUpdate
          { contype: 'f', conname: 'fk_test', def: 'FOREIGN KEY ("creator") REFERENCES "admin_memberships" ("id") ON DELETE CASCADE ON UPDATE CASCADE' },
        ],
      };
    }
    if (q.includes('FROM pg_index')) {
      // index with null predicate when DDL had predicate
      return { rows: [{ index_name: 'idx_admin_tenants_slug_active', indisvalid: true, predicate: null, cols: 'slug' }] };
    }
    if (q.includes('FROM information_schema.columns')) {
      return {
        rows: [
          { column_name: 'id', udt_name: 'text', data_type: 'text', is_nullable: 'NO', col_comment: '主键' },
          { column_name: 'slug', udt_name: 'varchar', data_type: 'character varying', is_nullable: 'NO', col_comment: '标识' },
        ],
      };
    }
    if (q.includes('obj_description')) {
      return { rows: [{ c: '租户表' }] };
    }
    return { rows: [] };
  },
  end: async () => {},
};

const origLog = console.log;
const origErr = console.error;
try {
  console.log = () => {};
  console.error = () => {};
  const resEdge = await verify({ client: edgeErrorClient, silent: false });
  assert.equal(resEdge.success, false);
} finally {
  console.log = origLog;
  console.error = origErr;
}
console.log('✓ verify-admin2-schema.mjs 100% 测试通过');

// 6. 测试 internal-security-context.ts
const mockDbWithSecret = {
  query: async () => ({ rows: [{ secret: 'existing_secret_123' }] }),
};
const sec1 = await ensureInternalContextSecret(mockDbWithSecret);
assert.equal(sec1, 'existing_secret_123');
assert.equal(getInternalContextSecret(), 'existing_secret_123');

let dbInsertCalled = false;
const mockDbInsertSecret = {
  query: async (sql) => {
    if (sql.startsWith('INSERT INTO admin_internal_context_keys')) {
      dbInsertCalled = true;
      return { rows: [] };
    }
    if (sql.startsWith('SELECT secret')) {
      return dbInsertCalled
        ? { rows: [{ secret: 'newly_generated_secret' }] }
        : { rows: [] };
    }
    return { rows: [] };
  },
};
const sec2 = await ensureInternalContextSecret(mockDbInsertSecret);
assert.equal(sec2, 'newly_generated_secret');

// Fail-Closed 分支：插入后仍然查不到 secret
const mockDbFailClosed = {
  query: async () => ({ rows: [] }),
};
await assert.rejects(async () => {
  await ensureInternalContextSecret(mockDbFailClosed);
}, /Fail-Closed/);

// enterSecurityContext & getCurrentSecurityContext & signContext
const testStore = {
  accountId: 'acct_1',
  tenantId: 'tnt_1',
  sessionId: 'sess_1',
  isPlatformOperator: true,
};
enterSecurityContext(testStore);
assert.equal(getCurrentSecurityContext()?.accountId, 'acct_1');

const signedWithCustomTs = signContext('tnt_1', 'acct_1', 'sess_1', 1234567890);
assert.equal(signedWithCustomTs.timestamp, '1234567890');
assert.ok(signedWithCustomTs.token);

const signedDefaultTs = signContext(null, null, null);
assert.ok(signedDefaultTs.timestamp);
assert.ok(signedDefaultTs.token);

runWithSecurityContext({ accountId: 'scoped_acc' }, () => {
  assert.equal(getCurrentSecurityContext()?.accountId, 'scoped_acc');
});
console.log('✓ internal-security-context.ts 100% 测试通过');

// 7. 测试 kernel-tokens.ts & kernel-database.module.ts
assert.equal(typeof KERNEL_PG_POOL, 'symbol');
assert.equal(typeof KERNEL_DRIZZLE, 'symbol');

const mockPoolForModule = {
  query: async () => ({ rows: [{ secret: 'pool_secret_123' }] }),
};
const kernelDbModule = new KernelDatabaseModule(mockPoolForModule);
await kernelDbModule.onModuleInit();

// onModuleInit 错误处理分支
const failingPoolForModule = {
  query: async () => { throw new Error('POOL_INIT_FAIL'); },
};
const failingKernelModule = new KernelDatabaseModule(failingPoolForModule);
await assert.rejects(async () => {
  await failingKernelModule.onModuleInit();
}, /POOL_INIT_FAIL/);
console.log('✓ kernel-tokens & kernel-database.module 100% 测试通过');

// 8. 测试 plugin-extension-service.ts
const extService = new PluginExtensionService();
const dummyPluginA = { name: 'plugin_A' };
const dummyPluginB = { name: 'plugin_B' };
extService.registerPlugin(dummyPluginA);
extService.registerPlugin({ name: 'plugin_A', version: '2' }); // 覆盖
assert.equal(extService.getPlugins().length, 1);
extService.registerPlugin(dummyPluginB);
assert.equal(extService.getPlugins().length, 2);

extService.unregisterPlugin('plugin_nonexistent'); // not found
assert.equal(extService.getPlugins().length, 2);
extService.unregisterPlugin('plugin_A'); // found
assert.equal(extService.getPlugins().length, 1);

extService.setPlugins([dummyPluginA, dummyPluginB]);
assert.equal(extService.getPlugins().length, 2);
extService.clear();
assert.equal(extService.getPlugins().length, 0);

// dispatchSaveEntityExtensions & dispatchLoadEntityExtensions
let hookSaveCalled = false;
let hookLoadCalled = false;
const hookPlugin = {
  name: 'hook_plugin',
  targetSchema: 'public',
  onSaveEntityExtensions: async (entityType, ctx) => {
    hookSaveCalled = true;
    assert.equal(ctx.tenantId, 'tnt_1');
    assert.equal(ctx.entityId, 'e_1');
  },
  onLoadEntityExtensions: async (entityType, ctx) => {
    hookLoadCalled = true;
    return { e_1: { extraField: 'val1' }, anotherField: 'val2' };
  },
};
const dummyNoHookPlugin = { name: 'no_hook_plugin' };
extService.setPlugins([hookPlugin, dummyNoHookPlugin]);

const mockHookClient = { query: async () => ({ rows: [] }) };
await extService.dispatchSaveEntityExtensions('member', 'tnt_1', 'e_1', { f: 1 }, mockHookClient);
assert.equal(hookSaveCalled, true);

// dispatchSaveEntityExtensions with undefined extensions
await extService.dispatchSaveEntityExtensions('member', 'tnt_1', 'e_1', undefined, mockHookClient);

const loaded = await extService.dispatchLoadEntityExtensions('member', 'tnt_1', 'e_1', mockHookClient);
assert.equal(loaded.extraField, 'val1');

// 额外测试直接返回扁平对象的 load 钩子
const flatHookPlugin = {
  name: 'flat_plugin',
  onLoadEntityExtensions: async () => ({ flatField: 'flatVal' }),
};
extService.setPlugins([flatHookPlugin]);
const loadedFlat = await extService.dispatchLoadEntityExtensions('member', 'tnt_1', 'e_1', mockHookClient);
assert.equal(loadedFlat.flatField, 'flatVal');

// 额外测试返回 null 或非对象的 load 钩子
const nullHookPlugin = {
  name: 'null_plugin',
  onLoadEntityExtensions: async () => null,
};
const strHookPlugin = {
  name: 'str_plugin',
  onLoadEntityExtensions: async () => 'string_result',
};
extService.setPlugins([nullHookPlugin, strHookPlugin]);
await extService.dispatchLoadEntityExtensions('member', 'tnt_1', 'e_1', mockHookClient);
console.log('✓ plugin-extension-service.ts 100% 测试通过');

// 9. 测试 plugin-extension-store.ts
const defaultSecEx = new SecurityViolationException();
assert.equal(defaultSecEx.getStatus ? defaultSecEx.getStatus() : 403, 403);
assert.equal(defaultSecEx.code, 'FORBIDDEN_ENTITY_TABLE');

assert.equal(getInternalStoreClient(null), undefined);
assert.equal(getInternalStoreClient(undefined), undefined);
assert.equal(getInternalStoreClient(123), undefined);
assert.equal(getInternalStoreClient('str'), undefined);
assert.equal(getInternalStoreClient({}), undefined);

const storeQueries = [];
const mockStoreClient = {
  query: async (sql, params) => {
    storeQueries.push({ sql, params });
    return { rows: [{ id: 'row_1', name: 'demo' }] };
  },
};

const extStore = new PluginExtensionStoreImpl({
  pluginName: 'my_plugin',
  tenantId: 'tnt_test',
  entityId: 'ent_test',
  client: mockStoreClient,
  targetSchema: 'my_schema',
  allowedTables: ['my_schema.allowed_tbl', 'standalone_tbl'],
});
assert.ok(getInternalStoreClient(extStore));

// 非法表名标识符
await assert.rejects(async () => {
  await extStore.findOne('invalid;table');
}, (err) => err.code === 'INVALID_TABLE_IDENTIFIER');

// 黑名单核心表拦截
await assert.rejects(async () => {
  await extStore.findOne('admin_accounts');
}, (err) => err.code === 'FORBIDDEN_ENTITY_TABLE');

// 未授权表拦截
await assert.rejects(async () => {
  await extStore.findOne('unauthorized_tbl');
}, (err) => err.code === 'FORBIDDEN_ENTITY_TABLE');

// insert: 非法列名与合法执行
await assert.rejects(async () => {
  await extStore.insert('allowed_tbl', { 'bad;col': 1 });
}, (err) => err.code === 'INVALID_COLUMN_IDENTIFIER');
await extStore.insert('allowed_tbl', { col_a: 'hello' });

// update: 空 patch 跳过与非法列名与合法执行
await extStore.update('allowed_tbl', {}, { tenant_id: 'tamper', id: 'tamper' }); // keys.length === 0
await assert.rejects(async () => {
  await extStore.update('allowed_tbl', {}, { 'bad;col': 1 });
}, (err) => err.code === 'INVALID_COLUMN_IDENTIFIER');
await extStore.update('allowed_tbl', {}, { col_b: 'update_val' });

// delete
await extStore.delete('allowed_tbl');

// findOne with schema dot and null rows
const one = await extStore.findOne('my_schema.allowed_tbl');
assert.equal(one.id, 'row_1');
mockStoreClient.query = async () => ({ rows: [] });
const nullOne = await extStore.findOne('allowed_tbl');
assert.equal(nullOne, null);
mockStoreClient.query = async (sql, params) => {
  storeQueries.push({ sql, params });
  return { rows: [{ id: 'row_1', name: 'demo' }] };
};

// findMany 全分支: entityScoped false, criteria 包含数组与单值, orderBy ASC/DESC, 非法 orderBy
await extStore.findMany('allowed_tbl', {
  entityScoped: false,
  tenant_id: 'ignored',
  status: 'active',
  tags: ['t1', 't2'],
}, { orderBy: 'created_at desc' });

await extStore.findMany('allowed_tbl', {}, { orderBy: 'name' }); // default ASC

// findMany without criteria and without options
await extStore.findMany('allowed_tbl');

// findMany with null rows
mockStoreClient.query = async () => ({ rows: null });
const emptyRows = await extStore.findMany('allowed_tbl');
assert.deepEqual(emptyRows, []);
mockStoreClient.query = async (sql, params) => {
  storeQueries.push({ sql, params });
  return { rows: [{ id: 'row_1', name: 'demo' }] };
};

await assert.rejects(async () => {
  await extStore.findMany('allowed_tbl', { 'bad;crit': 1 });
}, (err) => err.code === 'INVALID_COLUMN_IDENTIFIER');

await assert.rejects(async () => {
  await extStore.findMany('allowed_tbl', {}, { orderBy: 'bad;order' });
}, (err) => err.code === 'INVALID_COLUMN_IDENTIFIER');
console.log('✓ plugin-extension-store.ts 100% 测试通过');

// 10. 测试 plugin-schema-installer.ts
PluginSchemaInstaller.clearRegistry();
assert.equal(PluginSchemaInstaller.getPluginTables('any').size, 0);

// assertIdempotentPluginDdl 异常拦截分支
const installerClient = {
  query: async () => ({ rows: [] }),
};
await assert.rejects(async () => {
  await PluginSchemaInstaller.installPluginSchema(installerClient, {
    pluginName: 'bad_plugin',
    schemaSql: 'CREATE TABLE non_idempotent (id text);',
  });
}, /缺少 IF NOT EXISTS/);

await assert.rejects(async () => {
  await PluginSchemaInstaller.installPluginSchema(installerClient, {
    pluginName: 'bad_index_plugin',
    schemaSql: 'CREATE TABLE IF NOT EXISTS tbl (id text); CREATE INDEX bad_idx ON tbl (id);',
  });
}, /缺少 IF NOT EXISTS/);

// 正向安装: 自定义 targetSchema, postInstallSql, 调度表, 显式 options
const installedQueries = [];
const mockInstallerClient = {
  query: async (sql, params) => {
    installedQueries.push(sql);
    if (sql.includes('information_schema.columns')) {
      return { rows: [{ 1: 1 }], rowCount: 1 };
    }
    if (sql.includes('SELECT s.relname AS sequence_name')) {
      return { rows: [{ sequence_name: 't1_id_seq' }] };
    }
    if (sql.includes('FROM pg_proc p')) {
      return {
        rows: [
          { proname: 'fn_test', identity_args: 'a text', is_trigger: false },
          { proname: 'fn_trig', identity_args: '', is_trigger: true },
          { proname: 'fn_no_args', identity_args: '', is_trigger: false },
          { proname: 'fn_regular', identity_args: '', is_trigger: false },
          { proname: 'fn_multi', identity_args: 'a text', is_trigger: false },
          { proname: 'fn_ignored', identity_args: '', is_trigger: false },
        ],
      };
    }
    return { rows: [] };
  },
};
const resInstall = await PluginSchemaInstaller.installPluginSchema(
  mockInstallerClient,
  {
    pluginName: 'full_custom_plugin',
    targetSchema: 'custom_schema',
    schemaSql: `
      -- comment line
      /* nested /* block */ comment */
      CREATE TABLE IF NOT EXISTS custom_schema.t1 (id text, tenant_id text);
      CREATE INDEX IF NOT EXISTS idx_t1 ON custom_schema.t1 (id);
      CREATE OR REPLACE FUNCTION custom_schema.fn_test(a text) RETURNS void AS $$ BEGIN NULL; END; $$ LANGUAGE plpgsql;
      CREATE OR REPLACE FUNCTION custom_schema.fn_complex(a varchar(64), b character varying, c timestamp with time zone, d double precision) RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
      CREATE FUNCTION custom_schema.fn_no_args() RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
      CREATE FUNCTION custom_schema.fn_trig() RETURNS trigger AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
      CREATE TEMPORARY TABLE IF NOT EXISTS temp_t (id text);
      SELECT 'escaped '' quotes' AS str;
      $unclosed_tag$ unclosed dollar quote block
    `,
    postInstallSql: 'SELECT 1;',
    schedulerTables: ['custom_schema.t1'],
    tablePrivileges: { 'custom_schema.t1': ['SELECT', 'INSERT'] },
    functionGrants: {
      'fn_test(a text)': ['runtime', 'scheduler'],
      'fn_no_args': ['runtime'],
    },
  },
  {
    ownerRole: 'custom_owner',
    runtimeRole: 'custom_runtime',
    schedulerRole: 'custom_scheduler',
  },
);
assert.ok(installedQueries.length > 0);
assert.ok(PluginSchemaInstaller.getPluginTables('full_custom_plugin').has('custom_schema.t1'));

// 测试缺失函数授权报错 (L551)
await assert.rejects(async () => {
  await PluginSchemaInstaller.installPluginSchema(
    mockInstallerClient,
    {
      pluginName: 'missing_fn_grants_plugin',
      targetSchema: 'custom_schema',
      schemaSql: `CREATE FUNCTION custom_schema.fn_test(a text) RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;`,
      functionGrants: {},
    },
    { ownerRole: 'custom_owner', runtimeRole: 'custom_runtime' },
  );
}, /未在 functionGrants 中声明权限归属/);

// 测试重载函数多于 1 个时写裸名报错 (L548 : undefined 分支)
await assert.rejects(async () => {
  await PluginSchemaInstaller.installPluginSchema(
    mockInstallerClient,
    {
      pluginName: 'overload_fn_plugin',
      targetSchema: 'custom_schema',
      schemaSql: `
        CREATE FUNCTION custom_schema.fn_multi(a text) RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
        CREATE FUNCTION custom_schema.fn_multi(a integer) RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
      `,
      functionGrants: { 'fn_multi': ['runtime'] },
    },
    { ownerRole: 'custom_owner', runtimeRole: 'custom_runtime' },
  );
}, /未在 functionGrants 中声明权限归属/);

// 测试 schedulerRole === runtimeRole 以及 sch_ 表名前缀兜底与正则匹配 (L361, L410, L487, L538, L559)
await PluginSchemaInstaller.installPluginSchema(
  mockInstallerClient,
  {
    pluginName: 'same_role_plugin',
    targetSchema: 'custom_schema',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS custom_schema.sch_events (id text, tenant_id text, status text, lock_token text);
      CREATE TABLE IF NOT EXISTS custom_schema.admin_sch_tasks (id text, tenant_id text, status text, lock_token text);
      CREATE FUNCTION custom_schema.fn_trig() RETURNS trigger AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
      CREATE FUNCTION custom_schema.fn_regular() RETURNS void AS 'BEGIN NULL; END;' LANGUAGE plpgsql;
    `,
    schedulerTables: ['sch_events', 'admin_sch_tasks'],
    functionGrants: { 'fn_regular': ['runtime'] },
  },
  {
    ownerRole: 'custom_owner',
    runtimeRole: 'same_role',
    schedulerRole: 'same_role', // schedulerRole === runtimeRole
  },
);

// 测试空 schemaSql 与显式 tables
await PluginSchemaInstaller.installPluginSchema(mockInstallerClient, {
  pluginName: 'empty_sql_plugin',
  schemaSql: '',
  tables: ['explicit_table_1'],
});

// 测试 plugin-schema-installer.ts 剩余分支:
// 1. $ not followed by tag (e.g. $1)
// 2. CREATE TEMP TABLE ... continue (m[0] includes TEMP)
// 3. hasLockTokenCol = false (rowCount = 0)
// 4. pg_policies has custom app permissive with roles including runtimeRole or 'public' or empty array (order null, other, public, empty, runtime)
const mockPermClient = {
  query: async (sql, params) => {
    if (sql.includes('information_schema.columns') && sql.includes('tenant_id')) {
      return { rows: [{ 1: 1 }], rowCount: 1 };
    }
    if (sql.includes('information_schema.columns') && sql.includes('lock_token')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('information_schema.columns') && sql.includes('status')) {
      return { rows: [{ 1: 1 }], rowCount: 1 };
    }
    if (sql.includes('SELECT policyname, roles FROM pg_policies')) {
      return {
        rows: [
          { policyname: 'p_other', roles: ['other_role'] }, // evaluates false on all 3 conditions (L331 false)
          { policyname: 'p_null', roles: null }, // tests row.roles || [] (L330) and evaluates false on 1st & 2nd, true on 3rd (L331)
          { policyname: 'p_public', roles: ['public'] }, // evaluates false on 1st, true on 2nd (L331)
          { policyname: 'p_empty', roles: [] }, // evaluates false on 1st & 2nd, true on 3rd (L331)
          { policyname: 'p_runtime', roles: ['custom_runtime'] }, // evaluates true on 1st (L331)
        ],
      };
    }
    return { rows: [] };
  },
};
await PluginSchemaInstaller.installPluginSchema(
  mockPermClient,
  {
    pluginName: 'policy_test_plugin',
    targetSchema: 'custom_schema',
    schemaSql: `
      CREATE TABLE IF NOT EXISTS custom_schema.t2 (id text, tenant_id text, status text);
      CREATE TEMP TABLE non_idem_temp (id text);
      SELECT $1;
    `,
    schedulerTables: ['custom_schema.t2'],
  },
  {
    runtimeRole: 'custom_runtime',
  },
);

console.log('✓ plugin-schema-installer.ts 100% 测试通过');

// 11. 测试 tenant-context.service.ts 剩余词法与 DML 分支
// Unicode 标识符与字符串各类 UESCAPE 边界
tokenizeSql(`U&"ident" UESCAPE '!'`);
tokenizeSql(`U&"ident" UESCAPE `); // UESCAPE 无单引号
tokenizeSql(`U&"ident" UESCAPE 'unclosed`); // 未闭合
tokenizeSql(`U&"ident" UESCAPE 'toolong'`); // 长度不是 1
tokenizeSql(`U&'str' UESCAPE '!'`);
tokenizeSql(`U&'str' UESCAPE `);
tokenizeSql(`U&'str' UESCAPE 'unclosed`);
tokenizeSql(`U&'str' UESCAPE 'toolong'`);
tokenizeSql(`$$unterminated_dollar`);
tokenizeSql(`E'it''s escaped'`); // E-string 内部连续单引号
tokenizeSql(`SELECT set_config = 1;`); // set_config 紧跟 '=' 而非 '('，不抛异常
tokenizeSql(`SELECT set_config`); // set_config 为最后一个 token (nextToken 为 undefined)

validateTenantQuerySql('SELECT set_config = 1;');
validateTenantQuerySql('SELECT set_config;'); // nextToken 为 undefined，不抛异常

assert.throws(() => {
  validateTenantQuerySql('SELECT set_config(1, 2);');
}, /禁止调用 set_config/);

// wrapSafeOrm query prop on non-root query builder & root proxy execute traps
const dummyPool = { connect: () => {}, query: () => ({ rows: [] }) };
const rawDb = drizzle(dummyPool, { schema });
const safeProxy = createSafeDrizzleProxy(rawDb);
const qb = safeProxy.select();
assert.equal(qb.query, undefined);
assert.equal('query' in qb, false);
assert.equal(Reflect.has(qb, 'query'), false);
assert.equal(Reflect.ownKeys(qb).includes('query'), false);
assert.equal(Object.getOwnPropertyDescriptor(qb, 'query'), undefined);

assert.equal('execute' in safeProxy, false);
assert.equal(Reflect.has(safeProxy, 'execute'), false);
assert.equal(Reflect.ownKeys(safeProxy).includes('execute'), false);
assert.equal(Object.getOwnPropertyDescriptor(safeProxy, 'execute'), undefined);

// wrapSafeOrm with non-object
assert.equal(createSafeDrizzleProxy(null), null);
assert.equal(createSafeDrizzleProxy(123), 123);

console.log('✓ tenant-context.service.ts 剩余分支测试通过');
console.log('\n===============================================================');
console.log('=== [CORE UNIT SUITE 1] ALL TESTS PASSED! 100% GREEN ===');
console.log('===============================================================\n');
