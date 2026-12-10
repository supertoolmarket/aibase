import type { AiStorageRequestContext } from './storage';

/**
 * M33 AiOps 链路追踪与用户反馈注入令牌 (SPI)
 */
export const AI_OPS_TRACE_PROVIDER_TOKEN = Symbol('AI_OPS_TRACE_PROVIDER_TOKEN');
export const AI_FEEDBACK_PROVIDER_TOKEN = Symbol('AI_FEEDBACK_PROVIDER_TOKEN');

/**
 * 分布式链路 Span 类型
 */
export type AiTraceSpanKind =
  | 'chat_turn'
  | 'budget_check'
  | 'rag_retrieve'
  | 'llm_stream'
  | 'tool_execute'
  | 'context_compress';

/**
 * 单条链路 Span 节点记录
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
 * 完整对话链路 Trace 持久化记录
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
 * 链路查询过滤条件
 */
export interface AiOpsTraceQueryFilter {
  status?: 'ok' | 'error' | 'blocked';
  modelId?: string;
  limit?: number;
  offset?: number;
}

/**
 * 月度预算水位状态
 */
export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

/**
 * 预算评估与硬熔断结果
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
 * 用户评价类型
 */
export type AiFeedbackRating = 'up' | 'down';

/**
 * 负反馈原因标签
 */
export type AiFeedbackReasonTag =
  | 'inaccurate'
  | 'irrelevant'
  | 'slow'
  | 'formatting'
  | 'other';

/**
 * 提交消息评价 DTO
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
 * 消息评价持久化记录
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
 * AiOps 运维大盘聚合汇总视图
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
 * 链路追踪与指标聚合 SPI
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
 * 用户反馈持久化与聚合 SPI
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
