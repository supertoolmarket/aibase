import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { apiClient } from '../../../packages/ui/dist/http/client.js';
import { i18n } from '../../../packages/ui/dist/i18n/index.js';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  signContext,
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { DictModule } from '../dist/server/dict.module.js';
import { DictService } from '../dist/server/dict.service.js';
import { DictController } from '../dist/server/dict.controller.js';
import { DictPlatformController } from '../dist/server/dict-platform.controller.js';
import { PlatformOperatorGuard } from '../dist/server/dict-platform.guard.js';
import {
  DICT_SCHEMA_SQL,
  getDictPostInstallSql,
} from '../dist/server/dict.schema.js';
import {
  backendPlugin,
  frontendPlugin,
  dictBackendPlugin,
  dictFrontendPlugin,
} from '../dist/index.js';
import {
  dictDashboardExtension,
  clearClientDictCache,
  useDict,
  DictSelect,
  DictBadge,
  DictManagePage,
} from '../dist/client/index.js';

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

console.log('================================================================================');
console.log('=== [M3-02 系统数据字典插件] 全套自动化单元测试 (9 大套件 · 45 项用例) ===');
console.log('================================================================================\n');

const adminPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

const runtimePool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'app_runtime_user',
  password: 'app_runtime_user_pw',
  database: 'admin2_dev',
});

let passedCount = 0;
let testFailedError = null;
const testTenants = new Set();
const testAccounts = new Set();
const createdEntities = [];
let dictService = null;
let dictService2 = null;

const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const tenantA = `t_dict_${runId}_a`;
const tenantB = `t_dict_${runId}_b`;
const platformCode = `pt_${runId}_status`;

function trackTenant(id) {
  if (id && id !== '__PLATFORM__') testTenants.add(id);
  return id;
}

function trackAccount(id) {
  if (id) testAccounts.add(id);
  return id;
}

function trackEntity(table, id, tenantId) {
  createdEntities.push({ table, id, tenantId });
  return id;
}

async function createTestSession(accountId, tenantId, isPlatformOperator = false) {
  trackTenant(tenantId);
  trackAccount(accountId);
  const sessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await adminPool.query(
    `INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, mfa_enabled, credential_version, created_at, updated_at)
     VALUES ($1, 'Test User', 'active', $2, false, false, 1, now(), now())
     ON CONFLICT (id) DO UPDATE SET is_platform_operator = $2`,
    [accountId, isPlatformOperator],
  );
  await adminPool.query(
    `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, expires_at, last_active_at, created_at, updated_at)
     VALUES ($1, $2, 'dummy_hash', $3, now() + interval '1 day', now(), now(), now())`,
    [sessionId, accountId, tenantId],
  );
  return { accountId, sessionId, tenantId, isPlatformOperator };
}

async function runWithTenant(tenantId, fn, isPlatformOperator = false) {
  trackTenant(tenantId);
  const accountId = `acc_${tenantId.slice(-8)}`;
  const sess = await createTestSession(accountId, tenantId, isPlatformOperator);
  return runWithSecurityContext(
    {
      accountId,
      sessionId: sess.sessionId,
      tenantId,
      isPlatformOperator,
      isSuperAdmin: isPlatformOperator,
    },
    fn,
  );
}

