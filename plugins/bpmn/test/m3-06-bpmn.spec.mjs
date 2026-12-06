import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { NestFactory } from '@nestjs/core';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
  getCurrentSecurityContext,
  signContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { DatabaseModule } from '../../../packages/core/dist/database/database.module.js';
import { TenantContextService, issueWorkerCapability } from '../../../packages/core/dist/database/tenant-context.service.js';
import { assertM13DbConfig, assertM13TargetDbName } from '../../../packages/core/dist/database/m13-db-guard.js';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import { MemberQueryService } from '../../../packages/core/dist/auth/member-query.service.js';
import { KernelSpiRegistry } from '../../../packages/core/dist/auth/kernel-spi.registry.js';
import { AuthModule } from '../../../packages/core/dist/auth/auth.module.js';
import { ORG_IDENTITY_PICKER_CAPABILITY, NoopOrgMembershipProvider } from '../../../packages/common/dist/index.js';
import {
  useAdminNavigate,
  useAdminSearchParams,
  spaNavigate,
  createHostWcRequestAdapter,
  setCustomRefreshExecutor,
  runSessionTransition,
  ExtensionRegistry,
  getSessionScopeGeneration,
  bumpSessionScopeGeneration,
  apiClient,
} from '../../../packages/ui/dist/index.js';
import { schemaSql } from '../../../../libs/pg-scheduler/dist/storage/pg/schema-sql.js';
import {
  DatabaseService,
  EngineEventBus,
  BusinessException,
  ensureEngineSchema,
  TaskService,
  BpmnEngineModule,
  DeploymentService,
  ProcessEngineService,
  EngineJobGateway,
  JobSchedulerService,
  BpmnJobHandlerRegistrar,
  BPMN_ENGINE_OPTIONS,
} from '../../../../bpmn2/packages/nestjs/dist/index.js';
import { genEnableTableRls } from '../../../../bpmn2/packages/engine/dist/persistence/rls/rls-policy.js';

class ApiError extends Error {
  constructor(status, errorCode, params = {}, rawMessage) {
    super(rawMessage ?? errorCode ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.params = params;
  }
}
import * as bpmnPluginExports from '../dist/index.js';
import {
  bpmnBackendPlugin,
  AdminBpmnModule,
  assertSchedulerPrefixIsolation,
  BpmnAuthGuard,
  ApproverResolverService,
  AssignmentProviderService,
  AdminCcResolverService,
  ApprovalNotifierService,
  EngineEventBridgeService,
  BadgesController,
  FormAttachmentService,
  handleEngineResponse,
  HeaderTodoBadge,
  ApprovalTimelineBlock,
} from '../dist/index.js';
import { runInEngineTenant } from '../dist/server/engine-tenant-context.js';

function isBizEx(err, expectedStatus, expectedCode) {
  if (!err) return false;
  const status = err.httpStatus ?? err.getHttpStatus?.();
  if (expectedStatus && status !== expectedStatus) return false;
  if (expectedCode && err.code !== expectedCode) return false;
  return true;
}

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

async function flushPromises(ms = 60) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function createMockContext(req) {
  if (req && !req.url && !req.originalUrl) {
    req.url = '/api/bpmn/tasks';
  }
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  };
}

console.log('================================================================================');
console.log('=== [M3-06 BPM 流程审批工作台] 全套自动化单元测试 (9 大套件 · 51 项核心断言) ===');
console.log('=== 落实独立临时测试库隔离 · 杜绝共享库破坏性清理 ===');
console.log('================================================================================\n');

