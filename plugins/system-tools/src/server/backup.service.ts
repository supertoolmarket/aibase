import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';
import {
  assertM13DbConfig,
  decryptBackupSecret,
  encryptBackupSecret,
  resolveRestrictedPoolConfig,
} from '@supertoolmarket/admin-core';
import { PgSchedulerNestService } from '@supertoolmarket/pg-scheduler-nestjs';
import type { SaveBackupConfigDto, TestBackupConnectionDto } from './dto/backup.dto.js';
import {
  normalizeRemoteDir,
  type ValidatedWebDavTarget,
  validateWebDavTarget,
  WebDavClient,
} from './webdav-client.js';

const execFileAsync = promisify(execFile);

const CONFIG_ID = 'default';
const BACKUP_TASK_CODE = 'system-tools:instance-db-backup';
const DEFAULT_SCHEDULE_CRON = 'TZ=Asia/Shanghai 0 3 * * *';
const BACKUP_LOCK_KEY = 0x62_6b_70_31; // 'bkp1'

export interface LocalStorageReadiness {
  ready: boolean;
  localRoot: string;
  instanceDir: string;
  freeBytes: number | null;
  minFreeBytes: number;
  pgDump: { available: boolean; version: string | null; majorVersion: number | null };
  pgRestore: { available: boolean; version: string | null; majorVersion: number | null };
  serverMajorVersion: number | null;
  reason: string | null;
}

export interface BackupConfigView {
  configured: boolean;
  enabled: boolean;
  dailyTime: string;
  scheduleCron: string;
  nextRunAt: string | null;
  retentionDays: number;
  instanceKey: string;
  localStorage: LocalStorageReadiness;
  remoteSyncEnabled: boolean;
  webdavConfigured: boolean;
  webdavUrl: string;
  remoteDir: string;
  username: string;
  hasPassword: boolean;
  pgToolsAvailable: { pgDump: boolean; pgRestore: boolean };
  updatedAt: string | null;
}

export interface BackupRecordView {
  id: string;
  instanceKey: string;
  jobId: string | null;
  triggerSource: string;
  fileName: string;
  localPath: string | null;
  localStatus: string;
  localVerifiedAt: string | null;
  localPrunedAt: string | null;
  localError: string | null;
  remotePath: string | null;
  targetOrigin: string | null;
  targetBaseUrl: string;
  remoteDir: string;
  remoteStatus: string;
  remoteVerifiedAt: string | null;
  remotePrunedAt: string | null;
  remoteError: string | null;
  databaseName: string;
  pgVersion: string | null;
  pgDumpVersion: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  status: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  verifiedAt: string | null;
  prunedAt: string | null;
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = (err as Error)?.message || String(err || 'Unknown error');
  return raw.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]').slice(0, 1000);
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

function parsePgMajorVersion(versionOutput: string | null): number | null {
  if (!versionOutput) return null;
  const m = /\b(\d+)(?:\.\d+)?/.exec(versionOutput);
  return m ? Number(m[1]) : null;
}

async function hasBinary(
  bin: string,
): Promise<{ available: boolean; version: string | null; majorVersion: number | null }> {
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 3000 });
    const line = stdout.trim().split('\n')[0] || null;
    return { available: true, version: line, majorVersion: parsePgMajorVersion(line) };
  } catch {
    return { available: false, version: null, majorVersion: null };
  }
}

function loadOptionalTlsCa(): Buffer | undefined {
  const caPath = process.env.BACKUP_WEBDAV_CA_CERT_PATH?.trim();
  if (!caPath) return undefined;
  return readFileSync(caPath);
}

