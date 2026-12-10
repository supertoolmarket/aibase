import { describe, it, expect, vi, afterEach } from 'vitest';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { z } from 'zod';
import { MockLanguageModelV1 } from 'ai/test';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  ErrorCode,
  ExecutionMode,
  STORAGE_PROVIDER_TOKEN,
  TaskStatus,
  defineServerTool,
  newAiTaskId,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageProvider,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import {
  ActionTicketService,
  AiAgentModule,
  AiTaskControllerBase,
  RunAbortManager,
  ServerToolRegistry,
  TaskAggregationService,
  TaskCancellationService,
  TaskRecoveryCoordinatorService,
  TaskRegistryService,
} from '../../src';

function createInMemoryPersistenceMocks() {
  const tasks = new Map<string, AiTaskRunSummary>();
  const ledgers = new Map<string, AiStepLedgerRecord>();

  const storageProvider: AiStorageProvider = {
    createSession: vi.fn(async (ctx, input) => ({
      id: 'aisess_m13_1',
      tenantId: ctx.tenantId,
      userId: ctx.memberId,
      title: input.title || '新对话',
      pinned: false,
      status: 'active',
      lastSeq: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
    ensureSessionExists: vi.fn(async (ctx, sessionId) => ({
      id: sessionId,
      tenantId: ctx.tenantId,
      userId: ctx.memberId,
      title: '默认会话',
      pinned: false,
      status: 'active',
      lastSeq: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
    listSessions: vi.fn(async () => ({ items: [], total: 0 })),
    getSession: vi.fn(async () => null),
    updateSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    upsertMessages: vi.fn(async () => ({ success: true, affectedRows: 1 })),
    listMessages: vi.fn(async () => ({ messages: [] })),
  };

  const taskStorage: AiTaskStorageProvider = {
    createTaskRun: vi.fn(async (ctx, summary) => {
      const id = summary.id || newAiTaskId();
      const created: AiTaskRunSummary = {
        id,
        tenantId: ctx.tenantId,
        userId: ctx.memberId,
        sessionId: summary.sessionId || 'aisess_1',
        prompt: summary.prompt || '',
        status: summary.status || TaskStatus.RUNNING,
        streamEpoch: summary.streamEpoch ?? 1,
        currentStep: summary.currentStep ?? 0,
        maxSteps: summary.maxSteps ?? 5,
        checkpoints: summary.checkpoints ?? [],
        recoveryContext: summary.recoveryContext,
        cancelRequested: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      tasks.set(id, created);
      return created;
    }),
    getTaskRun: vi.fn(async (ctx, taskId) => {
      const t = tasks.get(taskId);
      if (!t) return null;
      return t.tenantId === ctx.tenantId && t.userId === ctx.memberId ? { ...t } : null;
    }),
    getTaskRunForUpdate: vi.fn(async (ctx, taskId) => {
      const t = tasks.get(taskId);
      if (!t) return null;
      return t.tenantId === ctx.tenantId && t.userId === ctx.memberId ? { ...t } : null;
    }),
    transitionState: vi.fn(async (ctx, taskId, _expectedFrom, targetState, patch) => {
      const t = tasks.get(taskId);
      if (!t || t.tenantId !== ctx.tenantId || t.userId !== ctx.memberId) {
        throw new Error(`Task ${taskId} not found`);
      }
      const next: AiTaskRunSummary = {
        ...t,
        status: targetState,
        currentStep: patch?.currentStep ?? t.currentStep,
        recoveryContext: patch?.recoveryContext ?? t.recoveryContext,
        cancelRequested: patch?.cancelRequested ?? t.cancelRequested,
        cancelReason: patch?.cancelReason ?? t.cancelReason,
        cancelStage: patch?.cancelStage ?? t.cancelStage,
        completedAt: patch?.completedAt ?? t.completedAt,
        updatedAt: new Date().toISOString(),
      };
      tasks.set(taskId, next);
      return next;
    }),
    appendCheckpoint: vi.fn(async (_ctx, taskId, checkpoint, recoveryContext) => {
      const t = tasks.get(taskId);
      if (t) {
        t.checkpoints = [...t.checkpoints, checkpoint];
        if (recoveryContext) {
          t.recoveryContext = recoveryContext;
        }
        t.updatedAt = new Date().toISOString();
      }
    }),
    incrementStreamEpoch: vi.fn(async (_ctx, taskId, recoveryContext) => {
      const t = tasks.get(taskId);
      if (!t) return 2;
      t.streamEpoch = (t.streamEpoch || 1) + 1;
      if (recoveryContext) t.recoveryContext = recoveryContext;
      return t.streamEpoch;
    }),
    findUnfinishedTaskRuns: vi.fn(async (statuses) => {
      return Array.from(tasks.values()).filter((t) => statuses.includes(t.status));
    }),
  };

  const ledgerStorage: AiLedgerStorageProvider = {
    preBindLedger: vi.fn(async (_ctx, rec) => {
      const key = `${rec.taskRunId}:${rec.idempotencyKey}`;
      const existing = ledgers.get(key);
      if (existing) return { isNew: false, ledger: existing };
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
    listWriteOperations: vi.fn(async (_ctx, taskId) => {
      return Array.from(ledgers.values()).filter((l) => l.taskRunId === taskId);
    }),
    atomicIncrementFencingToken: vi.fn(async (_ctx, ledgerId) => {
      for (const l of ledgers.values()) {
        if (l.id === ledgerId) {
          l.fencingToken += 1;
          return l.fencingToken;
        }
      }
      return 2;
    }),
    updateLedgerStatus: vi.fn(async (_ctx, ledgerId, status, patch) => {
      for (const l of ledgers.values()) {
        if (l.id === ledgerId) {
          l.callStatus = status;
          if (patch?.outputResult !== undefined) l.outputResult = patch.outputResult;
          if (patch?.completedAt !== undefined) l.completedAt = patch.completedAt;
        }
      }
    }),
    atomicTakeoverLease: vi.fn(async () => ({ success: false, newFencingToken: 1 })),
    getLedger: vi.fn(async () => null),
    hasAnyWriteOperations: vi.fn(async () => Array.from(ledgers.values()).some((l) => l.isWriteOperation)),
  };

  return { tasks, ledgers, storageProvider, taskStorage, ledgerStorage };
}

function parseSseFrames(text: string): string[] {
  return text
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice('data: '.length)
        .trim(),
    )
    .filter((v): v is string => Boolean(v));
}

describe('M13 网关 HITL 挂起、换票刷新、批准续步、拒绝收敛与取消联动测试 (TC-M13-GW-001 ~ 005)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setupHitlApp() {
    const persistence = createInMemoryPersistenceMocks();
    const transferExecuteSpy = vi.fn(async (args: { taskId: string; assignee: string; comment: string }) => ({
      ok: true,
      taskId: args.taskId,
      transferredTo: args.assignee,
      comment: args.comment,
    }));

    let streamTurn = 0;
    const modelFactory = {
      createModel: vi.fn(() => {
        streamTurn++;
        if (streamTurn === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_hitl_1',
                    toolName: 'approval_transfer_task',
                    args: JSON.stringify({
                      taskId: 't_100',
                      assignee: 'xiaowang',
                      comment: '请代办',
                    }),
                  });
                  controller.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 10, completionTokens: 8 },
                  });
                  controller.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }

        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({
                  type: 'text-delta',
                  textDelta: '已成功将任务 t_100 转交给李晓',
                });
                controller.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 20, completionTokens: 12 },
                });
                controller.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: persistence.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: persistence.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: persistence.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class TestPersistenceModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        TestPersistenceModule,
        AiAgentModule.forRoot({
          endpoint: 'ai-agent/chat',
          imports: [TestPersistenceModule],
          modelFactory,
          contextResolver: (req: any) => {
            const memberId = String(req?.headers?.['x-test-member'] || 'un_alice');
            const tenantId = String(req?.headers?.['x-test-tenant'] || 'tnt_demo');
            return {
              tenantId,
              user: {
                id: 'acct_alice',
                membershipId: memberId,
                tenantId,
                permissions: ['op:approval:todo'],
              },
              permissions: ['op:approval:todo'],
              req,
            };
          },
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const toolRegistry = app.get(ServerToolRegistry);
    toolRegistry.registerTool(
      defineServerTool({
        name: 'approval_transfer_task',
        label: '转交待办审批任务',
        description: '将审批待办转交给指定成员处理',
        requiredOpCode: 'op:approval:todo',
        executionMode: ExecutionMode.HITL_CONFIRM,
        isWriteOperation: true,
        writeProtocol: 'external_idempotent_fencing',
        reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
        parameters: z.object({
          taskId: z.string().min(1),
          assignee: z.string().min(1),
          comment: z.string().min(1),
        }),
        outputSchema: z.object({
          ok: z.boolean(),
          taskId: z.string(),
          transferredTo: z.string(),
          comment: z.string(),
        }),
        execute: transferExecuteSpy,
      }),
    );

    cleanups.push(async () => {
      await app.close();
    });

    return { app, persistence, transferExecuteSpy, toolRegistry };
  }

  it('【TC-M13-GW-001 ~ 003】流式 HITL 自动签票挂起 -> 参数微调换票 -> 批准写账本与续步完成全闭环', async () => {
    const { app, persistence, transferExecuteSpy } = await setupHitlApp();
    const taskId = newAiTaskId();
    const ts = Date.now().toString();

    // TC-M13-GW-001: 首轮流式命中 HITL_CONFIRM 自动签票并挂起进入 waiting_approval
    const chatRes = await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-id', taskId)
      .set('x-agent-task-timestamp', ts)
      .send({
        sessionId: 'aisess_hitl_1',
        prompt: '把 t_100 转给小王',
      })
      .expect(200);

    expect(transferExecuteSpy).not.toHaveBeenCalled();

    const frames = parseSseFrames(chatRes.text);
    const metaIdx = frames.findIndex((f) => f.startsWith('8:') && f.includes('tool_metadata'));
    const tcIdx = frames.findIndex((f) => f.startsWith('9:'));
    const lifecycleIdx = frames.findIndex((f) => f.startsWith('8:') && f.includes('waiting_approval'));
    const finishIdx = frames.findIndex((f) => f.startsWith('d:'));

    expect(metaIdx).toBeGreaterThanOrEqual(0);
    expect(tcIdx).toBeGreaterThan(metaIdx);
    expect(lifecycleIdx).toBeGreaterThan(tcIdx);
    expect(finishIdx).toBeGreaterThan(lifecycleIdx);

    const metaFrame = JSON.parse(frames[metaIdx].slice(2))[0];
    expect(metaFrame).toMatchObject({
      type: 'tool_metadata',
      toolCallId: 'tc_hitl_1',
      toolName: 'approval_transfer_task',
      executor: 'server',
      executionMode: ExecutionMode.HITL_CONFIRM,
      requiresApproval: true,
      proposalVersion: 1,
    });
    expect(metaFrame.actionTicket).toMatch(/^at_v1\./);
    expect(typeof metaFrame.ticketExpiresAt).toBe('number');

    const oldTicketV1 = metaFrame.actionTicket as string;

    const taskRegistry = app.get(TaskRegistryService);
    const memTask = taskRegistry.getTask(taskId);
    expect(memTask?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);
    const dbTask = persistence.tasks.get(taskId);
    expect(dbTask?.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(dbTask?.recoveryContext?.pendingTools?.[0]?.actionTicket).toBe(oldTicketV1);

    // TC-M13-GW-002: 参数微调 Zod 校验失败 -> 跨用户越权 -> 合法微调换绑 v2 新票
    const badSchemaRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-ticket`)
      .send({
        toolCallId: 'tc_hitl_1',
        args: { taskId: 't_100', assignee: '', comment: '' },
      });
    expect(badSchemaRes.status).toBe(400);
    expect(badSchemaRes.body.code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);

    const crossUserRefresh = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-ticket`)
      .set('x-test-member', 'un_bob')
      .send({
        toolCallId: 'tc_hitl_1',
        args: { taskId: 't_100', assignee: 'lixiao', comment: '改由李晓代办' },
      });
    expect(crossUserRefresh.status).toBe(403);
    expect(crossUserRefresh.body.code).toBe(ErrorCode.AI_PERMISSION_DENIED);

    const refreshRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-ticket`)
      .send({
        toolCallId: 'tc_hitl_1',
        args: { taskId: 't_100', assignee: 'lixiao', comment: '改由李晓代办' },
      })
      .expect(200);

    expect(refreshRes.body.code).toBe(ErrorCode.SUCCESS);
    expect(refreshRes.body.data.proposalVersion).toBe(2);
    expect(refreshRes.body.data.args).toEqual({
      taskId: 't_100',
      assignee: 'lixiao',
      comment: '改由李晓代办',
    });
    const newTicketV2 = refreshRes.body.data.actionTicket as string;
    expect(newTicketV2).not.toBe(oldTicketV1);

    const ticketSvc = app.get(ActionTicketService);
    expect(ticketSvc.getTicketStatus(oldTicketV1)).toBe('SUPERSEDED');
    expect(persistence.tasks.get(taskId)?.recoveryContext?.pendingTools?.[0]?.args).toEqual({
      taskId: 't_100',
      assignee: 'lixiao',
      comment: '改由李晓代办',
    });

    // TC-M13-GW-003: 使用旧票 v1 企图批准 -> 403 拦截且执行 0 次
    const staleApproveRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-decision`)
      .set('x-action-ticket', oldTicketV1)
      .send({
        toolCallId: 'tc_hitl_1',
        decision: 'approve',
        actionTicket: oldTicketV1,
        args: { taskId: 't_100', assignee: 'xiaowang', comment: '请代办' },
      });
    expect(staleApproveRes.status).toBe(403);
    expect(staleApproveRes.body.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
    expect(transferExecuteSpy).not.toHaveBeenCalled();

    // 携带 v2 新票与微调后参数批准执行 -> 写账本 + 驱动第 2 轮模型推演 -> COMPLETED
    const approveRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-decision`)
      .set('x-action-ticket', newTicketV2)
      .send({
        toolCallId: 'tc_hitl_1',
        decision: 'approve',
        actionTicket: newTicketV2,
        args: { taskId: 't_100', assignee: 'lixiao', comment: '改由李晓代办' },
      })
      .expect(200);

    expect(approveRes.body.data).toMatchObject({
      taskId,
      toolCallId: 'tc_hitl_1',
      decision: 'approve',
      status: TaskStatus.RUNNING,
      joined: true,
      result: {
        ok: true,
        taskId: 't_100',
        transferredTo: 'lixiao',
        comment: '改由李晓代办',
      },
    });
    expect(transferExecuteSpy).toHaveBeenCalledTimes(1);
    expect(ticketSvc.getTicketStatus(newTicketV2)).toBe('CONSUMED');
    expect(Array.from(persistence.ledgers.values())[0]?.callStatus).toBe('call_completed');

    // 等待第 2 轮 continueModelStep 完成并通过 /resume 读取完整增量流
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (persistence.tasks.get(taskId)?.status === TaskStatus.COMPLETED) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(persistence.tasks.get(taskId)?.status).toBe(TaskStatus.COMPLETED);

    const resumeRes = await request(app.getHttpServer())
      .post('/ai-agent/chat/resume')
      .send({ taskId, lastEventId: `${taskId}:0` })
      .expect(200);
    expect(resumeRes.text).toContain('已成功将任务 t_100 转交给李晓');
    expect(resumeRes.text).toContain('a:');
  });

  it('【TC-M13-GW-004】decision === reject 吊销票据、写回 tool-output-denied 并收敛至 REJECTED 终态', async () => {
    const { app, persistence, transferExecuteSpy } = await setupHitlApp();
    const taskId = newAiTaskId();
    const ts = Date.now().toString();

    const chatRes = await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-id', taskId)
      .set('x-agent-task-timestamp', ts)
      .send({
        sessionId: 'aisess_hitl_reject',
        prompt: '把 t_100 转给小王',
      })
      .expect(200);

    const frames = parseSseFrames(chatRes.text);
    const metaIdx = frames.findIndex((f) => f.startsWith('8:') && f.includes('tool_metadata'));
    const ticket = JSON.parse(frames[metaIdx].slice(2))[0].actionTicket as string;

    const rejectRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-decision`)
      .send({
        toolCallId: 'tc_hitl_1',
        decision: 'reject',
        reason: '该单据涉密，禁止转交他人',
      })
      .expect(200);

    expect(transferExecuteSpy).not.toHaveBeenCalled();
    expect(persistence.ledgers.size).toBe(0);

    expect(rejectRes.body.data).toMatchObject({
      taskId,
      toolCallId: 'tc_hitl_1',
      decision: 'reject',
      status: TaskStatus.REJECTED,
      result: {
        type: 'tool-output-denied',
        status: 'denied',
        approved: false,
        toolCallId: 'tc_hitl_1',
        toolName: 'approval_transfer_task',
        reason: '该单据涉密，禁止转交他人',
      },
    });

    const ticketSvc = app.get(ActionTicketService);
    expect(ticketSvc.getTicketStatus(ticket)).toBe('REVOKED');
    expect(persistence.tasks.get(taskId)?.status).toBe(TaskStatus.REJECTED);

    const resumeRejectRes = await request(app.getHttpServer())
      .post('/ai-agent/chat/resume')
      .send({ taskId, lastEventId: `${taskId}:0` })
      .expect(200);
    const allChunks = parseSseFrames(resumeRejectRes.text);
    expect(allChunks.some((c) => c.startsWith('3:'))).toBe(false);
    expect(allChunks.some((c) => c.startsWith('a:') && c.includes('tool-output-denied'))).toBe(true);
    expect(allChunks.some((c) => c.startsWith('8:') && c.includes('"status":"rejected"') && c.includes('hitl_denied'))).toBe(true);
    expect(allChunks.some((c) => c.startsWith('d:') && c.includes('hitl_denied'))).toBe(true);
  });

  it('【TC-M13-GW-005】waiting_approval 期间取消级联吊销票据 + 进程重启恢复票据联调', async () => {
    const { app, persistence, transferExecuteSpy } = await setupHitlApp();
    const cancelService = app.get(TaskCancellationService);
    const ticketSvc = app.get(ActionTicketService);
    const taskRegistry = app.get(TaskRegistryService);

    // 场景 A: waiting_approval 期间取消 -> 级联吊销票据，迟到批准被双重阻断
    const taskA = newAiTaskId();
    const chatResA = await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-id', taskA)
      .set('x-agent-task-timestamp', Date.now().toString())
      .send({ sessionId: 'aisess_cancel_a', prompt: '转交 t_100' })
      .expect(200);
    const framesA = parseSseFrames(chatResA.text);
    const ticketA = JSON.parse(
      framesA.find((f) => f.startsWith('8:') && f.includes('tool_metadata'))!.slice(2),
    )[0].actionTicket as string;

    await cancelService.cancelTask({ tenantId: 'tnt_demo', memberId: 'un_alice' }, taskA, '用户取消');
    expect(ticketSvc.getTicketStatus(ticketA)).toBe('REVOKED');

    const lateDecision = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskA}/hitl-decision`)
      .set('x-action-ticket', ticketA)
      .send({
        toolCallId: 'tc_hitl_1',
        decision: 'approve',
        actionTicket: ticketA,
        args: { taskId: 't_100', assignee: 'xiaowang', comment: '请代办' },
      });
    expect([403, 409]).toContain(lateDecision.status);
    expect(transferExecuteSpy).not.toHaveBeenCalled();

    // 场景 B: 重启恢复 coordinator 重建 waiting_approval 任务与内存票据后直接批准成功
    const taskB = newAiTaskId();
    const ticketBInfo = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskB,
      toolCallId: 'tc_hitl_b',
      toolName: 'approval_transfer_task',
      args: { taskId: 't_200', assignee: 'xiaowang', comment: '恢复后批准' },
    });
    persistence.tasks.set(taskB, {
      id: taskB,
      tenantId: 'tnt_demo',
      userId: 'un_alice',
      sessionId: 'aisess_recover_b',
      prompt: '恢复后继续确认',
      status: TaskStatus.WAITING_APPROVAL,
      streamEpoch: 1,
      currentStep: 1,
      maxSteps: 5,
      checkpoints: [],
      recoveryContext: {
        lastAssistantMessageId: `asst_${taskB}`,
        model: 'deepseek-chat',
        streamEpoch: 1,
        messages: [
          {
            id: `asst_${taskB}`,
            role: 'assistant',
            content: '',
            toolInvocations: [
              {
                state: 'call',
                toolCallId: 'tc_hitl_b',
                toolName: 'approval_transfer_task',
                args: { taskId: 't_200', assignee: 'xiaowang', comment: '恢复后批准' },
                executionMode: ExecutionMode.HITL_CONFIRM,
                requiresApproval: true,
                actionTicket: ticketBInfo.ticket,
                ticketExpiresAt: ticketBInfo.expiresAt,
                proposalVersion: 1,
              },
            ],
          },
        ],
        pendingTools: [
          {
            toolCallId: 'tc_hitl_b',
            toolName: 'approval_transfer_task',
            args: { taskId: 't_200', assignee: 'xiaowang', comment: '恢复后批准' },
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: ticketBInfo.ticket,
            ticketNonce: ticketBInfo.payload.nonce,
            ticketExpiresAt: ticketBInfo.expiresAt,
            proposalVersion: 1,
            argsHash: ticketBInfo.payload.argsHash,
          },
        ],
      },
      cancelRequested: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 模拟内存重启重建（清空 ticketsByNonce 与 TaskRegistry）
    (ticketSvc as any).ticketsByNonce.clear();
    (ticketSvc as any).noncesByTaskSlot.clear();
    (taskRegistry as any).activeTasks.delete(taskB);
    (taskRegistry as any).tombstones.delete(taskB);
    (taskRegistry as any).taskOwnershipMap.delete(taskB);

    const coordinator = app.get(TaskRecoveryCoordinatorService);
    const recoverRes = await coordinator.recoverUnfinishedTasks();
    expect(recoverRes.recovered).toBeGreaterThanOrEqual(1);
    expect(taskRegistry.getTask(taskB)?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(ticketSvc.getTicketStatus(ticketBInfo.ticket)).toBe('PENDING');

    const approveRecovered = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskB}/hitl-decision`)
      .set('x-action-ticket', ticketBInfo.ticket)
      .send({
        toolCallId: 'tc_hitl_b',
        decision: 'approve',
        actionTicket: ticketBInfo.ticket,
        args: { taskId: 't_200', assignee: 'xiaowang', comment: '恢复后批准' },
      })
      .expect(200);
    expect(approveRecovered.body.data.result).toMatchObject({
      ok: true,
      taskId: 't_200',
      transferredTo: 'xiaowang',
    });
  });

  it('【TC-M13-GW-006】/chat/hitl-* 路由别名、空 reason 默认文案及状态冲突/缺失参数/不存在任务分支覆盖', async () => {
    const { app, persistence, transferExecuteSpy } = await setupHitlApp();
    const taskId = newAiTaskId();

    await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-id', taskId)
      .set('x-agent-task-timestamp', Date.now().toString())
      .send({ sessionId: 'aisess_alias', prompt: '转办测试' })
      .expect(200);

    // 缺失 toolCallId -> 400
    await request(app.getHttpServer())
      .post('/ai-agent/chat/hitl-ticket')
      .send({ taskId })
      .expect(400);

    // 不存在任务 -> 404
    await request(app.getHttpServer())
      .post('/ai-agent/chat/hitl-ticket')
      .send({ taskId: newAiTaskId(), toolCallId: 'tc_hitl_1' })
      .expect(404);

    // /chat/hitl-ticket 别名刷新参数
    const aliasRefresh = await request(app.getHttpServer())
      .post('/ai-agent/chat/hitl-ticket')
      .send({
        taskId,
        toolCallId: 'tc_hitl_1',
        args: { taskId: 't_100', assignee: 'alias_user', comment: '别名换票' },
      })
      .expect(200);
    expect(aliasRefresh.body.data.proposalVersion).toBe(2);

    // /chat/hitl-decision 别名拒绝（空 reason 走默认文案）
    const aliasReject = await request(app.getHttpServer())
      .post('/ai-agent/chat/hitl-decision')
      .send({ taskId, toolCallId: 'tc_hitl_1', decision: 'reject' })
      .expect(200);
    expect(aliasReject.body.data.result.reason).toBe('用户拒绝执行该高敏操作');
    expect(transferExecuteSpy).not.toHaveBeenCalled();

    // 已终结任务再次刷新或提交决策 -> 409
    await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-ticket`)
      .send({ toolCallId: 'tc_hitl_1' })
      .expect(409);
    await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskId}/hitl-decision`)
      .send({ toolCallId: 'tc_hitl_1', decision: 'reject' })
      .expect(409);

    expect(persistence.tasks.get(taskId)?.status).toBe(TaskStatus.REJECTED);

    // 批准执行阶段底层工具抛出异常时，收敛任务为 FAILED 并向客户端回传异常
    const taskErr = newAiTaskId();
    const ticketSvc = app.get(ActionTicketService);
    const taskReg = app.get(TaskRegistryService);
    const failArgs = { taskId: 't_err', assignee: 'xiaowang', comment: 'err' };
    const failTicket = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskErr,
      toolCallId: 'tc_err',
      toolName: 'approval_transfer_task',
      args: failArgs,
    });
    await persistence.taskStorage.createTaskRun(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      {
        id: taskErr,
        sessionId: 'aisess_err',
        prompt: 'err test',
        status: TaskStatus.WAITING_APPROVAL,
      },
    );
    taskReg.registerOwnership(taskErr, 'tnt_demo', 'un_alice', 'aisess_err');
    const errRec = taskReg.createTask(taskErr, TaskStatus.WAITING_APPROVAL);
    errRec.data = {
      initialContext: { tenantId: 'tnt_demo', user: { membershipId: 'un_alice' } },
      effectiveSessionId: 'aisess_err',
      stepCount: 1,
      messages: [],
      pendingTools: [
        {
          toolCallId: 'tc_err',
          toolName: 'approval_transfer_task',
          args: failArgs,
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
        },
      ],
    };
    transferExecuteSpy.mockRejectedValueOnce(new Error('engine down'));
    await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskErr}/hitl-decision`)
      .set('x-action-ticket', failTicket.ticket)
      .send({
        toolCallId: 'tc_err',
        decision: 'approve',
        actionTicket: failTicket.ticket,
        args: failArgs,
      })
      .expect(422);
    expect(taskReg.getTask(taskErr)?.tombstone?.status).toBe(TaskStatus.FAILED);

    // 多节点/冷态 DB 回填路径：TaskRegistry 无记录但 DB 中存在 WAITING_APPROVAL 任务与消息 parts
    const taskCold = newAiTaskId();
    const coldArgs = { taskId: 't_cold', assignee: 'xiaowang', comment: '冷态' };
    const coldTicket = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskCold,
      toolCallId: 'tc_cold',
      toolName: 'approval_transfer_task',
      args: coldArgs,
    });
    await persistence.taskStorage.createTaskRun(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      {
        id: taskCold,
        sessionId: 'aisess_cold',
        prompt: 'cold node hitl',
        status: TaskStatus.WAITING_APPROVAL,
        recoveryContext: {
          lastAssistantMessageId: `asst_${taskCold}`,
          model: 'deepseek-chat',
          streamEpoch: 1,
          messages: [
            {
              id: `asst_${taskCold}`,
              role: 'assistant',
              content: '',
              toolInvocations: [
                {
                  state: 'call',
                  toolCallId: 'tc_cold',
                  toolName: 'approval_transfer_task',
                  args: coldArgs,
                },
              ],
              parts: [
                {
                  type: 'tool-invocation',
                  toolInvocation: {
                    state: 'call',
                    toolCallId: 'tc_cold',
                    toolName: 'approval_transfer_task',
                    args: coldArgs,
                  },
                },
              ],
            },
          ],
          pendingTools: [
            {
              toolCallId: 'tc_cold',
              toolName: 'approval_transfer_task',
              args: coldArgs,
              executionMode: ExecutionMode.HITL_CONFIRM,
              requiresApproval: true,
              actionTicket: coldTicket.ticket,
              ticketNonce: coldTicket.payload.nonce,
              ticketExpiresAt: coldTicket.expiresAt,
              proposalVersion: 1,
              argsHash: coldTicket.payload.argsHash,
            },
          ],
        },
      },
    );

    const coldRefresh = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskCold}/hitl-ticket`)
      .send({
        toolCallId: 'tc_cold',
        args: { taskId: 't_cold', assignee: 'lixiao', comment: '冷态改参' },
      })
      .expect(200);
    expect(coldRefresh.body.data.proposalVersion).toBe(2);

    // 不传 args 时默认沿用 pendingTool.args 提交批准
    const coldApprove = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskCold}/hitl-decision`)
      .set('x-action-ticket', coldRefresh.body.data.actionTicket)
      .send({
        toolCallId: 'tc_cold',
        decision: 'approve',
      })
      .expect(200);
    expect(coldApprove.body.data.result).toMatchObject({
      ok: true,
      taskId: 't_cold',
      transferredTo: 'lixiao',
    });

    // HUMAN_ONLY 工具混入 pendingTools 时，/hitl-ticket 与 /hitl-decision 均 10006 拦截
    const toolReg = app.get(ServerToolRegistry);
    toolReg.registerTool(
      defineServerTool({
        name: 'approval_force_terminate',
        label: '强行作废',
        description: 'human only',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: async () => ({}),
      }),
    );
    const taskHo = newAiTaskId();
    const hoTicket = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskHo,
      toolCallId: 'tc_ho',
      toolName: 'approval_force_terminate',
      args: {},
    });
    taskReg.registerOwnership(taskHo, 'tnt_demo', 'un_alice', 'aisess_ho');
    const hoRec = taskReg.createTask(taskHo, TaskStatus.WAITING_APPROVAL);
    hoRec.data = {
      effectiveSessionId: 'aisess_ho',
      pendingTools: [{ toolCallId: 'tc_ho', toolName: 'approval_force_terminate', args: {} }],
    };

    const hoTicketRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskHo}/hitl-ticket`)
      .send({ toolCallId: 'tc_ho', args: {} })
      .expect(403);
    expect(hoTicketRes.body.code).toBe(ErrorCode.AI_HUMAN_ONLY_ACTION);

    const hoDecisionRes = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskHo}/hitl-decision`)
      .set('x-action-ticket', hoTicket.ticket)
      .send({ toolCallId: 'tc_ho', decision: 'approve', args: {} })
      .expect(403);
    expect(hoDecisionRes.body.code).toBe(ErrorCode.AI_HUMAN_ONLY_ACTION);

    // 未绑定 delegate 的 AiTaskControllerBase 直接报错 INTERNAL_ERROR
    const detachedTaskCtrl = new AiTaskControllerBase(app.get(TaskCancellationService));
    await expect(
      detachedTaskCtrl.handleRefreshHitlTicket('t', { toolCallId: 'c' }, {} as any),
    ).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });
    await expect(
      detachedTaskCtrl.handleHitlDecision('t', { toolCallId: 'c', decision: 'reject' }, {} as any),
    ).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    // 同一步存在两个 HITL 工具时：批准第 1 个返回 joined: false，批准第 2 个返回 joined: true 并推进续步
    const taskDual = newAiTaskId();
    const dualArgs1 = { taskId: 't_d1', assignee: 'xiaowang', comment: 'd1' };
    const dualArgs2 = { taskId: 't_d2', assignee: 'lixiao', comment: 'd2' };
    const dTick1 = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskDual,
      toolCallId: 'tc_d1',
      toolName: 'approval_transfer_task',
      args: dualArgs1,
    });
    const dTick2 = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: taskDual,
      toolCallId: 'tc_d2',
      toolName: 'approval_transfer_task',
      args: dualArgs2,
    });
    await persistence.taskStorage.createTaskRun(
      { tenantId: 'tnt_demo', memberId: 'un_alice' },
      { id: taskDual, sessionId: 'aisess_dual', prompt: 'dual', status: TaskStatus.WAITING_APPROVAL },
    );
    taskReg.registerOwnership(taskDual, 'tnt_demo', 'un_alice', 'aisess_dual');
    const dualRec = taskReg.createTask(taskDual, TaskStatus.WAITING_APPROVAL);
    dualRec.data = {
      initialContext: { tenantId: 'tnt_demo', user: { membershipId: 'un_alice' }, permissions: ['op:approval:todo'] },
      effectiveSessionId: 'aisess_dual',
      stepCount: 1,
      expectedHitlToolIds: ['tc_d1', 'tc_d2'],
      receivedHitlResults: {},
      messages: [],
      pendingTools: [
        {
          toolCallId: 'tc_d1',
          toolName: 'approval_transfer_task',
          args: dualArgs1,
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
        },
        {
          toolCallId: 'tc_d2',
          toolName: 'approval_transfer_task',
          args: dualArgs2,
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
        },
      ],
    };

    const firstDual = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskDual}/hitl-decision`)
      .set('x-action-ticket', dTick1.ticket)
      .send({ toolCallId: 'tc_d1', decision: 'approve', args: dualArgs1 })
      .expect(200);
    expect(firstDual.body.data.joined).toBe(false);
    expect(firstDual.body.data.status).toBe(TaskStatus.WAITING_APPROVAL);

    const secondDual = await request(app.getHttpServer())
      .post(`/ai-agent/tasks/${taskDual}/hitl-decision`)
      .set('x-action-ticket', dTick2.ticket)
      .send({ toolCallId: 'tc_d2', decision: 'approve', args: dualArgs2 })
      .expect(200);
    expect(secondDual.body.data.joined).toBe(true);
    expect(secondDual.body.data.status).toBe(TaskStatus.RUNNING);
  });

  it('【TC-M13-GW-006】混合步 (客户端工具 + HITL_CONFIRM) 允许在 WAITING_APPROVAL 回传客户端结果且绝不绕过 HITL 推进循环；含 .default()/.transform() 工具仅单次解析且哈希精确对齐', async () => {
    const persistence = createInMemoryPersistenceMocks();
    const modelFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: 'text-delta', textDelta: '混合步已完成' });
                controller.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 10, completionTokens: 5 },
                });
                controller.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: persistence.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: persistence.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: persistence.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class TestMixPersistenceModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        TestMixPersistenceModule,
        AiAgentModule.forRoot({
          endpoint: 'ai-agent/chat',
          imports: [TestMixPersistenceModule],
          modelFactory,
          contextResolver: (req: any) => ({
            tenantId: 'tnt_demo',
            user: {
              id: 'acct_alice',
              membershipId: String(req?.headers?.['x-test-member'] || 'un_alice'),
              tenantId: 'tnt_demo',
              permissions: ['op:approval:todo'],
            },
            permissions: ['op:approval:todo'],
            req,
          }),
        }),
      ],
    }).compile();

    const mixApp = moduleRef.createNestApplication();
    await mixApp.init();
    try {
      const taskMix = newAiTaskId();
      const taskReg = mixApp.get(TaskRegistryService);
      const aggregation = mixApp.get(TaskAggregationService);
      const ticketSvc = mixApp.get(ActionTicketService);
      const registry = mixApp.get(ServerToolRegistry);
      aggregation.initTask(taskMix, true);
      aggregation.completeServerToolsAndJoin(taskMix, []);

      let transformCounter = 0;
      const executedPayloads: any[] = [];
      registry.registerTool(
        defineServerTool({
          name: 'hitl_transform_default_tool',
          label: '非幂等转换与默认值 HITL 工具',
          description: '验证 .transform() 仅运行一次且 .default() 不导致 argsHash 失配',
          parameters: z.object({
            itemId: z.string().min(1),
            amount: z.number().transform((v) => {
              transformCounter += 1;
              return v * 10;
            }),
            priority: z.string().default('normal'),
          }),
          outputSchema: z.object({ ok: z.boolean(), received: z.any() }),
          requiredOpCode: 'op:approval:todo',
          executionMode: ExecutionMode.HITL_CONFIRM,
          execute: async (args) => {
            executedPayloads.push(args);
            return { ok: true, received: args };
          },
        }),
      );

      const mixHitlInitArgs = { itemId: 'item_init', amount: 20, priority: 'normal' };
      const mixTickInit = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskMix,
        toolCallId: 'tc_hitl_mix',
        toolName: 'hitl_transform_default_tool',
        args: mixHitlInitArgs,
      });

      await persistence.taskStorage.createTaskRun(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        { id: taskMix, sessionId: 'aisess_mix', prompt: 'mix step', status: TaskStatus.WAITING_APPROVAL },
      );
      taskReg.registerOwnership(taskMix, 'tnt_demo', 'un_alice', 'aisess_mix');
      const mixRec = taskReg.createTask(taskMix, TaskStatus.WAITING_APPROVAL);
      mixRec.data = {
        initialContext: {
          tenantId: 'tnt_demo',
          user: { membershipId: 'un_alice' },
          permissions: ['op:approval:todo'],
        },
        effectiveSessionId: 'aisess_mix',
        stepCount: 1,
        stepToolsSealed: true,
        expectedClientToolIds: ['tc_cli_mix'],
        expectedHitlToolIds: ['tc_hitl_mix'],
        receivedClientResults: {},
        receivedHitlResults: {},
        stepServerResults: [],
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_cli_mix',
            toolName: 'ui_open_approval_detail',
            executor: 'client',
            args: { id: 'item_init' },
          },
          {
            toolCallId: 'tc_hitl_mix',
            toolName: 'hitl_transform_default_tool',
            executor: 'server',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: mixTickInit.ticket,
            proposalVersion: 1,
            argsHash: mixTickInit.payload.argsHash,
            args: mixHitlInitArgs,
          },
        ],
      };

      // 1. 客户端结果在 WAITING_APPROVAL 下提交：不得报 409，也不得提前推进循环（joined: false）
      const clientSubmitRes = await request(mixApp.getHttpServer())
        .post('/ai-agent/chat/client-tools')
        .send({
          taskId: taskMix,
          stepId: 'step_1',
          clientResults: [{ toolCallId: 'tc_cli_mix', result: { opened: true } }],
        });
      expect([200, 201]).toContain(clientSubmitRes.status);
      expect(clientSubmitRes.body.data.joined).toBe(false);
      expect(clientSubmitRes.body.data.waitingApproval).toBe(true);
      expect(taskReg.getTask(taskMix)?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);

      // 2. 使用不含默认字段 priority 的原始参数刷新票据 -> 触发 1 次 .transform() 并自动补齐 default
      const refreshMixRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskMix}/hitl-ticket`)
        .send({
          toolCallId: 'tc_hitl_mix',
          args: { itemId: 'item_new', amount: 5 },
        })
        .expect(200);

      expect(transformCounter).toBe(1);
      expect(refreshMixRes.body.data.args).toEqual({
        itemId: 'item_new',
        amount: 50,
        priority: 'normal',
      });
      const mixTicketV2 = refreshMixRes.body.data.actionTicket as string;

      // 3. 前端带回刷新后的参数批准执行 -> 绝不二次触发 .transform()，且联合前置客户端结果一起 joined: true 推进循环
      const approveMixRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskMix}/hitl-decision`)
        .set('x-action-ticket', mixTicketV2)
        .send({
          toolCallId: 'tc_hitl_mix',
          decision: 'approve',
          actionTicket: mixTicketV2,
          args: refreshMixRes.body.data.args,
        })
        .expect(200);

      expect(transformCounter).toBe(1);
      expect(executedPayloads).toEqual([{ itemId: 'item_new', amount: 50, priority: 'normal' }]);
      expect(approveMixRes.body.data.joined).toBe(true);
      expect(approveMixRes.body.data.status).toBe(TaskStatus.RUNNING);

      // 4. 混合步「先批准 HITL -> 再提交客户端结果」：应返回 WAITING_INPUT，且完整保留 HITL 产出透传至续步模型
      const taskMix2 = newAiTaskId();
      let streamTransformCount = 0;
      const hitlExecResults: any[] = [];
      registry.registerTool(
        defineServerTool({
          name: 'hitl_single_transform_stream_tool',
          label: '流式单次 Transform 工具',
          description: '验证 AI SDK streamText 管线下非幂等 .transform() 绝不在 processToolCallMetadataAndTicket 双重执行',
          parameters: z.object({
            docId: z.string().min(1),
            factor: z.number().transform((n) => {
              streamTransformCount += 1;
              return n * 100;
            }),
            tag: z.string().default('auto_tag'),
          }),
          outputSchema: z.object({ ok: z.boolean(), saved: z.any() }),
          requiredOpCode: 'op:approval:todo',
          executionMode: ExecutionMode.HITL_CONFIRM,
          execute: async (args) => {
            hitlExecResults.push(args);
            return { ok: true, saved: args };
          },
        }),
      );

      // 验证首轮 AI SDK 流式工具调用 (.transform 仅运行 1 次，且 8: metadata 包含归一化 args)
      const streamModel = new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'tool-call',
                toolCallType: 'function',
                toolCallId: 'tc_stream_single_1',
                toolName: 'hitl_single_transform_stream_tool',
                args: JSON.stringify({ docId: 'D-99', factor: 3 }),
              });
              controller.enqueue({
                type: 'finish',
                finishReason: 'tool-calls',
                usage: { promptTokens: 5, completionTokens: 5 },
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });
      modelFactory.createModel.mockResolvedValueOnce(streamModel);

      const chatStreamTaskId = newAiTaskId();
      const chatStreamRes = await request(mixApp.getHttpServer())
        .post('/ai-agent/chat')
        .set('x-agent-task-id', chatStreamTaskId)
        .set('x-agent-task-timestamp', Date.now().toString())
        .send({
          sessionId: 'aisess_single_tf',
          prompt: 'run hitl transform once',
        })
        .expect(200);

      // AI SDK 管线仅运行过 1 次 .transform() (3 -> 300)，且 8: tool_metadata 包含归一化后的 args
      expect(streamTransformCount).toBe(1);
      expect(chatStreamRes.text).toContain('"type":"tool_metadata"');
      expect(chatStreamRes.text).toContain('"factor":300');
      const savedStreamPending = taskReg.getTask(chatStreamTaskId)?.record?.data?.pendingTools?.[0];
      expect(savedStreamPending?.args).toEqual({
        docId: 'D-99',
        factor: 300,
        tag: 'auto_tag',
      });

      // 先批准 HITL 再交客户端工具的完整混合步验证
      const mix2Args = { itemId: 'm2', amount: 40, priority: 'normal' };
      const tickMix2 = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskMix2,
        toolCallId: 'tc_hitl_mix2',
        toolName: 'hitl_transform_default_tool',
        args: mix2Args,
      });
      aggregation.initTask(taskMix2, true);
      await persistence.taskStorage.createTaskRun(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        { id: taskMix2, sessionId: 'aisess_mix2', prompt: 'mix2', status: TaskStatus.WAITING_APPROVAL },
      );
      taskReg.registerOwnership(taskMix2, 'tnt_demo', 'un_alice', 'aisess_mix2');
      const mix2Rec = taskReg.createTask(taskMix2, TaskStatus.WAITING_APPROVAL);
      mix2Rec.data = {
        initialContext: {
          tenantId: 'tnt_demo',
          user: { membershipId: 'un_alice' },
          permissions: ['op:approval:todo'],
        },
        effectiveSessionId: 'aisess_mix2',
        stepCount: 1,
        stepToolsSealed: true,
        expectedClientToolIds: ['tc_cli_mix2'],
        expectedHitlToolIds: ['tc_hitl_mix2'],
        receivedClientResults: {},
        receivedHitlResults: {},
        stepServerResults: [],
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_cli_mix2',
            toolName: 'ui_open_approval_detail',
            executor: 'client',
            args: { id: 'm2' },
          },
          {
            toolCallId: 'tc_hitl_mix2',
            toolName: 'hitl_transform_default_tool',
            executor: 'server',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: tickMix2.ticket,
            proposalVersion: 1,
            argsHash: tickMix2.payload.argsHash,
            args: mix2Args,
          },
        ],
      };

      const approveFirstRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskMix2}/hitl-decision`)
        .set('x-action-ticket', tickMix2.ticket)
        .send({ toolCallId: 'tc_hitl_mix2', decision: 'approve', args: mix2Args })
        .expect(200);
      expect(approveFirstRes.body.data.joined).toBe(false);
      expect(approveFirstRes.body.data.status).toBe(TaskStatus.WAITING_INPUT);

      const clientAfterRes = await request(mixApp.getHttpServer())
        .post('/ai-agent/chat/client-tools')
        .send({
          taskId: taskMix2,
          stepId: 'step_1',
          clientResults: [{ toolCallId: 'tc_cli_mix2', result: { opened: true } }],
        });
      expect([200, 201]).toContain(clientAfterRes.status);
      expect(clientAfterRes.body.data.joined).toBe(true);
      expect(clientAfterRes.body.data.aggregatedResults.server).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            toolCallId: 'tc_hitl_mix2',
            result: { ok: true, received: mix2Args },
          }),
        ]),
      );

      // P1-Fix1: 仅持久化在 DB（taskRegistry 与 aggregation 均无内存态）的混合步通过 ensureHitlTaskRecord 懒恢复后，先批准 HITL 再交客户端工具不得卡死在 WAITING_INPUT
      const taskLazy = newAiTaskId();
      const lazyArgs = { itemId: 'm_lazy', amount: 15, priority: 'normal' };
      const tickLazy = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskLazy,
        toolCallId: 'tc_hitl_lazy',
        toolName: 'hitl_transform_default_tool',
        args: lazyArgs,
      });
      await persistence.taskStorage.createTaskRun(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        { id: taskLazy, sessionId: 'aisess_lazy', prompt: 'lazy mixed', status: TaskStatus.RUNNING },
      );
      await persistence.taskStorage.transitionState(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        taskLazy,
        TaskStatus.RUNNING,
        TaskStatus.WAITING_APPROVAL,
        {
          currentStep: 1,
          recoveryContext: {
            lastAssistantMessageId: 'asst_lazy',
            model: 'deepseek-chat',
            streamEpoch: 1,
            messages: [],
            pendingTools: [
              {
                toolCallId: 'tc_cli_lazy',
                toolName: 'ui_open_approval_detail',
                executor: 'client',
                args: { id: 'lazy_item' },
              } as any,
              {
                toolCallId: 'tc_hitl_lazy',
                toolName: 'hitl_transform_default_tool',
                executor: 'server',
                executionMode: ExecutionMode.HITL_CONFIRM,
                requiresApproval: true,
                actionTicket: tickLazy.ticket,
                proposalVersion: 1,
                argsHash: tickLazy.payload.argsHash,
                args: lazyArgs,
              } as any,
            ],
          },
        },
      );
      expect(aggregation.getState(taskLazy)).toBeUndefined();

      const lazyApproveRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskLazy}/hitl-decision`)
        .set('x-action-ticket', tickLazy.ticket)
        .send({ toolCallId: 'tc_hitl_lazy', decision: 'approve', args: lazyArgs })
        .expect(200);
      expect(lazyApproveRes.body.data.status).toBe(TaskStatus.WAITING_INPUT);
      expect(lazyApproveRes.body.data.joined).toBe(false);
      expect(aggregation.getState(taskLazy)).toBeDefined();

      const lazyClientRes = await request(mixApp.getHttpServer())
        .post('/ai-agent/chat/client-tools')
        .send({
          taskId: taskLazy,
          stepId: 'step_1',
          clientResults: [{ toolCallId: 'tc_cli_lazy', result: { opened: true } }],
        });
      expect([200, 201]).toContain(lazyClientRes.status);
      expect(lazyClientRes.body.data.joined).toBe(true);
      expect(lazyClientRes.body.data.aggregatedResults.server).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            toolCallId: 'tc_hitl_lazy',
            result: { ok: true, received: lazyArgs },
          }),
        ]),
      );

      // P1-Fix2: 混合步并发窗口（HITL 正在执行 RUNNING + /client-tools 到达）不得把状态打回 WAITING_APPROVAL 击穿锁
      let releaseSlowHitl!: () => void;
      const slowHitlStarted = new Promise<void>((resolveStarted) => {
        registry.registerTool(
          defineServerTool({
            name: 'hitl_slow_lock_tool',
            label: '慢速 HITL 互斥锁工具',
            description: '模拟 HITL 执行期间并发到达 /client-tools 与二次批准',
            parameters: z.object({ itemId: z.string() }),
            outputSchema: z.object({ locked: z.boolean() }),
            requiredOpCode: 'op:approval:todo',
            executionMode: ExecutionMode.HITL_CONFIRM,
            execute: async () => {
              resolveStarted();
              await new Promise<void>((resolveDone) => {
                releaseSlowHitl = resolveDone;
              });
              return { locked: true };
            },
          }),
        );
      });

      const taskRace = newAiTaskId();
      const raceArgs = { itemId: 'race_1' };
      const tickRace = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskRace,
        toolCallId: 'tc_hitl_race',
        toolName: 'hitl_slow_lock_tool',
        args: raceArgs,
      });
      const tickRaceExtra = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskRace,
        toolCallId: 'tc_hitl_race_extra',
        toolName: 'hitl_transform_default_tool',
        args: { itemId: 'r2', amount: 2, priority: 'normal' },
      });
      aggregation.initTask(taskRace, true);
      await persistence.taskStorage.createTaskRun(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        { id: taskRace, sessionId: 'aisess_race', prompt: 'race mixed', status: TaskStatus.WAITING_APPROVAL },
      );
      taskReg.registerOwnership(taskRace, 'tnt_demo', 'un_alice', 'aisess_race');
      const raceRec = taskReg.createTask(taskRace, TaskStatus.WAITING_APPROVAL);
      raceRec.data = {
        initialContext: {
          tenantId: 'tnt_demo',
          user: { membershipId: 'un_alice' },
          permissions: ['op:approval:todo'],
        },
        effectiveSessionId: 'aisess_race',
        stepCount: 1,
        stepToolsSealed: true,
        expectedClientToolIds: ['tc_cli_race'],
        expectedHitlToolIds: ['tc_hitl_race', 'tc_hitl_race_extra'],
        receivedClientResults: {},
        receivedHitlResults: {},
        stepServerResults: [],
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_cli_race',
            toolName: 'ui_open_approval_detail',
            executor: 'client',
            args: { id: 'race' },
          },
          {
            toolCallId: 'tc_hitl_race',
            toolName: 'hitl_slow_lock_tool',
            executor: 'server',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: tickRace.ticket,
            proposalVersion: 1,
            argsHash: tickRace.payload.argsHash,
            args: raceArgs,
          },
          {
            toolCallId: 'tc_hitl_race_extra',
            toolName: 'hitl_transform_default_tool',
            executor: 'server',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: tickRaceExtra.ticket,
            proposalVersion: 1,
            argsHash: tickRaceExtra.payload.argsHash,
            args: { itemId: 'r2', amount: 2, priority: 'normal' },
          },
        ],
      };

      const slowApprovePromise = request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskRace}/hitl-decision`)
        .set('x-action-ticket', tickRace.ticket)
        .send({ toolCallId: 'tc_hitl_race', decision: 'approve', args: raceArgs })
        .expect(200)
        .then((res) => res);

      await slowHitlStarted;
      expect(taskReg.getTask(taskRace)?.record?.status).toBe(TaskStatus.RUNNING);

      // 并发期间回传客户端工具：不得将 status 从 RUNNING 改回 WAITING_APPROVAL
      const concurrentClientRes = await request(mixApp.getHttpServer())
        .post('/ai-agent/chat/client-tools')
        .send({
          taskId: taskRace,
          stepId: 'step_1',
          clientResults: [{ toolCallId: 'tc_cli_race', result: { opened: true } }],
        });
      expect([200, 201]).toContain(concurrentClientRes.status);
      expect(concurrentClientRes.body.data.joined).toBe(false);
      expect(concurrentClientRes.body.data.waitingApproval).toBe(true);
      expect(taskReg.getTask(taskRace)?.record?.status).toBe(TaskStatus.RUNNING);

      // 并发期间尝试对第二枚 HITL 工具发起审批，仍必须被互斥锁拦截 409
      await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskRace}/hitl-decision`)
        .set('x-action-ticket', tickRaceExtra.ticket)
        .send({
          toolCallId: 'tc_hitl_race_extra',
          decision: 'approve',
          args: { itemId: 'r2', amount: 2, priority: 'normal' },
        })
        .expect(409);

      releaseSlowHitl();
      const slowDoneRes = await slowApprovePromise;
      expect(slowDoneRes.body.data.status).toBe(TaskStatus.WAITING_APPROVAL);

      // 批准最后一枚 HITL 工具 -> 客户端结果已在并发时入库，应直接 joined: true 并推进续步
      const finalApproveRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskRace}/hitl-decision`)
        .set('x-action-ticket', tickRaceExtra.ticket)
        .send({
          toolCallId: 'tc_hitl_race_extra',
          decision: 'approve',
          args: { itemId: 'r2', amount: 2, priority: 'normal' },
        })
        .expect(200);
      expect(finalApproveRes.body.data.status).toBe(TaskStatus.RUNNING);
      expect(finalApproveRes.body.data.joined).toBe(true);

      // P1-Fix3: 进入 WAITING_APPROVAL 挂起态期间，RunAbortManager 全局计时器必须暂停，
      // 即使等待超过 totalTimeoutMs 且点击 /hitl-ticket 刷新票据，也绝不误报 10014 Task execution timed out
      const waitPauseModel = new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'tool-call',
                toolCallType: 'function',
                toolCallId: 'tc_hitl_nt',
                toolName: 'hitl_single_transform_stream_tool',
                args: JSON.stringify({ docId: 'D-NT', factor: 2 }),
              });
              controller.enqueue({
                type: 'finish',
                finishReason: 'tool-calls',
                usage: { promptTokens: 5, completionTokens: 5 },
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });
      modelFactory.createModel.mockResolvedValueOnce(waitPauseModel);

      const taskWaitNoTimeout = newAiTaskId();
      const abortMgr = mixApp.get(RunAbortManager);
      await request(mixApp.getHttpServer())
        .post('/ai-agent/chat')
        .set('x-agent-task-id', taskWaitNoTimeout)
        .set('x-agent-task-timestamp', Date.now().toString())
        .send({
          sessionId: 'aisess_wait_nt',
          prompt: 'wait without timeout',
          totalTimeoutMs: 60,
        })
        .expect(200);
      expect(taskReg.getTask(taskWaitNoTimeout)?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);

      // 等待 150ms（超过 totalTimeoutMs=60ms 两倍）并刷新票据：任务不得超时失败
      await new Promise((r) => setTimeout(r, 150));
      expect(taskReg.getTask(taskWaitNoTimeout)?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);
      expect(abortMgr.getAbortReason(taskWaitNoTimeout)).toBeUndefined();
      const ntRefresh = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskWaitNoTimeout}/hitl-ticket`)
        .send({ toolCallId: 'tc_hitl_nt' })
        .expect(200);
      expect(ntRefresh.body.data.proposalVersion).toBe(2);
      abortMgr.dispose(taskWaitNoTimeout);

      // P1-Fix4: 业务参数校验报错（AI_TOOL_VALIDATION_FAILED，例如 Cannot transfer approval task to yourself）
      // 不得将任务永久标为 FAILED，必须回退到 WAITING_APPROVAL，允许用户在卡片修改参数换票后继续批准成功
      registry.registerTool(
        defineServerTool({
          name: 'hitl_self_transfer_guard_tool',
          label: '自转办校验工具',
          description: '模拟业务层抛出 AI_TOOL_VALIDATION_FAILED 后可回退修改参数重试',
          parameters: z.object({ targetUserId: z.string().min(1) }),
          outputSchema: z.object({ ok: z.boolean(), targetUserId: z.string() }),
          requiredOpCode: 'op:approval:todo',
          executionMode: ExecutionMode.HITL_CONFIRM,
          isWriteOperation: true,
          writeProtocol: 'external_idempotent_fencing',
          reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' as const }),
          execute: async (args) => {
            if (args.targetUserId === 'un_alice') {
              const { BusinessException } = await import('@supertoolmarket/ai-agent-core');
              throw new BusinessException(
                ErrorCode.AI_TOOL_VALIDATION_FAILED,
                'Cannot transfer approval task to yourself',
              );
            }
            return { ok: true, targetUserId: args.targetUserId };
          },
        }),
      );

      const taskSelfGuard = newAiTaskId();
      const tickSelf = ticketSvc.issueTicket({
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: taskSelfGuard,
        toolCallId: 'tc_self_1',
        toolName: 'hitl_self_transfer_guard_tool',
        args: { targetUserId: 'un_alice' },
      });
      await persistence.taskStorage.createTaskRun(
        { tenantId: 'tnt_demo', memberId: 'un_alice' },
        { id: taskSelfGuard, sessionId: 'aisess_self', prompt: 'self guard', status: TaskStatus.WAITING_APPROVAL },
      );
      taskReg.registerOwnership(taskSelfGuard, 'tnt_demo', 'un_alice', 'aisess_self');
      const selfRec = taskReg.createTask(taskSelfGuard, TaskStatus.WAITING_APPROVAL);
      selfRec.data = {
        initialContext: {
          tenantId: 'tnt_demo',
          user: { membershipId: 'un_alice' },
          permissions: ['op:approval:todo'],
        },
        effectiveSessionId: 'aisess_self',
        stepCount: 1,
        stepToolsSealed: true,
        expectedHitlToolIds: ['tc_self_1'],
        receivedHitlResults: {},
        messages: [],
        pendingTools: [
          {
            toolCallId: 'tc_self_1',
            toolName: 'hitl_self_transfer_guard_tool',
            executor: 'server',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: tickSelf.ticket,
            proposalVersion: 1,
            argsHash: tickSelf.payload.argsHash,
            args: { targetUserId: 'un_alice' },
          },
        ],
      };

      const selfErrRes = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskSelfGuard}/hitl-decision`)
        .set('x-action-ticket', tickSelf.ticket)
        .send({ toolCallId: 'tc_self_1', decision: 'approve', args: { targetUserId: 'un_alice' } })
        .expect(400);
      expect(selfErrRes.body.code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
      expect(taskReg.getTask(taskSelfGuard)?.record?.status).toBe(TaskStatus.WAITING_APPROVAL);

      // 修正参数为 xiaowang 重新换票并批准 -> 成功执行
      const fixedRefresh = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskSelfGuard}/hitl-ticket`)
        .send({ toolCallId: 'tc_self_1', args: { targetUserId: 'xiaowang' } })
        .expect(200);
      const fixedApprove = await request(mixApp.getHttpServer())
        .post(`/ai-agent/tasks/${taskSelfGuard}/hitl-decision`)
        .set('x-action-ticket', fixedRefresh.body.data.actionTicket)
        .send({
          toolCallId: 'tc_self_1',
          decision: 'approve',
          args: { targetUserId: 'xiaowang' },
        })
        .expect(200);
      expect(fixedApprove.body.data.result).toEqual({ ok: true, targetUserId: 'xiaowang' });
    } finally {
      await mixApp.close();
    }
  });
});
