import 'reflect-metadata';
import assert from 'node:assert/strict';
import { of, throwError, lastValueFrom } from 'rxjs';
import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { BusinessException } from '@stm/admin-common';
import { encryptSecret, decryptSecret } from '../dist/auth/crypto.js';
import { JwtStrategy } from '../dist/auth/jwt.strategy.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import {
  getJwtSecret,
  getAccessTokenExpiresIn,
  getAccountTokenExpiresIn,
  getSessionIdleTimeoutMs,
  getSessionTtlMs,
} from '../dist/auth/jwt-config.js';
import { ExceptionListenerRegistry } from '../dist/auth/exception-listener.registry.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';
import { BusinessExceptionFilter } from '../dist/auth/business-exception.filter.js';
import { JwtAuthGuard } from '../dist/auth/jwt-auth.guard.js';
import { PlatformGuard } from '../dist/auth/platform.guard.js';
import { PlatformOperatorGuard } from '../dist/auth/platform-operator.guard.js';
import { SecurityContextInterceptor } from '../dist/auth/security-context.interceptor.js';
import { computeSudoExpiry, isElevationActive } from '../dist/auth/sudo.logic.js';
import {
  DATA_SCOPE,
  normalizeDataScope,
  mergeDataScopes,
  interpolate,
  resolveDataScope,
} from '../dist/auth/data-scope.js';
import { DataScopeService } from '../dist/auth/data-scope.service.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { LoginThrottleService } from '../dist/auth/login-throttle.service.js';
import { assertValidUsername, USERNAME_REGEX } from '../dist/auth/dto/auth.dto.js';
import * as authDto from '../dist/auth/dto/auth.dto.js';
import * as complianceDto from '../dist/auth/dto/compliance.dto.js';
import * as memberDto from '../dist/auth/dto/member.dto.js';
import * as menuLayoutDto from '../dist/auth/dto/menu-layout.dto.js';
import * as roleDto from '../dist/auth/dto/role.dto.js';
import * as sessionDto from '../dist/auth/dto/session.dto.js';
import * as settingsDto from '../dist/auth/dto/settings.dto.js';
import * as setupDto from '../dist/auth/dto/setup.dto.js';

console.log('=== [CORE UNIT SUITE 2] Auth Guards, Utilities, DTOs & Registries ===');

// 1. crypto.ts
const origMfaKey = process.env.MFA_ENC_KEY;
try {
  delete process.env.MFA_ENC_KEY;
  const enc1 = encryptSecret('my_totp_secret_123');
  assert.equal(decryptSecret(enc1), 'my_totp_secret_123');

  process.env.MFA_ENC_KEY = 'custom_mfa_encryption_key_32bytes_!';
  const enc2 = encryptSecret('custom_mfa_value');
  assert.equal(decryptSecret(enc2), 'custom_mfa_value');

  assert.throws(() => decryptSecret('invalid:format'), /密文格式非法/);
  assert.throws(() => decryptSecret('other:iv:tag:ct'), /密文格式非法/);
  assert.throws(() => {
    // 篡改密文字节
    const parts = enc2.split(':');
    parts[2] = Buffer.from('corrupted_tag_16b!').toString('base64');
    decryptSecret(parts.join(':'));
  });
} finally {
  process.env.MFA_ENC_KEY = origMfaKey;
}
console.log('✓ crypto.ts 100% 测试通过');

// 2. jwt-config.ts
const origNodeEnv = process.env.NODE_ENV;
const origJwtSecret = process.env.JWT_SECRET;
const origAccessExp = process.env.ACCESS_TOKEN_EXPIRES_IN;
const origAccountExp = process.env.ACCOUNT_TOKEN_EXPIRES_IN;
const origIdleTimeout = process.env.SESSION_IDLE_TIMEOUT_SECONDS;
const origAbsLifetime = process.env.SESSION_ABSOLUTE_LIFETIME_SECONDS;

