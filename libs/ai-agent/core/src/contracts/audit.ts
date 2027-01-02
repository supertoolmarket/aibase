import type { AiStorageRequestContext } from './storage';
import type { StorageTransactionContext } from './task-storage';

/** AI audit event type enum */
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

/** AI audit outcome status */
export type AiAuditOutcome = 'SUCCESS' | 'FAILED' | 'BLOCKED' | 'CANCELLED' | 'PENDING';

/** Input payload for appending an AI audit log entry */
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

/** Persisted AI audit log record */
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

/** Paginated query filter criteria */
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

/** Hash-chain epoch verification result */
export interface AiAuditVerifyResult {
  epochId: string;
  verifiedCount: number;
  intact: boolean;
  brokenAtSeq?: number;
  brokenLogId?: string;
  expectedHash?: string;
  actualHash?: string;
}

/** Compliance retention policy configuration */
export interface AiAuditRetentionRule {
  tenantId: string;
  retentionDays: number;
  archiveBeforeDrop: boolean;
  updatedBy?: string | null;
  updatedAt?: string;
}

/** AI audit persistence provider SPI */
export interface AiAuditProvider {
  appendAuditLog(
    ctx: AiStorageRequestContext,
    input: AiAuditAppendInput,
    tx?: StorageTransactionContext,
  ): Promise<AiAuditRecord>;
}

export const AI_AUDIT_PROVIDER_TOKEN = Symbol('AI_AUDIT_PROVIDER_TOKEN');
