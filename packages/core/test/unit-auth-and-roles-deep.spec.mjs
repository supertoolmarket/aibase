import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BusinessException } from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { AuthController } from '../dist/auth/auth.controller.js';
import { RolesController } from '../dist/auth/roles.controller.js';
import { MembersController } from '../dist/auth/members.controller.js';
import { MemberQueryService } from '../dist/auth/member-query.service.js';
import { RolesService } from '../dist/auth/roles.service.js';
import { MembersService } from '../dist/auth/members.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';
import { DataScopeService } from '../dist/auth/data-scope.service.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { SessionAdminService } from '../dist/auth/session-admin.service.js';
import { PermissionService, mergeFieldModes } from '../dist/auth/permission.service.js';
import { MfaService } from '../dist/auth/mfa.service.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';

console.log('=== [CORE UNIT SUITE 4] Deep Services & Controllers Coverage ===');

function createChain(result) {
  const p = Promise.resolve(result);
  const chain = {
    from: () => chain,
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    limit: () => chain,
    offset: () => chain,
    orderBy: () => chain,
    returning: () => chain,
    then: p.then.bind(p),
    catch: p.catch.bind(p),
    finally: p.finally.bind(p),
  };
  return chain;
}

function createMockDb(handlers = {}) {
  const db = {
    select: (fields) => createChain(handlers.select ? handlers.select(fields) : []),
    insert: (table) => ({
      values: (val) => createChain(handlers.insert ? handlers.insert(table, val) : [val]),
    }),
    update: (table) => ({
      set: (val) => createChain(handlers.update ? handlers.update(table, val) : [val]),
    }),
    delete: (table) => createChain(handlers.delete ? handlers.delete(table) : []),
    transaction: async (cb) => cb(db),
  };
  return db;
}

function createMockClient(queryHandler) {
  return {
    query: async (sqlOrConfig, params) => {
      if (queryHandler) return queryHandler(sqlOrConfig, params);
      return { rows: [] };
    },
    release: () => {},
  };
}

function createMockPool(queryHandler, clientQueryHandler) {
  return {
    query: async (sql, params) => {
      if (queryHandler) return queryHandler(sql, params);
      return { rows: [] };
    },
    connect: async () => (clientQueryHandler && typeof clientQueryHandler.query === 'function' ? clientQueryHandler : createMockClient(clientQueryHandler || queryHandler)),
  };
}

