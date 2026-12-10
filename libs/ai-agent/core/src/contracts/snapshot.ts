import { TaskStatus } from '../enums/task-status';
import type { ExecutionMode } from '../enums/execution-mode';
import { AgentMessage } from './message';
import { LanguageModelUsage } from './language-model-usage';
import { AgentExitReason } from './agent-loop';
import type { CancelStage, ConfirmedWriteOperation } from '../types/task-state.interface';

export interface ToolExecutionMetadata {
  toolCallId: string;
  toolName: string;
  toolLabel?: string;
  args?: Record<string, any>;
  stepId?: string;
  executor: 'client' | 'server';
  executionMode?: ExecutionMode;
  requiresApproval?: boolean;
  actionTicket?: string;
  ticketExpiresAt?: number;
  proposalVersion?: number;
  status:
    | 'PENDING'
    | 'EXECUTING'
    | 'SUCCESS'
    | 'FAILED'
    | 'UNCERTAIN'
    | 'WAITING_APPROVAL'
    | 'REJECTED';
  result?: any;
  error?: string;
}


export interface AgentTaskSnapshot {
  isSnapshot: true;
  taskId: string;
  status: TaskStatus;
  snapshotSeq: number;
  streamEpoch?: number;
  cancelStage?: CancelStage;
  confirmedOperations?: ConfirmedWriteOperation[];
  reconcileRequired?: boolean;
  messages: AgentMessage[];
  assistantMessageId?: string;
  isUsageAvailable: boolean;
  usage?: LanguageModelUsage;
  finishReason?: string;
  error?: { code: string | number; message: string; [key: string]: any };
  stepCount: number;
  pendingTools?: ToolExecutionMetadata[];
  exitReason?: AgentExitReason;
  durationMs?: number;
}
