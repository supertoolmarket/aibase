import type { AiStorageRequestContext } from './storage';
import type {
  AiTaskRunSummary,
  AiStepLedgerRecord,
  TaskCheckpoint,
  TaskRecoveryContext,
  StepLedgerStatus,
} from '../types/task-state.interface';
import { TaskStatus } from '../enums/task-status';

/** 统一事务会话句柄（由宿主适配器提供，公共包透明透传） */
export interface StorageTransactionContext {
  readonly txId: string;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  rawConnection?: any;
}

/** 任务运行持久化存储接口 */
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

  /** 获取带排他行锁的任务（FOR UPDATE），保障取消与准入共享原子边界 */
  getTaskRunForUpdate(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null>;

  /** CAS 原子状态流转 */
  transitionState(
    ctx: AiStorageRequestContext,
    taskId: string,
    expectedFrom: TaskStatus | TaskStatus[],
    targetState: TaskStatus,
    patch?: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary>;

  /** 追加步骤恢复快照与恢复现场上下文 */
  appendCheckpoint(
    ctx: AiStorageRequestContext,
    taskId: string,
    checkpoint: TaskCheckpoint,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<void>;

  /** 原子递增任务流代际并可选更新恢复上下文 */
  incrementStreamEpoch?(
    ctx: AiStorageRequestContext,
    taskId: string,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<number>;

  /** 扫描属于未完成状态的任务，用于节点启动时恢复（内部显式开启 app.is_platform_bypass = 'true' 跨租户扫描） */
  findUnfinishedTaskRuns(statuses: TaskStatus[]): Promise<AiTaskRunSummary[]>;

  /** 开启底层事务（强制绑定租户与成员 RLS GUC 变量及受限角色） */
  beginTransaction?(ctx: AiStorageRequestContext): Promise<StorageTransactionContext>;
}

/** 写操作步骤账本存储接口 */
export interface AiLedgerStorageProvider {
  /** 写前原子插入 pending_call，利用 (tenant_id, task_run_id, idempotency_key) 防重 */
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

  /** 获取指定任务的所有写操作账本记录 (支持行锁事务)，用于取消判定与在途对账 */
  listWriteOperations(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiStepLedgerRecord[]>;

  /** 原子递增在途账本的 fencing_token，防止取消后延迟完成的在途请求回写覆盖 */
  atomicIncrementFencingToken(
    ctx: AiStorageRequestContext,
    ledgerId: string,
    tx?: StorageTransactionContext,
  ): Promise<number>;

  /** 状态回填（携带 expectedFencingToken 时强制校验 WHERE id = $id AND fencing_token = $expectedFencingToken AND call_status = 'pending_call'） */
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

  /** CAS 原子接管已过期的租约 */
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
