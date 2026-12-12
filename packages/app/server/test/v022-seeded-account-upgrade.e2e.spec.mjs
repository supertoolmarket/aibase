import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '@supertoolmarket/admin-core';
import pg from 'pg';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AIBASE_ROOT = path.resolve(APP_ROOT, '../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

async function waitForHealthOk(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) {
        const json = await r.json();
        if (json?.data?.status === 'ok') return json;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timeout waiting for healthy ${url}`);
}

test('Existing v0.2.2 DB with populated accounts/roles/memberships upgrades cleanly and preserves login & permissions', async () => {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_v022_acct_${suffix}`;
  const appUser = `v022_app_${suffix}`;
  const schedUser = `v022_sched_${suffix}`;
  const rolePass = `pass_${suffix}`;
  const port = 3250 + Math.floor(Math.random() * 40);
  const envFile = path.join(os.tmpdir(), `${dbName}.env`);

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${dbName}"`);
  await maint.end();

  const pool = new pg.Pool({ ...PG_CONFIG, database: dbName });
  let child = null;

  try {
    // 1. Initialize DB with v0.2.2 schema.sql + custom roles
    let v022Sql = execSync(`git -C "${AIBASE_ROOT}" show 91e97b6:packages/core/database/schema.sql`, {
      encoding: 'utf8',
    });
    v022Sql = v022Sql
      .replaceAll(/\badmin2_app_user\b/g, appUser)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedUser);
    await pool.query(v022Sql);
    await pool.query(`ALTER ROLE "${appUser}" WITH LOGIN PASSWORD '${rolePass}'`);
    await pool.query(`ALTER ROLE "${schedUser}" WITH LOGIN PASSWORD '${rolePass}'`);

    // 2. Populate pre-upgrade business data: platform tenant, biz tenant, account, identity, membership, role, permissions
    const pwHash = await hashPassword('OldAdminPass!123');
    await pool.query(
      `INSERT INTO admin_internal_context_keys (key_id, secret) VALUES ('primary', $1) ON CONFLICT (key_id) DO NOTHING`,
      [randomBytes(24).toString('hex')],
    );
    await pool.query(
      `INSERT INTO admin_tenants (id, name, slug, is_system, status, settings)
       VALUES
         ('tnt_platform', '平台', 'platform', true, 'active', '{"setupCompleted":true,"deploymentMode":"multiTenant"}'::jsonb),
         ('tnt_biz_1', '旧版存量企业', 'legacy-biz', false, 'active', '{}'::jsonb)`,
    );
    await pool.query(
      `INSERT INTO admin_accounts (id, display_name, password_hash, is_platform_operator, status, password_reset_required)
       VALUES ('acct_legacy_op', '存量平台运营官', $1, true, 'active', false)`,
      [pwHash],
    );
    await pool.query(
      `INSERT INTO admin_identities (id, account_id, type, value, is_verified, is_primary)
       VALUES ('id_legacy_1', 'acct_legacy_op', 'phone', '13900009999', true, true)`,
    );
    await pool.query(
      `INSERT INTO admin_memberships (id, tenant_id, account_id, username, name, status)
       VALUES ('mem_legacy_plat', 'tnt_platform', 'acct_legacy_op', 'legacy_op', '存量平台运营官', 'active')`,
    );
    await pool.query(
      `INSERT INTO admin_roles (id, tenant_id, code, name, is_super_admin, is_system)
       VALUES ('role_plat_op', 'tnt_platform', 'platform_operator', '平台运营官', true, true)`,
    );
    await pool.query(
      `INSERT INTO admin_role_permissions (id, tenant_id, role_id, permission)
       VALUES ('rp_plat_star', 'tnt_platform', 'role_plat_op', '*')`,
    );
    await pool.query(
      `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
       VALUES ('ra_plat_1', 'tnt_platform', 'mem_legacy_plat', 'role_plat_op')`,
    );

    // Verify pre-upgrade counts > 0
    const preCounts = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM admin_accounts) AS accounts,
        (SELECT count(*)::int FROM admin_memberships) AS memberships,
        (SELECT count(*)::int FROM admin_roles) AS roles,
        (SELECT count(*)::int FROM admin_tenants) AS tenants
    `);
    assert.deepEqual(preCounts.rows[0], { accounts: 1, memberships: 1, roles: 1, tenants: 2 });

    // Write .env for compiled host pointing to this existing DB
    fs.writeFileSync(
      envFile,
      [
        `DB_HOST=${PG_CONFIG.host}`,
        `DB_PORT=${PG_CONFIG.port}`,
        `DB_NAME=${dbName}`,
        `DB_ADMIN_USER=${PG_CONFIG.user}`,
        `DB_ADMIN_PASSWORD=${PG_CONFIG.password}`,
        `DB_APP_USER=${appUser}`,
        `DB_APP_PASSWORD=${rolePass}`,
        `DB_SCHEDULER_USER=${schedUser}`,
        `DB_SCHEDULER_PASSWORD=${rolePass}`,
        `JWT_SECRET=${randomBytes(24).toString('hex')}`,
        `AI_PROVIDER_MASTER_KEY=${randomBytes(24).toString('hex')}`,
      ].join('\n') + '\n',
    );

    // 3. Boot compiled host against populated v0.2.2 DB
    child = spawn(process.execPath, ['dist-server/server/main.js'], {
      cwd: APP_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        SERVER_PORT: String(port),
        SERVER_HOST: '127.0.0.1',
        DB_HOST: PG_CONFIG.host,
        DB_PORT: String(PG_CONFIG.port),
        DB_NAME: dbName,
        DB_ADMIN_USER: PG_CONFIG.user,
        DB_ADMIN_PASSWORD: PG_CONFIG.password,
        DB_APP_USER: appUser,
        DB_APP_PASSWORD: rolePass,
        DB_SCHEDULER_USER: schedUser,
        DB_SCHEDULER_PASSWORD: rolePass,
        ADMIN_ENV_FILE_PATH: envFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForHealthOk(`${baseUrl}/api/health`);

    // 4. Verify core upgrade ran & pre-upgrade accounts/roles/tenants preserved
    const postCounts = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM admin_accounts) AS accounts,
        (SELECT count(*)::int FROM admin_memberships) AS memberships,
        (SELECT count(*)::int FROM admin_roles) AS roles,
        (SELECT count(*)::int FROM admin_tenants) AS tenants,
        (SELECT max(schema_version)::int FROM admin_core_schema_migrations) AS core_ver
    `);
    assert.deepEqual(postCounts.rows[0], {
      accounts: 1,
      memberships: 1,
      roles: 1,
      tenants: 2,
      core_ver: 2,
    });

    // 5. Verify setup wizard stays locked
    const setupStatus = await fetch(`${baseUrl}/api/setup/status`).then((r) => r.json());
    assert.equal(setupStatus?.data?.setupCompleted, true);

    // 6. Log in using the pre-upgrade legacy account & select platform tenant
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '13900009999', password: 'OldAdminPass!123' }),
    }).then((r) => r.json());
    const acctToken = loginRes?.data?.accountToken;
    const platTid = loginRes?.data?.tenants?.[0]?.tenantId;
    assert.ok(acctToken && platTid, `Legacy account login failed: ${JSON.stringify(loginRes)}`);

    const selRes = await fetch(`${baseUrl}/api/auth/select-tenant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acctToken}` },
      body: JSON.stringify({ tenantId: platTid }),
    }).then((r) => r.json());
    const accessToken = selRes?.data?.accessToken;
    assert.ok(accessToken, `Legacy account select-tenant failed: ${JSON.stringify(selRes)}`);

    // 7. Verify legacy account can access backup config & task center after upgrade
    const bkpCfg = await fetch(`${baseUrl}/api/system-tools/backup/config`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }).then((r) => r.json());
    assert.equal(bkpCfg?.code, 200, JSON.stringify(bkpCfg));
    assert.equal(bkpCfg?.data?.configured, false);

    const defs = await fetch(`${baseUrl}/api/task-center/definitions`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }).then((r) => r.json());
    const bkpJob = (defs?.data || []).find((d) => d.code === 'system-tools:instance-db-backup');
    assert.ok(bkpJob);
    assert.equal(bkpJob.enabled, false);
  } finally {
    if (child) {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r)).catch(() => {});
    }
    fs.rmSync(envFile, { force: true });
    await pool.end();
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${appUser}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedUser}"`);
    await cleanup.end();
  }
});
