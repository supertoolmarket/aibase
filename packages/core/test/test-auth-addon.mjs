import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateSecret, generateSync } from 'otplib';
import { BusinessException } from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { MembersService } from '../dist/auth/members.service.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';
import { PluginExtensionStoreImpl } from '../dist/database/plugin-extension-store.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import { hashPassword } from '../dist/common/utils/password.js';
import { encryptSecret } from '../dist/auth/crypto.js';

function createChain(handlerOrResult) {
  let currentTable = null;
  const getResult = () => (typeof handlerOrResult === 'function' ? handlerOrResult(currentTable) : handlerOrResult);
  const chain = {
    from: (tbl) => {
      currentTable = tbl?.[Symbol.for('drizzle:Name')] || (typeof tbl === 'string' ? tbl : null);
      return chain;
    },
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    limit: () => chain,
    offset: () => chain,
    orderBy: () => chain,
    returning: () => chain,
    then: (resolve, reject) => Promise.resolve(getResult()).then(resolve, reject),
    catch: (reject) => Promise.resolve(getResult()).catch(reject),
    finally: (cb) => Promise.resolve(getResult()).finally(cb),
  };
  return chain;
}

function createMockDb(handlers = {}) {
  const db = {
    select: (fields) => createChain((tbl) => handlers.select ? handlers.select(fields, tbl) : []),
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

function toPgResult(queryConfigOrSql, rows) {
  if (typeof queryConfigOrSql === 'object' && queryConfigOrSql?.rowMode === 'array') {
    const text = queryConfigOrSql.text || '';
    const m = text.match(/select (.*?) from/i) || text.match(/returning (.*)/i);
    if (m) {
      const cols = m[1].split(',').map((c) => {
        const parts = c.trim().split(/\s+as\s+/i);
        const raw = parts[parts.length - 1].replace(/"/g, '').trim();
        return raw.includes('.') ? raw.split('.').pop() : raw;
      });
      const arrRows = rows.map((r) => cols.map((col) => {
        const camel = col.replace(/_([a-z])/g, (_, g) => g.toUpperCase());
        return r[col] ?? r[camel];
      }));
      return { rows: arrRows };
    }
  }
  return { rows };
}

console.log('--- Testing AuthService Deep Branches ---');
{
  const secret = generateSecret();
  const secretEnc = encryptSecret(secret);
  const validTotp = generateSync({ secret });

  const mockToken = new TokenService();

  const mockSessions = {
    issue: async () => ({ id: 's1', token: 'rf1', revokedSessionIds: ['s_old'] }),
    rotate: async (tok) => (tok === 'rf_valid' ? { session: { currentTenantId: 't1', currentMemberId: 'm1', accountId: 'acc1', id: 's1' }, token: 'rf_new' } : null),
    revoke: async () => ({ accountId: 'acc1' }),
    findById: async (id) => (id === 's1' ? { id, revokedAt: null, currentTenantId: 't1', currentMemberId: 'm1', expiresAt: new Date(Date.now() + 100000).toISOString() } : null),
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
      roles: [{ id: 'r1', code: 'admin', name: 'Admin', isSuperAdmin: true }],
      permissions: ['*'],
      dataScope: 'all',
      fieldModes: {},
    }),
    getMyPermissions: async () => [{ code: 'field:user:email', type: 'field' }],
  };

  const mockCompliance = {
    getConfig: () => ({
      session: { accessTokenTtlMin: 30 },
      superAdmin: { elevationRequired: false },
    }),
    snapshotDefaultForTenant: async () => {},
  };

  const mockMenuLayout = {
    getLayoutForTenant: async () => ({ overrides: [], disabledCodes: [] }),
  };

  let mockClientHandler = null;
  const mockClient = {
    query: async (sql, params) => {
      const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
      if (mockClientHandler) {
        const res = await mockClientHandler(sqlText, params);
        return toPgResult(sql, res.rows || []);
      }
      return toPgResult(sql, []);
    },
    release: () => {},
  };

  const mockPool = {
    query: async (sql, params) => {
      if (sql.includes('fn_admin2_find_account_id_by_username')) {
        return { rows: [{ account_id: 'acc1' }] };
      }
      return { rows: [] };
    },
    connect: async () => mockClient,
  };

  const testDb = createMockDb({
    select: (fields) => [
      {
        id: 'acc1',
        passwordHash: '$2b$10$w099k7mYgC/b.PsqbBvP4.e826vHk2879uIuB8gqgK4a79OhyM1zC', // Password123
        status: 'active',
        isPlatformOperator: true,
        passwordResetRequired: false,
        mfaEnabled: true,
        mfaSecret: secretEnc,
        tenantId: 't1',
        name: 'Tenant 1',
        slug: 't1',
      },
    ],
    insert: (t, v) => [v],
    update: (t, v) => [v],
  });

  const authService = new AuthService(
    testDb,
    mockPool,
    mockSessions,
    mockRateLimiter,
    mockPermService,
    mockToken,
    undefined,
    mockCompliance,
    mockMenuLayout,
  );

  // 1. register
  // Registration disabled by default when allowRegister !== true
  const dbRegDisabled = createMockDb({ select: () => [] });
  const authDisabled = new AuthService(dbRegDisabled, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authDisabled.register({ identifier: 'disabled@demo.com', password: 'Password123' }),
    /未开放自助注册/,
  );

  // Duplicate identifier (with allowRegister enabled)
  const dbDupIdent = createMockDb({
    select: (_f, tbl) =>
      tbl === 'admin_tenants'
        ? [{ slug: 'platform', isSystem: true, settings: { allowRegister: true } }]
        : [{ id: 'ident1' }],
  });
  const authDup = new AuthService(dbDupIdent, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authDup.register({ identifier: 'dup@demo.com', password: 'Password123' }),
    /该手机号或邮箱已被注册/,
  );

  // Success email without displayName & phone with displayName (with allowRegister enabled)
  const dbRegSuccess = createMockDb({
    select: (_f, tbl) =>
      tbl === 'admin_tenants'
        ? [{ slug: 'platform', isSystem: true, settings: { allowRegister: true } }]
        : [],
    insert: (t, v) => [{ id: 'acc_new', ...v }],
    update: (t, v) => [{ id: 'acc_new', ...v }],
  });
  const authReg = new AuthService(dbRegSuccess, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  const regEmail = await authReg.register({ identifier: 'new@demo.com', password: 'Password123' });
  assert.ok(regEmail.accountToken);

  const regPhone = await authReg.register({ identifier: '13800000000', password: 'Password123', displayName: 'Phone User' });
  assert.ok(regPhone.accountToken);

  // 2. login
  // Phone login disabled
  const dbNoPhone = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: false, username: true } } }],
  });
  const authNoPhone = new AuthService(dbNoPhone, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authNoPhone.login({ identifier: '13800000000', password: 'Password123' }),
    /账号或密码错误/,
  );

  // Username login disabled
  const dbNoUser = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: false } } }],
  });
  const authNoUser = new AuthService(dbNoUser, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authNoUser.login({ identifier: 'username_test', password: 'Password123' }),
    /账号或密码错误/,
  );

  // Account disabled
  const dbAccDis = createMockDb({
    select: () => [{ account: { id: 'acc1', status: 'disabled' }, slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } }],
  });
  const authAccDis = new AuthService(dbAccDis, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(
    () => authAccDis.login({ identifier: 'test@demo.com', password: 'Password123' }),
    /账号已被禁用/,
  );

  // MFA enabled login
  const dbMfaLogin = createMockDb({
    select: () => [{
      account: {
        id: 'acc1',
        status: 'active',
        passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC', // Password123
        mfaEnabled: true,
      },
      slug: 'system',
      isSystem: true,
      settings: { loginMethods: { email: true, phone: true, username: true } },
    }],
  });
  const authMfaLogin = new AuthService(dbMfaLogin, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  const mfaRes = await authMfaLogin.login({ identifier: 'test@demo.com', password: 'Password123' });
  assert.equal(mfaRes.mfaRequired, true);
  assert.ok(mfaRes.mfaToken);

  // Login fallback to fn_admin2_find_account_id_by_username
  let queryCount = 0;
  const mockPoolFallback = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('fn_admin2_find_account_id_by_username')) {
        return { rows: [{ account_id: 'acc_found' }] };
      }
      return { rows: [] };
    },
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
  };
  const dbFallback = createMockDb({
    select: (fields) => {
      queryCount++;
      if (queryCount === 1) return [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } }];
      if (queryCount === 2) return []; // identRow not found
      return [{ id: 'acc_found', status: 'active', passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }];
    },
  });
  const authFallback = new AuthService(dbFallback, mockPoolFallback, mockSessions, mockRateLimiter, mockPermService, mockToken);
  const fallbackRes = await authFallback.login({ identifier: 'custom_username', password: 'Password123' });
  assert.ok(fallbackRes.accountToken);

  // Login fallback account not found
  const mockPoolNotFound = {
    query: async () => ({ rows: [] }),
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
  };
  const dbNotFound = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } }],
  });
  const authNotFound = new AuthService(dbNotFound, mockPoolNotFound, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authNotFound.login({ identifier: 'missing_user', password: 'Password123' }, { ip: '1.2.3.4', userAgent: 'test-agent' }), /账号或密码错误/);

  // Login wrong password without meta
  const dbWrongPass = createMockDb({
    select: () => [
      { slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } },
      { account: { id: 'acc1', status: 'active', passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' } },
    ],
  });
  const authWrongPass = new AuthService(dbWrongPass, mockPoolNotFound, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authWrongPass.login({ identifier: 'test@demo.com', password: 'WrongPassword' }), /账号或密码错误/);


  // Login with email disabled (covers line 135 email branch)
  const dbNoEmail = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: false, phone: true, username: true } } }],
  });
  const authNoEmail = new AuthService(dbNoEmail, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authNoEmail.login({ identifier: 'test@demo.com', password: 'Password123' }), /账号或密码错误/);

  // 3. verifyLoginMfa
  const mfaTok = mockToken.signMfaToken('acc1', computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC'));
  const dbMfaVerify = createMockDb({
    select: () => [{
      id: 'acc1',
      status: 'active',
      passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC',
      mfaEnabled: true,
      mfaSecret: secretEnc,
      isPlatformOperator: false,
      passwordResetRequired: false,
    }],
  });
  const authMfaVer = new AuthService(dbMfaVerify, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);

  // cv mismatch
  const badCvToken = mockToken.signMfaToken('acc1', 'bad_cv');
  await assert.rejects(() => authMfaVer.verifyLoginMfa(badCvToken, '123456'), /两步验证挑战已失效/);

  // invalid format code (< 6 digits)
  await assert.rejects(() => authMfaVer.verifyLoginMfa(mfaTok, '123'), /验证码必须为 6 位数字/);

  // wrong TOTP code
  await assert.rejects(() => authMfaVer.verifyLoginMfa(mfaTok, '000000'), /动态验证码错误或已失效/);

  // valid TOTP code
  const verifySuccess = await authMfaVer.verifyLoginMfa(mfaTok, validTotp);
  assert.equal(verifySuccess.mfaRequired, false);
  assert.ok(verifySuccess.accountToken);

  console.log('✓ AuthService login & MFA branches passed');

  // 4. enterTenant
  // Inactive account
  mockClientHandler = async (sql) => {
    if (sql.includes('SELECT * FROM admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'disabled' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: 'cv1' }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /账号不存在或已被停用/);
  });

  // Password reset required
  mockClientHandler = async (sql) => {
    if (sql.includes('SELECT * FROM admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: true }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: 'cv1' }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /首次登录必须修改初始密码/);
  });

  // TokenType account with cv mismatch
  mockClientHandler = async (sql) => {
    if (sql.includes('SELECT * FROM admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: false, password_hash: 'hash_abc' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: 'wrong_cv' }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /账号凭据版本已失效/);
  });

  // TokenType access without sessionId
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'access', sessionId: null }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /当前租户会话缺失/);
  });

  // TokenType access with revoked session
  const mockSessionsRevoked = {
    ...mockSessions,
    findById: async () => ({ id: 's1', revokedAt: new Date().toISOString() }),
  };
  const authSessRevoked = new AuthService(testDb, mockPool, mockSessionsRevoked, mockRateLimiter, mockPermService, mockToken, undefined, mockCompliance, mockMenuLayout);
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'access', sessionId: 's1' }, async () => {
    await assert.rejects(() => authSessRevoked.enterTenant('acc1', 't1', {}), /当前租户会话已失效或被吊销/);
  });

  // Inactive member
  mockClientHandler = async (sql) => {
    if (sql.includes('SELECT * FROM admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: false, is_platform_operator: false, credential_version: 1, password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    }
    return { rows: [] };
  };
  const dbMemInactive = createMockDb({
    select: (f) => [
      { id: 'm1', status: 'disabled' }, // member
    ],
  });
  const authMemDis = new AuthService(dbMemInactive, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken, undefined, mockCompliance, mockMenuLayout);
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authMemDis.enterTenant('acc1', 't1', {}), /你不属于该租户或成员已停用/);
  });

  // Inactive tenant
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: false, is_platform_operator: false, credential_version: 1, password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    }
    if (sqlText.includes('admin_memberships')) {
      return { rows: [{ id: 'm1', account_id: 'acc1', tenant_id: 't1', status: 'active', verified_credential_version: 1, verified_policy_version: 1, name: 'Mem1' }] };
    }
    if (sqlText.includes('admin_tenants')) {
      return { rows: [{ id: 't1', status: 'disabled', name: 'Tenant1', slug: 't1' }] };
    }
    return { rows: [{ id: 'id1' }] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /租户不可用/);
  });

  // Policy upgrade required (verifiedPolicyVersion < targetPolicyVersion)
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: false, is_platform_operator: false, credential_version: 1, password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    }
    if (sqlText.includes('admin_memberships')) {
      return { rows: [{ id: 'm1', account_id: 'acc1', tenant_id: 't1', status: 'active', verified_credential_version: 1, verified_policy_version: 1, name: 'Mem1' }] };
    }
    if (sqlText.includes('admin_tenants')) {
      return { rows: [{ id: 't1', status: 'active', name: 'Tenant1', slug: 't1', settings: { securityPolicy: { policyVersion: 2 } } }] };
    }
    return { rows: [{ id: 'id1' }] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authService.enterTenant('acc1', 't1', {}), /当前凭据未满足租户最新安全策略/);
  });

  // Success enterTenant
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc1', status: 'active', password_reset_required: false, is_platform_operator: false, credential_version: 1, password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    }
    if (sqlText.includes('admin_memberships')) {
      return { rows: [{ id: 'm1', account_id: 'acc1', tenant_id: 't1', status: 'active', verified_credential_version: 1, verified_policy_version: 1, name: 'Mem1' }] };
    }
    if (sqlText.includes('admin_tenants')) {
      return { rows: [{ id: 't1', status: 'active', name: 'Tenant1', slug: 't1', settings: { securityPolicy: { policyVersion: 1 } } }] };
    }
    return { rows: [{ id: 's1' }] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    const res = await authService.enterTenant('acc1', 't1', {});
    assert.equal(res.sessionId, 's1');
  });

  console.log('✓ enterTenant branches passed');

  // 5. changePassword
  // Operator changing another account password
  // Operator lacking platform operator status
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc_op', status: 'active', is_platform_operator: false }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    await assert.rejects(() => authService.changePassword('acc_target', 'NewPassword123'), /非平台运营禁止修改其他账号密码/);
  });

  // Operator password_reset_required
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc_op', status: 'active', is_platform_operator: true, password_reset_required: true }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
    await assert.rejects(() => authService.changePassword('acc_target', 'NewPassword123'), /平台运营处于待改密状态/);
  });

  // Operator tokenType account cv mismatch
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc_op', status: 'active', is_platform_operator: true, password_reset_required: false, password_hash: 'hash_op' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true, tokenType: 'account', credentialVersion: 'bad_cv' }, async () => {
    await assert.rejects(() => authService.changePassword('acc_target', 'NewPassword123'), /操作人账号凭据已失效/);
  });

  // Target account not found
  mockClientHandler = async (sqlText, params) => {
    if (sqlText.includes('admin_accounts')) {
      if (params?.[0] === 'acc_target_missing') return { rows: [] };
      return { rows: [{ id: 'acc_op', status: 'active', is_platform_operator: true, password_reset_required: false, password_hash: 'hash_op' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true, tokenType: 'account', credentialVersion: computeCredentialVersion('hash_op') }, async () => {
    await assert.rejects(() => authService.changePassword('acc_target_missing', 'NewPassword123'), /目标账号不存在或已被停用/);
  });

  // Success operator reset of target account
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return {
        rows: [
          { id: 'acc_op', status: 'active', is_platform_operator: true, password_reset_required: false, password_hash: 'hash_op' },
          { id: 'acc_target', status: 'active', is_platform_operator: false, credential_version: 1 },
        ],
      };
    }
    return { rows: [{ id: 'acc_target' }] };
  };
  await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true, tokenType: 'account', credentialVersion: computeCredentialVersion('hash_op') }, async () => {
    const res = await authService.changePassword('acc_target', 'NewPassword123');
    assert.equal(res.ok, true);
  });

  // Self changePassword:
  // TokenType access without sessionId
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc_self', status: 'active', credential_version: 1 }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_self', tokenType: 'access', sessionId: null }, async () => {
    await assert.rejects(() => authService.changePassword('acc_self', 'NewPassword123'), /当前租户会话缺失/);
  });

  // TokenType access with active session -> success
  const mockSessionsActive = {
    ...mockSessions,
    findById: async () => ({ id: 's1', currentTenantId: 't1', currentMemberId: 'm1', revokedAt: null, expiresAt: new Date(Date.now() + 100000).toISOString() }),
    revokeByAccountExcept: async () => ['s_other'],
  };
  const authSelfAccess = new AuthService(testDb, mockPool, mockSessionsActive, mockRateLimiter, mockPermService, mockToken, undefined, mockCompliance, mockMenuLayout);
  await runWithSecurityContext({ accountId: 'acc_self', tokenType: 'access', sessionId: 's1' }, async () => {
    const res = await authSelfAccess.changePassword('acc_self', 'NewPassword123');
    assert.equal(res.tokenType, 'access');
  });

  // TokenType account with cv mismatch
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc_self', status: 'active', credential_version: 1, password_hash: 'hash_self' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc_self', tokenType: 'account', credentialVersion: 'wrong_cv' }, async () => {
    await assert.rejects(() => authService.changePassword('acc_self', 'NewPassword123'), /账号凭据版本已失效/);
  });

  // TokenType account success
  await runWithSecurityContext({ accountId: 'acc_self', tokenType: 'account', credentialVersion: computeCredentialVersion('hash_self') }, async () => {
    const res = await authService.changePassword('acc_self', 'NewPassword123');
    assert.equal(res.tokenType, 'account');
    assert.ok(res.accountToken);
  });

  console.log('✓ changePassword branches passed');

  // 6. verifyCredentialUpgrade
  // Missing currentPassword
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', {}), /必须输入当前密码进行核验/);
  });

  // Account not found
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1' }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /账号不存在/);
  });

  // Account token cv mismatch
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) {
      return { rows: [{ id: 'acc1', password_hash: 'hash1' }] };
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: 'bad_cv' }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /账号凭据版本已失效/);
  });

  // Access token without sessionId
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'access', sessionId: null }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /当前租户会话缺失/);
  });

  // Access token session revoked/expired
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: 'hash1' }] };
    if (sqlText.includes('admin_sessions')) return { rows: [{ id: 's1', revoked_at: new Date().toISOString() }] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'access', sessionId: 's1' }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /当前租户会话已失效或被吊销/);
  });

  // Unsupported tokenType
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: 'hash1' }] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'unknown_type' }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /不支持的安全凭据类型/);
  });

  // Wrong currentPassword
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'WrongPassword' }), /当前密码核验失败/);
  });

  // Tenant not found
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC' }] };
    if (sqlText.includes('admin_tenants')) return { rows: [] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /租户不存在/);
  });

  // Current password satisfies policy (upgraded: false)
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC', credential_version: 1 }] };
    if (sqlText.includes('admin_tenants')) return { rows: [{ id: 't1', settings: { securityPolicy: { policyVersion: 1, passwordMinLength: 8, passwordRequireComplexity: false } } }] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    const res = await authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' });
    assert.equal(res.success, true);
    assert.equal(res.upgraded, false);
  });

  // Current password does NOT satisfy policy (requires 16 chars):
  // newPassword missing -> throws
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_accounts')) return { rows: [{ id: 'acc1', password_hash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC', credential_version: 1 }] };
    if (sqlText.includes('admin_tenants')) return { rows: [{ id: 't1', settings: { securityPolicy: { policyVersion: 2, passwordMinLength: 16 } } }] };
    return { rows: [] };
  };
  await runWithSecurityContext({ accountId: 'acc1', tokenType: 'account', credentialVersion: computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC') }, async () => {
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123' }), /当前密码不满足租户要求/);

    // newPassword does not satisfy policy
    await assert.rejects(() => authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123', newPassword: 'Short' }), /新密码不满足租户要求/);

    // newPassword satisfies policy
    const resUpgrade = await authService.verifyCredentialUpgrade('acc1', 't1', { currentPassword: 'Password123', newPassword: 'SuperLongPassword12345!' });
    assert.equal(resUpgrade.success, true);
    assert.equal(resUpgrade.upgraded, true);
  });

  console.log('✓ verifyCredentialUpgrade branches passed');

  // 7. createTenantWithAdmin
  // Non-operator
  await assert.rejects(() => authService.createTenantWithAdmin({ name: 'T', slug: 't', ownerAccountId: 'a1', ownerUsername: 'admin_t' }), /非平台运营严禁创建租户/);

  // Caller account not platform operator in db
  const dbCallerNotOp = createMockDb({ select: () => [{ id: 'acc1', isPlatformOperator: false, status: 'active' }] });
  const authCallerNotOp = new AuthService(dbCallerNotOp, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await runWithSecurityContext({ isPlatformOperator: true, accountId: 'acc1' }, async () => {
    await assert.rejects(() => authCallerNotOp.createTenantWithAdmin({ name: 'T', slug: 't', ownerAccountId: 'a1', ownerUsername: 'admin_t' }), /非平台运营严禁创建租户/);
  });

  // Caller account passwordResetRequired
  const dbCallerResetReq = createMockDb({ select: () => [{ id: 'acc1', isPlatformOperator: true, status: 'active', passwordResetRequired: true }] });
  const authCallerReset = new AuthService(dbCallerResetReq, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await runWithSecurityContext({ isPlatformOperator: true, accountId: 'acc1' }, async () => {
    await assert.rejects(() => authCallerReset.createTenantWithAdmin({ name: 'T', slug: 't', ownerAccountId: 'a1', ownerUsername: 'admin_t' }), /首次登录或密码待重置状态严禁执行租户创建操作/);
  });

  // Owner account not found
  let ownerCallCount = 0;
  const dbOwnerNotFound = createMockDb({
    select: () => {
      ownerCallCount++;
      if (ownerCallCount === 1) return [{ id: 'acc1', isPlatformOperator: true, status: 'active', passwordResetRequired: false }];
      return [];
    },
  });
  const authOwnerNotFound = new AuthService(dbOwnerNotFound, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await runWithSecurityContext({ isPlatformOperator: true, accountId: 'acc1' }, async () => {
    await assert.rejects(() => authOwnerNotFound.createTenantWithAdmin({ name: 'T', slug: 't', ownerAccountId: 'owner_missing', ownerUsername: 'admin_t' }), /指定的租户初始管理员账号不存在或已停用/);
  });

  // Success createTenantWithAdmin
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_identities')) return { rows: [] };
    if (sqlText.includes('admin_tenants')) return { rows: [{ id: 't_new', name: 'T', slug: 't' }] };
    if (sqlText.includes('admin_memberships')) return { rows: [{ id: 'm_new', account_id: 'owner1', tenant_id: 't_new' }] };
    if (sqlText.includes('admin_roles')) return { rows: [{ id: 'r_admin', code: 'admin', is_system: true, is_super_admin: true, status: 'active' }] };
    return { rows: [{ id: 'id1' }] };
  };
  const dbCreateTenantSuccess = createMockDb({
    select: () => [{ id: 'acc1', isPlatformOperator: true, status: 'active', passwordResetRequired: false }],
  });
  const authCreateSuccess = new AuthService(dbCreateTenantSuccess, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken, undefined, mockCompliance, mockMenuLayout);
  await runWithSecurityContext({ isPlatformOperator: true, accountId: 'acc1' }, async () => {
    const res = await authCreateSuccess.createTenantWithAdmin({ name: 'T', slug: 't', ownerAccountId: 'owner1', ownerUsername: 'admin_t' });
    assert.equal(res.tenant.id, 't_new');
  });

  // 8. initializeTenantAdminRole with conflict
  mockClientHandler = async (sqlText) => {
    if (sqlText.includes('admin_roles')) {
      return { rows: [{ id: 'r_admin', code: 'admin', is_system: false }] }; // non-system admin role
    }
    return { rows: [] };
  };
  await runWithSecurityContext({ isPlatformOperator: true }, async () => {
    await assert.rejects(() => authService.initializeTenantAdminRole('t1', 'm1', mockClient), /检测到租户内存在非系统内置普通角色 admin/);
  });

  console.log('✓ createTenantWithAdmin & initializeTenantAdminRole branches passed');

  // --- AuthService remaining edge cases ---
  // b13[1]@L156: username fn finds account_id, but select().from(accounts) returns []
  let countGhost = 0;
  const mockPoolGhost = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('fn_admin2_find_account_id_by_username')) {
        return { rows: [{ account_id: 'acc_ghost' }] };
      }
      return { rows: [] };
    },
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
  };
  const dbGhost = createMockDb({
    select: () => {
      countGhost++;
      if (countGhost === 1) return [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } }];
      if (countGhost === 2) return []; // identRow not found
      return []; // acc not found in accounts table!
    },
  });
  const authGhost = new AuthService(dbGhost, mockPoolGhost, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authGhost.login({ identifier: 'ghost_user', password: 'Password123' }), /账号或密码错误/);

  // b20[1]@L182 & b21[0]@L183: passwordHash null & wrong password with and without meta
  let countPwTest = 0;
  const dbPwTest = createMockDb({
    select: () => {
      countPwTest++;
      if (countPwTest % 2 === 1) return [{ slug: 'system', isSystem: true, settings: { loginMethods: { email: true, phone: true, username: true } } }];
      return [{ account: { id: 'acc1', status: 'active', passwordHash: null } }];
    },
  });
  const authPwTest = new AuthService(dbPwTest, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  // With meta
  await assert.rejects(
    () => authPwTest.login({ identifier: 'test@demo.com', password: 'AnyPassword' }, { ip: '1.2.3.4', userAgent: 'test-agent' }),
    /账号或密码错误/,
  );
  // Without meta
  await assert.rejects(
    () => authPwTest.login({ identifier: 'test@demo.com', password: 'AnyPassword' }),
    /账号或密码错误/,
  );

  // b29[0]@L235: verifyLoginMfa when account is not found
  const dbMfaNoAcc = createMockDb({ select: () => [] });
  const authMfaNoAcc = new AuthService(dbMfaNoAcc, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authMfaNoAcc.verifyLoginMfa(mfaTok, '123456'), /账号不可用或已被停用/);

  // b33[0]@L246: verifyLoginMfa when mfaEnabled is false or mfaSecret is null
  const dbMfaNotEnabled = createMockDb({
    select: () => [{ id: 'acc1', status: 'active', passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC', mfaEnabled: false, mfaSecret: null }],
  });
  const authMfaNotEnabled = new AuthService(dbMfaNotEnabled, mockPool, mockSessions, mockRateLimiter, mockPermService, mockToken);
  await assert.rejects(() => authMfaNotEnabled.verifyLoginMfa(mfaTok, '123456'), /该账号尚未正确初始化两步验证密钥/);

  // b35[1]@L260: verifyLoginMfa when code is empty/undefined
  await assert.rejects(() => authMfaVer.verifyLoginMfa(mfaTok, ''), /验证码必须为 6 位数字/);

  // --- MembersService edge cases ---
  const mockPluginExt = {
    dispatchLoadEntityExtensions: async () => ({}),
    dispatchSaveEntityExtensions: async () => {},
  };
  const membersService = new MembersService(
    testDb,
    mockPool,
    mockPermService,
    mockPluginExt,
    undefined, // no dataScopeService
    undefined,
  );

  // b11[0]@L91: operator lacking required perm
  const mockPermLacking = {
    checkPermission: () => false,
    getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: [] }),
  };
  const membersLacking = new MembersService(testDb, mockPool, mockPermLacking, mockPluginExt);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(() => membersLacking.listMembers('t1'), /缺少必要操作权限/);
  });

  // b13[1]@L119: listMembers when operator is superAdmin
  let memListCount = 0;
  const dbMemList = createMockDb({
    select: () => {
      memListCount++;
      if (memListCount === 1) return [{ id: 'm_op', status: 'active' }]; // resolveOperator
      if (memListCount === 2) {
        return [
          { id: 'm1', accountId: 'a1', tenantId: 't1', username: '', name: '', status: 'active', createdAt: '2026-01-01', accountDisplayName: 'disp1', accountAvatar: null },
          { id: 'm2', accountId: 'a2', tenantId: 't1', username: 'u2', name: 'User 2', status: 'active', createdAt: '2026-01-02', accountDisplayName: null, accountAvatar: null },
        ];
      }
      if (memListCount === 3) {
        // allAssignments: member m1 has multiple roles
        return [
          { memberId: 'm1', roleId: 'r1', code: 'admin', name: 'Admin', isSuperAdmin: true },
          { memberId: 'm1', roleId: 'r2', code: 'dev', name: 'Dev', isSuperAdmin: false },
        ];
      }
      if (memListCount === 4) {
        // idents: multiple idents for a1
        return [
          { accountId: 'a1', value: '13800000001' },
          { accountId: 'a1', value: 'a1@demo.com' },
        ];
      }
      return [];
    },
  });
  const mockPermSuper = {
    checkPermission: () => true,
    getMemberPermissions: async () => ({ isSuperAdmin: true, permissions: ['*'], fieldModes: undefined }),
  };
  const membersSuper = new MembersService(dbMemList, mockPool, mockPermSuper, mockPluginExt);
  await runWithSecurityContext({ accountId: 'a_super', tenantId: 't1' }, async () => {
    const list = await membersSuper.listMembers('t1');
    assert.equal(list.total, 2);
  });

  // b22[1]@L191: allAccountIds empty (0 members returned)
  let zeroMemCount = 0;
  const dbZeroMem = createMockDb({
    select: () => {
      zeroMemCount++;
      if (zeroMemCount === 1) return [{ id: 'm_op', status: 'active' }];
      return []; // 0 members
    },
  });
  const membersZero = new MembersService(dbZeroMem, mockPool, mockPermSuper, mockPluginExt);
  await runWithSecurityContext({ accountId: 'a_super', tenantId: 't1' }, async () => {
    const list = await membersZero.listMembers('t1');
    assert.equal(list.total, 0);
  });

  // b19 & b20: DataScope with empty visibleMemberIds and null visibleMemberIds
  const mockDataScopeEmpty = {
    resolveMemberScope: async () => ({ visibleMemberIds: [] }),
  };
  const mockPermNormal = {
    checkPermission: () => true,
    getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: ['sys:member:list'], fieldModes: {} }),
  };
  let scopeCount = 0;
  const dbScopeEmpty = createMockDb({
    select: () => {
      scopeCount++;
      if (scopeCount === 1) return [{ id: 'm_op', status: 'active' }];
      return [];
    },
  });
  const membersScopeEmpty = new MembersService(dbScopeEmpty, mockPool, mockPermNormal, mockPluginExt, mockDataScopeEmpty);
  await runWithSecurityContext({ accountId: 'a_normal', tenantId: 't1' }, async () => {
    const list = await membersScopeEmpty.listMembers('t1');
    assert.equal(list.total, 0);
  });

  // --- PermissionService edge cases ---
  const registry = new PermissionRegistry();
  const permService = new PermissionService(testDb, undefined, registry);

  // extraIds not an array in resolveAdditionalRoleIds
  const mockSpiNotArr = {
    getOrgRoleResolver: () => ({
      resolveAdditionalRoleIds: async () => null, // not an array!
    }),
  };
  let ghostPermCount = 0;
  const dbNoRolesSvc = createMockDb({
    select: () => {
      ghostPermCount++;
      if (ghostPermCount === 1) return [{ id: 'm_ghost', status: 'active', isPlatformOperator: false }];
      return []; // no roles!
    },
  });
  const permSvcNotArr = new PermissionService(dbNoRolesSvc, mockSpiNotArr, registry);
  const resNotArr = await permSvcNotArr.getMemberPermissions('m_ghost', 't1', false);
  assert.equal(resNotArr.roles.length, 0);

  // p.fieldMode null -> defaults to 'editable'
  let roleQueryCall = 0;
  const dbFieldModeNull = createMockDb({
    select: () => {
      roleQueryCall++;
      if (roleQueryCall === 1) return [{ id: 'm1', status: 'active', isPlatformOperator: false }]; // member row
      if (roleQueryCall === 2) return [{ roleId: 'r1' }]; // assigned
      if (roleQueryCall === 3) return [{ id: 'r1', code: 'editor', name: 'Editor', isSuperAdmin: false, status: 'active' }];
      return [{ permission: 'field:user:email', fieldMode: null }]; // fieldMode null!
    },
  });
  const permSvcNullMode = new PermissionService(dbFieldModeNull, undefined, registry);
  const resNullMode = await permSvcNullMode.getMemberPermissions('m1', 't1', false);
  assert.equal(resNullMode.fieldModes['field:user:email'], 'editable');

  // checkPermission with isSuperAdmin=false and wildcard in operatorPermissions
  assert.equal(permService.checkPermission(['*'], false, 'any:perm'), true);

  // validateGrantablePermissions with default arguments
  permService.validateGrantablePermissions(['*'], false, ['custom:perm']);
  assert.throws(() => permService.validateGrantablePermissions(undefined, undefined, ['custom:perm']), /超出自身有效持有范围/);

  // validateRolesGrantable with !roleIds or roleIds: []
  await permService.validateRolesGrantable('t1', null, ['*'], false);
  await permService.validateRolesGrantable('t1', [], ['*'], false);

  // validateRolesGrantable with storeOrClient variants
  const mockClientStore = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('admin_roles')) return { rows: [{ id: 'r1', isSuperAdmin: false, status: 'active' }] };
      if (typeof sql === 'string' && sql.includes('admin_role_permissions')) return { rows: [{ permission: 'p1' }] };
      return { rows: [] };
    },
  };
  // direct query object
  await permService.validateRolesGrantable('t1', ['r1'], ['p1'], false, mockClientStore);

  // storeOrClient with PluginExtensionStoreImpl
  const storeInstance = new PluginExtensionStoreImpl({
    pluginName: 'p_test',
    tenantId: 't1',
    entityId: 'e1',
    client: mockClientStore,
    allowedTables: [],
  });
  await permService.validateRolesGrantable('t1', ['r1'], ['p1'], false, storeInstance);

  // fallback to this.#db (when storeOrClient has no query)
  const dbValidate = createMockDb({
    select: () => [
      { id: 'r1', isSuperAdmin: false, status: 'active', permission: 'p1' },
    ],
  });
  const permSvcVal = new PermissionService(dbValidate, undefined, registry);
  await permSvcVal.validateRolesGrantable('t1', ['r1'], ['p1'], false, {});

  // getMyPermissions with default 3rd argument
  const myPermsDef = await permService.getMyPermissions('m1', 't1');
  assert.ok(Array.isArray(myPermsDef));

  // getMyPermissions with field permission and defined fieldMode
  const regCustom = new PermissionRegistry();
  regCustom.register('custom', 'Custom Module', [{ code: 'field:custom:secret', type: 'field', label: 'Secret' }]);
  let qCustomCount = 0;
  const dbCustomPerm = createMockDb({
    select: () => {
      qCustomCount++;
      if (qCustomCount === 1) return [{ id: 'm1', status: 'active', isPlatformOperator: false }];
      if (qCustomCount === 2) return [{ roleId: 'r1' }];
      if (qCustomCount === 3) return [{ id: 'r1', code: 'r1', name: 'R1', isSuperAdmin: false, status: 'active' }];
      return [{ permission: 'field:custom:secret', fieldMode: 'readonly' }];
    },
  });
  const permSvcField = new PermissionService(dbCustomPerm, undefined, regCustom);
  const myFieldPerms = await permSvcField.getMyPermissions('m1', 't1', false);
  const secretPerm = myFieldPerms.find(p => p.code === 'field:custom:secret');
  assert.equal(secretPerm?.fieldMode, 'readonly');

  // --- AuthService non-op listTenants & session edge branches ---
  const dbNonOp = createMockDb({
    select: () => [
      { isPlatformOperator: false, tenantId: 't1', name: 'Tenant 1', i18n_name: null, slug: 't1', logo: null, region: 'cn' },
    ],
  });
  const authNonOp = new AuthService(dbNonOp, mockPool, undefined, undefined, undefined, undefined, undefined);
  const tenantsList = await authNonOp.listTenants('acc_non_op');
  assert.equal(tenantsList.length, 1);

  // callerSession revoked & expired
  const mockPoolWithAcc = {
    connect: async () => ({
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('admin_accounts')) {
          return { rows: [{ id: 'acc1', status: 'active', credential_version: 1, is_platform_operator: false }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };
  const mockSessRevoked2 = {
    findById: async () => ({ id: 's1', revokedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() }),
  };
  const authSessRevoked2 = new AuthService(mockPoolWithAcc, mockPoolWithAcc, mockSessRevoked2);
  await runWithSecurityContext({ accountId: 'acc1', sessionId: 's1', tokenType: 'access' }, async () => {
    await assert.rejects(() => authSessRevoked2.enterTenant('acc1', 't1', {}), /当前租户会话已失效或被吊销/);
  });

  const mockSessExpired2 = {
    findById: async () => ({ id: 's1', revokedAt: null, expiresAt: new Date(Date.now() - 60000).toISOString() }),
  };
  const authSessExpired2 = new AuthService(mockPoolWithAcc, mockPoolWithAcc, mockSessExpired2);
  await runWithSecurityContext({ accountId: 'acc1', sessionId: 's1', tokenType: 'access' }, async () => {
    await assert.rejects(() => authSessExpired2.enterTenant('acc1', 't1', {}), /当前租户会话已失效或被吊销/);
  });

  // --- MembersService keyword matching & status filtering ---
  let memFilterCount = 0;
  const dbMemFilter = createMockDb({
    select: () => {
      memFilterCount++;
      if (memFilterCount % 2 === 1) return [{ id: 'm_op', status: 'active' }];
      return [
        { id: 'm1', accountId: 'a1', tenantId: 't1', name: 'Alice Smith', accountDisplayName: 'Alice', username: 'alice', status: 'active', createdAt: new Date().toISOString() },
        { id: 'm2', accountId: 'a2', tenantId: 't1', name: null, accountDisplayName: 'Bob Jones', username: 'bobby', status: 'disabled', createdAt: new Date().toISOString() },
        { id: 'm3', accountId: 'a3', tenantId: 't1', name: null, accountDisplayName: null, username: 'charlie', status: 'active', createdAt: new Date().toISOString() },
      ];
    },
  });
  const memFilterSvc = new MembersService(dbMemFilter, mockPool, mockPermSuper, mockPluginExt);
  await runWithSecurityContext({ accountId: 'a_super', tenantId: 't1' }, async () => {
    const resStatus = await memFilterSvc.listMembers('t1', { status: 'active' });
    assert.equal(resStatus.items.length, 2);
    const resKw1 = await memFilterSvc.listMembers('t1', { keyword: 'Alice' });
    assert.equal(resKw1.items.length, 1);
    const resKw2 = await memFilterSvc.listMembers('t1', { keyword: 'bobby' });
    assert.equal(resKw2.items.length, 1);
    const resKw3 = await memFilterSvc.listMembers('t1', { keyword: 'nonexistent' });
    assert.equal(resKw3.items.length, 0);
  });

  // --- SessionService edge branches ---
  const mockPoolEmpty = {
    query: async () => ({ rows: [] }),
  };
  const sessionSvcEmpty = new SessionService(mockPoolEmpty);
  assert.equal(await sessionSvcEmpty.resolve('some_token'), null);

  const mockPoolTenantPolicy = {
    query: async (sql) => {
      if (sql.includes('fn_admin2_find_session_by_refresh_token')) {
        return {
          rows: [{
            id: 's_tp',
            accountId: 'acc1',
            currentTenantId: 't1',
            expiresAt: new Date(Date.now() + 100000).toISOString(),
            lastActiveAt: new Date(Date.now() - 5000).toISOString(),
            refreshTokenHash: 'hash',
            createdAt: new Date().toISOString(),
          }],
        };
      }
      if (sql.includes('admin_tenants')) {
        return { rows: [{ settings: { securityPolicy: { sessionIdleTimeoutMinutes: 60 } } }] };
      }
      return { rows: [] };
    },
  };
  const sessionSvcTp = new SessionService(mockPoolTenantPolicy, { getConfig: () => ({ session: { idleTimeoutMin: 0 } }) });
  const resTp = await sessionSvcTp.resolve('valid_token');
  assert.equal(resTp?.id, 's_tp');

  const mockPoolNullActive = {
    query: async (sql) => {
      if (sql.includes('fn_admin2_find_session_by_refresh_token')) {
        return {
          rows: [{
            id: 's_na',
            accountId: 'acc1',
            currentTenantId: null,
            expiresAt: new Date(Date.now() + 100000).toISOString(),
            lastActiveAt: null,
            refreshTokenHash: 'hash',
            createdAt: new Date().toISOString(),
          }],
        };
      }
      return { rows: [] };
    },
  };
  const sessionSvcNa = new SessionService(mockPoolNullActive, { getConfig: () => ({ session: { idleTimeoutMin: 30 } }) });
  const resNa = await sessionSvcNa.resolve('valid_token');
  assert.equal(resNa?.id, 's_na');

  const sessionSvcNoBus = new SessionService(mockPoolEmpty, undefined, null);
  await sessionSvcNoBus.revokeById('s1', 'acc1', 'user_logout');

  const mockPoolRotateNoTenant = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('UPDATE admin_sessions')) return { rows: [{ id: 's1', accountId: 'acc1', currentTenantId: null, refreshTokenHash: 'new_hash' }] };
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async (sql) => {
      if (sql.includes('fn_admin2_find_session_by_refresh_token')) {
        return {
          rows: [{
            id: 's1',
            accountId: 'acc1',
            currentTenantId: null,
            expiresAt: new Date(Date.now() + 100000).toISOString(),
            lastActiveAt: new Date().toISOString(),
            refreshTokenHash: 'hash',
          }],
        };
      }
      return { rows: [] };
    },
  };
  const sessionSvcRotate = new SessionService(mockPoolRotateNoTenant);
  const rotRes = await sessionSvcRotate.rotate('valid_token', {});
  assert.ok(rotRes?.session);

  console.log('--- Testing PermissionService, SessionService & AuthService Edge Branches ---');
  {
    // 1. PermissionService extra branches
    const regCustom = new PermissionRegistry();
    regCustom.register('custom_mod', 'Custom Module', [
      { code: 'field:custom:col1', type: 'field', label: 'Col 1' },
      { code: 'biz:read', type: 'api', label: 'Biz Read' },
    ]);
    const mockSpiNull = {
      getOrgRoleResolver: () => ({
        resolveAdditionalRoleIds: async () => null, // extraIds is not array
      }),
    };
    const mockDbPerm = createMockDb({
      select: () => [
        { id: 'm1', status: 'active', roleId: 'r1', isSuperAdmin: false, code: 'r1', name: 'R1', permission: 'field:custom:col1', fieldMode: 'readonly' },
        { id: 'm1', status: 'active', roleId: 'r1', isSuperAdmin: false, code: 'r1', name: 'R1', permission: 'field:unregistered', fieldMode: 'readonly' },
        { id: 'm1', status: 'active', roleId: 'r1', isSuperAdmin: false, code: 'r1', name: 'R1', permission: 'field:unregistered2', fieldMode: null },
      ],
    });
    const permSvc = new PermissionService(mockDbPerm, mockSpiNull, regCustom);
    const permsRes = await permSvc.getMemberPermissions('m1', 't1');
    assert.ok(permsRes.roles.length > 0);

    const myPermsWithFields = await permSvc.getMyPermissions('m1', 't1', false);
    const unregField = myPermsWithFields.find((p) => p.code === 'field:unregistered');
    assert.equal(unregField?.fieldMode, 'readonly');

    const unregFieldDef = myPermsWithFields.find((p) => p.code === 'field:unregistered2');
    assert.equal(unregFieldDef?.fieldMode, 'editable');

    // validateRolesGrantable edge branches
    await permSvc.validateRolesGrantable('t1', ['r1'], ['*'], false, null); // storeOrClient is null
    const clientSuperAdmin = {
      query: async (sql) => {
        if (sql.includes('admin_roles')) {
          return { rows: [{ id: 'r_super', isSuperAdmin: true, status: 'active' }] };
        }
        return { rows: [] };
      },
    };
    await assert.rejects(
      () => permSvc.validateRolesGrantable('t1', ['r_super'], [], false, clientSuperAdmin),
      /禁止将成员加入包含超级管理员角色的部门/,
    );

    const clientNoActive = {
      query: async (sql) => {
        if (sql.includes('admin_roles')) {
          return { rows: [{ id: 'r_dis', isSuperAdmin: false, status: 'disabled' }] };
        }
        return { rows: [] };
      },
    };
    await permSvc.validateRolesGrantable('t1', ['r_dis'], [], false, clientNoActive); // activeRoleIds.length === 0

    const clientNoRows = {
      query: async () => ({ rows: undefined }),
    };
    await permSvc.validateRolesGrantable('t1', ['r_empty'], [], false, clientNoRows);
  }

  {
    // 2. SessionService edge branches
    const mockPoolErr = {
      connect: async () => ({
        query: async (sql) => {
          if (sql === 'BEGIN') return {};
          if (sql === 'ROLLBACK') return {};
          throw new Error('DB_CONN_FAIL');
        },
        release: () => {},
      }),
    };
    const sessionSvcErr = new SessionService(mockPoolErr);
    await assert.rejects(() => sessionSvcErr.issue('acc1', {}), /DB_CONN_FAIL/);

    const mockPoolComplianceIdle = {
      query: async (sql) => {
        if (sql.includes('fn_admin2_find_session_by_refresh_token')) {
          return {
            rows: [{
              id: 's_cidle',
              accountId: 'acc1',
              currentTenantId: 't1',
              expiresAt: new Date(Date.now() + 100000).toISOString(),
              lastActiveAt: new Date(Date.now() - 5000).toISOString(),
              refreshTokenHash: 'hash',
              createdAt: new Date().toISOString(),
            }],
          };
        }
        return { rows: [] };
      },
    };
    const sessionSvcCIdle = new SessionService(mockPoolComplianceIdle, { getConfig: () => ({ session: { idleTimeoutMin: 15 } }) });
    const resCIdle = await sessionSvcCIdle.resolve('token_cidle');
    assert.equal(resCIdle?.id, 's_cidle');

    const mockPoolTenantQueryErr = {
      query: async (sql) => {
        if (sql.includes('fn_admin2_find_session_by_refresh_token')) {
          return {
            rows: [{
              id: 's_tqerr',
              accountId: 'acc1',
              currentTenantId: 't1',
              expiresAt: new Date(Date.now() + 100000).toISOString(),
              lastActiveAt: new Date(Date.now() - 5000).toISOString(),
              refreshTokenHash: 'hash',
              createdAt: new Date().toISOString(),
            }],
          };
        }
        if (sql.includes('admin_tenants')) {
          throw new Error('TENANT_QUERY_ERR');
        }
        return { rows: [] };
      },
    };
    const sessionSvcTqErr = new SessionService(mockPoolTenantQueryErr, { getConfig: () => ({ session: { idleTimeoutMin: 0 } }) });
    const resTqErr = await sessionSvcTqErr.resolve('token_tqerr');
    assert.equal(resTqErr?.id, 's_tqerr');

    // revokeForAdmin when res.rows is empty
    const mockPoolRevokeEmpty = {
      query: async () => ({ rows: [] }),
    };
    const sessionSvcRevokeEmpty = new SessionService(mockPoolRevokeEmpty);
    const resRevAdmin = await sessionSvcRevokeEmpty.revokeByAdmin('s_none', 'reason', 'acc1');
    assert.equal(resRevAdmin, null);

    // revokeById with throwing eventBus
    const mockBusThrow = {
      publish: async () => { throw new Error('BUS_ERR'); },
    };
    const sessionSvcBusThrow = new SessionService(mockPoolRevokeEmpty, undefined, mockBusThrow);
    await sessionSvcBusThrow.revokeById('s1', 'acc1', 'reason');

    // rotate when updated row is empty
    const mockPoolRotateEmpty = {
      query: async () => ({
        rows: [{
          id: 's1',
          accountId: 'acc1',
          currentTenantId: 't1',
          expiresAt: new Date(Date.now() + 100000).toISOString(),
          lastActiveAt: new Date().toISOString(),
          refreshTokenHash: 'hash',
        }],
      }),
      connect: async () => ({
        query: async (sql) => {
          if (sql.includes('UPDATE admin_sessions')) return { rows: [] };
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const sessionSvcRotEmpty = new SessionService(mockPoolRotateEmpty);
    const rotEmptyRes = await sessionSvcRotEmpty.rotate('tok_rot_empty', {});
    assert.equal(rotEmptyRes, null);

    // revoke null and nonexistent token
    assert.equal(await sessionSvcRevokeEmpty.revoke(null), null);
    assert.equal(await sessionSvcRevokeEmpty.revoke('nonexistent_token'), null);
  }

  {
    // 3. AuthService remaining edge branches
    const mockDbAuthEdge = createMockDb({
      select: (fields) => {
        return [
          { isPlatformOperator: true }, // listTenants platform operator check
          { tenantId: 't1', name: 'Tenant 1', slug: 't1', region: 'cn', status: 'active' },
        ];
      },
    });
    const authSvcEdge = new AuthService(
      mockDbAuthEdge,
      new TokenService(),
      {
        rotate: async () => ({
          session: { currentTenantId: null, currentMemberId: null, accountId: 'acc1', id: 's1' },
          token: 'new_rf',
        }),
        revoke: async () => null,
      },
      { unlock: async () => true },
      { logLogin: async () => {} },
      { getMemberPermissions: async () => ({ roles: [], permissions: [], dataScope: 'self', fieldModes: {} }), getMyPermissions: async () => [{ code: 'field:p1', type: 'field' }] },
      null,
      null,
      { getConfig: () => ({ session: { accessTokenTtlMin: 15 } }) },
    );

    // listTenants operator branch
    const tenantsOp = await authSvcEdge.listTenants('acc_op');
    assert.ok(tenantsOp.length > 0);

    // refresh without tenant in session
    await assert.rejects(() => authSvcEdge.refresh('raw_tok', {}), /会话未选择租户/);

    // logout when revoked is null
    await authSvcEdge.logout('invalid_tok', {});

    // me when member status is not active
    const mockDbAuthInactive = createMockDb({
      select: () => [
        { id: 'acc1', displayName: 'Acc1', passwordResetRequired: false, isPlatformOperator: false },
        { id: 'm1', status: 'disabled', accountId: 'acc1', tenantId: 't1' },
        { id: 't1', name: 'T1', slug: 't1', status: 'active' },
      ],
    });
    const authSvcInactive = new AuthService(mockDbAuthInactive, mockPoolEmpty, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1', tokenType: 'access' }, async () => {
      await assert.rejects(() => authSvcInactive.me({ accountId: 'acc1', tenantId: 't1', tokenType: 'access' }), /租户成员已停用/);
    });

    // me when operator has no member
    const mockDbAuthOpNoMem = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_accounts') return [{ id: 'acc_op', displayName: 'Op', passwordResetRequired: false, isPlatformOperator: true }];
        if (tbl === 'admin_memberships') return [];
        if (tbl === 'admin_tenants') return [{ id: 't1', name: 'T1', slug: 't1', status: 'active' }];
        return [];
      },
    });
    const authSvcOpNoMem = new AuthService(
      mockDbAuthOpNoMem,
      mockPoolEmpty,
      {},
      {},
      { getMyPermissions: async () => [{ code: 'field:op_col', type: 'field' }] },
      new TokenService(),
    );
    await runWithSecurityContext({ accountId: 'acc_op', tenantId: 't1', tokenType: 'access', isPlatformOperator: true }, async () => {
      const meOp = await authSvcOpNoMem.me({ accountId: 'acc_op', tenantId: 't1', tokenType: 'access' });
      assert.ok(meOp.account);
    });

    // changePassword caller inactive or missing session id
    const mockPoolCp = {
      connect: async () => ({
        query: async (sql) => {
          if (sql.includes('SELECT * FROM admin_accounts')) {
            return { rows: [{ id: 'acc_inact', status: 'disabled', is_platform_operator: true }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const authSvcCp = new AuthService(createMockDb(), mockPoolCp, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_inact', tokenType: 'account', isPlatformOperator: true }, async () => {
      await assert.rejects(() => authSvcCp.changePassword('acc_target', 'Password123!'), /操作主体不存在或已被停用/);
    });

    const mockPoolCpNoSess = {
      connect: async () => ({
        query: async (sql) => {
          if (sql.includes('SELECT * FROM admin_accounts')) {
            return { rows: [{ id: 'acc_op2', status: 'active', is_platform_operator: true }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const authSvcCpNoSess = new AuthService(createMockDb(), mockPoolCpNoSess, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op2', tokenType: 'access', sessionId: null, isPlatformOperator: true }, async () => {
      await assert.rejects(() => authSvcCpNoSess.changePassword('acc_target', 'Password123!'), /操作人租户会话缺失/);
    });

    // self changePassword with inactive caller account
    await runWithSecurityContext({ accountId: 'acc_inact2', tokenType: 'account' }, async () => {
      const mockPoolCpSelfInact = {
        connect: async () => ({
          query: async (sql) => {
            if (sql.includes('SELECT * FROM admin_accounts')) {
              return { rows: [{ id: 'acc_inact2', status: 'disabled' }] };
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      };
      const authSvcSelfInact = new AuthService(createMockDb(), mockPoolCpSelfInact, {}, {}, {}, new TokenService());
      await assert.rejects(() => authSvcSelfInact.changePassword('acc_inact2', 'Password123!'), /操作主体不存在或已被停用/);
    });

    // verifyCredentialUpgrade edge passwords (lacking letter, lacking digit, length >= 12 lacking special)
    const validCurrentPw = 'ValidCurrent123!';
    const validCurrentHash = await hashPassword(validCurrentPw);
    const validCurrentCv = computeCredentialVersion(validCurrentHash);

    const mockPoolVcu = {
      connect: async () => ({
        query: async (sql) => {
          if (sql.includes('SELECT * FROM admin_accounts')) {
            return { rows: [{ id: 'acc1', password_hash: validCurrentHash, credential_version: 1 }] };
          }
          if (sql.includes('SELECT * FROM admin_tenants')) {
            return { rows: [{ id: 't1', settings: { securityPolicy: { passwordMinLength: 12, passwordRequireComplexity: true } } }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const authSvcVcu = new AuthService(createMockDb(), mockPoolVcu, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1', tokenType: 'account', credentialVersion: validCurrentCv }, async () => {
      // current password satisfies tenant policy: passes directly
      const vcuPass = await authSvcVcu.verifyCredentialUpgrade('acc1', 't1', { currentPassword: validCurrentPw });
      assert.equal(vcuPass.success, true);
    });

    const shortPw = 'Short1!';
    const shortHash = await hashPassword(shortPw);
    const shortCv = computeCredentialVersion(shortHash);
    const mockPoolVcuShort = {
      connect: async () => ({
        query: async (sql) => {
          if (sql.includes('SELECT * FROM admin_accounts')) {
            return { rows: [{ id: 'acc1', password_hash: shortHash, credential_version: 1 }] };
          }
          if (sql.includes('SELECT * FROM admin_tenants')) {
            return { rows: [{ id: 't1', settings: { securityPolicy: { passwordMinLength: 12, passwordRequireComplexity: true } } }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const authSvcVcuShort = new AuthService(createMockDb(), mockPoolVcuShort, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc1', tenantId: 't1', tokenType: 'account', credentialVersion: shortCv }, async () => {
      // current password does not satisfy minLength 12 and no newPassword
      await assert.rejects(
        () => authSvcVcuShort.verifyCredentialUpgrade('acc1', 't1', { currentPassword: shortPw }),
        /当前密码不满足租户要求/,
      );
      // new password lacking digit
      await assert.rejects(
        () => authSvcVcuShort.verifyCredentialUpgrade('acc1', 't1', { currentPassword: shortPw, newPassword: 'NoDigitsSpecial!' }),
        /新密码不满足租户要求/,
      );
      // new password >= 12 lacking special char
      await assert.rejects(
        () => authSvcVcuShort.verifyCredentialUpgrade('acc1', 't1', { currentPassword: shortPw, newPassword: 'ValidLenNoSpecial1234' }),
        /新密码不满足租户要求/,
      );
    });

    // createTenantWithAdmin username collision on same account vs different account
    const mockPoolCtwa = {
      connect: async () => ({
        query: async (sql) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          if (sqlText.includes('SAVEPOINT')) return {};
          if (sqlText.includes('RELEASE SAVEPOINT')) return {};
          if (sqlText.includes('ROLLBACK TO SAVEPOINT')) return {};
          if (sqlText.includes('admin_tenants')) {
            return toPgResult(sql, [{ id: 't_new', name: 'Tenant Same', slug: 'tsame', status: 'active' }]);
          }
          if (sqlText.includes('admin_memberships')) {
            return toPgResult(sql, [{ id: 'm_new', account_id: 'acc_owner', tenant_id: 't_new', status: 'active' }]);
          }
          if (sqlText.includes('admin_roles')) {
            return toPgResult(sql, [{ id: 'r_admin', code: 'admin', is_super_admin: true, is_system: true, status: 'active' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    let ctwaQueryCount = 0;
    const mockDbCtwaSame = createMockDb({
      insert: (tbl, val) => {
        if (tbl?.[Symbol.for('drizzle:Name')] === 'admin_identities' || val?.type === 'username') {
          const err = new Error('duplicate key');
          err.code = '23505';
          throw err;
        }
        return [{ id: 't_new', name: 'New Tenant' }];
      },
      select: (fields, tbl) => {
        if (tbl === 'admin_accounts') {
          return [{ id: 'acc_op', isPlatformOperator: true, status: 'active', passwordResetRequired: false }];
        }
        if (tbl === 'admin_identities') {
          ctwaQueryCount++;
          if (ctwaQueryCount === 1) return []; // initial check: no identity
          return [{ id: 'ident1', accountId: 'acc_owner', type: 'username', value: 'adminuser' }]; // re-check: same account
        }
        return [{ id: 'r_admin', code: 'admin', isSuperAdmin: true }];
      },
    });
    const authSvcCtwaSame = new AuthService(mockDbCtwaSame, mockPoolCtwa, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
      const ctwaRes = await authSvcCtwaSame.createTenantWithAdmin({
        name: 'Tenant Same',
        slug: 'tsame',
        ownerUsername: 'adminuser',
        ownerAccountId: 'acc_owner',
        ownerDisplayName: 'Owner',
      });
      assert.ok(ctwaRes);
    });

    // createTenantWithAdmin username collision with other account (concurrent & non-concurrent)
    let identDiffCount = 0;
    const mockPoolCtwaDiff = {
      connect: async () => ({
        query: async (sql) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          const lower = sqlText.toLowerCase();
          if (lower.includes('savepoint')) return {};
          if (lower.includes('admin_identities') && lower.includes('insert')) {
            const err = new Error('duplicate key');
            err.code = '23505';
            throw err;
          }
          if (sqlText.includes('admin_identities')) {
            identDiffCount++;
            if (identDiffCount === 1) return toPgResult(sql, []);
            return toPgResult(sql, [{ id: 'ident2', account_id: 'acc_other', type: 'username', value: 'adminuser' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const mockDbCtwaDiff = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_accounts') {
          return [{ id: 'acc_op', isPlatformOperator: true, status: 'active', passwordResetRequired: false }];
        }
        return [];
      },
    });
    const authSvcCtwaDiff = new AuthService(mockDbCtwaDiff, mockPoolCtwaDiff, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => authSvcCtwaDiff.createTenantWithAdmin({
          name: 'Tenant Diff',
          slug: 'tdiff',
          ownerUsername: 'adminuser',
          ownerAccountId: 'acc_owner',
          ownerDisplayName: 'Owner',
        }),
        /已被其他账号绑定或已被并发占用/,
      );
    });

    // non-concurrent username collision
    const mockPoolCtwaNonConc = {
      connect: async () => ({
        query: async (sql) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          if (sqlText.includes('admin_identities')) {
            return toPgResult(sql, [{ id: 'ident_occ', account_id: 'acc_other', type: 'username', value: 'adminuser' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const authSvcCtwaNonConc = new AuthService(mockDbCtwaDiff, mockPoolCtwaNonConc, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => authSvcCtwaNonConc.createTenantWithAdmin({
          name: 'Tenant NonConc',
          slug: 'tnonconc',
          ownerUsername: 'adminuser',
          ownerAccountId: 'acc_owner',
          ownerDisplayName: 'Owner',
        }),
        /已被其他账号绑定/,
      );
    });

    // initializeTenantAdminRole when existing admin role is not system role
    const mockDbInitRoleNonSys = createMockDb({
      select: () => [{ id: 'r_existing_admin', isSystem: false, isSuperAdmin: false, status: 'active' }],
    });
    const authSvcInitRoleNonSys = new AuthService(mockDbInitRoleNonSys, mockPoolEmpty, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => authSvcInitRoleNonSys.initializeTenantAdminRole('t1', 'm_new_admin'),
        /检测到租户内存在非系统内置普通角色 admin/,
      );
    });

    // initializeTenantAdminRole when existing admin role is system role but not super admin or lacks wildcard
    let initUpdateCalled = false;
    let initWildcardInserted = false;
    const mockDbInitRole = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_roles') {
          return [{ id: 'r_existing_admin', isSystem: true, isSuperAdmin: false, status: 'disabled' }];
        }
        return [];
      },
      update: () => {
        initUpdateCalled = true;
        return [{ id: 'r_existing_admin' }];
      },
      insert: (tbl, val) => {
        initWildcardInserted = true;
        return [val];
      },
    });
    const authSvcInitRole = new AuthService(mockDbInitRole, mockPoolEmpty, {}, {}, {}, new TokenService());
    await runWithSecurityContext({ accountId: 'acc_op', isPlatformOperator: true }, async () => {
      await authSvcInitRole.initializeTenantAdminRole('t1', 'm_new_admin');
    });
    assert.ok(initUpdateCalled);
    assert.ok(initWildcardInserted);

    // enterTenant creates a memberless platform-maintenance session, never a business member
    let enterMemCreated = false;
    const mockPoolEnterOp = {
      connect: async () => ({
        query: async (sql, params) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          if (sqlText.includes('admin_accounts')) {
            return toPgResult(sql, [{ id: 'acc_op_enter', display_name: 'Platform Op', is_platform_operator: true, status: 'active' }]);
          }
          if (sqlText.includes('admin_memberships') && sqlText.toLowerCase().includes('insert')) {
            enterMemCreated = true;
            return toPgResult(sql, [{ id: 'm_created', account_id: 'acc_op_enter', tenant_id: 't1', status: 'active', name: 'Platform Op' }]);
          }
          if (sqlText.includes('admin_tenants')) {
            return toPgResult(sql, sqlText.includes('is_system') && params?.includes('platform') ? [{ id: 'tp', status: 'active', name: 'Platform', slug: 'platform', is_system: true }] : [{ id: 't1', status: 'active', name: 'T1', slug: 't1' }]);
          }
          if (sqlText.includes('admin_memberships') && params?.includes('tp')) return toPgResult(sql, [{id:'mp'}]);
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const mockDbEnterOp = createMockDb({
      select: () => [
        null, // membership: null
        { id: 't1', status: 'active', name: 'T1', slug: 't1' },
      ],
    });
    const authSvcEnterOp = new AuthService(mockDbEnterOp, mockPoolEnterOp, mockSessions, {}, {}, new TokenService(),undefined,undefined,undefined,{getActiveSession:async()=>({id:'sudo1',expiresAt:new Date(Date.now()+60000).toISOString()})});
    await runWithSecurityContext({ accountId: 'acc_op_enter', isPlatformOperator: true }, async () => {
      const enterRes = await authSvcEnterOp.enterTenant('acc_op_enter', 't1', {});
      assert.ok(enterRes.accessToken);
      assert.equal(enterRes.member,null);
      assert.equal(enterRes.platformMaintenance,true);
    });
    assert.equal(enterMemCreated,false);
  }

  {
    // 4. MembersService edge branches
    const mockPluginExtSvc = {
      dispatchLoadEntityExtensions: async () => ({}),
      dispatchSaveEntityExtensions: async () => {},
    };
    const mockPermSvcMembers = {
      getMemberPermissions: async (mId) => ({
        roles: [],
        permissions: mId === 'mem_no_assign'
          ? ['sys:member:update']
          : ['sys:member:list', 'sys:member:add', 'sys:member:create', 'sys:member:update', 'sys:member:edit', 'sys:role:assign'],
        dataScope: 'all',
        isSuperAdmin: false,
        fieldModes: {
          'field:member:name': 'hidden',
          'field:member:username': 'hidden',
          'field:member:status': 'hidden',
          'field:member:identifier': 'hidden',
        },
      }),
      checkPermission: () => true,
      validateGrantablePermissions: () => {},
    };
    let poolMembersHandler = null;
    const mockPoolMembers = {
      connect: async () => ({
        query: async (sql, params) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          if (poolMembersHandler) {
            const res = await poolMembersHandler(sqlText, params);
            if (res !== undefined) return toPgResult(sql, Array.isArray(res) ? res : (res?.rows || []));
          }
          if (sqlText.includes('admin_departments')) {
            return toPgResult(sql, [{ id: 'dept1', path: '/dept1/' }]);
          }
          if (sqlText.includes('SELECT') && sqlText.includes('admin_memberships') && sqlText.includes('FOR UPDATE')) {
            return toPgResult(sql, [{ id: 'm1', account_id: 'acc1', name: 'John', status: 'active' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };

    // getMember with hidden field modes
    let memCallCount = 0;
    const mockDbMemDetail = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_memberships' || tbl?.includes?.('memberships')) {
          memCallCount++;
          if (fields && 'accountDisplayName' in fields) {
            return [{ id: 'm1', accountId: 'acc1', tenantId: 't1', name: 'John', username: 'john', status: 'active' }];
          }
          return [{ id: 'mem_op' }];
        }
        if (tbl === 'admin_roles' || tbl === 'admin_role_assignments') {
          return [{ id: 'r1', code: 'admin', isSuperAdmin: false }];
        }
        if (tbl === 'admin_identities') {
          return [{ type: 'phone', value: '13800000000' }];
        }
        return [
          { id: 'm1', accountId: 'acc1', tenantId: 't1', name: 'John', username: 'john', status: 'active' },
          { id: 'r1', code: 'admin', isSuperAdmin: false },
          { type: 'phone', value: '13800000000' },
        ];
      },
    });
    const memSvc = new MembersService(mockDbMemDetail, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    const detailHidden = await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: false }, () =>
      memSvc.getMember('t1', 'm1', { accountId: 'op1' }),
    );
    assert.equal(detailHidden.name, null);
    assert.equal(detailHidden.username, null);
    assert.equal(detailHidden.status, null);
    assert.equal(detailHidden.identifier, null);
    assert.deepEqual(detailHidden.identities, []);

    // createMember short password or lacking letters/digits
    const mockDbNewMem = createMockDb({
      select: () => [],
    });
    const memSvcNew = new MembersService(mockDbNewMem, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => memSvcNew.createMember(
          't1',
          { identifier: '13900000001', password: 'short' },
          { accountId: 'op1' },
        ),
        /新账号必须设置初始密码且不可少于 8 位/,
      );
      await assert.rejects(
        () => memSvcNew.createMember(
          't1',
          { identifier: '13900000001', password: 'passwordonly' },
          { accountId: 'op1' },
        ),
        /新账号密码必须包含英文字母与数字组合/,
      );
    });

    // createMember with existing active member
    const mockDbActiveMem = createMockDb({
      select: () => [
        { accountId: 'acc_exist', displayName: 'Existing' }, // existingIdent
      ],
    });
    const memSvcActive = new MembersService(mockDbActiveMem, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      poolMembersHandler = (sql) => {
        if (sql.includes('admin_memberships')) {
          return [{ id: 'm_active', status: 'active', tenant_id: 't1', account_id: 'acc_exist' }];
        }
      };
      await assert.rejects(
        () => memSvcActive.createMember(
          't1',
          { identifier: '13900000002' },
          { accountId: 'op1' },
        ),
        /该账号已是当前租户正式成员/,
      );
    });

    // createMember restoring inactive member with superadmin role when operator is not superadmin
    const mockDbRestoreSuper = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_memberships') {
          return [{ id: 'mem_op_normal' }];
        }
        if (tbl === 'admin_identities') {
          return [{ accountId: 'acc_exist2', displayName: 'Existing 2' }];
        }
        return [{ id: 'mem_op_normal' }];
      },
    });
    const memSvcRestoreSuper = new MembersService(mockDbRestoreSuper, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op_normal', tenantId: 't1', isPlatformOperator: false }, async () => {
      poolMembersHandler = (sql) => {
        if (sql.includes('admin_memberships')) {
          return [{ id: 'm_inact', status: 'disabled', tenant_id: 't1', account_id: 'acc_exist2' }];
        }
        if (sql.includes('admin_role_assignments')) {
          return [{ role_id: 'r_super' }];
        }
        if (sql.includes('admin_roles')) {
          return [{ id: 'r_super', is_super_admin: true, isSuperAdmin: true }];
        }
      };
      await assert.rejects(
        () => memSvcRestoreSuper.createMember(
          't1',
          { identifier: '13900000003' },
          { accountId: 'op_normal', membershipId: 'mem_op_normal' },
        ),
        /不可恢复持有超级管理员角色的成员/,
      );
    });

    // createMember restoring inactive member directly
    let updateMemCalled = false;
    const mockDbRestoreOk = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_identities') {
          return [{ accountId: 'acc_exist3', displayName: 'Existing 3' }];
        }
        if (tbl === 'admin_roles') {
          return [{ id: 'r_norm', isSuperAdmin: false }];
        }
        return [];
      },
    });
    const memSvcRestoreOk = new MembersService(mockDbRestoreOk, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      poolMembersHandler = (sql) => {
        const lower = sql.toLowerCase().trim();
        if (lower.includes('admin_memberships')) {
          if (lower.startsWith('update')) {
            updateMemCalled = true;
            return [{ id: 'm_inact3', status: 'active', name: 'Restored Name' }];
          }
          return [{ id: 'm_inact3', status: 'disabled', tenant_id: 't1', name: 'Old Name' }];
        }
        if (lower.includes('admin_role_assignments')) {
          return [{ role_id: 'r_norm' }];
        }
        if (lower.includes('admin_roles')) {
          return [{ id: 'r_norm', is_super_admin: false, isSuperAdmin: false }];
        }
        if (lower.includes('admin_role_permissions')) {
          return [{ permission: 'biz:view' }];
        }
      };
      const restRes = await memSvcRestoreOk.createMember(
        't1',
        { identifier: '13900000004', name: 'Restored Name', roleIds: ['r_norm'], extensions: { org_affiliations: { primaryDeptId: 'dept1', affiliations: [{ deptId: 'dept1' }] } } },
        { accountId: 'op_super' },
      );
      assert.ok(restRes);
      assert.ok(updateMemCalled);
    });

    // updateMember roleIds permission checks
    const mockDbUpdateRole = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_memberships') {
          return [{ id: 'mem_no_assign' }];
        }
        return [{ id: 'm1', accountId: 'acc1', tenantId: 't1' }];
      },
    });
    const memSvcUpdateRole = new MembersService(mockDbUpdateRole, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op_no_assign', tenantId: 't1', isPlatformOperator: false }, async () => {
      poolMembersHandler = (sql) => {
        if (sql.includes('SELECT') && sql.includes('admin_memberships') && sql.includes('FOR UPDATE')) {
          return [{ id: 'm1', account_id: 'acc1', name: 'John', status: 'active' }];
        }
      };
      // lacking sys:role:assign
      await assert.rejects(
        () => memSvcUpdateRole.updateMember(
          't1',
          'm1',
          { roleIds: ['r1'] },
          { accountId: 'op_no_assign', membershipId: 'mem_no_assign' },
        ),
        /缺少分配角色的必要权限: \[sys:role:assign\]/,
      );
    });

    // assigning superadmin role when operator is not superadmin
    const mockDbAssignSuper = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_roles') {
          return [{ id: 'r_super', isSuperAdmin: true }];
        }
        if (tbl === 'admin_memberships') {
          return [{ id: 'mem_not_super' }];
        }
        return [{ id: 'm1', accountId: 'acc1', tenantId: 't1' }];
      },
    });
    const memSvcAssignSuper = new MembersService(mockDbAssignSuper, mockPoolMembers, mockPermSvcMembers, mockPluginExtSvc);
    await runWithSecurityContext({ accountId: 'op_not_super', tenantId: 't1', isPlatformOperator: false }, async () => {
      poolMembersHandler = (sql) => {
        if (sql.includes('SELECT') && sql.includes('admin_memberships') && sql.includes('FOR UPDATE')) {
          return [{ id: 'm1', account_id: 'acc1', name: 'John', status: 'active' }];
        }
        if (sql.includes('admin_roles')) {
          return [{ id: 'r_super', is_super_admin: true, isSuperAdmin: true }];
        }
      };
      await assert.rejects(
        () => memSvcAssignSuper.updateMember(
          't1',
          'm1',
          { roleIds: ['r_super'] },
          { accountId: 'op_not_super', membershipId: 'mem_not_super' },
        ),
        /超级管理员角色仅限超管分配/,
      );
    });

    // ==========================================
    // SessionService Deep Edge Tests
    // ==========================================

    // 1. SessionService idleTimeoutMin from compliance > 0 (L140)
    const mockComplianceWithIdle = {
      getConfig: () => ({ session: { idleTimeoutMin: 15 } }),
    };
    const mockPoolSession = {
      query: async () => ({ rows: [] }),
    };
    const sessionSvcIdle = new SessionService(mockPoolSession, undefined, mockComplianceWithIdle);
    const sessionFound = await sessionSvcIdle.findById('s1', 'a1');
    assert.equal(sessionFound, null);

    // 2. SessionService tenant securityPolicy throws error -> idleTimeoutMinutes = 30 (L152)
    const mockPoolSessionThrow = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('SELECT settings FROM admin_tenants')) {
          throw new Error('TENANT_POLICY_ERR');
        }
        return { rows: [{ id: 's1', account_id: 'a1', current_tenant_id: 't1', expires_at: new Date(Date.now() + 60000).toISOString(), last_active_at: new Date().toISOString() }] };
      },
    };
    const sessionSvcThrow = new SessionService(mockPoolSessionThrow);
    const sessionPolicyThrow = await sessionSvcThrow.findById('s1', 'a1');
    assert.ok(sessionPolicyThrow);

    // 3. SessionService revokeById with eventBus (L225, L226)
    let kickEvent = null;
    const mockEventBus = {
      publish: async (ev) => { kickEvent = ev; },
    };
    const sessionSvcBus = new SessionService(mockPoolSession, mockEventBus);
    await sessionSvcBus.revokeById('s1', 'a1', 'test_revoke');
    assert.equal(kickEvent.targetSessionId, 's1');

    // ==========================================
    // PermissionService Deep Edge Tests
    // ==========================================

    // 1. SPI resolver returning array (L118)
    const mockSpiResolver = {
      getOrgRoleResolver: () => ({
        resolveAdditionalRoleIds: async () => ['role_extra_1', 'role_extra_2'],
      }),
    };
    const dbPermSpi = createMockDb({
      select: () => [
        { id: 'role_extra_1', code: 'extra', name: 'Extra', isSuperAdmin: false, status: 'active', roleId: 'role_base', permission: 'base:perm' },
      ],
    });
    const permSvcSpi = new PermissionService(dbPermSpi, undefined, mockSpiResolver);
    const permsWithSpi = await permSvcSpi.getMemberPermissions('m1', 't1');
    assert.ok(permsWithSpi.roles.some((r) => r.id === 'role_extra_1'));

    // 2. validateRolesGrantable with client returning { rows: undefined } (L342)
    const mockClientNoRows = {
      query: async () => ({}),
    };
    await permSvcSpi.validateRolesGrantable(['role1'], 't1', false, ['sys:role:assign'], mockClientNoRows);

    // 3. getMyPermissions with unregistered field permission having null fieldMode (fallback to 'editable') (L411)
    const dbFieldPerm = createMockDb({
      select: () => [
        { id: 'm1', status: 'active', code: 'admin', isSuperAdmin: false, permission: 'field:custom:secret' },
      ],
    });
    const permSvcField = new PermissionService(dbFieldPerm);
    const myFieldPerms = await permSvcField.getMyPermissions('m1', 't1', false, { 'field:other': 'hidden' });
    const customField = myFieldPerms.find((p) => p.code === 'field:custom:secret');
    assert.equal(customField?.fieldMode, 'editable');

    // ==========================================
    // AuthService Deep Edge Tests
    // ==========================================

    // 1. verifyLoginMfa: decryptSecret failure (L256-257)
    const cvTotpFail = computeCredentialVersion('$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC');
    const mfaTokTotpFail = mockToken.signMfaToken('a_totp', cvTotpFail);
    const dbTotpFail = createMockDb({
      select: () => [{
        id: 'a_totp',
        status: 'active',
        passwordHash: '$2a$12$O6b0Z2GFtxK0EWM6ymZXvuQEWjm5fZvKNaEgVsX93J9CbqvGhlcUC',
        mfaEnabled: true,
        mfaSecret: 'invalid_encrypted_secret',
      }],
    });
    const authSvcTotpFail = new AuthService(
      dbTotpFail,
      mockPool,
      mockSessions,
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await assert.rejects(
      () => authSvcTotpFail.verifyLoginMfa(mfaTokTotpFail, '123456'),
      /MFA 密钥解密失败/,
    );

    // 2. me(ctx): accounts query returns empty (404 USER_NOT_FOUND) (L564)
    const dbMeEmpty = createMockDb({ select: () => [] });
    const authSvcMeEmpty = new AuthService(
      dbMeEmpty,
      mockPool,
      mockSessions,
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await runWithSecurityContext({ accountId: 'a_me_empty', tenantId: 't1' }, async () => {
      await assert.rejects(
        () => authSvcMeEmpty.me({ accountId: 'a_me_empty', tenantId: 't1' }),
        /账号不存在/,
      );
    });

    // 3. me(ctx): !m and current.isPlatformOperator is true -> calls getMyPermissions and sets fieldModes (L616-626)
    const dbMeOperator = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_accounts' || String(fields?.displayName).includes('displayName')) {
          return [{ id: 'a_op_me', isPlatformOperator: true, displayName: 'Op Me', status: 'active' }];
        }
        if (tbl === 'admin_tenants') {
          return [{ id: 't1', name: 'Tenant 1', slug: 't1' }];
        }
        return [];
      },
    });
    const mockPermSvcFieldModes = {
      getMyPermissions: async () => [
        { code: 'field:user:mobile', type: 'field' },
        { code: 'sys:user:list', type: 'menu' },
      ],
    };
    const authSvcMeOp = new AuthService(
      dbMeOperator,
      mockPool,
      mockSessions,
      mockRateLimiter,
      mockPermSvcFieldModes,
      mockToken,
    );
    await runWithSecurityContext({ accountId: 'a_op_me', tenantId: 't1', isPlatformOperator: true, tokenType: 'access' }, async () => {
      const meRes = await authSvcMeOp.me({ accountId: 'a_op_me', tenantId: 't1', tokenType: 'access' });
      assert.equal(meRes.fieldModes['field:user:mobile'], 'editable');
    });

    // 4. refresh: rawToken === undefined (L510)
    const authSvcRefresh = new AuthService(
      createMockDb({ select: () => [] }),
      mockPool,
      { rotate: async () => null },
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await assert.rejects(
      () => authSvcRefresh.refresh(undefined, {}),
      /登录已过期，请重新登录/,
    );

    // 5. changePassword: current.tokenType === 'access' with revoked/expired session (L719-725)
    let clientHandlerChgPw = (sql) => {
      if (typeof sql === 'string' && sql.includes('admin_accounts')) {
        return { rows: [{ id: 'op_chg', status: 'active', is_platform_operator: true, password_hash: 'hash1', password_reset_required: false }] };
      }
      return { rows: [] };
    };
    const mockPoolChgPwRevoked = {
      query: async (sql) => ({ rows: [] }),
      connect: async () => ({
        query: async (sql, params) => {
          const res = clientHandlerChgPw(typeof sql === 'string' ? sql : (sql.text || ''));
          return toPgResult(sql, res.rows || []);
        },
        release: () => {},
      }),
    };
    const mockSessionsRevoked = {
      findById: async () => ({ id: 'sess_revoked', revokedAt: '2026-01-01', expiresAt: '2026-01-01' }),
    };
    const authSvcChgPwRevoked = new AuthService(
      createMockDb({ select: () => [] }),
      mockPoolChgPwRevoked,
      mockSessionsRevoked,
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await runWithSecurityContext(
      { accountId: 'op_chg', tokenType: 'access', sessionId: 'sess_revoked', isPlatformOperator: true },
      async () => {
        await assert.rejects(
          () => authSvcChgPwRevoked.changePassword('target_acc', 'Password123'),
          /操作人租户会话已失效或被吊销/,
        );
      },
    );

    // 6. createTenantWithAdmin: duplicate username conflict on savepoint rollback (L1084-1098)
    let savepointRolledBack = false;
    let identSelectCount = 0;
    let clientHandlerSavepoint = (sql) => {
      const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
      const lower = sqlText.toLowerCase();
      if (lower.includes('rollback to savepoint')) {
        savepointRolledBack = true;
        return { rows: [] };
      }
      if (lower.includes('admin_accounts')) {
        return { rows: [{ id: 'acc_owner', status: 'active', is_platform_operator: true, password_reset_required: false }] };
      }
      if (lower.includes('admin_identities') && lower.includes('select')) {
        identSelectCount++;
        if (identSelectCount === 1) {
          return { rows: [] };
        }
        return { rows: [{ id: 'ident_occupied', account_id: 'acc_owner', type: 'username', value: 'saved_user' }] };
      }
      if (lower.includes('admin_identities') && lower.includes('insert')) {
        const err = new Error('duplicate key');
        err.code = '23505';
        throw err;
      }
      if (lower.includes('admin_tenants')) {
        return { rows: [{ id: 't_new_saved', slug: 'saved_slug', name: 'Saved Tenant' }] };
      }
      if (lower.includes('admin_memberships')) {
        return { rows: [{ id: 'm_saved_owner' }] };
      }
      if (lower.includes('admin_roles')) {
        return { rows: [{ id: 'role_admin_sys', code: 'admin', is_system: true, is_super_admin: true, status: 'active' }] };
      }
      if (lower.includes('admin_role_permissions')) {
        return { rows: [{ id: 'rp_wildcard', permission: '*' }] };
      }
      return { rows: [] };
    };
    const mockPoolSavepoint = {
      query: async (sql) => ({ rows: [] }),
      connect: async () => ({
        query: async (sql, params) => {
          const res = clientHandlerSavepoint(sql);
          return toPgResult(sql, res.rows || []);
        },
        release: () => {},
      }),
    };
    const dbSavepoint = createMockDb({
      select: () => [{ id: 'acc_owner', isPlatformOperator: true, status: 'active', passwordResetRequired: false }],
    });
    const authSvcSavepoint = new AuthService(
      dbSavepoint,
      mockPoolSavepoint,
      mockSessions,
      mockRateLimiter,
      mockPermService,
      mockToken,
      undefined,
      mockCompliance,
      mockMenuLayout,
    );
    await runWithSecurityContext({ accountId: 'acc_owner', isPlatformOperator: true }, async () => {
      const resSavepoint = await authSvcSavepoint.createTenantWithAdmin({
        name: 'Saved Tenant',
        slug: 'saved_slug',
        ownerAccountId: 'acc_owner',
        ownerUsername: 'saved_user',
      });
      assert.ok(resSavepoint);
      assert.equal(savepointRolledBack, true);
    });

    // non-23505 error rethrown (L1098)
    const mockPoolSavepointNon23505 = {
      query: async (sql) => ({ rows: [] }),
      connect: async () => ({
        query: async (sql, params) => {
          const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
          const lower = sqlText.toLowerCase();
          if (lower.includes('admin_accounts')) {
            return toPgResult(sql, [{ id: 'acc_owner', status: 'active', is_platform_operator: true, password_reset_required: false }]);
          }
          if (lower.includes('admin_identities') && lower.includes('select')) {
            return toPgResult(sql, []);
          }
          if (lower.includes('admin_identities') && lower.includes('insert')) {
            const err = new Error('DATABASE_CONNECTION_LOST');
            err.code = '08006';
            throw err;
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const authSvcNon23505 = new AuthService(
      dbSavepoint,
      mockPoolSavepointNon23505,
      mockSessions,
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await runWithSecurityContext({ accountId: 'acc_owner', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => authSvcNon23505.createTenantWithAdmin({
          name: 'Saved Tenant',
          slug: 'saved_slug',
          ownerAccountId: 'acc_owner',
          ownerUsername: 'saved_user',
        }),
        /DATABASE_CONNECTION_LOST/,
      );
    });

    // 7. initializeTenantAdminRole: without memberId and with existing wildcard (L1189, L1224, L1229, L1235)
    mockClientHandler = async (sqlText) => {
      if (sqlText.includes('admin_roles')) {
        return { rows: [{ id: 'role_admin_sys', code: 'admin', is_system: true, is_super_admin: true, status: 'active' }] };
      }
      if (sqlText.includes('admin_role_permissions')) {
        return { rows: [{ id: 'rp_wildcard', permission: '*' }] };
      }
      return { rows: [] };
    };
    const authSvcInitAdmin = new AuthService(
      createMockDb({ select: () => [] }),
      mockPool,
      mockSessions,
      mockRateLimiter,
      mockPermService,
      mockToken,
    );
    await runWithSecurityContext({ isPlatformOperator: true }, async () => {
      const initAdminRes = await authSvcInitAdmin.initializeTenantAdminRole('t1', null, mockClient);
      assert.equal(initAdminRes, 'role_admin_sys');
    });

    // ==========================================
    // MembersService Deep Edge Tests
    // ==========================================

    // 1. listMembers with params.roleId (L233)
    const dbMemRoleId = createMockDb({
      select: (fields, tbl) => {
        if (fields && 'roleId' in fields) {
          return [{ memberId: 'm1', roleId: 'r_target', code: 'dev', name: 'Dev', isSuperAdmin: false }];
        }
        if (tbl === 'admin_memberships' || (fields && 'accountDisplayName' in fields)) {
          return [{ id: 'm1', accountId: 'acc1', tenantId: 't1', name: 'John', status: 'active' }];
        }
        return [{ id: 'm1', accountId: 'acc1', tenantId: 't1' }];
      },
    });
    const memSvcRoleId = new MembersService(dbMemRoleId, mockPoolMembers, mockPermSvcMembers);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      const listRes = await memSvcRoleId.listMembers('t1', { roleId: 'r_target' }, { accountId: 'op1' });
      assert.equal(listRes.total, 1);
    });

    // 2. createMember with non-superadmin operator assigning roles (L389-400)
    const dbMemCreateOp = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_role_permissions') {
          return [{ permission: 'sys:member:view' }];
        }
        if (tbl === 'admin_roles') {
          return [{ id: 'r_grantable', isSuperAdmin: false }];
        }
        if (tbl === 'admin_memberships' || (fields && 'id' in fields)) {
          return [{ id: 'mem_op_caller' }];
        }
        return [];
      },
      insert: (t, v) => [{ id: 'mem_new_1', ...v }],
    });
    const mockPermSvcValidate = {
      getMemberPermissions: async () => ({
        roles: ['r_op'],
        permissions: ['sys:member:create', 'sys:role:assign', 'sys:member:view'],
        dataScope: 'all',
        fieldModes: {},
      }),
      validateGrantablePermissions: () => {},
      checkPermission: () => true,
    };
    const memSvcCreateOp = new MembersService(dbMemCreateOp, mockPoolMembers, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op_non_super', tenantId: 't1', isPlatformOperator: false }, async () => {
      poolMembersHandler = (sql) => {
        const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
        if (lower.includes('admin_accounts') && lower.includes('insert')) {
          return [{ id: 'acc_new_1', displayName: 'New Member' }];
        }
        if (lower.includes('admin_identities') && lower.includes('insert')) {
          return [{ id: 'ident_new_1' }];
        }
        if (lower.includes('admin_memberships') && lower.includes('insert')) {
          return [{ id: 'mem_new_1', name: 'New Member', status: 'active' }];
        }
        if (lower.includes('admin_memberships') && lower.includes('select')) {
          return [{ id: 'mem_op_caller' }];
        }
        return [];
      };
      const newMem = await memSvcCreateOp.createMember(
        't1',
        { identifier: '13900000000', name: 'New Member', roleIds: ['r_grantable'], password: 'Password123' },
        { accountId: 'op_non_super', membershipId: 'mem_op_caller' },
      );
      assert.ok(newMem);
    });

    // 3. updateMember with non-superadmin operator and extensions (L919-955)
    let dispatchedExtensions = null;
    const mockPluginExtSvcDispatch = {
      dispatchSaveEntityExtensions: async (entityType, tId, mId, ext) => {
        dispatchedExtensions = ext;
      },
      dispatchGetEntityExtensions: async () => ({}),
    };
    const dbMemUpdOp = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_role_permissions') {
          return [{ permission: 'sys:member:view' }];
        }
        if (tbl === 'admin_roles') {
          return [{ id: 'r_grantable_2', isSuperAdmin: false }];
        }
        if (tbl === 'admin_memberships') {
          return [{ id: 'mem_op_caller' }];
        }
        return [{ id: 'm1', accountId: 'acc1', tenantId: 't1' }];
      },
      update: () => [{ id: 'm1' }],
    });
    const memSvcUpdOp = new MembersService(dbMemUpdOp, mockPoolMembers, mockPermSvcValidate, mockPluginExtSvcDispatch);
    await runWithSecurityContext({ accountId: 'op_non_super', tenantId: 't1', isPlatformOperator: false }, async () => {
      poolMembersHandler = (sql) => {
        const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
        if (lower.includes('admin_memberships') && lower.includes('for update')) {
          return [{ id: 'm1', account_id: 'acc1', name: 'John', status: 'active' }];
        }
        if (lower.includes('admin_roles')) {
          return [{ id: 'r_grantable_2', is_super_admin: false, isSuperAdmin: false }];
        }
        if (lower.includes('admin_departments')) {
          return [{ id: 'd1', path: '/d1/' }, { id: 'd2', path: '/d1/d2/' }];
        }
        return [];
      };
      const updRes = await memSvcUpdOp.updateMember(
        't1',
        'm1',
        {
          roleIds: ['r_grantable_2'],
          extensions: {
            org_affiliations: {
              primaryDeptId: 'd1',
              affiliations: [{ deptId: 'd2' }, { deptId: 'd1' }],
            },
          },
        },
        { accountId: 'op_non_super', membershipId: 'mem_op_caller' },
      );
      assert.ok(updRes);
      assert.ok(dispatchedExtensions);
    });

    // 4. acceptInvitation: rowCount === 0 (400) (L758-759) & rollback error (L786-787)
    const mockPoolAccept = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('update admin_invitations')) {
            return { rowCount: 0 };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const dbMemAccept = createMockDb({
      select: () => [{
        id: 'inv1',
        tenantId: 't1',
        accountId: 'a1',
        status: 'pending',
        membershipId: 'mem1',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }],
    });
    const memSvcAccept = new MembersService(dbMemAccept, mockPoolAccept, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAccept.acceptInvitation('t1', 'inv1'),
        /邀请已失效、已处理或已被撤销/,
      );
    });

    const mockPoolAcceptThrow = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('update admin_invitations')) {
            throw new Error('ACCEPT_TX_FAIL');
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcAcceptThrow = new MembersService(dbMemAccept, mockPoolAcceptThrow, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptThrow.acceptInvitation('t1', 'inv1'),
        /ACCEPT_TX_FAIL/,
      );
    });

    // 5. cancelInvitation: cancelRes.length === 0 (400) (L817-818)
    const dbMemCancelEmpty = createMockDb({
      select: () => [{ id: 'inv1', tenantId: 't1', status: 'pending' }],
      update: () => [],
    });
    const memSvcCancelEmpty = new MembersService(dbMemCancelEmpty, mockPoolMembers, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => memSvcCancelEmpty.cancelInvitation('t1', 'inv1', { accountId: 'op1' }),
        /仅可撤回处于待确认状态且未失效的邀请/,
      );
    });

    // 6. updateMemberStatus: not found (404)
    const dbMemStatus404 = createMockDb({
      select: () => [],
      update: () => [],
    });
    const memSvcStatus404 = new MembersService(dbMemStatus404, mockPoolMembers, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => memSvcStatus404.updateMemberStatus('t1', 'm_missing', 'disabled', { accountId: 'op1' }),
        /成员不存在/,
      );
    });

    // 7. updateMemberStatus: success returning updated member (L1013)
    const dbMemStatusOk = createMockDb({
      select: () => [{ id: 'm1', isSuperAdmin: false }],
      update: () => [{ id: 'm1', status: 'disabled' }],
    });
    const memSvcStatusOk = new MembersService(dbMemStatusOk, mockPoolMembers, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: true }, async () => {
      const res = await memSvcStatusOk.updateMemberStatus('t1', 'm1', 'disabled', { accountId: 'op1' });
      assert.equal(res.status, 'disabled');
    });

    // 8. createMember: re-associate existing member when operator is not super admin (L552, 556, 557)
    let validateGrantableCalled = false;
    const mockPermSvcNonSuper = {
      ...mockPermSvcValidate,
      validateGrantablePermissions: () => { validateGrantableCalled = true; },
      validateAssignableRoleIds: () => {},
    };
    const dbMemRestoreNonSuper = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_identities') {
          return [{ id: 'ident_exist_1', accountId: 'acc_exist_1', type: 'phone', value: '13800000001' }];
        }
        if (tbl === 'admin_memberships') {
          return [{ id: 'm_exist_1', accountId: 'acc_exist_1', tenantId: 't1', status: 'disabled' }];
        }
        if (tbl === 'admin_role_assignments') {
          return [{ roleId: 'r1' }];
        }
        if (tbl === 'admin_roles') {
          return [{ id: 'r1', isSuperAdmin: false }];
        }
        if (tbl === 'admin_role_permissions') {
          return [{ permission: 'sys:user:view' }];
        }
        return [{ id: 'm_exist_1', status: 'disabled' }];
      },
      update: () => [{ id: 'm_exist_1', status: 'active' }],
    });
    const mockPoolRestoreNonSuper = {
      connect: async () => ({
        query: async (sql, params) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('admin_identities')) {
            return { rows: [{ id: 'ident_exist_1', account_id: 'acc_exist_1', type: 'phone', value: '13800000001', is_primary: true }] };
          }
          if (lower.includes('admin_memberships') && lower.includes('select')) {
            return { rows: [{ id: 'm_exist_1', account_id: 'acc_exist_1', tenant_id: 't1', status: 'disabled', name: 'User 1' }] };
          }
          if (lower.includes('admin_role_assignments') && lower.includes('select')) {
            return { rows: [{ role_id: 'r1' }] };
          }
          if (lower.includes('admin_roles') && lower.includes('select')) {
            return { rows: [{ id: 'r1', is_super_admin: false }] };
          }
          if (lower.includes('admin_role_permissions') && lower.includes('select')) {
            return { rows: [{ permission: 'sys:user:view' }] };
          }
          if (lower.includes('admin_memberships') && lower.includes('update')) {
            return { rows: [{ id: 'm_exist_1', account_id: 'acc_exist_1', tenant_id: 't1', status: 'active', name: 'User 1' }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcRestoreNonSuper = new MembersService(dbMemRestoreNonSuper, mockPoolRestoreNonSuper, mockPermSvcNonSuper);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't1', isPlatformOperator: false, permissions: ['sys:user:view'] }, async () => {
      const res = await memSvcRestoreNonSuper.createMember('t1', { identifier: '13800000001', name: 'User 1', roleIds: ['r1'] }, { accountId: 'op1' });
      assert.ok(res);
      assert.ok(validateGrantableCalled);
    });

    // 9. authService.verifyMfa: the stored secret cannot be verified
    const mockRateLimiterMfa = { recordFailureAsync: async () => {} };
    const mockAuditSinkMfa = { logLogin: async () => {} };
    const badMfaSecret = encryptSecret('NOT_A_VALID_BASE32_SECRET!!!');
    const mockPoolMfaBad = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('admin_accounts')) {
            return {
              rows: [{
                id: 'acc_mfa_bad',
                status: 'active',
                password_hash: 'hash1',
                mfa_enabled: true,
                mfa_secret: badMfaSecret,
              }],
            };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const mockDbMfaBad = createMockDb({
      select: () => [{
        id: 'acc_mfa_bad',
        status: 'active',
        passwordHash: 'hash1',
        mfaEnabled: true,
        mfaSecret: badMfaSecret,
      }],
    });
    const tokenSvcBad = new TokenService();
    const authSvcMfaBad = new AuthService(
      mockDbMfaBad,
      mockPoolMfaBad,
      mockSessions,
      mockRateLimiterMfa,
      mockPermSvcValidate,
      tokenSvcBad,
      mockAuditSinkMfa,
    );
    const mfaTokenBad = tokenSvcBad.signMfaToken('acc_mfa_bad', computeCredentialVersion('hash1'));
    await assert.rejects(
      () => authSvcMfaBad.verifyLoginMfa(mfaTokenBad, '123456', { ip: '127.0.0.1' }),
      /动态验证码错误或已失效/,
    );

    // 10. enterTenant with callerSession revoked (L400) and acc.display_name null (L425)
    const mockPoolEnterRevoked = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('admin_accounts')) {
            return { rows: [{ id: 'op1', status: 'active', is_platform_operator: true, display_name: null }] };
          }
          if (lower.includes('admin_tenants')) {
            return { rows: [{ id: 't1', status: 'active' }] };
          }
          if (lower.includes('admin_sessions')) {
            return { rows: [{ id: 'sess_revoked', revoked_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString() }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const mockSessionsRevokedEnter = {
      findById: async () => ({ id: 'sess_revoked', revokedAt: new Date().toISOString() }),
    };
    const authSvcEnterRevoked = new AuthService(createMockDb(), mockPoolEnterRevoked, mockSessionsRevokedEnter, null, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', sessionId: 'sess_revoked', tokenType: 'access' }, async () => {
      await assert.rejects(
        () => authSvcEnterRevoked.enterTenant('op1', 't1', 'sess_revoked'),
        /当前租户会话已失效或被吊销/,
      );
    });

    // 11. getCurrentUser with isPlatformOperator = true, m = null, t = null (L616, L628)
    const mockDbCurrentUserOp = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_accounts') return [{ id: 'op1', displayName: 'Op User', isPlatformOperator: true, passwordResetRequired: false }];
        if (tbl === 'admin_identities') return [{ id: 'i1', type: 'username', value: 'op_user', isPrimary: true }];
        return [];
      },
    });
    const mockPoolCurUser = {
      connect: async () => ({
        query: async () => ({ rows: [] }),
        release: () => {},
      }),
      query: async () => ({ rows: [] }),
    };
    const mockPermSvcOp = {
      ...mockPermSvcValidate,
      getMyPermissions: async () => [{ code: 'field:salary', type: 'field' }, { code: 'btn:view', type: 'button' }],
    };
    const authSvcCurUser = new AuthService(mockDbCurrentUserOp, mockPoolCurUser, mockSessions, null, mockPermSvcOp);
    await runWithSecurityContext({ accountId: 'op1', tenantId: 't_not_found', tokenType: 'access', isPlatformOperator: true }, async () => {
      const cur = await authSvcCurUser.me({ accountId: 'op1', tenantId: 't_not_found', tokenType: 'access' });
      assert.equal(cur.account.id, 'op1');
      assert.equal(cur.tenant, undefined);
      assert.equal(cur.fieldModes['field:salary'], 'editable');
    });

    // 12. changePassword with opSession revoked (L719-722)
    const mockPoolChangePwRevoked = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('admin_accounts')) {
            return { rows: [{ id: 'op1', status: 'active', is_platform_operator: true, password_hash: 'h1' }, { id: 'user1', status: 'active', password_hash: 'h2' }] };
          }
          if (lower.includes('admin_sessions')) {
            return { rows: [{ id: 'sess_op_revoked', revoked_at: new Date().toISOString() }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const mockSessionsChangePwRevoked = {
      findById: async () => ({ id: 'sess_op_revoked', revokedAt: new Date().toISOString() }),
    };
    const authSvcChangePwRevoked = new AuthService(createMockDb(), mockPoolChangePwRevoked, mockSessionsChangePwRevoked, null, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', tokenType: 'access', sessionId: 'sess_op_revoked', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => authSvcChangePwRevoked.changePassword('user1', 'NewPassword123'),
        /操作人租户会话已失效或被吊销/,
      );
    });

    // 13. createTenantWithAdmin with existingUserIdent matching ownerAccountId (L1066)
    const mockDbCreateTenantSameOwner = createMockDb({
      select: (fields, tbl) => {
        return [
          { id: 'op1', isPlatformOperator: true, status: 'active', passwordResetRequired: false },
          { id: 'acc_owner_1', status: 'active' },
        ];
      },
    });
    const mockPoolCreateTenantSameOwner = {
      connect: async () => ({
        query: async (sql) => {
          const lower = (typeof sql === 'string' ? sql : (sql?.text || '')).toLowerCase();
          if (lower.includes('admin_identities')) {
            return toPgResult(sql, [{ id: 'i1', type: 'username', value: 'admin_user', account_id: 'acc_owner_1' }]);
          }
          if (lower.includes('admin_tenants')) {
            return toPgResult(sql, [{ id: 't_new_1', name: 'New Tenant' }]);
          }
          if (lower.includes('admin_roles')) {
            return toPgResult(sql, [{ id: 'r_admin_1', is_system: true, is_super_admin: true, status: 'active' }]);
          }
          if (lower.includes('admin_role_permissions')) {
            return toPgResult(sql, [{ role_id: 'r_admin_1', permission: '*' }]);
          }
          if (lower.includes('admin_memberships')) {
            return toPgResult(sql, [{ id: 'm_owner_1', account_id: 'acc_owner_1', tenant_id: 't_new_1', status: 'active' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const authSvcCreateTenantSame = new AuthService(mockDbCreateTenantSameOwner, mockPoolCreateTenantSameOwner, mockSessions, null, mockPermSvcValidate);
    await runWithSecurityContext({ accountId: 'op1', isPlatformOperator: true }, async () => {
      const createdTenantRes = await authSvcCreateTenantSame.createTenantWithAdmin({
        name: 'New Tenant Same Owner',
        ownerAccountId: 'acc_owner_1',
        ownerUsername: 'admin_user',
      });
      assert.ok(createdTenantRes);
    });

    // 14. initializeTenantAdminRole with null memberId (L1189-1230)
    const mockInitClient = {
      query: async (sql) => {
        const text = typeof sql === 'string' ? sql : (sql?.text || '');
        const lower = text.toLowerCase();
        // Return existing system admin role so it updates without throwing
        if (lower.includes('admin_roles') && lower.includes('select')) {
          return toPgResult(sql, [{
            id: 'r_existing_sys_admin',
            tenant_id: 't_null_member',
            code: 'admin',
            is_super_admin: false,
            is_system: true,
            status: 'disabled',
          }]);
        }
        if (lower.includes('admin_roles') && lower.includes('update')) {
          return toPgResult(sql, [{ id: 'r_existing_sys_admin' }]);
        }
        if (lower.includes('admin_role_permissions') && lower.includes('select')) {
          return toPgResult(sql, []);
        }
        if (lower.includes('admin_role_permissions') && lower.includes('insert')) {
          return toPgResult(sql, [{ id: 'rp1' }]);
        }
        return toPgResult(sql, []);
      },
    };
    await runWithSecurityContext({ accountId: 'op1', isPlatformOperator: true }, async () => {
      await authSvcCreateTenantSame.initializeTenantAdminRole('t_null_member', undefined, mockInitClient);
    });

    // 15. permissionService.getMemberPermissions with SPI resolver returning extra roles (L117-118)
    const mockSpiResolverExtra = {
      resolveAdditionalRoleIds: async () => ['extra_role_1'],
    };
    const mockSpiRegistryExtra = {
      getOrgRoleResolver: () => mockSpiResolverExtra,
    };
    const dbPermSpiExtra = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_memberships') return [{ id: 'm1', status: 'active' }];
        if (tbl === 'admin_role_assignments') return [{ roleId: 'base_role' }];
        if (tbl === 'admin_roles') return [{ id: 'base_role', isSuperAdmin: false, status: 'active', code: 'base_role' }, { id: 'extra_role_1', isSuperAdmin: false, status: 'active', code: 'extra_role_1' }];
        if (tbl === 'admin_role_permissions') return [{ roleId: 'extra_role_1', permission: 'extra:perm:view' }];
        return [];
      },
    });
    const permSvcSpiExtra = new PermissionService(dbPermSpiExtra, mockSpiRegistryExtra, new PermissionRegistry());
    const permsWithSpiExtra = await permSvcSpiExtra.getMemberPermissions('m1', 't1');
    assert.ok(permsWithSpiExtra.roles.some((r) => r.id === 'extra_role_1'));
    assert.ok(permsWithSpiExtra.permissions.includes('extra:perm:view'));

    // 16. sessionService.resolve with compliance idle > 0 (L138-140) and catch query error (L152)
    const mockComplianceIdle15 = {
      getConfig: () => ({
        session: { idleTimeoutMin: 15 },
      }),
    };
    const mockPoolSessIdle = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('fn_admin2_find_session_by_refresh_token')) {
          return {
            rows: [{
              id: 's_idle',
              account_id: 'a1',
              current_tenant_id: 't1',
              expires_at: new Date(Date.now() + 3600000).toISOString(),
              last_active_at: new Date(Date.now() - 60000).toISOString(),
            }],
          };
        }
        return { rows: [] };
      },
    };
    const sessSvcIdle15 = new SessionService(mockPoolSessIdle, new TokenService(), mockComplianceIdle15);
    const idleCheckRes = await sessSvcIdle15.resolve('test_token');
    assert.ok(idleCheckRes);

    // catch query error on admin_tenants (L152)
    const mockComplianceIdle0 = {
      getConfig: () => ({
        session: { idleTimeoutMin: 0 },
      }),
    };
    const mockPoolSessIdleErr = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('fn_admin2_find_session_by_refresh_token')) {
          return {
            rows: [{
              id: 's_idle_err',
              account_id: 'a1',
              current_tenant_id: 't1',
              expires_at: new Date(Date.now() + 3600000).toISOString(),
              last_active_at: new Date(Date.now() - 60000).toISOString(),
            }],
          };
        }
        if (typeof sql === 'string' && sql.includes('admin_tenants')) {
          throw new Error('TENANT_QUERY_FAIL');
        }
        return { rows: [] };
      },
    };
    const sessSvcIdleErr = new SessionService(mockPoolSessIdleErr, new TokenService(), mockComplianceIdle0);
    const idleCheckErrRes = await sessSvcIdleErr.resolve('test_token_2');
    assert.ok(idleCheckErrRes);

    // 17. readLoginMethods with null raw (L129 of platform-settings.util.ts)
    const { readLoginMethods } = await import('../dist/auth/platform-settings.util.js');
    const mockDbNoSettings = createMockDb({
      select: () => [],
    });
    const defaultLogins = await readLoginMethods(mockDbNoSettings);
    assert.equal(defaultLogins.phone, true);
    assert.equal(defaultLogins.username, true);

    // 18. SessionService resolve with null currentTenantId
    const mockPoolSessIdleNullTenant = {
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('fn_admin2_find_session_by_refresh_token')) {
          return {
            rows: [{
              id: 's_idle_null',
              account_id: 'a1',
              current_tenant_id: null,
              expires_at: new Date(Date.now() + 3600000).toISOString(),
              last_active_at: new Date(Date.now() - 60000).toISOString(),
            }],
          };
        }
        return { rows: [] };
      },
    };
    const sessSvcIdleNull = new SessionService(mockPoolSessIdleNullTenant, new TokenService(), mockComplianceIdle15);
    const idleCheckNullRes = await sessSvcIdleNull.resolve('test_token');
    assert.ok(idleCheckNullRes);

    // 19. AuthService verifyLoginMfa catch error when base32 secret is invalid
    const mockPoolMfaVerifyThrow = {
      connect: async () => ({
        query: async () => ({ rows: [] }),
        release: () => {},
      }),
      query: async (sql) => {
        if (typeof sql === 'string' && sql.includes('admin_accounts')) {
          return {
            rows: [{
              id: 'acc_mfa_bad_b32',
              status: 'active',
              is_platform_operator: false,
              mfa_enabled: true,
              mfa_secret: encryptSecret('!@#$%^&*()'),
            }],
          };
        }
        return { rows: [] };
      },
    };
    const mockAuditSinkLocal = { logLogin: async () => {}, logOperation: async () => {} };
    const cvBadB32 = computeCredentialVersion('hash_bad_b32');
    const mockDbMfaBadB32 = createMockDb({
      select: () => [{
        id: 'acc_mfa_bad_b32',
        status: 'active',
        passwordHash: 'hash_bad_b32',
        mfaEnabled: true,
        mfaSecret: encryptSecret('!@#$%^&*()'),
      }],
    });
    const authSvcMfaVerifyThrow = new AuthService(
      mockDbMfaBadB32,
      mockPoolMfaVerifyThrow,
      new TokenService(),
      mockSessions,
      mockPermSvcValidate,
      null,
      mockAuditSinkLocal,
      mockRateLimiterMfa,
    );
    const mfaTokenThrow = new TokenService().signMfaToken('acc_mfa_bad_b32', cvBadB32);
    await assert.rejects(
      () => authSvcMfaVerifyThrow.verifyLoginMfa(mfaTokenThrow, '123456', { ip: '127.0.0.1' }),
      /动态验证码错误或已失效/,
    );

    // 20. enterTenant when session is expired
    const mockPoolEnterExpired = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('admin_accounts')) {
            return { rows: [{ id: 'op1', status: 'active', is_platform_operator: true }] };
          }
          if (typeof sql === 'string' && sql.includes('admin_tenants')) {
            return { rows: [{ id: 't1', status: 'active' }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const mockSessionsExpired = {
      findById: async () => ({
        id: 'sess_exp',
        revokedAt: null,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    };
    const authSvcEnterExpired = new AuthService(
      createMockDb(),
      mockPoolEnterExpired,
      mockSessionsExpired,
      mockRateLimiterMfa,
      mockPermSvcValidate,
      new TokenService(),
    );
    await assert.rejects(
      () => runWithSecurityContext(
        { accountId: 'op1', sessionId: 'sess_exp', tokenType: 'access' },
        () => authSvcEnterExpired.enterTenant('op1', 't1', { callerSessionId: 'sess_exp' }),
      ),
      /当前租户会话已失效或被吊销/,
    );

    // 21. changePassword when caller session is expired
    const mockSessionsOpExpired = {
      findById: async () => ({
        id: 'sess_op_exp',
        revokedAt: null,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    };
    const mockPoolChangeOpExpired = {
      connect: async () => ({
        query: async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('admin_accounts')) {
            if (params?.[0] === 'op1') {
              return { rows: [{ id: 'op1', status: 'active', is_platform_operator: true, password_reset_required: false }] };
            }
            return { rows: [{ id: 'target_acc_other', status: 'active' }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const authSvcChangeExpired = new AuthService(
      createMockDb(),
      mockPoolChangeOpExpired,
      mockSessionsOpExpired,
      mockRateLimiterMfa,
      mockPermSvcValidate,
      new TokenService(),
    );
    await assert.rejects(
      () => runWithSecurityContext(
        { accountId: 'op1', sessionId: 'sess_op_exp', tokenType: 'access', isPlatformOperator: true },
        () => authSvcChangeExpired.changePassword('target_acc_other', 'NewPassword123!'),
      ),
      /操作人租户会话已失效或被吊销/,
    );

    // 22. PermissionService getMyPermissions with both defined and fallback fieldModes
    const permSvcFieldModes = new PermissionService(createMockDb({ select: () => [] }));
    permSvcFieldModes.getMemberPermissions = async () => ({
      roles: ['admin'],
      permissions: ['field:member:name', 'field:member:custom_unregistered'],
      dataScope: 'all',
      isSuperAdmin: false,
      fieldModes: {
        'field:member:name': 'readonly',
      },
    });
    const resultFieldModes = await permSvcFieldModes.getMyPermissions('m1', 't1', false);
    assert.ok(resultFieldModes.length > 0);
  }

  {
    const mockRateLimiterLocal = { recordFailureAsync: async () => {}, recordSuccessAsync: async () => {} };
    const mockPoolLocal = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }) };
    const mockSessionsLocal = { findById: async () => null, revokeAllForAccount: async () => {} };
    const mockPermSvcLocal = { checkPermission: () => true, getMemberPermissions: async () => ({ permissions: ['*'], roles: [] }) };

    // 23. AuthService rejects a malformed stored TOTP secret.
    const cvThrow = computeCredentialVersion('hash_totp_throw');
    const mockDbMfaCrash = createMockDb({
      select: () => [{
        id: 'acc_mfa_crash',
        status: 'active',
        passwordHash: 'hash_totp_throw',
        mfaEnabled: true,
        mfaSecret: encryptSecret('AA'),
      }],
    });
    const authSvcCrash = new AuthService(
      mockDbMfaCrash,
      mockPoolLocal,
      mockSessionsLocal,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
      { logLogin: async () => {}, logOperation: async () => {} },
    );
    const mfaTokenCrash = new TokenService().signMfaToken('acc_mfa_crash', cvThrow);
    await assert.rejects(
      () => authSvcCrash.verifyLoginMfa(mfaTokenCrash, '123456', { ip: '127.0.0.1' }),
      /动态验证码错误或已失效/,
    );

    // 24. AuthService enterTenant with active callerSession and acc.display_name empty (L400, L425)
    const mockPoolEnterActive = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('admin_accounts')) {
            return toPgResult(sql, [{ id: 'op_active', status: 'active', is_platform_operator: true, display_name: '' }]);
          }
          if (s.includes('admin_tenants')) {
            return toPgResult(sql, [{
              id: 't_active',
              code: 't_act',
              slug:'platform', is_system:true,
              name: 'Tenant Active',
              status: 'active',
              settings: {},
            }]);
          }
          if (s.includes('insert into "admin_memberships"') || s.includes('INSERT INTO "admin_memberships"') || s.includes('INSERT INTO admin_memberships')) {
            return toPgResult(sql, [{
              id: 'm_active',
              accountId: 'op_active',
              tenantId: 't_active',
              name: '平台管理员',
              nickname: null,
              status: 'active',
              verifiedCredentialVersion: 1,
              verifiedPolicyVersion: 1,
            }]);
          }
          if (s.includes('admin_memberships')) {
            return toPgResult(sql, [{ id:'m_active', account_id:'op_active', tenant_id:'t_active', status:'active', name:'Explicit member' }]);
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const mockSessionsActive = {
      findById: async () => ({
        id: 'sess_active_1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3600000).toISOString(), // active (L400)
      }),
      issue: async () => ({ id: 'sess_issued', token: 'reftok', revokedSessionIds: [] }),
    };
    const authSvcEnterActive = new AuthService(
      createMockDb({
        select: () => [],
        insert: (t, v) => [v],
      }),
      mockPoolEnterActive,
      mockSessionsActive,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext(
      { accountId: 'op_active', sessionId: 'sess_active_1', tokenType: 'access', isPlatformOperator: true },
      async () => {
        const res = await authSvcEnterActive.enterTenant('op_active', 't_active', { callerSessionId: 'sess_active_1' });
        assert.ok(res);
      },
    );

    // 25. AuthService changePassword with tokenType === 'access' and valid opSession (L719 false branch)
    const mockSessionsValidOp = {
      findById: async () => ({
        id: 'sess_op_valid',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
      revokeAllForAccount: async () => {},
      revokeByAccountExcept: async () => [],
      publishKickedEvents: async () => {},
    };
    const mockPoolChangeValid = {
      connect: async () => ({
        query: async (sql, params) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          const p = params || (typeof sql === 'object' ? sql?.values : undefined) || [];
          if (s.includes('admin_accounts')) {
            if (s.includes('UPDATE admin_accounts') || s.includes('update "admin_accounts"')) {
              return toPgResult(sql, [{ id: 'target_acc_valid', credentialVersion: 2, status: 'active' }]);
            }
            if (p[0] === 'op_val') {
              return { rows: [{ id: 'op_val', status: 'active', is_platform_operator: true, isPlatformOperator: true, password_reset_required: false }] };
            }
            return { rows: [{ id: 'target_acc_valid', status: 'active', is_platform_operator: false, credential_version: 1 }] };
          }
          return toPgResult(sql, []);
        },
        release: () => {},
      }),
    };
    const authSvcChangeValid = new AuthService(
      createMockDb({
        update: (t, v) => [v],
      }),
      mockPoolChangeValid,
      mockSessionsValidOp,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext(
      { accountId: 'op_val', sessionId: 'sess_op_valid', tokenType: 'access', isPlatformOperator: true },
      () => authSvcChangeValid.changePassword('target_acc_valid', 'NewPassword123!'),
    );

    // 26. AuthService verifyCredentialUpgrade with valid sess & tenantPolicy passwordMinLength (L908, L926, L928)
    const hashPw = await hashPassword('CurrentPw123!');
    const mockPoolUpgradeValid = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('SELECT * FROM admin_accounts')) {
            return toPgResult(sql, [{ id: 'acc_upg', password_hash: hashPw, credential_version: 1, policy_version: 1 }]);
          }
          if (s.includes('SELECT * FROM admin_sessions')) {
            return toPgResult(sql, [{
              id: 'sess_upg_valid',
              revoked_at: null,
              expires_at: new Date(Date.now() + 3600000).toISOString(), // L908 false branch
            }]);
          }
          if (s.includes('SELECT * FROM admin_tenants')) {
            return toPgResult(sql, [{
              id: 't_upg',
              settings: {
                securityPolicy: {
                  policyVersion: 2,
                  passwordMinLength: 10, // L926, L928
                  passwordRequireComplexity: true,
                },
              },
            }]);
          }
          return toPgResult(sql, [{ id: 'acc_upg' }]);
        },
        release: () => {},
      }),
    };
    const authSvcUpgrade = new AuthService(
      createMockDb(),
      mockPoolUpgradeValid,
      mockSessionsValidOp,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext(
      { accountId: 'acc_upg', sessionId: 'sess_upg_valid', tokenType: 'access', tenantId: 't_upg' },
      () => authSvcUpgrade.verifyCredentialUpgrade('acc_upg', 't_upg', {
        currentPassword: 'CurrentPw123!',
        newPassword: 'BrandNewPassword123!',
      }),
    );

    // 27. AuthService initializeTenantAdminRole with memberId undefined (L1179)
    let initRoleCalled = false;
    const authSvcInitRole = new AuthService(
      createMockDb({
        select: () => [], // no existing admin role
        insert: (t, v) => {
          initRoleCalled = true;
          return [{ id: 'role_new_adm' }];
        },
      }),
      mockPoolLocal,
      mockSessionsLocal,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext({ accountId: 'op_super', isPlatformOperator: true }, async () => {
      await authSvcInitRole.initializeTenantAdminRole('t_init_role', undefined);
    });
    assert.equal(initRoleCalled, true);

    // 28. MembersService checkPhone (exists true & false)
    const dbPhoneExist = createMockDb({
      select: () => [{ accountId: 'acc_phone', displayName: 'Phone User' }],
    });
    const memSvcPhoneExist = new MembersService(dbPhoneExist, mockPoolLocal, mockPermSvcLocal);
    const resPhoneTrue = await memSvcPhoneExist.checkPhone('13800000000');
    assert.equal(resPhoneTrue.exists, true);
    assert.equal(resPhoneTrue.account.displayName, 'Phone User');

    const dbPhoneNone = createMockDb({ select: () => [] });
    const memSvcPhoneNone = new MembersService(dbPhoneNone, mockPoolLocal, mockPermSvcLocal);
    const resPhoneFalse = await memSvcPhoneNone.checkPhone('13900000000');
    assert.equal(resPhoneFalse.exists, false);

    // 29. MembersService listPendingInvitations (unauthorized & success)
    const memSvcInv = new MembersService(createMockDb({ select: () => [{ id: 'inv_p1', tenantName: 'Tenant 1' }] }), mockPoolLocal, mockPermSvcLocal);
    await assert.rejects(
      () => memSvcInv.listPendingInvitations(),
      /未授权主体/,
    );
    await runWithSecurityContext({ accountId: 'acc_inv_user' }, async () => {
      const pendingList = await memSvcInv.listPendingInvitations();
      assert.equal(pendingList.length, 1);
    });

    // 30. MembersService cancelInvitation (not found, not pending, success)
    const dbCancelNotFound = createMockDb({ select: () => [] });
    const memSvcCancel404 = new MembersService(dbCancelNotFound, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'op_adm', tenantId: 't1', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => memSvcCancel404.cancelInvitation('t1', 'inv_404', { accountId: 'op_adm' }),
        /邀请记录不存在/,
      );
    });

    const dbCancelNotPending = createMockDb({ select: () => [{ id: 'inv_done', status: 'accepted' }] });
    const memSvcCancelDone = new MembersService(dbCancelNotPending, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'op_adm', tenantId: 't1', isPlatformOperator: true }, async () => {
      await assert.rejects(
        () => memSvcCancelDone.cancelInvitation('t1', 'inv_done', { accountId: 'op_adm' }),
        /仅可撤回处于待确认状态的邀请/,
      );
    });

    const dbCancelOk = createMockDb({
      select: () => [{ id: 'inv_ok', status: 'pending' }],
      update: () => [{ id: 'inv_ok', status: 'canceled' }],
    });
    const memSvcCancelOk = new MembersService(dbCancelOk, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'op_adm', tenantId: 't1', isPlatformOperator: true }, async () => {
      const cancelRes = await memSvcCancelOk.cancelInvitation('t1', 'inv_ok', { accountId: 'op_adm' });
      assert.equal(cancelRes.success, true);
    });

    // 31. MembersService acceptInvitation negative branches & successful acceptance
    const memSvcAcceptBranches = new MembersService(createMockDb(), mockPoolLocal, mockPermSvcLocal);
    await assert.rejects(
      () => memSvcAcceptBranches.acceptInvitation('t1', 'inv1'),
      /未授权主体/,
    );

    const dbAccept404 = createMockDb({ select: () => [] });
    const memSvcAccept404 = new MembersService(dbAccept404, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAccept404.acceptInvitation('t1', 'inv_missing'),
        /邀请记录不存在/,
      );
    });

    const dbAcceptDiffAccount = createMockDb({ select: () => [{ id: 'inv_other', accountId: 'a_other' }] });
    const memSvcAcceptDiff = new MembersService(dbAcceptDiffAccount, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptDiff.acceptInvitation('t1', 'inv_other'),
        /无权接受非本人的邀请/,
      );
    });

    const dbAcceptCanceled = createMockDb({ select: () => [{ id: 'inv_c', accountId: 'a1', status: 'canceled' }] });
    const memSvcAcceptC = new MembersService(dbAcceptCanceled, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptC.acceptInvitation('t1', 'inv_c'),
        /邀请已被撤销或取消/,
      );
    });

    const dbAcceptAlreadyExpired = createMockDb({ select: () => [{ id: 'inv_exp', accountId: 'a1', status: 'expired' }] });
    const memSvcAcceptAlreadyExp = new MembersService(dbAcceptAlreadyExpired, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptAlreadyExp.acceptInvitation('t1', 'inv_exp'),
        /邀请链接已失效过期/,
      );
    });

    const dbAcceptPassedDate = createMockDb({
      select: () => [{ id: 'inv_old', accountId: 'a1', status: 'pending', expiresAt: new Date(Date.now() - 60000).toISOString() }],
      update: () => [{ id: 'inv_old' }],
    });
    const memSvcAcceptOld = new MembersService(dbAcceptPassedDate, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptOld.acceptInvitation('t1', 'inv_old'),
        /邀请链接已失效过期/,
      );
    });

    const dbAcceptRejected = createMockDb({
      select: () => [{ id: 'inv_rej', accountId: 'a1', status: 'rejected', expiresAt: new Date(Date.now() + 60000).toISOString() }],
    });
    const memSvcAcceptRej = new MembersService(dbAcceptRejected, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      await assert.rejects(
        () => memSvcAcceptRej.acceptInvitation('t1', 'inv_rej'),
        /该邀请已被处理/,
      );
    });

    // 32. MembersService acceptInvitation complete success (L759 false, L764 true, L773 array)
    const mockPoolAcceptSuccess = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('UPDATE admin_invitations')) {
            return { rowCount: 1 };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const dbAcceptSuccess = createMockDb({
      select: () => [{
        id: 'inv_succ',
        accountId: 'a1',
        status: 'pending',
        membershipId: 'mem_succ',
        roles: ['r1', 'r2'],
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }],
    });
    const memSvcAcceptSucc = new MembersService(dbAcceptSuccess, mockPoolAcceptSuccess, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'a1' }, async () => {
      const succRes = await memSvcAcceptSucc.acceptInvitation('t1', 'inv_succ');
      assert.equal(succRes.success, true);
    });

    // 33. MembersService #lockOrgDepartmentsIfPresent & email identifier (L457, L1067, L1068, L1076, L1084, L1092)
    const mockPoolDeptLock = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('admin_departments') && !s.includes('FOR UPDATE')) {
            return { rows: [{ id: 'dept_1', path: 'root/dept_1' }] };
          }
          if (s.includes('insert into "admin_accounts"') || s.includes('INSERT INTO "admin_accounts"')) {
            return toPgResult(sql, [{ id: 'acc_dept_id', displayName: 'Mock' }]);
          }
          if (s.includes('insert into "admin_identities"') || s.includes('INSERT INTO "admin_identities"')) {
            return toPgResult(sql, [{ id: 'ident_dept_id' }]);
          }
          if (s.includes('insert into "admin_memberships"') || s.includes('INSERT INTO "admin_memberships"')) {
            return toPgResult(sql, [{ id: 'mem_dept_id', status: 'active', name: 'Mock' }]);
          }
          if (s.includes('select') && s.includes('admin_memberships')) {
            return toPgResult(sql, [{ id: 'm_ex', name: 'OriginalName', status: 'disabled' }]);
          }
          if (s.includes('update "admin_memberships"') || s.includes('UPDATE admin_memberships')) {
            return toPgResult(sql, [{ id: 'm_ex', status: 'pending' }]);
          }
          if (s.includes('insert into "admin_invitations"') || s.includes('INSERT INTO "admin_invitations"')) {
            return toPgResult(sql, [{ id: 'inv_ex', status: 'pending' }]);
          }
          if (s.includes('update "admin_accounts"')) {
            return toPgResult(sql, [{ id: 'acc_dept_id' }]);
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const dbDeptLock = createMockDb({
      select: () => [],
      insert: (t, v) => [{ id: v?.id || 'acc_mock_id', ...v }],
      update: (t, v) => [{ id: v?.id || 'acc_mock_id', ...v }],
    });
    const mockPluginExtLock = {
      dispatchSaveEntityExtensions: async () => {},
    };
    const memSvcDeptLock = new MembersService(dbDeptLock, mockPoolDeptLock, mockPermSvcLocal, mockPluginExtLock);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      const created = await memSvcDeptLock.createMember('t1', {
        identifier: 'user_email@corp.local', // L457: email
        password: 'Password123!',
        extensions: {
          org_affiliations: {
            primaryDeptId: 'dept_1',
            affiliations: [{ deptId: 'dept_2' }],
          },
        },
      }, { accountId: 'op_super' });
      assert.ok(created);
    });

    // 34. MembersService updateMember with superAdmin, empty roleIds, null effectiveName (L894, L904, L920, L943, L957)
    let updateSqlLogged = [];
    const mockPoolUpdEdge = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          updateSqlLogged.push(s);
          if (s.includes('SELECT id, account_id') && s.includes('admin_memberships')) {
            return { rows: [{ id: 'm_edge', account_id: 'acc_edge', name: 'Edge', nickname: 'Nick', status: 'active' }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const dbUpdEdge = createMockDb({
      select: () => [{ id: 'm_edge', accountId: 'acc_edge', status: 'active' }],
      update: (t, v) => [{ id: v?.id || 'm_edge', ...v }],
    });
    const memSvcUpdEdge = new MembersService(dbUpdEdge, mockPoolUpdEdge, mockPermSvcLocal, mockPluginExtLock);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      const updRes = await memSvcUpdEdge.updateMember('t1', 'm_edge', {
        nickname: 'SuperNick',
        roleIds: [], // L904 false branch
        extensions: { custom: 1 }, // L957 op.isSuperAdmin true -> ['*']
      }, { accountId: 'op_super', membershipId: undefined });
      assert.ok(updRes);
    });

    // 35. MembersService createMember with empty name and existingIdent (L538, L577, L592, L642, L688)
    let createExistingStep = 0;
    const dbCreateExisting = createMockDb({
      select: () => {
        createExistingStep++;
        if (createExistingStep === 1) return [{ accountId: 'acc_ex', displayName: '' }]; // existingIdent with empty displayName
        if (createExistingStep === 2) return [{ id: 'm_ex', name: 'OriginalName', status: 'disabled' }]; // existingMember
        if (createExistingStep === 3) return []; // existingAssignments empty -> allAssociatedRoleIds empty (L538 false)
        return [];
      },
      update: (t, v) => [{ id: v?.id || 'm_ex', ...v }],
      insert: (t, v) => [{ id: v?.id || 'm_ex', ...v }],
    });
    const memSvcCreateExisting = new MembersService(dbCreateExisting, mockPoolDeptLock, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      const resEx = await memSvcCreateExisting.createMember('t1', {
        identifier: '13800000088',
        name: '', // L577, L592 empty name
      }, { accountId: 'op_super' }); // L688 membershipId undefined
      assert.ok(resEx);
    });

    // 36. MembersService listMembers keyword matching username (L241) and getMember non-hidden fields (L330-334)
    const dbMemKwUser = createMockDb({
      select: () => [
        { id: 'm_kw', accountId: 'acc_kw', tenantId: 't1', name: null, identifier: null, username: 'keyword_user_bob', status: 'active', createdAt: new Date().toISOString() },
      ],
    });
    const memSvcKwUser = new MembersService(dbMemKwUser, mockPoolLocal, mockPermSvcLocal);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      const kwRes = await memSvcKwUser.listMembers('t1', { keyword: 'bob' }); // L241
      assert.equal(kwRes.items.length, 1);
    });

    // 37. MembersService getMember with non-hidden fields (L330, L331, L332, L333, L334 false branches)
    let getMemFieldStep = 0;
    const dbGetMemFields = createMockDb({
      select: () => {
        getMemFieldStep++;
        if (getMemFieldStep === 1) {
          return [{
            id: 'm_full',
            accountId: 'acc_full',
            tenantId: 't1',
            name: 'Visible Name',
            username: 'visible_user',
            status: 'active',
          }];
        }
        if (getMemFieldStep === 2) {
          return [{ id: 'r_full', isSuperAdmin: true }];
        }
        return [
          { id: 'i_full', value: '13811112222', type: 'phone', isPrimary: true },
        ];
      },
    });
    const permSvcAllVisible = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: true,
        permissions: ['*'],
        fieldModes: {}, // no hidden fields!
      }),
    };
    const memSvcFull = new MembersService(dbGetMemFields, mockPoolLocal, permSvcAllVisible);
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      const memDetail = await memSvcFull.getMember('t1', 'm_full', { accountId: 'op_super' });
      assert.equal(memDetail.name, 'Visible Name');
      assert.equal(memDetail.username, 'visible_user');
      assert.equal(memDetail.status, 'active');
      assert.equal(memDetail.identifier, '13811112222');
      assert.equal(memDetail.identities.length, 1);
    });

    // 38. AuthService: me() with access token, tenantId set, no membership, non-operator (L616 false branch)
    let meNoMemStep = 0;
    const dbMeNoMem = createMockDb({
      select: () => {
        meNoMemStep++;
        if (meNoMemStep === 1) return [{ id: 'acc_no_mem_caller', status: 'active', passwordResetRequired: false }];
        return []; // m is undefined, t is undefined
      },
    });
    const authSvcMeNoMem = new AuthService(
      dbMeNoMem,
      mockPoolLocal,
      mockSessionsLocal,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext(
      { accountId: 'acc_no_mem_caller', tokenType: 'access', tenantId: 't_no_mem', isPlatformOperator: false },
      async () => {
        const meRes = await authSvcMeNoMem.me({
          accountId: 'acc_no_mem_caller',
          tokenType: 'access',
          tenantId: 't_no_mem',
          membershipId: null,
        });
        assert.equal(meRes.member, undefined);
        assert.deepEqual(meRes.roles, []);
      },
    );

    // 39. AuthService: verifyCredentialUpgrade without securityPolicy in tenant.settings (L926, L928 fallbacks)
    const mockPoolUpgradeEmptyPolicy = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('SELECT * FROM admin_accounts')) {
            return toPgResult(sql, [{ id: 'acc_upg_empty', password_hash: hashPw, credential_version: 1 }]);
          }
          if (s.includes('SELECT * FROM admin_sessions')) {
            return toPgResult(sql, [{ id: 'sess_upg_e', revoked_at: null, expires_at: new Date(Date.now() + 3600000).toISOString() }]);
          }
          if (s.includes('SELECT * FROM admin_tenants')) {
            return toPgResult(sql, [{ id: 't_empty_pol', settings: {} }]); // empty settings -> L926, L928 fallbacks
          }
          return toPgResult(sql, [{ id: 'acc_upg_empty' }]);
        },
        release: () => {},
      }),
    };
    const authSvcUpgradeEmpty = new AuthService(
      createMockDb(),
      mockPoolUpgradeEmptyPolicy,
      mockSessionsValidOp,
      mockRateLimiterLocal,
      mockPermSvcLocal,
      new TokenService(),
    );
    await runWithSecurityContext(
      { accountId: 'acc_upg_empty', sessionId: 'sess_upg_e', tokenType: 'access', tenantId: 't_empty_pol' },
      () => authSvcUpgradeEmpty.verifyCredentialUpgrade('acc_upg_empty', 't_empty_pol', {
        currentPassword: 'CurrentPw123!',
      }),
    );

    // 40. MembersService: listMembers with non-superadmin caller and undefined fieldModes & no dataScopeService (L121, L122)
    const permSvcNoModes = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: false,
        permissions: ['sys:member:list'],
        fieldModes: undefined, // L121 fallback ?? {}
      }),
    };
    let memListStep = 0;
    const dbMemListItems = createMockDb({
      select: () => {
        memListStep++;
        if (memListStep % 2 === 1) return [{ id: 'm_norm' }]; // #resolveOperatorContext
        return [
          { id: 'm_1', name: 'Alice Name', username: 'alice_user', status: 'active', createdAt: new Date().toISOString() },
          { id: 'm_2', name: 'Bob Name', username: 'bob_user', status: 'active', createdAt: new Date().toISOString() },
        ];
      },
    });
    const memSvcNoDataScope = new MembersService(
      dbMemListItems,
      mockPoolLocal,
      permSvcNoModes,
      undefined, // no pluginExtensionService
      undefined, // no dataScopeService -> L122 false branch
    );
    await runWithSecurityContext({ accountId: 'acc_norm', tenantId: 't1', isPlatformOperator: false }, async () => {
      const resName = await memSvcNoDataScope.listMembers('t1', { keyword: 'alice' }, { accountId: 'acc_norm', membershipId: 'm_norm' });
      assert.equal(resName.items.length, 1);
      const resUser = await memSvcNoDataScope.listMembers('t1', { keyword: 'bob_user' }, { accountId: 'acc_norm', membershipId: 'm_norm' });
      assert.equal(resUser.items.length, 1);
    });

    // 41. MembersService: getMember with non-superadmin caller and undefined fieldModes & hideIdentifier: true (L270, L333)
    let getMemHideStep = 0;
    const dbGetMemHide = createMockDb({
      select: () => {
        getMemHideStep++;
        if (getMemHideStep === 1) return [{ id: 'm_caller_h' }]; // For #resolveOperatorContext
        if (getMemHideStep === 2) return [{ id: 'm_hide', accountId: 'acc_h', name: 'Hide Name', status: 'active' }];
        if (getMemHideStep === 3) return []; // roles
        return [{ id: 'i_h', value: '13800000000', type: 'phone', isPrimary: true }];
      },
    });
    const permSvcHideIdent = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: false,
        permissions: ['sys:member:list'],
        fieldModes: {
          'field:member:identifier': 'hidden', // L333 true branch: hideIdentifier = true -> identifier = null
        },
      }),
    };
    const memSvcHideIdent = new MembersService(dbGetMemHide, mockPoolLocal, permSvcHideIdent);
    await runWithSecurityContext({ accountId: 'acc_caller_h', tenantId: 't1' }, async () => {
      const memRes = await memSvcHideIdent.getMember('t1', 'm_hide', { accountId: 'acc_caller_h', membershipId: 'm_caller_h' });
      assert.equal(memRes.identifier, null);
      assert.deepEqual(memRes.identities, []);
    });

    // 41b. getMember with empty identities when hideIdentifier is false (L335: idents[0] is undefined -> '')
    let getMemEmptyIdentStep = 0;
    const dbGetMemEmptyIdent = createMockDb({
      select: () => {
        getMemEmptyIdentStep++;
        if (getMemEmptyIdentStep === 1) return [{ id: 'm_caller_e' }];
        if (getMemEmptyIdentStep === 2) return [{ id: 'm_target_e', accountId: 'acc_e', name: 'No Ident', status: 'active' }];
        if (getMemEmptyIdentStep === 3) return []; // roles
        return []; // identities empty!
      },
    });
    const memSvcEmptyIdent = new MembersService(dbGetMemEmptyIdent, mockPoolLocal, mockPermSuper);
    await runWithSecurityContext({ accountId: 'acc_caller_e', tenantId: 't1' }, async () => {
      const memRes = await memSvcEmptyIdent.getMember('t1', 'm_target_e', { accountId: 'acc_caller_e', membershipId: 'm_caller_e' });
      assert.equal(memRes.identifier, '');
    });

    // 42. MembersService: acceptInvitation with rowCount: 0 (L759), inv.membershipId: null (L764), inv.roles: null (L773)
    const mockPoolAcceptRowCountZero = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('UPDATE admin_invitations')) {
            return { rowCount: 0 }; // L759 true branch -> throws 400
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcAcceptZero = new MembersService(
      createMockDb({ select: () => [{ id: 'inv_z', accountId: 'acc_z', status: 'pending', expiresAt: new Date(Date.now() + 60000).toISOString() }] }),
      mockPoolAcceptRowCountZero,
      mockPermSvcLocal,
    );
    await runWithSecurityContext({ accountId: 'acc_z' }, async () => {
      await assert.rejects(
        () => memSvcAcceptZero.acceptInvitation('t1', 'inv_z'),
        /邀请已失效、已处理或已被撤销/,
      );
    });

    // acceptInvitation with inv.membershipId: null (L764 false) and with membershipId truthy but roles: null (L775 false branch)
    const mockPoolAcceptNoMem = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('UPDATE admin_invitations')) {
            return { rowCount: 1 };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcAcceptNoMem = new MembersService(
      createMockDb({ select: () => [{ id: 'inv_nomem', accountId: 'acc_nomem', status: 'pending', membershipId: null, roles: null, expiresAt: new Date(Date.now() + 60000).toISOString() }] }),
      mockPoolAcceptNoMem,
      mockPermSvcLocal,
    );
    await runWithSecurityContext({ accountId: 'acc_nomem' }, async () => {
      const noMemRes = await memSvcAcceptNoMem.acceptInvitation('t1', 'inv_nomem');
      assert.equal(noMemRes.success, true);
      assert.equal(noMemRes.membershipId, null);
    });

    // acceptInvitation with membershipId truthy and roles null (L775 null || [])
    const memSvcAcceptRolesNull = new MembersService(
      createMockDb({ select: () => [{ id: 'inv_roles_null', accountId: 'acc_r_null', status: 'pending', membershipId: 'm_roles_null', roles: null, expiresAt: new Date(Date.now() + 60000).toISOString() }] }),
      mockPoolAcceptNoMem,
      mockPermSvcLocal,
    );
    await runWithSecurityContext({ accountId: 'acc_r_null' }, async () => {
      const rolesNullRes = await memSvcAcceptRolesNull.acceptInvitation('t1', 'inv_roles_null');
      assert.equal(rolesNullRes.success, true);
      assert.equal(rolesNullRes.membershipId, 'm_roles_null');
    });

    // 43. MembersService: updateMember with effectiveName truthy (L894), non-superadmin caller with roleIds (L920), operatorMemberId null (L943)
    let updMemberRoleStep = 0;
    const dbUpdMemberNonSuper = createMockDb({
      select: () => {
        updMemberRoleStep++;
        if (updMemberRoleStep === 1) return [{ id: 'm_target', accountId: 'acc_tgt', status: 'active' }];
        if (updMemberRoleStep === 2) return [{ id: 'r_assignable', isSuperAdmin: false }]; // targetRoles
        return [{ permission: 'sys:user:view' }]; // rolePermissions
      },
      update: (t, v) => [{ id: 'm_target', ...v }],
    });
    const permSvcAssignRole = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: false,
        permissions: ['sys:member:update', 'sys:role:assign'],
        fieldModes: {}, // name field is editable -> effectiveName is truthy (L894)
      }),
      validateGrantablePermissions: () => {},
    };
    const mockPoolUpdNonSuper = {
      connect: async () => ({
        query: async (sql) => {
          if (typeof sql === 'string' && sql.includes('SELECT id, account_id')) {
            return { rows: [{ id: 'm_target', account_id: 'acc_tgt', name: 'Target', nickname: 'Nick', status: 'active' }] };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcUpdNonSuper = new MembersService(dbUpdMemberNonSuper, mockPoolUpdNonSuper, permSvcAssignRole);
    await runWithSecurityContext({ accountId: 'op_nonsuper', tenantId: 't1', isPlatformOperator: false }, async () => {
      const updRes = await memSvcUpdNonSuper.updateMember('t1', 'm_target', {
        name: 'Updated Editable Name', // L894 effectiveName truthy
        roleIds: ['r_assignable'], // L920 non-superadmin validation
      }, { accountId: 'op_nonsuper', membershipId: undefined }); // L943 operatorMemberId null
      assert.ok(updRes);
    });

    // updateMember with superadmin caller and roleIds (L922: op.isSuperAdmin is true -> skips validateGrantablePermissions)
    let updSuperStep = 0;
    const dbUpdMemberSuper = createMockDb({
      select: () => {
        updSuperStep++;
        if (updSuperStep === 1) return [{ id: 'm_target_s', accountId: 'acc_tgt_s', status: 'active' }];
        return [{ id: 'r_assignable_s', isSuperAdmin: false }];
      },
      update: (t, v) => [{ id: 'm_target_s', ...v }],
    });
    const permSvcSuperUpdate = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: true,
        permissions: ['*'],
        fieldModes: {},
      }),
    };
    const memSvcUpdSuper = new MembersService(dbUpdMemberSuper, mockPoolUpdNonSuper, permSvcSuperUpdate);
    await runWithSecurityContext({ accountId: 'op_super_upd', tenantId: 't1', isPlatformOperator: true }, async () => {
      const updSuperRes = await memSvcUpdSuper.updateMember('t1', 'm_target_s', {
        roleIds: ['r_assignable_s'],
      }, { accountId: 'op_super_upd' });
      assert.ok(updSuperRes);
    });

    // 44. MembersService: #lockOrgDepartmentsIfPresent sub-branches (L1067, L1068, L1076, L1082, L1084, L1092)
    const mockPoolDeptSubBranches = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('admin_departments') && !s.includes('FOR UPDATE')) {
            return { rows: [{ id: 'dept_only_id', path: null }] }; // L1084 path is null
          }
          if (s.includes('insert into "admin_accounts"')) return toPgResult(sql, [{ id: 'acc_sub', displayName: 'Sub' }]);
          if (s.includes('insert into "admin_identities"')) return toPgResult(sql, [{ id: 'id_sub' }]);
          if (s.includes('insert into "admin_memberships"')) return toPgResult(sql, [{ id: 'm_sub', status: 'active' }]);
          if (s.includes('update "admin_accounts"')) return toPgResult(sql, [{ id: 'acc_sub' }]);
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const memSvcDeptSub = new MembersService(
      createMockDb({ select: () => [] }),
      mockPoolDeptSubBranches,
      mockPermSvcLocal,
      mockPluginExtLock,
    );
    await runWithSecurityContext({ accountId: 'op_super', tenantId: 't1', isPlatformOperator: true }, async () => {
      // (a) extensions with affiliations only, no primaryDeptId (L1067 false)
      await memSvcDeptSub.createMember('t1', {
        identifier: 'dept_a@test.local',
        password: 'Password123!',
        extensions: { org_affiliations: { affiliations: [{ deptId: 'dept_only_id' }] } },
      }, { accountId: 'op_super' });

      // (b) extensions with primaryDeptId only, no affiliations (L1068 false)
      await memSvcDeptSub.createMember('t1', {
        identifier: 'dept_b@test.local',
        password: 'Password123!',
        extensions: { org_affiliations: { primaryDeptId: 'dept_only_id', affiliations: null } },
      }, { accountId: 'op_super' });

      // (c) extensions with empty org_affiliations (L1076 false, targetDeptIds empty)
      await memSvcDeptSub.createMember('t1', {
        identifier: 'dept_c@test.local',
        password: 'Password123!',
        extensions: { org_affiliations: {} },
      }, { accountId: 'op_super' });
    });

    // 45. MembersService: createMember with non-superadmin caller (L688 false branch)
    const mockPoolCreateMember = {
      connect: async () => ({
        query: async (sql) => {
          const s = typeof sql === 'string' ? sql : sql?.text || '';
          if (s.includes('admin_departments') && !s.includes('FOR UPDATE')) {
            return { rows: [{ id: 'dept_1', path: 'root/dept_1' }] };
          }
          if (s.includes('insert into "admin_accounts"') || s.includes('INSERT INTO "admin_accounts"')) {
            return toPgResult(sql, [{ id: 'acc_dept_id', displayName: 'Mock' }]);
          }
          if (s.includes('insert into "admin_identities"') || s.includes('INSERT INTO "admin_identities"')) {
            return toPgResult(sql, [{ id: 'ident_dept_id' }]);
          }
          if (s.includes('insert into "admin_memberships"') || s.includes('INSERT INTO "admin_memberships"')) {
            return toPgResult(sql, [{ id: 'mem_dept_id', status: 'active', name: 'Mock' }]);
          }
          if (s.includes('insert into "admin_invitations"') || s.includes('INSERT INTO "admin_invitations"')) {
            return toPgResult(sql, [{ id: 'inv_dept_id', status: 'pending' }]);
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    };
    const dbCreateNonSuper = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_identities') {
          return [{ accountId: 'acc_exist_ns', displayName: 'Existing NS' }];
        }
        if (tbl === 'admin_memberships') {
          if (fields && typeof fields === 'object') {
            return [{ id: 'm_op_ns', status: 'active' }]; // #resolveOperatorContext
          }
          return []; // existingMember in tenant is null -> triggers insert membership (L579, L644)
        }
        return [];
      },
      insert: (t, v) => [{ id: 'm_ns', ...v }],
    });
    const permSvcMemberCreate = {
      checkPermission: () => true,
      getMemberPermissions: async () => ({
        isSuperAdmin: false,
        permissions: ['sys:member:create', 'sys:role:assign'],
        fieldModes: {},
      }),
    };
    const memSvcCreateNonSuper = new MembersService(
      dbCreateNonSuper,
      mockPoolCreateMember,
      permSvcMemberCreate,
      mockPluginExtLock,
    );
    await runWithSecurityContext({ accountId: 'op_nonsuper', tenantId: 't1', isPlatformOperator: false }, async () => {
      // Direct mode without dto.name -> takes existingIdent.displayName (L579)
      const resNonSuper = await memSvcCreateNonSuper.createMember('t1', {
        identifier: '13800000099',
      }, { accountId: 'op_nonsuper', membershipId: 'm_op_ns' });
      assert.ok(resNonSuper);

      // Invited mode with non-superadmin caller and empty dto.name -> covers L644 & L690 false branch
      const resInvited = await memSvcCreateNonSuper.createMember('t1', {
        identifier: '13800000099',
        mode: 'invited',
      }, { accountId: 'op_nonsuper', membershipId: 'm_op_ns' });
      assert.ok(resInvited);
    });

    // 46. MembersService: createMember with neither dto.name nor existingIdent.displayName (L579 & L644 fallback '')
    const dbCreateEmptyNames = createMockDb({
      select: (fields, tbl) => {
        if (tbl === 'admin_identities') {
          return [{ accountId: 'acc_exist_en', displayName: null }];
        }
        if (tbl === 'admin_memberships') {
          if (fields && typeof fields === 'object') {
            return [{ id: 'm_op_en', status: 'active' }];
          }
          return [];
        }
        return [];
      },
      insert: (t, v) => [{ id: 'm_en', ...v }],
    });
    const memSvcCreateEmptyNames = new MembersService(
      dbCreateEmptyNames,
      mockPoolCreateMember,
      permSvcMemberCreate,
      mockPluginExtLock,
    );
    await runWithSecurityContext({ accountId: 'op_en', tenantId: 't1', isPlatformOperator: false }, async () => {
      await memSvcCreateEmptyNames.createMember('t1', {
        identifier: '13800000088',
      }, { accountId: 'op_en', membershipId: 'm_op_en' });
      await memSvcCreateEmptyNames.createMember('t1', {
        identifier: '13800000088',
        mode: 'invited',
      }, { accountId: 'op_en', membershipId: 'm_op_en' });
    });
  }

  console.log('✓ All remaining AuthService, MembersService & PermissionService branches passed');
}
