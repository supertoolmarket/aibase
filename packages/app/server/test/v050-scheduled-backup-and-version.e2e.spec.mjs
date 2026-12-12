import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

async function waitForHealth(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

function setupPgToolsWrapperDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-v050-pgtools-'));
  const pgDump = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  const r = spawnSync('docker', ['exec', 'dabi-bpm-test', 'pg_dump', '--version'], { encoding: 'utf8' });
  process.stdout.write(r.stdout || ''); process.exit(r.status || 0);
}
let outFile = null; const cleanArgs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-f') { outFile = args[++i]; continue; }
  if (args[i] === '-h') { cleanArgs.push('-h', '127.0.0.1'); i++; continue; }
  cleanArgs.push(args[i]);
}
const r = spawnSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=' + (process.env.PGPASSWORD || ''), 'dabi-bpm-test', 'pg_dump', ...cleanArgs], { maxBuffer: 50 * 1024 * 1024 });
if (r.status !== 0) { process.stderr.write(r.stderr || ''); process.exit(r.status || 1); }
if (outFile) fs.writeFileSync(outFile, r.stdout); else process.stdout.write(r.stdout);
`;
  const pgRestore = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  const r = spawnSync('docker', ['exec', 'dabi-bpm-test', 'pg_restore', '--version'], { encoding: 'utf8' });
  process.stdout.write(r.stdout || ''); process.exit(r.status || 0);
}
const fileArg = args[args.length - 1];
const cleanArgs = args.slice(0, -1).map((a, idx, arr) => (arr[idx - 1] === '-h' ? '127.0.0.1' : a));
const input = fs.existsSync(fileArg) ? fs.readFileSync(fileArg) : undefined;
const r = spawnSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=' + (process.env.PGPASSWORD || ''), 'dabi-bpm-test', 'pg_restore', ...cleanArgs], { input, maxBuffer: 50 * 1024 * 1024 });
process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); process.exit(r.status || 0);
`;
  fs.writeFileSync(path.join(dir, 'pg_dump'), pgDump, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'pg_restore'), pgRestore, { mode: 0o755 });
  return dir;
}

