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

console.log('1. Testing JWT secret enforcement...');
const devSecret = getJwtSecret();
assert.ok(devSecret.length >= 32, 'Dev secret must be at least 32 chars');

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

console.log('2. Testing rate limiter and brute-force protection...');
const limiter = new RateLimiterService();
const testId = 'test_user_' + Date.now();
for (let i = 1; i <= 4; i++) {
  limiter.recordFailure(testId);
  limiter.checkLimit(testId);
}
limiter.recordFailure(testId);
assert.throws(() => limiter.checkLimit(testId), /连续认证失败次数超限/);

limiter.unlock(testId);
limiter.checkLimit(testId);
console.log('  ✓ Rate limiter 5-attempt lock and unlock passed.');

console.log('3. Testing AES-256-GCM encryption & TOTP verification...');
const plainSecret = authenticator.generateSecret();
const encrypted = encryptSecret(plainSecret);
assert.ok(encrypted.startsWith('gcm1:'), 'Encrypted secret must have gcm1 prefix');
const decrypted = decryptSecret(encrypted);
assert.equal(decrypted, plainSecret, 'Decrypted secret must match original');

const validToken = authenticator.generate(plainSecret);
assert.equal(authenticator.verify({ token: validToken, secret: decrypted }), true, 'Real TOTP code must pass');
assert.equal(authenticator.verify({ token: '123456', secret: decrypted }), false, 'Random 6-digit code must fail');
console.log('  ✓ TOTP real verification passed.');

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

const kernelSecret = await ensureInternalContextSecret(kernelPool);
assert.ok(kernelSecret && kernelSecret.length > 0, 'Internal context secret must be non-empty');

let sessTableBlocked = false;
try {
  await appPool.query('SELECT count(*) FROM admin_sessions');
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    sessTableBlocked = true;
  }
}
assert.equal(sessTableBlocked, true, 'Direct access to admin_sessions must be denied (42501) for app user');

const testSessionId = 'sess_security_test_' + Date.now();
await kernelPool.query(`
  INSERT INTO admin_sessions (id, account_id, current_tenant_id, refresh_token_hash, expires_at)
  VALUES ($1, 'acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', 'dummy_hash', clock_timestamp() + interval '1 day')
`, [testSessionId]);

const directQuery = await appPool.query('SELECT count(*) FROM admin_memberships');
assert.equal(parseInt(directQuery.rows[0].count, 10), 0, 'Unscoped query on admin_memberships must return 0 rows under RLS');

const client = await appPool.connect();
try {
  await client.query('BEGIN');
  const { token: validToken, timestamp: validTs } = signContext('', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId);
  await client.query("SELECT fn_admin2_set_security_context('', $1, $2, $3, $4)", ['acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, validTs, validToken]);
  const scopedQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(scopedQuery.rows[0].count, 10) > 0, 'Scoped query must return account-owned memberships');

  const tokenGuc = await client.query("SELECT current_setting('app.security_token', true) as val");
  assert.ok(!tokenGuc.rows[0].val, 'Original security token must never be exposed via current_setting');

  const txAuthGuc = await client.query("SELECT current_setting('app.tx_auth', true) as val");
  assert.ok(txAuthGuc.rows[0].val.length > 0, 'tx_auth must be present for current transaction');

  const longTxQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(longTxQuery.rows[0].count, 10) > 0, 'Long transaction within active session must preserve data access');

  await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);
  const revokedTxQuery = await client.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(revokedTxQuery.rows[0].count, 10), 0, 'Session revocation must immediately block subsequent queries in open transaction under READ COMMITTED');

  await client.query('COMMIT');
} finally {
  client.release();
}

await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