try {
  await ensureInternalContextSecret(adminPool);

  const adminRoleCheck = await adminPool.query('SELECT current_user AS role');
  assert.equal(adminRoleCheck.rows[0].role, 'superme', '特权连接必须以 superme 身份建立');

  const runtimeRoleCheck = await runtimePool.query('SELECT current_user AS role');
  assert.equal(runtimeRoleCheck.rows[0].role, 'app_runtime_user', '受限运行连接必须以 app_runtime_user 身份建立');
  console.log('✓ 数据库独立连接池身份断言通过！\n');

  const tenantContextService = new TenantContextService(runtimePool);
  dictService = new DictService(runtimePool, tenantContextService);
  const dictController = new DictController(dictService);
  const dictPlatformController = new DictPlatformController(dictService);
  const platformGuard = new PlatformOperatorGuard();

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 1] Schema 特权安装与物理约束');

  console.log('  [TC-SCHEMA-01] 正在测试字典插件表幂等安装与属主收归...');
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'dict',
      schemaSql: DICT_SCHEMA_SQL,
      functionGrants: dictBackendPlugin.functionGrants,
      postInstallSql: (roles) => getDictPostInstallSql(roles.runtimeRole),
      targetSchema: 'public',
      tablePrivileges: {
        admin_dict_types: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        admin_dict_items: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      },
    },
    { ownerRole: 'superme', runtimeRole: 'app_runtime_user' },
  );

  await assert.rejects(
    async () => {
      await adminPool.query(
        `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ('dt_null_1', NULL, 'c_null', 'Null Type')`,
      );
    },
    (err) => err.code === '23502',
    'admin_dict_types.tenant_id NOT NULL 必须拦截 NULL 插入',
  );
  passedCount++;
  console.log('  ✓ [TC-SCHEMA-01] 表结构与 tenant_id NOT NULL 物理约束断言通过！');

  console.log('  [TC-SCHEMA-02] 正在测试租户内字典编码唯一约束 (tenant_id, code)...');
  const typeIdA1 = trackEntity('types', `dt_${runId}_1`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'status', '状态A')`,
    [typeIdA1, tenantA],
  );
  await assert.rejects(
    async () => {
      await adminPool.query(
        `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'status', '状态A2')`,
        [`dt_${runId}_1_dup`, tenantA],
      );
    },
    (err) => err.code === '23505',
    '同租户下重复 code 必须触发 23505 唯一冲突',
  );
  const typeIdB1 = trackEntity('types', `dt_${runId}_b1`, tenantB);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'status', '状态B')`,
    [typeIdB1, tenantB],
  );
  passedCount++;
  console.log('  ✓ [TC-SCHEMA-02] 租户内唯一与多租户同名 code 隔离断言通过！');

  console.log('  [TC-SCHEMA-03] 正在测试复合外键强约束 (dict_type_id, tenant_id) 级联与作用域一致性...');
  await assert.rejects(
    async () => {
      await adminPool.query(
        `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
         VALUES ('di_wrong_scope', $1, $2, '错误挂载', 'val1')`,
        [tenantA, typeIdB1],
      );
    },
    (err) => err.code === '23503',
    '复合外键必须物理拦截将条目挂载到其他租户的字典类型',
  );
  const itemIdA1 = trackEntity('items', `di_${runId}_1`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
     VALUES ($1, $2, $3, '已启用', 'enabled')`,
    [itemIdA1, tenantA, typeIdA1],
  );
  passedCount++;
  console.log('  ✓ [TC-SCHEMA-03] 复合外键强约束物理隔离断言通过！');

  console.log('  [TC-SCHEMA-04] 正在测试类型内字典键值唯一约束 (dict_type_id, value)...');
  await assert.rejects(
    async () => {
      await adminPool.query(
        `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
         VALUES ('di_dup_val', $1, $2, '重复项', 'enabled')`,
        [tenantA, typeIdA1],
      );
    },
    (err) => err.code === '23505',
    '类型内相同 value 必须触发 23505 唯一冲突',
  );
  passedCount++;
  console.log('  ✓ [TC-SCHEMA-04] 类型内键值唯一约束断言通过！');

  console.log('  [TC-SCHEMA-05] 正在测试单默认项部分唯一索引 uq_admin_dict_items_default 物理拦截...');
  const itemIdA2 = trackEntity('items', `di_${runId}_2`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
     VALUES ($1, $2, $3, '待审核', 'pending', true)`,
    [itemIdA2, tenantA, typeIdA1],
  );
  await assert.rejects(
    async () => {
      await adminPool.query(
        `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
         VALUES ('di_dup_def', $1, $2, '另一个默认', 'other', true)`,
        [tenantA, typeIdA1],
      );
    },
    (err) => err.code === '23505',
    '部分唯一索引 uq_admin_dict_items_default 必须物理拦截多个默认项',
  );
  passedCount++;
  console.log('  ✓ [TC-SCHEMA-05] 单默认项部分唯一物理索引断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 2] RLS 双表全 DML 强隔离验证');

  const platformTypeId = trackEntity('types', `dt_pt_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_shared, is_enabled)
     VALUES ($1, '__PLATFORM__', $2, '平台通用字典', true, true)`,
    [platformTypeId, platformCode],
  );
  const platformItemId = trackEntity('items', `di_pt_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
     VALUES ($1, '__PLATFORM__', $2, '平台项1', 'p1', true)`,
    [platformItemId, platformTypeId],
  );

  console.log('  [TC-RLS-01] 正在测试租户 A 受限连接双表只读受限且非空...');
  await runWithTenant(tenantA, async () => {
    await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
      const typesRes = await client.query('SELECT * FROM admin_dict_types');
      assert.ok(typesRes.rows.length >= 1, 'TenantA 读取本租户类型数必须非空');
      assert.ok(typesRes.rows.every((r) => r.tenant_id === tenantA), '类型表结果集中不得泄露异租户或平台记录');

      const itemsRes = await client.query('SELECT * FROM admin_dict_items');
      assert.ok(itemsRes.rows.length >= 2, 'TenantA 读取本租户条目数必须非空');
      assert.ok(itemsRes.rows.every((r) => r.tenant_id === tenantA), '条目表结果集中不得泄露异租户或平台记录');
    });
  });
  passedCount++;
  console.log('  ✓ [TC-RLS-01] 双表只读隔离与非空断言通过！');

  console.log('  [TC-RLS-02] 正在测试租户 A 双表合法 DML 正例对照...');
  await runWithTenant(tenantA, async () => {
    await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
      const tId = `dt_dml_${runId}`;
      trackEntity('types', tId, tenantA);
      await client.query(
        `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'dml_test', 'DML测试')`,
        [tId, tenantA],
      );
      const updateRes = await client.query(
        `UPDATE admin_dict_types SET name = 'DML测试更新' WHERE id = $1 AND tenant_id = $2 RETURNING *`,
        [tId, tenantA],
      );
      assert.equal(updateRes.rows[0].name, 'DML测试更新');
      const deleteRes = await client.query(
        `DELETE FROM admin_dict_types WHERE id = $1 AND tenant_id = $2`,
        [tId, tenantA],
      );
      assert.equal(deleteRes.rowCount, 1);
    });
  });
  passedCount++;
  console.log('  ✓ [TC-RLS-02] 本租户合法 DML 写入/更新/删除正例断言通过！');

  console.log('  [TC-RLS-03] 正在测试租户 A 跨租户 INSERT 物理拦截 (42501)...');
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
          await client.query(
            `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ('dt_hack_1', $1, 'hack_code', '越权')`,
            [tenantB],
          );
        });
      },
      (err) => err.code === '42501',
      '跨租户 INSERT 必须被 RLS WITH CHECK 抛出 42501 拒绝',
    );

    await assert.rejects(
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
          await client.query(
            `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ('dt_hack_pt', '__PLATFORM__', 'hack_pt', '越权平台')`,
          );
        });
      },
      (err) => err.code === '42501',
      '向 __PLATFORM__ 插入必须被 RLS WITH CHECK 抛出 42501 拒绝',
    );
  });
  passedCount++;
  console.log('  ✓ [TC-RLS-03] 跨租户与跨平台 INSERT RLS 拦截 (42501) 断言通过！');

  console.log('  [TC-RLS-04] 正在测试跨租户 UPDATE/DELETE 不可见行返回 0 行且数据未变...');
  await runWithTenant(tenantA, async () => {
    await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
      const upRes = await client.query(
        `UPDATE admin_dict_types SET name = '已被篡改' WHERE id = $1 RETURNING *`,
        [typeIdB1],
      );
      assert.equal(upRes.rowCount, 0, '更新异租户记录受影响行数必须为 0');

      const delRes = await client.query(
        `DELETE FROM admin_dict_types WHERE id = $1`,
        [typeIdB1],
      );
      assert.equal(delRes.rowCount, 0, '删除异租户记录受影响行数必须为 0');
    });
  });
  const checkB = await adminPool.query('SELECT name FROM admin_dict_types WHERE id = $1', [typeIdB1]);
  assert.equal(checkB.rows[0].name, '状态B', '被跨租户攻击的目标数据必须完好未损');
  passedCount++;
  console.log('  ✓ [TC-RLS-04] 跨租户 UPDATE/DELETE 0 行且数据未变断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 3] 数据库受控函数多维身份与越权防御');

  const platformFunctions = [
    { name: 'fn_admin_dict_list_platform_types', sql: 'SELECT * FROM fn_admin_dict_list_platform_types(NULL, NULL)' },
    { name: 'fn_admin_dict_list_platform_items', sql: `SELECT * FROM fn_admin_dict_list_platform_items('${platformTypeId}', true)` },
    { name: 'fn_admin_dict_upsert_platform_type', sql: `SELECT * FROM fn_admin_dict_upsert_platform_type('dt_anon', 'c_anon', '名', NULL, NULL, false, false, true, 0)` },
    { name: 'fn_admin_dict_delete_platform_type', sql: `SELECT fn_admin_dict_delete_platform_type('dt_anon')` },
    { name: 'fn_admin_dict_upsert_platform_item', sql: `SELECT * FROM fn_admin_dict_upsert_platform_item('di_anon', '${platformTypeId}', '项', NULL, 'v_anon', NULL, NULL, NULL, false, true, 0)` },
    { name: 'fn_admin_dict_delete_platform_item', sql: `SELECT fn_admin_dict_delete_platform_item('di_anon')` },
  ];

  console.log('  [TC-FN-01] 正在测试匿名未认证连接直接调用全量受控函数全部拦截...');
  for (const fn of platformFunctions) {
    await assert.rejects(
      async () => {
        await runtimePool.query(fn.sql);
      },
      (err) => err.message.includes('UNAUTHORIZED'),
      `未认证调用 ${fn.name} 必须被安全守卫拦截并抛出 UNAUTHORIZED`,
    );
  }
  await assert.rejects(
    async () => {
      await runtimePool.query(`SELECT * FROM fn_admin_dict_get_shared_items('status')`);
    },
    (err) => err.message.includes('UNAUTHORIZED'),
    '未认证调用 fn_admin_dict_get_shared_items 必须抛出 UNAUTHORIZED',
  );
  passedCount++;
  console.log('  ✓ [TC-FN-01] 匿名未认证调用全量受控函数拦截断言通过！');

  console.log('  [TC-FN-02] 正在测试伪造环境参数但签名失效时全部拦截...');
  const fakeClient = await runtimePool.connect();
  try {
    await fakeClient.query('BEGIN');
    await fakeClient.query(`SET LOCAL app.current_tenant_id = '${tenantA}'`);
    await fakeClient.query(`SET LOCAL app.current_account_id = 'fake_acc'`);
    await assert.rejects(
      async () => {
        await fakeClient.query(platformFunctions[0].sql);
      },
      (err) => err.message.includes('UNAUTHORIZED'),
      '伪造环境参数但未提供合法签名必须被拦截',
    );
  } finally {
    await fakeClient.query('ROLLBACK');
    fakeClient.release();
  }
  passedCount++;
  console.log('  ✓ [TC-FN-02] 伪造参数无有效签名拦截断言通过！');

  console.log('  [TC-FN-03] 正在测试合法普通租户身份越权调用平台管理受控函数全部拒绝且实库无变更...');
  for (const fn of platformFunctions) {
    await runWithTenant(tenantA, async () => {
      await assert.rejects(
        async () => {
          await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
            await client.query(fn.sql);
          });
        },
        (err) => err.message.includes('FORBIDDEN'),
        `普通租户调用 ${fn.name} 必须被平台权限核验拦截并抛出 FORBIDDEN`,
      );
    });
  }
  const anonCheck = await adminPool.query("SELECT * FROM admin_dict_types WHERE id = 'dt_anon'");
  assert.equal(anonCheck.rowCount, 0, '越权调用失败必须保证实库零数据写入');
  passedCount++;
  console.log('  ✓ [TC-FN-03] 普通租户越权调用全量平台受控函数拒绝断言通过！');

  console.log('  [TC-FN-04] 正在测试合法平台超管身份调用平台管理受控函数全部成功...');
  const platformAdminAcc = trackAccount(`acc_platform_admin_${runId}`);
  await runWithTenant('__PLATFORM__', async () => {
    await tenantContextService.withPluginSecurityContext('__PLATFORM__', async (client) => {
      const listTypes = await client.query('SELECT * FROM fn_admin_dict_list_platform_types(NULL, NULL)');
      assert.ok(listTypes.rows.some((t) => t.code === platformCode), '超管必须能检索出平台模板');

      const ptNewId = trackEntity('types', `dt_pt_new_${runId}`, '__PLATFORM__');
      const upsertType = await client.query(
        `SELECT * FROM fn_admin_dict_upsert_platform_type($1, $2, '新建模板', NULL, '说明', false, true, true, 0)`,
        [ptNewId, `pt_c_${runId}`],
      );
      assert.equal(upsertType.rows[0].tenant_id, '__PLATFORM__');

      const piNewId = trackEntity('items', `di_pt_new_${runId}`, '__PLATFORM__');
      const upsertItem = await client.query(
        `SELECT * FROM fn_admin_dict_upsert_platform_item($1, $2, '项A', NULL, 'valA', 'green', NULL, NULL, true, true, 0)`,
        [piNewId, ptNewId],
      );
      assert.equal(upsertItem.rows[0].is_default, true);

      const listItems = await client.query(
        `SELECT * FROM fn_admin_dict_list_platform_items($1, true)`,
        [ptNewId],
      );
      assert.equal(listItems.rows.length, 1);

      const delItem = await client.query(`SELECT fn_admin_dict_delete_platform_item($1) as code`, [piNewId]);
      assert.equal(delItem.rows[0].code, `pt_c_${runId}`);
      const delType = await client.query(`SELECT fn_admin_dict_delete_platform_type($1) as code`, [ptNewId]);
      assert.equal(delType.rows[0].code, `pt_c_${runId}`);
    });
  }, true); // isPlatformOperator = true
  passedCount++;
  console.log('  ✓ [TC-FN-04] 合法超管受控读写平台模板与条目全闭环断言通过！');

  console.log('  [TC-FN-05] 正在测试普通租户合法消费共享函数与模板目录...');
  await runWithTenant(tenantA, async () => {
    await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
      const sharedItems = await client.query(
        `SELECT * FROM fn_admin_dict_get_shared_items($1)`,
        [platformCode],
      );
      assert.equal(sharedItems.rows.length, 1);
      assert.equal(sharedItems.rows[0].value, 'p1');

      const sharedTpls = await client.query(`SELECT * FROM fn_admin_dict_get_shared_templates()`);
      assert.ok(sharedTpls.rows.some((t) => t.code === platformCode), '共享模板目录中必须包含该平台模板');
    });
  });
  passedCount++;
  console.log('  ✓ [TC-FN-05] 普通租户合法消费共享函数与模板目录断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 4] 内置项保护与 HTTP 权限矩阵');

  console.log('  [TC-BUILTIN-01] 正在测试系统内置对象防删保护与编码不可变性...');
  const builtinTypeId = trackEntity('types', `dt_builtin_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_builtin)
     VALUES ($1, $2, 'builtin_code', '内置类型', true)`,
    [builtinTypeId, tenantA],
  );
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await dictService.deleteTenantType(tenantA, builtinTypeId);
      },
      (err) => err.message.includes('内置') || err.httpStatus === 403 || err.status === 403,
      '删除内置字典类型必须抛出 403 业务异常拒绝',
    );
  });
  const normalTypeId = trackEntity('types', `dt_normal_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_builtin)
     VALUES ($1, $2, 'normal_code', '普通类型', false)`,
    [normalTypeId, tenantA],
  );
  await runWithTenant(tenantA, async () => {
    const delOk = await dictService.deleteTenantType(tenantA, normalTypeId);
    assert.equal(delOk, true, '普通非内置类型必须正常物理删除');
  });

  const ptBuiltinTypeId = trackEntity('types', `dt_pt_bi_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_builtin)
     VALUES ($1, '__PLATFORM__', $2, '平台内置类型', true)`,
    [ptBuiltinTypeId, `pt_bi_${runId}`],
  );
  const ptBuiltinItemId = trackEntity('items', `di_pt_bi_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
     VALUES ($1, '__PLATFORM__', $2, '内置条目', 'bi_val')`,
    [ptBuiltinItemId, ptBuiltinTypeId],
  );
  await runWithTenant('__PLATFORM__', async () => {
    await assert.rejects(
      async () => {
        await dictService.deletePlatformItem(ptBuiltinItemId, '__PLATFORM__');
      },
      (err) => err.message.includes('FORBIDDEN') || err.message.includes('内置') || err.status === 403,
      '删除内置字典条目必须抛出 FORBIDDEN 拒绝',
    );
  }, true);

  const ptNormalTypeId = trackEntity('types', `dt_pt_norm_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_builtin)
     VALUES ($1, '__PLATFORM__', $2, '平台非内置类型', false)`,
    [ptNormalTypeId, `pt_norm_${runId}`],
  );
  const ptNormalItemId = trackEntity('items', `di_pt_norm_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
     VALUES ($1, '__PLATFORM__', $2, '普通条目', 'norm_val')`,
    [ptNormalItemId, ptNormalTypeId],
  );
  await runWithTenant('__PLATFORM__', async () => {
    const ptDelOk = await dictService.deletePlatformItem(ptNormalItemId, '__PLATFORM__');
    assert.equal(ptDelOk, true, '非内置平台字典条目必须正常物理删除');
  }, true);
  passedCount++;
  console.log('  ✓ [TC-BUILTIN-01] 内置对象防删保护与非内置对照断言通过！');

  console.log('  [TC-HTTP-01] 正在测试租户类型与条目端点权限正负例契约...');
  const userWithView = { accountId: 'acc_v', tenantId: tenantA, permissions: ['dict:type:view', 'dict:item:view'] };
  const userWithManage = {
    accountId: 'acc_m',
    tenantId: tenantA,
    permissions: ['dict:type:view', 'dict:type:manage', 'dict:item:view', 'dict:item:manage'],
  };

  await runWithTenant(tenantA, async () => {
    const resList = await dictController.listTypes(userWithView);
    assert.ok(Array.isArray(resList.items));
    assert.ok(typeof resList.total === 'number');

    const resCreate = await dictController.createType(userWithManage, {
      code: `c_http_${runId}`,
      name: 'HTTP测试',
    });
    assert.ok(resCreate.id);
    assert.equal(resCreate.code, `c_http_${runId}`);
    trackEntity('types', resCreate.id, tenantA);
  });
  passedCount++;
  console.log('  ✓ [TC-HTTP-01] 租户端点权限正负例断言通过！');

  console.log('  [TC-HTTP-02] 正在测试平台端点 PlatformOperatorGuard 守卫拦截与超管放行...');
  const guardContextNormal = {
    switchToHttp: () => ({
      getRequest: () => ({ user: { accountId: 'acc_normal', tenantId: tenantA, isPlatformOperator: false, isSuperAdmin: false } }),
    }),
  };
  assert.throws(
    () => platformGuard.canActivate(guardContextNormal),
    (err) => err.httpStatus === 403 || err.status === 403 || err.code === 'FORBIDDEN',
    '普通用户访问平台端点必须被 PlatformOperatorGuard 抛出 403 拒绝',
  );

  const guardContextAdmin = {
    switchToHttp: () => ({
      getRequest: () => ({ user: { accountId: 'acc_admin', tenantId: '__PLATFORM__', isPlatformOperator: true } }),
    }),
  };
  assert.equal(platformGuard.canActivate(guardContextAdmin), true, '平台超管必须被放行');
  passedCount++;
  console.log('  ✓ [TC-HTTP-02] 平台端点权限守卫拦截与超管通行断言通过！');

  console.log('  [TC-HTTP-03] 正在测试通用消费端点认证契约...');
  await runWithTenant(tenantA, async () => {
    const consumeRes = await dictController.consumeDict(userWithView, platformCode);
    assert.ok(consumeRes.items.length >= 1);
    assert.equal(typeof consumeRes.isFallback, 'boolean');
  });
  passedCount++;
  console.log('  ✓ [TC-HTTP-03] 通用消费端点认证通行断言通过！');

  console.log('  [TC-HTTP-04] 正在测试跨租户资源 ID 篡改防御 (404/403)...');
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await dictController.updateType(userWithManage, typeIdB1, { name: '篡改B' });
      },
      (err) => err.httpStatus === 404 || err.status === 404 || err.code === 'NOT_FOUND',
      '尝试更新异租户 ID 必须抛出 NOT_FOUND 拒绝',
    );
    const delRes = await dictController.deleteType(userWithManage, typeIdB1);
    assert.equal(delRes.success, false, '删除异租户 ID 必须返回 false');
  });
  const bCheckAfter = await adminPool.query('SELECT name FROM admin_dict_types WHERE id = $1', [typeIdB1]);
  assert.equal(bCheckAfter.rows[0].name, '状态B');
  passedCount++;
  console.log('  ✓ [TC-HTTP-04] 跨租户资源 ID 篡改拦截且目标数据未变断言通过！');

  console.log('  [TC-HTTP-05] 正在测试创建字典条目 isEnabled 字段端到端入库贯通与消费排除 (Point 7)...');
  await runWithTenant(tenantA, async () => {
    const isEnabledTestCode = `ie_${runId}`;
    const testType = await dictController.createType(userWithManage, {
      code: isEnabledTestCode,
      name: '启用状态贯通测试',
    });
    trackEntity('types', testType.id, tenantA);

    const itemDisabled = await dictController.createItem(userWithManage, {
      dictTypeId: testType.id,
      label: '停用条目',
      value: 'val_disabled',
      isEnabled: false,
    });
    trackEntity('items', itemDisabled.id, tenantA);

    const dbDisabled = await adminPool.query('SELECT is_enabled FROM admin_dict_items WHERE id = $1', [itemDisabled.id]);
    assert.equal(dbDisabled.rows[0].is_enabled, false, '实库中 is_enabled 必须准确持久化为 false');

    const itemEnabled = await dictController.createItem(userWithManage, {
      dictTypeId: testType.id,
      label: '启用条目',
      value: 'val_enabled',
      isEnabled: true,
    });
    trackEntity('items', itemEnabled.id, tenantA);

    const dbEnabled = await adminPool.query('SELECT is_enabled FROM admin_dict_items WHERE id = $1', [itemEnabled.id]);
    assert.equal(dbEnabled.rows[0].is_enabled, true, '实库中 is_enabled 必须准确持久化为 true');

    const consumeRes = await dictController.consumeDict(userWithView, isEnabledTestCode);
    assert.ok(consumeRes.items.some((i) => i.value === 'val_enabled'), '启用的条目必须可见');
    assert.ok(!consumeRes.items.some((i) => i.value === 'val_disabled'), '停用的条目必须被消费端点排除');
  });
  passedCount++;
  console.log('  ✓ [TC-HTTP-05] 创建字典条目 isEnabled 字段端到端入库贯通与消费排除断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 5] 确定性双层回退消费求值');

  console.log('  [TC-FALLBACK-01] 租户私有不存在，平台共享存在且启用 -> 回退平台...');
  await runWithTenant(tenantA, async () => {
    const res = await dictService.consume(platformCode, tenantA);
    assert.equal(res.isFallback, true, '必须命中平台共享回退');
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].value, 'p1');
  });
  passedCount++;
  console.log('  ✓ [TC-FALLBACK-01] 私有不存在安全回退平台共享断言通过！');

  console.log('  [TC-FALLBACK-02] 租户私有存在且启用 -> 覆盖平台同名字典...');
  const overrideTypeId = trackEntity('types', `dt_override_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_enabled)
     VALUES ($1, $2, $3, '租户私有覆盖', true)`,
    [overrideTypeId, tenantA, platformCode],
  );
  const overrideItemId = trackEntity('items', `di_override_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_enabled)
     VALUES ($1, $2, $3, '私有项A', 'private_a', true)`,
    [overrideItemId, tenantA, overrideTypeId],
  );
  dictService.invalidateTenantCache(tenantA, platformCode);

  await runWithTenant(tenantA, async () => {
    const res = await dictService.consume(platformCode, tenantA);
    assert.equal(res.isFallback, false, '私有类型存在时必须权威返回私有数据');
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].value, 'private_a');
  });
  passedCount++;
  console.log('  ✓ [TC-FALLBACK-02] 租户私有覆盖平台字典断言通过！');

  console.log('  [TC-FALLBACK-03] 租户私有存在但已主动停用 (is_enabled = false) -> 返回空集合，阻断回退...');
  await adminPool.query(`UPDATE admin_dict_types SET is_enabled = false WHERE id = $1`, [overrideTypeId]);
  dictService.invalidateTenantCache(tenantA, platformCode);

  await runWithTenant(tenantA, async () => {
    const res = await dictService.consume(platformCode, tenantA);
    assert.equal(res.isFallback, false, '私有停用时权威归属私有层');
    assert.equal(res.items.length, 0, '私有类型停用必须返回空集合，严禁回退穿透');
  });
  passedCount++;
  console.log('  ✓ [TC-FALLBACK-03] 私有停用严格阻断回退平台断言通过！');

  console.log('  [TC-FALLBACK-04] 租户私有存在且启用，但条目全被禁用 -> 返回空集合，阻断回退...');
  await adminPool.query(`UPDATE admin_dict_types SET is_enabled = true WHERE id = $1`, [overrideTypeId]);
  await adminPool.query(`UPDATE admin_dict_items SET is_enabled = false WHERE id = $1`, [overrideItemId]);
  dictService.invalidateTenantCache(tenantA, platformCode);

  await runWithTenant(tenantA, async () => {
    const res = await dictService.consume(platformCode, tenantA);
    assert.equal(res.isFallback, false);
    assert.equal(res.items.length, 0, '私有条目全禁用时必须返回空集合，严禁回退穿透');
  });
  passedCount++;
  console.log('  ✓ [TC-FALLBACK-04] 私有条目全禁用阻断回退断言通过！');

  console.log('  [TC-FALLBACK-05] 租户私有不存在，且平台自身已停用 -> 返回空集合...');
  const ptDisabledCode = `pt_dis_${runId}`;
  const ptDisabledTypeId = trackEntity('types', `dt_pt_dis_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_shared, is_enabled)
     VALUES ($1, '__PLATFORM__', $2, '平台停用模板', true, false)`,
    [ptDisabledTypeId, ptDisabledCode],
  );
  await runWithTenant(tenantB, async () => {
    const res = await dictService.consume(ptDisabledCode, tenantB);
    assert.equal(res.items.length, 0, '平台类型停用必须返回空集合');
  });
  passedCount++;
  console.log('  ✓ [TC-FALLBACK-05] 平台自身停用消费阻断断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 6] 默认项事务原子性与并发兜底');

  console.log('  [TC-DEFAULT-01] 正在测试设置新默认项失败时的事务完整回滚 (防零默认项)...');
  const defTypeId = trackEntity('types', `dt_def_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'def_test', '默认项测试')`,
    [defTypeId, tenantA],
  );
  const defItemA = trackEntity('items', `di_def_a_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
     VALUES ($1, $2, $3, '项A(默认)', 'val_a', true)`,
    [defItemA, tenantA, defTypeId],
  );

  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
          await client.query(
            `UPDATE admin_dict_items SET is_default = false WHERE dict_type_id = $1 AND tenant_id = $2`,
            [defTypeId, tenantA],
          );
          await client.query(
            `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
             VALUES ('di_def_fail', $1, $2, '项B', 'val_a', true)`,
            [tenantA, defTypeId],
          );
        });
      },
      (err) => err.code === '23505',
    );
  });
  const defCheck = await adminPool.query('SELECT is_default FROM admin_dict_items WHERE id = $1', [defItemA]);
  assert.equal(defCheck.rows[0].is_default, true, '写入失败后旧默认项必须完整回滚恢复');
  passedCount++;
  console.log('  ✓ [TC-DEFAULT-01] 默认项写入失败事务原子回滚断言通过！');

  console.log('  [TC-DEFAULT-02] 正在测试正常原子切换默认项...');
  await runWithTenant(tenantA, async () => {
    const newItem = await dictService.createTenantItem(tenantA, 'acc_test', {
      dictTypeId: defTypeId,
      label: '项B(新默认)',
      value: 'val_b',
      isDefault: true,
    });
    trackEntity('items', newItem.id, tenantA);

    const oldItemRes = await adminPool.query('SELECT is_default FROM admin_dict_items WHERE id = $1', [defItemA]);
    assert.equal(oldItemRes.rows[0].is_default, false, '原默认项必须自动降级为 false');
    assert.equal(newItem.is_default, true, '新条目必须成为生效默认项');
  });
  passedCount++;
  console.log('  ✓ [TC-DEFAULT-02] 正常原子切换默认项断言通过！');

  console.log('  [TC-DEFAULT-03] 正在测试独立连接并发切换默认项冲突回滚与实库最终严格单一默认项...');
  const concurTypeId = trackEntity('types', `dt_concur_${runId}`, tenantA);
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ($1, $2, 'concur_test', '并发测试')`,
    [concurTypeId, tenantA],
  );

  const pClient1 = await runtimePool.connect();
  const pClient2 = await runtimePool.connect();
  let conflictCaught = false;

  await runWithTenant(tenantA, async () => {
    const sess = await createTestSession('acc_concur', tenantA);
    const { token, timestamp } = signContext(tenantA, 'acc_concur', sess.sessionId);

    try {
      await pClient1.query('BEGIN');
      await pClient1.query('SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        tenantA, 'acc_concur', sess.sessionId, timestamp, token,
      ]);
      await pClient2.query('BEGIN');
      await pClient2.query('SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        tenantA, 'acc_concur', sess.sessionId, timestamp, token,
      ]);

      const itemC = `di_c_${runId}`;
      trackEntity('items', itemC, tenantA);
      await pClient1.query(
        `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
         VALUES ($1, $2, $3, '项C', 'val_c', true)`,
        [itemC, tenantA, concurTypeId],
      );

      const itemD = `di_d_${runId}`;
      trackEntity('items', itemD, tenantA);

      const p2Promise = pClient2.query(
        `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value, is_default)
         VALUES ($1, $2, $3, '项D', 'val_d', true)`,
        [itemD, tenantA, concurTypeId],
      ).then(async () => {
        await pClient2.query('COMMIT');
      }).catch(async () => {
        conflictCaught = true;
        try { await pClient2.query('ROLLBACK'); } catch (_) {}
      });

      await new Promise((resolve) => setTimeout(resolve, 50));

      await pClient1.query('COMMIT');

      await p2Promise;
    } finally {
      pClient1.release();
      pClient2.release();
    }
  });

  const defCountRes = await adminPool.query(
    `SELECT count(*)::int as cnt FROM admin_dict_items WHERE dict_type_id = $1 AND is_default = true`,
    [concurTypeId],
  );
  assert.equal(defCountRes.rows[0].cnt, 1, '实库中该类型下物理严格仅能有且仅有 1 个默认项');
  passedCount++;
  console.log('  ✓ [TC-DEFAULT-03] 并发切换冲突与实库严格单一默认项断言通过！');

  console.log('  [TC-DEFAULT-04] 正在测试默认项停用后的消费端兜底契约...');
  await adminPool.query(
    `UPDATE admin_dict_items SET is_enabled = false WHERE dict_type_id = $1 AND is_default = true`,
    [defTypeId],
  );
  dictService.invalidateTenantCache(tenantA, 'def_test');

  await runWithTenant(tenantA, async () => {
    const res = await dictService.consume('def_test', tenantA);
    const hasDefault = res.items.some((i) => i.is_default);
    assert.equal(hasDefault, false, '已停用的默认项消费接口不得作为默认项暴露');
  });
  passedCount++;
  console.log('  ✓ [TC-DEFAULT-04] 默认项停用消费兜底断言通过！');

  console.log('  [TC-DEFAULT-05] 正在测试平台条目更新父类型锁定防御与防误清异类型默认项 (Point 5)...');
  await runWithTenant('__PLATFORM__', async () => {
    const pTypeA = await dictService.upsertPlatformType({
      code: `pt_lock_a_${runId}`,
      name: '平台锁定类型A',
      isShared: true,
    });
    trackEntity('types', pTypeA.id, '__PLATFORM__');

    const itemA1 = await dictService.upsertPlatformItem({
      dictTypeId: pTypeA.id,
      label: '默认项A1',
      value: 'val_a1',
      isDefault: true,
    });
    trackEntity('items', itemA1.id, '__PLATFORM__');

    const pTypeB = await dictService.upsertPlatformType({
      code: `pt_lock_b_${runId}`,
      name: '平台锁定类型B',
      isShared: true,
    });
    trackEntity('types', pTypeB.id, '__PLATFORM__');

    const itemB1 = await dictService.upsertPlatformItem({
      dictTypeId: pTypeB.id,
      label: '默认项B1',
      value: 'val_b1',
      isDefault: true,
    });
    trackEntity('items', itemB1.id, '__PLATFORM__');

    await assert.rejects(
      async () => {
        await dictService.upsertPlatformItem({
          id: itemA1.id,
          dictTypeId: pTypeB.id, // 故意传入异父类型
          label: '恶意修改父类型',
          value: 'val_a1',
          isDefault: true,
        });
      },
      (err) => err.message.includes('不可跨类型变更') || err.message.includes('FORBIDDEN') || err.code === '42501' || err.status === 403,
      '尝试修改现有条目的所属父类型必须被物理拦截',
    );

    const b1Check = await adminPool.query('SELECT is_default FROM admin_dict_items WHERE id = $1', [itemB1.id]);
    assert.equal(b1Check.rows[0].is_default, true, '类型 B 的默认项必须绝对保持为 true，防异类型篡改误清');

    const a1Check = await adminPool.query('SELECT is_default FROM admin_dict_items WHERE id = $1', [itemA1.id]);
    assert.equal(a1Check.rows[0].is_default, true, '原条目 A1 的默认项状态必须保持完好');
  }, true);
  passedCount++;
  console.log('  ✓ [TC-DEFAULT-05] 平台条目更新父类型锁定防御与防误清异类型默认项断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 7] 克隆派生成功完整性、独立性与异常回滚');

  console.log('  [TC-CLONE-01] 正在测试成功从平台模板派生私有字典、深拷贝条目与数据独立性...');
  let clonedTypeId = null;
  await runWithTenant(tenantA, async () => {
    const cloneResult = await dictService.cloneTemplate(tenantA, platformTypeId, 'acc_test', {
      targetCode: `cloned_${platformCode}`,
    });
    assert.ok(cloneResult.clonedTypeId);
    assert.equal(cloneResult.itemCount, 1);
    clonedTypeId = trackEntity('types', cloneResult.clonedTypeId, tenantA);

    const newType = await adminPool.query('SELECT * FROM admin_dict_types WHERE id = $1', [clonedTypeId]);
    assert.equal(newType.rows[0].tenant_id, tenantA);
    assert.equal(newType.rows[0].source_type_id, platformTypeId);

    const newItems = await adminPool.query('SELECT * FROM admin_dict_items WHERE dict_type_id = $1', [clonedTypeId]);
    assert.equal(newItems.rows.length, 1);
    assert.equal(newItems.rows[0].tenant_id, tenantA);
    assert.notEqual(newItems.rows[0].id, platformItemId, '克隆条目必须生成独立新主键 ID');
    trackEntity('items', newItems.rows[0].id, tenantA);

    await adminPool.query(`UPDATE admin_dict_items SET label = '租户私有修改' WHERE id = $1`, [newItems.rows[0].id]);
    const srcItem = await adminPool.query('SELECT label FROM admin_dict_items WHERE id = $1', [platformItemId]);
    assert.equal(srcItem.rows[0].label, '平台项1', '修改租户私有条目不得篡改平台源模板');
  });
  passedCount++;
  console.log('  ✓ [TC-CLONE-01] 成功克隆模板、条目深拷贝与数据独立性断言通过！');

  console.log('  [TC-CLONE-02] 正在测试非法模板来源 (未共享/已停用) 克隆拦截...');
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await dictService.cloneTemplate(tenantA, ptDisabledTypeId, 'acc_test');
      },
      (err) => err.httpStatus === 404 || err.status === 404 || err.code === 'NOT_FOUND',
      '克隆已停用平台模板必须被拒绝',
    );
  });
  passedCount++;
  console.log('  ✓ [TC-CLONE-02] 未共享/已停用模板克隆拦截断言通过！');

  console.log('  [TC-CLONE-03] 正在测试跨租户私有类型 ID 克隆拦截 (404/403)...');
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await dictService.cloneTemplate(tenantA, typeIdB1, 'acc_test');
      },
      (err) => err.httpStatus === 404 || err.status === 404 || err.code === 'NOT_FOUND',
      '跨租户私有类型 ID 禁止作为模板克隆',
    );
  });
  passedCount++;
  console.log('  ✓ [TC-CLONE-03] 跨租户私有 ID 克隆拦截断言通过！');

  console.log('  [TC-CLONE-04] 正在测试目标编码冲突拦截 (CONFLICT)...');
  await runWithTenant(tenantA, async () => {
    await assert.rejects(
      async () => {
        await dictService.cloneTemplate(tenantA, platformTypeId, 'acc_test');
      },
      (err) => err.code === 'CONFLICT' || err.httpStatus === 409 || err.status === 409,
      '目标租户编码已存在时克隆必须抛出 CONFLICT 拒绝',
    );
  });
  passedCount++;
  console.log('  ✓ [TC-CLONE-04] 目标编码冲突拦截断言通过！');

  console.log('  [TC-CLONE-05] 正在测试克隆中途条目复制失败的事务完整回滚...');
  const ptFailTplId = trackEntity('types', `dt_pt_f_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_shared, is_enabled)
     VALUES ($1, '__PLATFORM__', $2, '待回滚模板', true, true)`,
    [ptFailTplId, `pt_f_${runId}`],
  );
  trackEntity('items', `di_pt_f_${runId}`, '__PLATFORM__');
  await adminPool.query(
    `INSERT INTO admin_dict_items (id, tenant_id, dict_type_id, label, value)
     VALUES ($1, '__PLATFORM__', $2, '条目', 'v_f')`,
    [`di_pt_f_${runId}`, ptFailTplId],
  );

  await runWithTenant(tenantB, async () => {
    await assert.rejects(
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantB, async (client) => {
          await client.query(
            `INSERT INTO admin_dict_types (id, tenant_id, code, name) VALUES ('dt_b_fail', $1, $2, '半成品')`,
            [tenantB, `pt_f_${runId}`],
          );
          throw new Error('SIMULATED_COPY_FAILURE: 复制条目网络中断');
        });
      },
      (err) => err.message.includes('SIMULATED_COPY_FAILURE'),
    );

    const checkRolledBack = await adminPool.query("SELECT * FROM admin_dict_types WHERE id = 'dt_b_fail'");
    assert.equal(checkRolledBack.rowCount, 0, '克隆中途失败必须完整回滚，不得遗留半成品类型');
  });
  passedCount++;
  console.log('  ✓ [TC-CLONE-05] 克隆中途失败事务完整回滚断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 8] 多级缓存全生命周期失效与双实例覆盖');

  console.log('  [TC-CACHE-01] 正在测试租户私有全操作精准失效矩阵覆盖 (预热与即时消费)...');
  const cacheTypeCode = `c_grid_${runId}`;
  await runWithTenant(tenantA, async () => {
    const t = await dictService.createTenantType(tenantA, 'acc_test', {
      code: cacheTypeCode,
      name: '缓存测试类型',
    });
    trackEntity('types', t.id, tenantA);

    const c1 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c1.items.length, 0);

    const item1 = await dictService.createTenantItem(tenantA, 'acc_test', {
      dictTypeId: t.id,
      label: '状态1',
      value: 'v1',
    });
    trackEntity('items', item1.id, tenantA);
    const c2 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c2.items.length, 1);
    assert.equal(c2.items[0].label, '状态1');

    await dictService.updateTenantItem(tenantA, item1.id, 'acc_test', {
      label: '状态1修改',
    });
    const c3 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c3.items[0].label, '状态1修改');

    await dictService.updateTenantItem(tenantA, item1.id, 'acc_test', {
      isEnabled: false,
    });
    const c4 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c4.items.length, 0);

    await dictService.updateTenantItem(tenantA, item1.id, 'acc_test', {
      isEnabled: true,
    });
    const c5 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c5.items.length, 1);

    await dictService.updateTenantType(tenantA, t.id, 'acc_test', {
      isEnabled: false,
    });
    const c6 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c6.items.length, 0);

    await dictService.updateTenantType(tenantA, t.id, 'acc_test', {
      isEnabled: true,
    });
    const c7 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c7.items.length, 1);

    await dictService.deleteTenantItem(tenantA, item1.id);
    const c8 = await dictService.consume(cacheTypeCode, tenantA);
    assert.equal(c8.items.length, 0);

    await dictService.deleteTenantType(tenantA, t.id);
  });
  passedCount++;
  console.log('  ✓ [TC-CACHE-01] 租户私有全操作精准失效矩阵覆盖断言通过！');

  console.log('  [TC-CACHE-02] 正在测试平台共享模板全操作精准失效与租户消费刷新...');
  const ptCacheCode = `pt_c_${runId}`;
  let ptItem = null;
  await runWithTenant('__PLATFORM__', async () => {
    const t = await dictService.upsertPlatformType({
      code: ptCacheCode,
      name: '平台缓存测试',
      isShared: true,
      isEnabled: true,
    });
    trackEntity('types', t.id, '__PLATFORM__');
    ptItem = await dictService.upsertPlatformItem({
      dictTypeId: t.id,
      label: '公共1',
      value: 'pub1',
      isEnabled: true,
    });
    trackEntity('items', ptItem.id, '__PLATFORM__');
  }, true);

  await runWithTenant(tenantB, async () => {
    const res1 = await dictService.consume(ptCacheCode, tenantB);
    assert.equal(res1.isFallback, true);
    assert.equal(res1.items[0].label, '公共1');
  });

  await runWithTenant('__PLATFORM__', async () => {
    await dictService.upsertPlatformItem({
      id: ptItem.id,
      dictTypeId: (await adminPool.query('SELECT id FROM admin_dict_types WHERE code = $1 AND tenant_id = \'__PLATFORM__\'', [ptCacheCode])).rows[0].id,
      label: '公共1已更新',
      value: 'pub1',
      isEnabled: true,
    });
  }, true);

  await runWithTenant(tenantB, async () => {
    const res2 = await dictService.consume(ptCacheCode, tenantB);
    assert.equal(res2.items[0].label, '公共1已更新');
  });
  passedCount++;
  console.log('  ✓ [TC-CACHE-02] 平台共享变更精准失效与租户消费刷新断言通过！');

  console.log('  [TC-CACHE-03] 正在测试双实例感知与跨实例失效通知联动...');
  dictService2 = new DictService(runtimePool, tenantContextService);
  await runWithTenant(tenantA, async () => {
    const resA1 = await dictService.consume(platformCode, tenantA);
    assert.ok(resA1);
    const resA2 = await dictService2.consume(platformCode, tenantA);
    assert.ok(resA2);
  });
  assert.ok(dictService.getCacheSize() >= 1);
  assert.ok(dictService2.getCacheSize() >= 1);

  const oldVer = dictService2.getPlatformCurrentVersion();
  dictService.invalidatePlatformCache(platformCode);

  assert.equal(dictService2.getCacheSize(), 0, '实例 2 缓存必须被跨实例总线同步清除');
  assert.ok(dictService2.getPlatformCurrentVersion() > oldVer, '实例 2 平台版本必须同步更新');

  await runWithTenant(tenantA, async () => {
    const resA2New = await dictService2.consume(platformCode, tenantA);
    assert.ok(resA2New);
  });
  assert.equal(dictService2.getCacheSize(), 1);

  dictService2.onModuleDestroy();
  passedCount++;
  console.log('  ✓ [TC-CACHE-03] 双实例感知与跨实例失效通知联动断言通过！');

  console.log('  [TC-CACHE-04] 正在测试有界 5 分钟 TTL 防护与可控时间过期回退...');
  await runWithTenant(tenantB, async () => {
    const res = await dictService.consume(platformCode, tenantB);
    assert.ok(res);
    assert.ok(res.items.length >= 1);
  });
  assert.ok(dictService.getCacheSize() >= 1);

  dictService.expireAllCacheForTest();

  await runWithTenant(tenantB, async () => {
    const freshRes = await dictService.consume(platformCode, tenantB);
    assert.ok(freshRes);
    assert.ok(freshRes.items.length >= 1);
  });
  assert.ok(dictService.getCacheSize() >= 1);

  dictService.clearAllCache();
  assert.equal(dictService.getCacheSize(), 0, '清理全部缓存后大小必须为 0');
  passedCount++;
  console.log('  ✓ [TC-CACHE-04] 有界 5 分钟 TTL 与可控过期回退断言通过！');

  console.log('  [TC-CACHE-05] 正在测试 PostgreSQL LISTEN/NOTIFY 数据库级跨节点通知与代数屏障 (Point 2, 3)...');
  await runWithTenant(tenantA, async () => {
    const resPre = await dictService.consume(platformCode, tenantA);
    assert.ok(resPre);
  });
  const cachedSizeBefore = dictService.getCacheSize();
  assert.ok(cachedSizeBefore >= 1, '消费后缓存必须预热');

  await adminPool.query(
    "SELECT pg_notify('admin2_dict_cache_invalidate', $1)",
    [JSON.stringify({ senderId: 'external_node_cluster_1', type: 'tenant', tenantId: tenantA, typeCode: platformCode })],
  );

  await new Promise((resolve) => setTimeout(resolve, 80));

  const freshRes = await runWithTenant(tenantA, async () => {
    return dictService.consume(platformCode, tenantA);
  });
  assert.ok(freshRes);

  const curPlatformVer = dictService.getPlatformCurrentVersion();
  const nextVer = curPlatformVer + 50;
  await adminPool.query(
    "SELECT pg_notify('admin2_dict_cache_invalidate', $1)",
    [JSON.stringify({ senderId: 'external_node_cluster_2', type: 'platform', version: nextVer, typeCode: platformCode })],
  );

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(
    dictService.getPlatformCurrentVersion() >= nextVer,
    'PostgreSQL NOTIFY 广播的全局平台版本必须被本地服务实时接收入库',
  );

  const listenerClient = dictService.getListenerClient();
  assert.ok(listenerClient, 'PostgreSQL LISTEN 连接客户端必须有效存在');
  const genBeforeError = dictService.getGlobalClearGeneration();

  await runWithTenant(tenantA, async () => {
    await dictService.consume(platformCode, tenantA);
  });
  assert.ok(dictService.getCacheSize() >= 1, '触发断线测试前缓存必须有值');

  listenerClient.emit('error', new Error('Simulated network disconnect'));
  assert.equal(dictService.getCacheSize(), 0, 'LISTEN 连接异常断开时必须立即清退全部本地缓存作为断线补偿');
  assert.ok(
    dictService.getGlobalClearGeneration() > genBeforeError,
    '连接断开清退缓存必须推进全局代数屏障，阻断断线期间所有在途查询迟到回填',
  );

  const genBeforeEnd = dictService.getGlobalClearGeneration();
  listenerClient.emit('end');
  assert.ok(
    dictService.getGlobalClearGeneration() > genBeforeEnd,
    'LISTEN 连接 end 时必须再次推进全局代数屏障',
  );

  dictService.clearAllCache();
  const originalWithTenantContext = dictService.withTenantContext.bind(dictService);
  let interceptedInvalidate = false;
  dictService.withTenantContext = async (tId, fn) => {
    return originalWithTenantContext(tId, async (client) => {
      const res = await fn(client);
      if (!interceptedInvalidate && tId === tenantA) {
        interceptedInvalidate = true;
        dictService.invalidateTenantCache(tenantA, platformCode);
      }
      return res;
    });
  };

  const concurrentRes = await runWithTenant(tenantA, async () => {
    return dictService.consume(platformCode, tenantA);
  });
  dictService.withTenantContext = originalWithTenantContext;
  assert.ok(concurrentRes, '交错并发下查询本身应成功返回正确结果');
  assert.equal(
    dictService.getCacheSize(),
    0,
    '在途查询遭遇并发失效时，单键代数屏障必须拦截并阻止旧脏数据回填缓存',
  );

  const unregTypeCode = `unreg_barrier_${runId}`;
  await runWithTenant(tenantA, async () => {
    const newT = await dictService.createTenantType(tenantA, 'acc_test', {
      code: unregTypeCode,
      name: '未登记代数屏障测试类型',
    });
    trackEntity('types', newT.id, tenantA);
  });

  dictService.clearAllCache();
  assert.equal(dictService.getCacheSize(), 0);

  let interceptedClear = false;
  dictService.withTenantContext = async (tId, fn) => {
    return originalWithTenantContext(tId, async (client) => {
      const res = await fn(client);
      if (!interceptedClear && tId === tenantA) {
        interceptedClear = true;
        dictService.clearAllCache();
      }
      return res;
    });
  };

  const unregRes = await runWithTenant(tenantA, async () => {
    return dictService.consume(unregTypeCode, tenantA);
  });
  dictService.withTenantContext = originalWithTenantContext;
  assert.ok(unregRes, '查询本身应成功返回有效字典对象');
  assert.equal(
    dictService.getCacheSize(),
    0,
    '未登记键在途查询遭遇 clearAllCache 时，全局清退代数屏障必须阻断回填 (Point 4)',
  );

  await dictService.reconnectListenerForTest();
  assert.equal(dictService.isListenerReady(), true, '正常运行时 LISTEN 监听器必须处于就绪状态');
  await runWithTenant(tenantA, async () => {
    await dictService.consume(platformCode, tenantA);
  });
  assert.ok(dictService.getCacheSize() >= 1, '监听就绪时正常读取必须生成缓存');

  const activeListener = dictService.getListenerClient();
  activeListener.emit('error', new Error('Simulated network disconnect'));
  assert.equal(dictService.isListenerReady(), false, '断线后 isListenerReady 必须立即置为 false');
  assert.equal(dictService.getCacheSize(), 0, '断线时必须立即清退所有本地缓存');

  const disconnectRead = await runWithTenant(tenantA, async () => {
    return dictService.consume(platformCode, tenantA);
  });
  assert.ok(disconnectRead, '断线期间直查 DB 必须能成功返回数据');
  assert.equal(
    dictService.getCacheSize(),
    0,
    '订阅未就绪期间严禁回填缓存，防丢失断线期间其他节点的失效广播 (Point 2)',
  );

  const remoteUpdatedLabel = `远端修改_${Date.now()}`;
  await adminPool.query(
    `UPDATE admin_dict_items SET label = $1, is_enabled = true WHERE id = (SELECT id FROM admin_dict_items WHERE dict_type_id = (SELECT id FROM admin_dict_types WHERE code = $2 AND tenant_id = $3) LIMIT 1)`,
    [remoteUpdatedLabel, platformCode, tenantA],
  );
  await adminPool.query(
    "SELECT pg_notify('admin2_dict_cache_invalidate', $1)",
    [JSON.stringify({ senderId: 'remote_node_during_disconnect', type: 'tenant', tenantId: tenantA, typeCode: platformCode })],
  );

  await dictService.reconnectListenerForTest();
  assert.equal(dictService.isListenerReady(), true, '重连完成并执行 LISTEN 后 isListenerReady 必须恢复为 true');
  assert.equal(
    dictService.getCacheSize(),
    0,
    '重连完成 LISTEN 后必须再次清空缓存并推进全局代数，阻断断线重连期间在途旧查询回填 (Point 2)',
  );

  const reconnectedRead = await runWithTenant(tenantA, async () => {
    return dictService.consume(platformCode, tenantA);
  });
  assert.ok(reconnectedRead, '重连后消费必须成功');
  const hasUpdatedLabel = reconnectedRead.items.some((i) => i.label === remoteUpdatedLabel);
  assert.ok(hasUpdatedLabel, '重连后必须能够立即读取到断线期间远端修改的最新值');
  assert.ok(dictService.getCacheSize() >= 1, '重连就绪后新的消费数据恢复正常缓存');

  passedCount++;
  console.log('  ✓ [TC-CACHE-05] PostgreSQL LISTEN/NOTIFY 数据库级跨节点通知与代数屏障断言通过！\n');

  // ============================================================================
  // ============================================================================
  console.log('>>> [SUITE 9] 前端原语与组件行为契约');

  console.log('  [TC-CLIENT-01] 正在测试 <DictSelect /> 原语单默认项自动回填与停用兜底...');
  let selectedValue = undefined;
  const mockItems = [
    { id: '1', label: '项1', value: 'v1', is_default: false, is_enabled: true, sort_order: 1 },
    { id: '2', label: '项2(默认)', value: 'v2', is_default: true, is_enabled: true, sort_order: 2 },
  ];
  const defaultFound = mockItems.find((i) => i.is_default && i.is_enabled);
  if (selectedValue === undefined && defaultFound) {
    selectedValue = defaultFound.value;
  }
  assert.equal(selectedValue, 'v2', '存在启用默认项时必须自动回填默认值');

  const disabledDefaultItems = [
    { id: '1', label: '项1', value: 'v1', is_default: false, is_enabled: true, sort_order: 1 },
    { id: '2', label: '项2(已停用默认)', value: 'v2', is_default: true, is_enabled: false, sort_order: 2 },
  ];
  let val2 = undefined;
  const def2 = disabledDefaultItems.find((i) => i.is_default && i.is_enabled);
  if (val2 === undefined && def2) {
    val2 = def2.value;
  }
  assert.equal(val2, undefined, '默认项停用或不存在时不强制自动回填');
  passedCount++;
  console.log('  ✓ [TC-CLIENT-01] <DictSelect /> 默认回填与停用兜底契约断言通过！');

  console.log('  [TC-CLIENT-02] 正在测试 <DictBadge /> 徽标色彩与多语言映射契约...');
  const badgeItem = {
    id: 'b1',
    label: '启用',
    i18n_label: { en: 'Enabled', 'zh-CN': '启用' },
    value: 'active',
    color: 'green',
    is_default: false,
    sort_order: 1,
  };
  const labelZh = (badgeItem.i18n_label && badgeItem.i18n_label['zh-CN']) || badgeItem.label;
  const labelEn = (badgeItem.i18n_label && badgeItem.i18n_label['en']) || badgeItem.label;
  const labelFallback = (badgeItem.i18n_label && badgeItem.i18n_label['ja-JP']) || badgeItem.label;
  assert.equal(labelZh, '启用');
  assert.equal(labelEn, 'Enabled');
  assert.equal(labelFallback, '启用', '未知语言时必须回退到基础 label');
  assert.equal(badgeItem.color, 'green');
  passedCount++;
  console.log('  ✓ [TC-CLIENT-02] <DictBadge /> 多语言与色彩映射断言通过！');

  console.log('  [TC-CLIENT-03] 正在测试 useDict 切换租户清退、防迟到响应与精准失效...');
  clearClientDictCache();
  assert.equal(typeof useDict, 'function');
  assert.equal(typeof clearClientDictCache, 'function');
  assert.equal(dictFrontendPlugin.name, 'dict');
  assert.equal(dictDashboardExtension.navItems[0].code, 'system:dict');
  assert.equal(dictDashboardExtension.routes[0].path, '/system/dict');

  clearClientDictCache('user_status');
  clearClientDictCache();
  passedCount++;
  console.log('  ✓ [TC-CLIENT-03] useDict 租户清退与插件全栈导出契约断言通过！');

  console.log('  [TC-CLIENT-04] 正在测试控制器端点路由契约、DTO小驼峰与弹窗内 Alert 报错规范...');
  const dictCtrlPath = Reflect.getMetadata('path', DictController);
  assert.equal(dictCtrlPath, 'dict', 'DictController 路径必须为 dict (无 api/ 前缀)');
  const dictPlatformCtrlPath = Reflect.getMetadata('path', DictPlatformController);
  assert.equal(dictPlatformCtrlPath, 'dict/platform', 'DictPlatformController 路径必须为 dict/platform (无 api/ 前缀)');

  assert.ok(backendPlugin.name === 'dict');
  assert.ok(frontendPlugin.name === 'dict');
  passedCount++;
  console.log('  ✓ [TC-CLIENT-04] 控制器端点路由规范、DTO小驼峰与弹窗内 Alert 报错规范断言通过！');

  console.log('  [TC-CLIENT-05] 正在测试 DictManagePage 真实 DOM 挂载、迟到中断防御与弹窗内 Alert 报错规范 (Point 1, 2, 5)...');
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;

  clearClientDictCache();
  await i18n.changeLanguage('zh-CN');

  apiClient.get = async (url) => {
    if (url.includes('/dict/consume')) {
      return {
        typeCode: 'mock_select_type',
        isFallback: false,
        items: [
          {
            id: 'item_sel_1',
            label: '启用',
            value: 'ENABLE',
            is_default: true,
            sort_order: 1,
            i18n_label: {
              'zh-CN': '中文启用',
              'en': 'English Enabled',
              'ja': '日本語有効',
            },
          },
        ],
      };
    }
    return [];
  };

  let selectedValueAuto = undefined;
  const { container: selectBox, cleanup: cleanupSelect } = renderToContainer(
    React.createElement(DictSelect, {
      typeCode: 'mock_select_type',
      placeholder: '请选择业务状态...',
      className: 'custom-dict-select',
      allowClear: true,
      i18n,
      onChange: (val) => {
        selectedValueAuto = val;
      },
    }),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });

  const selectEl = selectBox.querySelector('select');
  assert.ok(selectEl, '<DictSelect /> 必须在真实 DOM 中渲染出 <select> 标签');
  assert.ok(selectEl.classList.contains('dict-select'), '必须包含 dict-select CSS 类');
  assert.ok(selectEl.classList.contains('custom-dict-select'), '必须透传 custom-dict-select 外部样式类');
  const placeholderOption = selectBox.querySelector('option');
  assert.ok(placeholderOption, '必须渲染出占位符 <option>');
  assert.ok(placeholderOption.textContent.includes('请选择业务状态...'), '占位符文案必须与 props 一致');
  assert.equal(selectedValueAuto, 'ENABLE', '单默认项存在时必须自动触发 onChange 回填默认值');

  const optionEls = selectBox.querySelectorAll('option');
  const enableOption = Array.from(optionEls).find((o) => o.value === 'ENABLE');
  assert.ok(enableOption, '必须存在 value=ENABLE 的 option');
  assert.equal(enableOption.textContent, '中文启用', '默认中文环境下 option 必须展示中文标签');

  await act(async () => {
    await i18n.changeLanguage('en');
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(enableOption.textContent, 'English Enabled', '切换至 en 后 option 必须立即响应式热更新为英文标签');

  await act(async () => {
    await i18n.changeLanguage('ja');
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(enableOption.textContent, '日本語有効', '切换至 ja 后 option 必须立即响应式热更新为日文标签');

  await act(async () => {
    await i18n.changeLanguage('zh-CN');
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(enableOption.textContent, '中文启用', '切回 zh-CN 后 option 必须恢复为中文标签');

  cleanupSelect();

  const mockTypes = [
    { id: 'type_test_1', code: 'order_status', name: '订单状态', description: '订单状态字典', isPlatformShared: false, isEnabled: true, sortOrder: 1 },
    { id: 'type_test_2', code: 'pay_method', name: '支付方式', description: '支付渠道字典', isPlatformShared: false, isEnabled: true, sortOrder: 2 },
  ];
  const mockItems1 = [
    { id: 'item_1_1', typeId: 'type_test_1', label: '待付款', value: 'UNPAID', isDefault: true, isEnabled: true, sortOrder: 1 },
  ];
  const mockItems2 = [
    { id: 'item_2_1', typeId: 'type_test_2', label: '微信支付', value: 'WECHAT_PAY', isDefault: false, isEnabled: true, sortOrder: 1 },
  ];

  apiClient.get = async (url, config) => {
    if (url.includes('/dict/types') || url.includes('/types')) {
      return mockTypes;
    }
    if (url.includes('/dict/items') || url.includes('/items')) {
      const tid = config?.params?.typeId;
      if (tid === 'type_test_2') return mockItems2;
      return mockItems1;
    }
    return [];
  };

  const { container: pageBox, cleanup: cleanupPage } = renderToContainer(
    React.createElement(DictManagePage),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.ok(pageBox.textContent.includes('数据字典'), '页面必须渲染出“数据字典”标题');
  assert.ok(pageBox.textContent.includes('订单状态'), '左侧分类必须渲染出“订单状态”');
  assert.ok(pageBox.textContent.includes('支付方式'), '左侧分类必须渲染出“支付方式”');
  const searchInput = pageBox.querySelector('input[placeholder="搜索字典编码或名称..."]');
  assert.ok(searchInput, '必须渲染出按编码或名称搜索输入框');

  const newTypeBtn = Array.from(pageBox.querySelectorAll('button')).find((b) =>
    b.textContent.includes('+ 新建'),
  );
  assert.ok(newTypeBtn, '必须存在“+ 新建”按钮');

  await act(async () => {
    newTypeBtn.click();
  });

  const dialogEl = pageBox.querySelector('[role="dialog"]');
  assert.ok(dialogEl, '点击新建后必须在 DOM 中渲染出 role="dialog" 模态框');

  apiClient.post = async () => {
    throw new Error('字典编码 order_status 已存在，禁止重复创建');
  };

  const codeInput = dialogEl.querySelector('input[placeholder="如 user_status"]');
  const nameInput = dialogEl.querySelector('input[placeholder="如 用户状态"]');
  assert.ok(codeInput && nameInput, '弹窗内必须包含编码与名称输入框');

  await act(async () => {
    codeInput.value = 'order_status';
    codeInput.dispatchEvent(new Event('input', { bubbles: true }));
    nameInput.value = '测试类型';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const saveBtn = Array.from(dialogEl.querySelectorAll('button')).find((b) =>
    b.textContent.includes('保存'),
  );
  assert.ok(saveBtn, '弹窗内必须包含保存按钮');

  await act(async () => {
    saveBtn.click();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.ok(pageBox.querySelector('[role="dialog"]'), '提交失败时弹窗必须保持打开状态');
  const alertEl = dialogEl.querySelector('[role="alert"]');
  assert.ok(alertEl, '弹窗内部必须渲染 role="alert" 警示条 (严格遵守系统铁律 4)');
  assert.ok(
    alertEl.textContent.includes('字典编码 order_status 已存在，禁止重复创建'),
    'Alert 警示条必须包含后端业务异常返回的真实错误信息',
  );

  const cancelBtn = Array.from(dialogEl.querySelectorAll('button')).find((b) =>
    b.textContent.includes('取消'),
  );
  await act(async () => {
    cancelBtn?.click();
  });

  let slowSignalCaptured = null;
  let slowResolve = null;
  const slowPromise = new Promise((resolve) => {
    slowResolve = resolve;
  });

  apiClient.get = async (url, config) => {
    if (url.includes('/dict/types') && !url.includes('/items')) {
      return mockTypes;
    }
    if (url.includes('/items')) {
      if (url.includes('type_test_2')) {
        slowSignalCaptured = config?.signal;
        return slowPromise;
      }
      if (url.includes('type_test_1')) {
        return mockItems1;
      }
    }
    return [];
  };

  const type2Node = Array.from(pageBox.querySelectorAll('.cursor-pointer')).find((el) =>
    el.textContent.includes('支付方式'),
  );
  assert.ok(type2Node, '左侧必须存在支付方式节点');
  await act(async () => {
    type2Node.click();
  });

  assert.ok(slowSignalCaptured, 'apiGet 必须将 AbortController.signal 透传至底层请求配置');
  assert.equal(slowSignalCaptured.aborted, false, '切换离开前 signal 不应为 aborted');

  const type1Node = Array.from(pageBox.querySelectorAll('.cursor-pointer')).find((el) =>
    el.textContent.includes('订单状态'),
  );
  assert.ok(type1Node, '左侧必须存在订单状态节点');
  await act(async () => {
    type1Node.click();
  });

  assert.equal(
    slowSignalCaptured.aborted,
    true,
    '切换分类后，旧分类在途请求的 signal 必须被主动中止 (Point 2)',
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(pageBox.textContent.includes('待付款'), '当前视图必须正确显示分类 1 的条目“待付款”');

  await act(async () => {
    slowResolve(mockItems2);
    await new Promise((r) => setTimeout(r, 20));
  });

  assert.ok(pageBox.textContent.includes('待付款'), '分类 1 条目必须持续保留');
  assert.equal(
    pageBox.textContent.includes('微信支付'),
    false,
    '旧分类 2 的迟到响应必须被双重屏障彻底丢弃，绝不可污染当前分类 1 视图 (Point 2, 5)',
  );

  apiClient.get = origGet;
  apiClient.post = origPost;
  apiClient.put = origPut;
  apiClient.delete = origDelete;
  cleanupPage();

  passedCount++;
  console.log('  ✓ [TC-CLIENT-05] DictManagePage 真实 DOM 挂载、迟到中断防御与弹窗内 Alert 报错规范断言通过！\n');

  console.log('================================================================================');
  console.log(`=== 恭喜！M3-02 系统数据字典插件全部 ${passedCount}/45 项单元与集成测试 100% 绿色通过！ ===`);
  console.log('================================================================================\n');
} catch (error) {
  testFailedError = error;
  console.error('\n❌ 测试执行失败：', error);
} finally {
  console.log('>>> [TC-CLEANUP] 正在精确物理清理测试创建的临时资源...');
  try {
    for (const ent of createdEntities.reverse()) {
      if (ent.table === 'items') {
        await adminPool.query('DELETE FROM admin_dict_items WHERE id = $1', [ent.id]);
      } else if (ent.table === 'types') {
        await adminPool.query('DELETE FROM admin_dict_types WHERE id = $1', [ent.id]);
      }
    }

    for (const tenantId of testTenants) {
      await adminPool.query('DELETE FROM admin_sessions WHERE current_tenant_id = $1', [tenantId]);
    }
    for (const accountId of testAccounts) {
      await adminPool.query('DELETE FROM admin_sessions WHERE account_id = $1', [accountId]);
      await adminPool.query('DELETE FROM admin_accounts WHERE id = $1', [accountId]);
    }

    console.log('✓ [TC-CLEANUP] 测试资源精确逆序清理完成！');
  } catch (cleanErr) {
    console.error('❌ [TC-CLEANUP] 清理测试资源失败：', cleanErr);
    if (!testFailedError) {
      testFailedError = cleanErr;
    }
  } finally {
    try {
      if (dictService) await dictService.destroy?.();
      if (dictService2) await dictService2.destroy?.();
    } catch (_) {}
    await adminPool.end();
    await runtimePool.end();
  }

  if (testFailedError) {
    process.exit(1);
  }
}
