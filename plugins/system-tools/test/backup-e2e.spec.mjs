import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  CoreSchemaUpgrader,
  PluginSchemaInstaller,
  decryptBackupSecret,
  encryptBackupSecret,
} from '@supertoolmarket/admin-core';
import { getPlatformJobMeta, platformComputeRepeat } from '@supertoolmarket/pg-scheduler-nestjs';
import {
  BACKUP_SCHEMA_SQL,
  BackupService,
  InstanceBackupJobHandler,
  validateWebDavTarget,
} from '../dist/index.js';

const AIBASE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

function createSelfSignedCert() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-tls-'));
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  return { certDir, keyPath, certPath };
}

function startIsolatedHttpsWebDavServer(expectedUser, expectedPass) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-webdav-srv-'));
  const { certDir, keyPath, certPath } = createSelfSignedCert();
  let failNextPut = false;
  let redirectNext = false;
  let return405OnPropfind = false;
  const deletedPaths = [];

  const server = https.createServer(
    { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
    (req, res) => {
      const auth = req.headers.authorization || '';
      const expectedAuth = 'Basic ' + Buffer.from(`${expectedUser}:${expectedPass}`).toString('base64');
      if (auth !== expectedAuth) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="WebDAV"' });
        res.end('Unauthorized');
        return;
      }

      if (redirectNext) {
        redirectNext = false;
        res.writeHead(302, { Location: 'https://127.0.0.1:9/evil' });
        res.end();
        return;
      }

      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/, '');
      const fullPath = path.join(rootDir, safeRel);

      if (req.method === 'PROPFIND') {
        if (return405OnPropfind) {
          return405OnPropfind = false;
          res.writeHead(405);
          res.end('Method Not Allowed');
          return;
        }
        if (!fs.existsSync(fullPath)) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(207, { 'Content-Type': 'application/xml' });
        res.end('<?xml version="1.0"?><multistatus xmlns="DAV:"></multistatus>');
        return;
      }

      if (req.method === 'MKCOL') {
        fs.mkdirSync(fullPath, { recursive: true });
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === 'PUT') {
        if (failNextPut) {
          failNextPut = false;
          req.resume();
          res.writeHead(500);
          res.end('Simulated PUT failure');
          return;
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        const ws = fs.createWriteStream(fullPath);
        req.pipe(ws);
        ws.on('finish', () => {
          res.writeHead(201);
          res.end();
        });
        return;
      }

      if (req.method === 'MOVE') {
        const destHeader = req.headers.destination;
        const destUrl = new URL(Array.isArray(destHeader) ? destHeader[0] : String(destHeader));
        const destRel = decodeURIComponent(destUrl.pathname).replace(/^\/+/, '');
        const destFull = path.join(rootDir, destRel);
        fs.mkdirSync(path.dirname(destFull), { recursive: true });
        fs.renameSync(fullPath, destFull);
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === 'GET') {
        if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }

      if (req.method === 'DELETE') {
        deletedPaths.push(reqPath);
        if (!fs.existsSync(fullPath)) {
          res.writeHead(404);
          res.end();
          return;
        }
        fs.rmSync(fullPath, { recursive: true, force: true });
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    },
  );

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `https://localhost:${addr.port}`,
        port: addr.port,
        rootDir,
        certPath,
        deletedPaths,
        setFailNextPut: (v) => { failNextPut = v; },
        setRedirectNext: (v) => { redirectNext = v; },
        setReturn405OnPropfind: (v) => { return405OnPropfind = v; },
        close: () =>
          new Promise((res) => {
            server.close(() => {
              fs.rmSync(rootDir, { recursive: true, force: true });
              fs.rmSync(certDir, { recursive: true, force: true });
              res();
            });
          }),
      });
    });
  });
}

function setupPgToolsWrapperDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-pgtools-'));
  const pgDumpScript = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  const r = spawnSync('docker', ['exec', 'dabi-bpm-test', 'pg_dump', '--version'], { encoding: 'utf8' });
  process.stdout.write(r.stdout || '');
  process.exit(r.status || 0);
}
let outFile = null;
const cleanArgs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-f') { outFile = args[++i]; continue; }
  if (args[i] === '-h') { cleanArgs.push('-h', '127.0.0.1'); i++; continue; }
  cleanArgs.push(args[i]);
}
const r = spawnSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=' + (process.env.PGPASSWORD || ''), 'dabi-bpm-test', 'pg_dump', ...cleanArgs], { maxBuffer: 50 * 1024 * 1024 });
if (r.status !== 0) {
  process.stderr.write(r.stderr || '');
  process.exit(r.status || 1);
}
if (outFile) fs.writeFileSync(outFile, r.stdout);
else process.stdout.write(r.stdout);
`;
  const pgRestoreScript = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  const r = spawnSync('docker', ['exec', 'dabi-bpm-test', 'pg_restore', '--version'], { encoding: 'utf8' });
  process.stdout.write(r.stdout || '');
  process.exit(r.status || 0);
}
const fileArg = args[args.length - 1];
const cleanArgs = args.slice(0, -1).map((a, idx, arr) => (arr[idx - 1] === '-h' ? '127.0.0.1' : a));
const input = fs.readFileSync(fileArg);
const r = spawnSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=' + (process.env.PGPASSWORD || ''), 'dabi-bpm-test', 'pg_restore', ...cleanArgs], { input, maxBuffer: 50 * 1024 * 1024 });
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
process.exit(r.status || 0);
`;
  fs.writeFileSync(path.join(dir, 'pg_dump'), pgDumpScript, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'pg_restore'), pgRestoreScript, { mode: 0o755 });
  return dir;
}

test('v0.5.0 Job metadata: enabled=true by default, Asia/Shanghai 03:00, and SSRF validation', async () => {
  const meta = getPlatformJobMeta(InstanceBackupJobHandler);
  assert.ok(meta);
  assert.equal(meta.code, 'system-tools:instance-db-backup');
  assert.equal(meta.enabled, true);
  assert.equal(meta.cronOrRepeat, 'TZ=Asia/Shanghai 0 3 * * *');

  const next = platformComputeRepeat(meta.cronOrRepeat, new Date('2026-12-11T18:30:00.000Z'));
  assert.ok(next);
  assert.equal(next.time.toISOString(), '2026-12-11T19:00:00.000Z');

  const prevOrigins = process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS;
  delete process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS;
  try {
    await assert.rejects(() => validateWebDavTarget('https://8.8.8.8/dav', '/bkp'), /BACKUP_ALLOWED_WEBDAV_ORIGINS/);
    await assert.rejects(() => validateWebDavTarget('http://nas.example.com', '/bkp'), /HTTPS/);
    await assert.rejects(() => validateWebDavTarget('https://user:pass@nas.example.com', '/bkp'), /embedded credentials/);
  } finally {
    if (prevOrigins === undefined) delete process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS;
    else process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS = prevOrigins;
  }
});