// -------------------------------------------------------------
// 1. AuthController Remaining Branches
// -------------------------------------------------------------
console.log('--- 1. AuthController Remaining Branches ---');
{
  const mockAuth = {
    register: async (dto) => ({ ok: true, dto }),
    login: async (dto, meta) => ({ ok: true, meta }),
    verifyLoginMfa: async (token, code, meta) => ({ ok: true, token, code }),
    listTenants: async (accId) => [{ id: 't1', name: 'Tenant 1' }],
    enterTenant: async (accId, tenantId, meta) => ({
      refreshToken: 'rf_tok',
      accessToken: 'acc_tok',
      sessionId: 's1',
      member: { id: 'm1', name: 'Member 1' },
      tenant: { id: tenantId, name: 'Tenant 1' },
    }),
    refresh: async (token, meta) => ({ accessToken: 'new_acc_tok', refreshToken: 'new_rf_tok' }),
    logout: async (token, meta, reason) => ({ ok: true }),
    me: async (ctx) => ({ account: { id: ctx.accountId, displayName: 'Test' } }),
    changePassword: async (accId, pw) => ({ ok: true }),
    verifyCredentialUpgrade: async (accId, tId, dto) => ({ success: true }),
    createTenantWithAdmin: async (dto) => ({ tenant: { id: 't_new' } }),
  };

  const mockPermissions = {
    getMemberPermissions: async () => ({
      roles: ['admin'],
      permissions: ['*'],
      dataScope: 'all',
      fieldModes: {},
    }),
    getMyPermissions: async () => [{ code: 'sys:read', type: 'menu' }],
  };

  const mockMfa = {
    status: async (accId) => ({ enabled: false }),
    setup: async (accId, label) => ({ secret: 'sec', qrCode: 'qr' }),
    enable: async (accId, code) => ({ success: true }),
    disable: async (accId, code) => ({ success: true }),
  };

  const mockRateLimiter = {
    checkLimitAsync: async () => {},
    recordFailureAsync: async () => {},
    clearFailureAsync: async () => {},
  };

  const mockMenuLayout = {
    getLayoutForTenant: async () => ({ overrides: [{ id: '1' }], disabledCodes: ['code1'] }),
  };

  const ctrl = new AuthController(
    mockAuth,
    mockPermissions,
    mockMfa,
    mockRateLimiter,
    mockMenuLayout,
  );

  // reqMeta fallback coverage: req without ip and with socket remoteAddress
  const reqWithSocket = { socket: { remoteAddress: '192.168.1.1' }, headers: {} };
  await ctrl.login({ identifier: 'test', password: 'pwd' }, reqWithSocket);

  // reqMeta fallback coverage: req without ip and without socket
  const reqNoSocket = { headers: {} };
  await ctrl.login({ identifier: 'test', password: 'pwd' }, reqNoSocket);

  // tenants endpoint error branches
  await assert.rejects(
    () => ctrl.tenants({ accountId: 'acc1', passwordResetRequired: false }),
    /未授权或伪造的主体请求/,
  );
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(
      () => ctrl.tenants({ accountId: 'acc1', passwordResetRequired: true }),
      /首次登录必须修改初始密码后才能进入租户/,
    );
    const tenants = await ctrl.tenants({ accountId: 'acc1', passwordResetRequired: false });
    assert.equal(tenants.length, 1);
  });

  // selectTenant endpoint error and success branches
  const mockRes = { cookie: () => {}, clearCookie: () => {} };
  await assert.rejects(
    () => ctrl.selectTenant({ accountId: 'acc1' }, { tenantId: 't1' }, reqNoSocket, mockRes),
    /未授权或伪造的主体请求/,
  );
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(
      () => ctrl.selectTenant({ accountId: 'acc1', passwordResetRequired: true }, { tenantId: 't1' }, reqNoSocket, mockRes),
      /首次登录必须修改初始密码后才能进入租户/,
    );
    const sel = await ctrl.selectTenant({ accountId: 'acc1', passwordResetRequired: false }, { tenantId: 't1' }, reqNoSocket, mockRes);
    assert.equal(sel.accessToken, 'acc_tok');
  });

  // switchTenant endpoint error and success branches
  const reqWithCookie = { cookies: { admin2_refresh_token: 'old_rf' }, headers: {} };
  await assert.rejects(
    () => ctrl.switchTenant({ accountId: 'acc1' }, { tenantId: 't1' }, reqWithCookie, mockRes),
    /未授权或伪造的主体请求/,
  );
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(
      () => ctrl.switchTenant({ accountId: 'acc1', passwordResetRequired: true }, { tenantId: 't1' }, reqWithCookie, mockRes),
      /首次登录必须修改初始密码后才能进入租户/,
    );
    // with old refresh token in cookie
    const sw1 = await ctrl.switchTenant({ accountId: 'acc1', passwordResetRequired: false }, { tenantId: 't1' }, reqWithCookie, mockRes);
    assert.equal(sw1.accessToken, 'acc_tok');
    // without old refresh token in cookie
    const sw2 = await ctrl.switchTenant({ accountId: 'acc1', passwordResetRequired: false }, { tenantId: 't1' }, reqNoSocket, mockRes);
    assert.equal(sw2.accessToken, 'acc_tok');
  });

  // refresh and logout endpoints
  const refRes = await ctrl.refresh(reqWithCookie, mockRes);
  assert.equal(refRes.accessToken, 'new_acc_tok');
  await ctrl.logout(reqWithCookie, mockRes);

  // me endpoint error branches
  await assert.rejects(() => ctrl.me({ accountId: 'acc1' }), /未授权或伪造的主体请求/);
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    await assert.rejects(() => ctrl.me({ accountId: 'acc1', tenantId: 't2' }), /主体租户不匹配/);
    const me = await ctrl.me({ accountId: 'acc1', tenantId: 't1' });
    assert.equal(me.account.id, 'acc1');
  });

  // myPermissions endpoint error branches
  await assert.rejects(
    () => ctrl.myPermissions({ passwordResetRequired: true }),
    /首次登录必须修改初始密码后才能查看权限清单/,
  );
  await assert.rejects(
    () => ctrl.myPermissions({ passwordResetRequired: false, tenantId: null, isPlatformOperator: false }),
    /未选择租户上下文，无法获取权限清单/,
  );
  const myP = await ctrl.myPermissions({ passwordResetRequired: false, tenantId: 't1', isPlatformOperator: true });
  assert.equal(myP.length, 1);

  // myPermissions respects Sudo elevation state in business tenants vs system tenant
  const calls = [];
  let activeSudoSession = null;
  let sysTenant = false;
  const ctrlScoped = new AuthController(
    mockAuth,
    {
      isSystemTenant: async () => sysTenant,
      getMyPermissions: async (_m, _t, _op, opts) => {
        calls.push(opts ?? null);
        return opts?.nativeOnly ? [{ code: 'workbench:view', type: 'operation' }] : [{ code: 'sys:all', type: 'operation' }];
      },
    },
    undefined,
    undefined,
    undefined,
    { getActiveSession: async () => activeSudoSession },
    { getConfig: () => ({ superAdmin: { elevationRequired: true } }) },
  );
  const resNative = await ctrlScoped.myPermissions({
    accountId: 'acc_op',
    membershipId: 'mem_biz',
    tenantId: 't_biz',
    isPlatformOperator: true,
    passwordResetRequired: false,
  });
  assert.deepEqual(resNative.map((x) => x.code), ['workbench:view']);
  assert.deepEqual(calls[0], { nativeOnly: true });

  activeSudoSession = { id: 'sudo_1' };
  const resSudo = await ctrlScoped.myPermissions({
    accountId: 'acc_op',
    membershipId: 'mem_biz',
    tenantId: 't_biz',
    isPlatformOperator: true,
    passwordResetRequired: false,
  });
  assert.deepEqual(resSudo.map((x) => x.code), ['sys:all']);
  assert.equal(calls[1], null);

  activeSudoSession = null;
  sysTenant = true;
  const resSys = await ctrlScoped.myPermissions({
    accountId: 'acc_op',
    membershipId: 'mem_sys',
    tenantId: 't_sys',
    isPlatformOperator: true,
    passwordResetRequired: false,
  });
  assert.deepEqual(resSys.map((x) => x.code), ['sys:all']);
  assert.equal(calls[2], null);

  // changePassword endpoint branches
  await assert.rejects(() => ctrl.changePassword({ accountId: 'acc1' }, { newPassword: 'p' }), /未授权或伪造的主体请求/);
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    const cp = await ctrl.changePassword({ accountId: 'acc1' }, { newPassword: 'p' });
    assert.equal(cp.ok, true);
  });

  // verifyCredentialUpgrade endpoint branches
  await assert.rejects(() => ctrl.verifyCredentialUpgrade({ accountId: 'acc1' }, { currentPassword: 'p' }), /未授权或伪造的主体请求/);
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(() => ctrl.verifyCredentialUpgrade({ accountId: 'acc1' }, { currentPassword: 'p' }), /目标租户 ID 不可为空/);
    const upg = await ctrl.verifyCredentialUpgrade({ accountId: 'acc1' }, { currentPassword: 'p', tenantId: 't1' });
    assert.equal(upg.success, true);
  });

  // createTenant endpoint branches
  await assert.rejects(() => ctrl.createTenant({ accountId: 'acc1' }, {}), /非平台运营严禁创建租户/);
  await runWithSecurityContext({ accountId: 'acc1', isPlatformOperator: true }, async () => {
    await assert.rejects(
      () => ctrl.createTenant({ accountId: 'acc1', passwordResetRequired: true }, {}),
      /首次登录或待改密状态严禁执行租户创建操作/,
    );
    const ct = await ctrl.createTenant({ accountId: 'acc1', passwordResetRequired: false }, { name: 'New T' });
    assert.equal(ct.tenant.id, 't_new');
  });

  // mfa endpoints
  const ctrlNoMfa = new AuthController(mockAuth, mockPermissions);
  await assert.rejects(() => ctrlNoMfa.mfaStatus({ accountId: 'a' }), /MFA 服务未启用/);
  await assert.rejects(() => ctrlNoMfa.mfaSetup({ accountId: 'a' }), /MFA 服务未启用/);
  await assert.rejects(() => ctrlNoMfa.mfaEnable({ accountId: 'a' }, { code: '123456' }, reqNoSocket), /MFA 服务未启用/);
  await assert.rejects(() => ctrlNoMfa.mfaDisable({ accountId: 'a' }, { code: '123456' }, reqNoSocket), /MFA 服务未启用/);

  // mfa passwordResetRequired checks
  await assert.rejects(() => ctrl.mfaSetup({ accountId: 'a', passwordResetRequired: true }), /首次登录必须修改初始密码/);
  await assert.rejects(() => ctrl.mfaEnable({ accountId: 'a', passwordResetRequired: true }, { code: '123456' }, reqNoSocket), /首次登录必须修改初始密码/);
  await assert.rejects(() => ctrl.mfaDisable({ accountId: 'a', passwordResetRequired: true }, { code: '123456' }, reqNoSocket), /首次登录必须修改初始密码/);

  // mfa success and error branches
  const st = await ctrl.mfaStatus({ accountId: 'a' });
  assert.equal(st.enabled, false);
  const setup = await ctrl.mfaSetup({ accountId: 'a' });
  assert.equal(setup.secret, 'sec');
  const en = await ctrl.mfaEnable({ accountId: 'a' }, { code: '123456' }, reqWithSocket);
  assert.equal(en.success, true);
  const dis = await ctrl.mfaDisable({ accountId: 'a' }, { code: '123456' }, reqWithSocket);
  assert.equal(dis.success, true);

  // mfa error throwing during enable/disable
  const failingMfa = {
    enable: async () => { throw new Error('ERR_ENABLE'); },
    disable: async () => { throw new Error('ERR_DISABLE'); },
  };
  const ctrlFailingMfa = new AuthController(mockAuth, mockPermissions, failingMfa, mockRateLimiter);
  await assert.rejects(() => ctrlFailingMfa.mfaEnable({ accountId: 'a' }, { code: '123' }, reqNoSocket), /ERR_ENABLE/);
  await assert.rejects(() => ctrlFailingMfa.mfaDisable({ accountId: 'a' }, { code: '123' }, reqNoSocket), /ERR_DISABLE/);

  console.log('✓ AuthController remaining branches 100% verified');
}

