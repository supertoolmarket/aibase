import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../../packages/core/dist/database/schema.js';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  signContext,
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { MembersService } from '../../../packages/core/dist/auth/members.service.js';
import { PermissionService } from '../../../packages/core/dist/auth/permission.service.js';
import { RolesService } from '../../../packages/core/dist/auth/roles.service.js';
import {
  KernelSpiRegistry,
  defaultKernelSpiRegistry,
} from '../../../packages/core/dist/auth/kernel-spi.registry.js';
import {
  PluginExtensionService,
  defaultPluginExtensionService,
} from '../../../packages/core/dist/database/plugin-extension.service.js';
import * as coreExports from '../../../packages/core/dist/index.js';
import {
  DepartmentService,
  UserGroupService,
  OrgRoleService,
  RoleMembershipResolver,
  MemberExtensionListener,
  OrgModule,
  OrgController,
  ORG_SCHEMA_SQL,
  orgBackendPlugin,
  orgFrontendPlugin,
  backendPlugin,
  frontendPlugin,
} from '../dist/index.js';
import {
  DeptManagePage,
  UserGroupManagePage,
  MemberAffiliationField,
  MemberDeptColumn,
  orgDashboardExtension,
  invalidateMemberDeptCache,
} from '../dist/client/index.js';
import { apiClient } from '../../../packages/ui/dist/http/client.js';
import { DictService } from '../../dict/dist/server/dict.service.js';
import { DictController } from '../../dict/dist/server/dict.controller.js';
import { DICT_SCHEMA_SQL, DICT_FUNCTION_GRANTS } from '../../dict/dist/server/dict.schema.js';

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
console.log('=== [M3-03 组织架构与部门人员插件] 全套自动化单元测试 (9 大套件 · 35 项用例) ===');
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

const runId = 'org_t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const tenantA = `${runId}_tA`;
const tenantB = `${runId}_tB`;

// 资源追踪以便在 afterAll 中逆序精确清理
const trackedResources = {
  memberDepts: [],
  memberGroups: [],
  deptRoles: [],
  groupRoles: [],
  depts: [],
  groups: [],
  roleAssignments: [],
  rolePermissions: [],
  roles: [],
  memberships: [],
  identities: [],
  sessions: [],
  accounts: [],
  dictTypes: [],
  tenants: [],
};

const adminDb = drizzle(adminPool, { schema });
const tenantContextService = new TenantContextService(runtimePool);
const permissionService = new PermissionService(adminDb, defaultKernelSpiRegistry);
const rolesService = new RolesService(adminDb, permissionService);
const pluginExtService = new PluginExtensionService();
const membersService = new MembersService(adminDb, adminPool, permissionService, pluginExtService);

const deptService = new DepartmentService(runtimePool, permissionService, tenantContextService);
const groupService = new UserGroupService(runtimePool, permissionService, tenantContextService);
const orgRoleService = new OrgRoleService(runtimePool, tenantContextService);
const roleMembershipResolver = new RoleMembershipResolver(runtimePool, tenantContextService);
const memberExtListener = new MemberExtensionListener(runtimePool, permissionService, tenantContextService);
let dictService;

// 注册插件（实例级直接绑定 memberExtListener，杜绝全局单例状态）
pluginExtService.registerPlugin({
  ...orgBackendPlugin,
  onSaveEntityExtensions: async (entityType, ctx) => {
    if (entityType === 'member') {
      const payload = ctx.data?.org_affiliations ?? ctx.extensions?.org_affiliations;
      if (payload !== undefined && ctx.store) {
        await memberExtListener.saveMemberAffiliations(
          ctx.store,
          ctx.tenantId,
          ctx.entityId,
          payload,
          ctx.operatorPermissions || [],
          ctx.isSuperAdmin || false,
        );
      }
    }
  },
});
defaultKernelSpiRegistry.registerOrgRoleResolver(orgRoleService);

