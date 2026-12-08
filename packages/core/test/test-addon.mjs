import 'reflect-metadata';
import assert from 'node:assert/strict';
import { BusinessException } from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { SessionAdminService } from '../dist/auth/session-admin.service.js';
import { PermissionService, mergeFieldModes } from '../dist/auth/permission.service.js';
import { MfaService } from '../dist/auth/mfa.service.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';
import { encryptSecret, decryptSecret } from '../dist/auth/crypto.js';
import { JwtStrategy } from '../dist/auth/jwt.strategy.js';
import { PermissionGuard } from '../dist/auth/permission.guard.js';
import { SecurityContextInterceptor } from '../dist/auth/security-context.interceptor.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { MenuLayoutService } from '../dist/auth/menu-layout.service.js';
import {
  readStorageSecurity,
  readLoginMethods,
  patchPlatformSettings,
} from '../dist/auth/platform-settings.util.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.resolve('./package.json'));
const { authenticator } = require('otplib');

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
    execute: async (sql) => handlers.execute ? handlers.execute(sql) : { rows: [] },
    transaction: async (cb) => cb(db),
  };
  return db;
}

console.log('--- Testing MfaService Branches ---');
{
  const secret = authenticator.generateSecret();
  const secretEnc = encryptSecret(secret);
  const validCode = authenticator.generate(secret);

  const mockDb = createMockDb({
    select: () => [{ id: 'a1', mfaEnabled: false, mfaSecret: secretEnc }],
    update: () => [{ id: 'a1', mfaEnabled: true }],
  });

  const mfaService = new MfaService(mockDb);

  // status
  const st = await mfaService.status('a1');
  assert.equal(st.enabled, false);

  // setup
  const setupRes = await mfaService.setup('a1', '');
  assert.ok(setupRes.secret);
  assert.ok(setupRes.qrDataUrl);

  // setup already enabled throws 400
  const mfaEnabledDb = createMockDb({
    select: () => [{ id: 'a1', mfaEnabled: true, mfaSecret: secretEnc }],
  });
  const mfaEnabledService = new MfaService(mfaEnabledDb);
  await assert.rejects(() => mfaEnabledService.setup('a1', 'label'), /MFA 已启用/);

  // enable when already enabled
  assert.deepEqual(await mfaEnabledService.enable('a1', '123456'), { enabled: true });

  // enable with wrong code throws 400
  await assert.rejects(() => mfaService.enable('a1', '000000'), /验证码不正确/);

  // enable with valid code
  assert.deepEqual(await mfaService.enable('a1', validCode), { enabled: true });

  // disable when not enabled
  assert.deepEqual(await mfaService.disable('a1', '123456'), { enabled: false });

  // disable when enabled with wrong code
  await assert.rejects(() => mfaEnabledService.disable('a1', '000000'), /验证码不正确/);

  // disable when enabled with valid code
  assert.deepEqual(await mfaEnabledService.disable('a1', validCode), { enabled: false });

  // verifyLoginCode when not enabled
  assert.equal(await mfaService.verifyLoginCode('a1', '123456'), true);

  // verifyLoginCode when enabled
  assert.equal(await mfaEnabledService.verifyLoginCode('a1', '000000'), false);
  assert.equal(await mfaEnabledService.verifyLoginCode('a1', validCode), true);

  // account not found
  const mfaNoAccDb = createMockDb({ select: () => [] });
  const mfaNoAcc = new MfaService(mfaNoAccDb);
  await assert.rejects(() => mfaNoAcc.status('a_none'), /账号不存在/);

  // mfaSecret is null in DB (line 83)
  const mfaNullSecretDb = createMockDb({
    select: () => [{ id: 'a1', mfaEnabled: true, mfaSecret: null }],
  });
  const mfaNullService = new MfaService(mfaNullSecretDb);
  assert.equal(await mfaNullService.verifyLoginCode('a1', '123456'), false);

  // mfaSecret is corrupted ciphertext (line 88)
  const mfaBadSecretDb = createMockDb({
    select: () => [{ id: 'a1', mfaEnabled: true, mfaSecret: 'corrupted:secret:enc' }],
  });
  const mfaBadService = new MfaService(mfaBadSecretDb);
  assert.equal(await mfaBadService.verifyLoginCode('a1', '123456'), false);

  // code with spaces and empty code (line 90)
  assert.equal(await mfaEnabledService.verifyLoginCode('a1', ` ${validCode} `), true);
  assert.equal(await mfaEnabledService.verifyLoginCode('a1', ''), false);

  console.log('✓ MfaService branches passed');
}

