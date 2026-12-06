import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../dist/database/schema.js';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
} from '../dist/database/internal-security-context.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { RolesService } from '../dist/auth/roles.service.js';
import { MembersService } from '../dist/auth/members.service.js';
import { SettingsService } from '../dist/auth/settings.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import { hashPassword } from '../dist/common/utils/password.js';

console.log('================================================================');
console.log('=== [M2-04 System Suite] Starting 9 Core Business & Auth Tests ===');
console.log('================================================================\n');

const kernelPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

const kernelDb = drizzle(kernelPool, { schema });
await ensureInternalContextSecret(kernelPool);

const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const tntA = `tnt_sys_a_${uid}`;
const tntB = `tnt_sys_b_${uid}`;
const acctAdmin = `acct_admin_${uid}`;
const acctAdminB = `acct_admin_b_${uid}`;
const acctMember = `acct_mem_${uid}`;
const memAdmin = `un_admin_${uid}`;
const memAdminB = `un_admin_b_${uid}`;
const memNormal = `un_norm_${uid}`;
const roleSuper = `role_sup_${uid}`;
const roleSuperB = `role_sup_b_${uid}`;
const roleNormal = `role_norm_${uid}`;

const permissionService = new PermissionService(kernelDb);
const rolesService = new RolesService(kernelDb, permissionService);
const membersService = new MembersService(kernelDb, kernelPool, permissionService);
const settingsService = new SettingsService(kernelDb, kernelPool, permissionService);
const sessionService = new SessionService(kernelPool);
const rateLimiterService = new RateLimiterService();
const tokenService = new TokenService();
const authService = new AuthService(
  kernelDb,
  kernelPool,
  sessionService,
  rateLimiterService,
  permissionService,
  tokenService,
);

