import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  CoreSchemaUpgrader,
  PluginBootstrapper,
  loadMigrationSql,
  prepareMigrationSql,
} from '../dist/index.js';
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

test('R06: prepareMigrationSql strips top-level BEGIN;/COMMIT; even after leading comments', () => {
  const { rawSql } = loadMigrationSql('20261211-sudo-tenant-access.sql');
  const prepared = prepareMigrationSql(rawSql, 'custom_app_role', 'custom_sched_role');
  assert.equal(/^\s*BEGIN\s*;/im.test(prepared), false, 'top-level BEGIN; must be stripped');
  assert.equal(/^\s*COMMIT\s*;/im.test(prepared), false, 'top-level COMMIT; must be stripped');
  assert.ok(prepared.includes('TO custom_app_role;'));
});

test('R03/A2/A3: first-time concurrent upgrade v0.2.2 -> v2, custom roles, idempotency, and anti-downgrade', async () => {
  await withIsolatedDb(async ({ runtimeRole, schedulerRole, pool }) => {
    let v022Sql = loadGitSql('91e97b6', 'packages/core/database/schema.sql');
    v022Sql = v022Sql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(v022Sql);

    await pool.query(
      `INSERT INTO admin_tenants (id, name, slug, is_system, status) VALUES ('t_test_1', 'Test Tenant', 'test-tenant', false, 'active')`,
    );

    const preBefore = await CoreSchemaUpgrader.inspectPreflight(pool, { runtimeRole, schedulerRole });
    assert.equal(preBefore.ok, true);
    assert.equal(preBefore.coreSchema.currentVersion, 1);
    assert.equal(preBefore.coreSchema.baselineDetected, true);
    assert.deepEqual(preBefore.coreSchema.pendingMigrations, ['0002-20261211-sudo-tenant-access']);

    // First-time CONCURRENT upgrade from v0.2.2
    const [r1, r2] = await Promise.all([
      CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
    ]);
    const totalApplied = r1.appliedMigrations.length + r2.appliedMigrations.length;
    assert.equal(totalApplied, 1, 'Exactly one concurrent instance applies the migration');
    assert.equal(r1.currentVersion, 2);
    assert.equal(r2.currentVersion, 2);

    // Run full PluginBootstrapper.installPluginsSchema idempotently
    await PluginBootstrapper.installPluginsSchema(pool, [], [], {
      ownerRole: PG_CONFIG.user,
      runtimeRole,
      schedulerRole,
    });

    // Verify all 3 functions + EXECUTE grant + all 6 RLS policies
    const grantRes = await pool.query(
      `SELECT has_function_privilege($1, 'fn_admin2_has_live_tenant_sudo(varchar,varchar,varchar)', 'EXECUTE') AS ok`,
      [runtimeRole],
    );
    assert.equal(grantRes.rows[0]?.ok, true);

    const polRes = await pool.query(
      `SELECT count(*)::int AS cnt FROM pg_policy WHERE polname LIKE '%_tenant_isolation' AND pg_get_expr(polqual, polrelid) LIKE '%fn_admin2_can_access_tenant%'`,
    );
    assert.equal(polRes.rows[0]?.cnt, 6);

    const tenantRes = await pool.query(`SELECT slug FROM admin_tenants WHERE id = 't_test_1'`);
    assert.equal(tenantRes.rows[0]?.slug, 'test-tenant');

    // Newer DB version refuses downgrade (core + pg-scheduler)
    await pool.query(
      `INSERT INTO admin_core_schema_migrations (id, schema_version, checksum, description) VALUES ('9999-future', 99, 'abc', 'future')`,
    );
    await assert.rejects(
      () => CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      /newer than supported version/i,
    );
    await pool.query(`UPDATE admin_sch_schema SET version = $1`, [SCHEMA_VERSION + 10]);
    await assert.rejects(
      () => createSchemaIfNeeded(pool, { tablePrefix: 'admin_sch_' }),
      /高于当前程序支持版本|拒绝降级/,
    );
  });
});

test('R03/R06: partial migration repair, mid-migration atomic rollback, and unrecognized baseline rejection', async () => {
  await withIsolatedDb(async ({ runtimeRole, schedulerRole, pool }) => {
    let v022Sql = loadGitSql('91e97b6', 'packages/core/database/schema.sql');
    v022Sql = v022Sql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(v022Sql);

    // 1. Mid-migration failure (non-existent runtimeRole fails on GRANT EXECUTE after CREATE FUNCTION)
    await assert.rejects(
      () =>
        CoreSchemaUpgrader.upgradeIfNeeded(pool, {
          runtimeRole: 'nonexistent_role_xyz',
          schedulerRole,
        }),
      /does not exist|Core schema upgrade failed and rolled back/,
    );

    // Verify atomic rollback: neither fn_admin2_has_live_tenant_sudo nor migration row exists!
    const fnAfterFail = await pool.query(
      `SELECT count(*)::int AS cnt FROM pg_proc WHERE proname = 'fn_admin2_has_live_tenant_sudo'`,
    );
    assert.equal(fnAfterFail.rows[0]?.cnt, 0, 'Function creation must roll back atomically');
    const migTableAfterFail = await pool.query(
      `SELECT to_regclass('public.admin_core_schema_migrations') AS tbl`,
    );
    assert.equal(migTableAfterFail.rows[0]?.tbl, null, 'Migration table creation must roll back atomically');

    // 2. Partial manual migration (only fn_admin2_has_live_tenant_sudo created, missing can_access_tenant & policies)
    await pool.query(`
      CREATE OR REPLACE FUNCTION fn_admin2_has_live_tenant_sudo(p_tenant_id VARCHAR, p_account_id VARCHAR, p_session_id VARCHAR)
      RETURNS BOOLEAN LANGUAGE sql STABLE AS $$ SELECT FALSE $$;
    `);
    const repaired = await CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole });
    assert.deepEqual(repaired.appliedMigrations, ['0002-20261211-sudo-tenant-access']);
    assert.equal(repaired.currentVersion, 2);

    // 3. Unrecognized baseline (missing required table) must be rejected
    await pool.query(`DROP TABLE admin_core_schema_migrations`);
    await pool.query(`DROP TABLE admin_sudo_sessions CASCADE`);
    await assert.rejects(
      () => CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole, schedulerRole }),
      /Unrecognized core schema baseline/,
    );
  });
});
