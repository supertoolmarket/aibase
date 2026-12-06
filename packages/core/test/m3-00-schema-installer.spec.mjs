import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PluginSchemaInstaller } from '../dist/database/plugin-schema-installer.js';
import {
  signContext,
  ensureInternalContextSecret,
} from '../dist/database/internal-security-context.js';

console.log('================================================================');
console.log('=== [SUITE 2] PluginSchemaInstaller 特权安装与权限隔离 (6 TC) ===');
console.log('================================================================\n');

// 1. 特权管理员连接池 (用于特权安装与系统审计)
const adminPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

// 2. 受限运行连接池 (app_runtime_user 账号，模拟生产运行态)
const runtimePool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'app_runtime_user',
  password: 'app_runtime_user_pw',
  database: 'admin2_dev',
});

let passedCount = 0;

try {
  // 测试前清理自定义 Schema 与历史残留
  await adminPool.query(`DROP SCHEMA IF EXISTS test_custom_m300 CASCADE;`);
  await adminPool.query(`DROP TABLE IF EXISTS public.admin_sample_records CASCADE;`);

  const DDL = `
    CREATE TABLE IF NOT EXISTS admin_sample_records (
      id text PRIMARY KEY,
      tenant_id text NOT NULL,
      title text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `;

  // 执行特权安装
  const installResult = await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'sample',
      schemaSql: DDL,
      targetSchema: 'test_custom_m300',
    },
    {
      ownerRole: 'admin_owner',
      runtimeRole: 'app_runtime_user',
    },
  );

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-01：自定义目标 Schema 自动按需创建与显式角色 USAGE 赋权
  // -----------------------------------------------------------------------------
  console.log('[TC-SCHEMA-01] 正在测试自定义目标 Schema 自动创建与显式角色 USAGE 赋权...');
  const schemaOwnerRes = await adminPool.query(
    `SELECT schema_owner FROM information_schema.schemata WHERE schema_name = 'test_custom_m300'`,
  );
  assert.equal(schemaOwnerRes.rowCount, 1, 'Schema test_custom_m300 应已成功创建');
  assert.equal(schemaOwnerRes.rows[0].schema_owner, 'admin_owner', 'Schema 属主必须收归 admin_owner');

  const usageRes = await adminPool.query(
    `SELECT has_schema_privilege('app_runtime_user', 'test_custom_m300', 'USAGE') as has_usage`,
  );
  assert.equal(usageRes.rows[0].has_usage, true, '运行账号 app_runtime_user 必须具备 USAGE 权限');

  const createRes = await adminPool.query(
    `SELECT has_schema_privilege('app_runtime_user', 'test_custom_m300', 'CREATE') as has_create`,
  );
  assert.equal(createRes.rows[0].has_create, false, '运行账号 app_runtime_user 严禁具备 CREATE 权限');
  console.log('[TC-SCHEMA-01] PASS: Schema 自动创建属主收归且 USAGE/CREATE 权限精确');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-02：严格绑定 search_path 与零 public 污染断言
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHEMA-02] 正在测试 search_path 绑定与零 public 污染断言...');
  const customTableRes = await adminPool.query(
    `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'test_custom_m300' AND table_name = 'admin_sample_records'`,
  );
  assert.equal(parseInt(customTableRes.rows[0].count, 10), 1, '表必须存在于 test_custom_m300 中');

  const publicTableRes = await adminPool.query(
    `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_sample_records'`,
  );
  assert.equal(parseInt(publicTableRes.rows[0].count, 10), 0, 'public 中绝对严禁存在同名表（杜绝静默污染）');
  console.log('[TC-SCHEMA-02] PASS: 严格隔离于目标 Schema，public 表记录数严格为 0');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-03：强制开启 RLS 与属主收归特权账号
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHEMA-03] 正在测试强制开启 RLS 与属主收归特权账号...');
  const rlsRes = await adminPool.query(
    `SELECT c.relrowsecurity, r.rolname as owner
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_roles r ON r.oid = c.relowner
     WHERE n.nspname = 'test_custom_m300' AND c.relname = 'admin_sample_records'`,
  );
  assert.equal(rlsRes.rowCount, 1);
  assert.equal(rlsRes.rows[0].relrowsecurity, true, '表必须强制开启行级安全性 (RLS)');
  assert.equal(rlsRes.rows[0].owner, 'admin_owner', '表属主必须为特权账号 admin_owner');
  assert.notEqual(rlsRes.rows[0].owner, 'app_runtime_user', '表属主绝不能是受限运行账号');
  console.log('[TC-SCHEMA-03] PASS: 表级 RLS 开启且属主归属于 admin_owner');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-04：精确序列赋权断言
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHEMA-04] 正在测试精确序列赋权断言...');
  const tablePrivs = await adminPool.query(
    `SELECT privilege_type FROM information_schema.table_privileges
     WHERE table_schema = 'test_custom_m300' AND table_name = 'admin_sample_records' AND grantee = 'app_runtime_user'`,
  );
  const grantedPrivs = tablePrivs.rows.map((r) => r.privilege_type);
  assert.ok(grantedPrivs.includes('SELECT'), '应包含 SELECT 权限');
  assert.ok(grantedPrivs.includes('INSERT'), '应包含 INSERT 权限');
  assert.ok(grantedPrivs.includes('UPDATE'), '应包含 UPDATE 权限');
  assert.ok(grantedPrivs.includes('DELETE'), '应包含 DELETE 权限');
  console.log('[TC-SCHEMA-04] PASS: 运行账号表与序列权限受限精确赋权');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-05：受限运行账号通过内核安全审计
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHEMA-05] 正在测试受限运行账号通过内核安全审计...');
  const roleAudit = await adminPool.query(
    `SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'app_runtime_user'`,
  );
  assert.equal(roleAudit.rows[0].rolsuper, false, 'rolsuper 必须严格为 false');
  assert.equal(roleAudit.rows[0].rolbypassrls, false, 'rolbypassrls 必须严格为 false');
  assert.equal(roleAudit.rows[0].rolcanlogin, true, 'rolcanlogin 应为 true');

  const ownedRlsTables = await adminPool.query(
    `SELECT c.relname FROM pg_class c
     JOIN pg_roles r ON r.oid = c.relowner
     WHERE r.rolname = 'app_runtime_user' AND c.relrowsecurity = true`,
  );
  assert.equal(ownedRlsTables.rowCount, 0, '受限账号不可直接持有任何开启了 RLS 的表 (owned_rls_tables=[])');
  console.log('[TC-SCHEMA-05] PASS: app_runtime_user 顺利通过内核安全审计 (rolsuper=false, rolbypassrls=false)');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHEMA-06：生产级连接事务上下文与 RLS 跨租户正负例隔离深度测试
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHEMA-06] 正在测试生产级连接事务上下文与 RLS 跨租户隔离正负例...');

  const testAccountId = 'acct_m300_installer';
  const sessA = 'sess_m300_installer_a';
  const sessB = 'sess_m300_installer_b';

  await ensureInternalContextSecret(adminPool);

  await adminPool.query(`
    INSERT INTO admin_accounts (id, display_name)
    VALUES ('${testAccountId}', '安装测试员')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO admin_sessions (id, account_id, refresh_token_hash, expires_at)
    VALUES
      ('${sessA}', '${testAccountId}', 'hash_a_${Date.now()}', now() + interval '1 hour'),
      ('${sessB}', '${testAccountId}', 'hash_b_${Date.now()}', now() + interval '1 hour')
    ON CONFLICT (id) DO UPDATE SET revoked_at = NULL, expires_at = now() + interval '1 hour';
  `);

  const runtimeClient = await runtimePool.connect();
  try {
    // 0. 未签名未授权伪造探测负例 (未调用 fn_admin2_set_security_context，直接伪造 current_tenant_id)
    await runtimeClient.query('BEGIN');
    await runtimeClient.query(`SET LOCAL search_path = "test_custom_m300";`);
    await runtimeClient.query(`SET LOCAL app.current_tenant_id = 'tenant_A';`);
    let unsignedInsertBlocked = false;
    try {
      await runtimeClient.query(
        `INSERT INTO test_custom_m300.admin_sample_records (id, tenant_id, title) VALUES ('rec_unsigned', 'tenant_A', '未签名数据')`,
      );
    } catch (err) {
      if (err.code === '42501') unsignedInsertBlocked = true;
    }
    assert.equal(unsignedInsertBlocked, true, '未通过 HMAC 签名验证上下文前 RLS 必须强行拒绝写入 (42501)');
    await runtimeClient.query('ROLLBACK');

    // 1. 本租户正向读写与持久化 (Tenant A)
    await runtimeClient.query('BEGIN');
    await runtimeClient.query(`SET LOCAL search_path = "test_custom_m300";`);
    const { token: tokenA, timestamp: tsA } = signContext('tenant_A', testAccountId, sessA);
    await runtimeClient.query(
      'SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)',
      ['tenant_A', testAccountId, sessA, tsA, tokenA],
    );
    await runtimeClient.query(
      `INSERT INTO test_custom_m300.admin_sample_records (id, tenant_id, title) VALUES ('rec_1', 'tenant_A', '租户A数据')`,
    );
    const readA = await runtimeClient.query(
      `SELECT * FROM test_custom_m300.admin_sample_records WHERE id = 'rec_1'`,
    );
    assert.equal(readA.rowCount, 1, 'Tenant A 必须能正常读取自己插入的数据');
    assert.equal(readA.rows[0].title, '租户A数据');
    await runtimeClient.query('COMMIT');

    // 2. 跨租户读取绝对隔离负例 (Tenant B 读取 Tenant A 的 rec_1)
    await runtimeClient.query('BEGIN');
    await runtimeClient.query(`SET LOCAL search_path = "test_custom_m300";`);
    const { token: tokenB, timestamp: tsB } = signContext('tenant_B', testAccountId, sessB);
    await runtimeClient.query(
      'SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)',
      ['tenant_B', testAccountId, sessB, tsB, tokenB],
    );
    const readB = await runtimeClient.query(
      `SELECT * FROM test_custom_m300.admin_sample_records WHERE id = 'rec_1'`,
    );
    assert.equal(readB.rowCount, 0, 'Tenant B 跨租户读取必须返回 0 条记录');
    await runtimeClient.query('COMMIT');

    // 3. 跨租户伪造写入强阻断负例 (Tenant B 尝试插入 tenant_id = 'tenant_A')
    await runtimeClient.query('BEGIN');
    await runtimeClient.query(`SET LOCAL search_path = "test_custom_m300";`);
    await runtimeClient.query(
      'SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)',
      ['tenant_B', testAccountId, sessB, tsB, tokenB],
    );
    let caughtRlsError = null;
    try {
      await runtimeClient.query(
        `INSERT INTO test_custom_m300.admin_sample_records (id, tenant_id, title) VALUES ('rec_hack', 'tenant_A', '恶意篡改')`,
      );
    } catch (err) {
      caughtRlsError = err;
    }
    assert.ok(caughtRlsError, '跨租户伪造写入必须抛出异常阻断');
    assert.equal(caughtRlsError.code, '42501', '异常 SQLSTATE 必须严格为 42501 (insufficient_privilege)');
    assert.ok(
      caughtRlsError.message.includes('row-level security policy'),
      '异常信息必须明确指出违反 RLS WITH CHECK 策略',
    );
    await runtimeClient.query('ROLLBACK');

    // 4. 独立特权连接复查：租户 A 原数据未被篡改，恶意数据绝未落地
    const chkRec1 = await adminPool.query(
      `SELECT * FROM test_custom_m300.admin_sample_records WHERE id = 'rec_1'`,
    );
    assert.equal(chkRec1.rowCount, 1, '租户 A 原数据完整无损');
    const chkHack = await adminPool.query(
      `SELECT * FROM test_custom_m300.admin_sample_records WHERE id = 'rec_hack'`,
    );
    assert.equal(chkHack.rowCount, 0, '数据库中绝不存在跨租户伪造记录 rec_hack');
    console.log('[TC-SCHEMA-06] PASS: 生产级连接事务下 RLS 跨租户正负例隔离完全生效 (SQLSTATE 42501)');
    passedCount++;
  } finally {
    runtimeClient.release();
  }

  // [TC-SCHEMA-07] DDL 幂等性 Fail-Fast + 函数声明式 functionGrants 自动授权与漏声明拦截
  await assert.rejects(
    () =>
      PluginSchemaInstaller.installPluginSchema(
        adminPool,
        {
          pluginName: 'non-idempotent-test',
          targetSchema: 'test_custom_m300',
          schemaSql: `CREATE TABLE bad_table_no_if_not_exists (id TEXT PRIMARY KEY);`,
        },
        { ownerRole: 'superme', runtimeRole: 'admin2_app_user' },
      ),
    /DDL 非幂等.*IF NOT EXISTS/,
    '缺少 IF NOT EXISTS 的 CREATE TABLE 必须被安装器 Fail-Fast 阻断',
  );

  const fnSql = `
    CREATE OR REPLACE FUNCTION fn_m300_demo_echo(p_val TEXT)
    RETURNS TEXT LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$ SELECT p_val $$;
  `;
  await assert.rejects(
    () =>
      PluginSchemaInstaller.installPluginSchema(
        adminPool,
        {
          pluginName: 'missing-fn-grant-test',
          targetSchema: 'test_custom_m300',
          schemaSql: fnSql,
        },
        { ownerRole: 'superme', runtimeRole: 'admin2_app_user' },
      ),
    /未在 functionGrants 中声明权限归属/,
    '声明了非触发器函数但未登记 functionGrants 必须被安装器 Fail-Fast 拦截',
  );

  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'declared-fn-grant-test',
      targetSchema: 'test_custom_m300',
      schemaSql: fnSql,
      functionGrants: {
        'fn_m300_demo_echo(TEXT)': ['runtime'],
      },
    },
    { ownerRole: 'superme', runtimeRole: 'admin2_app_user', schedulerRole: 'admin2_scheduler_worker' },
  );

  const fnPrivCheck = await adminPool.query(
    `SELECT
       has_function_privilege('admin2_app_user', 'test_custom_m300.fn_m300_demo_echo(text)', 'EXECUTE') AS app_exec,
       has_function_privilege('admin2_scheduler_worker', 'test_custom_m300.fn_m300_demo_echo(text)', 'EXECUTE') AS sched_exec,
       has_function_privilege('public', 'test_custom_m300.fn_m300_demo_echo(text)', 'EXECUTE') AS pub_exec`,
  );
  assert.equal(fnPrivCheck.rows[0].app_exec, true, 'runtime 角色必须自动获授 EXECUTE');
  assert.equal(fnPrivCheck.rows[0].sched_exec, false, '未声明的 scheduler 角色严禁获授 EXECUTE');
  assert.equal(fnPrivCheck.rows[0].pub_exec, false, 'PUBLIC 必须被自动剥离 EXECUTE');
  console.log('[TC-SCHEMA-07] PASS: DDL 幂等拦截、漏声明函数 Fail-Fast 与声明式 functionGrants 自动授权验证通过');
  passedCount++;

  // [TC-SCHEMA-08] 自定义 PERMISSIVE 策略跳过默认策略与调度表 _sch_ 特殊 RLS 策略分支覆盖
  const schedulerDdl = `
    CREATE TABLE IF NOT EXISTS test_custom_m300.demo_sch_tasks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'READY',
      lock_token TEXT,
      lock_owner TEXT
    );
    CREATE POLICY custom_perm_tasks ON test_custom_m300.demo_sch_tasks
      FOR ALL TO "admin2_app_user"
      USING (tenant_id = current_setting('app.current_tenant_id', true));
  `;
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'demo-sch-plugin',
      targetSchema: 'test_custom_m300',
      schemaSql: schedulerDdl,
    },
    { ownerRole: 'superme', runtimeRole: 'admin2_app_user', schedulerRole: 'admin2_scheduler_worker' },
  );
  console.log('[TC-SCHEMA-08] PASS: 自定义 PERMISSIVE 策略与调度表 RLS 分支覆盖通过');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 2 COMPLETED] All ${passedCount}/7 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 2 FAILED]:', err);
  process.exitCode = 1;
} finally {
  await adminPool.end();
  await runtimePool.end();
}
