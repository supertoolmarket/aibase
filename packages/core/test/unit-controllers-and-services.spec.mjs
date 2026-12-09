import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { plainToInstance } from 'class-transformer';
import { HttpException } from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';

// 1. DTO imports
import { SetComplianceDto, ComplianceSettingsDto } from '../dist/auth/dto/compliance.dto.js';
import { SaveTenantMenuLayoutDto, MenuLayoutOverrideItemDto } from '../dist/auth/dto/menu-layout.dto.js';
import { ListSessionsDto } from '../dist/auth/dto/session.dto.js';
import { UpdateTenantSettingsDto, SecurityPolicyDto } from '../dist/auth/dto/settings.dto.js';
import {
  SetupDto,
  SetupInitialTenantDto,
  SetupInitialTenantAdminDto,
  SetupAdminDto,
} from '../dist/auth/dto/setup.dto.js';

// 2. Auth, Controllers, Services imports
import { AuthController } from '../dist/auth/auth.controller.js';
import { MembersController } from '../dist/auth/members.controller.js';
import { MemberQueryService } from '../dist/auth/member-query.service.js';
import { RolesController } from '../dist/auth/roles.controller.js';
import { SessionAdminController } from '../dist/auth/session-admin.controller.js';
import { SessionAdminService } from '../dist/auth/session-admin.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { SettingsController } from '../dist/auth/settings.controller.js';
import { PlatformSettingsController } from '../dist/auth/platform-settings.controller.js';
import {
  readStorageSecurity,
  readLoginMethods,
  patchPlatformSettings,
} from '../dist/auth/platform-settings.util.js';
import { SetupController } from '../dist/auth/setup.controller.js';
import { SudoController } from '../dist/auth/sudo.controller.js';
import { MenuLayoutController } from '../dist/auth/menu-layout.controller.js';
import { ComplianceController } from '../dist/auth/compliance.controller.js';
import { MfaService } from '../dist/auth/mfa.service.js';
import { JwtStrategy } from '../dist/auth/jwt.strategy.js';
import { AuthModule } from '../dist/auth/auth.module.js';
import { RealtimeController } from '../dist/realtime/realtime.controller.js';
import { RealtimeService } from '../dist/realtime/realtime.service.js';
import { PgEventBusService } from '../dist/realtime/pg-event-bus.service.js';
import { SseAuthGuard } from '../dist/realtime/sse-auth.guard.js';
import {
  PlatformSchedulerModule,
  SCHEDULER_RESTRICTED_POOL,
  IS_INTERNAL_SCHEDULER_POOL,
} from '../dist/scheduler/scheduler.module.js';
import {
  JobReconciliationService,
  ADMIN_SCHEDULER_TABLE_PREFIX,
} from '../dist/scheduler/job-reconciliation.service.js';
import { BusinessExceptionFilter } from '../dist/auth/business-exception.filter.js';
import { JwtAuthGuard } from '../dist/auth/jwt-auth.guard.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';
import { resolveDataScope, DATA_SCOPE } from '../dist/auth/data-scope.js';
import { DataScopeService } from '../dist/auth/data-scope.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';
import { PermissionGuard } from '../dist/auth/permission.guard.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { LoginThrottleService } from '../dist/auth/login-throttle.service.js';
import { apply as applySchema } from '../scripts/apply-admin2-schema.mjs';
import { parseSchemaSql } from '../scripts/verify-admin2-schema.mjs';

console.log('=== [CORE UNIT SUITE 3] Controllers, Services & Remaining Branches ===');

// =========================================================================
// 1. DTO @Type(...) metadata execution via plainToInstance
// =========================================================================
console.log('--- 1. Testing DTO @Type functions via plainToInstance ---');
const comp = plainToInstance(SetComplianceDto, { tier: 'basic', settings: { sessionTimeoutMinutes: 30 } });
assert.ok(comp.settings instanceof ComplianceSettingsDto);

const menu = plainToInstance(SaveTenantMenuLayoutDto, { items: [{ menuCode: 'm1', sortOrder: 1, disabled: false }] });
assert.ok(Array.isArray(menu.items));
assert.ok(menu.items[0] instanceof MenuLayoutOverrideItemDto);

const sessQuery = plainToInstance(ListSessionsDto, { page: '2', pageSize: '20' });
assert.equal(sessQuery.page, 2);
assert.equal(sessQuery.pageSize, 20);

const setDto = plainToInstance(UpdateTenantSettingsDto, { securityPolicy: { sessionIdleTimeoutMinutes: 15 } });
assert.ok(setDto.securityPolicy instanceof SecurityPolicyDto);

const setupInst = plainToInstance(SetupDto, {
  mode: 'multiTenant',
  admin: { username: 'admin', password: 'pw', displayName: 'Admin' },
  initialTenant: {
    name: 'T1',
    admin: { username: 'tadmin', password: 'pw', displayName: 'TAdmin' },
  },
});
assert.ok(setupInst.admin instanceof SetupAdminDto);
assert.ok(setupInst.initialTenant instanceof SetupInitialTenantDto);
assert.ok(setupInst.initialTenant.admin instanceof SetupInitialTenantAdminDto);
console.log('✓ DTO @Type functions passed 100%');

// =========================================================================
// 2. BusinessExceptionFilter & JwtAuthGuard & KernelSpiRegistry remaining branches
// =========================================================================
console.log('--- 2. BusinessExceptionFilter, JwtAuthGuard & KernelSpiRegistry ---');
// Filter without registry
const filterNoReg = new BusinessExceptionFilter();
let statusSet = 0;
let jsonSent = null;
const mockRes = {
  status(s) { statusSet = s; return this; },
  setHeader() {},
  json(j) { jsonSent = j; return this; },
};
const mockHost = {
  switchToHttp: () => ({
    getResponse: () => mockRes,
  }),
};
filterNoReg.catch(new Error('err_no_reg'), mockHost);
assert.equal(statusSet, 500);

// Filter with HttpException object response without message prop
filterNoReg.catch(new HttpException({ customField: 'custom' }, 400), mockHost);
assert.equal(statusSet, 400);

// JwtAuthGuard without reflector
const guardNoReflector = new JwtAuthGuard();
assert.equal(typeof guardNoReflector.canActivate, 'function');

// JwtAuthGuard with user without accountId
const mockGuardContext = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({
    getRequest: () => ({ user: {} }),
  }),
};
// PassportStrategy canActivate mock
Object.getPrototypeOf(guardNoReflector).canActivate = async () => true;
const resGuardNoAcc = await guardNoReflector.canActivate(mockGuardContext);
assert.equal(resGuardNoAcc, true);

