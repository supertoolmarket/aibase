import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { CoreSchemaUpgrader, PluginSchemaInstaller } from '@supertoolmarket/admin-core';
import { BACKUP_SCHEMA_SQL, BackupService, TaskCenterController } from '../dist/index.js';

const AIBASE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

async function withIsolatedBackupDb(fn) {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_r01_05_${suffix}`;
  const runtimeRole = `r01_app_${suffix}`;
  const schedulerRole = `r01_sched_${suffix}`;
  const rolePass = `pass_${suffix}`;

  const maint = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await maint.query(`CREATE DATABASE "${dbName}"`);
  await maint.end();

  const pool = new pg.Pool({ ...PG_CONFIG, database: dbName });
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
    BACKUP_ALLOWED_WEBDAV_ORIGINS: process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS,
  };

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
    process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS = 'https://nas.example.com';

    await fn({ dbName, pool });
  } finally {
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await pool.end();
    const cleanup = new pg.Client({ ...PG_CONFIG, database: 'postgres' });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
    await cleanup.query(`DROP ROLE IF EXISTS "${schedulerRole}"`);
    await cleanup.end();
  }
}

test('R01-R03: one-time v0.4.0 migration, untouched default enablement, custom 02:30 preservation, and no re-enable after user disables remote sync', async () => {
  await withIsolatedBackupDb(async ({ pool }) => {
    const now = new Date();
    const mockTaskDef = {
      code: 'system-tools:instance-db-backup',
      enabled: false,
      cronOrRepeat: 'TZ=Asia/Shanghai 0 3 * * *',
      lastRunAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const mockScheduler = {
      getDefinition: async () => ({ ...mockTaskDef }),
      updateDefinition: async (_code, patch) => {
        if (patch.enabled !== undefined) mockTaskDef.enabled = patch.enabled;
        if (patch.cronOrRepeat !== undefined) mockTaskDef.cronOrRepeat = patch.cronOrRepeat;
        mockTaskDef.updatedAt = new Date(Date.now() + 2000);
        return { ...mockTaskDef };
      },
    };

    const svc = new BackupService(mockScheduler);
    try {
      // 1. R02: Untouched v0.4.0 default (enabled=false, createdAt===updatedAt, no config row) -> becomes enabled=true
      await svc.reconcileDefaultConfigAndSchedule();
      let cfg = await svc.getConfig();
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.remoteSyncEnabled, false);
      assert.equal(mockTaskDef.enabled, true);

      // 2. R01: User has WebDAV saved, disables remoteSyncEnabled -> restarts must NOT re-enable it!
      await pool.query(
        `UPDATE admin_sys_backup_configs
            SET webdav_url = 'https://nas.example.com',
                remote_dir = '/bkp',
                username = 'u',
                password_enc = 'bkp1:a:b:c',
                remote_sync_enabled = false,
                reconciled_v050 = true`,
      );
      await svc.reconcileDefaultConfigAndSchedule();
      await svc.reconcileDefaultConfigAndSchedule();
      cfg = await svc.getConfig();
      assert.equal(cfg.remoteSyncEnabled, false, 'Disabled remote sync must stay disabled across restarts');

      // 3. R03: Legacy v0.4.0 config (reconciled_v050=false) with custom taskDef 02:30 -> inherits 02:30!
      mockTaskDef.enabled = true;
      mockTaskDef.cronOrRepeat = 'TZ=Asia/Shanghai 30 2 * * *';
      await pool.query(
        `UPDATE admin_sys_backup_configs
            SET enabled = true,
                schedule_cron = 'TZ=Asia/Shanghai 0 3 * * *',
                remote_sync_enabled = false,
                reconciled_v050 = false`,
      );
      await svc.reconcileDefaultConfigAndSchedule();
      cfg = await svc.getConfig();
      assert.equal(cfg.dailyTime, '02:30', 'One-time migration must inherit custom 02:30 from taskDef');
      assert.equal(cfg.remoteSyncEnabled, true, 'Active v0.4.0 remote config migrated once');

      // Now user explicitly turns off remoteSyncEnabled and restarts -> stays false!
      await svc.saveConfig({ enabled: true, dailyTime: '02:30', retentionDays: 14, remoteSyncEnabled: false }, 'op1');
      await svc.reconcileDefaultConfigAndSchedule();
      cfg = await svc.getConfig();
      assert.equal(cfg.remoteSyncEnabled, false);
      assert.equal(cfg.dailyTime, '02:30');
    } finally {
      await svc.onModuleDestroy();
    }
  });
});

test('R04: remote connectivity check before enabling & compensating rollback on two-side sync failure', async () => {
  await withIsolatedBackupDb(async ({ pool }) => {
    const taskState = {
      code: 'system-tools:instance-db-backup',
      enabled: true,
      cronOrRepeat: 'TZ=Asia/Shanghai 0 3 * * *',
      handlerType: 'system-tools:instance-db-backup',
      handlerCfg: {},
    };
    let failSchedulerUpdate = false;
    const mockScheduler = {
      getDefinition: async () => ({ ...taskState }),
      handlerTypes: async () => ['system-tools:instance-db-backup'],
      updateDefinition: async (_code, patch) => {
        if (failSchedulerUpdate) throw new Error('Simulated scheduler DB failure');
        if (patch.enabled !== undefined) taskState.enabled = patch.enabled;
        if (patch.cronOrRepeat !== undefined) taskState.cronOrRepeat = patch.cronOrRepeat;
        return { ...taskState };
      },
      resetDefinition: async () => {
        taskState.enabled = true;
        taskState.cronOrRepeat = 'TZ=Asia/Shanghai 0 3 * * *';
        return { ...taskState };
      },
    };

    const svc = new BackupService(mockScheduler);
    const tcCtrl = new TaskCenterController(mockScheduler, svc);
    try {
      await svc.reconcileDefaultConfigAndSchedule();

      // 1. Enabling remote sync with unreachable endpoint fails BEFORE saving
      await assert.rejects(
        () =>
          svc.saveConfig(
            {
              enabled: true,
              dailyTime: '03:00',
              retentionDays: 14,
              remoteSyncEnabled: true,
              webdavUrl: 'https://nas.example.com',
              remoteDir: '/bkp',
              username: 'u',
              password: 'p',
            },
            'op1',
          ),
        /连通性验证失败|ENOTFOUND|502/,
      );
      const afterRemoteFail = await svc.getConfig();
      assert.equal(afterRemoteFail.remoteSyncEnabled, false);

      // 2. Inject scheduler failure during saveConfig -> rolls back admin_sys_backup_configs
      failSchedulerUpdate = true;
      await assert.rejects(
        () => svc.saveConfig({ enabled: false, dailyTime: '05:00', retentionDays: 7, remoteSyncEnabled: false }, 'op1'),
        /同步任务中心调度定义失败/,
      );
      const afterSchedFail = await svc.getConfig();
      assert.equal(afterSchedFail.enabled, true);
      assert.equal(afterSchedFail.dailyTime, '03:00');
      failSchedulerUpdate = false;

      // 3. Inject backupService failure during TaskCenterController.updateDefinition -> rolls back taskState!
      const origSync = svc.syncFromTaskCenter.bind(svc);
      svc.syncFromTaskCenter = async () => {
        throw new Error('Simulated backup config DB failure');
      };
      await assert.rejects(
        () => tcCtrl.updateDefinition('system-tools:instance-db-backup', { enabled: false }, { user: {} }),
        /同步备份配置失败/,
      );
      assert.equal(taskState.enabled, true, 'TaskCenter must roll back enabled on sync failure');
      svc.syncFromTaskCenter = origSync;
    } finally {
      await svc.onModuleDestroy();
    }
  });
});

test('R05: applyLocalRetentionPolicy refuses symlinks (same-dir or cross-dir) and preserves latest & unmanaged files', async () => {
  await withIsolatedBackupDb(async ({ pool }) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-r05-'));
    const outsideFile = path.join(tmpRoot, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'do-not-delete');

    const prevDir = process.env.BACKUP_LOCAL_DIR;
    process.env.BACKUP_LOCAL_DIR = path.join(tmpRoot, 'backups');
    const svc = new BackupService();

    try {
      const instanceKey = 'inst_r05';
      const instDir = svc.ensureSafeInstanceLocalDir(instanceKey);

      const latestDump = path.join(instDir, 'latest.dump');
      const manualFile = path.join(instDir, 'manual-keep.dump');
      const symlinkToLatest = path.join(instDir, 'expired-same-dir.dump');
      const symlinkOutside = path.join(instDir, 'expired-cross-dir.dump');
      const realExpired = path.join(instDir, 'expired-real.dump');

      fs.writeFileSync(latestDump, 'latest-valid');
      fs.writeFileSync(manualFile, 'manual-unregistered');
      fs.writeFileSync(realExpired, 'real-expired');
      fs.symlinkSync(latestDump, symlinkToLatest);
      fs.symlinkSync(outsideFile, symlinkOutside);

      await pool.query(
        `INSERT INTO admin_sys_backup_records (id, instance_key, file_name, local_path, local_status, local_verified_at, database_name, status)
         VALUES
           ('b_latest', $1, 'latest.dump', $2, 'verified', now(), 'db', 'verified'),
           ('b_sym1', $1, 'expired-same-dir.dump', $3, 'verified', now() - interval '20 days', 'db', 'verified'),
           ('b_sym2', $1, 'expired-cross-dir.dump', $4, 'verified', now() - interval '20 days', 'db', 'verified'),
           ('b_real', $1, 'expired-real.dump', $5, 'verified', now() - interval '20 days', 'db', 'verified')`,
        [instanceKey, latestDump, symlinkToLatest, symlinkOutside, realExpired],
      );

      const pruned = await svc.applyLocalRetentionPolicy(pool, instanceKey, instDir, 14);
      assert.deepEqual(pruned, ['b_real']);
      assert.equal(fs.existsSync(realExpired), false, 'Real expired archive deleted');
      assert.equal(fs.existsSync(latestDump), true, 'Latest archive MUST NOT be deleted via same-dir symlink');
      assert.equal(fs.existsSync(outsideFile), true, 'Outside file MUST NOT be deleted via cross-dir symlink');
      assert.equal(fs.existsSync(manualFile), true, 'Unmanaged manual file MUST NOT be deleted');
    } finally {
      await svc.onModuleDestroy();
      if (prevDir === undefined) delete process.env.BACKUP_LOCAL_DIR;
      else process.env.BACKUP_LOCAL_DIR = prevDir;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