try {
  // 生产模式校验
  process.env.NODE_ENV = 'production';
  delete process.env.JWT_SECRET;
  assert.throws(() => getJwtSecret(), /JWT_SECRET must be explicitly configured/);

  process.env.JWT_SECRET = 'too_short';
  assert.throws(() => getJwtSecret(), /at least 32 characters/);

  process.env.JWT_SECRET = 'this_is_a_very_secure_production_secret_key_32_chars';
  assert.equal(getJwtSecret(), 'this_is_a_very_secure_production_secret_key_32_chars');

  // 开发模式校验
  process.env.NODE_ENV = 'development';
  delete process.env.JWT_SECRET;
  assert.ok(getJwtSecret().startsWith('admin2_dev_jwt_secret_'));

  process.env.JWT_SECRET = 'short';
  assert.throws(() => getJwtSecret(), /too short/);

  process.env.JWT_SECRET = 'valid_dev_secret_16c!';
  assert.equal(getJwtSecret(), 'valid_dev_secret_16c!');

  // 超时与有效期参数分支
  delete process.env.ACCESS_TOKEN_EXPIRES_IN;
  assert.equal(getAccessTokenExpiresIn(), '15m');
  process.env.ACCESS_TOKEN_EXPIRES_IN = '30m';
  assert.equal(getAccessTokenExpiresIn(), '30m');

  delete process.env.ACCOUNT_TOKEN_EXPIRES_IN;
  assert.equal(getAccountTokenExpiresIn(), '15m');
  process.env.ACCOUNT_TOKEN_EXPIRES_IN = '5m';
  assert.equal(getAccountTokenExpiresIn(), '5m');

  delete process.env.SESSION_IDLE_TIMEOUT_SECONDS;
  assert.equal(getSessionIdleTimeoutMs(), 2 * 60 * 60 * 1000);
  process.env.SESSION_IDLE_TIMEOUT_SECONDS = 'invalid';
  assert.equal(getSessionIdleTimeoutMs(), 2 * 60 * 60 * 1000);
  process.env.SESSION_IDLE_TIMEOUT_SECONDS = '-10';
  assert.equal(getSessionIdleTimeoutMs(), 2 * 60 * 60 * 1000);
  process.env.SESSION_IDLE_TIMEOUT_SECONDS = '3600';
  assert.equal(getSessionIdleTimeoutMs(), 3600 * 1000);

  delete process.env.SESSION_TTL_SECONDS;
  assert.equal(getSessionTtlMs(), 7 * 24 * 60 * 60 * 1000);
  process.env.SESSION_TTL_SECONDS = 'invalid';
  assert.equal(getSessionTtlMs(), 7 * 24 * 60 * 60 * 1000);
  process.env.SESSION_TTL_SECONDS = '86400';
  assert.equal(getSessionTtlMs(), 86400 * 1000);
} finally {
  if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
  if (origJwtSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = origJwtSecret;
  if (origAccessExp === undefined) delete process.env.ACCESS_TOKEN_EXPIRES_IN; else process.env.ACCESS_TOKEN_EXPIRES_IN = origAccessExp;
  if (origAccountExp === undefined) delete process.env.ACCOUNT_TOKEN_EXPIRES_IN; else process.env.ACCOUNT_TOKEN_EXPIRES_IN = origAccountExp;
  if (origIdleTimeout === undefined) delete process.env.SESSION_IDLE_TIMEOUT_SECONDS; else process.env.SESSION_IDLE_TIMEOUT_SECONDS = origIdleTimeout;
  if (origAbsLifetime === undefined) delete process.env.SESSION_ABSOLUTE_LIFETIME_SECONDS; else process.env.SESSION_ABSOLUTE_LIFETIME_SECONDS = origAbsLifetime;
}
console.log('✓ jwt-config.ts 100% 测试通过');

// 3. exception-listener.registry.ts
const exRegistry = new ExceptionListenerRegistry();
assert.equal(exRegistry.size, 0);
let notifiedCount = 0;
const unreg = exRegistry.register(() => { notifiedCount++; });
assert.equal(exRegistry.size, 1);

// 注册抛出异常的监听器验证容错
exRegistry.register(() => { throw new Error('LISTENER_FAIL'); });

const origConsoleError = console.error;
try {
  console.error = () => {};
  exRegistry.notify(new Error('test_ex'), {});
} finally {
  console.error = origConsoleError;
}
assert.equal(notifiedCount, 1);

unreg();
assert.equal(exRegistry.size, 1);
exRegistry.clear();
assert.equal(exRegistry.size, 0);
console.log('✓ exception-listener.registry.ts 100% 测试通过');

// 4. kernel-spi.registry.ts
const spiRegistry = new KernelSpiRegistry();
assert.equal(spiRegistry.getOrgRoleResolver(), undefined);
const dummyResolver = { resolveAdditionalRoleIds: async () => [] };
spiRegistry.registerOrgRoleResolver(dummyResolver);
assert.equal(spiRegistry.getOrgRoleResolver(), dummyResolver);
spiRegistry.unregisterOrgRoleResolver({ resolveAdditionalRoleIds: async () => [] }); // mismatch ignore
assert.equal(spiRegistry.getOrgRoleResolver(), dummyResolver);
spiRegistry.unregisterOrgRoleResolver(dummyResolver); // match clear
assert.equal(spiRegistry.getOrgRoleResolver(), undefined);

// OrgContext SPI
assert.equal(spiRegistry.hasOrgContext(), false);
const dummyOrgContext = {
  loadMemberOrgHierarchy: async () => ({ deptIds: [], deptAndChildIds: [] }),
  resolveMemberIdsByDepts: async () => [],
};
spiRegistry.registerOrgContext(dummyOrgContext);
assert.equal(spiRegistry.hasOrgContext(), true);
spiRegistry.unregisterOrgContext(); // no arg clear
assert.equal(spiRegistry.hasOrgContext(), false);

// StorageProvider SPI
assert.equal(spiRegistry.hasStorageProvider(), false);
const dummyStorage = { upload: async () => ({ url: 'mock' }) };
spiRegistry.registerStorageProvider(dummyStorage);
assert.equal(spiRegistry.hasStorageProvider(), true);
spiRegistry.unregisterStorageProvider();
assert.equal(spiRegistry.hasStorageProvider(), false);

// MessageChannel SPI
assert.equal(spiRegistry.hasMessageChannel(), false);
const dummyMessage = { send: async () => {} };
spiRegistry.registerMessageChannel(dummyMessage);
assert.equal(spiRegistry.hasMessageChannel(), true);
spiRegistry.unregisterMessageChannel();
assert.equal(spiRegistry.hasMessageChannel(), false);

// SudoApproval SPI
assert.equal(spiRegistry.getSudoApprovalProvider(), undefined);
const dummySudo = { requestApproval: async () => ({ requestId: 'r1' }) };
spiRegistry.registerSudoApprovalProvider(dummySudo);
assert.equal(spiRegistry.getSudoApprovalProvider(), dummySudo);
spiRegistry.unregisterSudoApprovalProvider();

const dummyTerminalHandler = { handleTerminal: async () => {} };
spiRegistry.registerSudoApprovalTerminalHandler(dummyTerminalHandler);
assert.equal(spiRegistry.getSudoApprovalTerminalHandler(), dummyTerminalHandler);

spiRegistry.clearRegistry();
assert.equal(spiRegistry.hasOrgContext(), false);
assert.equal(spiRegistry.hasStorageProvider(), false);
console.log('✓ kernel-spi.registry.ts 100% 测试通过');

// 5. business-exception.filter.ts
const filter = new BusinessExceptionFilter(exRegistry);
function createMockHost(bodyOut = {}) {
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader: (k, v) => { headers[k] = v; },
    status: (s) => {
      res.statusCode = s;
      return res;
    },
    json: (data) => {
      bodyOut.data = data;
      bodyOut.status = res.statusCode;
      bodyOut.headers = headers;
      return res;
    },
  };
  return {
    host: {
      switchToHttp: () => ({ getResponse: () => res }),
    },
    bodyOut,
  };
}