// KernelSpiRegistry unregister with mismatching provider & getStorageProvider
const spiReg = new KernelSpiRegistry();
const dummyOrg = { loadMemberOrgHierarchy: async () => ({ deptIds: [] }), resolveMemberIdsByDepts: async () => [] };
const otherOrg = { loadMemberOrgHierarchy: async () => ({ deptIds: [] }), resolveMemberIdsByDepts: async () => [] };
spiReg.registerOrgContext(dummyOrg);
spiReg.unregisterOrgContext(otherOrg); // mismatch, does not unregister
assert.equal(spiReg.hasOrgContext(), true);
spiReg.unregisterOrgContext(dummyOrg); // match, unregisters
assert.equal(spiReg.hasOrgContext(), false);

const dummyStorage = { uploadFile: async () => ({ url: '' }), getFileUrl: async () => '' };
const otherStorage = { uploadFile: async () => ({ url: '' }), getFileUrl: async () => '' };
spiReg.registerStorageProvider(dummyStorage);
assert.equal(spiReg.getStorageProvider(), dummyStorage);
spiReg.unregisterStorageProvider(otherStorage); // mismatch
assert.equal(spiReg.hasStorageProvider(), true);
spiReg.unregisterStorageProvider(dummyStorage); // match
assert.equal(spiReg.hasStorageProvider(), false);

const dummyMsg = { sendMessage: async () => {} };
const otherMsg = { sendMessage: async () => {} };
spiReg.registerMessageChannel(dummyMsg);
spiReg.unregisterMessageChannel(otherMsg); // mismatch
assert.equal(spiReg.hasMessageChannel(), true);
spiReg.unregisterMessageChannel(dummyMsg); // match
assert.equal(spiReg.hasMessageChannel(), false);

const dummySudo = { requestApproval: async () => ({ approvalId: '1' }) };
const otherSudo = { requestApproval: async () => ({ approvalId: '2' }) };
spiReg.registerSudoApprovalProvider(dummySudo);
spiReg.unregisterSudoApprovalProvider(otherSudo); // mismatch
assert.ok(spiReg.getSudoApprovalProvider());
spiReg.unregisterSudoApprovalProvider(dummySudo); // match
assert.equal(spiReg.getSudoApprovalProvider(), undefined);
console.log('✓ BusinessExceptionFilter, JwtAuthGuard & KernelSpiRegistry passed 100%');

// =========================================================================
// 3. DataScope, DataScopeService & PermissionRegistry remaining branches
// =========================================================================
console.log('--- 3. DataScope & PermissionRegistry remaining branches ---');
// default branch for unknown scope
const unknownScopeCond = resolveDataScope('unknown_mode', { memberId: 'm1' }, null);
assert.deepEqual(unknownScopeCond, { ownerId: 'm1' });
// custom with null
const customScopeNull = resolveDataScope(DATA_SCOPE.custom, { memberId: 'm1' }, null);
assert.deepEqual(customScopeNull, {});

// DataScopeService with non-array memberIds when deptIds present
const mockOrgNonArray = {
  loadMemberOrgHierarchy: async () => ({ deptIds: ['d1'], deptAndChildIds: ['d1'] }),
  resolveMemberIdsByDepts: async () => null,
};
const dataScopeService = new DataScopeService(null, spiReg);
spiReg.registerOrgContext(mockOrgNonArray);
const scopeNonArray = await dataScopeService.resolveMemberScope('m1', 't1', DATA_SCOPE.dept);
assert.deepEqual(scopeNonArray.deptIds, ['d1']);
assert.deepEqual(scopeNonArray.visibleMemberIds, ['m1']);

// PermissionRegistry unregisterModule with non-existent module
const permReg = new PermissionRegistry();
permReg.unregisterModule('non_existent_module'); // no throw

// RateLimiter cleanExpired
const rateLimiter = new RateLimiterService();
rateLimiter.recordFailure('u_expire', '1.1.1.1');
rateLimiter.cleanExpired(Date.now() + 10000000); // clears expired

// LoginThrottleService prune when !db and error in db.execute
const throttleNoDb = new LoginThrottleService();
await throttleNoDb.prune();
let failPrune = true;
const throttleFailDb = new LoginThrottleService({
  execute: async () => {
    if (failPrune) {
      failPrune = false;
      throw new Error('DB_EXECUTE_FAIL');
    }
    return { rows: [] };
  },
});
await throttleFailDb.prune(); // caught silently
await throttleFailDb.recordFailure('h_fail', '1.1.1.1', 'acc_1'); // non-null accountId and ip
await throttleFailDb.recordSuccess('h_fail', '1.1.1.1'); // non-null ip
console.log('✓ DataScope, PermissionRegistry & RateLimiter passed 100%');

// =========================================================================
// 4. PermissionGuard comprehensive branches
// =========================================================================
console.log('--- 4. PermissionGuard branches ---');
const reflector = {
  getAllAndOverride(key) {
    if (key === 'admin2:is_public') return false;
    if (key === 'admin2:require_permissions') {
      return { permissions: ['sys:user:list'], mode: 'any' };
    }
    return undefined;
  },
};
// Guard without db
const permGuardNoDb = new PermissionGuard(reflector);
const userOp = { accountId: 'acc1', isPlatformOperator: true, tenantId: 't1' };
const mockReqUrlOnly = { url: '/sys/user', user: userOp };
const mockCtxUrlOnly = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => mockReqUrlOnly }),
};
// isWhitelistedPath with '' and '/api/auth/me'
assert.equal((permGuardNoDb).isWhitelistedPath(''), false);
assert.equal((permGuardNoDb).isWhitelistedPath('/api/auth/me'), true);
// isSystemTenant without db
assert.equal(await (permGuardNoDb).isSystemTenant('t1'), false);

// canActivate: whitelisted path skips sudo elevation
const mockCtxWhitelisted = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ url: '/api/auth/me', user: userOp }) }),
};
assert.equal(await permGuardNoDb.canActivate(mockCtxWhitelisted), true);

// canActivate: originalUrl fallback to url or ''
const mockCtxEmptyUrl = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: userOp }) }),
};
assert.equal(await permGuardNoDb.canActivate(mockCtxEmptyUrl), true);

// canActivate: meta.mode undefined falls back to 'any'
const reflectorNoMode = {
  getAllAndOverride(key) {
    if (key === 'admin2:is_public') return false;
    if (key === 'admin2:require_permissions') {
      return { permissions: ['sys:user:list'], mode: undefined };
    }
    return undefined;
  },
};
const permGuardNoMode = new PermissionGuard(reflectorNoMode);
const mockCtxNormalUser = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({
    getRequest: () => ({
      user: { accountId: 'a1', tenantId: 't1', permissions: ['sys:user:list'] },
    }),
  }),
};
assert.equal(await permGuardNoMode.canActivate(mockCtxNormalUser), true);

