import type { AiStorageRequestContext } from './storage';
import type { StorageTransactionContext } from './task-storage';

/** Human handoff ticket status */
export type InterventionTicketStatus = 'PENDING' | 'IN_PROGRESS' | 'RESOLVED' | 'DISMISSED';

/** Multi-step failure error classification */
export type TaskFailureSeverity = 'FATAL' | 'RETRYABLE';

/** Completed step snapshot item (stored in completed_steps_summary JSONB) */
export interface InterventionCompletedStepSnapshot {
  ledgerId: string;
  stepIndex: number;
  callIndex: number;
  toolName: string;
  callStatus: string;
  args?: Record<string, any>;
  outputResult?: any;
  completedAt?: string;
}

/** Input payload for creating a human handoff ticket */
export interface CreateInterventionTicketInput {
  id?: string;
  tenantId: string;
  taskRunId: string;
  sessionId?: string;
  memberId: string;
  memberName?: string | null;
  failedStepIndex: number;
  failedToolName?: string;
  errorCode?: number | string;
  errorMessage: string;
  completedStepsSummary: InterventionCompletedStepSnapshot[];
  completedStepsCount: number;
  recoveryContext?: Record<string, any>;
}

/** Human handoff ticket record */
export interface InterventionTicketRecord {
  id: string;
  tenantId: string;
  taskRunId: string;
  sessionId?: string | null;
  memberId: string;
  memberName?: string | null;
  failedStepIndex: number;
  failedToolName?: string | null;
  errorCode?: string | null;
  errorMessage: string;
  completedStepsSummary: InterventionCompletedStepSnapshot[];
  completedStepsCount: number;
  recoveryContext?: Record<string, any> | null;
  status: InterventionTicketStatus;
  handlerMemberId?: string | null;
  handlerMemberName?: string | null;
  resolutionNote?: string | null;
  handledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Urgent human handoff in-app notification payload */
export interface InterventionNotificationPayload {
  ticketId: string;
  taskRunId: string;
  tenantId: string;
  memberId: string;
  failedToolName?: string;
  completedStepsCount: number;
  errorMessage: string;
  interventionUrl: string;
}

/** Unified SSE data chunk for blocked multi-step human handoff (Part 8 annotation payload) */
export interface TaskFailedBlockedChunk {
  type: 'task_failed_blocked';
  taskId: string;
  ticketId: string;
  failedToolName?: string;
  completedStepsCount: number;
  errorMessage: string;
  interventionUrl: string;
}

/** Failure fallback and human handoff storage/notification provider SPI */
export interface AiFallbackProvider {
  /** Atomically mark task FAILED, idempotently create handoff ticket, and append task_failed_blocked audit log */
  failTaskAndCreateInterventionTicket(
    ctx: AiStorageRequestContext,
    params: {
      taskId: string;
      sessionId?: string;
      failedStepIndex: number;
      failedToolName?: string;
      errorCode?: number | string;
      errorMessage: string;
      recoveryContext?: Record<string, any>;
      traceId?: string;
      actorAccountId?: string;
      fallbackCompletedSteps?: InterventionCompletedStepSnapshot[];
    },
    tx?: StorageTransactionContext,
  ): Promise<{
    ticket: InterventionTicketRecord | null;
    created: boolean;
    skipped?: boolean;
    completedStepsCount: number;
    interventionUrl: string;
  }>;

  /** Standalone idempotent handoff ticket creation (for reuse inside an external transaction) */
  createInterventionTicket(
    ctx: AiStorageRequestContext,
    input: CreateInterventionTicketInput,
    tx?: StorageTransactionContext,
  ): Promise<{ ticket: InterventionTicketRecord; created: boolean }>;

  /** Dispatch urgent in-app todo notification after transaction commit (optional) */
  notifyInterventionUrgent?(
    ctx: AiStorageRequestContext,
    payload: InterventionNotificationPayload,
  ): Promise<void>;
}

export const AI_FALLBACK_PROVIDER_TOKEN = Symbol('AI_FALLBACK_PROVIDER_TOKEN');
