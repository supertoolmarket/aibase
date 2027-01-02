import type { AiStorageRequestContext } from './storage';
import type {
  AiTaskRunSummary,
  AiStepLedgerRecord,
  TaskCheckpoint,
  TaskRecoveryContext,
  StepLedgerStatus,
} from '../types/task-state.interface';
import { TaskStatus } from '../enums/task-status';

/** Unified transaction session handle (provided by the host adapter and forwarded opaquely) */
export interface StorageTransactionContext {
  readonly txId: string;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  rawConnection?: any;
}

/** Task run persistence storage interface */
export interface AiTaskStorageProvider {
  createTaskRun(
    ctx: AiStorageRequestContext,
    summary: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary>;

  getTaskRun(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null>;

  /** Fetch a task with an exclusive row lock (FOR UPDATE) so cancellation and admission share an atomic boundary */
  getTaskRunForUpdate(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null>;

  /** Atomic CAS state transition */
  transitionState(
    ctx: AiStorageRequestContext,
    taskId: string,
    expectedFrom: TaskStatus | TaskStatus[],
    targetState: TaskStatus,
    patch?: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary>;

  /** Append a step recovery snapshot and resume context */
  appendCheckpoint(
    ctx: AiStorageRequestContext,
    taskId: string,
    checkpoint: TaskCheckpoint,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<void>;

  /** Atomically increment the task stream generation and optionally update resume context */
  incrementStreamEpoch?(
    ctx: AiStorageRequestContext,
    taskId: string,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<number>;

  /** Scan unfinished tasks for recovery on node startup (explicitly sets app.is_platform_bypass = 'true' for cross-tenant scan) */
  findUnfinishedTaskRuns(statuses: TaskStatus[]): Promise<AiTaskRunSummary[]>;

  /** Start a database transaction (binds tenant/member RLS GUC variables and restricted role) */
  beginTransaction?(ctx: AiStorageRequestContext): Promise<StorageTransactionContext>;
}

/** Write-operation step ledger storage interface */
export interface AiLedgerStorageProvider {
  /** Atomically insert pending_call prior to write, deduplicating via (tenant_id, task_run_id, idempotency_key) */
  preBindLedger(
    ctx: AiStorageRequestContext,
    record: Omit<AiStepLedgerRecord, 'id' | 'fencingToken'>,
    tx?: StorageTransactionContext,
  ): Promise<{ isNew: boolean; ledger: AiStepLedgerRecord }>;

  getLedger(ctx: AiStorageRequestContext, ledgerId: string): Promise<AiStepLedgerRecord | null>;

  getLedgerByIdempotencyKey(
    ctx: AiStorageRequestContext,
    taskId: string,
    key: string,
  ): Promise<AiStepLedgerRecord | null>;

  hasAnyWriteOperations(ctx: AiStorageRequestContext, taskId: string): Promise<boolean>;

  /** Fetch all write-operation ledger records for a task (supports row-locked tx) for cancellation & in-flight reconciliation */
  listWriteOperations(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiStepLedgerRecord[]>;

  /** Atomically increment fencing_token on in-flight ledger rows to prevent late responses from overwriting after cancellation */
  atomicIncrementFencingToken(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    tx?: StorageTransactionContext,
  ): Promise<number>;

  /** Write back status (when expectedFencingToken is set, enforces WHERE id = $id AND fencing_token = $expectedFencingToken AND call_status = 'pending_call') */
  updateLedgerStatus(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    status: StepLedgerStatus,
    patch?: {
      outputResult?: any;
      errorInfo?: any;
      completedAt?: string;
      leaseExpiresAt?: string | null;
      expectedFencingToken?: number;
    },
    tx?: StorageTransactionContext,
  ): Promise<void>;

  /** Atomically reclaim an expired lease via CAS */
  atomicTakeoverLease(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    newNodeId: string,
    leaseTtlMs: number,
    expectedFencingToken: number,
  ): Promise<{ success: boolean; newFencingToken: number }>;
}

export const AI_TASK_STORAGE_PROVIDER_TOKEN = Symbol('AI_TASK_STORAGE_PROVIDER_TOKEN');
export const AI_LEDGER_STORAGE_PROVIDER_TOKEN = Symbol('AI_LEDGER_STORAGE_PROVIDER_TOKEN');
