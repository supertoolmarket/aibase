import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { Reflector } from '@nestjs/core';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
  signContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import { BusinessException } from '@stm/admin-common';
import { apiClient, useAuthStore } from '@stm/admin-ui';
import {
  API_KEY_SCHEMA_SQL,
  API_KEY_FUNCTION_GRANTS,
  ApiKeyService,
  ApiKeyRateLimiterService,
  ApiTokenAuthGuard,
  ApiKeyCleanupJobHandler,
  ApiKeyController,
  OpenOAuthController,
  apiKeyBackendPlugin,
  apiKeyFrontendPlugin,
} from '../dist/index.js';
import {
  ApiKeyManagePage,
} from '../dist/client/index.js';

function sha256(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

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
console.log('=== [M3-04 开放应用与 API 密钥插件] 全套自动化单元测试 (5 大套件 · 20 项用例) ===');
console.log('=== 落实独立临时测试库隔离 (Finding 1) · 杜绝共享库破坏性清理 ===');
console.log('================================================================================\n');

// 1. 初始化特权管理连接池，创建独立临时测试数据库 (Finding 1)
const initPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'postgres',
});
initPool.on('error', () => {});

const tempDbName = `admin2_test_api_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const runId = 'api_t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const tenantA = `${runId}_tA`;
const tenantB = `${runId}_tB`;

let dbCreated = false;
let adminPool;
let runtimePool;
let schedulerPool;
let tenantContextService;
let apiKeyService;
let rateLimiter;
let reflector;
let authGuard;
let apiKeyController;
let openOauthController;
let cleanupJobHandler;

try {
  await initPool.query(`CREATE DATABASE "${tempDbName}" OWNER superme;`);
  dbCreated = true;
  await initPool.query(`GRANT CONNECT ON DATABASE "${tempDbName}" TO admin2_app_user, app_scheduler_user;`);

  adminPool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'superme',
    password: 'superme',
    database: tempDbName,
  });
  adminPool.on('error', () => {});

  runtimePool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'admin2_app_user',
    password: 'admin2_app_user_dev_pw',
    database: tempDbName,
  });
  runtimePool.on('error', () => {});

  schedulerPool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'app_scheduler_user',
    password: 'app_scheduler_user_pw',
    database: tempDbName,
  });
  schedulerPool.on('error', () => {});

  // 部署内核 Core 权威 Schema 与安全密钥
  const coreSchemaUrl = new URL('../../../packages/core/database/schema.sql', import.meta.url);
  const coreSchemaSql = fs.readFileSync(coreSchemaUrl, 'utf8');
  await adminPool.query(coreSchemaSql);
  await ensureInternalContextSecret(adminPool);

  // 1. 通过生产安装器特权部署插件私有 Schema (测试验证安装器自身授权，杜绝手工赋权脚本)
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: '@stm/admin-plugin-api-key',
      schemaSql: API_KEY_SCHEMA_SQL,
      functionGrants: API_KEY_FUNCTION_GRANTS,
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'admin2_app_user',
      schedulerRole: 'app_scheduler_user',
    },
  );

  tenantContextService = new TenantContextService(runtimePool);
  apiKeyService = new ApiKeyService(runtimePool, tenantContextService);
  rateLimiter = new ApiKeyRateLimiterService(runtimePool);
  reflector = new Reflector();
  authGuard = new ApiTokenAuthGuard(apiKeyService, rateLimiter, reflector);
  apiKeyController = new ApiKeyController(apiKeyService);
  openOauthController = new OpenOAuthController(apiKeyService);
  cleanupJobHandler = new ApiKeyCleanupJobHandler(schedulerPool);

  // 创建测试租户 A 与 B
  for (const tid of [tenantA, tenantB]) {
    await adminPool.query(
      `INSERT INTO admin_tenants (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
      [tid, `Tenant ${tid}`, `slug-${tid}`],
    );
  }

  // 辅助函数：创建测试会话与安全上下文执行器
  async function createTestSession(accountId, tenantId, isPlatformOperator = false) {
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

  // ============================================================================
  // 套件一：特权 DDL、RLS 行级安全与复合外键约束测试 (TC-M304-SCHEMA)
  // ============================================================================
  console.log('>>> [SUITE 1] 特权 DDL、RLS 行级安全与复合外键约束测试 (TC-M304-SCHEMA)');

  // TC-M304-SCHEMA-05：模式安装与 4 张表结构完整性
  console.log('  -> TC-M304-SCHEMA-05: 模式安装与 4 张表结构完整性 (UNLOGGED 验证与全字段字典注释)');
  {
    // 核验 UNLOGGED 表属性: admin_api_tokens 与 admin_api_rate_limits
    const unloggedRes = await adminPool.query(`
      SELECT relname, relpersistence
      FROM pg_class
      WHERE relname IN ('admin_api_tokens', 'admin_api_rate_limits');
    `);
    for (const r of unloggedRes.rows) {
      assert.equal(r.relpersistence, 'u', `表 ${r.relname} 必须为 UNLOGGED 表 (relpersistence = 'u')`);
    }

    // 核验全字段中文字典注释
    const commentRes = await adminPool.query(`
      SELECT c.table_name, c.column_name, pgd.description
      FROM information_schema.columns c
      JOIN pg_class t ON t.relname = c.table_name
      JOIN pg_namespace s ON s.oid = t.relnamespace AND s.nspname = 'public'
      LEFT JOIN pg_description pgd ON pgd.objoid = t.oid AND pgd.objsubid = c.ordinal_position
      WHERE c.table_name IN ('admin_api_apps', 'admin_api_keys', 'admin_api_tokens', 'admin_api_rate_limits')
      ORDER BY c.table_name, c.ordinal_position;
    `);
    for (const row of commentRes.rows) {
      assert.ok(
        row.description && row.description.trim().length > 0,
        `字段 ${row.table_name}.${row.column_name} 必须包含非空中文字典注释`,
      );
    }
  }
  console.log('    ✓ TC-M304-SCHEMA-05 验证通过！');

  // TC-M304-SCHEMA-06: 租户安全签名上下文与 RLS 行级强隔离
  console.log('  -> TC-M304-SCHEMA-06: 租户安全签名上下文与 RLS 行级强隔离');
  {
    const sessA = await createTestSession(`acc_a_${tenantA.slice(-8)}`, tenantA);
    const clientA = await runtimePool.connect();
    try {
      await clientA.query('BEGIN');
      const { token, timestamp } = signContext(tenantA, sessA.accountId, sessA.sessionId);
      await clientA.query(
        `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
        [tenantA, sessA.accountId, sessA.sessionId, timestamp, token],
      );

      const appId = `app_${Date.now()}_a1`;
      await clientA.query(
        `INSERT INTO admin_api_apps (id, tenant_id, app_id, name, scopes)
         VALUES ($1, $2, $3, 'App A1', '["user:read"]'::jsonb)`,
        [appId, tenantA, `client_${appId}`],
      );

      const queryA = await clientA.query(`SELECT * FROM admin_api_apps WHERE id = $1`, [appId]);
      assert.equal(queryA.rows.length, 1);
      await clientA.query('COMMIT');
    } finally {
      clientA.release();
    }

    // 租户 B 跨租户查询拦截
    const sessB = await createTestSession(`acc_b_${tenantB.slice(-8)}`, tenantB);
    const clientB = await runtimePool.connect();
    try {
      await clientB.query('BEGIN');
      const { token, timestamp } = signContext(tenantB, sessB.accountId, sessB.sessionId);
      await clientB.query(
        `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
        [tenantB, sessB.accountId, sessB.sessionId, timestamp, token],
      );

      const queryB = await clientB.query(`SELECT * FROM admin_api_apps WHERE tenant_id = $1`, [tenantA]);
      assert.equal(queryB.rows.length, 0, '租户 B 无法查询租户 A 的开放应用');
      await clientB.query('COMMIT');
    } finally {
      clientB.release();
    }
  }
  console.log('    ✓ TC-M304-SCHEMA-06 验证通过！');

  // TC-M304-SCHEMA-07: (tenant_id, id) 复合外键级联删除断言
  console.log('  -> TC-M304-SCHEMA-07: (tenant_id, id) 复合外键级联删除断言');
  {
    await runWithTenant(tenantA, async () => {
      // 1. 创建应用与密钥
      const app = await apiKeyService.createApp(tenantA, { name: 'Cascade Test App' });

      // 2. 验证密钥关联
      const keys = await apiKeyService.listKeys(tenantA, app.app.id);
      assert.equal(keys.length, 1);

      // 3. 删除应用
      await apiKeyService.deleteApp(tenantA, app.app.id);

      // 4. 核验级联删除
      const keysAfter = await adminPool.query(
        `SELECT * FROM admin_api_keys WHERE app_id = $1`,
        [app.app.id],
      );
      assert.equal(keysAfter.rows.length, 0, '应用物理删除后关联合约密钥必须级联清空 (ON DELETE CASCADE)');
    });
  }
  console.log('    ✓ TC-M304-SCHEMA-07 验证通过！');

  // ============================================================================
  // 套件二：开放应用全生命周期与密钥轮转 (TC-APIKEY-CORE)
  // ============================================================================
  console.log('\n>>> [SUITE 2] 开放应用全生命周期与密钥轮转 (TC-APIKEY-CORE)');

  // TC-APIKEY-CORE-00: TenantContextService 强制依赖断言 (Finding 3)
  console.log('  -> TC-APIKEY-CORE-00: TenantContextService 强制依赖断言 (Finding 3)');
  {
    assert.throws(
      () => new ApiKeyService(runtimePool, null),
      /缺少必需的 TenantContextService 依赖/,
      '缺失 TenantContextService 必须立即中断启动',
    );

    // 未进入租户安全上下文直接调用操作，必须抛出业务异常阻断
    await assert.rejects(
      async () => apiKeyService.createApp(tenantA, { name: 'No Context App' }),
      (err) => Boolean(err?.message?.includes('安全上下文缺失')),
      '无租户安全上下文调用必须被强行阻断，严禁降级裸连接',
    );
  }
  console.log('    ✓ TC-APIKEY-CORE-00 验证通过！');

  let testAppMeta = null;
  let testAppSecret = null;

  // TC-APIKEY-CORE-01: 创建开放应用与初始 ClientId/Secret 对
  console.log('  -> TC-APIKEY-CORE-01: 创建开放应用与初始 ClientId/Secret 对');
  {
    const created = await runWithTenant(tenantA, () => apiKeyService.createApp(tenantA, {
      name: 'ERP Data Sync Service',
      description: '对接内部 ERP 系统的服务应用',
      scopes: ['order:read', 'user:read'],
      allowIps: ['127.0.0.1', '192.168.1.0/24'],
      rateLimitPerMin: 100,
      category: 'integration',
    }));

    testAppMeta = created.app;
    testAppSecret = created.appSecret;

    assert.ok(created.appId.startsWith('app_'));
    assert.ok(created.appSecret.startsWith('sec_'));
    assert.equal(created.app.name, 'ERP Data Sync Service');
    assert.equal(created.app.rateLimitPerMin, 100);

    // 数据库物理存储散列验证：严禁存明文 Secret
    const keyRow = await adminPool.query(
      `SELECT secret_hash, secret_prefix FROM admin_api_keys WHERE app_id = $1`,
      [created.app.id],
    );
    assert.equal(keyRow.rows.length, 1);
    assert.equal(keyRow.rows[0].secret_hash, sha256(created.appSecret));
    assert.equal(keyRow.rows[0].secret_prefix, created.appSecret.slice(0, 8));
  }
  console.log('    ✓ TC-APIKEY-CORE-01 验证通过！');

  // TC-APIKEY-CORE-02: 密钥多版本共存平滑轮转
  let rotatedSecret = null;
  console.log('  -> TC-APIKEY-CORE-02: 密钥多版本共存平滑轮转');
  {
    const rotateRes = await runWithTenant(tenantA, () => apiKeyService.createKey(tenantA, testAppMeta.id, {}));
    rotatedSecret = rotateRes.appSecret;

    assert.ok(rotatedSecret.startsWith('sec_'));
    assert.notEqual(rotatedSecret, testAppSecret, '轮转生成的新密钥必须不同于旧密钥');

    // 活跃密钥清单核验：必须有两个处于 active 状态的密钥
    const keys = await runWithTenant(tenantA, () => apiKeyService.listKeys(tenantA, testAppMeta.id));
    const activeKeys = keys.filter((k) => k.status === 'active');
    assert.equal(activeKeys.length, 2, '轮转期间新旧密钥必须并存双生效 (Zero Downtime)');
  }
  console.log('    ✓ TC-APIKEY-CORE-02 验证通过！');

  // TC-APIKEY-CORE-03: 旧密钥优雅下线与即时吊销
  console.log('  -> TC-APIKEY-CORE-03: 旧密钥优雅下线与即时吊销');
  {
    const keys = await runWithTenant(tenantA, () => apiKeyService.listKeys(tenantA, testAppMeta.id));
    // 找出老密钥 (即 testAppSecret 对应的那条)
    const oldKey = keys.find((k) => k.secretPrefix.startsWith(testAppSecret.slice(0, 8)));
    assert.ok(oldKey);

    await runWithTenant(tenantA, () => apiKeyService.revokeKey(tenantA, oldKey.id));

    // 核验老密钥已被置为 revoked
    const revokedKey = await runWithTenant(tenantA, () => apiKeyService.listKeys(tenantA, testAppMeta.id));
    const targetRevoked = revokedKey.find((k) => k.id === oldKey.id);
    assert.equal(targetRevoked.status, 'revoked');
    assert.ok(targetRevoked.revokedAt !== null);

    // 新密钥不受影响，仍处于 active 状态
    const newKey = revokedKey.find((k) => k.secretPrefix.startsWith(rotatedSecret.slice(0, 8)));
    assert.equal(newKey.status, 'active');
  }
  console.log('    ✓ TC-APIKEY-CORE-03 验证通过！');

  // ============================================================================
  // 套件四：OAuth2 客户端凭据模式授权换票与探活 (TC-APIKEY-AUTH)
  // ============================================================================
  console.log('\n>>> [SUITE 4] OAuth2 客户端凭据模式授权换票与探活 (TC-APIKEY-AUTH)');

  let exchangeResult = null;

  // TC-APIKEY-AUTH-01: OAuth2 client_credentials 换取访问令牌
  console.log('  -> TC-APIKEY-AUTH-01: OAuth2 client_credentials 换取访问令牌');
  {
    exchangeResult = await apiKeyService.exchangeToken(testAppMeta.appId, rotatedSecret, 3600);
    assert.ok(exchangeResult.access_token.startsWith('tok_'));
    assert.equal(exchangeResult.token_type, 'Bearer');
    assert.equal(exchangeResult.expires_in, 3600);

    // 探活核验
    const principal = await apiKeyService.authenticateToken(exchangeResult.access_token);
    assert.equal(principal.type, 'app');
    assert.equal(principal.tenantId, tenantA);
    assert.equal(principal.appId, testAppMeta.id);
    assert.equal(principal.rateLimitPerMin, 100);
    assert.deepEqual(principal.scopes, ['order:read', 'user:read']);
    assert.deepEqual(principal.allowIps, ['127.0.0.1', '192.168.1.0/24']);
  }
  console.log('    ✓ TC-APIKEY-AUTH-01 验证通过！');

  // TC-APIKEY-AUTH-02: 错误 ClientId 或 Secret 凭据拦截
  console.log('  -> TC-APIKEY-AUTH-02: 错误 ClientId 或 Secret 凭据拦截');
  {
    // 错误 ClientId
    await assert.rejects(
      async () => apiKeyService.exchangeToken('app_pub_invalid', rotatedSecret),
      (err) => err?.getHttpStatus?.() === 401,
      '非法 ClientId 必须抛出 401',
    );

    // 错误 Secret
    await assert.rejects(
      async () => apiKeyService.exchangeToken(testAppMeta.appId, 'sec_invalid_password'),
      (err) => err?.getHttpStatus?.() === 401,
      '错误 Secret 必须抛出 401',
    );

    // 使用已吊销的老密钥换票
    await assert.rejects(
      async () => apiKeyService.exchangeToken(testAppMeta.appId, testAppSecret),
      (err) => err?.getHttpStatus?.() === 401,
      '已吊销密钥换票必须抛出 401',
    );
  }
  console.log('    ✓ TC-APIKEY-AUTH-02 验证通过！');

  // TC-APIKEY-AUTH-03: 应用被停用时换票与鉴权拦截
  console.log('  -> TC-APIKEY-AUTH-03: 应用被停用时换票与鉴权拦截');
  {
    // 停用应用
    await runWithTenant(tenantA, () => apiKeyService.updateApp(tenantA, testAppMeta.id, { status: 'disabled' }));

    // 换票被阻断 (403 FORBIDDEN)
    await assert.rejects(
      async () => apiKeyService.exchangeToken(testAppMeta.appId, rotatedSecret),
      (err) => err?.getHttpStatus?.() === 403 && err?.message?.includes('停用'),
      '应用已停用时换票必须被 403 阻断',
    );

    // 已签发的令牌鉴权也被阻断 (403 FORBIDDEN)
    await assert.rejects(
      async () => apiKeyService.authenticateToken(exchangeResult.access_token),
      (err) => err?.getHttpStatus?.() === 403 && err?.message?.includes('停用'),
      '应用已停用时既有有效令牌鉴权必须被 403 阻断',
    );

    // 恢复应用为启用
    await runWithTenant(tenantA, () => apiKeyService.updateApp(tenantA, testAppMeta.id, { status: 'active' }));
  }
  console.log('    ✓ TC-APIKEY-AUTH-03 验证通过！');

  // TC-APIKEY-AUTH-04: 令牌超期过期拦截
  console.log('  -> TC-APIKEY-AUTH-04: 令牌超期过期拦截');
  {
    // 签发一个立即过期的令牌 (TTL = 1 秒)
    const expiredRes = await apiKeyService.exchangeToken(testAppMeta.appId, rotatedSecret, 1);
    // 手动修改数据库使之超期
    await adminPool.query(
      `UPDATE admin_api_tokens SET expires_at = clock_timestamp() - interval '10 seconds' WHERE id = $1`,
      [expiredRes.tokenId],
    );

    await assert.rejects(
      async () => apiKeyService.authenticateToken(expiredRes.access_token),
      (err) => err?.getHttpStatus?.() === 401 && err?.message?.includes('过期'),
      '过期令牌必须抛出 401 TOKEN_EXPIRED',
    );
  }
  console.log('    ✓ TC-APIKEY-AUTH-04 验证通过！');

  // TC-APIKEY-AUTH-05: 密钥吊销级联使名下令牌立即失效
  console.log('  -> TC-APIKEY-AUTH-05: 密钥吊销级联使名下令牌立即失效');
  {
    const tempKey = await runWithTenant(tenantA, () => apiKeyService.createKey(tenantA, testAppMeta.id, {}));
    const tempExchange = await apiKeyService.exchangeToken(testAppMeta.appId, tempKey.appSecret);

    // 验证令牌当前有效
    const authBefore = await apiKeyService.authenticateToken(tempExchange.access_token);
    assert.equal(authBefore.tenantId, tenantA);

    // 吊销密钥
    await runWithTenant(tenantA, () => apiKeyService.revokeKey(tenantA, tempKey.key.id));

    // 吊销后令牌失效
    await assert.rejects(
      async () => apiKeyService.authenticateToken(tempExchange.access_token),
      (err) => err?.getHttpStatus?.() === 401 || err?.message?.includes('TOKEN_REVOKED') || err?.code === 'UNAUTHORIZED',
      '关联密钥吊销后 Token 必须失效',
    );
  }
  console.log('    ✓ TC-APIKEY-AUTH-05 验证通过！');

  // ============================================================================
  // 套件五：API 开放网关守卫与高频原子并发限流 (TC-APIKEY-GATEWAY)
  // ============================================================================
  console.log('\n>>> [SUITE 5] API 开放网关守卫与高频原子并发限流 (TC-APIKEY-GATEWAY)');

  // TC-APIKEY-GATEWAY-01: 守卫 Bearer Token 验证与应用主体注入
  console.log('  -> TC-APIKEY-GATEWAY-01: 守卫 Bearer Token 验证与应用主体注入');
  {
    const req = {
      headers: { authorization: `Bearer ${exchangeResult.access_token}` },
      ip: '127.0.0.1',
    };
    const mockContext = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };

    const passed = await authGuard.canActivate(mockContext);
    assert.equal(passed, true, '合法 Bearer Token 必须放行');
    assert.ok(req.user, '必须在 req.user 上注入应用认证主体');
    assert.equal(req.user.tenantId, tenantA);
    assert.equal(req.user.appId, testAppMeta.id);
  }
  console.log('    ✓ TC-APIKEY-GATEWAY-01 验证通过！');

  // TC-APIKEY-GATEWAY-02: @RequireApiScope 细粒度权限校验
  console.log('  -> TC-APIKEY-GATEWAY-02: @RequireApiScope 细粒度权限校验');
  {
    const req = {
      headers: { authorization: `Bearer ${exchangeResult.access_token}` },
      ip: '127.0.0.1',
    };

    // 1. 满足所需 Scope
    reflector.getAllAndOverride = () => ['order:read'];
    const mockContextPass = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };
    const passed = await authGuard.canActivate(mockContextPass);
    assert.equal(passed, true, '包含声明 Scope 必须放行');

    // 2. 缺失所需 Scope (app 仅有 order:read, user:read)
    reflector.getAllAndOverride = () => ['admin:delete'];
    const mockContextFail = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };
    await assert.rejects(
      async () => authGuard.canActivate(mockContextFail),
      (err) => err?.getHttpStatus?.() === 403 && err?.message?.includes('缺少必需的 Scope'),
      '缺失声明 Scope 必须抛出 403 INSUFFICIENT_SCOPE',
    );
    reflector.getAllAndOverride = () => undefined;
  }
  console.log('    ✓ TC-APIKEY-GATEWAY-02 验证通过！');

  // TC-APIKEY-GATEWAY-03: CIDR IP 白名单精确匹配
  console.log('  -> TC-APIKEY-GATEWAY-03: CIDR IP 白名单精确匹配');
  {
    // 白名单为: ['127.0.0.1', '192.168.1.0/24']
    // 1. 单 IP 匹配 (127.0.0.1)
    const req1 = { headers: { authorization: `Bearer ${exchangeResult.access_token}` }, ip: '127.0.0.1' };
    assert.equal(await authGuard.canActivate({ switchToHttp: () => ({ getRequest: () => req1 }), getHandler: () => ({}), getClass: () => ({}) }), true);

    // 2. CIDR 网段匹配 (192.168.1.105)
    const req2 = { headers: { authorization: `Bearer ${exchangeResult.access_token}` }, ip: '192.168.1.105' };
    assert.equal(await authGuard.canActivate({ switchToHttp: () => ({ getRequest: () => req2 }), getHandler: () => ({}), getClass: () => ({}) }), true);

    // 3. 非白名单 IP 拦截 (10.0.0.5)
    const req3 = { headers: { authorization: `Bearer ${exchangeResult.access_token}` }, ip: '10.0.0.5' };
    await assert.rejects(
      async () => authGuard.canActivate({ switchToHttp: () => ({ getRequest: () => req3 }), getHandler: () => ({}), getClass: () => ({}) }),
      (err) => err?.getHttpStatus?.() === 403 && err?.message?.includes('不在开放应用允许白名单内'),
      '非白名单 IP 必须抛出 403 阻断',
    );
  }
  console.log('    ✓ TC-APIKEY-GATEWAY-03 验证通过！');

  // TC-APIKEY-GATEWAY-04: 权威 Token 驱动的滑动窗口原子限流 (Finding 5)
  console.log('  -> TC-APIKEY-GATEWAY-04: 权威 Token 驱动的滑动窗口原子限流 (Finding 5)');
  {
    // 创建一个限流 5 次/分的应用与令牌
    const limitApp = await runWithTenant(tenantA, () => apiKeyService.createApp(tenantA, {
      name: 'Rate Limit 5 App',
      rateLimitPerMin: 5,
    }));
    const limitToken = await apiKeyService.exchangeToken(limitApp.appId, limitApp.appSecret);
    const limitTokenHash = sha256(limitToken.access_token);

    let allowedCount = 0;
    let rejectedCount = 0;

    const tasks = Array.from({ length: 10 }, async () => {
      try {
        await rateLimiter.checkRateLimit(limitTokenHash);
        allowedCount++;
      } catch (err) {
        if (err?.getHttpStatus?.() === 429) {
          rejectedCount++;
        }
      }
    });

    await Promise.all(tasks);
    assert.equal(allowedCount, 5, `并发限流必须精确允许 5 次`);
    assert.equal(rejectedCount, 5, `并发超出部分必须精准拦截 5 次`);

    // 负例 1: 伪造无效 Token Hash 必须被 401 UNAUTHORIZED 拦截 (杜绝跨租户伪造)
    await assert.rejects(
      async () => rateLimiter.checkRateLimit('fake_hash_never_exists'),
      (err) => err?.getHttpStatus?.() === 401,
      '伪造 Token Hash 进行限流校验必须抛出 401 UNAUTHORIZED',
    );

    // 负例 2: 数据库函数底层直接校验负例
    const directRes = await adminPool.query(
      `SELECT * FROM admin_fn_check_api_rate_limit('invalid_hash');`,
    );
    assert.equal(directRes.rows[0].out_allowed, false, '无效 Token Hash 函数必须返回 allowed = false');
    assert.equal(directRes.rows[0].out_tenant_id, null, '无效 Token Hash 必须返回 tenant_id 为 NULL');
  }
  console.log('    ✓ TC-APIKEY-GATEWAY-04 验证通过！');

  // ============================================================================
  // 套件六：调度清理作业与动态 Schema 隔离对账 (TC-APIKEY-CLEANUP)
  // ============================================================================
  console.log('\n>>> [SUITE 6] 调度清理作业与动态 Schema 隔离对账 (TC-APIKEY-CLEANUP)');

  // TC-APIKEY-CLEANUP-01: 动态会话注册表软挂钩探活
  console.log('  -> TC-APIKEY-CLEANUP-01: 动态会话软挂钩探活');
  {
    // 有效 Token 探活为 true
    const checkActive = await adminPool.query(
      `SELECT fn_admin_plugin_is_app_session_active($1) AS active;`,
      [exchangeResult.tokenId],
    );
    assert.equal(checkActive.rows[0].active, true, '活跃 Token 会话探活必须返回 true');

    // 伪造/不存在 Token 探活为 false
    const checkFake = await adminPool.query(
      `SELECT fn_admin_plugin_is_app_session_active('tok_non_existent') AS active;`,
    );
    assert.equal(checkFake.rows[0].active, false, '不存在 Token 会话探活必须返回 false');
  }
  console.log('    ✓ TC-APIKEY-CLEANUP-01 验证通过！');

  // TC-APIKEY-CLEANUP-02 & TC-APIKEY-CLEANUP-03: 临界点记录严格保留与清理作业契约
  console.log('  -> TC-APIKEY-CLEANUP-02 & TC-APIKEY-CLEANUP-03: 临界点严格保留与清理作业');
  {
    // 预置超期 3 小时与 1 小时的限流窗口记录
    const threeHoursAgo = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 16);
    const oneHourAgo = new Date(Date.now() - 1 * 3600000).toISOString().slice(0, 16);

    await adminPool.query(
      `INSERT INTO admin_api_rate_limits (tenant_id, app_id, window_minute, request_count)
       VALUES ($1, $2, $3, 10), ($1, $2, $4, 5)
       ON CONFLICT (tenant_id, app_id, window_minute) DO NOTHING;`,
      [tenantA, testAppMeta.id, threeHoursAgo, oneHourAgo],
    );

    // 预置超期 3 小时的 Token
    const oldTokId = `tok_old_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_api_tokens (id, tenant_id, app_id, key_id, token_hash, expires_at)
       VALUES ($1, $2, $3, (SELECT id FROM admin_api_keys WHERE app_id = $3 LIMIT 1), 'old_hash', clock_timestamp() - interval '3 hours');`,
      [oldTokId, tenantA, testAppMeta.id],
    );

    // 执行清理作业 (保留 2 小时)
    const jobRes = await cleanupJobHandler.execute();
    assert.equal(jobRes.outcome, 'COMPLETED', '清理作业必须返回 COMPLETED');

    // 核验超期 3 小时记录被清理，1 小时记录被保留
    const oldLim = await adminPool.query(
      `SELECT * FROM admin_api_rate_limits WHERE tenant_id = $1 AND window_minute = $2;`,
      [tenantA, threeHoursAgo],
    );
    assert.equal(oldLim.rows.length, 0, '超期 3 小时的限流窗口记录必须被删除');

    const freshLim = await adminPool.query(
      `SELECT * FROM admin_api_rate_limits WHERE tenant_id = $1 AND window_minute = $2;`,
      [tenantA, oneHourAgo],
    );
    assert.equal(freshLim.rows.length, 1, '未超期 1 小时的限流窗口记录必须保留');

    const oldTokCheck = await adminPool.query(`SELECT * FROM admin_api_tokens WHERE id = $1;`, [oldTokId]);
    assert.equal(oldTokCheck.rows.length, 0, '超期 3 小时的 Token 记录必须被删除');
  }
  console.log('    ✓ TC-APIKEY-CLEANUP-02 & TC-APIKEY-CLEANUP-03 验证通过！');

  // TC-APIKEY-CLEANUP-04: Node.js 进程与 PostgreSQL UTC 单基准时间戳对齐
  console.log('  -> TC-APIKEY-CLEANUP-04: Node.js 进程与 PostgreSQL UTC 单基准时间戳对齐');
  {
    const sampleTs = '2026-11-15T08:30:45.678Z';
    const nodeUtcMin = new Date(sampleTs).toISOString().slice(0, 16);

    const pgRes = await adminPool.query(
      `SELECT to_char('2026-11-15 08:30:45.678+00'::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS pg_min;`,
    );
    const pgUtcMin = pgRes.rows[0].pg_min;

    assert.equal(nodeUtcMin, '2026-11-15T08:30');
    assert.equal(pgUtcMin, '2026-11-15T08:30');
    assert.equal(nodeUtcMin, pgUtcMin, 'Node.js UTC 分钟串必须与 PostgreSQL UTC 截断完全一致');
  }
  console.log('    ✓ TC-APIKEY-CLEANUP-04 验证通过！');

  // ============================================================================
  // 套件七：前端组件真实挂载交互与契约断言 (TC-M304-UI)
  // ============================================================================
  console.log('\n>>> [SUITE 7] 前端组件真实挂载交互与契约断言 (TC-M304-UI)');

  // TC-M304-UI-01: 前端插件契约与路由/菜单插槽声明断言
  console.log('  -> TC-M304-UI-01: 前端插件契约与路由/菜单插槽声明断言');
  {
    assert.equal(apiKeyFrontendPlugin.name, 'api-key');
    const ext = apiKeyFrontendPlugin.extension;
    assert.ok(ext !== undefined);

    const route = ext.routes.find((r) => r.path === '/system/api-keys');
    assert.ok(route, '必须声明 /system/api-keys 路由');
    assert.equal(route.permission, 'api-key:app:view');

    const menu = ext.menus.find((m) => m.id === 'system:api-key');
    assert.ok(menu, '必须声明 system:api-key 菜单项');
    assert.equal(menu.permission, 'api-key:app:view');
  }
  console.log('    ✓ TC-M304-UI-01 验证通过！');

  // TC-M304-UI-03 & TC-M304-UI-04: <ApiKeyManagePage /> 真实挂载与视觉契约
  console.log('  -> TC-M304-UI-03 & TC-M304-UI-04: <ApiKeyManagePage /> 真实挂载与视觉契约');
  {
    const origGet = apiClient.get;
    try {
      // 细粒度按钮权限断言：初始仅赋予查看权限
      useAuthStore.setState({ permissions: ['api-key:app:view'] });
      apiClient.get = async (url) => {
        if (url.includes('/dict/types/active/api_app_category')) {
          return { exists: true, isEnabled: true, items: [{ value: 'business', label: '业务系统' }] };
        }
        if (url.includes('/dict/consume/api_app_category')) {
          return [{ value: 'business', label: '业务系统' }];
        }
        return [
          {
            id: 'app_sample_1',
            tenantId: tenantA,
            appId: 'app_pub_abc123',
            name: '生产ERP对接',
            status: 'active',
            scopes: ['order:read'],
            allowIps: ['10.0.0.1'],
            rateLimitPerMin: 120,
            category: 'business',
            createdAt: new Date(),
          },
        ];
      };

      const rendered = renderToContainer(React.createElement(ApiKeyManagePage));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      // 容器与表格断言
      assert.ok(rendered.container.innerHTML.includes('开放应用与 API 密钥'), '必须渲染页面标题');
      assert.ok(rendered.container.innerHTML.includes('生产ERP对接'), '必须渲染应用名称');

      // 编码先行 (Code First, Name Next) 契约断言：首列展示 App ID
      assert.ok(rendered.container.innerHTML.includes('App ID'), '表格必须包含 App ID 表头');

      // 1. 无 api-key:app:manage 时创建应用按钮隐藏
      const hiddenBtn = Array.from(rendered.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('创建') || b.textContent.includes('应用'),
      );
      assert.equal(hiddenBtn, undefined, '无 api-key:app:manage 权限时创建应用按钮必须隐藏');

      // 2. 动态赋予管理权限（组件实例不卸载，验证 useAuthStore 响应式选择器刷新）
      await act(async () => {
        useAuthStore.setState({ permissions: ['api-key:app:view', 'api-key:app:manage', 'api-key:key:view'] });
        await new Promise((r) => setTimeout(r, 50));
      });
      const dynCreateBtn = Array.from(rendered.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('创建') || b.textContent.includes('应用'),
      );
      assert.ok(dynCreateBtn, '动态赋予权限后创建按钮必须响应式出现');

      // 3. 动态撤销管理权限（验证反向响应式更新）
      await act(async () => {
        useAuthStore.setState({ permissions: ['api-key:app:view'] });
        await new Promise((r) => setTimeout(r, 50));
      });
      const dynRevokedBtn = Array.from(rendered.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('创建') || b.textContent.includes('应用'),
      );
      assert.equal(dynRevokedBtn, undefined, '动态撤销权限后创建按钮必须响应式消失');

      rendered.cleanup();
    } finally {
      apiClient.get = origGet;
      useAuthStore.setState({ permissions: [] });
    }
  }
  console.log('    ✓ TC-M304-UI-03 & TC-M304-UI-04 验证通过！');

  // TC-M304-UI-05: 字典可选依赖动态探活与优雅降级测试 (Finding 7: 404 降级 vs 500 告警 vs 停用禁用)
  console.log('  -> TC-M304-UI-05: 字典可选依赖动态探活与优雅降级测试 (Finding 7)');
  {
    const origGet = apiClient.get;
    try {
      useAuthStore.setState({ permissions: ['*'] });
      // 场景 1: 字典服务 404 (未装配 dict 插件) -> 优雅降级为静态分类
      apiClient.get = async (url) => {
        if (url.includes('/dict/types/active/')) {
          const notFoundErr = new Error('Dict Plugin Not Installed');
          notFoundErr.status = 404;
          throw notFoundErr;
        }
        return [];
      };

      let rendered = renderToContainer(React.createElement(ApiKeyManagePage));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      assert.ok(rendered.container.innerHTML.includes('开放应用与 API 密钥'), '字典 404 时页面必须正常降级渲染');
      assert.ok(!rendered.container.innerHTML.includes('获取业务分类字典失败'), '404 正常降级不应显示字典错误');
      rendered.cleanup();

      // 场景 2: 字典服务 500 服务端异常 -> 暴露错误警告，不静默掩盖
      apiClient.get = async (url) => {
        if (url.includes('/dict/types/active/')) {
          const serverErr = new Error('Database Error 500');
          serverErr.status = 500;
          throw serverErr;
        }
        return [];
      };

      rendered = renderToContainer(React.createElement(ApiKeyManagePage));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      // 点击创建按钮打开弹窗以检查业务分类上的错误提示
      const createBtn = Array.from(rendered.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('创建') || b.textContent.includes('应用'),
      );
      assert.ok(createBtn, '必须存在创建开放应用按钮');
      await act(async () => {
        createBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      assert.ok(document.body.innerHTML.includes('Database Error 500'), '字典 500 必须真实暴露错误，严禁静默掩盖');
      rendered.cleanup();

      // 场景 3: 字典存在但已被停用 -> 禁用分类选项
      apiClient.get = async (url) => {
        if (url.includes('/dict/types/active/')) {
          return { exists: true, isEnabled: false };
        }
        return [];
      };

      rendered = renderToContainer(React.createElement(ApiKeyManagePage));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      const createBtn2 = Array.from(rendered.container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('创建') || b.textContent.includes('应用'),
      );
      assert.ok(createBtn2, '必须存在创建开放应用按钮');
      await act(async () => {
        createBtn2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      assert.ok(document.body.innerHTML.includes('字典分类已被停用'), '字典停用时弹窗必须展示停用警示');
      rendered.cleanup();
    } finally {
      apiClient.get = origGet;
      useAuthStore.setState({ permissions: [] });
    }
  }
  console.log('    ✓ TC-M304-UI-05 验证通过！');

  console.log('\n================================================================================');
  console.log('=== 🏆 恭喜！M3-04 开放应用与 API 密钥插件全部 5 大套件 20 项测试 100% 绿色通过！ ===');
  console.log('================================================================================\n');
} catch (err) {
  console.error('\n❌ 测试失败，异常追踪:', err);
  process.exitCode = 1;
} finally {
  if (dbCreated) {
    console.log('>>> [TC-CLEANUP] 正在安全销毁独立临时测试数据库 (Finding 1)...');
    try {
      if (typeof schedulerPool !== 'undefined') await schedulerPool.end().catch(() => {});
      if (typeof runtimePool !== 'undefined') await runtimePool.end().catch(() => {});
      if (typeof adminPool !== 'undefined') await adminPool.end().catch(() => {});

      await initPool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid();`,
        [tempDbName],
      );
      await initPool.query(`DROP DATABASE IF EXISTS "${tempDbName}";`);

      const verifyRes = await initPool.query(`SELECT 1 FROM pg_database WHERE datname = $1;`, [tempDbName]);
      if (verifyRes.rowCount > 0) {
        throw new Error(`临时测试数据库 ${tempDbName} 物理销毁失败，数据库仍然存在！`);
      }
      console.log(`✓ [TC-CLEANUP] 独立临时测试库 ${tempDbName} 物理销毁完毕，零共享数据残留！`);
    } catch (cleanErr) {
      console.error('❌ 清理临时测试库异常:', cleanErr);
      process.exitCode = 1;
    }
  }
  await initPool.end().catch(() => {});
  process.exit(process.exitCode || 0);
}
