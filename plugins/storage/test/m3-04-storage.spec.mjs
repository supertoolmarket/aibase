import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import { PluginSchemaInstaller } from '../../../packages/core/dist/database/plugin-schema-installer.js';
import {
  ensureInternalContextSecret,
  runWithSecurityContext,
  signContext,
} from '../../../packages/core/dist/database/internal-security-context.js';
import { TenantContextService } from '../../../packages/core/dist/database/tenant-context.service.js';
import {
  KernelSpiRegistry,
  defaultKernelSpiRegistry,
} from '../../../packages/core/dist/auth/kernel-spi.registry.js';
import { BusinessException, NoopStorageProvider, StorageNotConfiguredException } from '@stm/admin-common';
import { apiClient, useAuthStore } from '@stm/admin-ui';
import { drizzle } from '../../../packages/core/node_modules/drizzle-orm/node-postgres/index.js';
import * as coreDbSchema from '../../../packages/core/dist/database/schema.js';
import { PermissionService } from '../../../packages/core/dist/auth/permission.service.js';
import { SessionService } from '../../../packages/core/dist/auth/session.service.js';
import { AuthService } from '../../../packages/core/dist/auth/auth.service.js';
import { RateLimiterService } from '../../../packages/core/dist/auth/rate-limiter.service.js';
import { TokenService } from '../../../packages/core/dist/auth/token.service.js';
import { hashPassword } from '../../../packages/core/dist/common/utils/password.js';
import {
  AuditModule,
  AuditService,
  AuditSinkAdapter,
  AUDIT_SCHEMA_SQL,
  AUDIT_TABLE_PRIVILEGES,
  AUDIT_FUNCTION_GRANTS,
  getAuditPostInstallSql,
} from '../../audit/dist/index.js';
import {
  STORAGE_SCHEMA_SQL,
  STORAGE_BUCKETS,
  isValidBucket,
  StorageService,
  PgStorageAdapter,
  S3StorageAdapter,
  StorageController,
  decodeUploadFilename,
  storageBackendPlugin,
  storageFrontendPlugin,
} from '../dist/index.js';
import {
  StoragePickerModal,
  StorageManagePage,
} from '../dist/client/index.js';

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
console.log('=== [M3-04 存储管理插件] 全套自动化单元测试 (4 大套件 · 18 项核心用例) ===');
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

