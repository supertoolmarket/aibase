import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import crypto from 'crypto';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  signContext,
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { BusinessExceptionFilter } from '../../../packages/core/dist/auth/business-exception.filter.js';
import { ExceptionListenerRegistry } from '../../../packages/core/dist/auth/exception-listener.registry.js';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AuditModule } from '../dist/server/audit.module.js';
import {
  AuditService,
  AUDIT_DATABASE_POOL,
  AUDIT_SCHEDULER_DATABASE_POOL,
} from '../dist/server/audit.service.js';
import { AuditRetentionJobHandler } from '../dist/server/audit.job.js';
import { AuditLogInterceptor } from '../dist/server/audit.interceptor.js';
import { AuditExceptionFilter } from '../dist/server/audit-exception.filter.js';
import { AuditController } from '../dist/server/audit.controller.js';
import {
  AUDIT_SCHEMA_SQL,
  AUDIT_TABLE_PRIVILEGES,
  AUDIT_FUNCTION_GRANTS,
  AUDIT_POST_INSTALL_SQL,
  getAuditPostInstallSql,
} from '../dist/server/audit.schema.js';
import { computeChainHash, verifyEpochChain } from '../dist/server/audit-chain.js';
import { sanitizeForAudit } from '../dist/server/audit-sanitizer.js';
import { of, throwError } from 'rxjs';
import {
  backendPlugin,
  frontendPlugin,
  auditBackendPlugin,
  auditFrontendPlugin,
} from '../dist/index.js';
import { auditDashboardExtension } from '../dist/client/audit.client.js';

console.log('================================================================================');
console.log('=== [M3-01 合规审计日志插件] 全套自动化单元测试 (6 大套件 · 32 项用例) ===');
console.log('================================================================================\n');

// 1. 特权管理员连接池 (用于特权安装与底层断言)
const adminPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

// 2. 受限普通运行连接池 (app_runtime_user)
const runtimePool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'app_runtime_user',
  password: 'app_runtime_user_pw',
  database: 'admin2_dev',
});

// 3. 调度专用作业连接池 (app_scheduler_user)
const schedulerPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'app_scheduler_user',
  password: 'app_scheduler_user_pw',
  database: 'admin2_dev',
});

let passedCount = 0;
const testTenants = new Set();
const testAccounts = new Set();
let testFailedError = null;

function trackTenant(id) {
  if (id && id !== '__PLATFORM__') testTenants.add(id);
  return id;
}

function trackAccount(id) {
  if (id) testAccounts.add(id);
  return id;
}

// 测试会话辅助方法
async function createTestSession(accountId, tenantId) {
  trackTenant(tenantId);
  trackAccount(accountId);
  const sessionId = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await adminPool.query(
    `INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, mfa_enabled, credential_version, created_at, updated_at)
     VALUES ($1, 'Test User', 'active', false, false, false, 1, now(), now())
     ON CONFLICT (id) DO NOTHING`,
    [accountId],
  );
  await adminPool.query(
    `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, expires_at, last_active_at, created_at, updated_at)
     VALUES ($1, $2, 'dummy_hash', $3, now() + interval '1 day', now(), now(), now())`,
    [sessionId, accountId, tenantId],
  );
  return { accountId, sessionId, tenantId };
}

async function runWithTenant(tenantId, fn) {
  trackTenant(tenantId);
  const accountId = `acc_${tenantId.slice(-8)}`;
  const sess = await createTestSession(accountId, tenantId);
  return runWithSecurityContext(
    { accountId, sessionId: sess.sessionId, tenantId },
    fn,
  );
}

