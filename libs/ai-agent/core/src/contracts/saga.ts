import type { ToolExecutionContext } from '../manifest/tool-manifest.interface';

/**
 * M27 distributed saga compensation contracts ([REQ-03-11], [REQ-09-02B])
 */

export interface ToolCompensateInput {
  originalArgs: Record<string, any>;
  originalResult: any;
  compensationIdempotencyKey: string;
  ledgerId: string;
  stepIndex: number;
  reason: string;
}

export type ToolCompensateHandler = (
  input: ToolCompensateInput,
  ctx: ToolExecutionContext,
) => Promise<Record<string, any> | void>;

export type SagaStepCompensationStatus =
  | 'compensated'
  | 'failed'
  | 'missing_handler'
  | 'already_compensated';

export interface SagaStepCompensationRecord {
  ledgerId: string;
  stepIndex: number;
  toolName: string;
  compensationIdempotencyKey: string;
  status: SagaStepCompensationStatus;
  attempts: number;
  result?: any;
  errorMessage?: string;
  startedAt: string;
  completedAt: string;
}

export type SagaCompensationOutcome =
  | 'NO_WRITES'
  | 'COMPENSATED'
  | 'ESCALATED_TO_FALLBACK';

export interface SagaCompensationReport {
  taskId: string;
  sessionId?: string;
  outcome: SagaCompensationOutcome;
  failedStepIndex: number;
  failedToolName?: string;
  totalCompletedWriteSteps: number;
  compensatedStepsCount: number;
  failedOrSkippedStepsCount: number;
  steps: SagaStepCompensationRecord[];
  fallbackTicketId?: string;
  interventionUrl?: string;
  fallbackChunk?: Record<string, any>;
  completedAt: string;
}