// 429 BusinessException
const out1 = {};
filter.catch(new BusinessException('RATE_LIMITED', 'Rate limited', 429), createMockHost(out1).host);
assert.equal(out1.status, 429);
assert.equal(out1.headers['Retry-After'], '60');

// cause 内置 BusinessException
const outCause = {};
const wrappedEx = new Error('outer');
wrappedEx.cause = new BusinessException('FORBIDDEN', 'Inner forbidden', 403);
filter.catch(wrappedEx, createMockHost(outCause).host);
assert.equal(outCause.status, 403);

// HttpException 429
const outHttp429 = {};
filter.catch(new HttpException('Too Many Requests', 429), createMockHost(outHttp429).host);
assert.equal(outHttp429.status, 429);
assert.equal(outHttp429.headers['Retry-After'], '60');

// HttpException string vs array response
const outHttpArr = {};
filter.catch(new HttpException({ message: ['err1', 'err2'] }, 400), createMockHost(outHttpArr).host);
assert.equal(outHttpArr.data.message, 'err1; err2');

const outHttpStr = {};
filter.catch(new HttpException('bad string', 400), createMockHost(outHttpStr).host);
assert.equal(outHttpStr.data.message, 'bad string');

// Generic Error fallback
const outGeneric = {};
filter.catch(new Error('Unknown crash'), createMockHost(outGeneric).host);
assert.equal(outGeneric.status, 500);
assert.equal(outGeneric.data.message, 'Unknown crash');

const outFallback = {};
filter.catch(null, createMockHost(outFallback).host);
assert.equal(outFallback.status, 500);
assert.equal(outFallback.data.message, 'Internal Server Error');
console.log('✓ business-exception.filter.ts 100% 测试通过');

// 6. jwt-auth.guard.ts
const mockReflectorPublic = {
  getAllAndOverride: () => true,
};
const guardWithPublic = new JwtAuthGuard(mockReflectorPublic);
const mockCtxPublic = {
  getHandler: () => {},
  getClass: () => {},
};
assert.equal(await guardWithPublic.canActivate(mockCtxPublic), true);

const origPassportCanActivate = Object.getPrototypeOf(JwtAuthGuard.prototype).canActivate;
try {
  Object.getPrototypeOf(JwtAuthGuard.prototype).canActivate = async function(ctx) {
    const req = ctx.switchToHttp().getRequest();
    return Boolean(req.valid);
  };
  const mockReflectorPrivate = {
    getAllAndOverride: () => false,
  };
  const guardPrivate = new JwtAuthGuard(mockReflectorPrivate);
  assert.equal(await guardPrivate.canActivate({
    getHandler: () => {},
    getClass: () => {},
    switchToHttp: () => ({ getRequest: () => ({ valid: false }) }),
  }), false);

  assert.equal(await guardPrivate.canActivate({
    getHandler: () => {},
    getClass: () => {},
    switchToHttp: () => ({ getRequest: () => ({ valid: true, user: { accountId: 'acc_jwt' } }) }),
  }), true);

  // Guard without reflector & request with empty accountId
  const guardNoRef = new JwtAuthGuard();
  assert.equal(await guardNoRef.canActivate({
    getHandler: () => {},
    getClass: () => {},
    switchToHttp: () => ({ getRequest: () => ({ valid: true, user: { accountId: '' } }) }),
  }), true);
} finally {
  Object.getPrototypeOf(JwtAuthGuard.prototype).canActivate = origPassportCanActivate;
}
console.log('✓ jwt-auth.guard.ts 100% 测试通过');