// -------------------------------------------------------------
// 2. RolesController Branches
// -------------------------------------------------------------
console.log('--- 2. RolesController Branches ---');
{
  const mockRolesService = {
    listRoles: async (tId, op) => [{ id: 'r1', tenantId: tId }],
    getRole: async (tId, rId, op) => ({ id: rId, tenantId: tId }),
    createRole: async (tId, dto, op) => ({ id: 'new_r', ...dto }),
    updateRole: async (tId, rId, dto, op) => ({ id: rId, ...dto }),
    deleteRole: async (tId, rId, op) => ({ success: true }),
    setRolePermissions: async (tId, rId, perms, op, modes) => ({ success: true }),
    assignMemberRoles: async (tId, mId, roles, op) => ({ success: true }),
    getPermissionsTree: () => [{ code: 'sys', name: '系统' }],
  };

  const ctrl = new RolesController(mockRolesService);

  // missing tenantId error checks
  const noTenantUser = { accountId: 'a1' };
  await assert.rejects(() => ctrl.listRoles(noTenantUser), /未进入租户/);
  await assert.rejects(() => ctrl.getRole(noTenantUser, 'r1'), /未进入租户/);
  await assert.rejects(() => ctrl.createRole(noTenantUser, { code: 'c1', name: 'N1' }), /未进入租户/);
  await assert.rejects(() => ctrl.updateRole(noTenantUser, 'r1', { name: 'N2' }), /未进入租户/);
  await assert.rejects(() => ctrl.deleteRole(noTenantUser, 'r1'), /未进入租户/);
  await assert.rejects(() => ctrl.setRolePermissions(noTenantUser, 'r1', { permissions: ['*'] }), /未进入租户/);
  await assert.rejects(() => ctrl.assignMemberRoles(noTenantUser, 'm1', { roleIds: ['r1'] }), /未进入租户/);

  // valid calls with tenantId
  const validUser = { accountId: 'a1', tenantId: 't1' };
  assert.equal((await ctrl.listRoles(validUser)).length, 1);
  assert.equal((await ctrl.getRole(validUser, 'r1')).id, 'r1');
  assert.equal((await ctrl.createRole(validUser, { code: 'c', name: 'n' })).id, 'new_r');
  assert.equal((await ctrl.updateRole(validUser, 'r1', { name: 'n2' })).name, 'n2');
  assert.equal((await ctrl.deleteRole(validUser, 'r1')).success, true);
  assert.equal((await ctrl.setRolePermissions(validUser, 'r1', { permissions: ['*'] })).success, true);
  assert.equal((await ctrl.assignMemberRoles(validUser, 'm1', { roleIds: ['r1'] })).success, true);
  assert.equal((await ctrl.getPermissionsTree()).length, 1);

  console.log('✓ RolesController branches 100% verified');
}

// -------------------------------------------------------------
// 3. MembersController Branches
// -------------------------------------------------------------
console.log('--- 3. MembersController Branches ---');
{
  const mockMembersService = {
    listMembers: async (tId, q, op) => ({ items: [{ id: 'm1' }], total: 1 }),
    getMember: async (tId, mId, op) => ({ id: mId }),
    createMember: async (tId, dto, op) => ({ id: 'new_m', ...dto }),
    updateMember: async (tId, mId, dto, op) => ({ id: mId, ...dto }),
    updateMemberStatus: async (tId, mId, status, op) => ({ id: mId, status }),
    deleteMember: async (tId, mId, op) => ({ success: true }),
    listPendingInvitations: async () => [{ id: 'inv1' }],
  };

  const ctrl = new MembersController(mockMembersService);

  // missing tenantId checks
  const noTenant = { accountId: 'a1' };
  await assert.rejects(() => ctrl.listMembers(noTenant), /未进入租户/);
  await assert.rejects(() => ctrl.getMember(noTenant, 'm1'), /未进入租户/);
  await assert.rejects(() => ctrl.createMember(noTenant, { name: 'M' }), /未进入租户/);
  await assert.rejects(() => ctrl.updateMember(noTenant, 'm1', { name: 'M' }), /未进入租户/);
  await assert.rejects(() => ctrl.updateMemberStatus(noTenant, 'm1', { status: 'active' }), /未进入租户/);
  await assert.rejects(() => ctrl.deleteMember(noTenant, 'm1'), /未进入租户/);

  // valid calls
  const withTenant = { accountId: 'a1', tenantId: 't1' };
  assert.equal((await ctrl.listMembers(withTenant, '1', '10', 'kw', 'active', 'r1')).total, 1);
  assert.equal((await ctrl.getMember(withTenant, 'm1')).id, 'm1');
  assert.equal((await ctrl.createMember(withTenant, { name: 'M' })).id, 'new_m');
  assert.equal((await ctrl.updateMember(withTenant, 'm1', { name: 'M' })).id, 'm1');
  assert.equal((await ctrl.updateMemberStatus(withTenant, 'm1', { status: 'active' })).status, 'active');
  assert.equal((await ctrl.deleteMember(withTenant, 'm1')).success, true);
  assert.equal((await ctrl.listPendingInvitations()).length, 1);

  console.log('✓ MembersController branches 100% verified');
}

