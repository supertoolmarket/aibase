/**
 * dict.service.ts — 系统数据字典核心业务服务
 * 封装多租户双层确定性回退算法、单默认项原子切换、精准失效依赖网格与受控存储过程调用
 */

import { Injectable, Inject, Optional, type OnModuleDestroy } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { TenantContextService, getCurrentSecurityContext } from '@stm/admin-core';
import type {
  DictType,
  DictItem,
  DictTemplateMeta,
  DictConsumerItem,
  DictConsumeResult,
} from './dict.entities.js';

interface CacheEntry {
  data: DictConsumeResult;
  expireAt: number;
  version: number;
}

// 跨实例缓存失效总线与全局版本管理
export const globalDictCacheBus = new EventEmitter();
let globalPlatformVersion = 1;

@Injectable()
export class DictService implements OnModuleDestroy {
  readonly #pool: pg.Pool;
  readonly #tenantContextService?: TenantContextService;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #keyGenerations = new Map<string, number>();
  readonly #instanceId = `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  #platformVersion = globalPlatformVersion;
  readonly #busListener: (evt: any) => void;
  #listenerClient: pg.PoolClient | null = null;
  #isDestroyed = false;
  #listenerInitPromise: Promise<void> | null = null;
  #reconnectTimer: NodeJS.Timeout | null = null;
  #globalClearGeneration = 0;
  #isListenerReady = false;

