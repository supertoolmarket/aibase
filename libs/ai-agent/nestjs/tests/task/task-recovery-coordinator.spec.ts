import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  ErrorCode,
  TaskStatus,
  defineServerTool,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import { TaskRecoveryCoordinatorService } from '../../src/task/task-recovery-coordinator.service';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';

function makeTask(overrides: Partial<AiTaskRunSummary> = {}): AiTaskRunSummary {
  return {
    id: 'aitask_recov000000000000001',
    tenantId: 'tnt_demo',
    userId: 'un_alice',
    sessionId: 'aisess_1',
    prompt: 'recover me',
    status: TaskStatus.RUNNING,
    streamEpoch: 1,
    currentStep: 1,
    maxSteps: 5,
    checkpoints: [],
    cancelRequested: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('M12 TaskRecoveryCoordinatorService 崩溃自愈扫描与状态收敛 (TC-M12-RECOV-001)', () => {
  let taskStorage: { [K in keyof AiTaskStorageProvider]: ReturnType<typeof vi.fn> };
  let ledgerStorage: { [K in keyof AiLedgerStorageProvider]: ReturnType<typeof vi.fn> };
  let taskRegistry: TaskRegistryService;
  let toolRegistry: ServerToolRegistry;
  let continuationDriver: ReturnType<typeof vi.fn>;
  let coordinator: TaskRecoveryCoordinatorService;

  beforeEach(() => {
    taskStorage = {
      createTaskRun: vi.fn(),
      getTaskRun: vi.fn(),
      getTaskRunForUpdate: vi.fn(),
      transitionState: vi.fn(async (_c, id, _from, to, patch) => makeTask({ id, status: to, ...patch })),
      appendCheckpoint: vi.fn(async () => undefined),
      incrementStreamEpoch: vi.fn(async () => 2),
      findUnfinishedTaskRuns: vi.fn(),
      beginTransaction: vi.fn(),
    };

    ledgerStorage = {
      preBindLedger: vi.fn(),
      getLedger: vi.fn(),
      getLedgerByIdempotencyKey: vi.fn(),
      hasAnyWriteOperations: vi.fn(),
      listWriteOperations: vi.fn(),
      atomicIncrementFencingToken: vi.fn(),
      updateLedgerStatus: vi.fn(async () => undefined),
      atomicTakeoverLease: vi.fn(async () => ({ success: true, newFencingToken: 2 })),
    };

    taskRegistry = new TaskRegistryService();
    toolRegistry = new ServerToolRegistry();
    continuationDriver = vi.fn(async () => undefined);

    toolRegistry.registerTool(
      defineServerTool({
        name: 'bpm_approve_task',
        label: '审批同意',
        description: '审批',
        parameters: z.object({ docId: z.string() }),
        outputSchema: z.object({ approved: z.boolean() }),
        isWriteOperation: true,
        writeProtocol: 'external_idempotent_fencing',
        reconcile: vi.fn(async () => ({
          verdict: 'CONFIRMED_EXECUTED' as const,
          output: { approved: true, docId: 'D1' },
        })),
        execute: async () => ({ approved: true }),
      }),
    );

    coordinator = new TaskRecoveryCoordinatorService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      toolRegistry,
      continuationDriver,
    );
  });

  it('【TC-M12-RECOV-001】启动自愈扫描未决任务：过期账本对账补 Checkpoint、递增 stream_epoch、驱动续步与不可恢复收敛 failed', async () => {
    const task1 = makeTask({
      id: 'aitask_recov000000000000001',
      tenantId: 'tnt_alpha',
      userId: 'un_a',
      status: TaskStatus.RUNNING,
      streamEpoch: 1,
      recoveryContext: {
        lastAssistantMessageId: 'aimsg_asst_1',
        model: 'deepseek-chat',
        streamEpoch: 1,
      },
    });
    const task2 = makeTask({
      id: 'aitask_recov000000000000002',
      tenantId: 'tnt_beta',
      userId: 'un_b',
      status: TaskStatus.WAITING_APPROVAL,
      streamEpoch: 1,
      recoveryContext: {
        lastAssistantMessageId: 'aimsg_asst_2',
        model: 'deepseek-chat',
        streamEpoch: 1,
      },
    });
    const task3 = makeTask({
      id: 'aitask_recov000000000000003',
      tenantId: 'tnt_beta',
      userId: 'un_b',
      status: TaskStatus.RUNNING,
      streamEpoch: 1,
      recoveryContext: undefined, // 缺失可恢复上下文
    });

    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([task1, task2, task3]);

    const expiredLedger: AiStepLedgerRecord = {
      id: 'ailedg_exp_1',
      taskRunId: task1.id,
      tenantId: task1.tenantId,
      stepIndex: 0,
      callIndex: 0,
      toolName: 'bpm_approve_task',
      idempotencyKey: 'idem_exp_1',
      writeProtocol: 'external_idempotent_fencing',
      isWriteOperation: true,
      callStatus: 'pending_call',
      fencingToken: 1,
      leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      inputArgs: { docId: 'D1' },
      startedAt: new Date().toISOString(),
    };

    ledgerStorage.listWriteOperations
      .mockResolvedValueOnce([expiredLedger])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const result = await coordinator.onApplicationBootstrap().then(() => ({
      t1: taskRegistry.getTask(task1.id),
      t2: taskRegistry.getTask(task2.id),
      t3: taskRegistry.getTask(task3.id),
    }));

    expect(taskStorage.findUnfinishedTaskRuns).toHaveBeenCalledWith([
      TaskStatus.RUNNING,
      TaskStatus.WAITING_INPUT,
      TaskStatus.WAITING_APPROVAL,
    ]);

    // Task 1: 对账回填 call_completed + 补齐 Checkpoint + stream_epoch 递增 + 注册并驱动续步
    expect(ledgerStorage.atomicTakeoverLease).toHaveBeenCalledWith(
      { tenantId: 'tnt_alpha', memberId: 'un_a' },
      'ailedg_exp_1',
      expect.any(String),
      30_000,
      1,
    );
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      { tenantId: 'tnt_alpha', memberId: 'un_a' },
      'ailedg_exp_1',
      'call_completed',
      expect.objectContaining({
        outputResult: { approved: true, docId: 'D1' },
        expectedFencingToken: 2,
      }),
    );
    expect(taskStorage.appendCheckpoint).toHaveBeenCalledWith(
      { tenantId: 'tnt_alpha', memberId: 'un_a' },
      task1.id,
      expect.objectContaining({
        stepIndex: 0,
        toolName: 'bpm_approve_task',
        status: 'success',
        result: { approved: true, docId: 'D1' },
      }),
      task1.recoveryContext,
    );
    expect(result.t1.record?.status).toBe(TaskStatus.RUNNING);
    expect(result.t1.record?.data?.streamEpoch).toBe(2);
    // 等待微任务调度
    await new Promise((r) => setTimeout(r, 10));
    expect(continuationDriver).toHaveBeenCalledWith(task1, 2);

    // Task 2: 保持 waiting_approval，递增 stream_epoch 至 2，注册到 TaskRegistryService
    expect(result.t2.record?.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(result.t2.record?.data?.streamEpoch).toBe(2);

    // Task 3: 缺失可恢复现场 -> 自动安全收敛为 failed 终态，避免无限挂起
    expect(taskStorage.transitionState).toHaveBeenCalledWith(
      { tenantId: 'tnt_beta', memberId: 'un_b' },
      task3.id,
      TaskStatus.RUNNING,
      TaskStatus.FAILED,
      expect.objectContaining({ errorMessage: expect.stringContaining('recoverable context') }),
    );
    expect(result.t3.record).toBeUndefined();
  });

  it('覆盖 CONFIRMED_NOT_EXECUTED、UNKNOWN、探针抛错、WAITING_INPUT 与空存储边界分支', async () => {
    // 1. 无 taskStorage 安全返回
    const emptyCoord = new TaskRecoveryCoordinatorService(undefined, undefined, taskRegistry, toolRegistry);
    expect(await emptyCoord.recoverUnfinishedTasks()).toEqual({ scanned: 0, recovered: 0, failed: 0 });

    // 2. WAITING_INPUT + 过期账本的 UNKNOWN / CONFIRMED_NOT_EXECUTED / 探针异常分支
    const tWait = makeTask({
      id: 'aitask_recov_wait_000000001',
      status: TaskStatus.WAITING_INPUT,
      recoveryContext: { lastAssistantMessageId: 'aimsg_w', model: 'deepseek-chat', streamEpoch: 1 },
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([tWait]);

    const mkLedger = (id: string): AiStepLedgerRecord => ({
      id,
      taskRunId: tWait.id,
      tenantId: tWait.tenantId,
      stepIndex: 0,
      callIndex: 0,
      toolName: 'bpm_approve_task',
      idempotencyKey: `k_${id}`,
      writeProtocol: 'external_idempotent_fencing',
      isWriteOperation: true,
      callStatus: 'pending_call',
      fencingToken: 1,
      leaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      inputArgs: { docId: 'D' },
      startedAt: new Date().toISOString(),
    });

    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      mkLedger('ailedg_not_exec'),
      mkLedger('ailedg_unknown'),
      mkLedger('ailedg_throw'),
    ]);

    const tool = toolRegistry.getTool('bpm_approve_task')!;
    const recSpy = vi.fn()
      .mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' })
      .mockResolvedValueOnce({ verdict: 'UNKNOWN' })
      .mockRejectedValueOnce(new Error('probe crashed'));
    tool.reconcile = recSpy;

    const nextDriver = vi.fn(async () => undefined);
    coordinator.setContinuationDriver(nextDriver);
    const out = await coordinator.recoverUnfinishedTasks();
    // 存在 UNKNOWN / 探针抛错导致的 reconcile_required 账本 -> 必须阻断恢复并收敛为 FAILED
    expect(out).toEqual({ scanned: 1, recovered: 0, failed: 1 });
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      'ailedg_not_exec',
      'pending_call',
      expect.objectContaining({
        leaseExpiresAt: new Date(0).toISOString(),
        expectedFencingToken: 2,
      }),
    );
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      'ailedg_unknown',
      'reconcile_required',
      expect.any(Object),
    );
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      'ailedg_throw',
      'reconcile_required',
      expect.any(Object),
    );
    expect(taskStorage.transitionState).toHaveBeenCalledWith(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      tWait.id,
      TaskStatus.WAITING_INPUT,
      TaskStatus.FAILED,
      expect.objectContaining({ errorMessage: expect.stringContaining('reconciliation') }),
    );
    expect(taskRegistry.getTask(tWait.id).record).toBeUndefined();
    recSpy.mockRestore();

    // 2.5 CONFIRMED_NOT_EXECUTED 单独出现时保留可重试 pending_call + 过期租约并正常恢复
    const tRetry = makeTask({
      id: 'aitask_recov_retry_00000001',
      status: TaskStatus.RUNNING,
      recoveryContext: { lastAssistantMessageId: 'aimsg_r', model: 'deepseek-chat', streamEpoch: 1 },
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([tRetry]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([mkLedger('ailedg_only_not_exec')]);
    tool.reconcile = vi.fn().mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' });
    const outRetry = await coordinator.recoverUnfinishedTasks();
    expect(outRetry).toEqual({ scanned: 1, recovered: 1, failed: 0 });
    expect(taskRegistry.getTask(tRetry.id).record?.status).toBe(TaskStatus.RUNNING);

    // 2.6 RUNNING 任务若未注册 continuationDriver，绝不挂回僵尸 RUNNING，必须直接收敛 FAILED
    const noDriverCoord = new TaskRecoveryCoordinatorService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      toolRegistry,
      undefined,
    );
    const tNoDriver = makeTask({
      id: 'aitask_recov_nodrv_00000001',
      status: TaskStatus.RUNNING,
      recoveryContext: { lastAssistantMessageId: 'aimsg_nd', model: 'deepseek-chat', streamEpoch: 1 },
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([tNoDriver]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([]);
    const outNoDriver = await noDriverCoord.recoverUnfinishedTasks();
    expect(outNoDriver).toEqual({ scanned: 1, recovered: 0, failed: 1 });
    expect(taskRegistry.getTask(tNoDriver.id).record).toBeUndefined();

    // 3. 覆盖非 pending_call / 有效未过期租约 / 抢锁失败分支
    tool.reconcile = vi.fn();
    const tSkip = makeTask({
      id: 'aitask_recov_skip_000000001',
      status: TaskStatus.RUNNING,
      recoveryContext: { lastAssistantMessageId: 'aimsg_s', model: 'deepseek-chat', streamEpoch: 1 },
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([tSkip]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      { ...mkLedger('ailedg_done'), callStatus: 'call_completed' },
      { ...mkLedger('ailedg_active'), leaseExpiresAt: new Date(Date.now() + 20_000).toISOString() },
      mkLedger('ailedg_lost_lock'),
    ]);
    ledgerStorage.atomicTakeoverLease.mockResolvedValueOnce({ success: false, newFencingToken: 1 });
    nextDriver.mockRejectedValueOnce(new Error('driver err'));
    const out2 = await coordinator.recoverUnfinishedTasks();
    expect(out2).toEqual({ scanned: 1, recovered: 1, failed: 0 });
    await new Promise((r) => setTimeout(r, 10));
  });

  it('恢复 WAITING_APPROVAL 混合步与 WAITING_INPUT 任务时必须重建 TaskAggregationService 账本与预期客户端工具清单', async () => {
    const aggregation = new TaskAggregationService();
    const coordWithAgg = new TaskRecoveryCoordinatorService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      toolRegistry,
      continuationDriver as any,
      undefined,
      undefined,
      aggregation,
    );

    const mixTask = makeTask({
      id: 'aitask_recov_mix_agg_001',
      status: TaskStatus.WAITING_APPROVAL,
      recoveryContext: {
        lastAssistantMessageId: 'asst_mix_1',
        model: 'deepseek-chat',
        streamEpoch: 1,
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_mix_cli_1',
            toolName: 'ui_open_detail',
            args: { id: '1' },
            executor: 'client',
          },
          {
            toolCallId: 'tc_mix_hitl_1',
            toolName: 'bpm_approve_task',
            args: { docId: 'D1' },
            executor: 'server',
            executionMode: 'hitl_confirm',
            requiresApproval: true,
          },
        ],
      } as any,
    });

    const waitInputTask = makeTask({
      id: 'aitask_recov_waitin_001',
      status: TaskStatus.WAITING_INPUT,
      recoveryContext: {
        lastAssistantMessageId: 'asst_win_1',
        model: 'deepseek-chat',
        streamEpoch: 1,
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_win_cli_1',
            toolName: 'ui_open_detail',
            args: { id: '2' },
            executor: 'client',
          },
        ],
      } as any,
    });

    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([mixTask, waitInputTask]);
    ledgerStorage.listWriteOperations.mockResolvedValue([]);

    const res = await coordWithAgg.recoverUnfinishedTasks();
    expect(res).toEqual({ scanned: 2, recovered: 2, failed: 0 });

    const mixState = aggregation.getState(mixTask.id);
    expect(mixState).toBeDefined();
    expect(mixState?.isServerReady).toBe(false);
    expect(taskRegistry.getTask(mixTask.id)?.record?.data?.expectedClientToolIds).toEqual([
      'tc_mix_cli_1',
    ]);
    expect(taskRegistry.getTask(mixTask.id)?.record?.data?.expectedHitlToolIds).toEqual([
      'tc_mix_hitl_1',
    ]);

    const waitState = aggregation.getState(waitInputTask.id);
    expect(waitState).toBeDefined();
    expect(waitState?.isServerReady).toBe(true);
    const joinedAfterClient = aggregation.completeClientToolsAndJoin(waitInputTask.id, [
      { toolCallId: 'tc_win_cli_1', result: { ok: true } },
    ]);
    expect(joinedAfterClient.joined).toBe(true);
  });

  it('【TC-M12-RECOV-004】全分支与异常路径覆盖 (taskStateService, no ledgerStorage, missing reconcile, already checkpointed, non-error throw, no incrementStreamEpoch, actionTickets, unexpected catch)', async () => {
    const ctx = { tenantId: 'tnt_demo', memberId: 'un_alice' };
    const mockTaskStateService = {
      transitionState: vi.fn(async () => undefined),
    } as any;
    const mockActionTicketService = {
      restorePendingTicketsFromRecovery: vi.fn(),
    } as any;
    const mockAggregation = new TaskAggregationService();

    const fullCoordinator = new TaskRecoveryCoordinatorService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      toolRegistry,
      continuationDriver,
      mockTaskStateService,
      mockActionTicketService,
      mockAggregation,
    );

    // 1. Task with unrecoverable RUNNING state triggers transitionTaskToFailed via taskStateService (lines 80-91)
    const unrecTask = makeTask({
      id: 'aitask_unrec_fail_1',
      status: TaskStatus.RUNNING,
      recoveryContext: undefined, // no recoverable context
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([unrecTask]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([]);
    const res1 = await fullCoordinator.recoverUnfinishedTasks();
    expect(res1.failed).toBe(1);
    expect(mockTaskStateService.transitionState).toHaveBeenCalledWith(
      expect.anything(),
      'aitask_unrec_fail_1',
      TaskStatus.RUNNING,
      TaskStatus.FAILED,
      expect.objectContaining({ errorCode: ErrorCode.INTERNAL_ERROR }),
      undefined,
      { syncRegistry: false },
    );

    // 2. Coordinator without ledgerStorage -> reconcileExpiredLedgersForTask returns hasReconcileRequired: false (lines 116-117)
    const coordNoLedger = new TaskRecoveryCoordinatorService(
      taskStorage as unknown as AiTaskStorageProvider,
      undefined, // no ledgerStorage
      taskRegistry,
      toolRegistry,
      continuationDriver,
      mockTaskStateService,
      mockActionTicketService,
    );
    const validRunTask = makeTask({
      id: 'aitask_no_ledger_1',
      status: TaskStatus.RUNNING,
      recoveryContext: {
        lastAssistantMessageId: 'asst_nl_1',
        model: 'deepseek-chat',
        streamEpoch: 1,
      } as any,
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([validRunTask]);
    const resNoLedger = await coordNoLedger.recoverUnfinishedTasks();
    expect(resNoLedger.recovered).toBe(1);

    // 3. Expired ledger with unregistered tool (missing reconcile manifest, lines 146-153)
    // and expired ledger with already existing checkpoint (lines 170-174)
    // and non-array checkpoints (line 122)
    // and probe throwing non-Error string (line 212)
    const taskWithComplexLedgers = makeTask({
      id: 'aitask_complex_ledgers_1',
      status: TaskStatus.RUNNING,
      streamEpoch: undefined as any,
      currentStep: 0,
      checkpoints: undefined as any, // non-array (line 122)
      recoveryContext: {
        model: 'deepseek-chat',
        lastAssistantMessageId: undefined as any, // line 350 fallback
      } as any,
    });

    // We register a tool that throws a string error during reconcile
    toolRegistry.registerTool(
      defineServerTool({
        name: 'tool_throw_string',
        label: 'Throw String',
        description: 'Throws string',
        parameters: z.object({}),
        outputSchema: z.object({}),
        isWriteOperation: true,
        writeProtocol: 'external_idempotent_fencing',
        reconcile: async () => {
          throw 'string reconcile failure';
        },
        execute: async () => ({}),
      }),
    );

    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      // A. Missing reconcile tool (lines 146-153)
      {
        id: 'ldg_no_recon',
        stepIndex: 1,
        callIndex: 0,
        toolName: 'unregistered_recovery_tool',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      },
      // B. Confirmed executed, but already checkpointed (lines 170-174)
      {
        id: 'ldg_already_cp',
        stepIndex: 2,
        callIndex: 0,
        toolName: 'bpm_approve_task',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
        inputArgs: { docId: 'D1' },
      },
      // C. Reconcile throws string error (line 212)
      {
        id: 'ldg_str_err',
        stepIndex: 3,
        callIndex: 0,
        toolName: 'tool_throw_string',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      },
    ]);

    // Pre-create task in taskRegistry with pre-existing initialContext (line 340)
    taskRegistry.registerOwnership(taskWithComplexLedgers.id, ctx.tenantId, ctx.memberId, 'aisess_complex');
    const existingRec = taskRegistry.createTask(taskWithComplexLedgers.id, TaskStatus.RUNNING);
    existingRec.data = {
      initialContext: { tenantId: ctx.tenantId, preSet: true },
    };

    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([taskWithComplexLedgers]);
    const resComplex = await fullCoordinator.recoverUnfinishedTasks();
    expect(resComplex.failed).toBe(1); // hasReconcileRequired is true, so it transitioned to failed
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      expect.anything(),
      'ldg_no_recon',
      'reconcile_required',
      expect.objectContaining({ errorInfo: { message: 'Missing reconcile probe for expired write ledger during recovery' } }),
    );
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenCalledWith(
      expect.anything(),
      'ldg_str_err',
      'reconcile_required',
      expect.objectContaining({ errorInfo: { message: 'Recovery reconcile threw error' } }),
    );

    // 4. Task with alreadyCheckpointed in existingCheckpoints:
    const taskAlreadyCp = makeTask({
      id: 'aitask_already_cp_task',
      status: TaskStatus.RUNNING,
      currentStep: 0,
      checkpoints: [
        {
          stepIndex: 2,
          callIndex: 0,
          toolName: 'bpm_approve_task',
          args: { docId: 'D1' },
          result: { approved: true },
          status: 'success',
          timestamp: Date.now(),
        },
      ],
      recoveryContext: {
        model: 'deepseek-chat',
        lastAssistantMessageId: 'asst_cp_1',
      } as any,
    });
    taskRegistry.registerOwnership(taskAlreadyCp.id, ctx.tenantId, ctx.memberId, 'aisess_cp');
    const existingCpRec = taskRegistry.createTask(taskAlreadyCp.id, TaskStatus.RUNNING);
    existingCpRec.data = {
      initialContext: { tenantId: ctx.tenantId, preSetRunning: true },
    };
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      {
        id: 'ldg_already_cp2',
        stepIndex: 2,
        callIndex: 0,
        toolName: 'bpm_approve_task',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
        inputArgs: { docId: 'D1' },
      },
    ]);
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([taskAlreadyCp]);
    const resAlreadyCp = await fullCoordinator.recoverUnfinishedTasks();
    expect(resAlreadyCp.recovered).toBe(1);

    // 5. TaskStorage without incrementStreamEpoch (line 270 fallback)
    const taskStorageNoEpoch = {
      ...taskStorage,
      incrementStreamEpoch: undefined,
    };
    const coordNoEpoch = new TaskRecoveryCoordinatorService(
      taskStorageNoEpoch as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      toolRegistry,
      continuationDriver,
      mockTaskStateService,
      mockActionTicketService,
    );
    const taskNoEpoch = makeTask({
      id: 'aitask_no_epoch_func',
      status: TaskStatus.RUNNING,
      streamEpoch: 3,
      recoveryContext: {
        model: 'deepseek-chat',
        lastAssistantMessageId: 'asst_ne_1',
      } as any,
    });
    taskStorageNoEpoch.findUnfinishedTaskRuns.mockResolvedValueOnce([taskNoEpoch]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([]);
    const resNoEpoch = await coordNoEpoch.recoverUnfinishedTasks();
    expect(resNoEpoch.recovered).toBe(1);

    // 6. WAITING_APPROVAL task triggers actionTicketService.restorePendingTicketsFromRecovery (line 318)
    // with streamEpoch undefined and initialContext already set (line 290)
    const waitApprovalTask = makeTask({
      id: 'aitask_wait_app_full',
      status: TaskStatus.WAITING_APPROVAL,
      streamEpoch: undefined as any,
      currentStep: 0,
      recoveryContext: {
        model: 'deepseek-chat',
        lastAssistantMessageId: undefined as any, // line 300 fallback
        pendingTools: [{ toolCallId: 'tc_hitl_1', toolName: 'bpm_approve', requiresApproval: true }],
      } as any,
    });
    taskRegistry.registerOwnership(waitApprovalTask.id, ctx.tenantId, ctx.memberId, 'aisess_app');
    const existingAppRec = taskRegistry.createTask(waitApprovalTask.id, TaskStatus.WAITING_APPROVAL);
    existingAppRec.data = {
      initialContext: { tenantId: ctx.tenantId, preSet: true },
    };
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([waitApprovalTask]);
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([]);
    const resApp = await fullCoordinator.recoverUnfinishedTasks();
    expect(resApp.recovered).toBe(1);
    expect(mockActionTicketService.restorePendingTicketsFromRecovery).toHaveBeenCalledWith(waitApprovalTask);

    // 7. Unexpected error during recoverUnfinishedTasks loop triggers catch block (lines 369-375)
    const taskCrashing = makeTask({
      id: 'aitask_crashing_unexpected',
      status: TaskStatus.RUNNING,
      recoveryContext: {
        model: 'deepseek-chat',
        lastAssistantMessageId: 'asst_crash',
      } as any,
    });
    taskStorage.findUnfinishedTaskRuns.mockResolvedValueOnce([taskCrashing]);
    ledgerStorage.listWriteOperations.mockRejectedValueOnce(new Error('Fatal database disconnect in recovery'));
    const resCrash = await fullCoordinator.recoverUnfinishedTasks();
    expect(resCrash.failed).toBe(1);
  });
});
