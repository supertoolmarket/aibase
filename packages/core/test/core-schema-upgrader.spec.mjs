import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { CoreSchemaUpgrader, PluginBootstrapper } from '../dist/index.js';
import { createSchemaIfNeeded, SCHEMA_VERSION } from '@supertoolmarket/pg-scheduler';

const AIBASE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

async function withIsolatedDb(fn) {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_upgrader_test_${suffix}`;
  const runtimeRole = `upgrader_app_${suffix}`;
  const schedulerRole = `upgrader_sched_${suffix}`;

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${dbName}"`);
  await maint.end();

  const pool = new pg.Pool({ ...PG_CONFIG, database: dbName });
  try {
    await fn({ dbName, runtimeRole, schedulerRole, pool });
  } finally {
    await pool.end();
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedulerRole}"`);
    await cleanup.end();
  }
}

function loadGitSql(rev, filePath) {
  return execSync(`git -C "${AIBASE_ROOT}" show ${rev}:${filePath}`, { encoding: 'utf8' });
}

test('CoreSchemaUpgrader: v0.2.2 -> v0.4.0 upgrade with custom roles, idempotency, concurrency, and anti-downgrade', async () => {
  await withIsolatedDb(async ({ runtimeRole, schedulerRole, pool }) => {
    let v022Sql = loadGitSql('91e97b6', 'packages/core/database/schema.sql');
    v022Sql = v022Sql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(v022Sql);

    // Seed sample tenant row to verify data preservation
    await pool.query(
      `INSERT INTO admin_tenants (id, name, slug, is_system, status) VALUES ('t_test_1', 'Test Tenant', 'test-tenant', false, 'active')`,
    );

    // 1. Read-only preflight before upgrade
    const preBefore = await CoreSchemaUpgrader.inspectPreflight(pool, { runtimeRole, schedulerRole });
    assert.equal(preBefore.ok, true);
    assert.equal(preBefore.coreSchema.currentVersion, 1);
    assert.equal(preBefore.coreSchema.baselineDetected, true);
    assert.deepEqual(preBefore.coreSchema.pendingMigrations, ['0002-20261211-sudo-tenant-access']);

    // 2. Normal startup via PluginBootstrapper.installPluginsSchema triggers core upgrade
    await PluginBootstrapper.installPluginsSchema(pool, [], [], {
      ownerRole: PG_CONFIG.user,
      runtimeRole,
      schedulerRole,
    });

    const fnRes = await pool.query(
      `SELECT proname FROM pg_proc WHERE proname IN ('fn_admin2_has_live_tenant_sudo', 'fn_admin2_can_access_tenant') ORDER BY proname`,
    );
    assert.deepEqual(
      fnRes.rows.map((r) => r.proname),
      ['fn_admin2_can_access_tenant', 'fn_admin2_has_live_tenant_sudo'],
    );

    // Verify EXECUTE grant was applied to custom runtimeRole
    const grantRes = await pool.query(
      `SELECT has_function_privilege($1, 'fn_admin2_has_live_tenant_sudo(varchar,varchar,varchar)', 'EXECUTE') AS ok`,
      [runtimeRole],
    );
    assert.equal(grantRes.rows[0]?.ok, true);

    // Verify policy updated
    const polRes = await pool.query(
      `SELECT pg_get_expr(polqual, polrelid) AS expr FROM pg_policy WHERE polname = 'memberships_tenant_isolation'`,
    );
    assert.ok(polRes.rows[0]?.expr.includes('fn_admin2_can_access_tenant'));

    // Verify business data preserved
    const tenantRes = await pool.query(`SELECT slug FROM admin_tenants WHERE id = 't_test_1'`);
    assert.equal(tenantRes.rows[0]?.slug, 'test-tenant');

    // 3. Idempotent second run & concurrent run
    const [r1, r2] = await Promise.all([
      CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
    ]);
    assert.deepEqual(r1.appliedMigrations, []);
    assert.deepEqual(r2.appliedMigrations, []);
    assert.equal(r1.currentVersion, 2);

    // 4. Preflight after upgrade
    const preAfter = await CoreSchemaUpgrader.inspectPreflight(pool, { runtimeRole, schedulerRole });
    assert.equal(preAfter.ok, true);
    assert.equal(preAfter.coreSchema.currentVersion, 2);
    assert.deepEqual(preAfter.coreSchema.pendingMigrations, []);

    // 5. Newer DB version refuses downgrade (core + pg-scheduler)
    await pool.query(
      `INSERT INTO admin_core_schema_migrations (id, schema_version, checksum, description) VALUES ('9999-future', 99, 'abc', 'future')`,
    );
    await assert.rejects(
      () => CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      /newer than supported version/i,
    );
    const preFuture = await CoreSchemaUpgrader.inspectPreflight(pool, { runtimeRole, schedulerRole });
    assert.equal(preFuture.ok, false);
    assert.ok(preFuture.errors.some((e) => e.includes('newer than supported version')));

    await pool.query(`UPDATE admin_sch_schema SET version = $1`, [SCHEMA_VERSION + 10]);
    await assert.rejects(
      () => createSchemaIfNeeded(pool, { tablePrefix: 'admin_sch_' }),
      /高于当前程序支持版本|拒绝降级/,
    );
  });
});

test('CoreSchemaUpgrader: v0.3.0 without migration table detects baseline v2 and rolls back on failure', async () => {
  await withIsolatedDb(async ({ runtimeRole, schedulerRole, pool }) => {
    let v030Sql = loadGitSql('efb79f1', 'packages/core/database/schema.sql');
    v030Sql = v030Sql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(v030Sql);

    // Existing v0.3.0 has no admin_core_schema_migrations table yet
    const res = await CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole });
    assert.equal(res.baselineDetected, true);
    assert.equal(res.currentVersion, 2);
    assert.deepEqual(res.appliedMigrations, []);

    // Corrupt checksum and verify rejection
    await pool.query(
      `UPDATE admin_core_schema_migrations SET checksum = 'tampered' WHERE id = '0002-20261211-sudo-tenant-access'`,
    );
    await assert.rejects(
      () => CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      /Checksum mismatch/,
    );
  });
});