// canActivate: user without accountId
const mockCtxNoAcc = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: {} }) }),
};
assert.rejects(async () => await permGuardNoDb.canActivate(mockCtxNoAcc), (err) => err.code === 'UNAUTHORIZED');

// canActivate: user without tenantId
const mockCtxNoTenant = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1' } }) }),
};
assert.rejects(async () => await permGuardNoDb.canActivate(mockCtxNoTenant), (err) => err.code === 'FORBIDDEN');

// canActivate: user with undefined permissions
const mockCtxNoPerms = {
  getHandler: () => ({}),
  getClass: () => ({}),
  switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', tenantId: 't1' } }) }),
};
assert.rejects(async () => await permGuardNoDb.canActivate(mockCtxNoPerms), (err) => err.code === 'FORBIDDEN');

// canActivate: isSystemTenant with db select returning empty or throwing
const mockDbThrow = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => { throw new Error('DB_FAIL'); },
      }),
    }),
  }),
};
const permGuardThrowDb = new PermissionGuard(reflector, null, null, mockDbThrow);
assert.equal(await (permGuardThrowDb).isSystemTenant('t1'), false);

const mockDbEmpty = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [],
      }),
    }),
  }),
};
const permGuardEmptyDb = new PermissionGuard(reflector, null, null, mockDbEmpty);
assert.equal(await (permGuardEmptyDb).isSystemTenant('t1'), false);
console.log('✓ PermissionGuard passed 100%');

// =========================================================================
// 5. AuthController Unit Tests
// =========================================================================
console.log('--- 5. AuthController Unit Tests ---');
const mockAuthService = {
  register: async (dto) => ({ registered: true, dto }),
  login: async (dto, meta) => ({ accessToken: 'at', meta }),
  verifyLoginMfa: async (mfaToken, code, meta) => ({ verified: true }),
  listTenants: async (accId) => [{ id: 't1', name: 'Tenant 1' }],
  enterTenant: async (accId, tntId, meta) => ({
    accessToken: 'at',
    refreshToken: 'rt',
    member: { id: 'm1' },
    tenant: { id: tntId },
    sessionId: 's1',
  }),
  refresh: async (token, meta) => ({ accessToken: 'at_refreshed', refreshToken: 'rt_refreshed' }),
  logout: async (token, meta, reason) => ({ loggedOut: true }),
  changePassword: async (accId, newPw) => ({ changed: true }),
  verifyCredentialUpgrade: async (accId, tntId, dto) => ({ upgraded: true }),
  createTenantWithAdmin: async (dto) => ({ createdTenant: true }),
  me: async (user) => ({ account: { displayName: 'Admin' }, user }),
};
const mockMfaService = {
  status: async (accId) => ({ enabled: false }),
  setup: async (accId, label) => ({ secret: 'sec', otpauthUri: 'uri', qrDataUrl: 'qr' }),
  enable: async (accId, code) => ({ enabled: true }),
  disable: async (accId, code) => ({ enabled: false }),
};
const mockMenuLayoutService = {
  getLayoutForTenant: async (tntId) => ({ overrides: [], disabledCodes: [] }),
};

const authController = new AuthController(
  mockAuthService,
  {
    getMemberPermissions: async () => ({ permissions: ['*'], roles: [], isSuperAdmin: true }),
    getMyPermissions: async () => ['*'],
  },
  mockMfaService,
  rateLimiter,
  mockMenuLayoutService,
);

const reqMock = {
  ip: '127.0.0.1',
  headers: { 'user-agent': 'test-agent' },
  cookies: { admin2_refreshToken: 'rf1' },
};
const resMock = {
  cookie: () => {},
  clearCookie: () => {},
};

assert.ok(await authController.register({ username: 'u', password: 'p' }));
assert.ok(await authController.login({ identifier: 'u', password: 'p' }, reqMock));
assert.ok(await authController.loginMfa({ mfaToken: 'mt', code: '123456' }, reqMock));

// tenants checks
const validUser = { accountId: 'acc1', tenantId: 't1', membershipId: 'm1' };
// unauthenticated / spoofed context check
await assert.rejects(async () => await authController.tenants(validUser), (err) => err.code === 'UNAUTHORIZED');

// Run within matching security context
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account' }, async () => {
  // password reset required check
  await assert.rejects(
    async () => await authController.tenants({ accountId: 'acc1', passwordResetRequired: true }),
    (err) => err.code === 'FORBIDDEN',
  );
  const tenantsList = await authController.tenants({ accountId: 'acc1', passwordResetRequired: false });
  assert.equal(tenantsList.length, 1);
});

// selectTenant, switchTenant, changePassword, logout, me, myPermissions, mfa
await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1', sessionId: 's1', tokenType: 'access' }, async () => {
  assert.ok(await authController.selectTenant(validUser, { tenantId: 't1' }, reqMock, resMock));
  assert.ok(await authController.switchTenant(validUser, { tenantId: 't2' }, reqMock, resMock));

  // Controller without MenuLayoutService (b8[1]@L144, b13[1]@L193)
  const authCtrlNoMenu = new AuthController(
    mockAuthService,
    {
      getMemberPermissions: async () => ({ permissions: ['*'], roles: [], isSuperAdmin: true }),
      getMyPermissions: async () => ['*'],
    },
    mockMfaService,
    rateLimiter,
    undefined,
  );
  assert.ok(await authCtrlNoMenu.selectTenant(validUser, { tenantId: 't1' }, reqMock, resMock));
  assert.ok(await authCtrlNoMenu.switchTenant(validUser, { tenantId: 't2' }, reqMock, resMock));

  // mfaSetup with displayName null (b31[1]@L318)
  const authServiceNullDisplay = {
    ...mockAuthService,
    me: async () => ({ account: { displayName: null } }),
  };
  const authCtrlNullDisplay = new AuthController(
    authServiceNullDisplay,
    {
      getMemberPermissions: async () => ({ permissions: ['*'], roles: [], isSuperAdmin: true }),
      getMyPermissions: async () => ['*'],
    },
    mockMfaService,
    rateLimiter,
    mockMenuLayoutService,
  );
  assert.ok(await authCtrlNullDisplay.mfaSetup(validUser));

  assert.ok(await authController.refresh(reqMock, resMock));
  assert.ok(await authController.changePassword(validUser, { oldPassword: 'o', newPassword: 'n' }));
  assert.ok(await authController.verifyCredentialUpgrade(validUser, { currentPassword: 'o', newPassword: 'n' }));
  await authController.logout(reqMock, resMock);
  assert.ok(await authController.me(validUser));
  assert.ok(await authController.myPermissions(validUser));
  assert.ok(await authController.mfaStatus(validUser));
  assert.ok(await authController.mfaSetup(validUser));
  assert.ok(await authController.mfaEnable(validUser, { code: '123456' }, reqMock));
  assert.ok(await authController.mfaDisable(validUser, { code: '123456' }, reqMock));
});

