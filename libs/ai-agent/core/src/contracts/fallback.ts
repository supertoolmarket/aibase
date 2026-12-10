import type { AiStorageRequestContext } from './storage';
import type { StorageTransactionContext } from './task-storage';

/** 人工接管工单状态 */
export type InterventionTicketStatus = 'PENDING' | 'IN_PROGRESS' | 'RESOLVED' | 'DISMISSED';

/** 多步失败错误分级 */
export type TaskFailureSeverity = 'FATAL' | 'RETRYABLE';

/** 已完成步骤快照条目（存于 completed_steps_summary JSONB） */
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

/** 创建人工接管工单入参 */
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

/** 人工接管工单记录 */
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

/** 紧急人工接管站内信载荷 */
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

/** 多步阻断转人工接管统一 SSE Data Chunk (Part 8 annotation payload) */
export interface TaskFailedBlockedChunk {
  type: 'task_failed_blocked';
  taskId: string;
  ticketId: string;
  failedToolName?: string;
  completedStepsCount: number;
  errorMessage: string;
  interventionUrl: string;
}

/** 失败回退与人工接管存储/通知提供者 SPI */
export interface AiFallbackProvider {
  /** 原子事务内将任务置为 FAILED、幂等创建工单并追加 task_failed_blocked 审计日志 */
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

  /** 独立幂等创建接管工单（可供已有外部事务调用） */
  createInterventionTicket(
    ctx: AiStorageRequestContext,
    input: CreateInterventionTicketInput,
    tx?: StorageTransactionContext,
  ): Promise<{ ticket: InterventionTicketRecord; created: boolean }>;

  /** 在事务提交后推送紧急站内待办通知（可选） */
  notifyInterventionUrgent?(
    ctx: AiStorageRequestContext,
    payload: InterventionNotificationPayload,
  ): Promise<void>;
}

export const AI_FALLBACK_PROVIDER_TOKEN = Symbol('AI_FALLBACK_PROVIDER_TOKEN');
