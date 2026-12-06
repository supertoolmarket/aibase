import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import pg from 'pg';
import { createHash } from 'crypto';
import { BusinessException, type StorageProviderSPI, type StorageUploadContext, type StoredFileRecord, type StorageFileDownloadResult, type CredentialVerifyResult } from '@stm/admin-common';
import { generateId, TenantContextService } from '@stm/admin-core';
import { STORAGE_DATABASE_POOL, STORAGE_ADAPTER, isValidBucket, getMaxSizeBytes, HARD_CAP } from './storage.constants.js';
import type { StorageAdapter, StorageBinaryRef } from './storage.adapter.js';

export interface StorageObjectMeta {
  id: string;
  tenantId: string;
  bucket: string;
  objectKey: string;
  contentType: string;
  size: number;
  sha256: string;
  meta: Record<string, any>;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  creator: string | null;
  updater: string | null;
  creatorName?: string | null;
  creatorUsername?: string | null;
}

export interface PutInput {
  bucket: string;
  buffer: Buffer;
  contentType?: string | null;
  filename?: string;
  objectKey?: string;
  expiresAt?: string | Date | null;
  actor?: string | null;
  meta?: Record<string, any> | null;
}

export interface ListObjectsQuery {
  bucket?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface StorageStats {
  totalBytes: number;
  totalCount: number;
  buckets: Array<{
    bucket: string;
    count: number;
    bytes: number;
  }>;
}

function parseMeta(raw: any): Record<string, any> {
  if (typeof raw === 'string') {
    return JSON.parse(raw);
  }
  return raw || {};
}

function resolveFilename(meta: Record<string, any> | undefined | null, fallbackKey: string, defaultName: string): string {
  const orig = meta?.originalname;
  if (orig && typeof orig === 'string') return orig;
  const base = fallbackKey.split('/').pop();
  return base || defaultName;
}

function mapObjectRow(row: any): StorageObjectMeta {
  const meta = parseMeta(row.meta);
  return {
    id: row.id,
    tenantId: row.tenant_id,
    bucket: row.bucket,
    objectKey: row.object_key,
    contentType: row.content_type,
    size: Number(row.size),
    sha256: row.sha256,
    meta,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    creator: row.creator || null,
    updater: row.updater || null,
    creatorName: row.creator_name || null,
    creatorUsername: row.creator_username || null,
  };
}

@Injectable()
export class StorageService implements StorageProviderSPI {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(STORAGE_DATABASE_POOL) private readonly pool: pg.Pool,
    @Inject(STORAGE_ADAPTER) private readonly adapter: StorageAdapter,
    private readonly tenantContextService: TenantContextService,
  ) {
    if (!tenantContextService) {
      throw new Error('[StorageService] 缺少必需的 TenantContextService 依赖');
    }
  }

  get driver(): string {
    return this.adapter.driver;
  }

  private sanitizeName(name?: string): string {
    return (name ?? 'file').replace(/[^\w.\-]+/g, '_').slice(0, 120) || 'file';
  }

