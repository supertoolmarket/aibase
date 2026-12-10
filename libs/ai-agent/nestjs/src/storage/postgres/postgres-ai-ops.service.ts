import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  type AiFeedbackProvider,
  type AiFeedbackRating,
  type AiMessageFeedbackRecord,
  type AiOpsDashboardSummary,
  type AiOpsTraceProvider,
  type AiOpsTraceQueryFilter,
  type AiStorageRequestContext,
  type AiTraceRecord,
  type SubmitAiMessageFeedbackDto,
} from '@supertoolmarket/ai-agent-core';
import { computePercentile } from '../../telemetry/metrics.interceptor';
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

function parseJsonField<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function mapTraceRow(row: any): AiTraceRecord {
  return {
    id: row.id,
    traceId: row.trace_id,
    tenantId: row.tenant_id,
    memberId: row.member_id ?? null,
    sessionId: row.session_id ?? null,
    taskId: row.task_id ?? null,
    modelId: row.model_id ?? null,
    status: (row.status || 'ok') as AiTraceRecord['status'],
    ttftMs: row.ttft_ms !== null && row.ttft_ms !== undefined ? Number(row.ttft_ms) : null,
    totalDurationMs: Number(row.total_duration_ms || 0),
    promptTokens: Number(row.prompt_tokens || 0),
    completionTokens: Number(row.completion_tokens || 0),
    estimatedCostCny: Number(row.estimated_cost_cny || 0),
    errorMessage: row.error_message ?? null,
    spans: parseJsonField<any[]>(row.spans_json, []),
    sampledReason: (row.sampled_reason || 'random') as AiTraceRecord['sampledReason'],
    createdAt: toIsoString(row.created_at),
  };
}

function mapFeedbackRow(row: any): AiMessageFeedbackRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    memberId: row.member_id,
    sessionId: row.session_id ?? null,
    messageId: row.message_id,
    traceId: row.trace_id ?? null,
    modelId: row.model_id ?? null,
    rating: (row.rating || 'up') as AiFeedbackRating,
    reasonTags: parseJsonField<string[]>(row.reason_tags_json, []),
    comment: row.comment ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

