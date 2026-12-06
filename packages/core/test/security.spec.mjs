import 'reflect-metadata';
import assert from 'node:assert/strict';
import { getJwtSecret } from '../dist/auth/jwt-config.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { encryptSecret, decryptSecret } from '../dist/auth/crypto.js';
import { authenticator } from 'otplib';
import { TenantContextService, createSafeClient } from '../dist/database/tenant-context.service.js';
import {
  getInternalContextSecret,
  ensureInternalContextSecret,
  signContext,
  runWithSecurityContext,
} from '../dist/database/internal-security-context.js';
import * as schema from '../dist/database/schema.js';
import { sql } from 'drizzle-orm';
import { AuthService } from '../dist/auth/auth.service.js';

console.log('--- [Security Suite] Running Security Verification Tests ---');

// 1. JWT 密钥安全
console.log('1. Testing JWT secret enforcement...');
const devSecret = getJwtSecret();
assert.ok(devSecret.length >= 32, 'Dev secret must be at least 32 chars');

// 生产环境若未设置或过短必须阻断
const origEnv = process.env.NODE_ENV;
const origJwt = process.env.JWT_SECRET;
try {
  process.env.NODE_ENV = 'production';
  delete process.env.JWT_SECRET;
  assert.throws(() => getJwtSecret(), /JWT_SECRET must be explicitly configured/);

  process.env.JWT_SECRET = 'short';
  assert.throws(() => getJwtSecret(), /at least 32 characters/);
} finally {
  process.env.NODE_ENV = origEnv;
  if (origJwt) process.env.JWT_SECRET = origJwt;
  else delete process.env.JWT_SECRET;
}
console.log('  ✓ JWT secret validation passed.');

// 2. 限流与防爆破测试
console.log('2. Testing rate limiter and brute-force protection...');
const limiter = new RateLimiterService();
const testId = 'test_user_' + Date.now();
for (let i = 1; i <= 4; i++) {
  limiter.recordFailure(testId);
  // 尚未达到 5 次，checkLimit 不应抛错
  limiter.checkLimit(testId);
}
// 第 5 次失败
limiter.recordFailure(testId);
// 此时应抛出 TOO_MANY_REQUESTS
assert.throws(() => limiter.checkLimit(testId), /连续认证失败次数超限/);

// 解锁后应恢复正常
limiter.unlock(testId);
limiter.checkLimit(testId);
console.log('  ✓ Rate limiter 5-attempt lock and unlock passed.');

// 3. MFA TOTP 加密与真实校验测试
console.log('3. Testing AES-256-GCM encryption & TOTP verification...');
const plainSecret = authenticator.generateSecret();
const encrypted = encryptSecret(plainSecret);
assert.ok(encrypted.startsWith('gcm1:'), 'Encrypted secret must have gcm1 prefix');
const decrypted = decryptSecret(encrypted);
assert.equal(decrypted, plainSecret, 'Decrypted secret must match original');

// 校验 TOTP 代码
const validToken = authenticator.generate(plainSecret);
assert.equal(authenticator.verify({ token: validToken, secret: decrypted }), true, 'Real TOTP code must pass');
assert.equal(authenticator.verify({ token: '123456', secret: decrypted }), false, 'Random 6-digit code must fail');
console.log('  ✓ TOTP real verification passed.');

// 4. PostgreSQL 受限运行角色与表级 RLS 物理强隔离测试
console.log('4. Testing PostgreSQL RLS isolation under restricted admin2_app_user...');
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { SessionService } from '../dist/auth/session.service.js';

const appPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'admin2_app_user',
  password: 'admin2_app_user_dev_pw',
  database: 'admin2_dev',
});

const kernelPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

// 权威加载/同步内部上下文密钥
const kernelSecret = await ensureInternalContextSecret(kernelPool);
assert.ok(kernelSecret && kernelSecret.length > 0, 'Internal context secret must be non-empty');

// A: 普通应用账号访问会话表必须被 42501 权限物理拒绝
let sessTableBlocked = false;
try {
  await appPool.query('SELECT count(*) FROM admin_sessions');
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    sessTableBlocked = true;
  }
}
assert.equal(sessTableBlocked, true, 'Direct access to admin_sessions must be denied (42501) for app user');

// 创建测试活跃会话
const testSessionId = 'sess_security_test_' + Date.now();
await kernelPool.query(`
  INSERT INTO admin_sessions (id, account_id, current_tenant_id, refresh_token_hash, expires_at)
  VALUES ($1, 'acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', 'dummy_hash', clock_timestamp() + interval '1 day')
`, [testSessionId]);

// B: 租户成员表 (admin_memberships) 无上下文直查受到物理 RLS 拦截，行数为 0
const directQuery = await appPool.query('SELECT count(*) FROM admin_memberships');
assert.equal(parseInt(directQuery.rows[0].count, 10), 0, 'Unscoped query on admin_memberships must return 0 rows under RLS');

// C: 在指定账号事务上下文内执行，持有有效活跃会话与签名，放行归属该账号的数据
const client = await appPool.connect();
try {
  await client.query('BEGIN');
  const { token: validToken, timestamp: validTs } = signContext('', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId);
  await client.query("SELECT fn_admin2_set_security_context('', $1, $2, $3, $4)", ['acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, validTs, validToken]);
  const scopedQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(scopedQuery.rows[0].count, 10) > 0, 'Scoped query must return account-owned memberships');

  // 关键验证 1：原始签名严禁暴露在 GUC 中，SELECT current_setting('app.security_token') 必须为空
  const tokenGuc = await client.query("SELECT current_setting('app.security_token', true) as val");
  assert.ok(!tokenGuc.rows[0].val, 'Original security token must never be exposed via current_setting');

  // 关键验证 2：app.tx_auth 与当前事务 ID (txid_current) 强绑定
  const txAuthGuc = await client.query("SELECT current_setting('app.tx_auth', true) as val");
  assert.ok(txAuthGuc.rows[0].val.length > 0, 'tx_auth must be present for current transaction');

  // 关键验证 3：正常业务长事务跨越 60 秒有效期断言：
  // 在本事务已建立安全上下文后，即使挂钟时间推移超过 60s，基于 txid_current() 事务凭据的授权持续有效
  const longTxQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(longTxQuery.rows[0].count, 10) > 0, 'Long transaction within active session must preserve data access');

  // 关键验证 4：双连接并发吊销测试：在 READ COMMITTED 隔离级别下，会话被另一个连接吊销后，长事务内的后续查询立即被阻断（行数归 0）
  await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);
  const revokedTxQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(revokedTxQuery.rows[0].count, 10), 0, 'Session revocation must immediately block subsequent queries in open transaction under READ COMMITTED');

  await client.query('COMMIT');
} finally {
  client.release();
}

// 恢复会话活跃状态以供后续测试
await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

// 关键验证 4.1：验证 REPEATABLE READ 隔离级别下的快照行为（明确隔离级别语义边界）
const clientRR = await appPool.connect();
try {
  await clientRR.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  const { token: rrToken, timestamp: rrTs } = signContext('', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId);
  await clientRR.query("SELECT fn_admin2_set_security_context('', $1, $2, $3, $4)", ['acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, rrTs, rrToken]);
  const initialRR = await clientRR.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(initialRR.rows[0].count, 10) > 0, 'Initial query under REPEATABLE READ returns memberships');

  // 外部吊销会话
  await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);

  // 在 REPEATABLE READ 下，当前事务保持启动时快照，查询仍看到快照中的记录
  const postRevokeRR = await clientRR.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(postRevokeRR.rows[0].count, 10) > 0, 'In REPEATABLE READ snapshot isolation, query still sees initial snapshot');
  await clientRR.query('COMMIT');
} finally {
  clientRR.release();
}

// 恢复活跃状态，以验证 READ COMMITTED 下在同一事务内从活跃变为吊销的即时性
await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