test('v0.5.0 E2E: runtime-version API (no-store, auth-only) + real due-cron scheduled local backup + pg_restore', async () => {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_v050_e2e_${suffix}`;
  const restoreDbName = `aibase_v050_res_${suffix}`;
  const appUser = `v050_app_${suffix}`;
  const schedUser = `v050_sched_${suffix}`;
  const port = 3300 + Math.floor(Math.random() * 50);
  const envFile = path.join(os.tmpdir(), `${dbName}.env`);
  const localBkpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-v050-local-'));
  const pgToolsDir = setupPgToolsWrapperDir();

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${restoreDbName}"`);
  await maint.end();

  const child = spawn(process.execPath, ['dist-server/server/main.js'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      PATH: `${pgToolsDir}:${process.env.PATH}`,
      PORT: String(port),
      SERVER_PORT: String(port),
      SERVER_HOST: '127.0.0.1',
      DB_HOST: PG_CONFIG.host,
      DB_PORT: String(PG_CONFIG.port),
      DB_NAME: dbName,
      DB_ADMIN_USER: PG_CONFIG.user,
      DB_ADMIN_PASSWORD: PG_CONFIG.password,
      ADMIN_ENV_FILE_PATH: envFile,
      BACKUP_LOCAL_DIR: localBkpDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitForHealth(`${base}/api/health`);

    const initRes = await fetch(`${base}/api/setup/init-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: PG_CONFIG.host,
        port: String(PG_CONFIG.port),
        database: dbName,
        username: PG_CONFIG.user,
        password: PG_CONFIG.password,
        appUser,
        schedulerUser: schedUser,
        createDatabaseIfMissing: true,
        writeEnvFile: true,
      }),
    }).then((r) => r.json());
    assert.equal(initRes?.data?.ok, true);

    for (let i = 0; i < 80; i++) {
      const dbSt = await fetch(`${base}/api/setup/db-status`).then((r) => r.json()).catch(() => null);
      if (dbSt?.data?.tablesCreated) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const setupRes = await fetch(`${base}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'multiTenant',
        admin: { identifier: '10000000000', password: 'AdminPass!12345' },
        loadSampleData: false,
      }),
    }).then((r) => r.json());
    assert.equal(setupRes?.code, 200);

    // 1. runtime-version rejects unauthenticated requests
    const unauthVer = await fetch(`${base}/api/auth/runtime-version`);
    assert.equal(unauthVer.status, 401);

    // 2. Login & check runtime-version + Cache-Control: no-store
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '10000000000', password: 'AdminPass!12345' }),
    }).then((r) => r.json());
    const acctToken = loginRes?.data?.accountToken;
    const platTid = loginRes?.data?.tenants?.[0]?.tenantId;
    const selRes = await fetch(`${base}/api/auth/select-tenant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acctToken}` },
      body: JSON.stringify({ tenantId: platTid }),
    }).then((r) => r.json());
    const token = selRes?.data?.accessToken;
    assert.ok(token);

    const verHttpRes = await fetch(`${base}/api/auth/runtime-version`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(verHttpRes.status, 200);
    assert.ok((verHttpRes.headers.get('cache-control') || '').includes('no-store'));
    const verJson = await verHttpRes.json();
    assert.equal(verJson?.data?.package, '@supertoolmarket/admin-core');
    assert.ok(verJson?.data?.version);

    // 3. Verify default backup config is enabled=true, localStorage.ready=true, remoteSyncEnabled=false
    const cfgRes = await fetch(`${base}/api/system-tools/backup/config`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    assert.equal(cfgRes?.data?.enabled, true);
    assert.equal(cfgRes?.data?.remoteSyncEnabled, false);
    assert.equal(cfgRes?.data?.localStorage?.ready, true);

    // 4. Trigger REAL scheduled Worker execution (NOT runNow!) by making the scheduled job due now
    const dbPool = new pg.Pool({ ...PG_CONFIG, database: dbName });
    try {
      const upd = await dbPool.query(
        `UPDATE admin_sch_job
            SET due_time = now() - interval '2 seconds'
          WHERE handler_type = 'system-tools:instance-db-backup'
            AND status IN ('TIMER', 'READY')`,
      );
      assert.ok((upd.rowCount ?? 0) >= 1, 'Scheduled job row must exist in admin_sch_job');
    } finally {
      await dbPool.end();
    }

    let scheduledRec = null;
    const pollStart = Date.now();
    while (Date.now() - pollStart < 30000) {
      const recRes = await fetch(`${base}/api/system-tools/backup/records`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => r.json());
      const match = (recRes?.data || []).find(
        (r) => r.triggerSource === 'scheduled' && r.localStatus === 'verified' && r.jobId,
      );
      if (match) {
        scheduledRec = match;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(scheduledRec, 'Real scheduled Worker must execute due cron job and write verified local backup');
    assert.equal(scheduledRec.remoteStatus, 'disabled');
    assert.ok(scheduledRec.localPath && fs.existsSync(scheduledRec.localPath));

    // 5. Real pg_restore from scheduled local archive
    const resOut = spawnSync(
      path.join(pgToolsDir, 'pg_restore'),
      ['-h', PG_CONFIG.host, '-p', String(PG_CONFIG.port), '-U', PG_CONFIG.user, '-d', restoreDbName, '--no-owner', scheduledRec.localPath],
      { env: { ...process.env, PGPASSWORD: PG_CONFIG.password }, encoding: 'utf8' },
    );
    assert.equal(resOut.status, 0, `pg_restore failed: ${resOut.stderr}`);

    const restorePool = new pg.Pool({ ...PG_CONFIG, database: restoreDbName });
    try {
      const acctCnt = await restorePool.query(`SELECT count(*)::int AS cnt FROM admin_accounts`);
      assert.ok(acctCnt.rows[0].cnt >= 1);
    } finally {
      await restorePool.end();
    }
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r)).catch(() => {});
    fs.rmSync(pgToolsDir, { recursive: true, force: true });
    fs.rmSync(localBkpDir, { recursive: true, force: true });
    fs.rmSync(envFile, { force: true });
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${appUser}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedUser}"`);
    await cleanup.end();
  }
});