// -------------------------------------------------------------
// 4. MemberQueryService Remaining Branches
// -------------------------------------------------------------
console.log('--- 4. MemberQueryService Remaining Branches ---');
{
  const mockClient = {
    query: async (sql, params) => {
      return {
        rows: [
          { id: 'm1', member_id: 'm1', account_id: 'a1', display_name: 'User 1', name: 'Name 1', username: 'u1', status: 'active', role_id: 'r1' },
        ],
      };
    },
    release: () => {},
  };

  const mockPool = {
    connect: async () => mockClient,
  };

  const mockTenantContext = {
    withPluginSecurityContext: async (tId, cb) => cb(mockClient),
  };

  const s1 = new MemberQueryService(mockPool, mockTenantContext);

  // empty input short-circuit branches
  assert.deepEqual(await s1.resolveHistoricalUserNames([]), {});
  assert.deepEqual(await s1.resolveHistoricalUserProfiles([]), {});
  assert.deepEqual(await s1.filterActiveMembers([]), []);
  assert.deepEqual(await s1.resolveActiveUserIdsByKeyword(''), []);
  assert.equal(await s1.resolveActiveUserId(''), null);
  assert.deepEqual(await s1.resolveDirectRoleMemberIds(''), []);
  assert.deepEqual(await s1.resolveAccountIdsByMemberIds([]), []);

  // options.tx branch
  const txRes = await s1.resolveHistoricalUserNames(['m1'], 't1', { tx: mockClient });
  assert.equal(txRes['m1'], 'User 1');

  // withPluginSecurityContext branch
  await runWithSecurityContext({ accountId: 'a1', sessionId: 's1', tenantId: 't1' }, async () => {
    const profs = await s1.resolveHistoricalUserProfiles(['m1']);
    assert.equal(profs['m1'].name, 'User 1');
    const act = await s1.filterActiveMembers(['m1']);
    assert.equal(act.length, 1);
    const kw = await s1.resolveActiveUserIdsByKeyword('user');
    assert.equal(kw.length, 1);
    const uid = await s1.resolveActiveUserId('m1');
    assert.equal(uid, 'm1');
    const valid = await s1.validateMemberStatus('m1');
    assert.equal(valid.valid, true);
    const roles = await s1.resolveDirectRoleMemberIds('role:r1', 't1');
    assert.equal(roles.length, 1);
    const accs = await s1.resolveAccountIdsByMemberIds(['m1'], 't1');
    assert.deepEqual(accs, ['a1']);

    // Empty/null array filter branches (lines 123, 150, 181)
    assert.deepEqual(await s1.resolveHistoricalUserNames(null, 't1'), {});
    assert.deepEqual(await s1.resolveHistoricalUserNames([''], 't1'), {});
    assert.deepEqual(await s1.resolveHistoricalUserProfiles(null, 't1'), {});
    assert.deepEqual(await s1.resolveHistoricalUserProfiles([''], 't1'), {});
    assert.deepEqual(await s1.filterActiveMembers(null, 't1'), []);
    assert.deepEqual(await s1.filterActiveMembers([''], 't1'), []);

    // resolveDirectRoleMemberIds empty branch (line 305)
    assert.deepEqual(await s1.resolveDirectRoleMemberIds('', 't1'), []);
    assert.deepEqual(await s1.resolveDirectRoleMemberIds(null, 't1'), []);
  });

  // resolveActiveUserId empty rows -> null (line 261)
  // validateMemberStatus disabled row (line 291)
  const sDisabled = new MemberQueryService({
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('LIMIT 1')) return { rows: [] };
        return { rows: [{ id: 'm1', status: 'disabled', name: 'Disabled' }] };
      },
      release: () => {},
    }),
  });
  assert.equal(await sDisabled.resolveActiveUserId('m_none', 't1'), null);
  const valDisabled = await sDisabled.validateMemberStatus('m1', 't1');
  assert.equal(valDisabled.valid, false);
  assert.equal(valDisabled.message, '用户处于非激活状态');

  // tenantId missing and pool missing branches
  const sNoPool = new MemberQueryService(null, null);
  await assert.rejects(() => sNoPool.resolveHistoricalUserNames(['m1']), /缺少可信租户作用域/);
  await assert.rejects(() => sNoPool.resolveHistoricalUserNames(['m1'], 't1'), /内核数据库连接池未就绪/);

  // client query error triggering rollback in fallback short transaction (lines 107-110)
  const sThrowClient = new MemberQueryService({
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT DISTINCT')) {
          throw new Error('QUERY_EXPLODED');
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  }, null);
  await assert.rejects(() => sThrowClient.resolveDirectRoleMemberIds('r1', 't1'), /QUERY_EXPLODED/);

  // resolveDirectRoleMemberIds with roleRef having empty stripped value (line 308)
  assert.deepEqual(await sThrowClient.resolveDirectRoleMemberIds('role:', 't1'), []);

  // resolveAccountIdsByMemberIds with empty/null input (line 333)
  assert.deepEqual(await sThrowClient.resolveAccountIdsByMemberIds([], 't1'), []);
  assert.deepEqual(await sThrowClient.resolveAccountIdsByMemberIds(null, 't1'), []);
  assert.deepEqual(await sThrowClient.resolveAccountIdsByMemberIds([''], 't1'), []);

  // withScopedClient fallback when securityContext has accountId but NO sessionId (line 89)
  // and resolveHistoricalUserProfiles with username null (line 167)
  const sProfiles = new MemberQueryService({
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('admin_memberships')) {
          return { rows: [{ id: 'm1', username: null, display_name: 'Name 1' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  }, { withPluginSecurityContext: () => {} });
  await runWithSecurityContext({ accountId: 'a1', sessionId: null }, async () => {
    const profilesRes = await sProfiles.resolveHistoricalUserProfiles(['m1'], 't1');
    assert.equal(profilesRes['m1'].username, undefined);
    assert.equal(profilesRes['m1'].name, 'Name 1');
  });

  console.log('✓ MemberQueryService remaining branches 100% verified');
}

// -------------------------------------------------------------
// 5. RolesService Branches
// -------------------------------------------------------------
console.log('--- 5. RolesService Branches ---');
{
  const mockPermService = {
    getMemberPermissions: async (mId, tId) => ({
      isSuperAdmin: mId === 'm_super',
      permissions: mId === 'm_super' ? ['*'] : ['sys:role:list', 'sys:role:create', 'sys:role:update', 'sys:role:assign', 'perm1'],
      dataScope: 'all',
      fieldModes: {},
    }),
    checkPermission: (perms, isSuper, target) => {
      if (isSuper) return true;
      if (Array.isArray(target)) return target.some((p) => perms.includes(p));
      return perms.includes(target);
    },
    validateGrantablePermissions: (callerPerms, isSuper, targetPerms) => {
      if (isSuper) return;
      for (const p of targetPerms) {
        if (!callerPerms.includes(p)) {
          throw new BusinessException('FORBIDDEN', `权限不可授予: ${p}`);
        }
      }
    },
  };

  let mockRows = {
    memberships: [{ id: 'm_normal', tenantId: 't1', accountId: 'acc_normal', status: 'active' }],
    roles: [
      { id: 'r_admin', tenantId: 't1', code: 'admin', name: 'Admin', isSuperAdmin: true, isSystem: true, status: 'active' },
      { id: 'r_normal', tenantId: 't1', code: 'normal', name: 'Normal', isSuperAdmin: false, isSystem: false, status: 'active' },
    ],
    rolePermissions: [
      { roleId: 'r_admin', permission: '*', fieldMode: null, tenantId: 't1' },
      { roleId: 'r_normal', permission: 'field:user:email', fieldMode: 'readonly', tenantId: 't1' },
    ],
  };

  const mockDb = createMockDb({
    select: (fields) => {
      return mockRows.roles;
    },
    insert: (table, val) => [val],
    update: (table, val) => [val],
    delete: (table) => [],
  });

  const rolesService = new RolesService(mockDb, mockPermService, new PermissionRegistry());
  assert.ok(rolesService.getPermissionsTree());

  // 1. #resolveOperatorContext security branches
  // Missing context
  await assert.rejects(() => rolesService.listRoles('t1'), /未提供可信安全上下文/);

  // Tenant mismatch
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't2' }, async () => {
    await assert.rejects(() => rolesService.listRoles('t1'), /跨租户越权操作阻断/);
  });

  // Account mismatch with operator
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    await assert.rejects(() => rolesService.listRoles('t1', { accountId: 'acc_other' }), /操作人主体身份校验不一致/);
  });

  // Platform operator bypasses member checks
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const list = await rolesService.listRoles('t1');
    assert.ok(Array.isArray(list));
  });

  // Normal user without membership in tenant
  const dbNoMember = createMockDb({ select: () => [] });
  const rolesNoMember = new RolesService(dbNoMember, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    await assert.rejects(() => rolesNoMember.listRoles('t1'), /操作人未绑定当前租户有效成员身份/);
  });

  // Normal user suppliedMemberId mismatch
  const dbWithMember = createMockDb({
    select: () => [{ id: 'm_normal', status: 'active' }],
    insert: (t, v) => [v],
    update: (t, v) => [v],
    delete: () => [],
  });
  const rolesWithMember = new RolesService(dbWithMember, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    await assert.rejects(
      () => rolesWithMember.listRoles('t1', { accountId: 'acc_normal', membershipId: 'm_other' }),
      /操作人成员身份校验不一致/,
    );
  });

  // Normal user lacking required permission
  const permServiceNoPerm = {
    getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: [] }),
    checkPermission: () => false,
    validateGrantablePermissions: () => {},
  };
  const rolesNoPerm = new RolesService(dbWithMember, permServiceNoPerm);
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    await assert.rejects(() => rolesNoPerm.listRoles('t1'), /缺少必要操作权限/);
  });

  // 2. getRole branches
  const dbRoleNotFound = createMockDb({ select: () => [] });
  const rolesNotFound = new RolesService(dbRoleNotFound, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    await assert.rejects(() => rolesNotFound.getRole('t1', 'r_none'), /角色不存在/);
  });

  // getRole with field modes
  const dbRoleWithField = createMockDb({
    select: (fields) => {
      // First call role, second call perms
      return [{ id: 'r1', code: 'c1', permission: 'field:dept:name', fieldMode: 'readonly' }];
    },
  });
  const rolesWithField = new RolesService(dbRoleWithField, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const role = await rolesWithField.getRole('t1', 'r1');
    assert.equal(role.fieldModes['field:dept:name'], 'readonly');
  });

  // 3. createRole branches
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    // admin code reserved
    await assert.rejects(
      () => rolesWithMember.createRole('t1', { code: 'admin', name: 'A' }, {}),
      /为系统内置超管保留编码/,
    );

    // duplicate code
    const dbDup = createMockDb({ select: () => [{ id: 'r_existing' }] });
    const rolesDup = new RolesService(dbDup, mockPermService);
    await assert.rejects(
      () => rolesDup.createRole('t1', { code: 'existing', name: 'E' }, {}),
      /已存在/,
    );

    // success with dataScope
    const dbSuccess = createMockDb({
      select: () => [],
      insert: (t, v) => [{ id: 'r_new', ...v }],
    });
    const rolesSuccess = new RolesService(dbSuccess, mockPermService);
    const cr = await rolesSuccess.createRole('t1', { code: 'c_new', name: 'N', dataScope: 'dept' }, {});
    assert.equal(cr.code, 'c_new');
  });

  // 4. updateRole branches
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    // not found
    await assert.rejects(() => rolesNotFound.updateRole('t1', 'r_none', {}, {}), /角色不存在/);
  });

  // non-superadmin modifying superadmin role
  const dbSuperRole = createMockDb({
    select: () => [{ id: 'r_admin', isSuperAdmin: true, isSystem: true, code: 'admin' }],
  });
  const rolesSuperRole = new RolesService(dbSuperRole, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    await assert.rejects(
      () => rolesSuperRole.updateRole('t1', 'r_admin', { name: 'New' }, { membershipId: 'r_admin' }),
      /非超管无权修改超管角色/,
    );
  });

  // modifying system admin role status to disabled
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    await assert.rejects(
      () => rolesSuperRole.updateRole('t1', 'r_admin', { status: 'disabled' }, {}),
      /系统内置超级管理员角色禁止修改或删除/,
    );
  });

  // updateRole payload fields update
  const dbUpdateSuccess = createMockDb({
    select: () => [{ id: 'r_normal', isSuperAdmin: false, isSystem: false, status: 'active', code: 'n' }],
    update: (t, v) => [{ id: 'r_normal', ...v }],
  });
  const rolesUpd = new RolesService(dbUpdateSuccess, mockPermService);
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const upd = await rolesUpd.updateRole('t1', 'r_normal', {
      name: 'N',
      description: 'D',
      i18n_name: { en: 'EN' },
      status: 'active',
      dataScope: 'self',
      customScope: { depts: [] },
    }, {});
    assert.equal(upd.name, 'N');
  });

  // 5. deleteRole branches
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    await assert.rejects(() => rolesNotFound.deleteRole('t1', 'r_none'), /角色不存在/);
    await assert.rejects(() => rolesSuperRole.deleteRole('t1', 'r_admin'), /系统内置超级管理员角色禁止修改或删除/);
    const delRes = await rolesUpd.deleteRole('t1', 'r_normal');
    assert.equal(delRes.success, true);
  });

  // 6. setRolePermissions branches
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    // missing sys:role:update
    const noUpdatePerm = {
      getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: [] }),
      checkPermission: () => false,
      validateGrantablePermissions: () => {},
    };
    const rNoUpd = new RolesService(dbWithMember, noUpdatePerm);
    await assert.rejects(
      () => rNoUpd.setRolePermissions('t1', 'r1', ['p1'], {}),
      /缺少角色权限配置权限/,
    );
  });

  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    // role not found
    await assert.rejects(
      () => rolesNotFound.setRolePermissions('t1', 'r_none', ['p1'], {}),
      /角色不存在/,
    );

    // non-superadmin modifying superadmin perms
    const rSuper = new RolesService(dbSuperRole, {
      getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: ['sys:role:update', 'p1'] }),
      checkPermission: () => true,
      validateGrantablePermissions: () => {},
    });
    await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
      await assert.rejects(
        () => rSuper.setRolePermissions('t1', 'r_admin', ['p1'], { membershipId: 'r_admin' }),
        /非超管无权修改超管角色权限/,
      );
    });

    // success with fieldModes
    const rSuccess = new RolesService(dbUpdateSuccess, mockPermService);
    const res = await rSuccess.setRolePermissions('t1', 'r_normal', ['p1'], {}, { 'field:dept:name': 'readonly' });
    assert.equal(res.count, 2);
  });

  // 7. assignMemberRoles branches
  await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
    // missing sys:role:assign
    const noAssignPerm = {
      getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: [] }),
      checkPermission: () => false,
      validateGrantablePermissions: () => {},
    };
    const rNoAssign = new RolesService(dbWithMember, noAssignPerm);
    await assert.rejects(
      () => rNoAssign.assignMemberRoles('t1', 'm1', ['r1'], {}),
      /缺少角色分配权限/,
    );
  });

  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    // target member not found
    const dbTargetNotFound = createMockDb({ select: () => [] });
    const rTargetNotFound = new RolesService(dbTargetNotFound, mockPermService);
    await assert.rejects(
      () => rTargetNotFound.assignMemberRoles('t1', 'm_nonexistent', ['r1'], {}),
      /目标成员不存在或已被停用/,
    );

    // target roles length mismatch
    const dbTargetMemberFound = createMockDb({
      select: (fields) => {
        // Return 1 member, but 0 roles
        return [{ id: 'm1', status: 'active' }];
      },
    });
    const rRoleMismatch = new RolesService(dbTargetMemberFound, mockPermService);
    await assert.rejects(
      () => rRoleMismatch.assignMemberRoles('t1', 'm1', ['r1', 'r2'], {}),
      /部分角色不存在或不属于当前租户/,
    );

    // non-superadmin assigning superadmin role
    const dbSuperRoleMatch = createMockDb({
      select: () => [{ id: 'm1', status: 'active', isSuperAdmin: true }],
    });
    const rNonSuperAssigningSuper = new RolesService(dbSuperRoleMatch, {
      getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: ['sys:role:assign'] }),
      checkPermission: () => true,
      validateGrantablePermissions: () => {},
    });
    await runWithSecurityContext({ accountId: 'acc_normal', tenantId: 't1' }, async () => {
      await assert.rejects(
        () => rNonSuperAssigningSuper.assignMemberRoles('t1', 'm1', ['r_super'], { membershipId: 'm1' }),
        /非超管严禁分配超级管理员特权角色/,
      );
    });

    // success with empty roles & non-empty roles
    const dbAssignSuccess = createMockDb({
      select: () => [{ id: 'm1', status: 'active' }],
      transaction: async (cb) => cb(dbAssignSuccess),
      delete: () => [],
      insert: () => [],
    });
    const rAssignSuccess = new RolesService(dbAssignSuccess, mockPermService);
    const assign0 = await rAssignSuccess.assignMemberRoles('t1', 'm1', [], {});
    assert.equal(assign0.count, 0);

    // assignMemberRoles with non-empty roles (covers lines 423-432)
    let assignCall = 0;
    const dbAssignNonEmpty = createMockDb({
      select: (fields) => {
        assignCall++;
        if (assignCall === 1) return [{ id: 'm1', status: 'active' }];
        if (assignCall === 2) return [{ id: 'r1', isSuperAdmin: false }];
        return [{ permission: 'sys:read' }];
      },
      transaction: async (cb) => cb(dbAssignNonEmpty),
      delete: () => [],
      insert: () => [],
    });
    const rAssignNonEmpty = new RolesService(dbAssignNonEmpty, mockPermService);
    const assign1 = await rAssignNonEmpty.assignMemberRoles('t1', 'm1', ['r1'], { isSuperAdmin: true });
    assert.equal(assign1.count, 1);

    // getRole with fieldMode null vs string (covers line 135)
    let roleCall = 0;
    const dbRoleFieldModes = createMockDb({
      select: (fields) => {
        roleCall++;
        if (roleCall === 1) return [{ id: 'r1', tenantId: 't1', code: 'r1', name: 'R1' }];
        return [
          { permission: 'field:user:email', fieldMode: 'readonly' },
          { permission: 'field:user:phone', fieldMode: null },
        ];
      },
    });
    const rFields = new RolesService(dbRoleFieldModes, mockPermService);
    const roleWithFields = await rFields.getRole('t1', 'r1');
    assert.equal(roleWithFields.fieldModes['field:user:email'], 'readonly');
    assert.equal(roleWithFields.fieldModes['field:user:phone'], 'editable');

    // updating system role description without changing status (covers line 204)
    const updSysRole = await rolesSuperRole.updateRole('t1', 'r_admin', { description: 'Updated admin description' }, {});
    assert.ok(updSysRole);

    // setRolePermissions edge cases (lines 303, 330, 336)
    const dbUpdatePerms = createMockDb({
      select: () => [{ id: 'r1', tenantId: 't1', code: 'r1', isSuperAdmin: false }],
      delete: () => [],
      insert: () => [],
      transaction: async (cb) => cb(dbUpdatePerms),
    });
    const rolesUpdPerms = new RolesService(dbUpdatePerms, mockPermService);
    // with empty permissions & non-field mode in fieldModes
    const resEmpty = await rolesUpdPerms.setRolePermissions('t1', 'r1', [], {
      permissions: ['*'],
      isSuperAdmin: true,
    }, { 'sys:read': 'editable' });
    assert.equal(resEmpty.count, 0);

    // with field permission missing from fieldModes
    const resField = await rolesUpdPerms.setRolePermissions('t1', 'r1', ['field:phone'], {
      permissions: ['*'],
      isSuperAdmin: true,
    }, {});
    assert.equal(resField.count, 1);
  });

  console.log('✓ RolesService branches 100% verified');
}

