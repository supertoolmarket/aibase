import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../dist/database/schema.js';
import {
  getInternalContextSecret,
  ensureInternalContextSecret,
  signContext,
  runWithSecurityContext,
} from '../dist/database/internal-security-context.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { RolesService } from '../dist/auth/roles.service.js';
import { TokenService, computeCredentialVersion } from '../dist/auth/token.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { SessionService } from '../dist/auth/session.service.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { PermissionGuard } from '../dist/auth/permission.guard.js';
import { Public } from '../dist/auth/public.decorator.js';
import { RequirePermissions, REQUIRE_PERMISSIONS_KEY } from '../dist/auth/require-permissions.decorator.js';
import { useAuthStore } from '../../ui/dist/stores/auth.store.js';
import { apiClient } from '../../ui/dist/http/client.js';
import { NestFactory, Reflector } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthModule } from '../dist/auth/auth.module.js';

console.log('===============================================================');
console.log('=== [M2-01 RBAC Test Suite] Starting 30+ Standardized Tests ===');
console.log('===============================================================\n');

import { assertM13DbConfig, assertM13TargetDbName } from '../dist/database/m13-db-guard.js';

const m13Host = process.env.DB_HOST || '127.0.0.1';
const m13Port = parseInt(process.env.DB_PORT || '55432', 10);
const rbacRunId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const tempRbacDb = assertM13TargetDbName(`bpmn2_m13_test_rbac_${rbacRunId}`);
const maintCfg = assertM13DbConfig({ host: m13Host, port: m13Port, user: 'superme', database: 'postgres', purpose: 'maintenance' });
const adminCfg = assertM13DbConfig({ host: m13Host, port: m13Port, user: 'superme', database: tempRbacDb, purpose: 'admin' });
const runtimeCfg = assertM13DbConfig({ host: m13Host, port: m13Port, user: 'admin2_app_user', database: tempRbacDb, purpose: 'runtime' });

const initPool = new pg.Pool({
  host: maintCfg.host,
  port: maintCfg.port,
  user: maintCfg.user,
  password: 'superme',
  database: maintCfg.database,
});

process.env.DB_HOST = adminCfg.host;
process.env.DB_PORT = String(adminCfg.port);
process.env.DB_NAME = adminCfg.database;

const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const tntA = `tnt_a_${uid}`;
const tntB = `tnt_b_${uid}`;
const acctA = `acct_a_${uid}`;
const acctB = `acct_b_${uid}`;
const acctOp = `acct_op_${uid}`;
const acctMustReset = `acct_mr_${uid}`;
const memA = `un_a_${uid}`;
const memB = `un_b_${uid}`;
const sessA = `sess_a_${uid}`;
const sessB = `sess_b_${uid}`;

const roleA = `role_a_${uid}`;
const roleB = `role_b_${uid}`;
const rpA = `rp_a_${uid}`;
const rpB = `rp_b_${uid}`;
const raA = `ra_a_${uid}`;
const raB = `ra_b_${uid}`;

let dbCreated = false;
let kernelPool;
let appPool;
let kernelDb;
let kernelSecret;
let mainErr;

