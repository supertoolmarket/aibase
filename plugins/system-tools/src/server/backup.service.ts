import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';
import {
  assertM13DbConfig,
  decryptBackupSecret,
  encryptBackupSecret,
  resolveRestrictedPoolConfig,
} from '@supertoolmarket/admin-core';
import type { SaveBackupConfigDto, TestBackupConnectionDto } from './dto/backup.dto.js';
import { validateWebDavTarget, WebDavClient } from './webdav-client.js';

const execFileAsync = promisify(execFile);

const CONFIG_ID = 'default';
const BACKUP_LOCK_KEY = 0x62_6b_70_31; // 'bkp1'

export interface BackupConfigView {
  configured: boolean;
  enabled: boolean;
  webdavUrl: string;
  remoteDir: string;
  username: string;
  hasPassword: boolean;
  retentionDays: number;
  instanceKey: string;
  pgToolsAvailable: { pgDump: boolean; pgRestore: boolean };
  updatedAt: string | null;
}

export interface BackupRecordView {
  id: string;
  instanceKey: string;
  jobId: string | null;
  triggerSource: string;
  fileName: string;
  remotePath: string;
  targetOrigin: string;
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

async function hasBinary(bin: string): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 3000 });
    return { available: true, version: stdout.trim().split('\n')[0] || null };
  } catch {
    return { available: false, version: null };
  }
}

@Injectable()
export class BackupService implements OnModuleDestroy {
  private readonly logger = new Logger(BackupService.name);
  private appPool: pg.Pool | null = null;
  private schedulerPool: pg.Pool | null = null;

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

  async onModuleDestroy(): Promise<void> {
    await Promise.all([
      this.appPool?.end().catch(() => undefined),
      this.schedulerPool?.end().catch(() => undefined),
    ]);
  }

