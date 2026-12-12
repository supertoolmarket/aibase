import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { CoreSchemaUpgrader } from '../dist/index.js';

const CORE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AIBASE_ROOT = path.resolve(CORE_ROOT, '../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

test('V11 & R04: dist/scripts/upgrade-preflight.js CLI + backup before upgrade -> simulated failure -> pg_restore to new DB', async () => {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_v11_src_${suffix}`;
  const restoreDbName = `aibase_v11_restore_${suffix}`;
  const runtimeRole = `v11_app_${suffix}`;
  const schedulerRole = `v11_sched_${suffix}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-v11-'));
  const dumpFile = path.join(tmpDir, 'pre-upgrade.dump');

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${dbName}"`);
  await maint.query(`CREATE DATABASE "${restoreDbName}"`);
  await maint.end();

  const pool = new pg.Pool({ ...PG_CONFIG, database: dbName });
  const restorePool = new pg.Pool({ ...PG_CONFIG, database: restoreDbName });

  try {
    let v022Sql = execSync(`git -C "${AIBASE_ROOT}" show 91e97b6:packages/core/database/schema.sql`, {
      encoding: 'utf8',
    });
    v022Sql = v022Sql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(v022Sql);
    await pool.query(
      `INSERT INTO admin_tenants (id, name, slug, is_system, status) VALUES ('t_v11', 'V11 Tenant', 'v11-tenant', false, 'active')`,
    );

    // 1. Run packaged preflight CLI (dist/scripts/upgrade-preflight.js)
    const preOut = execFileSync(process.execPath, [path.join(CORE_ROOT, 'dist/scripts/upgrade-preflight.js')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DB_HOST: PG_CONFIG.host,
        DB_PORT: String(PG_CONFIG.port),
        DB_NAME: dbName,
        DB_ADMIN_USER: PG_CONFIG.user,
        DB_ADMIN_PASSWORD: PG_CONFIG.password,
        DB_APP_USER: runtimeRole,
        DB_SCHEDULER_USER: schedulerRole,
      },
    });
    const report = JSON.parse(preOut);
    assert.equal(report.ok, true);
    assert.equal(report.coreSchema.currentVersion, 1);
    assert.deepEqual(report.coreSchema.pendingMigrations, ['0002-20261211-sudo-tenant-access']);

    // 2. Take pre-upgrade pg_dump via docker dabi-bpm-test
    const dumpRes = spawnSync(
      'docker',
      [
        'exec',
        '-e',
        `PGPASSWORD=${PG_CONFIG.password}`,
        'dabi-bpm-test',
        'pg_dump',
        '-h',
        '127.0.0.1',
        '-p',
        String(PG_CONFIG.port),
        '-U',
        PG_CONFIG.user,
        '-d',
        dbName,
        '-F',
        'c',
      ],
      { maxBuffer: 50 * 1024 * 1024 },
    );
    assert.equal(dumpRes.status, 0, `pg_dump failed: ${dumpRes.stderr?.toString()}`);
    fs.writeFileSync(dumpFile, dumpRes.stdout);
    assert.ok(fs.statSync(dumpFile).size > 0);

    // 3. Simulate upgrade failure (non-existent runtimeRole)
    await assert.rejects(
      () => CoreSchemaUpgrader.upgradeIfNeeded(pool, { runtimeRole: 'missing_role_v11', schedulerRole }),
      /rolled back/i,
    );

    // 4. Restore verified backup to isolated new DB
    const restoreRes = spawnSync(
      'docker',
      [
        'exec',
        '-i',
        '-e',
        `PGPASSWORD=${PG_CONFIG.password}`,
        'dabi-bpm-test',
        'pg_restore',
        '-h',
        '127.0.0.1',
        '-p',
        String(PG_CONFIG.port),
        '-U',
        PG_CONFIG.user,
        '-d',
        restoreDbName,
        '--no-owner',
      ],
      { input: fs.readFileSync(dumpFile), maxBuffer: 50 * 1024 * 1024 },
    );
    assert.equal(restoreRes.status, 0, `pg_restore failed: ${restoreRes.stderr?.toString()}`);

    // 5. Verify restored DB retains v0.2.2 data & baseline state
    const tRes = await restorePool.query(`SELECT slug FROM admin_tenants WHERE id = 't_v11'`);
    assert.equal(tRes.rows[0]?.slug, 'v11-tenant');
    const restoredPre = await CoreSchemaUpgrader.inspectPreflight(restorePool, {
      runtimeRole,
      schedulerRole,
    });
    assert.equal(restoredPre.ok, true);
    assert.equal(restoredPre.coreSchema.currentVersion, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await pool.end();
    await restorePool.end();
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedulerRole}"`);
    await cleanup.end();
  }
});