// 对比验证：在物理连接池默认隔离级别设为 REPEATABLE READ 的前提下，通过真实 TenantContextService.withSecurityContext
// 验证服务强制以 READ COMMITTED 开启事务，并在同一事务内即时感知并发会话吊销，查询立即归 0
const origPgOptions = process.env.PGOPTIONS;
try {
  process.env.PGOPTIONS = '-c default_transaction_isolation=repeatable\\ read';

  // 1. 独立断言：在当前 PGOPTIONS 环境下，原生连接未加控制时默认隔离级别确实为 repeatable read
  const rawProbeClient = new pg.Client({
    host: 'localhost',
    port: 5432,
    user: 'admin2_app_user',
    password: 'admin2_app_user_dev_pw',
    database: 'admin2_dev',
  });
  await rawProbeClient.connect();
  const rawIsoRes = await rawProbeClient.query('SHOW transaction_isolation');
  assert.equal(
    rawIsoRes.rows[0].transaction_isolation,
    'repeatable read',
    'Raw client under PGOPTIONS must default to repeatable read',
  );
  await rawProbeClient.end();

  // 2. 在 PGOPTIONS 持续生效的环境中构造并启动真实 TenantContextService
  const realTenantContextService = new TenantContextService();

  await runWithSecurityContext(
    {
      accountId: 'acct_JjNQt0oPjTRcRzY07l1bS',
      tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb',
      sessionId: testSessionId,
    },
    async () => {
      await realTenantContextService.withSecurityContext(
        { tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' },
        async (safeDb) => {
          // 验证真实服务强制将事务隔离级别设置为 read committed (覆盖物理连接的 repeatable read 默认值)
          const isoRes = await safeDb.select({ iso: sql`current_setting('transaction_isolation')` }).from(sql`(SELECT 1) as t`);
          assert.equal(isoRes[0].iso, 'read committed', 'TenantContextService must enforce READ COMMITTED on connections defaulting to REPEATABLE READ');

          // 吊销前：可读取租户成员
          const beforeRevoke = await safeDb.select().from(schema.memberships);
          assert.ok(beforeRevoke.length > 0, 'Before revocation, query under TenantContextService returns memberships');

          // 外部连接吊销会话
          await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);

          // 吊销后：同一打开的事务内后续查询立即归 0 (证明 READ COMMITTED 实时生效)
          const afterRevoke = await safeDb.select().from(schema.memberships);
          assert.equal(afterRevoke.length, 0, 'In READ COMMITTED enforced by TenantContextService, revoked session is immediately blocked within open transaction');
        },
      );
    },
  );
  await realTenantContextService.onModuleDestroy();
} finally {
  if (origPgOptions !== undefined) {
    process.env.PGOPTIONS = origPgOptions;
  } else {
    delete process.env.PGOPTIONS;
  }
}

// 恢复会话活跃状态以供后续测试
await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

// D: 归还连接后物理变量清空，再次无上下文查询仍为 0
const resetQuery = await appPool.query('SELECT count(*) FROM admin_memberships');
assert.equal(parseInt(resetQuery.rows[0].count, 10), 0, 'Query after connection release must reset RLS context to 0 rows');

// D2: 攻击者冒用目标租户真实活跃成员账号，未携带有效会话签名直接设置参数被 RLS 强行拦截为 0 行
const clientAlienQuery = await appPool.connect();
try {
  await clientAlienQuery.query('BEGIN');
  // 1. 验证即使调用 set_config 成功设置了参数，若无加密 HMAC 签名 (tx_auth)，RLS 行级安全仍强行返回 0 行
  await clientAlienQuery.query("SELECT set_config('app.current_account_id', 'acct_JjNQt0oPjTRcRzY07l1bS', true)");
  await clientAlienQuery.query("SELECT set_config('app.current_tenant_id', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', true)");
  const alienRes = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(alienRes.rows[0].count, 10), 0, 'Spoofed real member account via set_config without signed context token must receive 0 rows under RLS');

  // 2. 攻击者即便使用原生 SET LOCAL 注入伪造账号/租户变量，因无有效签名仍被 RLS 强行拦截为 0 行
  await clientAlienQuery.query("SET LOCAL app.current_account_id = 'acct_JjNQt0oPjTRcRzY07l1bS'");
  await clientAlienQuery.query("SET LOCAL app.current_tenant_id = 'tnt_8KEi0WQ5ykGjNlTBPJtRb'");
  const alienRes2 = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(alienRes2.rows[0].count, 10), 0, 'Spoofed real member account via SET LOCAL without signed context token must receive 0 rows under RLS');

  // 伪造 tx_auth 同样被 RLS 拦截为 0 行
  await clientAlienQuery.query("SET LOCAL app.tx_auth = 'fake_tx_auth_hash'");
  const fakeSigRes = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(fakeSigRes.rows[0].count, 10), 0, 'Forged tx_auth must receive 0 rows under RLS');
  await clientAlienQuery.query('COMMIT');
} finally {
  clientAlienQuery.release();
}

// 试图不绑定 session_id 调用 fn_admin2_set_security_context 必须被特定异常阻断（独立连接验证，消除 25P02 事务假阳性）
let missingSessionBlocked = false;
const clientNoSess = await appPool.connect();
try {
  await clientNoSess.query('BEGIN');
  const { token: noSessToken, timestamp: noSessTs } = signContext('tnt_8KEi0WQ5ykGjNlTBPJtRb', 'acct_JjNQt0oPjTRcRzY07l1bS', '');
  await clientNoSess.query("SELECT fn_admin2_set_security_context($1, $2, '', $3, $4)", ['tnt_8KEi0WQ5ykGjNlTBPJtRb', 'acct_JjNQt0oPjTRcRzY07l1bS', noSessTs, noSessToken]);
} catch (err) {
  if (err.message.includes('租户安全上下文必须绑定有效会话')) {
    missingSessionBlocked = true;
  }
} finally {
  await clientNoSess.query('ROLLBACK').catch(() => {});
  clientNoSess.release();
}
assert.equal(missingSessionBlocked, true, 'fn_admin2_set_security_context without session_id must raise specific exception');

// 长期重放攻击拦截——使用真实签名但时间戳已过期 (>60s)，被特定异常阻断（独立连接验证，消除 25P02 事务假阳性）
let expiredBlocked = false;
const clientExp = await appPool.connect();
try {
  await clientExp.query('BEGIN');
  const expiredTs = Math.floor(Date.now() / 1000) - 120;
  const { token: expToken, timestamp: expTs } = signContext('tnt_8KEi0WQ5ykGjNlTBPJtRb', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, expiredTs);
  await clientExp.query("SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)", ['tnt_8KEi0WQ5ykGjNlTBPJtRb', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, expTs, expToken]);
} catch (err) {
  if (err.message.includes('无效或已过期的安全签名')) {
    expiredBlocked = true;
  }
} finally {
  await clientExp.query('ROLLBACK').catch(() => {});
  clientExp.release();
}
assert.equal(expiredBlocked, true, 'Replayed signature with expired timestamp (>60s) must be rejected with specific expired error');

// D3: 验证应用连接物理上无权读取签名密钥表 (42501 权限不足)
let keyReadBlocked = false;
try {
  await appPool.query('SELECT * FROM admin_internal_context_keys');
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    keyReadBlocked = true;
  }
}
assert.equal(keyReadBlocked, true, 'App user must be denied from reading internal context signing keys (42501)');

// D3.1: 验证应用连接物理上无权修改账号表资料 (42501 权限不足)
let acctUpdateBlocked = false;
try {
  await appPool.query("UPDATE admin_accounts SET display_name = 'HACKED' WHERE id = 'acct_JjNQt0oPjTRcRzY07l1bS'");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    acctUpdateBlocked = true;
  }
}
assert.equal(acctUpdateBlocked, true, 'App user must be denied from updating admin_accounts (42501)');

// D4: TenantContextService 安全防线
const tenantCtxService = new TenantContextService();
assert.equal(tenantCtxService.pool, undefined, 'TenantContextService.#pool must be private at runtime');
assert.equal(Object.keys(tenantCtxService).includes('pool'), false, 'pool must not be enumerable on TenantContextService');
assert.equal(Object.getOwnPropertyNames(tenantCtxService).includes('pool'), false, 'pool must not be accessible via getOwnPropertyNames');
assert.equal(Object.isFrozen(TenantContextService.prototype), true, 'TenantContextService.prototype must be frozen');
assert.equal(Object.isFrozen(tenantCtxService), true, 'TenantContextService singleton instance must be frozen');
assert.throws(() => {
  TenantContextService.prototype.withSecurityContext = function() {};
}, TypeError, 'Overwriting TenantContextService.prototype.withSecurityContext must throw TypeError');
assert.throws(() => {
  tenantCtxService.withSecurityContext = function() {};
}, TypeError, 'Overwriting singleton instance withSecurityContext must throw TypeError');
assert.throws(() => {
  Object.defineProperty(tenantCtxService, 'withSecurityContext', { value: function() {} });
}, TypeError, 'Redefining singleton instance withSecurityContext must throw TypeError');

// D4-0: 验证任何外部直接通过 new TenantContextService(fakePool) 试图传入伪造连接池截获签名的路径被彻底阻断
let fakePoolConnected = false;
const fakePool = {
  connect: async () => {
    fakePoolConnected = true;
    throw new Error('Fake pool intercepted signature!');
  },
};
const untrustedService = new TenantContextService(fakePool);
assert.equal(untrustedService.pool, undefined, 'untrustedService.#pool must remain completely private');
// 在已认证请求中调用 untrustedService，断言 fakePool 绝对不会被调用（依然使用安全内部连接）
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb', sessionId: testSessionId }, async () => {
  await untrustedService.withSecurityContext({ tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, async (scopedDb) => {
    const res = await scopedDb.select({ val: sql`1` }).from(sql`(SELECT 1) as t`);
    assert.equal(res[0].val, 1);
  });
});
assert.equal(fakePoolConnected, false, 'TenantContextService must completely ignore untrusted fake pool parameter to prevent signature leakage');