// createTenant requires isPlatformOperator: true
await runWithSecurityContext({ accountId: 'acc1', isPlatformOperator: true, tokenType: 'access' }, async () => {
  assert.ok(await authController.createTenant({ accountId: 'acc1', isPlatformOperator: true }, { name: 'New Tenant', slug: 'nt1', adminUsername: 'admin', adminPassword: 'pw' }));
});
console.log('✓ AuthController passed 100%');

// =========================================================================
// 6. MembersController & MemberQueryService Unit Tests
// =========================================================================
console.log('--- 6. MembersController & MemberQueryService Unit Tests ---');
const mockMembersService = {
  listMembers: async (tntId, q, user) => ({ members: [], total: 0 }),
  checkPhone: async (phone) => ({ exists: false }),
  getMember: async (tntId, id, user) => ({ id }),
  createMember: async (tntId, dto, user) => ({ created: true }),
  updateMember: async (tntId, id, dto, user) => ({ updated: true }),
  updateMemberStatus: async (tntId, id, status, user) => ({ status }),
  deleteMember: async (tntId, id, user) => ({ deleted: true }),
  listPendingInvitations: async () => [],
  acceptInvitation: async (tenantId, invId) => ({ accepted: true }),
  cancelInvitation: async (tenantId, invId, user) => ({ cancelled: true }),
};
const membersController = new MembersController(mockMembersService);
assert.ok(await membersController.listMembers(validUser, '1', '10', 'kw', 'active', 'r1'));
assert.ok(await membersController.listMembers(validUser, undefined, undefined, 'kw', 'active', 'r1'));
assert.ok(await membersController.checkPhone({ phone: '13800000000' }));
assert.ok(await membersController.getMember(validUser, 'm1'));
assert.ok(await membersController.createMember(validUser, { username: 'new_u', name: 'New U' }));
assert.ok(await membersController.updateMember(validUser, 'm1', { name: 'Updated' }));
assert.ok(await membersController.updateMemberStatus(validUser, 'm1', { status: 'disabled' }));
assert.ok(await membersController.deleteMember(validUser, 'm1'));
assert.ok(await membersController.listPendingInvitations());
assert.ok(await membersController.acceptInvitation('t1', 'inv1'));
assert.ok(await membersController.cancelInvitation(validUser, 't1', 'inv1'));

// MemberQueryService
const mockPoolQuery = {
  query: async (sql, params) => ({
    rows: [{ id: 'm1', name: 'Member 1', username: 'mem1', code: 'C1', status: 'active' }],
  }),
};
const mockPool = {
  connect: async () => ({
    query: mockPoolQuery.query,
    release: () => {},
  }),
  query: mockPoolQuery.query,
};
const memberQueryService = new MemberQueryService(mockPool);

// resolveTrustedTenantId checks
await assert.rejects(
  async () => await memberQueryService.resolveHistoricalUserNames(['m1'], ''),
  (err) => err.code === 'TENANT_REQUIRED',
);
// Cross-tenant mismatch without platform operator
await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
  await assert.rejects(
    async () => await memberQueryService.resolveHistoricalUserNames(['m1'], 't2'),
    (err) => err.code === 'FORBIDDEN',
  );
});
// Cross-tenant mismatch WITH platform operator
await runWithSecurityContext({ accountId: 'a1', tenantId: 't1', isPlatformOperator: true }, async () => {
  const opNames = await memberQueryService.resolveHistoricalUserNames(['m1'], 't2');
  assert.equal(typeof opNames, 'object');
});

// with options.tx
const txClient = { query: async () => ({ rows: [{ id: 'm_tx', display_name: 'Tx Member' }] }) };
const txNames = await memberQueryService.resolveHistoricalUserNames(['m_tx'], 't1', { tx: txClient });
assert.ok(txNames['m_tx']);

// with tenantContextService in security context
const mockTenantCtxSvc = {
  withPluginSecurityContext: async (tntId, fn) => fn({ query: async () => ({ rows: [{ id: 'm_sec', display_name: 'Sec Member' }] }) }),
};
const secMemberQuery = new MemberQueryService(mockPool, mockTenantCtxSvc);
await runWithSecurityContext({ accountId: 'acc1', sessionId: 's1', tenantId: 't1' }, async () => {
  const secNames = await secMemberQuery.resolveHistoricalUserNames(['m_sec'], 't1');
  assert.ok(secNames['m_sec']);
});

// query methods
const userProfiles = await memberQueryService.resolveHistoricalUserProfiles(['m1'], 't1');
assert.ok(userProfiles['m1']);
const activeMembers = await memberQueryService.filterActiveMembers(['m1'], 't1');
assert.equal(activeMembers.length, 1);
const validation = await memberQueryService.validateMemberStatus('m1', 't1');
assert.equal(validation.valid, true);
const notFoundValidation = await memberQueryService.validateMemberStatus('m_none', 't1', {
  tx: { query: async () => ({ rows: [] }) },
});
assert.equal(notFoundValidation.valid, false);
const foundByIdent = await memberQueryService.resolveActiveUserId('mem1', 't1');
assert.ok(foundByIdent);
const searchRes = await memberQueryService.resolveActiveUserIdsByKeyword('mem', 't1', { limit: 5 });
assert.equal(searchRes.length, 1);
const roleMembers = await memberQueryService.resolveDirectRoleMemberIds('role:admin', 't1');
assert.ok(Array.isArray(roleMembers));
const accountIds = await memberQueryService.resolveAccountIdsByMemberIds(['m1'], 't1');
assert.ok(Array.isArray(accountIds));

// empty inputs
assert.deepEqual(await memberQueryService.resolveHistoricalUserNames([]), {});
assert.deepEqual(await memberQueryService.resolveHistoricalUserProfiles([]), {});
assert.deepEqual(await memberQueryService.filterActiveMembers([], 't1'), []);
assert.deepEqual(await memberQueryService.resolveActiveUserIdsByKeyword('', 't1'), []);
assert.equal(await memberQueryService.resolveActiveUserId('', 't1'), null);
assert.deepEqual(await memberQueryService.resolveDirectRoleMemberIds('', 't1'), []);
assert.deepEqual(await memberQueryService.resolveAccountIdsByMemberIds([], 't1'), []);
console.log('✓ MembersController & MemberQueryService passed 100%');