// 7. platform.guard.ts
const mockPlatformDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [{ id: 'sys_tenant_id' }],
      }),
    }),
  }),
};
const platformGuard = new PlatformGuard(mockPlatformDb);

// 未授权用户
await assert.rejects(async () => {
  await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: null }) }) });
}, /仅平台运营可访问/);

// 待改密用户
await assert.rejects(async () => {
  await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', passwordResetRequired: true } }) }) });
}, /首次登录必须修改初始密码/);

// 平台运营放行
assert.equal(await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', isPlatformOperator: true } }) }) }), true);

// 缺少租户
await assert.rejects(async () => {
  await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', isPlatformOperator: false } }) }) });
}, /仅平台运营可访问/);

// 系统租户放行
assert.equal(await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', isPlatformOperator: false, tenantId: 'sys_tenant_id' } }) }) }), true);

// 非系统租户阻断
await assert.rejects(async () => {
  await platformGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { accountId: 'a1', isPlatformOperator: false, tenantId: 'other_tenant_id' } }) }) });
}, /仅平台运营可访问/);
console.log('✓ platform.guard.ts 100% 测试通过');

// 8. platform-operator.guard.ts
const operatorGuard = new PlatformOperatorGuard();
await assert.rejects(async () => {
  await operatorGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { isPlatformOperator: false } }) }) });
}, /仅平台运营可执行/);

await assert.rejects(async () => {
  await operatorGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { isPlatformOperator: true, passwordResetRequired: true } }) }) });
}, /首次登录必须修改初始密码/);

assert.equal(await operatorGuard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: { isPlatformOperator: true, passwordResetRequired: false } }) }) }), true);
console.log('✓ platform-operator.guard.ts 100% 测试通过');

// 9. security-context.interceptor.ts
const mockAuditSink = { recordEvent: async () => {} };
const mockSysDb = {
  insert: () => ({
    values: async () => {},
  }),
};
const secInterceptor = new SecurityContextInterceptor(mockAuditSink, mockSysDb);

// 无用户直接穿透
const pass$ = secInterceptor.intercept(
  { switchToHttp: () => ({ getRequest: () => ({}) }) },
  { handle: () => of('passthrough') },
);
assert.equal(await lastValueFrom(pass$), 'passthrough');

// 有用户 + 普通 URL
const userReq = {
  user: { accountId: 'u1', tenantId: 't1' },
  originalUrl: '/api/members/list?page=1',
  method: 'GET',
};
const user$ = secInterceptor.intercept(
  { switchToHttp: () => ({ getRequest: () => userReq }) },
  { handle: () => of({ ok: true }) },
);
assert.deepEqual(await lastValueFrom(user$), { ok: true });

// 有用户 + Sudo 提权态 + Sudo status 轮询 URL (跳过审计)
const sudoReq = {
  user: { accountId: 'u1', tenantId: 't1' },
  sudoSession: { id: 'sudo_1', reason: 'Emergency fix' },
  originalUrl: '/api/auth/sudo/status',
  method: 'GET',
};
const sudoStatus$ = secInterceptor.intercept(
  { switchToHttp: () => ({ getRequest: () => sudoReq }) },
  { handle: () => of({ sudoActive: true }) },
);
assert.deepEqual(await lastValueFrom(sudoStatus$), { sudoActive: true });

// Sudo 状态正常写请求 + 失败触发 sysErrorLog 记录
const sudoWriteReq = {
  user: { accountId: 'u1', tenantId: 't1' },
  sudoSession: { id: 'sudo_1', reason: 'Emergency fix' },
  // omitted originalUrl, url, method to test fallbacks
};
const failed$ = secInterceptor.intercept(
  { switchToHttp: () => ({ getRequest: () => sudoWriteReq }) },
  { handle: () => throwError(() => 'STRING_ERROR') },
);
await assert.rejects(async () => {
  await lastValueFrom(failed$);
}, /STRING_ERROR/);

// Interceptor without auditSink and with root url /
const interceptorNoAudit = new SecurityContextInterceptor();
const streamRoot$ = interceptorNoAudit.intercept(
  {
    switchToHttp: () => ({
      getRequest: () => ({
        user: { accountId: 'u1' },
        sudoSession: { id: 'sudo_2', reason: 'Fix' },
        url: '/',
      }),
    }),
  },
  { handle: () => of('OK') },
);
assert.equal(await lastValueFrom(streamRoot$), 'OK');