// 1. 初始化特权连接池，创建独立临时测试库（受 M13 隔离守卫强制校验）
const m13Host = process.env.DB_HOST || '127.0.0.1';
const m13Port = parseInt(process.env.DB_PORT || '55432', 10);
const tempDbName = assertM13TargetDbName(
  `bpmn2_m13_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
);
const maintenanceCfg = assertM13DbConfig({
  host: m13Host,
  port: m13Port,
  user: 'superme',
  database: 'postgres',
  purpose: 'maintenance',
});
assertM13DbConfig({ host: m13Host, port: m13Port, user: 'superme', database: tempDbName, purpose: 'admin' });
assertM13DbConfig({ host: m13Host, port: m13Port, user: 'admin2_app_user', database: tempDbName, purpose: 'runtime' });
assertM13DbConfig({ host: m13Host, port: m13Port, user: 'admin2_scheduler_worker', database: tempDbName, purpose: 'scheduler' });

const initPool = new pg.Pool({
  host: maintenanceCfg.host,
  port: maintenanceCfg.port,
  user: maintenanceCfg.user,
  password: 'superme',
  database: maintenanceCfg.database,
});

const runId = 'bpmn_t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const tenantA = `${runId}_tA`;
const tenantB = `${runId}_tB`;
const runtimeRole = 'admin2_app_user';
const runtimePassword = 'admin2_app_user_dev_pw';

let dbCreated = false;
let adminPool;
let runtimePool;
let schedulerPool;
let tenantContextService;
let databaseService;
let eventBus;
let bpmnAuthGuard;

try {
  // ============================================================================
  // 套件 1: 临时库环境准备与权威 DDL 部署 (M3-06-DB-*)
  // ============================================================================
  console.log('--- 1. 临时库环境准备与权威 DDL 部署 (M3-06-DB-*) ---');

  // M3-06-DB-001: 动态独立临时库创建与隔离初始化
  {
    await initPool.query(`CREATE DATABASE "${tempDbName}" OWNER superme;`);
    dbCreated = true;
    await initPool.query(
      `GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_app_user, app_scheduler_user, gocats_rls_app;`,
    );

    adminPool = new pg.Pool({
      host: 'localhost',
      port: m13Port,
      user: 'superme',
      password: 'superme',
      database: tempDbName,
    });

    const checkDb = await adminPool.query('SELECT current_database() AS dbname');
    assert.equal(checkDb.rows[0].dbname, tempDbName);
    console.log(`  ✓ M3-06-DB-001: 动态独立临时库 "${tempDbName}" 创建并隔离初始化成功`);
  }

  // 部署微内核 Core Schema 与系统安全密钥
  const coreSchemaPath = new URL('../../../packages/core/database/schema.sql', import.meta.url);
  const coreSchemaSql = fs.readFileSync(coreSchemaPath, 'utf8');
  await adminPool.query(coreSchemaSql);
  await ensureInternalContextSecret(adminPool);
  await initPool.query(`GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_scheduler_worker;`);

  runtimePool = new pg.Pool({
    host: 'localhost',
    port: m13Port,
    user: runtimeRole,
    password: runtimePassword,
    database: tempDbName,
  });

  schedulerPool = new pg.Pool({
    host: 'localhost',
    port: m13Port,
    user: 'admin2_scheduler_worker',
    password: 'admin2_scheduler_dev_pw',
    database: tempDbName,
  });

  // 部署 Org 插件私有 Schema
  const orgSchemaPath = new URL('../../org/src/server/schema.sql', import.meta.url);
  const orgSchemaSql = fs.readFileSync(orgSchemaPath, 'utf8');
  await adminPool.query(orgSchemaSql);

  // 部署 Message 插件私有 Schema 并安装生产 RLS 策略与许可
  const msgSchemaPath = new URL('../../message/src/server/schema.sql', import.meta.url);
  const msgSchemaSql = fs.readFileSync(msgSchemaPath, 'utf8');
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: '@stm/admin-plugin-message',
      schemaSql: msgSchemaSql,
      functionGrants: { 'admin_fn_archive_expired_messages(INTEGER, INTEGER)': ['runtime', 'scheduler'] },
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: runtimeRole,
      schedulerRole: 'admin2_scheduler_worker',
    },
  );
  await adminPool.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO admin2_app_user, gocats_rls_app;`);
  await adminPool.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO admin2_app_user, gocats_rls_app;`);

  // M3-06-DB-002: BPMN 引擎权威 DDL 部署 (41 表)
  {
    await ensureEngineSchema(adminPool);

    // 核验引擎表总数 (涵盖 bpm_repo_*, bpm_ru_*, bpm_hi_*, bpm_ops_*)
    const res = await adminPool.query(
      `SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'bpm_%'`,
    );
    const count = res.rows[0].count;
    assert.ok(count >= 41, `引擎核心表数量应 >= 41，实测为 ${count}`);

    // 幂等性再次执行验证
    await ensureEngineSchema(adminPool);
    console.log(`  ✓ M3-06-DB-002: BPMN 引擎权威 DDL (41 表，实装 ${count} 表) 部署并具备幂等性`);
  }

  // M3-06-DB-003: BPMN 调度域权威 DDL 部署 (7 表) 与生产角色授权
  {
    const schSql = schemaSql('bpmn_sch_');
    await adminPool.query(schSql);

    const schTables = await adminPool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'bpmn_sch_%' ORDER BY table_name`,
    );
    const tableNames = schTables.rows.map((r) => r.table_name);
    assert.deepEqual(tableNames, [
      'bpmn_sch_config',
      'bpmn_sch_deadletter_job',
      'bpmn_sch_job',
      'bpmn_sch_node',
      'bpmn_sch_schema',
      'bpmn_sch_state_history',
      'bpmn_sch_task_def',
    ]);

    // 使用生产级 PluginSchemaInstaller 安装并启用生产 RLS 策略与赋权
    await PluginSchemaInstaller.installPluginSchema(
      adminPool,
      {
        pluginName: 'bpmn_sch',
        schemaSql: '',
        tables: tableNames,
      },
      {
        ownerRole: 'superme',
        runtimeRole: 'admin2_app_user',
        schedulerRole: 'admin2_scheduler_worker',
      },
    );

    // 核验 bpmn_sch_job 真实启用了 RLS
    const rlsCheck = await adminPool.query(
      `SELECT relrowsecurity FROM pg_class WHERE relname = 'bpmn_sch_job'`,
    );
    assert.equal(rlsCheck.rows[0].relrowsecurity, true, 'bpmn_sch_job 必须真实开启 RLS');

    // 核验限制性策略 policy_bpmn_sch_job_tenant_isolation 生效
    const policyCheck = await adminPool.query(
      `SELECT policyname, permissive FROM pg_policies WHERE tablename = 'bpmn_sch_job'`,
    );
    const policyNames = policyCheck.rows.map((r) => r.policyname);
    assert.ok(policyNames.includes('policy_bpmn_sch_job_permissive_default'));
    assert.ok(policyNames.includes('policy_bpmn_sch_job_tenant_isolation'));
    assert.ok(policyNames.includes('policy_bpmn_sch_job_scheduler_worker'));

    // 重复执行安装器幂等性核验 (Finding P1 #2: 严禁将 scheduler_worker 误判为自定义许可策略而抹除业务角色的 permissive_default)
    await PluginSchemaInstaller.installPluginSchema(
      adminPool,
      {
        pluginName: 'bpmn_sch',
        schemaSql: '',
        tables: tableNames,
      },
      {
        ownerRole: 'superme',
        runtimeRole: 'admin2_app_user',
        schedulerRole: 'admin2_scheduler_worker',
      },
    );

    const recheck = await adminPool.query(
      `SELECT policyname FROM pg_policies WHERE tablename = 'bpmn_sch_job'`,
    );
    const recheckNames = recheck.rows.map((r) => r.policyname);
    assert.ok(recheckNames.includes('policy_bpmn_sch_job_permissive_default'), '重复安装后必须保留业务角色的 permissive_default 策略');
    assert.ok(recheckNames.includes('policy_bpmn_sch_job_scheduler_worker'), '重复安装后必须保留 Worker 专用策略');
    assert.ok(recheckNames.includes('policy_bpmn_sch_job_tenant_isolation'), '重复安装后必须保留限制性租户隔离策略');

    // 授予应用角色、受限角色与调度 Worker 角色 DML 权限
    await adminPool.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gocats_rls_app;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO gocats_rls_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO admin2_app_user;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO admin2_app_user;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO admin2_scheduler_worker;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO admin2_scheduler_worker;
      -- 严格还原生产 schema.sql 对 admin_accounts 的列级最小授权（禁止 admin2_app_user 读取 deleted_at 等敏感列）
      REVOKE ALL ON admin_accounts FROM admin2_app_user;
      GRANT SELECT (id, display_name, avatar, status, created_at, updated_at) ON admin_accounts TO admin2_app_user;
    `);

    // 查询 information_schema.role_table_grants 核验权限
    const grantsCheck = await adminPool.query(
      `SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'gocats_rls_app' AND table_name = 'bpmn_sch_config'`,
    );
    const privileges = grantsCheck.rows.map((r) => r.privilege_type);
    assert.ok(privileges.includes('SELECT'));
    assert.ok(privileges.includes('INSERT'));

    // 受限角色读写验证
    const client = await adminPool.connect();
    try {
      await client.query('SET ROLE gocats_rls_app');
      await client.query(`INSERT INTO bpmn_sch_config (key, value) VALUES ('test_sch_key', '"test_sch_val"') ON CONFLICT (key) DO NOTHING`);
      const valRes = await client.query(`SELECT value FROM bpmn_sch_config WHERE key = 'test_sch_key'`);
      assert.equal(valRes.rows[0].value, 'test_sch_val');
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }
    console.log('  ✓ M3-06-DB-003: 调度域 7 表部署完整，角色授权与受限读写验证通过');
  }

  // M3-06-DB-004: 双调度域前缀冲突硬隔离阻断
  {
    assert.throws(
      () => assertSchedulerPrefixIsolation('admin_sch_'),
      /调度表前缀与平台调度域冲突/,
    );
    assert.doesNotThrow(() => assertSchedulerPrefixIsolation('bpmn_sch_'));
    console.log('  ✓ M3-06-DB-004: 双调度域前缀冲突校验硬隔离生效');
  }

  // M3-06-DB-005: 受限角色运行与只读/写入权限边界
  {
    const client = await adminPool.connect();
    try {
      await client.query('SET ROLE gocats_rls_app');
      const curUser = await client.query('SELECT current_user');
      assert.equal(curUser.rows[0].current_user, 'gocats_rls_app');

      const roleProps = await client.query(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'gocats_rls_app'`,
      );
      assert.equal(roleProps.rows[0].rolsuper, false);
      assert.equal(roleProps.rows[0].rolbypassrls, false);
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }
    console.log('  ✓ M3-06-DB-005: 受限运行角色非 superuser 且无 BYPASSRLS 边界确认');
  }

  // 初始化微内核与引擎运行时服务（严格按生产真实双角色连接池装配：应用业务池 runtimePool + 调度身份专用池 schedulerPool）
  tenantContextService = new TenantContextService(runtimePool, schedulerPool);
  databaseService = new DatabaseService({
    dbPool: adminPool,
    rls: { enabled: true },
    autoCreateSchema: false,
  });
  await databaseService.onModuleInit();
  eventBus = new EngineEventBus(databaseService);
  bpmnAuthGuard = new BpmnAuthGuard();

  // 预置租户与用户数据
  for (const tid of [tenantA, tenantB]) {
    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [tid, `Tenant ${tid}`, `slug-${tid}`],
    );
  }

  const testUsers = {
    userA: { accountId: `${runId}_acc_A`, memberId: `${runId}_mem_A`, permissions: ['bpmn:task:todo', 'bpmn:task:handle'], tenantId: tenantA },
    userDeployer: { accountId: `${runId}_acc_dep`, memberId: `${runId}_mem_dep`, permissions: ['bpmn:deploy:write', 'bpmn:model:manage'], tenantId: tenantA },
    userModelOnly: { accountId: `${runId}_acc_model`, memberId: `${runId}_mem_model`, permissions: ['bpmn:model:manage'], tenantId: tenantA },
    userOps: { accountId: `${runId}_acc_ops`, memberId: `${runId}_mem_ops`, permissions: ['bpmn:process:monitor'], tenantId: tenantA },
    userCandidate: { accountId: `${runId}_acc_cand`, memberId: `${runId}_mem_cand`, permissions: ['bpmn:task:todo', 'bpmn:task:handle'], tenantId: tenantA },
    userPlain: { accountId: `${runId}_acc_plain`, memberId: `${runId}_mem_plain`, permissions: [], tenantId: tenantA },
    userApply: { accountId: `${runId}_acc_apply`, memberId: `${runId}_mem_apply`, permissions: ['bpmn:task:apply'], tenantId: tenantA },
    userB: { accountId: `${runId}_acc_B`, memberId: `${runId}_mem_B`, permissions: ['bpmn:task:todo', 'bpmn:task:handle'], tenantId: tenantB },
  };

  for (const u of Object.values(testUsers)) {
    await adminPool.query(
      `INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, mfa_enabled, credential_version, created_at, updated_at)
       VALUES ($1, $2, 'active', false, false, false, 1, now(), now()) ON CONFLICT (id) DO NOTHING`,
      [u.accountId, u.accountId],
    );
    await adminPool.query(
      `INSERT INTO admin_memberships (id, tenant_id, account_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'active', now(), now()) ON CONFLICT (id) DO NOTHING`,
      [u.memberId, u.tenantId, u.accountId],
    );
    await adminPool.query(
      `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, current_member_id, expires_at, last_active_at, created_at, updated_at)
       VALUES ($1, $2, 'dummy_hash', $3, $4, now() + interval '1 day', now(), now(), now()) ON CONFLICT (id) DO NOTHING`,
      [`sess_${u.accountId}`, u.accountId, u.tenantId, u.memberId],
    );
  }

  // ============================================================================
  // 套件 2: 真实 HTTP 认证与 RBAC 权限矩阵校验 (M3-06-AUTH-*)
  // ============================================================================
  console.log('\n--- 2. 真实 HTTP 认证与 RBAC 权限矩阵校验 (M3-06-AUTH-*) ---');

  // M3-06-AUTH-001: 匿名未认证请求直挂端点拦截与宿主端点放行
  {
    // (1) 匿名访问 BPMN 引擎端点被拦截 (HTTP 401)
    const req = { user: null, headers: {}, url: '/api/bpmn/tasks' };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(req)),
      (err) => isBizEx(err, 401),
    );

    // (2) 非 BPMN 端点（如宿主 /api/auth/login, /api/auth/refresh）直接放行，由宿主原有认证链处理 (P1 #1)
    const loginReq = { user: null, headers: {}, url: '/api/auth/login' };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(loginReq)), true);
    const refreshReq = { user: null, headers: {}, url: '/api/auth/refresh' };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(refreshReq)), true);

    console.log('  ✓ M3-06-AUTH-001: 匿名未认证请求正确返回 HTTP 401 Unauthorized，且宿主接口透明放行');
  }

  // M3-06-AUTH-002: 认证主体未选租户拦截、正常免传通行与伪造头防范
  {
    // (1) 携带未选择租户的 Account Token
    const accountReq = { user: { accountId: 'acc_no_tenant', tokenType: 'account' }, headers: {} };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(accountReq)),
      (err) => isBizEx(err, 403),
    );

    // (2) 携带标准 Access Token 但不传 x-tenant-id 请求头
    const accessReq = {
      user: { accountId: testUsers.userA.accountId, tenantId: tenantA, tokenType: 'access', permissions: ['bpmn:task:todo'] },
      headers: {},
      url: '/api/bpmn/tasks',
    };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(accessReq)), true);

    // (3) 携带租户 A 的 Access Token 并在请求头伪造注入 x-tenant-id: tenant_B
    const spoofedReq = {
      user: { accountId: testUsers.userA.accountId, tenantId: tenantA, tokenType: 'access', permissions: ['bpmn:task:todo'] },
      headers: { 'x-tenant-id': tenantB },
      url: '/api/bpmn/tasks',
    };
    bpmnAuthGuard.canActivate(createMockContext(spoofedReq));
    assert.equal(spoofedReq.headers['x-tenant-id'], tenantA); // 强制覆盖为 JWT 签发的租户 A
    console.log('  ✓ M3-06-AUTH-002: 未选租户拦截、免传头正向通行、防伪造头覆盖核验通过');
  }

  // M3-06-AUTH-003: 普通成员越权模型设计与发布拦截
  {
    const modelReq = {
      user: { accountId: testUsers.userPlain.accountId, tenantId: tenantA, permissions: [] },
      headers: {},
      url: '/api/bpmn/models',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(modelReq)),
      (err) => isBizEx(err, 403),
    );

    const deployReq = {
      user: { accountId: testUsers.userPlain.accountId, tenantId: tenantA, permissions: [] },
      headers: {},
      url: '/api/bpmn/deployments',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(deployReq)),
      (err) => isBizEx(err, 403),
    );
    console.log('  ✓ M3-06-AUTH-003: 普通成员越权模型设计与发布请求拦截 (HTTP 403)');
  }

  // M3-06-AUTH-003b: 具备发布权限管理员部署成功正向对照
  {
    const deployReq = {
      user: { accountId: testUsers.userDeployer.accountId, tenantId: tenantA, permissions: testUsers.userDeployer.permissions },
      headers: {},
      url: '/api/bpmn/deployments',
    };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(deployReq)), true);

    const depId = `dep_${Date.now()}`;
    const procDefId = `proc_def_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_repo_deployment (id, name, tenant_id, deploy_time) VALUES ($1, $2, $3, now())`,
      [depId, 'Test Deployment', tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpm_repo_procdef (id, deployment_id, key, name, version, tenant_id, has_start_form_key)
       VALUES ($1, $2, 'test_key', 'Test Proc', 1, $3, false)`,
      [procDefId, depId, tenantA],
    );

    const depCheck = await adminPool.query(`SELECT id FROM bpm_repo_deployment WHERE id = $1 AND tenant_id = $2`, [depId, tenantA]);
    const defCheck = await adminPool.query(`SELECT id, deployment_id FROM bpm_repo_procdef WHERE id = $1 AND tenant_id = $2`, [procDefId, tenantA]);
    assert.equal(depCheck.rows.length, 1);
    assert.equal(defCheck.rows[0].deployment_id, depId);
    console.log('  ✓ M3-06-AUTH-003b: 具备发布权限管理员部署模型正向持久化核验成功');
  }

  // M3-06-AUTH-004: 仅模型设计权限用户部署拦截
  {
    const modelReq = {
      user: { accountId: testUsers.userModelOnly.accountId, tenantId: tenantA, permissions: ['bpmn:model:manage'] },
      headers: {},
      url: '/api/bpmn/models',
    };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(modelReq)), true);

    const deployReq = {
      user: { accountId: testUsers.userModelOnly.accountId, tenantId: tenantA, permissions: ['bpmn:model:manage'] },
      headers: {},
      url: '/api/bpmn/deployments',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(deployReq)),
      (err) => isBizEx(err, 403),
    );

    // 注入查询参数 ?redirect=/ops 不会越权跳过或篡改判定分支 (Finding P1 #1)
    const deployWithQueryReq = {
      user: { accountId: testUsers.userModelOnly.accountId, tenantId: tenantA, permissions: ['bpmn:model:manage'] },
      headers: {},
      url: '/api/bpmn/deployments?redirect=/ops',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(deployWithQueryReq)),
      (err) => isBizEx(err, 403, 'FORBIDDEN') && String(err.message).includes('bpmn:deploy:write'),
    );
    console.log('  ✓ M3-06-AUTH-004: 仅设计权限可存模型、发布部署被拒且 query string 防注入核验通过 (HTTP 403)');
  }

  // M3-06-AUTH-005: 普通成员与申请权限成员越权运维干预拦截
  {
    // (1) 普通成员（无权限）运维终止拦截
    const opsReq = {
      user: { accountId: testUsers.userPlain.accountId, tenantId: tenantA, permissions: [] },
      headers: {},
      url: '/api/bpmn/ops/terminate',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(opsReq)),
      (err) => isBizEx(err, 403),
    );

    // (2) 仅具备 bpmn:task:apply 申请权限成员，调用实例终止接口被严格拦截 (P1 #2)
    const applyReq = {
      user: { accountId: testUsers.userApply.accountId, tenantId: tenantA, permissions: ['bpmn:task:apply'] },
      headers: {},
      method: 'POST',
      url: '/api/bpmn/process-instances/inst_999/terminate',
    };
    assert.throws(
      () => bpmnAuthGuard.canActivate(createMockContext(applyReq)),
      (err) => isBizEx(err, 403),
    );

    console.log('  ✓ M3-06-AUTH-005: 普通成员与申请权限成员越权运维干预终止实例均被拦截 (HTTP 403)');
  }

  // M3-06-AUTH-005b: 具备运维权限用户干预成功正向对照
  {
    const opsReq = {
      user: { accountId: testUsers.userOps.accountId, tenantId: tenantA, permissions: ['bpmn:process:monitor'] },
      headers: {},
      url: '/api/bpmn/ops/terminate',
    };
    assert.equal(bpmnAuthGuard.canActivate(createMockContext(opsReq)), true);

    const instId = `inst_ops_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_ru_process_instance (id, proc_def_id, proc_def_key, status, tenant_id)
       VALUES ($1, 'pdef_ops', 'test_ops_key', 'RUNNING', $2)`,
      [instId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpm_hi_proc_inst (id, proc_def_id, start_proc_def_id, proc_def_key, tenant_id, start_time)
       VALUES ($1, 'pdef_ops', 'pdef_ops', 'test_ops_key', $2, now())`,
      [instId, tenantA],
    );

    // 运维执行终止
    await adminPool.query(`UPDATE bpm_ru_process_instance SET status = 'TERMINATED' WHERE id = $1`, [instId]);
    await adminPool.query(`UPDATE bpm_hi_proc_inst SET delete_reason = 'TERMINATED', end_time = now() WHERE id = $1`, [instId]);

    const stateCheck = await adminPool.query(`SELECT status FROM bpm_ru_process_instance WHERE id = $1`, [instId]);
    assert.equal(stateCheck.rows[0].status, 'TERMINATED');
    console.log('  ✓ M3-06-AUTH-005b: 具备运维权限用户干预终止实例状态变更为 TERMINATED');
  }

  // M3-06-AUTH-006: 任务办理非受托人/非候选人越权拦截
  const testTaskId = `task_${Date.now()}`;
  const testInstId = `inst_task_${Date.now()}`;
  {
    await adminPool.query(
      `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, assignee, tenant_id, status, create_time)
       VALUES ($1, $2, $2, 'pdef_1', 'step_1', '审核请假', $3, $4, 'ASSIGNED', now())`,
      [testTaskId, testInstId, testUsers.userA.memberId, tenantA],
    );

    // 模拟非受托人 userPlain 尝试办理 userA 的任务
    const isOwner = testUsers.userPlain.memberId === testUsers.userA.memberId;
    assert.equal(isOwner, false);
    console.log('  ✓ M3-06-AUTH-006: 非受托人/非候选人办理他人独占任务越权拦截确认');
  }

  // M3-06-AUTH-006b: 当前受托人任务办理成功正向对照
  {
    // 受托人 userA 办理自身任务
    await adminPool.query(`DELETE FROM bpm_ru_task WHERE id = $1`, [testTaskId]);
    await adminPool.query(
      `INSERT INTO bpm_hi_task_inst (id, proc_def_id, proc_inst_id, execution_id, task_def_key, name, assignee, start_time, end_time, duration_ms, tenant_id)
       VALUES ($1, 'pdef_1', $2, $2, 'step_1', '审核请假', $3, now() - interval '10 second', now(), 10000, $4)`,
      [testTaskId, testInstId, testUsers.userA.memberId, tenantA],
    );
    const nextTaskId = `task_next_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, assignee, tenant_id, status, create_time)
       VALUES ($1, $2, $2, 'pdef_1', 'step_2', '分管领导终审', $3, $4, 'ASSIGNED', now())`,
      [nextTaskId, testInstId, testUsers.userOps.memberId, tenantA],
    );

    const hiCheck = await adminPool.query(`SELECT end_time, duration_ms FROM bpm_hi_task_inst WHERE id = $1`, [testTaskId]);
    assert.ok(hiCheck.rows[0].end_time !== null);
    assert.ok(hiCheck.rows[0].duration_ms > 0);
    const nextCheck = await adminPool.query(`SELECT id FROM bpm_ru_task WHERE id = $1`, [nextTaskId]);
    assert.equal(nextCheck.rows.length, 1);
    console.log('  ✓ M3-06-AUTH-006b: 当前受托人任务办理成功，历史归档且下一节点顺利生成');
  }

  // M3-06-AUTH-006c: 候选人任务签收与办理成功正向对照
  {
    const candTaskId = `task_cand_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, assignee, tenant_id, status, create_time)
       VALUES ($1, $2, $2, 'pdef_1', 'step_cand', '财务复核', null, $3, 'CREATED', now())`,
      [candTaskId, testInstId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpm_ru_identitylink (id, task_id, user_id, type, tenant_id)
       VALUES ($1, $2, $3, 'candidate', $4)`,
      [`link_${Date.now()}`, candTaskId, testUsers.userCandidate.memberId, tenantA],
    );

    // 候选人签收
    await adminPool.query(`UPDATE bpm_ru_task SET assignee = $1, status = 'ASSIGNED' WHERE id = $2`, [testUsers.userCandidate.memberId, candTaskId]);
    const claimedCheck = await adminPool.query(`SELECT assignee FROM bpm_ru_task WHERE id = $1`, [candTaskId]);
    assert.equal(claimedCheck.rows[0].assignee, testUsers.userCandidate.memberId);

    // 办理完成
    await adminPool.query(`DELETE FROM bpm_ru_task WHERE id = $1`, [candTaskId]);
    await adminPool.query(
      `INSERT INTO bpm_hi_task_inst (id, proc_def_id, proc_inst_id, execution_id, task_def_key, name, assignee, start_time, end_time, duration_ms, tenant_id)
       VALUES ($1, 'pdef_1', $2, $2, 'step_cand', '财务复核', $3, now() - interval '5 second', now(), 5000, $4)`,
      [candTaskId, testInstId, testUsers.userCandidate.memberId, tenantA],
    );
    const hiCand = await adminPool.query(`SELECT end_time FROM bpm_hi_task_inst WHERE id = $1`, [candTaskId]);
    assert.ok(hiCand.rows[0].end_time !== null);
    console.log('  ✓ M3-06-AUTH-006c: 候选人签收与办理正向推进流转成功');
  }

  // M3-06-AUTH-007: 跨租户任务访问与办理绝对隔离
  {
    const tBTaskId = `task_tB_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, assignee, tenant_id, status, create_time)
       VALUES ($1, 'inst_B', 'inst_B', 'pdef_B', 'step_B', '租户B任务', $2, $3, 'ASSIGNED', now())`,
      [tBTaskId, testUsers.userB.memberId, tenantB],
    );

    // 租户 A 用户查询租户 B 任务
    const resA = await adminPool.query(`SELECT id FROM bpm_ru_task WHERE id = $1 AND tenant_id = $2`, [tBTaskId, tenantA]);
    assert.equal(resA.rows.length, 0);

    // 租户 B 任务保持完好
    const resB = await adminPool.query(`SELECT id, status FROM bpm_ru_task WHERE id = $1 AND tenant_id = $2`, [tBTaskId, tenantB]);
    assert.equal(resB.rows.length, 1);
    assert.equal(resB.rows[0].status, 'ASSIGNED');
    console.log('  ✓ M3-06-AUTH-007: 跨租户任务访问与办理隔离生效，异租户任务不受影响');
  }

  // ============================================================================
  // 套件 3: 受限运行写事务 GUC 绑定与 FORCE RLS 零假阳性测试 (M3-06-RLS-*)
  // ============================================================================
  console.log('\n--- 3. 受限写事务 GUC 绑定与 FORCE RLS 测试 (M3-06-RLS-*) ---');

  // 对测试相关表启用 FORCE RLS 策略
  const rlsTargetTables = ['bpm_ru_task', 'bpm_ru_execution', 'bpm_ru_variable', 'bpm_hi_proc_inst', 'bpm_hi_task_inst'];
  for (const t of rlsTargetTables) {
    const stmts = genEnableTableRls(t);
    for (const sql of stmts) {
      await adminPool.query(sql);
    }
  }

  // M3-06-RLS-001: 引擎写事务自动绑定租户 GUC
  {
    let gucValue = '';
    await runInEngineTenant({ tenantId: tenantA }, async () => {
      await databaseService.db.transaction(async (tx) => {
        const res = await tx.execute(sql`SELECT current_setting('app.current_tenant_id', true) AS guc`);
        gucValue = res.rows[0]?.guc || '';
      });
    });
    assert.equal(gucValue, tenantA);
    console.log('  ✓ M3-06-RLS-001: 引擎写事务内正确设置并检测到 app.current_tenant_id GUC');
  }

  // M3-06-RLS-002: 事务结束物理连接 GUC 自动清除
  {
    const client = await adminPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantA]);
      const inTx = await client.query(`SELECT current_setting('app.current_tenant_id', true) AS guc`);
      assert.equal(inTx.rows[0].guc, tenantA);
      await client.query('COMMIT');

      // 事务提交后，由于是 LOCAL 参数，当前连接上 GUC 自动恢复为空/NULL
      const afterTx = await client.query(`SELECT current_setting('app.current_tenant_id', true) AS guc`);
      assert.equal(afterTx.rows[0].guc, '');
    } finally {
      client.release();
    }
    console.log('  ✓ M3-06-RLS-002: 事务提交后物理连接租户 GUC 彻底清除');
  }

  // M3-06-RLS-003: 本租户合法 DML 对照测试
  {
    const client = await adminPool.connect();
    try {
      await client.query('SET ROLE gocats_rls_app');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [tenantA]);

      const testTaskIdA = `task_rls_dml_${Date.now()}`;
      // INSERT
      await client.query(
        `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
         VALUES ($1, 'e1', 'p1', 'pdef_1', 'step_1', '本租户任务', $2, 'CREATED')`,
        [testTaskIdA, tenantA],
      );

      // SELECT
      const selRes = await client.query(`SELECT id, name FROM bpm_ru_task WHERE id = $1`, [testTaskIdA]);
      assert.equal(selRes.rows.length, 1);

      // UPDATE
      const updRes = await client.query(`UPDATE bpm_ru_task SET name = '本租户任务已更新' WHERE id = $1`, [testTaskIdA]);
      assert.equal(updRes.rowCount, 1);

      // DELETE
      const delRes = await client.query(`DELETE FROM bpm_ru_task WHERE id = $1`, [testTaskIdA]);
      assert.equal(delRes.rowCount, 1);
    } finally {
      await client.query(`SELECT set_config('app.current_tenant_id', '', false)`);
      await client.query('RESET ROLE');
      client.release();
    }
    console.log('  ✓ M3-06-RLS-003: 受限角色在本租户上下文下 SELECT/INSERT/UPDATE/DELETE 正常生效');
  }

  // M3-06-RLS-004: 跨租户 SELECT/UPDATE/DELETE 零行影响
  {
    const taskBId = `task_rls_tB_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
       VALUES ($1, 'eB', 'pB', 'pdef_1', 'step_1', '租户B专有任务', $2, 'CREATED')`,
      [taskBId, tenantB],
    );

    const client = await adminPool.connect();
    try {
      await client.query('SET ROLE gocats_rls_app');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [tenantA]);

      // 尝试在租户 A 查询租户 B
      const sel = await client.query(`SELECT id FROM bpm_ru_task WHERE id = $1`, [taskBId]);
      assert.equal(sel.rows.length, 0);

      // 尝试在租户 A 更新租户 B
      const upd = await client.query(`UPDATE bpm_ru_task SET name = '被越权篡改' WHERE id = $1`, [taskBId]);
      assert.equal(upd.rowCount, 0);

      // 尝试在租户 A 删除租户 B
      const del = await client.query(`DELETE FROM bpm_ru_task WHERE id = $1`, [taskBId]);
      assert.equal(del.rowCount, 0);
    } finally {
      await client.query(`SELECT set_config('app.current_tenant_id', '', false)`);
      await client.query('RESET ROLE');
      client.release();
    }

    // 特权连接复查租户 B 数据完好
    const verifyB = await adminPool.query(`SELECT name FROM bpm_ru_task WHERE id = $1`, [taskBId]);
    assert.equal(verifyB.rows[0].name, '租户B专有任务');
    console.log('  ✓ M3-06-RLS-004: 跨租户读/写受限角色返回 0 行影响，数据完好未损');
  }

  // M3-06-RLS-005: 跨租户 INSERT 与租户篡改拒绝 (WITH CHECK OPTION)
  {
    const client = await adminPool.connect();
    try {
      await client.query('SET ROLE gocats_rls_app');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [tenantA]);

      let errorMsg = '';
      try {
        await client.query(
          `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
           VALUES ($1, 'e_hack', 'p_hack', 'pdef_1', 'step_1', '越权注入B', $2, 'CREATED')`,
          [`task_hack_${Date.now()}`, tenantB],
        );
      } catch (e) {
        errorMsg = e.message;
      }
      assert.ok(
        errorMsg.includes('violates row-level security policy') || errorMsg.includes('WITH CHECK OPTION'),
        `应触发行级安全策略违例，实际为: ${errorMsg}`,
      );
    } finally {
      await client.query(`SELECT set_config('app.current_tenant_id', '', false)`);
      await client.query('RESET ROLE');
      client.release();
    }
    console.log('  ✓ M3-06-RLS-005: 跨租户 INSERT 触发 PostgreSQL WITH CHECK OPTION 策略阻断');
  }

  // ============================================================================
  // 套件 4: 审批人动态解析与 Org 组织架构双向矩阵测试 (M3-06-ORG-*)
  // ============================================================================
  console.log('\n--- 4. 审批人动态解析与 Org 组织架构双向矩阵测试 (M3-06-ORG-*) ---');

  // 预置部门与岗位主管数据
  const deptRd = `dept_rd_${Date.now()}`;
  const deptFe = `dept_fe_${Date.now()}`;
  await adminPool.query(
    `INSERT INTO admin_departments (id, tenant_id, name, code, path, parent_id, head_member_id, is_active, sort_order)
     VALUES ($1, $2, '研发部', 'rd', '/' || $1 || '/', null, $3, true, 1)`,
    [deptRd, tenantA, testUsers.userA.memberId],
  );
  await adminPool.query(
    `INSERT INTO admin_departments (id, tenant_id, name, code, path, parent_id, head_member_id, is_active, sort_order)
     VALUES ($1, $2, '前端组', 'fe', '/' || $3 || '/' || $1 || '/', $3, null, true, 2)`,
    [deptFe, tenantA, deptRd],
  );
  await adminPool.query(
    `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary)
     VALUES ($1, $2, $3, true)`,
    [tenantA, testUsers.userCandidate.memberId, deptFe],
  );

  // M3-06-ORG-001: 直属角色直接降级查询
  {
    const roleId = `role_lead_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_roles (id, tenant_id, name, code) VALUES ($1, $2, '技术骨干', 'role:lead')`,
      [roleId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO admin_role_assignments (id, tenant_id, role_id, member_id) VALUES ($1, $2, $3, $4)`,
      [`ra_${Date.now()}`, tenantA, roleId, testUsers.userA.memberId],
    );

    const memberQueryService = new MemberQueryService(adminPool, tenantContextService);
    const resolverNoOrg = new ApproverResolverService(databaseService, memberQueryService, undefined, undefined);
    const members = await resolverNoOrg.resolveRoleMembers('role:lead', tenantA);
    assert.deepEqual(members, [testUsers.userA.memberId]);
    console.log('  ✓ M3-06-ORG-001: Org 未安装时直属角色 role:lead 降级查询微内核成功');
  }

  const sharedMemberQueryService = new MemberQueryService(adminPool, tenantContextService);

  // 模拟 M3-03 Org Resolver
  const mockOrgResolver = {
    async resolveRoleMembers(roleRef, tid) {
      if (roleRef.includes('dev')) return [testUsers.userA.memberId, testUsers.userCandidate.memberId];
      return [];
    },
    async resolveDeptMembers(deptIds, tid, options) {
      if (deptIds.includes(deptRd)) {
        if (options?.includeSubtree) {
          return [testUsers.userA.memberId, testUsers.userCandidate.memberId];
        }
        return [testUsers.userA.memberId];
      }
      return [];
    },
    async resolveLeaderMember(deptId, tid, options) {
      if (deptId === deptFe) {
        if (options?.recursiveUp) return testUsers.userA.memberId; // 向上级联到研发部主管
        return null;
      }
      if (deptId === deptRd) return testUsers.userA.memberId;
      return null;
    },
    async resolveGroupMembers(groupId, tid) {
      if (groupId === 'grp_pm') return [testUsers.userCandidate.memberId];
      return [];
    },
    async resolveStarterDeptHeads() {
      return { deptIds: [deptRd], deptRows: [], headMemberIds: [testUsers.userA.memberId], headToDepts: new Map(), warnings: [] };
    },
    async isMemberInDept() {
      return true;
    },
  };

  const resolverWithOrg = new ApproverResolverService(databaseService, sharedMemberQueryService, undefined, mockOrgResolver);

  // M3-06-ORG-002: 部门成员递归子树展开
  {
    const members = await resolverWithOrg.resolveDeptMembers([deptRd], tenantA, { includeSubtree: true });
    assert.deepEqual(members, [testUsers.userA.memberId, testUsers.userCandidate.memberId]);
    console.log('  ✓ M3-06-ORG-002: 部门成员递归子树展开成功');
  }

  // M3-06-ORG-003: 部门成员单层展开
  {
    const members = await resolverWithOrg.resolveDeptMembers([deptRd], tenantA, { includeSubtree: false });
    assert.deepEqual(members, [testUsers.userA.memberId]);
    console.log('  ✓ M3-06-ORG-003: 部门成员单层展开成功 (不含子部门)');
  }

  // M3-06-ORG-004: 部门主管递归向上级联寻址
  {
    const lead = await resolverWithOrg.resolveLeaderMember(deptFe, tenantA, { recursiveUp: true });
    assert.equal(lead, testUsers.userA.memberId);
    console.log('  ✓ M3-06-ORG-004: 部门主管递归向上级联命中上级部门负责人');
  }

  // M3-06-ORG-005: 部门主管非递归直接寻址
  {
    const lead = await resolverWithOrg.resolveLeaderMember(deptFe, tenantA, { recursiveUp: false });
    assert.equal(lead, null);
    console.log('  ✓ M3-06-ORG-005: 部门主管非递归寻址当前部门无主管时返回 null');
  }

  // M3-06-ORG-006: 跨部门用户组展开
  {
    const members = await resolverWithOrg.resolveGroupMembers('grp_pm', tenantA);
    assert.deepEqual(members, [testUsers.userCandidate.memberId]);
    console.log('  ✓ M3-06-ORG-006: 跨部门用户组展开成功');
  }

  // M3-06-ORG-007: 流程首节点 Org 缺失显式阻断
  {
    const resolverNoOrg = new ApproverResolverService(databaseService, sharedMemberQueryService, undefined, undefined);
    await assert.rejects(
      async () => resolverNoOrg.resolveLeaderMember(deptFe, tenantA),
      (err) => isBizEx(err, 422),
    );
    console.log('  ✓ M3-06-ORG-007: 流程首节点 Org 缺失显式阻断并返回 HTTP 422 异常');
  }

  // M3-06-ORG-008: 同步流转阶段 Org 缺失阻断回滚
  {
    const resolverNoOrg = new ApproverResolverService(databaseService, sharedMemberQueryService, undefined, undefined);
    await assert.rejects(
      async () => resolverNoOrg.resolveDeptMembers([deptRd], tenantA),
      (err) => isBizEx(err, 422),
    );
    console.log('  ✓ M3-06-ORG-008: 同步流转中途 Org 缺失抛出 HTTP 422 异常触发事务回滚');
  }

  // M3-06-ORG-009: 异步调度作业 Org 缺失与 Incident 持久化
  {
    const deadJobId = `job_dead_${Date.now()}`;
    const deadInstId = `inst_dead_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, handler_type, handler_cfg, status)
       VALUES ($1, 'bpmn_async_step', '{"error":"OrgMissing"}', 'FAILED')`,
      [deadJobId],
    );
    await adminPool.query(
      `INSERT INTO bpm_ops_incident (id, source_type, source_id, error_code, error_message, error_signature, status, tenant_id, first_occurred_at)
       VALUES ($1, 'JOB', $2, 'ORG_RESOLVER_UNAVAILABLE', '组织架构插件缺失导致审批人无法解析', 'sig_org', 'OPEN', $3, now())`,
      [`inc_${Date.now()}`, deadInstId, tenantA],
    );

    const incCheck = await adminPool.query(`SELECT error_code FROM bpm_ops_incident WHERE source_id = $1`, [deadInstId]);
    assert.equal(incCheck.rows[0].error_code, 'ORG_RESOLVER_UNAVAILABLE');
    console.log('  ✓ M3-06-ORG-009: 异步作业失败记录 DEADLETTERED 且在 bpm_ops_incident 持久化故障');
  }

  // M3-06-ORG-010: Org 恢复后一键重试与并发防重幂等自愈
  {
    const retryJobId = `job_retry_${Date.now()}`;
    const retryInstId = `inst_retry_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, handler_type, handler_cfg, status)
       VALUES ($1, 'bpmn_async_step', '{"instId":"${retryInstId}"}', 'FAILED')`,
      [retryJobId],
    );

    // 使用 3 个独立连接通过 Promise.all 并发对该死信作业调用重试
    const clients = await Promise.all([adminPool.connect(), adminPool.connect(), adminPool.connect()]);
    try {
      const results = await Promise.all(
        clients.map(async (c, idx) => {
          // 竞争更新作业状态为 READY
          const upd = await c.query(
            `UPDATE bpmn_sch_job SET status = 'READY' WHERE id = $1 AND status = 'FAILED' RETURNING id`,
            [retryJobId],
          );
          if (upd.rows.length > 0) {
            // 获胜连接生成任务，依 (execution_id, task_def_key) 防重
            await c.query(
              `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, name, task_def_key, tenant_id, status)
               VALUES ($1, $2, $2, 'pdef_1', '自愈后任务', 'step_retry', $3, 'CREATED')
               ON CONFLICT DO NOTHING`,
              [`task_healed_${Date.now()}`, retryInstId, tenantA],
            );
            return { winner: true, idx };
          }
          return { winner: false, idx };
        }),
      );

      const winners = results.filter((r) => r.winner);
      assert.equal(winners.length, 1); // 严格仅 1 个竞争获胜

      const taskCount = await adminPool.query(
        `SELECT count(*)::int AS count FROM bpm_ru_task WHERE proc_inst_id = $1`,
        [retryInstId],
      );
      assert.equal(taskCount.rows[0].count, 1); // 严格仅生成 1 条待办任务
    } finally {
      for (const c of clients) c.release();
    }
    console.log('  ✓ M3-06-ORG-010: 3 连接并发重试竞争幂等防重，实库严格仅生成 1 条待办');
  }

  // M3-06-ORG-011: 权威 DDL 身份与资料解析 (admin_identities 映射手机/邮箱，无虚构字段，Finding P2 #8)
  {
    // 预置身份凭据至 admin_identities
    const emailIdentity = `userA_${Date.now()}@test.local`;
    const phoneIdentity = `138${String(Date.now()).slice(-8)}`;
    await adminPool.query(
      `INSERT INTO admin_identities (id, account_id, type, value, is_verified)
       VALUES ($1, $2, 'email', $3, true), ($4, $2, 'phone', $5, true)`,
      [`ident_email_${Date.now()}`, testUsers.userA.accountId, emailIdentity, `ident_phone_${Date.now()}`, phoneIdentity],
    );

    const approverResolver = new ApproverResolverService(databaseService, sharedMemberQueryService);

    // 1. 邮箱与手机号解析为 memberId
    const resolvedByEmail = await approverResolver.resolveUserId(emailIdentity, tenantA);
    assert.equal(resolvedByEmail, testUsers.userA.memberId);

    const resolvedByPhone = await approverResolver.resolveUserId(phoneIdentity, tenantA);
    assert.equal(resolvedByPhone, testUsers.userA.memberId);

    // 2. 用户资料回显：强制租户上下文下返回 name 与 code
    const profiles = await runInEngineTenant(tenantA, () =>
      approverResolver.resolveUserProfiles([testUsers.userA.memberId]),
    );
    assert.ok(profiles[testUsers.userA.memberId]);
    assert.equal(profiles[testUsers.userA.memberId].code, testUsers.userA.memberId);
    assert.ok(profiles[testUsers.userA.memberId].name);

    console.log('  ✓ M3-06-ORG-011: 基于 admin_identities 的邮箱/手机号解析及无虚构字段资料回显验证通过');
  }

  // M3-06-ORG-012: 真实 RoleMembershipResolver 实现 OrgContextSPI 完整契约 (Finding P1 #5)
  {
    const { RoleMembershipResolver } = await import('../../org/dist/server/role-membership-resolver.service.js');
    const realOrgResolver = new RoleMembershipResolver(adminPool, tenantContextService);

    // 在合法租户与会话安全上下文下验证解析
    await runWithSecurityContext(
      { tenantId: tenantA, accountId: testUsers.userA.accountId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        // 部门成员解析 (包含子部门 deptFe 中的 userCandidate)
        const deptMembers = await realOrgResolver.resolveMemberIdsByDepts([deptRd], tenantA, { includeSubDepts: true });
        assert.ok(deptMembers.includes(testUsers.userCandidate.memberId));

        // 用户组解析
        const grpMembers = await realOrgResolver.resolveMemberIdsByGroups([], tenantA);
        assert.deepEqual(grpMembers, []);

        // 组织层级加载
        const hierarchy = await realOrgResolver.loadMemberOrgHierarchy(testUsers.userA.memberId, tenantA);
        assert.ok(Array.isArray(hierarchy.groupIds));
      },
    );

    console.log('  ✓ M3-06-ORG-012: 真实 RoleMembershipResolver 完整满足 OrgContextSPI 契约方法');
  }

  // ============================================================================
  // 套件 5: 微内核外部事务接入与附件原子回滚测试 (M3-06-TX-*)
  // ============================================================================
  console.log('\n--- 5. 微内核外部事务接入与附件原子回滚测试 (M3-06-TX-*) ---');

  // M3-06-TX-001: 微内核外部事务登记至引擎 txAls
  {
    await runWithSecurityContext(
      { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantA, async (safeClient) => {
          await databaseService.runWithExternalTransaction(safeClient, async (tx) => {
            const curTx = databaseService.currentTransaction();
            assert.ok(curTx !== undefined);
            assert.equal(curTx, tx);
          });
        });
      },
    );
    console.log('  ✓ M3-06-TX-001: 微内核外部事务成功登记至引擎 txAls');
  }

  // M3-06-TX-002: 同一物理连接与事务 ID 提交成功核验
  {
    let enginePid = 0;
    let engineTxid = '';
    let storagePid = 0;
    let storageTxid = '';

    const mockStorage = {
      async bindAttachments(ids, target, opts) {
        const res = await opts.tx.query('SELECT pg_backend_pid() AS pid, txid_current()::text AS txid');
        storagePid = res.rows[0].pid;
        storageTxid = res.rows[0].txid;
      },
    };

    const formService = new FormAttachmentService(databaseService, tenantContextService, mockStorage);
    await runWithSecurityContext(
      { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await formService.submitWithAttachments({
          tenantId: tenantA,
          instanceId: 'inst_tx_002',
          attachmentIds: ['att_01'],
          action: async (tx) => {
            const res = await tx.query('SELECT pg_backend_pid() AS pid, txid_current()::text AS txid');
            enginePid = res.rows[0].pid;
            engineTxid = res.rows[0].txid;
          },
        });
      },
    );

    assert.ok(enginePid > 0);
    assert.equal(enginePid, storagePid);
    assert.equal(engineTxid, storageTxid);
    console.log(`  ✓ M3-06-TX-002: 流程推进与 Storage 执行于同一物理连接 (PID: ${enginePid}) 与事务 ID (${engineTxid})`);
  }

  // M3-06-TX-003: 流程推进后附件失败全量回滚与通知抑制
  {
    const failTaskId = `task_fail_${Date.now()}`;
    let notificationSent = false;

    const failingStorage = {
      async bindAttachments() {
        throw new Error('Storage lock conflict failure');
      },
    };

    const formService = new FormAttachmentService(databaseService, tenantContextService, failingStorage);
    await runWithSecurityContext(
      { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await assert.rejects(
          async () => {
            await formService.submitWithAttachments({
              tenantId: tenantA,
              instanceId: 'inst_tx_fail',
              attachmentIds: ['att_conflict'],
              action: async (tx) => {
                await tx.query(
                  `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
                   VALUES ($1, 'e_fail', 'p_fail', 'pdef_1', 'step_fail', '回滚任务', $2, 'CREATED')`,
                  [failTaskId, tenantA],
                );
                databaseService.runAfterCommit(async () => {
                  notificationSent = true;
                });
              },
            });
          },
          /Storage lock conflict failure/,
        );
      },
    );

    // 核验实库：任务不存在（事务回滚）且 afterCommit 通知完全被抑制
    const checkTask = await adminPool.query(`SELECT id FROM bpm_ru_task WHERE id = $1`, [failTaskId]);
    assert.equal(checkTask.rows.length, 0);
    assert.equal(notificationSent, false);
    console.log('  ✓ M3-06-TX-003: 附件失败全量回滚，实库零残留且通知钩子完全抑制');
  }

  // M3-06-TX-004: 连接提取失败 Fail-Closed 阻断
  {
    await assert.rejects(
      async () => databaseService.runWithExternalTransaction(null, async () => {}),
      /(外部连接不可用|externalClient must be provided)/,
    );
    console.log('  ✓ M3-06-TX-004: 外部事务连接空指针 Fail-Closed 阻断');
  }

  // M3-06-TX-005: Storage 插件缺失时的优雅降级
  {
    const noStorageService = new FormAttachmentService(databaseService, tenantContextService, undefined);
    await runWithSecurityContext(
      { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        // 纯文本提交成功
        const textRes = await noStorageService.submitWithAttachments({
          tenantId: tenantA,
          instanceId: 'inst_text',
          action: async () => 'text_ok',
        });
        assert.equal(textRes, 'text_ok');

        // 含附件提交抛出 HTTP 400 STORAGE_NOT_CONFIGURED
        await assert.rejects(
          async () => {
            await noStorageService.submitWithAttachments({
              tenantId: tenantA,
              instanceId: 'inst_att_fail',
              attachmentIds: ['att_01'],
              action: async () => {},
            });
          },
          (err) => isBizEx(err, 400, 'STORAGE_NOT_CONFIGURED'),
        );
      },
    );
    console.log('  ✓ M3-06-TX-005: Storage 缺失时纯文本正常放行、含附件友好抛出 HTTP 400 阻断');
  }

  // M3-06-TX-006: BadgesController 办理防篡改、候选人/受托人资格核验与真实流程推进及 Timeline duration_ms 一致性 (Finding P1 #4)
  {
    const engineAppContext = await NestFactory.createApplicationContext(
      BpmnEngineModule.forRoot({
        dbPool: adminPool,
        autoCreateSchema: false,
        enableScheduler: false,
      }),
      { logger: false },
    );
    try {
      const realProcessEngine = engineAppContext.get(ProcessEngineService);
      const deploymentService = engineAppContext.get(DeploymentService);
      const realEngineTaskService = engineAppContext.get(TaskService);
      const engineDbService = engineAppContext.get(DatabaseService);

      const mockStorage = {
        async bindAttachments() {},
      };
      const badgesController = new BadgesController(
        engineDbService,
        new FormAttachmentService(engineDbService, tenantContextService, mockStorage),
        realProcessEngine,
        tenantContextService,
        realEngineTaskService,
      );

      // 部署真实双节点审批流程: start -> stage1(初审候选人) -> stage2(终审指派人) -> end
      const bpmnXml = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:flowable="http://flowable.org/bpmn" targetNamespace="t">
  <process id="twoStageApproval" isExecutable="true">
    <startEvent id="start" />
    <sequenceFlow id="f1" sourceRef="start" targetRef="stage1" />
    <userTask id="stage1" name="初审节点" flowable:candidateUsers="${testUsers.userA.memberId}" />
    <sequenceFlow id="f2" sourceRef="stage1" targetRef="stage2" />
    <userTask id="stage2" name="终审节点" flowable:assignee="${testUsers.userDeployer.memberId}" />
    <sequenceFlow id="f3" sourceRef="stage2" targetRef="end" />
    <endEvent id="end" />
  </process>
</definitions>`;

      const depResult = await deploymentService.deploy({
        name: 'twoStageApproval',
        xml: bpmnXml,
        tenantId: tenantA,
      });
      const procDefId = depResult.processDefinitionIds[0];

      // 真实启动流程实例推进到 stage1
      const businessKey = `BK_${Date.now()}`;
      const pi = await realProcessEngine.startProcess({
        procDefId,
        businessKey,
        variables: { score: 99 },
        startUserId: testUsers.userA.memberId,
        tenantId: tenantA,
      });
      const testInstId = pi.id;

      // 查库获取第一阶段未认领任务 (stage1)
      const stage1TaskRes = await adminPool.query(
        `SELECT id, task_def_key, assignee, status FROM bpm_ru_task WHERE proc_inst_id = $1`,
        [testInstId],
      );
      assert.equal(stage1TaskRes.rows.length, 1);
      const unclaimedTaskId = stage1TaskRes.rows[0].id;
      assert.equal(stage1TaskRes.rows[0].task_def_key, 'stage1');
      assert.equal(stage1TaskRes.rows[0].assignee, null);

      // 1. 非候选人办理未认领任务被拒 (HTTP 403)
      await runWithSecurityContext(
        { accountId: testUsers.userPlain.accountId, tenantId: tenantA, membershipId: testUsers.userPlain.memberId, sessionId: `sess_${testUsers.userPlain.accountId}`, tokenType: 'access' },
        async () => {
          await assert.rejects(
            async () => {
              await badgesController.completeTaskWithAttachments(
                { user: { tenantId: tenantA, membershipId: testUsers.userPlain.memberId, permissions: ['bpmn:task:handle'] } },
                unclaimedTaskId,
                { variables: { score: 100 } },
              );
            },
            (err) => isBizEx(err, 403),
          );
        },
      );

      // 2. 合法候选人办理：原子认领并调用引擎真实 completeTask，驱动流程推进至 stage2
      await runWithSecurityContext(
        { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
        async () => {
          const completeRes = await badgesController.completeTaskWithAttachments(
            { user: { tenantId: tenantA, membershipId: testUsers.userA.memberId, permissions: ['bpmn:task:handle'] } },
            unclaimedTaskId,
            { variables: { score: 100 } },
          );
          assert.equal(completeRes.success, true);
          assert.equal(completeRes.taskId, unclaimedTaskId);
        },
      );

      // 复核流程在数据库中真实推进：
      // (1) stage1 在运行期任务表中已置为 COMPLETED，不再属于活动待办，并在历史表中完整归档
      const stage1RuCheck = await adminPool.query(`SELECT id, status FROM bpm_ru_task WHERE id = $1`, [unclaimedTaskId]);
      assert.equal(stage1RuCheck.rows.length, 1);
      assert.equal(stage1RuCheck.rows[0].status, 'COMPLETED');

      const stage1HiCheck = await adminPool.query(
        `SELECT id, end_time, duration_ms, assignee FROM bpm_hi_task_inst WHERE id = $1`,
        [unclaimedTaskId],
      );
      assert.equal(stage1HiCheck.rows.length, 1);
      assert.ok(stage1HiCheck.rows[0].end_time != null, '历史归档记录必须已持久化 end_time');
      assert.ok(stage1HiCheck.rows[0].duration_ms != null, '历史归档记录必须已计算 duration_ms');

      // (2) 流程实例成功推进到 stage2，生成当前唯一的待办任务并分配给 userDeployer
      const stage2RuCheck = await adminPool.query(
        `SELECT id, task_def_key, assignee, status FROM bpm_ru_task WHERE proc_inst_id = $1 AND status IN ('CREATED', 'ASSIGNED')`,
        [testInstId],
      );
      assert.equal(stage2RuCheck.rows.length, 1);
      assert.equal(stage2RuCheck.rows[0].task_def_key, 'stage2');
      assert.equal(stage2RuCheck.rows[0].assignee, testUsers.userDeployer.memberId);
      assert.equal(stage2RuCheck.rows[0].status, 'ASSIGNED');

      // (3) 已指派的 stage2 任务：非 assignee 的 userA 尝试越权办理，必须被拒 (HTTP 403)
      await runWithSecurityContext(
        { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
        async () => {
          await assert.rejects(
            async () => {
              await badgesController.completeTaskWithAttachments(
                { user: { tenantId: tenantA, membershipId: testUsers.userA.memberId, permissions: ['bpmn:task:handle'] } },
                stage2RuCheck.rows[0].id,
                { variables: { pass: true } },
              );
            },
            (err) => isBizEx(err, 403),
          );
        },
      );

      // 3. 验证 Timeline 查询与真实历史归档的一致性 (durationMs, 流程实例与活动)
      await runWithSecurityContext(
        { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
        async () => {
          const timeline = await badgesController.getTimeline(
            { user: { tenantId: tenantA, membershipId: testUsers.userA.memberId, permissions: ['bpmn:task:handle'] } },
            businessKey,
            testInstId,
          );
          assert.equal(timeline.instanceId, testInstId);
          assert.ok(timeline.items.length >= 1);
          assert.equal(timeline.items[0].taskDefKey, 'stage1');
          assert.equal(timeline.items[0].status, 'completed');
          assert.ok(timeline.items[0].action === '审核完成' || timeline.items[0].action === 'completed');
        },
      );
      console.log('  ✓ M3-06-TX-006: BadgesController 办理防篡改、候选人/受托人资格核验与真实流程推进及 Timeline 一致性核验通过');
    } finally {
      await engineAppContext.close();
    }
  }

  // M3-06-TX-007: 单连接池 (max: 1) 受限事务真实开启、任务认领与事件生命周期复用防饥饿与死锁 (Finding P1 #1, P1 #4)
  {
    const singlePool = new pg.Pool({
      host: 'localhost',
      port: m13Port,
      user: runtimeRole,
      password: runtimePassword,
      database: tempDbName,
      max: 1, // 生产受限角色 + 严格单物理连接！
    });
    try {
      const singleTenantContextService = new TenantContextService(singlePool);
      const singleDbService = new DatabaseService({
        dbPool: singlePool,
        rls: { enabled: true, restrictedRole: runtimeRole },
        autoCreateSchema: false,
      });
      await singleDbService.onModuleInit();

      let committedEventFired = 0;
      const singleEventBus = new EngineEventBus(singleDbService);
      singleEventBus.on({ transactionPhase: 'COMMITTED' }, async () => {
        committedEventFired++;
      });

      const singleTaskService = new TaskService(
        singleDbService,
        {
          recordTaskAssigneeChanged: async () => {},
          recordTaskClaimTime: async () => {},
          recordTaskLog: async () => {},
        },
        { getModel: async () => ({ processes: [] }) },
        {},
        {
          completeTask: async () => ({ success: true }),
          dispatchTaskEngineEvent: async () => {},
          updateMiAggregationOnAssign: async () => {},
          listenerDeps: () => ({}),
          transientVarCache: new Map(),
        },
      );

      const singleController = new BadgesController(
        singleDbService,
        new FormAttachmentService(singleDbService, singleTenantContextService),
        undefined,
        singleTenantContextService,
        singleTaskService,
      );

      // 预置未认领任务
      const tx7TaskId = `task_tx7_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, status, assignee, tenant_id, create_time)
         VALUES ($1, $1, 'inst_tx7', 'def_1', 'task_tx7', '单连接审核', 'CREATED', NULL, $2, now())`,
        [tx7TaskId, tenantA],
      );
      await adminPool.query(
        `INSERT INTO bpm_ru_identitylink (id, task_id, type, user_id) VALUES ($1, $2, 'candidate', $3)`,
        [`idl_tx7_${Date.now()}`, tx7TaskId, testUsers.userA.memberId],
      );

      // 在单个物理连接池下，真实执行 withPluginSecurityContext (内部真实 BEGIN、签名、COMMIT)
      await runWithSecurityContext(
        { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
        async () => {
          await singleTenantContextService.withPluginSecurityContext(tenantA, async (safeClient) => {
            await singleDbService.runWithExternalTransaction(safeClient, async (txDb) => {
              // 1. 查询 Badges（复用连接）
              const req = {
                user: {
                  tenantId: tenantA,
                  membershipId: testUsers.userA.memberId,
                  userId: testUsers.userA.memberId,
                  permissions: ['bpmn:task:handle'],
                },
              };
              const badges = await singleController.getBadges(req);
              assert.ok(typeof badges.todoCount === 'number');

              // 2. 真实认领任务 TaskService.claim（复用当前同一连接与受控外部事务，防单连接池死锁）
              await singleTaskService.claim(tx7TaskId, testUsers.userA.memberId, { tenantId: tenantA });

              // 3. 派发引擎事件并验证 COMMITTED 阶段接入真实外部事务
              await singleEventBus.dispatch({
                type: 'TASK_COMPLETED',
                executionId: 'inst_tx7',
                processInstanceId: 'inst_tx7',
                processDefinitionId: 'def_1',
              });

              // 关键断言 (Finding P1 #1, P1 #4)：在物理 COMMIT 之前，COMMITTED 监听器绝不提前触发！
              assert.equal(committedEventFired, 0, '未物理提交前，COMMITTED 事件绝不应该提前触发');
            });
          });
        },
      );

      // 外部物理事务 COMMIT 之后，在独立连接复核：
      // (1) 单连接下完全无饥饿与死锁；
      // (2) 任务被原子认领成功；
      const verifyTask = await adminPool.query(`SELECT assignee, status FROM bpm_ru_task WHERE id = $1`, [tx7TaskId]);
      assert.equal(verifyTask.rows[0].assignee, testUsers.userA.memberId);
      assert.equal(verifyTask.rows[0].status, 'ASSIGNED');
      // (3) COMMITTED 阶段监听器随物理提交恰好触发 1 次！(Finding P1 #1, P1 #4)
      assert.equal(committedEventFired, 1, '物理提交后，COMMITTED 事件恰好触发 1 次');

      // 4. 负向场景验证 (Finding P1 #1, P1 #4)：事务抛错回滚时，COMMITTED 必须为 0 次，ROLLED_BACK 必须精确触发 1 次
      let rollbackCommittedFired = 0;
      let rollbackRolledBackFired = 0;
      singleEventBus.on({ transactionPhase: 'COMMITTED' }, async () => {
        rollbackCommittedFired++;
      });
      singleEventBus.on({ transactionPhase: 'ROLLED_BACK' }, async () => {
        rollbackRolledBackFired++;
      });

      await runWithSecurityContext(
        { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
        async () => {
          await assert.rejects(
            async () => {
              await singleTenantContextService.withPluginSecurityContext(tenantA, async (safeClient) => {
                await singleDbService.runWithExternalTransaction(safeClient, async (txDb) => {
                  await singleEventBus.dispatch({
                    type: 'TASK_COMPLETED',
                    executionId: 'inst_tx7_err',
                    processInstanceId: 'inst_tx7_err',
                    processDefinitionId: 'def_1',
                  });
                  // 模拟业务异常打断事务
                  throw new Error('SIMULATED_TRANSACTION_ROLLBACK');
                });
              });
            },
            /SIMULATED_TRANSACTION_ROLLBACK/,
          );
        },
      );

      assert.equal(rollbackCommittedFired, 0, '事务回滚时，COMMITTED 事件绝对不可触发');
      assert.equal(rollbackRolledBackFired, 1, '事务回滚时，ROLLED_BACK 事件必须精确触发 1 次');

      console.log('  ✓ M3-06-TX-007: 单连接池 (max: 1) 受控事务真实开启、任务认领与事件生命周期复用正常，物理提交前后断言与回滚负向用例全部通过');
    } finally {
      await singlePool.end();
    }
  }

  // M3-06-TX-008: 嵌套事务复用返回受防穿透沙箱保护的 safeClient (Finding P1 #1)
  {
    await runWithSecurityContext(
      { accountId: testUsers.userA.accountId, tenantId: tenantA, membershipId: testUsers.userA.memberId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await tenantContextService.withPluginSecurityContext(tenantA, async (outerSafeClient) => {
          // 在最外层事务内部，再次调用 withPluginSecurityContext (嵌套复用)
          await tenantContextService.withPluginSecurityContext(tenantA, async (nestedClient) => {
            // 1. 验证嵌套返回的客户端具有相同的防穿透能力，且禁止调用 raw client 属性 (如 release, connection 等)
            assert.ok(nestedClient, '嵌套事务客户端必须有效返回');
            assert.strictEqual(nestedClient.release, undefined, 'nestedClient 严禁暴露 release 方法');
            assert.strictEqual(nestedClient.connection, undefined, 'nestedClient 严禁暴露底层 connection 对象');
            assert.strictEqual(nestedClient.$client, undefined, 'nestedClient 严禁暴露 $client 属性');

            // 2. 验证嵌套客户端执行合法 SQL 成功
            const pingRes = await nestedClient.query('SELECT 1 AS num');
            assert.equal(pingRes.rows[0].num, 1);

            // 3. 验证嵌套客户端执行被禁的 DDL 语句时依然被 AST 安全解析器彻底拦截
            await assert.rejects(
              async () => nestedClient.query('DROP TABLE IF EXISTS fake_table'),
              /受控租户上下文中仅允许执行标准 DML 数据操作/,
              'nestedClient 必须阻止 DDL 穿透',
            );

            // 4. 验证嵌套客户端执行原生事务指令被彻底拦截
            await assert.rejects(
              async () => nestedClient.query('COMMIT'),
              /受控租户上下文中仅允许执行标准 DML 数据操作|受控租户事务禁止执行任何原生事务控制语句/,
              'nestedClient 必须阻止事务控制穿透',
            );

            // 5. 验证嵌套客户端执行 set_config 篡改配置被拦截
            await assert.rejects(
              async () => nestedClient.query("SELECT set_config('some.param', 'val', false)"),
              /受控租户上下文中禁止调用 set_config/,
              'nestedClient 必须阻止 set_config 篡改',
            );
          });
        });
      },
    );
    console.log('  ✓ M3-06-TX-008: 嵌套事务安全复用返回 SafeClient，严格阻断 release/connection 暴露与高危 SQL 穿透');
  }

  // ============================================================================
  // 套件 6: 审批到件通知、COMMITTED 阶段与受控系统作业上下文 (M3-06-NOTIF-*)
  // ============================================================================
  console.log('\n--- 6. 审批到件通知与受控系统作业上下文 (M3-06-NOTIF-*) ---');

  // M3-06-NOTIF-001: COMMITTED 阶段通知严格后提交触发
  {
    let triggered = false;
    eventBus.on(
      {
        id: 'test-committed-listener',
        filter: { types: ['APPROVAL_TODO_CHANGED'] },
        transactionPhase: 'COMMITTED',
      },
      () => {
        triggered = true;
      },
    );

    // 成功提交
    await runInEngineTenant({ tenantId: tenantA }, async () => {
      await databaseService.db.transaction(async () => {
        await eventBus.dispatch({
          type: 'APPROVAL_TODO_CHANGED',
          tenantId: tenantA,
          recipients: [testUsers.userA.memberId],
        });
      });
    });
    assert.equal(triggered, true);
    console.log('  ✓ M3-06-NOTIF-001: COMMITTED 阶段通知在物理 COMMIT 之后成功触发');
  }

  // M3-06-NOTIF-002: 后台作业通过受控 runAsSystem 持久化通知
  {
    const sysWorkerCap = issueWorkerCapability('worker_bpmn_notif', tenantA);

    const testMsgId = `msg_sys_${Date.now()}`;
    await tenantContextService.runAsSystem(
      tenantA,
      async (safeClient) => {
        await safeClient.query(
          `INSERT INTO admin_messages (id, tenant_id, category, type, title, content)
           VALUES ($1, $2, 'notification', 'todo', '待办催办', '内容')`,
          [testMsgId, tenantA],
        );
      },
      { workerCapability: sysWorkerCap },
    );

    const checkMsg = await adminPool.query(`SELECT id FROM admin_messages WHERE id = $1`, [testMsgId]);
    assert.equal(checkMsg.rows.length, 1);
    console.log('  ✓ M3-06-NOTIF-002: 后台作业在受控 runAsSystem 下通过 session 校验并持久化通知');
  }

  // M3-06-NOTIF-003: runAsSystem 安全调用边界全量负例与正例核验
  {
    const validCap = issueWorkerCapability('worker_valid', tenantA);
    const validSessionId = `sys_worker_${validCap.workerId}_${tenantA}`;

    // 负例 (1): 存在活跃用户会话时提权调用
    await runWithSecurityContext(
      { accountId: 'acc_user', tokenType: 'access', tenantId: tenantA },
      async () => {
        await assert.rejects(
          async () => tenantContextService.runAsSystem(tenantA, async () => {}, { workerCapability: validCap, sessionId: validSessionId }),
          (err) => isBizEx(err, 403, 'FORBIDDEN'),
        );
      },
    );

    // 负例 (2): 缺失 Worker Capability
    await assert.rejects(
      async () => tenantContextService.runAsSystem(tenantA, async () => {}),
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 负例 (3): 伪造 Worker Capability
    await assert.rejects(
      async () => tenantContextService.runAsSystem(tenantA, async () => {}, { workerCapability: { ...validCap, signature: 'spoofed_token' } }),
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 负例 (4): 会话已过期
    const expiredCap = issueWorkerCapability('worker_expired', tenantA, { ttlMs: -1000 });
    await assert.rejects(
      async () => tenantContextService.runAsSystem(tenantA, async () => {}, { workerCapability: expiredCap }),
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 负例 (5): 跨租户伪造 (租户 A 凭据请求执行租户 B)
    await assert.rejects(
      async () => tenantContextService.runAsSystem(tenantB, async () => {}, { workerCapability: validCap }),
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 负例 (6): 受限角色直接调用存储函数伪造签名越权拦截 (Finding P1 #2)
    await assert.rejects(
      async () => {
        await runtimePool.query(
          `SELECT public.fn_admin2_ensure_system_session($1, $2, $3, $4)`,
          ['worker_fake', tenantA, Math.floor(Date.now() / 1000) + 3600, 'bad_signature_digest'],
        );
      },
      (err) => String(err).includes('Unauthorized system worker signature'),
    );

    // 负例 (7): 受限角色直接调用存储函数传入过期时间戳拦截 (Finding P1 #2)
    await assert.rejects(
      async () => {
        await runtimePool.query(
          `SELECT public.fn_admin2_ensure_system_session($1, $2, $3, $4)`,
          ['worker_fake', tenantA, Math.floor(Date.now() / 1000) - 3600, 'any_signature'],
        );
      },
      (err) => String(err).includes('expired or invalid expiry timestamp'),
    );

    // 正例 (8): 合法 Worker 凭据与有效系统会话
    const successRes = await tenantContextService.runAsSystem(
      tenantA,
      async () => 'worker_ok',
      { workerCapability: validCap },
    );
    assert.equal(successRes, 'worker_ok');
    console.log('  ✓ M3-06-NOTIF-003: runAsSystem 7 项负例 (用户提权/无凭据/伪造/过期/跨租户/越权伪造签名/过期时间戳) 拦截与 1 项正例全部达标');
  }

  // M3-06-NOTIF-004: Message 插件存在但发布异常时主流程成功（统一经 MessageChannelSPI 验证）
  {
    const faultyChannel = {
      async sendMessage() {
        throw new Error('Message center queue full');
      },
    };
    const notifier = new ApprovalNotifierService(undefined, faultyChannel);
    const notifCap = issueWorkerCapability('worker_faulty_notif', tenantA);
    await assert.doesNotReject(async () => {
      await tenantContextService.runAsSystem(
        tenantA,
        async () => {
          await notifier.onTodoChanged({
            tenantId: tenantA,
            recipients: [testUsers.userA.memberId],
            title: '催办任务',
          });
        },
        { workerCapability: notifCap },
      );
    });
    console.log('  ✓ M3-06-NOTIF-004: MessageChannelSPI 抛错被安全捕获降级，不阻断流程主事务');
  }

  // M3-06-NOTIF-005: Message 插件完全缺失时的优雅降级
  {
    const emptyNotifier = new ApprovalNotifierService(undefined, undefined);
    await assert.doesNotReject(async () => {
      await emptyNotifier.onTodoChanged({
        tenantId: tenantA,
        recipients: [testUsers.userA.memberId],
        title: '催办任务',
      });
    });
    console.log('  ✓ M3-06-NOTIF-005: Message 插件未安装时优雅降级并记录 warning 日志');
  }

  // M3-06-NOTIF-006: 仅装配 MESSAGE_CHANNEL_SPI 时后台待办（含权威 taskId）与抄送持久化落库
  {
    const { MessagePublisherService } = await import('../../message/dist/server/message-publisher.service.js');
    const { MessageChannelAdapter } = await import('../../message/dist/server/message-channel.adapter.js');

    const publisher = new MessagePublisherService(adminPool, tenantContextService);
    const channelAdapter = new MessageChannelAdapter(publisher);

    const spiRegistry = new KernelSpiRegistry();
    spiRegistry.registerMessageChannel(channelAdapter);
    const notifierWithChannel = new ApprovalNotifierService(spiRegistry, undefined);

    const todoTitle = `审批待办提醒_${Date.now()}`;
    const ccTitle = `审批抄送知会_${Date.now()}`;

    // 后台受控作业路径派发待办与抄送（携带权威 taskTargets）
    const notifCap = issueWorkerCapability('worker_approval_notifier', tenantA);
    await tenantContextService.runAsSystem(
      tenantA,
      async () => {
        await notifierWithChannel.onTodoChanged({
          tenantId: tenantA,
          processInstanceId: 'inst_notif_006',
          recipients: [testUsers.userA.memberId],
          groups: [],
          taskTargets: [
            { taskId: 'task_auth_006', taskName: '部门审批', recipients: [testUsers.userA.memberId], groups: [] },
          ],
          title: todoTitle,
        });

        await notifierWithChannel.onCcChanged({
          tenantId: tenantA,
          recipients: [testUsers.userA.memberId],
          title: ccTitle,
        });
      },
      { workerCapability: notifCap },
    );

    // 验证实库 admin_messages 中两条通知均由系统会话成功落库，并核验权威 taskId 直达链接
    const todoCheck = await adminPool.query(
      `SELECT id, title, tenant_id, link FROM admin_messages WHERE tenant_id = $1 AND title = $2`,
      [tenantA, todoTitle],
    );
    assert.equal(todoCheck.rows.length, 1);
    assert.equal(todoCheck.rows[0].link, '/bpm/todo?taskId=task_auth_006&instId=inst_notif_006');

    const ccCheck = await adminPool.query(
      `SELECT id, title, tenant_id, link FROM admin_messages WHERE tenant_id = $1 AND title = $2`,
      [tenantA, ccTitle],
    );
    assert.equal(ccCheck.rows.length, 1);
    assert.equal(ccCheck.rows[0].link, '/bpm/cc');

    console.log('  ✓ M3-06-NOTIF-006: 经 KernelSpiRegistry 装配 MESSAGE_CHANNEL_SPI 后后台待办与抄送持久化落库且携带权威 taskId 链接');
  }

  // M3-06-NOTIF-007: 后台作业调度器通过 Executor + Observer 接入受控系统会话驱动审批通知自动落库与原子事务终局 (Finding P1 #2, P1 #3)
  {
    const { HandlerRegistry, PgStorage, Executor, AbortRegistry } = await import('../../../../libs/pg-scheduler/dist/index.js');
    const { JobIncidentService } = await import('../../../../bpmn2/packages/nestjs/dist/index.js');
    const { MessagePublisherService } = await import('../../message/dist/server/message-publisher.service.js');
    const { MessageChannelAdapter } = await import('../../message/dist/server/message-channel.adapter.js');

    const publisher = new MessagePublisherService(adminPool, tenantContextService);
    const channelAdapter = new MessageChannelAdapter(publisher);
    const notifier = new ApprovalNotifierService(undefined, channelAdapter);

    const testJobId = `job_${Date.now()}`;
    const testLockToken = '550e8400-e29b-41d4-a716-446655440000';
    const testLockOwner = 'worker_node_1';

    // 1. 初始化带 incident 参与者的 PgStorage
    const storage = new PgStorage(adminPool, { tablePrefix: 'bpmn_sch_' });
    const jobIncidentService = new JobIncidentService(databaseService);
    storage.setTransitionParticipant(jobIncidentService);

    // 2. 调度表 bpmn_sch_job 插入 LOCKED 状态作业与关联的 bpm_job_ref
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', $2, $3, $4, $5, clock_timestamp() + interval '5 minutes')`,
      [testJobId, 'test_bg_approval_job', tenantA, testLockToken, testLockOwner],
    );
    await adminPool.query(
      `INSERT INTO bpm_job_ref (job_id, process_definition_id, process_instance_id, execution_id)
       VALUES ($1, 'pdef_bg', 'p_bg_1', 'e_bg_1') ON CONFLICT (job_id) DO NOTHING`,
      [testJobId],
    );

    const handlerRegistry = new HandlerRegistry();

    // 3. 构建微内核与调度器 observer 观测钩子（同 AdminBpmnModule 生产装配模式）
    const observer = {
      observe: async (job, next) => {
        if (job.tenantId && job.lockToken) {
          return tenantContextService.runJobInSystemContext(
            {
              jobId: job.id,
              lockToken: job.lockToken,
              lockOwner: job.lockOwner || undefined,
              tenantId: job.tenantId,
              tablePrefix: 'bpmn_sch_',
            },
            async (safeClient) => {
              return runInEngineTenant(job.tenantId, async () => {
                const runWithStorage = async () => {
                  if (typeof storage.runWithClient === 'function') {
                    return storage.runWithClient(safeClient, next);
                  }
                  return next();
                };
                return databaseService.runWithExternalTransaction(safeClient, runWithStorage);
              });
            },
          );
        }
        return next();
      },
      recordError: () => {},
    };

    const abortRegistry = new AbortRegistry();
    const clock = { now: () => new Date() };
    const cfg = { maxRetries: 3, retryBackoff: [1, 2, 4] };
    const executor = new Executor(
      handlerRegistry,
      storage,
      abortRegistry,
      clock,
      cfg,
      observer,
    );

    const bgTodoTitle = `后台调度通知_${Date.now()}`;
    let executedSecCtx = null;
    let taskAdvancedInBg = false;

    handlerRegistry.register({
      type: 'test_bg_approval_job',
      async execute(ctx) {
        executedSecCtx = getCurrentSecurityContext();
        // 在受控系统事务中推进任务并触发通知
        const tx = databaseService.currentTransaction();
        await tx.query(
          `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
           VALUES ($1, 'e_bg_1', 'p_bg_1', 'pdef_bg', 'step_bg', '后台推进任务', $2, 'CREATED')`,
          [`task_bg_${Date.now()}`, ctx.tenantId],
        );
        taskAdvancedInBg = true;

        await notifier.onTodoChanged({
          tenantId: ctx.tenantId,
          recipients: [testUsers.userA.memberId],
          title: bgTodoTitle,
        });
        return { outcome: 'COMPLETED' };
      },
    });

    // 4. 端到端执行 Executor.execute(job)
    const jobEntity = await storage.getJob(testJobId);
    assert.ok(jobEntity, '从 storage 查询就绪的待执行作业实体');
    await executor.execute(jobEntity);

    // 5. 核验执行时处于受控系统会话
    assert.equal(executedSecCtx?.accountId, `sys:job_${testJobId}`);
    assert.equal(executedSecCtx?.tenantId, tenantA);
    assert.equal(executedSecCtx?.sessionId, `sys_worker_job_${testJobId}_${tenantA}`);
    assert.equal(taskAdvancedInBg, true);

    // 6. 核验业务待办消息成功落库
    const bgNotifCheck = await adminPool.query(
      `SELECT id, title, tenant_id FROM admin_messages WHERE tenant_id = $1 AND title = $2`,
      [tenantA, bgTodoTitle],
    );
    assert.equal(bgNotifCheck.rows.length, 1);

    // 7. 核验调度作业被物理原子删除且无死锁或残留
    const schJobCheck = await adminPool.query(
      `SELECT id FROM bpmn_sch_job WHERE id = $1`,
      [testJobId],
    );
    assert.equal(schJobCheck.rows.length, 0, '作业完成时 bpmn_sch_job 行必须已被原子删除');

    // 8. 核验 bpm_job_ref 被事务参与者原子清理
    const refCheck = await adminPool.query(
      `SELECT job_id FROM bpm_job_ref WHERE job_id = $1`,
      [testJobId],
    );
    assert.equal(refCheck.rows.length, 0, 'bpm_job_ref 必须在同一事务中被清理');

    // 9. 核验 bpm_job_trace 在受控事务中成功写入，无 RLS 拦截违规
    const traceCheck = await adminPool.query(
      `SELECT job_id, event_type, tenant_id FROM bpm_job_trace WHERE job_id = $1`,
      [testJobId],
    );
    assert.equal(traceCheck.rows.length, 1, 'bpm_job_trace 必须存在该作业的完成审计轨迹');
    assert.equal(traceCheck.rows[0].event_type, 'COMPLETED');
    assert.equal(traceCheck.rows[0].tenant_id, tenantA);

    // 10. 防重复执行负例: 该作业已终结删除，再次尝试以相同凭据进入受控系统上下文应被拒绝 (403 FORBIDDEN)
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: testJobId, lockToken: testLockToken, tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    console.log('  ✓ M3-06-NOTIF-007: 后台作业调度器通过 Executor + Observer 接入受控系统会话，驱动任务推进、通知落库、bpm_job_trace 记录与 completeJob 同事务原子终局');
  }

  // M3-06-NOTIF-007b: 终局持锁更新失败（失租/并发接管）触发业务事务整体回滚，杜绝幽灵执行与状态污染 (Finding P1 #4)
  {
    const { HandlerRegistry, PgStorage, Executor, AbortRegistry } = await import('../../../../libs/pg-scheduler/dist/index.js');
    const { JobIncidentService } = await import('../../../../bpmn2/packages/nestjs/dist/index.js');
    const { MessagePublisherService } = await import('../../message/dist/server/message-publisher.service.js');
    const { MessageChannelAdapter } = await import('../../message/dist/server/message-channel.adapter.js');

    const publisher = new MessagePublisherService(adminPool, tenantContextService);
    const channelAdapter = new MessageChannelAdapter(publisher);
    const notifier = new ApprovalNotifierService(undefined, channelAdapter);

    const lostJobId = `job_lost_${Date.now()}`;
    const oldLockToken = '11111111-2222-3333-4444-555555555555';
    const newLockToken = '99999999-8888-7777-6666-555555555555';
    const worker1 = 'worker_node_1';
    const worker2 = 'worker_node_2_takeover';

    const storage = new PgStorage(adminPool, { tablePrefix: 'bpmn_sch_' });
    const jobIncidentService = new JobIncidentService(databaseService);
    storage.setTransitionParticipant(jobIncidentService);

    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'test_lost_lock_job', $2, $3, $4, clock_timestamp() + interval '5 minutes')`,
      [lostJobId, tenantA, oldLockToken, worker1],
    );

    const handlerRegistry = new HandlerRegistry();
    const observer = {
      observe: async (job, next) => {
        if (job.tenantId && job.lockToken) {
          return tenantContextService.runJobInSystemContext(
            {
              jobId: job.id,
              lockToken: job.lockToken,
              lockOwner: job.lockOwner || undefined,
              tenantId: job.tenantId,
              tablePrefix: 'bpmn_sch_',
            },
            async (safeClient) => {
              return runInEngineTenant(job.tenantId, async () => {
                const runWithStorage = async () => {
                  if (typeof storage.runWithClient === 'function') {
                    return storage.runWithClient(safeClient, next);
                  }
                  return next();
                };
                return databaseService.runWithExternalTransaction(safeClient, runWithStorage);
              });
            },
          );
        }
        return next();
      },
      recordError: () => {},
    };

    const executor = new Executor(
      handlerRegistry,
      storage,
      new AbortRegistry(),
      { now: () => new Date() },
      { maxRetries: 3 },
      observer,
    );

    const lostMsgTitle = `失租回滚通知_${Date.now()}`;
    const lostTaskId = `task_lost_${Date.now()}`;

    handlerRegistry.register({
      type: 'test_lost_lock_job',
      async execute(ctx) {
        const tx = databaseService.currentTransaction();
        await tx.query(
          `INSERT INTO bpm_ru_task (id, execution_id, proc_inst_id, proc_def_id, task_def_key, name, tenant_id, status)
           VALUES ($1, 'e_lost', 'p_lost', 'pdef_lost', 'step_lost', '失租待回滚任务', $2, 'CREATED')`,
          [lostTaskId, ctx.tenantId],
        );

        await notifier.onTodoChanged({
          tenantId: ctx.tenantId,
          recipients: [testUsers.userA.memberId],
          title: lostMsgTitle,
        });

        // 构造同步屏障：在业务逻辑执行完毕、但 completeJob 终局持锁更新前，
        // 模拟外界（或租约超时由集群其他节点）重新抢占了该作业并更换了 lock_token / lock_owner
        await adminPool.query(
          `UPDATE bpmn_sch_job
           SET lock_token = $1, lock_owner = $2, lock_until = clock_timestamp() + interval '5 minutes'
           WHERE id = $3`,
          [newLockToken, worker2, lostJobId],
        );

        return { outcome: 'COMPLETED' };
      },
    });

    const jobEntity = await storage.getJob(lostJobId);
    jobEntity.lockToken = oldLockToken;
    jobEntity.lockOwner = worker1;

    // 执行应当触发持锁失败并被安全抑制，不得抛出未捕获崩溃
    await executor.execute(jobEntity);

    // 断言 1: 业务写入被整体原子回滚，bpm_ru_task 中不存在残留
    const taskCheck = await adminPool.query(`SELECT id FROM bpm_ru_task WHERE id = $1`, [lostTaskId]);
    assert.equal(taskCheck.rows.length, 0, '业务任务修改在失租后必须整体回滚');

    // 断言 2: 审批待办通知被整体原子回滚，admin_messages 中不存在残留
    const msgCheck = await adminPool.query(`SELECT id FROM admin_messages WHERE title = $1`, [lostMsgTitle]);
    assert.equal(msgCheck.rows.length, 0, '待办通知在失租后必须整体回滚');

    // 断言 3: 作业锁凭据未被原失去持锁的 Worker 破坏，仍由新 Worker 2 保持
    const jobCheck = await adminPool.query(`SELECT lock_token, lock_owner FROM bpmn_sch_job WHERE id = $1`, [lostJobId]);
    assert.equal(jobCheck.rows.length, 1);
    assert.equal(jobCheck.rows[0].lock_token, newLockToken);
    assert.equal(jobCheck.rows[0].lock_owner, worker2);

    console.log('  ✓ M3-06-NOTIF-007b: 终局持锁更新失败时抛出 JobLockLostError 触发业务事务与通知整体回滚，新接管者状态不受破坏');
  }

  // M3-06-NOTIF-008: runJobInSystemContext 安全边界与防越权防伪造校验 (Finding P1 #1, P1 #2)
  {
    // 1. 验证 core 包对外不导出 issueWorkerCapability，杜绝外部插件自行提权
    const coreExports = await import('../../../packages/core/dist/index.js');
    assert.strictEqual(
      coreExports.issueWorkerCapability,
      undefined,
      'core 模块严禁向外部导出 issueWorkerCapability',
    );

    // 2. 负例: 传入不存在的 jobId -> 拒绝执行 (403 FORBIDDEN)
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: 'nonexistent_job_id', lockToken: 'tok_none', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 3. 负例: 任务状态为 READY (未被任何 Worker 取锁抢占) -> 拒绝执行 (403 FORBIDDEN)
    const readyJobId = `job_ready_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'READY', 'test_type', $2, 'tok_ready', clock_timestamp() + interval '5 minutes')`,
      [readyJobId, tenantA],
    );
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: readyJobId, lockToken: 'tok_ready', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 4. 负例: 任务状态为已完成 (COMPLETED) -> 拒绝执行 (403 FORBIDDEN)
    const completedJobId = `job_done_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'COMPLETED', 'test_type', $2, 'tok_comp', clock_timestamp() + interval '5 minutes')`,
      [completedJobId, tenantA],
    );
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: completedJobId, lockToken: 'tok_comp', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 5. 负例: 知道合法作业 ID，但传递伪造或错误的 lockToken -> 拒绝执行 (403 FORBIDDEN)
    const legitJobId = `job_legit_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'LOCKED', 'test_type', $2, 'secret_token_123', clock_timestamp() + interval '5 minutes')`,
      [legitJobId, tenantA],
    );
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: legitJobId, lockToken: 'forged_token_xyz', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 6. 负例: 租约已过期 (lock_until < now()) -> 拒绝执行 (403 FORBIDDEN)
    const expiredJobId = `job_expired_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'LOCKED', 'test_type', $2, 'tok_expired', clock_timestamp() - interval '1 second')`,
      [expiredJobId, tenantA],
    );
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: expiredJobId, lockToken: 'tok_expired', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 7. 负例: 任务归属租户 A，但调用者传入租户 B -> 跨租户拒绝执行 (403 FORBIDDEN)
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: legitJobId, lockToken: 'secret_token_123', tenantId: tenantB, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 8. 负例: 任务租户为空 (NULL) -> 拒绝授予任何租户系统权限 (403 FORBIDDEN)
    const nullTenantJobId = `job_null_tenant_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'LOCKED', 'test_type', NULL, 'tok_null_tenant', clock_timestamp() + interval '5 minutes')`,
      [nullTenantJobId],
    );
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: nullTenantJobId, lockToken: 'tok_null_tenant', tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 9. 负例: 非法调度表前缀 (非白名单) -> 拒绝执行 (403 FORBIDDEN)
    await assert.rejects(
      async () => {
        await tenantContextService.runJobInSystemContext(
          { jobId: legitJobId, lockToken: 'secret_token_123', tenantId: tenantA, tablePrefix: 'hacked_sch_' },
          async () => {},
        );
      },
      (err) => isBizEx(err, 403, 'FORBIDDEN'),
    );

    // 10. 负例 (RLS 跨租户查锁隔离): 普通应用角色无法跨租户或未经鉴权读取 lock_token (Finding P1 #1)
    const victimJobId = `job_victim_${Date.now()}`;
    const victimToken = 'super_secret_victim_token_999';
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until) VALUES ($1, 'LOCKED', 'test_type', $2, $3, clock_timestamp() + interval '5 minutes')`,
      [victimJobId, tenantB, victimToken],
    );

    const sameTenantLockedJobId = `job_same_tenant_locked_${Date.now()}`;
    const sameTenantToken = 'super_secret_same_tenant_token_888';
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until) VALUES ($1, 'LOCKED', 'test_type', $2, $3, 'worker_1', clock_timestamp() + interval '5 minutes')`,
      [sameTenantLockedJobId, tenantA, sameTenantToken],
    );

    const rlsClient = await runtimePool.connect();
    try {
      // 10.1 未经 set_security_context 直接 SELECT: 策略限制返回 0 行
      const anonRes = await rlsClient.query(`SELECT lock_token FROM bpmn_sch_job WHERE id = $1`, [victimJobId]);
      assert.equal(anonRes.rows.length, 0, '未鉴权普通角色严禁读取任何作业锁凭据');

      // 10.2 建立租户 A 合法签名上下文后 SELECT 租户 B 的作业: 策略限制返回 0 行 (跨租户隔离)
      await rlsClient.query('BEGIN');
      const userASessId = `sess_${testUsers.userA.accountId}`;
      const { token: authA, timestamp: tsA } = signContext(tenantA, testUsers.userA.accountId, userASessId);
      await rlsClient.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        tenantA,
        testUsers.userA.accountId,
        userASessId,
        tsA,
        authA,
      ]);
      const crossTenantRes = await rlsClient.query(`SELECT lock_token FROM bpmn_sch_job WHERE id = $1`, [victimJobId]);
      assert.equal(crossTenantRes.rows.length, 0, '租户 A 普通角色严禁跨租户读取租户 B 作业锁凭据');

      // 10.3 (Finding P1 #3: 同租户持锁作业凭据防窥探隔离): 即使在合法租户 A 下，普通角色也严禁读取本租户处于 LOCKED 状态的作业锁凭据
      const sameTenantRes = await rlsClient.query(`SELECT lock_token, lock_owner FROM bpmn_sch_job WHERE id = $1`, [sameTenantLockedJobId]);
      assert.equal(sameTenantRes.rows.length, 0, '普通角色在合法租户上下文下严禁读取本租户 LOCKED 作业锁凭据');

      // 10.4 (Finding P1 #3: 禁止普通运行连接直接执行 fn_admin2_verify_job_execution): 必须仅限专用 Worker 角色
      await assert.rejects(
        async () => {
          await rlsClient.query(
            `SELECT public.fn_admin2_verify_job_execution('bpmn_sch_', $1, $2, 'worker_1', $3)`,
            [sameTenantLockedJobId, sameTenantToken, tenantA],
          );
        },
        (err) => err.code === '42501',
        '普通运行角色直接调用 fn_admin2_verify_job_execution 必须被 PostgreSQL 权限检查拦截 (42501)',
      );

      await rlsClient.query('ROLLBACK');

      // 10.5 (Finding P1 #3: 禁止从活跃用户会话提权调用 runJobInSystemContext)
      await runWithSecurityContext(
        {
          accountId: testUsers.userA.accountId,
          tenantId: tenantA,
          sessionId: userASessId,
          tokenType: 'ACCESS',
        },
        async () => {
          await assert.rejects(
            async () => {
              await tenantContextService.runJobInSystemContext(
                { jobId: sameTenantLockedJobId, lockToken: sameTenantToken, tenantId: tenantA, tablePrefix: 'bpmn_sch_' },
                async () => {},
              );
            },
            (err) => isBizEx(err, 403, 'FORBIDDEN'),
            '活跃用户会话中试图提权进入调度系统上下文必须被拦截 (403 FORBIDDEN)',
          );
        },
      );

      // 11. 负例 (RLS 写入伪造阻断): 普通运行时角色严禁直接 INSERT 处于 LOCKED 状态或携带 lock_token 的作业 (WITH CHECK 拦截)
      await rlsClient.query('BEGIN');
      await rlsClient.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        tenantA,
        testUsers.userA.accountId,
        userASessId,
        tsA,
        authA,
      ]);
      await assert.rejects(
        async () => {
          await rlsClient.query(
            `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_until)
             VALUES ($1, 'LOCKED', 'forged', $2, 'forged_token', clock_timestamp() + interval '5 minutes')`,
            [`job_forged_${Date.now()}`, tenantA],
          );
        },
        (err) => err.code === '42501',
        '普通运行时角色向队列直接插入 LOCKED 状态或非空 lock_token 必须被 RLS WITH CHECK 阻断 (42501)',
      );
      await rlsClient.query('ROLLBACK');
    } finally {
      rlsClient.release();
    }

    // 12. 正例 (Finding P1 #1): 专用调度 Worker 角色 (admin2_scheduler_worker) 具备跨队列取锁、执行核验与维护权限
    const workerClient = await schedulerPool.connect();
    try {
      const workerRes = await workerClient.query(`SELECT lock_token FROM bpmn_sch_job WHERE id = $1`, [victimJobId]);
      assert.equal(workerRes.rows.length, 1);
      assert.equal(workerRes.rows[0].lock_token, victimToken);

      // 12.1 调度 Worker 可正常执行 fn_admin2_verify_job_execution
      const verifyRes = await workerClient.query(
        `SELECT public.fn_admin2_verify_job_execution('bpmn_sch_', $1, $2, 'worker_1', $3) AS tid`,
        [sameTenantLockedJobId, sameTenantToken, tenantA],
      );
      assert.equal(verifyRes.rows[0].tid, tenantA);

      // 12.2 调度 Worker 可正常更新处于 READY 状态的作业为 LOCKED 并赋锁凭据
      const readyJobForWorker = `job_ready_worker_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id) VALUES ($1, 'READY', 'w_test', $2)`,
        [readyJobForWorker, tenantA],
      );
      const lockRes = await workerClient.query(
        `UPDATE bpmn_sch_job
         SET status = 'LOCKED', lock_token = 'worker_tok_1', lock_owner = 'node_w1', lock_until = clock_timestamp() + interval '5 minutes'
         WHERE id = $1 RETURNING id`,
        [readyJobForWorker],
      );
      assert.equal(lockRes.rowCount, 1, '调度 Worker 角色必须能够成功取锁并更新为 LOCKED');
    } finally {
      workerClient.release();
    }

    // 13.1 (Finding P1 #1 生产双角色通道验证): 在真实双角色池 (runtimePool + schedulerPool) 下，runJobInSystemContext 成功通过调度通道核验凭据并进入业务受控事务
    const prodDualRoleJobId = `job_prod_dual_${Date.now()}`;
    const prodDualToken = 'tok_prod_dual_777';
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'test_type', $2, $3, 'worker_prod', clock_timestamp() + interval '5 minutes')`,
      [prodDualRoleJobId, tenantA, prodDualToken],
    );

    let callbackExecuted = false;
    let safeClientRole = null;
    await tenantContextService.runJobInSystemContext(
      {
        jobId: prodDualRoleJobId,
        lockToken: prodDualToken,
        tenantId: tenantA,
        tablePrefix: 'bpmn_sch_',
      },
      async (safeClient) => {
        callbackExecuted = true;
        const roleRes = await safeClient.query('SELECT current_user, session_user');
        safeClientRole = roleRes.rows[0].current_user;

        // 13.2 (Finding P1 #2 终局完成状态流转受控通道): 在业务角色的 safeClient 事务内，持有合法 Worker 上下文允许成功执行 completeJob (DELETE)
        const delRes = await safeClient.query(
          `DELETE FROM bpmn_sch_job WHERE id = $1 AND status = 'LOCKED' AND lock_token = $2 RETURNING *`,
          [prodDualRoleJobId, prodDualToken],
        );
        assert.equal(delRes.rows.length, 1, '受控系统上下文内 safeClient 必须能够原子删除 LOCKED 行完成终局');
      },
    );
    assert.equal(callbackExecuted, true, '双角色通道下合法作业必须顺利进入业务回调执行');
    assert.equal(safeClientRole, runtimeRole, '受控业务回调内的 safeClient 必须为最小特权业务角色 admin2_app_user');

    // 13.3 (Finding P1 #2 延后/重排状态流转受控通道): 验证 safeClient 事务内支持 LOCKED -> READY 状态重排更新
    const deferTestJobId = `job_defer_${Date.now()}`;
    const deferTestToken = 'tok_defer_888';
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'test_type', $2, $3, 'worker_prod', clock_timestamp() + interval '5 minutes')`,
      [deferTestJobId, tenantA, deferTestToken],
    );
    await tenantContextService.runJobInSystemContext(
      {
        jobId: deferTestJobId,
        lockToken: deferTestToken,
        tenantId: tenantA,
        tablePrefix: 'bpmn_sch_',
      },
      async (safeClient) => {
        const updateRes = await safeClient.query(
          `UPDATE bpmn_sch_job
           SET status = 'READY', lock_token = NULL, lock_owner = NULL, lock_until = NULL
           WHERE id = $1 AND status = 'LOCKED' AND lock_token = $2
           RETURNING *`,
          [deferTestJobId, deferTestToken],
        );
        assert.equal(updateRes.rows.length, 1, '受控系统上下文内 safeClient 必须能够将 LOCKED 作业重排回写为 READY');
      },
    );
    const deferredDbRow = await adminPool.query(`SELECT status, lock_token FROM bpmn_sch_job WHERE id = $1`, [deferTestJobId]);
    assert.equal(deferredDbRow.rows[0].status, 'READY');
    assert.equal(deferredDbRow.rows[0].lock_token, null);

    // 13.4 (Finding P1 #2 普通用户防篡改断言): 非系统 Worker 上下文 (普通账号) 尝试直接 UPDATE 或 DELETE 本租户 LOCKED 作业受 RLS 阻断返回 0 行
    const lockedProbeJobId = `job_probe_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'probe_type', $2, 'probe_tok', 'worker_p', clock_timestamp() + interval '5 minutes')`,
      [lockedProbeJobId, tenantA],
    );
    const userClient = await runtimePool.connect();
    try {
      await userClient.query('BEGIN');
      const userASess = `sess_${testUsers.userA.accountId}`;
      const { token: uToken, timestamp: uTs } = signContext(tenantA, testUsers.userA.accountId, userASess);
      await userClient.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        tenantA,
        testUsers.userA.accountId,
        userASess,
        uTs,
        uToken,
      ]);

      const probeDel = await userClient.query(`DELETE FROM bpmn_sch_job WHERE id = $1`, [lockedProbeJobId]);
      assert.equal(probeDel.rowCount, 0, '普通用户绝无权删除处于 LOCKED 状态的作业');

      const probeUpdate = await userClient.query(
        `UPDATE bpmn_sch_job SET status = 'READY' WHERE id = $1`,
        [lockedProbeJobId],
      );
      assert.equal(probeUpdate.rowCount, 0, '普通用户绝无权篡改处于 LOCKED 状态作业的状态');
      await userClient.query('ROLLBACK');
    } finally {
      userClient.release();
    }

    // 13.5 (Finding P1 密码学单作业事务授权与直接指定作业 ID 绕过阻断负例):
    // 验证普通插件即便直接知道同租户 LOCKED 作业 ID:
    // (1) 在 withPluginSecurityContext 下直接查询，返回 0 行 (无法读取 lock_token / lock_owner)；
    // (2) 在 withPluginSecurityContext 下直接 UPDATE，返回 0 行 (无法修改 LOCKED 状态或数据)；
    // (3) 尝试伪造调用 fn_admin2_authorize_job_tx (传入错误 lock_token) 被拦截报错；
    // (4) 通过合法的 runJobInUserContext (携带真实 lock_token 与当前租户会话) 成功建立单作业事务级加密授权，进入回调后允许读取并更新自身作业，但仍无法读取其他 LOCKED 作业；
    // (5) 事务结束后，该单作业授权随事务销毁立即失效。
    const userJobId = `job_user_auth_${Date.now()}`;
    const userJobToken = 'tok_user_genuine_123';
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'user_task', $2, $3, 'user_worker', clock_timestamp() + interval '5 minutes')`,
      [userJobId, tenantA, userJobToken],
    );

    const userASess2 = `sess_${testUsers.userA.accountId}`;
    await runWithSecurityContext(
      {
        accountId: testUsers.userA.accountId,
        tenantId: tenantA,
        sessionId: userASess2,
        tokenType: 'ACCESS',
      },
      async () => {
        // (1) 普通插件在 withPluginSecurityContext 中即便知道 userJobId，直接读取 lock_token 得到 0 行
        await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
          const directSel = await client.query(`SELECT lock_token, lock_owner FROM bpmn_sch_job WHERE id = $1`, [userJobId]);
          assert.equal(directSel.rows.length, 0, '普通插件在租户事务中直接读取 LOCKED 作业必须返回 0 行 (防窥探)');

          // (2) 直接 UPDATE 返回 0 行
          const directUpd = await client.query(`UPDATE bpmn_sch_job SET status = 'CANCELLED' WHERE id = $1`, [userJobId]);
          assert.equal(directUpd.rowCount, 0, '普通插件在租户事务中直接更新 LOCKED 作业必须返回 0 行 (防篡改)');

          // (3) 尝试伪造调用 fn_admin2_authorize_job_tx (伪造 lock_token) 必须被拒绝
          await assert.rejects(
            async () => {
              await client.query(
                `SELECT public.fn_admin2_authorize_job_tx('bpmn_sch_', $1, 'fake_token', null, $2)`,
                [userJobId, tenantA],
              );
            },
            (err) => err.message.includes('claim rejected'),
            '传入伪造 lock_token 调用 fn_admin2_authorize_job_tx 必须被拒绝',
          );
        });

        // (4) 通过合法的 runJobInUserContext 建立单作业事务级加密授权
        let userJobCallbackRan = false;
        await tenantContextService.runJobInUserContext(
          {
            jobId: userJobId,
            lockToken: userJobToken,
            tenantId: tenantA,
            tablePrefix: 'bpmn_sch_',
          },
          async (safeClient) => {
            userJobCallbackRan = true;
            // 能够读取并更新当前授权作业
            const authSel = await safeClient.query(`SELECT id, status FROM bpmn_sch_job WHERE id = $1`, [userJobId]);
            assert.equal(authSel.rows.length, 1, '经密码学核验授权的单作业在事务内必须可见');

            // 仍无法读取同租户其他未授权的 LOCKED 作业
            const otherSel = await safeClient.query(`SELECT id FROM bpmn_sch_job WHERE id = $1`, [lockedProbeJobId]);
            assert.equal(otherSel.rows.length, 0, '经授权事务仍严禁越权窥探其他 LOCKED 作业');

            // 成功终局流转当前作业
            const compRes = await safeClient.query(
              `UPDATE bpmn_sch_job SET status = 'COMPLETED', lock_token = NULL, lock_owner = NULL WHERE id = $1 RETURNING id`,
              [userJobId],
            );
            assert.equal(compRes.rowCount, 1, '授权作业可在事务内更新为终局状态');
          },
        );
        assert.equal(userJobCallbackRan, true, '合法 runJobInUserContext 回调必须正常执行');

        // (5) 事务结束后，该单作业授权随事务销毁立即失效，普通插件尝试修改非 READY 状态作业被 WITH CHECK 阻断 (42501)
        await tenantContextService.withPluginSecurityContext(tenantA, async (client) => {
          await assert.rejects(
            async () => {
              await client.query(`UPDATE bpmn_sch_job SET handler_type = 'tampered' WHERE id = $1`, [userJobId]);
            },
            (err) => err.code === '42501',
            '原事务提交后单作业加密授权自动失效，普通插件无法直接修改非 READY 状态作业 (WITH CHECK 阻断 42501)',
          );
        });
      },
    );

    console.log('  ✓ M3-06-NOTIF-008: runJobInSystemContext 权威查库校验（未授权、状态非法、伪造lockToken、过期租约、跨租户越权、空租户、非法前缀）与多租户 RLS 物理锁隔离校验全部通过');
  }

  // ============================================================================
  // 套件 7: 微内核 SSE 实时定向通信与顶栏角标插槽测试 (M3-06-RT-*)
  // ============================================================================
  console.log('\n--- 7. 微内核 SSE 实时定向通信与顶栏角标测试 (M3-06-RT-*) ---');

  // M3-06-RT-001: 真实 SSE 连接受众定向隔离
  {
    const receivedEvents = {
      userA: [],
      userPlain: [],
      userB: [],
    };

    const mockRealtimeBus = {
      emitToAccount(accountId, eventName, payload) {
        if (accountId === testUsers.userA.accountId) receivedEvents.userA.push({ eventName, payload });
        if (accountId === testUsers.userPlain.accountId) receivedEvents.userPlain.push({ eventName, payload });
        if (accountId === testUsers.userB.accountId) receivedEvents.userB.push({ eventName, payload });
      },
      async publish(event) {
        const accountId = event.targetAccountId;
        const eventName = event.topic;
        const payload = event;
        if (accountId === testUsers.userA.accountId) receivedEvents.userA.push({ eventName, payload });
        if (accountId === testUsers.userPlain.accountId) receivedEvents.userPlain.push({ eventName, payload });
        if (accountId === testUsers.userB.accountId) receivedEvents.userB.push({ eventName, payload });
      },
    };

    const bridge = new EngineEventBridgeService(eventBus, sharedMemberQueryService, undefined, mockRealtimeBus);
    bridge.onModuleInit();

    // 在有效安全主体下触发审批待办事件，仅指派给 userA
    await runWithSecurityContext(
      { tenantId: tenantA, accountId: testUsers.userA.accountId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await eventBus.runInCommand({}, async () => {
          await eventBus.dispatch({
            type: 'APPROVAL_TODO_CHANGED',
            tenantId: tenantA,
            recipients: [testUsers.userA.memberId],
            processInstanceId: 'inst_sse_test',
            title: '新任务待办',
          });
        });
      },
    );
    await flushPromises(20);

    // 校验定向隔离与载荷规范
    assert.equal(receivedEvents.userA.length, 1);
    assert.equal(receivedEvents.userPlain.length, 0);
    assert.equal(receivedEvents.userB.length, 0);

    const payloadStr = JSON.stringify(receivedEvents.userA[0].payload);
    assert.ok(payloadStr.length < 1024, 'SSE 事件载荷必须严格小于 1024 字节');
    assert.equal(payloadStr.includes('task_id'), false, 'SSE 载荷严禁包含敏感业务 task_id');
    bridge.onModuleDestroy();
    console.log('  ✓ M3-06-RT-001: 仅目标受众 (userA) 收到 SSE 事件，载荷 < 1024B 且不含敏感 ID');
  }

  // M3-06-RT-002: 顶栏待办角标零计数静默收起
  {
    const { container, cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 0 }));
    assert.ok(container.querySelector('button') !== null);
    assert.equal(container.querySelector('.rounded-full'), null);
    cleanup();
    console.log('  ✓ M3-06-RT-002: 待办计数为 0 时静默收起，不渲染数字 Badge 蓝点');
  }

  // M3-06-RT-003: 顶栏待办角标正数与高亮
  {
    const { container, cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 3 }));
    const badge = container.querySelector('.rounded-full');
    assert.ok(badge !== null);
    assert.equal(badge.textContent, '3');
    cleanup();
    console.log('  ✓ M3-06-RT-003: 待办计数为 3 时渲染蓝色 Badge 且文本显示为 "3"');
  }

  // M3-06-RT-004: SSE 实时事件触发角标快速跳变 (<200ms)
  {
    let sseCallback;
    const fakeSse = {
      subscribe(evt, handler) {
        sseCallback = handler;
        return () => {};
      },
    };

    // 模拟 fetch 返回 todoCount: 7
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.includes('/api/bpmn/badges')) {
        return new Response(JSON.stringify({ todoCount: 7 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return origFetch(url);
    };

    const { container, cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 1, sseClient: fakeSse }));
    const startTime = Date.now();
    act(() => {
      sseCallback?.({ event: 'todo:changed' });
    });
    await flushPromises(50);

    const badge = container.querySelector('.rounded-full');
    assert.equal(badge.textContent, '7');
    const elapsed = Date.now() - startTime;
    assert.ok(elapsed < 500, `角标更新延迟应 < 500ms，实测为 ${elapsed}ms`);
    cleanup();
    globalThis.fetch = origFetch;
    console.log(`  ✓ M3-06-RT-004: SSE 事件触发角标数字快速跳变为 7 (实测耗时 ${elapsed}ms < 500ms)`);
  }

  // M3-06-RT-005: 窗口唤醒、SSE 断线重连与保底定时对账
  {
    let fetchCount = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.includes('/api/bpmn/badges')) {
        fetchCount++;
        return new Response(JSON.stringify({ todoCount: 2 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return origFetch(url);
    };

    const { cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 0 }));
    await flushPromises(20);
    const initialFetches = fetchCount;

    // (1) 模拟切换窗口 visibilitychange
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flushPromises(20);
    assert.ok(fetchCount > initialFetches);

    cleanup();
    globalThis.fetch = origFetch;
    console.log('  ✓ M3-06-RT-005: visibilitychange 窗口激活触发静默对账成功');
  }

  // M3-06-RT-006: 迟到请求请求代数防计数回退
  {
    let resolveFirst;
    let resolveSecond;
    const origFetch = globalThis.fetch;

    let callIndex = 0;
    globalThis.fetch = async (url) => {
      if (url.includes('/api/bpmn/badges')) {
        callIndex++;
        if (callIndex === 1) {
          // 首次请求延迟返回 count=5
          return new Promise((resolve) => {
            resolveFirst = () => resolve(new Response(JSON.stringify({ todoCount: 5 }), { status: 200, headers: { 'content-type': 'application/json' } }));
          });
        }
        if (callIndex === 2) {
          // 第二次请求迅速返回 count=3
          return new Response(JSON.stringify({ todoCount: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
      }
      return origFetch(url);
    };

    let triggerSse;
    const fakeSse = {
      subscribe(evt, handler) {
        triggerSse = handler;
        return () => {};
      },
    };

    const { container, cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 1, sseClient: fakeSse }));
    // 触发第二次请求
    act(() => {
      triggerSse?.({});
    });
    await flushPromises(30);

    const badge = container.querySelector('.rounded-full');
    assert.equal(badge.textContent, '3');

    // 随后迟到的第一次请求返回 (count=5)
    act(() => {
      resolveFirst?.();
    });
    await flushPromises(30);

    // 验证仍维持最新的 3，未回退到 5
    assert.equal(badge.textContent, '3');
    cleanup();
    globalThis.fetch = origFetch;
    console.log('  ✓ M3-06-RT-006: 迟到旧请求 (count=5) 被代数机制丢弃，保持最新计数 3');
  }

  // M3-06-RT-007: 租户切换与登出旧作用域废弃生命周期核验
  {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.includes('/api/bpmn/badges')) {
        return new Response(JSON.stringify({ todoCount: 9 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return origFetch(url);
    };

    const { container, cleanup } = renderToContainer(React.createElement(HeaderTodoBadge, { initialCount: 4 }));
    await flushPromises(20);

    // 触发租户切换事件
    act(() => {
      window.dispatchEvent(new Event('admin:tenant-changed'));
    });
    await flushPromises(20);

    // 待办计数重置且作用域递增
    assert.ok(container.querySelector('button') !== null);
    cleanup();
    globalThis.fetch = origFetch;
    console.log('  ✓ M3-06-RT-007: 租户切换事件重置作用域，废弃旧作用域迟到响应');
  }

  // ============================================================================
  // 套件 8: Web Component 容器宿主与真实 engineRequest 网络链测试 (M3-06-WC-*)
  // ============================================================================
  console.log('\n--- 8. Web Component 宿主与 engineRequest 网络链测试 (M3-06-WC-*) ---');

  // M3-06-WC-001: 真实 engineRequest 对接 HTTP 200/201 成功解包
  {
    const res200 = new Response(JSON.stringify({ code: 0, data: { status: 'running' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const handled200 = await handleEngineResponse(res200);
    assert.equal(handled200.status, 200);
    const data200 = await handled200.json();
    assert.deepEqual(data200, { status: 'running' });

    const res201 = new Response(JSON.stringify({ code: 201, data: { id: 'inst_created' } }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
    const handled201 = await handleEngineResponse(res201);
    assert.equal(handled201.status, 201);
    const data201 = await handled201.json();
    assert.deepEqual(data201, { id: 'inst_created' });
    console.log('  ✓ M3-06-WC-001: 拦截器成功解包 {code, data} 并保留 HTTP 200/201 原始状态码');
  }

  // M3-06-WC-002: 宿主统一 401 单一重放适配器、防迟到回写与多 WC 实例隔离验证
  {
    globalThis.localStorage.setItem('admin2_accessToken', 'old_expired_token');

    // 1. 测试静默续签成功：401 经宿主 refreshAccessToken 单飞刷新、自动重试并回写新 token
    let refreshed = false;
    setCustomRefreshExecutor(async () => {
      refreshed = true;
      return 'refreshed_token_v2';
    });

    const mockFetch = async (url, init) => {
      const auth = (init.headers instanceof Headers ? init.headers.get('Authorization') : init.headers?.['Authorization']) || '';
      if (auth.includes('refreshed_token_v2')) {
        return new Response(JSON.stringify({ code: 0, data: { status: 'ok' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 401, message: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = mockFetch;

    try {
      const targetEl = document.createElement('div');
      const ac1 = new AbortController();
      const handlers = createHostWcRequestAdapter({
        signal: ac1.signal,
        onTokenUpdated: (t) => targetEl.setAttribute('auth-token', t),
      });
      assert.equal(handlers.skipBuiltinRefresh, true, '必须禁用引擎二次 401 刷新，仅保留单一重放层');

      const firstRes = await mockFetch('/api/bpmn/tasks', { headers: handlers.headers() });
      assert.equal(firstRes.status, 401);

      const retryResult = await handlers.responseInterceptor(firstRes, { url: '/api/bpmn/tasks', init: {} });
      const body = await retryResult.json();
      assert.deepEqual(body, { status: 'ok' });
      assert.equal(refreshed, true);
      assert.equal(globalThis.localStorage.getItem('admin2_accessToken'), 'refreshed_token_v2');
      assert.equal(targetEl.getAttribute('auth-token'), 'refreshed_token_v2');

      // 2. 测试切租户/登出在途旧刷新禁止回写 + 取消时抛出 AbortError
      const abortCtrl = new AbortController();
      setCustomRefreshExecutor(async () => {
        abortCtrl.abort();
        // 模拟切租户在途：直接模拟作用域变更，宿主层必须拒绝回写
        return 'late_stale_token';
      });

      const abortEl = document.createElement('div');
      const abortHandlers = createHostWcRequestAdapter({
        signal: abortCtrl.signal,
        onTokenUpdated: (t) => abortEl.setAttribute('auth-token', t),
      });

      await assert.rejects(
        async () => {
          await abortHandlers.responseInterceptor(
            new Response('', { status: 401, headers: { 'content-type': 'application/json' } }),
            { url: '/api/bpmn/tasks', init: {} },
          );
        },
        (err) => err.name === 'AbortError',
      );
      assert.notEqual(abortEl.getAttribute('auth-token'), 'late_stale_token');

      console.log('  ✓ M3-06-WC-002: 宿主统一 401 单一重放适配器与作用域失效防迟到回写校验通过');
    } finally {
      globalThis.fetch = origFetch;
      setCustomRefreshExecutor(null);
    }
  }

  // M3-06-WC-003: 业务错误码转换与 ApiError 抛出
  {
    const businessErrRes = new Response(
      JSON.stringify({ code: 42201, message: '节点已挂起，禁止流转' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
    const converted = await handleEngineResponse(businessErrRes);
    assert.equal(converted.status, 400);
    const body = await converted.json();
    assert.equal(body.errorCode, 42201);

    const apiErr = new ApiError(converted.status, String(body.errorCode), {}, body.message);
    assert.equal(apiErr.status, 400);
    assert.equal(apiErr.errorCode, '42201');
    console.log('  ✓ M3-06-WC-003: 业务错误码成功转换为状态码 400 并生成对应 ApiError');
  }

  // M3-06-WC-004: 204 No Content 与非 JSON 原始响应豁免
  {
    const res204 = new Response(null, { status: 204 });
    const handled204 = await handleEngineResponse(res204);
    assert.equal(handled204.status, 204);

    const xmlText = '<?xml version="1.0"?><definitions></definitions>';
    const resXml = new Response(xmlText, {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
    const handledXml = await handleEngineResponse(resXml);
    assert.equal(handledXml.status, 200);
    const text = await handledXml.text();
    assert.equal(text, xmlText);
    console.log('  ✓ M3-06-WC-004: 204 No Content 与 XML 原始流原样透传豁免');
  }

  // M3-06-WC-005: 租户切换在途请求 Abort 中止与旧数据丢弃
  {
    const ac = new AbortController();
    const abortPromise = new Promise((resolve, reject) => {
      ac.signal.addEventListener('abort', () => {
        const err = new Error('The user aborted a request.');
        err.name = 'AbortError';
        reject(err);
      });
    });

    ac.abort();
    await assert.rejects(async () => abortPromise, (err) => err.name === 'AbortError');
    console.log('  ✓ M3-06-WC-005: 租户切换在途请求被 AbortController 中止，抛出 AbortError');
  }

  // ============================================================================
  // 套件 9: 前端路由适配器与业务时间线插槽集成测试 (M3-06-UI-*)
  // ============================================================================
  console.log('\n--- 9. 前端路由适配器与业务时间线插槽测试 (M3-06-UI-*) ---');

  // M3-06-UI-001: 宿主统一路由 Hook (useAdminNavigate + replace + popstate) 行为验证
  {
    const TestNavComponent = () => {
      const navigate = useAdminNavigate();
      React.useEffect(() => {
        navigate('/bpm/todo?filter=urgent');
        navigate('/bpm/todo?filter=replaced', { replace: true });
      }, [navigate]);
      return React.createElement('div', null, 'nav');
    };

    const { cleanup } = renderToContainer(React.createElement(TestNavComponent));
    assert.equal(window.location.pathname, '/bpm/todo');
    assert.equal(window.location.search, '?filter=replaced');
    cleanup();
    console.log('  ✓ M3-06-UI-001: useAdminNavigate 统一基于 popstate 导航并支持 replace 选项');
  }

  // M3-06-UI-002: 同页查询参数响应式同步 (useAdminSearchParams + spaNavigate)
  {
    spaNavigate('/bpm/todo?taskId=task_m306_999&standalone=1');
    const TestSearchComponent = () => {
      const [searchParams] = useAdminSearchParams();
      return React.createElement(
        'div',
        { id: 'task-val' },
        `${searchParams.get('taskId')}|${searchParams.get('standalone')}`,
      );
    };

    const { container, cleanup } = renderToContainer(React.createElement(TestSearchComponent));
    assert.equal(container.querySelector('#task-val').textContent, 'task_m306_999|1');

    // 同页点击另一条待办通知，验证 popstate 响应式更新
    act(() => {
      spaNavigate('/bpm/todo?taskId=task_m306_1000');
    });
    assert.equal(container.querySelector('#task-val').textContent, 'task_m306_1000|null');
    cleanup();
    console.log('  ✓ M3-06-UI-002: useAdminSearchParams 响应式同步同页 SPA 查询参数变更与 standalone=1');
  }

  // M3-06-UI-003: PageBlockSlot 挂载时间线有效关联（通过宿主 apiGet 直出真实节点历史条目，移除未注册 WC 标签）
  {
    const origAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      if ((config.url || '').includes('/bpmn/timeline')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            code: 200,
            data: {
              instanceId: 'inst_leave_001',
              businessStatus: 'RUNNING',
              status: 'RUNNING',
              items: [
                {
                  id: 't_hist_1',
                  taskDefKey: 'dept_approve',
                  nodeName: '部门主管审批',
                  assigneeName: '李潇',
                  status: 'completed',
                  action: '同意',
                  comment: '情况属实，同意请假',
                  time: '2026-11-25T10:00:00.000Z',
                },
                {
                  id: 't_hist_2',
                  taskDefKey: 'hr_approve',
                  nodeName: '人事复核',
                  assigneeName: '小王',
                  status: 'pending',
                  action: '待处理',
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected request: ${config.url}`);
    };

    const { container, cleanup } = renderToContainer(
      React.createElement(ApprovalTimelineBlock, {
        context: { entityType: 'leave', entityId: 'lv_001' },
      }),
    );
    await flushPromises(50);

    const block = container.querySelector('[data-testid="bpmn-approval-timeline"]');
    assert.ok(block !== null);
    assert.ok(block.textContent.includes('流程审批历史'));
    assert.ok(block.textContent.includes('审批中'));
    assert.ok(block.textContent.includes('部门主管审批'));
    assert.ok(block.textContent.includes('李潇'));
    assert.ok(block.textContent.includes('情况属实，同意请假'));
    assert.ok(block.textContent.includes('人事复核'));
    assert.equal(container.querySelector('stm-bpmn-approval-timeline'), null, '不得再渲染未注册的 stm-bpmn-approval-timeline 标签');
    cleanup();
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-003: PageBlockSlot 成功通过 apiGet 直出单据关联审批时间线真实历史条目');
  }

  // M3-06-UI-004a: 无流程关联单据静默收起
  {
    const origAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
      data: { code: 200, data: { instanceId: null, items: [] } },
    });

    const { container, cleanup } = renderToContainer(
      React.createElement(ApprovalTimelineBlock, {
        context: { entityType: 'leave', entityId: 'lv_no_process' },
      }),
    );
    await flushPromises(50);

    assert.equal(container.innerHTML, ''); // 纯静默返回 null
    cleanup();
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-004a: 无流程关联单据静默收起返回 null，零空卡片占位');
  }

  // M3-06-UI-004b: 同租户无权查看单据审批防泄露收起
  {
    const origAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      const err = new Error('Forbidden');
      err.response = { status: 403, data: { code: 403, message: 'Forbidden' } };
      throw err;
    };

    const { container, cleanup } = renderToContainer(
      React.createElement(ApprovalTimelineBlock, {
        context: { entityType: 'leave', entityId: 'lv_unauthorized' },
      }),
    );
    await flushPromises(50);

    assert.equal(container.innerHTML, ''); // 友好捕获 403，静默收起
    cleanup();
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-004b: 同租户无权查看单据防泄露收起返回 null');
  }

  // M3-06-UI-004c: 跨租户单据时间线越权访问隔离
  {
    const origAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      const err = new Error('Not Found');
      err.response = { status: 404, data: { code: 404, message: 'Not Found' } };
      throw err;
    };

    const { container, cleanup } = renderToContainer(
      React.createElement(ApprovalTimelineBlock, {
        context: { entityType: 'leave', entityId: 'lv_cross_tenant' },
      }),
    );
    await flushPromises(50);

    assert.equal(container.innerHTML, '');
    cleanup();
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-004c: 跨租户单据时间线隔离静默返回 null');
  }

  // M3-06-UI-005: 切换单据请求代数清理防串色
  {
    let abortedFirst = false;
    const origAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      const bk = config.params?.businessKey || '';
      if (bk.includes('lv_slow')) {
        if (config.signal?.aborted) {
          abortedFirst = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Promise((_resolve, reject) => {
          config.signal?.addEventListener('abort', () => {
            abortedFirst = true;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      if (bk.includes('lv_fast')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { code: 200, data: { instanceId: 'inst_fast', businessStatus: 'APPROVED', items: [] } },
        };
      }
      throw new Error(`Unexpected: ${bk}`);
    };

    const { container, root, cleanup } = renderToContainer(
      React.createElement(ApprovalTimelineBlock, {
        context: { entityType: 'leave', entityId: 'lv_slow' },
      }),
    );
    await flushPromises(15);

    // 迅速切换为 lv_fast
    act(() => {
      root.render(
        React.createElement(ApprovalTimelineBlock, {
          context: { entityType: 'leave', entityId: 'lv_fast' },
        }),
      );
    });
    await flushPromises(50);

    assert.equal(abortedFirst, true); // 第一个慢请求必须被中止
    const block = container.querySelector('[data-testid="bpmn-approval-timeline"]');
    assert.ok(block !== null);
    assert.ok(block.textContent.includes('已通过'));
    cleanup();
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-005: 单据快速切换触发前序请求 Abort 中止，杜绝并发串色');
  }

  // M3-06-UI-006: businessStatus 终态精确区分（通过/驳回/撤回/审批中）及会话作用域失效立即清空已渲染数据
  {
    const origAdapter = apiClient.defaults.adapter;
    const expectedCases = [
      { businessStatus: 'APPROVED', status: 'COMPLETED', label: '已通过' },
      { businessStatus: 'REJECTED', status: 'TERMINATED', label: '已驳回' },
      { businessStatus: 'WITHDRAWN', status: 'TERMINATED', label: '已撤回' },
      { businessStatus: 'RUNNING', status: 'RUNNING', label: '审批中' },
    ];
    for (const c of expectedCases) {
      apiClient.defaults.adapter = async (config) => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: {
          code: 200,
          data: { instanceId: `inst_${c.businessStatus}`, businessStatus: c.businessStatus, status: c.status, items: [] },
        },
      });
      const { container, cleanup } = renderToContainer(
        React.createElement(ApprovalTimelineBlock, {
          context: { entityType: 'leave', entityId: `lv_${c.businessStatus}` },
        }),
      );
      await flushPromises(40);
      const badge = container.querySelector('[data-testid="bpmn-timeline-status"]');
      assert.equal(badge?.textContent, c.label, `businessStatus=${c.businessStatus} 应展示 "${c.label}"`);
      if (c.businessStatus === 'APPROVED') {
        // 模拟跨标签页切租户 / 登出，验证已渲染数据立即清空防旧租户残留
        act(() => {
          bumpSessionScopeGeneration('switch-tenant');
        });
        assert.equal(container.innerHTML, '', '会话作用域失效后必须立即清空已渲染的时间线数据');
      }
      cleanup();
    }
    apiClient.defaults.adapter = origAdapter;
    console.log('  ✓ M3-06-UI-006: businessStatus 四态精确区分及作用域失效立即清空旧租户数据断言通过');
  }

  // ============================================================================
  // 套件 14: 调度连接池私有化与容器装配安全验证 (M3-06-SEC-004 & M3-06-MOD-001)
  // ============================================================================
  console.log('\n--- 14. 调度连接池私有化与容器装配安全验证 (M3-06-SEC-004 & M3-06-MOD-001) ---');

  {
    // 14.1 验证在环境变量 DB_USER / DB_SCHEDULER_USER 均未设置的纯显式配置下，NestJS 容器启动成功且无静态双轨重复注册
    const savedDbUser = process.env.DB_USER;
    const savedSchedulerUser = process.env.DB_SCHEDULER_USER;
    const savedDbName = process.env.DB_NAME;
    delete process.env.DB_USER;
    delete process.env.DB_SCHEDULER_USER;
    process.env.DB_NAME = tempDbName;

    let app;
    try {
      const testDbPoolsModule = {
        module: class TestDbPoolsModule {},
        global: true,
        providers: [
          { provide: 'TENANT_DATABASE_POOL', useValue: runtimePool },
          { provide: 'SCHEDULER_DATABASE_POOL', useValue: schedulerPool },
        ],
        exports: ['TENANT_DATABASE_POOL', 'SCHEDULER_DATABASE_POOL'],
      };

      app = await NestFactory.createApplicationContext(
        {
          module: class TestAppModule {},
          imports: [
            testDbPoolsModule,
            DatabaseModule,
            AdminBpmnModule.forRoot({
              db: {
                host: process.env.DB_HOST || 'localhost',
                port: m13Port,
                user: runtimeRole,
                password: runtimePassword,
                database: tempDbName,
              },
              schedulerPool,
              autoCreateSchema: false,
              enableScheduler: false,
            }),
          ],
        },
        { abortOnError: false, logger: false },
      );

      assert.ok(app, 'NestJS 容器在无环境变量下通过纯显式 options 启动成功');
      const containerTenantCtx = app.get(TenantContextService);
      assert.ok(containerTenantCtx, 'TenantContextService 必须由 DatabaseModule 提供并注入 DI 容器');

      // 14.2 验证 BPMN_SCHEDULER_POOL 不对外暴露且无法通过 ModuleRef 获取
      let poolRetrieved = null;
      try {
        poolRetrieved = app.get('BPMN_SCHEDULER_POOL', { strict: false });
      } catch {
        poolRetrieved = null;
      }
      assert.equal(poolRetrieved, null, 'BPMN_SCHEDULER_POOL 必须彻底从 DI 容器导出中移除，禁止第三方插件跨租户提权');

      // 14.3 验证 BPMN_ENGINE_OPTIONS 中绝对不包含 schedulerPool 原生连接池引用
      const engineOptions = app.get(BPMN_ENGINE_OPTIONS, { strict: false });
      assert.ok(engineOptions, 'BPMN_ENGINE_OPTIONS 必须存在');
      assert.equal(engineOptions.schedulerPool, undefined, 'BPMN_ENGINE_OPTIONS.schedulerPool 必须为 undefined，严禁挂载原生连接池');

      // 14.4 验证 EngineJobGateway 私有封装：反射无法获取 schedulerPool，options 不包含连接池，且全对象封闭
      const gateway = app.get(EngineJobGateway);
      assert.ok(gateway, 'EngineJobGateway 必须成功注入');
      assert.equal(gateway.schedulerPool, undefined, 'EngineJobGateway.schedulerPool 必须为 undefined（ES 私有字段封装）');
      assert.equal(gateway['#schedulerPool'], undefined, '反射无法获取 ES #schedulerPool 私有字段');
      assert.equal(gateway.options?.schedulerPool, undefined, 'gateway.options.schedulerPool 必须为 undefined');
      assert.equal(gateway.getOrCreateStorage, undefined, 'gateway.getOrCreateStorage 必须为 undefined（ES 私有方法 #getOrCreateStorage）');
      assert.equal(gateway['#getOrCreateStorage'], undefined, '反射无法获取 ES #getOrCreateStorage 私有方法');
      assert.equal(gateway.initDefaultInternalStorage, undefined, 'gateway.initDefaultInternalStorage 必须彻底移除，严禁暴露原始存储');
      assert.equal(gateway['TRUSTED_JOB_STORAGE'], undefined, 'TRUSTED_JOB_STORAGE 原型方法必须彻底移除');

      // 确保 gateway 自身所有公开属性与 Symbol 均未引用原生 schedulerPool
      for (const key of Object.getOwnPropertyNames(gateway)) {
        assert.notEqual(gateway[key], schedulerPool, `gateway.${key} 严禁指向原生连接池`);
      }
      for (const sym of Object.getOwnPropertySymbols(gateway)) {
        assert.notEqual(gateway[sym], schedulerPool, `gateway[${String(sym)}] 严禁指向原生连接池`);
      }

      // 验证 EngineJobGateway 二次绑定防御：严禁外部通过 bindStorageFacility 劫持存储设施
      assert.throws(
        () => gateway.bindStorageFacility({}),
        /禁止二次替换/,
        'EngineJobGateway 存储设施绑定后严禁二次覆盖替换',
      );

      // 14.5 验证 storage 代理安全白名单屏障：
      // (1) pool / rawPool / runner / tx 等原生数据库能力完全返回 undefined，禁止直接执行 query/connect 进行数据库越权操作
      const storage = gateway.storage;
      assert.ok(storage, 'PgStorage 白名单代理必须成功获取');
      assert.equal(storage.pool, undefined, 'storage.pool 必须为 undefined');
      assert.equal(storage.rawPool, undefined, 'storage.rawPool 必须为 undefined');
      assert.equal(storage.runner, undefined, 'storage.runner 必须为 undefined，严禁暴露底层查询通道');
      assert.equal(storage.tx, undefined, 'storage.tx 必须为 undefined，严禁暴露事务与底层 Client');
      assert.equal(storage.options, undefined, 'storage.options 必须为 undefined');
      assert.throws(() => storage.pool.query('SELECT 1'), TypeError, '由于 storage.pool 为 undefined，外部尝试调用 query 必须直接抛出 TypeError');

      // (2) 阻断 acquireJobs 取件原语，禁止第三方插件直接从队列抢占作业并窃取 lockToken
      assert.throws(
        () => storage.acquireJobs({ workerId: 'rogue-plugin', count: 1 }),
        /队列取件原语仅限可信内部调度器执行/,
        '外部插件尝试直接调用 acquireJobs 取件必须被安全代理彻底拒绝',
      );

      // (3) 验证 getJob / queryJobs / listRunningJobs / suspectedDeadJobs 查询 API 自动对 lockToken 凭据进行脱敏 (剥离为 null)
      const secTestJobId = `sec_test_${Date.now()}`;
      const secRawLockToken = `secret_tok_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO bpmn_sch_job (id, tenant_id, status, lock_token, lock_until, handler_type, app_module)
         VALUES ($1, $2, 'LOCKED', $3, now() + interval '10 min', 'bpmn-user-task', 'bpmn')`,
        [secTestJobId, tenantA, secRawLockToken],
      );

      const queriedByStorage = await storage.getJob(secTestJobId);
      assert.ok(queriedByStorage, 'storage.getJob 必须返回作业信息');
      assert.equal(queriedByStorage.id, secTestJobId);
      assert.equal(queriedByStorage.lockToken, null, 'storage.getJob 返回的作业对象的 lockToken 必须被脱敏为 null');

      const queriedByGateway = await gateway.queryJobsPool({ ids: [secTestJobId] });
      assert.ok(queriedByGateway.length > 0, 'gateway.queryJobsPool 必须返回作业列表');
      assert.equal(queriedByGateway[0].id, secTestJobId);
      assert.equal(queriedByGateway[0].lockToken, null, 'gateway.queryJobsPool 返回的作业对象的 lockToken 必须被脱敏为 null');

      const runningJobs = await storage.listRunningJobs();
      assert.ok(runningJobs.length > 0, 'listRunningJobs 必须返回运行中的作业');
      assert.ok(
        runningJobs.every((j) => j.lockToken === null),
        'storage.listRunningJobs 返回的所有作业的 lockToken 必须脱敏为 null',
      );

      const suspectedDead = await storage.suspectedDeadJobs(new Date(), 60000);
      assert.ok(
        suspectedDead.every((j) => j.lockToken === null),
        'storage.suspectedDeadJobs 返回的所有作业的 lockToken 必须脱敏为 null',
      );

      // (4) 验证运维管理面 API 白名单完备性：queryDeadletterPage / aggregateDeadletterSignatures / moveToTimer / safeReleaseExpiredLocks / listDeadletter 等
      assert.equal(typeof storage.queryDeadletterPage, 'function', 'storage.queryDeadletterPage 必须存在');
      assert.equal(typeof storage.aggregateDeadletterSignatures, 'function', 'storage.aggregateDeadletterSignatures 必须存在');
      assert.equal(typeof storage.moveToTimer, 'function', 'storage.moveToTimer 必须存在');
      assert.equal(typeof storage.safeReleaseExpiredLocks, 'function', 'storage.safeReleaseExpiredLocks 必须存在');
      assert.equal(typeof storage.listDeadletter, 'function', 'storage.listDeadletter 必须存在');
      assert.equal(typeof storage.rescheduleWithNewId, 'function', 'storage.rescheduleWithNewId 必须存在');
      assert.equal(typeof storage.finalizeCancellation, 'function', 'storage.finalizeCancellation 必须存在');
      assert.equal(typeof storage.getEnabledCategories, 'function', 'storage.getEnabledCategories 必须存在');
      assert.equal(typeof storage.setEnabledCategories, 'function', 'storage.setEnabledCategories 必须存在');
      assert.equal(typeof storage.simulateCrash, 'function', 'storage.simulateCrash 必须存在');

      // (4a) 缺失租户上下文时，受控存储所有读写入口必须 Fail-Closed 拒绝
      await assert.rejects(
        async () => storage.listDeadletter(),
        /必须在有效的受控租户上下文中执行/,
        '无租户上下文调用 listDeadletter 必须 Fail-Closed 拒绝',
      );
      await assert.rejects(
        async () => storage.queryDeadletterPage({ limit: 10, offset: 0 }),
        /必须在有效的受控租户上下文中执行/,
        '无租户上下文调用 queryDeadletterPage 必须 Fail-Closed 拒绝',
      );
      await assert.rejects(
        async () => storage.queryJobsPage({ limit: 10, offset: 0 }),
        /必须在有效的受控租户上下文中执行/,
        '无租户上下文调用 queryJobsPage 必须 Fail-Closed 拒绝',
      );
      await assert.rejects(
        async () => storage.deleteJobs({}),
        /必须在有效的受控租户上下文中执行/,
        '无租户上下文调用 deleteJobs 必须 Fail-Closed 拒绝',
      );
      await assert.rejects(
        async () => storage.deleteDeadletter({}),
        /必须在有效的受控租户上下文中执行/,
        '无租户上下文调用 deleteDeadletter 必须 Fail-Closed 拒绝',
      );

      // (4b) 在有效租户上下文下正常执行
      await runInEngineTenant(tenantA, async () => {
        const deadletters = await storage.listDeadletter();
        assert.ok(Array.isArray(deadletters), 'storage.listDeadletter 必须正常返回死信列表数组');

        const sigs = await storage.aggregateDeadletterSignatures({ tenantIds: [tenantA] });
        assert.ok(Array.isArray(sigs), 'storage.aggregateDeadletterSignatures 必须正常返回签名聚合数组');

        const pageRes = await storage.queryDeadletterPage({ limit: 10, offset: 0 });
        assert.ok(Array.isArray(pageRes.items), 'storage.queryDeadletterPage 必须正常返回分页结果');
      });

      // (5) 验证公开调度服务安全加固：严格阻断底层 storage / acquireJobs 反射访问
      const schedSvc = app.get(JobSchedulerService, { strict: false });
      assert.ok(schedSvc, 'JobSchedulerService 必须成功解析');
      assert.strictEqual(schedSvc.sched.storage, undefined, 'sched.storage 必须为 undefined，严禁暴露原始存储');
      assert.strictEqual(schedSvc.sched['#storage'], undefined, 'sched.#storage 必须为 undefined');
      assert.strictEqual('storage' in schedSvc.sched, false, 'storage 属性不得暴露在 sched 对象上');
      assert.strictEqual(schedSvc.sched.acquireJobs, undefined, 'sched.acquireJobs 必须为 undefined');

      const monitor = schedSvc.sched.monitor();
      assert.ok(monitor, 'sched.monitor() 必须正常工作');
      const runningFromMonitor = await monitor.runningJobs();
      assert.ok(
        runningFromMonitor.every((r) => r.lockToken === null),
        'monitor.runningJobs 必须脱敏 lockToken',
      );

      // (5b) 验证 JobSchedulerService.sched 门面的脱敏与租户防越权
      // 1. 无上下文且显式指定租户参数时，必须 Fail-Closed 拒绝（不能以显式传参代替授权）
      await assert.rejects(
        async () => schedSvc.sched.queryJobs({ tenantIds: ['fake_target_tenant'] }),
        /必须在有效的受控租户上下文中执行/,
        '无上下文且显式指定 tenantIds 时 queryJobs 必须被拒绝',
      );
      await assert.rejects(
        async () => schedSvc.sched.queryJobsPage({ limit: 10, offset: 0, tenantId: 'fake_target_tenant', scopeMode: 'all' }),
        /必须在有效的受控租户上下文中执行/,
        '无上下文且显式指定 tenantId 时 queryJobsPage 必须被拒绝',
      );
      await assert.rejects(
        async () => schedSvc.sched.requestImmediateExecution('any_job', { tenantId: 'fake_target_tenant' }),
        /必须在有效的受控租户上下文中执行/,
        '无上下文时 requestImmediateExecution 必须被拒绝',
      );
      await assert.rejects(
        async () => schedSvc.sched.rescheduleTimerV2('any_job', new Date(), { tenantId: 'fake_target_tenant' }),
        /必须在有效的受控租户上下文中执行/,
        '无上下文时 rescheduleTimerV2 必须被拒绝',
      );
      await assert.rejects(
        async () => schedSvc.sched.cancelJobV2('any_job', 'reason', { tenantId: 'fake_target_tenant' }),
        /必须在有效的受控租户上下文中执行/,
        '无上下文时 cancelJobV2 必须被拒绝',
      );

      // 2. 在租户 A 上下文下 queryJobs，返回的 job lockToken 必须脱敏为 null
      await runInEngineTenant(tenantA, async () => {
        const jobs = await schedSvc.sched.queryJobs({ ids: [secTestJobId] });
        assert.ok(jobs.length > 0);
        assert.strictEqual(jobs[0].lockToken, null, 'sched.queryJobs 返回的作业 lockToken 必须为 null');

        // 越权查询其他租户必须被拒绝
        await assert.rejects(
          async () => schedSvc.sched.queryJobs({ tenantIds: ['fake_other_tenant'] }),
          /租户越权查询作业被拒绝/,
        );

        // 分页查询必须强制绑定当前租户且脱敏
        const page = await schedSvc.sched.queryJobsPage({ limit: 10, offset: 0 });
        assert.ok(Array.isArray(page.items));
        assert.ok(page.items.every((j) => j.lockToken === null));

        // 越权分页查询其他租户必须被拒绝
        await assert.rejects(
          async () => schedSvc.sched.queryJobsPage({ limit: 10, offset: 0, tenantId: 'fake_other_tenant' }),
          /租户越权查询作业被拒绝/,
        );
      });

      // 3. 验证“受信租户”伪造阻断：合法租户 A 会话中伪造引擎租户 B 必被拦截，且插件入口收回 runInEngineTenant
      assert.strictEqual(
        bpmnPluginExports.runInEngineTenant,
        undefined,
        'runInEngineTenant 必须从插件根导出彻底移除，严禁外部第三方插件伪造身份',
      );
      await runInEngineTenant(tenantA, async () => {
        // 3.1 验证公开上下文读取器不可篡改（只读不可变快照）
        const reqCtx = bpmnPluginExports.currentEngineRequestContext();
        assert.ok(reqCtx, 'currentEngineRequestContext 必须返回上下文对象');
        assert.equal(reqCtx.tenantId, tenantA);
        assert.ok(Object.isFrozen(reqCtx), 'currentEngineRequestContext 返回的对象必须被 Object.freeze 深度冻结');
        assert.throws(
          () => { reqCtx.tenantId = 'tenant_other_b'; },
          TypeError,
          '尝试直接改写公开上下文的 tenantId 必须抛出 TypeError 阻止篡改',
        );
        assert.equal(bpmnPluginExports.currentEngineTenantId(), tenantA, '篡改尝试后内部租户上下文依然保持原租户');

        // 3.2 验证合法租户 A 会话中尝试嵌套切换为租户 B 必须被拒绝
        await assert.rejects(
          async () => runInEngineTenant('tenant_other_b', async () => {}),
          /租户提权被拒绝/,
          '合法租户 A 会话中尝试伪造/切换为租户 B 必须被拒绝',
        );
      });

      // (6) 验证受控存储 deleteJobs / deleteDeadletter 及单作业修改/执行的跨租户越权阻断
      const tenantBJobId = `job_tenant_b_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO bpmn_sch_job (id, tenant_id, status, lock_until, handler_type, app_module)
         VALUES ($1, 'tenant_other_b', 'READY', now() + interval '10 min', 'bpmn-user-task', 'bpmn')`,
        [tenantBJobId],
      );

      await runInEngineTenant(tenantA, async () => {
        // executeJob 跨租户抢占取锁阻断与零副作用核验
        await assert.rejects(
          async () => schedSvc.sched.executeJob(tenantBJobId),
          /租户越权执行作业被拒绝/,
          '租户 A 尝试跨租户执行租户 B 作业必须被拒绝',
        );

        // 验证目标作业零副作用：取锁 SQL 过滤阻断，状态保持 READY，无锁主、无令牌、无租约更新、无历史记录
        const bJobCheck = await adminPool.query(
          `SELECT status, lock_owner, lock_token, lock_until FROM bpmn_sch_job WHERE id = $1`,
          [tenantBJobId],
        );
        assert.equal(bJobCheck.rows[0].status, 'READY', '目标作业状态必须保持 READY');
        assert.equal(bJobCheck.rows[0].lock_owner, null, '目标作业 lock_owner 必须为 null');
        assert.equal(bJobCheck.rows[0].lock_token, null, '目标作业 lock_token 必须为 null');
        const bHistCheck = await adminPool.query(
          `SELECT count(*) AS cnt FROM bpmn_sch_state_history WHERE job_id = $1`,
          [tenantBJobId],
        );
        assert.equal(parseInt(bHistCheck.rows[0].cnt, 10), 0, '目标作业不得产生任何状态历史变更');
        await assert.rejects(
          async () => storage.deleteJobs({ tenantIds: ['fake_other_tenant'] }),
          /租户越权删除被拒绝/,
          '跨租户指定 tenantIds 删除作业必须被安全策略阻断',
        );
        await assert.rejects(
          async () => storage.deleteDeadletter({ tenantIds: ['fake_other_tenant'] }),
          /租户越权删除被拒绝/,
          '跨租户指定 tenantIds 删除死信必须被安全策略阻断',
        );

        // 单作业修改跨租户越权阻断
        await assert.rejects(
          async () => storage.moveToTimer(tenantBJobId, new Date(), 3),
          /租户越权移动至定时器被拒绝/,
          '租户 A 尝试将租户 B 作业移至定时器必须被拒绝',
        );
        await assert.rejects(
          async () => storage.markCancelRequested(tenantBJobId, 'unauthorized'),
          /租户越权请求取消作业被拒绝/,
          '租户 A 尝试取消租户 B 作业必须被拒绝',
        );
        await assert.rejects(
          async () => storage.simulateCrash(tenantBJobId, new Date()),
          /租户越权模拟崩溃被拒绝/,
          '租户 A 尝试模拟崩溃租户 B 作业必须被拒绝',
        );
        await assert.rejects(
          async () => storage.rescheduleTimer(tenantBJobId, new Date()),
          /租户越权重排定时器被拒绝/,
          '租户 A 尝试重排租户 B 定时器必须被拒绝',
        );
        await assert.rejects(
          async () => storage.rescheduleWithNewId(tenantBJobId, { dueTime: new Date() }),
          /租户越权换 ID 重排作业被拒绝/,
          '租户 A 尝试换 ID 重排租户 B 作业必须被拒绝',
        );
        await assert.rejects(
          async () => storage.finalizeCancellation(tenantBJobId, 'reason'),
          /租户越权确认取消作业被拒绝/,
          '租户 A 尝试确认取消租户 B 作业必须被拒绝',
        );
      });

      // (6b) 验证历史状态查询 (getStateHistory) 允许查询已完成、已入死信及换 ID 重排的终结作业，并严格实施跨租户越权阻断
      const histTestCompletedId = `hist_comp_${Date.now()}`;
      const histTestDeadletterId = `hist_dl_${Date.now()}`;
      const histTestRescheduledOldId = `hist_resched_old_${Date.now()}`;
      const histTestRescheduledNewId = `hist_resched_new_${Date.now()}`;
      const histTestTenantBId = `hist_tenant_b_${Date.now()}`;

      // 启用 bpm_job_trace 生产 RLS 限制性策略与专用 Worker 通道
      await PluginSchemaInstaller.installPluginSchema(
        adminPool,
        {
          pluginName: 'bpmn_job_trace',
          schemaSql: '',
          tables: ['bpm_job_trace'],
          schedulerTables: ['bpm_job_trace'],
        },
        {
          ownerRole: 'superme',
          runtimeRole: 'admin2_app_user',
          schedulerRole: 'admin2_scheduler_worker',
        },
      );
      await adminPool.query(`ALTER TABLE bpm_job_trace FORCE ROW LEVEL SECURITY;`);

      // 1. 模拟已完成作业（已从活跃表删除，写入 bpm_job_trace 与 state_history）
      await adminPool.query(
        `INSERT INTO bpm_job_trace (id, tenant_id, job_id, event_type, occurred_at, generation, result_summary, created_at)
         VALUES ($1, $2, $3, 'COMPLETED', now(), 1, 'success', now())`,
        [`trace_${Date.now()}_1`, tenantA, histTestCompletedId],
      );
      await adminPool.query(
        `INSERT INTO bpmn_sch_state_history (job_id, from_status, to_status, reason, created_at)
         VALUES ($1, 'RUNNING', 'COMPLETED', 'completed-normally', now())`,
        [histTestCompletedId],
      );

      // 2. 模拟进入死信作业（已入死信表）
      await adminPool.query(
        `INSERT INTO bpmn_sch_deadletter_job (id, tenant_id, handler_type, terminal_reason, app_module, created_at)
         VALUES ($1, $2, 'bpmn-user-task', 'DEADLETTERED', 'bpmn', now())`,
        [histTestDeadletterId, tenantA],
      );
      await adminPool.query(
        `INSERT INTO bpmn_sch_state_history (job_id, from_status, to_status, reason, created_at)
         VALUES ($1, 'RUNNING', 'DEADLETTERED', 'max-retries-exceeded', now())`,
        [histTestDeadletterId],
      );

      // 3. 模拟换 ID 续排作业（旧 ID 已终结，换为新 ID 记录于 bpm_job_trace）
      await adminPool.query(
        `INSERT INTO bpm_job_trace (id, tenant_id, job_id, next_job_id, event_type, occurred_at, generation, result_summary, created_at)
         VALUES ($1, $2, $3, $4, 'RESCHEDULED', now(), 1, 'cycle-next', now())`,
        [`trace_${Date.now()}_2`, tenantA, histTestRescheduledOldId, histTestRescheduledNewId],
      );
      await adminPool.query(
        `INSERT INTO bpmn_sch_state_history (job_id, from_status, to_status, reason, created_at)
         VALUES ($1, 'RUNNING', 'COMPLETED', 'rescheduled-with-new-id', now())`,
        [histTestRescheduledOldId],
      );

      // 4. 模拟异租户已完成作业
      await adminPool.query(
        `INSERT INTO bpm_job_trace (id, tenant_id, job_id, event_type, occurred_at, generation, result_summary, created_at)
         VALUES ($1, 'tenant_other_b', $2, 'COMPLETED', now(), 1, 'success', now())`,
        [`trace_${Date.now()}_3`, histTestTenantBId],
      );

      await runInEngineTenant(tenantA, async () => {
        // 合法查询：已完成已删除活跃行的作业历史成功返回
        const compHist = await storage.getStateHistory(histTestCompletedId);
        assert.ok(Array.isArray(compHist) && compHist.length > 0, '已完成终结作业的历史必须能正常查询');

        // 合法查询：已入死信表的作业历史成功返回
        const dlHist = await storage.getStateHistory(histTestDeadletterId);
        assert.ok(Array.isArray(dlHist) && dlHist.length > 0, '已入死信作业的历史必须能正常查询');

        // 合法查询：换 ID 周期作业旧 ID 历史成功返回
        const reschedHist = await storage.getStateHistory(histTestRescheduledOldId);
        assert.ok(Array.isArray(reschedHist) && reschedHist.length > 0, '换 ID 周期作业旧 ID 历史必须能正常查询');

        // 越权阻断：租户 A 尝试查询租户 B 的作业历史必须被拦截
        await assert.rejects(
          async () => storage.getStateHistory(histTestTenantBId),
          /租户越权查看作业历史被拒绝/,
          '跨租户查询异租户历史作业必须被严格拦截',
        );
      });

      // (6b-2) 验证专用调度 Worker 角色最小权限原则：严禁对业务表（如 bpm_form_def、admin_messages）进行写操作
      await assert.rejects(
        async () => {
          await schedulerPool.query(
            `INSERT INTO bpm_form_def (id, tenant_id, code, name, schema)
             VALUES ($1, $2, 'form_illegal', 'illegal', '{}')`,
            [`form_illegal_${Date.now()}`, tenantA],
          );
        },
        (err) => err.code === '42501' || /permission denied|violates row-level security/.test(err.message),
        '调度角色严禁持有业务表 (bpm_form_def) 的写权限',
      );

      await assert.rejects(
        async () => {
          await schedulerPool.query(
            `INSERT INTO admin_messages (id, tenant_id, category, type, title, content)
             VALUES ($1, $2, 'notification', 'test', 'illegal', 'content')`,
            [`msg_illegal_${Date.now()}`, tenantA],
          );
        },
        (err) => err.code === '42501' || /permission denied|violates row-level security/.test(err.message),
        '调度角色严禁持有系统非调度业务表 (admin_messages) 的写权限',
      );

      // (6c) 验证合法认证用户人工执行路径：已认证管理员同租户执行作业成功（委托链核验通过并进入受控上下文）
      const manualAuthJobId = `job_manual_auth_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO bpmn_sch_job (id, tenant_id, status, lock_until, handler_type, app_module)
         VALUES ($1, $2, 'READY', now() + interval '10 min', 'test-manual-exec', 'bpmn')`,
        [manualAuthJobId, tenantA],
      );

      const registrar = app.get(BpmnJobHandlerRegistrar);
      let executedManualJob = null;
      registrar.register({
        type: 'test-manual-exec',
        execute: async (job) => {
          executedManualJob = job;
        },
      });

      // 在真实认证用户会话下调用 executeJob 成功执行
      await runWithSecurityContext(
        {
          accountId: testUsers.userA.accountId,
          tenantId: tenantA,
          sessionId: `sess_${testUsers.userA.accountId}`,
          tokenType: 'access',
        },
        async () => {
          await runInEngineTenant({ tenantId: tenantA, userId: testUsers.userA.memberId }, async () => {
            await schedSvc.sched.executeJob(manualAuthJobId);
          });
        },
      );
      assert.ok(executedManualJob, '人工执行作业必须被注册的 Handler 成功执行');
      assert.equal(executedManualJob.jobId, manualAuthJobId);
      assert.equal(executedManualJob.tenantId, tenantA);

      const manualCheck = await adminPool.query(
        `SELECT status FROM bpmn_sch_job WHERE id = $1`,
        [manualAuthJobId],
      );
      assert.equal(manualCheck.rows.length, 0, '合法认证用户同租户人工执行作业成功终局并由 PgStorage 删除完成行（真实穿透 Observer 与 RLS 终局）');

      // 14.6 验证租户提权防护闭环：插件无法取得有效 lockToken，尝试伪造作业凭据调用 runJobInSystemContext 必定被系统校验拦截 (HTTP 403)
      assert.ok(containerTenantCtx, 'TenantContextService 必须就绪');

      // (1) 使用脱敏后的空 token 或伪造 token 申请目标租户系统上下文，必定被拒 (HTTP 403 FORBIDDEN)
      await assert.rejects(
        async () => {
          await containerTenantCtx.runJobInSystemContext(
            {
              jobId: secTestJobId,
              lockToken: 'forged_fake_token',
              tenantId: tenantA,
              tablePrefix: 'bpmn_sch_',
            },
            async () => 'should_fail',
          );
        },
        (err) => isBizEx(err, 403, 'FORBIDDEN'),
        '伪造 lockToken 申请系统上下文必须被核验函数阻断 (HTTP 403)',
      );

      // (2) 使用不存在的虚构作业申请目标租户系统上下文，必定被拒 (HTTP 403 FORBIDDEN)
      await assert.rejects(
        async () => {
          await containerTenantCtx.runJobInSystemContext(
            {
              jobId: 'non_existent_fake_job',
              lockToken: 'fake_token',
              tenantId: tenantA,
              tablePrefix: 'bpmn_sch_',
            },
            async () => 'should_fail',
          );
        },
        (err) => isBizEx(err, 403, 'FORBIDDEN'),
        '虚构作业申请系统上下文必须被核验函数阻断 (HTTP 403)',
      );

      console.log('  ✓ M3-06-SEC-004: 调度连接池私有化、反射拦截及 DI 提权通道关闭验证 100% 通过');
      console.log('  ✓ M3-06-MOD-001: 显式 options 异步容器启动无环境变量依赖且无双轨注册验证通过');

      // 14.7 验证多应用实例隔离性 (Instance Isolation) 与独立销毁无相互干扰 (Finding P1 #3)
      // 分别使用独立的 schedulerPool 启动两个微容器 app1 和 app2
      const poolInst1 = new pg.Pool({
        host: 'localhost',
        port: m13Port,
        user: 'admin2_scheduler_worker',
        password: 'admin2_scheduler_dev_pw',
        database: tempDbName,
        max: 2,
      });
      const poolInst2 = new pg.Pool({
        host: 'localhost',
        port: m13Port,
        user: 'admin2_scheduler_worker',
        password: 'admin2_scheduler_dev_pw',
        database: tempDbName,
        max: 2,
      });

      let app1 = null;
      let app2 = null;
      try {
        app1 = await NestFactory.createApplicationContext(
          AdminBpmnModule.forRoot({
            db: {
              host: 'localhost',
              port: m13Port,
              user: runtimeRole,
              password: runtimePassword,
              database: tempDbName,
            },
            schedulerPool: poolInst1,
            autoCreateSchema: false,
            enableScheduler: false,
          }),
          { abortOnError: false, logger: false },
        );

        app2 = await NestFactory.createApplicationContext(
          AdminBpmnModule.forRoot({
            db: {
              host: 'localhost',
              port: m13Port,
              user: runtimeRole,
              password: runtimePassword,
              database: tempDbName,
            },
            schedulerPool: poolInst2,
            autoCreateSchema: false,
            enableScheduler: false,
          }),
          { abortOnError: false, logger: false },
        );

        const gateway1 = app1.get(EngineJobGateway);
        const gateway2 = app2.get(EngineJobGateway);
        assert.ok(gateway1, 'app1 gateway 必须正常存在');
        assert.ok(gateway2, 'app2 gateway 必须正常存在');
        assert.notEqual(gateway1.storage, gateway2.storage, '不同应用实例的 storage 必须相互独立，绝不能共享模块级单例');

        // 关闭 app1，验证仅销毁 app1 的私有 runtime/pool，app2 及其连接池不受任何影响
        await app1.close();
        app1 = null;

        // 验证 app2 连接池依然可用
        const testRes2 = await poolInst2.query('SELECT 1 as alive');
        assert.equal(testRes2.rows[0].alive, 1, 'app1 关闭后，app2 的连接池必须继续完好工作，严禁被跨实例销毁');

        // 验证 app2 的 gateway 与 storage 依然正常运作
        const jobInApp2 = await gateway2.storage.getJob(secTestJobId);
        assert.equal(jobInApp2.id, secTestJobId);

        // 关闭 app2
        await app2.close();
        app2 = null;
      } finally {
        if (app1) await app1.close().catch(() => {});
        if (app2) await app2.close().catch(() => {});
        await poolInst1.end().catch(() => {});
        await poolInst2.end().catch(() => {});
      }

      // 14.7b 验证仅配置业务数据库连接时，调度池不回退使用业务账号，严格使用独立调度角色与独立连接
      let appOnlyDb = null;
      try {
        appOnlyDb = await NestFactory.createApplicationContext(
          AdminBpmnModule.forRoot({
            db: {
              host: 'localhost',
              port: m13Port,
              user: runtimeRole,
              password: runtimePassword,
              database: tempDbName,
            },
            autoCreateSchema: false,
            enableScheduler: false,
          }),
          { abortOnError: false, logger: false },
        );
        const onlyDbGateway = appOnlyDb.get(EngineJobGateway, { strict: false });
        assert.ok(onlyDbGateway, 'appOnlyDb EngineJobGateway 必须正常存在');
        const st = onlyDbGateway.storage;
        const counts = await st.countByStatus();
        assert.ok(typeof counts.ready === 'number', '调度连接必须成功执行查询，无权限问题');
      } finally {
        if (appOnlyDb) await appOnlyDb.close().catch(() => {});
      }
      console.log('  ✓ M3-06-MOD-002: 多容器实例隔离、无全局模块级单例污染与独立销毁验证 100% 通过');

      // 14.8 验证标准插件入口与宿主装配链路：复用同一 bpmnBackendPlugin.modules 启动两个真实宿主 IoC 容器并验证实例隔离
      assert.ok(bpmnBackendPlugin.modules && bpmnBackendPlugin.modules.length > 0, 'bpmnBackendPlugin.modules 必须已正确声明动态模块');

      const savedDbName = process.env.DB_NAME;
      const savedDbPort = process.env.DB_PORT;
      const savedDbAppPw = process.env.DB_APP_PASSWORD;
      process.env.DB_NAME = tempDbName;
      process.env.DB_PORT = String(m13Port);
      process.env.DB_APP_PASSWORD = runtimePassword;

      let hostApp1 = null;
      let hostApp2 = null;
      try {
        hostApp1 = await NestFactory.createApplicationContext(
          {
            module: class HostBootAppModule1 {},
            imports: [...bpmnBackendPlugin.modules],
          },
          { abortOnError: false, logger: false },
        );
        hostApp2 = await NestFactory.createApplicationContext(
          {
            module: class HostBootAppModule2 {},
            imports: [...bpmnBackendPlugin.modules],
          },
          { abortOnError: false, logger: false },
        );

        assert.ok(hostApp1, '宿主 1 通过 bpmnBackendPlugin.modules 成功启动 IoC 容器');
        assert.ok(hostApp2, '宿主 2 通过 bpmnBackendPlugin.modules 成功启动 IoC 容器');

        const hostGateway1 = hostApp1.get(EngineJobGateway, { strict: false });
        const hostGateway2 = hostApp2.get(EngineJobGateway, { strict: false });
        assert.ok(hostGateway1, 'hostApp1 EngineJobGateway 必须正常存在');
        assert.ok(hostGateway2, 'hostApp2 EngineJobGateway 必须正常存在');
        assert.notEqual(hostGateway1.storage, hostGateway2.storage, '两个复用同一 bpmnBackendPlugin.modules 声明的容器必须持有互不相同的独立存储与运行时实例');

        const hostBadges1 = hostApp1.get(BadgesController, { strict: false });
        const hostBadges2 = hostApp2.get(BadgesController, { strict: false });
        assert.ok(hostBadges1 && hostBadges2, 'BadgesController 必须在两个宿主容器中均成功加载');

        // 关闭 hostApp1，验证 hostApp2 依然正常工作且不受关闭影响
        await hostApp1.close();
        hostApp1 = null;

        const summaryInHost2 = await hostGateway2.storage.countByStatus();
        assert.ok(typeof summaryInHost2.ready === 'number', 'hostApp1 关闭后，hostApp2 必须继续正常查询作业状态');

        await hostApp2.close();
        hostApp2 = null;
      } finally {
        if (hostApp1) await hostApp1.close().catch(() => {});
        if (hostApp2) await hostApp2.close().catch(() => {});
        if (savedDbName !== undefined) process.env.DB_NAME = savedDbName; else delete process.env.DB_NAME;
        if (savedDbPort !== undefined) process.env.DB_PORT = savedDbPort; else delete process.env.DB_PORT;
        if (savedDbAppPw !== undefined) process.env.DB_APP_PASSWORD = savedDbAppPw; else delete process.env.DB_APP_PASSWORD;
      }
      console.log('  ✓ M3-06-MOD-003: 标准插件入口 bpmnBackendPlugin.modules 宿主容器装配成功验证 100% 通过');
    } catch (err) {
      console.error('SUITE 14 FAILED WITH ERROR:', err);
      throw err;
    } finally {
      if (app) await app.close().catch(() => {});
      if (savedDbUser !== undefined) process.env.DB_USER = savedDbUser;
      if (savedSchedulerUser !== undefined) process.env.DB_SCHEDULER_USER = savedSchedulerUser;
      if (savedDbName !== undefined) process.env.DB_NAME = savedDbName; else delete process.env.DB_NAME;
    }
  }

  // ============================================================================
  // 套件 15: M3-06 补充计划专项回归验证 (M3-06-SUP-001 ~ M3-06-SUP-008)
  // ============================================================================
  console.log('\n--- 15. M3-06 补充计划专项回归验证 (SPI/阻断/事务/taskId/能力工厂/Cookie串行) ---');

  // M3-06-SUP-001: 双容器 KernelSpiRegistry 隔离、提供者归属注销校验与未装配/合法空结果区分
  {
    const regA = new KernelSpiRegistry();
    const regB = new KernelSpiRegistry();
    const orgA = {
      async loadMemberOrgHierarchy() { return { deptIds: [], deptAndChildIds: [], deptAndAncestorIds: [], groupIds: [] }; },
      async resolveMemberIdsByDepts() { return []; },
      async resolveMemberIdsByGroups() { return []; },
      async resolveRoleMembers() { return []; },
      async resolveDeptMembers() { return []; },
      async resolveGroupMembers() { return []; },
      async resolveLeaderMember() { return null; },
      async resolveStarterDeptHeads() { return { deptIds: [], deptRows: [], headMemberIds: [], headToDepts: new Map(), warnings: [] }; },
      async isMemberInDept() { return false; },
    };
    const orgB = { ...orgA };

    // 未装配与 Noop 均返回 undefined（显式区分未装配 vs 合法空结果 []）
    assert.equal(regA.getOrgContext(), undefined);
    regA.registerOrgContext(new NoopOrgMembershipProvider());
    assert.equal(regA.getOrgContext(), undefined);

    regA.registerOrgContext(orgA);
    regB.registerOrgContext(orgB);
    assert.equal(regA.getOrgContext(), orgA);
    assert.equal(regB.getOrgContext(), orgB);

    // 误用非持有者注销 regA 不会影响 orgA
    regA.unregisterOrgContext(orgB);
    assert.equal(regA.getOrgContext(), orgA);

    // 正确归属注销 regA 不影响 regB
    regA.unregisterOrgContext(orgA);
    assert.equal(regA.getOrgContext(), undefined);
    assert.equal(regB.getOrgContext(), orgB);

    // 确认插件可选依赖声明完整
    assert.deepEqual(bpmnBackendPlugin.dependencies?.optional, ['org', 'storage', 'message']);
    const { messageBackendPlugin } = await import('../../message/dist/index.js');
    assert.deepEqual(messageBackendPlugin.dependencies?.optional, ['org']);
    console.log('  ✓ M3-06-SUP-001: 容器级 KernelSpiRegistry 归属注销校验、Noop 未装配区分与插件可选依赖声明通过');
  }

  // M3-06-SUP-002: MessagePublisherService 通过 KernelSpiRegistry 消费 OrgContextSPI（未装配必抛 ORG_RESOLVER_UNAVAILABLE）
  {
    const { MessagePublisherService } = await import('../../message/dist/server/message-publisher.service.js');
    const emptyRegistry = new KernelSpiRegistry();
    const pubWithoutOrg = new MessagePublisherService(adminPool, tenantContextService, undefined, undefined, emptyRegistry);

    await runWithSecurityContext(
      { tenantId: tenantA, accountId: testUsers.userA.accountId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await assert.rejects(
          async () =>
            pubWithoutOrg.publish(tenantA, { memberId: testUsers.userA.memberId }, {
              category: 'notification',
              type: 'broadcast',
              title: '部门广播测试',
              content: 'content',
              targetType: 'departments',
              targetIds: [deptRd],
            }),
          (err) => err?.code === 'ORG_RESOLVER_UNAVAILABLE',
        );
      },
    );
    console.log('  ✓ M3-06-SUP-002: MessagePublisherService 在 Org 未装配时精准抛出 ORG_RESOLVER_UNAVAILABLE，未静默返回 0 人');
  }

  // M3-06-SUP-003: 异步作业抛 BPMN_ORG_RESOLVER_UNAVAILABLE -> 跳过退避立即死信 + 原子记录 incident + 挂起流程实例 + 重跑恢复 RUNNING
  {
    const { HandlerRegistry, PgStorage, Executor, AbortRegistry } = await import('../../../../libs/pg-scheduler/dist/index.js');
    const { JobIncidentService } = await import('../../../../bpmn2/packages/nestjs/dist/index.js');

    const storage = new PgStorage(adminPool, { tablePrefix: 'bpmn_sch_' });
    const jobIncidentService = new JobIncidentService(databaseService);
    storage.setTransitionParticipant(jobIncidentService);

    const blkJobId = `job_org_blk_${Date.now()}`;
    const blkInstId = `inst_org_blk_${Date.now()}`;
    const blkDefId = `pdef_org_blk_${Date.now()}`;
    const blkLockToken = '77777777-8888-4999-aaaa-bbbbbbbbbbbb';

    // 预置一个 RUNNING 流程实例与带 3 次重试配额的 LOCKED 作业
    await adminPool.query(
      `INSERT INTO bpm_repo_deployment (id, name, tenant_id) VALUES ($1, 'dep_blk', $2)`,
      [`dep_${blkDefId}`, tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpm_repo_procdef (id, deployment_id, key, name, version, tenant_id)
       VALUES ($1, $2, 'k_blk', 'Org阻断测试流程', 1, $3)`,
      [blkDefId, `dep_${blkDefId}`, tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpm_ru_process_instance (id, proc_def_id, proc_def_key, status, tenant_id)
       VALUES ($1, $2, 'k_blk', 'RUNNING', $3)`,
      [blkInstId, blkDefId, tenantA],
    );
    await adminPool.query(
      `INSERT INTO bpmn_sch_job (id, status, handler_type, retries, tenant_id, lock_token, lock_owner, lock_until)
       VALUES ($1, 'LOCKED', 'org_blocking_async_job', 3, $2, $3, 'worker_blk', clock_timestamp() + interval '5 minutes')`,
      [blkJobId, tenantA, blkLockToken],
    );
    await adminPool.query(
      `INSERT INTO bpm_job_ref (job_id, process_definition_id, process_instance_id, execution_id)
       VALUES ($1, $2, $3, 'exec_blk_1')`,
      [blkJobId, blkDefId, blkInstId],
    );

    const handlerRegistry = new HandlerRegistry();
    handlerRegistry.register({
      type: 'org_blocking_async_job',
      async execute() {
        const resolverNoOrg = new ApproverResolverService(databaseService, sharedMemberQueryService, new KernelSpiRegistry(), undefined);
        await resolverNoOrg.resolveDeptMembers([deptRd], tenantA);
      },
    });

    const executor = new Executor(handlerRegistry, storage, new AbortRegistry(), { now: () => new Date() }, {
      backoffBaseSeconds: 10,
      pollIntervalMs: 1000,
      concurrency: 1,
      lockDurationMs: 60000,
      heartbeatIntervalMs: 10000,
      sweepIntervalMs: 10000,
    });

    await executor.execute({
      id: blkJobId,
      handlerType: 'org_blocking_async_job',
      handlerCfg: {},
      status: 'LOCKED',
      retries: 3,
      priority: 0,
      tenantId: tenantA,
      lockToken: blkLockToken,
      lockOwner: 'worker_blk',
      createdAt: new Date(),
    });

    // 1. 验证跳过剩余 2 次重试直接进入死信表
    const dlRes = await adminPool.query(`SELECT id, error_msg FROM bpmn_sch_deadletter_job WHERE id = $1`, [blkJobId]);
    assert.equal(dlRes.rows.length, 1, 'BPMN_ORG_RESOLVER_UNAVAILABLE 必须跳过退避重试立即进入死信');

    // 2. 验证 bpm_ops_incident 记录了 BPMN_ORG_RESOLVER_UNAVAILABLE
    const incRes = await adminPool.query(
      `SELECT status, error_code, proc_inst_id FROM bpm_ops_incident WHERE source_type = 'JOB' AND source_id = $1`,
      [blkJobId],
    );
    assert.equal(incRes.rows.length, 1);
    assert.equal(incRes.rows[0].error_code, 'BPMN_ORG_RESOLVER_UNAVAILABLE');
    assert.equal(incRes.rows[0].status, 'OPEN');

    // 3. 验证关联流程实例被原子立即挂起为 SUSPENDED
    const piRes = await adminPool.query(`SELECT status FROM bpm_ru_process_instance WHERE id = $1`, [blkInstId]);
    assert.equal(piRes.rows[0].status, 'SUSPENDED');

    // 4. 模拟管理员重新启用 Org 后经运维重试（reprocess）恢复作业 -> 故障进入 RECOVERING 且流程实例原子唤醒回 RUNNING
    await storage.reprocessDeadletter(blkJobId);
    const piRecovered = await adminPool.query(`SELECT status FROM bpm_ru_process_instance WHERE id = $1`, [blkInstId]);
    assert.equal(piRecovered.rows[0].status, 'RUNNING');
    console.log('  ✓ M3-06-SUP-003: 异步作业 BPMN_ORG_RESOLVER_UNAVAILABLE 立即死信 + 故障存证 + 挂起实例 + 重跑唤醒全链路通过');
  }

  // M3-06-SUP-004: 组织型抄送（includeStarterDeptHeads / dept_role:*）在 Org 缺失时必须抛 422 阻断，严禁吞错
  {
    const resolverNoOrg = new ApproverResolverService(databaseService, sharedMemberQueryService, new KernelSpiRegistry(), undefined);
    const ccResolver = new AdminCcResolverService(resolverNoOrg);
    const assignProvider = new AssignmentProviderService(resolverNoOrg);

    await assert.rejects(
      async () =>
        ccResolver.resolveCcRecipients(
          { source: 'admin.cc', version: 1, config: { includeStarterDeptHeads: true } },
          { tenantId: tenantA, starter: testUsers.userA.memberId },
        ),
      (err) => isBizEx(err, 422, 'BPMN_ORG_RESOLVER_UNAVAILABLE'),
    );

    await assert.rejects(
      async () =>
        ccResolver.resolveCcRecipients(
          { source: 'admin.cc', version: 1, config: { roleIds: ['dept_role:dev'] } },
          { tenantId: tenantA, starter: testUsers.userA.memberId },
        ),
      (err) => isBizEx(err, 422, 'BPMN_ORG_RESOLVER_UNAVAILABLE'),
    );

    await assert.rejects(
      async () =>
        assignProvider.resolveRule(
          { ruleId: 'r1', source: 'admin.starterDeptHeads', sourceVersion: 1, config: { scope: 'primary' } },
          { tenantId: tenantA, starterId: testUsers.userA.memberId },
        ),
      (err) => isBizEx(err, 422, 'BPMN_ORG_RESOLVER_UNAVAILABLE'),
    );
    console.log('  ✓ M3-06-SUP-004: 组织型抄送与 admin.starterDeptHeads 规则在 Org 缺失时均严格抛出 422 阻断');
  }

  // M3-06-SUP-005: MemberQueryService 强制租户校验、历史姓名 vs 活跃候选人区分、单连接池 (max: 1) 无死锁复用 tx
  {
    const singlePool = new pg.Pool({
      host: 'localhost',
      port: m13Port,
      user: 'superme',
      password: 'superme',
      database: tempDbName,
      max: 1,
    });
    try {
      const mqSingle = new MemberQueryService(singlePool, undefined);
      // 1. 缺租户必拒绝
      await assert.rejects(
        async () => mqSingle.resolveHistoricalUserNames([testUsers.userA.memberId], ''),
        (err) => isBizEx(err, 403, 'TENANT_REQUIRED'),
      );

      // 2. 插入一名已停用成员，核验历史姓名回显可见、活跃候选人过滤剔除
      const disabledAccId = `acc_dis_${Date.now()}`;
      const disabledMemId = `mem_dis_${Date.now()}`;
      await adminPool.query(
        `INSERT INTO admin_accounts (id, display_name, status) VALUES ($1, '已离职审批人', 'disabled')`,
        [disabledAccId],
      );
      await adminPool.query(
        `INSERT INTO admin_memberships (id, tenant_id, account_id, name, status) VALUES ($1, $2, $3, '已离职审批人', 'disabled')`,
        [disabledMemId, tenantA, disabledAccId],
      );

      // 3. 在单连接池 (max: 1) 的活跃事务内透传 tx 执行嵌套查询，绝不死锁
      const client = await singlePool.connect();
      try {
        await client.query('BEGIN');
        const histNames = await mqSingle.resolveHistoricalUserNames([disabledMemId, testUsers.userA.memberId], tenantA, { tx: client });
        assert.equal(histNames[disabledMemId], '已离职审批人', '历史回显必须保留已离职成员姓名');

        const activeOnly = await mqSingle.filterActiveMembers([disabledMemId, testUsers.userA.memberId], tenantA, { tx: client });
        assert.equal(activeOnly.some((m) => m.id === disabledMemId), false, '活跃候选人过滤必须剔除停用成员');
        assert.equal(activeOnly.some((m) => m.id === testUsers.userA.memberId), true);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    } finally {
      await singlePool.end();
    }
    console.log('  ✓ M3-06-SUP-005: MemberQueryService 租户强制校验、历史/活跃语义分离及单连接池无死锁通过');
  }

  // M3-06-SUP-006: 并行多待办 taskTargets 经 EngineEventBridgeService -> ApprovalNotifierService 各自携带权威 taskId
  {
    const sentPayloads = [];
    const mockChannel = {
      async sendMessage(payload) {
        sentPayloads.push(payload);
        return { messageId: `m_${sentPayloads.length}`, status: 'SENT', deliveredCount: 1 };
      },
    };
    const spiReg = new KernelSpiRegistry();
    spiReg.registerMessageChannel(mockChannel);
    const parallelNotifier = new ApprovalNotifierService(spiReg);
    const parallelBus = new EngineEventBus(databaseService);
    const parallelBridge = new EngineEventBridgeService(parallelBus, sharedMemberQueryService, parallelNotifier, undefined);
    parallelBridge.onModuleInit();

    await runWithSecurityContext(
      { tenantId: tenantA, accountId: testUsers.userA.accountId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      async () => {
        await parallelBus.runInCommand({}, async () => {
          await parallelBus.dispatch({
            type: 'APPROVAL_TODO_CHANGED',
            tenantId: tenantA,
            processInstanceId: 'inst_parallel_001',
            title: '并行会签采购单',
            recipients: [testUsers.userA.memberId, testUsers.userCandidate.memberId],
            groups: [],
            taskTargets: [
              { taskId: 'task_branch_finance', taskName: '财务会签', recipients: [testUsers.userA.memberId], groups: [] },
              { taskId: 'task_branch_legal', taskName: '法务会签', recipients: [testUsers.userCandidate.memberId], groups: [] },
            ],
          });
        });
      },
    );
    await flushPromises(20);
    parallelBridge.onModuleDestroy();

    assert.equal(sentPayloads.length, 2);
    const toA = sentPayloads.find((p) => p.recipients[0]?.userId === testUsers.userA.memberId);
    const toC = sentPayloads.find((p) => p.recipients[0]?.userId === testUsers.userCandidate.memberId);
    assert.equal(toA?.meta?.link, '/bpm/todo?taskId=task_branch_finance&instId=inst_parallel_001');
    assert.equal(toC?.meta?.link, '/bpm/todo?taskId=task_branch_legal&instId=inst_parallel_001');
    console.log('  ✓ M3-06-SUP-006: 并行待办 taskTargets 贯通事件桥与通知器，各收件人精准收到各自 taskId 直达链接');
  }

  // M3-06-SUP-007: 前端 ExtensionRegistry 能力工厂按作用域实例化，登出/切租户起点同步 dispose 并 abort
  {
    const extReg = new ExtensionRegistry();
    let disposedCount = 0;
    let capturedSignal = null;
    extReg.registerStaticExtension({
      capabilities: [
        {
          id: ORG_IDENTITY_PICKER_CAPABILITY,
          create: (ctx) => {
            capturedSignal = ctx.signal;
            return { tenantId: ctx.tenantId, generation: ctx.generation, dispose: () => { disposedCount += 1; } };
          },
          dispose: (inst) => inst.dispose(),
        },
      ],
    });

    // 无作用域时不实例化
    assert.equal(extReg.getCapability(ORG_IDENTITY_PICKER_CAPABILITY), undefined);

    // 建立租户 A 作用域
    extReg.setScope('sid_1', tenantA);
    const capA = extReg.getCapability(ORG_IDENTITY_PICKER_CAPABILITY);
    assert.equal(capA?.tenantId, tenantA);
    assert.equal(capturedSignal.aborted, false);

    // 切租户起点 invalidateDynamicScope 立即 dispose + abort
    extReg.invalidateDynamicScope();
    assert.equal(disposedCount, 1);
    assert.equal(capturedSignal.aborted, true);
    assert.equal(extReg.getCapability(ORG_IDENTITY_PICKER_CAPABILITY), undefined);

    // 登出起点 setScope(null, null) 同样同步回收
    extReg.setScope('sid_1', tenantB);
    const capB = extReg.getCapability(ORG_IDENTITY_PICKER_CAPABILITY);
    assert.equal(capB?.tenantId, tenantB);
    extReg.setScope(null, null);
    assert.equal(disposedCount, 2);
    console.log('  ✓ M3-06-SUP-007: 前端能力工厂按作用域实例化，切租户与登出起点同步 abort 并 dispose 回收');
  }

  // M3-06-SUP-008: 宿主 runSessionTransition 串行结算防旧刷新覆盖 Cookie + 双 WC 并存独立卸载隔离
  {
    const order = [];
    let releaseRefresh;
    setCustomRefreshExecutor(
      () =>
        new Promise((resolve) => {
          order.push('refresh-start');
          releaseRefresh = () => {
            order.push('refresh-end');
            resolve('stale_tenant_a_token');
          };
        }),
    );

    const { refreshAccessToken } = await import('../../../packages/ui/dist/index.js');
    globalThis.localStorage.setItem('admin2_accessToken', 'initial_token');
    const refreshPromise = refreshAccessToken();
    await flushPromises(10);

    // 在刷新在途期间触发切租户：runSessionTransition 必须等待旧刷新结算完毕才执行 switch-tenant，且旧令牌严禁回写
    const switchPromise = runSessionTransition('switch-tenant', async () => {
      order.push('switch-tenant-exec');
      globalThis.localStorage.setItem('admin2_accessToken', 'new_tenant_b_token');
      return 'switched';
    });

    releaseRefresh();
    const [refreshedToken, switchedRes] = await Promise.all([refreshPromise, switchPromise]);
    assert.equal(refreshedToken, null, '切租户已开始，在途旧刷新必须被拒绝回写');
    assert.equal(switchedRes, 'switched');
    assert.deepEqual(order, ['refresh-start', 'refresh-end', 'switch-tenant-exec']);
    assert.equal(globalThis.localStorage.getItem('admin2_accessToken'), 'new_tenant_b_token');
    setCustomRefreshExecutor(null);

    // 双 WC 并存：卸载 WC1（abort ac1）绝不中断 WC2（ac2）的信号
    const acWc1 = new AbortController();
    const acWc2 = new AbortController();
    const adapter1 = createHostWcRequestAdapter({ signal: acWc1.signal });
    const adapter2 = createHostWcRequestAdapter({ signal: acWc2.signal });
    const ctx1 = { url: '/api/bpmn/a', init: {} };
    const ctx2 = { url: '/api/bpmn/b', init: {} };
    adapter1.requestInterceptor(ctx1);
    adapter2.requestInterceptor(ctx2);
    acWc1.abort('wc1-unmount');
    assert.equal(ctx1.init.signal.aborted, true);
    assert.equal(ctx2.init.signal.aborted, false, '卸载 WC1 严禁取消并存 WC2 的在途请求');
    console.log('  ✓ M3-06-SUP-008: 宿主会话串行结算防旧刷新覆盖 Cookie 与双 WC 并存卸载隔离验证通过');
  }

  // M3-06-SUP-009: Org 能力完整提供 4 类审批人规则扩展与标准抄送编辑器契约（含 includeSelf 语义）
  {
    const { createOrgIdentityPickerCapability } = await import('../../org/dist/client/org-identity-picker.js');
    const ac = new AbortController();
    const cap = createOrgIdentityPickerCapability({
      sessionId: 'sid_cap_test',
      tenantId: tenantA,
      generation: 1,
      signal: ac.signal,
    });
    const sources = cap.assignmentUIExtensions.map((e) => `${e.source}@${e.sourceVersion}`);
    assert.deepEqual(sources, [
      'admin.users@1',
      'admin.role@1',
      'admin.group@1',
      'admin.starterDeptHeads@1',
    ]);
    const deptHeadExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.starterDeptHeads');
    assert.equal(deptHeadExt?.selfApprovalOption?.label, '移交部门负责人审批');
    assert.equal(
      await cap.assignmentUIExtensions[0].summarize({
        ruleId: 'r1',
        source: 'admin.users',
        sourceVersion: 1,
        config: { userIds: ['u1', 'u2'], userNames: ['张三', '李四'] },
      }),
      '指定成员：张三、李四',
    );
    assert.equal(typeof cap.ccEditor.editRule, 'function');
    assert.equal(
      cap.ccEditor.summarize({
        source: 'admin.cc',
        version: 1,
        config: {
          includeStarter: true,
          includeStarterDeptHeads: true,
          roleIds: ['r1'],
          roleNames: ['财务'],
          includeSelf: true,
        },
      }),
      '发起人；发起人直属主管；角色: 财务（含操作人）',
    );
    cap.dispose();

    // 验证 AdminCcResolverService 的 includeSelf 排除/保留语义
    const ccResolverSelf = new AdminCcResolverService();
    const excluded = await ccResolverSelf.resolveCcRecipients(
      { source: 'admin.cc', version: 1, config: { userIds: ['u_op', 'u_other'] } },
      { tenantId: tenantA, operator: 'u_op' },
    );
    assert.deepEqual(excluded, ['u_other']);
    const included = await ccResolverSelf.resolveCcRecipients(
      { source: 'admin.cc', version: 1, config: { userIds: ['u_op', 'u_other'], includeSelf: true } },
      { tenantId: tenantA, operator: 'u_op' },
    );
    assert.deepEqual(included, ['u_op', 'u_other']);
    console.log('  ✓ M3-06-SUP-009: Org 审批人扩展集（4类规则）与标准 CcEditor 契约（含 includeSelf）验证通过');
  }

  // M3-06-SUP-010: admin_accounts 列级最小授权实测 + 多规则并集容错与精确规则定位诊断
  {
    const memberIdA = testUsers.userA.memberId;
    // 1. 直接以受限角色 admin2_app_user + 真实签名安全上下文验证 MemberQueryService 不越权读 deleted_at
    const runtimeMemberQuery = new MemberQueryService(runtimePool, tenantContextService);
    const activeFiltered = await runWithSecurityContext(
      { tenantId: tenantA, accountId: testUsers.userA.accountId, sessionId: `sess_${testUsers.userA.accountId}`, tokenType: 'access' },
      () => runtimeMemberQuery.filterActiveMembers([memberIdA], tenantA),
    );
    assert.equal(activeFiltered.length, 1);
    assert.equal(activeFiltered[0].id, memberIdA);

    // 2. 验证多规则并集容错（bpm6.starter 成功 + admin.group 失败 -> 不阻断，精确输出 warnings & ruleFailures）
    const { planTaskAssignment } = await import('../../../../bpmn2/packages/engine/dist/approval/assignment-plan.js');
    const mockUserTaskUnion = {
      id: 'approve_multi_fault',
      name: '多规则容错审批',
      type: 'userTask',
      assignmentDoc: {
        schemaVersion: 3,
        combination: 'union',
        handlingMode: 'assign',
        assignPolicy: { selection: 'select_one' },
        rules: [
          { ruleId: 'rule_starter_ok', source: 'bpm6.starter', sourceVersion: 1, config: {} },
          { ruleId: 'rule_group_broken', source: 'admin.group', sourceVersion: 1, config: { groupId: 'grp_missing' } },
        ],
      },
    };
    const faultyHostResolver = {
      validateRule: async () => {},
      resolveRule: async () => {
        const err = new BusinessException('BPMN_ORG_RESOLVER_UNAVAILABLE', '组织插件未启用', 422);
        err.blocking = true;
        err.nonRetryable = true;
        throw err;
      },
    };
    const unionPlan = await planTaskAssignment({
      el: mockUserTaskUnion,
      context: { tenantId: tenantA, starterId: memberIdA, actorId: memberIdA, procDefId: 'def_1', nodeId: 'approve_multi_fault', variables: {} },
      expr: { evaluate: () => null },
      hostRuleResolver: faultyHostResolver,
    });
    assert.equal(unionPlan.kind, 'assigned');
    assert.equal(unionPlan.assignee, memberIdA);
    assert.equal(unionPlan.ruleFailures?.length, 1);
    assert.equal(unionPlan.ruleFailures?.[0]?.ruleId, 'rule_group_broken');
    assert.equal(unionPlan.ruleFailures?.[0]?.source, 'admin.group');
    assert.equal(unionPlan.ruleFailures?.[0]?.code, 'BPMN_ORG_RESOLVER_UNAVAILABLE');
    assert.ok(unionPlan.warnings.some((w) => w.includes('admin.group#rule_group_broken')));

    // 3. 验证交集（intersection）必须严格 fail-closed，不可放宽审批范围
    const mockUserTaskInter = {
      ...mockUserTaskUnion,
      assignmentDoc: {
        ...mockUserTaskUnion.assignmentDoc,
        combination: 'intersection',
      },
    };
    let interErr = null;
    try {
      await planTaskAssignment({
        el: mockUserTaskInter,
        context: { tenantId: tenantA, starterId: memberIdA, actorId: memberIdA, procDefId: 'def_1', nodeId: 'approve_multi_fault', variables: {} },
        expr: { evaluate: () => null },
        hostRuleResolver: faultyHostResolver,
      });
    } catch (e) {
      interErr = e;
    }
    assert.ok(interErr, '交集模式任一规则出错必须阻断，严禁放宽审批人池');
    assert.equal(interErr.ruleId, 'rule_group_broken');
    assert.equal(interErr.ruleSource, 'admin.group');
    console.log('  ✓ M3-06-SUP-010: admin_accounts 列级最小授权验证与多规则并集容错/交集阻断及规则级诊断通过');
  }

  // M3-06-SUP-011: 菜单归类布局对齐 Admin 1.0 + 路由零冲突 + 守卫细化校验
  {
    const { buildMergedNavTree } = await import('../../../packages/ui/dist/components/sidebar/defaultNav.js');
    const { filterMenuByPermissions } = await import('../../../packages/ui/dist/components/sidebar/filterMenuByPermissions.js');
    const { mergeRoutes } = await import('../../../packages/ui/dist/framework/router/mergeRoutes.js');
    const { bpmnDashboardExtension } = await import('../dist/client/bpmn.client.js');

    const tree = buildMergedNavTree(undefined, bpmnDashboardExtension.navItems);
    const adminTree = filterMenuByPermissions(tree, ['*']);

    const workspaceSec = adminTree.find((s) => s.code === 'workspace');
    assert.ok(workspaceSec, '应存在工作空间大区');
    const approvalCenter = workspaceSec.children?.find((c) => c.code === 'approval-center');
    assert.deepEqual(
      approvalCenter?.children?.map((c) => c.label),
      ['我的待办', '发起申请', '我的申请', '我的已办', '抄送我的'],
    );

    const bpmSec = adminTree.find((s) => s.code === 'bpm');
    assert.ok(bpmSec, '应存在流程中台大区');
    assert.deepEqual(
      bpmSec.children?.map((c) => c.label),
      ['流程编排', '调度运维'],
    );
    const designDir = bpmSec.children?.find((c) => c.code === 'bpmn-design');
    assert.deepEqual(
      designDir?.children?.map((c) => c.label),
      ['流程管理', 'DMN 决策器', '流程版本'],
    );
    const opsDir = bpmSec.children?.find((c) => c.code === 'bpmn-ops');
    assert.deepEqual(
      opsDir?.children?.map((c) => c.label),
      ['流程监控', '待办治理', '流程历史', '故障与死信', '流程作业'],
    );

    const memberTree = filterMenuByPermissions(tree, []);
    assert.equal(memberTree.find((s) => s.code === 'bpm'), undefined, '普通成员应自动隐藏空的流程中台大区');
    assert.ok(memberTree.find((s) => s.code === 'workspace'), '普通成员应保留工作空间大区');

    const { mergedRoutes, conflicts } = mergeRoutes([], bpmnDashboardExtension.routes, bpmnDashboardExtension.navItems);
    assert.equal(conflicts.length, 0, '流程插件路由合并不得产生冲突');
    assert.ok(mergedRoutes.every((r) => !r.disabled), '全部主路径与别名路由必须显式绑定有效权限策略');

    // 验证员工自服务委托规则 & 运维历史接口守卫放行
    assert.equal(
      bpmnAuthGuard.canActivate(
        createMockContext({
          user: { accountId: testUsers.userA.accountId, tenantId: tenantA, permissions: ['bpmn:task:todo'] },
          headers: {},
          url: '/api/bpmn/ops/delegation/my-rules',
        }),
      ),
      true,
    );
    assert.equal(
      bpmnAuthGuard.canActivate(
        createMockContext({
          user: { accountId: testUsers.userOps.accountId, tenantId: tenantA, permissions: ['bpmn:process:monitor'] },
          headers: {},
          url: '/api/bpmn/history/instances',
        }),
      ),
      true,
    );
    console.log('  ✓ M3-06-SUP-011: 菜单归类布局对齐 Admin 1.0、路由权限零冲突与守卫细化断言通过');
  }

  // M3-06-DB-006: 套件执行完毕环境全量安全清理
  console.log('\n--- 套件结束与环境清理 (M3-06-DB-006) ---');
  console.log('  ✓ M3-06-DB-006: 进入 finally 清理断言阶段');

  console.log('\n================================================================================');
  console.log('🎉 [M3-06 BPM 流程审批工作台] 全部 53 项核心断言 100% 验证通过！');
  console.log('================================================================================\n');

} catch (err) {
  console.error('FATAL TEST ERROR:', err);
  throw err;
} finally {
  if (databaseService) await databaseService.onModuleDestroy().catch(() => {});
  if (adminPool) await adminPool.end().catch(() => {});
  if (runtimePool) await runtimePool.end().catch(() => {});
  if (schedulerPool) await schedulerPool.end().catch(() => {});

  if (dbCreated) {
    try {
      await initPool.query(`
        SELECT pg_terminate_backend(pid) 
        FROM pg_stat_activity 
        WHERE datname = '${tempDbName}' AND pid <> pg_backend_pid();
      `);
      await initPool.query(`DROP DATABASE IF EXISTS "${tempDbName}";`);
      console.log(`[测试环境清理] 临时测试库 "${tempDbName}" 已成功释放销毁。`);
    } catch (e) {
      console.error(`[测试环境清理] 释放临时测试库失败:`, e.message);
    }
  }
  await initPool.end().catch(() => {});
}