test('v0.5.0 Local-first backup + optional HTTPS WebDAV sync + independent retention + pg_restore', async () => {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_bkp_test_${suffix}`;
  const restoreDbName = `aibase_bkp_restore_${suffix}`;
  const runtimeRole = `bkp_app_${suffix}`;
  const schedulerRole = `bkp_sched_${suffix}`;
  const rolePass = `pass_${suffix}`;
  const localBackupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-local-bkp-'));

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${dbName}"`);
  await maint.query(`CREATE DATABASE "${restoreDbName}"`);
  await maint.end();

  const pool = new pg.Pool({ ...PG_CONFIG, database: dbName });
  const webdav = await startIsolatedHttpsWebDavServer('nasuser', 'SuperSecretNasPass123!');
  const pgToolsDir = setupPgToolsWrapperDir();
  const prevPath = process.env.PATH;
  const envBackup = {
    DB_HOST: process.env.DB_HOST,
    DB_PORT: process.env.DB_PORT,
    DB_NAME: process.env.DB_NAME,
    DB_ADMIN_USER: process.env.DB_ADMIN_USER,
    DB_ADMIN_PASSWORD: process.env.DB_ADMIN_PASSWORD,
    DB_APP_USER: process.env.DB_APP_USER,
    DB_APP_PASSWORD: process.env.DB_APP_PASSWORD,
    DB_SCHEDULER_USER: process.env.DB_SCHEDULER_USER,
    DB_SCHEDULER_PASSWORD: process.env.DB_SCHEDULER_PASSWORD,
    BACKUP_CRED_KEY: process.env.BACKUP_CRED_KEY,
    BACKUP_LOCAL_DIR: process.env.BACKUP_LOCAL_DIR,
    BACKUP_ALLOWED_WEBDAV_ORIGINS: process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS,
    BACKUP_WEBDAV_CA_CERT_PATH: process.env.BACKUP_WEBDAV_CA_CERT_PATH,
    BACKUP_TEST_ALLOW_LOOPBACK: process.env.BACKUP_TEST_ALLOW_LOOPBACK,
  };

  const svc = new BackupService();

  try {
    let schemaSql = fs.readFileSync(path.join(AIBASE_ROOT, 'packages/core/database/schema.sql'), 'utf8');
    schemaSql = schemaSql
      .replaceAll(/\badmin2_app_user\b/g, runtimeRole)
      .replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
    await pool.query(schemaSql);
    await pool.query(`ALTER ROLE "${runtimeRole}" WITH LOGIN PASSWORD '${rolePass}'`);
    await pool.query(`ALTER ROLE "${schedulerRole}" WITH LOGIN PASSWORD '${rolePass}'`);
    await CoreSchemaUpgrader.recordBaselineForFreshInstall(pool, { runtimeRole, schedulerRole });

    await PluginSchemaInstaller.installPluginSchema(
      pool,
      {
        pluginName: 'system-tools',
        schemaSql: BACKUP_SCHEMA_SQL,
        schedulerTables: ['admin_sys_backup_configs', 'admin_sys_backup_records'],
        tablePrivileges: {
          admin_sys_backup_configs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
          admin_sys_backup_records: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        },
      },
      { ownerRole: PG_CONFIG.user, runtimeRole, schedulerRole },
    );

    await pool.query(
      `INSERT INTO admin_tenants (id, name, slug, is_system, status) VALUES ('t_bkp_1', 'Backup Verify Tenant', 'bkp-verify', false, 'active')`,
    );

    process.env.PATH = `${pgToolsDir}:${prevPath}`;
    process.env.DB_HOST = PG_CONFIG.host;
    process.env.DB_PORT = String(PG_CONFIG.port);
    process.env.DB_NAME = dbName;
    process.env.DB_ADMIN_USER = PG_CONFIG.user;
    process.env.DB_ADMIN_PASSWORD = PG_CONFIG.password;
    process.env.DB_APP_USER = runtimeRole;
    process.env.DB_APP_PASSWORD = rolePass;
    process.env.DB_SCHEDULER_USER = schedulerRole;
    process.env.DB_SCHEDULER_PASSWORD = rolePass;
    process.env.BACKUP_CRED_KEY = 'test-backup-master-key-32-bytes-ok!';
    process.env.BACKUP_LOCAL_DIR = localBackupRoot;
    process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS = `${webdav.url},https://localhost:9999`;
    process.env.BACKUP_WEBDAV_CA_CERT_PATH = webdav.certPath;
    process.env.BACKUP_TEST_ALLOW_LOOPBACK = 'true';

    // 1. Default reconciliation creates enabled local-only config (no WebDAV)
    await svc.reconcileDefaultConfigAndSchedule();
    const defCfg = await svc.getConfig();
    assert.equal(defCfg.enabled, true);
    assert.equal(defCfg.remoteSyncEnabled, false);
    assert.equal(defCfg.localStorage.ready, true);

    // 2. Local-only scheduled backup succeeds without any WebDAV config
    const localRec1 = await svc.runBackup({ triggerSource: 'scheduled', jobId: 'job_local_1' });
    assert.equal(localRec1.localStatus, 'verified');
    assert.equal(localRec1.remoteStatus, 'disabled');
    assert.equal(localRec1.status, 'verified');
    assert.ok(localRec1.localPath && fs.existsSync(localRec1.localPath));
    assert.ok(fs.existsSync(`${localRec1.localPath}.manifest.json`));

    // 3. Local retention prunes expired local archive while keeping newest
    await pool.query(
      `UPDATE admin_sys_backup_records SET local_verified_at = now() - interval '20 days' WHERE id = $1`,
      [localRec1.id],
    );
    const localRec2 = await svc.runBackup({ triggerSource: 'manual' });
    assert.equal(localRec2.localStatus, 'verified');
    assert.equal(fs.existsSync(localRec1.localPath), false, 'Expired local archive pruned');
    assert.equal(fs.existsSync(localRec2.localPath), true, 'Latest local archive retained');

    // 4. Enable optional HTTPS WebDAV sync
    const withRemote = await svc.saveConfig(
      {
        enabled: true,
        dailyTime: '04:30',
        retentionDays: 14,
        remoteSyncEnabled: true,
        webdavUrl: webdav.url,
        remoteDir: '/bkp-root',
        username: 'nasuser',
        password: 'SuperSecretNasPass123!',
      },
      'acc_admin_1',
    );
    assert.equal(withRemote.remoteSyncEnabled, true);
    assert.equal(withRemote.dailyTime, '04:30');

    // Remote failure preserves local backup (status='partial', local_status='verified', remote_status='failed')
    webdav.setFailNextPut(true);
    const partialRec = await svc.runBackup({ triggerSource: 'manual' });
    assert.equal(partialRec.localStatus, 'verified');
    assert.equal(partialRec.remoteStatus, 'failed');
    assert.equal(partialRec.status, 'partial');
    assert.ok(partialRec.localPath && fs.existsSync(partialRec.localPath));

    // Successful sync verifies both local & remote
    const fullRec = await svc.runBackup({ triggerSource: 'manual' });
    assert.equal(fullRec.localStatus, 'verified');
    assert.equal(fullRec.remoteStatus, 'verified');
    assert.equal(fullRec.status, 'verified');
    assert.ok(fullRec.remotePath && fs.existsSync(path.join(webdav.rootDir, fullRec.remotePath.replace(/^\/+/, ''))));

    // 5. Real pg_restore from local archive into isolated DB
    execFileSync(
      'pg_restore',
      ['-h', PG_CONFIG.host, '-p', String(PG_CONFIG.port), '-U', PG_CONFIG.user, '-d', restoreDbName, '--no-owner', fullRec.localPath],
      { env: { ...process.env, PGPASSWORD: PG_CONFIG.password } },
    );
    const restorePool = new pg.Pool({ ...PG_CONFIG, database: restoreDbName });
    try {
      const tRes = await restorePool.query(`SELECT slug FROM admin_tenants WHERE id = 't_bkp_1'`);
      assert.equal(tRes.rows[0]?.slug, 'bkp-verify');
    } finally {
      await restorePool.end();
    }

    const enc = encryptBackupSecret('hello');
    assert.ok(enc.startsWith('bkp1:'));
    assert.equal(decryptBackupSecret(enc), 'hello');
  } finally {
    await svc.onModuleDestroy();
    process.env.PATH = prevPath;
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await webdav.close();
    fs.rmSync(pgToolsDir, { recursive: true, force: true });
    fs.rmSync(localBackupRoot, { recursive: true, force: true });
    await pool.end();
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedulerRole}"`);
    await cleanup.end();
  }
});