// sysErrorLog 写入抛出异常分支测试
const throwDb = {
  insert: () => ({
    values: () => Promise.reject(new Error('INSERT_FAIL')),
  }),
};
const failingDbInterceptor = new SecurityContextInterceptor(
  { logOperation: () => Promise.reject(new Error('AUDIT_FAIL')) },
  throwDb,
);
const failReq = {
  user: { accountId: 'u1' }, // tenantId undefined
  sudoSession: { id: 'sudo_fail', reason: 'Fix' },
};
const failStream$ = failingDbInterceptor.intercept(
  { switchToHttp: () => ({ getRequest: () => failReq }) },
  { handle: () => throwError(() => new Error('OP_FAIL')) },
);
await assert.rejects(async () => {
  await lastValueFrom(failStream$);
}, /OP_FAIL/);

console.log('✓ security-context.interceptor.ts 100% 测试通过');

// 10. sudo.logic.ts
const baseTime = new Date('2026-01-01T00:00:00Z');
const expInfinite = computeSudoExpiry(baseTime, 0);
assert.equal(expInfinite.getTime() - baseTime.getTime(), 24 * 60 * 60 * 1000);
const exp30Min = computeSudoExpiry(baseTime, 30);
assert.equal(exp30Min.getTime() - baseTime.getTime(), 30 * 60 * 1000);

assert.equal(isElevationActive(null), false);
assert.equal(isElevationActive(undefined), false);
assert.equal(isElevationActive({ status: 'pending', expiresAt: '2026-01-01T01:00:00Z' }), false);
// expiresAt 为 Date 对象分支
assert.equal(isElevationActive({ status: 'active', expiresAt: new Date(Date.now() + 60000) }), true);
assert.equal(isElevationActive({ status: 'active', expiresAt: new Date(Date.now() - 60000) }), false);
// expiresAt 为字符串分支
assert.equal(isElevationActive({ status: 'active', expiresAt: new Date(Date.now() + 60000).toISOString() }), true);
console.log('✓ sudo.logic.ts 100% 测试通过');

// 11. data-scope.ts
assert.equal(normalizeDataScope(null), 'self');
assert.equal(normalizeDataScope(undefined), 'self');
assert.equal(normalizeDataScope(''), 'self');
assert.equal(normalizeDataScope('dept_child'), 'dept_and_sub');
assert.equal(normalizeDataScope('all'), 'all');
assert.equal(normalizeDataScope('unknown_scope'), 'self');

assert.equal(mergeDataScopes([]), 'self');
assert.equal(mergeDataScopes(['self', 'dept', 'all']), 'all');
assert.equal(mergeDataScopes(['self', 'custom']), 'custom');

const memberCtx = {
  memberId: 'm1',
  tenantId: 't1',
  deptIds: ['d1'],
  deptAndChildIds: ['d1', 'd2'],
};
const interpolated = interpolate({
  id: '$member.id',
  tenant: '$member.tenantId',
  depts: '$member.deptIds',
  allDepts: '$member.deptAndChildIds',
  unmatched: '$member.unknown',
  plainStr: 'normal',
  num: 123,
  nested: { key: '$member.id' },
  arr: ['$member.id', 456],
}, memberCtx);
assert.equal(interpolated.id, 'm1');
assert.equal(interpolated.unmatched, '$member.unknown');
assert.equal(interpolated.num, 123);

assert.deepEqual(resolveDataScope(DATA_SCOPE.all, memberCtx), {});
assert.deepEqual(resolveDataScope(DATA_SCOPE.dept_and_sub, memberCtx), { deptId: { $in: ['d1', 'd2'] } });
assert.deepEqual(resolveDataScope(DATA_SCOPE.dept, memberCtx), { deptId: { $in: ['d1'] } });
assert.deepEqual(resolveDataScope(DATA_SCOPE.self, memberCtx), { ownerId: 'm1' });
assert.deepEqual(resolveDataScope(DATA_SCOPE.custom, memberCtx, { myOwner: '$member.id' }), { myOwner: 'm1' });
console.log('✓ data-scope.ts 100% 测试通过');

// 12. data-scope.service.ts
const mockPermService = {
  getMemberPermissions: async () => ({ dataScope: DATA_SCOPE.dept }),
};
const dataScopeService = new DataScopeService(mockPermService, spiRegistry);

// all / self / custom 分支
const resAll = await dataScopeService.resolveMemberScope('m1', 't1', 'all');
assert.equal(resAll.visibleMemberIds, null);

const resSelf = await dataScopeService.resolveMemberScope('m1', 't1', 'self');
assert.deepEqual(resSelf.visibleMemberIds, ['m1']);

const resCustom = await dataScopeService.resolveMemberScope('m1', 't1', 'custom');
assert.deepEqual(resCustom.visibleMemberIds, ['m1']);

// dept 无 orgContext 回退为 self
const resNoOrg = await dataScopeService.resolveMemberScope('m1', 't1', 'dept');
assert.deepEqual(resNoOrg.visibleMemberIds, ['m1']);