  public resolveInstanceKey(): string {
    const explicit = process.env.BACKUP_INSTANCE_ID?.trim();
    const raw = explicit || `aibase-${process.env.DB_NAME || 'default'}`;
    const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return safe || 'aibase-default';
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
    const [res, pgDumpInfo, pgRestoreInfo] = await Promise.all([
      pool.query(
        `SELECT instance_key, enabled, webdav_url, remote_dir, username, password_enc, retention_days, updated_at
           FROM "admin_sys_backup_configs"
          WHERE id = $1`,
        [CONFIG_ID],
      ),
      hasBinary('pg_dump'),
      hasBinary('pg_restore'),
    ]);

    const row = res.rows[0];
    if (!row) {
      return {
        configured: false,
        enabled: false,
        webdavUrl: '',
        remoteDir: '/aibase-backups',
        username: '',
        hasPassword: false,
        retentionDays: 14,
        instanceKey: this.resolveInstanceKey(),
        pgToolsAvailable: { pgDump: pgDumpInfo.available, pgRestore: pgRestoreInfo.available },
        updatedAt: null,
      };
    }

    return {
      configured: true,
      enabled: Boolean(row.enabled),
      webdavUrl: row.webdav_url,
      remoteDir: row.remote_dir,
      username: row.username,
      hasPassword: Boolean(row.password_enc),
      retentionDays: Number(row.retention_days ?? 14),
      instanceKey: row.instance_key || this.resolveInstanceKey(),
      pgToolsAvailable: { pgDump: pgDumpInfo.available, pgRestore: pgRestoreInfo.available },
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async saveConfig(dto: SaveBackupConfigDto, actorAccountId: string): Promise<BackupConfigView> {
    let target;
    try {
      target = await validateWebDavTarget(dto.webdavUrl, dto.remoteDir);
    } catch (err) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }

    const pool = this.getPool('app');
    const existingRes = await pool.query<{ password_enc: string }>(
      `SELECT password_enc FROM "admin_sys_backup_configs" WHERE id = $1`,
      [CONFIG_ID],
    );
    const existingEnc = existingRes.rows[0]?.password_enc;

    const plainPass = dto.password?.trim();
    if (!plainPass && !existingEnc) {
      throw new BusinessException('BAD_REQUEST', '首次配置必须填写 WebDAV 密码', 400);
    }

    const passwordEnc = plainPass ? encryptBackupSecret(plainPass) : existingEnc!;
    const instanceKey = this.resolveInstanceKey();
    const retentionDays = Math.min(365, Math.max(1, Number(dto.retentionDays ?? 14)));
    const username = dto.username.trim();
    if (!username) {
      throw new BusinessException('BAD_REQUEST', 'WebDAV 用户名不能为空', 400);
    }

    await pool.query(
      `INSERT INTO "admin_sys_backup_configs"
         (id, instance_key, enabled, webdav_url, remote_dir, username, password_enc, retention_days, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), now())
       ON CONFLICT (id) DO UPDATE SET
         instance_key = EXCLUDED.instance_key,
         enabled = EXCLUDED.enabled,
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
        target.baseUrl,
        target.remoteDir,
        username,
        passwordEnc,
        retentionDays,
        actorAccountId,
      ],
    );

    return this.getConfig();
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
    const password = dto?.password?.trim() || (row?.password_enc ? decryptBackupSecret(row.password_enc) : '');
    const instanceKey = row?.instance_key || this.resolveInstanceKey();

    if (!webdavUrl || !username || !password) {
      throw new BusinessException('BAD_REQUEST', '请提供完整的 WebDAV 地址、用户名与密码', 400);
    }

    try {
      const target = await validateWebDavTarget(webdavUrl, remoteDir);
      const client = new WebDavClient(target, username, password);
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
      `SELECT id, instance_key, job_id, trigger_source, file_name, remote_path, target_origin,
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
      remotePath: r.remote_path,
      targetOrigin: r.target_origin,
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
      `SELECT instance_key, enabled, webdav_url, remote_dir, username, password_enc, retention_days
         FROM "admin_sys_backup_configs"
        WHERE id = $1`,
      [CONFIG_ID],
    );
    const cfg = cfgRes.rows[0];
    if (!cfg) {
      throw new Error('Instance backup is not configured yet');
    }
    if (triggerSource === 'scheduled' && !cfg.enabled) {
      throw new Error('Instance backup is currently disabled in backup configuration');
    }

    const password = decryptBackupSecret(cfg.password_enc);
    const target = await validateWebDavTarget(cfg.webdav_url, cfg.remote_dir);
    const instanceKey = cfg.instance_key || this.resolveInstanceKey();
    const retentionDays = Math.min(365, Math.max(1, Number(cfg.retention_days ?? 14)));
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

      const pgDumpInfo = await hasBinary('pg_dump');
      if (!pgDumpInfo.available) {
        throw new Error('pg_dump client binary is not available in PATH');
      }

      const pgVerRes = await lockClient.query<{ version: string }>('SELECT version()');
      const pgVersion = pgVerRes.rows[0]?.version || null;

      const backupId = `bkp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `${instanceKey}_${stamp}_${backupId}.dump`;
      const instanceDir = `${target.remoteDir}/${instanceKey}`;
      const remotePath = `${instanceDir}/${fileName}`;
      const partPath = `${remotePath}.part`;
      const manifestPath = `${remotePath}.manifest.json`;

      await pool.query(
        `INSERT INTO "admin_sys_backup_records"
           (id, instance_key, job_id, trigger_source, file_name, remote_path, target_origin, database_name, pg_version, pg_dump_version, status, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'running', now())`,
        [
          backupId,
          instanceKey,
          options.jobId || null,
          triggerSource,
          fileName,
          remotePath,
          target.origin,
          dbTarget.database,
          pgVersion,
          pgDumpInfo.version,
        ],
      );

      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'aibase-bkp-'), { mode: 0o700 } as any);
      const localDumpPath = path.join(tmpDir, fileName);
      const client = new WebDavClient(target, cfg.username, password);
      let partUploaded = false;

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
            localDumpPath,
          ],
          {
            env: { ...process.env, PGPASSWORD: dbTarget.password },
            signal: dumpSignal,
            maxBuffer: 10 * 1024 * 1024,
          },
        );

        const sizeBytes = statSync(localDumpPath).size;
        if (sizeBytes <= 0) {
          throw new Error('pg_dump produced an empty archive');
        }
        const localSha256 = await computeFileSha256(localDumpPath);

        await client.ensureDir(instanceDir, options.signal);
        partUploaded = true;
        await client.putFileFromDisk(partPath, localDumpPath, sizeBytes, options.signal);
        await client.move(partPath, remotePath, options.signal);
        partUploaded = false;

        const readBack = await client.getAndHash(remotePath, options.signal);
        if (readBack.sha256 !== localSha256 || readBack.bytes !== sizeBytes) {
          throw new Error(
            `Remote read-back verification failed (expected sha256=${localSha256} bytes=${sizeBytes}, got sha256=${readBack.sha256} bytes=${readBack.bytes})`,
          );
        }

        const verifiedAt = new Date().toISOString();
        await client.putJson(
          manifestPath,
          {
            backupId,
            instanceKey,
            databaseName: dbTarget.database,
            pgVersion,
            pgDumpVersion: pgDumpInfo.version,
            fileName,
            remotePath,
            sizeBytes,
            sha256: localSha256,
            jobId: options.jobId || null,
            triggerSource,
            verifiedAt,
          },
          options.signal,
        );

        await pool.query(
          `UPDATE "admin_sys_backup_records"
              SET size_bytes = $2,
                  sha256 = $3,
                  status = 'verified',
                  finished_at = now(),
                  verified_at = now()
            WHERE id = $1`,
          [backupId, sizeBytes, localSha256],
        );

        // Apply retention policy ONLY after a verified backup succeeds
        await this.applyRetentionPolicy(pool, client, instanceKey, retentionDays);

        const rows = await this.listRecords(1);
        return rows.find((r) => r.id === backupId) || rows[0];
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        if (partUploaded) {
          await client.deleteFile(partPath).catch(() => undefined);
        }
        await pool
          .query(
            `UPDATE "admin_sys_backup_records"
                SET status = 'failed',
                    error_message = $2,
                    finished_at = now()
              WHERE id = $1`,
            [backupId, msg],
          )
          .catch(() => undefined);
        this.logger.error(`Database backup ${backupId} failed: ${msg}`);
        throw new Error(msg);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    } finally {
      if (lockAcquired) {
        await lockClient.query('SELECT pg_advisory_unlock($1)', [BACKUP_LOCK_KEY]).catch(() => undefined);
      }
      lockClient.release();
    }
  }

  private async applyRetentionPolicy(
    pool: pg.Pool,
    client: WebDavClient,
    instanceKey: string,
    retentionDays: number,
  ): Promise<void> {
    const res = await pool.query<{ id: string; remote_path: string; verified_at: Date }>(
      `SELECT id, remote_path, verified_at
         FROM "admin_sys_backup_records"
        WHERE instance_key = $1 AND status = 'verified'
        ORDER BY verified_at DESC`,
      [instanceKey],
    );

    if (res.rows.length <= 1) return;

    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    // Always keep index 0 (the newest verified restore point)
    for (let i = 1; i < res.rows.length; i++) {
      const row = res.rows[i];
      if (new Date(row.verified_at).getTime() >= cutoffMs) continue;
      try {
        await client.deleteFile(row.remote_path);
        await client.deleteFile(`${row.remote_path}.manifest.json`).catch(() => undefined);
        await pool.query(
          `UPDATE "admin_sys_backup_records"
              SET status = 'pruned',
                  pruned_at = now()
            WHERE id = $1`,
          [row.id],
        );
      } catch (err) {
        this.logger.warn(`Failed to prune expired backup ${row.id}: ${sanitizeErrorMessage(err)}`);
      }
    }
  }

  getRestoreGuide() {
    const dbName = process.env.DB_NAME || 'aibase_db';
    const restoreTargetDb = `${dbName}_restore_verify`;
    return {
      policy: '为防止误覆盖生产库，后台不提供直接覆盖当前运行数据库的恢复按钮。所有恢复必须先在新建隔离数据库中完成验证。',
      steps: [
        '1. 从 WebDAV 实例目录下载目标 .dump 归档及 .manifest.json 清单文件。',
        '2. 校验本地文件 SHA-256 与清单/备份记录中的 sha256 一致（sha256sum <file.dump>）。',
        `3. 创建新的隔离数据库并确保受限角色存在：CREATE DATABASE "${restoreTargetDb}";`,
        `4. 使用 pg_restore 恢复至隔离数据库：pg_restore -h <host> -p <port> -U <admin_user> -d "${restoreTargetDb}" --clean --if-exists --no-owner <file.dump>`,
        '5. 验证关键表数据、RLS 策略、受限角色权限及应用只读/健康检查。',
        '6. 确认无误后，经运维停机窗口切换数据库连接或由运维人工接管流量。',
      ],
      scopeBoundaries: [
        '本备份为 PostgreSQL 逻辑归档（pg_dump -F c），包含实例核心表、插件表、RLS 策略、函数与调度定义。',
        '不包含：.env 环境变量与加密主密钥（JWT_SECRET、AI_PROVIDER_MASTER_KEY、BACKUP_CRED_KEY）、外部对象存储/本地上传文件、PostgreSQL 集群全局角色口令（需按部署清单提前创建角色）。',
      ],
    };
  }
}