// -------------------------------------------------------------
// 6. MembersService Branches
// -------------------------------------------------------------
console.log('--- 6. MembersService Branches ---');
{
  const mockPermService = {
    getMemberPermissions: async (mId, tId) => ({
      isSuperAdmin: mId === 'm_super',
      permissions: ['sys:member:list', 'sys:member:create', 'sys:member:update', 'sys:member:delete'],
      dataScope: 'self',
      fieldModes: {
        'field:member:identifier': 'hidden',
        'field:member:username': 'hidden',
        'field:member:name': 'hidden',
        'field:member:status': 'hidden',
      },
    }),
    checkPermission: () => true,
  };

  const mockDataScopeService = {
    resolveMemberScope: async (mId, tId, scope) => ({
      visibleMemberIds: ['m1'],
    }),
  };

  const mockClient = createMockClient();
  const mockPool = createMockPool(async () => ({ rows: [] }), mockClient);

  // DB for listMembers
  const mockDb = createMockDb({
    select: () => [
      {
        id: 'm1',
        accountId: 'acc1',
        tenantId: 't1',
        username: 'u1',
        name: 'Member 1',
        status: 'active',
        createdAt: new Date().toISOString(),
      },
    ],
    insert: (t, v) => [v],
    update: (t, v) => [v],
    delete: () => [],
  });

  const membersService = new MembersService(
    mockDb,
    mockPool,
    mockPermService,
    undefined,
    mockDataScopeService,
  );

  // 1. #resolveOperatorContext
  await assert.rejects(() => membersService.listMembers('t1'), /未提供可信安全上下文/);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't2' }, async () => {
    await assert.rejects(() => membersService.listMembers('t1'), /跨租户越权操作阻断/);
  });
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(() => membersService.listMembers('t1', {}, { accountId: 'a2' }), /操作人主体身份校验不一致/);
  });

  // 2. listMembers with filters and hidden fields
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    const res = await membersService.listMembers('t1', {
      page: 1,
      pageSize: 10,
      keyword: 'mem',
      status: 'active',
      roleId: 'r1',
    }, { membershipId: 'm1' });
    assert.equal(res.page, 1);
  });

  // 3. getMember branches: not found & out of scope
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const dbEmpty = createMockDb({ select: () => [] });
    const mEmpty = new MembersService(dbEmpty, mockPool, mockPermService);
    await assert.rejects(() => mEmpty.getMember('t1', 'm_nonexistent'), /成员不存在/);
  });

  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    // out of scope
    const scopeEmpty = { resolveMemberScope: async () => ({ visibleMemberIds: ['m_other'] }) };
    const mScope = new MembersService(mockDb, mockPool, mockPermService, undefined, scopeEmpty);
    await assert.rejects(() => mScope.getMember('t1', 'm1', { membershipId: 'm1' }), /无权访问或操作数据范围之外的成员/);
  });

  // 4. updateMember branches: not found & out of scope
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const dbEmpty = createMockDb({ select: () => [] });
    const mEmpty = new MembersService(dbEmpty, mockPool, mockPermService);
    await assert.rejects(() => mEmpty.updateMember('t1', 'm_nonexistent', {}, {}), /成员不存在/);
  });

  // 5. updateMemberStatus & deleteMember branches
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    const dbEmpty = createMockDb({ select: () => [], update: () => [], delete: () => [] });
    const mEmpty = new MembersService(dbEmpty, mockPool, mockPermService);
    await assert.rejects(() => mEmpty.updateMemberStatus('t1', 'm_nonexistent', 'disabled', {}), /成员不存在/);
    await assert.rejects(() => mEmpty.deleteMember('t1', 'm_nonexistent', {}), /成员不存在/);

    // success delete
    const dbDeleteSuccess = createMockDb({
      select: () => [],
      delete: () => [{ id: 'm1' }],
    });
    const mDelSuccess = new MembersService(dbDeleteSuccess, mockPool, mockPermService);
    const delRes = await mDelSuccess.deleteMember('t1', 'm1', {});
    assert.equal(delRes.success, true);
  });

  // 6. listPendingInvitations
  await assert.rejects(() => membersService.listPendingInvitations(), /未授权主体/);
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    const invRes = await membersService.listPendingInvitations();
    assert.ok(Array.isArray(invRes));
  });

  // 7. checkPhone branches
  const dbPhoneFound = createMockDb({
    select: () => [{ accountId: 'acc_phone', displayName: 'Phone User' }],
  });
  const mPhoneFound = new MembersService(dbPhoneFound, mockPool, mockPermService);
  const chk1 = await mPhoneFound.checkPhone('13800000000');
  assert.equal(chk1.exists, true);
  assert.equal(chk1.account.id, 'acc_phone');

  const dbPhoneNotFound = createMockDb({ select: () => [] });
  const mPhoneNotFound = new MembersService(dbPhoneNotFound, mockPool, mockPermService);
  const chk2 = await mPhoneNotFound.checkPhone('13900000000');
  assert.equal(chk2.exists, false);

  // 8. acceptInvitation & cancelInvitation branches
  await assert.rejects(() => membersService.acceptInvitation('t1', 'inv1'), /未授权主体/);
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    // invitation not found
    const mInvNone = new MembersService(createMockDb({ select: () => [] }), mockPool, mockPermService);
    await assert.rejects(() => mInvNone.acceptInvitation('t1', 'inv_none'), /邀请记录不存在/);

    // caller account mismatch
    const mInvMismatch = new MembersService(createMockDb({ select: () => [{ id: 'inv1', tenantId: 't1', accountId: 'other_acc' }] }), mockPool, mockPermService);
    await assert.rejects(() => mInvMismatch.acceptInvitation('t1', 'inv1'), /无权接受非本人的邀请/);

    // canceled
    const mInvCanceled = new MembersService(createMockDb({ select: () => [{ id: 'inv1', tenantId: 't1', accountId: 'acc1', status: 'canceled' }] }), mockPool, mockPermService);
    await assert.rejects(() => mInvCanceled.acceptInvitation('t1', 'inv1'), /邀请已被撤销或取消/);

    // expired
    const mInvExpired = new MembersService(createMockDb({
      select: () => [{ id: 'inv1', tenantId: 't1', accountId: 'acc1', status: 'pending', expiresAt: '2020-01-01T00:00:00Z' }],
      update: () => [],
    }), mockPool, mockPermService);
    await assert.rejects(() => mInvExpired.acceptInvitation('t1', 'inv1'), /邀请链接已失效过期/);

    // not pending
    const mInvProcessed = new MembersService(createMockDb({
      select: () => [{ id: 'inv1', tenantId: 't1', accountId: 'acc1', status: 'accepted', expiresAt: '2099-01-01T00:00:00Z' }],
    }), mockPool, mockPermService);
    await assert.rejects(() => mInvProcessed.acceptInvitation('t1', 'inv1'), /该邀请已被处理/);

    // cancelInvitation not found & not pending
    let cancelNoneCalls = 0;
    const mCancelNone = new MembersService(createMockDb({
      select: () => {
        cancelNoneCalls++;
        if (cancelNoneCalls === 1) return [{ id: 'm1', status: 'active', accountId: 'acc1' }];
        return [];
      },
    }), mockPool, mockPermService);
    await assert.rejects(() => mCancelNone.cancelInvitation('t1', 'inv_none', { membershipId: 'm1' }), /邀请记录不存在/);

    let cancelProcCalls = 0;
    const mCancelProc = new MembersService(createMockDb({
      select: () => {
        cancelProcCalls++;
        if (cancelProcCalls === 1) return [{ id: 'm1', status: 'active', accountId: 'acc1' }];
        return [{ id: 'inv1', tenantId: 't1', status: 'accepted' }];
      },
    }), mockPool, mockPermService);
    await assert.rejects(() => mCancelProc.cancelInvitation('t1', 'inv1', { membershipId: 'm1' }), /仅可撤回处于待确认状态的邀请/);

    // cancelInvitation success
    let cancelSuccCalls = 0;
    const mCancelSuccess = new MembersService(createMockDb({
      select: () => {
        cancelSuccCalls++;
        if (cancelSuccCalls === 1) return [{ id: 'm1', status: 'active', accountId: 'acc1' }];
        return [{ id: 'inv1', tenantId: 't1', status: 'pending' }];
      },
      update: () => [{ id: 'inv1', status: 'canceled' }],
    }), mockPool, mockPermService);
    const cancelRes = await mCancelSuccess.cancelInvitation('t1', 'inv1', { membershipId: 'm1' });
    assert.equal(cancelRes.success, true);
  });

  // 9. updateMemberStatus superadmin defense & fieldMode check
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    // status mode hidden
    const permStatusHidden = {
      ...mockPermService,
      getMemberPermissions: async () => ({
        isSuperAdmin: false,
        permissions: ['sys:member:update'],
        fieldModes: { 'field:member:status': 'hidden' },
      }),
    };
    const mStatusHidden = new MembersService(mockDb, mockPool, permStatusHidden, undefined, mockDataScopeService);
    await assert.rejects(() => mStatusHidden.updateMemberStatus('t1', 'm1', 'disabled', { membershipId: 'm1' }), /仅限只读或隐藏/);

    // target is superadmin member
    const dbTargetSuper = createMockDb({
      select: (f) => [
        { id: 'm1', status: 'active', isSuperAdmin: true, isPlatformOperator: false },
      ],
    });
    const permTargetSuper = {
      ...mockPermService,
      getMemberPermissions: async () => ({
        isSuperAdmin: true,
        permissions: ['sys:member:update', 'sys:member:delete'],
        fieldModes: { 'field:member:status': 'editable' },
      }),
    };
    const mTargetSuper = new MembersService(dbTargetSuper, mockPool, permTargetSuper, undefined, mockDataScopeService);
    await assert.rejects(() => mTargetSuper.updateMemberStatus('t1', 'm1', 'disabled', { membershipId: 'm1' }), /系统内置超级管理员不可停用或移除/);
    await assert.rejects(() => mTargetSuper.deleteMember('t1', 'm1', { membershipId: 'm1' }), /系统内置超级管理员不可停用或移除/);

    // platform operator inside system tenant is protected; inside business tenant can be deleted by another admin
    const dbPlatformInSys = createMockDb({
      select: () => [{ id: 'm_op', status: 'active', isSuperAdmin: false, isPlatformOperator: true, isSystemTenant: true, tenantSlug: 'platform' }],
    });
    const mPlatformInSys = new MembersService(dbPlatformInSys, mockPool, permTargetSuper, undefined, mockDataScopeService);
    await assert.rejects(() => mPlatformInSys.deleteMember('t1', 'm_op', { membershipId: 'm_other' }), /系统内置超级管理员不可停用或移除/);

    let bizSel = 0;
    const dbPlatformInBiz = createMockDb({
      select: () => {
        bizSel += 1;
        if (bizSel === 1) return [{ id: 'm_other' }];
        return [{ id: 'm_op', status: 'active', isSuperAdmin: false, isPlatformOperator: true, isSystemTenant: false, tenantSlug: 'demo' }];
      },
      delete: () => [{ id: 'm_op' }],
    });
    const mPlatformInBiz = new MembersService(dbPlatformInBiz, mockPool, permTargetSuper, undefined, mockDataScopeService);
    assert.deepEqual(await mPlatformInBiz.deleteMember('t1', 'm_op', { membershipId: 'm_other' }), { success: true });

    // self-disable and self-delete are blocked even for non-super member
    const dbSelfMember = createMockDb({
      select: () => [{ id: 'm_self', status: 'active', isSuperAdmin: false, isPlatformOperator: false, isSystemTenant: false, tenantSlug: 'demo' }],
    });
    const mSelfMember = new MembersService(dbSelfMember, mockPool, permTargetSuper, undefined, mockDataScopeService);
    await assert.rejects(() => mSelfMember.updateMemberStatus('t1', 'm_self', 'disabled', { membershipId: 'm_self' }), /不可停用或移除当前正在登录的成员账号/);
    await assert.rejects(() => mSelfMember.deleteMember('t1', 'm_self', { membershipId: 'm_self' }), /不可停用或移除当前正在登录的成员账号/);
  });

  // 10. createMember role check: non-superadmin allocating superadmin role
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1' }, async () => {
    const dbSuperRole = createMockDb({
      select: (f) => [
        { id: 'm1', status: 'active' }, // operator
        { id: 'r_super', isSuperAdmin: true }, // target role
      ],
    });
    const permNormal = {
      ...mockPermService,
      getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: ['sys:member:create'] }),
    };
    const mCreateSuperRole = new MembersService(dbSuperRole, mockPool, permNormal, undefined, mockDataScopeService);
    await assert.rejects(
      () => mCreateSuperRole.createMember('t1', { type: 'phone', identifier: '13800000000', roleIds: ['r_super'] }, { membershipId: 'm1' }),
      /超级管理员角色仅限超管分配/,
    );
  });

  console.log('✓ MembersService branches 100% verified');
}

