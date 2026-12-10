import type { AiStorageRequestContext } from './storage';
import type { StorageTransactionContext } from './task-storage';

/** AI 审计事件类型枚举 */
export type AiAuditEventType =
  | 'chat_turn_completed'
  | 'tool_call_executed'
  | 'tool_call_failed'
  | 'hitl_requested'
  | 'hitl_approved'
  | 'hitl_rejected'
  | 'human_only_blocked'
  | 'task_failed_blocked'
  | 'task_cancelled'
  | 'intervention_resolved'
  | 'intervention_dismissed'
  | 'retention_rule_updated'
  | 'pii_masked'
  | 'prompt_injection_blocked'
  | 'policy_rule_blocked'
  | 'ssrf_blocked'
  | 'provider_config_saved'
  | 'provider_config_deleted'
  | 'skill_activated'
  | 'tool_plugin_installed'
  | 'tool_plugin_toggled'
  | 'tool_plugin_uninstalled'
  | 'budget_warning_triggered'
  | 'budget_cap_blocked';

/** AI 审计结果状态 */
export type AiAuditOutcome = 'SUCCESS' | 'FAILED' | 'BLOCKED' | 'CANCELLED' | 'PENDING';

/** 写入 AI 审计日志入参 */
export interface AiAuditAppendInput {
  id?: string;
  tenantId: string;
  traceId: string;
  sessionId?: string;
  taskRunId?: string;
  actorMemberId?: string;
  actorAccountId?: string;
  eventType: AiAuditEventType;
  toolName?: string;
  executionMode?: string;
  idempotencyKey?: string;
  actionTicketNonce?: string;
  inputSnapshot?: any;
  outputSnapshot?: any;
  outcome: AiAuditOutcome;
  errorCode?: number | string;
  errorMessage?: string;
  durationMs?: number;
  clientIp?: string;
  userAgent?: string;
  createdAt?: string;
}

/** 持久化 AI 审计日志记录 */
export interface AiAuditRecord {
  id: string;
  tenantId: string;
  epochId: string;
  seqInEpoch: number;
  traceId: string;
  sessionId?: string | null;
  taskRunId?: string | null;
  actorMemberId?: string | null;
  actorMemberName?: string | null;
  actorAccountId?: string | null;
  actorAccountName?: string | null;
  eventType: AiAuditEventType | string;
  toolName?: string | null;
  executionMode?: string | null;
  idempotencyKey?: string | null;
  actionTicketNonce?: string | null;
  inputSnapshot?: any;
  outputSnapshot?: any;
  outcome: AiAuditOutcome | string;
  errorCode?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  clientIp?: string | null;
  userAgent?: string | null;
  prevHash: string;
  entryHash: string;
  createdAt: string;
}

/** 分页查询过滤条件 */
export interface AiAuditQueryFilter {
  eventType?: string;
  outcome?: string;
  toolName?: string;
  taskRunId?: string;
  actorMemberId?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

/** 哈希链 Epoch 校验结果 */
export interface AiAuditVerifyResult {
  epochId: string;
  verifiedCount: number;
  intact: boolean;
  brokenAtSeq?: number;
  brokenLogId?: string;
  expectedHash?: string;
  actualHash?: string;
}

/** 合规保留策略配置 */
export interface AiAuditRetentionRule {
  tenantId: string;
  retentionDays: number;
  archiveBeforeDrop: boolean;
  updatedBy?: string | null;
  updatedAt?: string;
}

/** AI 审计持久化提供者 SPI */
export interface AiAuditProvider {
  appendAuditLog(
    ctx: AiStorageRequestContext,
    input: AiAuditAppendInput,
    tx?: StorageTransactionContext,
  ): Promise<AiAuditRecord>;
}

export const AI_AUDIT_PROVIDER_TOKEN = Symbol('AI_AUDIT_PROVIDER_TOKEN');
