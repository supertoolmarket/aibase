import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  TERMINAL_TASK_STATUSES,
  TaskStatus,
  isValidTaskStatusTransition,
  newAiTaskId,
  type AiStorageRequestContext,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  type StorageTransactionContext,
  type TaskCheckpoint,
  type TaskRecoveryContext,
} from '@supertoolmarket/ai-agent-core';
import { TaskRegistryService } from '../services/task-registry.service';

/**
 * 7 态任务状态机调度与恢复点持久化服务
 * 统一封装任务创建、行级排他锁读取、CAS 原子状态迁移及内存注册表同步
 */
@Injectable()
export class TaskStateService {
  constructor(
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(TaskRegistryService)
    private readonly taskRegistry?: TaskRegistryService,
  ) {}

  private ensureTaskStorage(): AiTaskStorageProvider {
    if (!this.taskStorage) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'Task storage provider (AI_TASK_STORAGE_PROVIDER_TOKEN) is not configured',
      );
    }
    return this.taskStorage;
  }

  async beginTransaction(ctx: AiStorageRequestContext): Promise<StorageTransactionContext | undefined> {
    if (!this.taskStorage?.beginTransaction) {
      return undefined;
    }
    return this.taskStorage.beginTransaction(ctx);
  }

  async createTaskRun(
    ctx: AiStorageRequestContext,
    input: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary> {
    const storage = this.ensureTaskStorage();
    const id = input.id || newAiTaskId();
    return storage.createTaskRun(
      ctx,
      {
        ...input,
        id,
        tenantId: ctx.tenantId,
        userId: ctx.memberId,
        status: input.status || TaskStatus.RUNNING,
      },
      tx,
    );
  }

  async getTaskRun(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null> {
    const storage = this.ensureTaskStorage();
    return storage.getTaskRun(ctx, taskId, tx);
  }

  async getTaskRunForUpdate(
    ctx: AiStorageRequestContext,
    taskId: string,
    tx?: StorageTransactionContext,
  ): Promise<AiTaskRunSummary | null> {
    const storage = this.ensureTaskStorage();
    return storage.getTaskRunForUpdate(ctx, taskId, tx);
  }

  /**
   * 校验并执行 7 态 CAS 原子流转，同时同步内存 TaskRegistryService
   */
  async transitionState(
    ctx: AiStorageRequestContext,
    taskId: string,
    expectedFrom: TaskStatus | TaskStatus[],
    targetState: TaskStatus,
    patch?: Partial<AiTaskRunSummary>,
    tx?: StorageTransactionContext,
    options?: { syncRegistry?: boolean },
  ): Promise<AiTaskRunSummary> {
    const storage = this.ensureTaskStorage();
    const fromStates = Array.isArray(expectedFrom) ? expectedFrom : [expectedFrom];

    const hasValidTransition = fromStates.some((from) =>
      isValidTaskStatusTransition(from, targetState),
    );
    if (!hasValidTransition) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Invalid task state transition from [${fromStates.join(', ')}] to ${targetState}`,
      );
    }

    const updated = await storage.transitionState(
      ctx,
      taskId,
      expectedFrom,
      targetState,
      {
        ...patch,
        ...(TERMINAL_TASK_STATUSES.has(targetState) && !patch?.completedAt
          ? { completedAt: new Date().toISOString() }
          : {}),
      },
      tx,
    );

    if (this.taskRegistry && options?.syncRegistry !== false) {
      this.taskRegistry.setTaskStatus(taskId, targetState);
    }

    return updated;
  }

  async appendCheckpoint(
    ctx: AiStorageRequestContext,
    taskId: string,
    checkpoint: TaskCheckpoint,
    recoveryContext?: TaskRecoveryContext,
    tx?: StorageTransactionContext,
  ): Promise<void> {
    const storage = this.ensureTaskStorage();
    await storage.appendCheckpoint(ctx, taskId, checkpoint, recoveryContext, tx);
  }
}