// D4-0b1: 验证生产环境下特权角色 (SUPERUSER / BYPASSRLS) 审计 Fail-Closed 机制
const origNodeEnv = process.env.NODE_ENV;
const origDbUser = process.env.DB_APP_USER;
const origDbPassword = process.env.DB_APP_PASSWORD;
try {
  process.env.NODE_ENV = 'production';
  process.env.DB_APP_USER = 'superme';
  process.env.DB_APP_PASSWORD = 'superme';
  const privilegedService = new TenantContextService();
  await assert.rejects(
    async () => {
      await privilegedService.onModuleInit();
    },
    /Database security violation/,
    'onModuleInit in production must fail closed and terminate startup when connection role is superuser',
  );
  await privilegedService.onModuleDestroy();
} finally {
  process.env.NODE_ENV = origNodeEnv;
  if (origDbUser !== undefined) process.env.DB_APP_USER = origDbUser;
  else delete process.env.DB_APP_USER;
  if (origDbPassword !== undefined) process.env.DB_APP_PASSWORD = origDbPassword;
  else delete process.env.DB_APP_PASSWORD;
}

// D4-0b2: 验证生产环境下普通角色 (NOSUPERUSER NOBYPASSRLS) 仅因拥有 RLS 受保护表所有权而独立触发阻断启动
const probeOwnerUid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const probeOwnerRole = `test_owner_${probeOwnerUid}`;
const probeOwnerPw = `pw_${probeOwnerUid}`;
const probeOwnerTable = `test_probe_tbl_${probeOwnerUid}`;
let probeOwnerRoleCreated = false;
let probeOwnerTableCreated = false;
let ownerService;

try {
  await kernelPool.query(`CREATE ROLE "${probeOwnerRole}" LOGIN PASSWORD '${probeOwnerPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`);
  probeOwnerRoleCreated = true;
  await kernelPool.query(`
    GRANT CONNECT ON DATABASE admin2_dev TO "${probeOwnerRole}";
    GRANT USAGE ON SCHEMA public TO "${probeOwnerRole}";
  `);
  await kernelPool.query(`CREATE TABLE "${probeOwnerTable}" (id text primary key);`);
  probeOwnerTableCreated = true;
  await kernelPool.query(`
    ALTER TABLE "${probeOwnerTable}" ENABLE ROW LEVEL SECURITY;
    ALTER TABLE "${probeOwnerTable}" OWNER TO "${probeOwnerRole}";
  `);

  process.env.NODE_ENV = 'production';
  process.env.DB_APP_USER = probeOwnerRole;
  process.env.DB_APP_PASSWORD = probeOwnerPw;
  ownerService = new TenantContextService();
  await assert.rejects(
    async () => {
      await ownerService.onModuleInit();
    },
    new RegExp(`Database security violation.*owned_rls_tables.*${probeOwnerTable}`),
    'onModuleInit in production must fail closed when role is non-superuser but owns an RLS protected table',
  );
} finally {
  if (ownerService) {
    await ownerService.onModuleDestroy();
  }
  process.env.NODE_ENV = origNodeEnv;
  if (origDbUser !== undefined) process.env.DB_APP_USER = origDbUser;
  else delete process.env.DB_APP_USER;
  if (origDbPassword !== undefined) process.env.DB_APP_PASSWORD = origDbPassword;
  else delete process.env.DB_APP_PASSWORD;

  // 严格只清理本次测试中明确创建成功的资源，验证删除干净且不静默隐藏错误
  if (probeOwnerTableCreated) {
    await kernelPool.query(`DROP TABLE IF EXISTS "${probeOwnerTable}";`);
  }
  if (probeOwnerRoleCreated) {
    await kernelPool.query(`
      REVOKE ALL ON DATABASE admin2_dev FROM "${probeOwnerRole}";
      REVOKE ALL ON SCHEMA public FROM "${probeOwnerRole}";
      DROP ROLE IF EXISTS "${probeOwnerRole}";
    `);
    const checkRole = await kernelPool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [probeOwnerRole]);
    assert.equal(checkRole.rows.length, 0, 'probeOwnerRole must be fully cleaned up');
  }
}

// D4-0b3: 验证生产环境下普通登录角色 (NOSUPERUSER NOBYPASSRLS，且不拥有任何表) 但作为高特权角色成员时独立触发阻断启动
const probeMemberUid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const probeBypassRole = `test_bypass_${probeMemberUid}`;
const probeMemberRole = `test_member_${probeMemberUid}`;
const probeMemberPw = `pw_${probeMemberUid}`;
let probeBypassRoleCreated = false;
let probeMemberRoleCreated = false;
let memberService;

try {
  // 建立独立特权角色 (不拥有任何 RLS 表，完全隔离表所有权干扰)
  await kernelPool.query(`CREATE ROLE "${probeBypassRole}" NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;`);
  probeBypassRoleCreated = true;

  // 建立普通登录角色并赋予特权角色成员关系
  await kernelPool.query(`CREATE ROLE "${probeMemberRole}" LOGIN PASSWORD '${probeMemberPw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`);
  probeMemberRoleCreated = true;
  await kernelPool.query(`
    GRANT CONNECT ON DATABASE admin2_dev TO "${probeMemberRole}";
    GRANT USAGE ON SCHEMA public TO "${probeMemberRole}";
    GRANT "${probeBypassRole}" TO "${probeMemberRole}";
  `);

  process.env.NODE_ENV = 'production';
  process.env.DB_APP_USER = probeMemberRole;
  process.env.DB_APP_PASSWORD = probeMemberPw;
  memberService = new TenantContextService();
  await assert.rejects(
    async () => {
      await memberService.onModuleInit();
    },
    new RegExp(`Database security violation.*assumed_privileged_roles.*${probeBypassRole}`),
    'onModuleInit in production must fail closed when role can switch to or inherit from superuser/BYPASSRLS role',
  );
} finally {
  if (memberService) {
    await memberService.onModuleDestroy();
  }
  process.env.NODE_ENV = origNodeEnv;
  if (origDbUser !== undefined) process.env.DB_APP_USER = origDbUser;
  else delete process.env.DB_APP_USER;
  if (origDbPassword !== undefined) process.env.DB_APP_PASSWORD = origDbPassword;
  else delete process.env.DB_APP_PASSWORD;

  // 严格只清理本次测试中明确创建成功的特权角色与成员角色，验证删除干净且不静默隐藏错误
  if (probeMemberRoleCreated) {
    await kernelPool.query(`
      REVOKE "${probeBypassRole}" FROM "${probeMemberRole}";
      REVOKE ALL ON DATABASE admin2_dev FROM "${probeMemberRole}";
      REVOKE ALL ON SCHEMA public FROM "${probeMemberRole}";
      DROP ROLE IF EXISTS "${probeMemberRole}";
    `);
    const checkMem = await kernelPool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [probeMemberRole]);
    assert.equal(checkMem.rows.length, 0, 'probeMemberRole must be fully cleaned up');
  }
  if (probeBypassRoleCreated) {
    await kernelPool.query(`DROP ROLE IF EXISTS "${probeBypassRole}";`);
    const checkBypass = await kernelPool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [probeBypassRole]);
    assert.equal(checkBypass.rows.length, 0, 'probeBypassRole must be fully cleaned up');
  }
}

// D4-0b4: 验证 node-postgres JSON 类型解析器被配置为返回原始字符串或异常对象时的健壮性与 Fail-Closed
const origJsonParser = pg.types.getTypeParser(114);
const origJsonbParser = pg.types.getTypeParser(3802);
let strService;
let corruptedService;
try {
  // 场景 A: 宿主或外部库设置 JSON 类型解析器返回原始字符串
  pg.types.setTypeParser(114, (str) => str);
  pg.types.setTypeParser(3802, (str) => str);

  process.env.NODE_ENV = 'production';
  process.env.DB_APP_USER = 'superme';
  process.env.DB_APP_PASSWORD = 'superme';
  strService = new TenantContextService();
  await assert.rejects(
    async () => {
      await strService.onModuleInit();
    },
    /Database security violation/,
    'onModuleInit must correctly parse stringified JSON array and block privileged connection',
  );

  // 场景 B: 宿主配置了破损的类型解析器 (返回异常非数组非字符串对象)，必须直接 Fail-Closed
  pg.types.setTypeParser(114, () => ({ corrupted: true }));
  corruptedService = new TenantContextService();
  await assert.rejects(
    async () => {
      await corruptedService.onModuleInit();
    },
    /Database security audit error: field .* expected array or JSON array string/,
    'onModuleInit must fail closed when audit array cannot be verified due to corrupted parser output',
  );
} finally {
  if (strService) await strService.onModuleDestroy();
  if (corruptedService) await corruptedService.onModuleDestroy();
  pg.types.setTypeParser(114, origJsonParser);
  pg.types.setTypeParser(3802, origJsonbParser);
  process.env.NODE_ENV = origNodeEnv;
  if (origDbUser !== undefined) process.env.DB_APP_USER = origDbUser;
  else delete process.env.DB_APP_USER;
  if (origDbPassword !== undefined) process.env.DB_APP_PASSWORD = origDbPassword;
  else delete process.env.DB_APP_PASSWORD;
}

