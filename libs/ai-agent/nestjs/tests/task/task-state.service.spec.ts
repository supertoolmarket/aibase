import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import { TaskStateService } from '../../src/task/task-state.service';
import { TaskRegistryService } from '../../src/services/task-registry.service';

function makeTask(overrides: Partial<AiTaskRunSummary> = {}): AiTaskRunSummary {
  return {
    id: 'aitask_123456789012345678901',
    tenantId: 'tnt_demo',
    userId: 'un_alice',
    sessionId: 'aisess_1',
    prompt: 'test',
    status: TaskStatus.RUNNING,
    streamEpoch: 1,
    currentStep: 0,
    maxSteps: 5,
    checkpoints: [],
    cancelRequested: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('M12 TaskStateService 7态状态机服务测试', () => {
  const ctx = { tenantId: 'tnt_demo', memberId: 'un_alice' };
  let taskStorage: { [K in keyof AiTaskStorageProvider]: ReturnType<typeof vi.fn> };
  let taskRegistry: TaskRegistryService;
  let service: TaskStateService;

  beforeEach(() => {
    taskStorage = {
      createTaskRun: vi.fn(async (_c, s) => makeTask(s)),
      getTaskRun: vi.fn(async (_c, id) => makeTask({ id })),
      getTaskRunForUpdate: vi.fn(async (_c, id) => makeTask({ id })),
      transitionState: vi.fn(async (_c, _id, _from, to, patch) => makeTask({ status: to, ...patch })),
      appendCheckpoint: vi.fn(async () => undefined),
      findUnfinishedTaskRuns: vi.fn(async () => []),
      beginTransaction: vi.fn(async () => ({
        txId: 'tx_1',
        commit: vi.fn(),
        rollback: vi.fn(),
      })),
    };
    taskRegistry = new TaskRegistryService();
    service = new TaskStateService(
      taskStorage as unknown as AiTaskStorageProvider,
      taskRegistry,
    );
  });

  it('创建、查询、加锁查询、合法状态流转、非法终态流转阻断与追加 Checkpoint', async () => {
    const tx = await service.beginTransaction(ctx);
    expect(tx?.txId).toBe('tx_1');

    const created = await service.createTaskRun(ctx, { sessionId: 'aisess_1', prompt: 'hi' }, tx);
    expect(created.id).toMatch(/^aitask_/);
    expect(created.status).toBe(TaskStatus.RUNNING);

    const fetched = await service.getTaskRun(ctx, created.id);
    expect(fetched?.id).toBe(created.id);

    const locked = await service.getTaskRunForUpdate(ctx, created.id, tx);
    expect(locked?.id).toBe(created.id);

    taskRegistry.registerOwnership(created.id, ctx.tenantId, ctx.memberId);
    taskRegistry.createTask(created.id, TaskStatus.RUNNING);

    const completed = await service.transitionState(
      ctx,
      created.id,
      TaskStatus.RUNNING,
      TaskStatus.COMPLETED,
    );
    expect(completed.status).toBe(TaskStatus.COMPLETED);
    expect(taskRegistry.getTask(created.id).tombstone?.status).toBe(TaskStatus.COMPLETED);

    // 终态不可逆流转抛出 AI_CONCURRENT_CONFLICT
    await expect(
      service.transitionState(ctx, created.id, TaskStatus.COMPLETED, TaskStatus.RUNNING),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });

    await service.appendCheckpoint(
      ctx,
      created.id,
      { stepIndex: 0, status: 'success', timestamp: Date.now() },
      { lastAssistantMessageId: 'aimsg_1', model: 'deepseek-chat', streamEpoch: 1 },
    );
    expect(taskStorage.appendCheckpoint).toHaveBeenCalledTimes(1);
  });

  it('未注入 taskStorage 时抛出 INTERNAL_ERROR 且 beginTransaction 返回 undefined', async () => {
    const unconfigured = new TaskStateService(undefined, taskRegistry);
    expect(await unconfigured.beginTransaction(ctx)).toBeUndefined();
    await expect(unconfigured.createTaskRun(ctx, { prompt: 'x' })).rejects.toBeInstanceOf(
      BusinessException,
    );
  });

  it('全分支覆盖：expectedFrom 数组、非终态流转、带 completedAt 的终态、syncRegistry: false、无 taskRegistry 实例', async () => {
    // 1. expectedFrom 数组且流转到非终态 (WAITING_INPUT) -> line 123 : {}
    const waitTask = await service.transitionState(
      ctx,
      'aitask_1',
      [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT],
      TaskStatus.WAITING_INPUT,
      { currentStep: 2 },
    );
    expect(waitTask.status).toBe(TaskStatus.WAITING_INPUT);

    // 2. 流转到终态且已带 patch.completedAt -> line 123 : {}
    const customCompletedAt = '2026-01-01T12:00:00.000Z';
    const failedTask = await service.transitionState(
      ctx,
      'aitask_1',
      TaskStatus.WAITING_INPUT,
      TaskStatus.FAILED,
      { completedAt: customCompletedAt },
    );
    expect(failedTask.status).toBe(TaskStatus.FAILED);
    expect(failedTask.completedAt).toBe(customCompletedAt);

    // 3. options.syncRegistry === false -> 不同步内存注册表
    const setStatusSpy = vi.spyOn(taskRegistry, 'setTaskStatus');
    await service.transitionState(
      ctx,
      'aitask_1',
      TaskStatus.RUNNING,
      TaskStatus.WAITING_APPROVAL,
      {},
      undefined,
      { syncRegistry: false },
    );
    expect(setStatusSpy).not.toHaveBeenCalled();

    // 4. TaskStateService 无 taskRegistry 实例
    const svcNoRegistry = new TaskStateService(taskStorage as unknown as AiTaskStorageProvider, undefined);
    const resNoReg = await svcNoRegistry.transitionState(
      ctx,
      'aitask_1',
      TaskStatus.RUNNING,
      TaskStatus.WAITING_INPUT,
    );
    expect(resNoReg.status).toBe(TaskStatus.WAITING_INPUT);
  });
});