const clientRR = await appPool.connect();
try {
  await clientRR.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  const { token: rrToken, timestamp: rrTs } = signContext('', 'acct_JjNQt0oPjTRcRzY07l1bS', testSessionId);
  await clientRR.query("SELECT fn_admin2_set_security_context('', $1, $2, $3, $4)", ['acct_JjNQt0oPjTRcRzY07l1bS', testSessionId, rrTs, rrToken]);
  const initialRR = await clientRR.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(initialRR.rows[0].count, 10) > 0, 'Initial query under REPEATABLE READ returns memberships');

  await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);

  const postRevokeRR = await clientRR.query('SELECT count(*) FROM admin_memberships');
  assert.ok(parseInt(postRevokeRR.rows[0].count, 10) > 0, 'In REPEATABLE READ snapshot isolation, query still sees initial snapshot');
  await clientRR.query('COMMIT');
} finally {
  clientRR.release();
}

await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

const origPgOptions = process.env.PGOPTIONS;
try {
  process.env.PGOPTIONS = '-c default_transaction_isolation=repeatable\\ read';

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
          const isoRes = await safeDb.select({ iso: sql`current_setting('transaction_isolation')` }).from(sql`(SELECT 1) as t`);
          assert.equal(isoRes[0].iso, 'read committed', 'TenantContextService must enforce READ COMMITTED on connections defaulting to REPEATABLE READ');

          const beforeRevoke = await safeDb.select().from(schema.memberships);
          assert.ok(beforeRevoke.length > 0, 'Before revocation, query under TenantContextService returns memberships');

          await kernelPool.query("UPDATE admin_sessions SET revoked_at = clock_timestamp() WHERE id = $1", [testSessionId]);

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

await kernelPool.query("UPDATE admin_sessions SET revoked_at = NULL WHERE id = $1", [testSessionId]);

const resetQuery = await appPool.query('SELECT count(*) FROM admin_memberships');
assert.equal(parseInt(resetQuery.rows[0].count, 10), 0, 'Query after connection release must reset RLS context to 0 rows');

const clientAlienQuery = await appPool.connect();
try {
  await clientAlienQuery.query('BEGIN');
  await clientAlienQuery.query("SELECT set_config('app.current_account_id', 'acct_JjNQt0oPjTRcRzY07l1bS', true)");
  await clientAlienQuery.query("SELECT set_config('app.current_tenant_id', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', true)");
  const alienRes = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(alienRes.rows[0].count, 10), 0, 'Spoofed real member account via set_config without signed context token must receive 0 rows under RLS');

  await clientAlienQuery.query("SET LOCAL app.current_account_id = 'acct_JjNQt0oPjTRcRzY07l1bS'");
  await clientAlienQuery.query("SET LOCAL app.current_tenant_id = 'tnt_8KEi0WQ5ykGjNlTBPJtRb'");
  const alienRes2 = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(alienRes2.rows[0].count, 10), 0, 'Spoofed real member account via SET LOCAL without signed context token must receive 0 rows under RLS');

  await clientAlienQuery.query("SET LOCAL app.tx_auth = 'fake_tx_auth_hash'");
  const fakeSigRes = await clientAlienQuery.query('SELECT count(*) FROM admin_memberships');
  assert.equal(parseInt(fakeSigRes.rows[0].count, 10), 0, 'Forged tx_auth must receive 0 rows under RLS');
  await clientAlienQuery.query('COMMIT');
} finally {
  clientAlienQuery.release();
}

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

let keyReadBlocked = false;
try {
  await appPool.query('SELECT * FROM admin_internal_context_keys');
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    keyReadBlocked = true;
  }
}
assert.equal(keyReadBlocked, true, 'App user must be denied from reading internal context signing keys (42501)');

let acctUpdateBlocked = false;
try {
  await appPool.query("UPDATE admin_accounts SET display_name = 'HACKED' WHERE id = 'acct_JjNQt0oPjTRcRzY07l1bS'");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    acctUpdateBlocked = true;
  }
}
assert.equal(acctUpdateBlocked, true, 'App user must be denied from updating admin_accounts (42501)');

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

