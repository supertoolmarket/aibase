import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  BusinessException,
  DEFAULT_MEMORY_GOVERNANCE_POLICY,
  ErrorCode,
  type AiMemoryGovernancePolicy,
  type AiMemoryGovernanceProvider,
  type AiStorageRequestContext,
  type AiUserMemoryItem,
  type MemoryClusterProposal,
  type UpsertAiMemoryGovernancePolicyInput,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import { AI_AGENT_SCHEDULER_DATABASE_POOL } from './postgres-ai-audit.service';

function mapPolicyRow(row: any, tenantId: string): AiMemoryGovernancePolicy {
  if (!row) {
    return {
      tenantId,
      ...DEFAULT_MEMORY_GOVERNANCE_POLICY,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    tenantId: row.tenant_id,
    enabled: Boolean(row.enabled),
    halfLifeDays: Number(row.half_life_days ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.halfLifeDays),
    archiveScoreThreshold: Number(
      row.archive_score_threshold ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.archiveScoreThreshold,
    ),
    coldArchiveDays: Number(
      row.cold_archive_days ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.coldArchiveDays,
    ),
    clusterMinInactiveDays: Number(
      row.cluster_min_inactive_days ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.clusterMinInactiveDays,
    ),
    similarityThreshold: Number(
      row.similarity_threshold ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.similarityThreshold,
    ),
    minConfidenceFloor: Number(
      row.min_confidence_floor ?? DEFAULT_MEMORY_GOVERNANCE_POLICY.minConfidenceFloor,
    ),
    enableLlmConsolidation: Boolean(row.enable_llm_consolidation),
    updatedBy: row.updated_by ?? null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

@Injectable()
export class PostgresAiMemoryGovernanceAdapter implements AiMemoryGovernanceProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
  ) {}

  private async runTenantQuery<T>(
    ctx: AiStorageRequestContext,
    fn: (client: { query: (sql: string, params?: any[]) => Promise<any> }) => Promise<T>,
  ): Promise<T> {
    if (ctx.memberId === 'system-memory-governance-job' && this.schedulerPool) {
      return fn(this.schedulerPool);
    }
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI memory governance',
      );
    }
    return runWithTenantExecutor(this.tenantContextService, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), (safeClient) =>
      fn(safeClient as any),
    );
  }

  async getPolicy(ctx: AiStorageRequestContext): Promise<AiMemoryGovernancePolicy> {
    return this.runTenantQuery(ctx, async (client) => {
      const res = await client.query(
        `SELECT fn_admin_ai_memory_gov_get_policy($1::text) AS policy`,
        [ctx.tenantId],
      );
      return mapPolicyRow(res.rows?.[0]?.policy ?? null, ctx.tenantId);
    });
  }

  async upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertAiMemoryGovernancePolicyInput,
  ): Promise<AiMemoryGovernancePolicy> {
    return this.runTenantQuery(ctx, async (client) => {
      const existing = await client.query(
        `SELECT * FROM admin_ai_memory_governance_policies WHERE tenant_id = $1 LIMIT 1`,
        [ctx.tenantId],
      );
      const cur = mapPolicyRow(existing.rows?.[0], ctx.tenantId);

      const enabled = dto.enabled !== undefined ? Boolean(dto.enabled) : cur.enabled;
      const halfLifeDays = Math.max(
        7,
        Math.min(365, Math.round(dto.halfLifeDays ?? cur.halfLifeDays)),
      );
      const archiveScoreThreshold = Math.max(
        0.05,
        Math.min(0.9, Number(dto.archiveScoreThreshold ?? cur.archiveScoreThreshold)),
      );
      const coldArchiveDays = Math.max(
        14,
        Math.min(3650, Math.round(dto.coldArchiveDays ?? cur.coldArchiveDays)),
      );
      const clusterMinInactiveDays = Math.max(
        0,
        Math.min(365, Math.round(dto.clusterMinInactiveDays ?? cur.clusterMinInactiveDays)),
      );
      const similarityThreshold = Math.max(
        0.6,
        Math.min(0.99, Number(dto.similarityThreshold ?? cur.similarityThreshold)),
      );
      const minConfidenceFloor = Math.max(
        0,
        Math.min(1, Number(dto.minConfidenceFloor ?? cur.minConfidenceFloor)),
      );
      const enableLlmConsolidation =
        dto.enableLlmConsolidation !== undefined
          ? Boolean(dto.enableLlmConsolidation)
          : cur.enableLlmConsolidation;

      const res = await client.query(
        `INSERT INTO admin_ai_memory_governance_policies (
           tenant_id, enabled, half_life_days, archive_score_threshold, cold_archive_days,
           cluster_min_inactive_days, similarity_threshold, min_confidence_floor,
           enable_llm_consolidation, updated_by, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp())
         ON CONFLICT (tenant_id)
         DO UPDATE SET
           enabled = EXCLUDED.enabled,
           half_life_days = EXCLUDED.half_life_days,
           archive_score_threshold = EXCLUDED.archive_score_threshold,
           cold_archive_days = EXCLUDED.cold_archive_days,
           cluster_min_inactive_days = EXCLUDED.cluster_min_inactive_days,
           similarity_threshold = EXCLUDED.similarity_threshold,
           min_confidence_floor = EXCLUDED.min_confidence_floor,
           enable_llm_consolidation = EXCLUDED.enable_llm_consolidation,
           updated_by = EXCLUDED.updated_by,
           updated_at = clock_timestamp()
         RETURNING *`,
        [
          ctx.tenantId,
          enabled,
          halfLifeDays,
          archiveScoreThreshold,
          coldArchiveDays,
          clusterMinInactiveDays,
          similarityThreshold,
          minConfidenceFloor,
          enableLlmConsolidation,
          ctx.memberId,
        ],
      );
      return mapPolicyRow(res.rows[0], ctx.tenantId);
    });
  }

  async listGovernanceCandidates(
    ctx: AiStorageRequestContext,
    opts?: { memberId?: string },
  ): Promise<AiUserMemoryItem[]> {
    return this.runTenantQuery(ctx, async (client) => {
      const res = await client.query(
        `SELECT fn_admin_ai_memory_gov_list_candidates($1::text, $2::text) AS items`,
        [ctx.tenantId, opts?.memberId || null],
      );
      const items = res.rows?.[0]?.items;
      return Array.isArray(items) ? items : [];
    });
  }

  async applyArchiveBatch(
    ctx: AiStorageRequestContext,
    items: Array<{ id: string; decayScore: number }>,
  ): Promise<number> {
    if (!items.length) return 0;
    return this.runTenantQuery(ctx, async (client) => {
      const ids = items.map((i) => i.id);
      const scores = items.map((i) => i.decayScore);
      const res = await client.query(
        `SELECT fn_admin_ai_memory_gov_archive_batch($1::text, $2::text[], $3::real[]) AS affected`,
        [ctx.tenantId, ids, scores],
      );
      return Number(res.rows?.[0]?.affected ?? 0);
    });
  }

  async applyClusterConsolidation(
    ctx: AiStorageRequestContext,
    proposal: MemoryClusterProposal,
  ): Promise<AiUserMemoryItem | null> {
    const newId = `aimem_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    return this.runTenantQuery(ctx, async (client) => {
      const res = await client.query(
        `SELECT fn_admin_ai_memory_gov_consolidate(
           $1::text, $2::text, $3::text, $4::text, $5::text,
           $6::real, $7::int, $8::text[], $9::text
         ) AS saved`,
        [
          ctx.tenantId,
          proposal.memberId,
          proposal.category,
          proposal.mergedFactKey,
          proposal.mergedContent,
          proposal.confidence,
          proposal.hitCount,
          proposal.sourceIds,
          newId,
        ],
      );
      return res.rows?.[0]?.saved ?? null;
    });
  }

  async restoreMemory(ctx: AiStorageRequestContext, memoryId: string): Promise<AiUserMemoryItem | null> {
    return this.runTenantQuery(ctx, async (client) => {
      const res = await client.query(
        `UPDATE admin_ai_user_memories
         SET status = 'active', archived_at = NULL, decay_score = 1.0,
             last_used_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND member_id = $2 AND id = $3
         RETURNING id, tenant_id AS "tenantId", member_id AS "memberId", category,
                   fact_key AS "factKey", content, confidence, source,
                   source_session_id AS "sourceSessionId", hit_count AS "hitCount",
                   is_pinned AS "isPinned", status, archived_at AS "archivedAt",
                   merged_into_id AS "mergedIntoId", merged_from_ids AS "mergedFromIds",
                   decay_score AS "decayScore", last_used_at AS "lastUsedAt",
                   created_at AS "createdAt", updated_at AS "updatedAt"`,
        [ctx.tenantId, ctx.memberId, memoryId],
      );
      return res.rows?.[0] ?? null;
    });
  }
}