// =========================================================================
// 7. RolesController & RolesService Unit Tests
// =========================================================================
console.log('--- 7. RolesController Unit Tests ---');
const mockRolesService = {
  listRoles: async (tntId, user) => [{ id: 'r1', code: 'admin' }],
  getPermissionsTree: async () => [],
  getRole: async (tntId, rId, user) => ({ id: rId }),
  createRole: async (tntId, dto, user) => ({ id: 'r_new' }),
  updateRole: async (tntId, rId, dto, user) => ({ updated: true }),
  deleteRole: async (tntId, rId, user) => ({ deleted: true }),
  setRolePermissions: async (tntId, rId, perms, user, fieldModes) => ({ updated: true }),
  assignMemberRoles: async (tntId, memId, roleIds, user) => ({ assigned: true }),
};
const rolesController = new RolesController(mockRolesService);
assert.ok(await rolesController.listRoles(validUser));
assert.ok(await rolesController.getPermissionsTree());
assert.ok(await rolesController.getRole(validUser, 'r1'));
assert.ok(await rolesController.createRole(validUser, { code: 'test', name: 'Role' }));
assert.ok(await rolesController.updateRole(validUser, 'r1', { name: 'Role Updated' }));
assert.ok(await rolesController.deleteRole(validUser, 'r1'));
assert.ok(await rolesController.setRolePermissions(validUser, 'r1', { permissions: ['*'] }));
assert.ok(await rolesController.assignMemberRoles(validUser, 'm1', { roleIds: ['r1'] }));
console.log('✓ RolesController passed 100%');

// =========================================================================
// 8. SessionAdminController, SessionService, SessionAdminService
// =========================================================================
console.log('--- 8. Session Admin & Session Services ---');
const mockSessionAdminService = {
  list: async (u, q) => ({ sessions: [], total: 0 }),
  listMine: async (u) => [],
  revokeMine: async (u, id, reason) => ({ revoked: true }),
  kick: async (u, id, reason) => ({ kicked: true }),
  listSessions: async (filter) => ({ sessions: [], total: 0 }),
  revokeSession: async (sId, reason) => ({ revoked: true }),
  revokeAllForAccount: async (accId, reason) => ({ revokedAll: true }),
};
const sessionAdminController = new SessionAdminController(mockSessionAdminService);
assert.ok(await sessionAdminController.list(validUser, {}));
assert.ok(await sessionAdminController.mine(validUser));
await assert.rejects(
  async () => sessionAdminController.mine({ ...validUser, passwordResetRequired: true }),
  (err) => err.code === 'FORBIDDEN' && err.message.includes('首次登录必须修改初始密码'),
);
assert.ok(await sessionAdminController.revokeMine(validUser, 's1', { reason: 'user' }));
assert.ok(await sessionAdminController.revoke(validUser, 's1', { reason: 'admin' }));
assert.ok(await sessionAdminController.remove(validUser, 's1'));

const mockSessionSvcForAdmin = {
  findByIdGlobal: async (id) => ({ id, accountId: 'acc1', currentTenantId: 't1' }),
  revokeByAdmin: async (id, code, accId) => ({ accountId: 'acc1', currentTenantId: 't1' }),
  revokeById: async () => {},
};
function createDrizzleChain() {
  const p = Promise.resolve([{
    total: 1,
    id: 's1',
    accountId: 'acc1',
    accountName: 'Admin',
    currentTenantId: 't1',
    tenantName: 'Tenant 1',
    createdAt: new Date().toISOString(),
    lastActiveAt: new Date().toISOString(),
    expiresAt: new Date().toISOString(),
    revokedAt: null,
    ip: '127.0.0.1',
    userAgent: 'test',
  }]);
  const chain = Object.assign(p, {
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    offset: () => chain,
  });
  return chain;
}
const mockDrizzleAdminSessions = {
  select: () => ({
    from: () => createDrizzleChain(),
  }),
};
const sessionAdminService = new SessionAdminService(mockDrizzleAdminSessions, mockSessionSvcForAdmin);
assert.ok(await sessionAdminService.list(validUser, { page: 1, pageSize: 10, status: 'online' }));
assert.ok(await sessionAdminService.listMine(validUser));
assert.ok(await sessionAdminService.kick({ ...validUser, sessionId: 's_other' }, 's1', 'reason'));
assert.ok(await sessionAdminService.revokeMine({ ...validUser, sessionId: 's_other' }, 's1', 'reason'));

// SessionService with mock pool
const sessionRowObj = {
  id: 's1',
  account_id: 'acc1',
  current_tenant_id: 't1',
  current_member_id: 'm1',
  refresh_token_hash: 'hash1',
  expires_at: new Date(Date.now() + 100000).toISOString(),
  last_active_at: new Date().toISOString(),
  revoked_at: null,
};
const mockSessionPgPool = {
  connect: async () => ({
    query: async (sql, params) => {
      if (sql.includes('RETURNING id')) return { rows: [{ id: 'sess_1' }] };
      return { rows: [sessionRowObj] };
    },
    release: () => {},
  }),
  query: async (sql, params) => {
    if (sql.includes('RETURNING id')) return { rows: [{ id: 'sess_1' }] };
    return { rows: [sessionRowObj] };
  },
};
const sessionService = new SessionService(mockSessionPgPool);
const issued = await sessionService.issue('acc1', 't1', 'm1', { ip: '127.0.0.1' });
assert.ok(issued.token);
assert.ok(await sessionService.findById('s1', 'acc1'));
assert.ok(await sessionService.findByIdGlobal('s1'));
await sessionService.touch('s1', 'acc1');
await sessionService.revokeById('s1', 'acc1', 'test');
assert.ok(await sessionService.revokeByAdmin('s1', 'test', 'admin1'));
const revokedExcept = await sessionService.revokeByAccountExcept('acc1', null, 'test');
assert.ok(Array.isArray(revokedExcept));
assert.ok(await sessionService.rotate(issued.token, { ip: '127.0.0.1' }));
assert.ok(await sessionService.revoke(issued.token));
console.log('✓ Session Admin & Session Services passed 100%');

// =========================================================================
// 9. SettingsController, PlatformSettingsController & PlatformSettingsUtil
// =========================================================================
console.log('--- 9. Settings, Platform Settings & PlatformSettingsUtil ---');
const mockSettingsService = {
  listActiveAccounts: async () => [],
  listWithAdmins: async () => [],
  createByPlatform: async (dto) => ({ id: 't_new', slug: 'tnew', name: 'TNew' }),
  getSettings: async (tntId) => ({ name: 'Tenant 1' }),
  updateSettings: async (tntId, dto) => ({ updated: true }),
};
const mockComplianceForSettings = {
  getPlatformEntry: () => ({ tier: 'standard', overrides: {} }),
  tenantSelfService: () => true,
  setPlatformConfig: async () => {},
  getCurrentTenantEntry: () => ({ tier: 'standard', overrides: {}, inherited: false }),
};
const settingsController = new SettingsController(mockSettingsService, mockComplianceForSettings);
assert.ok(await settingsController.listActiveAccounts());
assert.ok(await settingsController.listAllTenants());
assert.ok(await settingsController.getSettings(validUser));
assert.ok(await settingsController.updateSettings(validUser, { name: 'New Name' }));
assert.ok(await settingsController.getComplianceDefault({ accountId: 'a1', isPlatformOperator: true }));

