import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BusinessException,
  DEFAULT_MAX_INJECT_MEMORIES,
  ErrorCode,
  type AiMemoryCategory,
  type AiMemoryProvider,
  type AiMemorySettings,
  type AiMemorySource,
  type AiMemoryStatus,
  type AiStorageRequestContext,
  type AiUserMemoryItem,
  type ListAiUserMemoriesQuery,
  type UpdateAiMemorySettingsInput,
  type UpdateAiUserMemoryInput,
  type UpsertAiUserMemoryInput,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toOptionalIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapMemoryRow(row: any): AiUserMemoryItem {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    memberId: row.member_id,
    category: row.category as AiMemoryCategory,
    factKey: row.fact_key,
    content: row.content,
    confidence: Number(row.confidence ?? 0.85),
    source: row.source as AiMemorySource,
    sourceSessionId: row.source_session_id ?? null,
    hitCount: Number(row.hit_count ?? 0),
    isPinned: Boolean(row.is_pinned),
    status: (row.status || 'active') as AiMemoryStatus,
    archivedAt: toOptionalIsoString(row.archived_at),
    mergedIntoId: row.merged_into_id ?? null,
    mergedFromIds: Array.isArray(row.merged_from_ids) ? row.merged_from_ids : [],
    decayScore: row.decay_score !== undefined ? Number(row.decay_score) : 1,
    lastUsedAt: toOptionalIsoString(row.last_used_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapSettingsRow(row: any, tenantId: string, memberId: string): AiMemorySettings {
  if (!row) {
    return {
      tenantId,
      memberId,
      memoryEnabled: true,
      autoExtractEnabled: true,
      maxInjectItems: DEFAULT_MAX_INJECT_MEMORIES,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    tenantId: row.tenant_id,
    memberId: row.member_id,
    memoryEnabled: Boolean(row.memory_enabled),
    autoExtractEnabled: Boolean(row.auto_extract_enabled),
    maxInjectItems: Number(row.max_inject_items ?? DEFAULT_MAX_INJECT_MEMORIES),
    updatedAt: toIsoString(row.updated_at),
  };
}

@Injectable()
export class PostgresAiMemoryAdapter implements AiMemoryProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI user memory storage',
      );
    }
    return this.tenantContextService;
  }

  async getSettings(ctx: AiStorageRequestContext): Promise<AiMemorySettings> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT tenant_id, member_id, memory_enabled, auto_extract_enabled, max_inject_items, updated_at
         FROM admin_ai_user_memory_settings
         WHERE tenant_id = $1 AND member_id = $2
         LIMIT 1`,
        [ctx.tenantId, ctx.memberId],
      );
      return mapSettingsRow(res.rows?.[0], ctx.tenantId, ctx.memberId);
    });
  }

  async updateSettings(
    ctx: AiStorageRequestContext,
    patch: UpdateAiMemorySettingsInput,
  ): Promise<AiMemorySettings> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const existing = await safeClient.query(
        `SELECT tenant_id, member_id, memory_enabled, auto_extract_enabled, max_inject_items, updated_at
         FROM admin_ai_user_memory_settings
         WHERE tenant_id = $1 AND member_id = $2
         LIMIT 1`,
        [ctx.tenantId, ctx.memberId],
      );
      const cur = mapSettingsRow(existing.rows?.[0], ctx.tenantId, ctx.memberId);
      const memoryEnabled =
        patch.memoryEnabled !== undefined ? Boolean(patch.memoryEnabled) : cur.memoryEnabled;
      const autoExtractEnabled =
        patch.autoExtractEnabled !== undefined
          ? Boolean(patch.autoExtractEnabled)
          : cur.autoExtractEnabled;
      const parsedMax = patch.maxInjectItems !== undefined ? Number(patch.maxInjectItems) : NaN;
      const maxInjectItems = Number.isFinite(parsedMax)
        ? Math.max(1, Math.min(50, Math.floor(parsedMax)))
        : cur.maxInjectItems;

      const res = await safeClient.query(
        `INSERT INTO admin_ai_user_memory_settings (
           tenant_id, member_id, memory_enabled, auto_extract_enabled, max_inject_items, updated_at
         ) VALUES ($1, $2, $3, $4, $5, clock_timestamp())
         ON CONFLICT (tenant_id, member_id)
         DO UPDATE SET
           memory_enabled = EXCLUDED.memory_enabled,
           auto_extract_enabled = EXCLUDED.auto_extract_enabled,
           max_inject_items = EXCLUDED.max_inject_items,
           updated_at = clock_timestamp()
         RETURNING tenant_id, member_id, memory_enabled, auto_extract_enabled, max_inject_items, updated_at`,
        [ctx.tenantId, ctx.memberId, memoryEnabled, autoExtractEnabled, maxInjectItems],
      );
      return mapSettingsRow(res.rows[0], ctx.tenantId, ctx.memberId);
    });
  }

  async listMemories(
    ctx: AiStorageRequestContext,
    query?: ListAiUserMemoriesQuery,
  ): Promise<AiUserMemoryItem[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const conditions: string[] = ['tenant_id = $1', 'member_id = $2'];
      const params: any[] = [ctx.tenantId, ctx.memberId];

      const targetStatus = query?.status ?? 'active';
      if (targetStatus !== 'all') {
        params.push(targetStatus);
        conditions.push(`status = $${params.length}`);
      }
      if (query?.category) {
        params.push(query.category);
        conditions.push(`category = $${params.length}`);
      }
      if (query?.keyword && query.keyword.trim()) {
        params.push(`%${query.keyword.trim()}%`);
        conditions.push(`(content ILIKE $${params.length} OR fact_key ILIKE $${params.length})`);
      }

      let limitClause = '';
      if (query?.limit && query.limit > 0) {
        params.push(Math.floor(query.limit));
        limitClause = ` LIMIT $${params.length}`;
      }

      const res = await safeClient.query(
        `SELECT id, tenant_id, member_id, category, fact_key, content, confidence, source,
                source_session_id, hit_count, is_pinned, status, archived_at, merged_into_id,
                merged_from_ids, decay_score, last_used_at, created_at, updated_at
         FROM admin_ai_user_memories
         WHERE ${conditions.join(' AND ')}
         ORDER BY is_pinned DESC, confidence DESC, updated_at DESC${limitClause}`,
        params,
      );
      return (res.rows || []).map(mapMemoryRow);
    });
  }

  async getMemoryById(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiUserMemoryItem | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT id, tenant_id, member_id, category, fact_key, content, confidence, source,
                source_session_id, hit_count, is_pinned, last_used_at, created_at, updated_at
         FROM admin_ai_user_memories
         WHERE tenant_id = $1 AND member_id = $2 AND id = $3
         LIMIT 1`,
        [ctx.tenantId, ctx.memberId, id],
      );
      return res.rows?.[0] ? mapMemoryRow(res.rows[0]) : null;
    });
  }

  async upsertMemory(
    ctx: AiStorageRequestContext,
    input: UpsertAiUserMemoryInput,
  ): Promise<AiUserMemoryItem> {
    const tcs = this.ensureTenantContext();
    const id = `aimem_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `INSERT INTO admin_ai_user_memories (
           id, tenant_id, member_id, category, fact_key, content, confidence, source,
           source_session_id, hit_count, is_pinned, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, 0, $10, clock_timestamp(), clock_timestamp()
         )
         ON CONFLICT (tenant_id, member_id, fact_key)
         DO UPDATE SET
           category = EXCLUDED.category,
           content = EXCLUDED.content,
           confidence = EXCLUDED.confidence,
           source = EXCLUDED.source,
           status = 'active',
           archived_at = NULL,
           merged_into_id = NULL,
           decay_score = 1.0,
           source_session_id = COALESCE(EXCLUDED.source_session_id, admin_ai_user_memories.source_session_id),
           is_pinned = CASE WHEN EXCLUDED.source = 'manual' THEN EXCLUDED.is_pinned ELSE admin_ai_user_memories.is_pinned END,
           updated_at = clock_timestamp()
         RETURNING id, tenant_id, member_id, category, fact_key, content, confidence, source,
                   source_session_id, hit_count, is_pinned, status, archived_at, merged_into_id,
                   merged_from_ids, decay_score, last_used_at, created_at, updated_at`,
        [
          id,
          ctx.tenantId,
          ctx.memberId,
          input.category,
          input.factKey,
          input.content,
          input.confidence ?? 0.85,
          input.source ?? 'auto',
          input.sourceSessionId ?? null,
          Boolean(input.isPinned),
        ],
      );
      return mapMemoryRow(res.rows[0]);
    });
  }

  async updateMemory(
    ctx: AiStorageRequestContext,
    id: string,
    patch: UpdateAiUserMemoryInput,
  ): Promise<AiUserMemoryItem | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const sets: string[] = ['updated_at = clock_timestamp()'];
      const params: any[] = [ctx.tenantId, ctx.memberId, id];

      if (patch.category !== undefined) {
        params.push(patch.category);
        sets.push(`category = $${params.length}`);
      }
      if (patch.content !== undefined) {
        params.push(patch.content);
        sets.push(`content = $${params.length}`);
      }
      if (patch.isPinned !== undefined) {
        params.push(Boolean(patch.isPinned));
        sets.push(`is_pinned = $${params.length}`);
      }

      const res = await safeClient.query(
        `UPDATE admin_ai_user_memories
         SET ${sets.join(', ')}
         WHERE tenant_id = $1 AND member_id = $2 AND id = $3
         RETURNING id, tenant_id, member_id, category, fact_key, content, confidence, source,
                   source_session_id, hit_count, is_pinned, last_used_at, created_at, updated_at`,
        params,
      );
      return res.rows?.[0] ? mapMemoryRow(res.rows[0]) : null;
    });
  }

  async deleteMemory(ctx: AiStorageRequestContext, id: string): Promise<boolean> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `DELETE FROM admin_ai_user_memories
         WHERE tenant_id = $1 AND member_id = $2 AND id = $3`,
        [ctx.tenantId, ctx.memberId, id],
      );
      return Number(res.rowCount ?? 0) > 0;
    });
  }

  async clearMemories(ctx: AiStorageRequestContext): Promise<number> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `DELETE FROM admin_ai_user_memories
         WHERE tenant_id = $1 AND member_id = $2`,
        [ctx.tenantId, ctx.memberId],
      );
      return Number(res.rowCount ?? 0);
    });
  }

  async touchMemories(ctx: AiStorageRequestContext, ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    const tcs = this.ensureTenantContext();
    await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      await safeClient.query(
        `UPDATE admin_ai_user_memories
         SET hit_count = hit_count + 1, last_used_at = clock_timestamp()
         WHERE tenant_id = $1 AND member_id = $2 AND id = ANY($3::text[])`,
        [ctx.tenantId, ctx.memberId, ids],
      );
    });
  }

  async restoreMemory(ctx: AiStorageRequestContext, id: string): Promise<AiUserMemoryItem | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `UPDATE admin_ai_user_memories
         SET status = 'active', archived_at = NULL, decay_score = 1.0,
             last_used_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND member_id = $2 AND id = $3
         RETURNING id, tenant_id, member_id, category, fact_key, content, confidence, source,
                   source_session_id, hit_count, is_pinned, status, archived_at, merged_into_id,
                   merged_from_ids, decay_score, last_used_at, created_at, updated_at`,
        [ctx.tenantId, ctx.memberId, id],
      );
      return res.rows?.[0] ? mapMemoryRow(res.rows[0]) : null;
    });
  }
}
