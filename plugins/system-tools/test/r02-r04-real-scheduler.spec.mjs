import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { CoreSchemaUpgrader, PluginSchemaInstaller } from '@supertoolmarket/admin-core';
import { createSchemaIfNeeded, PgTaskDefStore } from '@supertoolmarket/pg-scheduler';
import { BACKUP_SCHEMA_SQL, BackupService, TaskCenterController } from '../dist/index.js';

const AIBASE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PG_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_ADMIN_USER || 'superme',
  password: process.env.DB_ADMIN_PASSWORD || 'superme',
};

async function withRealSchedulerDb(fn) {
  const suffix = randomBytes(4).toString('hex');
  const dbName = `aibase_r02_04_${suffix}`;
  const runtimeRole = `r02_app_${suffix}`;
  const schedulerRole = `r02_sched_${suffix}`;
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

    // Install real pg-scheduler tables with admin_sch_ prefix
    await createSchemaIfNeeded(pool, { tablePrefix: 'admin_sch_' });
    await pool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON admin_sch_task_def, admin_sch_job, admin_sch_schema TO "${runtimeRole}", "${schedulerRole}"`,
    );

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

    const store = new PgTaskDefStore(pool, { tablePrefix: 'admin_sch_' });
    await fn({ pool, store });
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

test('R02 (Real PgTaskDefStore): v0.4.0 untouched default after multiple restarts enables local backup; explicit audit disablement stays disabled', async () => {
  await withRealSchedulerDb(async ({ pool, store }) => {
    const code = 'system-tools:instance-db-backup';
    const defPayload = {
      code,
      cronOrRepeat: 'TZ=Asia/Shanghai 0 3 * * *',
      enabled: false,
      remark: 'v0.4.0 default',
      category: 'system-tools',
      appModule: 'system-tools',
      priority: 2,
      handlerType: code,
      source: 'decorator',
    };

    // Simulate v0.4.0 first boot + normal restart 1.2s later (ensureDefault bumps updated_at!)
    await store.ensureDefault(defPayload);
    await new Promise((r) => setTimeout(r, 1200));
    await store.ensureDefault(defPayload);

    const before = await store.get(code);
    assert.ok(before);
    assert.equal(before.enabled, false);
    assert.ok(before.updatedAt.getTime() > before.createdAt.getTime() + 1000, 'updated_at must be > created_at');

    const schedulerAdapter = {
      getDefinition: (c) => store.get(c),
      updateDefinition: (c, patch) => store.updateSettings(c, patch),
    };
    const svc = new BackupService(schedulerAdapter);
    try {
      await svc.reconcileDefaultConfigAndSchedule();
      const cfg = await svc.getConfig();
      const after = await store.get(code);
      assert.equal(cfg.enabled, true, 'Restarted untouched v0.4.0 instance must enable local backup');
      assert.equal(cfg.remoteSyncEnabled, false);
      assert.equal(after?.enabled, true);

      // Now test explicit user disablement recorded in admin_audit_logs before upgrade
      await pool.query(`DELETE FROM admin_sys_backup_configs`);
      await store.updateSettings(code, { enabled: false });
      await pool.query(`CREATE TABLE admin_audit_logs (id text primary key, target_id text, action text)`);
      await pool.query(`GRANT SELECT ON admin_audit_logs TO PUBLIC`);
      await pool.query(
        `INSERT INTO admin_audit_logs VALUES ('aud_1', $1, 'TASK_CENTER_UPDATE')`,
        [code],
      );

      await svc.reconcileDefaultConfigAndSchedule();
      const cfgExplicit = await svc.getConfig();
      assert.equal(cfgExplicit.enabled, false, 'Explicitly disabled instance must stay disabled');
    } finally {
      await svc.onModuleDestroy();
    }
  });
});

test('R04 (Real PgTaskDefStore): handles null return, post-write reconcileDef failure, and reports unrolled-back failure honestly', async () => {
  await withRealSchedulerDb(async ({ store }) => {
    const code = 'system-tools:instance-db-backup';
    await store.ensureDefault({
      code,
      cronOrRepeat: 'TZ=Asia/Shanghai 0 3 * * *',
      enabled: true,
      handlerType: code,
      source: 'decorator',
    });

    let mode = 'normal';
    const schedulerAdapter = {
      getDefinition: (c) => store.get(c),
      handlerTypes: () => [code],
      updateDefinition: async (c, patch) => {
        if (mode === 'return-null-once') {
          mode = 'normal';
          return null;
        }
        if (mode === 'post-write-throw') {
          // Simulate real PgSchedulerNestService: updateSettings commits FIRST, then reconcileDef throws!
          await store.updateSettings(c, patch);
          mode = 'normal';
          throw new Error('reconcileDef failed after updateSettings');
        }
        if (mode === 'always-throw') {
          throw new Error('scheduler completely unavailable');
        }
        return store.updateSettings(c, patch);
      },
      resetDefinition: (c) => store.resetToDefault(c),
    };

    const svc = new BackupService(schedulerAdapter);
    const tcCtrl = new TaskCenterController(schedulerAdapter, svc);
    try {
      await svc.reconcileDefaultConfigAndSchedule();

      // 1. updateDefinition returns null -> treated as error & config rolled back
      mode = 'return-null-once';
      await assert.rejects(
        () => svc.saveConfig({ enabled: false, dailyTime: '05:00', retentionDays: 7, remoteSyncEnabled: false }, 'op1'),
        /双方状态已回滚一致/,
      );
      let cfg = await svc.getConfig();
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.dailyTime, '03:00');

      // 2. Post-write throw (updateSettings committed, then reconcileDef threw) -> BOTH sides compensated!
      mode = 'post-write-throw';
      await assert.rejects(
        () => svc.saveConfig({ enabled: false, dailyTime: '05:30', retentionDays: 7, remoteSyncEnabled: false }, 'op1'),
        /双方状态已回滚一致/,
      );
      cfg = await svc.getConfig();
      const def = await store.get(code);
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.dailyTime, '03:00');
      assert.equal(def?.enabled, true, 'Scheduler DB must be compensated back to enabled=true');
      assert.equal(def?.cronOrRepeat, 'TZ=Asia/Shanghai 0 3 * * *');

      // 3. Compensation itself fails -> must NOT claim rollback succeeded!
      mode = 'normal';
      const origSync = svc.syncFromTaskCenter.bind(svc);
      svc.syncFromTaskCenter = async () => {
        mode = 'always-throw';
        throw new Error('backup sync failed');
      };
      await assert.rejects(
        () => tcCtrl.updateDefinition(code, { enabled: false }, { user: {} }),
        /自动回滚失败/,
      );
      svc.syncFromTaskCenter = origSync;
      mode = 'normal';
    } finally {
      await svc.onModuleDestroy();
    }
  });
});