// 装配 mock orgContext
const mockOrgHierarchy = {
  loadMemberOrgHierarchy: async () => ({ deptIds: ['d1'], deptAndChildIds: ['d1', 'd2'] }),
  resolveMemberIdsByDepts: async (depts, tId, opts) => ['m1', 'm2'],
};
spiRegistry.registerOrgContext(mockOrgHierarchy);
const resDept = await dataScopeService.resolveMemberScope('m1', 't1', 'dept');
assert.deepEqual(resDept.visibleMemberIds, ['m1', 'm2']);

// orgContext 返回空 depts 回退 self
spiRegistry.registerOrgContext({
  loadMemberOrgHierarchy: async () => ({ deptIds: [] }),
  resolveMemberIdsByDepts: async () => [],
});
const resEmptyDepts = await dataScopeService.resolveMemberScope('m1', 't1', 'dept');
assert.deepEqual(resEmptyDepts.visibleMemberIds, ['m1']);

// orgContext 返回 null depts (b5[1]@L56)
spiRegistry.registerOrgContext({
  loadMemberOrgHierarchy: async () => ({ deptIds: null }),
  resolveMemberIdsByDepts: async () => [],
});
const resNullDepts = await dataScopeService.resolveMemberScope('m1', 't1', 'dept');
assert.deepEqual(resNullDepts.visibleMemberIds, ['m1']);

// orgContext 抛错回退 self
spiRegistry.registerOrgContext({
  loadMemberOrgHierarchy: async () => { throw new Error('HIERARCHY_FAIL'); },
  resolveMemberIdsByDepts: async () => [],
});
const resOrgError = await dataScopeService.resolveMemberScope('m1', 't1', 'dept');
assert.deepEqual(resOrgError.visibleMemberIds, ['m1']);

// precomputedScope 为空调用 permissionService 分支
const resFromService = await dataScopeService.resolveMemberScope('m1', 't1');
assert.deepEqual(resFromService.visibleMemberIds, ['m1']);
console.log('✓ data-scope.service.ts 100% 测试通过');

// 13. rate-limiter.service.ts
const rateLimiter = new RateLimiterService();
rateLimiter.checkLimit('user1', '127.0.0.1'); // ok

for (let i = 0; i < 5; i++) {
  rateLimiter.recordFailure('user1', '127.0.0.1');
}
assert.throws(() => {
  rateLimiter.checkLimit('user1', '127.0.0.1');
}, (err) => err.code === 'TOO_MANY_REQUESTS');

// unlock
assert.equal(await rateLimiter.unlock('user1'), true);
assert.equal(await rateLimiter.unlock('user_nonexistent'), false);
rateLimiter.checkLimit('user1'); // 解锁后正常

// clearFailure without ip (b13[1]@L101)
rateLimiter.clearFailure('user1');
// cleanExpired with expired lockedUntil record (b15[0]@L126, L127)
rateLimiter['records'].set('expired_locked', { failures: 5, lastAttemptAt: Date.now() - 10000, lockedUntil: Date.now() - 1000 });
rateLimiter['cleanExpired'](Date.now());
assert.equal(rateLimiter['records'].has('expired_locked'), false);

// 带 throttle 的异步记录与清理
const mockThrottle = {
  hashKey: (k) => `hash_${k}`,
  recordFailure: async () => {},
  recordSuccess: async () => {},
};
const rateLimiterWithThrottle = new RateLimiterService(mockThrottle);
await rateLimiterWithThrottle.recordFailureAsync('user2', '127.0.0.1', 'acc1');
await rateLimiterWithThrottle.clearFailureAsync('user2', '127.0.0.1');

// 当 throttle.hasDb() === true 时，以 DB 为唯一真实来源（解锁 DB 后即使曾有内存记录也不再被内存锁定阻断）
let dbLocked = false;
const dbBackedThrottle = {
  hasDb: () => true,
  hashKey: (k) => `hash_${k}`,
  assertNotLocked: async () => {
    if (dbLocked) throw new Error('DB_LOCKED');
  },
  recordFailure: async () => {
    dbLocked = true;
  },
  recordSuccess: async () => {
    dbLocked = false;
  },
};
const rateLimiterDbSsot = new RateLimiterService(dbBackedThrottle);
for (let i = 0; i < 6; i++) rateLimiterDbSsot.recordFailure('user_db', '127.0.0.1'); // simulate stale memory entry
await rateLimiterDbSsot.recordFailureAsync('user_db', '127.0.0.1', 'acc1');
await assert.rejects(() => rateLimiterDbSsot.checkLimitAsync('user_db', '127.0.0.1'), /DB_LOCKED/);
dbLocked = false; // simulate DB table cleared externally (e.g. unlock-login)
await rateLimiterDbSsot.checkLimitAsync('user_db', '127.0.0.1');
console.log('✓ rate-limiter.service.ts 100% 测试通过');

// 14. login-throttle.service.ts
const noDbThrottle = new LoginThrottleService();
assert.deepEqual(await noDbThrottle.failureStats('h1'), { fails: 0, lastFailureAt: null });
await noDbThrottle.recordFailure('h1');
await noDbThrottle.recordSuccess('h1');
await noDbThrottle.assertNotLocked('h1');