// -------------------------------------------------------------
// 7. AuthService Branches
// -------------------------------------------------------------
console.log('--- 7. AuthService Branches ---');
{
  const mockToken = {
    signAccountToken: () => 'acc_token',
    signAccessToken: () => 'access_token',
    signMfaToken: () => 'mfa_token',
    verifyMfaToken: (tok) => (tok === 'valid_mfa' ? { accountId: 'acc_mfa', cv: 'cv1' } : null),
  };

  const mockSessions = {
    issue: async () => ({ id: 's1', token: 'rf1', revokedSessionIds: ['s_old'] }),
    rotate: async (tok) => (tok === 'rf_valid' ? { session: { currentTenantId: 't1', currentMemberId: 'm1', accountId: 'a1', id: 's1' }, token: 'rf_new' } : null),
    revoke: async () => ({ accountId: 'a1' }),
    findById: async (id) => (id === 's_valid' ? { id, revokedAt: null, expiresAt: new Date(Date.now() + 100000).toISOString() } : null),
    revokeByAccountExcept: async () => ['s_revoked'],
    publishKickedEvents: async () => {},
  };

  const mockRateLimiter = {
    checkLimitAsync: async () => {},
    recordFailureAsync: async () => {},
    clearFailureAsync: async () => {},
    unlock: async () => true,
  };

  const mockPermService = {
    getMemberPermissions: async () => ({
      roles: ['admin'],
      permissions: ['*'],
      dataScope: 'all',
      fieldModes: {},
    }),
    getMyPermissions: async () => [{ code: 'field:user:email', type: 'field' }],
  };

  const mockCompliance = {
    getConfig: () => ({ session: { accessTokenTtlMin: 30 } }),
    snapshotDefaultForTenant: async () => {},
  };

  const mockMenuLayout = {
    getLayoutForTenant: async () => ({ overrides: [], disabledCodes: [] }),
  };

  // Mock pool client
  let clientQueryHandler = null;
  const mockClient = {
    query: async (sql, params) => {
      if (clientQueryHandler) return clientQueryHandler(sql, params);
      return { rows: [] };
    },
    release: () => {},
  };
  const mockPool = {
    query: async (sql, params) => ({ rows: [] }),
    connect: async () => mockClient,
  };

  const mockDb = createMockDb({
    select: () => [{ id: 'acc1', passwordHash: 'hash', status: 'active', isPlatformOperator: false, passwordResetRequired: false }],
    insert: (t, v) => [v],
    update: (t, v) => [v],
  });

  const authService = new AuthService(
    mockDb,
    mockPool,
    mockSessions,
    mockRateLimiter,
    mockPermService,
    mockToken,
    undefined,
    mockCompliance,
    mockMenuLayout,
  );

  // unlockAccount
  assert.equal(await authService.unlockAccount('acc1'), true);

  // login branches: invalid credentials / disabled login methods
  // disabled login method
  const dbDisabledLogin = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: false, phone: false, username: false } } }],
  });
  const authDisabledLogin = new AuthService(dbDisabledLogin, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authDisabledLogin.login({ identifier: 'test@example.com', password: 'pw' }),
    /账号或密码错误/,
  );

  // account not found
  const dbNoAcc = createMockDb({
    select: (fields) => {
      // return settings first, then empty account
      return [];
    },
  });
  const authNoAcc = new AuthService(dbNoAcc, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authNoAcc.login({ identifier: 'test@example.com', password: 'pw' }),
    /账号或密码错误/,
  );

  // verifyLoginMfa branches
  await assert.rejects(() => authService.verifyLoginMfa('invalid_token', '123456'), /MFA 会话已过期/);

  // refresh branches
  await assert.rejects(() => authService.refresh('invalid_rf', {}), /登录已过期/);
  const refRes = await authService.refresh('rf_valid', {});
  assert.equal(refRes.accessToken, 'access_token');

  // logout branches
  await authService.logout('rf_valid', {});

  // me branches
  await assert.rejects(() => authService.me({ accountId: 'a1' }), /安全上下文缺失/);
  await runWithSecurityContext({ accountId: 'a1' }, async () => {
    await assert.rejects(() => authService.me({ accountId: 'a2' }), /主体身份不匹配/);
    await assert.rejects(() => authService.me({ accountId: 'a1', tenantId: 't1' }), /主体租户不匹配/);

    const meRes = await authService.me({ accountId: 'a1' });
    assert.equal(meRes.account.id, 'acc1');
  });

  // me in access token mode with active tenant
  await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1', tokenType: 'access', isPlatformOperator: true }, async () => {
    const meAccess = await authService.me({ accountId: 'acc1', tenantId: 't1', tokenType: 'access' });
    assert.ok(meAccess.account);
  });

  // changePassword branches
  await assert.rejects(() => authService.changePassword('acc1', 'new_pw'), /操作主体缺失/);
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(() => authService.changePassword('acc2', 'new_pw'), /无权修改其他账号的密码/);
  });

  // enterTenant security context branches
  await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /安全上下文缺失/);
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(() => authService.enterTenant('acc2', 't1', {}), /请求主体与目标账号不匹配/);
  });

  // initializeTenantAdminRole operator check
  await assert.rejects(() => authService.initializeTenantAdminRole('t1'), /非平台运营严禁直接调用租户管理员初始化/);

  console.log('✓ AuthService branches 100% verified');
}

await import('./test-addon.mjs');
await import('./test-auth-addon.mjs');

console.log('\n===============================================================');
console.log('=== [CORE UNIT SUITE 4] ALL TESTS PASSED! 100% GREEN ===');
console.log('===============================================================\n');