console.log('--- Testing PermissionService Branches ---');
{
  assert.equal(mergeFieldModes([]), 'editable');
  assert.equal(mergeFieldModes([null, undefined, 'unknown']), 'editable');
  assert.equal(mergeFieldModes(['readonly', 'hidden']), 'readonly');
  assert.equal(mergeFieldModes(['readonly', 'editable']), 'editable');

  const mockDb = createMockDb({
    select: (fields) => [
      { id: 'm1', status: 'active', accountId: 'acc1', isPlatformOperator: true, roleId: 'r1', code: 'admin', name: 'Admin', isSuperAdmin: true },
    ],
  });

  const spiRegistry = new KernelSpiRegistry();
  spiRegistry.registerOrgRoleResolver({
    resolveAdditionalRoleIds: async (mId, tId) => ['spi_r1'],
  });

  const permService = new PermissionService(mockDb, spiRegistry);

  // empty input
  assert.deepEqual(await permService.getMemberPermissions('', ''), {
    roles: [],
    permissions: [],
    isSuperAdmin: false,
    dataScope: 'self',
    fieldModes: {},
    tenantRoles: [],
    tenantPermissions: [],
    tenantIsSuperAdmin: false,
    tenantDataScope: 'self',
    tenantFieldModes: {},
  });

  // member inactive / not found
  const mockDbNoMember = createMockDb({ select: () => [] });
  const permNoMem = new PermissionService(mockDbNoMember);
  await assert.rejects(() => permNoMem.getMemberPermissions('m_none', 't1'), /成员不存在或已被停用/);

  // checkPermission
  assert.equal(permService.checkPermission(undefined, false, 'any'), false);
  assert.equal(permService.checkPermission(['a'], undefined, 'a'), true);
  assert.equal(permService.checkPermission(['a'], false, []), true);
  assert.equal(permService.checkPermission(['a'], false, ['a', 'b']), true);
  assert.equal(permService.checkPermission(['c'], false, ['a', 'b']), false);
  assert.equal(permService.checkPermission(['a'], false, 'a'), true);
  assert.equal(permService.checkPermission(['a'], false, ['a', 'b'], 'all'), false);
  assert.equal(permService.checkPermission(['a', 'b'], false, ['a', 'b'], 'all'), true);


  // OrgRoleResolver returning non-array (covers lines 117-120)
  const spiRegistryNullResolver = new KernelSpiRegistry();
  spiRegistryNullResolver.registerOrgRoleResolver({
    resolveAdditionalRoleIds: async () => null,
  });
  const permNullResolver = new PermissionService(mockDb, spiRegistryNullResolver);
  await permNullResolver.getMemberPermissions('m1', 't1');

  // validateRolesGrantable
  await permService.validateRolesGrantable('t1', ['r1'], ['*'], true);
  await permService.validateRolesGrantable('t1', []);

  // getMyPermissions
  assert.deepEqual(await permService.getMyPermissions(undefined, undefined, false), []);
  const myOpPerms = await permService.getMyPermissions(undefined, undefined, true);
  assert.ok(myOpPerms.length > 0);

  console.log('✓ PermissionService branches passed');
}

