import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  ErrorCode,
  ExecutionMode,
  defineServerTool,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  TaskStatus,
} from '@supertoolmarket/ai-agent-core';
import {
  ActionTicketService,
  AgentRunner,
  IdempotencyService,
  RobustJsonParser,
  RunAbortManager,
  ServerToolRegistry,
  ToolExecutionGateway,
  TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
  normalizeToolsForAiSdk,
} from '../../src';

describe('M13 工具注册中心、HUMAN_ONLY 双道防线与 HITL 剥离/消费测试 (TC-M13-TOOL-001 ~ 004)', () => {
  let actionTicketService: ActionTicketService;
  let idempotencyService: IdempotencyService;
  let registry: ServerToolRegistry;
  let gateway: ToolExecutionGateway;
  let runner: AgentRunner;

  const baseCtx = {
    tenantId: 'tnt_demo',
    userId: 'un_alice',
    permissions: ['op:approval:todo'],
    taskId: 'aitask_tool_1',
    toolCallId: 'tc_hitl_1',
    stepIndex: 0,
    callIndex: 0,
  };

  beforeEach(() => {
    actionTicketService = new ActionTicketService({ secret: 'tool-hitl-secret' });

    const taskRun: AiTaskRunSummary = {
      id: 'aitask_tool_1',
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
    };
    const ledgers = new Map<string, AiStepLedgerRecord>();

    const taskStorage: AiTaskStorageProvider = {
      createTaskRun: vi.fn(async () => taskRun),
      getTaskRun: vi.fn(async () => taskRun),
      getTaskRunForUpdate: vi.fn(async () => taskRun),
      transitionState: vi.fn(async () => taskRun),
      appendCheckpoint: vi.fn(async () => {}),
      incrementStreamEpoch: vi.fn(async () => 2),
      findUnfinishedTaskRuns: vi.fn(async () => []),
    };

    const ledgerStorage: AiLedgerStorageProvider = {
      preBindLedger: vi.fn(async (_ctx, rec) => {
        const key = `${rec.taskRunId}:${rec.idempotencyKey}`;
        const existing = ledgers.get(key);
        if (existing) {
          return { isNew: false, ledger: existing };
        }
        const created: AiStepLedgerRecord = {
          id: `ailedg_${ledgers.size + 1}`,
          fencingToken: 1,
          ...rec,
        };
        ledgers.set(key, created);
        return { isNew: true, ledger: created };
      }),
      getLedgerByIdempotencyKey: vi.fn(async (_ctx, taskId, key) => {
        return ledgers.get(`${taskId}:${key}`) || null;
      }),
      listWriteOperations: vi.fn(async () => Array.from(ledgers.values())),
      atomicIncrementFencingToken: vi.fn(async (_ctx, ledgerId) => {
        for (const item of ledgers.values()) {
          if (item.id === ledgerId) {
            item.fencingToken += 1;
            return item.fencingToken;
          }
        }
        return 2;
      }),
      updateLedgerStatus: vi.fn(async (_ctx, ledgerId, status, patch) => {
        for (const item of ledgers.values()) {
          if (item.id === ledgerId) {
            item.callStatus = status;
            if (patch?.outputResult !== undefined) item.outputResult = patch.outputResult;
            if (patch?.completedAt !== undefined) item.completedAt = patch.completedAt;
          }
        }
      }),
      atomicTakeoverLease: vi.fn(async () => ({ success: false, newFencingToken: 1 })),
      getLedger: vi.fn(async () => null),
      hasAnyWriteOperations: vi.fn(async () => Array.from(ledgers.values()).some((l) => l.isWriteOperation)),
    };

    idempotencyService = new IdempotencyService(ledgerStorage, taskStorage);
    registry = new ServerToolRegistry(idempotencyService, actionTicketService);
    gateway = new ToolExecutionGateway(new RobustJsonParser(), registry);
    runner = new AgentRunner(new RunAbortManager());
  });

  it('【TC-M13-TOOL-001】HUMAN_ONLY 第一道防线：服务端与客户端入参双侧物理剪枝', () => {
    registry.registerTools([
      defineServerTool({
        name: 'auto_query',
        label: '只读查询',
        description: 'auto',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
      defineServerTool({
        name: 'transfer_hitl',
        label: '人工转交',
        description: 'hitl',
        executionMode: ExecutionMode.HITL_CONFIRM,
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
      defineServerTool({
        name: 'force_terminate_human',
        label: '强制终止流程',
        description: 'human only',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    ]);

    const visibleTools = registry.getToolsForContext(baseCtx);
    expect(visibleTools.map((t) => t.name)).toEqual(['auto_query', 'transfer_hitl']);

    const sdkTools = registry.toAiSdkTools(baseCtx);
    expect(Object.prototype.hasOwnProperty.call(sdkTools, 'force_terminate_human')).toBe(false);
    expect(sdkTools.auto_query).toBeDefined();
    expect(sdkTools.transfer_hitl).toBeDefined();

    const normalizedClient = normalizeToolsForAiSdk({
      ui_filter: { description: 'ok', parameters: { type: 'object', properties: {} } },
      client_delete_all: {
        description: 'bad',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: { type: 'object', properties: {} },
      },
    });
    expect(normalizedClient).toBeDefined();
    expect(normalizedClient?.ui_filter).toBeDefined();
    expect(normalizedClient?.client_delete_all).toBeUndefined();
  });

  it('【TC-M13-TOOL-002】HUMAN_ONLY 第二道防线：全入口 10006 硬拦截与 manualActionGuide 引导', async () => {
    const humanExec = vi.fn(async () => ({ ok: true }));
    registry.registerTool(
      defineServerTool({
        name: 'force_terminate_human',
        label: '强制终止流程',
        description: '仅人工操作',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: humanExec,
      }),
    );

    const { ticket } = actionTicketService.issueTicket({
      tenantId: baseCtx.tenantId,
      memberId: baseCtx.userId,
      taskId: baseCtx.taskId,
      toolCallId: baseCtx.toolCallId,
      toolName: 'force_terminate_human',
      args: {},
    });
    const ctxWithTicket = { ...baseCtx, actionTicket: ticket };

    for (const attempt of [
      () => registry.executeTool('force_terminate_human', {}, ctxWithTicket),
      () =>
        registry.executePreValidatedTool(
          'force_terminate_human',
          {},
          ctxWithTicket,
          TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
        ),
      () => gateway.executeTool('force_terminate_human', {}, ctxWithTicket),
    ]) {
      try {
        await attempt();
        expect.unreachable('should throw 10006');
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.AI_HUMAN_ONLY_ACTION);
        expect(err.details).toMatchObject({
          hardGate: true,
          toolName: 'force_terminate_human',
          toolLabel: '强制终止流程',
          executionMode: ExecutionMode.HUMAN_ONLY,
        });
        expect(String(err.details?.manualActionGuide)).toContain('仅限人工');
      }
    }

    // softToolErrors: true 下也不得吞并 10006
    await expect(
      runner.executeToolWithGuard({
        toolName: 'force_terminate_human',
        toolCallId: 'tc_ho',
        args: {},
        tool: {
          execute: async () => registry.executeTool('force_terminate_human', {}, ctxWithTicket),
        },
        softToolErrors: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_ONLY_ACTION,
    });
    expect(humanExec).not.toHaveBeenCalled();
  });

  it('【TC-M13-TOOL-003】HITL_CONFIRM 流式期 AgentRunner.wrapTools 剥离 execute 回调', () => {
    registry.registerTools([
      defineServerTool({
        name: 'auto_query',
        label: '查询',
        description: 'auto',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ q: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
      defineServerTool({
        name: 'transfer_hitl',
        label: '转交任务',
        description: 'hitl',
        executionMode: ExecutionMode.HITL_CONFIRM,
        parameters: z.object({ taskId: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    ]);

    const sdkTools = registry.toAiSdkTools(baseCtx);
    expect(sdkTools.transfer_hitl.executionMode).toBe(ExecutionMode.HITL_CONFIRM);
    expect(typeof sdkTools.transfer_hitl.execute).toBe('function');

    const guardedTools = runner.wrapTools(sdkTools, { taskId: baseCtx.taskId });
    expect(typeof guardedTools.auto_query.execute).toBe('function');
    expect(guardedTools.transfer_hitl.execute).toBeUndefined();
    expect(guardedTools.transfer_hitl.executor).toBe('server');
    expect(guardedTools.transfer_hitl.executionMode).toBe(ExecutionMode.HITL_CONFIRM);
  });

  it('【TC-M13-TOOL-004】HITL_CONFIRM 直接执行无票 10005 拦截 vs 凭票消费串接 M12 幂等账本', async () => {
    const ledgerSpy = vi.spyOn(idempotencyService, 'executeWithIdempotencyLedger');
    const writeExec = vi.fn(async (args: { id: string }, ctx) => {
      expect(ctx.idempotencyKey).toBeTruthy();
      return { ok: true, id: args.id };
    });

    registry.registerTool(
      defineServerTool({
        name: 'transfer_hitl',
        label: '转交任务',
        description: 'hitl write',
        requiredOpCode: 'op:approval:todo',
        executionMode: ExecutionMode.HITL_CONFIRM,
        isWriteOperation: true,
        writeProtocol: 'intra_db_transaction',
        reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
        parameters: z.object({ id: z.string() }),
        outputSchema: z.object({ ok: z.boolean(), id: z.string() }),
        execute: writeExec,
      }),
    );

    const args = { id: 'task_99' };

    // 无票直调 -> 10005
    await expect(registry.executeTool('transfer_hitl', args, baseCtx)).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });
    await expect(gateway.executeTool('transfer_hitl', args, baseCtx)).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });
    expect(ledgerSpy).not.toHaveBeenCalled();
    expect(writeExec).not.toHaveBeenCalled();

    // 签票并凭票执行 -> 消费票据 + 写账本
    const { ticket } = actionTicketService.issueTicket({
      tenantId: baseCtx.tenantId,
      memberId: baseCtx.userId,
      taskId: baseCtx.taskId,
      toolCallId: baseCtx.toolCallId,
      toolName: 'transfer_hitl',
      args,
    });

    const res = await registry.executeTool('transfer_hitl', args, {
      ...baseCtx,
      actionTicket: ticket,
    });
    expect(res).toEqual({ ok: true, id: 'task_99' });
    expect(actionTicketService.getTicketStatus(ticket)).toBe('CONSUMED');
    expect(ledgerSpy).toHaveBeenCalledTimes(1);
    expect(writeExec).toHaveBeenCalledTimes(1);

    // 同一票据重放 -> 10016 AI_CONCURRENT_CONFLICT
    await expect(
      registry.executeTool('transfer_hitl', args, { ...baseCtx, actionTicket: ticket }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_CONCURRENT_CONFLICT,
      details: expect.objectContaining({ reason: 'TICKET_ALREADY_CONSUMED' }),
    });
    expect(writeExec).toHaveBeenCalledTimes(1);

    // 校验缺失 permission 时的二次鉴权拦截与缺失 actionTicketService 拦截
    await expect(
      registry.executeTool('transfer_hitl', args, { ...baseCtx, permissions: [], actionTicket: ticket }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });

    const detachedReg = new ServerToolRegistry(idempotencyService);
    detachedReg.registerTool(registry.getTool('transfer_hitl')!);
    await expect(
      detachedReg.executeTool('transfer_hitl', args, { ...baseCtx, actionTicket: ticket }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED });
  });

  it('【TC-M13-TOOL-005】ToolExecutionGateway.executeTool 对 HITL_CONFIRM 禁用 Stage-2 修复且对齐单次 .default()/.transform() 签名', async () => {
    const gatewayWithTicketSvc = new ToolExecutionGateway(
      new RobustJsonParser(),
      registry,
      undefined,
      actionTicketService,
    );

    let transformRuns = 0;
    const hitlDefaultTool = defineServerTool({
      name: 'hitl_gateway_default_tool',
      label: '带默认值的 HITL 网关工具',
      description: 'hitl gateway default & transform test',
      parameters: z.object({
        docId: z.string().min(1),
        amount: z.number().transform((n) => {
          transformRuns += 1;
          return n * 10;
        }),
        mode: z.string().default('standard'),
      }),
      outputSchema: z.object({ docId: z.string(), amount: z.number(), mode: z.string() }),
      requiredOpCode: 'op:approval:todo',
      executionMode: ExecutionMode.HITL_CONFIRM,
      execute: async (parsed) => parsed,
    });
    registry.registerTool(hitlDefaultTool);

    const mockDoGenerate = vi.fn();
    const fakeModel = { doGenerate: mockDoGenerate } as any;

    // 1. 伪造票据 + 非法参数：在 Stage-2 模型修复前立即拦截，LLM doGenerate 零调用
    await expect(
      gatewayWithTicketSvc.executeTool(
        'hitl_gateway_default_tool',
        { docId: '', amount: 'bad' },
        { ...baseCtx, toolCallId: 'tc_gw_1', actionTicket: 'at_v1.fake.sig' },
        { model: fakeModel, maxModelRepairAttempts: 3 },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });
    expect(mockDoGenerate).not.toHaveBeenCalled();

    // 2. 对合法但字段未补齐默认值的入参，签票基于 normalizedArgs ({ docId: 'D1', amount: 30, mode: 'standard' })
    const normalizedForTicket = hitlDefaultTool.parameters.parse({ docId: 'D1', amount: 3 });
    expect(transformRuns).toBe(1);
    const issued = actionTicketService.issueTicket({
      tenantId: baseCtx.tenantId,
      memberId: baseCtx.userId,
      taskId: baseCtx.taskId,
      toolCallId: 'tc_gw_2',
      toolName: 'hitl_gateway_default_tool',
      args: normalizedForTicket,
    });

    // 经网关传入含缺失 default 的原始入参时，preVerify 与 executePreValidatedTool 对齐 normalizedArgs 且无二次触发或错报篡改
    const res = await gatewayWithTicketSvc.executeTool(
      'hitl_gateway_default_tool',
      { docId: 'D1', amount: 3 },
      { ...baseCtx, toolCallId: 'tc_gw_2', actionTicket: issued.ticket },
      { model: fakeModel, maxModelRepairAttempts: 3 },
    );
    expect(res).toEqual({ docId: 'D1', amount: 30, mode: 'standard' });
    expect(transformRuns).toBe(2); // 1 次签票前测试 parse + 1 次 gateway tryValidateSinglePass，registry 跳过二次解析
    expect(mockDoGenerate).not.toHaveBeenCalled();
  });
});