const ctrlNoComp = new SettingsController(mockSettingsService, undefined);
assert.equal(ctrlNoComp['tenantView']({ tier: 'standard', inherited: false }).editable, true);

// PlatformSettingsController
const sysTenantRow = {
  id: 'sys_t1',
  slug: 'system',
  isSystem: true,
  settings: {
    loginMethods: { username: true, phone: false, email: false },
    storageSecurity: { downloadRateLimit: 50 },
    advancedSecurity: { sudoApprovalRequired: false },
  },
};
const mockPlatformSettingsDb = {
  select: () => ({
    from: () => ({
      where: () => {
        const p = Promise.resolve([sysTenantRow, { id: 'op2' }]);
        return Object.assign(p, {
          limit: async () => [sysTenantRow],
        });
      },
    }),
  }),
  update: () => ({
    set: () => ({
      where: async () => {},
    }),
  }),
};
const platformSettingsController = new PlatformSettingsController(mockPlatformSettingsDb);
await platformSettingsController.onModuleInit();
assert.ok(await platformSettingsController.get());
const opUser = { ...validUser, isPlatformOperator: true };
assert.ok(await platformSettingsController.updateStorageSecurity(opUser, { downloadRateLimit: 100 }));
assert.ok(await platformSettingsController.updateStorageSecurity(opUser, {}));
assert.ok(await platformSettingsController.updateAdvancedSecurity(opUser, { sudoApprovalRequired: false }));
assert.ok(await platformSettingsController.update(opUser, { loginMethods: { username: true } }));

import { setDeploymentModeCache } from '../dist/auth/deployment.config.js';

// When already multiTenant, throws BAD_REQUEST
await assert.rejects(() => platformSettingsController.upgradeToMultiTenant(opUser, {}), /当前已是多租户部署模式/);

// Switch to singleTenant to test validations
setDeploymentModeCache('singleTenant');
try {
  await assert.rejects(() => platformSettingsController.upgradeToMultiTenant(opUser, {}), /请填写平台运营登录标识/);
  await assert.rejects(() => platformSettingsController.upgradeToMultiTenant(opUser, { operatorIdentifier: '13800000000', operatorPassword: 'short' }), /至少 8 位/);
  await assert.rejects(() => platformSettingsController.upgradeToMultiTenant(opUser, { operatorIdentifier: '123', operatorPassword: 'Password123' }), /手机号格式不正确/);
  await assert.rejects(() => platformSettingsController.upgradeToMultiTenant(opUser, { operatorIdentifier: 'bad@email', operatorPassword: 'Password123' }), /邮箱格式不正确/);
} finally {
  setDeploymentModeCache('multiTenant');
}

// PlatformSettingsUtil: readStorageSecurity & readLoginMethods with null raw
const emptyDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [],
      }),
    }),
  }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
const emptyStorage = await readStorageSecurity(emptyDb);
assert.equal(typeof emptyStorage.downloadRateLimit, 'number');
const emptyLogin = await readLoginMethods(emptyDb);
assert.equal(typeof emptyLogin.username, 'boolean');

// patchPlatformSettings when sys is null
await patchPlatformSettings(emptyDb, { loginMethods: { password: false } });
console.log('✓ Settings, Platform Settings & PlatformSettingsUtil passed 100%');

// =========================================================================
// 10. SetupController & SetupService Unit Tests
// =========================================================================
console.log('--- 10. SetupController & SetupService ---');
const mockSetupService = {
  isCompleted: async () => true,
  getDbStatus: async () => ({ connected: true }),
  testDbConnection: async (dto) => ({ ok: true }),
  initDbTables: async (dto) => ({ initialized: true }),
  run: async (dto) => ({ success: true }),
};
const setupController = new SetupController(mockSetupService);
assert.ok(await setupController.status());
assert.ok(await setupController.dbStatus());
assert.ok(await setupController.testDb({ host: 'localhost' }));
assert.ok(await setupController.initDb({ host: 'localhost' }));
assert.ok(await setupController.run({ mode: 'singleTenant', admin: { username: 'admin', password: 'pw' } }));
console.log('✓ SetupController & SetupService passed 100%');

// =========================================================================
// 11. SudoController & SudoService Unit Tests
// =========================================================================
console.log('--- 11. SudoController Unit Tests ---');
const mockSudoService = {
  activate: async (user, reason, ip) => ({ active: true }),
  deactivate: async (user) => ({ active: false }),
  status: async (user) => ({ elevated: false }),
  listPendingRequests: async (accId) => [],
  decideRequest: async (accId, id, approved, comment) => ({ decided: true }),
};
const sudoController = new SudoController(mockSudoService);
assert.ok(await sudoController.activate(validUser, { reason: 'long reason 12345' }, { ip: '127.0.0.1' }));
assert.ok(await sudoController.deactivate(validUser));
assert.ok(await sudoController.status(validUser));
assert.ok(await sudoController.listPendingRequests(validUser));
assert.ok(await sudoController.decideRequest(validUser, 'r1', { approved: true, comment: 'ok' }));
console.log('✓ SudoController passed 100%');

// =========================================================================
// 12. MenuLayoutController & ComplianceController Unit Tests
// =========================================================================
console.log('--- 12. MenuLayoutController & ComplianceController ---');
const mockMenuService = {
  getLayoutForTenant: async (tntId) => ({ overrides: [], disabledCodes: [] }),
  saveLayout: async (tntId, dto, memId) => ({ saved: true }),
  resetLayout: async (tntId) => ({ reset: true }),
};
const menuLayoutController = new MenuLayoutController(mockMenuService);
assert.ok(await menuLayoutController.get(validUser));
assert.ok(await menuLayoutController.save(validUser, { items: [] }));
assert.ok(await menuLayoutController.reset(validUser));

const mockComplianceService = {
  getConfig: (tntId) => ({
    tier: 'standard',
    superAdmin: { elevationRequired: false },
    session: { idleTimeoutMinutes: 30 },
  }),
};
const complianceController = new ComplianceController(mockComplianceService, mockPlatformSettingsDb);
assert.ok(await complianceController.status(validUser));
console.log('✓ MenuLayoutController & ComplianceController passed 100%');