console.log('--- Testing SessionAdminService Branches ---');
{
  const mockDb = createMockDb({
    select: () => [
      { total: 1, id: 's1', accountId: 'a1', currentTenantId: 't1', lastActiveAt: new Date().toISOString(), createdAt: new Date().toISOString(), expiresAt: new Date().toISOString() },
    ],
  });

  const mockSessions = {
    findByIdGlobal: async (id) => (id === 's1' ? { id: 's1', accountId: 'a1', currentTenantId: 't1' } : null),
    revokeByAdmin: async (id, reason, opAcc) => ({ accountId: 'a1', currentTenantId: 't1' }),
  };

  const adminService = new SessionAdminService(mockDb, mockSessions);

  // list default args
  const listDef = await adminService.list({ isPlatformOperator: true }, {});
  assert.equal(listDef.total, 1);

  // list with keyword & status
  await adminService.list({ isPlatformOperator: true }, { keyword: 'admin', status: 'online' });
  await adminService.list({ isPlatformOperator: true }, { status: 'active' });

  // listMine
  const mine = await adminService.listMine({ accountId: 'a1' });
  assert.equal(mine.total, 1);

  // kick
  await assert.rejects(() => adminService.kick({ isPlatformOperator: true }, 's_none'), /会话不存在/);
  await assert.rejects(() => adminService.kick({ isPlatformOperator: true, sessionId: 's1' }, 's1'), /不能踢出当前会话/);
  await assert.rejects(() => adminService.kick({ isPlatformOperator: false, tenantId: 't2' }, 's1'), /无权踢出其他租户的会话/);

  const kickRes = await adminService.kick({ isPlatformOperator: true }, 's1', 'kick_reason');
  assert.deepEqual(kickRes, { ok: true });

  // revokeMine
  await assert.rejects(() => adminService.revokeMine({ accountId: 'a1' }, 's_none'), /会话不存在/);
  await assert.rejects(() => adminService.revokeMine({ accountId: 'a2' }, 's1'), /无权吊销其他账号的会话/);
  await assert.rejects(() => adminService.revokeMine({ accountId: 'a1', sessionId: 's1' }, 's1'), /不能吊销当前会话/);

  const revMineRes = await adminService.revokeMine({ accountId: 'a1' }, 's1', 'self_revoke_reason');
  assert.deepEqual(revMineRes, { ok: true });

  // kick without reason (line 131)
  await adminService.kick({ isPlatformOperator: true }, 's1');

  // list with tenantId filter as platform operator (line 148)
  await adminService.list({ isPlatformOperator: true }, { tenantId: 't1' });

  // query with revoked session row (line 201)
  const mockDbWithRevoked = createMockDb({
    select: () => [{
      total: 1,
      id: 's2',
      accountId: 'a1',
      currentTenantId: 't1',
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      expiresAt: new Date().toISOString(),
      revokedAt: new Date().toISOString(),
    }],
  });
  const adminServiceRevoked = new SessionAdminService(mockDbWithRevoked, mockSessions);
  const resRevoked = await adminServiceRevoked.list({ isPlatformOperator: true }, {});
  assert.ok(resRevoked.items[0].revokedAt);

  console.log('✓ SessionAdminService branches passed');

  // Testing SessionService edge branches
  const mockComplianceSessions = {
    getConfig: () => ({ session: { maxSessionsPerAccount: 2 } }),
  };
  const mockEventBus = {
    publish: async () => {},
  };
  const sessionRowSample = {
    id: 's1',
    account_id: 'acc1',
    current_tenant_id: 't1',
    current_member_id: 'm1',
    refresh_token_hash: 'hash1',
    expires_at: new Date(Date.now() + 100000).toISOString(),
    last_active_at: new Date().toISOString(),
    revoked_at: null,
  };
  const mockPoolWithMax = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('SELECT id FROM admin_sessions')) {
          return { rows: [{ id: 's_old_1' }, { id: 's_old_2' }, { id: 's_old_3' }] };
        }
        if (sql.includes('RETURNING id')) return { rows: [{ id: 's_new' }] };
        return { rows: [sessionRowSample] };
      },
      release: () => {},
    }),
    query: async (sql) => {
      if (sql.includes('SELECT id FROM admin_sessions')) {
        return { rows: [{ id: 's_old_1' }, { id: 's_old_2' }] };
      }
      return { rows: [{ id: 's_new' }] };
    },
  };
  const sessionServiceWithCompliance = new SessionService(mockPoolWithMax, mockEventBus, mockComplianceSessions);
  const issuedWithMax = await sessionServiceWithCompliance.issue('acc1', 't1', 'm1', { ip: '127.0.0.1' });
  assert.ok(issuedWithMax.revokedSessionIds.length > 0);

  // resolve null/undefined/empty
  assert.equal(await sessionServiceWithCompliance.resolve(null), null);
  assert.equal(await sessionServiceWithCompliance.resolve(''), null);
  assert.equal(await sessionServiceWithCompliance.resolve(undefined), null);

  // issue with 0 excess and without tenantId
  const poolZeroExcess = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('SELECT id FROM admin_sessions')) return { rows: [] };
        if (sql.includes('RETURNING id')) return { rows: [{ id: 's_new' }] };
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const sessionZeroExcess = new SessionService(poolZeroExcess, mockEventBus, mockComplianceSessions);
  const issuedZero = await sessionZeroExcess.issue('acc1', null, null, {});
  assert.equal(issuedZero.revokedSessionIds.length, 0);

  // rotate with rollback error
  const failingRotatePool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return {};
        throw new Error('ROTATE_FAIL');
      },
      release: () => {},
    }),
    query: async () => ({ rows: [sessionRowSample] }),
  };
  const sessionServiceRotateFail = new SessionService(failingRotatePool);
  await assert.rejects(() => sessionServiceRotateFail.rotate('token1', {}), /ROTATE_FAIL/);

  // revokeByAccountExcept with rollback error
  const failingRevokePool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql === 'BEGIN') return {};
        throw new Error('REVOKE_FAIL');
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const sessionServiceRevokeFail = new SessionService(failingRevokePool);
  await assert.rejects(() => sessionServiceRevokeFail.revokeByAccountExcept('acc1', null, 'test'), /REVOKE_FAIL/);
}

