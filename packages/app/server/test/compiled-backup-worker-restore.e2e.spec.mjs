import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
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

function startTlsWebDav(expectedUser, expectedPass) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-e2e-dav-'));
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-e2e-tls-'));
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  const server = https.createServer(
    { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
    (req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== 'Basic ' + Buffer.from(`${expectedUser}:${expectedPass}`).toString('base64')) {
        res.writeHead(401);
        res.end();
        return;
      }
      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const fullPath = path.join(rootDir, reqPath.replace(/^\/+/, ''));
      if (req.method === 'PROPFIND') {
        if (!fs.existsSync(fullPath)) { res.writeHead(404); res.end(); return; }
        res.writeHead(207, { 'Content-Type': 'application/xml' });
        res.end('<?xml version="1.0"?><multistatus xmlns="DAV:"></multistatus>');
        return;
      }
      if (req.method === 'MKCOL') {
        fs.mkdirSync(fullPath, { recursive: true });
        res.writeHead(201); res.end(); return;
      }
      if (req.method === 'PUT') {
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        const ws = fs.createWriteStream(fullPath);
        req.pipe(ws);
        ws.on('finish', () => { res.writeHead(201); res.end(); });
        return;
      }
      if (req.method === 'MOVE') {
        const destUrl = new URL(String(req.headers.destination));
        const destFull = path.join(rootDir, decodeURIComponent(destUrl.pathname).replace(/^\/+/, ''));
        fs.mkdirSync(path.dirname(destFull), { recursive: true });
        fs.renameSync(fullPath, destFull);
        res.writeHead(201); res.end(); return;
      }
      if (req.method === 'GET') {
        if (!fs.existsSync(fullPath)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200); fs.createReadStream(fullPath).pipe(res); return;
      }
      res.writeHead(405); res.end();
    },
  );
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `https://localhost:${server.address().port}`,
        certPath,
        rootDir,
        close: () => new Promise((r) => server.close(() => {
          fs.rmSync(rootDir, { recursive: true, force: true });
          fs.rmSync(certDir, { recursive: true, force: true });
          r();
        })),
      });
    });
  });
}

function setupPgToolsWrapperDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-e2e-pgtools-'));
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
const r = spawnSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=' + (process.env.PGPASSWORD || ''), 'dabi-bpm-test', 'pg_restore', ...cleanArgs], { input: fs.readFileSync(fileArg), maxBuffer: 50 * 1024 * 1024 });
process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); process.exit(r.status || 0);
`;
  fs.writeFileSync(path.join(dir, 'pg_dump'), pgDump, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'pg_restore'), pgRestore, { mode: 0o755 });
  return dir;
}

test('Compiled host E2E: setup -> login -> backup config -> real Worker jobId execution -> pg_restore + restored host boot', async () => {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_comp_e2e_${suffix}`;
  const restoreDbName = `aibase_comp_res_${suffix}`;
  const appUser = `comp_app_${suffix}`;
  const schedUser = `comp_sched_${suffix}`;
  const port1 = 3190 + Math.floor(Math.random() * 50);
  const port2 = port1 + 1;
  const envFile1 = path.join(os.tmpdir(), `${dbName}.env`);
  const envFile2 = path.join(os.tmpdir(), `${restoreDbName}.env`);

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${restoreDbName}"`);
  await maint.end();

  const dav = await startTlsWebDav('davuser', 'DavSecret!123');
  const pgToolsDir = setupPgToolsWrapperDir();

  const spawnCompiled = (port, db, envPath) => {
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
        DB_NAME: db,
        DB_ADMIN_USER: PG_CONFIG.user,
        DB_ADMIN_PASSWORD: PG_CONFIG.password,
        ADMIN_ENV_FILE_PATH: envPath,
        BACKUP_ALLOWED_WEBDAV_ORIGINS: dav.url,
        BACKUP_WEBDAV_CA_CERT_PATH: dav.certPath,
        BACKUP_TEST_ALLOW_LOOPBACK: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return child;
  };

  let proc1 = spawnCompiled(port1, dbName, envFile1);
  let proc2 = null;

  try {
    const base1 = `http://127.0.0.1:${port1}`;
    const h1 = await waitForHealth(`${base1}/api/health`);
    assert.equal(h1?.data?.status, 'setup_required');

    // 1. init-db & setup
    const initRes = await fetch(`${base1}/api/setup/init-db`, {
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
    assert.equal(initRes?.data?.ok, true, JSON.stringify(initRes));

    for (let i = 0; i < 80; i++) {
      const dbSt = await fetch(`${base1}/api/setup/db-status`).then((r) => r.json()).catch(() => null);
      if (dbSt?.data?.tablesCreated) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const setupRes = await fetch(`${base1}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'multiTenant',
        admin: { identifier: '10000000000', password: 'AdminPass!12345' },
        loadSampleData: false,
      }),
    }).then((r) => r.json());
    assert.equal(setupRes?.code, 200, JSON.stringify(setupRes));

    // 2. Login + select platform tenant
    const loginRes = await fetch(`${base1}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '10000000000', password: 'AdminPass!12345' }),
    }).then((r) => r.json());
    const acctToken = loginRes?.data?.accountToken;
    const platformTenantId = loginRes?.data?.tenants?.[0]?.tenantId;
    assert.ok(acctToken && platformTenantId, `Login failed: ${JSON.stringify(loginRes)}`);

    const selRes = await fetch(`${base1}/api/auth/select-tenant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acctToken}` },
      body: JSON.stringify({ tenantId: platformTenantId }),
    }).then((r) => r.json());
    const token = selRes?.data?.accessToken;
    assert.ok(token, `select-tenant failed: ${JSON.stringify(selRes)}`);
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    // 3. Verify TaskCenter has backup job disabled by default with Asia/Shanghai 03:00
    const defsRes = await fetch(`${base1}/api/task-center/definitions`, { headers: authHeaders }).then((r) => r.json());
    const backupDef = (defsRes?.data || []).find((d) => d.code === 'system-tools:instance-db-backup');
    assert.ok(backupDef, 'Backup job definition must be seeded');
    assert.equal(backupDef.enabled, false);
    assert.equal(backupDef.cronOrRepeat, 'TZ=Asia/Shanghai 0 3 * * *');

    // 4. Save WebDAV config & trigger via real Worker (POST /system-tools/backup/run -> jobId)
    const saveRes = await fetch(`${base1}/api/system-tools/backup/config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        enabled: false,
        webdavUrl: dav.url,
        remoteDir: '/e2e-backups',
        username: 'davuser',
        password: 'DavSecret!123',
        retentionDays: 14,
      }),
    }).then((r) => r.json());
    assert.equal(saveRes?.data?.configured, true);

    const runRes = await fetch(`${base1}/api/system-tools/backup/run`, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    }).then((r) => r.json());
    const jobId = runRes?.data?.jobId;
    assert.equal(runRes?.data?.queued, true, JSON.stringify(runRes));
    assert.ok(jobId, 'Must return real pg-scheduler jobId');

    // Poll records until Worker completes the job and marks verified
    let verifiedRec = null;
    const pollStart = Date.now();
    while (Date.now() - pollStart < 25000) {
      const recRes = await fetch(`${base1}/api/system-tools/backup/records`, { headers: authHeaders }).then((r) => r.json());
      const match = (recRes?.data || []).find((r) => r.jobId === jobId && r.status === 'verified');
      if (match) {
        verifiedRec = match;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.ok(verifiedRec, 'Worker must execute backup job and mark record verified');

    // 5. Stop proc1, pg_restore to restoreDbName, and boot proc2 against restored DB (V10/V11)
    proc1.kill('SIGTERM');
    await new Promise((r) => proc1.once('exit', r));
    proc1 = null;

    const dumpFile = path.join(dav.rootDir, verifiedRec.remotePath.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(dumpFile), 'Backup archive must exist on WebDAV');
    const restoreRes = spawnSync(
      path.join(pgToolsDir, 'pg_restore'),
      ['-h', PG_CONFIG.host, '-p', String(PG_CONFIG.port), '-U', PG_CONFIG.user, '-d', restoreDbName, '--no-owner', dumpFile],
      { env: { ...process.env, PGPASSWORD: PG_CONFIG.password }, encoding: 'utf8' },
    );
    assert.equal(restoreRes.status, 0, `pg_restore failed: ${restoreRes.stderr}`);

    // Copy .env from proc1 with DB_NAME pointed at restoreDbName
    const envText = fs.readFileSync(envFile1, 'utf8').replace(`DB_NAME=${dbName}`, `DB_NAME=${restoreDbName}`);
    fs.writeFileSync(envFile2, envText);

    proc2 = spawnCompiled(port2, restoreDbName, envFile2);
    const base2 = `http://127.0.0.1:${port2}`;
    const h2 = await waitForHealth(`${base2}/api/health`);
    assert.equal(h2?.data?.status, 'ok', JSON.stringify(h2));

    // Verify login + select-tenant on the restored host!
    const login2 = await fetch(`${base2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '10000000000', password: 'AdminPass!12345' }),
    }).then((r) => r.json());
    const acctToken2 = login2?.data?.accountToken;
    const tid2 = login2?.data?.tenants?.[0]?.tenantId;
    assert.ok(acctToken2 && tid2, 'Restored host login must succeed');
    const sel2 = await fetch(`${base2}/api/auth/select-tenant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acctToken2}` },
      body: JSON.stringify({ tenantId: tid2 }),
    }).then((r) => r.json());
    assert.ok(sel2?.data?.accessToken, 'Restored host select-tenant must succeed');
  } finally {
    if (proc1) { proc1.kill('SIGKILL'); await new Promise((r) => proc1.once('exit', r)).catch(() => {}); }
    if (proc2) { proc2.kill('SIGKILL'); await new Promise((r) => proc2.once('exit', r)).catch(() => {}); }
    await dav.close();
    fs.rmSync(pgToolsDir, { recursive: true, force: true });
    fs.rmSync(envFile1, { force: true });
    fs.rmSync(envFile2, { force: true });
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${appUser}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedUser}"`);
    await cleanup.end();
  }
});