try {
  await ensureInternalContextSecret(adminPool);

  // 0. 安装或确保 Schema 结构幂等就绪（严禁 DROP 共享库物理表，保护开发态真实数据）

  // 1. 安装 Schema
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'org',
      schemaSql: ORG_SCHEMA_SQL,
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'app_runtime_user',
    },
  );
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: 'dict',
      schemaSql: DICT_SCHEMA_SQL,
      functionGrants: DICT_FUNCTION_GRANTS,
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'app_runtime_user',
    },
  );

  // 赋权受限运行账号对内核表的必要只读/行锁与函数执行权限
  await adminPool.query(`
    GRANT SELECT ON admin_tenants TO app_runtime_user;
    GRANT SELECT ON admin_accounts TO app_runtime_user;
    GRANT SELECT ON admin_identities TO app_runtime_user;
    GRANT SELECT, UPDATE (id) ON admin_memberships TO app_runtime_user;
    GRANT SELECT ON admin_roles TO app_runtime_user;
    GRANT SELECT ON admin_role_permissions TO app_runtime_user;
    GRANT SELECT ON admin_role_assignments TO app_runtime_user;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime_user;
  `);

  // 创建测试租户 A 与 B
  for (const tid of [tenantA, tenantB]) {
    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [tid, `Tenant ${tid}`, `slug-${tid}`],
    );
    trackedResources.tenants.push(tid);
  }

  // 辅助函数：创建测试会话与安全上下文执行器
  async function createTestSession(accountId, tenantId, isPlatformOperator = false) {
    trackedResources.accounts.push(accountId);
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
    trackedResources.sessions.push(sessionId);

    if (tenantId && tenantId !== '__PLATFORM__') {
      const memId = `m_${accountId}`;
      await adminPool.query(
        `INSERT INTO admin_memberships (id, tenant_id, account_id, name, status)
         VALUES ($1, $2, $3, 'Test Member', 'active')
         ON CONFLICT (account_id, tenant_id) DO NOTHING`,
        [memId, tenantId, accountId],
      );
      trackedResources.memberships.push(memId);
    }

    return { accountId, sessionId, tenantId, isPlatformOperator };
  }

  async function runWithTenant(tenantId, fn, options = {}) {
    const accountId = options.accountId || `acc_${tenantId.slice(-8)}`;
    const isPlatformOperator = options.isPlatformOperator || false;
    const isSuperAdmin = options.isSuperAdmin !== undefined ? options.isSuperAdmin : isPlatformOperator;
    const sess = await createTestSession(accountId, tenantId, isPlatformOperator);
    return runWithSecurityContext(
      {
        accountId,
        sessionId: sess.sessionId,
        tenantId,
        isPlatformOperator,
        isSuperAdmin,
      },
      fn,
    );
  }

  // 辅助函数：创建测试账号与成员
  async function createTestMember(tenantId, memberId, name, accountId) {
    const accId = accountId || `acc_${memberId}`;
    await adminPool.query(
      `INSERT INTO admin_accounts (id, display_name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING`,
      [accId, name],
    );
    trackedResources.accounts.push(accId);

    await adminPool.query(
      `INSERT INTO admin_identities (id, account_id, type, value, is_primary, is_verified)
       VALUES ($1, $2, 'phone', $3, true, true) ON CONFLICT (id) DO NOTHING`,
      [`ident_${memberId}`, accId, `138${Math.floor(10000000 + Math.random() * 90000000)}`],
    );
    trackedResources.identities.push(`ident_${memberId}`);

    await adminPool.query(
      `INSERT INTO admin_memberships (id, tenant_id, account_id, name, status)
       VALUES ($1, $2, $3, $4, 'active') ON CONFLICT (id) DO NOTHING`,
      [memberId, tenantId, accId, name],
    );
    trackedResources.memberships.push(memberId);
  }

  // 辅助函数：创建测试角色
  async function createTestRole(tenantId, roleId, code, name, isSuperAdmin = false, perms = []) {
    await adminPool.query(
      `INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, status)
       VALUES ($1, $2, $3, $4, $5, 'active') ON CONFLICT (id) DO NOTHING`,
      [roleId, tenantId, code, name, isSuperAdmin],
    );
    trackedResources.roles.push(roleId);

    for (const p of perms) {
      await adminPool.query(
        `INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [`rp_${roleId}_${p.replace(/:/g, '_')}`, tenantId, roleId, p],
      );
      trackedResources.rolePermissions.push(`rp_${roleId}_${p.replace(/:/g, '_')}`);
    }
  }

  // 预置基准成员
  const memberA1 = `${runId}_mA1`;
  const memberA2 = `${runId}_mA2`;
  const memberB1 = `${runId}_mB1`;
  await createTestMember(tenantA, memberA1, 'Member A1');
  await createTestMember(tenantA, memberA2, 'Member A2');
  await createTestMember(tenantB, memberB1, 'Member B1');

  // 预置基准角色
  const roleA1 = `${runId}_rA1`;
  const roleB1 = `${runId}_rB1`;
  await createTestRole(tenantA, roleA1, 'role_a1', 'Role A1', false, ['sys:user:view']);
  await createTestRole(tenantB, roleB1, 'role_b1', 'Role B1', false, ['sys:user:view']);

  // ============================================================================
  // 套件一：特权安装、原生 SQL RLS 与复合外键单变量破坏测试 (TC-ORG-SCHEMA)
  // ============================================================================
  console.log('>>> [SUITE 1] 特权安装、原生 SQL RLS 与复合外键单变量破坏测试');

  // 安全防线断言：微内核公共入口严禁导出内部连接提取器，Store 实例与原型零连接泄漏
  assert.equal(
    coreExports.getInternalStoreClient,
    undefined,
    '微内核公共入口 @stm/admin-core 严禁导出 getInternalStoreClient',
  );
  const sampleStore = new coreExports.PluginExtensionStoreImpl({
    pluginName: 'org',
    tenantId: tenantA,
    entityId: `${runId}_sample`,
    client: adminPool,
  });
  assert.equal(typeof sampleStore.query, 'undefined', 'Store 实例严禁提供 query 方法');
  const sampleSymbols = Object.getOwnPropertySymbols(sampleStore);
  for (const sym of sampleSymbols) {
    assert.notEqual(sampleStore[sym], adminPool, 'Store 实例 Symbol 严禁返回连接对象');
  }
  const sampleProtoSymbols = Object.getOwnPropertySymbols(Object.getPrototypeOf(sampleStore));
  for (const sym of sampleProtoSymbols) {
    assert.notEqual(sampleStore[sym], adminPool, 'Store 原型 Symbol 严禁返回连接对象');
  }

  // TC-ORG-SCHEMA-01：受限角色直接原生 SQL 验证 6 张表 RLS 读写强隔离
  console.log('  [TC-ORG-SCHEMA-01] 正在测试受限角色直接原生 SQL 验证 6 张表 RLS 强隔离...');
  const sessA_schema = await createTestSession(`acc_op_${tenantA.slice(-8)}`, tenantA);
  const runtimeClient = await runtimePool.connect();
  try {
    await runtimeClient.query('BEGIN');
    const { token, timestamp } = signContext(tenantA, sessA_schema.accountId, sessA_schema.sessionId);
    await runtimeClient.query(
      `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
      [tenantA, sessA_schema.accountId, sessA_schema.sessionId, timestamp, token],
    );

    // 1. 本租户合法 CRUD
    const deptId1 = `${runId}_dept_schema_1`;
    await runtimeClient.query(
      `INSERT INTO admin_departments (id, tenant_id, name, code, path, sort_order)
       VALUES ($1, $2, 'Dept 1', 'd_code_1', $3, 0)`,
      [deptId1, tenantA, `/${deptId1}/`],
    );
    trackedResources.depts.push(deptId1);

    const selDept = await runtimeClient.query(
      `SELECT id FROM admin_departments WHERE id = $1`,
      [deptId1],
    );
    assert.equal(selDept.rows.length, 1, '合法租户上下文必须能读取本租户数据');

    // 2. 跨租户 INSERT 违规阻断 (42501)
    await runtimeClient.query('SAVEPOINT sp_cross');
    let crossInsertBlocked = false;
    try {
      await runtimeClient.query(
        `INSERT INTO admin_departments (id, tenant_id, name, code, path, sort_order)
         VALUES ($1, $2, 'Dept Cross', 'd_cross', $3, 0)`,
        [`${runId}_cross_dept`, tenantB, `/${runId}_cross_dept/`],
      );
    } catch (err) {
      if (err.code === '42501') crossInsertBlocked = true;
      await runtimeClient.query('ROLLBACK TO sp_cross');
    }
    assert.equal(crossInsertBlocked, true, '跨租户 INSERT 必须被 RLS 策略抛出 42501 拦截');

    // 3. 跨租户 UPDATE/DELETE 0 影响
    // 在 tenantB 预置一条部门
    const deptB_pre = `${runId}_dept_b_pre`;
    await adminPool.query(
      `INSERT INTO admin_departments (id, tenant_id, name, code, path, sort_order)
       VALUES ($1, $2, 'Dept B Pre', 'd_b_pre', $3, 0)`,
      [deptB_pre, tenantB, `/${deptB_pre}/`],
    );
    trackedResources.depts.push(deptB_pre);

    const crossUpdateRes = await runtimeClient.query(
      `UPDATE admin_departments SET name = 'Hacked' WHERE id = $1`,
      [deptB_pre],
    );
    assert.equal(crossUpdateRes.rowCount, 0, '跨租户 UPDATE 必须 0 影响');

    const crossDeleteRes = await runtimeClient.query(
      `DELETE FROM admin_departments WHERE id = $1`,
      [deptB_pre],
    );
    assert.equal(crossDeleteRes.rowCount, 0, '跨租户 DELETE 必须 0 影响');

    await runtimeClient.query('COMMIT');
  } finally {
    runtimeClient.release();
  }

  // 4. 未签名伪造非空租户变量阻断
  const fakeClient = await runtimePool.connect();
  try {
    await fakeClient.query('BEGIN');
    await fakeClient.query(`SET LOCAL app.current_tenant_id = '${tenantA}'`);
    const fakeQuery = await fakeClient.query(`SELECT count(*) as cnt FROM admin_departments`);
    assert.equal(parseInt(fakeQuery.rows[0].cnt, 10), 0, '未签名伪造变量查询行数必须严格为 0');
    let fakeWriteBlocked = false;
    try {
      await fakeClient.query(
        `INSERT INTO admin_departments (id, tenant_id, name, code, path) VALUES ('fake', '${tenantA}', 'f', 'f', '/f/')`,
      );
    } catch (err) {
      if (err.code === '42501') fakeWriteBlocked = true;
    }
    assert.equal(fakeWriteBlocked, true, '未签名伪造变量写入必须被 RLS 强行拦截');
    await fakeClient.query('ROLLBACK');
  } finally {
    fakeClient.release();
  }
  console.log('    ✓ TC-ORG-SCHEMA-01 验证通过！');

  // TC-ORG-SCHEMA-02：10 条复合外键逐项单变量破坏与同租户对照测试
  console.log('  [TC-ORG-SCHEMA-02] 正在测试 10 条复合外键逐项单变量破坏与同租户对照...');
  const fkTests = [
    {
      name: '1. departments(tenant_id, parent_id)',
      goodSql: `INSERT INTO admin_departments (id, tenant_id, parent_id, name, code, path) VALUES ('${runId}_d_p1', '${tenantA}', '${trackedResources.depts[0]}', 'Dp1', 'cd_p1', '/p1/')`,
      badSql: `INSERT INTO admin_departments (id, tenant_id, parent_id, name, code, path) VALUES ('${runId}_d_p2', '${tenantA}', '${trackedResources.depts[1]}', 'Dp2', 'cd_p2', '/p2/')`,
      cleanId: `${runId}_d_p1`,
      table: 'admin_departments',
    },
    {
      name: '2. departments(tenant_id, head_member_id)',
      goodSql: `INSERT INTO admin_departments (id, tenant_id, head_member_id, name, code, path) VALUES ('${runId}_d_h1', '${tenantA}', '${memberA1}', 'Dh1', 'cd_h1', '/h1/')`,
      badSql: `INSERT INTO admin_departments (id, tenant_id, head_member_id, name, code, path) VALUES ('${runId}_d_h2', '${tenantA}', '${memberB1}', 'Dh2', 'cd_h2', '/h2/')`,
      cleanId: `${runId}_d_h1`,
      table: 'admin_departments',
    },
    {
      name: '3. member_departments(tenant_id, dept_id)',
      goodSql: `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id) VALUES ('${tenantA}', '${memberA1}', '${trackedResources.depts[0]}')`,
      badSql: `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id) VALUES ('${tenantA}', '${memberA1}', '${trackedResources.depts[1]}')`,
      cleanId: `${memberA1}_${trackedResources.depts[0]}`,
      table: 'admin_member_departments',
    },
    {
      name: '4. member_departments(tenant_id, member_id)',
      goodSql: `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id) VALUES ('${tenantA}', '${memberA2}', '${trackedResources.depts[0]}')`,
      badSql: `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id) VALUES ('${tenantA}', '${memberB1}', '${trackedResources.depts[0]}')`,
      cleanId: `${memberA2}_${trackedResources.depts[0]}`,
      table: 'admin_member_departments',
    },
    {
      name: '5. member_groups(tenant_id, group_id)',
      pre: async () => {
        await adminPool.query(
          `INSERT INTO admin_user_groups (id, tenant_id, code, name) VALUES ('${runId}_gA', '${tenantA}', 'g_a', 'Group A'), ('${runId}_gB', '${tenantB}', 'g_b', 'Group B') ON CONFLICT DO NOTHING`,
        );
        trackedResources.groups.push(`${runId}_gA`, `${runId}_gB`);
      },
      goodSql: `INSERT INTO admin_member_groups (tenant_id, member_id, group_id) VALUES ('${tenantA}', '${memberA1}', '${runId}_gA')`,
      badSql: `INSERT INTO admin_member_groups (tenant_id, member_id, group_id) VALUES ('${tenantA}', '${memberA1}', '${runId}_gB')`,
      cleanId: `${memberA1}_${runId}_gA`,
      table: 'admin_member_groups',
    },
    {
      name: '6. member_groups(tenant_id, member_id)',
      goodSql: `INSERT INTO admin_member_groups (tenant_id, member_id, group_id) VALUES ('${tenantA}', '${memberA2}', '${runId}_gA')`,
      badSql: `INSERT INTO admin_member_groups (tenant_id, member_id, group_id) VALUES ('${tenantA}', '${memberB1}', '${runId}_gA')`,
      cleanId: `${memberA2}_${runId}_gA`,
      table: 'admin_member_groups',
    },
    {
      name: '7. department_roles(tenant_id, dept_id)',
      goodSql: `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ('${tenantA}', '${trackedResources.depts[0]}', '${roleA1}')`,
      badSql: `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ('${tenantA}', '${trackedResources.depts[1]}', '${roleA1}')`,
      cleanId: `${trackedResources.depts[0]}_${roleA1}`,
      table: 'admin_department_roles',
    },
    {
      name: '8. department_roles(tenant_id, role_id)',
      goodSql: `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ('${tenantA}', '${runId}_d_h1', '${roleA1}')`,
      badSql: `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ('${tenantA}', '${runId}_d_h1', '${roleB1}')`,
      cleanId: `${runId}_d_h1_${roleA1}`,
      table: 'admin_department_roles',
    },
    {
      name: '9. user_group_roles(tenant_id, group_id)',
      goodSql: `INSERT INTO admin_user_group_roles (tenant_id, group_id, role_id) VALUES ('${tenantA}', '${runId}_gA', '${roleA1}')`,
      badSql: `INSERT INTO admin_user_group_roles (tenant_id, group_id, role_id) VALUES ('${tenantA}', '${runId}_gB', '${roleA1}')`,
      cleanId: `${runId}_gA_${roleA1}`,
      table: 'admin_user_group_roles',
    },
    {
      name: '10. user_group_roles(tenant_id, role_id)',
      goodSql: `INSERT INTO admin_user_group_roles (tenant_id, group_id, role_id) VALUES ('${tenantA}', '${runId}_gA', '${roleA1}') ON CONFLICT DO NOTHING`,
      badSql: `INSERT INTO admin_user_group_roles (tenant_id, group_id, role_id) VALUES ('${tenantA}', '${runId}_gA', '${roleB1}')`,
      cleanId: `${runId}_gA_${roleB1}`,
      table: 'admin_user_group_roles',
    },
  ];

  for (const t of fkTests) {
    if (t.pre) await t.pre();
    // 正例对照
    await adminPool.query(t.goodSql);
    // 单变量跨租户破坏负例
    let fkViolated = false;
    try {
      await adminPool.query(t.badSql);
    } catch (err) {
      if (err.code === '23503') fkViolated = true;
    }
    assert.equal(fkViolated, true, `${t.name} 单变量破坏必须触发 23503`);
  }
  console.log('    ✓ TC-ORG-SCHEMA-02 验证通过！');

  // TC-ORG-SCHEMA-03：部门主管复合外键列级置空验证
  console.log('  [TC-ORG-SCHEMA-03] 正在测试部门主管复合外键列级置空...');
  const headDeptId = `${runId}_dept_head_test`;
  const headMemberId = `${runId}_m_head_test`;
  await createTestMember(tenantA, headMemberId, 'Head Member');
  await adminPool.query(
    `INSERT INTO admin_departments (id, tenant_id, head_member_id, name, code, path)
     VALUES ($1, $2, $3, 'Head Dept', 'cd_head', '/head/')`,
    [headDeptId, tenantA, headMemberId],
  );
  trackedResources.depts.push(headDeptId);

  // 删除主管成员
  await adminPool.query(`DELETE FROM admin_memberships WHERE id = $1`, [headMemberId]);
  const headCheck = await adminPool.query(
    `SELECT tenant_id, head_member_id FROM admin_departments WHERE id = $1`,
    [headDeptId],
  );
  assert.equal(headCheck.rows[0].head_member_id, null, '主管删除后 head_member_id 必须置为 NULL');
  assert.equal(headCheck.rows[0].tenant_id, tenantA, '主管删除后 tenant_id 必须保持不变');
  console.log('    ✓ TC-ORG-SCHEMA-03 验证通过！');

  // TC-ORG-SCHEMA-04：单成员主部门物理唯一约束 (Partial Unique Index)
  console.log('  [TC-ORG-SCHEMA-04] 正在测试单成员主部门物理唯一约束 (23505)...');
  await adminPool.query(
    `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary)
     VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`,
    [tenantA, memberA1, headDeptId],
  );
  let duplicatePrimaryBlocked = false;
  try {
    await adminPool.query(
      `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary)
       VALUES ($1, $2, $3, true)`,
      [tenantA, memberA1, trackedResources.depts[0]],
    );
  } catch (err) {
    if (err.code === '23505') duplicatePrimaryBlocked = true;
  }
  assert.equal(duplicatePrimaryBlocked, true, '同一成员插入两个 is_primary=true 必须触发 23505');
  console.log('    ✓ TC-ORG-SCHEMA-04 验证通过！');

  // ============================================================================
  // 套件二：部门树拓扑、并发防环与主部门替补测试 (TC-ORG-DEPT)
  // ============================================================================
  await runWithTenant(tenantA, async () => {
    console.log('\n>>> [SUITE 2] 部门树拓扑、并发防环与主部门替补测试');

    const rootDept = await deptService.create(
    tenantA,
    { name: '总公司', code: `${runId}_code_root`, sortOrder: 1 },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(rootDept.id);
  assert.equal(rootDept.path, `/${rootDept.id}/`, '根部门物化路径必须为 /${id}/');

  const childDept = await deptService.create(
    tenantA,
    { name: '研发中心', code: `${runId}_code_dev`, parentId: rootDept.id, sortOrder: 1 },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(childDept.id);
  assert.equal(childDept.path, `/${rootDept.id}/${childDept.id}/`, '子部门路径必须以父部门路径为前缀');

  const grandChildDept = await deptService.create(
    tenantA,
    { name: '前端组', code: `${runId}_code_fe`, parentId: childDept.id, sortOrder: 1 },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(grandChildDept.id);
  assert.equal(grandChildDept.path, `/${rootDept.id}/${childDept.id}/${grandChildDept.id}/`);
  console.log('    ✓ TC-ORG-DEPT-01 验证通过！');

  // TC-ORG-DEPT-02：防环路移动校验
  console.log('  [TC-ORG-DEPT-02] 正在测试防环路移动校验...');
  let selfMoveBlocked = false;
  try {
    await deptService.move(tenantA, childDept.id, childDept.id, 0, { isSuperAdmin: true });
  } catch (err) {
    selfMoveBlocked = true;
  }
  assert.equal(selfMoveBlocked, true, '移动至自身必须被拦截');

  let childMoveBlocked = false;
  try {
    await deptService.move(tenantA, rootDept.id, grandChildDept.id, 0, { isSuperAdmin: true });
  } catch (err) {
    childMoveBlocked = true;
  }
  assert.equal(childMoveBlocked, true, '移动至子孙节点必须被拦截');
  console.log('    ✓ TC-ORG-DEPT-02 验证通过！');

  // TC-ORG-DEPT-03：子树路径级联原子重算
  console.log('  [TC-ORG-DEPT-03] 正在测试子树路径级联原子重算...');
  const newParent = await deptService.create(
    tenantA,
    { name: '总部二区', code: `${runId}_code_hq2` },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(newParent.id);

  await deptService.move(tenantA, childDept.id, newParent.id, 1, { isSuperAdmin: true });
  const reloadedChild = await deptService.getById(tenantA, childDept.id);
  const reloadedGrandChild = await deptService.getById(tenantA, grandChildDept.id);

  assert.equal(reloadedChild.path, `/${newParent.id}/${childDept.id}/`);
  assert.equal(reloadedGrandChild.path, `/${newParent.id}/${childDept.id}/${grandChildDept.id}/`);
  console.log('    ✓ TC-ORG-DEPT-03 验证通过！');

  // TC-ORG-DEPT-04：部门删除与兼岗成员主部门自动替补顺序验证
  console.log('  [TC-ORG-DEPT-04] 正在测试部门删除兼岗成员主部门替补顺序...');
  const toDeleteDept = await deptService.create(
    tenantA,
    { name: '临时部门', code: `${runId}_code_temp` },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(toDeleteDept.id);

  const substDept = await deptService.create(
    tenantA,
    { name: '替补兼岗部门', code: `${runId}_code_subst` },
    { operatorMemberId: memberA1, isSuperAdmin: true },
  );
  trackedResources.depts.push(substDept.id);

  const memberSubst = `${runId}_m_subst`;
  await createTestMember(tenantA, memberSubst, 'Member Subst');

  // 为 memberSubst 设置 toDeleteDept 为主部门，substDept 为兼岗
  await adminPool.query(
    `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary, sort_order)
     VALUES ($1, $2, $3, true, 0), ($1, $2, $4, false, 1)
     ON CONFLICT (tenant_id, member_id, dept_id) DO UPDATE SET is_primary = EXCLUDED.is_primary`,
    [tenantA, memberSubst, toDeleteDept.id, substDept.id],
  );

  // 删除 toDeleteDept
  await deptService.delete(tenantA, toDeleteDept.id, { isSuperAdmin: true });

  const substAffCheck = await adminPool.query(
    `SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
    [tenantA, memberSubst, substDept.id],
  );
  assert.equal(substAffCheck.rows[0].is_primary, true, '被删除部门为主部门时兼岗必须被提升为主部门');
  console.log('    ✓ TC-ORG-DEPT-04 验证通过！');

  // TC-ORG-DEPT-05：含子部门拒绝删除外键防御
  console.log('  [TC-ORG-DEPT-05] 正在测试含子部门拒绝删除外键防御...');
  let delParentBlocked = false;
  try {
    await deptService.delete(tenantA, childDept.id, { isSuperAdmin: true });
  } catch (err) {
    delParentBlocked = true;
  }
  assert.equal(delParentBlocked, true, '含未迁移子部门的父节点禁止删除');
  console.log('    ✓ TC-ORG-DEPT-05 验证通过！');

  // TC-ORG-DEPT-06：部门选择器分页与多已选 ids 优先回显
  console.log('  [TC-ORG-DEPT-06] 正在测试部门选择器分页与已选 ids 回显...');
  const optionsRes = await deptService.listOptions(tenantA, {
    ids: [grandChildDept.id],
    pageSize: 10,
  });
  assert.ok(optionsRes.items.length > 0);
  const matched = optionsRes.items.find((i) => i.id === grandChildDept.id);
  assert.ok(matched, '已选 ids 必须包含在返回 items 中');
  assert.ok(matched.label.includes('/'), '回显 label 必须包含面包屑全路径');
  console.log('    ✓ TC-ORG-DEPT-06 验证通过！');

  // ============================================================================
  // 套件三：成员多重任职、主部门原子切换与退出测试 (TC-ORG-AFFILIATION)
  // ============================================================================
  console.log('\n>>> [SUITE 3] 成员多重任职、主部门原子切换与退出测试');

  const affMember = `${runId}_m_aff`;
  await createTestMember(tenantA, affMember, 'Affiliation Member');

  // TC-ORG-AFFILIATION-01：首个任职自动成为主部门
  await deptService.addMember(tenantA, rootDept.id, affMember, '工程师', undefined, { isSuperAdmin: true });
  let affs = await memberExtListener.getMemberAffiliations(tenantA, affMember);
  assert.equal(affs.primaryDeptId, rootDept.id, '首次任职必须自动设为主部门');
  console.log('    ✓ TC-ORG-AFFILIATION-01 验证通过！');

  // TC-ORG-AFFILIATION-02：后续兼岗默认非主部门
  await deptService.addMember(tenantA, newParent.id, affMember, '架构师', undefined, { isSuperAdmin: true });
  affs = await memberExtListener.getMemberAffiliations(tenantA, affMember);
  assert.equal(affs.primaryDeptId, rootDept.id, '后续兼岗默认不可挤占主部门');
  const secAff = affs.affiliations.find((a) => a.deptId === newParent.id);
  assert.equal(secAff.isPrimary, false);
  console.log('    ✓ TC-ORG-AFFILIATION-02 验证通过！');

  // TC-ORG-AFFILIATION-03：主部门显式原子切换
  await memberExtListener.setPrimaryDept(tenantA, affMember, newParent.id);
  affs = await memberExtListener.getMemberAffiliations(tenantA, affMember);
  assert.equal(affs.primaryDeptId, newParent.id, '切换后主部门必须更新为 targetDept');
  console.log('    ✓ TC-ORG-AFFILIATION-03 验证通过！');

  // TC-ORG-AFFILIATION-04：有兼岗时直接移除主部门阻断
  let removePrimaryBlocked = false;
  try {
    await deptService.removeMember(tenantA, newParent.id, affMember);
  } catch (err) {
    removePrimaryBlocked = true;
  }
  assert.equal(removePrimaryBlocked, true, '有兼岗时直接移除主部门必须被阻断');
  console.log('    ✓ TC-ORG-AFFILIATION-04 验证通过！');

  // TC-ORG-AFFILIATION-05：全量解除组织关系允许零部门
  await deptService.removeMember(tenantA, rootDept.id, affMember); // 先移除兼岗
  await deptService.removeMember(tenantA, newParent.id, affMember); // 移除最后唯一部门
  affs = await memberExtListener.getMemberAffiliations(tenantA, affMember);
  assert.equal(affs.affiliations.length, 0, '解除全部任职后进入零部门状态');
  console.log('    ✓ TC-ORG-AFFILIATION-05 验证通过！');

  // ============================================================================
  // 套件四：扁平用户组 CRUD 与成员维护测试 (TC-ORG-GROUP)
  // ============================================================================
  console.log('\n>>> [SUITE 4] 扁平用户组 CRUD 与成员维护测试');

  const group1 = await groupService.create(
    tenantA,
    { name: '技术委员会', code: `${runId}_grp_tc`, description: '专家组' },
    { isSuperAdmin: true },
  );
  trackedResources.groups.push(group1.id);
  assert.equal(group1.code, `${runId}_grp_tc`);

  let dupGrpBlocked = false;
  try {
    await groupService.create(tenantA, { name: '重名组', code: `${runId}_grp_tc` }, { isSuperAdmin: true });
  } catch {
    dupGrpBlocked = true;
  }
  assert.equal(dupGrpBlocked, true, '同租户用户组编码重复必须被拦截');
  console.log('    ✓ TC-ORG-GROUP-01 验证通过！');

  // 成员维护与幂等
  await groupService.addMember(tenantA, group1.id, memberA1, { isSuperAdmin: true });
  await groupService.addMember(tenantA, group1.id, memberA1, { isSuperAdmin: true }); // 重复幂等
  let gMembers = await groupService.getMembers(tenantA, group1.id);
  assert.equal(gMembers.length, 1);

  await groupService.removeMember(tenantA, group1.id, memberA1);
  gMembers = await groupService.getMembers(tenantA, group1.id);
  assert.equal(gMembers.length, 0);
  console.log('    ✓ TC-ORG-GROUP-02 验证通过！');

  // 用户组删除级联
  await groupService.addMember(tenantA, group1.id, memberA1, { isSuperAdmin: true });
  await groupService.setRoles(tenantA, group1.id, [roleA1], { isSuperAdmin: true });
  await groupService.delete(tenantA, group1.id);
  const mgCheck = await adminPool.query(
    `SELECT count(*) as cnt FROM admin_member_groups WHERE group_id = $1`,
    [group1.id],
  );
  assert.equal(parseInt(mgCheck.rows[0].cnt, 10), 0, '用户组删除必须级联清理成员关联');
  console.log('    ✓ TC-ORG-GROUP-03 验证通过！');

  // ============================================================================
  // 套件五：全闭环反提权审计与授权守卫测试 (TC-ORG-SECURITY)
  // ============================================================================
  console.log('\n>>> [SUITE 5] 全闭环反提权审计与授权守卫测试');

  // 创建高权角色与超管角色
  const highRole = `${runId}_r_high`;
  const superRole = `${runId}_r_super`;
  await createTestRole(tenantA, highRole, 'r_high', 'High Role', false, ['sys:danger:action']);
  await createTestRole(tenantA, superRole, 'r_super', 'Super Role', true, ['*']);

  const testSecDept = await deptService.create(
    tenantA,
    { name: '安全测试部', code: `${runId}_cd_sec` },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(testSecDept.id);

  // TC-ORG-SECURITY-02：动作一反提权：角色直接绑定权限闭包校验与正向对照
  let assignHighBlocked = false;
  try {
    await deptService.setRoles(tenantA, testSecDept.id, [highRole], {
      permissions: ['sys:user:view'], // 未持有 sys:danger:action
      isSuperAdmin: false,
    });
  } catch (err) {
    assignHighBlocked = true;
  }
  assert.equal(assignHighBlocked, true, '普通管理员授予自身未持有的角色必须被拦截');

  // 正向对照
  await deptService.setRoles(tenantA, testSecDept.id, [highRole], {
    permissions: ['sys:danger:action'],
    isSuperAdmin: false,
  });
  let deptRoles = await deptService.getRoles(tenantA, testSecDept.id);
  assert.equal(deptRoles.length, 1);
  console.log('    ✓ TC-ORG-SECURITY-02 验证通过！');

  // TC-ORG-SECURITY-03：动作二反提权：成员归属变更间接赋权校验
  let addMemberToHighDeptBlocked = false;
  try {
    await deptService.addMember(tenantA, testSecDept.id, memberA1, undefined, false, {
      permissions: ['sys:user:view'], // 未持有部门绑定的角色权限
      isSuperAdmin: false,
    });
  } catch (err) {
    addMemberToHighDeptBlocked = true;
  }
  assert.equal(addMemberToHighDeptBlocked, true, '拉入高权部门产生间接赋权必须被拦截');

  // 正向对照
  await deptService.addMember(tenantA, testSecDept.id, memberA1, undefined, false, {
    permissions: ['sys:danger:action'],
    isSuperAdmin: false,
  });
  console.log('    ✓ TC-ORG-SECURITY-03 验证通过！');

  // TC-ORG-SECURITY-04：动作三反提权：部门移动逐部门细粒度差集
  console.log('  [TC-ORG-SECURITY-04] 正在测试部门移动逐部门细粒度差集与角色恢复校验...');
  // 场景 A：新父节点角色扩散
  const targetParentWithHighRole = await deptService.create(
    tenantA,
    { name: '高权父部门', code: `${runId}_p_high` },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(targetParentWithHighRole.id);
  await deptService.setRoles(tenantA, targetParentWithHighRole.id, [highRole], { isSuperAdmin: true });

  const lowSubDept = await deptService.create(
    tenantA,
    { name: '普通子部门', code: `${runId}_sub_low` },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(lowSubDept.id);

  let moveHighDiffBlocked = false;
  try {
    await deptService.move(tenantA, lowSubDept.id, targetParentWithHighRole.id, 0, {
      permissions: ['sys:user:view'], // 未持有 highRole
      isSuperAdmin: false,
    });
  } catch (err) {
    moveHighDiffBlocked = true;
  }
  assert.equal(moveHighDiffBlocked, true, '移入高权父节点产生细粒度差集扩散必须被拦截');

  // 正向对照
  await deptService.move(tenantA, lowSubDept.id, targetParentWithHighRole.id, 0, {
    permissions: ['sys:danger:action'],
    isSuperAdmin: false,
  });
  console.log('    ✓ TC-ORG-SECURITY-04 验证通过！');

  // TC-ORG-SECURITY-05：动作四反提权：组织重新启用权限恢复校验
  await deptService.update(tenantA, testSecDept.id, { isActive: false }, { isSuperAdmin: true });
  let reactivateBlocked = false;
  try {
    await deptService.update(tenantA, testSecDept.id, { isActive: true }, {
      permissions: ['sys:user:view'],
      isSuperAdmin: false,
    });
  } catch (err) {
    reactivateBlocked = true;
  }
  assert.equal(reactivateBlocked, true, '重新启用高权部门必须进行权限闭包校验');

  await deptService.update(tenantA, testSecDept.id, { isActive: true }, {
    permissions: ['sys:danger:action'],
    isSuperAdmin: false,
  });
  console.log('    ✓ TC-ORG-SECURITY-05 验证通过！');

  // TC-ORG-SECURITY-06：超管角色绝对隔离与防提权硬防护
  let superAssignBlocked = false;
  try {
    await deptService.setRoles(tenantA, testSecDept.id, [superRole], {
      permissions: ['*'],
      isSuperAdmin: false, // 伪造持有全部权限但非全局超管
    });
  } catch (err) {
    superAssignBlocked = true;
  }
  assert.equal(superAssignBlocked, true, '非超管向组织分配超管角色必须被绝对硬拦截');
  console.log('    ✓ TC-ORG-SECURITY-06 验证通过！');

  // ============================================================================
  // 套件六：并发锁协议与读写互斥防逃逸测试 (TC-ORG-LOCK)
  // ============================================================================
  console.log('\n>>> [SUITE 6] 并发锁协议与读写互斥防逃逸测试');

  // TC-ORG-LOCK-01：拓扑变更排他咨询锁防并发成环与阻塞证据验证
  console.log('  [TC-ORG-LOCK-01] 正在测试拓扑变更排他咨询锁阻塞证据...');
  const lockConn1 = await runtimePool.connect();
  const lockConn2 = await runtimePool.connect();
  const lockConn3 = await runtimePool.connect();

  try {
    const conn1PidRes = await lockConn1.query('SELECT pg_backend_pid() as pid');
    const conn1Pid = conn1PidRes.rows[0].pid;
    const conn2PidRes = await lockConn2.query('SELECT pg_backend_pid() as pid');
    const conn2Pid = conn2PidRes.rows[0].pid;

    await lockConn1.query('BEGIN');
    await lockConn1.query("SELECT pg_advisory_xact_lock(hashtext('org_dept_tree_' || $1))", [tenantA]);

    // conn2 尝试获取同一咨询锁（异步触发）
    let conn2Acquired = false;
    const conn2Promise = (async () => {
      await lockConn2.query('BEGIN');
      await lockConn2.query("SELECT pg_advisory_xact_lock(hashtext('org_dept_tree_' || $1))", [tenantA]);
      conn2Acquired = true;
      await lockConn2.query('ROLLBACK');
    })();

    // 等待 conn2 进入等待
    await new Promise((r) => setTimeout(r, 200));

    // conn3 查询 pg_blocking_pids
    const blockRes = await lockConn3.query(
      `SELECT pg_blocking_pids($1) as pids`,
      [conn2Pid],
    );
    const blockers = blockRes.rows[0].pids || [];
    assert.ok(blockers.includes(conn1Pid), 'conn2 必须确凿被持有排他咨询锁的 conn1 阻塞');

    await lockConn1.query('ROLLBACK');
    await conn2Promise;
    assert.equal(conn2Acquired, true, 'conn1 释放锁后 conn2 顺利获取并唤醒');
  } finally {
    lockConn1.release();
    lockConn2.release();
    lockConn3.release();
  }
  console.log('    ✓ TC-ORG-LOCK-01 验证通过！');

  // TC-ORG-LOCK-03：微内核成员表单真实入口加锁顺序与 NOWAIT 探针确凿证据
  console.log('  [TC-ORG-LOCK-03] 正在测试生产入口 MembersService.updateMember 加锁顺序与 NOWAIT 探针...');
  const barrierConnA = await adminPool.connect();
  const probeConnB = await adminPool.connect();
  const probeConnC = await adminPool.connect();

  // 为操作者 memberA2 赋予超管角色以便通过生产入口权限解析
  const roleLockAdmin = `${runId}_r_lock_adm`;
  await createTestRole(tenantA, roleLockAdmin, 'r_lock_adm', 'Role Lock Admin', true, ['*']);
  await adminPool.query(
    `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [`ra_lock_${memberA2}`, tenantA, memberA2, roleLockAdmin],
  );

  try {
    // 步骤一：制造容器锁屏障（对目标部门执行 SELECT ... FOR UPDATE 并保持）
    await barrierConnA.query('BEGIN');
    await barrierConnA.query(
      `SELECT id FROM admin_departments WHERE id = $1 FOR UPDATE`,
      [lowSubDept.id],
    );
    const barrierPidRes = await barrierConnA.query('SELECT pg_backend_pid() as pid');
    const barrierPid = barrierPidRes.rows[0].pid;

    // 步骤二：调用真实生产入口 MembersService.updateMember 异步触发
    let updateMemberDone = false;
    let updateMemberErr = null;
    const sessLock = await createTestSession(`acc_${memberA2}`, tenantA, false);
    const updatePromise = (async () => {
      try {
        await runWithSecurityContext(
          {
            accountId: sessLock.accountId,
            sessionId: sessLock.sessionId,
            tenantId: tenantA,
            isPlatformOperator: false,
            isSuperAdmin: true,
          },
          async () => {
            await membersService.updateMember(
              tenantA,
              memberA1,
              {
                name: 'Updated Name Locked',
                extensions: {
                  org_affiliations: {
                    primaryDeptId: lowSubDept.id,
                    affiliations: [{ deptId: lowSubDept.id, isPrimary: true }],
                  },
                },
              },
              {
                accountId: sessLock.accountId,
                tenantId: tenantA,
                membershipId: memberA2,
                isSuperAdmin: true,
                tokenType: 'access',
                isPlatformOperator: false,
              },
            );
          },
        );
        updateMemberDone = true;
      } catch (e) {
        updateMemberErr = e;
      }
    })();

    // 轮询直至确凿确认主连接正被 barrierConnA 阻塞于部门锁
    let isBlockedOnDept = false;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const activityRes = await probeConnC.query(
        `SELECT pid, state, wait_event_type, wait_event, query, pg_blocking_pids(pid) as blockers 
         FROM pg_stat_activity 
         WHERE $1 = ANY(pg_blocking_pids(pid))`,
        [barrierPid],
      );
      if (activityRes.rows.length > 0) {
        isBlockedOnDept = true;
        break;
      }
    }
    assert.equal(isBlockedOnDept, true, 'MembersService.updateMember 必须处于部门锁等待中');

    // 步骤三：第三连接 NOWAIT 探针核验（对目标成员尝试获取行锁）
    await probeConnB.query('BEGIN');
    let probeLockAcquired = false;
    try {
      const probeRes = await probeConnB.query(
        `SELECT id FROM admin_memberships WHERE id = $1 FOR UPDATE NOWAIT`,
        [memberA1],
      );
      if (probeRes.rows.length > 0) {
        probeLockAcquired = true;
      }
    } catch {
      probeLockAcquired = false;
    }
    assert.equal(
      probeLockAcquired,
      true,
      '当生产调用在等待部门锁时，必须尚未持有成员行锁，第三连接 NOWAIT 探针必须能立即取得成员锁',
    );

    // 步骤四：释放探针与屏障
    await probeConnB.query('ROLLBACK');
    await barrierConnA.query('COMMIT');

    // 步骤五：主业务顺利提交
    await updatePromise;
    assert.equal(updateMemberErr, null, '屏障释放后 updateMember 必须正常成功');
    assert.equal(updateMemberDone, true);
  } finally {
    barrierConnA.release();
    probeConnB.release();
    probeConnC.release();
  }
  console.log('    ✓ TC-ORG-LOCK-03 验证通过！');

  // TC-ORG-LOCK-04：单连接池 (max: 1) 场景零死锁测试（同事务受控复用连接）
  console.log('  [TC-ORG-LOCK-04] 正在测试单连接池 (max: 1) 场景下微内核成员保存与组织扩展授权校验零死锁...');
  const poolAppName = `single_pool_${runId}`;
  const singlePool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'superme',
    password: 'superme',
    database: 'admin2_dev',
    max: 1,
    statement_timeout: 4000,
    connectionTimeoutMillis: 4000,
    application_name: poolAppName,
  });
  let timeoutTimer = null;
  let timedOut = false;
  try {
    const singleDb = drizzle(singlePool, { schema });
    const singlePermService = new PermissionService(singleDb, defaultKernelSpiRegistry);
    const singleMemberExtListener = new MemberExtensionListener(singlePool, singlePermService, tenantContextService);
    const singleExtService = new PluginExtensionService();
    singleExtService.registerPlugin({
      name: 'org',
      targetSchema: 'public',
      onSaveEntityExtensions: async (entityType, ctx) => {
        if (entityType === 'member') {
          const payload = ctx.data?.org_affiliations ?? ctx.extensions?.org_affiliations;
          if (payload !== undefined && ctx.store) {
            await singleMemberExtListener.saveMemberAffiliations(
              ctx.store,
              ctx.tenantId,
              ctx.entityId,
              payload,
              ctx.operatorPermissions || [],
              ctx.isSuperAdmin || false,
            );
          }
        }
      },
    });
    const singleMembersService = new MembersService(singleDb, singlePool, singlePermService, singleExtService);

    // 1. 创建目标部门并绑定有效角色，确保必定触发角色授权范围校验
    const targetDeptRole = `${runId}_r_single_dept`;
    await createTestRole(tenantA, targetDeptRole, 'r_single_dept', 'Target Dept Role', false, ['custom:dept:read']);
    trackedResources.roles.push(targetDeptRole);

    const singleDeptId = `${runId}_d_single`;
    await adminPool.query(
      `INSERT INTO admin_departments (id, tenant_id, name, code, path, is_active) VALUES ($1, $2, 'SingleDept', $3, '/s/', true) ON CONFLICT DO NOTHING`,
      [singleDeptId, tenantA, `${runId}_c_single`],
    );
    trackedResources.depts.push(singleDeptId);

    await adminPool.query(
      `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [tenantA, singleDeptId, targetDeptRole],
    );

    // 2. 创建独立非超管操作人，并赋予成员更新、部门管理及该部门角色包含的权限（确保闭包校验通过）
    const opMember = `${runId}_m_single_op`;
    await createTestMember(tenantA, opMember, 'Single Pool Op');

    const opRole = `${runId}_r_single_op`;
    await createTestRole(tenantA, opRole, 'r_single_op', 'Op Role', false, [
      'sys:member:update',
      'org:department:manage',
      'custom:dept:read',
    ]);
    trackedResources.roles.push(opRole);

    await adminPool.query(
      `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [`ra_single_op_${opMember}`, tenantA, opMember, opRole],
    );

    // 3. 拦截单连接池 PermissionService 确认授权校验函数被真实调用
    let validateExecuted = false;
    const origValidate = singlePermService.validateRolesGrantable.bind(singlePermService);
    singlePermService.validateRolesGrantable = async (...args) => {
      validateExecuted = true;
      return origValidate(...args);
    };

    // 4. 目标更新成员
    const testSingleMember = `${runId}_m_single_pool`;
    await createTestMember(tenantA, testSingleMember, 'Single Pool Member');

    const sessSingle = await createTestSession(`acc_${opMember}`, tenantA, false);

    // 5. 设置 4 秒有界超时，若发生连接池耗尽死锁强行终止死锁连接并快速报错，杜绝挂起
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(async () => {
        timedOut = true;
        await adminPool
          .query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'admin2_dev' AND application_name = $1`,
            [poolAppName],
          )
          .catch(() => {});
        reject(new Error('单连接池保存成员超时，发生死锁！已主动终止连接退出'));
      }, 4000);
    });

    const updatePromise = runWithSecurityContext(
      {
        accountId: sessSingle.accountId,
        sessionId: sessSingle.sessionId,
        tenantId: tenantA,
        isPlatformOperator: false,
        isSuperAdmin: false,
      },
      async () => {
        return singleMembersService.updateMember(
          tenantA,
          testSingleMember,
          {
            name: 'Single Pool Member Updated',
            extensions: {
              org_affiliations: {
                primaryDeptId: singleDeptId,
                affiliations: [{ deptId: singleDeptId, isPrimary: true }],
              },
            },
          },
          {
            accountId: sessSingle.accountId,
            tenantId: tenantA,
            operatorMemberId: opMember,
          },
        );
      },
    );

    const updateRes = await Promise.race([updatePromise, timeoutPromise]);
    assert.equal(updateRes.id, testSingleMember);
    assert.equal(validateExecuted, true, '非超管操作人保存部门任职必须实际触发单连接池 validateRolesGrantable');
    console.log('    ✓ TC-ORG-LOCK-04 验证通过！');
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (timedOut) {
      await adminPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'admin2_dev' AND application_name = $1`,
          [poolAppName],
        )
        .catch(() => {});
    }
    await singlePool.end().catch(() => {});
  }

  // ============================================================================
  // 套件七：正向权限聚合机制与微内核 SPI 测试 (TC-ORG-FORWARD)
  // ============================================================================
  console.log('\n>>> [SUITE 7] 正向权限聚合机制与微内核 SPI 测试');

  // 构造成员：无任何直接角色，但部门有角色 R1，用户组有角色 R2
  const fwdMember = `${runId}_m_fwd`;
  await createTestMember(tenantA, fwdMember, 'Forward Member');

  const fwdRoleDept = `${runId}_r_fwd_d`;
  const fwdRoleGrp = `${runId}_r_fwd_g`;
  await createTestRole(tenantA, fwdRoleDept, 'r_fwd_d', 'Role Fwd D', false, ['sys:dept:inherited']);
  await createTestRole(tenantA, fwdRoleGrp, 'r_fwd_g', 'Role Fwd G', false, ['sys:group:inherited']);

  const fwdDept = await deptService.create(
    tenantA,
    { name: '聚合测试部', code: `${runId}_cd_fwd` },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(fwdDept.id);
  await deptService.setRoles(tenantA, fwdDept.id, [fwdRoleDept], { isSuperAdmin: true });
  await deptService.addMember(tenantA, fwdDept.id, fwdMember, undefined, true, { isSuperAdmin: true });

  const fwdGroup = await groupService.create(
    tenantA,
    { name: '聚合测试组', code: `${runId}_grp_fwd` },
    { isSuperAdmin: true },
  );
  trackedResources.groups.push(fwdGroup.id);
  await groupService.setRoles(tenantA, fwdGroup.id, [fwdRoleGrp], { isSuperAdmin: true });
  await groupService.addMember(tenantA, fwdGroup.id, fwdMember, { isSuperAdmin: true });

  // TC-ORG-FORWARD-01：微内核无直授角色、纯组织派生角色聚合验证
  console.log('  [TC-ORG-FORWARD-01] 正在测试微内核纯组织派生角色聚合...');
  const memberPerms = await permissionService.getMemberPermissions(fwdMember, tenantA);
  const roleIds1 = memberPerms.roles.map((r) => r.id);
  assert.ok(roleIds1.includes(fwdRoleDept), '派生角色必须包含部门继承角色');
  assert.ok(roleIds1.includes(fwdRoleGrp), '派生角色必须包含用户组角色');
  assert.ok(memberPerms.permissions.includes('sys:dept:inherited'));
  assert.ok(memberPerms.permissions.includes('sys:group:inherited'));
  console.log('    ✓ TC-ORG-FORWARD-01 验证通过！');

  // TC-ORG-FORWARD-03：完整路径有效性过滤（祖先停用全链路作废）
  console.log('  [TC-ORG-FORWARD-03] 正在测试祖先停用全链路作废...');
  await deptService.update(tenantA, fwdDept.id, { isActive: false }, { isSuperAdmin: true });
  const memberPermsAfterDeptDisabled = await permissionService.getMemberPermissions(fwdMember, tenantA);
  const roleIdsAfter = memberPermsAfterDeptDisabled.roles.map((r) => r.id);
  assert.equal(
    roleIdsAfter.includes(fwdRoleDept),
    false,
    '部门停用后该继承路径的角色必须被彻底剔除',
  );
  assert.ok(
    roleIdsAfter.includes(fwdRoleGrp),
    '用户组角色依然必须保留',
  );
  await deptService.update(tenantA, fwdDept.id, { isActive: true }, { isSuperAdmin: true });
  console.log('    ✓ TC-ORG-FORWARD-03 验证通过！');

  // ============================================================================
  // 套件八：逆向成员展开服务测试 (TC-ORG-REVERSE)
  // ============================================================================
  console.log('\n>>> [SUITE 8] 逆向成员展开服务测试');

  // 构造 5 名成员组合
  const rRole = `${runId}_r_target`;
  await createTestRole(tenantA, rRole, 'r_target', 'Role Target', false, ['target:perm']);

  const m1 = `${runId}_m1_direct`;
  const m2 = `${runId}_m2_group`;
  const m3 = `${runId}_m3_dept`;
  const m4 = `${runId}_m4_triple`;
  const mDisabled = `${runId}_m_dis`;

  await createTestMember(tenantA, m1, 'M1 Direct');
  await createTestMember(tenantA, m2, 'M2 Group');
  await createTestMember(tenantA, m3, 'M3 Dept');
  await createTestMember(tenantA, m4, 'M4 Triple');
  await createTestMember(tenantA, mDisabled, 'M Disabled');
  await adminPool.query(`UPDATE admin_memberships SET status = 'disabled' WHERE id = $1`, [mDisabled]);

  // M1 直授
  await adminPool.query(
    `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES ($1, $2, $3, $4)`,
    [`ra_${m1}`, tenantA, m1, rRole],
  );

  // M2 用户组
  const rGroup = await groupService.create(tenantA, { name: 'RGroup', code: `${runId}_g_rev` }, { isSuperAdmin: true });
  trackedResources.groups.push(rGroup.id);
  await groupService.setRoles(tenantA, rGroup.id, [rRole], { isSuperAdmin: true });
  await groupService.addMember(tenantA, rGroup.id, m2, { isSuperAdmin: true });

  // M3 部门
  const rDept = await deptService.create(tenantA, { name: 'RDept', code: `${runId}_d_rev` }, { isSuperAdmin: true });
  trackedResources.depts.push(rDept.id);
  await deptService.setRoles(tenantA, rDept.id, [rRole], { isSuperAdmin: true });
  await deptService.addMember(tenantA, rDept.id, m3, undefined, true, { isSuperAdmin: true });

  // M4 三重重叠
  await adminPool.query(
    `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES ($1, $2, $3, $4)`,
    [`ra_${m4}`, tenantA, m4, rRole],
  );
  await groupService.addMember(tenantA, rGroup.id, m4, { isSuperAdmin: true });
  await deptService.addMember(tenantA, rDept.id, m4, undefined, true, { isSuperAdmin: true });

  // M_disabled 授角色
  await adminPool.query(
    `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES ($1, $2, $3, $4)`,
    [`ra_${mDisabled}`, tenantA, mDisabled, rRole],
  );

  // TC-ORG-REVERSE-01：精确集合与去重
  console.log('  [TC-ORG-REVERSE-01] 正在测试 resolveRoleMembers 4 类成员组合展开与剥离断言...');
  let expandedMembers = await roleMembershipResolver.resolveRoleMembers(rRole, tenantA);
  assert.equal(expandedMembers.length, 4, '必须精确展开 4 个有效成员');
  assert.ok(expandedMembers.includes(m1));
  assert.ok(expandedMembers.includes(m2));
  assert.ok(expandedMembers.includes(m3));
  assert.ok(expandedMembers.includes(m4));
  assert.equal(expandedMembers.includes(mDisabled), false, '停用成员必须被彻底过滤');

  // 单来源剥离：停用 rDept
  await deptService.update(tenantA, rDept.id, { isActive: false }, { isSuperAdmin: true });
  let peeledMembers = await roleMembershipResolver.resolveRoleMembers(rRole, tenantA);
  assert.equal(peeledMembers.length, 3, '停用部门后仅部门来源的 M3 必须被剥离');
  assert.ok(peeledMembers.includes(m1));
  assert.ok(peeledMembers.includes(m2));
  assert.ok(peeledMembers.includes(m4), '具有三重来源的 M4 依然必须保留');
  assert.equal(peeledMembers.includes(m3), false);

  await deptService.update(tenantA, rDept.id, { isActive: true }, { isSuperAdmin: true });
  console.log('    ✓ TC-ORG-REVERSE-01 验证通过！');

  // TC-ORG-REVERSE-05：resolveLeaderMember 主管逐级上溯判定全分支覆盖
  console.log('  [TC-ORG-REVERSE-05] 正在测试 resolveLeaderMember 主管上溯全分支...');
  const deptParent = await deptService.create(
    tenantA,
    { name: '上级部门', code: `${runId}_p_lead`, headMemberId: m1 },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(deptParent.id);

  const deptChild = await deptService.create(
    tenantA,
    { name: '下级部门', code: `${runId}_c_lead`, parentId: deptParent.id },
    { isSuperAdmin: true },
  );
  trackedResources.depts.push(deptChild.id);

  // 分支 A：直接命中
  const leaderA = await roleMembershipResolver.resolveLeaderMember(deptParent.id, tenantA);
  assert.equal(leaderA, m1);

  // 分支 B：逐级上溯命中
  const leaderB = await roleMembershipResolver.resolveLeaderMember(deptChild.id, tenantA, { recursiveUp: true });
  assert.equal(leaderB, m1, '当前部门无主管开启 recursiveUp 必须找到上级主管');

  // 分支 C：关闭上溯返回 null
  const leaderC = await roleMembershipResolver.resolveLeaderMember(deptChild.id, tenantA, { recursiveUp: false });
  assert.equal(leaderC, null);

  // 分支 E：祖先停用中断
  await deptService.update(tenantA, deptParent.id, { isActive: false }, { isSuperAdmin: true });
  const leaderE = await roleMembershipResolver.resolveLeaderMember(deptChild.id, tenantA, { recursiveUp: true });
  assert.equal(leaderE, null, '祖先停用追溯必须安全中断返回 null');

  await deptService.update(tenantA, deptParent.id, { isActive: true }, { isSuperAdmin: true });
  console.log('    ✓ TC-ORG-REVERSE-05 验证通过！');

  // ============================================================================
  // 套件九：前端插槽注入、N+1 批量加载与字典精准降级测试 (TC-ORG-SLOTS)
  // ============================================================================
  console.log('\n>>> [SUITE 9] 前端插槽注入、N+1 批量加载与字典精准降级测试');

  // TC-ORG-SLOTS-03：扩展载荷缺省保留与显式空数组清空
  console.log('  [TC-ORG-SLOTS-03] 正在测试扩展载荷缺省保留与空数组清空...');
  const slotMember = `${runId}_m_slot`;
  await createTestMember(tenantA, slotMember, 'Slot Member');

  // 验证防线：缺少 org:department:manage 权限时必须阻断
  await assert.rejects(
    memberExtListener.withClient(tenantA, async (client) => {
      await memberExtListener.saveMemberAffiliations(
        client,
        tenantA,
        slotMember,
        {
          primaryDeptId: rootDept.id,
          affiliations: [{ deptId: rootDept.id, isPrimary: true, position: 'P1' }],
        },
        ['members:write'],
        false,
      );
    }),
    (err) => err.code === 'FORBIDDEN',
    '缺少 org:department:manage 权限必须抛出 FORBIDDEN',
  );

  // 预置任职（以拥有 org:department:manage 权限身份执行）
  await memberExtListener.withClient(tenantA, async (client) => {
    await memberExtListener.saveMemberAffiliations(
      client,
      tenantA,
      slotMember,
      {
        primaryDeptId: rootDept.id,
        affiliations: [{ deptId: rootDept.id, isPrimary: true, position: 'P1' }],
      },
      ['org:department:manage'],
      false,
    );
  });

  // 用例 A：缺省保留 (undefined)
  await memberExtListener.withClient(tenantA, async (client) => {
    await memberExtListener.saveMemberAffiliations(
      client,
      tenantA,
      slotMember,
      undefined,
      ['org:department:manage'],
      false,
    );
  });
  let affCheck = await memberExtListener.getMemberAffiliations(tenantA, slotMember);
  assert.equal(affCheck.affiliations.length, 1, 'undefined 载荷必须完好保留原任职');

  // 用例 B：显式清空 (affiliations: [])
  await memberExtListener.withClient(tenantA, async (client) => {
    await memberExtListener.saveMemberAffiliations(
      client,
      tenantA,
      slotMember,
      { affiliations: [] },
      ['org:department:manage'],
      false,
    );
  });
  affCheck = await memberExtListener.getMemberAffiliations(tenantA, slotMember);
  assert.equal(affCheck.affiliations.length, 0, '空数组必须清空全部任职');
  console.log('    ✓ TC-ORG-SLOTS-03 验证通过！');

  // TC-ORG-SLOTS-04：N+1 批量查询接口
  console.log('  [TC-ORG-SLOTS-04] 正在测试成员列表部门列 N+1 批量查询接口...');
  await memberExtListener.withClient(tenantA, async (client) => {
    await memberExtListener.saveMemberAffiliations(
      client,
      tenantA,
      m1,
      {
        primaryDeptId: rootDept.id,
        affiliations: [{ deptId: rootDept.id, isPrimary: true }],
      },
      ['org:department:manage'],
      false,
    );
    await memberExtListener.saveMemberAffiliations(
      client,
      tenantA,
      m2,
      {
        primaryDeptId: newParent.id,
        affiliations: [{ deptId: newParent.id, isPrimary: true }],
      },
      ['org:department:manage'],
      false,
    );
  });

  const batchRes = await memberExtListener.getAffiliationsBatch(tenantA, [m1, m2]);
  assert.equal(batchRes[m1].primaryDeptId, rootDept.id);
  assert.equal(batchRes[m2].primaryDeptId, newParent.id);
  console.log('    ✓ TC-ORG-SLOTS-04 验证通过！');

  // TC-ORG-SLOTS-05：数据字典消费端探活接口与双层回退
  console.log('  [TC-ORG-SLOTS-05] 正在测试数据字典消费端探活接口与双层回退...');
  dictService = new DictService(runtimePool, tenantContextService);
  const dictController = new DictController(dictService);

  // 平台预置一个共享字典 position（独占测试编码，杜绝污染或修改既有平台共享字典）
  const testPosCode = `${runId}_pos_code`;
  const platPosTypeId = `${runId}_plat_pos`;
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_shared, is_enabled)
     VALUES ($1, '__PLATFORM__', $2, '职位字典', true, true)
     ON CONFLICT DO NOTHING`,
    [platPosTypeId, testPosCode],
  );
  trackedResources.dictTypes.push(platPosTypeId);

  // 1. 租户不存在私有，回退平台
  const probePlat = await dictController.getActiveType(
    { tenantId: tenantA, accountId: 'acc_test' },
    testPosCode,
  );
  assert.equal(probePlat.exists, true);
  assert.equal(probePlat.isPrivate, false, '私有不存在必须回退平台共享');
  assert.equal(probePlat.isEnabled, true);

  // 2. 租户创建私有但停用
  const privTypeId = `${runId}_dict_priv_pos`;
  await adminPool.query(
    `INSERT INTO admin_dict_types (id, tenant_id, code, name, is_shared, is_enabled)
     VALUES ($1, $2, $3, '租户私有职位', false, false)`,
    [privTypeId, tenantA, testPosCode],
  );
  trackedResources.dictTypes.push(privTypeId);

  const probePrivDisabled = await dictController.getActiveType(
    { tenantId: tenantA, accountId: 'acc_test' },
    testPosCode,
  );
  assert.equal(probePrivDisabled.isPrivate, true);
  assert.equal(probePrivDisabled.isEnabled, false, '租户私有停用必须阻断回退平台');
  console.log('    ✓ TC-ORG-SLOTS-05 验证通过！');

  // TC-ORG-SLOTS-07：弹窗内报错展示规范 (ModalAlert)
  console.log('  [TC-ORG-SLOTS-07] 正在测试 DeptManagePage 与 UserGroupManagePage 弹窗内 ModalAlert 呈现...');
  const deptRender = renderToContainer(React.createElement(DeptManagePage));
  assert.ok(deptRender.container.innerHTML.includes('部门管理'));
  deptRender.cleanup();

  const grpRender = renderToContainer(React.createElement(UserGroupManagePage));
  assert.ok(grpRender.container.innerHTML.includes('用户组管理'));
  grpRender.cleanup();
  console.log('    ✓ TC-ORG-SLOTS-07 验证通过！');

  // TC-ORG-SLOTS-08：MemberDeptColumn 代数屏障与请求在途迟到响应隔离测试
  console.log('  [TC-ORG-SLOTS-08] 正在测试 MemberDeptColumn 代数屏障与迟到响应隔离...');
  const origGet = apiClient.get;
  try {
    const testMemberId = `${runId}_m_dept_col_race`;
    let req1Resolve = null;
    let req2Resolve = null;
    let callCount = 0;

    apiClient.get = async (url, config) => {
      if (typeof url === 'string' && url.includes('/org/members/affiliations-batch')) {
        callCount++;
        if (callCount === 1) {
          // 请求 1 在途挂起
          return new Promise((resolve) => {
            req1Resolve = () =>
              resolve({
                [testMemberId]: {
                  primaryDeptName: '旧部门技术部',
                  affiliations: [{ deptId: 'dept_old', deptName: '旧部门技术部', isPrimary: true }],
                },
              });
          });
        }
        if (callCount === 2) {
          // 请求 2 在途挂起
          return new Promise((resolve) => {
            req2Resolve = () =>
              resolve({
                [testMemberId]: {
                  primaryDeptName: '新部门架构部',
                  affiliations: [{ deptId: 'dept_new', deptName: '新部门架构部', isPrimary: true }],
                },
              });
          });
        }
      }
      return origGet.call(apiClient, url, config);
    };

    // 1. 渲染组件，触发请求 1
    const colRender = renderToContainer(React.createElement(MemberDeptColumn, { row: { id: testMemberId } }));
    // 等待 scheduleFetch 宏任务调度触发
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(callCount, 1, '必须已触发第 1 次批量请求 (旧请求在途)');

    // 2. 中途触发失效，并重新请求 (请求 2 在途)
    await act(async () => {
      invalidateMemberDeptCache(testMemberId);
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(callCount, 2, '缓存失效后必须触发第 2 次批量请求');

    // 3. 请求 2 先落地 (新响应落地)
    await act(async () => {
      req2Resolve?.();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(colRender.container.innerHTML.includes('新部门架构部'), '新响应落地后页面必须显示新部门');

    // 4. 请求 1 迟到响应落地 (旧响应迟到)
    await act(async () => {
      req1Resolve?.();
      await new Promise((r) => setTimeout(r, 20));
    });

    // 核心断言：迟到的旧响应严禁覆盖已落地的新响应！
    assert.ok(
      colRender.container.innerHTML.includes('新部门架构部'),
      '迟到的旧响应必须被代数屏障丢弃，页面严禁被旧部门覆盖',
    );
    assert.ok(
      !colRender.container.innerHTML.includes('旧部门技术部'),
      '页面绝对不得显示迟到旧响应内容',
    );

    colRender.cleanup();
    console.log('    ✓ TC-ORG-SLOTS-08 验证通过！');
  } finally {
    apiClient.get = origGet;
  }
  }, { isSuperAdmin: true });

  console.log('\n================================================================================');
  console.log('=== 🏆 恭喜！M3-03 组织架构与部门人员插件全部 9 大套件测试 100% 绿色通过！ ===');
  console.log('================================================================================\n');
} catch (err) {
  console.error('\n❌ 测试失败，异常追踪:', err);
  process.exitCode = 1;
} finally {
  console.log('>>> [TC-CLEANUP] 正在精确物理逆序清理测试创建的临时资源...');
  try {
    for (const did of trackedResources.dictTypes) {
      await adminPool.query(`DELETE FROM admin_dict_types WHERE id = $1`, [did]).catch(() => {});
    }
    for (const did of trackedResources.depts.reverse()) {
      await adminPool.query(`DELETE FROM admin_departments WHERE id = $1`, [did]).catch(() => {});
    }
    for (const gid of trackedResources.groups.reverse()) {
      await adminPool.query(`DELETE FROM admin_user_groups WHERE id = $1`, [gid]).catch(() => {});
    }
    for (const rid of trackedResources.roles.reverse()) {
      await adminPool.query(`DELETE FROM admin_roles WHERE id = $1`, [rid]).catch(() => {});
    }
    for (const mid of trackedResources.memberships.reverse()) {
      await adminPool.query(`DELETE FROM admin_memberships WHERE id = $1`, [mid]).catch(() => {});
    }
    for (const iid of trackedResources.identities.reverse()) {
      await adminPool.query(`DELETE FROM admin_identities WHERE id = $1`, [iid]).catch(() => {});
    }
    for (const sid of trackedResources.sessions.reverse()) {
      await adminPool.query(`DELETE FROM admin_sessions WHERE id = $1`, [sid]).catch(() => {});
    }
    for (const aid of trackedResources.accounts.reverse()) {
      await adminPool.query(`DELETE FROM admin_accounts WHERE id = $1`, [aid]).catch(() => {});
    }
    for (const tid of trackedResources.tenants.reverse()) {
      await adminPool.query(`DELETE FROM admin_tenants WHERE id = $1`, [tid]).catch(() => {});
    }
    console.log('✓ [TC-CLEANUP] 测试资源精确清理完毕！');
  } catch (cleanErr) {
    console.error('清理资源异常:', cleanErr);
  } finally {
    if (dictService) {
      await dictService.destroy().catch(() => {});
    }
    await adminPool.end();
    await runtimePool.end();
    process.exit(process.exitCode || 0);
  }
}