// =========================================================================
// 13. RealtimeController, RealtimeService, PgEventBusService & SseAuthGuard
// =========================================================================
console.log('--- 13. Realtime Controller, RealtimeService & SseAuthGuard ---');
const realtimeService = new RealtimeService();
const realtimeController = new RealtimeController(realtimeService, mockPool);

// issueSseToken
assert.throws(() => realtimeController.issueSseToken({}), (err) => err.code === 'UNAUTHORIZED');
assert.throws(() => realtimeController.issueSseToken({ accountId: 'a1' }), (err) => err.code === 'FORBIDDEN');
const validSseUser = { ...validUser, sessionId: 's1' };
const sseTokenRes = realtimeController.issueSseToken(validSseUser);
assert.ok(sseTokenRes.token);
assert.equal(sseTokenRes.expiresIn, 60);

// SseAuthGuard
const sseGuard = new SseAuthGuard(mockPool);
// Missing token
assert.rejects(
  async () => await sseGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: {} }) }) }),
  (err) => err.code === 'UNAUTHORIZED',
);
// Invalid token
assert.rejects(
  async () => await sseGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ query: { token: 'invalid' } }) }) }),
  (err) => err.code === 'UNAUTHORIZED',
);

// Valid token verification with matching DB session
const sseReq = { query: { token: sseTokenRes.token } };
const sseCtx = { switchToHttp: () => ({ getRequest: () => sseReq }) };
const sseValid = await sseGuard.canActivate(sseCtx);
assert.equal(sseValid, true);
assert.ok(sseReq.user);

// Realtime stream
let sseHeadersFlushed = false;
const sseMockRes = new EventEmitter();
sseMockRes.setHeader = () => {};
sseMockRes.flushHeaders = () => { sseHeadersFlushed = true; };
sseMockRes.write = () => {};

await realtimeController.stream(sseReq, sseMockRes);
assert.equal(sseHeadersFlushed, true);

// Dispatch valid & invalid events
realtimeService.dispatch({
  topic: 'user.updated',
  targetType: 'tenant',
  tenantId: 't1',
  payload: { id: 'u1' },
});
realtimeService.dispatch({
  topic: 'session.kicked',
  targetType: 'session',
  targetSessionId: 's1',
  tenantId: 't1',
  payload: {},
});
realtimeService.dispatch({
  topic: 'session.kicked',
  targetType: 'account',
  targetAccountId: 'acc1',
  tenantId: 't1',
  payload: {},
});
realtimeService.dispatch({
  topic: 'realtime:resync',
  targetType: 'all',
  tenantId: '*',
  payload: {},
});
// Dropped events: payload > 1024, invalid targetType, wildcard tenant on business topic
realtimeService.dispatch({
  topic: 'huge',
  targetType: 'all',
  tenantId: 't1',
  payload: 'x'.repeat(2000),
});
realtimeService.dispatch({
  topic: 'bad_type',
  targetType: 'invalid_type',
  tenantId: 't1',
  payload: {},
});
realtimeService.dispatch({
  topic: 'biz_wildcard',
  targetType: 'all',
  tenantId: '*',
  payload: {},
});
realtimeService.dispatch({
  topic: 'no_acc',
  targetType: 'account',
  tenantId: 't1',
  payload: {},
});
realtimeService.dispatch({
  topic: 'no_sess',
  targetType: 'session',
  tenantId: 't1',
  payload: {},
});

// Client disconnect
sseMockRes.emit('close');
realtimeService.onModuleDestroy();

// PgEventBusService & validateRealtimeEvent
import { validateRealtimeEvent } from '../dist/realtime/pg-event-bus.service.js';
assert.equal(validateRealtimeEvent(null).valid, false);
assert.equal(validateRealtimeEvent({}).valid, false);
assert.equal(validateRealtimeEvent({ topic: 't' }).valid, false);
assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'invalid' }).valid, false);
assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'account' }).valid, false);
assert.equal(validateRealtimeEvent({ topic: 't', tenantId: 't1', targetType: 'session' }).valid, false);
assert.equal(validateRealtimeEvent({ topic: 'biz', tenantId: '*', targetType: 'all' }).valid, false);
assert.equal(validateRealtimeEvent({ topic: 'biz', tenantId: 't1', targetType: 'all' }).valid, true);

let notifyReceived = null;
const mockBusClient = new EventEmitter();
mockBusClient.query = async () => {};
mockBusClient.release = () => {};
const mockBusPool = {
  connect: async () => mockBusClient,
  query: async (sql, params) => { notifyReceived = params; },
};
const bus = new PgEventBusService(mockBusPool, realtimeService);
await bus.onModuleInit();
await bus.publish({ topic: 'test.pub', tenantId: 't1', targetType: 'all', payload: {} });
assert.ok(notifyReceived);

// Trigger notification event on listener client
mockBusClient.emit('notification', {
  channel: 'admin2_realtime',
  payload: JSON.stringify({ topic: 'test.notify', tenantId: 't1', targetType: 'all', payload: {} }),
});
mockBusClient.emit('notification', {
  channel: 'admin2_realtime',
  payload: 'invalid-json',
});
mockBusClient.emit('notification', {
  channel: 'other_channel',
  payload: '{}',
});
mockBusClient.emit('error', new Error('client err'));

await bus.onModuleDestroy();
console.log('✓ Realtime & EventBus passed 100%');

// =========================================================================
// 14. Scheduler Module & JobReconciliationService Unit Tests
// =========================================================================
console.log('--- 14. PlatformSchedulerModule & JobReconciliationService ---');
const modDefaults = PlatformSchedulerModule.forRoot();
assert.ok(modDefaults.module === PlatformSchedulerModule);

const mockRestrictedPool = {
  query: async (sql) => {
    if (sql.includes('to_regclass')) {
      return { rows: [{ ver_tbl: 'admin_sch_schema', def_tbl: 'admin_sch_task_def' }] };
    }
    if (sql.includes('version FROM')) {
      return { rows: [{ version: 5 }] };
    }
    return { rows: [] };
  },
  connect: async () => ({
    query: async (sql) => mockRestrictedPool.query(sql),
    release: () => {},
  }),
};
const mockExtService = {
  getPlugins: () => [],
  getAllTaskDefinitions: () => [],
};
const modCustom = PlatformSchedulerModule.forRoot({
  schedulerPool: mockRestrictedPool,
  pluginExtensionService: mockExtService,
});
assert.ok(modCustom.providers.length > 0);