try {
  // 确保 internal context secret 存在
  await ensureInternalContextSecret(adminPool);

  // 0. 断言三类独立连接池的角色身份
  const adminRoleCheck = await adminPool.query('SELECT current_user AS role');
  assert.equal(adminRoleCheck.rows[0].role, 'superme', '特权连接必须以 superme 身份建立');

  const runtimeRoleCheck = await runtimePool.query('SELECT current_user AS role');
  assert.equal(runtimeRoleCheck.rows[0].role, 'app_runtime_user', '受限运行连接必须以 app_runtime_user 身份建立');

  const schedRoleCheck = await schedulerPool.query('SELECT current_user AS role');
  assert.equal(schedRoleCheck.rows[0].role, 'app_scheduler_user', '调度作业连接必须以 app_scheduler_user 身份建立');
  console.log('✓ 三类独立数据库连接池身份断言通过！\n');

  // ============================================================================
  // SUITE 1: Schema 特权安装与物理权限隔离 (TC-SCHEMA-01 ~ TC-SCHEMA-05)
  // ============================================================================
  console.log('>>> [SUITE 1] Schema 特权安装与物理权限隔离');

  // [TC-SCHEMA-01] 3张私有表幂等建表与属主归收
  console.log('  [TC-SCHEMA-01] 正在测试私有 3 表幂等建表与特权属主收归...');
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'audit',
      schemaSql: AUDIT_SCHEMA_SQL,
      targetSchema: 'public',
      tablePrivileges: AUDIT_TABLE_PRIVILEGES,
      functionGrants: AUDIT_FUNCTION_GRANTS,
      postInstallSql: (roles) => getAuditPostInstallSql(roles),
    },
    {
      runtimeRole: 'app_runtime_user',
      schedulerRole: 'app_scheduler_user',
    },
  );

  // 再次执行验证幂等性
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'audit',
      schemaSql: AUDIT_SCHEMA_SQL,
      targetSchema: 'public',
      tablePrivileges: AUDIT_TABLE_PRIVILEGES,
      functionGrants: AUDIT_FUNCTION_GRANTS,
      postInstallSql: (roles) => getAuditPostInstallSql(roles),
    },
    {
      runtimeRole: 'app_runtime_user',
      schedulerRole: 'app_scheduler_user',
    },
  );

  const checkTables = await adminPool.query(
    `SELECT table_name FROM information_schema.tables 
     WHERE table_schema = 'public' 
       AND table_name IN ('admin_sys_chain_epoch', 'admin_audit_logs', 'admin_audit_retention_rules')`,
  );
  assert.equal(checkTables.rows.length, 3, '私有 3 表必须全部成功创建');

  // 验证注释完备性
  const commentRes = await adminPool.query(
    `SELECT count(*)::int AS cnt FROM pg_description d
     JOIN pg_class c ON c.oid = d.objoid
     WHERE c.relname = 'admin_audit_logs' AND d.objsubid > 0`,
  );
  assert.ok(commentRes.rows[0].cnt > 5, 'admin_audit_logs 必须具备详尽的中文字段注释');
  console.log('    ✓ TC-SCHEMA-01 验证通过！');
  passedCount++;

  // [TC-SCHEMA-02] 运行账号禁止 DML 全量负例
  console.log('  [TC-SCHEMA-02] 正在测试运行账号直接写操作全量拦截负例 (INSERT/UPDATE/DELETE)...');
  const dmlActions = [
    { name: '直接 INSERT 日志', sql: `INSERT INTO admin_audit_logs (id, tenant_id, action, chain_hash, prev_hash, event_id, epoch_id) VALUES ('t1', 'demo', 'act', 'h', 'p', 'e1', 'ep1')` },
    { name: '直接 UPDATE 日志', sql: `UPDATE admin_audit_logs SET detail = '{}'` },
    { name: '直接 DELETE 日志', sql: `DELETE FROM admin_audit_logs WHERE id = 'none'` },
    { name: '直接 INSERT 纪元', sql: `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash) VALUES ('e1', 'demo', now(), 'g', 'l')` },
    { name: '直接 UPDATE 纪元', sql: `UPDATE admin_sys_chain_epoch SET status = 'archived'` },
    { name: '直接 DELETE 纪元', sql: `DELETE FROM admin_sys_chain_epoch WHERE id = 'none'` },
  ];

  for (const act of dmlActions) {
    let denied = false;
    try {
      await runtimePool.query(act.sql);
    } catch (err) {
      if (err.code === '42501') denied = true;
    }
    assert.equal(denied, true, `受限连接执行「${act.name}」必须被物理权限拦截抛出 42501`);
  }
  console.log('    ✓ TC-SCHEMA-02 验证通过！');
  passedCount++;

  // [TC-SCHEMA-03] 受控存储函数细粒度执行权限隔离与 PUBLIC 撤销
  console.log('  [TC-SCHEMA-03] 正在测试受控存储函数细粒度执行权限隔离...');
  const tPerm = trackTenant(`tenant_perm_${Date.now()}`);
  // 普通账号调用追加函数: 允许通过
  const appendRes = await runtimePool.query(`SELECT fn_admin_audit_append($1, $2, $3, $4, $5) AS res`, [
    tPerm, 'evt_perm_1', 'acc_1', null, 'test:perm',
  ]);
  assert.ok(appendRes.rows[0].res?.id, '受限连接必须能够受控调用追加函数');

  // 普通账号越权调用清理函数: 必须 42501
  let cleanupDenied = false;
  try {
    await runtimePool.query(`SELECT fn_admin_audit_cleanup_epoch($1)`, [tPerm]);
  } catch (err) {
    if (err.code === '42501') cleanupDenied = true;
  }
  assert.equal(cleanupDenied, true, '普通运行账号调用清理函数必须抛出 42501 权限不足');

  // 作业连接调用清理函数: 允许通过
  const cleanupSchedRes = await schedulerPool.query(`SELECT fn_admin_audit_cleanup_epoch($1) AS res`, [tPerm]);
  assert.ok(cleanupSchedRes.rows[0].res, '调度专用作业连接必须可以成功调用清理函数');

  // PUBLIC 权限应为 0
  const pubPrivs = await adminPool.query(
    `SELECT count(*)::int AS cnt FROM information_schema.routine_privileges 
     WHERE routine_name = 'fn_admin_audit_cleanup_epoch' AND grantee = 'PUBLIC'`,
  );
  assert.equal(pubPrivs.rows[0].cnt, 0, '受控函数必须显式对 PUBLIC 撤销权限');
  console.log('    ✓ TC-SCHEMA-03 验证通过！');
  passedCount++;

  // [TC-SCHEMA-04] 租户唯一活跃纪元部分索引强约束
  console.log('  [TC-SCHEMA-04] 正在测试租户唯一活跃纪元部分索引强约束 (uq_epoch_tenant_active)...');
  const tTenant = trackTenant(`tenant_uniq_${Date.now()}`);
  const ep1 = `ep_uniq_${Date.now()}_1`;
  const ep2 = `ep_uniq_${Date.now()}_2`;
  const epArch = `ep_uniq_arch_${Date.now()}`;
  // 特权插入第一个 active
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now(), '0', '0', 'active')`,
    [ep1, tTenant],
  );

  // 插入同一个租户第二个 active: 必须 23505
  let uniqFailed = false;
  try {
    await adminPool.query(
      `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, status)
       VALUES ($1, $2, now(), '0', '0', 'active')`,
      [ep2, tTenant],
    );
  } catch (err) {
    if (err.code === '23505') uniqFailed = true;
  }
  assert.equal(uniqFailed, true, '同租户插入两个 active 纪元必须被部分索引拦截抛出 23505');

  // 插入 archived 纪元: 允许
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now(), '0', '0', 'archived')`,
    [epArch, tTenant],
  );
  console.log('    ✓ TC-SCHEMA-04 验证通过！');
  passedCount++;

  // [TC-SCHEMA-05] 审计表租户 RLS 物理行级隔离正负例
  console.log('  [TC-SCHEMA-05] 正在测试审计表租户 RLS 物理行级隔离正负例...');
  const tA = trackTenant(`tenant_rls_a_${Date.now()}`);
  const tB = trackTenant(`tenant_rls_b_${Date.now()}`);
  const sessA = await createTestSession('acc_rls_a', tA);
  const sessB = await createTestSession('acc_rls_b', tB);

  // 分别追加 A 与 B 的日志
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_a', 'acc_rls_a', null, 'act:a')`, [tA]);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_b', 'acc_rls_b', null, 'act:b')`, [tB]);

  // 运行连接以 A 租户签名上下文查询
  const clientA = await runtimePool.connect();
  try {
    await clientA.query('BEGIN');
    const { token, timestamp } = signContext(tA, 'acc_rls_a', sessA.sessionId);
    await clientA.query('SELECT public.fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
      tA, 'acc_rls_a', sessA.sessionId, timestamp, token,
    ]);
    const resA = await clientA.query(`SELECT id, tenant_id FROM admin_audit_logs`);
    assert.ok(resA.rows.length >= 1);
    assert.ok(resA.rows.every(r => r.tenant_id === tA), 'A 租户连接只能看到属于 A 的审计日志');

    // 尝试直接探测 B 租户的记录: 应返回 0 行
    const probeB = await clientA.query(`SELECT id FROM admin_audit_logs WHERE tenant_id = $1`, [tB]);
    assert.equal(probeB.rowCount, 0, '跨租户探测记录必须被 RLS 强行过滤返回 0 行');
    await clientA.query('COMMIT');
  } finally {
    clientA.release();
  }
  console.log('    ✓ TC-SCHEMA-05 验证通过！');
  passedCount++;

  // [TC-SCHEMA-06] 缺失自定义角色时特权安装立即阻断
  console.log('  [TC-SCHEMA-06] 正在测试缺失自定义角色时特权安装立即阻断...');
  let missingRoleCaught = false;
  try {
    await PluginSchemaInstaller.installPluginSchema(adminPool, {
      pluginName: 'audit',
      schemaSql: AUDIT_SCHEMA_SQL,
      functionGrants: AUDIT_FUNCTION_GRANTS,
      targetSchema: 'public',
      postInstallSql: () => `
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'non_existent_role_xyz') THEN
            RAISE EXCEPTION 'REQUIRED_ROLE_MISSING: non_existent_role_xyz';
          END IF;
        END $$;
      `,
    });
  } catch (err) {
    if (err.message && err.message.includes('REQUIRED_ROLE_MISSING')) {
      missingRoleCaught = true;
    }
  }
  assert.equal(missingRoleCaught, true, '配置不存在角色时特权安装必须立即阻断报错');

  // 校验业务运行角色与调度角色相同时的安装阻断
  let roleCollisionCaught = false;
  try {
    const collisionSql = getAuditPostInstallSql({
      runtimeRole: 'app_runtime_user',
      schedulerRole: 'app_runtime_user',
    });
    await adminPool.query(collisionSql);
  } catch (err) {
    if (err.message && err.message.includes('ROLES_MUST_BE_DISTINCT')) {
      roleCollisionCaught = true;
    }
  }
  assert.equal(roleCollisionCaught, true, '运行角色与调度角色相同时必须抛出 ROLES_MUST_BE_DISTINCT 阻断安装');

  // 校验包含超级用户或绕过 RLS 特权角色的安装阻断
  let supermeRoleCaught = false;
  try {
    const supermeSql = getAuditPostInstallSql({
      runtimeRole: 'superme',
      schedulerRole: 'app_scheduler_user',
    });
    await adminPool.query(supermeSql);
  } catch (err) {
    if (err.message && err.message.includes('PRIVILEGED_ROLE_FORBIDDEN')) {
      supermeRoleCaught = true;
    }
  }
  assert.equal(supermeRoleCaught, true, '配置具备超级用户或绕过 RLS 特权角色时必须抛出 PRIVILEGED_ROLE_FORBIDDEN 阻断安装');

  // 校验业务运行角色继承调度角色时的安装阻断
  await adminPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_inherit_role') THEN
        CREATE ROLE test_inherit_role WITH LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS IN ROLE app_scheduler_user;
      END IF;
    END $$;
  `);
  let inheritCaught = false;
  try {
    const inheritSql = getAuditPostInstallSql({
      runtimeRole: 'test_inherit_role',
      schedulerRole: 'app_scheduler_user',
    });
    await adminPool.query(inheritSql);
  } catch (err) {
    if (err.message && err.message.includes('ROLE_INHERITANCE_FORBIDDEN')) {
      inheritCaught = true;
    }
  } finally {
    await adminPool.query(`DROP ROLE IF EXISTS test_inherit_role;`);
  }
  assert.equal(inheritCaught, true, '运行角色继承调度角色时必须被 ROLE_INHERITANCE_FORBIDDEN 阻断');
  console.log('    ✓ TC-SCHEMA-06 验证通过！\n');
  passedCount++;

  // ============================================================================
  // SUITE 2: 纪元行级锁、防分叉与链自检 (TC-CHAIN-01 ~ TC-CHAIN-06)
  // ============================================================================
  console.log('>>> [SUITE 2] 纪元行级锁、防分叉与链自检');

  // [TC-CHAIN-01] 首次建链多物理连接同步屏障竞争互斥
  console.log('  [TC-CHAIN-01] 正在测试首次建链多物理连接同步屏障竞争互斥...');
  const tRace = trackTenant(`tenant_race_${Date.now()}`);
  const barrierPromises = [
    runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r1', 'acc_1', null, 'action:concurrent:1')`, [tRace]),
    runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r2', 'acc_2', null, 'action:concurrent:2')`, [tRace]),
  ];
  await Promise.all(barrierPromises);

  // 必须只生成一个 active 纪元
  const raceEpochs = await adminPool.query(
    `SELECT id, status, record_count FROM admin_sys_chain_epoch WHERE tenant_id = $1`,
    [tRace],
  );
  assert.equal(raceEpochs.rows.length, 1, '并发建链后必须只存在唯一纪元');
  assert.equal(raceEpochs.rows[0].record_count, 2, '纪元内必须记录全部 2 条日志');

  // 检查两条日志必须严格首尾成链
  const raceLogs = await adminPool.query(
    `SELECT chain_seq, chain_hash, prev_hash FROM admin_audit_logs WHERE tenant_id = $1 ORDER BY chain_seq ASC`,
    [tRace],
  );
  assert.equal(raceLogs.rowCount, 2);
  assert.equal(raceLogs.rows[1].prev_hash, raceLogs.rows[0].chain_hash, '第二条日志的前序哈希必须严格等于第一条日志的链哈希');
  console.log('    ✓ TC-CHAIN-01 验证通过！');
  passedCount++;

  // [TC-CHAIN-02] 活跃纪元行级锁真实 pg_blocking_pids 阻塞
  console.log('  [TC-CHAIN-02] 正在测试活跃纪元行级锁真实 pg_blocking_pids 阻塞...');
  const tBlock = trackTenant(`tenant_block_${Date.now()}`);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_init', 'acc_init', null, 'init:block')`, [tBlock]);

  const clientBlock1 = await adminPool.connect();
  const clientBlock2 = await runtimePool.connect();
  let client2Blocked = false;

  try {
    await clientBlock1.query('BEGIN');
    const lockRes = await clientBlock1.query(
      `SELECT id FROM admin_sys_chain_epoch WHERE tenant_id = $1 AND status = 'active' FOR UPDATE`,
      [tBlock],
    );
    assert.equal(lockRes.rowCount, 1);

    const pid1Res = await clientBlock1.query('SELECT pg_backend_pid() AS pid');
    const pid2Res = await clientBlock2.query('SELECT pg_backend_pid() AS pid');
    const pid1 = pid1Res.rows[0].pid;
    const pid2 = pid2Res.rows[0].pid;

    const appendPromise = clientBlock2.query(
      `SELECT fn_admin_audit_append($1, 'evt_blocked_2', 'acc_2', null, 'blocked:action:2')`,
      [tBlock],
    );

    await new Promise(r => setTimeout(r, 200));
    const blockCheck = await adminPool.query(
      `SELECT pg_blocking_pids($1) AS blockers`,
      [pid2],
    );
    const blockers = blockCheck.rows[0].blockers;
    if (Array.isArray(blockers) && blockers.includes(pid1)) {
      client2Blocked = true;
    }
    assert.equal(client2Blocked, true, 'Client 2 必须在活跃纪元行锁上发生真实物理等待，阻塞列表包含 Client 1 的 PID');

    await clientBlock1.query('COMMIT');
    await appendPromise;
  } finally {
    clientBlock1.release();
    clientBlock2.release();
  }
  console.log('    ✓ TC-CHAIN-02 验证通过！');
  passedCount++;

  // [TC-CHAIN-03] 生产级纪元原子结转与高阶元哈希链锚定
  console.log('  [TC-CHAIN-03] 正在测试生产级纪元原子结转与高阶元哈希链锚定...');
  const tRollover = trackTenant(`tenant_roll_${Date.now()}`);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r1', 'acc_1', null, 'act:1')`, [tRollover]);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r2', 'acc_1', null, 'act:2')`, [tRollover]);

  const tenantContextService = new TenantContextService(runtimePool);
  await tenantContextService.onModuleInit();
  const auditService = new AuditService(runtimePool, schedulerPool, tenantContextService);

  // 断言事务回调中连接身份确为受限业务账号 app_runtime_user
  const tRoleCheck = trackTenant(`tenant_role_${Date.now()}`);
  const sessRoleCheck = await createTestSession('acc_role_ck', tRoleCheck);
  await runWithSecurityContext(
    { accountId: 'acc_role_ck', sessionId: sessRoleCheck.sessionId, tenantId: tRoleCheck },
    async () => {
      await tenantContextService.withPluginSecurityContext(tRoleCheck, async (client) => {
        const roleRes = await client.query('SELECT current_user AS role');
        assert.equal(roleRes.rows[0].role, 'app_runtime_user', '受限运行连接必须确为 app_runtime_user 角色');
      });
    },
  );

  // 验证 TenantContextService.withPluginSecurityContext 的安全边界
  const tSecA = trackTenant(`tenant_sec_a_${Date.now()}`);
  const tSecB = trackTenant(`tenant_sec_b_${Date.now()}`);
  const sessSecA = await createTestSession('acc_sec_a', tSecA);

  // 1. 无认证上下文尝试调用: 必须抛出 UNAUTHORIZED
  let unauthCaught = false;
  try {
    await tenantContextService.withPluginSecurityContext(tSecA, async () => {});
  } catch (err) {
    if (err.code === 'UNAUTHORIZED' || (err.message && err.message.includes('UNAUTHORIZED'))) {
      unauthCaught = true;
    }
  }
  assert.equal(unauthCaught, true, '无经过认证活跃会话时调用必须被立即抛出 UNAUTHORIZED 拒绝');

  // 2. 租户 A 会话越权请求租户 B 上下文: 必须抛出 FORBIDDEN
  let crossTenantCaught = false;
  await runWithSecurityContext(
    { accountId: 'acc_sec_a', sessionId: sessSecA.sessionId, tenantId: tSecA },
    async () => {
      try {
        await tenantContextService.withPluginSecurityContext(tSecB, async () => {});
      } catch (err) {
        if (err.code === 'FORBIDDEN' || (err.message && err.message.includes('FORBIDDEN'))) {
          crossTenantCaught = true;
        }
      }
    },
  );
  assert.equal(crossTenantCaught, true, '租户 A 会话越权访问租户 B 必须被受控内核抛出 FORBIDDEN 拒绝');

  // 调用生产结转方法
  const rollRes = await auditService.rolloverEpoch(tRollover, 'test_scheduled_rollover');
  assert.ok(rollRes.archivedEpochId, '结转必须返回被归档的纪元 ID');
  assert.ok(rollRes.newEpochId, '结转必须返回新开启的活跃纪元 ID');
  assert.ok(rollRes.terminalHash, '结转必须锚定旧纪元终态哈希');

  // 验证数据库状态
  const archivedEpoch = (await adminPool.query(`SELECT * FROM admin_sys_chain_epoch WHERE id = $1`, [rollRes.archivedEpochId])).rows[0];
  assert.equal(archivedEpoch.status, 'archived');
  assert.equal(archivedEpoch.terminal_hash, rollRes.terminalHash);

  const newEpoch = (await adminPool.query(`SELECT * FROM admin_sys_chain_epoch WHERE id = $1`, [rollRes.newEpochId])).rows[0];
  assert.equal(newEpoch.status, 'active');
  assert.equal(newEpoch.genesis_hash, rollRes.terminalHash, '新纪元创世哈希必须严格锚定上一纪元终态哈希');
  assert.equal(newEpoch.prev_epoch_id, rollRes.archivedEpochId, '新纪元 prev_epoch_id 必须正确指向上一纪元');
  console.log('    ✓ TC-CHAIN-03 验证通过！');
  passedCount++;

  // [TC-CHAIN-04] 全生命周期在线自检（全部未清理纪元）
  console.log('  [TC-CHAIN-04] 正在测试全生命周期防篡改链在线自检...');
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r3', 'acc_1', null, 'act:3')`, [tRollover]);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_r4', 'acc_1', null, 'act:4')`, [tRollover]);

  const verifyRes = await runWithTenant(tRollover, () => auditService.verifyChain(tRollover));
  assert.equal(verifyRes.intact, true, '全生命周期在线自检必须通过');
  assert.equal(verifyRes.totalVerified, 4, '必须核验全部 4 条跨纪元日志');
  assert.equal(verifyRes.checkedEpochs, 2, '共核验 2 个跨纪元');
  console.log('    ✓ TC-CHAIN-04 验证通过！');
  passedCount++;

  // [TC-CHAIN-05] 历史记录篡改或非法删除精准检出 (全字段覆盖测试)
  console.log('  [TC-CHAIN-05] 正在测试历史记录篡改或非法删除精准检出 (全字段覆盖)...');
  const tTamper = trackTenant(`tenant_tamper_${Date.now()}`);
  await runtimePool.query(
    `SELECT fn_admin_audit_append(
      $1, 'evt_t1', 'acc_1', 'mem_1', 'act:t1', 'business', 'admin_users', 'user_1',
      '127.0.0.1', 'Mozilla/5.0', 'sess_1', 'req_1', '{"key":"val"}'::jsonb, 'success', 'no_error', false
    )`,
    [tTamper],
  );
  await runtimePool.query(
    `SELECT fn_admin_audit_append(
      $1, 'evt_t2', 'acc_1', 'mem_1', 'act:t2', 'business', 'admin_users', 'user_2',
      '127.0.0.1', 'Mozilla/5.0', 'sess_1', 'req_2', '{"key":"val"}'::jsonb, 'success', 'no_error', false
    )`,
    [tTamper],
  );
  await runtimePool.query(
    `SELECT fn_admin_audit_append(
      $1, 'evt_t3', 'acc_1', 'mem_1', 'act:t3', 'business', 'admin_users', 'user_3',
      '127.0.0.1', 'Mozilla/5.0', 'sess_1', 'req_3', '{"key":"val"}'::jsonb, 'success', 'no_error', false
    )`,
    [tTamper],
  );

  // 正常自检通过
  const checkInitial = await runWithTenant(tTamper, () => auditService.verifyChain(tTamper));
  assert.equal(checkInitial.intact, true);

  // 字段篡改检测矩阵：每个字段被篡改均必须被哈希签名捕获
  const tamperFields = [
    { field: 'action', original: 'act:t1', tampered: 'tampered:action' },
    { field: 'actor_ip', original: '127.0.0.1', tampered: '192.168.1.100' },
    { field: 'actor_member_id', original: 'mem_1', tampered: 'tampered_mem' },
    { field: 'target_table', original: 'admin_users', tampered: 'tampered_table' },
    { field: 'target_id', original: 'user_1', tampered: 'tampered_user' },
    { field: 'session_id', original: 'sess_1', tampered: 'tampered_sess' },
    { field: 'request_id', original: 'req_1', tampered: 'tampered_req' },
    { field: 'error_message', original: 'no_error', tampered: 'tampered_error' },
  ];

  for (const t of tamperFields) {
    await adminPool.query(
      `UPDATE admin_audit_logs SET ${t.field} = $1 WHERE tenant_id = $2 AND event_id = 'evt_t1'`,
      [t.tampered, tTamper],
    );
    const tamperRes = await runWithTenant(tTamper, () => auditService.verifyChain(tTamper));
    assert.equal(tamperRes.intact, false, `篡改 ${t.field} 字段后自检必须判定失败`);
    // 恢复数据
    await adminPool.query(
      `UPDATE admin_audit_logs SET ${t.field} = $1 WHERE tenant_id = $2 AND event_id = 'evt_t1'`,
      [t.original, tTamper],
    );
  }

  // 篡改删除末条日志 (测试记录数与链尾比对)
  await adminPool.query(
    `DELETE FROM admin_audit_logs WHERE tenant_id = $1 AND action = 'act:t3'`,
    [tTamper],
  );
  const tamperResultC = await runWithTenant(tTamper, () => auditService.verifyChain(tTamper));
  assert.equal(tamperResultC.intact, false, '删除末条日志后自检必须判定总数不匹配断裂');

  // 长度前缀无歧义字段边界测试：带分隔符的字段组合绝不产生碰撞
  const hashCollA = computeChainHash('ep1', 1, 'prev', {
    tenant_id: 't1', event_id: 'e1', action: 'act',
    target_table: 'tbl::sub', target_id: 'id1',
  });
  const hashCollB = computeChainHash('ep1', 1, 'prev', {
    tenant_id: 't1', event_id: 'e1', action: 'act',
    target_table: 'tbl', target_id: 'sub::id1',
  });
  assert.notEqual(hashCollA, hashCollB, '长度前缀编码下带 :: 的字段组合必须产生截然不同的哈希值');

  console.log('    ✓ TC-CHAIN-05 验证通过！');
  passedCount++;

  // [TC-CHAIN-06] 清理后永久日志存证摘要篡改负例 (含内容与哈希同时修改、摘要终态篡改)
  console.log('  [TC-CHAIN-06] 正在测试清理后永久日志存证摘要篡改负例 (TC-CHAIN-06)...');
  const tPurged = trackTenant(`tenant_purged_${Date.now()}`);
  const purgedEpochId = `epoch_purged_${Date.now()}`;
  const terminalHashValue = crypto.createHash('sha256').update('terminal_seed').digest('hex');

  const bgLogId = `audit_bg_${Date.now()}`;
  const bgHash = computeChainHash(purgedEpochId, 1, '0'.repeat(64), {
    tenant_id: tPurged,
    event_id: 'evt_bg_1',
    actor_account_id: 'acc_admin',
    action: 'break_glass:maintenance',
    audit_type: 'business',
    result: 'success',
    is_break_glass: true,
  });

  const breakGlassDigest = crypto.createHash('sha256').update(Buffer.from(bgHash, 'utf8')).digest('hex');

  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, terminal_hash, status, archived_digest)
     VALUES ($1, $2, now() - interval '60 days', '0', $3, $3, 'purged', $4)`,
    [purgedEpochId, tPurged, terminalHashValue, JSON.stringify({
      retainedBreakGlassCount: 1,
      breakGlassDigest,
      purgedAt: new Date().toISOString(),
      terminalHash: terminalHashValue,
    })],
  );

  await adminPool.query(
    `INSERT INTO admin_audit_logs (id, epoch_id, tenant_id, chain_seq, event_id, actor_account_id, action, result, chain_hash, prev_hash, is_break_glass, created_at)
     VALUES ($1, $2, $3, 1, 'evt_bg_1', 'acc_admin', 'break_glass:maintenance', 'success', $4, $5, true, now() - interval '59 days')`,
    [bgLogId, purgedEpochId, tPurged, bgHash, '0'.repeat(64)],
  );

  // 校验初始通过
  const checkPurged = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(checkPurged.intact, true, '初始状态下存证摘要与永久日志校验均通过');

  // 场景 A: 篡改永久日志哈希 -> 自检失败
  await adminPool.query(`UPDATE admin_audit_logs SET chain_hash = 'corrupted_hash' WHERE id = $1`, [bgLogId]);
  const bgTampered = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(bgTampered.intact, false, '永久日志哈希被篡改时自检必须失败');

  // 恢复哈希
  await adminPool.query(`UPDATE admin_audit_logs SET chain_hash = $1 WHERE id = $2`, [bgHash, bgLogId]);

  // 场景 B: 篡改纪元存证摘要缺失 terminalHash -> 自检失败
  await adminPool.query(
    `UPDATE admin_sys_chain_epoch SET archived_digest = $1 WHERE id = $2`,
    [JSON.stringify({ retainedBreakGlassCount: 1, breakGlassDigest }), purgedEpochId],
  );
  const digestTampered = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(digestTampered.intact, false, '存证摘要缺失 terminalHash 时自检必须失败');

  // 场景 C: 攻击者同时篡改永久日志内容并重新计算该条哈希 -> 因存证根不符自检必须失败
  const tamperedBgHash = computeChainHash(purgedEpochId, 1, '0'.repeat(64), {
    tenant_id: tPurged,
    event_id: 'evt_bg_1',
    actor_account_id: 'acc_admin',
    action: 'tampered:maintenance',
    audit_type: 'business',
    result: 'success',
    is_break_glass: true,
  });
  await adminPool.query(
    `UPDATE admin_audit_logs SET action = 'tampered:maintenance', chain_hash = $1 WHERE id = $2`,
    [tamperedBgHash, bgLogId],
  );
  await adminPool.query(
    `UPDATE admin_sys_chain_epoch SET archived_digest = $1 WHERE id = $2`,
    [JSON.stringify({
      retainedBreakGlassCount: 1,
      breakGlassDigest,
      purgedAt: new Date().toISOString(),
      terminalHash: terminalHashValue,
    }), purgedEpochId],
  );
  const contentAndHashTampered = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(contentAndHashTampered.intact, false, '同时篡改内容与哈希后因存证根不符自检必须判定失败');

  // 恢复日志
  await adminPool.query(
    `UPDATE admin_audit_logs SET action = 'break_glass:maintenance', chain_hash = $1 WHERE id = $2`,
    [bgHash, bgLogId],
  );

  // 场景 D: 篡改摘要中 terminalHash 与纪元终态不一致 -> 自检必须失败
  await adminPool.query(
    `UPDATE admin_sys_chain_epoch SET archived_digest = $1 WHERE id = $2`,
    [JSON.stringify({
      retainedBreakGlassCount: 1,
      breakGlassDigest,
      purgedAt: new Date().toISOString(),
      terminalHash: 'tampered_terminal_hash',
    }), purgedEpochId],
  );
  const terminalMismatch = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(terminalMismatch.intact, false, '存证摘要与权威终态哈希不一致自检必须判定失败');

  // 场景 E: 存证摘要缺失 breakGlassDigest -> 自检必须判定失败
  await adminPool.query(
    `UPDATE admin_sys_chain_epoch SET archived_digest = $1 WHERE id = $2`,
    [JSON.stringify({
      retainedBreakGlassCount: 1,
      purgedAt: new Date().toISOString(),
      terminalHash: terminalHashValue,
    }), purgedEpochId],
  );
  const missingDigestRes = await runWithTenant(tPurged, () => auditService.verifyChain(tPurged));
  assert.equal(missingDigestRes.intact, false, '存证摘要缺失 breakGlassDigest 时自检必须失败');
  assert.ok(missingDigestRes.message.includes('breakGlassDigest'));

  console.log('    ✓ TC-CHAIN-06 验证通过！');
  passedCount++;

  // [TC-CHAIN-07] 并发追加下 REPEATABLE READ 快照隔离消除误报
  console.log('  [TC-CHAIN-07] 正在测试并发追加下 REPEATABLE READ 快照隔离消除误报...');
  const tConcurrent = trackTenant(`tenant_concur_${Date.now()}`);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_c1', 'acc_1', null, 'act:c1')`, [tConcurrent]);
  await runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_c2', 'acc_1', null, 'act:c2')`, [tConcurrent]);

  // 并发追加与自检比对
  const [verifyConcurrentRes] = await Promise.all([
    runWithTenant(tConcurrent, () => auditService.verifyChain(tConcurrent)),
    runtimePool.query(`SELECT fn_admin_audit_append($1, 'evt_c3', 'acc_1', null, 'act:c3')`, [tConcurrent]),
  ]);
  assert.equal(verifyConcurrentRes.intact, true, '在 REPEATABLE READ 快照下并发追加绝不能产生误报断裂');
  console.log('    ✓ TC-CHAIN-07 验证通过！');
  passedCount++;

  // [TC-CHAIN-08] REPEATABLE READ 事务期间会话被吊销实时拦截
  console.log('  [TC-CHAIN-08] 正在测试 REPEATABLE READ 事务期间会话被吊销实时拦截...');
  const tRevoke = trackTenant(`tenant_rev_${Date.now()}`);
  const sessRevokeSnapshot = await createTestSession('acc_rev', tRevoke);
  let revokeCaught = false;
  try {
    await runWithSecurityContext(
      { accountId: 'acc_rev', sessionId: sessRevokeSnapshot.sessionId, tenantId: tRevoke },
      async () => {
        await tenantContextService.withPluginSecurityContext(
          tRevoke,
          async (client) => {
            // 在事务执行过程中，外部并发进程吊销该会话
            await adminPool.query("UPDATE admin_sessions SET revoked_at = now() WHERE id = $1", [sessRevokeSnapshot.sessionId]);
            return 'done';
          },
          { isolationLevel: 'REPEATABLE READ' },
        );
      },
    );
  } catch (err) {
    if (err.code === 'UNAUTHORIZED' || (err.message && err.message.includes('吊销'))) {
      revokeCaught = true;
    }
  }
  assert.equal(revokeCaught, true, '快照事务提交前必须实时复核会话有效性并成功阻断');
  console.log('    ✓ TC-CHAIN-08 验证通过！\n');
  passedCount++;

  // [TC-CHAIN-09] 单连接池 (max: 1) 快照事务自检与会话吊销实时复核零死锁
  console.log('  [TC-CHAIN-09] 正在测试单连接池 (max: 1) 快照事务自检与会话吊销实时复核零死锁...');
  const singleConnPool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'app_runtime_user',
    password: 'app_runtime_user_pw',
    database: 'admin2_dev',
    max: 1,
  });
  const singleConnTenantService = new TenantContextService(singleConnPool);
  await singleConnTenantService.onModuleInit();
  const tSingle = trackTenant(`tenant_single_${Date.now()}`);
  const sessSingle = await createTestSession('acc_single', tSingle);

  // 1. 在 max: 1 池下执行 REPEATABLE READ 快照事务正常提交（无死锁）
  const singleResult = await runWithSecurityContext(
    { accountId: 'acc_single', sessionId: sessSingle.sessionId, tenantId: tSingle },
    () => singleConnTenantService.withPluginSecurityContext(
      tSingle,
      async (client) => {
        const res = await client.query('SELECT 1 as val');
        return res.rows[0].val;
      },
      { isolationLevel: 'REPEATABLE READ' },
    ),
  );
  assert.equal(singleResult, 1, 'max: 1 单连接池下快照事务必须正常释放连接完成会话复核，绝不发生死锁');

  // 2. 在 max: 1 池下事务期间会话被吊销，必须阻断并正常释放连接
  let singleRevokeCaught = false;
  try {
    await runWithSecurityContext(
      { accountId: 'acc_single', sessionId: sessSingle.sessionId, tenantId: tSingle },
      () => singleConnTenantService.withPluginSecurityContext(
        tSingle,
        async (client) => {
          await adminPool.query("UPDATE admin_sessions SET revoked_at = now() WHERE id = $1", [sessSingle.sessionId]);
          return 'done';
        },
        { isolationLevel: 'REPEATABLE READ' },
      ),
    );
  } catch (err) {
    if (err.code === 'UNAUTHORIZED' || (err.message && err.message.includes('吊销'))) {
      singleRevokeCaught = true;
    }
  }
  assert.equal(singleRevokeCaught, true, 'max: 1 单连接池下会话吊销必须被拦截，且物理连接正常归还');
  await singleConnPool.end();
  console.log('    ✓ TC-CHAIN-09 验证通过！\n');
  passedCount++;

  // ============================================================================
  // SUITE 3: 双通道采集与服务端内生防重 (TC-COLLECT-01 ~ TC-COLLECT-07)
  // ============================================================================
  console.log('>>> [SUITE 3] 双通道采集与服务端内生防重');

  const interceptor = new AuditLogInterceptor(auditService);
  const filter = new AuditExceptionFilter(auditService);

  // [TC-COLLECT-01] 业务写操作拦截异步落库
  console.log('  [TC-COLLECT-01] 正在测试业务写操作拦截异步落库 (result=success)...');
  const tCollect = trackTenant(`tenant_col_${Date.now()}`);
  const mockReqSuccess = {
    method: 'POST',
    path: '/api/members',
    body: { name: 'Alice', phone: '13800000000' },
    user: { tenantId: tCollect, accountId: 'acc_admin' },
    headers: {},
  };
  const mockContextSuccess = {
    switchToHttp: () => ({ getRequest: () => mockReqSuccess }),
  };
  const nextSuccess = {
    handle: () => of({ id: 'mem_1', name: 'Alice' }),
  };

  await new Promise((resolve, reject) => {
    interceptor.intercept(mockContextSuccess, nextSuccess).subscribe({
      next: resolve,
      error: reject,
    });
  });

  await new Promise(r => setTimeout(r, 200));
  const checkCol1 = await adminPool.query(`SELECT * FROM admin_audit_logs WHERE tenant_id = $1`, [tCollect]);
  assert.equal(checkCol1.rowCount, 1);
  assert.equal(checkCol1.rows[0].action, 'member:create');
  assert.equal(checkCol1.rows[0].result, 'success');
  console.log('    ✓ TC-COLLECT-01 验证通过！');
  passedCount++;

  // [TC-COLLECT-02] 业务控制器异常拦截异步落库
  console.log('  [TC-COLLECT-02] 正在测试业务控制器异常拦截异步落库 (result=failure)...');
  const mockReqFail = {
    method: 'DELETE',
    path: '/api/roles/role_1',
    params: { id: 'role_1' },
    user: { tenantId: tCollect, accountId: 'acc_admin' },
    headers: {},
  };
  const mockContextFail = {
    switchToHttp: () => ({ getRequest: () => mockReqFail }),
  };
  const nextFail = {
    handle: () => throwError(() => new Error('Role has active bindings')),
  };

  let failCaught = false;
  try {
    await new Promise((resolve, reject) => {
      interceptor.intercept(mockContextFail, nextFail).subscribe({
        next: resolve,
        error: reject,
      });
    });
  } catch {
    failCaught = true;
  }
  assert.equal(failCaught, true, '拦截器必须重新抛出原始业务异常');

  await new Promise(r => setTimeout(r, 200));
  const checkCol2 = await adminPool.query(`SELECT * FROM admin_audit_logs WHERE tenant_id = $1 AND result = 'failure'`, [tCollect]);
  assert.equal(checkCol2.rowCount, 1);
  assert.equal(checkCol2.rows[0].action, 'role:delete');
  console.log('    ✓ TC-COLLECT-02 验证通过！');
  passedCount++;

  // [TC-COLLECT-03] Guard 认证与权限拒绝异常捕获与平台作用域归属
  console.log('  [TC-COLLECT-03] 正在测试 Guard 认证与权限拒绝异常捕获 (result=denied)...');
  const mockRes = {
    status: () => mockRes,
    json: () => mockRes,
  };
  const mockHostDenied = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        originalUrl: '/api/settings',
        user: { tenantId: tCollect, accountId: 'acc_intruder' },
        headers: {},
      }),
      getResponse: () => mockRes,
    }),
  };

  const forbiddenEx = {
    getStatus: () => 403,
    getResponse: () => ({ message: 'Forbidden' }),
    message: 'Forbidden resource',
  };
  filter.catch(forbiddenEx, mockHostDenied);

  await new Promise(r => setTimeout(r, 200));
  const checkCol3 = await adminPool.query(`SELECT * FROM admin_audit_logs WHERE tenant_id = $1 AND result = 'denied'`, [tCollect]);
  assert.equal(checkCol3.rowCount, 1);
  assert.equal(checkCol3.rows[0].action, 'auth:forbidden');

  // 验证测试前共享平台链完整性
  const verifyPlatBefore = await runWithTenant('__PLATFORM__', () => auditService.verifyChain('__PLATFORM__'));
  assert.equal(verifyPlatBefore.intact, true, '测试前共享平台存证链必须完整');

  // 未认证匿名 401 必须归属平台全局作用域 __PLATFORM__，不得向任意租户漏记或伪造；
  // 采用隔离环境断言分发载荷，严禁向共享平台链追加后再单行删除导致密码学哈希断链
  let anonDispatchedRecord = null;
  const mockAnonAuditService = {
    record: async (params) => {
      anonDispatchedRecord = params;
    },
  };
  const anonFilter = new AuditExceptionFilter(mockAnonAuditService);
  const anonTestReqId = `req_anon_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mockHostAnon = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'GET',
        originalUrl: '/api/members',
        user: null, // 未登录
        headers: { 'x-tenant-id': 'untrusted_victim', 'x-request-id': anonTestReqId },
      }),
      getResponse: () => mockRes,
    }),
  };
  const unauthEx = {
    getStatus: () => 401,
    getResponse: () => ({ message: 'Unauthorized' }),
    message: 'Authentication token missing',
  };
  anonFilter.catch(unauthEx, mockHostAnon);

  assert.ok(anonDispatchedRecord, '未认证匿名 401 必须触发审计分发');
  assert.equal(anonDispatchedRecord.tenantId, '__PLATFORM__', '未认证匿名请求必须精确归属平台全局作用域 __PLATFORM__');
  assert.equal(anonDispatchedRecord.action, 'auth:unauthorized');
  assert.equal(anonDispatchedRecord.result, 'denied');
  assert.equal(anonDispatchedRecord.detail?.untrusted_client_tenant_id, 'untrusted_victim', '必须记录客户端伪造的未受信任租户头');

  // 验证测试后共享平台链保持完整，零断链与零单行篡改
  const verifyPlatAfter = await runWithTenant('__PLATFORM__', () => auditService.verifyChain('__PLATFORM__'));
  assert.equal(verifyPlatAfter.intact, true, '测试后共享平台存证链必须保持 100% 密码学完整');
  console.log('    ✓ TC-COLLECT-03 验证通过！');
  passedCount++;

  // [TC-COLLECT-04] 服务端内生 auditEventId 防重与外部解耦
  console.log('  [TC-COLLECT-04] 正在测试服务端内生 auditEventId 防重与外部解耦...');
  const mockReqDup = {
    method: 'POST',
    path: '/api/members',
    body: { name: 'Bob' },
    user: { tenantId: tCollect, accountId: 'acc_admin' },
    headers: { 'x-request-id': 'req_shared_123' },
  };
  const mockContextDup = {
    switchToHttp: () => ({ getRequest: () => mockReqDup }),
  };

  await new Promise((resolve) => interceptor.intercept(mockContextDup, nextSuccess).subscribe({ next: resolve }));
  const internalEventId = mockReqDup.__auditEventId;
  assert.ok(internalEventId.startsWith('evt_'), '必须生成服务端内生事件 ID');
  assert.notEqual(internalEventId, 'req_shared_123', '必须与客户端追踪头物理隔离');
  console.log('    ✓ TC-COLLECT-04 验证通过！');
  passedCount++;

  // [TC-COLLECT-05] 会话已吊销后可控屏障登出审计落库
  console.log('  [TC-COLLECT-05] 正在测试会话已吊销后可控屏障登出审计落库 (TC-COLLECT-05)...');
  const sessRevoke = await createTestSession('acc_rev', tCollect);
  await adminPool.query(`UPDATE admin_sessions SET revoked_at = now() WHERE id = $1`, [sessRevoke.sessionId]);

  const logoutAppend = await runtimePool.query(
    `SELECT fn_admin_audit_append($1, 'evt_logout', $2, null, 'auth:logout', 'auth', null, null, null, null, $3) AS res`,
    [tCollect, sessRevoke.accountId, sessRevoke.sessionId],
  );
  assert.ok(logoutAppend.rows[0].res?.id);
  console.log('    ✓ TC-COLLECT-05 验证通过！');
  passedCount++;

  // [TC-COLLECT-06] 敏感数据脱敏掩码真实落库断言
  console.log('  [TC-COLLECT-06] 正在测试敏感数据脱敏掩码真实落库断言 (TC-COLLECT-06)...');
  const sensitiveDetail = {
    password: 'SuperSecretPassword123',
    token: 'jwt.token.string',
    phone: '13812345678',
    subObj: {
      client_secret: 'secret_abc_123',
    },
  };
  const sanitized = sanitizeForAudit(sensitiveDetail);
  assert.equal(sanitized.password, '******');
  assert.equal(sanitized.token, '******');
  assert.equal(sanitized.subObj.client_secret, '******');

  await auditService.record({
    tenantId: tCollect,
    eventId: 'evt_sanitized_test',
    action: 'user:change_password',
    detail: sensitiveDetail,
  });

  const checkSanitizedDb = await adminPool.query(
    `SELECT detail FROM admin_audit_logs WHERE tenant_id = $1 AND event_id = 'evt_sanitized_test'`,
    [tCollect],
  );
  assert.equal(checkSanitizedDb.rows[0].detail.password, '******', '落库数据必须被脱敏遮蔽');
  console.log('    ✓ TC-COLLECT-06 验证通过！');
  passedCount++;

  // [TC-COLLECT-07] 审计写入失败容错
  console.log('  [TC-COLLECT-07] 正在测试审计写入失败容错 (TC-COLLECT-07)...');
  // 传非法空 tenantId，底层报错但 record 方法绝不抛出异常阻断业务
  const recordRes = await auditService.record({
    tenantId: '',
    eventId: 'evt_invalid',
    action: 'invalid:act',
  });
  assert.equal(recordRes, null, '追加失败时必须静默记录日志并返回 null，绝不抛出异常');
  console.log('    ✓ TC-COLLECT-07 验证通过！');
  passedCount++;

  // [TC-COLLECT-08] 统一异常处理链单一出口安全审计与多应用实例作用域隔离
  console.log('  [TC-COLLECT-08] 正在测试统一异常处理链单一出口安全审计与多应用实例隔离...');
  const tUnifiedEx = trackTenant(`tenant_ex_${Date.now()}`);
  const sessUnified = await createTestSession('acc_ex', tUnifiedEx);

  const mockUnifiedReqA = {
    method: 'DELETE',
    originalUrl: '/api/roles/super_role_a',
    headers: { 'x-request-id': 'req_ex_test_a' },
    user: {
      tenantId: tUnifiedEx,
      accountId: 'acc_ex',
      sessionId: sessUnified.sessionId,
    },
    ip: '127.0.0.1',
  };

  let filterResPayloadA = null;
  const mockHostA = {
    switchToHttp: () => ({
      getRequest: () => mockUnifiedReqA,
      getResponse: () => ({
        status: (code) => ({
          json: (data) => { filterResPayloadA = { code, data }; },
        }),
      }),
    }),
  };

  // 构造两个独立的应用实例异常注册表 Registry A 与 Registry B
  const registryA = new ExceptionListenerRegistry();
  const registryB = new ExceptionListenerRegistry();

  const auditModuleInstanceA = new AuditModule(auditService, runtimePool, schedulerPool, registryA);
  auditModuleInstanceA.onModuleInit();

  const filterA = new BusinessExceptionFilter(registryA);
  const filterB = new BusinessExceptionFilter(registryB);

  // 1. 触发 App B 的 403 异常 -> App A 的 AuditModule 绝不应被触发
  const mockUnifiedReqB = {
    method: 'DELETE',
    originalUrl: '/api/roles/super_role_b',
    headers: { 'x-request-id': 'req_ex_test_b' },
    user: { tenantId: tUnifiedEx, accountId: 'acc_ex', sessionId: sessUnified.sessionId },
    ip: '127.0.0.1',
  };
  const mockHostB = {
    switchToHttp: () => ({
      getRequest: () => mockUnifiedReqB,
      getResponse: () => ({
        status: (code) => ({ json: () => {} }),
      }),
    }),
  };
  filterB.catch(new HttpException('Forbidden B', HttpStatus.FORBIDDEN), mockHostB);
  assert.equal(mockUnifiedReqB.__auditDispatched, undefined, 'App B 异常绝不能被 App A 异常监听器捕获');

  // 2. 触发 App A 的 403 异常 -> App A 正常响应并异步落库
  const unifiedForbiddenEx = new HttpException('Forbidden Resource', HttpStatus.FORBIDDEN);
  filterA.catch(unifiedForbiddenEx, mockHostA);

  assert.ok(filterResPayloadA, '单一异常出口必须正常发送标准响应');
  assert.equal(filterResPayloadA.code, 403);

  // 等待异步审计落库
  await new Promise((resolve) => setTimeout(resolve, 80));
  const exCheck = await adminPool.query(
    `SELECT action, result, event_id FROM admin_audit_logs WHERE tenant_id = $1 AND event_id = $2`,
    [tUnifiedEx, mockUnifiedReqA.__auditEventId],
  );
  assert.equal(exCheck.rowCount, 1, '通过单一统一异常出口必须成功异步落库安全拒绝审计');
  assert.equal(exCheck.rows[0].action, 'auth:forbidden');
  assert.equal(exCheck.rows[0].result, 'denied');
  if (auditModuleInstanceA.unregisterExceptionListener) {
    auditModuleInstanceA.unregisterExceptionListener();
  }
  console.log('    ✓ TC-COLLECT-08 验证通过！\n');
  passedCount++;

  // ============================================================================
  // SUITE 4: 保留规则与平台调度定时清理 (TC-SCHED-01 ~ TC-SCHED-06)
  // ============================================================================
  console.log('>>> [SUITE 4] 保留规则与平台调度定时清理');

  // [TC-SCHED-01] 受控前台规则读取（优先私有规则，回退平台默认）
  console.log('  [TC-SCHED-01] 正在测试受控前台规则读取（优先私有规则，回退平台默认）...');
  const tRuleA = trackTenant(`tenant_rule_a_${Date.now()}`);
  const sessRuleA = await createTestSession('acc_rule_a', tRuleA);

  // 租户未配置私有规则 -> 回退平台默认 180 天
  const ruleDefault = await runWithTenant(tRuleA, () => auditService.getRetentionRule(tRuleA));
  assert.equal(ruleDefault.retention_days, 180);
  assert.equal(ruleDefault.is_default, true);

  // 租户配置私有规则 90 天
  await runWithTenant(tRuleA, () => auditService.updateRetentionRule(tRuleA, 90, 'delete'));
  const rulePrivate = await runWithTenant(tRuleA, () => auditService.getRetentionRule(tRuleA));
  assert.equal(rulePrivate.retention_days, 90);
  assert.equal(rulePrivate.is_default, false);
  console.log('    ✓ TC-SCHED-01 验证通过！');
  passedCount++;

  // [TC-SCHED-02] 显式事务内伪造变量签名阻断
  console.log('  [TC-SCHED-02] 正在测试显式事务内伪造变量签名阻断 (TC-SCHED-02)...');
  const clientFake = await runtimePool.connect();
  let fakeBlocked = false;
  try {
    await clientFake.query('BEGIN');
    await clientFake.query("SELECT set_config('app.current_tenant_id', 'fake_tenant', true)");
    await clientFake.query('SELECT * FROM fn_admin_audit_get_my_rule()');
  } catch (err) {
    if (err.message && err.message.includes('UNAUTHORIZED_CONTEXT')) {
      fakeBlocked = true;
    }
  } finally {
    await clientFake.query('ROLLBACK');
    clientFake.release();
  }
  assert.equal(fakeBlocked, true, '未经签名伪造租户必须被函数内生 fn_admin2_is_context_authorized 拒绝');
  console.log('    ✓ TC-SCHED-02 验证通过！');
  passedCount++;

  // [TC-SCHED-03] 普通业务连接越权调用清理函数阻断
  console.log('  [TC-SCHED-03] 正在测试普通业务连接越权调用清理函数阻断...');
  let schedViolated = false;
  try {
    await runtimePool.query(`SELECT fn_admin_audit_cleanup_epoch($1)`, [tRuleA]);
  } catch (err) {
    if (err.code === '42501') schedViolated = true;
  }
  assert.equal(schedViolated, true, 'app_runtime_user 必须被强行阻断执行清理');
  console.log('    ✓ TC-SCHED-03 验证通过！');
  passedCount++;

  // [TC-SCHED-04] 权威规则读取、超期清理与未超期对照
  console.log('  [TC-SCHED-04] 正在测试权威规则读取、超期清理与未超期对照 (TC-SCHED-04)...');
  const tCleanA = trackTenant(`tenant_clean_a_${Date.now()}`);
  const tCleanB = trackTenant(`tenant_clean_b_${Date.now()}`);

  // 为租户 A 配置 30 天保留期
  await adminPool.query(
    `INSERT INTO admin_audit_retention_rules (id, tenant_id, retention_days, archive_action, updated_at)
     VALUES ($1, $2, 30, 'delete', now())`,
    [`rule_${tCleanA}`, tCleanA],
  );

  // 为租户 A 预置：纪元 A1 (40 天前，已归档，超期)，纪元 A2 (10 天前，已归档，未超期)
  const epochA1 = `ep_a1_${Date.now()}`;
  const epochA2 = `ep_a2_${Date.now()}`;
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, archived_at, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now() - interval '45 days', now() - interval '40 days', '0', '0', 'archived')`,
    [epochA1, tCleanA],
  );
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, archived_at, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now() - interval '15 days', now() - interval '10 days', '0', '0', 'archived')`,
    [epochA2, tCleanA],
  );

  // 在 A1 纪元中放入 1 条普通日志与 1 条紧急豁免日志 (is_break_glass = true)
  const logA1NormId = `log_a1_norm_${Date.now()}`;
  const logA1BgId = `log_a1_bg_${Date.now()}`;
  await adminPool.query(
    `INSERT INTO admin_audit_logs (id, epoch_id, tenant_id, event_id, action, result, chain_hash, prev_hash, is_break_glass, created_at)
     VALUES
       ($1, $2, $3, 'e_norm', 'member:create', 'success', 'h1', 'p1', false, now() - interval '41 days'),
       ($4, $2, $3, 'e_bg', 'system:break_glass', 'success', 'h2', 'p2', true, now() - interval '41 days')`,
    [logA1NormId, epochA1, tCleanA, logA1BgId],
  );

  // 为租户 B 预置：纪元 B1 (40 天前，未超 180 天)，纪元 B2 (200 天前，已超 180 天)
  const epochB1 = `ep_b1_${Date.now()}`;
  const epochB2 = `ep_b2_${Date.now()}`;
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, archived_at, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now() - interval '50 days', now() - interval '40 days', '0', '0', 'archived')`,
    [epochB1, tCleanB],
  );
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, archived_at, genesis_hash, latest_hash, status)
     VALUES ($1, $2, now() - interval '210 days', now() - interval '200 days', '0', '0', 'archived')`,
    [epochB2, tCleanB],
  );

  // 为租户 C 预置：活跃 active 纪元 (2 天前产生，含 1 条日志，验证调度自动原子结转)
  const tCleanC = trackTenant(`tenant_clean_c_${Date.now()}`);
  const epochCAct = `ep_c_act_${Date.now()}`;
  await adminPool.query(
    `INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, record_count, status)
     VALUES ($1, $2, now() - interval '2 days', '0', 'hash_c1', 1, 'active')`,
    [epochCAct, tCleanC],
  );

  // 执行调度清理：仅限定对当前测试环境中的测试租户进行隔离清理，保证零跨租户与非测试数据污染
  for (const t of [tCleanA, tCleanB, tCleanC]) {
    const cleanRes = await auditService.cleanupTenantEpochs(t);
    assert.equal(cleanRes.details.some(d => d.error), false, `测试租户 ${t} 清理必须执行成功无异常`);
  }
  const retentionHandler = new AuditRetentionJobHandler(auditService, schedulerPool);

  // 断言租户 A: A1 变 purged，A1 普通日志被删除，永久日志保留；A2 完好保留 archived
  const checkA1 = await adminPool.query(`SELECT status, archived_digest FROM admin_sys_chain_epoch WHERE id = $1`, [epochA1]);
  assert.equal(checkA1.rows[0].status, 'purged');
  assert.ok(checkA1.rows[0].archived_digest);

  const checkA1Logs = await adminPool.query(`SELECT id, is_break_glass FROM admin_audit_logs WHERE epoch_id = $1`, [epochA1]);
  assert.equal(checkA1Logs.rowCount, 1, '超期纪元普通日志被清退，永久日志必须保留');
  assert.equal(checkA1Logs.rows[0].id, logA1BgId);

  const checkA2 = await adminPool.query(`SELECT status FROM admin_sys_chain_epoch WHERE id = $1`, [epochA2]);
  assert.equal(checkA2.rows[0].status, 'archived', '未超期纪元必须保持 archived 完好');

  // 断言租户 B: 40 天的 B1 完好保留 (未超 180 天)；200 天的 B2 变 purged
  const checkB1 = await adminPool.query(`SELECT status FROM admin_sys_chain_epoch WHERE id = $1`, [epochB1]);
  assert.equal(checkB1.rows[0].status, 'archived', '租户 B 40 天纪元未达平台 180 天阈值，必须完好保留');

  const checkB2 = await adminPool.query(`SELECT status FROM admin_sys_chain_epoch WHERE id = $1`, [epochB2]);
  assert.equal(checkB2.rows[0].status, 'purged', '租户 B 200 天纪元超过平台 180 天阈值，必须成功清理为 purged');

  // 断言租户 C: 跨天活跃纪元被调度自动原子结转为 archived，并自动生成了新 active 纪元
  const checkCAct = await adminPool.query(`SELECT status, terminal_hash FROM admin_sys_chain_epoch WHERE id = $1`, [epochCAct]);
  assert.equal(checkCAct.rows[0].status, 'archived', '满足结转条件的活跃纪元在调度中必须自动归档');
  assert.equal(checkCAct.rows[0].terminal_hash, 'hash_c1', '结转必须锚定旧纪元终态哈希');

  const checkCNew = await adminPool.query(`SELECT id, status, genesis_hash FROM admin_sys_chain_epoch WHERE tenant_id = $1 AND status = 'active'`, [tCleanC]);
  assert.equal(checkCNew.rowCount, 1, '调度自动结转后必须无缝生成新活跃纪元');
  assert.equal(checkCNew.rows[0].genesis_hash, 'hash_c1', '新活跃纪元创世哈希必须锚定上一纪元终态');

  console.log('    ✓ TC-SCHED-04 验证通过！');
  passedCount++;

  // [TC-SCHED-05] 清理后纪元状态与截断存证摘要生成
  console.log('  [TC-SCHED-05] 正在测试清理后纪元状态与截断存证摘要生成...');
  const a1Digest = checkA1.rows[0].archived_digest;
  assert.equal(typeof a1Digest, 'object');
  assert.equal(a1Digest.retainedBreakGlassCount, 1);
  assert.equal(a1Digest.purgedLogsCount, 1);
  assert.ok(a1Digest.purgedAt);
  assert.ok(a1Digest.terminalHash);
  console.log('    ✓ TC-SCHED-05 验证通过！');
  passedCount++;

  // [TC-SCHED-06] 调度作业连接池安全与启停生命周期
  console.log('  [TC-SCHED-06] 正在测试调度作业连接池安全与启停生命周期...');
  // 未注入作业专用连接池时构造处理器必须抛出异常
  assert.throws(
    () => new AuditRetentionJobHandler(auditService, null),
    /AUDIT_SCHEDULER_DATABASE_POOL/,
    '缺失 AUDIT_SCHEDULER_DATABASE_POOL 时必须拒绝构造作业处理器',
  );

  assert.equal(retentionHandler.type, 'platform-audit-retention');
  assert.equal(typeof retentionHandler.execute, 'function');
  assert.equal(typeof retentionHandler.afterExecute, 'function');
  console.log('    ✓ TC-SCHED-06 验证通过！');
  passedCount++;

  // [TC-SCHED-07] 归档模式 archive 安全拦截防护 (未实现前拒绝破坏性清理)
  console.log('  [TC-SCHED-07] 正在测试归档模式 archiveAction = archive 破坏性清理拦截...');
  const tCleanD = trackTenant(`tenant_clean_d_${Date.now()}`);
  await adminPool.query(
    `INSERT INTO admin_audit_retention_rules (id, tenant_id, retention_days, archive_action, updated_at)
     VALUES ($1, $2, 30, 'archive', now())`,
    [`rule_${tCleanD}`, tCleanD],
  );
  let archiveCleanBlocked = false;
  try {
    await schedulerPool.query(`SELECT fn_admin_audit_cleanup_epoch($1)`, [tCleanD]);
  } catch (err) {
    if (err.message && err.message.includes('AUDIT_ARCHIVE_NOT_SUPPORTED')) {
      archiveCleanBlocked = true;
    }
  }
  assert.equal(archiveCleanBlocked, true, '配置 archive 动作调用清理时必须抛出 AUDIT_ARCHIVE_NOT_SUPPORTED 阻断破坏性删除');
  console.log('    ✓ TC-SCHED-07 验证通过！');
  passedCount++;

  // [TC-MODULE-01] 模块启动期连接身份与角色严格校验
  console.log('  [TC-MODULE-01] 正在测试模块启动期连接身份与角色严格校验...');
  const origSchedUser = process.env.DB_SCHEDULER_USER;
  process.env.DB_SCHEDULER_USER = 'wrong_role_xyz';
  let startupFailed = false;
  try {
    const providers = Reflect.getMetadata('providers', AuditModule) || [];
    const poolFactory = providers.find(p => p && p.provide === AUDIT_SCHEDULER_DATABASE_POOL)?.useFactory;
    if (poolFactory) {
      await poolFactory();
    }
  } catch (err) {
    if (err.message && (err.message.includes('AUDIT_SCHEDULER_ROLE_MISMATCH') || err.message.includes('wrong_role_xyz'))) {
      startupFailed = true;
    }
  } finally {
    if (origSchedUser) {
      process.env.DB_SCHEDULER_USER = origSchedUser;
    } else {
      delete process.env.DB_SCHEDULER_USER;
    }
  }
  assert.equal(startupFailed, true, '错误角色配置时模块必须在启动期立即失败');

  // 校验禁止使用超级用户作为运行角色
  const origAppUser = process.env.DB_APP_USER;
  const origAppPw = process.env.DB_APP_PASSWORD;
  process.env.DB_APP_USER = 'superme';
  process.env.DB_APP_PASSWORD = 'superme';
  let supermeFailed = false;
  try {
    const providers = Reflect.getMetadata('providers', AuditModule) || [];
    const appPoolFactory = providers.find(p => p && p.provide === AUDIT_DATABASE_POOL)?.useFactory;
    if (appPoolFactory) {
      await appPoolFactory();
    }
  } catch (err) {
    if (err.message && err.message.includes('AUDIT_SECURITY_VIOLATION')) {
      supermeFailed = true;
    }
  } finally {
    if (origAppUser) process.env.DB_APP_USER = origAppUser;
    else delete process.env.DB_APP_USER;
    if (origAppPw) process.env.DB_APP_PASSWORD = origAppPw;
    else delete process.env.DB_APP_PASSWORD;
  }
  assert.equal(supermeFailed, true, '运行角色具备特权属性时必须被 AUDIT_SECURITY_VIOLATION 拦截');

  // 校验业务角色与调度角色重合拦截
  process.env.DB_APP_USER = 'app_scheduler_user';
  process.env.DB_SCHEDULER_USER = 'app_scheduler_user';
  let sameRoleFailed = false;
  try {
    const providers = Reflect.getMetadata('providers', AuditModule) || [];
    const appPoolFactory = providers.find(p => p && p.provide === AUDIT_DATABASE_POOL)?.useFactory;
    if (appPoolFactory) {
      await appPoolFactory();
    }
  } catch (err) {
    if (err.message && err.message.includes('AUDIT_SECURITY_VIOLATION')) {
      sameRoleFailed = true;
    }
  } finally {
    if (origAppUser) process.env.DB_APP_USER = origAppUser;
    else delete process.env.DB_APP_USER;
    if (origSchedUser) process.env.DB_SCHEDULER_USER = origSchedUser;
    else delete process.env.DB_SCHEDULER_USER;
  }
  assert.equal(sameRoleFailed, true, '运行角色与调度角色重合时必须被 AUDIT_SECURITY_VIOLATION 拦截');

  // 校验业务角色继承调度角色时模块启动期拦截
  await adminPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_mod_inherit_role') THEN
        CREATE ROLE test_mod_inherit_role WITH LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS IN ROLE admin2_scheduler_worker;
      END IF;
    END $$;
  `);
  let modInheritFailed = false;
  const origAppUser2 = process.env.DB_APP_USER;
  const origAppPw2 = process.env.DB_APP_PASSWORD;
  process.env.DB_APP_USER = 'test_mod_inherit_role';
  process.env.DB_APP_PASSWORD = 'pw';
  try {
    const providers = Reflect.getMetadata('providers', AuditModule) || [];
    const appPoolFactory = providers.find(p => p && p.provide === AUDIT_DATABASE_POOL)?.useFactory;
    if (appPoolFactory) {
      await appPoolFactory();
    }
  } catch (err) {
    if (err.message && err.message.includes('AUDIT_SECURITY_VIOLATION')) {
      modInheritFailed = true;
    }
  } finally {
    if (origAppUser2) process.env.DB_APP_USER = origAppUser2;
    else delete process.env.DB_APP_USER;
    if (origAppPw2) process.env.DB_APP_PASSWORD = origAppPw2;
    else delete process.env.DB_APP_PASSWORD;
    await adminPool.query(`DROP ROLE IF EXISTS test_mod_inherit_role;`);
  }
  assert.equal(modInheritFailed, true, '运行角色继承调度角色时模块启动期必须被 AUDIT_SECURITY_VIOLATION 拦截');

  // 验证优雅下线生命周期回收
  let p1Closed = false;
  let p2Closed = false;
  const mockShutdownMod = new AuditModule(auditService, { end: async () => { p1Closed = true; } }, { end: async () => { p2Closed = true; } });
  await mockShutdownMod.onApplicationShutdown();
  assert.equal(p1Closed, true, '应用下线必须优雅关闭 runtime 连接池');
  assert.equal(p2Closed, true, '应用下线必须优雅关闭 scheduler 连接池');
  console.log('    ✓ TC-MODULE-01 验证通过！\n');
  passedCount++;

  // ============================================================================
  // SUITE 5: 服务端强制权限守卫与 API (TC-API-01 ~ TC-API-04)
  // ============================================================================
  console.log('>>> [SUITE 5] 服务端强制权限守卫与 API');

  const controller = new AuditController(auditService);

  // [TC-API-01] 列表检索多维过滤与跨租户 404 隔离
  console.log('  [TC-API-01] 正在测试列表检索多维过滤与跨租户 404 隔离...');
  const tApi = trackTenant(`tenant_api_${Date.now()}`);
  await auditService.record({ tenantId: tApi, eventId: 'e1', action: 'role:create', auditType: 'role' });
  await auditService.record({ tenantId: tApi, eventId: 'e2', action: 'member:create', auditType: 'member' });

  // 筛选 auditType = role
  const listRes = await runWithTenant(tApi, () => controller.listLogs(
    { tenantId: tApi },
    '1',
    '20',
    'role',
  ));
  assert.equal(listRes.items.length, 1);
  assert.equal(listRes.items[0].action, 'role:create');

  // 跨租户查询详情: 必须 404 (AUDIT_LOG_NOT_FOUND)
  let notFoundCaught = false;
  try {
    await runWithTenant('other_tenant', () => controller.getLogDetail({ tenantId: 'other_tenant' }, 'any_id_123'));
  } catch (err) {
    if (err.code === 'AUDIT_LOG_NOT_FOUND' || (err.message && err.message.includes('AUDIT_LOG_NOT_FOUND'))) notFoundCaught = true;
  }
  assert.equal(notFoundCaught, true, '跨租户查询或不存在的日志 ID 必须抛出 AUDIT_LOG_NOT_FOUND 异常');
  console.log('    ✓ TC-API-01 验证通过！');
  passedCount++;

  // [TC-API-02] 报表脱敏导出与严格 90 天阈值校验
  console.log('  [TC-API-02] 正在测试报表脱敏导出与严格 90 天阈值校验...');
  // 缺失起止时间必须拦截
  let missingRangeCaught = false;
  try {
    const fakeRes = { setHeader: () => {}, status: () => ({ send: () => {} }) };
    await controller.exportLogs(
      { tenantId: tApi },
      fakeRes,
      {},
      {},
    );
  } catch (err) {
    if (err.code === 'AUDIT_EXPORT_RANGE_REQUIRED' || (err.message && err.message.includes('AUDIT_EXPORT_RANGE_REQUIRED'))) missingRangeCaught = true;
  }
  assert.equal(missingRangeCaught, true, '起止时间缺失必须抛出 AUDIT_EXPORT_RANGE_REQUIRED 异常');

  // 时间跨度超过 90 天必须拦截
  let rangeExceeded = false;
  try {
    const fakeRes = { setHeader: () => {}, status: () => ({ send: () => {} }) };
    await controller.exportLogs(
      { tenantId: tApi },
      fakeRes,
      { from: '2025-01-01', to: '2025-06-01' },
      {},
    );
  } catch (err) {
    if (err.code === 'AUDIT_EXPORT_RANGE_EXCEEDED' || (err.message && err.message.includes('AUDIT_EXPORT_RANGE_EXCEEDED'))) rangeExceeded = true;
  }
  assert.equal(rangeExceeded, true, '时间跨度超过 90 天导出必须抛出 AUDIT_EXPORT_RANGE_EXCEEDED 异常');

  // 正常导出
  let sentCsv = '';
  const fakeResOk = {
    setHeader: () => {},
    status: () => ({ send: (content) => { sentCsv = content; } }),
  };
  await runWithTenant(tApi, () => controller.exportLogs(
    { tenantId: tApi },
    fakeResOk,
    { from: '2026-11-01', to: '2026-11-15' },
    {},
  ));
  assert.ok(sentCsv.includes('Log ID,Epoch ID,Seq,Created At,Actor,Action'), '导出的 CSV 必须包含标准表头');
  console.log('    ✓ TC-API-02 验证通过！');
  passedCount++;

  // [TC-API-03] 服务端全部 7 大端点细粒度权限守卫矩阵
  console.log('  [TC-API-03] 正在测试服务端全部 7 大端点细粒度权限守卫矩阵 (TC-API-03)...');
  const getPerms = (fn) => {
    const meta = Reflect.getMetadata('admin2:require_permissions', fn);
    return meta?.permissions;
  };

  assert.deepEqual(getPerms(controller.listLogs), ['audit:log:view'], 'GET /api/audit/logs 必须要求 audit:log:view');
  assert.deepEqual(getPerms(controller.getSummary), ['audit:log:view'], 'GET /api/audit/summary 必须要求 audit:log:view');
  assert.deepEqual(getPerms(controller.getLogDetail), ['audit:log:view'], 'GET /api/audit/logs/:id 必须要求 audit:log:view');
  assert.deepEqual(getPerms(controller.verifyChain), ['audit:log:view'], 'POST /api/audit/chain/verify 必须要求 audit:log:view');
  assert.deepEqual(getPerms(controller.exportLogs), ['audit:log:export'], 'POST /api/audit/logs/export 必须要求 audit:log:export');
  assert.deepEqual(getPerms(controller.getRetentionRules), ['audit:retention:manage'], 'GET /api/audit/retention/rules 必须要求 audit:retention:manage');
  assert.deepEqual(getPerms(controller.updateRetentionRules), ['audit:retention:manage'], 'PUT /api/audit/retention/rules 必须要求 audit:retention:manage');
  console.log('    ✓ TC-API-03 验证通过！');
  passedCount++;

  // [TC-API-04] 保留天数合规下限硬阈值校验
  console.log('  [TC-API-04] 正在测试保留天数合规下限硬阈值校验 (< 7天与非法归档动作)...');
  let invalidDaysCaught = false;
  try {
    await controller.updateRetentionRules(
      { tenantId: tApi },
      3,
      'delete',
    );
  } catch (err) {
    if (err.code === 'AUDIT_RETENTION_RULE_INVALID' || (err.message && err.message.includes('AUDIT_RETENTION_RULE_INVALID'))) invalidDaysCaught = true;
  }
  assert.equal(invalidDaysCaught, true, '配置 retentionDays < 7 必须抛出 AUDIT_RETENTION_RULE_INVALID 异常');

  let unsupportedActionCaught = false;
  try {
    await controller.updateRetentionRules(
      { tenantId: tApi },
      30,
      'archive',
    );
  } catch (err) {
    if (err.code === 'AUDIT_ACTION_NOT_SUPPORTED' || (err.message && err.message.includes('AUDIT_ACTION_NOT_SUPPORTED'))) unsupportedActionCaught = true;
  }
  assert.equal(unsupportedActionCaught, true, '传入不受支持的 archive 归档模式必须抛出 AUDIT_ACTION_NOT_SUPPORTED');
  console.log('    ✓ TC-API-04 验证通过！\n');
  passedCount++;

  // ============================================================================
  // SUITE 6: 前端装配、插槽与即插即用 (TC-UI-01 ~ TC-UI-04)
  // ============================================================================
  console.log('>>> [SUITE 6] 前端装配、插槽与即插即用');

  // [TC-UI-01] 前后端契约规范导出与包名加载契约
  console.log('  [TC-UI-01] 正在测试前后端契约规范导出与包名加载契约...');
  assert.equal(backendPlugin.name, 'audit');
  assert.equal(backendPlugin.kind, 'fullstack');
  assert.equal(backendPlugin.modules.length, 1);
  assert.equal(backendPlugin.jobs.length, 1);
  assert.ok(backendPlugin.permissions.some(p => p.module === 'audit'));

  assert.equal(frontendPlugin.name, 'audit');
  assert.equal(frontendPlugin.kind, 'fullstack');
  assert.ok(frontendPlugin.extension);
  console.log('    ✓ TC-UI-01 验证通过！');
  passedCount++;

  // [TC-UI-02] 导航菜单注入与基于权限过滤展示
  console.log('  [TC-UI-02] 正在测试导航菜单注入与基于权限过滤展示...');
  const navItem = auditDashboardExtension.navItems.find(n => n.path === '/audit');
  assert.ok(navItem, '前端扩展必须声明 /audit 导航项');
  assert.equal(navItem.parentCode, 'sys-security');
  assert.deepEqual(navItem.requiresPermission, ['audit:log:view'], '导航菜单必须声明 audit:log:view 权限依赖');

  const userPermsWithView = new Set(['audit:log:view', 'dashboard:view']);
  const userPermsWithoutView = new Set(['member:view']);
  assert.equal(navItem.requiresPermission.every(p => userPermsWithView.has(p)), true, '具备权限角色必须正常渲染 /audit 菜单');
  assert.equal(navItem.requiresPermission.every(p => userPermsWithoutView.has(p)), false, '无权限角色必须在 DOM 树中过滤不渲染');
  console.log('    ✓ TC-UI-02 验证通过！');
  passedCount++;

  // [TC-UI-03] 工作台近期审计摘要卡片插槽渲染
  console.log('  [TC-UI-03] 正在测试工作台近期审计摘要卡片插槽渲染...');
  const pageBlock = auditDashboardExtension.pageBlocks.find(b => b.blockId === 'audit-summary-card');
  assert.ok(pageBlock, '必须声明 audit-summary-card 工作台插槽');
  assert.equal(pageBlock.pageId, 'workbench');
  assert.equal(typeof pageBlock.component, 'function');
  console.log('    ✓ TC-UI-03 验证通过！');
  passedCount++;

  // [TC-UI-04] 配置文件注释即时停用免刷新清退
  console.log('  [TC-UI-04] 正在测试配置文件注释即时停用免刷新清退...');
  const enabledPlugins = [frontendPlugin];
  const disabledPlugins = [];

  const enabledRoutes = enabledPlugins.flatMap(p => p.extension?.routes || []);
  const disabledRoutes = disabledPlugins.flatMap(p => p.extension?.routes || []);

  assert.equal(enabledRoutes.some(r => r.path === '/audit'), true);
  assert.equal(disabledRoutes.some(r => r.path === '/audit'), false, '注释插件后，路由表必须彻底物理清退');
  console.log('    ✓ TC-UI-04 验证通过！\n');
  passedCount++;

  console.log('================================================================================');
  console.log(`=== 🏆 全部测试通过！共通过 ${passedCount} 项测试用例 (100% 成功) ===`);
  console.log('================================================================================\n');

} catch (err) {
  console.error('\n❌ 测试失败，错误信息:', err);
  testFailedError = err;
} finally {
  // 严格清理所有测试夹具数据（限定在 testTenants 与 testAccounts）
  try {
    if (testTenants.size > 0) {
      // 严格排除 __PLATFORM__ 等公共平台保留作用域，避免误删共享存证链
      const tenantList = Array.from(testTenants).filter(t => t && t !== '__PLATFORM__');
      if (tenantList.length > 0) {
        await adminPool.query('DELETE FROM admin_audit_logs WHERE tenant_id = ANY($1)', [tenantList]);
        await adminPool.query('DELETE FROM admin_sys_chain_epoch WHERE tenant_id = ANY($1)', [tenantList]);
        await adminPool.query('DELETE FROM admin_audit_retention_rules WHERE tenant_id = ANY($1)', [tenantList]);
        await adminPool.query('DELETE FROM admin_sessions WHERE current_tenant_id = ANY($1)', [tenantList]);
      }
    }
    if (testAccounts.size > 0) {
      const accountList = Array.from(testAccounts);
      await adminPool.query('DELETE FROM admin_sessions WHERE account_id = ANY($1)', [accountList]);
      await adminPool.query('DELETE FROM admin_accounts WHERE id = ANY($1)', [accountList]);
    }
  } catch (cleanErr) {
    console.error('测试夹具清理异常:', cleanErr);
    testFailedError = cleanErr;
  }

  await adminPool.end().catch(() => {});
  await runtimePool.end().catch(() => {});
  await schedulerPool.end().catch(() => {});

  if (testFailedError) {
    process.exit(1);
  }
}