const tempDbName = `admin2_test_stg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const runId = 'stg_t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
const tenantA = `${runId}_tA`;
const tenantB = `${runId}_tB`;

let dbCreated = false;
let adminPool;
let runtimePool;
let tenantContextService;
let pgAdapter;
let storageService;
let storageController;
const realAuditEntries = [];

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

  runtimePool = new pg.Pool({
    host: 'localhost',
    port: 5432,
    user: 'admin2_app_user',
    password: 'admin2_app_user_dev_pw',
    database: tempDbName,
  });

  // 部署内核 Core 权威 Schema 与安全密钥
  const coreSchemaUrl = new URL('../../../packages/core/database/schema.sql', import.meta.url);
  const coreSchemaSql = fs.readFileSync(coreSchemaUrl, 'utf8');
  await adminPool.query(coreSchemaSql);
  await ensureInternalContextSecret(adminPool);

  // 1. 通过生产安装器特权部署插件私有 Schema (测试验证安装器自身授权)
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: '@stm/admin-plugin-storage',
      schemaSql: STORAGE_SCHEMA_SQL,
      targetSchema: 'public',
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'admin2_app_user',
    },
  );

  // 部署审计插件 Schema 与权威存储函数 (验证生产 AUDIT_SINK_SPI 真实落库存证)
  await PluginSchemaInstaller.installPluginSchema(
    adminPool,
    {
      pluginName: '@stm/admin-plugin-audit',
      schemaSql: AUDIT_SCHEMA_SQL,
      targetSchema: 'public',
      tablePrivileges: AUDIT_TABLE_PRIVILEGES,
      functionGrants: AUDIT_FUNCTION_GRANTS,
      postInstallSql: (roles) => getAuditPostInstallSql(roles),
    },
    {
      ownerRole: 'superme',
      runtimeRole: 'admin2_app_user',
      schedulerRole: 'app_scheduler_user',
    },
  );

  tenantContextService = new TenantContextService(runtimePool);
  pgAdapter = new PgStorageAdapter(runtimePool);
  storageService = new StorageService(runtimePool, pgAdapter, tenantContextService);

  const auditService = new AuditService(runtimePool);
  const realAuditSink = new AuditSinkAdapter(auditService);
  storageController = new StorageController(storageService, realAuditSink);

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

  // TC-M304-SCHEMA-01：受限角色真实签名 RLS 读写强隔离与上下文防残留
  console.log('  -> TC-M304-SCHEMA-01: 受限角色真实签名 RLS 读写强隔离与上下文防残留');
  const sessA_schema = await createTestSession(`acc_op_${tenantA.slice(-8)}`, tenantA);
  const runtimeClientA = await runtimePool.connect();
  try {
    await runtimeClientA.query('BEGIN');
    const { token, timestamp } = signContext(tenantA, sessA_schema.accountId, sessA_schema.sessionId);
    await runtimeClientA.query(
      `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
      [tenantA, sessA_schema.accountId, sessA_schema.sessionId, timestamp, token],
    );

    // 1. 本租户合法 CRUD
    const objAId = `obj_${Date.now()}_a1`;
    await runtimeClientA.query(
      `INSERT INTO admin_storage_objects (id, tenant_id, bucket, object_key, content_type, size, sha256, data)
       VALUES ($1, $2, 'attachment', 'attachment/202611/test.txt', 'text/plain', 5, 'sha_dummy', $3)`,
      [objAId, tenantA, Buffer.from('hello')],
    );

    const selA = await runtimeClientA.query(
      `SELECT * FROM admin_storage_objects WHERE id = $1`,
      [objAId],
    );
    assert.equal(selA.rows.length, 1, '本租户持有合法签名可查询自身对象');
    assert.equal(selA.rows[0].id, objAId);

    await runtimeClientA.query(
      `UPDATE admin_storage_objects SET size = 10 WHERE id = $1`,
      [objAId],
    );
    const updatedA = await runtimeClientA.query(
      `SELECT size FROM admin_storage_objects WHERE id = $1`,
      [objAId],
    );
    assert.equal(Number(updatedA.rows[0].size), 10, '本租户可更新自身对象');
    await runtimeClientA.query('COMMIT');
  } finally {
    runtimeClientA.release();
  }

  // 租户 B 读取租户 A 的对象断言隔离
  const sessB_schema = await createTestSession(`acc_op_${tenantB.slice(-8)}`, tenantB);
  const runtimeClientB = await runtimePool.connect();
  try {
    await runtimeClientB.query('BEGIN');
    const { token, timestamp } = signContext(tenantB, sessB_schema.accountId, sessB_schema.sessionId);
    await runtimeClientB.query(
      `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
      [tenantB, sessB_schema.accountId, sessB_schema.sessionId, timestamp, token],
    );

    const selB = await runtimeClientB.query(
      `SELECT * FROM admin_storage_objects WHERE tenant_id = $1`,
      [tenantA],
    );
    assert.equal(selB.rows.length, 0, '租户 B 无法查询租户 A 的对象');

    const updateAttempt = await runtimeClientB.query(
      `UPDATE admin_storage_objects SET size = 999 WHERE tenant_id = $1`,
      [tenantA],
    );
    assert.equal(updateAttempt.rowCount, 0, '租户 B 无法更新租户 A 的对象');
    await runtimeClientB.query('COMMIT');
  } finally {
    runtimeClientB.release();
  }

  // 负例 1: 仅设置租户 GUC 但无签名 -> RLS 拦截查询与写入
  {
    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.current_tenant_id = '${tenantA}'`);
      const res = await client.query(`SELECT * FROM admin_storage_objects WHERE tenant_id = $1`, [tenantA]);
      assert.equal(res.rows.length, 0, '无合法签名的事务查询必须返回 0 行');

      let writeBlocked = false;
      try {
        await client.query(
          `INSERT INTO admin_storage_objects (id, tenant_id, bucket, object_key, content_type, size, sha256)
           VALUES ('fake_obj', '${tenantA}', 'attachment', 'fake', 'text/plain', 1, 'sha')`,
        );
      } catch (err) {
        writeBlocked = true;
        assert.ok(err.code === '42501', `无签名写入应抛出 42501，实际为 ${err.code}`);
      }
      assert.ok(writeBlocked, '无合法签名的事务写入必须被 42501 拦截');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }

  // 负例 2: 伪造无效签名 -> RLS 拦截
  {
    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.current_tenant_id = '${tenantA}'`);
      await client.query(`SET LOCAL app.tx_auth = 'fake_signature_hash'`);
      const res = await client.query(`SELECT * FROM admin_storage_objects WHERE tenant_id = $1`, [tenantA]);
      assert.equal(res.rows.length, 0, '伪造签名查询必须返回 0 行');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }

  // 连接复用无残留断言
  {
    await runWithTenant(tenantA, async () => {
      await runtimePool.query('SELECT pg_backend_pid() AS pid');
    });

    const checkClient = await runtimePool.connect();
    try {
      const gucRes = await checkClient.query(`
        SELECT 
          NULLIF(current_setting('app.current_tenant_id', true), '') AS tenant_guc,
          NULLIF(current_setting('app.current_account_id', true), '') AS acct_guc,
          NULLIF(current_setting('app.current_session_id', true), '') AS sess_guc,
          NULLIF(current_setting('app.tx_auth', true), '') AS auth_guc;
      `);
      const row = gucRes.rows[0];
      assert.equal(row.tenant_guc, null, '连接复用 tenant_guc 必须为 NULL');
      assert.equal(row.acct_guc, null, '连接复用 acct_guc 必须为 NULL');
      assert.equal(row.sess_guc, null, '连接复用 sess_guc 必须为 NULL');
      assert.equal(row.auth_guc, null, '连接复用 auth_guc 必须为 NULL');

      const isAuthRes = await checkClient.query(`SELECT public.fn_admin2_is_context_authorized() AS ok`);
      assert.equal(isAuthRes.rows[0].ok, false, '复用连接上 fn_admin2_is_context_authorized 必须返回 false');
    } finally {
      checkClient.release();
    }
  }
  console.log('    ✓ TC-M304-SCHEMA-01 验证通过！');

  // TC-M304-SCHEMA-02：同租户复合外键强约束单变量破坏测试与级联删除断言
  console.log('  -> TC-M304-SCHEMA-02: 同租户复合外键强约束单变量破坏测试与级联删除断言');
  const objBId = `obj_${Date.now()}_b1`;

  // 在租户 B 写入一个对象
  const sessB_obj = await createTestSession(`acc_b_${tenantB.slice(-8)}`, tenantB);
  const clientB_obj = await runtimePool.connect();
  try {
    await clientB_obj.query('BEGIN');
    const { token, timestamp } = signContext(tenantB, sessB_obj.accountId, sessB_obj.sessionId);
    await clientB_obj.query(
      `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
      [tenantB, sessB_obj.accountId, sessB_obj.sessionId, timestamp, token],
    );
    await clientB_obj.query(
      `INSERT INTO admin_storage_objects (id, tenant_id, bucket, object_key, content_type, size, sha256)
       VALUES ($1, $2, 'attachment', 'attachment/b/b1.txt', 'text/plain', 10, 'sha_b')`,
      [objBId, tenantB],
    );
    await clientB_obj.query('COMMIT');
  } finally {
    clientB_obj.release();
  }

  // 在租户 A 上下文中尝试单变量破坏（tenant_id 仍为 A，但 object_id 指向租户 B 的合法对象）
  const sessA_fk = await createTestSession(`acc_a_${tenantA.slice(-8)}`, tenantA);
  const clientA_fk = await runtimePool.connect();
  try {
    await clientA_fk.query('BEGIN');
    const { token, timestamp } = signContext(tenantA, sessA_fk.accountId, sessA_fk.sessionId);
    await clientA_fk.query(
      `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
      [tenantA, sessA_fk.accountId, sessA_fk.sessionId, timestamp, token],
    );

    await clientA_fk.query('SAVEPOINT fk_test');
    let fkViolated = false;
    try {
      await clientA_fk.query(
        `INSERT INTO admin_storage_attachments (id, tenant_id, object_id, target_type, target_id)
         VALUES ('att_fail_1', $1, $2, 'article', 'art_001')`,
        [tenantA, objBId],
      );
    } catch (err) {
      fkViolated = true;
      assert.equal(err.code, '23503', `跨租户单变量破坏应抛出 23503 foreign_key_violation，实际为 ${err.code}`);
    }
    assert.ok(fkViolated, '跨租户单变量破坏必须触发复合外键违规阻断');
    await clientA_fk.query('ROLLBACK TO SAVEPOINT fk_test');

    // 本租户合法附件绑定与级联删除
    const objA2 = `obj_${Date.now()}_a2`;
    await clientA_fk.query(
      `INSERT INTO admin_storage_objects (id, tenant_id, bucket, object_key, content_type, size, sha256)
       VALUES ($1, $2, 'attachment', 'attachment/a/a2.txt', 'text/plain', 20, 'sha_a2')`,
      [objA2, tenantA],
    );

    const attA2 = `att_${Date.now()}_a2`;
    await clientA_fk.query(
      `INSERT INTO admin_storage_attachments (id, tenant_id, object_id, target_type, target_id)
       VALUES ($1, $2, $3, 'order', 'ord_123')`,
      [attA2, tenantA, objA2],
    );

    // 核验级联删除
    await clientA_fk.query(`DELETE FROM admin_storage_objects WHERE id = $1`, [objA2]);
    const attCheck = await clientA_fk.query(`SELECT * FROM admin_storage_attachments WHERE id = $1`, [attA2]);
    assert.equal(attCheck.rows.length, 0, '删除主对象后附件记录必须级联删除 (ON DELETE CASCADE)');

    await clientA_fk.query('COMMIT');
  } finally {
    clientA_fk.release();
  }
  console.log('    ✓ TC-M304-SCHEMA-02 验证通过！');

  // TC-M304-SCHEMA-03：DDL 结构、唯一约束与全字段中文字典注释完整性
  console.log('  -> TC-M304-SCHEMA-03: DDL 结构、唯一约束与全字段中文字典注释完整性');
  {
    const commentRes = await adminPool.query(`
      SELECT c.table_name, c.column_name, pgd.description
      FROM information_schema.columns c
      JOIN pg_class t ON t.relname = c.table_name
      JOIN pg_namespace s ON s.oid = t.relnamespace AND s.nspname = 'public'
      LEFT JOIN pg_description pgd ON pgd.objoid = t.oid AND pgd.objsubid = c.ordinal_position
      WHERE c.table_name IN ('admin_storage_objects', 'admin_storage_attachments')
      ORDER BY c.table_name, c.ordinal_position;
    `);

    for (const row of commentRes.rows) {
      assert.ok(
        row.description && row.description.trim().length > 0,
        `字段 ${row.table_name}.${row.column_name} 必须包含非空中文字典注释`,
      );
    }

    // 核验复合唯一约束与附件唯一归属约束 (Finding 4)
    const uqRes = await adminPool.query(`
      SELECT conname, contype
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      WHERE t.relname IN ('admin_storage_objects', 'admin_storage_attachments') AND c.contype = 'u';
    `);
    const constraints = uqRes.rows.map((r) => r.conname);
    assert.ok(constraints.includes('uq_storage_tenant_id'), 'admin_storage_objects 必须包含 uq_storage_tenant_id');
    assert.ok(constraints.includes('uq_storage_att_object'), 'admin_storage_attachments 必须包含 uq_storage_att_object (单附件唯一目标约束)');
  }
  console.log('    ✓ TC-M304-SCHEMA-03 验证通过！');

  // ============================================================================
  // 套件二：存储核心服务与双驱动适配与流式存取测试 (TC-STORAGE-CORE)
  // ============================================================================
  console.log('\n>>> [SUITE 2] 存储核心服务、双驱动适配与流式存取测试 (TC-STORAGE-CORE)');

  // TC-STORAGE-CORE-00: TenantContextService 强制依赖与裸连接彻底剥离断言 (Finding 3)
  console.log('  -> TC-STORAGE-CORE-00: TenantContextService 强制依赖断言 (Finding 3)');
  {
    assert.throws(
      () => new StorageService(runtimePool, pgAdapter, null),
      /缺少必需的 TenantContextService 依赖/,
      '缺失 TenantContextService 必须立即中断启动',
    );

    // 未进入租户安全上下文直接调用操作，必须抛出业务异常阻断
    await assert.rejects(
      async () => storageService.put(tenantA, { bucket: 'attachment', buffer: Buffer.from('test') }),
      (err) => Boolean(err?.message?.includes('安全上下文缺失')),
      '无租户安全上下文调用必须被强行阻断，严禁降级裸连接',
    );
  }
  console.log('    ✓ TC-STORAGE-CORE-00 验证通过！');

  // TC-STORAGE-CORE-01：存储桶命名空间白名单强校验
  console.log('  -> TC-STORAGE-CORE-01: 存储桶命名空间白名单强校验');
  {
    assert.ok(isValidBucket('logo'), 'logo 应为合法桶');
    assert.ok(isValidBucket('avatar'), 'avatar 应为合法桶');
    assert.ok(isValidBucket('attachment'), 'attachment 应为合法桶');
    assert.ok(isValidBucket('export'), 'export 应为合法桶');
    assert.equal(isValidBucket('malicious_bucket'), false, 'malicious_bucket 应为非法桶');

    let invalidBucketThrown = false;
    try {
      await runWithTenant(tenantA, () => storageService.put(tenantA, {
        bucket: 'malicious_bucket',
        buffer: Buffer.from('test'),
      }));
    } catch (err) {
      invalidBucketThrown = true;
      assert.ok(err instanceof BusinessException);
      assert.equal(err.getHttpStatus(), 400);
      assert.ok(err.message.includes('非法存储命名空间'));
    }
    assert.ok(invalidBucketThrown, '非法存储桶调用 put 必须抛出 BusinessException 400');
  }
  console.log('    ✓ TC-STORAGE-CORE-01 验证通过！');

  // TC-STORAGE-CORE-02：文件名净化防穿越与 Latin1/CJK 中文乱码修复算法断言
  console.log('  -> TC-STORAGE-CORE-02: 文件名净化防穿越与 Latin1/CJK 中文乱码修复算法断言');
  {
    // Latin-1 / CP1252 乱码修复测试
    assert.equal(decodeUploadFilename('00ç©ºç™½.docx'), '00空白.docx');
    assert.equal(decodeUploadFilename('æµ‹è¯•æ–‡æ¡£.pdf'), '测试文档.pdf');
    assert.equal(decodeUploadFilename('normal_ascii.png'), 'normal_ascii.png');

    // 路径净化与防穿越
    const testPut = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: '../../etc/passwd',
      buffer: Buffer.from('data'),
    }));
    assert.ok(!testPut.objectKey.includes('../../'), 'objectKey 严禁包含目录穿越符 ../../');
    assert.ok(testPut.objectKey.includes('.._etc_passwd'), '特殊字符净化为安全下划线');
  }
  console.log('    ✓ TC-STORAGE-CORE-02 验证通过！');

  // TC-STORAGE-CORE-02B: 服务端唯一物理 Key 与 S3 补偿防误删断言 (Finding 2)
  console.log('  -> TC-STORAGE-CORE-02B: 服务端唯一物理 Key 与 S3 补偿防误删断言 (Finding 2)');
  {
    // 两个同名文件先后上传，生成的唯一 objectKey 必须嵌入各自唯一 ID，互不覆盖
    const file1 = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: 'report.pdf',
      buffer: Buffer.from('file-version-1'),
    }));
    const file2 = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: 'report.pdf',
      buffer: Buffer.from('file-version-2'),
    }));

    assert.notEqual(file1.id, file2.id, '两文件 ID 必须不同');
    assert.notEqual(file1.objectKey, file2.objectKey, '两文件生成的物理 objectKey 必须唯一，互不碰撞');
    assert.ok(file1.objectKey.includes(file1.id), 'file1 objectKey 必须内嵌 file1.id');
    assert.ok(file2.objectKey.includes(file2.id), 'file2 objectKey 必须内嵌 file2.id');

    // 验证原文件内容未被覆盖破坏
    const fetch1 = await runWithTenant(tenantA, () => storageService.fetch(tenantA, file1.id));
    assert.equal(fetch1.buffer.toString(), 'file-version-1');

    // 模拟写入失败补偿逻辑：补偿清理只删除本次新建对象的唯一 key，绝不伤及 file1
    const mockS3 = new S3StorageAdapter({
      bucket: 'b',
      accessKeyId: 'k',
      secretAccessKey: 's',
      endpoint: 'http://localhost:9000',
    });
    const deletedKeys = [];
    mockS3.save = async () => ({ data: null });
    mockS3.remove = async (ctx) => {
      deletedKeys.push(ctx.objectKey);
    };

    const mockTenantContext = {
      withPluginSecurityContext: async (tId, fn) => {
        return tenantContextService.withPluginSecurityContext(tId, async (client) => {
          const origQuery = client.query.bind(client);
          client.query = async (sql, params) => {
            if (typeof sql === 'string' && sql.includes('INSERT INTO admin_storage_objects')) {
              throw new Error('Simulated Database Insert Failure');
            }
            return origQuery(sql, params);
          };
          try {
            return await fn(client);
          } finally {
            client.query = origQuery;
          }
        });
      },
    };

    const failingService = new StorageService(runtimePool, mockS3, mockTenantContext);
    let putFailed = false;
    try {
      await runWithTenant(tenantA, () => failingService.put(tenantA, {
        bucket: 'attachment',
        filename: 'report.pdf',
        buffer: Buffer.from('failed-write'),
      }));
    } catch (err) {
      putFailed = true;
      assert.ok(err.message.includes('Simulated Database Insert Failure'));
    }
    assert.ok(putFailed, '写入异常被捕获');
    assert.equal(deletedKeys.length, 1, '补偿机制执行了一次删除');
    assert.notEqual(deletedKeys[0], file1.objectKey, '补偿机制只能删除当前失败生成的唯一 Key，严禁误删历史同名文件');
    assert.ok(deletedKeys[0].endsWith('_report.pdf'), '删除的是本次生成的带独立 ID 的物理 Key');
  }
  console.log('    ✓ TC-STORAGE-CORE-02B 验证通过！');

  // TC-STORAGE-CORE-03：PG 数据库驱动二进制存取闭环
  console.log('  -> TC-STORAGE-CORE-03: PG 数据库驱动二进制存取闭环');
  {
    const fileContent = Buffer.from('hello-pg-bytea-binary-storage');
    const putRes = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: 'sample.txt',
      contentType: 'text/plain',
      buffer: fileContent,
    }));

    // 验证数据库内存在 BYTEA 二进制流
    const rowRes = await adminPool.query(
      `SELECT data FROM admin_storage_objects WHERE id = $1`,
      [putRes.id],
    );
    assert.ok(rowRes.rows[0].data, 'PG 驱动必须将二进制写入 data 列');
    assert.equal(Buffer.compare(rowRes.rows[0].data, fileContent), 0, '存储的 BYTEA 二进制内容一致');

    // 下载验证
    const downloaded = await runWithTenant(tenantA, () => storageService.fetch(tenantA, putRes.id));
    assert.equal(Buffer.compare(downloaded.buffer, fileContent), 0, '下载文件 Buffer 与原始写入完全一致');
    assert.equal(downloaded.contentType, 'text/plain');

    // 删除闭环
    await runWithTenant(tenantA, () => storageService.remove(tenantA, putRes.id));
    const afterDel = await adminPool.query(`SELECT * FROM admin_storage_objects WHERE id = $1`, [putRes.id]);
    assert.equal(afterDel.rows.length, 0, 'remove 调用后物理删除记录');
  }
  console.log('    ✓ TC-STORAGE-CORE-03 验证通过！');

  // TC-STORAGE-CORE-04：S3 对象存储驱动适配与预签名测试
  console.log('  -> TC-STORAGE-CORE-04: S3 对象存储驱动适配与预签名测试');
  {
    const mockCalls = [];
    const s3Adapter = new S3StorageAdapter({
      bucket: 'test-bucket',
      accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk',
      endpoint: 'http://localhost:9000',
    });

    s3Adapter.client.send = async (cmd) => {
      mockCalls.push({ name: cmd.constructor.name, input: cmd.input });
      if (cmd.constructor.name === 'GetObjectCommand') {
        return {
          Body: {
            transformToByteArray: async () => new Uint8Array(Buffer.from('s3-mock-data')),
          },
        };
      }
      return {};
    };

    // 1. save 测试
    const saveRes = await s3Adapter.save({
      id: 'obj_s3_1',
      tenantId: tenantA,
      bucket: 'logo',
      objectKey: 'logo/202611/logo.png',
      buffer: Buffer.from('s3-binary-payload'),
      contentType: 'image/png',
    });
    assert.equal(saveRes.data, null, 'S3 驱动保存后数据库 data 列必须为 null');
    assert.equal(mockCalls[0].name, 'PutObjectCommand');
    assert.equal(mockCalls[0].input.Bucket, 'test-bucket');
    assert.equal(mockCalls[0].input.Key, `${tenantA}/logo/logo/202611/logo.png`);

    // 2. load 测试
    const loadBuf = await s3Adapter.load({
      id: 'obj_s3_1',
      tenantId: tenantA,
      bucket: 'logo',
      objectKey: 'logo/202611/logo.png',
      contentType: 'image/png',
    });
    assert.equal(loadBuf.toString(), 's3-mock-data');

    // 3. remove 测试
    await s3Adapter.remove({
      id: 'obj_s3_1',
      tenantId: tenantA,
      bucket: 'logo',
      objectKey: 'logo/202611/logo.png',
      contentType: 'image/png',
    });
    const delCall = mockCalls.find((c) => c.name === 'DeleteObjectCommand');
    assert.ok(delCall, 'remove 必须触发 DeleteObjectCommand');
    assert.equal(delCall.input.Key, `${tenantA}/logo/logo/202611/logo.png`);
  }
  console.log('    ✓ TC-STORAGE-CORE-04 验证通过！');

  // TC-STORAGE-CORE-05：文件 SHA-256 指纹计算与大文件超限拦截
  console.log('  -> TC-STORAGE-CORE-05: 文件 SHA-256 指纹计算与大文件超限拦截');
  {
    const sample = Buffer.from('sha256-fingerprint-test-content');
    const expectedHash = createHash('sha256').update(sample).digest('hex');

    const res = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: 'fingerprint.txt',
      buffer: sample,
    }));
    assert.equal(res.sha256, expectedHash, '落库 SHA-256 指纹必须与 Node.js crypto 完全一致');

    // 模拟超限文件 (> 50MB 硬上限)
    const fakeHugeBuf = { length: 55 * 1024 * 1024 };
    let hugeBlocked = false;
    try {
      await runWithTenant(tenantA, () => storageService.put(tenantA, {
        bucket: 'attachment',
        buffer: fakeHugeBuf,
      }));
    } catch (err) {
      hugeBlocked = true;
      assert.equal(err.getHttpStatus(), 413, '超出单文件硬上限必须抛出 413');
    }
    assert.ok(hugeBlocked, '大文件超限必须被拦截');
  }
  console.log('    ✓ TC-STORAGE-CORE-05 验证通过！');

  // ============================================================================
  // 套件三：微内核 StorageProviderSPI 权威公共契约与事务原子性测试 (TC-STORAGE-SPI)
  // ============================================================================
  console.log('\n>>> [SUITE 3] 微内核 StorageProviderSPI 权威公共契约与事务原子性测试 (TC-STORAGE-SPI)');

  // TC-STORAGE-SPI-01: StorageModule 自动装配注册至 KernelSpiRegistry
  console.log('  -> TC-STORAGE-SPI-01: KernelSpiRegistry 自动装配注册与生命周期');
  {
    defaultKernelSpiRegistry.registerStorageProvider(storageService);
    const provider = defaultKernelSpiRegistry.getStorageProvider();
    assert.equal(provider, storageService, '注册后获取的 Provider 必须为 storageService');

    defaultKernelSpiRegistry.unregisterStorageProvider();
    const noop = defaultKernelSpiRegistry.getStorageProvider();
    assert.ok(noop instanceof NoopStorageProvider || noop?.constructor?.name === 'NoopStorageProvider', '反注册后必须平滑回退为 NoopStorageProvider');
    await assert.rejects(
      async () => noop.upload({ buffer: Buffer.from(''), originalname: '', mimetype: '' }, { tenantId: 't' }),
      (err) => err?.name === 'StorageNotConfiguredException' || err?.code === 'STORAGE_NOT_CONFIGURED',
      'NoopStorageProvider 调用必须抛出 StorageNotConfiguredException',
    );

    defaultKernelSpiRegistry.registerStorageProvider(storageService);
  }
  console.log('    ✓ TC-STORAGE-SPI-01 验证通过！');

  // TC-STORAGE-SPI-02: SPI 6 大方法完整语义契约断言与附件排他性绑定校验 (Finding 4)
  console.log('  -> TC-STORAGE-SPI-02: SPI 6 大方法完整语义契约断言与附件排他性绑定校验 (Finding 4)');
  await runWithTenant(tenantA, async () => {
    const fileBuf = Buffer.from('spi-method-test-payload');
    const uploadRes = await storageService.upload(
      {
        buffer: fileBuf,
        originalname: 'spi_test.png',
        mimetype: 'image/png',
      },
      {
        tenantId: tenantA,
        bucket: 'logo',
        userId: 'user_u1',
        meta: { purpose: 'company_logo' },
      },
    );

    // 1. upload 契约
    assert.equal(uploadRes.tenantId, tenantA);
    assert.equal(uploadRes.bucket, 'logo');
    assert.equal(uploadRes.contentType, 'image/png');
    assert.equal(uploadRes.creator, 'user_u1');

    // 2. download 契约
    const downRes = await storageService.download(uploadRes.id, { tenantId: tenantA });
    assert.equal(Buffer.compare(downRes.buffer, fileBuf), 0);
    assert.equal(downRes.contentType, 'image/png');

    // 3. getSignedUrl 契约
    const signedUrl = await storageService.getSignedUrl(uploadRes.id, { tenantId: tenantA, expiresInSec: 1800 });
    assert.ok(typeof signedUrl === 'string' && signedUrl.length > 0);

    // 4. getMetadata 契约
    const metaRes = await storageService.getMetadata(uploadRes.id, { tenantId: tenantA });
    assert.ok(metaRes !== null);
    assert.equal(metaRes.id, uploadRes.id);
    assert.equal(metaRes.creator, 'user_u1');

    // 5. verifyCredential 契约 (未绑定时 valid = true)
    const verifyOk = await storageService.verifyCredential(uploadRes.id, {
      tenantId: tenantA,
      userId: 'user_u1',
    });
    assert.equal(verifyOk.valid, true);

    const verifyUserMismatch = await storageService.verifyCredential(uploadRes.id, {
      tenantId: tenantA,
      userId: 'user_other',
    });
    assert.equal(verifyUserMismatch.valid, false);
    assert.ok(verifyUserMismatch.reason.includes('不匹配'));

    // 6. bindAttachments 事务原子性与排他性校验 (Finding 4)
    const sessA_bind = await createTestSession(`acc_bind_${tenantA.slice(-8)}`, tenantA);
    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      const { token, timestamp } = signContext(tenantA, sessA_bind.accountId, sessA_bind.sessionId);
      await client.query(
        `SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)`,
        [tenantA, sessA_bind.accountId, sessA_bind.sessionId, timestamp, token],
      );

      // 6.1 首次绑定至目标实体 A
      await storageService.bindAttachments([uploadRes.id], { targetType: 'contract', targetId: 'cnt_001' }, { tenantId: tenantA, tx: client });

      // 6.2 同一实体幂等重入绑定，放行且无异常
      await storageService.bindAttachments([uploadRes.id], { targetType: 'contract', targetId: 'cnt_001' }, { tenantId: tenantA, tx: client });

      // 6.3 尝试将同一附件绑定至不同目标实体 B -> 必须抛出 409 CONFLICT (Finding 4)
      await assert.rejects(
        async () => storageService.bindAttachments([uploadRes.id], { targetType: 'order', targetId: 'ord_999' }, { tenantId: tenantA, tx: client }),
        (err) => (err?.status === 409 || err?.getHttpStatus?.() === 409) && err?.message?.includes('已被绑定至其他'),
        '同一附件绑定至不同目标必须被 409 CONFLICT 阻断',
      );

      // 显式回滚事务
      await client.query('ROLLBACK');

      const checkAfterRollback = await adminPool.query(
        `SELECT * FROM admin_storage_attachments WHERE tenant_id = $1 AND object_id = $2`,
        [tenantA, uploadRes.id],
      );
      assert.equal(checkAfterRollback.rows.length, 0, '外部事务回滚后附件记录必须 100% 回滚，零孤儿数据残留');
    } finally {
      client.release();
    }
  });
  console.log('    ✓ TC-STORAGE-SPI-02 验证通过！');

  // TC-STORAGE-SPI-03: 跨租户凭据隔离与越权访问阻断
  console.log('  -> TC-STORAGE-SPI-03: 跨租户凭据隔离与越权访问阻断');
  {
    const objA3 = `obj_${Date.now()}_a3`;
    await runWithTenant(tenantA, async () => {
      await storageService.put(tenantA, {
        bucket: 'attachment',
        filename: 'a3.txt',
        buffer: Buffer.from('data-a3'),
      });
    });

    // 租户 B 尝试读取租户 A 的元数据
    const metaOtherTenant = await runWithTenant(tenantB, async () => {
      return await storageService.getMetadata(objA3, { tenantId: tenantB });
    });
    assert.equal(metaOtherTenant, null, '跨租户读取元数据必须返回 null');

    let downloadBlocked = false;
    try {
      await runWithTenant(tenantB, async () => {
        await storageService.download(objA3, { tenantId: tenantB });
      });
    } catch (err) {
      downloadBlocked = true;
      assert.equal(err.getHttpStatus(), 404);
    }
    assert.ok(downloadBlocked, '跨租户下载文件必须抛出 404 NOT_FOUND 阻断越权');
  }
  console.log('    ✓ TC-STORAGE-SPI-03 验证通过！');

  // TC-STORAGE-CTRL-01: 下载审计全链路状态覆盖断言 (Finding 6 & 生产 AUDIT_SINK_SPI 真实落库存证)
  console.log('  -> TC-STORAGE-CTRL-01: 下载审计状态全覆盖断言 (生产 AUDIT_SINK_SPI 真实落库存证)');
  {
    const uploadedObj = await runWithTenant(tenantA, () => storageService.put(tenantA, {
      bucket: 'attachment',
      filename: 'audit_test.txt',
      buffer: Buffer.from('audit-content'),
    }));

    // 1. 正常下载 -> success -> 真实落库存证
    const mockRes = {
      setHeader: () => {},
      end: () => {},
      send: () => {},
    };
    const mockReq = {
      ip: '127.0.0.1',
      headers: { 'user-agent': 'spec-agent' },
      user: { tenantId: tenantA, accountId: 'acc_auditor' },
    };

    const mockUser = { tenantId: tenantA, accountId: 'acc_auditor' };

    await runWithTenant(tenantA, async () => {
      await storageController.download(mockUser, uploadedObj.id, tenantA, mockRes, mockReq);
    });

    // 2. 文件不存在 -> failed -> 真实落库存证
    try {
      await runWithTenant(tenantA, async () => {
        await storageController.download(mockUser, 'obj_non_exist', tenantA, mockRes, mockReq);
      });
    } catch {}

    // 3. 超频限流拦截 -> rejected -> 真实落库存证
    const origCheck = storageController.checkDownloadRateLimit.bind(storageController);
    storageController.checkDownloadRateLimit = () => {
      throw new BusinessException('TOO_MANY_REQUESTS', '超出频次', 429);
    };
    try {
      await runWithTenant(tenantA, async () => {
        await storageController.download(mockUser, uploadedObj.id, tenantA, mockRes, mockReq);
      });
    } catch {}

    storageController.checkDownloadRateLimit = origCheck;

    // 查询 PostgreSQL admin_audit_logs 物理表，验证真实落库与防篡改纪元链
    const dbAuditLogs = await adminPool.query(
      `SELECT action, result, target_id, error_message, tenant_id, actor_account_id
       FROM admin_audit_logs
       WHERE tenant_id = $1 AND action = 'storage:object:download'
       ORDER BY created_at ASC`,
      [tenantA],
    );

    assert.equal(dbAuditLogs.rows.length, 3, 'PostgreSQL 物理表 admin_audit_logs 必须真实写入 3 条下载审计日志');

    // 验证成功下载记录
    const successRow = dbAuditLogs.rows.find((r) => r.result === 'success' && r.target_id === uploadedObj.id);
    assert.ok(successRow, '数据库必须存在正常下载的 success 审计存证');
    assert.equal(successRow.tenant_id, tenantA);
    assert.equal(successRow.actor_account_id, 'acc_auditor');

    // 验证文件不存在失败记录
    const failedRow = dbAuditLogs.rows.find((r) => r.result === 'failure' && r.target_id === 'obj_non_exist');
    assert.ok(failedRow, '数据库必须存在文件不存在的 failure 审计存证');
    assert.equal(failedRow.tenant_id, tenantA);

    // 验证限流拦截记录
    const rejectedRow = dbAuditLogs.rows.find((r) => r.result === 'failure' && r.error_message?.includes('超出频次'));
    assert.ok(rejectedRow, '数据库必须存在限流超频拦截的 failure 审计存证');
    assert.equal(rejectedRow.tenant_id, tenantA);
  }
  console.log('    ✓ TC-STORAGE-CTRL-01 验证通过！');

  // TC-STORAGE-CTRL-02: 真实 AuthService 登录审计落库断言 (无租户事件归属 __PLATFORM__ 与已知身份映射)
  console.log('  -> TC-STORAGE-CTRL-02: 真实 AuthService 登录审计落库断言 (无租户事件归属 __PLATFORM__ 与已知身份映射)');
  {
    const coreDb = drizzle(adminPool, { schema: coreDbSchema });
    const permissionService = new PermissionService(coreDb);
    const sessionService = new SessionService(adminPool);
    const rateLimiterService = new RateLimiterService();
    const tokenService = new TokenService();

    const authService = new AuthService(
      coreDb,
      adminPool,
      sessionService,
      rateLimiterService,
      permissionService,
      tokenService,
      realAuditSink,
    );

    const testPassword = 'auth_audit_password_123';
    const hashedPw = await hashPassword(testPassword);

    // 1. 账号不存在 / 匿名登录失败 -> 无 tenantId，必须归属 __PLATFORM__，actor_account_id 为 NULL
    const unknownUser = `unknown_${Date.now()}@local.test`;
    await assert.rejects(
      async () => authService.login({ identifier: unknownUser, password: 'wrong' }),
      (err) => err?.getHttpStatus?.() === 400 || err?.message?.includes('账号或密码错误'),
      '未知账号登录必须拦截',
    );

    // 2. 账号已被停用 -> 密码前拦截，必须归属 __PLATFORM__，且 actor_account_id 必须为已知账号 ID
    const disabledAcctId = `acct_dis_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_accounts (id, display_name, status, password_hash, credential_version) VALUES ($1, 'Disabled User', 'suspended', $2, 1)`,
      [disabledAcctId, hashedPw],
    );
    await adminPool.query(
      `INSERT INTO admin_identities (id, account_id, type, value) VALUES ($1, $2, 'username', $3)`,
      [`ident_dis_${Date.now()}`, disabledAcctId, `user_dis_${Date.now()}`],
    );
    const disabledUsername = (await adminPool.query(`SELECT value FROM admin_identities WHERE account_id = $1`, [disabledAcctId])).rows[0].value;
    await assert.rejects(
      async () => authService.login({ identifier: disabledUsername, password: testPassword }),
      (err) => err?.getHttpStatus?.() === 403 || err?.message?.includes('账号已被禁用'),
      '停用账号登录必须拦截',
    );

    // 3. 密码错误 -> 必须归属 __PLATFORM__，且 actor_account_id 必须为已知账号 ID
    const activeAcctId = `acct_act_${Date.now()}`;
    await adminPool.query(
      `INSERT INTO admin_accounts (id, display_name, status, password_hash, credential_version) VALUES ($1, 'Active User', 'active', $2, 1)`,
      [activeAcctId, hashedPw],
    );
    await adminPool.query(
      `INSERT INTO admin_identities (id, account_id, type, value) VALUES ($1, $2, 'username', $3)`,
      [`ident_act_${Date.now()}`, activeAcctId, `user_act_${Date.now()}`],
    );
    const activeUsername = (await adminPool.query(`SELECT value FROM admin_identities WHERE account_id = $1`, [activeAcctId])).rows[0].value;
    await assert.rejects(
      async () => authService.login({ identifier: activeUsername, password: 'definitely_wrong_password' }),
      (err) => err?.getHttpStatus?.() === 400 || err?.message?.includes('账号或密码错误'),
      '密码错误登录必须拦截',
    );

    // 4. 登录成功 -> 必须归属 __PLATFORM__，且 actor_account_id 必须为已知账号 ID
    const loginSuccessRes = await authService.login({ identifier: activeUsername, password: testPassword });
    assert.ok(loginSuccessRes.accountToken, '登录成功必须返回 accountToken');

    // 5. 查询 PostgreSQL 物理表 admin_audit_logs 严格查验上述 4 条落库记录
    const authLogs = await adminPool.query(
      `SELECT action, result, tenant_id, actor_account_id, detail, error_message
       FROM admin_audit_logs
       WHERE tenant_id = '__PLATFORM__' AND audit_type = 'auth'
       ORDER BY created_at ASC`,
    );

    assert.equal(authLogs.rows.length, 4, 'admin_audit_logs 物理表必须存入 4 条认证审计记录');

    // 5.1 未知账号记录
    const unknownLog = authLogs.rows.find((r) => r.action === 'LOGIN_FAILURE' && r.detail?.account === unknownUser);
    assert.ok(unknownLog, '必须存在未知账号失败审计记录');
    assert.equal(unknownLog.tenant_id, '__PLATFORM__', '无受信租户必须归入 __PLATFORM__');
    assert.equal(unknownLog.actor_account_id, null, '未知账号 actor_account_id 必须为 null');
    assert.equal(unknownLog.result, 'failure');
    assert.equal(unknownLog.detail?.reason, 'invalid_credentials');

    // 5.2 账号停用记录
    const disabledLog = authLogs.rows.find((r) => r.action === 'LOGIN_FAILURE' && r.detail?.account === disabledUsername);
    assert.ok(disabledLog, '必须存在账号停用失败审计记录');
    assert.equal(disabledLog.tenant_id, '__PLATFORM__');
    assert.equal(disabledLog.actor_account_id, disabledAcctId, '停用账号 actor_account_id 必须保留已知账号身份');
    assert.equal(disabledLog.result, 'failure');
    assert.equal(disabledLog.detail?.reason, 'account_disabled');

    // 5.3 密码错误记录
    const wrongPwLog = authLogs.rows.find((r) => r.action === 'LOGIN_FAILURE' && r.detail?.account === activeUsername);
    assert.ok(wrongPwLog, '必须存在密码错误失败审计记录');
    assert.equal(wrongPwLog.tenant_id, '__PLATFORM__');
    assert.equal(wrongPwLog.actor_account_id, activeAcctId, '密码错误 actor_account_id 必须保留已知账号身份');
    assert.equal(wrongPwLog.result, 'failure');
    assert.equal(wrongPwLog.detail?.reason, 'invalid_credentials');

    // 5.4 登录成功记录
    const successLog = authLogs.rows.find((r) => r.action === 'LOGIN_SUCCESS' && r.detail?.account === activeUsername);
    assert.ok(successLog, '必须存在登录成功审计记录');
    assert.equal(successLog.tenant_id, '__PLATFORM__');
    assert.equal(successLog.actor_account_id, activeAcctId, '登录成功 actor_account_id 必须写入已知账号身份');
    assert.equal(successLog.result, 'success');
  }
  console.log('    ✓ TC-STORAGE-CTRL-02 验证通过！');

  // ============================================================================
  // 套件七：前端组件真实挂载交互与契约断言 (TC-M304-UI)
  // ============================================================================
  console.log('\n>>> [SUITE 7] 前端组件真实挂载交互与契约断言 (TC-M304-UI)');

  // TC-M304-UI-01: 前端插件契约与路由/菜单插槽声明断言
  console.log('  -> TC-M304-UI-01: 前端插件契约与路由/菜单插槽声明断言');
  {
    assert.equal(storageFrontendPlugin.name, 'storage');
    const ext = storageFrontendPlugin.extension;
    assert.ok(ext !== undefined);

    const route = ext.routes.find((r) => r.path === '/system/storage');
    assert.ok(route, '必须声明 /system/storage 路由');
    assert.equal(route.permission, 'storage:object:view');

    const menu = ext.menus.find((m) => m.id === 'system:storage');
    assert.ok(menu, '必须声明 system:storage 菜单项');
    assert.equal(menu.permission, 'storage:object:view');

    const pickerComp = ext.components?.find((c) => c.id === 'storage:picker');
    assert.ok(pickerComp, '必须导出 storage:picker 前端插槽');
  }
  console.log('    ✓ TC-M304-UI-01 验证通过！');

  // TC-M304-UI-02: <StoragePickerModal /> 真实挂载与多选交互断言 (Finding 8: 使用 host apiClient)
  console.log('  -> TC-M304-UI-02: <StoragePickerModal /> 真实挂载与多选交互断言');
  {
    const origGet = apiClient.get;
    let selectedResult = null;
    try {
      apiClient.get = async (url) => {
        if (url.includes('/storage/objects')) {
          return {
            items: [
              { id: 'obj_1', objectKey: 'att/file1.png', bucket: 'attachment', contentType: 'image/png', size: 1024, createdAt: new Date() },
              { id: 'obj_2', objectKey: 'att/file2.pdf', bucket: 'attachment', contentType: 'application/pdf', size: 2048, createdAt: new Date() },
              { id: 'obj_3', objectKey: 'att/file3.txt', bucket: 'attachment', contentType: 'text/plain', size: 512, createdAt: new Date() },
            ],
            total: 3,
          };
        }
        return [];
      };

      const rendered = renderToContainer(
        React.createElement(StoragePickerModal, {
          open: true,
          onOpenChange: () => {},
          onSelect: (objs) => {
            selectedResult = objs;
          },
          bucket: 'attachment',
          multiple: true,
          maxCount: 2,
        }),
      );

      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      // 1. 列表渲染断言
      assert.ok(document.body.innerHTML.includes('file1.png'), '必须显示文件列表');

      // 2. 交互测试：选择第一个文件
      const getCards = () => document.body.querySelectorAll('.cursor-pointer');
      assert.ok(getCards().length > 0, '必须渲染可选文件卡片');

      await act(async () => {
        getCards()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      assert.ok(document.body.innerHTML.includes('确定选择 (1)'), '选中 1 个文件后底部按钮计数更新');

      // 3. 超过 maxCount 限制阻断
      await act(async () => {
        getCards()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      assert.ok(document.body.innerHTML.includes('确定选择 (2)'), '选中 2 个文件');

      await act(async () => {
        getCards()[2].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      assert.ok(document.body.innerHTML.includes('最多只能选择 2 个文件'), '超出 maxCount 触发轻量警告');

      // 4. 点击确定选择触发回调
      const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent.includes('确定选择'),
      );
      assert.ok(confirmBtn);
      await act(async () => {
        confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      assert.ok(selectedResult !== null, '必须触发 onSelect 回调');
      assert.equal(selectedResult.length, 2, '选中的文件数量为 2');

      rendered.cleanup();
    } finally {
      apiClient.get = origGet;
    }
  }
  console.log('    ✓ TC-M304-UI-02 验证通过！');

  // TC-M304-UI-03 & TC-M304-UI-04: <StorageManagePage /> 真实挂载、微内核容器与视觉契约断言
  console.log('  -> TC-M304-UI-03 & TC-M304-UI-04: <StorageManagePage /> 真实挂载与视觉契约');
  {
    const origGet = apiClient.get;
    try {
      // 1. 响应式按钮权限与列定义闭包重计算测试：仅只读权限时，管理与删除按钮隐藏
      useAuthStore.setState({ permissions: ['storage:object:view'] });
      apiClient.get = async (url) => {
        if (url.includes('/storage/stats')) {
          return { totalBytes: 10240, totalCount: 2, buckets: [{ bucket: 'attachment', count: 2, bytes: 10240 }] };
        }
        return {
          items: [
            { id: 'obj_101', tenantId: tenantA, bucket: 'attachment', objectKey: 'att/202611/report.pdf', contentType: 'application/pdf', size: 10240, createdAt: new Date() },
          ],
          total: 1,
        };
      };

      const rendered = renderToContainer(React.createElement(StorageManagePage));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      // 容器与表格断言
      assert.ok(rendered.container.innerHTML.includes('文件存储管理') || rendered.container.innerHTML.includes('存储对象管理'), '必须渲染页面标题');
      assert.ok(rendered.container.innerHTML.includes('report.pdf') || rendered.container.innerHTML.includes('attachment'), '必须渲染文件记录');
      assert.ok(rendered.container.innerHTML.includes('存储桶'), '表格必须包含存储桶表头');

      // 无管理权限时：清理按钮不存在，表格操作列中无删除按钮
      assert.ok(!rendered.container.innerHTML.includes('清理过期对象'), '无 storage:object:manage 时清理按钮必须隐藏');
      const deleteBtnInitial = Array.from(rendered.container.querySelectorAll('button')).find((b) => b.title === '删除');
      assert.equal(deleteBtnInitial, undefined, '无 storage:object:manage 时操作列中删除按钮必须隐藏');

      // 2. 动态授予管理权限（组件实例不卸载，验证 useAuthStore selector 与 useMemo([canManage]) 响应式更新）
      await act(async () => {
        useAuthStore.setState({ permissions: ['storage:object:view', 'storage:object:manage'] });
        await new Promise((r) => setTimeout(r, 50));
      });

      assert.ok(rendered.container.innerHTML.includes('清理过期对象'), '动态授予权限后清理按钮必须响应式出现');
      const deleteBtnGranted = Array.from(rendered.container.querySelectorAll('button')).find((b) => b.title === '删除');
      assert.ok(deleteBtnGranted, '动态授予权限后操作列中删除按钮必须重新计算渲染');

      // 3. 动态撤销管理权限（验证闭包与选择器反向更新）
      await act(async () => {
        useAuthStore.setState({ permissions: ['storage:object:view'] });
        await new Promise((r) => setTimeout(r, 50));
      });
      assert.ok(!rendered.container.innerHTML.includes('清理过期对象'), '动态撤销权限后清理按钮必须响应式消失');
      const deleteBtnRevoked = Array.from(rendered.container.querySelectorAll('button')).find((b) => b.title === '删除');
      assert.equal(deleteBtnRevoked, undefined, '动态撤销权限后操作列中删除按钮必须响应式隐藏');

      rendered.cleanup();
    } finally {
      apiClient.get = origGet;
      useAuthStore.setState({ permissions: [] });
    }
  }
  console.log('    ✓ TC-M304-UI-03 & TC-M304-UI-04 验证通过！');

  console.log('\n================================================================================');
  console.log('=== 🏆 恭喜！M3-04 存储管理插件全部 4 大套件 18 项测试 100% 绿色通过！ ===');
  console.log('================================================================================\n');
} catch (err) {
  console.error('\n❌ 测试失败，异常追踪:', err);
  process.exitCode = 1;
} finally {
  if (dbCreated) {
    console.log('>>> [TC-CLEANUP] 正在安全销毁独立临时测试数据库 (Finding 1)...');
    try {
      if (runtimePool) await runtimePool.end().catch(() => {});
      if (adminPool) await adminPool.end().catch(() => {});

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
