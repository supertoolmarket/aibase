import type { AiStorageRequestContext } from './storage';

/**
 * M33 AiOps distributed tracing and user feedback injection tokens (SPI)
 */
export const AI_OPS_TRACE_PROVIDER_TOKEN = Symbol('AI_OPS_TRACE_PROVIDER_TOKEN');
export const AI_FEEDBACK_PROVIDER_TOKEN = Symbol('AI_FEEDBACK_PROVIDER_TOKEN');

/**
 * Distributed trace span type
 */
export type AiTraceSpanKind =
  | 'chat_turn'
  | 'budget_check'
  | 'rag_retrieve'
  | 'llm_stream'
  | 'tool_execute'
  | 'context_compress';

/**
 * Single trace span record
 */
export interface AiTraceSpan {
  spanId: string;
  parentSpanId?: string | null;
  name: string;
  kind: AiTraceSpanKind;
  startOffsetMs: number;
  durationMs: number;
  status: 'ok' | 'error' | 'blocked';
  attributes?: Record<string, string | number | boolean | null>;
  errorMessage?: string;
}

/**
 * Full conversation trace persistence record
 */
export interface AiTraceRecord {
  id: string;
  traceId: string;
  tenantId: string;
  memberId?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
  modelId?: string | null;
  status: 'ok' | 'error' | 'blocked';
  ttftMs?: number | null;
  totalDurationMs: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostCny: number;
  errorMessage?: string | null;
  spans: AiTraceSpan[];
  sampledReason: 'random' | 'error' | 'slow' | 'forced';
  createdAt: string;
}

/**
 * Trace query filter criteria
 */
export interface AiOpsTraceQueryFilter {
  status?: 'ok' | 'error' | 'blocked';
  modelId?: string;
  limit?: number;
  offset?: number;
}

/**
 * Monthly budget utilization status
 */
export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

/**
 * Budget evaluation and hard circuit-breaker result
 */
export interface BudgetCheckResult {
  allowed: boolean;
  status: BudgetStatus;
  monthlyBudgetCny: number | null;
  monthlySpentCny: number;
  usageRatio: number;
  warnRatio: number;
  hardCapEnabled: boolean;
  message?: string;
}

/**
 * User feedback rating type
 */
export type AiFeedbackRating = 'up' | 'down';

/**
 * Negative feedback reason tags
 */
export type AiFeedbackReasonTag =
  | 'inaccurate'
  | 'irrelevant'
  | 'slow'
  | 'formatting'
  | 'other';

/**
 * Submit message feedback DTO
 */
export interface SubmitAiMessageFeedbackDto {
  sessionId?: string;
  messageId: string;
  traceId?: string;
  modelId?: string;
  rating: AiFeedbackRating;
  reasonTags?: AiFeedbackReasonTag[];
  comment?: string;
}

/**
 * Persisted message feedback record
 */
export interface AiMessageFeedbackRecord {
  id: string;
  tenantId: string;
  memberId: string;
  sessionId?: string | null;
  messageId: string;
  traceId?: string | null;
  modelId?: string | null;
  rating: AiFeedbackRating;
  reasonTags: string[];
  comment?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * AiOps dashboard aggregated summary view
 */
export interface AiOpsDashboardSummary {
  budget: BudgetCheckResult;
  latency: {
    sampleCount: number;
    avgTtftMs: number;
    p50TtftMs: number;
    p95TtftMs: number;
    avgTotalDurationMs: number;
    errorRate: number;
  };
  feedback: {
    totalCount: number;
    upCount: number;
    downCount: number;
    positiveRate: number;
    topReasons: Array<{ reason: string; count: number }>;
  };
  modelBreakdown: Array<{
    modelId: string;
    requests: number;
    totalTokens: number;
    estimatedCostCny: number;
    avgTtftMs: number;
  }>;
}

/**
 * Distributed tracing and metrics aggregation SPI
 */
export interface AiOpsTraceProvider {
  saveTrace(ctx: AiStorageRequestContext, record: Omit<AiTraceRecord, 'id' | 'createdAt'>): Promise<AiTraceRecord>;
  listTraces(ctx: AiStorageRequestContext, filter?: AiOpsTraceQueryFilter): Promise<AiTraceRecord[]>;
  getTraceById(ctx: AiStorageRequestContext, traceId: string): Promise<AiTraceRecord | null>;
  getMetricsSummary(
    ctx: AiStorageRequestContext,
    days?: number,
  ): Promise<{
    latency: AiOpsDashboardSummary['latency'];
    modelBreakdown: AiOpsDashboardSummary['modelBreakdown'];
  }>;
}

/**
 * User feedback persistence and aggregation SPI
 */
export interface AiFeedbackProvider {
  upsertFeedback(
    ctx: AiStorageRequestContext,
    dto: SubmitAiMessageFeedbackDto,
  ): Promise<AiMessageFeedbackRecord>;
  listFeedback(
    ctx: AiStorageRequestContext,
    filter?: { rating?: AiFeedbackRating; limit?: number; offset?: number },
  ): Promise<AiMessageFeedbackRecord[]>;
  getFeedbackSummary(
    ctx: AiStorageRequestContext,
    days?: number,
  ): Promise<AiOpsDashboardSummary['feedback']>;
}
