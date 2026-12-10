import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  defineServerTool,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  type StorageTransactionContext,
} from '@supertoolmarket/ai-agent-core';
import { TaskCancellationService } from '../../src/task/task-cancellation.service';
import { TaskStateService } from '../../src/task/task-state.service';
import { IdempotencyService } from '../../src/task/idempotency.service';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskEventBuffer } from '../../src/runtime/task-event-buffer';

function makeTask(overrides: Partial<AiTaskRunSummary> = {}): AiTaskRunSummary {
  return {
    id: 'aitask_123456789012345678901',
    tenantId: 'tnt_demo',
    userId: 'un_alice',
    sessionId: 'aisess_1',
    prompt: 'run workflow',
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

function makeLedger(overrides: Partial<AiStepLedgerRecord> = {}): AiStepLedgerRecord {
  return {
    id: 'ailedg_123456789012345678901',
    taskRunId: 'aitask_123456789012345678901',
    tenantId: 'tnt_demo',
    stepIndex: 0,
    callIndex: 0,
    toolName: 'bpm_approve_task',
    idempotencyKey: 'idem_1',
    writeProtocol: 'intra_db_transaction',
    isWriteOperation: true,
    callStatus: 'call_completed',
    fencingToken: 1,
    leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    inputArgs: { docId: 'D1' },
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('M12 TaskCancellationService 两态取消中枢与共享原子边界 (TC-M12-CANCEL-001 ~ 005)', () => {
  const ctx: AiStorageRequestContext = { tenantId: 'tnt_demo', memberId: 'un_alice' };
  const taskId = 'aitask_123456789012345678901';

  let txMock: StorageTransactionContext & { commit: ReturnType<typeof vi.fn>; rollback: ReturnType<typeof vi.fn> };
  let taskStorage: { [K in keyof AiTaskStorageProvider]: ReturnType<typeof vi.fn> };
  let ledgerStorage: { [K in keyof AiLedgerStorageProvider]: ReturnType<typeof vi.fn> };
  let taskRegistry: TaskRegistryService;
  let runAbortManager: RunAbortManager;
  let toolRegistry: ServerToolRegistry;
  let aggregation: TaskAggregationService;
  let chunkBuffer: RingChunkBufferService;
  let eventBuffer: TaskEventBuffer;
  let service: TaskCancellationService;

  beforeEach(() => {
    txMock = {
      txId: 'tx_cancel_1',
      commit: vi.fn(async () => undefined),
      rollback: vi.fn(async () => undefined),
    };
    taskStorage = {
      createTaskRun: vi.fn(),
      getTaskRun: vi.fn(),
      getTaskRunForUpdate: vi.fn(async () => makeTask()),
      transitionState: vi.fn(async (_c, _id, _from, to, patch) => makeTask({ status: to, ...patch })),
      appendCheckpoint: vi.fn(),
      incrementStreamEpoch: vi.fn(),
      findUnfinishedTaskRuns: vi.fn(),
      beginTransaction: vi.fn(async () => txMock),
    };
    ledgerStorage = {
      preBindLedger: vi.fn(),
      getLedger: vi.fn(),
      getLedgerByIdempotencyKey: vi.fn(),
      hasAnyWriteOperations: vi.fn(),
      listWriteOperations: vi.fn(async () => []),
      atomicIncrementFencingToken: vi.fn(async () => 2),
      updateLedgerStatus: vi.fn(async () => undefined),
      atomicTakeoverLease: vi.fn(),
    };

    taskRegistry = new TaskRegistryService();
    runAbortManager = new RunAbortManager();
    toolRegistry = new ServerToolRegistry();
    aggregation = new TaskAggregationService();
    chunkBuffer = new RingChunkBufferService();
    eventBuffer = new TaskEventBuffer();

    taskRegistry.registerOwnership(taskId, ctx.tenantId, ctx.memberId, 'aisess_1');
    taskRegistry.createTask(taskId, TaskStatus.RUNNING);
    runAbortManager.startRun({ taskId, tenantId: ctx.tenantId, userId: ctx.memberId });

    const taskStateService = new TaskStateService(
      taskStorage as unknown as AiTaskStorageProvider,
      taskRegistry,
    );

    service = new TaskCancellationService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      runAbortManager,
      toolRegistry,
      aggregation,
      chunkBuffer,
      eventBuffer,
      taskStateService,
    );
  });

  it('【TC-M12-CANCEL-001】执行前取消 (pre_execution) 零变更断言与完整资源收口', async () => {
    const cancelSpy = vi.spyOn(taskRegistry, 'cancelTask');
    const aggSpy = vi.spyOn(aggregation, 'cancelTask');
    const chunkSpy = vi.spyOn(chunkBuffer, 'finishTask');
    const eventSpy = vi.spyOn(eventBuffer, 'finishTask');
    const disposeSpy = vi.spyOn(runAbortManager, 'dispose');

    const res = await service.cancelTask(ctx, taskId, '用户主动终止');

    expect(taskStorage.beginTransaction).toHaveBeenCalledWith(ctx);
    expect(taskStorage.getTaskRunForUpdate).toHaveBeenCalledWith(ctx, taskId, txMock);
    expect(taskStorage.transitionState).toHaveBeenCalledWith(
      ctx,
      taskId,
      [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
      TaskStatus.CANCELLED,
      expect.objectContaining({
        cancelStage: 'pre_execution',
        cancelRequested: true,
        cancelReason: '用户主动终止',
      }),
      txMock,
    );
    expect(txMock.commit).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith(taskId, ctx.tenantId, ctx.memberId);
    expect(aggSpy).toHaveBeenCalledWith(taskId);
    expect(chunkSpy).toHaveBeenCalledWith(taskId);
    expect(eventSpy).toHaveBeenCalledWith(taskId);
    expect(disposeSpy).toHaveBeenCalledWith(taskId);

    expect(res).toEqual({
      code: ErrorCode.SUCCESS,
      data: {
        taskId,
        cancelStage: 'pre_execution',
        confirmedOperations: [],
        reconcileRequired: false,
      },
      message: '任务已取消，系统未产生任何物理数据变更',
    });
  });

  it('【TC-M12-CANCEL-002】执行中取消 (in_execution) 覆盖运行态与等待态前序已写场景', async () => {
    for (const status of [
      TaskStatus.RUNNING,
      TaskStatus.WAITING_INPUT,
      TaskStatus.WAITING_APPROVAL,
    ]) {
      taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(makeTask({ status }));
      ledgerStorage.listWriteOperations.mockResolvedValueOnce([
        makeLedger({
          callStatus: 'call_completed',
          toolName: 'bpm_approve_task',
          stepIndex: 0,
          outputResult: { approved: true },
        }),
      ]);

      const res = await service.cancelTask(ctx, taskId, 'cancel after write');
      expect(res.data.cancelStage).toBe('in_execution');
      expect(res.data.confirmedOperations).toEqual([
        { toolName: 'bpm_approve_task', stepIndex: 0, result: { approved: true } },
      ]);
      expect(res.data.reconcileRequired).toBe(false);
      expect(taskStorage.transitionState).toHaveBeenCalledWith(
        ctx,
        taskId,
        [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
        TaskStatus.CANCELLED,
        expect.objectContaining({ cancelStage: 'in_execution' }),
        txMock,
      );
    }
  });

  it('【TC-M12-CANCEL-003】在途 pending_call 取消防 TOCTOU 竞态与四分支对账校验', async () => {
    const order: string[] = [];
    const reconcileMock = vi.fn();

    toolRegistry.registerTool(
      defineServerTool({
        name: 'bpm_approve_task',
        label: '审批同意',
        description: '审批',
        parameters: z.object({ docId: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        isWriteOperation: true,
        writeProtocol: 'external_idempotent_fencing',
        reconcile: async (rCtx, key, args) => {
          order.push('reconcile');
          return reconcileMock(rCtx, key, args);
        },
        execute: async () => ({ ok: true }),
      }),
    );

    vi.spyOn(runAbortManager, 'abortTask').mockImplementation(() => {
      order.push('abortTask');
      return true;
    });
    ledgerStorage.atomicIncrementFencingToken.mockImplementation(async () => {
      order.push('incrementFencingToken');
      return 2;
    });

    // 分支 A: CONFIRMED_EXECUTED
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({ callStatus: 'pending_call', leaseExpiresAt: new Date(Date.now() + 20_000).toISOString() }),
    ]);
    reconcileMock.mockResolvedValueOnce({ verdict: 'CONFIRMED_EXECUTED', output: { ok: true } });

    const resA = await service.cancelTask(ctx, taskId);
    expect(order).toEqual(['abortTask', 'incrementFencingToken', 'reconcile']);
    expect(resA.data.cancelStage).toBe('in_execution');
    expect(resA.data.confirmedOperations).toEqual([
      { toolName: 'bpm_approve_task', stepIndex: 0, result: { ok: true } },
    ]);
    expect(resA.data.reconcileRequired).toBe(false);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'call_completed',
      expect.objectContaining({ expectedFencingToken: 2 }),
      txMock,
    );

    // 分支 B: CONFIRMED_NOT_EXECUTED 且租约已过期 -> 安全标为 cancelled
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({ callStatus: 'pending_call', leaseExpiresAt: new Date(Date.now() - 5_000).toISOString() }),
    ]);
    reconcileMock.mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' });
    const resB = await service.cancelTask(ctx, taskId);
    expect(resB.data.cancelStage).toBe('in_execution');
    expect(resB.data.reconcileRequired).toBe(false);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'cancelled',
      expect.objectContaining({ expectedFencingToken: 2 }),
      txMock,
    );

    // 分支 C: CONFIRMED_NOT_EXECUTED 但租约仍有效 -> 强制标为 reconcile_required
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({ callStatus: 'pending_call', leaseExpiresAt: new Date(Date.now() + 25_000).toISOString() }),
    ]);
    reconcileMock.mockResolvedValueOnce({ verdict: 'CONFIRMED_NOT_EXECUTED' });
    const resC = await service.cancelTask(ctx, taskId);
    expect(resC.data.cancelStage).toBe('in_execution');
    expect(resC.data.reconcileRequired).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      'ailedg_123456789012345678901',
      'reconcile_required',
      expect.objectContaining({ expectedFencingToken: 2 }),
      txMock,
    );

    // 分支 D: UNKNOWN / EXECUTING 或抛异常 -> reconcile_required
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({ callStatus: 'pending_call', leaseExpiresAt: new Date(Date.now() - 5_000).toISOString() }),
    ]);
    reconcileMock.mockRejectedValueOnce(new Error('probe network down'));
    const resD = await service.cancelTask(ctx, taskId);
    expect(resD.data.cancelStage).toBe('in_execution');
    expect(resD.data.reconcileRequired).toBe(true);
    expect(resD.message).toContain('部分在途写操作对账确认中，请勿重复操作');
  });

  it('【TC-M12-CANCEL-004】建流瞬间预置取消墓碑 (isPreCreate)、RLS 隐匿/不存在 404 拦截与属主越权阻断', async () => {
    // 场景 A: 本节点刚建流尚未落库 (内存已有归属且 getTaskRunForUpdate 返回 null) -> 登记预置墓碑并返回 pre_execution
    const preTaskId = 'aitask_precreate00000000001';
    taskRegistry.registerOwnership(preTaskId, ctx.tenantId, ctx.memberId, 'aisess_1');
    taskRegistry.createTask(preTaskId, TaskStatus.RUNNING);
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(null);
    const resA = await service.cancelTask(ctx, preTaskId, 'fast cancel');
    expect(txMock.rollback).toHaveBeenCalledTimes(1);
    expect(resA.code).toBe(ErrorCode.SUCCESS);
    expect(resA.data.cancelStage).toBe('pre_execution');
    expect(taskRegistry.hasCancelTombstone(preTaskId)).toBe(true);
    expect(taskRegistry.getTask(preTaskId).tombstone?.status).toBe(TaskStatus.CANCELLED);

    // 场景 A1: 纯内存模式下（无 taskStorage）允许提前登记预置取消墓碑 (isPreCreate)
    const memOnlySvc = new TaskCancellationService(
      undefined,
      undefined,
      taskRegistry,
      runAbortManager,
      toolRegistry,
      aggregation,
      chunkBuffer,
      eventBuffer,
    );
    const memPreId = 'aitask_mempre000000000001';
    const resMem = await memOnlySvc.cancelTask(ctx, memPreId);
    expect(resMem.data.cancelStage).toBe('pre_execution');
    expect(taskRegistry.getTask(memPreId).tombstone?.isPreCreate).toBe(true);

    // 场景 A2: 真实数据库开启时，他人任务被 PG RLS 过滤（或伪造不存在 ID）且本机无内存记录 -> 必须抛 404 且严禁写入墓碑
    const hiddenOrMissingId = 'aitask_hiddenrls0000000001';
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(null);
    await expect(
      service.cancelTask({ tenantId: 'tnt_demo', memberId: 'un_attacker_bob' }, hiddenOrMissingId),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TASK_NOT_FOUND });
    expect(taskRegistry.hasCancelTombstone(hiddenOrMissingId)).toBe(false);
    expect(taskRegistry.getTask(hiddenOrMissingId).tombstone).toBeUndefined();

    // 场景 A3: 同节点内存有 Alice 未落库任务，Bob 尝试取消 -> 403 AI_PERMISSION_DENIED 且绝不写墓碑
    const alicePreId = 'aitask_alicepre00000000001';
    taskRegistry.registerOwnership(alicePreId, 'tnt_demo', 'un_alice', 'aisess_1');
    taskRegistry.createTask(alicePreId, TaskStatus.RUNNING);
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(null);
    await expect(
      service.cancelTask({ tenantId: 'tnt_demo', memberId: 'un_bob' }, alicePreId),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });
    expect(taskRegistry.hasCancelTombstone(alicePreId)).toBe(false);

    // 场景 B: 已是终态 -> 严禁调用 transitionState 覆写
    txMock.rollback.mockClear();
    taskStorage.transitionState.mockClear();
    for (const terminal of [TaskStatus.COMPLETED, TaskStatus.CANCELLED, TaskStatus.REJECTED]) {
      taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(
        makeTask({ status: terminal, cancelStage: terminal === TaskStatus.CANCELLED ? 'in_execution' : undefined }),
      );
      const resB = await service.cancelTask(ctx, taskId);
      expect(resB.code).toBe(ErrorCode.SUCCESS);
      expect(taskStorage.transitionState).not.toHaveBeenCalled();
    }

    // 场景 C: 跨租户或跨成员越权拦截 -> 403 AI_PERMISSION_DENIED
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(
      makeTask({ tenantId: 'tnt_other', userId: 'un_charlie' }),
    );
    await expect(service.cancelTask(ctx, taskId)).rejects.toMatchObject({
      code: ErrorCode.AI_PERMISSION_DENIED,
    });
    expect(txMock.rollback).toHaveBeenCalled();
  });

  it('【TC-M12-CANCEL-005】取消与写准入共享行锁并发竞态屏障测试', async () => {
    // 使用互斥锁模拟 PostgreSQL SELECT ... FOR UPDATE 行级排他锁
    let rowLocked = false;
    const waitQueue: Array<() => void> = [];
    const acquireRowLock = async () => {
      if (!rowLocked) {
        rowLocked = true;
        return;
      }
      await new Promise<void>((resolve) => waitQueue.push(resolve));
    };
    const releaseRowLock = () => {
      const next = waitQueue.shift();
      if (next) {
        next();
      } else {
        rowLocked = false;
      }
    };

    let dbTask = makeTask({ status: TaskStatus.RUNNING, cancelRequested: false });
    const dbLedgers: AiStepLedgerRecord[] = [];

    const sharedTaskStorage: Partial<AiTaskStorageProvider> = {
      beginTransaction: async () => {
        await acquireRowLock();
        let released = false;
        return {
          txId: `tx_${Date.now()}`,
          commit: async () => {
            if (!released) {
              released = true;
              releaseRowLock();
            }
          },
          rollback: async () => {
            if (!released) {
              released = true;
              releaseRowLock();
            }
          },
        };
      },
      getTaskRunForUpdate: async () => ({ ...dbTask }),
      transitionState: async (_c, _id, _from, to, patch) => {
        dbTask = { ...dbTask, status: to, ...patch };
        return { ...dbTask };
      },
    };

    const sharedLedgerStorage: Partial<AiLedgerStorageProvider> = {
      preBindLedger: async (_c, rec) => {
        const created: AiStepLedgerRecord = { ...rec, id: 'ailedg_race_1', fencingToken: 1 };
        dbLedgers.push(created);
        return { isNew: true, ledger: created };
      },
      listWriteOperations: async () => dbLedgers.map((l) => ({ ...l })),
      atomicIncrementFencingToken: async (_c, lid) => {
        const found = dbLedgers.find((l) => l.id === lid)!;
        found.fencingToken += 1;
        return found.fencingToken;
      },
      updateLedgerStatus: async (_c, lid, status, patch) => {
        const found = dbLedgers.find((l) => l.id === lid)!;
        if (patch?.expectedFencingToken && found.fencingToken !== patch.expectedFencingToken) {
          throw new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'Stale fencing token');
        }
        found.callStatus = status;
      },
    };

    const raceTool = defineServerTool({
      name: 'bpm_approve_task',
      label: '审批',
      description: '审批',
      parameters: z.object({ docId: z.string() }),
      outputSchema: z.object({ ok: z.boolean() }),
      isWriteOperation: true,
      writeProtocol: 'external_idempotent_fencing',
      reconcile: async () => ({ verdict: 'UNKNOWN' }),
      execute: async () => ({ ok: true }),
    });
    const raceToolReg = new ServerToolRegistry();
    raceToolReg.registerTool(raceTool);

    const idempSvc = new IdempotencyService(
      sharedLedgerStorage as AiLedgerStorageProvider,
      sharedTaskStorage as AiTaskStorageProvider,
    );
    const cancelSvc = new TaskCancellationService(
      sharedTaskStorage as AiTaskStorageProvider,
      sharedLedgerStorage as AiLedgerStorageProvider,
      new TaskRegistryService(),
      new RunAbortManager(),
      raceToolReg,
    );

    // 顺序 1: cancelTask 先拿锁并提交 CANCELLED -> 写准入必须被拒绝且写执行 0 次
    const exec1 = vi.fn(async () => ({ ok: true }));
    const pCancel1 = cancelSvc.cancelTask(ctx, taskId);
    const pWrite1 = idempSvc.executeWithIdempotencyLedger(
      ctx,
      taskId,
      0,
      0,
      raceTool,
      { docId: 'D1' },
      exec1,
    );
    const [cancelRes1, writeOutcome1] = await Promise.allSettled([pCancel1, pWrite1]);
    expect(cancelRes1.status).toBe('fulfilled');
    expect((cancelRes1 as PromiseFulfilledResult<any>).value.data.cancelStage).toBe('pre_execution');
    expect(writeOutcome1.status).toBe('rejected');
    expect((writeOutcome1 as PromiseRejectedResult).reason.hardGate).toBe(true);
    expect(exec1).not.toHaveBeenCalled();

    // 顺序 2: 写准入先拿锁插入 pending_call 并提交 -> cancelTask 必观测到账本并判为 in_execution 且递增 fencing_token
    dbTask = makeTask({ status: TaskStatus.RUNNING, cancelRequested: false });
    dbLedgers.length = 0;

    const pWrite2 = idempSvc.executeWithIdempotencyLedger(
      ctx,
      taskId,
      0,
      0,
      raceTool,
      { docId: 'D2' },
      async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true };
      },
    );
    const pCancel2 = cancelSvc.cancelTask(ctx, taskId);
    const [writeOutcome2, cancelRes2] = await Promise.allSettled([pWrite2, pCancel2]);
    expect(cancelRes2.status).toBe('fulfilled');
    expect((cancelRes2 as PromiseFulfilledResult<any>).value.data.cancelStage).toBe('in_execution');
    expect(dbLedgers[0].fencingToken).toBe(2);
    // 迟到的旧写入回填必定因 fencing_token 失效被拒，绝不会无保护覆盖
    expect(writeOutcome2.status).toBe('rejected');
  });

  it('【TC-M12-CANCEL-006】取消分支全覆盖 (actionTicket, auditService, reconcile_required, lease expired unknown, string reconErr, missing reconcile manifest, no ledgerStorage)', async () => {
    const mockActionTicketService = {
      revokeTaskTickets: vi.fn(),
    } as any;
    const mockAuditService = {
      recordBestEffort: vi.fn(async () => undefined),
    } as any;

    const fullService = new TaskCancellationService(
      taskStorage as unknown as AiTaskStorageProvider,
      ledgerStorage as unknown as AiLedgerStorageProvider,
      taskRegistry,
      runAbortManager,
      toolRegistry,
      aggregation,
      chunkBuffer,
      eventBuffer,
      new TaskStateService(taskStorage as unknown as AiTaskStorageProvider, taskRegistry),
      mockActionTicketService,
      mockAuditService,
    );

    // 1. Pre-execution with actionTicketService injected (lines 101)
    const preTaskId = 'aitask_pre_ticket_1';
    taskRegistry.registerOwnership(preTaskId, ctx.tenantId, ctx.memberId, 'aisess_1');
    taskRegistry.createTask(preTaskId, TaskStatus.RUNNING);
    taskStorage.getTaskRunForUpdate.mockResolvedValueOnce(null);
    const preRes = await fullService.cancelTask(ctx, preTaskId);
    expect(preRes.data.cancelStage).toBe('pre_execution');
    expect(mockActionTicketService.revokeTaskTickets).toHaveBeenCalledWith(preTaskId, 'TASK_CANCELLED');

    // 2. In-execution with existing reconcile_required in writeRecords (line 181) and default reason (line 319)
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({ callStatus: 'reconcile_required' }),
    ]);
    const reconReqRes = await fullService.cancelTask(ctx, taskId); // no reason passed
    expect(reconReqRes.data.reconcileRequired).toBe(true);
    expect(mockAuditService.recordBestEffort).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        inputSnapshot: expect.objectContaining({ reason: 'User explicit cancel' }),
      }),
    );
    expect(mockActionTicketService.revokeTaskTickets).toHaveBeenCalledWith(taskId, 'TASK_CANCELLED');

    // 3. In-flight pending call with expired lease and UNKNOWN verdict (line 243)
    let reconcileFn: ((...args: any[]) => any) | undefined = async () => ({ verdict: 'UNKNOWN' });
    toolRegistry.registerTool(
      defineServerTool({
        name: 'tool_recon_test',
        label: 'Recon Test',
        description: 'Tool for recon test',
        parameters: z.object({}),
        outputSchema: z.object({}),
        isWriteOperation: true,
        writeProtocol: 'external_idempotent_fencing',
        reconcile: async (...args) => (reconcileFn ? reconcileFn(...args) : ({ verdict: 'UNKNOWN' } as any)),
        execute: async () => ({}),
      }),
    );

    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({
        toolName: 'tool_recon_test',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    ]);
    ledgerStorage.atomicIncrementFencingToken.mockResolvedValueOnce(3);
    const resUnknown = await fullService.cancelTask(ctx, taskId, 'cancel unknown');
    expect(resUnknown.data.reconcileRequired).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      expect.any(String),
      'reconcile_required',
      expect.objectContaining({
        errorInfo: { message: 'In-flight write status unknown' },
      }),
      txMock,
    );

    // 4. In-flight pending call with reconcile throwing non-Error string (line 258)
    reconcileFn = async () => {
      throw 'string reconcile failure';
    };
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({
        toolName: 'tool_recon_test',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    ]);
    ledgerStorage.atomicIncrementFencingToken.mockResolvedValueOnce(4);
    const resStringErr = await fullService.cancelTask(ctx, taskId, 'cancel string err');
    expect(resStringErr.data.reconcileRequired).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      expect.any(String),
      'reconcile_required',
      expect.objectContaining({
        errorInfo: { message: 'Reconcile probe failed during cancel' },
      }),
      txMock,
    );

    // 5. Tool without reconcile manifest or not found (lines 267-277)
    ledgerStorage.listWriteOperations.mockResolvedValueOnce([
      makeLedger({
        toolName: 'tool_not_registered',
        callStatus: 'pending_call',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      }),
    ]);
    ledgerStorage.atomicIncrementFencingToken.mockResolvedValueOnce(5);
    const resNoRecon = await fullService.cancelTask(ctx, taskId, 'cancel no recon');
    expect(resNoRecon.data.reconcileRequired).toBe(true);
    expect(ledgerStorage.updateLedgerStatus).toHaveBeenLastCalledWith(
      ctx,
      expect.any(String),
      'reconcile_required',
      expect.objectContaining({ expectedFencingToken: 5 }),
      txMock,
    );

    // 6. Service with taskStorage but without ledgerStorage (line 161)
    const noLedgerSvc = new TaskCancellationService(
      taskStorage as unknown as AiTaskStorageProvider,
      undefined, // no ledgerStorage
      taskRegistry,
      runAbortManager,
      toolRegistry,
      aggregation,
      chunkBuffer,
      eventBuffer,
      new TaskStateService(taskStorage as unknown as AiTaskStorageProvider, taskRegistry),
    );
    const resNoLedger = await noLedgerSvc.cancelTask(ctx, taskId, 'no ledger');
    expect(resNoLedger.data.cancelStage).toBe('pre_execution');
  });
});