export function cronToDailyTime(cronExpr: string | null | undefined): string {
  const raw = (cronExpr || DEFAULT_SCHEDULE_CRON).trim();
  const m = /^(?:(?:CRON_)?TZ=[^\s]+\s+)?(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(raw);
  if (!m) return '03:00';
  const min = Math.min(59, Math.max(0, Number(m[1])));
  const hr = Math.min(23, Math.max(0, Number(m[2])));
  return `${String(hr).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function dailyTimeToCron(dailyTime: string): string {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(dailyTime.trim());
  if (!m) {
    throw new BusinessException('BAD_REQUEST', '每日备份时刻格式须为 HH:mm（例如 03:00）', 400);
  }
  return `TZ=Asia/Shanghai ${Number(m[2])} ${Number(m[1])} * * *`;
}

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupService.name);
  private appPool: pg.Pool | null = null;
  private schedulerPool: pg.Pool | null = null;

  constructor(@Optional() private readonly scheduler?: PgSchedulerNestService) {}

  private getPool(kind: 'app' | 'scheduler' = 'app'): pg.Pool {
    if (kind === 'scheduler') {
      if (!this.schedulerPool) {
        this.schedulerPool = new pg.Pool(resolveRestrictedPoolConfig('scheduler', { max: 2 }));
      }
      return this.schedulerPool;
    }
    if (!this.appPool) {
      this.appPool = new pg.Pool(resolveRestrictedPoolConfig('app', { max: 4 }));
    }
    return this.appPool;
  }

  async onModuleInit(): Promise<void> {
    await this.reconcileDefaultConfigAndSchedule().catch((err) => {
      this.logger.warn(`Backup default reconciliation skipped: ${sanitizeErrorMessage(err)}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([
      this.appPool?.end().catch(() => undefined),
      this.schedulerPool?.end().catch(() => undefined),
    ]);
  }

  /**
   * Ensure first-time/unconfigured instances default to enabled local daily 03:00 backup,
   * while preserving explicit v0.4.0 disablements and active remote sync settings.
   */
  async reconcileDefaultConfigAndSchedule(): Promise<void> {
    const pool = this.getPool('app');
    const tblCheck = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.admin_sys_backup_configs') IS NOT NULL AS exists`,
    );
    if (!tblCheck.rows[0]?.exists) return;

    const cfgRes = await pool.query<{
      id: string;
      instance_key: string;
      enabled: boolean;
      schedule_cron: string;
      remote_sync_enabled: boolean;
      reconciled_v050: boolean;
      webdav_url: string | null;
    }>(
      `SELECT id, instance_key, enabled, schedule_cron, remote_sync_enabled, reconciled_v050, webdav_url
         FROM "admin_sys_backup_configs"
        WHERE id = $1`,
      [CONFIG_ID],
    );

    const taskDef = this.scheduler ? await this.scheduler.getDefinition(BACKUP_TASK_CODE).catch(() => null) : null;
    const row = cfgRes.rows[0];

    if (!row) {
      const instanceKey = this.resolveInstanceKey(null);
      // Detect explicit operator interaction without relying on updated_at/created_at timestamps
      // (pg-scheduler ensureDefault bumps updated_at on every normal restart).
      let hasExplicitUserAction = false;
      if (taskDef) {
        if (taskDef.enabled || taskDef.cronOrRepeat !== DEFAULT_SCHEDULE_CRON || taskDef.lastRunAt) {
          hasExplicitUserAction = true;
        } else {
          const jobHist = await pool
            .query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM admin_sch_job WHERE handler_type = $1`,
              [BACKUP_TASK_CODE],
            )
            .catch(() => ({ rows: [{ cnt: 0 }] }));
          if ((jobHist.rows[0]?.cnt ?? 0) > 0) {
            hasExplicitUserAction = true;
          } else {
            const auditTbl = await pool.query<{ exists: boolean }>(
              `SELECT to_regclass('public.admin_audit_logs') IS NOT NULL AS exists`,
            );
            if (auditTbl.rows[0]?.exists) {
              const auditHit = await pool
                .query<{ cnt: number }>(
                  `SELECT count(*)::int AS cnt
                     FROM admin_audit_logs
                    WHERE target_id = $1 AND action IN ('TASK_CENTER_UPDATE', 'TASK_CENTER_RESET')`,
                  [BACKUP_TASK_CODE],
                )
                .catch(() => ({ rows: [{ cnt: 0 }] }));
              if ((auditHit.rows[0]?.cnt ?? 0) > 0) {
                hasExplicitUserAction = true;
              }
            }
          }
        }
      }
      const initialEnabled = !taskDef || !hasExplicitUserAction ? true : Boolean(taskDef.enabled);
      const initialCron = taskDef?.cronOrRepeat || DEFAULT_SCHEDULE_CRON;
      await pool.query(
        `INSERT INTO "admin_sys_backup_configs"
           (id, instance_key, enabled, schedule_cron, remote_sync_enabled, reconciled_v050, retention_days, created_at, updated_at)
         VALUES ($1, $2, $3, $4, false, true, 14, now(), now())
         ON CONFLICT (id) DO NOTHING`,
        [CONFIG_ID, instanceKey, initialEnabled, initialCron],
      );
      if (this.scheduler && taskDef && (taskDef.enabled !== initialEnabled || taskDef.cronOrRepeat !== initialCron)) {
        const synced = await this.scheduler.updateDefinition(BACKUP_TASK_CODE, {
          enabled: initialEnabled,
          cronOrRepeat: initialCron,
        });
        if (!synced) {
          throw new Error(`Failed to synchronize ${BACKUP_TASK_CODE} during default reconciliation`);
        }
      }
      return;
    }

    // One-time v0.4.0 -> v0.5.0 compatibility migration (runs at most once when reconciled_v050 = false)
    if (!row.reconciled_v050) {
      let targetEnabled = Boolean(row.enabled);
      let targetRemoteSync = Boolean(row.remote_sync_enabled);
      const targetCron = taskDef?.cronOrRepeat || row.schedule_cron || DEFAULT_SCHEDULE_CRON;

      if (row.webdav_url && row.enabled && !row.remote_sync_enabled) {
        if (taskDef && !taskDef.enabled) {
          // Dual-switch conflict in v0.4.0: safely disable both until operator confirms
          targetEnabled = false;
          targetRemoteSync = false;
        } else {
          targetRemoteSync = true;
        }
      }

      await pool.query(
        `UPDATE "admin_sys_backup_configs"
            SET enabled = $2,
                schedule_cron = $3,
                remote_sync_enabled = $4,
                reconciled_v050 = true,
                updated_at = now()
          WHERE id = $1`,
        [CONFIG_ID, targetEnabled, targetCron, targetRemoteSync],
      );

      if (this.scheduler && taskDef && (taskDef.enabled !== targetEnabled || taskDef.cronOrRepeat !== targetCron)) {
        await this.scheduler.updateDefinition(BACKUP_TASK_CODE, {
          enabled: targetEnabled,
          cronOrRepeat: targetCron,
        });
      }
      return;
    }

    // Subsequent restarts: never infer remote_sync_enabled or overwrite user's schedule_cron
    const targetEnabled = Boolean(row.enabled);
    const targetCron = row.schedule_cron || DEFAULT_SCHEDULE_CRON;
    if (this.scheduler && taskDef && (taskDef.enabled !== targetEnabled || taskDef.cronOrRepeat !== targetCron)) {
      await this.scheduler.updateDefinition(BACKUP_TASK_CODE, {
        enabled: targetEnabled,
        cronOrRepeat: targetCron,
      });
    }
  }

  public resolveInstanceKey(existingKey?: string | null): string {
    const explicit = process.env.BACKUP_INSTANCE_ID?.trim();
    if (explicit) {
      return explicit.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'aibase-default';
    }
    if (existingKey && existingKey.trim()) {
      return existingKey.trim();
    }
    const dbPart = (process.env.DB_NAME || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
    return `aibase-${dbPart}-${randomBytes(4).toString('hex')}`;
  }

  public resolveLocalBackupRoot(): string {
    const raw = process.env.BACKUP_LOCAL_DIR?.trim();
    const resolved = raw ? path.resolve(raw) : path.resolve(process.cwd(), 'data/backups');
    if (resolved.includes('\0') || resolved.includes('..')) {
      throw new Error('Invalid BACKUP_LOCAL_DIR path');
    }
    const segs = resolved.split(path.sep);
    if (segs.includes('node_modules') || segs.includes('dist') || segs.includes('dist-server')) {
      throw new Error(`BACKUP_LOCAL_DIR cannot point inside build or package directories: ${resolved}`);
    }
    return resolved;
  }

  public ensureSafeInstanceLocalDir(instanceKey: string): string {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(instanceKey)) {
      throw new Error(`Invalid instanceKey for local backup directory: ${instanceKey}`);
    }
    const localRoot = this.resolveLocalBackupRoot();
    mkdirSync(localRoot, { recursive: true, mode: 0o700 });
    if (lstatSync(localRoot).isSymbolicLink()) {
      throw new Error(`Local backup root must not be a symlink: ${localRoot}`);
    }
    const instanceDir = path.join(localRoot, instanceKey);
    mkdirSync(instanceDir, { recursive: true, mode: 0o700 });
    if (lstatSync(instanceDir).isSymbolicLink()) {
      throw new Error(`Instance backup directory must not be a symlink: ${instanceDir}`);
    }
    const realRoot = realpathSync(localRoot);
    const realInst = realpathSync(instanceDir);
    if (!realInst.startsWith(realRoot + path.sep)) {
      throw new Error(`Instance backup directory escaped root: ${realInst}`);
    }
    return realInst;
  }

  async checkLocalStorageReadiness(instanceKey: string, pool?: pg.Pool): Promise<LocalStorageReadiness> {
    const minFreeBytes = Math.max(1024 * 1024, Number(process.env.BACKUP_MIN_FREE_BYTES || 50 * 1024 * 1024));
    let localRoot = '';
    let instanceDir = '';
    try {
      localRoot = this.resolveLocalBackupRoot();
      instanceDir = path.join(localRoot, instanceKey);
    } catch (err) {
      return {
        ready: false,
        localRoot: process.env.BACKUP_LOCAL_DIR || path.resolve(process.cwd(), 'data/backups'),
        instanceDir: '',
        freeBytes: null,
        minFreeBytes,
        pgDump: { available: false, version: null, majorVersion: null },
        pgRestore: { available: false, version: null, majorVersion: null },
        serverMajorVersion: null,
        reason: sanitizeErrorMessage(err),
      };
    }

    const [pgDump, pgRestore] = await Promise.all([hasBinary('pg_dump'), hasBinary('pg_restore')]);
    let serverMajorVersion: number | null = null;
    try {
      const p = pool || this.getPool('app');
      const vRes = await p.query<{ vnum: string }>(`SELECT current_setting('server_version_num') AS vnum`);
      const num = Number(vRes.rows[0]?.vnum || 0);
      if (num > 0) serverMajorVersion = Math.floor(num / 10000);
    } catch {
      serverMajorVersion = null;
    }

    let freeBytes: number | null = null;
    let writable = false;
    let dirErr: string | null = null;
    try {
      const safeDir = this.ensureSafeInstanceLocalDir(instanceKey);
      instanceDir = safeDir;
      const probeFile = path.join(safeDir, `.write-probe-${process.pid}-${Date.now()}`);
      writeFileSync(probeFile, 'ok', { mode: 0o600 });
      unlinkSync(probeFile);
      writable = true;
      const st = statfsSync(safeDir);
      freeBytes = Number(st.bavail) * Number(st.bsize);
    } catch (err) {
      dirErr = sanitizeErrorMessage(err);
    }

    const reasons: string[] = [];
    if (!pgDump.available) reasons.push('缺少 pg_dump 客户端工具');
    if (!pgRestore.available) reasons.push('缺少 pg_restore 客户端工具');
    if (pgDump.majorVersion && serverMajorVersion && pgDump.majorVersion < serverMajorVersion) {
      reasons.push(`pg_dump 主版本 (${pgDump.majorVersion}) 低于 PostgreSQL 服务端 (${serverMajorVersion})`);
    }
    if (!writable) reasons.push(`本地备份目录不可写: ${dirErr || instanceDir}`);
    if (freeBytes !== null && freeBytes < minFreeBytes) {
      reasons.push(`可用磁盘空间不足 (${Math.round(freeBytes / (1024 * 1024))}MB < ${Math.round(minFreeBytes / (1024 * 1024))}MB)`);
    }

    return {
      ready: reasons.length === 0,
      localRoot,
      instanceDir,
      freeBytes,
      minFreeBytes,
      pgDump,
      pgRestore,
      serverMajorVersion,
      reason: reasons.length > 0 ? reasons.join('；') : null,
    };
  }

  private resolveBoundDatabaseTarget() {
    const user = (process.env.DB_ADMIN_USER || process.env.DB_KERNEL_USER || process.env.DB_USER || '').trim();
    const password = process.env.DB_ADMIN_PASSWORD || process.env.DB_KERNEL_PASSWORD || process.env.DB_PASSWORD || '';
    if (!user || !password) {
      throw new BusinessException(
        'INTERNAL_SERVER_ERROR',
        'Server database admin credentials are not configured for backup',
        500,
      );
    }
    const validated = assertM13DbConfig({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: process.env.DB_NAME,
      user,
      purpose: 'admin',
    });
    return { ...validated, password };
  }

  async getConfig(): Promise<BackupConfigView> {
    const pool = this.getPool('app');
    const res = await pool.query(
      `SELECT instance_key, enabled, schedule_cron, remote_sync_enabled,
              webdav_url, remote_dir, username, password_enc, retention_days, updated_at
         FROM "admin_sys_backup_configs"
        WHERE id = $1`,
      [CONFIG_ID],
    );

    const row = res.rows[0];
    const instanceKey = row?.instance_key || this.resolveInstanceKey(null);
    const taskDef = this.scheduler ? await this.scheduler.getDefinition(BACKUP_TASK_CODE).catch(() => null) : null;
    const localStorage = await this.checkLocalStorageReadiness(instanceKey, pool);

    const scheduleCron = taskDef?.cronOrRepeat || row?.schedule_cron || DEFAULT_SCHEDULE_CRON;
    const enabled = taskDef ? Boolean(taskDef.enabled) : row ? Boolean(row.enabled) : true;
    const nextRunAt = taskDef?.nextRunAt ? new Date(taskDef.nextRunAt).toISOString() : null;

    return {
      configured: Boolean(row),
      enabled,
      dailyTime: cronToDailyTime(scheduleCron),
      scheduleCron,
      nextRunAt,
      retentionDays: Number(row?.retention_days ?? 14),
      instanceKey,
      localStorage,
      remoteSyncEnabled: Boolean(row?.remote_sync_enabled),
      webdavConfigured: Boolean(row?.webdav_url && row?.username && row?.password_enc),
      webdavUrl: row?.webdav_url || '',
      remoteDir: row?.remote_dir || '/aibase-backups',
      username: row?.username || '',
      hasPassword: Boolean(row?.password_enc),
      pgToolsAvailable: {
        pgDump: localStorage.pgDump.available,
        pgRestore: localStorage.pgRestore.available,
      },
      updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async saveConfig(dto: SaveBackupConfigDto, actorAccountId: string): Promise<BackupConfigView> {
    const pool = this.getPool('app');
    const existingRes = await pool.query<{
      instance_key: string;
      enabled: boolean;
      schedule_cron: string;
      remote_sync_enabled: boolean;
      webdav_url: string | null;
      remote_dir: string | null;
      username: string | null;
      password_enc: string | null;
      retention_days: number;
    }>(
      `SELECT instance_key, enabled, schedule_cron, remote_sync_enabled, webdav_url, remote_dir, username, password_enc, retention_days
         FROM "admin_sys_backup_configs"
        WHERE id = $1`,
      [CONFIG_ID],
    );
    const existing = existingRes.rows[0];

    const scheduleCron = dto.dailyTime
      ? dailyTimeToCron(dto.dailyTime)
      : existing?.schedule_cron || DEFAULT_SCHEDULE_CRON;
    const retentionDays = Math.min(365, Math.max(1, Number(dto.retentionDays ?? 14)));
    const remoteSyncEnabled = dto.remoteSyncEnabled ?? Boolean(existing?.remote_sync_enabled);

    let nextWebdavUrl: string | null = existing?.webdav_url || null;
    let nextRemoteDir: string | null = existing?.remote_dir || '/aibase-backups';
    let nextUsername: string | null = existing?.username || null;
    let nextPasswordEnc: string | null = existing?.password_enc || null;

    const hasWebdavInput = Boolean(dto.webdavUrl?.trim() || dto.username?.trim() || dto.password?.trim());
    if (remoteSyncEnabled || hasWebdavInput) {
      const rawUrl = dto.webdavUrl?.trim() || existing?.webdav_url || '';
      const rawDir = dto.remoteDir?.trim() || existing?.remote_dir || '/aibase-backups';
      const rawUser = dto.username?.trim() || existing?.username || '';
      if (!rawUrl || !rawUser) {
        if (remoteSyncEnabled) {
          throw new BusinessException('BAD_REQUEST', '启用远程同步必须提供 WebDAV 地址与用户名', 400);
        }
      } else {
        let target: ValidatedWebDavTarget;
        try {
          target = await validateWebDavTarget(rawUrl, rawDir);
        } catch (err) {
          throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
        }

        const plainPass = dto.password?.trim();
        if (!existing?.password_enc && !plainPass) {
          throw new BusinessException('BAD_REQUEST', '首次配置 WebDAV 必须填写密码', 400);
        }
        if (
          existing?.webdav_url &&
          !plainPass &&
          (existing.webdav_url !== target.baseUrl ||
            (existing.remote_dir || '/aibase-backups') !== target.remoteDir ||
            existing.username !== rawUser)
        ) {
          throw new BusinessException(
            'BAD_REQUEST',
            '变更 WebDAV 地址、目录或账号时必须重新输入密码，不能复用旧目标凭据',
            400,
          );
        }

        nextWebdavUrl = target.baseUrl;
        nextRemoteDir = target.remoteDir;
        nextUsername = rawUser;
        nextPasswordEnc = plainPass ? encryptBackupSecret(plainPass) : existing!.password_enc;

        // R04: Verify WebDAV connectivity before enabling remote sync or changing remote endpoint/credentials
        const remoteChanged =
          !existing?.remote_sync_enabled ||
          existing.webdav_url !== nextWebdavUrl ||
          (existing.remote_dir || '/aibase-backups') !== nextRemoteDir ||
          existing.username !== nextUsername ||
          Boolean(plainPass);
        if (remoteSyncEnabled && remoteChanged) {
          const effectivePass = plainPass || decryptBackupSecret(nextPasswordEnc!);
          const probeClient = new WebDavClient(target, nextUsername, effectivePass, { ca: loadOptionalTlsCa() });
          try {
            await probeClient.testConnection(`${nextRemoteDir}/${this.resolveInstanceKey(existing?.instance_key)}`);
          } catch (err) {
            throw new BusinessException(
              'BAD_GATEWAY',
              `WebDAV 连通性验证失败，无法启用远程同步: ${sanitizeErrorMessage(err)}`,
              502,
            );
          }
        }
      }
    }

    const instanceKey = this.resolveInstanceKey(existing?.instance_key);
    const prevSnapshot = existing
      ? {
          enabled: existing.enabled,
          schedule_cron: existing.schedule_cron,
          remote_sync_enabled: existing.remote_sync_enabled,
          webdav_url: existing.webdav_url,
          remote_dir: existing.remote_dir,
          username: existing.username,
          password_enc: existing.password_enc,
          retention_days: existing.retention_days,
        }
      : null;

    const prevTask = this.scheduler
      ? await this.scheduler.getDefinition(BACKUP_TASK_CODE).catch(() => null)
      : null;

    await pool.query(
      `INSERT INTO "admin_sys_backup_configs"
         (id, instance_key, enabled, schedule_cron, remote_sync_enabled, reconciled_v050, webdav_url, remote_dir, username, password_enc, retention_days, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, $6, $7, $8, $9, $10, $11, now(), now())
       ON CONFLICT (id) DO UPDATE SET
         instance_key = EXCLUDED.instance_key,
         enabled = EXCLUDED.enabled,
         schedule_cron = EXCLUDED.schedule_cron,
         remote_sync_enabled = EXCLUDED.remote_sync_enabled,
         reconciled_v050 = true,
         webdav_url = EXCLUDED.webdav_url,
         remote_dir = EXCLUDED.remote_dir,
         username = EXCLUDED.username,
         password_enc = EXCLUDED.password_enc,
         retention_days = EXCLUDED.retention_days,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        CONFIG_ID,
        instanceKey,
        Boolean(dto.enabled),
        scheduleCron,
        remoteSyncEnabled,
        nextWebdavUrl,
        nextRemoteDir,
        nextUsername,
        nextPasswordEnc,
        retentionDays,
        actorAccountId,
      ],
    );

    if (this.scheduler) {
      let syncErr: Error | null = null;
      try {
        const updatedDef = await this.scheduler.updateDefinition(BACKUP_TASK_CODE, {
          enabled: Boolean(dto.enabled),
          cronOrRepeat: scheduleCron,
        });
        if (!updatedDef) {
          syncErr = new Error(`任务定义不存在 (${BACKUP_TASK_CODE})`);
        }
      } catch (err) {
        syncErr = err as Error;
      }

      if (syncErr) {
        let configRolledBack = false;
        let schedulerRolledBack = !prevTask;
        try {
          if (prevSnapshot) {
            await pool.query(
              `UPDATE "admin_sys_backup_configs"
                  SET enabled = $2, schedule_cron = $3, remote_sync_enabled = $4,
                      webdav_url = $5, remote_dir = $6, username = $7, password_enc = $8,
                      retention_days = $9, updated_at = now()
                WHERE id = $1`,
              [
                CONFIG_ID,
                prevSnapshot.enabled,
                prevSnapshot.schedule_cron,
                prevSnapshot.remote_sync_enabled,
                prevSnapshot.webdav_url,
                prevSnapshot.remote_dir,
                prevSnapshot.username,
                prevSnapshot.password_enc,
                prevSnapshot.retention_days,
              ],
            );
          } else {
            await pool.query(`DELETE FROM "admin_sys_backup_configs" WHERE id = $1`, [CONFIG_ID]);
          }
          configRolledBack = true;
        } catch {
          configRolledBack = false;
        }

        if (prevTask) {
          try {
            const restored = await this.scheduler.updateDefinition(BACKUP_TASK_CODE, {
              enabled: prevTask.enabled,
              cronOrRepeat: prevTask.cronOrRepeat,
            });
            schedulerRolledBack = Boolean(restored);
          } catch {
            schedulerRolledBack = false;
          }
        }

        const rollbackNote =
          configRolledBack && schedulerRolledBack
            ? '双方状态已回滚一致'
            : `自动回滚未完全成功 (configRolledBack=${configRolledBack}, schedulerRolledBack=${schedulerRolledBack})，请人工核对配置与任务中心`;

        throw new BusinessException(
          'INTERNAL_SERVER_ERROR',
          `同步任务中心调度定义失败 (${rollbackNote}): ${sanitizeErrorMessage(syncErr)}`,
          500,
        );
      }
    }

    return this.getConfig();
  }

  /** Sync TaskCenter updates into backup config so both entrypoints never diverge. */
  async syncFromTaskCenter(enabled: boolean, cronOrRepeat: string): Promise<void> {
    const pool = this.getPool('app');
    const existing = await pool.query(`SELECT id FROM "admin_sys_backup_configs" WHERE id = $1`, [CONFIG_ID]);
    if (existing.rows.length === 0) {
      await pool.query(
        `INSERT INTO "admin_sys_backup_configs"
           (id, instance_key, enabled, schedule_cron, remote_sync_enabled, retention_days, created_at, updated_at)
         VALUES ($1, $2, $3, $4, false, 14, now(), now())`,
        [CONFIG_ID, this.resolveInstanceKey(null), Boolean(enabled), cronOrRepeat || DEFAULT_SCHEDULE_CRON],
      );
      return;
    }
    await pool.query(
      `UPDATE "admin_sys_backup_configs"
          SET enabled = $2,
              schedule_cron = $3,
              updated_at = now()
        WHERE id = $1`,
      [CONFIG_ID, Boolean(enabled), cronOrRepeat || DEFAULT_SCHEDULE_CRON],
    );
  }

  async testConnection(dto?: TestBackupConnectionDto): Promise<{ ok: boolean; latencyMs: number; message: string }> {
    const pool = this.getPool('app');
    const existingRes = await pool.query(
      `SELECT instance_key, webdav_url, remote_dir, username, password_enc FROM "admin_sys_backup_configs" WHERE id = $1`,
      [CONFIG_ID],
    );
    const row = existingRes.rows[0];

    const webdavUrl = dto?.webdavUrl?.trim() || row?.webdav_url;
    const remoteDir = dto?.remoteDir?.trim() || row?.remote_dir || '/aibase-backups';
    const username = dto?.username?.trim() || row?.username;
    const instanceKey = this.resolveInstanceKey(row?.instance_key);

    if (!webdavUrl || !username) {
      throw new BusinessException('BAD_REQUEST', '请提供完整的 WebDAV 地址与用户名', 400);
    }

    let target: ValidatedWebDavTarget;
    try {
      target = await validateWebDavTarget(webdavUrl, normalizeRemoteDir(remoteDir));
    } catch (err) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }

    const matchesSavedTarget = Boolean(
      row &&
        row.webdav_url === target.baseUrl &&
        (row.remote_dir || '/aibase-backups') === target.remoteDir &&
        row.username === username &&
        row.password_enc,
    );

    const submittedPassword = dto?.password?.trim();
    if (!submittedPassword && !matchesSavedTarget) {
      throw new BusinessException(
        'BAD_REQUEST',
        '测试新目标地址、目录或账号时必须提供密码，禁止复用已保存凭据',
        400,
      );
    }

    const password = submittedPassword || decryptBackupSecret(row.password_enc);
    if (!password) {
      throw new BusinessException('BAD_REQUEST', '请提供 WebDAV 密码', 400);
    }

    try {
      const client = new WebDavClient(target, username, password, { ca: loadOptionalTlsCa() });
      const { latencyMs } = await client.testConnection(`${target.remoteDir}/${instanceKey}`);
      return { ok: true, latencyMs, message: `WebDAV 连接成功 (${latencyMs}ms)` };
    } catch (err) {
      throw new BusinessException('BAD_GATEWAY', `WebDAV 连接失败: ${sanitizeErrorMessage(err)}`, 502);
    }
  }

  async listRecords(limit = 30): Promise<BackupRecordView[]> {
    const pool = this.getPool('app');
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    const res = await pool.query(
      `SELECT id, instance_key, job_id, trigger_source, file_name,
              local_path, local_status, local_verified_at, local_pruned_at, local_error,
              remote_path, target_origin, target_base_url, remote_dir,
              remote_status, remote_verified_at, remote_pruned_at, remote_error,
              database_name, pg_version, pg_dump_version, size_bytes, sha256, status,
              error_message, started_at, finished_at, verified_at, pruned_at
         FROM "admin_sys_backup_records"
        ORDER BY started_at DESC
        LIMIT $1`,
      [safeLimit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      instanceKey: r.instance_key,
      jobId: r.job_id || null,
      triggerSource: r.trigger_source,
      fileName: r.file_name,
      localPath: r.local_path || null,
      localStatus: r.local_status || 'pending',
      localVerifiedAt: r.local_verified_at ? new Date(r.local_verified_at).toISOString() : null,
      localPrunedAt: r.local_pruned_at ? new Date(r.local_pruned_at).toISOString() : null,
      localError: r.local_error || null,
      remotePath: r.remote_path || null,
      targetOrigin: r.target_origin || null,
      targetBaseUrl: r.target_base_url || '',
      remoteDir: r.remote_dir || '',
      remoteStatus: r.remote_status || 'disabled',
      remoteVerifiedAt: r.remote_verified_at ? new Date(r.remote_verified_at).toISOString() : null,
      remotePrunedAt: r.remote_pruned_at ? new Date(r.remote_pruned_at).toISOString() : null,
      remoteError: r.remote_error || null,
      databaseName: r.database_name,
      pgVersion: r.pg_version || null,
      pgDumpVersion: r.pg_dump_version || null,
      sizeBytes: r.size_bytes !== null && r.size_bytes !== undefined ? Number(r.size_bytes) : null,
      sha256: r.sha256 || null,
      status: r.status,
      errorMessage: r.error_message || null,
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : null,
      prunedAt: r.pruned_at ? new Date(r.pruned_at).toISOString() : null,
    }));
  }

  async runBackup(options: {
    jobId?: string;
    triggerSource?: 'manual' | 'scheduled';
    signal?: AbortSignal;
  } = {}): Promise<BackupRecordView> {
    const triggerSource = options.triggerSource ?? (options.jobId ? 'scheduled' : 'manual');
    const pool = this.getPool(triggerSource === 'scheduled' ? 'scheduler' : 'app');

    const cfgRes = await pool.query(
      `SELECT instance_key, enabled, schedule_cron, remote_sync_enabled,
              webdav_url, remote_dir, username, password_enc, retention_days
         FROM "admin_sys_backup_configs"
        WHERE id = $1`,
      [CONFIG_ID],
    );
    const cfg = cfgRes.rows[0];
    if (triggerSource === 'scheduled' && cfg && !cfg.enabled) {
      throw new Error('Scheduled instance backup is disabled in configuration');
    }

    const instanceKey = this.resolveInstanceKey(cfg?.instance_key);
    const retentionDays = Math.min(365, Math.max(1, Number(cfg?.retention_days ?? 14)));
    const dbTarget = this.resolveBoundDatabaseTarget();

    // Acquire non-blocking session advisory lock to prevent concurrent backups across instances
    const lockClient = await pool.connect();
    let lockAcquired = false;
    try {
      const lockRes = await lockClient.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [
        BACKUP_LOCK_KEY,
      ]);
      lockAcquired = Boolean(lockRes.rows[0]?.ok);
      if (!lockAcquired) {
        throw new Error('Another backup task is already running for this database');
      }

      const readiness = await this.checkLocalStorageReadiness(instanceKey, lockClient as unknown as pg.Pool);
      if (!readiness.ready) {
        throw new Error(`Local backup storage/tools not ready: ${readiness.reason}`);
      }

      const pgVerRes = await lockClient.query<{ version: string }>('SELECT version()');
      const pgVersion = pgVerRes.rows[0]?.version || null;

      const backupId = `bkp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `${instanceKey}_${stamp}_${backupId}.dump`;
      const instanceDir = this.ensureSafeInstanceLocalDir(instanceKey);
      const localPartPath = path.join(instanceDir, `${fileName}.part`);
      const localFinalPath = path.join(instanceDir, fileName);
      const localManifestPath = path.join(instanceDir, `${fileName}.manifest.json`);

      const remoteSyncEnabled = Boolean(cfg?.remote_sync_enabled && cfg?.webdav_url && cfg?.username && cfg?.password_enc);

      await pool.query(
        `INSERT INTO "admin_sys_backup_records"
           (id, instance_key, job_id, trigger_source, file_name, local_path, local_status,
            remote_status, database_name, pg_version, pg_dump_version, status, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'running', $7, $8, $9, $10, 'running', now())`,
        [
          backupId,
          instanceKey,
          options.jobId || null,
          triggerSource,
          fileName,
          localFinalPath,
          remoteSyncEnabled ? 'pending' : 'disabled',
          dbTarget.database,
          pgVersion,
          readiness.pgDump.version,
        ],
      );

      let sizeBytes = 0;
      let localSha256 = '';

      // 1. Dump once into persistent local directory (.part -> verify -> atomic rename)
      try {
        const dumpTimeoutMs = Math.max(60_000, Number(process.env.BACKUP_DUMP_TIMEOUT_MS || 15 * 60 * 1000));
        const dumpSignal = options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(dumpTimeoutMs)])
          : AbortSignal.timeout(dumpTimeoutMs);

        await execFileAsync(
          'pg_dump',
          [
            '-h',
            dbTarget.host,
            '-p',
            String(dbTarget.port),
            '-U',
            dbTarget.user,
            '-d',
            dbTarget.database,
            '-F',
            'c',
            '-Z',
            '6',
            '-f',
            localPartPath,
          ],
          {
            env: { ...process.env, PGPASSWORD: dbTarget.password },
            signal: dumpSignal,
            maxBuffer: 10 * 1024 * 1024,
          },
        );

        sizeBytes = statSync(localPartPath).size;
        if (sizeBytes <= 0) {
          throw new Error('pg_dump produced an empty archive');
        }

        // Verify custom archive header/TOC via pg_restore --list before publishing
        await execFileAsync('pg_restore', ['--list', localPartPath], {
          timeout: 60_000,
          maxBuffer: 10 * 1024 * 1024,
        });

        localSha256 = await computeFileSha256(localPartPath);
        renameSync(localPartPath, localFinalPath);

        const localVerifiedAt = new Date().toISOString();
        writeFileSync(
          localManifestPath,
          JSON.stringify(
            {
              backupId,
              instanceKey,
              databaseName: dbTarget.database,
              pgVersion,
              pgDumpVersion: readiness.pgDump.version,
              fileName,
              localPath: localFinalPath,
              sizeBytes,
              sha256: localSha256,
              jobId: options.jobId || null,
              triggerSource,
              verifiedAt: localVerifiedAt,
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );

        await pool.query(
          `UPDATE "admin_sys_backup_records"
              SET size_bytes = $2,
                  sha256 = $3,
                  local_status = 'verified',
                  local_verified_at = now(),
                  verified_at = now(),
                  status = $4,
                  finished_at = now()
            WHERE id = $1`,
          [backupId, sizeBytes, localSha256, remoteSyncEnabled ? 'running' : 'verified'],
        );

        // Apply local retention ONLY after local_status = 'verified'
        await this.applyLocalRetentionPolicy(pool, instanceKey, instanceDir, retentionDays);
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        rmSync(localPartPath, { force: true });
        await pool
          .query(
            `UPDATE "admin_sys_backup_records"
                SET local_status = 'failed',
                    local_error = $2,
                    remote_status = $3,
                    status = 'failed',
                    error_message = $2,
                    finished_at = now()
              WHERE id = $1`,
            [backupId, msg, remoteSyncEnabled ? 'skipped' : 'disabled'],
          )
          .catch(() => undefined);
        this.logger.error(`Local database backup ${backupId} failed: ${msg}`);
        throw new Error(msg);
      }

      // 2. Optional remote WebDAV sync using the SAME verified local archive
      if (remoteSyncEnabled) {
        let client: WebDavClient | null = null;
        let partPath = '';
        let partUploaded = false;
        try {
          const password = decryptBackupSecret(cfg.password_enc);
          const target = await validateWebDavTarget(cfg.webdav_url, cfg.remote_dir);
          const remoteInstanceDir = `${target.remoteDir}/${instanceKey}`;
          const remotePath = `${remoteInstanceDir}/${fileName}`;
          partPath = `${remotePath}.part`;
          const manifestPath = `${remotePath}.manifest.json`;

          await pool.query(
            `UPDATE "admin_sys_backup_records"
                SET remote_path = $2,
                    target_origin = $3,
                    target_base_url = $4,
                    remote_dir = $5
              WHERE id = $1`,
            [backupId, remotePath, target.origin, target.baseUrl, target.remoteDir],
          );

          client = new WebDavClient(target, cfg.username, password, { ca: loadOptionalTlsCa() });
          await client.ensureDir(remoteInstanceDir, options.signal);
          partUploaded = true;
          await client.putFileFromDisk(partPath, localFinalPath, sizeBytes, options.signal);
          await client.move(partPath, remotePath, options.signal);
          partUploaded = false;

          const readBack = await client.getAndHash(remotePath, options.signal);
          if (readBack.sha256 !== localSha256 || readBack.bytes !== sizeBytes) {
            throw new Error(
              `Remote read-back verification failed (expected sha256=${localSha256} bytes=${sizeBytes}, got sha256=${readBack.sha256} bytes=${readBack.bytes})`,
            );
          }

          const remoteVerifiedAt = new Date().toISOString();
          await client.putJson(
            manifestPath,
            {
              backupId,
              instanceKey,
              targetOrigin: target.origin,
              targetBaseUrl: target.baseUrl,
              remoteDir: target.remoteDir,
              databaseName: dbTarget.database,
              pgVersion,
              pgDumpVersion: readiness.pgDump.version,
              fileName,
              remotePath,
              sizeBytes,
              sha256: localSha256,
              jobId: options.jobId || null,
              triggerSource,
              verifiedAt: remoteVerifiedAt,
            },
            options.signal,
          );

          await pool.query(
            `UPDATE "admin_sys_backup_records"
                SET remote_status = 'verified',
                    remote_verified_at = now(),
                    status = 'verified',
                    finished_at = now()
              WHERE id = $1`,
            [backupId],
          );

          await this.applyRemoteRetentionPolicy(pool, client, instanceKey, target, retentionDays);
        } catch (err) {
          const msg = sanitizeErrorMessage(err);
          if (partUploaded && client && partPath) {
            await client.deleteFile(partPath).catch(() => undefined);
          }
          // Local archive remains verified! Mark overall status 'partial' and remote_status 'failed'
          await pool
            .query(
              `UPDATE "admin_sys_backup_records"
                  SET remote_status = 'failed',
                      remote_error = $2,
                      status = 'partial',
                      error_message = $2,
                      finished_at = now()
                WHERE id = $1`,
              [backupId, msg],
            )
            .catch(() => undefined);
          this.logger.warn(`Remote WebDAV sync for ${backupId} failed (local backup preserved): ${msg}`);
        }
      }

      const rows = await this.listRecords(5);
      return rows.find((r) => r.id === backupId) || rows[0];
    } finally {
      if (lockAcquired) {
        await lockClient.query('SELECT pg_advisory_unlock($1)', [BACKUP_LOCK_KEY]).catch(() => undefined);
      }
      lockClient.release();
    }
  }

  public async applyLocalRetentionPolicy(
    pool: pg.Pool,
    instanceKey: string,
    instanceDir: string,
    retentionDays: number,
  ): Promise<string[]> {
    const res = await pool.query<{ id: string; file_name: string; local_path: string; local_verified_at: Date }>(
      `SELECT id, file_name, local_path, local_verified_at
         FROM "admin_sys_backup_records"
        WHERE instance_key = $1
          AND local_status = 'verified'
          AND local_path IS NOT NULL
        ORDER BY local_verified_at DESC`,
      [instanceKey],
    );

    if (res.rows.length <= 1) return [];

    const realInstDir = realpathSync(instanceDir);
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const prunedIds: string[] = [];

    // Always keep index 0 (newest verified local restore point)
    for (let i = 1; i < res.rows.length; i++) {
      const row = res.rows[i];
      if (new Date(row.local_verified_at).getTime() >= cutoffMs) continue;
      const expectedPath = path.join(realInstDir, row.file_name);
      if (
        row.local_path !== expectedPath ||
        row.file_name.includes('..') ||
        row.file_name.includes('/') ||
        row.file_name.includes('\\')
      ) {
        this.logger.warn(`Skipping local retention delete for mismatched path ${row.id}: ${row.local_path}`);
        continue;
      }
      try {
        if (existsSync(expectedPath)) {
          const st = lstatSync(expectedPath);
          if (st.isSymbolicLink() || !st.isFile()) {
            this.logger.warn(`Refusing to delete symlink or non-regular file ${row.id}: ${expectedPath}`);
            continue;
          }
          unlinkSync(expectedPath);
        }
        const manifestFile = `${expectedPath}.manifest.json`;
        if (existsSync(manifestFile)) {
          const mst = lstatSync(manifestFile);
          if (mst.isSymbolicLink() || !mst.isFile()) {
            this.logger.warn(`Refusing to delete symlink or non-regular manifest ${row.id}: ${manifestFile}`);
            continue;
          }
          unlinkSync(manifestFile);
        }
        await pool.query(
          `UPDATE "admin_sys_backup_records"
              SET local_status = 'pruned',
                  local_pruned_at = now(),
                  pruned_at = now()
            WHERE id = $1`,
          [row.id],
        );
        prunedIds.push(row.id);
      } catch (err) {
        this.logger.warn(`Failed to prune expired local backup ${row.id}: ${sanitizeErrorMessage(err)}`);
      }
    }
    return prunedIds;
  }

  public async applyRemoteRetentionPolicy(
    pool: pg.Pool,
    client: WebDavClient,
    instanceKey: string,
    target: ValidatedWebDavTarget,
    retentionDays: number,
  ): Promise<string[]> {
    const res = await pool.query<{ id: string; file_name: string; remote_path: string; remote_verified_at: Date }>(
      `SELECT id, file_name, remote_path, remote_verified_at
         FROM "admin_sys_backup_records"
        WHERE instance_key = $1
          AND target_origin = $2
          AND target_base_url = $3
          AND remote_dir = $4
          AND remote_status = 'verified'
        ORDER BY remote_verified_at DESC`,
      [instanceKey, target.origin, target.baseUrl, target.remoteDir],
    );

    if (res.rows.length <= 1) return [];

    const expectedPrefix = `${target.remoteDir}/${instanceKey}/`;
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const prunedIds: string[] = [];

    // Always keep index 0 (the newest verified restore point for this target)
    for (let i = 1; i < res.rows.length; i++) {
      const row = res.rows[i];
      if (new Date(row.remote_verified_at).getTime() >= cutoffMs) continue;
      if (
        !row.remote_path.startsWith(expectedPrefix) ||
        row.remote_path.includes('..') ||
        !row.remote_path.endsWith(`/${row.file_name}`)
      ) {
        this.logger.warn(`Skipping remote retention delete for mismatched path ${row.id}: ${row.remote_path}`);
        continue;
      }
      try {
        await client.deleteFile(row.remote_path);
        await client.deleteFile(`${row.remote_path}.manifest.json`).catch(() => undefined);
        await pool.query(
          `UPDATE "admin_sys_backup_records"
              SET remote_status = 'pruned',
                  remote_pruned_at = now()
            WHERE id = $1`,
          [row.id],
        );
        prunedIds.push(row.id);
      } catch (err) {
        this.logger.warn(`Failed to prune expired remote backup ${row.id}: ${sanitizeErrorMessage(err)}`);
      }
    }
    return prunedIds;
  }

  getRestoreGuide() {
    const dbName = process.env.DB_NAME || 'aibase_db';
    const restoreTargetDb = `${dbName}_restore_verify`;
    return {
      policy: '为防止误覆盖生产库，后台不提供直接覆盖当前运行数据库的恢复按钮。所有恢复必须先在新建隔离数据库中完成验证。',
      steps: [
        '1. 优先从本地持久备份目录获取最新已校验的 .dump 归档及 .manifest.json 清单（如本地已损坏，可从已开启的 WebDAV 远端目录下载）。',
        '2. 校验文件 SHA-256 与清单/备份记录中的 sha256 一致（sha256sum <file.dump>）。',
        `3. 创建新的隔离数据库并确保受限角色存在：CREATE DATABASE "${restoreTargetDb}";`,
        `4. 使用 pg_restore 恢复至隔离数据库：pg_restore -h <host> -p <port> -U <admin_user> -d "${restoreTargetDb}" --clean --if-exists --no-owner <file.dump>`,
        '5. 验证关键表数据、RLS 策略、受限角色权限及应用健康检查。',
        '6. 确认无误后，经运维停机窗口切换数据库连接或由运维人工接管流量。',
      ],
      scopeBoundaries: [
        '本备份为 PostgreSQL 逻辑归档（pg_dump -F c），包含实例核心表、插件表、RLS 策略、函数与调度定义。',
        '不包含：.env 环境变量与加密主密钥（JWT_SECRET、AI_PROVIDER_MASTER_KEY、BACKUP_CRED_KEY）、外部对象存储/本地上传文件、PostgreSQL 集群全局角色口令（需按部署清单提前创建角色）。',
        '本地备份无法防止宿主机磁盘物理损坏，建议生产环境按需开启 WebDAV 远程副本。',
      ],
    };
  }
}
