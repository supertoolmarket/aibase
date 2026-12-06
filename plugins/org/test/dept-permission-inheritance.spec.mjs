import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../../packages/core/dist/database/schema.js';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { PermissionService } from '../../../packages/core/dist/auth/permission.service.js';
import { KernelSpiRegistry } from '../../../packages/core/dist/auth/kernel-spi.registry.js';
import {
  DepartmentService,
  OrgRoleService,
  RoleMembershipResolver,
} from '../dist/index.js';

function loadAppEnv() {
  const envPath = path.resolve(import.meta.dirname, '../../../packages/app/.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadAppEnv();

const dbHost = process.env.DB_HOST || '127.0.0.1';
const dbPort = parseInt(process.env.DB_PORT || '5432', 10);
const dbName = process.env.DB_NAME || 'aibase';

const adminPool = new pg.Pool({
  host: dbHost,
  port: dbPort,
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: dbName,
});

const runtimePool = new pg.Pool({
  host: dbHost,
  port: dbPort,
  user: process.env.DB_APP_USER || 'admin2_app_user',
  password: process.env.DB_APP_PASSWORD || 'admin2_app_user_dev_pw',
  database: dbName,
});

const runId = `inh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const tenantId = `t_${runId}`;

const trackedDepts = [];
const trackedRoles = [];
const trackedMembers = [];
const trackedSessions = [];
const trackedAccounts = [];

async function createRole(roleId, code, name, dataScope, perms) {
  await adminPool.query(
    `INSERT INTO admin_roles (id, tenant_id, code, name, data_scope, is_super_admin, status)
     VALUES ($1, $2, $3, $4, $5, false, 'active')`,
    [roleId, tenantId, code, name, dataScope],
  );
  trackedRoles.push(roleId);

  for (const perm of perms) {
    await adminPool.query(
      `INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
       VALUES ($1, $2, $3, $4)`,
      [`rp_${roleId}_${perm.replace(/[:*]/g, '_')}`, tenantId, roleId, perm],
    );
  }
}

async function createMember(memberId, name) {
  const accountId = `acc_${memberId}`;
  await adminPool.query(
    `INSERT INTO admin_accounts (id, display_name, status) VALUES ($1, $2, 'active')`,
    [accountId, name],
  );
  trackedAccounts.push(accountId);

  await adminPool.query(
    `INSERT INTO admin_memberships (id, tenant_id, account_id, name, status)
     VALUES ($1, $2, $3, $4, 'active')`,
    [memberId, tenantId, accountId, name],
  );
  trackedMembers.push(memberId);
}

console.log('================================================================================');
console.log('=== [部门层级权限继承实库端到端测试] 3级组织树 · 正向继承 · 改挂 · 停用 · 逆向展开 ===');
console.log(`数据库: ${dbHost}:${dbPort}/${dbName} | 测试租户: ${tenantId}`);
console.log('================================================================================\n');

try {
  await ensureInternalContextSecret(adminPool);

  const adminDb = drizzle(adminPool, { schema });
  const tenantContextService = new TenantContextService(runtimePool);
  const spiRegistry = new KernelSpiRegistry();
  const orgRoleService = new OrgRoleService(runtimePool, tenantContextService);
  spiRegistry.registerOrgRoleResolver(orgRoleService);

  const permissionService = new PermissionService(adminDb, spiRegistry);
  const deptService = new DepartmentService(runtimePool, permissionService, tenantContextService);
  const roleMembershipResolver = new RoleMembershipResolver(runtimePool, tenantContextService, orgRoleService);

  // 0. 创建测试租户与安全上下文执行环境
  await adminPool.query(
    `INSERT INTO admin_tenants (id, name, slug) VALUES ($1, $2, $3)`,
    [tenantId, `Tenant ${runId}`, `slug-${runId}`],
  );

  const opAccountId = `acc_op_${runId}`;
  const opSessionId = `sess_op_${runId}`;
  const opMemberId = `m_op_${runId}`;
  await adminPool.query(
    `INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, mfa_enabled, credential_version, created_at, updated_at)
     VALUES ($1, 'Inheritance Test Op', 'active', true, false, false, 1, now(), now())`,
    [opAccountId],
  );
  trackedAccounts.push(opAccountId);
  await adminPool.query(
    `INSERT INTO admin_memberships (id, tenant_id, account_id, name, status)
     VALUES ($1, $2, $3, 'Inheritance Test Op', 'active')`,
    [opMemberId, tenantId, opAccountId],
  );
  trackedMembers.push(opMemberId);
  await adminPool.query(
    `INSERT INTO admin_sessions (id, account_id, refresh_token_hash, current_tenant_id, expires_at, last_active_at, created_at, updated_at)
     VALUES ($1, $2, 'dummy_hash', $3, now() + interval '1 day', now(), now(), now())`,
    [opSessionId, opAccountId, tenantId],
  );
  trackedSessions.push(opSessionId);

  await runWithSecurityContext(
    {
      accountId: opAccountId,
      sessionId: opSessionId,
      tenantId,
      isPlatformOperator: true,
      isSuperAdmin: true,
    },
    async () => {

  // 1. 创建 4 个角色（不同权限与数据范围，均不直授给成员）
  const roleRoot = `${runId}_r_root`;
  const roleParent = `${runId}_r_parent`;
  const roleChild = `${runId}_r_child`;
  const roleSibling = `${runId}_r_sibling`;

  await createRole(roleRoot, `${runId}_root_code`, '集团通用角色', 'self', ['corp:portal:view']);
  await createRole(roleParent, `${runId}_parent_code`, '研发中心角色', 'dept', ['rd:repo:read']);
  await createRole(roleChild, `${runId}_child_code`, '前端组发布角色', 'self', ['fe:app:deploy']);
  await createRole(roleSibling, `${runId}_sibling_code`, '财务审核角色', 'all', ['fin:bill:approve']);

  // 2. 创建 3 级部门树 + 1 个旁支部门:
  //    总经办 (rootDept)
  //      └─ 研发中心 (parentDept)
  //           └─ 前端组 (childDept)
  //    财务中心 (siblingDept)
  const rootDept = await deptService.create(
    tenantId,
    { name: '总经办', code: `${runId}_hq`, sortOrder: 1 },
    { isSuperAdmin: true },
  );
  trackedDepts.push(rootDept.id);

  const parentDept = await deptService.create(
    tenantId,
    { name: '研发中心', code: `${runId}_rd`, parentId: rootDept.id, sortOrder: 2 },
    { isSuperAdmin: true },
  );
  trackedDepts.push(parentDept.id);

  const childDept = await deptService.create(
    tenantId,
    { name: '前端组', code: `${runId}_fe`, parentId: parentDept.id, sortOrder: 3 },
    { isSuperAdmin: true },
  );
  trackedDepts.push(childDept.id);

  const siblingDept = await deptService.create(
    tenantId,
    { name: '财务中心', code: `${runId}_fin`, sortOrder: 4 },
    { isSuperAdmin: true },
  );
  trackedDepts.push(siblingDept.id);

  // 3. 绑定角色到对应层级部门
  await deptService.setRoles(tenantId, rootDept.id, [roleRoot], { isSuperAdmin: true });
  await deptService.setRoles(tenantId, parentDept.id, [roleParent], { isSuperAdmin: true });
  await deptService.setRoles(tenantId, childDept.id, [roleChild], { isSuperAdmin: true });
  await deptService.setRoles(tenantId, siblingDept.id, [roleSibling], { isSuperAdmin: true });

  // 4. 创建 4 名无直接角色赋权的测试成员并分别加入部门
  const mRoot = `${runId}_m_root`;
  const mParent = `${runId}_m_parent`;
  const mChild = `${runId}_m_child`;
  const mDual = `${runId}_m_dual`;

  await createMember(mRoot, '总经办成员');
  await createMember(mParent, '研发中心成员');
  await createMember(mChild, '前端组成员');
  await createMember(mDual, '跨部门兼岗成员');

  await deptService.addMember(tenantId, rootDept.id, mRoot, '助理', true, { isSuperAdmin: true });
  await deptService.addMember(tenantId, parentDept.id, mParent, '研发经理', true, { isSuperAdmin: true });
  await deptService.addMember(tenantId, childDept.id, mChild, '前端工程师', true, { isSuperAdmin: true });
  await deptService.addMember(tenantId, childDept.id, mDual, '前端骨干', true, { isSuperAdmin: true });
  await deptService.addMember(tenantId, siblingDept.id, mDual, '兼职核算', false, { isSuperAdmin: true });

  // ============================================================================
  // [Case 1] 子部门成员继承本部门 + 父级 + 祖级全部角色与权限
  // ============================================================================
  console.log('>>> [Case 1] 子部门成员继承本级 + 父级 + 祖级角色与权限...');
  const childPerms = await permissionService.getMemberPermissions(mChild, tenantId);
  const childRoleIds = childPerms.roles.map((r) => r.id);
  assert.ok(childRoleIds.includes(roleRoot), '子部门成员必须继承祖级(总经办)角色');
  assert.ok(childRoleIds.includes(roleParent), '子部门成员必须继承父级(研发中心)角色');
  assert.ok(childRoleIds.includes(roleChild), '子部门成员必须拥有本级(前端组)角色');
  assert.equal(childRoleIds.includes(roleSibling), false, '不得跨分支继承财务中心角色');
  assert.deepEqual(
    childPerms.permissions.slice().sort(),
    ['corp:portal:view', 'fe:app:deploy', 'rd:repo:read'],
    '子部门成员有效权限集必须完整聚合祖级+父级+本级权限',
  );
  assert.equal(childPerms.dataScope, 'dept', '继承父级角色的 dataScope(dept) 必须合并生效');
  console.log('  ✓ Case 1 通过：子部门成员完整继承 3 级路径角色与权限 (dataScope=dept)');

  // ============================================================================
  // [Case 2] 权限继承严格单向向下，父级/祖级不反向继承子部门角色
  // ============================================================================
  console.log('>>> [Case 2] 权限继承仅向下传导（父级不继承子部门角色）...');
  const parentPerms = await permissionService.getMemberPermissions(mParent, tenantId);
  assert.deepEqual(
    parentPerms.permissions.slice().sort(),
    ['corp:portal:view', 'rd:repo:read'],
    '父部门成员应继承祖级+拥有本级权限，但不得拥有子部门 fe:app:deploy',
  );

  const rootPerms = await permissionService.getMemberPermissions(mRoot, tenantId);
  assert.deepEqual(
    rootPerms.permissions.slice().sort(),
    ['corp:portal:view'],
    '顶级部门成员仅拥有本级权限，不得拥有子孙部门权限',
  );
  console.log('  ✓ Case 2 通过：父/祖级成员未反向继承子部门权限');

  // ============================================================================
  // [Case 3] 调整子部门上级（move）后，继承的父级权限动态重算
  // ============================================================================
  console.log('>>> [Case 3] 移动子部门到新上级后重算继承权限...');
  await deptService.move(tenantId, childDept.id, siblingDept.id, 1, { isSuperAdmin: true });
  const movedChildPerms = await permissionService.getMemberPermissions(mChild, tenantId);
  assert.deepEqual(
    movedChildPerms.permissions.slice().sort(),
    ['fe:app:deploy', 'fin:bill:approve'],
    '前端组改挂财务中心后，应失去总经办/研发中心权限并立即继承财务中心权限',
  );
  assert.equal(movedChildPerms.dataScope, 'all', '改挂财务中心后应合并财务角色 dataScope=all');

  // 还原前端组回到研发中心下
  await deptService.move(tenantId, childDept.id, parentDept.id, 3, { isSuperAdmin: true });
  const restoredPerms = await permissionService.getMemberPermissions(mChild, tenantId);
  assert.deepEqual(restoredPerms.permissions.slice().sort(), ['corp:portal:view', 'fe:app:deploy', 'rd:repo:read']);
  console.log('  ✓ Case 3 通过：子部门改挂上级后权限继承即时重算');

  // ============================================================================
  // [Case 4] 停用父级部门使整条下游继承链失效；兼岗另一活跃分支仍保留
  // ============================================================================
  console.log('>>> [Case 4] 停用中间父部门：整条子树失效，兼岗活跃分支保留...');
  await deptService.update(tenantId, parentDept.id, { isActive: false }, { isSuperAdmin: true });

  const childAfterParentDisabled = await permissionService.getMemberPermissions(mChild, tenantId);
  assert.deepEqual(childAfterParentDisabled.roles, [], '父部门停用后，子部门整条路径角色必须全部失效');
  assert.deepEqual(childAfterParentDisabled.permissions, []);

  const dualAfterParentDisabled = await permissionService.getMemberPermissions(mDual, tenantId);
  assert.deepEqual(
    dualAfterParentDisabled.permissions.slice().sort(),
    ['fin:bill:approve'],
    '兼岗成员在停用分支的角色失效，但活跃的财务中心分支角色权限依然保留',
  );

  // 恢复父部门启用
  await deptService.update(tenantId, parentDept.id, { isActive: true }, { isSuperAdmin: true });
  const childAfterParentEnabled = await permissionService.getMemberPermissions(mChild, tenantId);
  assert.deepEqual(
    childAfterParentEnabled.permissions.slice().sort(),
    ['corp:portal:view', 'fe:app:deploy', 'rd:repo:read'],
  );
  console.log('  ✓ Case 4 通过：父部门停用/恢复严格遵循完整活跃路径规则');

  // ============================================================================
  // [Case 5] 父级绑定的角色被停用时，自动剔除停用角色权限
  // ============================================================================
  console.log('>>> [Case 5] 父级绑定角色停用后过滤失效权限...');
  await adminPool.query(`UPDATE admin_roles SET status = 'disabled' WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    roleParent,
  ]);
  const childWithDisabledRole = await permissionService.getMemberPermissions(mChild, tenantId);
  assert.deepEqual(
    childWithDisabledRole.permissions.slice().sort(),
    ['corp:portal:view', 'fe:app:deploy'],
    '停用的父级角色 rd:repo:read 必须被剔除，其余活跃角色正常继承',
  );
  await adminPool.query(`UPDATE admin_roles SET status = 'active' WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    roleParent,
  ]);
  console.log('  ✓ Case 5 通过：停用角色不参与部门层级继承计算');

  // ============================================================================
  // [Case 6] 逆向展开一致：按父级角色查成员包含全部活跃下级子部门成员
  // ============================================================================
  console.log('>>> [Case 6] 逆向展开与列表查询校验...');
  const rootRoleMembers = await roleMembershipResolver.resolveRoleMembers(roleRoot, tenantId);
  assert.deepEqual(
    rootRoleMembers.slice().sort(),
    [mRoot, mParent, mChild, mDual].sort(),
    '总经办角色逆向展开必须包含本级与所有下级子部门活跃成员',
  );

  const childRoleMembers = await roleMembershipResolver.resolveRoleMembers(roleChild, tenantId);
  assert.deepEqual(
    childRoleMembers.slice().sort(),
    [mChild, mDual].sort(),
    '前端组角色逆向展开仅包含前端组下成员，不得包含父级成员',
  );

  // 同时顺带实库校验 DepartmentService.getMembers / getRoles 子树与仅本级接口
  const parentAllMembers = await deptService.getMembers(tenantId, parentDept.id);
  assert.equal(parentAllMembers.length, 3, '研发中心默认应查出本级1人+前端组2人共3条任职');
  assert.ok(parentAllMembers.some((m) => m.deptName === '前端组'), '应附带子部门名称');

  const parentDirectMembers = await deptService.getMembers(tenantId, parentDept.id, { includeSubtree: false });
  assert.equal(parentDirectMembers.length, 1, '研发中心 onlyCurrent 仅查出本级1人');

  const rootAllRoles = await deptService.getRoles(tenantId, rootDept.id);
  assert.equal(rootAllRoles.length, 3, '总经办默认应查出总经办+研发中心+前端组共3条关联角色');
  assert.ok(rootAllRoles.some((r) => r.deptName === '研发中心' && r.roleId === roleParent));
  assert.ok(rootAllRoles.some((r) => r.deptName === '前端组' && r.roleId === roleChild));

  const rootDirectRoles = await deptService.getRoles(tenantId, rootDept.id, { includeSubtree: false });
  assert.equal(rootDirectRoles.length, 1, '总经办 onlyCurrent 仅查出本级1个关联角色');
  console.log('  ✓ Case 6 通过：逆向成员展开与部门成员/角色树查询全部一致');

  console.log('\n================================================================================');
  console.log('🎉 部门层级权限继承实库端到端测试 6 大场景全部 100% 通过！');
  console.log('================================================================================');
    },
  );
} catch (err) {
  console.error('\n❌ 测试失败:', err);
  process.exitCode = 1;
} finally {
  console.log('\n>>> [CLEANUP] 正在清理临时测试数据...');
  try {
    for (const did of trackedDepts.reverse()) {
      await adminPool.query(`DELETE FROM admin_departments WHERE id = $1`, [did]).catch(() => {});
    }
    for (const rid of trackedRoles.reverse()) {
      await adminPool.query(`DELETE FROM admin_roles WHERE id = $1`, [rid]).catch(() => {});
    }
    for (const mid of trackedMembers.reverse()) {
      await adminPool.query(`DELETE FROM admin_memberships WHERE id = $1`, [mid]).catch(() => {});
    }
    for (const sid of trackedSessions.reverse()) {
      await adminPool.query(`DELETE FROM admin_sessions WHERE id = $1`, [sid]).catch(() => {});
    }
    for (const aid of trackedAccounts.reverse()) {
      await adminPool.query(`DELETE FROM admin_accounts WHERE id = $1`, [aid]).catch(() => {});
    }
    await adminPool.query(`DELETE FROM admin_tenants WHERE id = $1`, [tenantId]).catch(() => {});
    console.log('✓ 清理完成。');
  } finally {
    await adminPool.end().catch(() => {});
    await runtimePool.end().catch(() => {});
  }
}