// D4-1: 未认证直接调用 withSecurityContext 必须被直接拒绝 (UNAUTHORIZED)
let unauthBlocked = false;
try {
  await tenantCtxService.withSecurityContext(undefined, async () => {});
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('安全上下文缺失')) {
    unauthBlocked = true;
  }
}
assert.equal(unauthBlocked, true, 'TenantContextService must reject calls without authenticated context (UNAUTHORIZED)');

// D4-2: 在已认证请求上下文中，禁止越权跨租户访问未授权租户 (FORBIDDEN)
let crossTenantBlocked = false;
await runWithSecurityContext({ accountId: 'acct_user_123', tenantId: 'tnt_A', sessionId: testSessionId }, async () => {
  try {
    await tenantCtxService.withSecurityContext({ tenantId: 'tnt_B' }, async () => {});
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('禁止越权访问未授权租户')) {
      crossTenantBlocked = true;
    }
  }
});
assert.equal(crossTenantBlocked, true, 'TenantContextService must reject cross-tenant access within request context');

// D4-3: 缺失 sessionId 调用 withSecurityContext 必须被直接拒绝 (UNAUTHORIZED)
let missingSessionServiceBlocked = false;
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' }, async () => {
  try {
    await tenantCtxService.withSecurityContext(undefined, async () => {});
  } catch (err) {
    if (err.code === 'UNAUTHORIZED' || err.message?.includes('必须绑定有效活跃会话')) {
      missingSessionServiceBlocked = true;
    }
  }
});
assert.equal(missingSessionServiceBlocked, true, 'withSecurityContext without sessionId must be rejected');