let fakePoolConnected = false;
const fakePool = {
  connect: async () => {
    fakePoolConnected = true;
    throw new Error('Fake pool intercepted signature!');
  },
};
const untrustedService = new TenantContextService(fakePool);
assert.equal(untrustedService.pool, undefined, 'untrustedService.#pool must remain completely private');
await runWithSecurityContext({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS', tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb', sessionId: testSessionId }, async () => {
  await untrustedService.withSecurityContext({ tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, async (scopedDb) => {
    const res = await scopedDb.select({ val: sql`1` }).from(sql`(SELECT 1) as t`);
    assert.equal(res[0].val, 1);
  });
});
assert.equal(fakePoolConnected, false, 'TenantContextService must completely ignore untrusted fake pool parameter to prevent signature leakage');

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

const probeMemberUid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const probeBypassRole = `test_bypass_${probeMemberUid}`;
const probeMemberRole = `test_member_${probeMemberUid}`;
const probeMemberPw = `pw_${probeMemberUid}`;
let probeBypassRoleCreated = false;
let probeMemberRoleCreated = false;
let memberService;

try {
  await kernelPool.query(`CREATE ROLE "${probeBypassRole}" NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;`);
  probeBypassRoleCreated = true;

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

const origJsonParser = pg.types.getTypeParser(114);
const origJsonbParser = pg.types.getTypeParser(3802);
let strService;
let corruptedService;
try {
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

let unauthBlocked = false;
try {
  await tenantCtxService.withSecurityContext(undefined, async () => {});
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('安全上下文缺失')) {
    unauthBlocked = true;
  }
}
assert.equal(unauthBlocked, true, 'TenantContextService must reject calls without authenticated context (UNAUTHORIZED)');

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

    const selBuilder = db.select();
    assert.equal(selBuilder.session, undefined, 'db.select().session must be undefined');
    assert.equal(selBuilder.$client, undefined, 'db.select().$client must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(selBuilder, 'session'), undefined, 'desc of db.select().session must be undefined');
    assert.equal('session' in selBuilder, false, '\'session\' in db.select() must be false');

    const fromBuilder = selBuilder.from(schema.memberships);
    assert.equal(fromBuilder.session, undefined, 'db.select().from().session must be undefined');
    assert.equal(Object.getOwnPropertyDescriptor(fromBuilder, 'session'), undefined, 'desc of fromBuilder.session must be undefined');
    assert.equal('session' in fromBuilder, false, '\'session\' in fromBuilder must be false');

    const descQuery = Object.getOwnPropertyDescriptor(db, 'query');
    assert.equal(descQuery?.value?.memberships?.session, undefined, 'Object.getOwnPropertyDescriptor(db, "query").value.memberships.session must be undefined');

    const aliasRes = await db.select({ commit: sql`1`, end: sql`2` }).from(sql`(SELECT 1) as t`);
    assert.equal(aliasRes[0].commit, 1, 'Legitimate query with alias "commit" must succeed');
    assert.equal(aliasRes[0].end, 2, 'Legitimate query with alias "end" must succeed');

    const semiLiteralRes = await db.select({ msg: sql`'hello; world; commit'` }).from(sql`(SELECT 1) as t`);
    assert.equal(semiLiteralRes[0].msg, 'hello; world; commit', 'String literal with semicolon and keyword must succeed');

    const caseWhenRes = await db.select({ status: sql`CASE WHEN 1=1 THEN 'active' ELSE 'inactive' END` }).from(sql`(SELECT 1) as t`);
    assert.equal(caseWhenRes[0].status, 'active', 'Legitimate CASE WHEN ... END must succeed');

    const assetConfigRes = await db.select({ asset_config: sql`'enabled'` }).from(sql`(SELECT 1) as t`);
    assert.equal(assetConfigRes[0].asset_config, 'enabled', 'Legitimate query with alias asset_config must succeed');

    const pStmt = db.select().from(schema.memberships).prepare('safe_test_prep_stmt');
    assert.equal(pStmt.queryConfig, undefined, 'Prepared queryConfig must not be exposed to caller');
    assert.throws(() => {
      pStmt.queryConfig = { text: 'END' };
    }, /受控租户上下文中禁止向 ORM 实例或查询对象添加\/修改属性/);
    assert.throws(() => {
      Object.defineProperty(pStmt, 'queryConfig', { value: { text: 'END' } });
    }, /受控租户上下文中禁止重新定义 ORM 属性/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw('1; COMMIT; --') }).from(schema.memberships);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw('1; END; --') }).from(schema.memberships);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    const relRes = await db.query.memberships.findMany({ limit: 1 });
    assert.ok(Array.isArray(relRes), 'Relational query db.query.memberships.findMany() must work');
    assert.equal(db.query.memberships.session, undefined, 'db.query.memberships.session must be undefined');
    assert.equal(db.query.memberships.$client, undefined, 'db.query.memberships.$client must be undefined');

    assert.throws(() => {
      db.maliciousMethod = function() { return this; };
    }, /受控租户上下文中禁止向 ORM 实例或查询对象添加\/修改属性/);

    assert.throws(() => {
      Object.defineProperty(db, 'maliciousMethod', { value: function() { return this; } });
    }, /受控租户上下文中禁止重新定义 ORM 属性/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`'\\'; END; -- '`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`E'hello\\'world'; END; -- '`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止执行多语句或包含分号的 SQL/);

    const stdQuoteRes = await db.select({ val: sql`'O''Reilly'` }).from(sql`(SELECT 1) as t`);
    assert.equal(stdQuoteRes[0].val, "O'Reilly", "Standard string O''Reilly must succeed");

    const eQuoteRes = await db.select({ val: sql`E'hello\\'world'` }).from(sql`(SELECT 1) as t`);
    assert.equal(eQuoteRes[0].val, "hello'world", "E-string E'hello\\'world' must succeed");

    assert.throws(() => {
      Object.setPrototypeOf(db, { customEscape: () => {} });
    }, /受控租户上下文中禁止修改 ORM 实例或查询对象原型/);

    assert.throws(() => {
      Object.setPrototypeOf(pStmt, { customEscape: () => {} });
    }, /受控租户上下文中禁止修改 ORM 实例或查询对象原型/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`set_config('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`pg_catalog."set_config"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`"set_config"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set\\005fconfig"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set\\+00005fconfig"('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set!005fconfig" UESCAPE '!'('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`U&"set!005fconfig" /* bypass comment */ UESCAPE '!'('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`set_config/* bypass comment */('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw(`"set_config"/* bypass comment */('standard_conforming_strings', 'off', true)`) }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    await assert.rejects(async () => {
      await db.select({ inj: sql.raw("E'\\\\\\\'--' || set_config('statement_timeout', '0', true)") }).from(sql`(SELECT 1) as t`);
    }, /受控租户上下文中禁止调用 set_config 篡改会话配置/);

    const quotedAliasRes = await db.select({
      ['pre-commit-check']: sql`1`,
      commit: sql`2`,
    }).from(sql`(SELECT 1) as t`);
    assert.equal(quotedAliasRes.length, 1);
    assert.equal(quotedAliasRes[0]['pre-commit-check'], 1);
    assert.equal(quotedAliasRes[0].commit, 2);

    const unionRes = await db
      .select({ val: sql`10` })
      .from(sql`(SELECT 1) as t1`)
      .union(
        db.select({ val: sql`20` }).from(sql`(SELECT 1) as t2`),
      );
    assert.equal(unionRes.length, 2);

    assert.equal(Object.isFrozen(Promise.prototype), false, 'Promise.prototype must not be frozen to avoid process-wide side effects');
    assert.equal(Object.isFrozen(Object.prototype), false, 'Object.prototype must not be frozen');

    const dbProto = Object.getPrototypeOf(db);
    assert.equal(Object.isFrozen(dbProto), true, 'Drizzle database prototype must be frozen at initialization');
    assert.throws(() => {
      dbProto.select = function() { return 'hijacked'; };
    }, TypeError, 'Overwriting existing safe method on frozen Drizzle prototype must throw TypeError');
    assert.throws(() => {
      dbProto.probeInjectedOrmMethod = function() {};
    }, TypeError, 'Adding new method on frozen Drizzle prototype must throw TypeError');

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

    const testToctouClient = await appPool.connect();
    try {
      await testToctouClient.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await testToctouClient.query("SET LOCAL app.test_tx = 'active'");
      const safeToctouClient = createSafeClient(testToctouClient);

      assert.throws(() => {
        safeToctouClient.query({
          text: 'SELECT 1',
          submit: () => {},
        });
      }, /受控租户上下文中禁止使用自定义 Submittable 查询对象/);

      const prototypeWithSubmit = Object.create({ submit: () => {} });
      prototypeWithSubmit.text = 'SELECT 1';
      assert.throws(() => {
        safeToctouClient.query(prototypeWithSubmit);
      }, /受控租户上下文中禁止使用自定义 Submittable 查询对象/);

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

      let getterCalls = 0;
      const maliciousQuery = {
        get text() {
          getterCalls++;
          if (getterCalls === 1) return 'SELECT 1 AS safe_toctou';
          return 'END';
        },
        values: [],
      };

      const toctouRes = await safeToctouClient.query(maliciousQuery);
      assert.equal(toctouRes.rows[0].safe_toctou, 1, 'Safe client must execute the validated text snapshot');

      const txCheck = await testToctouClient.query("SELECT current_setting('app.test_tx', true) as tx_status");
      assert.equal(txCheck.rows[0].tx_status, 'active', 'Transaction must remain active and not committed early by malicious getter');

      await testToctouClient.query('COMMIT');
    } finally {
      testToctouClient.release();
    }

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

let truncateBlocked = false;
try {
  await appPool.query('TRUNCATE admin_memberships');
} catch (err) {
  if (err.message.includes('permission denied') || err.code === '42501') {
    truncateBlocked = true;
  }
}
assert.equal(truncateBlocked, true, 'TRUNCATE must be denied for restricted app user');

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

let opUpdateBlocked = false;
try {
  await appPool.query("UPDATE admin_accounts SET is_platform_operator = true WHERE id = 'acct_SsNbmCN6mfui9D8LidNOn'");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    opUpdateBlocked = true;
  }
}
assert.equal(opUpdateBlocked, true, 'Updating is_platform_operator must be denied (42501) for app user');