  constructor(
    @Inject('DATABASE_POOL') pool: pg.Pool,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
    this.#tenantContextService = tenantContextService;

    // 1. 进程内事件监听
    this.#busListener = (evt: any) => {
      if (evt?.senderId === this.#instanceId || evt?.sender === this) return;
      if (evt?.type === 'tenant') {
        this.#doInvalidateTenantCache(evt.tenantId, evt.typeCode);
      } else if (evt?.type === 'platform') {
        if (typeof evt.version === 'number') {
          this.#platformVersion = Math.max(this.#platformVersion, evt.version);
        }
        this.#doInvalidatePlatformCache(evt.typeCode);
      } else if (evt?.type === 'all') {
        this.#cache.clear();
        this.#bumpAllKeyGens();
        this.#globalClearGeneration++;
      }
    };
    globalDictCacheBus.on('invalidate', this.#busListener);

    // 2. 跨进程/跨节点 PostgreSQL LISTEN 订阅 (数据库级变更传播)
    this.#listenerInitPromise = this.#initPgListener();
  }

  async #initPgListener(): Promise<void> {
    if (this.#isDestroyed) return;
    try {
      const client = await this.#pool.connect();
      if (this.#isDestroyed) {
        client.release();
        return;
      }
      this.#listenerClient = client;

      // 注册连接异常与断开监听，防止 Unhandled error 导致进程崩溃，并启动受控重连补偿
      const handleDisconnect = () => {
        this.#isListenerReady = false;
        if (this.#listenerClient === client) {
          try {
            client.release(true);
          } catch (_) {}
          this.#listenerClient = null;
        }
        // 重连补偿：清空既有缓存与代数，补偿断线期间丢失的通知
        this.#cache.clear();
        this.#bumpAllKeyGens();
        this.#globalClearGeneration++;

        if (!this.#isDestroyed && !this.#reconnectTimer) {
          this.#reconnectTimer = setTimeout(() => {
            this.#reconnectTimer = null;
            void this.#initPgListener();
          }, 2000);
        }
      };

      client.on('error', () => {
        handleDisconnect();
      });

      client.on('end', () => {
        handleDisconnect();
      });

      await client.query('LISTEN admin2_dict_cache_invalidate');
      this.#listenerClient = client;

      // 重新完成 LISTEN 后，再次清空缓存并推进全局代数，阻断断线期间及重连在途的迟到回填
      this.#cache.clear();
      this.#bumpAllKeyGens();
      this.#globalClearGeneration++;
      this.#isListenerReady = true;

      client.on('notification', (msg) => {
        if (msg.channel === 'admin2_dict_cache_invalidate' && msg.payload) {
          try {
            const evt = JSON.parse(msg.payload);
            if (evt.senderId !== this.#instanceId) {
              if (evt.type === 'tenant') {
                this.#doInvalidateTenantCache(evt.tenantId, evt.typeCode);
              } else if (evt.type === 'platform') {
                if (typeof evt.version === 'number') {
                  this.#platformVersion = Math.max(this.#platformVersion, evt.version);
                }
                this.#doInvalidatePlatformCache(evt.typeCode);
              } else if (evt.type === 'all') {
                this.#cache.clear();
                this.#bumpAllKeyGens();
                this.#globalClearGeneration++;
              }
            }
          } catch (_) {}
        }
      });
    } catch (_) {
      // 初始连接建立失败，清空缓存并安排受控重试重连
      this.#isListenerReady = false;
      this.#cache.clear();
      this.#bumpAllKeyGens();
      this.#globalClearGeneration++;
      if (!this.#isDestroyed && !this.#reconnectTimer) {
        this.#reconnectTimer = setTimeout(() => {
          this.#reconnectTimer = null;
          void this.#initPgListener();
        }, 2000);
      }
    }
  }

  async destroy(): Promise<void> {
    this.#isDestroyed = true;
    this.#isListenerReady = false;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    globalDictCacheBus.off('invalidate', this.#busListener);
    if (this.#listenerClient) {
      try {
        await this.#listenerClient.query('UNLISTEN admin2_dict_cache_invalidate');
        this.#listenerClient.release();
      } catch (_) {}
      this.#listenerClient = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.destroy();
  }

  /**
   * 基础受控上下文执行器
   */
  async withTenantContext<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    options?: { isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ' },
  ): Promise<T> {
    if (this.#tenantContextService) {
      return this.#tenantContextService.withPluginSecurityContext(tenantId, fn, options);
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ==========================================================================
  // 1. 缓存管理与精准失效 (代数校验 + PG/总线广播)
  // ==========================================================================

  #getKeyGen(key: string): number {
    return this.#keyGenerations.get(key) || 0;
  }

  #ensureKeyGen(key: string): void {
    if (!this.#keyGenerations.has(key)) {
      this.#keyGenerations.set(key, 0);
    }
  }

  #bumpKeyGen(key: string): void {
    this.#keyGenerations.set(key, (this.#keyGenerations.get(key) || 0) + 1);
  }

  #bumpAllKeyGens(): void {
    for (const key of this.#keyGenerations.keys()) {
      this.#keyGenerations.set(key, (this.#keyGenerations.get(key) || 0) + 1);
    }
  }

  getPlatformCurrentVersion(): number {
    return this.#platformVersion;
  }

  getGlobalClearGeneration(): number {
    return this.#globalClearGeneration;
  }

  getListenerClient(): pg.PoolClient | null {
    return this.#listenerClient;
  }

  isListenerReady(): boolean {
    return this.#isListenerReady;
  }

  async reconnectListenerForTest(): Promise<void> {
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    await this.#initPgListener();
  }

  getCacheSize(): number {
    return this.#cache.size;
  }

  invalidateTenantCache(tenantId: string, typeCode: string): void {
    this.#doInvalidateTenantCache(tenantId, typeCode);
    const evt = {
      senderId: this.#instanceId,
      type: 'tenant',
      tenantId,
      typeCode,
    };
    globalDictCacheBus.emit('invalidate', { sender: this, ...evt });
    this.#broadcastPgNotify(evt);
  }

  #doInvalidateTenantCache(tenantId: string, typeCode: string): void {
    const key = `dict:v1:t:${tenantId}:${typeCode}`;
    this.#cache.delete(key);
    this.#bumpKeyGen(key);
  }

  invalidatePlatformCache(typeCode?: string): void {
    globalPlatformVersion += 1;
    this.#platformVersion = globalPlatformVersion;
    this.#doInvalidatePlatformCache(typeCode);
    const evt = {
      senderId: this.#instanceId,
      type: 'platform',
      version: this.#platformVersion,
      typeCode,
    };
    globalDictCacheBus.emit('invalidate', { sender: this, ...evt });
    this.#broadcastPgNotify(evt);
  }

  #doInvalidatePlatformCache(typeCode?: string): void {
    if (typeCode) {
      const pKey = `dict:v1:p:${typeCode}`;
      this.#cache.delete(pKey);
      this.#bumpKeyGen(pKey);
      for (const k of this.#cache.keys()) {
        if (k.endsWith(`:${typeCode}`)) {
          this.#cache.delete(k);
          this.#bumpKeyGen(k);
        }
      }
    } else {
      for (const k of this.#cache.keys()) {
        if (k.startsWith('dict:v1:p:')) {
          this.#cache.delete(k);
          this.#bumpKeyGen(k);
        }
      }
    }
  }

  clearAllCache(): void {
    this.#cache.clear();
    this.#bumpAllKeyGens();
    this.#globalClearGeneration++;
    const evt = {
      senderId: this.#instanceId,
      type: 'all',
    };
    globalDictCacheBus.emit('invalidate', { sender: this, ...evt });
    this.#broadcastPgNotify(evt);
  }

  #broadcastPgNotify(evt: any): void {
    this.#pool.query("SELECT pg_notify('admin2_dict_cache_invalidate', $1)", [JSON.stringify(evt)]).catch(() => {});
  }

  /** 测试专用：让所有缓存项在逻辑上立即过期以验证真实 TTL 回退 */
  expireAllCacheForTest(): void {
    for (const entry of this.#cache.values()) {
      entry.expireAt = Date.now() - 1000;
    }
  }

  // ==========================================================================
  // 2. 通用消费端点：确定性双层回退解析算法
  // ==========================================================================

  /**
   * 面向普通消费端的字典类型探活方法（支持双层回退与停用阻断）
   */
  async getActiveType(typeCode: string, tenantId?: string) {
    const effectiveTenantId = tenantId && tenantId !== '__PLATFORM__' ? tenantId : null;

    if (effectiveTenantId) {
      const privateCheck = await this.withTenantContext(effectiveTenantId, async (client) => {
        const res = await client.query(
          `SELECT id, code, name, is_enabled FROM admin_dict_types WHERE tenant_id = $1 AND code = $2`,
          [effectiveTenantId, typeCode],
        );
        return res.rows[0];
      });

      if (privateCheck) {
        return {
          exists: true,
          code: privateCheck.code,
          name: privateCheck.name,
          isEnabled: Boolean(privateCheck.is_enabled),
          isPrivate: true,
        };
      }
    }

    // 检查平台共享：通过受控只读存储函数跨越 RLS 屏障安全获取（精准区分未共享 vs 已停用）
    const pType = await this.withTenantContext(effectiveTenantId || '__PLATFORM__', async (client) => {
      const pRes = await client.query(
        `SELECT id, code, name, is_enabled FROM fn_admin_dict_probe_shared_template($1)`,
        [typeCode],
      );
      return pRes.rows[0];
    });

    if (!pType) {
      return { exists: false, isEnabled: false };
    }
    return {
      exists: true,
      code: pType.code,
      name: pType.name,
      isEnabled: Boolean(pType.is_enabled),
      isPrivate: false,
    };
  }

  async consume(typeCode: string, tenantId?: string): Promise<DictConsumeResult> {
    const effectiveTenantId = tenantId && tenantId !== '__PLATFORM__' ? tenantId : null;

    if (!effectiveTenantId) {
      // 平台上下文直接查询平台共享
      return this.#consumePlatform(typeCode);
    }

    const cacheKey = `dict:v1:t:${effectiveTenantId}:${typeCode}`;
    const cached = this.#cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expireAt > now) {
      return cached.data;
    }

    // 预登记键并捕获查询前失效代数与全局清理代数 (防止并发写事务提交或全量清退后旧读取回填过期脏数据)
    this.#ensureKeyGen(cacheKey);
    const genAtStart = this.#getKeyGen(cacheKey);
    const globalGenAtStart = this.#globalClearGeneration;

    // 权威决策：优先检索当前租户是否定义了该字典类型（不区分启用状态）
    const result = await this.withTenantContext(effectiveTenantId, async (client: pg.PoolClient) => {
      const typeRes = await client.query(
        `SELECT id, is_enabled FROM admin_dict_types WHERE tenant_id = $1 AND code = $2`,
        [effectiveTenantId, typeCode],
      );

      if (typeRes.rows.length > 0) {
        const privateType = typeRes.rows[0];
        // 若租户私有类型已主动停用，严格阻断回退至平台，直接返回空集合
        if (!privateType.is_enabled) {
          return {
            typeCode,
            isFallback: false,
            items: [],
          };
        }

        // 私有类型已启用：查询本租户已启用的字典项
        const itemsRes = await client.query(
          `SELECT id, label, i18n_label, value, color, icon, extra, is_default, sort_order
           FROM admin_dict_items
           WHERE tenant_id = $1 AND dict_type_id = $2 AND is_enabled = true
           ORDER BY sort_order ASC, created_at ASC`,
          [effectiveTenantId, privateType.id],
        );

        return {
          typeCode,
          isFallback: false,
          items: itemsRes.rows.map(this.#mapConsumerItem),
        };
      }

      // 租户私有类型完全不存在：回退至平台共享字典
      return null;
    });

    if (result) {
      // 核心代数与就绪拦截：仅当订阅连接就绪、查询期间该键未被本地/异机失效且全局未执行清退时，才允许回填缓存
      if (
        this.#isListenerReady &&
        this.#getKeyGen(cacheKey) === genAtStart &&
        this.#globalClearGeneration === globalGenAtStart
      ) {
        this.#cache.set(cacheKey, { data: result, expireAt: now + 5 * 60 * 1000, version: this.#platformVersion });
      }
      return result;
    }

    // 触发共享回退读取 (回退结果由 #consumePlatform 统一维护全局共享缓存，无需在租户层重复冗余缓存)
    return this.#consumePlatform(typeCode, effectiveTenantId);
  }

  async #consumePlatform(typeCode: string, callerTenantId = '__PLATFORM__'): Promise<DictConsumeResult> {
    const platformCacheKey = `dict:v1:p:${typeCode}`;
    const cached = this.#cache.get(platformCacheKey);
    const now = Date.now();
    if (cached && cached.expireAt > now && cached.version === this.#platformVersion) {
      return cached.data;
    }

    this.#ensureKeyGen(platformCacheKey);
    const versionAtStart = this.#platformVersion;
    const genAtStart = this.#getKeyGen(platformCacheKey);
    const globalGenAtStart = this.#globalClearGeneration;

    // 通过受控共享函数只读获取平台数据
    const items = await this.withTenantContext(callerTenantId, async (client: pg.PoolClient) => {
      const res = await client.query(
        `SELECT * FROM fn_admin_dict_get_shared_items($1)`,
        [typeCode],
      );
      return res.rows.map(this.#mapConsumerItem);
    });

    const result: DictConsumeResult = {
      typeCode,
      isFallback: true,
      items,
    };

    if (
      this.#isListenerReady &&
      this.#platformVersion === versionAtStart &&
      this.#getKeyGen(platformCacheKey) === genAtStart &&
      this.#globalClearGeneration === globalGenAtStart
    ) {
      this.#cache.set(platformCacheKey, {
        data: result,
        expireAt: now + 5 * 60 * 1000,
        version: this.#platformVersion,
      });
    }

    return result;
  }

  #mapConsumerItem(row: any): DictConsumerItem {
    return {
      id: row.id,
      label: row.label,
      i18n_label: row.i18n_label || null,
      value: row.value,
      color: row.color || null,
      icon: row.icon || null,
      extra: row.extra || null,
      is_default: Boolean(row.is_default),
      sort_order: row.sort_order ?? 0,
    };
  }

  // ==========================================================================
  // 3. 租户私有字典管理 (普通租户业务端点)
  // ==========================================================================

  async listTenantTypes(
    tenantId: string,
    keyword?: string,
    isEnabled?: boolean,
  ): Promise<{ items: DictType[]; total: number }> {
    return this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      let sql = `SELECT * FROM admin_dict_types WHERE tenant_id = $1`;
      const params: any[] = [tenantId];
      if (keyword) {
        params.push(`%${keyword}%`);
        sql += ` AND (code ILIKE $${params.length} OR name ILIKE $${params.length})`;
      }
      if (isEnabled !== undefined) {
        params.push(isEnabled);
        sql += ` AND is_enabled = $${params.length}`;
      }
      sql += ` ORDER BY sort_order ASC, created_at DESC`;

      const res = await client.query(sql, params);
      return {
        items: res.rows,
        total: res.rows.length,
      };
    });
  }

  async createTenantType(
    tenantId: string,
    accountId: string | undefined,
    dto: {
      code: string;
      name: string;
      i18n_name?: Record<string, string>;
      description?: string;
      sortOrder?: number;
    },
  ): Promise<DictType> {
    const result = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const id = `dict_type_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await client.query(
        `INSERT INTO admin_dict_types (
          id, tenant_id, code, name, i18n_name, description,
          is_builtin, is_shared, source_type_id, is_enabled, sort_order,
          created_at, updated_at, creator, updater
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          false, false, NULL, true, $7,
          now(), now(), $8, $8
        ) RETURNING *`,
        [
          id,
          tenantId,
          dto.code,
          dto.name,
          dto.i18n_name ? JSON.stringify(dto.i18n_name) : null,
          dto.description || null,
          dto.sortOrder ?? 0,
          accountId || null,
        ],
      );

      return res.rows[0];
    });

    this.invalidateTenantCache(tenantId, dto.code);
    return result;
  }

  async updateTenantType(
    tenantId: string,
    id: string,
    accountId: string | undefined,
    dto: {
      name?: string;
      i18n_name?: Record<string, string>;
      description?: string;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ): Promise<DictType> {
    const { updated, code } = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const existingRes = await client.query(
        `SELECT * FROM admin_dict_types WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId],
      );
      if (existingRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '字典类型不存在');
      }
      const existing = existingRes.rows[0];

      const res = await client.query(
        `UPDATE admin_dict_types
         SET 
           name = COALESCE($1, name),
           i18n_name = COALESCE($2, i18n_name),
           description = COALESCE($3, description),
           is_enabled = COALESCE($4, is_enabled),
           sort_order = COALESCE($5, sort_order),
           updater = $6,
           updated_at = now()
         WHERE id = $7 AND tenant_id = $8
         RETURNING *`,
        [
          dto.name ?? null,
          dto.i18n_name ? JSON.stringify(dto.i18n_name) : null,
          dto.description ?? null,
          dto.isEnabled ?? null,
          dto.sortOrder ?? null,
          accountId || null,
          id,
          tenantId,
        ],
      );

      return { updated: res.rows[0], code: existing.code };
    });

    this.invalidateTenantCache(tenantId, code);
    return updated;
  }

  async deleteTenantType(tenantId: string, id: string): Promise<boolean> {
    const code = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const existingRes = await client.query(
        `SELECT * FROM admin_dict_types WHERE id = $1 AND tenant_id = $2`,
        [id, tenantId],
      );
      if (existingRes.rows.length === 0) {
        return null;
      }
      const existing = existingRes.rows[0];

      if (existing.is_builtin) {
        throw new BusinessException('FORBIDDEN', '系统内置字典类型禁止删除');
      }

      await client.query(`DELETE FROM admin_dict_types WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
      return existing.code;
    });

    if (code) {
      this.invalidateTenantCache(tenantId, code);
      return true;
    }
    return false;
  }

  // ==========================================================================
  // 4. 共享模板发现与克隆派生
  // ==========================================================================

  async getSharedTemplates(tenantId: string): Promise<DictTemplateMeta[]> {
    return this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const res = await client.query(`SELECT * FROM fn_admin_dict_get_shared_templates()`);
      return res.rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        i18n_name: r.i18n_name || null,
        description: r.description || null,
        item_count: Number(r.item_count),
      }));
    });
  }

  async previewTemplate(tenantId: string, templateId: string): Promise<DictItem[]> {
    return this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const res = await client.query(`SELECT * FROM fn_admin_dict_preview_template($1)`, [templateId]);
      return res.rows;
    });
  }

  async cloneTemplate(
    tenantId: string,
    templateId: string,
    accountId: string | undefined,
    options?: { targetCode?: string; targetName?: string },
  ): Promise<{ clonedTypeId: string; itemCount: number }> {
    return this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      // 1. 校验目标平台模板，必须为共享且启用 (通过受控函数查询，绕过普通租户在 RLS 下对平台表的行级隔离)
      const tplRes = await client.query(
        `SELECT * FROM fn_admin_dict_get_shared_templates() WHERE id = $1`,
        [templateId],
      );
      if (tplRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '共享模板不存在或已停用', 404);
      }
      const tpl = tplRes.rows[0];

      const effectiveCode = options?.targetCode || tpl.code;
      const effectiveName = options?.targetName || tpl.name;

      // 2. 检查当前租户是否已存在同名编码
      const conflictRes = await client.query(
        `SELECT 1 FROM admin_dict_types WHERE tenant_id = $1 AND code = $2`,
        [tenantId, effectiveCode],
      );
      if (conflictRes.rows.length > 0) {
        throw new BusinessException('CONFLICT', `字典类型编码 ${effectiveCode} 在当前租户已存在`, 409);
      }

      // 3. 创建租户私有类型
      const newTypeId = `dict_type_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      await client.query(
        `INSERT INTO admin_dict_types (
          id, tenant_id, code, name, i18n_name, description,
          is_builtin, is_shared, source_type_id, is_enabled, sort_order,
          created_at, updated_at, creator, updater
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          false, false, $7, true, 0,
          now(), now(), $8, $8
        )`,
        [
          newTypeId,
          tenantId,
          effectiveCode,
          effectiveName,
          tpl.i18n_name ? JSON.stringify(tpl.i18n_name) : null,
          tpl.description,
          tpl.id,
          accountId || null,
        ],
      );

      // 4. 批量深拷贝条目 (通过受控函数 fn_admin_dict_preview_template 获取平台模板条目)
      const itemsRes = await client.query(
        `SELECT * FROM fn_admin_dict_preview_template($1)`,
        [templateId],
      );

      let itemCount = 0;
      for (const item of itemsRes.rows) {
        const newItemId = `dict_item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        await client.query(
          `INSERT INTO admin_dict_items (
            id, tenant_id, dict_type_id, label, i18n_label, value,
            color, icon, extra, is_default, is_enabled, sort_order,
            created_at, updated_at, creator, updater
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, true, $11,
            now(), now(), $12, $12
          )`,
          [
            newItemId,
            tenantId,
            newTypeId,
            item.label,
            item.i18n_label ? JSON.stringify(item.i18n_label) : null,
            item.value,
            item.color || null,
            item.icon || null,
            item.extra ? JSON.stringify(item.extra) : null,
            Boolean(item.is_default),
            Number(item.sort_order ?? 0),
            accountId || null,
          ],
        );
        itemCount += 1;
      }

      this.invalidateTenantCache(tenantId, effectiveCode);
      return { clonedTypeId: newTypeId, itemCount };
    });
  }

  // ==========================================================================
  // 5. 租户条目维护
  // ==========================================================================

  async listTenantItems(tenantId: string, dictTypeId: string, includeDisabled = false): Promise<DictItem[]> {
    return this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      let sql = `SELECT * FROM admin_dict_items WHERE dict_type_id = $1 AND tenant_id = $2`;
      const params: any[] = [dictTypeId, tenantId];
      if (!includeDisabled) {
        sql += ` AND is_enabled = true`;
      }
      sql += ` ORDER BY sort_order ASC, created_at ASC`;
      const res = await client.query(sql, params);
      return res.rows;
    });
  }

  async createTenantItem(
    tenantId: string,
    accountId: string | undefined,
    dto: {
      dictTypeId: string;
      label: string;
      i18n_label?: Record<string, string>;
      value: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ): Promise<DictItem> {
    const { item, typeCode } = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      // 验证父类型属主为本租户
      const typeRes = await client.query(
        `SELECT code FROM admin_dict_types WHERE id = $1 AND tenant_id = $2`,
        [dto.dictTypeId, tenantId],
      );
      if (typeRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '所属字典类型不存在');
      }
      const typeCode = typeRes.rows[0].code;

      // 若设为默认项，在同一事务中先将原有默认项清为 false
      if (dto.isDefault === true) {
        await client.query(
          `UPDATE admin_dict_items
           SET is_default = false
           WHERE dict_type_id = $1 AND tenant_id = $2 AND is_default = true`,
          [dto.dictTypeId, tenantId],
        );
      }

      const id = `dict_item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const isEnabled = dto.isEnabled !== undefined ? Boolean(dto.isEnabled) : true;
      const res = await client.query(
        `INSERT INTO admin_dict_items (
          id, tenant_id, dict_type_id, label, i18n_label, value,
          color, icon, extra, is_default, is_enabled, sort_order,
          created_at, updated_at, creator, updater
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12,
          now(), now(), $13, $13
        ) RETURNING *`,
        [
          id,
          tenantId,
          dto.dictTypeId,
          dto.label,
          dto.i18n_label ? JSON.stringify(dto.i18n_label) : null,
          dto.value,
          dto.color || null,
          dto.icon || null,
          dto.extra ? JSON.stringify(dto.extra) : null,
          Boolean(dto.isDefault),
          isEnabled,
          dto.sortOrder ?? 0,
          accountId || null,
        ],
      );

      return { item: res.rows[0], typeCode };
    });

    this.invalidateTenantCache(tenantId, typeCode);
    return item;
  }

  async updateTenantItem(
    tenantId: string,
    id: string,
    accountId: string | undefined,
    dto: {
      label?: string;
      i18n_label?: Record<string, string>;
      value?: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ): Promise<DictItem> {
    const { item, typeCode } = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const existingRes = await client.query(
        `SELECT i.*, t.code as type_code 
         FROM admin_dict_items i
         JOIN admin_dict_types t ON t.id = i.dict_type_id AND t.tenant_id = i.tenant_id
         WHERE i.id = $1 AND i.tenant_id = $2`,
        [id, tenantId],
      );
      if (existingRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '字典项不存在');
      }
      const existing = existingRes.rows[0];

      // 若设为默认项，在同一事务中先将原有默认项清为 false
      if (dto.isDefault === true) {
        await client.query(
          `UPDATE admin_dict_items
           SET is_default = false
           WHERE dict_type_id = $1 AND tenant_id = $2 AND is_default = true AND id != $3`,
          [existing.dict_type_id, tenantId, id],
        );
      }

      const res = await client.query(
        `UPDATE admin_dict_items
         SET
           label = COALESCE($1, label),
           i18n_label = COALESCE($2, i18n_label),
           value = COALESCE($3, value),
           color = COALESCE($4, color),
           icon = COALESCE($5, icon),
           extra = COALESCE($6, extra),
           is_default = COALESCE($7, is_default),
           is_enabled = COALESCE($8, is_enabled),
           sort_order = COALESCE($9, sort_order),
           updater = $10,
           updated_at = now()
         WHERE id = $11 AND tenant_id = $12
         RETURNING *`,
        [
          dto.label ?? null,
          dto.i18n_label ? JSON.stringify(dto.i18n_label) : null,
          dto.value ?? null,
          dto.color ?? null,
          dto.icon ?? null,
          dto.extra ? JSON.stringify(dto.extra) : null,
          dto.isDefault ?? null,
          dto.isEnabled ?? null,
          dto.sortOrder ?? null,
          accountId || null,
          id,
          tenantId,
        ],
      );

      return { item: res.rows[0], typeCode: existing.type_code };
    });

    this.invalidateTenantCache(tenantId, typeCode);
    return item;
  }

  async deleteTenantItem(tenantId: string, id: string): Promise<boolean> {
    const typeCode = await this.withTenantContext(tenantId, async (client: pg.PoolClient) => {
      const existingRes = await client.query(
        `SELECT i.*, t.code as type_code, t.is_builtin as type_builtin
         FROM admin_dict_items i
         JOIN admin_dict_types t ON t.id = i.dict_type_id AND t.tenant_id = i.tenant_id
         WHERE i.id = $1 AND i.tenant_id = $2`,
        [id, tenantId],
      );
      if (existingRes.rows.length === 0) {
        return null;
      }
      const existing = existingRes.rows[0];

      if (existing.type_builtin) {
        throw new BusinessException('FORBIDDEN', '内置字典类型项禁止删除');
      }

      await client.query(`DELETE FROM admin_dict_items WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
      return existing.type_code;
    });

    if (typeCode) {
      this.invalidateTenantCache(tenantId, typeCode);
      return true;
    }
    return false;
  }

  // ==========================================================================
  // 6. 平台超管专用受控方法 (走受控函数，杜绝通用事务跨租户冲突)
  // ==========================================================================

  async listPlatformTypes(keyword?: string, isEnabled?: boolean, callerTenantId?: string): Promise<{ items: DictType[]; total: number }> {
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    return this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(
        `SELECT * FROM fn_admin_dict_list_platform_types($1, $2)`,
        [keyword || null, isEnabled ?? null],
      );
      return {
        items: res.rows,
        total: res.rows.length,
      };
    });
  }

  async listPlatformItems(dictTypeId: string, includeDisabled = false, callerTenantId?: string): Promise<DictItem[]> {
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    return this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(
        `SELECT * FROM fn_admin_dict_list_platform_items($1, $2)`,
        [dictTypeId, includeDisabled],
      );
      return res.rows;
    });
  }

  async upsertPlatformType(
    dto: {
      id?: string;
      code: string;
      name?: string;
      i18n_name?: Record<string, string>;
      description?: string;
      isBuiltin?: boolean;
      isShared?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
    callerTenantId?: string,
  ): Promise<DictType> {
    const id = dto.id || `dict_type_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    let result: DictType;
    let affectedCode = dto.code;

    await this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(
        `SELECT * FROM fn_admin_dict_upsert_platform_type($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          dto.code,
          dto.name ?? null,
          dto.i18n_name ? JSON.stringify(dto.i18n_name) : null,
          dto.description ?? null,
          dto.isBuiltin ?? null,
          dto.isShared !== undefined ? dto.isShared : null,
          dto.isEnabled !== undefined ? dto.isEnabled : null,
          dto.sortOrder !== undefined ? dto.sortOrder : null,
        ],
      );
      result = res.rows[0];
      if (res.rows[0]?.code) {
        affectedCode = res.rows[0].code;
      }
    });

    this.invalidatePlatformCache(affectedCode);
    return result!;
  }

  async deletePlatformType(id: string, callerTenantId?: string): Promise<boolean> {
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    let deletedCode: string | null = null;

    await this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(`SELECT fn_admin_dict_delete_platform_type($1) as code`, [id]);
      deletedCode = res.rows[0]?.code;
    });

    if (deletedCode) {
      this.invalidatePlatformCache(deletedCode);
      return true;
    }
    return false;
  }

  async upsertPlatformItem(
    dto: {
      id?: string;
      dictTypeId: string;
      label?: string;
      i18n_label?: Record<string, string>;
      value?: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
    callerTenantId?: string,
  ): Promise<DictItem> {
    const id = dto.id || `dict_item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    let result: DictItem;

    await this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(
        `SELECT * FROM fn_admin_dict_upsert_platform_item($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          dto.dictTypeId,
          dto.label ?? null,
          dto.i18n_label ? JSON.stringify(dto.i18n_label) : null,
          dto.value ?? null,
          dto.color ?? null,
          dto.icon ?? null,
          dto.extra ? JSON.stringify(dto.extra) : null,
          dto.isDefault !== undefined ? dto.isDefault : null,
          dto.isEnabled !== undefined ? dto.isEnabled : null,
          dto.sortOrder !== undefined ? dto.sortOrder : null,
        ],
      );
      result = res.rows[0];
    });

    this.invalidatePlatformCache();
    return result!;
  }

  async deletePlatformItem(id: string, callerTenantId?: string): Promise<boolean> {
    const effectiveTenant = callerTenantId || getCurrentSecurityContext()?.tenantId || '__PLATFORM__';
    let parentCode: string | null = null;

    await this.withTenantContext(effectiveTenant, async (client: pg.PoolClient) => {
      const res = await client.query(`SELECT fn_admin_dict_delete_platform_item($1) as code`, [id]);
      parentCode = res.rows[0]?.code;
    });

    if (parentCode) {
      this.invalidatePlatformCache(parentCode);
      return true;
    }
    return false;
  }
}