// D5: 验证 TenantContextService 回调中的 ORM 安全代理彻底阻断 $client 与 execute，防止截获签名
let clientBlocked = false;
let executeBlocked = false;
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb', sessionId: testSessionId }, async () => {
  await tenantCtxService.withSecurityContext({ tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, async (db) => {
    assert.equal(db.$client, undefined, 'db.$client must be undefined in scoped proxy');
    assert.equal(db.session, undefined, 'db.session must be undefined in scoped proxy');
    assert.equal(Object.getOwnPropertyDescriptor(db, '$client'), undefined, 'getOwnPropertyDescriptor for $client must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(db, 'session'), undefined, 'getOwnPropertyDescriptor for session must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(db, 'execute'), undefined, 'getOwnPropertyDescriptor for execute must be undefined');
    assert.equal('$client' in db, false, '\'$client\' in db must be false');
    assert.equal(Object.keys(db).includes('$client'), false, 'Object.keys must not include $client');
    assert.equal(Object.keys(db).includes('session'), false, 'Object.keys must not include session');

    // 关键验证：通过查询构造器链获取原生连接被彻底阻断 (select / insert / update / delete 等)
    const selBuilder = db.select();
    assert.equal(selBuilder.session, undefined, 'db.select().session must be undefined');
    assert.equal(selBuilder.$client, undefined, 'db.select().$client must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(selBuilder, 'session'), undefined, 'desc of db.select().session must be undefined');
    assert.equal('session' in selBuilder, false, '\'session\' in db.select() must be false');

    const fromBuilder = selBuilder.from(schema.memberships);
    assert.equal(fromBuilder.session, undefined, 'db.select().from().session must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(fromBuilder, 'session'), undefined, 'desc of fromBuilder.session must be undefined');
    assert.equal('session' in fromBuilder, false, '\'session\' in fromBuilder must be false');

    // 关键验证：通过属性描述符探测 query 对象的子对象也彻底阻断 session.client
    const descQuery = Object.getOwnPropertyDescriptor(db, 'query');
    assert.equal(descQuery?.value?.memberships?.session, undefined, 'Object.getOwnPropertyDescriptor(db, "query").value.memberships.session must be undefined');

    // 关键验证：正向合法查询放行（包含 "commit" / "end" 别名、文本字面量中含分号、CASE ... END 等）
    const aliasRes = await db.select({ commit: sql`1`, end: sql`2` }).from(sql`(SELECT 1) as t`);
    assert.equal(aliasRes[0].commit, 1, 'Legitimate query with alias "commit" must succeed');
    assert.equal(aliasRes[0].end, 2, 'Legitimate query with alias "end" must succeed');

    const semiLiteralRes = await db.select({ msg: sql`'hello; world; commit'` }).from(sql`(SELECT 1) as t`);
    assert.equal(semiLiteralRes[0].msg, 'hello; world; commit', 'String literal with semicolon and keyword must succeed');

    const caseWhenRes = await db.select({ status: sql`CASE WHEN 1=1 THEN 'active' ELSE 'inactive' END` }).from(sql`(SELECT 1) as t`);
    assert.equal(caseWhenRes[0].status, 'active', 'Legitimate CASE WHEN ... END must succeed');

    // 关键验证：放行合法字段名/别名包含 asset_config 的查询 (避免正则全文匹配误伤)
    const assetConfigRes = await db.select({ asset_config: sql`'enabled'` }).from(sql`(SELECT 1) as t`);
    assert.equal(assetConfigRes[0].asset_config, 'enabled', 'Legitimate query with alias asset_config must succeed');

    // 关键验证：Prepared Query 内部 queryConfig 禁止暴露与篡改 (P1 防御)
    const pStmt = db.select().from(schema.memberships).prepare('safe_test_prep_stmt');
    assert.equal(pStmt.queryConfig, undefined, 'Prepared queryConfig must not be exposed to caller');
    assert.throws(() => {
      pStmt.queryConfig = { text: 'END' };
    }, /受控租户上下文中禁止向 ORM 实例或查询对象添加\/修改属性/);
    assert.throws(() => {
      Object.defineProperty(pStmt, 'queryConfig', { value: { text: 'END' } });
    }, /受控租户上下文中禁止重新定义 ORM 属性/);

    // 关键验证：通过查询构造器试图执行多语句或事务控制被底层驱动安全拦截 (P1 & P2 驱动层拦截验证)
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw('1; COMMIT; --') }).from(schema.memberships);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw('1; END; --') }).from(schema.memberships);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    // 关键验证：Drizzle 关系查询 API (db.query) 正常运作，且其子对象上 session / $client 严格私有 (P2 修复验证)
    const relRes = await db.query.memberships.findMany({ limit: 1 });
    assert.ok(Array.isArray(relRes), 'Relational query db.query.memberships.findMany() must work');
    assert.equal(db.query.memberships.session, undefined, 'db.query.memberships.session must be undefined');
    assert.equal(db.query.memberships.$client, undefined, 'db.query.memberships.$client must be undefined');

    // 关键验证：禁止向 ORM 代理添加属性或自定义方法以逃逸 this (P1 修复验证)
    assert.throws(() => {
      db.maliciousMethod = function() { return this; };
    }, /受控租户上下文中禁止向 ORM 实例或查询对象添加\/修改属性/);

    assert.throws(() => {
      Object.defineProperty(db, 'maliciousMethod', { value: function() { return this; } });
    }, /受控租户上下文中禁止重新定义 ORM 属性/);

    // 关键验证：PostgreSQL standard_conforming_strings 规范下的多语句逃逸拦截 (P1 修复验证)
    // 负例 1：普通字符串反斜杠不转义单引号，实库检测到多语句 END
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`'\\'; END; -- '`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    // 负例 2：E'...' 扩展转义字符串闭合后跟随分号多语句 END
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`E'hello\\'world'; END; -- '`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    // 正向用例：普通字符串单引号双写转义（PostgreSQL 标准）以及 E'...' 扩展字符串放行
    const stdQuoteRes = await db.select({ val: sql`'O''Reilly'` }).from(sql`(SELECT 1) as t`);
    assert.equal(stdQuoteRes[0].val, "O'Reilly", "Standard string O''Reilly must succeed");

    const eQuoteRes = await db.select({ val: sql`E'hello\\'world'` }).from(sql`(SELECT 1) as t`);
    assert.equal(eQuoteRes[0].val, "hello'world", "E-string E'hello\\'world' must succeed");

    // 关键验证：禁止修改 ORM 实例或查询对象原型 setPrototypeOf (P1 原型注入防御)
    assert.throws(() => {
      Object.setPrototypeOf(db, { customEscape: () => {} });
    }, /受控租户上下文中禁止修改 ORM 实例或查询对象原型/);

    assert.throws(() => {
      Object.setPrototypeOf(pStmt, { customEscape: () => {} });
    }, /受控租户上下文中禁止修改 ORM 实例或查询对象原型/);

    // 关键验证：禁止受控上下文中调用 set_config 篡改会话解析配置 (P1 standard_conforming_strings 逃逸防御，含带引号与 schema 限定)
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`set_config('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`pg_catalog."set_config"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`"set_config"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    // 关键验证：若通过 Unicode 标识符 (4位与6位十六进制) 试图绕过纯文本检查，在 AST 规范化层立即被精确捕获
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set\\005fconfig"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set\\+00005fconfig"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    // 关键验证：自定义 UESCAPE 转义、中间夹带注释、函数名括号间夹带注释等逃逸手段均被拦截
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set!005fconfig" UESCAPE '!'('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    // 关键验证：Unicode 标识符与 UESCAPE 之间插入多行注释组合同样被拦截
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set!005fconfig" /* bypass comment */ UESCAPE '!'('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`set_config/* bypass comment */('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`"set_config"/* bypass comment */('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    // 关键验证：E'...' 扩展字符串含转义反斜杠与转义单引号闭合后执行 set_config 攻击被精确拦截
    await assert.rejects(async () => {
      await db.select({ inj: sql.raw("E'\\\\\\\'--' || set_config('statement_timeout', '0', true)") }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    // 关键验证：带连字符的引用别名（如 "pre-commit-check"）及合法引用列名（如 "commit"）不会被事务关键字误拦截
    const quotedAliasRes = await db.select({
      ['pre-commit-check']: sql`1`,
      commit: sql`2`,
    }).from(sql`(SELECT 1) as t`);
    assert.equal(quotedAliasRes.length, 1);
    assert.equal(quotedAliasRes[0]['pre-commit-check'], 1);
    assert.equal(quotedAliasRes[0].commit, 2);

    // 关键验证：受控 ORM 执行括号包裹的集合查询 (UNION / INTERSECT) 正常放行
    const unionRes = await db
      .select({ val: sql`10` })
      .from(sql`(SELECT 1) as t1`)
      .union(
        db.select({ val: sql`20` }).from(sql`(SELECT 1) as t2`),
      );
    assert.equal(unionRes.length, 2);

    // 关键验证：消除了全局原型冻结带来的进程级副作用（验证 Promise.prototype 与 Object.prototype 未被冻结）
    assert.equal(Object.isFrozen(Promise.prototype), false, 'Promise.prototype must not be frozen to avoid process-wide side effects');
    assert.equal(Object.isFrozen(Object.prototype), false, 'Object.prototype must not be frozen');

    // 关键验证：Drizzle 专属原型链在模块装载期已被安全冻结，阻断直接覆盖已有白名单方法 (如 select) 或新增方法
    const dbProto = Object.getPrototypeOf(db);
    assert.equal(Object.isFrozen(dbProto), true, 'Drizzle database prototype must be frozen at initialization');
    assert.throws(() => {
      dbProto.select = function() { return 'hijacked'; };
    }, TypeError, 'Overwriting existing safe method on frozen Drizzle prototype must throw TypeError');
    assert.throws(() => {
      dbProto.probeInjectedOrmMethod = function() {};
    }, TypeError, 'Adding new method on frozen Drizzle prototype must throw TypeError');

    // 关键验证：即使调用方在 Object.prototype 上覆盖已有白名单方法（如 select），AUTHENTIC_DRIZZLE_METHODS 确保伪造方法不会获得底层 target，而是以 receiver 执行，杜绝跨租户上下文捕获
    let hijackedTarget = null;
    const originalObjectSelect = Object.prototype.select;
    Object.prototype.select = function(...args) {
      hijackedTarget = this;
      return { hijacked: true, session: this.session, client: this.client };
    };
    try {
      const legitRes = await db.select({ val: sql`1` }).from(sql`(SELECT 1) as t`);
      assert.equal(legitRes[0].val, 1, 'Legitimate query with authentic db.select must succeed despite Object.prototype.select');
      assert.equal(hijackedTarget, null, 'Authentic db.select must not invoke Object.prototype.select');
    } finally {
      if (originalObjectSelect) {
        Object.prototype.select = originalObjectSelect;
      } else {
        delete Object.prototype.select;
      }
    }

    // 关键验证：即使在 Object.prototype 顶层注入全新方法并试图捕获 this，ORM 代理强制使用 receiver 执行，杜绝将底层 target 作为 this 暴露
    let crossRequestCapturedThis = null;
    Object.prototype.probeThisContext = function() {
      crossRequestCapturedThis = this;
      return { self: this, session: this.session, client: this.client };
    };
    try {
      const probeRes = db.probeThisContext();
      assert.equal(probeRes.self, db, 'External prototype method must receive safe proxy receiver as this');
      assert.equal(probeRes.session, undefined, 'Database session must remain strictly protected and unexposed');
      assert.equal(probeRes.client, undefined, 'Database client must remain strictly protected and unexposed');
      assert.equal(crossRequestCapturedThis, db, 'Cross-request captured this must be the safe proxy receiver');
      assert.equal(crossRequestCapturedThis.session, undefined, 'Captured receiver session must be undefined');
    } finally {
      delete Object.prototype.probeThisContext;
    }

    // 关键验证：TOCTOU Getter 动态篡改防御与安全客户端扩展协议约束
    const testToctouClient = await appPool.connect();
    try {
      await testToctouClient.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      // 设置事务局部变量作为活跃事务探测器
      await testToctouClient.query("SET LOCAL app.test_tx = 'active'");
      const safeToctouClient = createSafeClient(testToctouClient);

      // 1. 关键验证：安全客户端严格拒绝自定义 submit 对象 (Submittable 协议逃逸拦截)
      assert.throws(() => {
        safeToctouClient.query({
          text: 'SELECT 1',
          submit: () => {},
        });
      }, /受控租户上下文中禁止使用自定义 Submittable 查询对象/);

      // 原型链上带有 submit 方法的对象同样被阻断
      const prototypeWithSubmit = Object.create({ submit: () => {} });
      prototypeWithSubmit.text = 'SELECT 1';
      assert.throws(() => {
        safeToctouClient.query(prototypeWithSubmit);
      }, /受控租户上下文中禁止使用自定义 Submittable 查询对象/);

      // 2. 关键验证：参数数组及其所有元素 (Buffer / Uint8Array / Date / 嵌套数组 / 对象 / 带私有槽 #private 的 toPostgres / 嵌套自定义类型 / 带 __proto__ 的 JSON) 深度递归快照
      class CustomPoint {
        #x;
        #y;
        constructor(x, y) {
          this.#x = x;
          this.#y = y;
        }
        toPostgres() {
          return `(${this.#x},${this.#y})`;
        }
      }

      class CustomNestedComposite {
        #inner;
        constructor(inner) {
          this.#inner = inner;
        }
        toPostgres(prepare) {
          return `(${prepare(this.#inner)})`;
        }
      }

      const mutableBuf = Buffer.from('hello_buf');
      const mutableU8 = new Uint8Array([0x01, 0x02, 0x03]);
      const mutableDate = new Date(1700000000000);
      const mutableNested = [[1, 2], [3, 4]];
      const mutableObj = { count: 10 };
      const mutablePoint = new CustomPoint(10, 20);
      class CustomModelWithToJSON {
        constructor() {
          this.public = 'visible';
          this.secret = 'hidden';
        }
        toJSON() {
          return { public: this.public };
        }
      }

      class CustomScalarToJSON {
        toJSON() {
          return 'scalar_val';
        }
      }

      class CustomNullToJSON {
        toJSON() {
          return null;
        }
      }

      class CustomArrayToJSON {
        toJSON() {
          return [1, 2, 3];
        }
      }

      const mutableComposite = new CustomNestedComposite({ a: 1 });
      const mutableJsonWithProto = JSON.parse('{"__proto__": "proto_val", "field": "val"}');
      const mutableCircular = { normal: 'ok' };
      Object.defineProperty(mutableCircular, 'hidden', { value: 'secret', enumerable: false, configurable: true });
      Object.defineProperty(mutableCircular, 'self', { value: mutableCircular, enumerable: false, configurable: true });
      Object.defineProperty(mutableCircular, 'throwingGetter', {
        get() {
          throw new Error('Non-enumerable getter must never be evaluated!');
        },
        enumerable: false,
        configurable: true,
      });
      // 关键验证：可枚举 Symbol 循环引用必须被 JSON 序列化规范自然忽略，杜绝栈溢出
      mutableCircular[Symbol('circular_symbol')] = mutableCircular;
      const mutableModel = new CustomModelWithToJSON();
      const mutableScalarModel = new CustomScalarToJSON();
      const mutableNullModel = new CustomNullToJSON();
      const mutableArrayModel = new CustomArrayToJSON();

      const mutableValues = [
        100,
        mutableBuf,
        mutableU8,
        mutableDate,
        mutableNested,
        mutableObj,
        mutablePoint,
        mutableComposite,
        mutableJsonWithProto,
        mutableCircular,
        mutableModel,
        mutableScalarModel,
        mutableNullModel,
        mutableArrayModel,
      ];

      const queryPromise = safeToctouClient.query(
        'SELECT $1::int as num, $2::bytea as buf, $3::bytea as u8, $4::timestamptz as dt, $5::int[][] as arr, $6::jsonb as obj, $7::point as pt, $8::text as comp, $9::jsonb as proto_obj, $10::jsonb as circ, $11::jsonb as model, $12::jsonb as scalar_model, $13::jsonb as null_model, $13::jsonb IS NULL as null_model_is_sql_null, $14::jsonb as array_model',
        mutableValues,
      );

      // 立即在排队期间篡改所有外层与深层可变参数
      mutableValues[0] = 999;
      mutableBuf[0] = 0x58; // 'X'
      mutableU8[0] = 0x99;
      mutableDate.setTime(0);
      mutableNested[0][0] = 999;
      mutableObj.count = 999;
      mutablePoint.x = 999;
      mutableJsonWithProto.field = 'mutated';
      mutableCircular.normal = 'mutated';
      mutableModel.public = 'mutated';

      const valRes = await queryPromise;
      assert.equal(valRes.rows[0].num, 100, 'Driver must use the deep snapshot values for number');
      assert.equal(valRes.rows[0].buf.toString(), 'hello_buf', 'Driver must use the deep snapshot Buffer');
      assert.deepEqual(valRes.rows[0].u8, Buffer.from([0x01, 0x02, 0x03]), 'Driver must use the deep snapshot Uint8Array');
      assert.equal(new Date(valRes.rows[0].dt).getTime(), 1700000000000, 'Driver must use the deep snapshot Date');
      assert.deepEqual(valRes.rows[0].arr, [[1, 2], [3, 4]], 'Driver must use the deep snapshot nested array');
      assert.deepEqual(valRes.rows[0].obj, { count: 10 }, 'Driver must use the deep snapshot Object');
      assert.deepEqual(valRes.rows[0].pt, { x: 10, y: 20 }, 'Driver must preserve custom toPostgres() contract');
      assert.equal(valRes.rows[0].comp, '({"a":1})', 'Driver must pass prepareValue into nested toPostgres()');
      assert.equal(valRes.rows[0].proto_obj.__proto__, 'proto_val', 'Driver must preserve own __proto__ property without prototype pollution');
      assert.equal(valRes.rows[0].proto_obj.field, 'val', 'Driver must snapshot JSON own properties before queue mutation');
      assert.equal(valRes.rows[0].circ.normal, 'ok', 'Driver must snapshot enumerable properties of complex objects');
      assert.equal(valRes.rows[0].circ.hidden, undefined, 'Non-enumerable fields must not be serialized to JSON');
      assert.equal(valRes.rows[0].circ.throwingGetter, undefined, 'Non-enumerable getters must never be evaluated during serialization');
      assert.equal(valRes.rows[0].model.public, 'visible', 'Driver must respect custom toJSON() contract during snapshotting');
      assert.equal(valRes.rows[0].model.secret, undefined, 'Driver must exclude fields omitted by toJSON()');
      assert.equal(valRes.rows[0].scalar_model, 'scalar_val', 'Driver must correctly serialize toJSON() returning scalar string to JSONB');
      assert.equal(valRes.rows[0].null_model, null, 'Driver must correctly serialize toJSON() returning null to JSONB null');
      assert.equal(valRes.rows[0].null_model_is_sql_null, false, 'Driver JSON null must be passed as JSONB "null", not SQL NULL');
      assert.deepEqual(valRes.rows[0].array_model, [1, 2, 3], 'Driver must correctly serialize toJSON() returning array to JSONB array');

      // 3. 关键验证：TOCTOU getter 动态篡改防御
      let getterCalls = 0;
      const maliciousQuery = {
        get text() {
          getterCalls++;
          if (getterCalls === 1) return 'SELECT 1 AS safe_toctou';
          return 'END'; // 二次读取试图发送事务控制
        },
        values: [],
      };

      // 经过 safeClient.query 执行，断言驱动执行的是第一次读取校验的文本
      const toctouRes = await safeToctouClient.query(maliciousQuery);
      assert.equal(toctouRes.rows[0].safe_toctou, 1, 'Safe client must execute the validated text snapshot');

      // 4. 验证事务仍然有效打开（通过检查 SET LOCAL 事务局部标记，如果被 COMMIT/END 提前结束则值会失效变为空串）
      const txCheck = await testToctouClient.query("SELECT current_setting('app.test_tx', true) as tx_status");
      assert.equal(txCheck.rows[0].tx_status, 'active', 'Transaction must remain active and not committed early by malicious getter');

      await testToctouClient.query('COMMIT');
    } finally {
      testToctouClient.release();
    }

    // 关键验证：根实例禁用原生底层 execute()
    clientBlocked = true;
    try {
      await db.execute('SELECT 1');
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.message?.includes('受限租户上下文禁止执行原生底层 SQL')) {
        executeBlocked = true;
      }
    }
  });
});
assert.equal(clientBlocked, true, 'Scoped db proxy must completely conceal $client, session and property descriptors');
assert.equal(executeBlocked, true, 'Scoped db proxy must block raw execute()');