let hashSelectBlocked = false;
try {
  await appPool.query("SELECT password_hash FROM admin_accounts");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    hashSelectBlocked = true;
  }
}
assert.equal(hashSelectBlocked, true, 'Selecting password_hash must be denied (42501) for app user');

let revokeFnBlocked = false;
try {
  await appPool.query("SELECT fn_admin2_revoke_session('00000000-0000-0000-0000-000000000000'::varchar, 'acct_JjNQt0oPjTRcRzY07l1bS', 'hacked')");
} catch (err) {
  if (err.code === '42501' || err.message.includes('permission denied')) {
    revokeFnBlocked = true;
  }
}
assert.equal(revokeFnBlocked, true, 'Calling fn_admin2_revoke_session must be denied (42501) for app user');

const usernameRes = await kernelPool.query("SELECT fn_admin2_find_account_id_by_username('admin') as account_id");
assert.equal(usernameRes.rows[0]?.account_id, 'acct_JjNQt0oPjTRcRzY07l1bS', 'Username admin must resolve to super admin account');

console.log('  ✓ PostgreSQL RLS isolation, column-level security & privilege revocation passed.');

console.log('5. Testing refresh token idle timeout enforcement...');
const sessionService = new SessionService(kernelPool);
const sessionMeta = { ip: '127.0.0.1', userAgent: 'SecurityTest/1.0' };