  private async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    txClient?: pg.PoolClient,
  ): Promise<T> {
    if (txClient) {
      return fn(txClient);
    }
    return await this.tenantContextService.withPluginSecurityContext(tenantId, fn);
  }

  // ==========================================================================
  // 管理端业务方法
  // ==========================================================================

  async put(tenantId: string, input: PutInput, dbClient?: pg.PoolClient | pg.Pool): Promise<StorageObjectMeta> {
    if (!tenantId) {
      throw new BusinessException('BAD_REQUEST', '缺少 tenantId 上下文', 400);
    }
    if (!isValidBucket(input.bucket)) {
      throw new BusinessException('BAD_REQUEST', `非法存储命名空间「${input.bucket}」`, 400);
    }
    const max = getMaxSizeBytes();
    if (input.buffer.length > max) {
      throw new BusinessException('PAYLOAD_TOO_LARGE', `文件大小超出上限（最大 ${(max / 1024 / 1024).toFixed(0)}MB）`, 413);
    }
    if (input.buffer.length > HARD_CAP) {
      throw new BusinessException('PAYLOAD_TOO_LARGE', '文件超出单文件硬上限 50MB', 413);
    }

    const sha256 = createHash('sha256').update(input.buffer).digest('hex');
    const id = generateId('obj');
    const sanitizedOriginal = this.sanitizeName(input.filename);
    const datePath = new Date().toISOString().slice(0, 7).replace('-', '');
    // 强制嵌入唯一对象主键 ID，保证物理存储键全局唯一，彻底消除覆盖已有文件的可能 (Finding 2)
    const objectKey = input.objectKey
      ? `${input.bucket}/${datePath}/${id}_${this.sanitizeName(input.objectKey)}`
      : `${input.bucket}/${datePath}/${id}_${sanitizedOriginal}`;
    const contentType = input.contentType || 'application/octet-stream';

    const metaObj = {
      ...(input.meta || {}),
      originalname: input.filename || sanitizedOriginal,
    };

    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

    // 先在数据库中校验/预留，再执行二进制保存；若失败则补偿删除本次唯一对象 (Finding 2 & 9)
    return this.withClient(tenantId, async (client) => {
      // 1. 先行校验目标 objectKey 在本租户下未被占用
      const existing = await client.query(
        `SELECT 1 FROM admin_storage_objects WHERE tenant_id = $1 AND object_key = $2`,
        [tenantId, objectKey],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        throw new BusinessException('CONFLICT', `存储对象键已存在: ${objectKey}`, 409);
      }

      let adapterData: Buffer | null = null;
      try {
        const saveRes = await this.adapter.save({
          id,
          tenantId,
          bucket: input.bucket,
          objectKey,
          contentType,
          buffer: input.buffer,
        });
        adapterData = saveRes.data;
      } catch (adapterErr) {
        throw adapterErr;
      }

      try {
        const sql = `
          INSERT INTO admin_storage_objects (
            id, tenant_id, bucket, object_key, content_type, size, sha256, meta, data, expires_at, created_at, updated_at, creator
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp(), clock_timestamp(), $11
          )
          RETURNING id, tenant_id, bucket, object_key, content_type, size, sha256, meta, expires_at, created_at, updated_at, creator;
        `;
        const params = [
          id,
          tenantId,
          input.bucket,
          objectKey,
          contentType,
          input.buffer.length,
          sha256,
          JSON.stringify(metaObj),
          adapterData,
          expiresAt,
          input.actor || null,
        ];

        const result = await client.query(sql, params);
        return mapObjectRow(result.rows[0]);
      } catch (dbErr) {
        // 数据库插入冲突或失败，补偿删除本次唯一生成的底层对象，保护已有文件零损坏
        await this.adapter.remove({
          id,
          tenantId,
          bucket: input.bucket,
          objectKey,
          contentType,
        }).catch(() => {});
        throw dbErr;
      }
    }, dbClient as pg.PoolClient);
  }

  async fetch(tenantId: string, id: string): Promise<StorageFileDownloadResult> {
    return this.withClient(tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, tenant_id, bucket, object_key, content_type, size, sha256, meta, data, expires_at
         FROM admin_storage_objects
         WHERE tenant_id = $1 AND id = $2;`,
        [tenantId, id],
      );
      const row = result.rows[0];
      if (!row) {
        throw new BusinessException('NOT_FOUND', '存储对象不存在', 404);
      }
      if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
        throw new BusinessException('NOT_FOUND', '对象已过期', 404);
      }

      const buffer = await this.adapter.load({
        id: row.id,
        tenantId: row.tenant_id,
        bucket: row.bucket,
        objectKey: row.object_key,
        contentType: row.content_type,
        data: row.data,
      });

      const meta = parseMeta(row.meta);
      const filename = resolveFilename(meta, row.object_key, 'download');

      return {
        buffer,
        contentType: row.content_type,
        filename,
        size: Number(row.size),
      };
    });
  }

  async presignedUrl(tenantId: string, id: string, op: 'get' | 'put' = 'get', expiresInSec = 3600): Promise<{ url: string | null }> {
    return this.withClient(tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, tenant_id, bucket, object_key, content_type
         FROM admin_storage_objects
         WHERE tenant_id = $1 AND id = $2;`,
        [tenantId, id],
      );
      const row = result.rows[0];
      if (!row) {
        throw new BusinessException('NOT_FOUND', '存储对象不存在', 404);
      }

      const url = await this.adapter.presign(
        {
          id: row.id,
          tenantId: row.tenant_id,
          bucket: row.bucket,
          objectKey: row.object_key,
          contentType: row.content_type,
        },
        op,
        expiresInSec,
      );

      return { url };
    });
  }

  async list(tenantId: string, query: ListObjectsQuery): Promise<{ items: StorageObjectMeta[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 20));
    const offset = (page - 1) * pageSize;

    const conditions: string[] = ['o.tenant_id = $1'];
    const params: any[] = [tenantId];

    if (query.bucket && isValidBucket(query.bucket)) {
      params.push(query.bucket);
      conditions.push(`o.bucket = $${params.length}`);
    }

    if (query.search?.trim()) {
      params.push(`%${query.search.trim()}%`);
      const pIdx = params.length;
      conditions.push(`(o.object_key ILIKE $${pIdx} OR o.meta->>'originalname' ILIKE $${pIdx})`);
    }

    const whereClause = conditions.join(' AND ');

    return this.withClient(tenantId, async (client) => {
      const countRes = await client.query(
        `SELECT count(*)::int as total FROM admin_storage_objects o WHERE ${whereClause};`,
        params,
      );
      const total = countRes.rows[0]?.total || 0;

      const itemsRes = await client.query(
        `SELECT o.id, o.tenant_id, o.bucket, o.object_key, o.content_type, o.size, o.sha256, o.meta, o.expires_at, o.created_at, o.updated_at, o.creator,
                COALESCE(m.nickname, m.name, m.username) AS creator_name, m.username AS creator_username
         FROM admin_storage_objects o
         LEFT JOIN admin_memberships m ON o.tenant_id = m.tenant_id AND o.creator = m.id
         WHERE ${whereClause}
         ORDER BY o.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2};`,
        [...params, pageSize, offset],
      );

      const items = itemsRes.rows.map(mapObjectRow);
      return { items, total, page, pageSize };
    });
  }

  async stats(tenantId: string): Promise<StorageStats> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT bucket, count(*)::int as count, coalesce(sum(size), 0)::bigint as bytes
         FROM admin_storage_objects
         WHERE tenant_id = $1
         GROUP BY bucket;`,
        [tenantId],
      );

      let totalBytes = 0;
      let totalCount = 0;
      const buckets = res.rows.map((r: any) => {
        const bBytes = Number(r.bytes);
        const bCount = Number(r.count);
        totalBytes += bBytes;
        totalCount += bCount;
        return {
          bucket: r.bucket,
          count: bCount,
          bytes: bBytes,
        };
      });

      return { totalBytes, totalCount, buckets };
    });
  }

  async remove(tenantId: string, id: string): Promise<void> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, tenant_id, bucket, object_key FROM admin_storage_objects WHERE tenant_id = $1 AND id = $2;`,
        [tenantId, id],
      );
      const row = res.rows[0];
      if (!row) return;

      await this.adapter.remove({
        id: row.id,
        tenantId: row.tenant_id,
        bucket: row.bucket,
        objectKey: row.object_key,
        contentType: null,
      });

      await client.query(
        `DELETE FROM admin_storage_objects WHERE tenant_id = $1 AND id = $2;`,
        [tenantId, id],
      );
    });
  }

  async cleanupExpired(tenantId: string): Promise<{ deletedCount: number }> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, tenant_id, bucket, object_key FROM admin_storage_objects
         WHERE tenant_id = $1 AND expires_at IS NOT NULL AND expires_at < clock_timestamp();`,
        [tenantId],
      );

      for (const row of res.rows) {
        try {
          await this.adapter.remove({
            id: row.id,
            tenantId: row.tenant_id,
            bucket: row.bucket,
            objectKey: row.object_key,
            contentType: null,
          });
        } catch (err) {
          this.logger.warn(`清理过期对象底层物理文件失败 id=${row.id}: ${err}`);
        }
      }

      const delRes = await client.query(
        `DELETE FROM admin_storage_objects WHERE tenant_id = $1 AND expires_at IS NOT NULL AND expires_at < clock_timestamp();`,
        [tenantId],
      );

      return { deletedCount: delRes.rowCount || 0 };
    });
  }

  // ==========================================================================
  // StorageProviderSPI 微内核标准契约实现
  // ==========================================================================

  async upload(
    file: { buffer: Buffer; originalname: string; mimetype: string },
    ctx: StorageUploadContext,
  ): Promise<StoredFileRecord> {
    const meta = await this.put(
      ctx.tenantId,
      {
        bucket: ctx.bucket || 'attachment',
        buffer: file.buffer,
        filename: file.originalname,
        contentType: file.mimetype,
        actor: ctx.userId || null,
        meta: ctx.meta,
      },
      ctx.tx,
    );

    return {
      id: meta.id,
      tenantId: meta.tenantId,
      bucket: meta.bucket,
      filename: resolveFilename(meta.meta, meta.objectKey, 'file'),
      contentType: meta.contentType,
      size: meta.size,
      creator: meta.creator || undefined,
      meta: meta.meta,
      createdAt: meta.createdAt,
    };
  }

  async download(id: string, ctx: { tenantId: string }): Promise<StorageFileDownloadResult> {
    return this.fetch(ctx.tenantId, id);
  }

  async getSignedUrl(id: string, ctx: { tenantId: string; expiresInSec?: number }): Promise<string> {
    const res = await this.presignedUrl(ctx.tenantId, id, 'get', ctx.expiresInSec || 3600);
    return res.url || `/api/storage/objects/${id}/download?tenantId=${ctx.tenantId}`;
  }

  async getMetadata(id: string, ctx: { tenantId: string }): Promise<StoredFileRecord | null> {
    return this.withClient(ctx.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, tenant_id, bucket, object_key, content_type, size, sha256, meta, expires_at, created_at, updated_at, creator
         FROM admin_storage_objects
         WHERE tenant_id = $1 AND id = $2;`,
        [ctx.tenantId, id],
      );
      const row = res.rows[0];
      if (!row) return null;
      const mapped = mapObjectRow(row);
      return {
        id: mapped.id,
        tenantId: mapped.tenantId,
        bucket: mapped.bucket,
        filename: resolveFilename(mapped.meta, mapped.objectKey, 'file'),
        contentType: mapped.contentType,
        size: mapped.size,
        creator: mapped.creator || undefined,
        meta: {
          ...mapped.meta,
          expiresAt: mapped.expiresAt ? mapped.expiresAt.toISOString() : null,
        },
        createdAt: mapped.createdAt,
      };
    });
  }

  async verifyCredential(
    id: string,
    ctx: { tenantId: string; userId?: string; purpose?: string; batchId?: string; requestId?: string; targetType?: string; targetId?: string },
  ): Promise<CredentialVerifyResult> {
    const record = await this.getMetadata(id, { tenantId: ctx.tenantId });
    if (!record) {
      return { valid: false, reason: '文件记录不存在或不属于当前租户' };
    }
    // 检查是否已过期
    if (record.meta?.expiresAt && new Date(record.meta.expiresAt).getTime() <= Date.now()) {
      return { valid: false, reason: '文件凭据已超期过期' };
    }
    // 检查创建人归属
    if (ctx.userId && record.creator && record.creator !== ctx.userId) {
      return { valid: false, reason: '文件上传者与当前操作人不匹配' };
    }
    // 检查用途匹配
    if (ctx.purpose && record.meta?.purpose && record.meta.purpose !== ctx.purpose) {
      return { valid: false, reason: `附件用途不匹配 (预期: ${ctx.purpose}, 实际: ${record.meta.purpose})` };
    }

    // 检查是否已被绑定至其他业务实体 (Finding 4)
    return this.withClient(ctx.tenantId, async (client) => {
      const boundRes = await client.query(
        `SELECT target_type, target_id FROM admin_storage_attachments WHERE tenant_id = $1 AND object_id = $2`,
        [ctx.tenantId, id],
      );
      if (boundRes.rowCount && boundRes.rowCount > 0) {
        const b = boundRes.rows[0];
        if (ctx.targetType && ctx.targetId && b.target_type === ctx.targetType && b.target_id === ctx.targetId) {
          // 相同实体幂等
        } else {
          return { valid: false, reason: `附件已被绑定至业务实体 (${b.target_type}:${b.target_id})，禁止重复绑定` };
        }
      }
      return { valid: true, record };
    });
  }

  async bindAttachments(
    ids: string[],
    target: { targetType: string; targetId: string; purpose?: string },
    ctx: { tenantId: string; tx?: any },
  ): Promise<void> {
    if (!ids || ids.length === 0) return;
    return this.withClient(ctx.tenantId, async (client) => {
      for (const objectId of ids) {
        // 1. 加锁复核文件存在性与有效期，防并发冲突与悬挂孤儿附件
        const objRes = await client.query(
          `SELECT id, tenant_id, expires_at FROM admin_storage_objects
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE;`,
          [ctx.tenantId, objectId],
        );
        if (objRes.rowCount === 0) {
          throw new BusinessException('NOT_FOUND', `附件对象不存在: ${objectId}`, 404);
        }
        const row = objRes.rows[0];
        if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
          throw new BusinessException('BAD_REQUEST', `附件对象已过期，无法绑定: ${objectId}`, 400);
        }

        // 2. 加锁复核是否已被绑定至其他实体 (Finding 4)
        const boundRes = await client.query(
          `SELECT target_type, target_id FROM admin_storage_attachments
           WHERE tenant_id = $1 AND object_id = $2 FOR UPDATE;`,
          [ctx.tenantId, objectId],
        );
        if (boundRes.rowCount && boundRes.rowCount > 0) {
          const b = boundRes.rows[0];
          if (b.target_type === target.targetType && b.target_id === target.targetId) {
            // 相同目标幂等放行
            continue;
          }
          throw new BusinessException('CONFLICT', `附件已被绑定至其他业务实体 (${b.target_type}:${b.target_id})，禁止跨实体重复绑定`, 409);
        }

        // 3. 幂等插入绑定（利用唯一索引去重）
        const attId = generateId('att');
        await client.query(
          `INSERT INTO admin_storage_attachments (
            id, tenant_id, object_id, target_type, target_id, purpose, created_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, clock_timestamp()
          )
          ON CONFLICT (tenant_id, object_id) DO NOTHING;`,
          [attId, ctx.tenantId, objectId, target.targetType, target.targetId, target.purpose || null],
        );

        // 4. 清理 expires_at 转换为永久存储
        await client.query(
          `UPDATE admin_storage_objects SET expires_at = NULL, updated_at = clock_timestamp() WHERE tenant_id = $1 AND id = $2 AND expires_at IS NOT NULL;`,
          [ctx.tenantId, objectId],
        );
      }
    }, ctx.tx);
  }
}