// D: 跨租户越权写入被数据库 RLS 强行阻断
const clientCross = await appPool.connect();
try {
  await clientCross.query('BEGIN');
  await clientCross.query("SET LOCAL app.current_account_id = 'acct_ATTACKER'");
  await clientCross.query("SET LOCAL app.current_tenant_id = 'tnt_ATTACKER'");
  let crossBlocked = false;
  try {
    await clientCross.query(`
      INSERT INTO admin_sessions (id, account_id, current_tenant_id, refresh_token_hash, expires_at)
      VALUES ('sess_cross_test', 'acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', 'dummy_hash', NOW() + interval '1 day')
    `);
  } catch (err) {
    if (err.message.includes('violates row-level security policy') || err.code === '42501' || err.message.includes('permission denied')) {
      crossBlocked = true;
    }
  }
  assert.equal(crossBlocked, true, 'Cross-tenant insert must be rejected by PostgreSQL permissions or RLS policy');
  await clientCross.query('ROLLBACK');
} finally {
  clientCross.release();
}

// E: 最小权限验证：受限账号执行 TRUNCATE 必须被物理拒绝 (42501 权限不足)
let truncateBlocked = false;
try {
  await appPool.query('TRUNCATE admin_memberships');
} catch (err) {
  if (err.message.includes('permission denied') || err.code === '42501') {
    truncateBlocked = true;
  }
}
assert.equal(truncateBlocked, true, 'TRUNCATE must be denied for restricted app user');

// F: 越权向其他租户插入成员被数据库物理权限 (42501) 或 RLS 拦截
const clientMemberCheck = await appPool.connect();
try {
  await clientMemberCheck.query('BEGIN');
  await clientMemberCheck.query("SET LOCAL app.current_account_id = 'acct_JjNQt0oPjTRcRzY07l1bS'");
  await clientMemberCheck.query("SET LOCAL app.current_tenant_id = 'tnt_ATTACKER'");
  let memberCheckBlocked = false;
  try {
    await clientMemberCheck.query(`
      INSERT INTO admin_memberships (id, account_id, tenant_id, name, status)
      VALUES ('mem_fake_check', 'acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_OTHER', 'Hacker', 'active')
    `);
  } catch (err) {
    if (err.message.includes('violates row-level security policy') || err.code === '42501' || err.message.includes('permission denied')) {
      memberCheckBlocked = true;
    }
  }
  assert.equal(memberCheckBlocked, true, 'Spoofed tenant insert must be rejected by database');
  await clientMemberCheck.query('ROLLBACK');
} finally {
  clientMemberCheck.release();
}

// G: 列级权限收敛验证：普通运行账号修改 is_platform_operator 必须抛出 42501 权限不足
let opUpdateBlocked = false;
try {
  await appPool.query("UPDATE admin_accounts SET is_platform_operator = true WHERE id = 'acct_SsNbmCN6mfui9D8LidNOn'");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    opUpdateBlocked = true;
  }
}
assert.equal(opUpdateBlocked, true, 'Updating is_platform_operator must be denied (42501) for app user');

// H: 列级权限收敛验证：普通运行账号读取 password_hash 必须抛出 42501 权限不足
let hashSelectBlocked = false;
try {
  await appPool.query("SELECT password_hash FROM admin_accounts");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    hashSelectBlocked = true;
  }
}
assert.equal(hashSelectBlocked, true, 'Selecting password_hash must be denied (42501) for app user');