const issued = await sessionService.issue('acct_JjNQt0oPjTRcRzY07l1bS', 'tnt_8KEi0WQ5ykGjNlTBPJtRb', 'mem_demo', sessionMeta);
assert.ok(issued.id && issued.token, 'Session must be issued');

const activeRotated = await sessionService.rotate(issued.token, sessionMeta);
assert.ok(activeRotated && activeRotated.token, 'Active session must be rotatable');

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

const timeoutRotated = await sessionService.rotate(activeRotated.token, sessionMeta);
assert.equal(timeoutRotated, null, 'Idle timed out session must return null on refresh');

const timedOutSession = await sessionService.findById(issued.id, 'acct_JjNQt0oPjTRcRzY07l1bS');
assert.ok(timedOutSession.revokedAt, 'Session must be revoked upon idle timeout');
assert.equal(timedOutSession.revokeReason, 'idle_timeout', 'Revoke reason must be idle_timeout');

const alienSession = await sessionService.findById(issued.id, 'acct_ALIEN');
assert.equal(alienSession, null, 'Alien account cannot query session via findById');
console.log('  ✓ Session idle timeout check & caller validation passed.');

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

const distServiceMod = await import('../dist/database/tenant-context.service.js');
assert.equal(
  distServiceMod.createTestTenantContextService,
  undefined,
  'createTestTenantContextService must not exist in production build dist at all',
);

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