console.log('--- Testing JwtStrategy, PermissionGuard & SecurityContextInterceptor Edge Branches ---');
{
  // 1. JwtStrategy
  const mockDb = createMockDb({
    select: (fields) => [
      { id: 'acc1', status: 'active', deletedAt: null },
    ],
  });

  const mockSessions = {
    findById: async () => ({
      id: 's1',
      accountId: 'acc1',
      currentTenantId: 't1',
      currentMemberId: 'm1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 100000).toISOString(),
      lastActiveAt: new Date(Date.now() - 70000).toISOString(), // > 60s ago
    }),
    touch: async () => {},
    revokeById: async () => {},
  };

  const mockPermService = {
    getMemberPermissions: async () => ({ roles: [], permissions: [], isSuperAdmin: false, dataScope: 'all', fieldModes: {} }),
  };

  const jwtStrategy = new JwtStrategy(mockSessions, mockDb, mockPermService);

  // tenant read throwing error
  const dbThrowTenant = createMockDb({
    select: (fields) => {
      // first call tenants throws, second call acc, third call t, fourth call m
      return [
        { id: 'acc1', status: 'active', deletedAt: null },
      ];
    },
  });
  // idleTimeout <= 0
  const sessIdleNeg = {
    findById: async () => ({
      id: 's1',
      accountId: 'acc1',
      currentTenantId: 't1',
      currentMemberId: 'm1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 100000).toISOString(),
      lastActiveAt: new Date().toISOString(), // <= 60s
    }),
    touch: async () => {},
    revokeById: async () => {},
  };
  const dbTenantIdleNeg = createMockDb({
    select: () => [
      { id: 'acc1', status: 'active', deletedAt: null, settings: { securityPolicy: { sessionIdleTimeoutMinutes: -1 } } },
    ],
  });
  const stratNeg = new JwtStrategy(sessIdleNeg, dbTenantIdleNeg, mockPermService);
  const validated = await stratNeg.validate({
    sub: 'acc1',
    typ: 'access',
    tnt: 't1',
    un: 'm1',
    sid: 's1',
  });
  assert.equal(validated.accountId, 'acc1');

  // account disabled in access mode
  const dbAccDis = createMockDb({
    select: (f) => {
      return [{ id: 'acc1', status: 'disabled', deletedAt: null }];
    },
  });
  const stratAccDis = new JwtStrategy(sessIdleNeg, dbAccDis, mockPermService);
  await assert.rejects(
    () => stratAccDis.validate({ sub: 'acc1', typ: 'access', tnt: 't1', un: 'm1', sid: 's1' }),
    /账号已被停用或删除/,
  );

  // tenant disabled in access mode
  let callCount = 0;
  const dbTenantDis = createMockDb({
    select: () => {
      callCount++;
      if (callCount === 1) return [{ settings: {} }]; // tenant settings for idle check
      if (callCount === 2) return [{ id: 'acc1', status: 'active', deletedAt: null }]; // acc
      if (callCount === 3) return [{ id: 't1', status: 'disabled' }]; // tenant
      return [{ id: 'm1', status: 'active' }];
    },
  });
  const stratTenantDis = new JwtStrategy(sessIdleNeg, dbTenantDis, mockPermService);
  await assert.rejects(
    () => stratTenantDis.validate({ sub: 'acc1', typ: 'access', tnt: 't1', un: 'm1', sid: 's1' }),
    /所属租户已被停用/,
  );

  // member disabled in access mode
  let memCallCount = 0;
  const dbMemDis = createMockDb({
    select: () => {
      memCallCount++;
      if (memCallCount === 1) return [{ settings: {} }];
      if (memCallCount === 2) return [{ id: 'acc1', status: 'active', deletedAt: null }];
      if (memCallCount === 3) return [{ id: 't1', status: 'active' }];
      return [{ id: 'm1', status: 'disabled' }]; // member disabled
    },
  });
  const stratMemDis = new JwtStrategy(sessIdleNeg, dbMemDis, mockPermService);
  await assert.rejects(
    () => stratMemDis.validate({ sub: 'acc1', typ: 'access', tnt: 't1', un: 'm1', sid: 's1' }),
    /租户成员已被禁用/,
  );

  // 2. PermissionGuard without sudo
  const mockReflector = { getAllAndOverride: () => undefined };
  const guardNoSudo = new PermissionGuard(
    mockReflector,
    { getConfig: () => ({ superAdmin: { elevationRequired: true } }) },
    undefined,
  );
  const reqNoSudo = {
    user: { isPlatformOperator: true, tenantId: 't_business', accountId: 'a1' },
    originalUrl: '/api/v1/business/action',
    method: 'POST',
  };
  const mockContext = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => reqNoSudo,
    }),
  };
  await assert.rejects(() => guardNoSudo.canActivate(mockContext), /跨租户安全隔离/);

  // 3. SecurityContextInterceptor db error logging
  const dbThrowInsert = {
    insert: () => ({
      values: () => {
        throw new Error('DB_INSERT_EXPLODED');
      },
    }),
  };
  const interceptorDbThrow = new SecurityContextInterceptor(dbThrowInsert);
  // trigger db fallback failure
  await interceptorDbThrow['recordBreakGlassTrail'](
    { method: 'GET', url: '/api/test' },
    { isPlatformOperator: true, accountId: 'a1' },
    { id: 'sudo1', reason: 'emergency' },
    'GET',
    '/api/test',
    'FAILURE',
    'Some error',
  );

  console.log('✓ JwtStrategy, PermissionGuard & SecurityContextInterceptor edge branches passed');
}