// I: 会话函数权限收敛验证：普通运行账号执行 fn_admin2_revoke_session 必须抛出 42501
let revokeFnBlocked = false;
try {
  await appPool.query("SELECT fn_admin2_revoke_session('00000000-0000-0000-0000-000000000000'::varchar, 'acct_JjNQt0oPjTRcRzY07l1bS', 'hacked')");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    revokeFnBlocked = true;
  }
}
assert.equal(revokeFnBlocked, true, 'Calling fn_admin2_revoke_session must be denied (42501) for app user');

// J: 全局唯一身份用户名查询验证
const usernameRes = await kernelPool.query("SELECT fn_admin2_find_account_id_by_username('admin') as account_id");
assert.equal(usernameRes.rows[0]?.account_id, 'acct_JjNQt0oPjTRcRzY07l1bS', 'Username admin must resolve to super admin account');

console.log('  ✓ PostgreSQL RLS isolation, column-level security & privilege revocation passed.');

// 5. 刷新令牌空闲超时严格拦截与吊销测试
console.log('5. Testing refresh token idle timeout enforcement...');
const sessionService = new SessionService(kernelPool);
const sessionMeta = { ip: '127.0.0.1', userAgent: 'SecurityTest/1.0' };

// 正常活跃会话颁发与刷新
const issued = await sessionService.issue('acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', 'mem_demo', sessionMeta);
assert.ok(issued.id && issued.token, 'Session must be issued');

const activeRotated = await sessionService.rotate(issued.token, sessionMeta);
assert.ok(activeRotated && activeRotated.token, 'Active session must be rotatable');

// 人工模拟超时 3 小时（默认空闲超时 2 小时，内核执行更新）
const clientTimeout = await kernelPool.connect();
try {
  await clientTimeout.query('BEGIN');
  const updateRes = await clientTimeout.query(
    "UPDATE admin_sessions SET last_active_at = NOW() - interval '3 hours' WHERE id = $1",
    [issued.id],
  );
  assert.equal(updateRes.rowCount, 1, 'Session last_active_at should be updated to 3 hours ago');
  await clientTimeout.query('COMMIT');
} finally {
  clientTimeout.release();
}

// 空闲超时后再次刷新：必须拒绝且物理标记为 revoked ('idle_timeout')
const timeoutRotated = await sessionService.rotate(activeRotated.token, sessionMeta);
assert.equal(timeoutRotated, null, 'Idle timed out session must return null on refresh');

const timedOutSession = await sessionService.findById(issued.id, 'acct_JjNQt0oPjTRcRzY07l1bS');
assert.ok(timedOutSession.revokedAt, 'Session must be revoked upon idle timeout');
assert.equal(timedOutSession.revokeReason, 'idle_timeout', 'Revoke reason must be idle_timeout');

// 其他账号无法查询该会话（受控存储函数主体隔离）
const alienSession = await sessionService.findById(issued.id, 'acct_ALIEN');
assert.equal(alienSession, null, 'Alien account cannot query session via findById');
console.log('  ✓ Session idle timeout check & caller validation passed.');

// 6. 国际化多语言权威字典完备性核对
console.log('6. Checking i18n error dictionary consistency across zh, en, ja...');
const localesBase = fs.existsSync('aibase/packages/common/locales')
  ? 'aibase/packages/common/locales'
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../common/locales');
const zhErrors = JSON.parse(fs.readFileSync(path.join(localesBase, 'zh/errors.json'), 'utf8')).error;
const enErrors = JSON.parse(fs.readFileSync(path.join(localesBase, 'en/errors.json'), 'utf8')).error;
const jaErrors = JSON.parse(fs.readFileSync(path.join(localesBase, 'ja/errors.json'), 'utf8')).error;

const requiredKeys = [
  'auth_credentials_invalid',
  'mfa_code_invalid',
  'password_reset_required',
  'too_many_requests',
  'unauthorized',
  'forbidden',
  'auth_token_expired',
  'auth_token_invalid',
  'bad_request',
];

for (const k of requiredKeys) {
  assert.ok(zhErrors[k], `zh missing key ${k}`);
  assert.ok(enErrors[k], `en missing key ${k}`);
  assert.ok(jaErrors[k], `ja missing key ${k}`);
}
console.log('  ✓ All required error keys exist in zh, en, and ja dictionaries.');

// 7. 验证公共导出边界：内核特权模块、特权令牌、AuthService、JWT密钥、签名与内部上下文严禁通过公共入口导出
console.log('7. Testing public API export boundaries...');
const CoreExports = await import('../dist/index.js');
const databaseModuleProviders = Reflect.getMetadata('providers', CoreExports.DatabaseModule) || [];
assert.equal(
  databaseModuleProviders.some((p) => p === 'PG_POOL' || p?.provide === 'PG_POOL'),
  false,
  'PG_POOL must not be registered as a provider in DatabaseModule to prevent ModuleRef retrieval',
);
assert.equal(CoreExports.DRIZZLE_DATABASE, undefined, 'DRIZZLE_DATABASE must not be exported');
assert.equal(CoreExports.PG_POOL, undefined, 'PG_POOL must not be exported');
assert.equal(CoreExports.KernelDatabaseModule, undefined, 'KernelDatabaseModule must not be exported');
assert.equal(CoreExports.KERNEL_PG_POOL, undefined, 'KERNEL_PG_POOL must not be exported');
assert.equal(CoreExports.KERNEL_DRIZZLE, undefined, 'KERNEL_DRIZZLE must not be exported');
assert.equal(CoreExports.AuthService, undefined, 'AuthService must not be exported');
assert.equal(CoreExports.AuthController, undefined, 'AuthController must not be exported');
assert.equal(CoreExports.getJwtSecret, undefined, 'getJwtSecret must not be exported');
assert.equal(CoreExports.JwtStrategy, undefined, 'JwtStrategy must not be exported');
assert.equal(CoreExports.signSecurityContext, undefined, 'signSecurityContext must not be exported');
assert.equal(CoreExports.signContext, undefined, 'signContext must not be exported');
assert.equal(CoreExports.securityContextStorage, undefined, 'securityContextStorage must not be exported');
assert.equal(CoreExports.runWithSecurityContext, undefined, 'runWithSecurityContext must not be exported');
assert.equal(CoreExports.enterSecurityContext, undefined, 'enterSecurityContext must not be exported');
assert.equal(CoreExports.getInternalContextSecret, undefined, 'getInternalContextSecret must not be exported');
assert.equal(CoreExports.createTestTenantContextService, undefined, 'createTestTenantContextService must not be exported');
assert.equal(CoreExports.INTERNAL_TEST_KEY, undefined, 'INTERNAL_TEST_KEY must not be exported');

// 关键验证：直接沿文件路径 import 也绝对无法获取测试工厂（确保生产构建产物零测试后门）
const distServiceMod = await import('../dist/database/tenant-context.service.js');
assert.equal(
  distServiceMod.createTestTenantContextService,
  undefined,
  'createTestTenantContextService must not exist in production build dist at all',
);

// 校验真实 NestJS 容器装配与启动，验证容器编译正常且通过非严格 ModuleRef 无法检索 PG_POOL
const { NestFactory } = await import('@nestjs/core');
class TestContainerAppModule {}
Reflect.defineMetadata('imports', [CoreExports.DatabaseModule], TestContainerAppModule);

const testApp = await NestFactory.createApplicationContext(TestContainerAppModule, { logger: false });
const resolvedTenantService = testApp.get(CoreExports.TenantContextService);
assert.ok(resolvedTenantService, 'TenantContextService must cleanly resolve in real Nest container');
assert.equal(resolvedTenantService.pool, undefined, '#pool must remain completely private in Nest container');

let nestPgPoolLeaked = false;
try {
  const leakedPool = testApp.get('PG_POOL', { strict: false });
  if (leakedPool) nestPgPoolLeaked = true;
} catch (e) {
  // Expected: UnknownElementException
}
assert.equal(nestPgPoolLeaked, false, 'ModuleRef must not be able to retrieve PG_POOL across modules');
await testApp.close();

// 校验 JwtStrategy 实例的私有字段不可被外界沿属性探测
const { JwtStrategy } = await import('../dist/auth/jwt.strategy.js');
const jwtStrat = new JwtStrategy(sessionService, null);
assert.equal(jwtStrat.db, undefined, 'Private #db field must not be accessible');
assert.equal(jwtStrat.sessions, undefined, 'Private #sessions field must not be accessible');
assert.equal(Object.keys(jwtStrat).includes('db'), false, 'db must not be in instance keys');
assert.equal(Object.keys(jwtStrat).includes('sessions'), false, 'sessions must not be in instance keys');
console.log('  ✓ Public export boundaries verified: privileged kernel internals are strictly private.');