const { JwtStrategy } = await import('../dist/auth/jwt.strategy.js');
const jwtStrat = new JwtStrategy(sessionService, null);
assert.equal(jwtStrat.db, undefined, 'Private #db field must not be accessible');
assert.equal(jwtStrat.sessions, undefined, 'Private #sessions field must not be accessible');
assert.equal(Object.keys(jwtStrat).includes('db'), false, 'db must not be in instance keys');
assert.equal(Object.keys(jwtStrat).includes('sessions'), false, 'sessions must not be in instance keys');
console.log('  ✓ Public export boundaries verified: privileged kernel internals are strictly private.');

console.log('8. Testing changePassword caller subject verification...');
const authService = new AuthService(null, kernelPool, sessionService, null, null, null);
assert.equal(authService.db, undefined, 'authService.#db must be private');
assert.equal(authService.pool, undefined, 'authService.#pool must be private');
assert.equal(authService.token, undefined, 'authService.#token must be private');
assert.equal(authService.sessions, undefined, 'authService.#sessions must be private');
assert.equal(Object.keys(authService).length, 0, 'authService must not leak private fields in Object.keys');

let noContextBlocked = false;
try {
  await authService.changePassword('acct_JjNQt0oPjTRcRzY07l1bS', 'NewPass12345!');
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('操作主体缺失')) {
    noContextBlocked = true;
  }
}
assert.equal(noContextBlocked, true, 'changePassword without context must be rejected (UNAUTHORIZED)');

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

console.log('9. Testing multi-instance database context secret sharing...');
const activeSecret = getInternalContextSecret();
const dbSecretRow = await kernelPool.query("SELECT secret FROM admin_internal_context_keys WHERE key_id = 'primary'");
assert.equal(dbSecretRow.rows[0].secret, activeSecret, 'Context secret in DB must match runtime secret');
console.log('  ✓ Multi-instance shared secret verified.');

console.log('10. Testing Controller and Service direct invocation authorization...');
const { AuthController } = await import('../dist/auth/auth.controller.js');
const authCtrl = new AuthController(authService);

let ctrlNoContextBlocked = false;
try {
  await authCtrl.selectTenant({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' }, { tenantId: 'tnt_8KEi0WQ5ykGjNlTBPJtRb' }, {}, { cookie: () => {} });
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('未授权或伪造的主体请求')) {
    ctrlNoContextBlocked = true;
  }
}
assert.equal(ctrlNoContextBlocked, true, 'Direct call to controller.selectTenant without context must be rejected (UNAUTHORIZED)');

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

let meNoContextBlocked = false;
try {
  await authCtrl.me({ accountId: 'acct_JjNQt0oPjTRcRzY07l1bS' });
} catch (err) {
  if (err.code === 'UNAUTHORIZED' || err.message?.includes('未授权或伪造的主体请求')) {
    meNoContextBlocked = true;
  }
}
assert.equal(meNoContextBlocked, true, 'Direct call to controller.me without context must be rejected (UNAUTHORIZED)');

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

await kernelPool.query("DELETE FROM admin_sessions WHERE id = $1", [testSessionId]);

await appPool.end();
await kernelPool.end();

console.log('--- [Security Suite] All Verification Tests Passed Successfully! ---');