@Injectable()
export class PostgresAiOpsTraceAdapter implements AiOpsTraceProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.AI_SANDBOX_UNAVAILABLE,
        'AiTenantDatabaseExecutor 未就绪，无法访问 AiOps Trace 持久化表',
      );
    }
    return this.tenantContextService;
  }

  async saveTrace(
    ctx: AiStorageRequestContext,
    record: Omit<AiTraceRecord, 'id' | 'createdAt'>,
  ): Promise<AiTraceRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const id = `aitrc_${randomUUID()}`;
      const res = await safeClient.query(
        `INSERT INTO admin_ai_traces (
           id, trace_id, tenant_id, member_id, session_id, task_id, model_id,
           status, ttft_ms, total_duration_ms, prompt_tokens, completion_tokens,
           estimated_cost_cny, error_message, spans_json, sampled_reason, created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15::jsonb, $16, clock_timestamp()
         )
         ON CONFLICT (tenant_id, trace_id)
         DO UPDATE SET
           model_id = COALESCE(EXCLUDED.model_id, admin_ai_traces.model_id),
           status = EXCLUDED.status,
           ttft_ms = COALESCE(EXCLUDED.ttft_ms, admin_ai_traces.ttft_ms),
           total_duration_ms = GREATEST(admin_ai_traces.total_duration_ms, EXCLUDED.total_duration_ms),
           prompt_tokens = GREATEST(admin_ai_traces.prompt_tokens, EXCLUDED.prompt_tokens),
           completion_tokens = GREATEST(admin_ai_traces.completion_tokens, EXCLUDED.completion_tokens),
           estimated_cost_cny = GREATEST(admin_ai_traces.estimated_cost_cny, EXCLUDED.estimated_cost_cny),
           error_message = COALESCE(EXCLUDED.error_message, admin_ai_traces.error_message),
           spans_json = EXCLUDED.spans_json,
           sampled_reason = EXCLUDED.sampled_reason
         RETURNING *`,
        [
          id,
          record.traceId,
          ctx.tenantId,
          record.memberId ?? null,
          record.sessionId ?? null,
          record.taskId ?? null,
          record.modelId ?? null,
          record.status,
          record.ttftMs ?? null,
          Math.max(0, Math.round(record.totalDurationMs || 0)),
          Math.max(0, Math.round(record.promptTokens || 0)),
          Math.max(0, Math.round(record.completionTokens || 0)),
          Number(record.estimatedCostCny || 0),
          record.errorMessage ?? null,
          JSON.stringify(record.spans || []),
          record.sampledReason || 'random',
        ],
      );
      return mapTraceRow(res.rows[0]);
    });
  }

  async listTraces(
    ctx: AiStorageRequestContext,
    filter?: AiOpsTraceQueryFilter,
  ): Promise<AiTraceRecord[]> {
    const tcs = this.ensureTenantContext();
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 30));
    const offset = Math.max(0, filter?.offset ?? 0);
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_traces
         WHERE tenant_id = $1
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR model_id = $3)
         ORDER BY created_at DESC
         LIMIT $4 OFFSET $5`,
        [ctx.tenantId, filter?.status ?? null, filter?.modelId ?? null, limit, offset],
      );
      return (res.rows || []).map(mapTraceRow);
    });
  }

  async getTraceById(
    ctx: AiStorageRequestContext,
    traceId: string,
  ): Promise<AiTraceRecord | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_traces
         WHERE tenant_id = $1 AND (trace_id = $2 OR id = $2)
         LIMIT 1`,
        [ctx.tenantId, traceId],
      );
      return res.rows[0] ? mapTraceRow(res.rows[0]) : null;
    });
  }

  async getMetricsSummary(
    ctx: AiStorageRequestContext,
    days = 30,
  ): Promise<{
    latency: AiOpsDashboardSummary['latency'];
    modelBreakdown: AiOpsDashboardSummary['modelBreakdown'];
  }> {
    const tcs = this.ensureTenantContext();
    const cutoff = new Date(Date.now() - Math.max(1, days) * 86_400_000).toISOString();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT model_id, status, ttft_ms, total_duration_ms,
                prompt_tokens, completion_tokens, estimated_cost_cny
         FROM admin_ai_traces
         WHERE tenant_id = $1 AND created_at >= $2::timestamptz
         ORDER BY created_at DESC
         LIMIT 2000`,
        [ctx.tenantId, cutoff],
      );
      const rows = res.rows || [];
      if (rows.length === 0) {
        return {
          latency: {
            sampleCount: 0,
            avgTtftMs: 0,
            p50TtftMs: 0,
            p95TtftMs: 0,
            avgTotalDurationMs: 0,
            errorRate: 0,
          },
          modelBreakdown: [],
        };
      }

      const ttfts = rows
        .map((r: any) => (r.ttft_ms !== null && r.ttft_ms !== undefined ? Number(r.ttft_ms) : null))
        .filter((v: number | null): v is number => v !== null && Number.isFinite(v));
      const avgTtftMs =
        ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0;
      const avgTotalDurationMs = Math.round(
        rows.reduce((a: number, r: any) => a + Number(r.total_duration_ms || 0), 0) / rows.length,
      );
      const errCount = rows.filter((r: any) => r.status !== 'ok').length;

      const byModel = new Map<
        string,
        { requests: number; totalTokens: number; estimatedCostCny: number; ttfts: number[] }
      >();
      for (const r of rows) {
        const m = r.model_id || 'unknown';
        const info = byModel.get(m) || {
          requests: 0,
          totalTokens: 0,
          estimatedCostCny: 0,
          ttfts: [],
        };
        info.requests += 1;
        info.totalTokens += Number(r.prompt_tokens || 0) + Number(r.completion_tokens || 0);
        info.estimatedCostCny += Number(r.estimated_cost_cny || 0);
        if (r.ttft_ms !== null && r.ttft_ms !== undefined) info.ttfts.push(Number(r.ttft_ms));
        byModel.set(m, info);
      }

      return {
        latency: {
          sampleCount: rows.length,
          avgTtftMs,
          p50TtftMs: computePercentile(ttfts, 50),
          p95TtftMs: computePercentile(ttfts, 95),
          avgTotalDurationMs,
          errorRate: Number((errCount / rows.length).toFixed(4)),
        },
        modelBreakdown: Array.from(byModel.entries()).map(([modelId, info]) => ({
          modelId,
          requests: info.requests,
          totalTokens: info.totalTokens,
          estimatedCostCny: Number(info.estimatedCostCny.toFixed(4)),
          avgTtftMs:
            info.ttfts.length > 0
              ? Math.round(info.ttfts.reduce((a, b) => a + b, 0) / info.ttfts.length)
              : 0,
        })),
      };
    });
  }
}

@Injectable()
export class PostgresAiFeedbackAdapter implements AiFeedbackProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.AI_SANDBOX_UNAVAILABLE,
        'AiTenantDatabaseExecutor 未就绪，无法访问用户反馈持久化表',
      );
    }
    return this.tenantContextService;
  }

  async upsertFeedback(
    ctx: AiStorageRequestContext,
    dto: SubmitAiMessageFeedbackDto,
  ): Promise<AiMessageFeedbackRecord> {
    const tcs = this.ensureTenantContext();
    const memberId = ctx.memberId || ctx.accountId || 'anonymous';
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const id = `aifb_${randomUUID()}`;
      const res = await safeClient.query(
        `INSERT INTO admin_ai_message_feedback (
           id, tenant_id, member_id, session_id, message_id, trace_id, model_id,
           rating, reason_tags_json, comment, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9::jsonb, $10, clock_timestamp(), clock_timestamp()
         )
         ON CONFLICT (tenant_id, message_id, member_id)
         DO UPDATE SET
           rating = EXCLUDED.rating,
           reason_tags_json = EXCLUDED.reason_tags_json,
           comment = EXCLUDED.comment,
           updated_at = clock_timestamp()
         RETURNING *`,
        [
          id,
          ctx.tenantId,
          memberId,
          dto.sessionId ?? null,
          dto.messageId,
          dto.traceId ?? null,
          dto.modelId ?? null,
          dto.rating,
          JSON.stringify(dto.reasonTags || []),
          dto.comment ?? null,
        ],
      );
      return mapFeedbackRow(res.rows[0]);
    });
  }

  async listFeedback(
    ctx: AiStorageRequestContext,
    filter?: { rating?: AiFeedbackRating; limit?: number; offset?: number },
  ): Promise<AiMessageFeedbackRecord[]> {
    const tcs = this.ensureTenantContext();
    const limit = Math.max(1, Math.min(100, filter?.limit ?? 50));
    const offset = Math.max(0, filter?.offset ?? 0);
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_message_feedback
         WHERE tenant_id = $1
           AND ($2::text IS NULL OR rating = $2)
         ORDER BY updated_at DESC
         LIMIT $3 OFFSET $4`,
        [ctx.tenantId, filter?.rating ?? null, limit, offset],
      );
      return (res.rows || []).map(mapFeedbackRow);
    });
  }

  async getFeedbackSummary(
    ctx: AiStorageRequestContext,
    days = 30,
  ): Promise<AiOpsDashboardSummary['feedback']> {
    const tcs = this.ensureTenantContext();
    const cutoff = new Date(Date.now() - Math.max(1, days) * 86_400_000).toISOString();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT rating, reason_tags_json
         FROM admin_ai_message_feedback
         WHERE tenant_id = $1 AND created_at >= $2::timestamptz`,
        [ctx.tenantId, cutoff],
      );
      const rows = res.rows || [];
      if (rows.length === 0) {
        return {
          totalCount: 0,
          upCount: 0,
          downCount: 0,
          positiveRate: 0,
          topReasons: [],
        };
      }
      const upCount = rows.filter((r: any) => r.rating === 'up').length;
      const downCount = rows.filter((r: any) => r.rating === 'down').length;
      const reasonMap = new Map<string, number>();
      for (const r of rows) {
        const tags = parseJsonField<string[]>(r.reason_tags_json, []);
        for (const t of tags) {
          reasonMap.set(t, (reasonMap.get(t) || 0) + 1);
        }
      }
      const topReasons = Array.from(reasonMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([reason, count]) => ({ reason, count }));

      return {
        totalCount: rows.length,
        upCount,
        downCount,
        positiveRate: Number((upCount / rows.length).toFixed(4)),
        topReasons,
      };
    });
  }
}