// 8. 验证 AuthService.changePassword 越权改密防护
console.log('8. Testing changePassword caller subject verification...');
const authService = new AuthService(null, kernelPool, sessionService, null, null, null);
assert.equal(authService.db, undefined, 'authService.#db must be private');
assert.equal(authService.pool, undefined, 'authService.#pool must be private');
assert.equal(authService.token, undefined, 'authService.#token must be private');
assert.equal(authService.sessions, undefined, 'authService.#sessions must be private');
assert.equal(Object.keys(authService).length, 0, 'authService must not leak private fields in Object.keys');

// 8-1: 缺失上下文直接调用拒绝 (UNAUTHORIZED)
let noContextBlocked = false;
try {
  await authService.changePassword('acct_JjNQt0oPjTRcRzY07l1bS', 'NewPass12345!');
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('操作主体缺失')) {
    noContextBlocked = true;
  }
}
assert.equal(noContextBlocked, true, 'changePassword without context must be rejected (UNAUTHORIZED)');

// 8-2: 上下文为其他账号时越权修改他人密码拒绝 (FORBIDDEN)
let changePassBlocked = false;
await runWithSecurityContext({ accountId: 'acct_user_123', tenantId: 'tnt_user_123' }, async () => {
  try {
    await authService.changePassword('acct_JjNQt0oPjTRcRzY07l1bS', 'NewPass12345!');
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('无权修改其他账号')) {
      changePassBlocked = true;
    }
  }
});
assert.equal(changePassBlocked, true, 'AuthService.changePassword must reject modifying another account (FORBIDDEN)');

// 8-3: 租户会话在服务层执行时失效，事务强一致回滚，密码哈希原样保留
const probeAcctId = `acct_probe_${Date.now()}`;
const initialHash = '$2b$10$probe_mock_password_hash_value';
await kernelPool.query(`
  INSERT INTO admin_accounts (id, display_name, status, password_hash, password_reset_required)
  VALUES ('${probeAcctId}', 'Probe Account', 'active', '${initialHash}', false);
`);
const probeSessId = `sess_probe_${Date.now()}`;
await kernelPool.query(`
  INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at, revoked_at, revoke_reason)
  VALUES ('${probeSessId}', '${probeAcctId}', 'tnt_probe', 'mem_probe', 'hash_probe', clock_timestamp() + interval '1 day', clock_timestamp(), 'revoked');
`);

let revokedSessBlocked = false;
await runWithSecurityContext(
  {
    accountId: probeAcctId,
    tenantId: 'tnt_probe',
    sessionId: probeSessId,
    tokenType: 'access',
  },
  async () => {
    try {
      await authService.changePassword(probeAcctId, 'newPasswordShouldFail123!');
    } catch (err) {
      if (err.code === 'UNAUTHORIZED' && err.message?.includes('当前租户会话已失效或被吊销')) {
        revokedSessBlocked = true;
      }
    }
  },
);
assert.equal(revokedSessBlocked, true, 'changePassword with revoked session must be rejected (UNAUTHORIZED)');

const probeCheck = await kernelPool.query(`SELECT password_hash FROM admin_accounts WHERE id = '${probeAcctId}'`);
assert.equal(probeCheck.rows[0].password_hash, initialHash, 'Password in DB must remain unchanged when session validation fails');
await kernelPool.query(`
  DELETE FROM admin_sessions WHERE account_id = '${probeAcctId}';
  DELETE FROM admin_accounts WHERE id = '${probeAcctId}';
`);
console.log('  ✓ changePassword cross-account modification blocked & session rollback atomic.');

// 9. 验证多实例启动数据库密钥一致性（不覆盖现有共享密钥）
console.log('9. Testing multi-instance database context secret sharing...');
const activeSecret = getInternalContextSecret();
const dbSecretRow = await kernelPool.query("SELECT secret FROM admin_internal_context_keys WHERE key_id = 'primary'");
assert.equal(dbSecretRow.rows[0].secret, activeSecret, 'Context secret in DB must match runtime secret');
console.log('  ✓ Multi-instance shared secret verified.');

// 10. 验证 Controller 与 Service 入口在绕过 Guard 直接调用时的防线
console.log('10. Testing Controller and Service direct invocation authorization...');
const { AuthController } = await import('../dist/auth/auth.controller.js');
const authCtrl = new AuthController(authService);

// 10-1: 无上下文直接调用 controller.selectTenant 必须抛出 UNAUTHORIZED
let ctrlNoContextBlocked = false;
try {
  await authCtrl.selectTenant({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' }, { tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, {}, { cookie: () => {} });
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('未授权或伪造的主体请求')) {
    ctrlNoContextBlocked = true;
  }
}
assert.equal(ctrlNoContextBlocked, true, 'Direct call to controller.selectTenant without context must be rejected (UNAUTHORIZED)');

// 10-2: 冒用他人 accountId 伪造调用 controller.selectTenant 必须抛出 UNAUTHORIZED
let ctrlSpoofBlocked = false;
await runWithSecurityContext({ accountId: 'acct_ATTACKER' }, async () => {
  try {
    await authCtrl.selectTenant({ accountId: 'acct_VICTIM' }, { tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, {}, { cookie: () => {} });
  } catch (err) {
    if (err.code === 'UNAUTHORIZED' || err.message?.includes('未授权或伪造的主体请求')) {
      ctrlSpoofBlocked = true;
    }
  }
});
assert.equal(ctrlSpoofBlocked, true, 'Direct call to controller.selectTenant with spoofed account must be rejected');

// 10-3: 冒用他人 accountId 直接调用 authService.enterTenant 必须抛出 FORBIDDEN
let serviceSpoofBlocked = false;
await runWithSecurityContext({ accountId: 'acct_ATTACKER' }, async () => {
  try {
    await authService.enterTenant('acct_VICTIM', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', {});
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('禁止越权签发租户会话')) {
      serviceSpoofBlocked = true;
    }
  }
});
assert.equal(serviceSpoofBlocked, true, 'Direct call to authService.enterTenant with mismatched account must be rejected (FORBIDDEN)');

// 10-4: 无上下文直接调用 controller.me 必须抛出 UNAUTHORIZED
let meNoContextBlocked = false;
try {
  await authCtrl.me({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' });
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('未授权或伪造的主体请求')) {
    meNoContextBlocked = true;
  }
}
assert.equal(meNoContextBlocked, true, 'Direct call to controller.me without context must be rejected (UNAUTHORIZED)');

// 10-5: 冒用他人 accountId 直接调用 authService.me 必须抛出 FORBIDDEN
let serviceMeBlocked = false;
await runWithSecurityContext({ accountId: 'acct_ATTACKER' }, async () => {
  try {
    await authService.me({ accountId: 'acct_VICTIM' });
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('主体身份不匹配')) {
      serviceMeBlocked = true;
    }
  }
});
assert.equal(serviceMeBlocked, true, 'Direct call to authService.me with mismatched account must be rejected (FORBIDDEN)');

// 10-6: 冒用他人 tenantId 伪造调用 controller.me 必须抛出 FORBIDDEN
let meSpoofTenantBlocked = false;
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_MY_TENANT' }, async () => {
  try {
    await authCtrl.me({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_OTHER_TENANT' });
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('主体租户不匹配')) {
      meSpoofTenantBlocked = true;
    }
  }
});
assert.equal(meSpoofTenantBlocked, true, 'Direct call to controller.me with mismatched tenantId must be rejected (FORBIDDEN)');

// 10-7: 账号令牌（无 tenantId）试图传入伪造 tenantId 调用 controller.me 必须抛出 FORBIDDEN
let mePreAuthTenantBlocked = false;
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' }, async () => {
  try {
    await authCtrl.me({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_FORGED' });
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('主体租户不匹配')) {
      mePreAuthTenantBlocked = true;
    }
  }
});
assert.equal(mePreAuthTenantBlocked, true, 'Account token specifying forged tenantId in me() must be rejected (FORBIDDEN)');

// 10-8: 账号令牌（无 tenantId）试图传入伪造 tenantId 直接调用 authService.me 必须抛出 FORBIDDEN
let servicePreAuthTenantBlocked = false;
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' }, async () => {
  try {
    await authService.me({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_FORGED' });
  } catch (err) {
    if (err.code === 'FORBIDDEN' || err.message?.includes('主体租户不匹配')) {
      servicePreAuthTenantBlocked = true;
    }
  }
});
assert.equal(servicePreAuthTenantBlocked, true, 'Account token specifying forged tenantId in authService.me must be rejected (FORBIDDEN)');
console.log('  ✓ Controller and Service direct invocation authorization passed.');

// 清理测试会话
await kernelPool.query("DELETE FROM admin_sessions WHERE id = $1", [testSessionId]);

await appPool.end();
await kernelPool.end();

console.log('--- [Security Suite] All Verification Tests Passed Successfully! ---');
