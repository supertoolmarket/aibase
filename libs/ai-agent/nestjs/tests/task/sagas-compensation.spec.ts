import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  ExecutionMode,
  TaskStatus,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type ServerToolManifest,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import {
  SagasCoordinator,
  isTransientCompensationError,
  withTimeout,
} from '../../src/task/sagas.coordinator';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';

describe('M27 分布式 Sagas 逆向补偿协调器与自动化回滚评测 ([REQ-03-11], [REQ-09-02B])', () => {
  const ctx: AiStorageRequestContext = { tenantId: 't_saga', memberId: 'u_saga' };

  let registry: ServerToolRegistry;
  let runAbortManager: RunAbortManager;
  let ledgers: AiStepLedgerRecord[];
  let ledgerStorage: any;
  let taskStorage: any;
  let taskFallbackService: any;
  let auditService: any;
  let coordinator: SagasCoordinator;

  // 真实内存业务库状态
  let budgetBalance: number;
  let budgetFrozen: number;
  let purchaseDrafts: Map<string, { id: string; amount: number }>;
  let compensationOrder: string[];

  const makeLedger = (
    id: string,
    stepIndex: number,
    toolName: string,
    inputArgs: Record<string, any>,
    outputResult: any,
    callStatus: AiStepLedgerRecord['callStatus'] = 'call_completed',
  ): AiStepLedgerRecord => ({
    id,
    taskRunId: 'task_saga_1',
    tenantId: ctx.tenantId,
    stepIndex,
    callIndex: 0,
    toolName,
    idempotencyKey: `idem_${id}`,
    writeProtocol: 'intra_db_transaction',
    callStatus,
    inputArgs,
    outputResult,
    createdAt: new Date(1_700_000_000_000 + stepIndex * 1000).toISOString(),
    updatedAt: new Date(1_700_000_000_000 + stepIndex * 1000).toISOString(),
  });

  const registerTool = (
    name: string,
    compensate?: ServerToolManifest['compensate'],
    opts?: { maxRetries?: number; timeoutMs?: number },
  ) => {
    registry.registerTool({
      name,
      label: name,
      description: name,
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      isWriteOperation: true,
      writeProtocol: 'intra_db_transaction',
      parameters: z.object({}).passthrough(),
      outputSchema: z.any(),
      reconcile: async () => ({ verdict: 'CONFIRMED_EXECUTED' }),
      execute: async () => ({ ok: true }),
      ...(compensate ? { compensate } : {}),
      ...(opts?.maxRetries !== undefined ? { compensationMaxRetries: opts.maxRetries } : {}),
      ...(opts?.timeoutMs !== undefined ? { compensationTimeoutMs: opts.timeoutMs } : {}),
    });
  };

  beforeEach(() => {
    registry = new ServerToolRegistry();
    runAbortManager = new RunAbortManager();
    ledgers = [];
    budgetBalance = 10_000;
    budgetFrozen = 0;
    purchaseDrafts = new Map();
    compensationOrder = [];

    ledgerStorage = {
      listWriteOperations: vi.fn(async () => ledgers.map((l) => ({ ...l }))),
      updateLedgerStatus: vi.fn(async (_c: any, ledgerId: string, status: any, extra?: any) => {
        const target = ledgers.find((l) => l.id === ledgerId);
        if (target) {
          target.callStatus = status;
          if (extra?.outputResult) target.outputResult = extra.outputResult;
        }
        return target;
      }),
    };
    taskStorage = {
      transitionState: vi.fn(async () => undefined),
    };
    taskFallbackService = {
      executeFallbackBlock: vi.fn(async (_c: any, p: any) => ({
        ticketId: 'aiint_saga_fallback_1',
        created: true,
        completedStepsCount: 1,
        interventionUrl: '/ai-agent/interventions?id=aiint_saga_fallback_1',
        chunk: { type: 'task_failed_blocked', ticketId: 'aiint_saga_fallback_1' },
        payload: p,
      })),
    };
    auditService = {
      recordBestEffort: vi.fn(async () => undefined),
    };

    coordinator = new SagasCoordinator(
      registry,
      ledgerStorage,
      taskStorage,
      taskFallbackService,
      runAbortManager,
      auditService,
    );
  });

  it('1. 3 步复合写工具链第 3 步抛错 -> 严格逆序回滚且业务库零残留（不建工单）', async () => {
    // 模拟 Step 1 & Step 2 已物理生效
    budgetBalance -= 5000;
    budgetFrozen += 5000;
    purchaseDrafts.set('draft_001', { id: 'draft_001', amount: 5000 });

    registerTool('reserve_budget', async (input) => {
      compensationOrder.push('reserve_budget');
      budgetBalance += input.originalArgs.amount;
      budgetFrozen -= input.originalArgs.amount;
      return { released: input.originalArgs.amount };
    });
    registerTool('create_purchase_draft', async (input) => {
      compensationOrder.push('create_purchase_draft');
      purchaseDrafts.delete(input.originalResult.draftId);
      return { deletedDraftId: input.originalResult.draftId };
    });

    ledgers.push(
      makeLedger('ldg_1', 1, 'reserve_budget', { amount: 5000 }, { frozen: 5000 }),
      makeLedger('ldg_2', 2, 'create_purchase_draft', { title: '采购申请' }, { draftId: 'draft_001' }),
    );

    const report = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      sessionId: 'sess_1',
      failedStepIndex: 3,
      failedToolName: 'submit_erp_order',
      errorMessage: 'ERP 500 Fatal Error',
    });

    expect(report.outcome).toBe('COMPENSATED');
    expect(compensationOrder).toEqual(['create_purchase_draft', 'reserve_budget']);
    expect(budgetBalance).toBe(10_000);
    expect(budgetFrozen).toBe(0);
    expect(purchaseDrafts.size).toBe(0);
    expect(ledgers.every((l) => l.callStatus === 'compensated')).toBe(true);
    expect(taskFallbackService.executeFallbackBlock).not.toHaveBeenCalled();
    expect(taskStorage.transitionState).toHaveBeenCalledWith(
      ctx,
      'task_saga_1',
      [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
      TaskStatus.FAILED,
      expect.objectContaining({ metadata: expect.objectContaining({ sagaCompensation: report }) }),
    );
    expect(auditService.recordBestEffort).toHaveBeenCalledTimes(3);
  });

  it('2. 前置步骤缺少 compensate 钩子 -> 先回滚可回滚步骤并自动级联降级生成人工待办工单', async () => {
    budgetBalance -= 3000;
    registerTool('reserve_budget', async (input) => {
      compensationOrder.push('reserve_budget');
      budgetBalance += input.originalArgs.amount;
    });
    registerTool('legacy_write_without_hook');

    ledgers.push(
      makeLedger('ldg_1', 1, 'reserve_budget', { amount: 3000 }, {}),
      makeLedger('ldg_2', 2, 'legacy_write_without_hook', {}, {}),
    );

    const report = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 3,
      failedToolName: 'step3',
      errorMessage: 'Step 3 failed',
    });

    expect(report.outcome).toBe('ESCALATED_TO_FALLBACK');
    expect(compensationOrder).toEqual(['reserve_budget']);
    expect(budgetBalance).toBe(10_000);
    expect(report.steps.find((s) => s.toolName === 'legacy_write_without_hook')?.status).toBe(
      'missing_handler',
    );
    expect(report.fallbackTicketId).toBe('aiint_saga_fallback_1');
    expect(taskFallbackService.executeFallbackBlock).toHaveBeenCalledTimes(1);
  });

  it('3a. 补偿钩子遇 ETIMEDOUT 瞬态抖动自动重试后自愈成功', async () => {
    let calls = 0;
    registerTool(
      'flaky_step',
      async () => {
        calls += 1;
        if (calls === 1) {
          const err: any = new Error('ETIMEDOUT');
          err.code = 'ETIMEDOUT';
          throw err;
        }
        return { ok: true };
      },
      { maxRetries: 2 },
    );
    ledgers.push(makeLedger('ldg_flaky', 1, 'flaky_step', {}, {}));

    const report = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 2,
      errorMessage: 'Downstream error',
    });

    expect(report.outcome).toBe('COMPENSATED');
    expect(report.steps[0].attempts).toBe(2);
    expect(ledgers[0].callStatus).toBe('compensated');
  });

  it('3b. 补偿钩子彻底失败 -> 账本置 compensation_failed 并自动级联生成人工干预工单', async () => {
    registerTool(
      'broken_comp_step',
      async () => {
        throw new Error('500 Permanent Compensation Error');
      },
      { maxRetries: 1 },
    );
    ledgers.push(makeLedger('ldg_broken', 1, 'broken_comp_step', {}, {}));

    const report = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 2,
      errorMessage: 'Downstream error',
    });

    expect(report.outcome).toBe('ESCALATED_TO_FALLBACK');
    expect(ledgers[0].callStatus).toBe('compensation_failed');
    expect(report.fallbackTicketId).toBe('aiint_saga_fallback_1');
    expect(taskFallbackService.executeFallbackBlock).toHaveBeenCalledTimes(1);
  });

  it('4. 补偿幂等性防重：同一 taskId 二次触发补偿时跳过已 compensated 步骤', async () => {
    let execCount = 0;
    registerTool('idempotent_step', async () => {
      execCount += 1;
    });
    ledgers.push(makeLedger('ldg_idem', 1, 'idempotent_step', {}, {}));

    const first = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 2,
    });
    expect(first.outcome).toBe('COMPENSATED');
    expect(execCount).toBe(1);

    const second = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 2,
    });
    expect(second.outcome).toBe('COMPENSATED');
    expect(execCount).toBe(1);
    expect(second.steps[0].status).toBe('already_compensated');
  });

  it('5 & 6. 仅对 call_completed 写步骤补偿（忽略 call_failed/cancelled），并在补偿前调用 RunAbortManager.abortTask 阻断后续步骤', async () => {
    const abortSpy = vi.spyOn(runAbortManager, 'abortTask');
    registerTool('done_write', async () => {
      compensationOrder.push('done_write');
    });
    registerTool('failed_write', async () => {
      compensationOrder.push('failed_write');
    });

    ledgers.push(
      makeLedger('ldg_done', 1, 'done_write', {}, {}, 'call_completed'),
      makeLedger('ldg_fail', 2, 'failed_write', {}, {}, 'call_failed'),
      makeLedger('ldg_cancel', 3, 'failed_write', {}, {}, 'cancelled'),
    );

    const report = await coordinator.compensateTask(ctx, {
      taskId: 'task_saga_1',
      failedStepIndex: 4,
      errorMessage: 'Step 4 fatal',
    });

    expect(abortSpy).toHaveBeenCalledWith('task_saga_1', 'error', expect.any(Error));
    expect(compensationOrder).toEqual(['done_write']);
    expect(report.totalCompletedWriteSteps).toBe(1);
    expect(report.outcome).toBe('COMPENSATED');
  });

  it('7. SagasCoordinator 边界分支全覆盖 (isTransientCompensationError, withTimeout, NO_WRITES, override, primitiveResult, transitionState error)', async () => {
    // 1. isTransientCompensationError 分支
    expect(isTransientCompensationError(null)).toBe(false);
    expect(isTransientCompensationError('')).toBe(false); // empty string msg
    expect(isTransientCompensationError({ retryable: true })).toBe(true);
    expect(isTransientCompensationError({ cause: { code: 'ECONNRESET' } })).toBe(true);
    expect(isTransientCompensationError({ statusCode: 504 })).toBe(true);
    expect(isTransientCompensationError('network timeout')).toBe(true);
    expect(isTransientCompensationError(new Error('unrelated error'))).toBe(false);

    // 2. withTimeout 超时拒绝
    await expect(withTimeout(new Promise(() => {}), 15, 'test_to')).rejects.toMatchObject({ code: 'ETIMEDOUT' });

    // 3. candidates.length === 0 -> NO_WRITES
    const emptyReport = await coordinator.compensateTask(ctx, {
      taskId: 'task_empty_saga',
      failedStepIndex: 1,
    });
    expect(emptyReport.outcome).toBe('NO_WRITES');

    // 4. completedStepsOverride + record.abortController + abort exceptions (lines 111, 116)
    vi.spyOn(runAbortManager, 'abortTask').mockImplementationOnce(() => {
      throw new Error('abortTask fail');
    });
    const abortCtrl = {
      signal: { aborted: false },
      abort: () => {
        throw new Error('abort fail');
      },
    } as any;
    const overrideEmpty = await coordinator.compensateTask(ctx, {
      taskId: 'task_override_empty',
      failedStepIndex: 1,
      completedStepsOverride: [],
      record: { abortController: abortCtrl },
    });
    expect(overrideEmpty.outcome).toBe('NO_WRITES');

    // 5. compensateHandlersOverride + non-object outputResult (line 258) + undefined inputArgs + 排序分支
    const handlerOverrideSpy = vi.fn(async () => ({ ok: true }));
    const ldg1 = makeLedger('ldg_prim_1', 1, 'prim_tool', undefined as any, 'primitive_result', 'call_completed');
    (ldg1 as any).callIndex = undefined;
    (ldg1 as any).createdAt = undefined; // line 132 fallback 0
    const ldg2 = makeLedger('ldg_prim_2', 1, 'prim_tool', undefined as any, 'primitive_result_2', 'call_completed');
    (ldg2 as any).callIndex = undefined;
    (ldg2 as any).createdAt = '2026-01-01T00:01:00.000Z';
    const ldg3 = makeLedger('ldg_prim_3', 2, 'prim_tool', undefined as any, 'primitive_result_3', 'call_completed');
    (ldg3 as any).callIndex = 0;
    (ldg3 as any).createdAt = '2026-01-01T00:02:00.000Z';

    const overrideStepReport = await coordinator.compensateTask(ctx, {
      taskId: 'task_override_step',
      failedStepIndex: 3,
      completedStepsOverride: [ldg1, ldg2, ldg3],
      compensateHandlersOverride: {
        prim_tool: {
          handler: handlerOverrideSpy,
          timeoutMs: 1000,
          maxRetries: 1,
        },
      },
      errorCode: 10500, // numeric errorCode
      recoveryContext: {
        lastAssistantMessageId: 'asst_1',
        model: 'deepseek-chat',
        streamEpoch: 1,
        // customContext undefined (line 368 fallback)
      } as any,
    });
    expect(overrideStepReport.outcome).toBe('COMPENSATED');
    expect(handlerOverrideSpy).toHaveBeenCalledTimes(3);

    // 6. transitionState string error catch (line 397)
    taskStorage.transitionState.mockRejectedValueOnce('string transition error');
    const transErrReport = await coordinator.compensateTask(ctx, {
      taskId: 'task_trans_err',
      failedStepIndex: 2,
      completedStepsOverride: [ldg1],
      compensateHandlersOverride: {
        prim_tool: { handler: async () => ({}) },
      },
    });
    expect(transErrReport.outcome).toBe('COMPENSATED');

    // 7. compensation failure with string error & empty error object (line 299) & undefined errorMessage (line 359)
    const failStepLdg1 = makeLedger('ldg_fail_str', 1, 'fail_str_tool', {}, {}, 'call_completed');
    const failStepLdg2 = makeLedger('ldg_fail_obj', 2, 'fail_obj_tool', {}, {}, 'call_completed');
    const cascadeReport = await coordinator.compensateTask(ctx, {
      taskId: 'task_cascade_err_types',
      failedStepIndex: 3,
      completedStepsOverride: [failStepLdg1, failStepLdg2],
      recoveryContext: {
        lastAssistantMessageId: 'asst_custom',
        model: 'deepseek-chat',
        streamEpoch: 1,
        customContext: { customReason: 'unit_test' },
      },
      compensateHandlersOverride: {
        fail_str_tool: {
          handler: async () => {
            throw 'string comp error';
          },
          maxRetries: 0,
        },
        fail_obj_tool: {
          handler: async () => {
            throw {}; // object with no message
          },
          maxRetries: 0,
        },
      },
      // errorMessage undefined
    });
    expect(cascadeReport.outcome).toBe('ESCALATED_TO_FALLBACK');
    expect(cascadeReport.steps.some((s) => s.errorMessage === 'string comp error')).toBe(true);
    expect(cascadeReport.steps.some((s) => s.errorMessage === 'Compensation failed')).toBe(true);

    // 8. Sorting branches: same stepIndex, different callIndex, and same callIndex with createdAt
    const sortLdg0 = { ...makeLedger('s0', 1, 'prim_tool', {}, {}, 'call_completed'), callIndex: 1, createdAt: undefined };
    const sortLdg1 = { ...makeLedger('s1', 1, 'prim_tool', {}, {}, 'call_completed'), callIndex: 1, createdAt: undefined };
    const sortLdg2 = { ...makeLedger('s2', 1, 'prim_tool', {}, {}, 'call_completed'), callIndex: 2, createdAt: undefined };
    const sortLdg3 = { ...makeLedger('s3', 1, 'prim_tool', {}, {}, 'call_completed'), callIndex: 1, createdAt: '2026-01-02T00:00:00Z' };
    const sortLdg4 = { ...makeLedger('s4', 1, 'prim_tool', {}, {}, 'call_completed'), callIndex: 1, createdAt: '2026-01-03T00:00:00Z' };
    const sortReport = await coordinator.compensateTask(ctx, {
      taskId: 'task_sort_test',
      failedStepIndex: 2,
      completedStepsOverride: [sortLdg0, sortLdg1, sortLdg2, sortLdg3, sortLdg4],
      compensateHandlersOverride: {
        prim_tool: { handler: async () => ({}) },
      },
    });
    expect(sortReport.outcome).toBe('COMPENSATED');

    // 9. Coordinator without taskFallbackService when fallback is needed
    const coordNoFallback = new SagasCoordinator(
      registry,
      ledgerStorage,
      taskStorage,
      undefined, // no taskFallbackService
      runAbortManager,
      auditService,
    );
    const noFbReport = await coordNoFallback.compensateTask(ctx, {
      taskId: 'task_no_fb',
      failedStepIndex: 1,
      completedStepsOverride: [failStepLdg1],
      compensateHandlersOverride: {
        fail_str_tool: {
          handler: async () => {
            throw new Error('boom');
          },
          maxRetries: 0,
        },
      },
    });
    expect(noFbReport.outcome).toBe('ESCALATED_TO_FALLBACK');
    expect(noFbReport.fallbackTicketId).toBeUndefined();
  });
});
