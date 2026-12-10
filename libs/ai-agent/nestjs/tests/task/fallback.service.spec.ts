import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  TaskStatus,
  defineServerTool,
  type AiFallbackProvider,
  type AiLedgerStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import { z } from 'zod';
import { TaskFallbackService } from '../../src/task/fallback.service';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';

describe('M14 TaskFallbackService & 多步阻断单测', () => {
  const ctx = { tenantId: 'tnt_demo', memberId: 'un_alice', accountId: 'acc_1' };

  let runAbortManager: RunAbortManager;
  let taskRegistry: TaskRegistryService;
  let fallbackProvider: AiFallbackProvider;
  let ledgerStorage: AiLedgerStorageProvider;
  let service: TaskFallbackService;

  beforeEach(() => {
    runAbortManager = new RunAbortManager();
    taskRegistry = new TaskRegistryService();
    fallbackProvider = {
      failTaskAndCreateInterventionTicket: vi.fn(async (_c, params) => ({
        ticket: {
          id: 'aiint_ticket001',
          tenantId: ctx.tenantId,
          taskRunId: params.taskId,
          sessionId: params.sessionId || null,
          memberId: ctx.memberId,
          failedStepIndex: params.failedStepIndex,
          failedToolName: params.failedToolName || null,
          errorCode: String(params.errorCode || ''),
          errorMessage: params.errorMessage,
          completedStepsSummary: params.fallbackCompletedSteps || [],
          completedStepsCount: (params.fallbackCompletedSteps || []).length,
          status: 'PENDING',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        created: true,
        completedStepsCount: (params.fallbackCompletedSteps || []).length,
        interventionUrl: '/ai-agent/interventions?id=aiint_ticket001',
      })),
      createInterventionTicket: vi.fn(),
      notifyInterventionUrgent: vi.fn(async () => undefined),
    };
    ledgerStorage = {
      preBindLedger: vi.fn(),
      getLedger: vi.fn(),
      getLedgerByIdempotencyKey: vi.fn(),
      hasAnyWriteOperations: vi.fn(async () => true),
      listWriteOperations: vi.fn(async () => [
        {
          id: 'ailedg_step1',
          taskRunId: 'aitask_step_block_1',
          tenantId: ctx.tenantId,
          stepIndex: 1,
          callIndex: 0,
          toolName: 'create_leave_request',
          idempotencyKey: 'k1',
          writeProtocol: 'intra_db_transaction',
          callStatus: 'call_completed',
          fencingToken: 1,
          inputArgs: { days: 3 },
          outputResult: { id: 'leave_101' },
          completedAt: new Date().toISOString(),
        },
      ]),
      atomicIncrementFencingToken: vi.fn(),
      updateLedgerStatus: vi.fn(),
      atomicTakeoverLease: vi.fn(),
    };
    service = new TaskFallbackService(
      fallbackProvider,
      undefined,
      ledgerStorage,
      runAbortManager,
      taskRegistry,
    );
  });

  it('1. 错误分级：瞬态 429/503 允许重试且不触发人工接管（无前序写）', () => {
    const res429 = service.classifyError(
      new BusinessException(ErrorCode.RATE_LIMIT_EXCEEDED, 'Too many requests'),
      { completedWriteStepsCount: 0, isWriteOperation: true },
    );
    expect(res429.severity).toBe('RETRYABLE');
    expect(res429.shouldTriggerFallback).toBe(false);
  });

  it('2. 错误分级：前置安全门禁 (10006/10401) 无前序写操作时不误触发工单', () => {
    const resGate = service.classifyError(
      new BusinessException(ErrorCode.AI_HUMAN_ONLY_ACTION, 'Human only'),
      { completedWriteStepsCount: 0, isWriteOperation: true },
    );
    expect(resGate.isPreExecutionGate).toBe(true);
    expect(resGate.shouldTriggerFallback).toBe(false);
  });

  it('3. 错误分级：存在已完成写步骤时遇到 422/409 或重试耗尽立即触发人工接管阻断', () => {
    const fatalWrite = service.classifyError(
      new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'Balance conflict'),
      { completedWriteStepsCount: 1, isWriteOperation: true },
    );
    expect(fatalWrite.severity).toBe('FATAL');
    expect(fatalWrite.shouldTriggerFallback).toBe(true);

    const retryExhausted = service.classifyError(
      { code: ErrorCode.RATE_LIMIT_EXCEEDED, message: 'Rate limited', retryable: true },
      { completedWriteStepsCount: 1, repairExhausted: true },
    );
    expect(retryExhausted.shouldTriggerFallback).toBe(true);
  });

  it('4. 熔断阻断验证：executeFallbackBlock 中断信号后，步骤 N+1 在物理上零执行且触发站内推送', async () => {
    const taskId = 'aitask_step_block_1';
    const record = taskRegistry.createTask(taskId);
    const abortCtx = runAbortManager.startRun({
      taskId,
      abortController: record.abortController,
    });

    const stepNPlusOneSpy = vi.fn(async () => ({ ok: true }));
    const toolRegistry = new ServerToolRegistry();
    toolRegistry.registerTool(
      defineServerTool({
        name: 'step_n_plus_one_write',
        label: 'Step N+1 Write',
        description: 'Should never run after block',
        executionMode: ExecutionMode.AUTONOMOUS,
        isWriteOperation: true,
        writeProtocol: 'intra_db_transaction',
        parameters: z.object({ id: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const }),
        execute: stepNPlusOneSpy,
      }),
    );

    const fbRes = await service.executeFallbackBlock(ctx, {
      taskId,
      sessionId: 'aisess_1',
      failedStepIndex: 2,
      failedToolName: 'deduct_inventory',
      errorCode: ErrorCode.AI_TOOL_EXECUTION_FAILED,
      errorMessage: 'Insufficient stock for SKU-001',
      record,
    });

    expect(fbRes.ticketId).toBe('aiint_ticket001');
    expect(fbRes.completedStepsCount).toBe(1);
    expect(fbRes.chunk.type).toBe('task_failed_blocked');
    expect(fbRes.chunk.interventionUrl).toContain('aiint_ticket001');
    expect(abortCtx.abortSignal.aborted).toBe(true);
    expect(record.data.fallbackBlocked).toBe(true);
    expect(record.status).toBe(TaskStatus.FAILED);
    expect(fallbackProvider.failTaskAndCreateInterventionTicket).toHaveBeenCalledTimes(1);
    expect(fallbackProvider.notifyInterventionUrgent).toHaveBeenCalledTimes(1);

    // 物理校验：步骤 N+1 工具携带该任务信号尝试执行时必须直接抛 AbortError，底层 execute 回调 0 次调用
    await expect(
      toolRegistry.executeTool(
        'step_n_plus_one_write',
        { id: '1' },
        {
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          taskId,
          abortSignal: abortCtx.abortSignal,
        },
      ),
    ).rejects.toThrow();
    expect(stepNPlusOneSpy).not.toHaveBeenCalled();
  });

  it('5. classifyError 全分支边界覆盖 (cause.code, details.code, statusCode, response.status, string, null, write_fatal, multi_step_exhausted)', () => {
    // 1. cause.code & statusCode
    const resCause = service.classifyError({ cause: { code: ErrorCode.RATE_LIMIT_EXCEEDED }, statusCode: 429 });
    expect(resCause.severity).toBe('RETRYABLE');

    // 2. details.code & response.status
    const resDetails = service.classifyError({ details: { code: ErrorCode.RATE_LIMIT_EXCEEDED }, response: { status: 502 } });
    expect(resDetails.severity).toBe('RETRYABLE');

    // 3. raw string error
    const resStr = service.classifyError('raw string failed');
    expect(resStr.errorMessage).toBe('raw string failed');

    // 4. null error
    const resNull = service.classifyError(null);
    expect(resNull.errorMessage).toBe('Task execution failed');

    // 5. validation repairExhausted
    const resValExhausted = service.classifyError(
      { code: ErrorCode.AI_TOOL_VALIDATION_FAILED },
      { repairExhausted: true, completedWriteStepsCount: 1 },
    );
    expect(resValExhausted.shouldTriggerFallback).toBe(true);

    // 6. write_tool_fatal_failure: write op + fatal severity (line 171)
    const resWriteFatal = service.classifyError(
      new Error('write tool failed catastrophically'),
      { isWriteOperation: true, completedWriteStepsCount: 0 },
    );
    expect(resWriteFatal.shouldTriggerFallback).toBe(true);
    expect(resWriteFatal.reason).toBe('write_tool_fatal_failure');

    // 7. multi_step_repair_exhausted: non-write op + completedStepsCount > 0 + repairExhausted (line 174)
    const resMultiExhausted = service.classifyError(
      new Error('read tool failed after writes'),
      { isWriteOperation: false, completedWriteStepsCount: 0, completedStepsCount: 2, repairExhausted: true },
    );
    expect(resMultiExhausted.shouldTriggerFallback).toBe(true);
    expect(resMultiExhausted.reason).toBe('multi_step_repair_exhausted');
  });

  it('6. executeFallbackBlock 边界分支 (notifyInterventionUrgent 失败, skipped ticket, taskStorage 兜底, 内存账本快照, hasCompletedWriteOperations)', async () => {
    // 1. notifyInterventionUrgent 抛出 string 异常 -> 记录 warn (notifyErr string fallback)
    (fallbackProvider.notifyInterventionUrgent as any).mockRejectedValueOnce('urgent notify string error');
    const record1 = taskRegistry.createTask('aitask_notify_err');
    const res1 = await service.executeFallbackBlock(ctx, {
      taskId: 'aitask_notify_err',
      failedStepIndex: 1,
      errorMessage: 'error 1',
      record: record1,
      error: new Error('explicit Error instance'), // line 207 truthy branch
    });
    expect(res1.ticketId).toBe('aiint_ticket001');

    // 2. fallbackProvider 返回 skipped
    (fallbackProvider.failTaskAndCreateInterventionTicket as any).mockResolvedValueOnce({
      skipped: true,
      ticket: null,
      created: false,
      completedStepsCount: 0,
      interventionUrl: '',
    });
    const record2 = taskRegistry.createTask('aitask_skipped');
    const res2 = await service.executeFallbackBlock(ctx, {
      taskId: 'aitask_skipped',
      failedStepIndex: 1,
      errorMessage: 'skipped err',
      record: record2,
    });
    expect(res2.skipped).toBe(true);
    expect(res2.created).toBe(false);

    // 3. 无 fallbackProvider 时的默认 taskStorage & aiAuditService 兜底路径 (with numeric errorCode)
    const mockTaskStorage = {
      transitionState: vi.fn(async () => undefined),
    };
    const mockAudit = {
      recordBestEffort: vi.fn(async () => undefined),
    };
    const localService = new TaskFallbackService(
      undefined,
      mockTaskStorage as any,
      ledgerStorage,
      runAbortManager,
      taskRegistry,
      mockAudit as any,
    );
    const record3 = taskRegistry.createTask('aitask_no_provider');
    const res3 = await localService.executeFallbackBlock(ctx, {
      taskId: 'aitask_no_provider',
      failedStepIndex: 1,
      record: record3,
      errorCode: 10400, // line 287 truthy branch
    });
    expect(res3.created).toBe(true);
    expect(mockTaskStorage.transitionState).toHaveBeenCalledTimes(1);
    expect(mockAudit.recordBestEffort).toHaveBeenCalledTimes(1);

    // 4. taskStorage.transitionState 抛异常被 catch
    mockTaskStorage.transitionState.mockRejectedValueOnce(new Error('storage transition fail'));
    const record3b = taskRegistry.createTask('aitask_storage_err');
    await expect(
      localService.executeFallbackBlock(ctx, {
        taskId: 'aitask_storage_err',
        failedStepIndex: 1,
        record: record3b,
      }),
    ).resolves.toBeDefined();

    // 5. abortTask throwing & abortController throwing (lines 213, 218)
    vi.spyOn(runAbortManager, 'abortTask').mockImplementationOnce(() => {
      throw new Error('abortTask failed');
    });
    const throwAbortRecord = taskRegistry.createTask('aitask_throw_abort');
    throwAbortRecord.abortController = {
      signal: { aborted: false },
      abort: () => {
        throw new Error('abort() threw');
      },
    } as any;
    await expect(
      service.executeFallbackBlock(ctx, {
        taskId: 'aitask_throw_abort',
        failedStepIndex: 1,
        record: throwAbortRecord,
      }),
    ).resolves.toBeDefined();

    // 6. fallbackProvider without interventionUrl (line 255 fallback)
    (fallbackProvider.failTaskAndCreateInterventionTicket as any).mockResolvedValueOnce({
      ticket: { id: 'ticket_no_url' },
      created: true,
      completedStepsCount: 1,
      interventionUrl: '',
    });
    const recordNoUrl = taskRegistry.createTask('aitask_no_url');
    const resNoUrl = await service.executeFallbackBlock(ctx, {
      taskId: 'aitask_no_url',
      failedStepIndex: 1,
      record: recordNoUrl,
    });
    expect(resNoUrl.interventionUrl).toBe('/ai-agent/interventions?id=ticket_no_url');

    // 7. collectCompletedSteps: ledgerStorage.listWriteOperations string error + 内存 stepServerResults 兜底快照 without toolCallId and stepCount
    (ledgerStorage.listWriteOperations as any).mockRejectedValueOnce('string error from ledger storage');
    const record4 = taskRegistry.createTask('aitask_mem_snapshot');
    record4.data = {
      stepServerResults: [
        null,
        { isError: true },
        { succeeded: false },
        { isWriteOperation: false },
        {
          toolName: 'mem_write_tool_synthetic',
          isWriteOperation: true,
          args: { a: 1 },
          result: { ok: true },
        },
      ],
    };
    const steps = await (service as any).collectCompletedSteps(ctx, 'aitask_mem_snapshot', record4);
    expect(steps).toHaveLength(1);
    expect(steps[0].ledgerId).toBe('step_1_4');
    expect(steps[0].toolName).toBe('mem_write_tool_synthetic');

    // 8. hasCompletedWriteOperations (lines 348-354)
    const count = await service.hasCompletedWriteOperations(ctx, 'aitask_has_writes', record4);
    expect(count).toBe(1);
  });
});