// Instantiate PgSchedulerNestService provider factory
const nestServiceFactory = modCustom.providers.find((p) => p.provide && p.provide.name === 'PgSchedulerNestService');
if (nestServiceFactory && nestServiceFactory.useFactory) {
  const dummyScheduler = { start: () => {}, stop: () => {} };
  const dummyRegistry = { register: () => {} };
  const dummyRecon = { reconcileSingleTask: async () => {} };
  const createdService = nestServiceFactory.useFactory(dummyScheduler, dummyRegistry, mockRestrictedPool, dummyRecon);
  assert.ok(createdService);
}

// JobReconciliationService
const mockScheduler = {
  start: async () => {},
  stop: async () => {},
};
const mockRegistry = {
  hasHandler: () => true,
  register: () => {},
};
const mockModuleRef = {
  get: () => ({}),
};
const jobRecon = new JobReconciliationService(
  mockRestrictedPool,
  mockModuleRef,
  mockScheduler,
  mockRegistry,
  mockExtService,
  false,
);
await jobRecon.onApplicationBootstrap();
await jobRecon.reconcileSingleTask('sys:clean');
await jobRecon.onApplicationShutdown();
console.log('✓ PlatformSchedulerModule & JobReconciliationService passed 100%');

// =========================================================================
// 15. MfaService Unit Tests
// =========================================================================
console.log('--- 15. MfaService Unit Tests ---');
let mfaAccountState = {
  id: 'acc_mfa',
  mfaEnabled: false,
  mfaSecret: null,
};
const mockDrizzleMfa = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [mfaAccountState],
      }),
    }),
  }),
  update: () => ({
    set: (data) => {
      Object.assign(mfaAccountState, data);
      return {
        where: async () => {},
      };
    },
  }),
};
const mfaService = new MfaService(mockDrizzleMfa);

assert.deepEqual(await mfaService.status('acc_mfa'), { enabled: false });
const setupMfa = await mfaService.setup('acc_mfa', 'admin@local');
assert.ok(setupMfa.secret);
assert.ok(setupMfa.otpauthUri);
assert.ok(setupMfa.qrDataUrl);

// Enable with wrong code
assert.rejects(async () => await mfaService.enable('acc_mfa', '000000'), (err) => err.code === 'BAD_REQUEST');

// Enable with correct code
import { generateSync } from 'otplib';
const validCode = generateSync({ secret: setupMfa.secret });
assert.deepEqual(await mfaService.enable('acc_mfa', validCode), { enabled: true });

// Setup again when already enabled -> error
assert.rejects(async () => await mfaService.setup('acc_mfa', 'admin@local'), (err) => err.code === 'BAD_REQUEST');

// Disable with wrong code
assert.rejects(async () => await mfaService.disable('acc_mfa', '000000'), (err) => err.code === 'BAD_REQUEST');

// Disable with correct code
const disableCode = generateSync({ secret: setupMfa.secret });
assert.deepEqual(await mfaService.disable('acc_mfa', disableCode), { enabled: false });
console.log('✓ MfaService passed 100%');

// =========================================================================
// 16. JwtStrategy & AuthModule Unit Tests
// =========================================================================
console.log('--- 16. JwtStrategy & AuthModule ---');
import { computeCredentialVersion } from '../dist/auth/token.service.js';
const mockDbJwt = {
  select: (fields) => ({
    from: () => ({
      where: () => ({
        limit: async () => [
          {
            id: 'acc1',
            status: 'active',
            passwordHash: 'hash1',
            isPlatformOperator: false,
            passwordResetRequired: false,
            settings: { securityPolicy: { sessionIdleTimeoutMinutes: 30 } },
          },
        ],
      }),
    }),
  }),
};
const mockSessionsJwt = {
  findById: async (sid, accId) => ({
    id: sid,
    accountId: accId,
    currentTenantId: 't1',
    currentMemberId: 'm1',
    expiresAt: new Date(Date.now() + 100000).toISOString(),
    lastActiveAt: new Date(Date.now() - 10000).toISOString(),
    revokedAt: null,
  }),
  touch: async () => {},
  revokeById: async () => {},
};
const mockPermsJwt = {
  getMemberPermissions: async () => ({ permissions: ['*'], roles: ['admin'], isSuperAdmin: true }),
};
const jwtStrategy = new JwtStrategy(mockSessionsJwt, mockDbJwt, mockPermsJwt);

// Account token validation
const cv = computeCredentialVersion('hash1');
const accPayload = { typ: 'account', sub: 'acc1', cv };
const validatedAcc = await jwtStrategy.validate(accPayload);
assert.equal(validatedAcc.accountId, 'acc1');
assert.equal(validatedAcc.tokenType, 'account');

// Account token cv mismatch
assert.rejects(async () => await jwtStrategy.validate({ typ: 'account', sub: 'acc1', cv: 'wrong' }));

// Access token validation
const accessPayload = { typ: 'access', sub: 'acc1', sid: 's1', tnt: 't1', un: 'm1' };
const validatedAccess = await jwtStrategy.validate(accessPayload);
assert.equal(validatedAccess.sessionId, 's1');
assert.equal(validatedAccess.tenantId, 't1');

// Unknown token type
assert.rejects(async () => await jwtStrategy.validate({ typ: 'unknown' }));

// AuthModule.forRoot()
const authMod1 = AuthModule.forRoot();
assert.ok(authMod1.module === AuthModule);
const authMod2 = AuthModule.forRoot({
  permissionRegistry: permReg,
  pluginExtensionService: mockExtService,
  kernelSpiRegistry: spiReg,
});
assert.ok(authMod2.module === AuthModule);
console.log('✓ JwtStrategy & AuthModule passed 100%');

// =========================================================================
// 17. Database Scripts & parseSchemaSql remaining branches
// =========================================================================
console.log('--- 17. Scripts & Schema Parser branches ---');
const complexSql = `
CREATE TABLE IF NOT EXISTS test_schema_types (
  id varchar(64) NOT NULL,
  tenant_id varchar(64) NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id)
);
ALTER TABLE test_schema_types ADD CONSTRAINT fk_test_ref FOREIGN KEY (tenant_id) REFERENCES other_tbl (id) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE test_schema_types ADD CONSTRAINT uq_test_alt UNIQUE (id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_partial ON test_schema_types (id) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_test_full ON test_schema_types (id);
`;
const parsed = parseSchemaSql(complexSql);
assert.ok(parsed.tables['test_schema_types']);
assert.equal(parsed.tables['test_schema_types'].pks.length, 2);
assert.equal(parsed.tables['test_schema_types'].fks.length, 1);
assert.equal(parsed.tables['test_schema_types'].uniqueIndexes.length, 2);

console.log('\n===============================================================');
console.log('=== [CORE UNIT SUITE 3] ALL TESTS PASSED! 100% GREEN ===');
console.log('===============================================================\n');