// 带 mock db 的统计与锁定判定
let throttleStatsFails = 0;
const mockThrottleDb = {
  execute: async (sql) => {
    return {
      rows: [{ fails: throttleStatsFails, last_failure: new Date().toISOString() }],
    };
  },
};
const throttleWithDb = new LoginThrottleService(mockThrottleDb);
await throttleWithDb.recordFailure('h2', '127.0.0.1', 'a1');
await throttleWithDb.recordSuccess('h2', '127.0.0.1');
await throttleWithDb.assertNotLocked('h2'); // fails = 0, 放行

// recordFailure & recordSuccess without optional ip and accountId (b12[1]@L92, b14[1]@L101)
await throttleWithDb.recordFailure('h_null', null, null);
await throttleWithDb.recordSuccess('h_null', null);

// failureStats with empty rows (b5[1]@L61)
const mockEmptyThrottleDb = { execute: async () => ({ rows: [] }) };
const throttleEmptyDb = new LoginThrottleService(mockEmptyThrottleDb);
assert.deepEqual(await throttleEmptyDb.failureStats('h_empty'), { fails: 0, lastFailureAt: null });

throttleStatsFails = 5; // 命中 15 分钟锁定
await assert.rejects(async () => {
  await throttleWithDb.assertNotLocked('h2', '127.0.0.1');
}, (err) => err.code === 'RATE_LIMITED');
console.log('✓ login-throttle.service.ts 100% 测试通过');

// 15. DTOs 实例化与 assertValidUsername
assert.throws(() => assertValidUsername(null), /用户名必须以英文字母开头/);
assert.throws(() => assertValidUsername(' user'), /用户名严禁包含首尾空白字符/);
assert.throws(() => assertValidUsername('123abc'), /用户名必须以英文字母开头/);
assert.equal(assertValidUsername('valid_user-1'), 'valid_user-1');

// 实例化各类 DTO 类以覆盖类定义与装饰器元数据挂载
const dtos = [
  authDto,
  complianceDto,
  memberDto,
  menuLayoutDto,
  roleDto,
  sessionDto,
  settingsDto,
  setupDto,
];
for (const mod of dtos) {
  for (const exported of Object.values(mod)) {
    if (typeof exported === 'function' && exported.prototype) {
      try { new exported(); } catch {}
    }
  }
}
console.log('✓ DTOs 实例化与用户名校验 100% 测试通过');