try {
  // --------------------------------------------------------------------------
  // 初始化测试基础租户、账号与角色
  // --------------------------------------------------------------------------
  const adminPwHash = await hashPassword('Admin123456');
  const userPwHash = await hashPassword('User123456');

  await kernelPool.query(`
    INSERT INTO admin_tenants (id, name, slug, settings) VALUES
      ('${tntA}', 'Tenant A', 'slug-a-${uid}', '{"securityPolicy": {"policyVersion": 1, "passwordMinLength": 8, "passwordRequireComplexity": true, "sessionIdleTimeoutMinutes": 30}}'::jsonb),
      ('${tntB}', 'Tenant B', 'slug-b-${uid}', '{"securityPolicy": {"policyVersion": 1, "passwordMinLength": 8, "passwordRequireComplexity": false, "sessionIdleTimeoutMinutes": 30}}'::jsonb);

    INSERT INTO admin_accounts (id, display_name, password_hash, is_platform_operator, credential_version) VALUES
      ('${acctAdmin}', 'Tenant Admin A', '${adminPwHash}', false, 1),
      ('${acctAdminB}', 'Tenant Admin B', '${adminPwHash}', false, 1),
      ('${acctMember}', 'Normal User', '${userPwHash}', false, 1);

    INSERT INTO admin_identities (id, account_id, type, value, is_verified, is_primary) VALUES
      ('ident_admin_${uid}', '${acctAdmin}', 'phone', '1380000${uid.slice(-4)}', true, true),
      ('ident_admin_b_${uid}', '${acctAdminB}', 'phone', '1340000${uid.slice(-4)}', true, true),
      ('ident_user_${uid}', '${acctMember}', 'phone', '1390000${uid.slice(-4)}', true, true);

    INSERT INTO admin_memberships (id, account_id, tenant_id, name, status, verified_credential_version, verified_policy_version) VALUES
      ('${memAdmin}', '${acctAdmin}', '${tntA}', 'Admin User', 'active', 1, 1),
      ('${memAdminB}', '${acctAdminB}', '${tntB}', 'Admin User B', 'active', 1, 1),
      ('${memNormal}', '${acctMember}', '${tntA}', 'Normal User', 'active', 1, 1);

    INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, is_system) VALUES
      ('${roleSuper}', '${tntA}', 'admin', '超级管理员', true, true),
      ('${roleSuperB}', '${tntB}', 'admin', '超级管理员B', true, true),
      ('${roleNormal}', '${tntA}', 'operator', '业务主管', false, false);

    INSERT INTO admin_role_assignments (id, tenant_id, role_id, member_id) VALUES
      ('ra_sup_${uid}', '${tntA}', '${roleSuper}', '${memAdmin}'),
      ('ra_sup_b_${uid}', '${tntB}', '${roleSuperB}', '${memAdminB}'),
      ('ra_norm_${uid}', '${tntA}', '${roleNormal}', '${memNormal}');

    INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission) VALUES
      ('rp_all_${uid}', '${tntA}', '${roleSuper}', '*'),
      ('rp_all_b_${uid}', '${tntB}', '${roleSuperB}', '*'),
      ('rp_mem_${uid}', '${tntA}', '${roleNormal}', 'sys:member:list'),
      ('rp_mem_c_${uid}', '${tntA}', '${roleNormal}', 'sys:member:create');
  `);

  const adminCtx = {
    accountId: acctAdmin,
    tenantId: tntA,
    membershipId: memAdmin,
    isSuperAdmin: true,
    permissions: ['*'],
  };

  const adminCtxB = {
    accountId: acctAdminB,
    tenantId: tntB,
    membershipId: memAdminB,
    isSuperAdmin: true,
    permissions: ['*'],
  };

  const normalCtx = {
    accountId: acctMember,
    tenantId: tntA,
    membershipId: memNormal,
    isSuperAdmin: false,
    permissions: ['sys:member:list', 'sys:member:create'],
  };

  // ==========================================================================
  // [M2-04-MEMBER-001] 成员管理双轨制：新建自然人 vs 关联已有账号
  // ==========================================================================
  console.log('--- [M2-04-MEMBER-001] Dual-Track Creation ---');
  {
    // 分支 A：录入未注册手机号，原子创建账号与成员
    const newPhone = `137${Math.floor(10000000 + Math.random() * 90000000)}`;
    const createdRes = await runWithSecurityContext(adminCtx, async () => {
      return membersService.createMember(
        tntA,
        {
          identifier: newPhone,
          name: '新员工小张',
          password: 'Password123!',
          roleIds: [roleNormal],
          mode: 'direct',
        },
        adminCtx,
      );
    });

    assert.equal(createdRes.mode, 'created');
    assert.ok(createdRes.member.id);
    assert.equal(createdRes.member.status, 'active');

    // 检查全局账号与身份确实已创建
    const [accCheck] = await kernelPool.query(
      'SELECT id, credential_version FROM admin_accounts WHERE id = $1',
      [createdRes.accountId],
    ).then((r) => r.rows);
    assert.ok(accCheck, 'Global account must be created');
    assert.equal(accCheck.credential_version, 1);

    // 分支 B：录入已在平台注册的手机号（138... 已注册），轻量检测与直接添加
    const phoneCheck = await membersService.checkPhone(`1380000${uid.slice(-4)}`);
    assert.equal(phoneCheck.exists, true);
    assert.equal(phoneCheck.account?.id, acctAdmin);

    // 在另一个租户 B 中直接关联已有账号（禁止修改密码）
    const directAddRes = await runWithSecurityContext(adminCtxB, async () => {
      return membersService.createMember(
        tntB,
        {
          identifier: `1380000${uid.slice(-4)}`,
          name: '已有账号员工',
          mode: 'direct',
        },
        adminCtxB,
      );
    });

    assert.equal(directAddRes.mode, 'direct_added');
    assert.equal(directAddRes.accountId, acctAdmin);

    console.log('  ✓ M2-04-MEMBER-001 passed.');
  }

  // ==========================================================================
  // [M2-04-MEMBER-002] 邀请加入独立夹具状态机与越权/异常负例
  // ==========================================================================
  console.log('--- [M2-04-MEMBER-002] Invitation State Machine & Exception Fixtures ---');
  {
    const invTargetAccount = `acct_inv_target_${uid}`;
    const attackerAccount = `acct_attacker_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name, password_hash) VALUES
        ('${invTargetAccount}', 'Invitee User', 'dummy_hash'),
        ('${attackerAccount}', 'Attacker User', 'dummy_hash');
      INSERT INTO admin_identities (id, account_id, type, value, is_verified) VALUES
        ('ident_inv_${uid}', '${invTargetAccount}', 'phone', '1360000${uid.slice(-4)}', true);
    `);

    // 夹具 1（负例：非受邀人越权接受）
    const inv1 = await runWithSecurityContext(adminCtx, async () => {
      const res = await membersService.createMember(
        tntA,
        {
          identifier: '1360000' + uid.slice(-4),
          name: '受邀测试人1',
          mode: 'invite',
          roleIds: [roleNormal],
        },
        adminCtx,
      );
      return res.invitation;
    });

    let unauthAcceptBlocked = false;
    try {
      await membersService.acceptInvitation(tntA, inv1.id);
    } catch (err) {
      unauthAcceptBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(unauthAcceptBlocked, true, 'Calling acceptInvitation without security context must return 401');

    let attackerBlocked = false;
    try {
      await runWithSecurityContext({ accountId: attackerAccount }, () =>
        membersService.acceptInvitation(tntA, inv1.id),
      );
    } catch (err) {
      attackerBlocked = true;
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.equal(attackerBlocked, true, 'Attacker must be blocked with 403');

    // 断言 inv1 依然处于 pending 且角色未激活
    const [inv1Db] = await kernelPool.query('SELECT status FROM admin_invitations WHERE id = $1', [inv1.id]).then((r) => r.rows);
    assert.equal(inv1Db.status, 'pending');

    // 夹具 2（负例：已取消邀请接受）
    const inv2 = await runWithSecurityContext(adminCtx, async () => {
      const res = await membersService.createMember(
        tntA,
        {
          identifier: '1360000' + uid.slice(-4),
          name: '受邀测试人2',
          mode: 'invite',
          roleIds: [roleNormal],
        },
        adminCtx,
      );
      return res.invitation;
    });

    await runWithSecurityContext(adminCtx, async () => {
      await membersService.cancelInvitation(tntA, inv2.id, adminCtx);
    });

    let canceledBlocked = false;
    try {
      await runWithSecurityContext({ accountId: invTargetAccount }, () =>
        membersService.acceptInvitation(tntA, inv2.id),
      );
    } catch (err) {
      canceledBlocked = true;
      assert.equal(err.message, '邀请已被撤销或取消');
    }
    assert.equal(canceledBlocked, true);

    // 夹具 3（负例：已过期邀请接受）
    const inv3Id = `inv_exp_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_invitations (id, tenant_id, account_id, status, expires_at)
      VALUES ('${inv3Id}', '${tntA}', '${invTargetAccount}', 'pending', clock_timestamp() - interval '1 hour');
    `);

    let expiredBlocked = false;
    try {
      await runWithSecurityContext({ accountId: invTargetAccount }, () =>
        membersService.acceptInvitation(tntA, inv3Id),
      );
    } catch (err) {
      expiredBlocked = true;
      assert.equal(err.message, '邀请链接已失效过期');
    }
    assert.equal(expiredBlocked, true);

    // 夹具 4（正向：合法受信账号接受）
    const inv4 = await runWithSecurityContext(adminCtx, async () => {
      const res = await membersService.createMember(
        tntA,
        {
          identifier: '1360000' + uid.slice(-4),
          name: '受信合格人',
          mode: 'invite',
          roleIds: [roleNormal],
        },
        adminCtx,
      );
      return res.invitation;
    });

    const acceptRes = await runWithSecurityContext({ accountId: invTargetAccount }, () =>
      membersService.acceptInvitation(tntA, inv4.id),
    );
    assert.equal(acceptRes.success, true);

    // 断言成员状态变为 active 且分配的角色生效
    const [memDb] = await kernelPool.query(
      'SELECT status FROM admin_memberships WHERE id = $1',
      [acceptRes.membershipId],
    ).then((r) => r.rows);
    assert.equal(memDb.status, 'active');

    const [roleAssigned] = await kernelPool.query(
      'SELECT role_id FROM admin_role_assignments WHERE member_id = $1 AND role_id = $2',
      [acceptRes.membershipId, roleNormal],
    ).then((r) => r.rows);
    assert.ok(roleAssigned, 'Assigned role must be activated upon accept');

    console.log('  ✓ M2-04-MEMBER-002 passed.');
  }

  // ==========================================================================
  // [M2-04-MEMBER-003] 授权最大闭包防御与内置超管防停用防移除
  // ==========================================================================
  console.log('--- [M2-04-MEMBER-003] Privilege Closure & SuperAdmin Anti-Tampering ---');
  {
    // 普通管理员尝试授予超级管理员角色被拒绝
    let escalateBlocked = false;
    try {
      await runWithSecurityContext(normalCtx, async () => {
        await membersService.createMember(
          tntA,
          {
            identifier: `135${Math.floor(10000000 + Math.random() * 90000000)}`,
            name: '提权测试',
            password: 'Password123!',
            roleIds: [roleSuper],
            mode: 'direct',
          },
          normalCtx,
        );
      });
    } catch (err) {
      escalateBlocked = true;
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.equal(escalateBlocked, true, 'Privilege escalation to super_admin must be rejected');

    // 内置超级管理员防停用
    let disableSuperBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await membersService.updateMemberStatus(tntA, memAdmin, 'disabled', adminCtx);
      });
    } catch (err) {
      disableSuperBlocked = true;
      assert.equal(err.message, '系统内置超级管理员不可停用或移除');
    }
    assert.equal(disableSuperBlocked, true);

    // 内置超级管理员防移除
    let deleteSuperBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await membersService.deleteMember(tntA, memAdmin, adminCtx);
      });
    } catch (err) {
      deleteSuperBlocked = true;
      assert.equal(err.message, '系统内置超级管理员不可停用或移除');
    }
    assert.equal(deleteSuperBlocked, true);

    console.log('  ✓ M2-04-MEMBER-003 passed.');
  }

  // ==========================================================================
  // [M2-04-ROLE-001] 角色管理列表与新建角色编码防重验证
  // ==========================================================================
  console.log('--- [M2-04-ROLE-001] Role Code Collision Validation ---');
  {
    // 录入已存在的编码 admin
    let conflictBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await rolesService.createRole(
          tntA,
          {
            code: 'admin',
            name: '财务主管',
          },
          adminCtx,
        );
      });
    } catch (err) {
      conflictBlocked = true;
    }
    assert.equal(conflictBlocked, true, 'Reserved admin code must be blocked');

    // 录入业务已存在的编码 operator
    let existingCodeBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await rolesService.createRole(
          tntA,
          {
            code: 'operator',
            name: '另一个主管',
          },
          adminCtx,
        );
      });
    } catch (err) {
      existingCodeBlocked = true;
      assert.equal(err.message, '角色编码 [operator] 已存在');
    }
    assert.equal(existingCodeBlocked, true);

    // 录入唯一编码创建成功
    const newRole = await runWithSecurityContext(adminCtx, async () => {
      return rolesService.createRole(
        tntA,
        {
          code: `role_${uid}`,
          name: '自定义测试角色',
        },
        adminCtx,
      );
    });
    assert.ok(newRole.id);

    console.log('  ✓ M2-04-ROLE-001 passed.');
  }

  // ==========================================================================
  // [M2-04-ROLE-002] 内置超级管理员角色防删防降级安全铁律
  // ==========================================================================
  console.log('--- [M2-04-ROLE-002] SuperAdmin Role Protection ---');
  {
    // 删除内置超级管理员角色被拦截
    let deleteBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await rolesService.deleteRole(tntA, roleSuper, adminCtx);
      });
    } catch (err) {
      deleteBlocked = true;
      assert.equal(err.message, '系统内置超级管理员角色禁止修改或删除');
    }
    assert.equal(deleteBlocked, true);

    // 停用内置超级管理员角色被拦截
    let disableBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await rolesService.updateRole(tntA, roleSuper, { status: 'disabled' }, adminCtx);
      });
    } catch (err) {
      disableBlocked = true;
      assert.equal(err.message, '系统内置超级管理员角色禁止修改或删除');
    }
    assert.equal(disableBlocked, true);

    console.log('  ✓ M2-04-ROLE-002 passed.');
  }

  // ==========================================================================
  // [M2-04-ROLE-003] 树形权限配置矩阵勾选与前端权限缓存联动
  // ==========================================================================
  console.log('--- [M2-04-ROLE-003] Permissions Tree & Role Assignment Persistence ---');
  {
    const tree = rolesService.getPermissionsTree();
    assert.ok(Array.isArray(tree));
    assert.ok(tree.length >= 3);
    const memberModule = tree.find((m) => m.module === 'system:members');
    assert.ok(memberModule);
    assert.ok(memberModule.permissions.some((p) => p.code === 'sys:member:create'));

    // 为普通角色更新权限
    const targetPerms = ['sys:member:list', 'sys:role:list'];
    await runWithSecurityContext(adminCtx, async () => {
      await rolesService.setRolePermissions(tntA, roleNormal, targetPerms, adminCtx);
    });

    const roleDetail = await runWithSecurityContext(adminCtx, async () => {
      return rolesService.getRole(tntA, roleNormal, adminCtx);
    });
    assert.deepEqual(roleDetail.permissions.sort(), targetPerms.sort());

    console.log('  ✓ M2-04-ROLE-003 passed.');
  }

  // ==========================================================================
  // [M2-04-SETTINGS-001] 租户设置读写分离、跨租户隔离防御与 Logo 降级
  // ==========================================================================
  console.log('--- [M2-04-SETTINGS-001] Settings Read-Write Separation & Tenant Isolation ---');
  {
    // 未提供上下文读取拦截
    let unauthGetBlocked = false;
    try {
      await settingsService.getSettings(tntA);
    } catch (err) {
      unauthGetBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(unauthGetBlocked, true, 'getSettings without context must return 401');

    // 跨租户读取拦截
    let crossGetBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, () => settingsService.getSettings(tntB));
    } catch (err) {
      crossGetBlocked = true;
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.equal(crossGetBlocked, true, 'Cross-tenant getSettings must return 403');

    // 读取租户设置
    const settingsA = await runWithSecurityContext(adminCtx, () => settingsService.getSettings(tntA));
    assert.equal(settingsA.name, 'Tenant A');
    assert.equal(settingsA.securityPolicy.passwordMinLength, 8);

    // 跨租户写入拦截：持 Tenant A 上下文尝试修改 Tenant B
    let crossTenantBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await settingsService.updateSettings(
          tntB,
          { name: '篡改租户B' },
        );
      });
    } catch (err) {
      crossTenantBlocked = true;
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.equal(crossTenantBlocked, true, 'Cross-tenant settings modification must be blocked with 403');

    // 验证 Tenant B 数据分毫未变
    const settingsB = await runWithSecurityContext(adminCtxB, () => settingsService.getSettings(tntB));
    assert.equal(settingsB.name, 'Tenant B');

    // 合法保存 Tenant A
    await runWithSecurityContext(adminCtx, async () => {
      await settingsService.updateSettings(
        tntA,
        { name: 'Tenant A Updated', logo: 'https://cdn.example.com/logo.png' },
      );
    });

    const updatedA = await runWithSecurityContext(adminCtx, () => settingsService.getSettings(tntA));
    assert.equal(updatedA.name, 'Tenant A Updated');
    assert.equal(updatedA.logo, 'https://cdn.example.com/logo.png');

    console.log('  ✓ M2-04-SETTINGS-001 passed.');
  }

  // ==========================================================================
  // [M2-04-SETTINGS-002] 密码基线下限、独立会话排查 JWT 干扰与会话超时
  // ==========================================================================
  console.log('--- [M2-04-SETTINGS-002] Password Floor, Session Idle & Physical Expiry ---');
  {
    // 1. 弱于基线密码拦截 (minLength < 8)
    let weakFloorBlocked = false;
    try {
      await runWithSecurityContext(adminCtx, async () => {
        await settingsService.updateSettings(
          tntA,
          { securityPolicy: { passwordMinLength: 6 } },
        );
      });
    } catch (err) {
      weakFloorBlocked = true;
      assert.equal(err.message, '密码最小长度不可低于平台基线 8 位');
    }
    assert.equal(weakFloorBlocked, true);

    // 2. 独立夹具 1：SessionService.resolve 正常会话
    const sess1 = await sessionService.issue(acctMember, tntA, memNormal, {});
    const resolved1 = await sessionService.resolve(sess1.token);
    assert.ok(resolved1, 'Active session should resolve');

    // 3. 独立夹具 2：SessionService.resolve 空闲超时判定
    const sess2 = await sessionService.issue(acctMember, tntA, memNormal, {});
    // 模拟时间推进：更新 last_active_at 为 40 分钟前 (> 30 分钟)
    await kernelPool.query(
      `UPDATE admin_sessions SET last_active_at = clock_timestamp() - interval '40 minutes' WHERE id = $1`,
      [sess2.id],
    );
    const resolved2 = await sessionService.resolve(sess2.token);
    assert.equal(resolved2, null, 'Idle timed out session must resolve to null');

    const [sess2Db] = await kernelPool.query('SELECT revoked_at, revoke_reason FROM admin_sessions WHERE id = $1', [sess2.id]).then((r) => r.rows);
    assert.ok(sess2Db.revoked_at, 'Session must be revoked in DB');
    assert.equal(sess2Db.revoke_reason, 'idle_timeout');

    // 4. 独立夹具 3：业务弹性永不空闲超时配置 0 与绝对物理过期防幽灵会话
    await runWithSecurityContext(adminCtx, async () => {
      await settingsService.updateSettings(
        tntA,
        { securityPolicy: { sessionIdleTimeoutMinutes: 0 } },
      );
    });

    const sess3 = await sessionService.issue(acctMember, tntA, memNormal, {});
    // 模拟空闲 2 小时 (120 分钟)
    await kernelPool.query(
      `UPDATE admin_sessions SET last_active_at = clock_timestamp() - interval '2 hours' WHERE id = $1`,
      [sess3.id],
    );
    const resolved3 = await sessionService.resolve(sess3.token);
    assert.ok(resolved3, 'Session with idleTimeout=0 should NOT time out after 2h idle');

    // 模拟超出会话绝对物理过期时间 (expiresAt 设为过去)
    await kernelPool.query(
      `UPDATE admin_sessions SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1`,
      [sess3.id],
    );
    const resolvedExpired = await sessionService.resolve(sess3.token);
    assert.equal(resolvedExpired, null, 'Session past absolute physical expiry MUST be rejected');

    // 5. 独立夹具 4：非法配置负数自动回退 30 分钟
    await runWithSecurityContext(adminCtx, async () => {
      await settingsService.updateSettings(
        tntA,
        { securityPolicy: { sessionIdleTimeoutMinutes: -15 } },
      );
    });
    const settingsAfterNeg = await runWithSecurityContext(adminCtx, () => settingsService.getSettings(tntA));
    assert.equal(settingsAfterNeg.securityPolicy.sessionIdleTimeoutMinutes, 30, 'Negative timeout must fallback to 30');

    console.log('  ✓ M2-04-SETTINGS-002 passed.');
  }

  // ==========================================================================
  // [M2-04-SETTINGS-003] 双版本锚定准入升级与合规核验优先防循环改密
  // ==========================================================================
  console.log('--- [M2-04-SETTINGS-003] Dual-Version Anchor & Anti-Loop Credential Verification ---');
  {
    // 场景一：租户 A 升级密码策略至 12 位，policyVersion 自动递增为 2
    await runWithSecurityContext(adminCtx, async () => {
      await settingsService.updateSettings(
        tntA,
        {
          securityPolicy: {
            passwordMinLength: 12,
            passwordRequireComplexity: true,
          },
        },
      );
    });

    const settingsA = await runWithSecurityContext(adminCtx, () => settingsService.getSettings(tntA));
    assert.equal(settingsA.securityPolicy.policyVersion, 2);

    // 此时 memNormal 在 Tenant A 的 verified_policy_version 仍为 1
    // 用户尝试以账号身份进入 Tenant A 被拦截
    const userAuthCtx = {
      accountId: acctMember,
      tokenType: 'account',
      credentialVersion: computeCredentialVersion(userPwHash),
    };

    let policyMismatchBlocked = false;
    try {
      await runWithSecurityContext(userAuthCtx, async () => {
        await authService.enterTenant(acctMember, tntA, {});
      });
    } catch (err) {
      policyMismatchBlocked = true;
      assert.equal(err.code, 'CREDENTIAL_UPGRADE_REQUIRED');
    }
    assert.equal(policyMismatchBlocked, true, 'Policy upgrade must block entrance until verification');

    // 负例：未提供可信上下文直接调用 verifyCredentialUpgrade 被 401 拦截
    let unauthUpgradeBlocked = false;
    try {
      await authService.verifyCredentialUpgrade(acctMember, tntA, {
        currentPassword: 'WrongPassword123!',
      });
    } catch (err) {
      unauthUpgradeBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(unauthUpgradeBlocked, true, 'Calling verifyCredentialUpgrade without security context must return 401');

    // 负例：伪造上下文尝试升级他人凭据被 403 拦截
    let spoofUpgradeBlocked = false;
    try {
      await runWithSecurityContext({ accountId: 'forged_acct', tokenType: 'account' }, async () => {
        await authService.verifyCredentialUpgrade(acctMember, tntA, {
          currentPassword: 'WrongPassword123!',
        });
      });
    } catch (err) {
      spoofUpgradeBlocked = true;
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.equal(spoofUpgradeBlocked, true, 'Calling verifyCredentialUpgrade with mismatched accountId must return 403');

    // 负例：已吊销的 access 会话调用 verifyCredentialUpgrade 被 401 拦截
    const sessRevoked = await sessionService.issue(acctMember, tntA, memNormal, {});
    await kernelPool.query(
      `UPDATE admin_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'self_logout' WHERE id = $1`,
      [sessRevoked.id],
    );
    let revokedSessionBlocked = false;
    try {
      await runWithSecurityContext(
        { accountId: acctMember, tokenType: 'access', sessionId: sessRevoked.id },
        async () => {
          await authService.verifyCredentialUpgrade(acctMember, tntA, {
            currentPassword: 'WrongPassword123!',
          });
        },
      );
    } catch (err) {
      revokedSessionBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(revokedSessionBlocked, true, 'Revoked session calling verifyCredentialUpgrade must be blocked with 401');

    // 负例：已过期的 access 会话调用 verifyCredentialUpgrade 被 401 拦截
    const sessExpired = await sessionService.issue(acctMember, tntA, memNormal, {});
    await kernelPool.query(
      `UPDATE admin_sessions SET expires_at = CURRENT_TIMESTAMP - interval '1 second' WHERE id = $1`,
      [sessExpired.id],
    );
    let expiredSessionBlocked = false;
    try {
      await runWithSecurityContext(
        { accountId: acctMember, tokenType: 'access', sessionId: sessExpired.id },
        async () => {
          await authService.verifyCredentialUpgrade(acctMember, tntA, {
            currentPassword: 'WrongPassword123!',
          });
        },
      );
    } catch (err) {
      expiredSessionBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(expiredSessionBlocked, true, 'Expired session calling verifyCredentialUpgrade must be blocked with 401');

    // 负例：凭据版本陈旧的 account token 调用 verifyCredentialUpgrade 被 401 拦截
    let staleAccountTokenBlocked = false;
    try {
      await runWithSecurityContext(
        { accountId: acctMember, tokenType: 'account', credentialVersion: 'stale_cv_999' },
        async () => {
          await authService.verifyCredentialUpgrade(acctMember, tntA, {
            currentPassword: 'WrongPassword123!',
          });
        },
      );
    } catch (err) {
      staleAccountTokenBlocked = true;
      assert.equal(err.code, 'UNAUTHORIZED');
    }
    assert.equal(staleAccountTokenBlocked, true, 'Stale credentialVersion account token must be blocked with 401');

    // 场景三：在升级弹窗中输入错误的当前密码
    let wrongPwBlocked = false;
    try {
      await runWithSecurityContext(userAuthCtx, async () => {
        await authService.verifyCredentialUpgrade(acctMember, tntA, {
          currentPassword: 'WrongPassword123!',
        });
      });
    } catch (err) {
      wrongPwBlocked = true;
      assert.equal(err.message, '当前密码核验失败');
    }
    assert.equal(wrongPwBlocked, true);

    // 场景四：如果当前密码已满足新策略（测试设置一个符合 12 位的密码）
    // 先为测试账号设一个长密码 "ComplexPass2026!#"
    const longPwHash = await hashPassword('ComplexPass2026!#');
    await kernelPool.query(
      `UPDATE admin_accounts SET password_hash = $1, credential_version = 1 WHERE id = $2`,
      [longPwHash, acctMember],
    );
    userAuthCtx.credentialVersion = computeCredentialVersion(longPwHash);

    // 提交当前密码进行合规核验
    const verifyCompliantRes = await runWithSecurityContext(userAuthCtx, async () => {
      return authService.verifyCredentialUpgrade(acctMember, tntA, {
        currentPassword: 'ComplexPass2026!#',
      });
    });
    assert.equal(verifyCompliantRes.success, true);
    assert.equal(verifyCompliantRes.upgraded, false);

    // 核心防循环断言：global credential_version 绝对未变，密码哈希未变
    const [accAfterVerify] = await kernelPool.query(
      'SELECT password_hash, credential_version FROM admin_accounts WHERE id = $1',
      [acctMember],
    ).then((r) => r.rows);
    assert.equal(accAfterVerify.credential_version, 1);
    assert.equal(accAfterVerify.password_hash, longPwHash);

    // 会员达标记录已更新为最新 policyVersion = 2
    const [memAfterVerify] = await kernelPool.query(
      'SELECT verified_credential_version, verified_policy_version FROM admin_memberships WHERE account_id = $1 AND tenant_id = $2',
      [acctMember, tntA],
    ).then((r) => r.rows);
    assert.equal(memAfterVerify.verified_policy_version, 2);
    assert.equal(memAfterVerify.verified_credential_version, 1);

    // 此时再次进入 Tenant A，守卫顺利放行！
    const enterRes = await runWithSecurityContext(userAuthCtx, async () => {
      return authService.enterTenant(acctMember, tntA, {});
    });
    assert.ok(enterRes.accessToken, 'Should successfully enter Tenant A after compliance check');

    // 场景二：跨租户改密导致凭据失配拦截
    // 用户在宽松租户 B 修改了密码（导致 account.credential_version 递增为 2）
    await runWithSecurityContext(
      {
        accountId: acctMember,
        tenantId: tntB,
        sessionId: enterRes.member.id,
        tokenType: 'account',
        credentialVersion: computeCredentialVersion(longPwHash),
      },
      async () => {
        await authService.changePassword(acctMember, 'Short888');
      },
    );

    const [accAfterBChange] = await kernelPool.query(
      'SELECT password_hash, credential_version FROM admin_accounts WHERE id = $1',
      [acctMember],
    ).then((r) => r.rows);
    assert.equal(accAfterBChange.credential_version, 2);
    userAuthCtx.credentialVersion = computeCredentialVersion(accAfterBChange.password_hash);

    // 切换回租户 A：虽然 verified_policy_version=2，但 verified_credential_version=1 !== account.credential_version=2
    let cvMismatchBlocked = false;
    try {
      await runWithSecurityContext(userAuthCtx, async () => {
        await authService.enterTenant(acctMember, tntA, {});
      });
    } catch (err) {
      cvMismatchBlocked = true;
      assert.equal(err.code, 'CREDENTIAL_UPGRADE_REQUIRED');
    }
    assert.equal(cvMismatchBlocked, true, 'Credential version mismatch must block entrance');

    // 场景五：当前密码为 Short888（仅 8 位不合规），要求升级新密码
    let shortPwBlocked = false;
    try {
      await runWithSecurityContext(userAuthCtx, async () => {
        await authService.verifyCredentialUpgrade(acctMember, tntA, {
          currentPassword: 'Short888',
        });
      });
    } catch (err) {
      shortPwBlocked = true;
      assert.ok(err.message.includes('当前密码不满足租户要求'));
    }
    assert.equal(shortPwBlocked, true);

    // 输入合规新密码完成原子升级
    const upgradeRes = await runWithSecurityContext(userAuthCtx, async () => {
      return authService.verifyCredentialUpgrade(acctMember, tntA, {
        currentPassword: 'Short888',
        newPassword: 'BrandNewSecure2026!#',
      });
    });
    assert.equal(upgradeRes.success, true);
    assert.equal(upgradeRes.upgraded, true);

    // 断言全局 credential_version 递增为 3，且达标记录同步更新
    const [accAfterUpgrade] = await kernelPool.query(
      'SELECT credential_version FROM admin_accounts WHERE id = $1',
      [acctMember],
    ).then((r) => r.rows);
    assert.equal(accAfterUpgrade.credential_version, 3);

    const [memAfterUpgrade] = await kernelPool.query(
      'SELECT verified_credential_version, verified_policy_version FROM admin_memberships WHERE account_id = $1 AND tenant_id = $2',
      [acctMember, tntA],
    ).then((r) => r.rows);
    assert.equal(memAfterUpgrade.verified_credential_version, 3);
    assert.equal(memAfterUpgrade.verified_policy_version, 2);

    // 再次进入 Tenant A，放行！
    const [accAfterUpgrade2] = await kernelPool.query(
      'SELECT password_hash FROM admin_accounts WHERE id = $1',
      [acctMember],
    ).then((r) => r.rows);
    userAuthCtx.credentialVersion = computeCredentialVersion(accAfterUpgrade2.password_hash);
    const enterAfterUpgrade = await runWithSecurityContext(userAuthCtx, async () => {
      return authService.enterTenant(acctMember, tntA, {});
    });
    assert.ok(enterAfterUpgrade.accessToken);

    console.log('  ✓ M2-04-SETTINGS-003 passed.');
  }

  console.log('\n================================================================');
  console.log('=== [M2-04 System Suite] All 9 Standardized Tests Passed (100% GREEN) ===');
  console.log('================================================================\n');
} finally {
  await kernelPool.end();
}