console.log('--- Testing PlatformSettingsUtil & MenuLayoutService Branches ---');
{
  // 1. PlatformSettingsUtil
  const emptyDb = createMockDb({ select: () => [] });
  const storage1 = await readStorageSecurity(emptyDb);
  assert.equal(storage1.downloadRateLimit, 30);

  const login1 = await readLoginMethods(emptyDb);
  assert.equal(login1.username, true);

  await patchPlatformSettings(emptyDb, { logo: 'logo.png' });

  // With storageSecurity & downloadRateLimit
  const dbWithStorage = createMockDb({
    select: () => [{
      isSystem: true,
      slug: 'system',
      settings: {
        storageSecurity: { downloadRateLimit: '50' },
        loginMethods: { phone: false },
      },
    }],
    update: () => [],
  });
  const storage2 = await readStorageSecurity(dbWithStorage);
  assert.equal(storage2.downloadRateLimit, 50);

  const login2 = await readLoginMethods(dbWithStorage);
  assert.equal(login2.phone, false);

  // With storageSecurity without downloadRateLimit
  const dbStorageNoLimit = createMockDb({
    select: () => [{
      isSystem: true,
      slug: 'system',
      settings: {
        storageSecurity: {},
      },
    }],
    update: () => [],
  });
  const storage3 = await readStorageSecurity(dbStorageNoLimit);
  assert.equal(storage3.downloadRateLimit, 30);

  // patchPlatformSettings where sys.settings is null
  const dbNullSettings = createMockDb({
    select: () => [{ id: 'sys1', isSystem: true, slug: 'system', settings: null }],
    update: () => [],
  });
  await patchPlatformSettings(dbNullSettings, { logo: 'new.png' });
  const loginNullRaw = await readLoginMethods(dbNullSettings);
  assert.equal(loginNullRaw.username, true);

  // 2. MenuLayoutService without actorMemberId (covers creator/updater ?? null)
  const mockMenuDb = createMockDb({
    delete: () => ({ where: () => Promise.resolve([]) }),
    insert: () => ({ values: () => Promise.resolve([]) }),
    select: () => [],
    transaction: async (cb) => cb(mockMenuDb),
  });
  const menuLayoutService = new MenuLayoutService(mockMenuDb);
  const layout = await menuLayoutService.saveLayout('t1', { items: [{ menuCode: 'm1' }] });
  assert.ok(layout);
  const layoutWithActor = await menuLayoutService.saveLayout('t1', { items: [{ menuCode: 'm1' }] }, 'm_actor');
  assert.ok(layoutWithActor);
  console.log('✓ PlatformSettingsUtil & MenuLayoutService branches passed');
}