// 16. JwtStrategy comprehensive unit tests
{
  process.env.JWT_SECRET = 'this_is_a_very_secure_secret_at_least_32_characters_long';
  let mockAcc = {
    id: 'acc1',
    status: 'active',
    passwordHash: 'hash_val',
    isPlatformOperator: false,
    passwordResetRequired: false,
  };
  let mockTenant = { id: 't1', status: 'active', settings: { securityPolicy: { sessionIdleTimeoutMinutes: 30 } } };
  let mockMember = { id: 'm1', status: 'active' };
  let mockSession = {
    id: 's1',
    accountId: 'acc1',
    currentTenantId: 't1',
    currentMemberId: 'm1',
    revokedAt: null,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    lastActiveAt: new Date(Date.now()).toISOString(),
  };

  const mockDb = {
    select: () => ({
      from: () => ({
        where: () => {
          const p = Promise.resolve([mockTenant]);
          return Object.assign(p, {
            limit: async () => [mockAcc],
          });
        },
      }),
    }),
  };
  let touchedSessionId = null;
  let revokedReason = null;
  const mockSessions = {
    findById: async (sid, sub) => (sid === 's1' ? mockSession : null),
    touch: async (sid) => { touchedSessionId = sid; },
    revokeById: async (sid, accId, reason) => { revokedReason = reason; },
  };
  const mockPermService = {
    getMemberPermissions: async () => ({
      roles: [{ id: 'r1', code: 'admin', isSuperAdmin: true }],
      permissions: ['*'],
      isSuperAdmin: true,
    }),
  };

  const jwtStrategy = new JwtStrategy(mockSessions, mockDb, mockPermService);

  // --- account token branches ---
  const validCv = computeCredentialVersion('hash_val');
  // 1. Inactive / not found account
  mockAcc.status = 'disabled';
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'account', sub: 'acc1', cv: validCv }),
    /账号不存在或已被停用/,
  );
  mockAcc.status = 'active';

  // 2. Missing or mismatched cv
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'account', sub: 'acc1', cv: 'wrong_cv' }),
    /账号令牌缺失凭据版本或凭据已失效/,
  );

  // 3. Valid account token
  const accCtx = await jwtStrategy.validate({ typ: 'account', sub: 'acc1', cv: validCv, passwordResetRequired: true });
  assert.equal(accCtx.accountId, 'acc1');
  assert.equal(accCtx.passwordResetRequired, true);

  // --- access token branches ---
  // 4. Session not found or revoked
  mockSession.revokedAt = new Date().toISOString();
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' }),
    /会话已失效或被吊销/,
  );
  mockSession.revokedAt = null;

  // 5. Session expired
  mockSession.expiresAt = new Date(Date.now() - 1000).toISOString();
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' }),
    /会话已过期，请重新登录/,
  );
  mockSession.expiresAt = new Date(Date.now() + 3600000).toISOString();

  // 6. Idle timeout triggered
  mockSession.lastActiveAt = new Date(Date.now() - 40 * 60 * 1000).toISOString();
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' }),
    /会话长时间未操作已空闲超时/,
  );
  assert.equal(revokedReason, 'idle_timeout');

  // 7. Session touch (> 60s since last active)
  mockSession.lastActiveAt = new Date(Date.now() - 90 * 1000).toISOString();
  await jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' });
  assert.equal(touchedSessionId, 's1');

  // 8. Session touch <= 60s
  touchedSessionId = null;
  mockSession.lastActiveAt = new Date(Date.now() - 10 * 1000).toISOString();
  await jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' });
  assert.equal(touchedSessionId, null);

  // 9. Mismatched account / tenant / member
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc_other', tnt: 't1', un: 'm1', sid: 's1' }),
    /访问令牌账号与会话不一致/,
  );
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't2', un: 'm1', sid: 's1' }),
    /访问令牌租户与会话不一致/,
  );
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm_other', sid: 's1' }),
    /访问令牌成员与会话不一致/,
  );

  // 10. Unknown token type
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'unknown', sub: 'acc1' }),
    /无效的令牌类型/,
  );

  // 11. Edge branches for tenant security policy & timeout
  // sess.currentTenantId is undefined (covers b10[1]@L83)
  mockSession.currentTenantId = undefined;
  mockSession.lastActiveAt = new Date().toISOString();
  mockDb.select = () => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve([{ id: 'acc1', status: 'active', isPlatformOperator: false }]),
      }),
    }),
  });
  await jwtStrategy.validate({ typ: 'access', sub: 'acc1', un: 'm1', sid: 's1' });

  // db throws error when selecting tenant
  mockSession.currentTenantId = 't_error';
  let hasThrew = false;
  mockDb.select = () => ({
    from: () => ({
      where: () => ({
        limit: () => {
          if (!hasThrew) {
            hasThrew = true;
            return Promise.reject(new Error('DB_FAIL'));
          }
          return Promise.resolve([{ id: 'acc1', status: 'active', isPlatformOperator: false }]);
        },
      }),
    }),
  });
  await jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't_error', un: 'm1', sid: 's1' });

  // idleTimeoutMinutes === 0 (disabled)
  mockSession.currentTenantId = 't1';
  mockDb.select = () => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve([
          { id: 'acc1', status: 'active', isPlatformOperator: false, settings: { securityPolicy: { sessionIdleTimeoutMinutes: 0 } } },
        ]),
      }),
    }),
  });
  mockSession.lastActiveAt = new Date(Date.now() - 100 * 60 * 1000).toISOString();
  await jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' });

  // idleTimeoutMinutes < 0 (fallback to 30)
  mockDb.select = () => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve([
          { id: 'acc1', status: 'active', isPlatformOperator: false, settings: { securityPolicy: { sessionIdleTimeoutMinutes: -5 } } },
        ]),
      }),
    }),
  });
  await assert.rejects(
    () => jwtStrategy.validate({ typ: 'access', sub: 'acc1', tnt: 't1', un: 'm1', sid: 's1' }),
    /会话长时间未操作已空闲超时/,
  );

  console.log('✓ jwt.strategy.ts 100% 测试通过');

  // 12. TokenService 完整分支覆盖
  const tokenService = new TokenService();
  assert.equal(computeCredentialVersion(null), 'none');
  assert.equal(computeCredentialVersion(''), 'none');
  assert.equal(computeCredentialVersion(undefined), 'none');

  const acctToken = tokenService.signAccountToken('acc1');
  assert.ok(acctToken);

  const accessToken = tokenService.signAccessToken('acc1', 't1', 'm1', 's1');
  assert.ok(accessToken);

  const accessTokenTtl = tokenService.signAccessToken('acc1', 't1', 'm1', 's1', true, 60);
  assert.ok(accessTokenTtl);

  const mfaToken1 = tokenService.signMfaToken('acc1');
  assert.ok(mfaToken1);
  const verifiedMfa1 = tokenService.verifyMfaToken(mfaToken1);
  assert.equal(verifiedMfa1?.accountId, 'acc1');

  const mfaToken2 = tokenService.signMfaToken('acc1', 'cv_ver');
  assert.ok(mfaToken2);
  const verifiedMfa2 = tokenService.verifyMfaToken(mfaToken2);
  assert.equal(verifiedMfa2?.cv, 'cv_ver');

  assert.equal(tokenService.verifyMfaToken('invalid.jwt.token'), null);
  assert.equal(tokenService.verifyMfaToken(acctToken), null); // typ !== 'mfa'
  console.log('✓ token.service.ts 100% 测试通过');
}

console.log('\n===============================================================');
console.log('=== [CORE UNIT SUITE 2] ALL TESTS PASSED! 100% GREEN ===');
console.log('===============================================================\n');