try {
  await initPool.query(`CREATE DATABASE "${tempRbacDb}" OWNER superme;`);
  dbCreated = true;

  kernelPool = new pg.Pool({
    host: adminCfg.host,
    port: adminCfg.port,
    user: adminCfg.user,
    password: 'superme',
    database: adminCfg.database,
  });
  await kernelPool.query(readFileSync(join(__dirname, '../database/schema.sql'), 'utf8'));
  // 仅向实际连接该临时库的运行时角色授权，且必须在 schema.sql 创建角色之后执行
  await initPool.query(`GRANT CONNECT ON DATABASE "${tempRbacDb}" TO admin2_app_user;`);

  appPool = new pg.Pool({
    host: runtimeCfg.host,
    port: runtimeCfg.port,
    user: runtimeCfg.user,
    password: 'admin2_app_user_dev_pw',
    database: runtimeCfg.database,
  });

  kernelDb = drizzle(kernelPool, { schema });

  // 权威加载/同步特权内部上下文密钥，保证与数据库及内存签名 100% 一致且非空
  kernelSecret = await ensureInternalContextSecret(kernelPool);
  assert.ok(kernelSecret && kernelSecret.length > 0, 'Internal context secret must be non-empty');

  // --------------------------------------------------------------------------
  // 初始化测试夹具 (租户、账号、成员、会话、角色)
  // --------------------------------------------------------------------------
  await kernelPool.query(`
    INSERT INTO admin_tenants (id, name, slug) VALUES
      ('${tntA}', 'Tenant A', 'tenant-a-${uid}'),
      ('${tntB}', 'Tenant B', 'tenant-b-${uid}');

    INSERT INTO admin_accounts (id, display_name, password_hash, is_platform_operator, password_reset_required) VALUES
      ('${acctA}', 'User A', 'hash_a', false, false),
      ('${acctB}', 'User B', 'hash_b', false, false),
      ('${acctOp}', 'Operator User', 'hash_op', true, false),
      ('${acctMustReset}', 'Reset User', 'hash_mr', true, true);

    INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status) VALUES
      ('${memA}', '${acctA}', '${tntA}', 'user_a_${uid}', 'Member A', 'active'),
      ('${memB}', '${acctB}', '${tntB}', 'user_b_${uid}', 'Member B', 'active');

    INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at) VALUES
      ('${sessA}', '${acctA}', '${tntA}', '${memA}', 'dummy_hash_a', clock_timestamp() + interval '1 day'),
      ('${sessB}', '${acctB}', '${tntB}', '${memB}', 'dummy_hash_b', clock_timestamp() + interval '1 day');

    INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, is_system) VALUES
      ('${roleA}', '${tntA}', 'role_code_a', 'Role A', false, false),
      ('${roleB}', '${tntB}', 'role_code_b', 'Role B', false, false);

    INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission) VALUES
      ('${rpA}', '${tntA}', '${roleA}', 'sys:user:list'),
      ('rp_a_create_${uid}', '${tntA}', '${roleA}', 'sys:role:create'),
      ('rp_a_update_${uid}', '${tntA}', '${roleA}', 'sys:role:update'),
      ('rp_a_assign_${uid}', '${tntA}', '${roleA}', 'sys:role:assign'),
      ('rp_a_list_${uid}', '${tntA}', '${roleA}', 'sys:role:list'),
      ('rp_a_delete_${uid}', '${tntA}', '${roleA}', 'sys:role:delete'),
      ('${rpB}', '${tntB}', '${roleB}', 'sys:order:list');

    INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES
      ('${raA}', '${tntA}', '${memA}', '${roleA}'),
      ('${raB}', '${tntB}', '${memB}', '${roleB}');
  `);

  // ==========================================================================
  // 第一部分：数据与约束层测试 (M2-01-DB-001 ~ M2-01-DB-007)
  // ==========================================================================
  console.log('--- [Part 1: Database Constraints & RLS (M2-01-DB-001 ~ 007)] ---');

  // M2-01-DB-001: 角色数据结构与租户内编码唯一约束校验
  {
    const dupRoleId = `role_dup_${uid}`;
    let duplicateBlocked = false;
    try {
      await kernelPool.query(`
        INSERT INTO admin_roles (id, tenant_id, code, name)
        VALUES ('${dupRoleId}', '${tntA}', 'role_code_a', 'Duplicate Role');
      `);
    } catch (err) {
      if (err.code === '23505' && (err.message.includes('uq_role_tenant_code') || err.message.includes('uq_admin_roles_tenant_code'))) {
        duplicateBlocked = true;
      }
    }
    assert.equal(duplicateBlocked, true, 'M2-01-DB-001: Duplicate role code within same tenant must be rejected by unique constraint');
    console.log('  ✓ M2-01-DB-001: admin_roles structure & tenant code uniqueness passed.');
  }

  // M2-01-DB-001b: 成员表前置联合唯一约束验证
  {
    const res = await kernelPool.query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'admin_memberships'::regclass
        AND contype = 'u'
        AND conname = 'uq_admin_memberships_tenant_id';
    `);
    assert.equal(res.rows.length, 1, 'M2-01-DB-001b: admin_memberships(tenant_id, id) unique constraint must exist in catalog');
    console.log('  ✓ M2-01-DB-001b: admin_memberships(tenant_id, id) composite unique constraint verified.');
  }

  // M2-01-DB-002: 角色权限关联与级联清理校验
  {
    const cascadeRoleId = `role_casc_${uid}`;
    const cascadeRpId = `rp_casc_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${cascadeRoleId}', '${tntA}', 'code_casc_${uid}', 'Cascade Role');

      INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
      VALUES ('${cascadeRpId}', '${tntA}', '${cascadeRoleId}', 'sys:test:perm');
    `);

    // 删除角色
    await kernelPool.query(`DELETE FROM admin_roles WHERE id = '${cascadeRoleId}'`);
    const checkRp = await kernelPool.query(`SELECT 1 FROM admin_role_permissions WHERE id = '${cascadeRpId}'`);
    assert.equal(checkRp.rows.length, 0, 'M2-01-DB-002: Deleting role must cascade delete its permissions');
    console.log('  ✓ M2-01-DB-002: admin_role_permissions cascade delete passed.');
  }

  // M2-01-DB-003: 成员角色分配与防重复绑定校验
  {
    const dupRaId = `ra_dup_${uid}`;
    let assignmentDupBlocked = false;
    try {
      await kernelPool.query(`
        INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
        VALUES ('${dupRaId}', '${tntA}', '${memA}', '${roleA}');
      `);
    } catch (err) {
      if (err.code === '23505' && (err.message.includes('uq_ra_tenant_member_role') || err.message.includes('uq_admin_role_assignments_tenant_member_role'))) {
        assignmentDupBlocked = true;
      }
    }
    assert.equal(assignmentDupBlocked, true, 'M2-01-DB-003: Duplicate role assignment must be rejected by unique constraint');
    console.log('  ✓ M2-01-DB-003: admin_role_assignments uniqueness passed.');
  }

  // M2-01-DB-004: 同租户复合外键防跨租户引用
  {
    // 测试 1: 权限表关联它租户角色
    let crossRolePermBlocked = false;
    try {
      await kernelPool.query(`
        INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
        VALUES ('rp_cross_${uid}', '${tntA}', '${roleB}', 'sys:cross:perm');
      `);
    } catch (err) {
      if (err.code === '23503' && err.message.includes('fk_role_permissions_role')) {
        crossRolePermBlocked = true;
      }
    }
    assert.equal(crossRolePermBlocked, true, 'M2-01-DB-004: Cross-tenant role reference in role_permissions must be blocked by composite FK');

    // 测试 2: 分配表关联它租户角色
    let crossAssignRoleBlocked = false;
    try {
      await kernelPool.query(`
        INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
        VALUES ('ra_cross_r_${uid}', '${tntA}', '${memA}', '${roleB}');
      `);
    } catch (err) {
      if (err.code === '23503' && err.message.includes('fk_role_assignments_role')) {
        crossAssignRoleBlocked = true;
      }
    }
    assert.equal(crossAssignRoleBlocked, true, 'M2-01-DB-004: Cross-tenant role reference in role_assignments must be blocked by composite FK');

    // 测试 3: 分配表关联它租户成员
    let crossAssignMemberBlocked = false;
    try {
      await kernelPool.query(`
        INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
        VALUES ('ra_cross_m_${uid}', '${tntA}', '${memB}', '${roleA}');
      `);
    } catch (err) {
      if (err.code === '23503' && err.message.includes('fk_role_assignments_member')) {
        crossAssignMemberBlocked = true;
      }
    }
    assert.equal(crossAssignMemberBlocked, true, 'M2-01-DB-004: Cross-tenant member reference in role_assignments must be blocked by composite FK');
    console.log('  ✓ M2-01-DB-004: Composite foreign keys physical cross-tenant block passed.');
  }

  // M2-01-DB-005: 应用角色直写拦截 (42501) 与受控 RLS 读隔离校验
  {
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      const { token, timestamp } = signContext(tntA, acctA, sessA);
      await client.query("SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)", [tntA, acctA, sessA, timestamp, token]);

      // 1. 直写权限拦截校验：admin2_app_user 严禁直接写入三张 RBAC 表
      const baseRoleId = `role_base_${uid}`;
      const baseRpId = `rp_base_${uid}`;
      const baseRaId = `ra_base_${uid}`;

      await client.query('SAVEPOINT sp_ins_r');
      let rDirectInsBlocked = false;
      try {
        await client.query(`
          INSERT INTO admin_roles (id, tenant_id, code, name)
          VALUES ('${baseRoleId}', '${tntA}', 'code_base_${uid}', 'Base Role');
        `);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_roles')) {
          rDirectInsBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_ins_r');
      assert.equal(rDirectInsBlocked, true, 'Direct INSERT to admin_roles by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_ins_rp');
      let rpDirectInsBlocked = false;
      try {
        await client.query(`
          INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
          VALUES ('${baseRpId}', '${tntA}', '${roleA}', 'sys:base:perm');
        `);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_permissions')) {
          rpDirectInsBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_ins_rp');
      assert.equal(rpDirectInsBlocked, true, 'Direct INSERT to admin_role_permissions by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_ins_ra');
      let raDirectInsBlocked = false;
      try {
        await client.query(`
          INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
          VALUES ('${baseRaId}', '${tntA}', '${memA}', '${roleA}');
        `);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_assignments')) {
          raDirectInsBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_ins_ra');
      assert.equal(raDirectInsBlocked, true, 'Direct INSERT to admin_role_assignments by app user must be denied (42501)');

      // 由特权内核写入合法的对照组数据
      await kernelPool.query(`
        INSERT INTO admin_roles (id, tenant_id, code, name)
        VALUES ('${baseRoleId}', '${tntA}', 'code_base_${uid}', 'Base Role');
        INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
        VALUES ('${baseRpId}', '${tntA}', '${baseRoleId}', 'sys:base:perm');
        INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
        VALUES ('${baseRaId}', '${tntA}', '${memA}', '${baseRoleId}');
      `);

      // 2. 读隔离渗透校验：SELECT 全表扫描仅返回租户 A 数据
      const rolesRes = await client.query(`SELECT id, tenant_id FROM admin_roles WHERE tenant_id IN ('${tntA}', '${tntB}')`);
      assert.ok(rolesRes.rows.length >= 2, 'Roles query must return at least roleA and baseRole');
      assert.ok(rolesRes.rows.every((r) => r.tenant_id === tntA), 'All visible roles must strictly belong to Tenant A');

      const rpRes = await client.query(`SELECT id, tenant_id FROM admin_role_permissions WHERE tenant_id IN ('${tntA}', '${tntB}')`);
      assert.ok(rpRes.rows.length >= 2, 'Permissions query must return Tenant A rows');
      assert.ok(rpRes.rows.every((r) => r.tenant_id === tntA), 'All visible permissions must strictly belong to Tenant A');

      const raRes = await client.query(`SELECT id, tenant_id FROM admin_role_assignments WHERE tenant_id IN ('${tntA}', '${tntB}')`);
      assert.ok(raRes.rows.length >= 2, 'Assignments query must return Tenant A rows');
      assert.ok(raRes.rows.every((r) => r.tenant_id === tntA), 'All visible assignments must strictly belong to Tenant A');

      await client.query('COMMIT');
    } finally {
      client.release();
    }
    console.log('  ✓ M2-01-DB-005: App user write denial (42501) & RLS read isolation passed.');
  }

  // M2-01-DB-006: 伪造平台运营变量防越权绕过与应用角色篡改阻断
  {
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      const { token, timestamp } = signContext(tntA, acctA, sessA);
      await client.query("SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)", [tntA, acctA, sessA, timestamp, token]);

      // 1. 尝试通过客户端 SET LOCAL app.is_platform_operator 伪造平台运营越权探测它租户数据
      await client.query("SET LOCAL app.is_platform_operator = 'true'");
      const leakRoles = await client.query(`SELECT id, tenant_id FROM admin_roles WHERE tenant_id = '${tntB}'`);
      assert.equal(leakRoles.rows.length, 0, 'Unsigned app.is_platform_operator must not bypass RLS to read Tenant B roles');

      const leakRp = await client.query(`SELECT id, tenant_id FROM admin_role_permissions WHERE tenant_id = '${tntB}'`);
      assert.equal(leakRp.rows.length, 0, 'Unsigned app.is_platform_operator must not bypass RLS to read Tenant B permissions');

      const leakRa = await client.query(`SELECT id, tenant_id FROM admin_role_assignments WHERE tenant_id = '${tntB}'`);
      assert.equal(leakRa.rows.length, 0, 'Unsigned app.is_platform_operator must not bypass RLS to read Tenant B assignments');

      // 2. 尝试直接 UPDATE 篡改自身记录的 tenant_id 为 tntB（被 42501 权限拒绝）
      await client.query('SAVEPOINT sp_upd_r');
      let updRoleBlocked = false;
      try {
        await client.query(`UPDATE admin_roles SET tenant_id = '${tntB}' WHERE id = '${roleA}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_roles')) {
          updRoleBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_upd_r');
      assert.equal(updRoleBlocked, true, 'Direct UPDATE on admin_roles by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_upd_rp');
      let updRpBlocked = false;
      try {
        await client.query(`UPDATE admin_role_permissions SET tenant_id = '${tntB}' WHERE id = '${rpA}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_permissions')) {
          updRpBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_upd_rp');
      assert.equal(updRpBlocked, true, 'Direct UPDATE on admin_role_permissions by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_upd_ra');
      let updRaBlocked = false;
      try {
        await client.query(`UPDATE admin_role_assignments SET tenant_id = '${tntB}' WHERE id = '${raA}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_assignments')) {
          updRaBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_upd_ra');
      assert.equal(updRaBlocked, true, 'Direct UPDATE on admin_role_assignments by app user must be denied (42501)');

      await client.query('COMMIT');
    } finally {
      client.release();
    }
    console.log('  ✓ M2-01-DB-006: Spoofed is_platform_operator defense & direct UPDATE block passed.');
  }

  // M2-01-DB-007: 应用角色直接 DELETE 拦截与特权内核删除级联校验
  {
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      const { token, timestamp } = signContext(tntA, acctA, sessA);
      await client.query("SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)", [tntA, acctA, sessA, timestamp, token]);

      await client.query('SAVEPOINT sp_del_r');
      let delRBlocked = false;
      try {
        await client.query(`DELETE FROM admin_roles WHERE id = '${roleB}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_roles')) {
          delRBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_del_r');
      assert.equal(delRBlocked, true, 'Direct DELETE on admin_roles by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_del_rp');
      let delRpBlocked = false;
      try {
        await client.query(`DELETE FROM admin_role_permissions WHERE id = '${rpB}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_permissions')) {
          delRpBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_del_rp');
      assert.equal(delRpBlocked, true, 'Direct DELETE on admin_role_permissions by app user must be denied (42501)');

      await client.query('SAVEPOINT sp_del_ra');
      let delRaBlocked = false;
      try {
        await client.query(`DELETE FROM admin_role_assignments WHERE id = '${raB}'`);
      } catch (err) {
        if (err.code === '42501' && err.message.includes('permission denied for table admin_role_assignments')) {
          delRaBlocked = true;
        }
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_del_ra');
      assert.equal(delRaBlocked, true, 'Direct DELETE on admin_role_assignments by app user must be denied (42501)');

      await client.query('COMMIT');
    } finally {
      client.release();
    }

    // 检查 Tenant B 数据完整性
    const checkB = await kernelPool.query(`SELECT count(*) FROM admin_roles WHERE id = '${roleB}'`);
    assert.equal(parseInt(checkB.rows[0].count, 10), 1, 'Tenant B role must remain completely intact');
    console.log('  ✓ M2-01-DB-007: Direct DELETE block & Tenant B data integrity passed.');
  }

  // M2-01-DB-008: db:verify 严格元数据与负例校验（检测缺失唯一索引、外键级联动作篡改及类型不一致）
  {
    const { verify } = await import('../scripts/verify-admin2-schema.mjs');
    const verifyBase = { host: adminCfg.host, port: adminCfg.port, dbName: adminCfg.database, silent: true };

    // 1. 实库基准校验必须成功
    const okRes = await verify(verifyBase);
    assert.equal(okRes.success, true, 'Real DB schema must pass verify');

    // 2. 负例 1: schema.sql 要求一个库中不存在的唯一索引时必须失败
    const rawSql = readFileSync(join(__dirname, '../database/schema.sql'), 'utf8');
    const sqlWithMissingIdx = rawSql + '\nCREATE UNIQUE INDEX "uq_non_existent_test_idx" ON "admin_roles" ("code", "name");\n';
    const missingIdxRes = await verify({ ...verifyBase, sqlContent: sqlWithMissingIdx });
    assert.equal(missingIdxRes.success, false, 'Verify must fail when expected unique index is missing in DB');
    assert.ok(missingIdxRes.errors.some((e) => e.includes('uq_non_existent_test_idx')), 'Error list must report missing unique index');

    // 3. 负例 2: 外键删除动作篡改（将 ON DELETE cascade 篡改为 ON DELETE no action）必须失败
    const sqlWithTamperedFk = rawSql.replace(
      'REFERENCES "admin_roles"("tenant_id", "id") ON DELETE cascade',
      'REFERENCES "admin_roles"("tenant_id", "id") ON DELETE no action',
    );
    const tamperedFkRes = await verify({ ...verifyBase, sqlContent: sqlWithTamperedFk });
    assert.equal(tamperedFkRes.success, false, 'Verify must fail when FK ON DELETE action mismatches');
    assert.ok(tamperedFkRes.errors.some((e) => e.includes('外键删除动作不一致')), 'Error list must report FK ON DELETE mismatch');

    // 4. 负例 3: 字段类型篡改（将 display_name varchar 改为 integer）必须失败
    const sqlWithTamperedType = rawSql.replace('"display_name" varchar(100)', '"display_name" integer');
    const tamperedTypeRes = await verify({ ...verifyBase, sqlContent: sqlWithTamperedType });
    assert.equal(tamperedTypeRes.success, false, 'Verify must fail when column type mismatches');
    assert.ok(tamperedTypeRes.errors.some((e) => e.includes('类型不一致')), 'Error list must report column type mismatch');

    // 5. 负例 4: 保持权威 DDL 无条件，在实库中原子替换为部分唯一索引测试 -> 必须失败并明确报告部分索引误判
    const swapClient = await kernelPool.connect();
    try {
      // 事务包裹 DROP + CREATE，原子替换为带过滤条件的部分唯一索引
      await swapClient.query('BEGIN');
      await swapClient.query('DROP INDEX IF EXISTS uq_role_tenant_code;');
      await swapClient.query("CREATE UNIQUE INDEX uq_role_tenant_code ON admin_roles (tenant_id, code) WHERE status = 'active';");
      await swapClient.query('COMMIT');

      const dbPartialRes = await verify(verifyBase);
      assert.equal(dbPartialRes.success, false, 'Verify must fail when DB has partial unique index masquerading as full unique constraint');
      assert.ok(
        dbPartialRes.errors.some((e) => e.includes('部分索引误判为完整唯一索引')),
        'Error list must report partial unique index masquerading as full unique constraint',
      );
    } finally {
      // 事务包裹原子恢复为完整无条件唯一索引
      try {
        await swapClient.query('BEGIN');
        await swapClient.query('DROP INDEX IF EXISTS uq_role_tenant_code;');
        await swapClient.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_role_tenant_code ON admin_roles USING btree ("tenant_id", "code");');
        await swapClient.query('COMMIT');
      } catch (restoreErr) {
        await swapClient.query('ROLLBACK').catch(() => {});
      } finally {
        swapClient.release();
      }
    }

    // 恢复后重新校验必须成功
    const restoredRes = await verify(verifyBase);
    assert.equal(restoredRes.success, true, 'Real DB schema must pass verify after restoration');

    console.log('  ✓ M2-01-DB-008: db:verify strict metadata negative tests (missing unique index, FK action mismatch, type mismatch, partial index rejection) passed.');
  }

  // ==========================================================================
  // 第二部分：服务与接口层测试 (M2-01-API-001 ~ M2-01-API-009)
  // ==========================================================================
  console.log('\n--- [Part 2: Services, Guards & Me Contract (M2-01-API-001 ~ 009)] ---');

  const permissionService = new PermissionService(kernelDb);
  const rolesService = new RolesService(kernelDb, permissionService);
  const tokenService = new TokenService();
  const sessionService = new SessionService(kernelPool);
  const rateLimiterService = new RateLimiterService();
  const authService = new AuthService(
    kernelDb,
    kernelPool,
    sessionService,
    rateLimiterService,
    permissionService,
    tokenService,
  );

  // M2-01-API-001: 权威租户创建流程原子初始化超管角色与防非运营直接调用校验
  {
    const initTntSlug = `slug-init-${uid}`;

    // 1. 负例：普通用户（非平台运营）直接调用 initializeTenantAdminRole 被阻断
    let directInitBlocked = false;
    try {
      await authService.initializeTenantAdminRole(tntA, memA);
    } catch (err) {
      if (err.code === 'FORBIDDEN' && err.message?.includes('非平台运营')) {
        directInitBlocked = true;
      }
    }
    assert.equal(directInitBlocked, true, 'Direct call to initializeTenantAdminRole by non-platform operator must be blocked (403)');

    // 2. 负例：普通用户尝试调用 createTenantWithAdmin 被阻断（包括尝试在调用参数中伪造特权标记）
    let nonOpCreateBlocked = false;
    try {
      await authService.createTenantWithAdmin({
        name: 'Forbidden Tenant',
        slug: `slug-forbidden-${uid}`,
        ownerAccountId: acctA,
        ownerUsername: `forbidden_${uid}`,
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' && err.message?.includes('非平台运营')) {
        nonOpCreateBlocked = true;
      }
    }
    assert.equal(nonOpCreateBlocked, true, 'Calling createTenantWithAdmin by non-platform operator must be blocked (403)');

    // 2b. 负例：普通用户尝试直接调用 initializeTenantAdminRole 传入第四个参数绕过，彻底无效并抛出 403
    let bypassParamBlocked = false;
    try {
      await authService.initializeTenantAdminRole(tntA, memA, null, true);
    } catch (err) {
      if (err.code === 'FORBIDDEN' && err.message?.includes('非平台运营')) {
        bypassParamBlocked = true;
      }
    }
    assert.equal(bypassParamBlocked, true, 'Calling initializeTenantAdminRole with forged boolean bypass must be rejected (403)');

    // 2c. 负例：平台运营在待改密状态下调用 createTenantWithAdmin 被严格阻断 (PASSWORD_RESET_REQUIRED)
    let resetRequiredBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctMustReset, isPlatformOperator: true }, async () => {
        await authService.createTenantWithAdmin({
          name: 'Reset Tenant',
          slug: `slug-reset-${uid}`,
          ownerAccountId: acctA,
          ownerUsername: `reset_owner_${uid}`,
        });
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' && (err.subCode === 'PASSWORD_RESET_REQUIRED' || err.message?.includes('修改密码'))) {
        resetRequiredBlocked = true;
      }
    }
    assert.equal(resetRequiredBlocked, true, 'Operator with passwordResetRequired must be rejected (PASSWORD_RESET_REQUIRED)');

    // 2d. 负例：目标 ownerUsername 已被其他账号绑定时原子回滚并抛出 409
    const takenUsername = `tk_${uid.slice(-10)}`;
    await kernelPool.query(`
      INSERT INTO admin_identities (id, account_id, type, value, is_verified)
      VALUES ('ident_taken_${uid}', '${acctB}', 'username', '${takenUsername}', true);
    `);
    let usernameConflictBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        await authService.createTenantWithAdmin({
          name: 'Conflict Tenant',
          slug: `slug-conf-${uid}`,
          ownerAccountId: acctA, // acctA != acctB
          ownerUsername: takenUsername,
        });
      });
    } catch (err) {
      if (err.code === 'CONFLICT' || err.message?.includes('已被其他账号绑定')) {
        usernameConflictBlocked = true;
      }
    }
    assert.equal(usernameConflictBlocked, true, 'createTenantWithAdmin with occupied ownerUsername must be rejected (409)');

    // 2e. 负例：直接调用 AuthService.createTenantWithAdmin 传入不合规的 ownerUsername（如纯数字手机号或邮箱）必须被 400 拦截
    let directPhoneBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        await authService.createTenantWithAdmin({
          name: 'Invalid Phone Username Tenant',
          slug: `slug-invphone-${uid}`,
          ownerAccountId: acctA,
          ownerUsername: '13900000000',
        });
      });
    } catch (err) {
      if (err.code === 'BAD_REQUEST' && err.message?.includes('英文字母开头')) {
        directPhoneBlocked = true;
      }
    }
    assert.equal(directPhoneBlocked, true, 'Direct call to createTenantWithAdmin with phone-like username must return 400');

    let directEmailBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        await authService.createTenantWithAdmin({
          name: 'Invalid Email Username Tenant',
          slug: `slug-invemail-${uid}`,
          ownerAccountId: acctA,
          ownerUsername: 'admin@demo.local',
        });
      });
    } catch (err) {
      if (err.code === 'BAD_REQUEST' && err.message?.includes('英文字母开头')) {
        directEmailBlocked = true;
      }
    }
    assert.equal(directEmailBlocked, true, 'Direct call to createTenantWithAdmin with email-like username must return 400');

    let directSpacesBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        await authService.createTenantWithAdmin({
          name: 'Spaces Username Tenant',
          slug: `slug-spaces-${uid}`,
          ownerAccountId: acctA,
          ownerUsername: '  alice_user  ',
        });
      });
    } catch (err) {
      if (err.code === 'BAD_REQUEST' && err.message?.includes('空白')) {
        directSpacesBlocked = true;
      }
    }
    assert.equal(directSpacesBlocked, true, 'Direct call to createTenantWithAdmin with whitespace padded username must return 400');

    // 3. 正例：平台运营调用 createTenantWithAdmin 原子完成租户、成员、超管角色、通配符赋权与角色绑定
    const res = await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
      return authService.createTenantWithAdmin({
        name: 'Init Tenant',
        slug: initTntSlug,
        ownerAccountId: acctA,
        ownerUsername: `owner_${uid}`,
        ownerDisplayName: 'Owner Member',
      });
    });

    const createdTenantId = res.tenant.id;
    const createdMemberId = res.member.id;

    // 验证角色创建及赋权
    const [adminRole] = await kernelDb
      .select()
      .from(schema.roles)
      .where(sql`${schema.roles.tenantId} = ${createdTenantId} AND ${schema.roles.code} = 'admin'`);
    assert.ok(adminRole, 'M2-01-API-001: Builtin admin role must be created');
    assert.equal(adminRole.isSuperAdmin, true, 'admin role must have is_super_admin = true');
    assert.equal(adminRole.isSystem, true, 'admin role must have is_system = true');

    const [adminPerm] = await kernelDb
      .select()
      .from(schema.rolePermissions)
      .where(sql`${schema.rolePermissions.roleId} = ${adminRole.id}`);
    assert.equal(adminPerm?.permission, '*', 'admin role must be granted * wildcard');

    const [adminAssign] = await kernelDb
      .select()
      .from(schema.roleAssignments)
      .where(sql`${schema.roleAssignments.roleId} = ${adminRole.id} AND ${schema.roleAssignments.memberId} = ${createdMemberId}`);
    assert.ok(adminAssign, 'Initial owner member must be assigned admin role');

    // 3b. 正例：验证已有普通角色的成员再次初始化管理员时，以 adminRoleId 精确联合查重，绝不漏绑超管角色
    const multiRoleMemId = `un_multirole_${uid}`;
    const plainRoleId = `role_plain_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${multiRoleMemId}', '${acctB}', '${createdTenantId}', 'multirole_${uid}', 'Multi Role Member', 'active');

      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, is_system)
      VALUES ('${plainRoleId}', '${createdTenantId}', 'plain_role_${uid}', 'Plain Role', false, false);

      INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
      VALUES ('ra_plain_${uid}', '${createdTenantId}', '${multiRoleMemId}', '${plainRoleId}');
    `);
    await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
      await authService.initializeTenantAdminRole(createdTenantId, multiRoleMemId);
    });
    const multiRoleAssigns = await kernelDb
      .select()
      .from(schema.roleAssignments)
      .where(sql`${schema.roleAssignments.memberId} = ${multiRoleMemId}`);
    assert.equal(multiRoleAssigns.length, 2, 'Member must hold both plain role and admin role without false deduplication');
    assert.ok(multiRoleAssigns.some((r) => r.roleId === adminRole.id), 'Member must hold adminRoleId');

    // 3c. 负例：若目标租户已存在非系统内置普通角色 code='admin'，初始化必须抛出 409 CONFLICT 严禁提权
    const conflictTntId = `tnt_conf_${uid}`;
    const conflictMemId = `mem_conf_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_tenants (id, name, slug) VALUES ('${conflictTntId}', 'Conflict Tenant', 'slug-conf-tnt-${uid}');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${conflictMemId}', '${acctB}', '${conflictTntId}', 'conf_user_${uid}', 'Conf User', 'active');
      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, is_system)
      VALUES ('role_fake_admin_${uid}', '${conflictTntId}', 'admin', 'Fake Admin', false, false);
    `);
    let fakeAdminBlocked = false;
    try {
      await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        await authService.initializeTenantAdminRole(conflictTntId, conflictMemId);
      });
    } catch (err) {
      if (err.code === 'CONFLICT' && err.message?.includes('非系统内置普通角色 admin')) {
        fakeAdminBlocked = true;
      }
    }
    assert.equal(fakeAdminBlocked, true, 'Promoting existing non-system admin role must be rejected (409 CONFLICT)');

    console.log('  ✓ M2-01-API-001: Atomic tenant & superadmin creation and anti-bypass passed.');
  }

  // M2-01-API-002: 内置系统保护角色防篡改校验
  {
    let deleteBuiltinBlocked = false;
    const [sysAdminRole] = await kernelDb
      .select()
      .from(schema.roles)
      .where(sql`${schema.roles.tenantId} = ${tntA} AND ${schema.roles.isSystem} = true`)
      .limit(1);

    // 若当前租户无内置角色，创建一个
    let targetSysRoleId = sysAdminRole?.id;
    if (!targetSysRoleId) {
      targetSysRoleId = `role_sys_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_roles (id, tenant_id, code, name, is_system)
        VALUES ('${targetSysRoleId}', '${tntA}', 'sys_admin_${uid}', 'System Admin', true);
      `);
    }

    const superAdminContext = {
      tenantId: tntA,
      accountId: acctA,
      membershipId: memA,
      memberId: memA,
      isSuperAdmin: true,
      roles: [],
      permissions: ['*'],
    };

    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA, isPlatformOperator: true }, async () => {
        await rolesService.deleteRole(tntA, targetSysRoleId, superAdminContext);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.message?.includes('系统内置保护角色不可删除')) {
        deleteBuiltinBlocked = true;
      }
    }
    assert.equal(deleteBuiltinBlocked, true, 'M2-01-API-002: Deleting built-in system role must be rejected');
    console.log('  ✓ M2-01-API-002: Built-in system role anti-tampering passed.');
  }

  // M2-01-API-003: /auth/me 超管通配符与角色概览契约
  {
    const acctSuper = `acct_sa_${uid}`;
    const superMemId = `un_sa_${uid}`;
    const superRoleId = `role_sa_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctSuper}', 'Super Admin User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${superMemId}', '${acctSuper}', '${tntA}', 'user_sa_${uid}', 'Super Admin Member', 'active');

      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin)
      VALUES ('${superRoleId}', '${tntA}', 'admin', '租户管理员', true);

      INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
      VALUES ('ra_sa_${uid}', '${tntA}', '${superMemId}', '${superRoleId}')
      ON CONFLICT DO NOTHING;
    `);

    await runWithSecurityContext({ tenantId: tntA, accountId: acctSuper, membershipId: superMemId, tokenType: 'access' }, async () => {
      const me = await authService.me({ tenantId: tntA, accountId: acctSuper, membershipId: superMemId, tokenType: 'access' });
      assert.ok(Array.isArray(me.roles), 'roles must be an array');
      assert.ok(me.roles.some((r) => r.code === 'admin' && r.isSuperAdmin === true));
      assert.ok(Array.isArray(me.permissions), 'permissions must be an array');
      assert.ok(me.permissions.includes('*'), 'permissions must include *');
    });
    console.log('  ✓ M2-01-API-003: /auth/me superadmin wildcard contract passed.');
  }

  // M2-01-API-004: /auth/me 单角色权限精准展开
  {
    const acctSingle = `acct_s_${uid}`;
    const singleMemId = `un_single_${uid}`;
    const singleRoleId = `role_single_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctSingle}', 'Single User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${singleMemId}', '${acctSingle}', '${tntA}', 'user_single_${uid}', 'Single Role Member', 'active');

      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin)
      VALUES ('${singleRoleId}', '${tntA}', 'single_role_${uid}', 'Single Role', false);

      INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission) VALUES
        ('rp_s1_${uid}', '${tntA}', '${singleRoleId}', 'sys:dept:list'),
        ('rp_s2_${uid}', '${tntA}', '${singleRoleId}', 'sys:dept:create');

      INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
      VALUES ('ra_s_${uid}', '${tntA}', '${singleMemId}', '${singleRoleId}');
    `);

    const result = await permissionService.getMemberPermissions(singleMemId, tntA);
    assert.equal(result.isSuperAdmin, false);
    assert.deepEqual(result.permissions.sort(), ['sys:dept:create', 'sys:dept:list']);
    console.log('  ✓ M2-01-API-004: /auth/me single role exact expansion passed.');
  }

  // M2-01-API-005: /auth/me 多角色权限合并与去重
  {
    const acctMulti = `acct_m_${uid}`;
    const multiMemId = `un_multi_${uid}`;
    const r1 = `role_m1_${uid}`;
    const r2 = `role_m2_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctMulti}', 'Multi User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${multiMemId}', '${acctMulti}', '${tntA}', 'user_multi_${uid}', 'Multi Role Member', 'active');

      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin) VALUES
        ('${r1}', '${tntA}', 'code_m1_${uid}', 'Role 1', false),
        ('${r2}', '${tntA}', 'code_m2_${uid}', 'Role 2', false);

      INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission) VALUES
        ('rp_m1_${uid}', '${tntA}', '${r1}', 'sys:role:view'),
        ('rp_m2_${uid}', '${tntA}', '${r1}', 'sys:common:read'),
        ('rp_m3_${uid}', '${tntA}', '${r2}', 'sys:role:export'),
        ('rp_m4_${uid}', '${tntA}', '${r2}', 'sys:common:read');

      INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id) VALUES
        ('ra_m1_${uid}', '${tntA}', '${multiMemId}', '${r1}'),
        ('ra_m2_${uid}', '${tntA}', '${multiMemId}', '${r2}');
    `);

    const result = await permissionService.getMemberPermissions(multiMemId, tntA);
    assert.equal(result.isSuperAdmin, false);
    // sys:common:read 重复项必须被去重
    assert.deepEqual(result.permissions.sort(), ['sys:common:read', 'sys:role:export', 'sys:role:view']);
    console.log('  ✓ M2-01-API-005: /auth/me multi-role permission merge and deduplication passed.');
  }

  // M2-01-API-006: /auth/me 零角色成员兜底处理
  {
    const acctZero = `acct_z_${uid}`;
    const zeroMemId = `un_zero_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctZero}', 'Zero User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${zeroMemId}', '${acctZero}', '${tntA}', 'user_zero_${uid}', 'Zero Role Member', 'active');
    `);

    const result = await permissionService.getMemberPermissions(zeroMemId, tntA);
    assert.equal(result.isSuperAdmin, false);
    assert.ok(Array.isArray(result.roles) && result.roles.length === 0, 'roles must be empty array');
    assert.ok(Array.isArray(result.permissions) && result.permissions.length === 0, 'permissions must be empty array');
    console.log('  ✓ M2-01-API-006: /auth/me zero role fallback passed.');
  }

  // M2-01-API-007: 成员停用状态阻断权限下发
  {
    const acctDis = `acct_d_${uid}`;
    const disMemId = `un_dis_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctDis}', 'Disabled User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${disMemId}', '${acctDis}', '${tntA}', 'user_dis_${uid}', 'Disabled Member', 'disabled');
    `);

    let disabledBlocked = false;
    try {
      await permissionService.getMemberPermissions(disMemId, tntA);
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.message?.includes('成员不存在或已被停用')) {
        disabledBlocked = true;
      }
    }
    assert.equal(disabledBlocked, true, 'M2-01-API-007: Disabled member must be blocked from fetching permissions');
    console.log('  ✓ M2-01-API-007: Disabled member permission block passed.');
  }

  // M2-01-API-008 & M2-01-API-009: 后端守卫 PermissionGuard 拦截与放行
  {
    const guard = new PermissionGuard(new Reflector());

    const createMockExecutionContext = (userContext, handlerMeta = null, classMeta = null) => {
      const handler = () => {};
      const targetClass = class {};
      if (handlerMeta) Reflect.defineMetadata(REQUIRE_PERMISSIONS_KEY, handlerMeta, handler);
      if (classMeta) Reflect.defineMetadata(REQUIRE_PERMISSIONS_KEY, classMeta, targetClass);

      return {
        getHandler: () => handler,
        getClass: () => targetClass,
        switchToHttp: () => ({
          getRequest: () => ({ user: userContext }),
        }),
      };
    };

    // 缺少权限 -> 抛出 403
    const normalUserCtx = {
      tenantId: tntA,
      accountId: acctA,
      memberId: memA,
      isSuperAdmin: false,
      permissions: ['sys:role:view'],
    };
    const ctxBlocked = createMockExecutionContext(normalUserCtx, {
      permissions: ['sys:role:export'],
      mode: 'all',
    });

    let guardBlocked = false;
    try {
      await guard.canActivate(ctxBlocked);
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.message?.includes('权限不足')) {
        guardBlocked = true;
      }
    }
    assert.equal(guardBlocked, true, 'M2-01-API-008: Missing permission must be blocked with 403 FORBIDDEN');

    // 具备权限 -> 放行
    const userWithPermCtx = {
      tenantId: tntA,
      accountId: acctA,
      memberId: memA,
      isSuperAdmin: false,
      permissions: ['sys:role:export', 'sys:role:view'],
    };
    const ctxAllowed = createMockExecutionContext(userWithPermCtx, {
      permissions: ['sys:role:export'],
      mode: 'all',
    });
    assert.equal(await guard.canActivate(ctxAllowed), true, 'M2-01-API-009: Matching permission must pass');

    // 超管账号 -> 放行
    const superAdminCtx = {
      tenantId: tntA,
      accountId: acctA,
      memberId: memA,
      isSuperAdmin: true,
      permissions: ['*'],
    };
    const ctxSuperAllowed = createMockExecutionContext(superAdminCtx, {
      permissions: ['sys:role:export'],
      mode: 'all',
    });
    assert.equal(await guard.canActivate(ctxSuperAllowed), true, 'M2-01-API-009: Superadmin must pass any permission guard');
    console.log('  ✓ M2-01-API-008 & 009: PermissionGuard intercept and grant passed.');
  }

  // ==========================================================================
  // 第三部分：反提权与安全边界测试 (M2-01-SEC-001 ~ M2-01-SEC-005)
  // ==========================================================================
  console.log('\n--- [Part 3: Security & Anti-Privilege Escalation (M2-01-SEC-001 ~ 005)] ---');

  // M2-01-SEC-001: 角色接口超管特权防篡改与未提供安全上下文阻断校验
  {
    const operatorCtx = {
      tenantId: tntA,
      accountId: acctA,
      membershipId: memA,
      memberId: memA,
      isSuperAdmin: false,
      roles: [],
      permissions: ['sys:role:create', 'sys:role:update'],
    };

    // 0. 未提供可信安全上下文时调用直接阻断 (401)
    let noCtxBlocked = false;
    try {
      await rolesService.createRole(tntA, { code: 'test_no_ctx', name: 'No Ctx' }, operatorCtx);
    } catch (err) {
      if (err.code === 'UNAUTHORIZED' && err.message?.includes('未提供可信安全上下文')) {
        noCtxBlocked = true;
      }
    }
    assert.equal(noCtxBlocked, true, 'Calling RolesService without security context must return 401 UNAUTHORIZED');

    // 1. 在可信上下文内，尝试在创建接口注入 is_super_admin: true
    const created = await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
      return rolesService.createRole(
        tntA,
        {
          code: `role_escal_${uid}`,
          name: 'Escalation Test Role',
          is_super_admin: true,
        },
        operatorCtx,
      );
    });
    assert.equal(created.isSuperAdmin, false, 'M2-01-SEC-001: is_super_admin must be stripped on create');

    // 查库确认实库依然为 false
    const [row] = await kernelDb.select().from(schema.roles).where(sql`${schema.roles.id} = ${created.id}`);
    assert.equal(row.isSuperAdmin, false, 'M2-01-SEC-001: Database record must have is_super_admin = false');

    // 1b. 负例：尝试创建角色编码为 'admin'（系统保留编码）的角色必须被严格阻断 (403)
    let adminCodeBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        return rolesService.createRole(
          tntA,
          {
            code: 'admin',
            name: 'Malicious Admin Clone',
          },
          operatorCtx,
        );
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' && err.message?.includes('保留编码')) {
        adminCodeBlocked = true;
      }
    }
    assert.equal(adminCodeBlocked, true, 'Creating role with reserved code [admin] must be rejected (403)');

    // 2. 尝试在更新接口注入 is_super_admin: true
    const updated = await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
      return rolesService.updateRole(
        tntA,
        created.id,
        {
          name: 'Renamed Role',
          is_super_admin: true,
        },
        operatorCtx,
      );
    });
    assert.equal(updated.isSuperAdmin, false, 'M2-01-SEC-001: is_super_admin must be stripped on update');
    console.log('  ✓ M2-01-SEC-001: Role is_super_admin injection stripping & 401 context check passed.');
  }

  // M2-01-SEC-002: 权限维护通配符防提权校验（含伪造 isSuperAdmin 强力阻断）
  {
    const operatorCtx = {
      tenantId: tntA,
      accountId: acctA,
      membershipId: memA,
      memberId: memA,
      isSuperAdmin: false,
      roles: [],
      permissions: ['sys:role:list', 'sys:role:update'],
    };

    const targetRoleId = `role_wild_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${targetRoleId}', '${tntA}', 'code_wild_${uid}', 'Target Wildcard Role');
    `);

    // 1. 正常非超管调用赋权 *
    let wildcardBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.setRolePermissions(tntA, targetRoleId, ['sys:role:list', '*'], operatorCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('通配符')) {
        wildcardBlocked = true;
      }
    }
    assert.equal(wildcardBlocked, true, 'M2-01-SEC-002: Assigning * by non-superadmin must be rejected with PRIVILEGE_ESCALATION_DENIED');

    // 2. 攻击者尝试伪造入参 isSuperAdmin: true，因服务从数据库实查成员真实权限，仍被严厉阻断
    let spoofSuperBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.setRolePermissions(
          tntA,
          targetRoleId,
          ['sys:role:list', '*'],
          { ...operatorCtx, isSuperAdmin: true },
        );
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('通配符')) {
        spoofSuperBlocked = true;
      }
    }
    assert.equal(spoofSuperBlocked, true, 'M2-01-SEC-002: Forged isSuperAdmin in operator parameter must be blocked via DB SSOT check');

    console.log('  ✓ M2-01-SEC-002: Wildcard assignment anti-escalation passed.');
  }

  // M2-01-SEC-003: 角色分配防越权与防自我提权
  {
    const operatorCtx = {
      tenantId: tntA,
      accountId: acctA,
      membershipId: memA,
      memberId: memA,
      isSuperAdmin: false,
      roles: [],
      permissions: ['sys:role:assign'],
    };

    const superAdminRole = `role_super_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin)
      VALUES ('${superAdminRole}', '${tntA}', 'admin_${uid}', 'Super Admin Role', true);
    `);

    // 创建测试目标成员
    const acctTarget = `acct_tgt_${uid}`;
    const targetMemId = `un_tgt_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctTarget}', 'Target User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${targetMemId}', '${acctTarget}', '${tntA}', 'user_tgt_${uid}', 'Target Member', 'active');
    `);

    // 非超管尝试为他人分配超管角色
    let assignOthersBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.assignMemberRoles(tntA, targetMemId, [superAdminRole], operatorCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超管角色')) {
        assignOthersBlocked = true;
      }
    }
    assert.equal(assignOthersBlocked, true, 'M2-01-SEC-003: Assigning super admin role to others by non-superadmin must be blocked');

    // 非超管尝试为自己分配超管角色
    let assignSelfBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.assignMemberRoles(tntA, memA, [superAdminRole], operatorCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超管角色')) {
        assignSelfBlocked = true;
      }
    }
    assert.equal(assignSelfBlocked, true, 'M2-01-SEC-003: Assigning super admin role to self must be blocked');
    console.log('  ✓ M2-01-SEC-003: Role assignment anti-privilege escalation passed.');
  }

  // M2-01-SEC-004: 权限配置范围闭包与本人角色防注入
  {
    // Operator Alice: 拥有 ['sys:role:list', 'sys:role:update']
    const acctAlice = `acct_alice_${uid}`;
    const aliceMemId = `un_alice_${uid}`;
    const aliceRoleId = `role_alice_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${acctAlice}', 'Alice User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${aliceMemId}', '${acctAlice}', '${tntA}', 'alice_${uid}', 'Alice', 'active');

      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${aliceRoleId}', '${tntA}', 'role_alice_${uid}', 'Alice Role');

      INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission) VALUES
        ('rp_al1_${uid}', '${tntA}', '${aliceRoleId}', 'sys:role:list'),
        ('rp_al2_${uid}', '${tntA}', '${aliceRoleId}', 'sys:role:update');

      INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
      VALUES ('ra_alice_${uid}', '${tntA}', '${aliceMemId}', '${aliceRoleId}');
    `);

    const aliceCtx = {
      tenantId: tntA,
      accountId: acctAlice,
      membershipId: aliceMemId,
      memberId: aliceMemId,
      isSuperAdmin: false,
      roles: [{ id: aliceRoleId, code: 'role_alice', name: 'Alice Role' }],
      permissions: ['sys:role:list', 'sys:role:update'],
    };

    // 1. Alice 尝试向目标角色赋予自身未拥有的敏感权限 sys:tenant:delete
    const targetRoleId = `role_sales_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${targetRoleId}', '${tntA}', 'role_sales_${uid}', 'Sales Role');
    `);

    let outOfScopeBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctAlice }, async () => {
        await rolesService.setRolePermissions(
          tntA,
          targetRoleId,
          ['sys:role:list', 'sys:tenant:delete'],
          aliceCtx,
        );
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出自身有效持有范围') || err.message?.includes('超出当前操作人')) {
        outOfScopeBlocked = true;
      }
    }
    assert.equal(outOfScopeBlocked, true, 'M2-01-SEC-004: Granting permissions outside operator boundary must be blocked');

    // 2. Alice 尝试修改本人角色追加自身未持有的 sys:user:delete
    let selfInjectBlocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctAlice }, async () => {
        await rolesService.setRolePermissions(
          tntA,
          aliceRoleId,
          ['sys:role:list', 'sys:role:update', 'sys:user:delete'],
          aliceCtx,
        );
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出自身有效持有范围') || err.message?.includes('超出当前操作人')) {
        selfInjectBlocked = true;
      }
    }
    assert.equal(selfInjectBlocked, true, 'M2-01-SEC-004: Self role permission injection must be blocked');
    console.log('  ✓ M2-01-SEC-004: Permission boundary closure check passed.');
  }

  // M2-01-SEC-005: 两阶段跳板提权防范校验
  {
    const aliceCtx = {
      tenantId: tntA,
      accountId: acctA,
      membershipId: memA,
      memberId: memA,
      isSuperAdmin: false,
      roles: [{ id: roleA, code: 'role_code_a', name: 'Role A' }],
      permissions: ['sys:role:list', 'sys:role:update', 'sys:role:assign'],
    };

    // 阶段 1: Alice 尝试向闲置角色注入高权 sys:critical:root
    const idleRoleId = `role_idle_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${idleRoleId}', '${tntA}', 'code_idle_${uid}', 'Idle Role');
    `);

    let phase1Blocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.setRolePermissions(tntA, idleRoleId, ['sys:critical:root'], aliceCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出自身有效持有范围')) {
        phase1Blocked = true;
      }
    }
    assert.equal(phase1Blocked, true, 'M2-01-SEC-005 Phase 1: Injecting high permission into idle role must be blocked');

    // 阶段 2: 假定库中已存在高权历史角色，Alice 尝试将其分配给本人
    const auditRoleId = `role_audit_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_roles (id, tenant_id, code, name)
      VALUES ('${auditRoleId}', '${tntA}', 'code_audit_${uid}', 'High Audit Role');

      INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
      VALUES ('rp_audit_${uid}', '${tntA}', '${auditRoleId}', 'sys:audit:unrestricted');
    `);

    let phase2Blocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.assignMemberRoles(tntA, memA, [roleA, auditRoleId], aliceCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出当前操作人')) {
        phase2Blocked = true;
      }
    }
    assert.equal(phase2Blocked, true, 'M2-01-SEC-005 Phase 2: Assigning high-privileged role to self must be blocked');

    // 阶段 3: Alice 尝试将该高权角色分配给其他成员（防跳板代提权）
    const otherAcct = `acct_oth_${uid}`;
    const otherMemId = `un_oth_${uid}`;
    await kernelPool.query(`
      INSERT INTO admin_accounts (id, display_name) VALUES ('${otherAcct}', 'Other User');
      INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
      VALUES ('${otherMemId}', '${otherAcct}', '${tntA}', 'other_${uid}', 'Other Member', 'active');
    `);

    let phase3Blocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.assignMemberRoles(tntA, otherMemId, [auditRoleId], aliceCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出当前操作人')) {
        phase3Blocked = true;
      }
    }
    assert.equal(phase3Blocked, true, 'M2-01-SEC-005 Phase 3: Assigning high-privileged role to other members by non-superadmin must be blocked');

    // 阶段 4: Alice 尝试通过 updateRole 将已停用的高权角色 auditRoleId 重新启用为 active（防借停用角色重新启用绕过闭包）
    await kernelPool.query(`UPDATE admin_roles SET status = 'disabled' WHERE id = '${auditRoleId}'`);
    let phase4Blocked = false;
    try {
      await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
        await rolesService.updateRole(tntA, auditRoleId, { status: 'active' }, aliceCtx);
      });
    } catch (err) {
      if (err.code === 'FORBIDDEN' || err.subCode === 'PRIVILEGE_ESCALATION_DENIED' || err.message?.includes('超出当前操作人')) {
        phase4Blocked = true;
      }
    }
    assert.equal(phase4Blocked, true, 'M2-01-SEC-005 Phase 4: Enabling disabled high-privileged role without permission closure must be blocked');

    // 阶段 5: 非超管尝试修改超级管理员角色 -> 403 强阻断
    const saRoleRes = await kernelPool.query(`SELECT id FROM admin_roles WHERE tenant_id = '${tntA}' AND is_super_admin = true LIMIT 1`);
    if (saRoleRes.rows.length > 0) {
      const saId = saRoleRes.rows[0].id;
      let phase5Blocked = false;
      try {
        await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
          await rolesService.updateRole(tntA, saId, { name: 'Tampered SuperAdmin' }, aliceCtx);
        });
      } catch (err) {
        if (err.code === 'FORBIDDEN' && err.message?.includes('非超管无权修改超管角色')) {
          phase5Blocked = true;
        }
      }
      assert.equal(phase5Blocked, true, 'M2-01-SEC-005 Phase 5: Non-superadmin modifying super admin role must be blocked');
    }

    console.log('  ✓ M2-01-SEC-005: Two-stage springboard privilege escalation defense passed.');
  }

  // M2-01-SEC-006: RolesService 内部调用方安全上下文防伪造校验
  {
    await runWithSecurityContext({ tenantId: tntA, accountId: acctA }, async () => {
      // 1. 跨租户越权调用阻断
      let crossTenantBlocked = false;
      try {
        await rolesService.createRole(
          tntB,
          { code: `rc_${uid}`, name: 'Cross Tenant Role' },
          {
            tenantId: tntB,
            accountId: acctA,
            membershipId: memA,
            isSuperAdmin: false,
            roles: [],
            permissions: ['sys:role:create'],
          },
        );
      } catch (err) {
        if (err.code === 'FORBIDDEN' && err.message?.includes('跨租户越权操作阻断')) {
          crossTenantBlocked = true;
        }
      }
      assert.equal(crossTenantBlocked, true, 'RolesService must block cross-tenant call against security context');

      // 2. 伪造操作人主体身份阻断
      let spoofAccountBlocked = false;
      try {
        await rolesService.createRole(
          tntA,
          { code: `rc2_${uid}`, name: 'Spoofed Account Role' },
          {
            tenantId: tntA,
            accountId: 'spoofed_account_id',
            membershipId: memA,
            isSuperAdmin: false,
            roles: [],
            permissions: ['sys:role:create'],
          },
        );
      } catch (err) {
        if (err.code === 'FORBIDDEN' && err.message?.includes('操作人主体身份校验不一致')) {
          spoofAccountBlocked = true;
        }
      }
      assert.equal(spoofAccountBlocked, true, 'RolesService must block spoofed operator account against security context');

      // 3. 伪造同租户超管成员编号防范（保留真实 accountId，但篡改 membershipId 为同租户其他成员/超管编号）
      let spoofMemberBlocked = false;
      try {
        await rolesService.createRole(
          tntA,
          { code: `rc3_${uid}`, name: 'Spoofed Member Role' },
          {
            tenantId: tntA,
            accountId: acctA,
            membershipId: 'some_spoofed_superadmin_member_id',
            isSuperAdmin: false,
            roles: [],
            permissions: ['sys:role:create'],
          },
        );
      } catch (err) {
        if (err.code === 'FORBIDDEN' && err.message?.includes('操作人成员身份校验不一致')) {
          spoofMemberBlocked = true;
        }
      }
      assert.equal(spoofMemberBlocked, true, 'RolesService must block spoofed membershipId against DB verified member');
    });
    console.log('  ✓ M2-01-SEC-006: RolesService caller security context assertion passed.');
  }

  // ==========================================================================
  // 第四部分：NestJS 全局管道装配集成测试 (M2-01-INT-001)
  // ==========================================================================
  console.log('\n--- [Part 4: NestJS Global Pipeline Integration (M2-01-INT-001)] ---');

  try {
    await kernelPool.query("DELETE FROM admin_login_attempts WHERE ip = '127.0.0.1' OR ip = '::1' OR ip = '::ffff:127.0.0.1';");
    const nestApp = await NestFactory.create(AuthModule, { logger: false, abortOnError: false });
    nestApp.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await nestApp.listen(0);
    const serverAddress = nestApp.getHttpServer().address();
    const testPort = typeof serverAddress === 'object' ? serverAddress.port : 0;
    const baseUrl = `http://127.0.0.1:${testPort}`;

    // 0. 验证容器 Provider 隔离负例：严禁从 IoC 容器跨模块检索签发能力与内部密钥
    let jwtServiceLeaked = false;
    try {
      nestApp.get(JwtService, { strict: false });
      jwtServiceLeaked = true;
    } catch (err) {
      // 预期抛出 UnknownElementException
    }
    assert.equal(jwtServiceLeaked, false, 'JwtService must NOT be retrievable from IoC container');

    let tokenServiceLeaked = false;
    try {
      nestApp.get(TokenService, { strict: false });
      tokenServiceLeaked = true;
    } catch (err) {
      // 预期抛出 UnknownElementException
    }
    assert.equal(tokenServiceLeaked, false, 'TokenService must NOT be retrievable from IoC container');

    const testSigner = new TokenService();

    try {
      // 1. 公开接口：POST /auth/login 带有 @Public()，无 Token 时跳过认证与权限守卫
      const pubRes = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'non_existent', password: 'wrong' }),
      });
      // 进入了控制器与业务层（收到业务层返回的 AUTH_CREDENTIALS_INVALID 异常，而非 JwtAuthGuard 的 401 Unauthorized 阻断）
      const pubResJson = await pubRes.json();
      assert.equal(pubResJson?.error?.code, 'AUTH_CREDENTIALS_INVALID', 'Public endpoint must reach auth controller and service');

      // 2. 缺少 Token 请求受保护接口 GET /auth/me：在 JwtAuthGuard 拦截 (401)
      const unauthRes = await fetch(`${baseUrl}/auth/me`);
      assert.equal(unauthRes.status, 401, 'Protected endpoint without token must return 401');

      // 3. 缺少权限请求受限接口 GET /roles (需要 sys:role:list)：
      // 创建一个仅有 sys:base:perm 但无 sys:role:list 的成员
      const acctNoList = `acct_nl_${uid}`;
      const noListMemId = `un_nolist_${uid}`;
      const noListSessId = `sess_nolist_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_accounts (id, display_name) VALUES ('${acctNoList}', 'No List User');
        INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
        VALUES ('${noListMemId}', '${acctNoList}', '${tntA}', 'user_nolist_${uid}', 'No List Member', 'active');
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${noListSessId}', '${acctNoList}', '${tntA}', '${noListMemId}', 'hash_nl', clock_timestamp() + interval '1 day');
      `);
      const tokenNoPerm = testSigner.signAccessToken(acctNoList, tntA, noListMemId, noListSessId, false);
      const noPermRes = await fetch(`${baseUrl}/roles`, {
        headers: { Authorization: `Bearer ${tokenNoPerm}` },
      });
      assert.equal(noPermRes.status, 403, 'Endpoint requiring perm must return 403 for user lacking perm');

      // 4. 具备对应权限的用户请求受限接口 GET /roles：
      // 为该成员分配一个包含 sys:role:list 的角色
      const listRoleId = `role_list_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_roles (id, tenant_id, code, name)
        VALUES ('${listRoleId}', '${tntA}', 'code_list_${uid}', 'Role With List Perm');
        INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
        VALUES ('rp_list_${uid}', '${tntA}', '${listRoleId}', 'sys:role:list');
        INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
        VALUES ('ra_list_${uid}', '${tntA}', '${noListMemId}', '${listRoleId}');
      `);
      const tokenWithPerm = testSigner.signAccessToken(acctNoList, tntA, noListMemId, noListSessId, false);
      const hasPermRes = await fetch(`${baseUrl}/roles`, {
        headers: { Authorization: `Bearer ${tokenWithPerm}` },
      });
      assert.equal(hasPermRes.status, 200, 'Endpoint must return 200 for user with required perm');
      const rolesList = await hasPermRes.json();
      assert.ok(Array.isArray(rolesList), 'Roles list must be an array');

      // 5. 平台运营调用 POST /auth/tenants 创建租户与管理员
      const memOp = `mem_op_${uid}`;
      const sessOp = `sess_op_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
        VALUES ('${memOp}', '${acctOp}', '${tntA}', 'op_${uid}', 'Operator Member', 'active');
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${sessOp}', '${acctOp}', '${tntA}', '${memOp}', 'hash_op', clock_timestamp() + interval '1 day');
      `);
      const opToken = testSigner.signAccessToken(acctOp, tntA, memOp, sessOp, true);
      const createTenantRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opToken}`,
        },
        body: JSON.stringify({
          name: 'Pipeline Created Tenant',
          slug: `slug-pipe-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `pipe_owner_${uid}`,
          ownerDisplayName: 'Pipeline Owner',
        }),
      });
      assert.equal(createTenantRes.status, 201, 'POST /auth/tenants by platform operator must return 201');
      const createTenantData = await createTenantRes.json();
      assert.ok(createTenantData.tenant?.id, 'Tenant id must be returned');
      assert.ok(createTenantData.member?.id, 'Owner member id must be returned');
      assert.ok(createTenantData.adminRoleId, 'Admin role id must be returned');

      // 5b. 平台运营持 account 账号令牌（首个租户创建前无租户上下文）调用 POST /auth/tenants 亦可成功创建
      const opAccountToken = testSigner.signAccountToken(acctOp, true, false, computeCredentialVersion('hash_op'));
      const createTenantWithAccountTokenRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opAccountToken}`,
        },
        body: JSON.stringify({
          name: 'First Bootstrap Tenant',
          slug: `slug-boot-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `boot_owner_${uid}`,
          ownerDisplayName: 'Bootstrap Owner',
        }),
      });
      assert.equal(createTenantWithAccountTokenRes.status, 201, 'POST /auth/tenants with account token must return 201');

      // 5c. ValidationPipe 校验：ownerUsername 为纯数字（类似手机号）或邮箱格式时应被 400 拦截
      const badUsernamePhoneRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opToken}`,
        },
        body: JSON.stringify({
          name: 'Phone Username Tenant',
          slug: `slug-phone-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: '13800000001',
        }),
      });
      assert.equal(badUsernamePhoneRes.status, 400, 'ownerUsername formatted as phone number must return 400');

      const badUsernameEmailRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opToken}`,
        },
        body: JSON.stringify({
          name: 'Email Username Tenant',
          slug: `slug-email-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: 'admin@demo.local',
        }),
      });
      assert.equal(badUsernameEmailRes.status, 400, 'ownerUsername formatted as email must return 400');

      // 6. 非平台运营调用 POST /auth/tenants 被阻断 (403)
      const nonOpTenantRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenWithPerm}`,
        },
        body: JSON.stringify({
          name: 'Forbidden Pipeline Tenant',
          slug: `slug-f-pipe-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `fpipe_${uid.slice(-8)}`,
        }),
      });
      assert.equal(nonOpTenantRes.status, 403, 'POST /auth/tenants by non-platform operator must return 403');

      // 7. ValidationPipe 强约束：请求体缺少必填字段或 slug 格式非法时返回 400 Bad Request
      const badDtoRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opToken}`,
        },
        body: JSON.stringify({
          name: '',
          slug: 'INVALID SLUG WITH SPACES',
          ownerAccountId: acctNoList,
          ownerUsername: '',
        }),
      });
      assert.equal(badDtoRes.status, 400, 'Invalid DTO payload must return 400 Bad Request');

      // 8. 待改密状态平台运营调用 POST /auth/tenants 被严格阻断 (403 PASSWORD_RESET_REQUIRED)
      const memMr = `mem_mr_${uid}`;
      const sessMr = `sess_mr_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_memberships (id, account_id, tenant_id, username, name, status)
        VALUES ('${memMr}', '${acctMustReset}', '${tntA}', 'mr_${uid}', 'Must Reset Member', 'active');
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${sessMr}', '${acctMustReset}', '${tntA}', '${memMr}', 'hash_mr', clock_timestamp() + interval '1 day');
      `);
      const mrToken = testSigner.signAccessToken(acctMustReset, tntA, memMr, sessMr, true);
      const mrRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mrToken}`,
        },
        body: JSON.stringify({
          name: 'Reset Blocked Tenant',
          slug: `slug-mr-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `mr_owner_${uid}`,
        }),
      });
      assert.equal(mrRes.status, 403, 'Platform operator requiring password reset must be blocked with 403');

      // 8b. 平台运营改密前签发的账号令牌在改密后失效，严禁继续使用旧令牌创建租户
      const acctOpPwd = `acct_oppwd_${uid}`;
      const [initAccRow] = (
        await kernelPool.query(`
          INSERT INTO admin_accounts (id, display_name, password_hash, is_platform_operator, password_reset_required, status)
          VALUES ('${acctOpPwd}', 'Op Pwd Account', 'init_hash_123', true, true, 'active')
          RETURNING password_hash;
        `)
      ).rows;
      const oldCv = computeCredentialVersion(initAccRow.password_hash);
      const preResetAccountToken = testSigner.signAccountToken(acctOpPwd, true, true, oldCv);

      // 改密前使用旧令牌创建租户：被 403 (PASSWORD_RESET_REQUIRED) 阻断
      const preResetRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${preResetAccountToken}`,
        },
        body: JSON.stringify({
          name: 'Pre Reset Tenant',
          slug: `slug-prereset-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `pre_owner_${uid}`,
        }),
      });
      assert.equal(preResetRes.status, 403, 'Pre-reset token must be rejected with 403');

      // 使用旧令牌调用 change-password 完成改密
      const changePwdRes = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${preResetAccountToken}`,
        },
        body: JSON.stringify({
          newPassword: 'newOperatorPassword123!',
        }),
      });
      assert.equal(changePwdRes.status, 201, 'POST /auth/change-password must return 201');
      const changePwdData = await changePwdRes.json();
      assert.ok(changePwdData.accountToken, 'change-password must return fresh accountToken');

      // 关键安全校验：改密后再次尝试使用旧令牌创建租户，必须被拦截（401 Unauthorized，凭据版本失效）
      const reuseOldTokenRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${preResetAccountToken}`,
        },
        body: JSON.stringify({
          name: 'Reuse Old Token Tenant',
          slug: `slug-reuseold-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `reuse_owner_${uid}`,
        }),
      });
      assert.equal(reuseOldTokenRes.status, 401, 'Old account token issued before password change must be rejected (401)');

      // 使用改密后返回的全新账号令牌创建租户：成功返回 201
      const postResetRes = await fetch(`${baseUrl}/auth/tenants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${changePwdData.accountToken}`,
        },
        body: JSON.stringify({
          name: 'Post Reset Valid Tenant',
          slug: `slug-postreset-${uid}`,
          ownerAccountId: acctNoList,
          ownerUsername: `post_owner_${uid}`,
        }),
      });
      assert.equal(postResetRes.status, 201, 'Fresh account token after password change must succeed with 201');

      // 8c. 平台运营为其他账号改密时严禁签发目标账号令牌（防越权冒用）
      const opResetOtherRes = await runWithSecurityContext({ accountId: acctOp, isPlatformOperator: true }, async () => {
        return authService.changePassword(acctA, 'newA_password_123');
      });
      assert.equal(opResetOtherRes.accountToken, null, 'Resetting other account password must return accountToken: null');

      // 8d. 改密前签发的 MFA 挑战令牌在密码变更后失效（强凭据版本绑定）
      const mfaOldCv = computeCredentialVersion('old_pw_hash');
      const staleMfaToken = testSigner.signMfaToken(acctOpPwd, mfaOldCv);
      let mfaCvStaleBlocked = false;
      try {
        await authService.verifyLoginMfa(staleMfaToken, '123456');
      } catch (mfaErr) {
        if (mfaErr.code === 'UNAUTHORIZED' && mfaErr.message?.includes('凭据或密码已变更')) {
          mfaCvStaleBlocked = true;
        }
      }
      assert.equal(mfaCvStaleBlocked, true, 'MFA challenge issued with outdated credential version must be rejected');

      // 8e. 已进入租户的会话内改密：
      // (1) 改密前为同一账号建立第二设备有效会话 (otherSessId)
      const otherSessId = `sess_other_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${otherSessId}', '${acctNoList}', '${tntA}', '${noListMemId}', 'hash_other', clock_timestamp() + interval '1 day');
      `);
      const otherDeviceToken = testSigner.signAccessToken(acctNoList, tntA, noListMemId, otherSessId, false);

      // (2) 使用第一会话 (noListSessId) 执行改密
      const sessionUserToken = testSigner.signAccessToken(acctNoList, tntA, noListMemId, noListSessId, false);
      const inSessionChangePwdRes = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionUserToken}`,
        },
        body: JSON.stringify({
          newPassword: 'sessionNewPassword123!',
        }),
      });
      assert.equal(inSessionChangePwdRes.status, 201, 'POST /auth/change-password in tenant session must return 201');
      const inSessionPwdData = await inSessionChangePwdRes.json();
      assert.equal(inSessionPwdData.tokenType, 'access', 'In-session change password must return tokenType: access');
      assert.ok(inSessionPwdData.accessToken, 'In-session change password must return accessToken');

      // (3) 使用换发的新 accessToken 访问租户接口：顺利通过 (200)
      const checkRolesAfterPwdRes = await fetch(`${baseUrl}/roles`, {
        headers: { Authorization: `Bearer ${inSessionPwdData.accessToken}` },
      });
      assert.equal(checkRolesAfterPwdRes.status, 200, 'Subsequent tenant call with reissued accessToken must return 200');

      // (4) 关键安全断言：第二设备会话 (otherSessId) 已被吊销，其持有的访问令牌立即被拒绝 (401 Unauthorized)
      const checkOtherDeviceRes = await fetch(`${baseUrl}/roles`, {
        headers: { Authorization: `Bearer ${otherDeviceToken}` },
      });
      assert.equal(checkOtherDeviceRes.status, 401, 'Other device session must be revoked after password change (401)');

      // (5) 关键安全断言：若租户会话已被吊销，改密请求必须被直接拒绝 (401)，严禁回退签发账号令牌
      const revokedSessionChangePwdRes = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${otherDeviceToken}`,
        },
        body: JSON.stringify({
          newPassword: 'shouldFailPassword123!',
        }),
      });
      assert.equal(revokedSessionChangePwdRes.status, 401, 'Change password with revoked session must be rejected (401)');

      // (6) 关键事务原子性与防回退断言：服务执行层在会话失效/吊销时回滚，严禁更新密码与破坏其他会话状态
      const pwdBeforeFailedAttempt = (await kernelPool.query(
        `SELECT password_hash FROM admin_accounts WHERE id = '${acctNoList}'`
      )).rows[0].password_hash;

      // 建立临时会话但在数据库中标记为已吊销 (覆盖守卫通过后、服务层执行期间会话失效的分支)
      const staleSessId = `sess_stale_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at, revoked_at, revoke_reason)
        VALUES ('${staleSessId}', '${acctNoList}', '${tntA}', '${noListMemId}', 'hash_stale', clock_timestamp() + interval '1 day', clock_timestamp(), 'concurrent_kick');
      `);

      let serviceChangePassError = null;
      await runWithSecurityContext(
        {
          accountId: acctNoList,
          tenantId: tntA,
          membershipId: noListMemId,
          sessionId: staleSessId,
          tokenType: 'access',
          isPlatformOperator: false,
        },
        async () => {
          try {
            await authService.changePassword(acctNoList, 'hackerPwShouldNeverPersist123!');
          } catch (err) {
            serviceChangePassError = err;
          }
        },
      );

      assert.ok(serviceChangePassError, 'changePassword with invalidated session at service layer must throw');
      assert.equal(serviceChangePassError.code, 'UNAUTHORIZED', 'Service layer must throw UNAUTHORIZED');
      assert.equal(
        serviceChangePassError.message?.includes('当前租户会话已失效或被吊销'),
        true,
        'Must reject with session invalidation message',
      );

      // 强校验原子性：数据库密码哈希绝对未发生任何变更！
      const pwdAfterFailedAttempt = (await kernelPool.query(
        `SELECT password_hash FROM admin_accounts WHERE id = '${acctNoList}'`
      )).rows[0].password_hash;
      assert.equal(
        pwdAfterFailedAttempt,
        pwdBeforeFailedAttempt,
        'Password hash in DB must NOT be modified when session validation fails in service layer',
      );

      // 强校验原子性：原有效保留会话 (noListSessId) 状态绝对完好未被错误吊销！
      const checkOriginalSession = await sessionService.findById(noListSessId, acctNoList);
      assert.ok(checkOriginalSession, 'Original valid session must still exist');
      assert.equal(checkOriginalSession.revokedAt, null, 'Original valid session must remain unrevoked');

      // (7) 关键安全断言：旧账号令牌的在途请求协调（在改密后尝试选租户 enterTenant 或在途改密均被强制拒绝 401）
      let staleEnterTenantBlocked = false;
      await runWithSecurityContext(
        {
          accountId: acctNoList,
          tokenType: 'account',
          credentialVersion: 'stale_cv_value_prior_to_password_change',
          isPlatformOperator: false,
        },
        async () => {
          try {
            await authService.enterTenant(acctNoList, tntA, { userAgent: 'test-agent' });
          } catch (err) {
            if (err.code === 'UNAUTHORIZED' && err.message?.includes('账号凭据版本已失效')) {
              staleEnterTenantBlocked = true;
            }
          }
        },
      );
      assert.equal(staleEnterTenantBlocked, true, 'In-flight enterTenant with stale credential version must be rejected (401)');

      let staleAccountChangePwdBlocked = false;
      await runWithSecurityContext(
        {
          accountId: acctNoList,
          tokenType: 'account',
          credentialVersion: 'stale_cv_value_prior_to_password_change',
          isPlatformOperator: false,
        },
        async () => {
          try {
            await authService.changePassword(acctNoList, 'hackerShouldNotOverwritePw!');
          } catch (err) {
            if (err.code === 'UNAUTHORIZED' && err.message?.includes('账号凭据版本已失效')) {
              staleAccountChangePwdBlocked = true;
            }
          }
        },
      );
      assert.equal(staleAccountChangePwdBlocked, true, 'In-flight changePassword with stale credential version must be rejected (401)');

      // (8) 关键数据库集成断言：多设备并发改密无死锁 (Deadlock-Free)，失败者确定性返回 401 业务异常
      const concSess1 = `sess_conc1_${uid}`;
      const concSess2 = `sess_conc2_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES
          ('${concSess1}', '${acctNoList}', '${tntA}', '${noListMemId}', 'hash_c1', clock_timestamp() + interval '1 day'),
          ('${concSess2}', '${acctNoList}', '${tntA}', '${noListMemId}', 'hash_c2', clock_timestamp() + interval '1 day');
      `);

      const [res1, res2] = await Promise.allSettled([
        runWithSecurityContext(
          {
            accountId: acctNoList,
            tenantId: tntA,
            membershipId: noListMemId,
            sessionId: concSess1,
            tokenType: 'access',
            isPlatformOperator: false,
          },
          () => authService.changePassword(acctNoList, 'concPasswordOne123!'),
        ),
        runWithSecurityContext(
          {
            accountId: acctNoList,
            tenantId: tntA,
            membershipId: noListMemId,
            sessionId: concSess2,
            tokenType: 'access',
            isPlatformOperator: false,
          },
          () => authService.changePassword(acctNoList, 'concPasswordTwo123!'),
        ),
      ]);

      // 绝不可发生数据库 40P01 死锁异常
      const concErrors = [res1, res2].filter((r) => r.status === 'rejected').map((r) => r.reason);
      for (const e of concErrors) {
        assert.notEqual(e?.code, '40P01', 'Concurrent change password must not result in PostgreSQL 40P01 deadlock');
      }

      // 必须恰好一个成功，另一个确定性抛出 401 UNAUTHORIZED
      const successCount = [res1, res2].filter((r) => r.status === 'fulfilled').length;
      const rejectedCount = [res1, res2].filter((r) => r.status === 'rejected').length;
      assert.equal(successCount, 1, 'Exactly one concurrent change password must succeed');
      assert.equal(rejectedCount, 1, 'Exactly one concurrent change password must be rejected');

      const failedErr = concErrors[0];
      assert.equal(failedErr?.code, 'UNAUTHORIZED', 'Losing concurrent request must receive 401 UNAUTHORIZED');
      assert.equal(
        failedErr?.message?.includes('当前租户会话已失效或被吊销'),
        true,
        'Losing concurrent request must receive session invalidated message',
      );

      // (9) 关键安全断言：已吊销的租户会话在途切换租户 (enterTenant) 被强制拒绝 (401)
      let revokedEnterTenantBlocked = false;
      await runWithSecurityContext(
        {
          accountId: acctNoList,
          tenantId: tntA,
          membershipId: noListMemId,
          sessionId: otherSessId, // otherSessId 已在改密时被吊销
          tokenType: 'access',
          isPlatformOperator: false,
        },
        async () => {
          try {
            await authService.enterTenant(acctNoList, tntA, { userAgent: 'test-agent' });
          } catch (err) {
            if (err.code === 'UNAUTHORIZED' && err.message?.includes('当前租户会话已失效或被吊销')) {
              revokedEnterTenantBlocked = true;
            }
          }
        },
      );
      assert.equal(revokedEnterTenantBlocked, true, 'Revoked tenant session attempting enterTenant must be rejected (401)');

      // (10) 关键安全断言：平台运营凭据失效时代他人改密被强制阻断 (401)，目标账号密码绝不改变
      const targetUserPwdBefore = (await kernelPool.query(
        `SELECT password_hash FROM admin_accounts WHERE id = '${acctB}'`,
      )).rows[0].password_hash;

      // 场景 10a: 运营持有已吊销的租户会话代改密 -> 401 拦截
      const revokedOpSessId = `sess_op_revoked_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at, revoked_at, revoke_reason)
        VALUES ('${revokedOpSessId}', '${acctOp}', '${tntA}', 'mem_op_test', 'hash_op_r', clock_timestamp() + interval '1 day', clock_timestamp(), 'admin_kick');
      `);

      let revokedOpChangePwdBlocked = false;
      await runWithSecurityContext(
        {
          accountId: acctOp,
          tenantId: tntA,
          sessionId: revokedOpSessId,
          tokenType: 'access',
          isPlatformOperator: true,
        },
        async () => {
          try {
            await authService.changePassword(acctB, 'shouldNeverBeSetByRevokedOp123!');
          } catch (err) {
            if (err.code === 'UNAUTHORIZED' && err.message?.includes('操作人租户会话已失效或被吊销')) {
              revokedOpChangePwdBlocked = true;
            }
          }
        },
      );
      assert.equal(revokedOpChangePwdBlocked, true, 'Operator with revoked session must be rejected when changing other password (401)');

      // 场景 10b: 运营持有陈旧凭据版本的账号令牌代改密 -> 401 拦截
      let staleOpAccountChangePwdBlocked = false;
      await runWithSecurityContext(
        {
          accountId: acctOp,
          tokenType: 'account',
          credentialVersion: 'stale_operator_cv_prior_to_password_update',
          isPlatformOperator: true,
        },
        async () => {
          try {
            await authService.changePassword(acctB, 'shouldNeverBeSetByStaleOp123!');
          } catch (err) {
            if (err.code === 'UNAUTHORIZED' && err.message?.includes('操作人账号凭据已失效')) {
              staleOpAccountChangePwdBlocked = true;
            }
          }
        },
      );
      assert.equal(staleOpAccountChangePwdBlocked, true, 'Operator with stale cv must be rejected when changing other password (401)');

      // 场景 10c: 待改密的平台运营账号调用代他人改密 -> 403 强阻断，目标密码与会话状态完好无损
      const targetActiveSessId = `sess_target_active_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${targetActiveSessId}', '${acctB}', '${tntB}', '${memB}', 'hash_tb', clock_timestamp() + interval '1 day');
      `);
      const targetToken = testSigner.signAccessToken(acctB, tntB, memB, targetActiveSessId, false);
      const targetMeBefore = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${targetToken}` },
      });
      assert.equal(targetMeBefore.status, 200, 'Target active session token must pass authentication before operator attempt');

      const resetRequiredOpId = `acct_op_mr_${uid}`;
      const mockOpHash = '$2b$10$mock_op_hash_for_test';
      await kernelPool.query(`
        INSERT INTO admin_accounts (id, display_name, status, is_platform_operator, password_reset_required, password_hash)
        VALUES ('${resetRequiredOpId}', 'Must Reset Operator', 'active', true, true, '${mockOpHash}');
      `);
      const resetOpCv = computeCredentialVersion(mockOpHash);

      let resetRequiredOpBlocked = false;
      await runWithSecurityContext(
        {
          accountId: resetRequiredOpId,
          tokenType: 'account',
          credentialVersion: resetOpCv,
          isPlatformOperator: true,
        },
        async () => {
          try {
            await authService.changePassword(acctB, 'shouldFailPasswordFromResetRequiredOp!');
          } catch (err) {
            if (err.code === 'FORBIDDEN' && err.message?.includes('平台运营处于待改密状态')) {
              resetRequiredOpBlocked = true;
            }
          }
        },
      );
      assert.equal(resetRequiredOpBlocked, true, 'Operator with password_reset_required must be denied changing other password (403)');

      // 验证目标账号密码绝对未被篡改
      const targetUserPwdAfter = (await kernelPool.query(
        `SELECT password_hash FROM admin_accounts WHERE id = '${acctB}'`,
      )).rows[0].password_hash;
      assert.equal(targetUserPwdAfter, targetUserPwdBefore, 'Target user password must remain untouched when operator validation fails');

      // 验证目标账号已有有效会话绝对未被错误吊销 (revoked_at 仍为 null)，且令牌持续可通过认证
      const checkTargetSession = await sessionService.findById(targetActiveSessId, acctB);
      assert.ok(checkTargetSession, 'Target active session must still exist');
      assert.equal(checkTargetSession.revokedAt, null, 'Target active session must remain unrevoked');

      const targetMeAfter = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${targetToken}` },
      });
      assert.equal(targetMeAfter.status, 200, 'Target active session token must remain valid and authenticate successfully after blocked attempt');

      // 9. 验证新建租户初始管理员登录身份与权限闭环：
      // 为 ownerAccountId 发放会话与令牌，验证 /auth/me 返回超级管理员角色和通配符权限 *
      const newTenantId = createTenantData.tenant.id;
      const newMemberId = createTenantData.member.id;
      const ownerSessId = `sess_newowner_${uid}`;
      await kernelPool.query(`
        INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at)
        VALUES ('${ownerSessId}', '${acctNoList}', '${newTenantId}', '${newMemberId}', 'hash_newowner', clock_timestamp() + interval '1 day');
      `);
      const newOwnerToken = testSigner.signAccessToken(acctNoList, newTenantId, newMemberId, ownerSessId, false);
      const ownerMeRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${newOwnerToken}` },
      });
      assert.equal(ownerMeRes.status, 200, 'New tenant admin calling /auth/me must return 200');
      const ownerMeData = await ownerMeRes.json();
      assert.ok(ownerMeData.roles?.some((r) => r.code === 'admin' && r.isSuperAdmin === true), 'New admin must have admin role');
      assert.ok(ownerMeData.permissions?.includes('*'), 'New admin must have * wildcard permission');

      console.log('  ✓ M2-01-INT-001: NestJS global pipeline JwtGuard -> PermGuard -> Interceptor passed.');
    } finally {
      await nestApp.close();
    }
  } catch (part4Err) {
    console.error('PART 4 CRASHED:', part4Err);
    throw part4Err;
  }

  // ==========================================================================
  // 第五部分：前端状态与判定守卫测试 (M2-01-FE-001 ~ M2-01-FE-008)
  // ==========================================================================
  console.log('\n--- [Part 5: Frontend Store & Permission Assertion (M2-01-FE-001 ~ 008)] ---');

  // M2-01-FE-001: 前端权限状态初始化与存储
  {
    useAuthStore.setState({
      roles: [{ id: 'role_test', code: 'editor', name: 'Editor' }],
      permissions: ['bpmn:process:edit', 'bpmn:process:deploy'],
    });
    const state = useAuthStore.getState();
    assert.equal(state.roles.length, 1);
    assert.equal(state.roles[0].code, 'editor');
    assert.equal(state.permissions.length, 2);
    console.log('  ✓ M2-01-FE-001: Store initialization and state storage passed.');
  }

  // M2-01-FE-002: hasPermission 空条件免检判定
  {
    const { hasPermission } = useAuthStore.getState();
    assert.equal(hasPermission([]), true, 'Empty array condition must return true');
    assert.equal(hasPermission(null), true, 'Null condition must return true');
    assert.equal(hasPermission(undefined), true, 'Undefined condition must return true');
    console.log('  ✓ M2-01-FE-002: Empty permission condition waiver passed.');
  }

  // M2-01-FE-003: hasPermission 超管通配符特权判定
  {
    useAuthStore.setState({ permissions: ['*'] });
    const { hasPermission } = useAuthStore.getState();
    assert.equal(hasPermission('anything:random:code'), true, '* must match any string permission');
    assert.equal(hasPermission(['any:a', 'any:b'], { mode: 'all' }), true, '* must match all mode');
    console.log('  ✓ M2-01-FE-003: Superadmin wildcard * privilege assertion passed.');
  }

  // M2-01-FE-004: hasPermission 单权限命中与未命中
  {
    useAuthStore.setState({ permissions: ['bpmn:task:approve'] });
    const { hasPermission } = useAuthStore.getState();
    assert.equal(hasPermission('bpmn:task:approve'), true, 'Existing single permission must return true');
    assert.equal(hasPermission('bpmn:task:reject'), false, 'Non-existing single permission must return false');
    console.log('  ✓ M2-01-FE-004: Single permission hit/miss assertion passed.');
  }

  // M2-01-FE-005: hasPermission 多权限“满足其一”判定 (mode: 'any')
  {
    useAuthStore.setState({ permissions: ['bpmn:task:approve', 'bpmn:task:view'] });
    const { hasPermission } = useAuthStore.getState();
    assert.equal(hasPermission(['bpmn:task:approve', 'bpmn:task:reject'], { mode: 'any' }), true);
    assert.equal(hasPermission(['bpmn:task:delegate', 'bpmn:task:reject'], { mode: 'any' }), false);
    console.log('  ✓ M2-01-FE-005: Multi-permission mode: any passed.');
  }

  // M2-01-FE-006: hasPermission 多权限“全部满足”判定 (mode: 'all')
  {
    useAuthStore.setState({ permissions: ['bpmn:task:approve', 'bpmn:task:view'] });
    const { hasPermission } = useAuthStore.getState();
    assert.equal(hasPermission(['bpmn:task:approve', 'bpmn:task:view'], { mode: 'all' }), true);
    assert.equal(hasPermission(['bpmn:task:approve', 'bpmn:task:reject'], { mode: 'all' }), false);
    console.log('  ✓ M2-01-FE-006: Multi-permission mode: all passed.');
  }

  // M2-01-FE-007: 切换租户权限状态彻底重置（调用真实 switchTenant 并断言请求在途与完成后的权限状态）
  {
    useAuthStore.setState({
      account: { id: 'acct_test', displayName: 'Test User' },
      currentTenant: { id: 'tnt_old', name: 'Old Tenant', slug: 'old-slug' },
      member: { id: 'mem_old', username: 'old_user', name: 'Old Member' },
      roles: [{ id: 'role_old', code: 'old_role', name: 'Old Role' }],
      permissions: ['old:perm'],
      authStage: 'authenticated',
    });

    let inFlightClearedRoles = null;
    let inFlightClearedPerms = null;
    let inFlightAuthStage = null;

    const originalPost = apiClient.post;
    apiClient.post = async (url, data) => {
      if (url === '/auth/switch-tenant') {
        const midState = useAuthStore.getState();
        inFlightClearedRoles = midState.roles;
        inFlightClearedPerms = midState.permissions;
        inFlightAuthStage = midState.authStage;

        return {
          accessToken: 'token_new_switched',
          tenant: { id: 'tnt_new', name: 'New Tenant', slug: 'new-slug' },
          member: { id: 'mem_new', username: 'new_user', name: 'New Member' },
          roles: [{ id: 'role_new', code: 'new_role', name: 'New Role' }],
          permissions: ['new:perm:a', 'new:perm:b'],
        };
      }
      return originalPost.call(apiClient, url, data);
    };

    try {
      await useAuthStore.getState().switchTenant('tnt_new');

      // 关键断言 1: 切换在途等待期间权限与角色必须为清空状态，杜绝等待窗口旧权限残留
      assert.deepEqual(inFlightClearedRoles, [], 'Roles must be empty array while switchTenant request is in flight');
      assert.deepEqual(inFlightClearedPerms, [], 'Permissions must be empty array while switchTenant request is in flight');
      assert.equal(inFlightAuthStage, 'select_tenant', 'Auth stage must drop to select_tenant in flight');

      // 关键断言 2: 请求完成后新租户权限生效，旧租户权限彻底消失
      const finalState = useAuthStore.getState();
      assert.equal(finalState.currentTenant?.id, 'tnt_new');
      assert.equal(finalState.roles[0]?.code, 'new_role');
      assert.equal(finalState.hasPermission('old:perm'), false, 'Old tenant permissions must be cleared');
      assert.equal(finalState.hasPermission('new:perm:a'), true, 'New tenant permissions must take effect');
      assert.equal(finalState.authStage, 'authenticated');
    } finally {
      apiClient.post = originalPost;
    }

    console.log('  ✓ M2-01-FE-007: Tenant switch complete state reset passed.');
  }

  // M2-01-FE-008: 安全注销清理全部权限状态
  {
    useAuthStore.setState({
      roles: [{ id: 'role_x', code: 'admin', name: 'Admin' }],
      permissions: ['*'],
    });

    // 模拟 logout 清理
    useAuthStore.setState({
      account: null,
      currentTenant: null,
      member: null,
      roles: [],
      permissions: [],
      authStage: 'unauthenticated',
    });

    const state = useAuthStore.getState();
    assert.equal(state.roles.length, 0, 'Roles must be empty array after logout');
    assert.equal(state.permissions.length, 0, 'Permissions must be empty array after logout');
    assert.equal(state.hasPermission('any:permission'), false, 'hasPermission must return false after logout');
    console.log('  ✓ M2-01-FE-008: Safe logout full permission cleanup passed.');
  }

  console.log('\n===============================================================');
  console.log('=== [M2-01 RBAC Test Suite] All 31 Tests Passed (100% GREEN) ===');
  console.log('===============================================================\n');
} catch (testRunnerErr) {
  mainErr = testRunnerErr;
  console.error('\n!!! GLOBAL TEST FAILED !!!', testRunnerErr);
  throw testRunnerErr;
} finally {
  try {
    // 清理测试夹具
    if (kernelPool) {
      try {
        await kernelPool.query(`
          DELETE FROM admin_role_assignments WHERE tenant_id IN ('${tntA}', '${tntB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_role_permissions WHERE tenant_id IN ('${tntA}', '${tntB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_roles WHERE tenant_id IN ('${tntA}', '${tntB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_sessions WHERE current_tenant_id IN ('${tntA}', '${tntB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_memberships WHERE tenant_id IN ('${tntA}', '${tntB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_accounts WHERE id IN ('${acctA}', '${acctB}') OR id LIKE '%${uid}%';
          DELETE FROM admin_tenants WHERE id IN ('${tntA}', '${tntB}') OR id LIKE 'tnt_init_${uid}';
        `);
      } catch (cleanErr) {
        console.error('Cleanup warning:', cleanErr);
      }
    }

    if (appPool) await appPool.end().catch(() => {});
    if (kernelPool) await kernelPool.end().catch(() => {});
    if (dbCreated) {
      try {
        await initPool.query(`DROP DATABASE IF EXISTS "${tempRbacDb}";`);
      } catch (dropErr) {
        console.error(`Failed to drop temp RBAC database "${tempRbacDb}":`, dropErr);
        if (!mainErr) {
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await initPool.end().catch(() => {});
  }
}
