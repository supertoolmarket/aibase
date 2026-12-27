import { describe, it, expect, vi } from 'vitest';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { createMockModelV4 } from '../_helpers/mock-model-v4';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  STORAGE_PROVIDER_TOKEN,
  TaskStatus,
  newAiTaskId,
  type AiLedgerStorageProvider,
  type AiStorageProvider,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import { AiAgentModule } from '../../src/ai-agent.module';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { TaskEventBuffer } from '../../src/runtime/task-event-buffer';
import { normalizeTasksEndpoint, AiTaskControllerBase } from '../../src/controllers/ai-task.controller';
import { TaskCancellationService } from '../../src/task/task-cancellation.service';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';

function createStorageMocks() {
  const storageProvider: AiStorageProvider = {
    createSession: vi.fn(async (ctx, input) => ({
      id: 'aisess_mock_1',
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
    createTaskRun: vi.fn(async (ctx, summary) => ({
      id: summary.id || newAiTaskId(),
      tenantId: ctx.tenantId,
      userId: ctx.memberId,
      sessionId: summary.sessionId || 'default',
      prompt: summary.prompt || '',
      status: summary.status || TaskStatus.RUNNING,
      streamEpoch: summary.streamEpoch ?? 1,
      currentStep: 0,
      maxSteps: 5,
      checkpoints: [],
      cancelRequested: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
    getTaskRun: vi.fn(async () => null),
    getTaskRunForUpdate: vi.fn(async () => null),
    transitionState: vi.fn(async (_ctx, id, _from, targetState, patch) => ({
      id,
      tenantId: 'tnt_demo',
      userId: 'un_alice',
      sessionId: 'default',
      prompt: '',
      status: targetState,
      streamEpoch: 1,
      currentStep: 0,
      maxSteps: 5,
      checkpoints: [],
      cancelRequested: Boolean(patch?.cancelRequested),
      cancelStage: patch?.cancelStage,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })),
    appendCheckpoint: vi.fn(async () => undefined),
    findUnfinishedTaskRuns: vi.fn(async () => []),
  };

  const ledgerStorage: AiLedgerStorageProvider = {
    preBindLedger: vi.fn(),
    getLedger: vi.fn(),
    getLedgerByIdempotencyKey: vi.fn(),
    hasAnyWriteOperations: vi.fn(async () => false),
    listWriteOperations: vi.fn(async () => []),
    atomicIncrementFencingToken: vi.fn(async () => 2),
    updateLedgerStatus: vi.fn(async () => undefined),
    atomicTakeoverLease: vi.fn(async () => ({ success: true, newFencingToken: 2 })),
  };

  return { storageProvider, taskStorage, ledgerStorage };
}

describe('M12 网关统一取消收口、续流代际重置与启动 Fail-Fast (TC-M12-GW-001 ~ 003 & BOOT-001)', () => {
  it('【TC-M12-GW-001】旧端点 /chat/cancel 已回收 (404)，新端点 /tasks/:id/cancel 返回标准响应', async () => {
    const mocks = createStorageMocks();
    const taskId = newAiTaskId();
    (mocks.taskStorage.getTaskRunForUpdate as any).mockResolvedValue({
      id: taskId,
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
    });

    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: mocks.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: mocks.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class TestStorageModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        TestStorageModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          persistence: { enabled: true },
          contextResolver: () => ({
            tenantId: 'tnt_demo',
            user: { id: 'un_alice', membershipId: 'un_alice', tenantId: 'tnt_demo' },
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    // 1. 旧端点 /api/ai-agent/chat/cancel 必须已被回收返回 404
    await request(app.getHttpServer())
      .post('/api/ai-agent/chat/cancel')
      .send({ taskId })
      .expect(404);

    // 2. 统一新端点 POST /api/ai-agent/tasks/:id/cancel 返回 { code: 0, data: { taskId, cancelStage, ... }, message }
    const res = await request(app.getHttpServer())
      .post(`/api/ai-agent/tasks/${taskId}/cancel`)
      .send({ reason: 'user stopped' })
      .expect(200);

    expect(res.body.code).toBe(ErrorCode.SUCCESS);
    expect(res.body.data).toEqual({
      taskId,
      cancelStage: 'pre_execution',
      confirmedOperations: [],
      reconcileRequired: false,
    });
    expect(res.body.message).toBeTruthy();

    // 3. GET /api/ai-agent/tasks/:id 查询任务详情与属主校验
    (mocks.taskStorage.getTaskRun as any).mockResolvedValueOnce({
      id: taskId,
      tenantId: 'tnt_demo',
      userId: 'un_alice',
      sessionId: 'aisess_1',
      prompt: 'test',
      status: TaskStatus.CANCELLED,
      streamEpoch: 1,
      currentStep: 0,
      maxSteps: 5,
      checkpoints: [],
      cancelRequested: true,
      cancelStage: 'pre_execution',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const getRes = await request(app.getHttpServer())
      .get(`/api/ai-agent/tasks/${taskId}`)
      .expect(200);
    expect(getRes.body.code).toBe(ErrorCode.SUCCESS);
    expect(getRes.body.data.id).toBe(taskId);

    // 4. 跨成员查询被拒绝 403
    (mocks.taskStorage.getTaskRun as any).mockResolvedValueOnce({
      id: taskId,
      tenantId: 'tnt_demo',
      userId: 'un_other_user',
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
    });
    await request(app.getHttpServer())
      .get(`/api/ai-agent/tasks/${taskId}`)
      .expect(403);

    // 5. 不存在任务返回 404
    (mocks.taskStorage.getTaskRun as any).mockResolvedValueOnce(null);
    await request(app.getHttpServer())
      .get('/api/ai-agent/tasks/aitask_nonexistent0000001')
      .expect(404);

    await app.close();
  });

  it('【TC-M12-GW-002】服务重启后 /resume 独立 streamEpoch 与空缓冲优先触发 snapshot_reset，同代际超前游标仍抛 400', async () => {
    const taskId = newAiTaskId();

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          contextResolver: () => ({
            tenantId: 'tnt_demo',
            user: { id: 'un_alice', tenantId: 'tnt_demo' },
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const taskRegistry = app.get(TaskRegistryService);
    const eventBuffer = app.get(TaskEventBuffer);

    // 1. 模拟服务重启后恢复的任务：在 TaskRegistryService 中存在 (streamEpoch = 2)，但 TaskEventBuffer 为空 (maxSeq = 0)
    taskRegistry.registerOwnership(taskId, 'tnt_demo', 'un_alice', 'aisess_1');
    const rec = taskRegistry.createTask(taskId, TaskStatus.WAITING_INPUT);
    rec.data = {
      streamEpoch: 2,
      stepCount: 2,
      messages: [{ id: 'm1', role: 'assistant', content: 'recovered content' }],
    };

    // 在 /resume 实际订阅事件流之后再推进终态并关闭缓冲，杜绝慢机/类型检查并发下的竞态超时
    const origSubscribe = eventBuffer.subscribe.bind(eventBuffer);
    vi.spyOn(eventBuffer, 'subscribe').mockImplementation((tid, onFrame, onFinish) => {
      const unsub = origSubscribe(tid, onFrame, onFinish);
      if (tid === taskId) {
        queueMicrotask(() => {
          taskRegistry.setTaskStatus(taskId, TaskStatus.COMPLETED);
          eventBuffer.finishTask(taskId);
        });
      }
      return unsub;
    });

    const resumeRes = await request(app.getHttpServer())
      .post('/api/ai-agent/chat/resume')
      .set('Last-Event-ID', `${taskId}:15`)
      .send({ taskId, lastSeq: 15, streamEpoch: 1 })
      .expect(200);

    expect(resumeRes.text).toContain('event: snapshot_reset');
    expect(resumeRes.text).toContain('"streamEpoch":2');
    expect(resumeRes.text).toContain('recovered content');

    // 2. 对照测试：同代际非恢复态 (streamEpoch: 2 且 buffer 非空 maxSeq: 10)，传入超前游标 lastSeq = 99 严格返回 400 AI_PROTOCOL_VIOLATION
    const liveTaskId = newAiTaskId();
    taskRegistry.registerOwnership(liveTaskId, 'tnt_demo', 'un_alice', 'aisess_1');
    const liveRec = taskRegistry.createTask(liveTaskId, TaskStatus.RUNNING);
    liveRec.data = { streamEpoch: 2, stepCount: 1 };
    for (let i = 1; i <= 10; i++) {
      eventBuffer.append(liveTaskId, `0:"chunk_${i}"`);
    }

    const futureErrRes = await request(app.getHttpServer())
      .post('/api/ai-agent/chat/resume')
      .set('Last-Event-ID', `${liveTaskId}:99`)
      .send({ taskId: liveTaskId, lastSeq: 99, streamEpoch: 2 })
      .expect(400);

    expect(futureErrRes.body.code).toBe(ErrorCode.AI_PROTOCOL_VIOLATION);

    await app.close();
  });

  it('【TC-M12-GW-003】handleChat 无会话或首次会话先调用 ensureSessionExists 再创建 task_run 零外键报错', async () => {
    const mocks = createStorageMocks();
    const callOrder: string[] = [];

    (mocks.storageProvider.ensureSessionExists as any).mockImplementation(async (_ctx: any, sessId: string) => {
      callOrder.push(`ensureSessionExists:${sessId}`);
      return { id: sessId };
    });
    (mocks.taskStorage.createTaskRun as any).mockImplementation(async (_ctx: any, sum: any) => {
      callOrder.push(`createTaskRun:${sum.sessionId}`);
      return { ...sum };
    });

    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: mocks.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: mocks.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class OrderStorageModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        OrderStorageModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          persistence: { enabled: true },
          modelFactory: () =>
            createMockModelV4({
              doStream: async () => ({
                stream: new ReadableStream({
                  start(c) {
                    c.enqueue({ type: 'text-delta', textDelta: 'ok' });
                    c.enqueue({
                      type: 'finish',
                      finishReason: 'stop',
                      usage: { promptTokens: 1, completionTokens: 1 },
                    });
                    c.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              }),
            }),
          contextResolver: () => ({
            tenantId: 'tnt_demo',
            user: { id: 'un_alice', membershipId: 'un_alice', tenantId: 'tnt_demo' },
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const taskId = newAiTaskId();
    await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-id', taskId)
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'hello', sessionId: 'aisess_first_time' })
      .expect(200);

    expect(callOrder).toEqual([
      'ensureSessionExists:aisess_first_time',
      'createTaskRun:aisess_first_time',
    ]);

    // 无 sessionId 或传 'default' 时自动生成 aisess_ 动态会话，严禁使用共享 'default' 主键
    callOrder.length = 0;
    const dynTaskId = newAiTaskId();
    await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-id', dynTaskId)
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'no session', sessionId: 'default' })
      .expect(200);
    expect(callOrder[0]).toMatch(/^ensureSessionExists:aisess_[0-9A-Za-z]{21}$/);
    expect(callOrder[1]).toBe(`createTaskRun:${callOrder[0].split(':')[1]}`);

    // ensureSessionExists 抛权限拒绝时严禁静默吞错
    (mocks.storageProvider.ensureSessionExists as any).mockRejectedValueOnce(
      new BusinessException(ErrorCode.AI_PERMISSION_DENIED, 'Session hijack blocked'),
    );
    await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-id', newAiTaskId())
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'hijack', sessionId: 'aisess_someone_else' })
      .expect(403);

    await app.close();
  });

  it('【TC-M12-GW-004】宿主同时存在 acct_ userId 与 un_ membershipId 时全链路属主统一为 un_ 且取消不报 403', async () => {
    const mocks = createStorageMocks();
    const taskId = newAiTaskId();
    let resolveChunk!: () => void;
    const waitHold = new Promise<void>((r) => {
      resolveChunk = r;
    });

    (mocks.taskStorage.getTaskRunForUpdate as any).mockImplementation(async (ctx: any) => ({
      id: taskId,
      tenantId: ctx.tenantId,
      userId: ctx.memberId,
      sessionId: 'aisess_owner_1',
      prompt: 'test',
      status: TaskStatus.RUNNING,
      streamEpoch: 1,
      currentStep: 0,
      maxSteps: 5,
      checkpoints: [],
      cancelRequested: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));

    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: mocks.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: mocks.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class PrincipalStorageModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        PrincipalStorageModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          persistence: { enabled: true },
          modelFactory: () =>
            createMockModelV4({
              doStream: async () => ({
                stream: new ReadableStream({
                  async start(c) {
                    c.enqueue({ type: 'text-delta', textDelta: 'thinking...' });
                    await waitHold;
                    c.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              }),
            }),
          contextResolver: () => ({
            tenantId: 'tnt_demo',
            user: {
              id: 'acct_alice_001',
              userId: 'acct_alice_001',
              accountId: 'acct_alice_001',
              membershipId: 'un_alice_001',
              tenantId: 'tnt_demo',
            },
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const taskRegistry = app.get(TaskRegistryService);
    const chatPromise = request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-id', taskId)
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'long run', sessionId: 'aisess_owner_1' });

    await new Promise((r) => setTimeout(r, 40));

    // 本人携带 un_alice_001 取消，绝不因内存误存 acct_alice_001 而报 403
    const cancelRes = await request(app.getHttpServer())
      .post(`/api/ai-agent/tasks/${taskId}/cancel`)
      .send({ reason: 'user_abort' })
      .expect(200);
    expect(cancelRes.body.code).toBe(ErrorCode.SUCCESS);
    expect(taskRegistry.hasCancelTombstone(taskId)).toBe(true);

    resolveChunk();
    await chatPromise.catch(() => {});
    await app.close();
  });

  it('【TC-M12-BOOT-001】AiAgentBootstrapService 三项存储 Token Fail-Fast 与非持久化渐进兼容', async () => {
    const mocks = createStorageMocks();

    // 场景 A: 仅有 STORAGE_PROVIDER_TOKEN，缺少 AI_TASK_STORAGE_PROVIDER_TOKEN
    @Global()
    @Module({
      providers: [{ provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider }],
      exports: [STORAGE_PROVIDER_TOKEN],
    })
    class OnlySessionMod {}

    const modA = await Test.createTestingModule({
      imports: [
        OnlySessionMod,
        AiAgentModule.forRoot({ persistence: { enabled: true } }),
      ],
    }).compile();
    await expect(modA.init()).rejects.toThrow(/AI_TASK_STORAGE_PROVIDER_TOKEN/);

    // 场景 B: 提供前两项，缺少 AI_LEDGER_STORAGE_PROVIDER_TOKEN
    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: mocks.taskStorage },
      ],
      exports: [STORAGE_PROVIDER_TOKEN, AI_TASK_STORAGE_PROVIDER_TOKEN],
    })
    class MissingLedgerMod {}

    const modB = await Test.createTestingModule({
      imports: [
        MissingLedgerMod,
        AiAgentModule.forRoot({ persistence: { enabled: true } }),
      ],
    }).compile();
    await expect(modB.init()).rejects.toThrow(/AI_LEDGER_STORAGE_PROVIDER_TOKEN/);

    // 场景 C: 三项齐备 -> 成功启动
    @Global()
    @Module({
      providers: [
        { provide: STORAGE_PROVIDER_TOKEN, useValue: mocks.storageProvider },
        { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useValue: mocks.taskStorage },
        { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useValue: mocks.ledgerStorage },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class AllThreeMod {}

    const modC = await Test.createTestingModule({
      imports: [
        AllThreeMod,
        AiAgentModule.forRoot({ persistence: { enabled: true } }),
      ],
    }).compile();
    await expect(modC.init()).resolves.toBeDefined();
    await modC.close();

    // 场景 D: persistence.enabled = false -> 零 Token 启动成功
    const modD = await Test.createTestingModule({
      imports: [AiAgentModule.forRoot({ persistence: { enabled: false } })],
    }).compile();
    await expect(modD.init()).resolves.toBeDefined();
    await modD.close();
  });

  it('AiTaskControllerBase 与 normalizeTasksEndpoint 分支与无鉴权 401 校验', async () => {
    expect(normalizeTasksEndpoint(undefined)).toBe('ai-agent/tasks');
    expect(normalizeTasksEndpoint('')).toBe('ai-agent/tasks');
    expect(normalizeTasksEndpoint('/chat/')).toBe('tasks');
    expect(normalizeTasksEndpoint('custom/tasks')).toBe('custom/tasks');

    const reg = new TaskRegistryService();
    const cancelSvc = new TaskCancellationService(
      undefined,
      undefined,
      reg,
      new RunAbortManager(),
      new ServerToolRegistry(),
    );
    const ctrl = new AiTaskControllerBase(cancelSvc, undefined, reg);

    // 未登录 401
    await expect(ctrl.handleGetTask('aitask_1', {} as any)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
    });
    await expect(ctrl.handleCancelTask('aitask_1', {}, {} as any)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
    });

    // 缺失 taskId
    const authedReq = { user: { id: 'un_1', tenantId: 't1' } } as any;
    await expect(ctrl.handleGetTask('', authedReq)).rejects.toMatchObject({
      code: ErrorCode.AI_PROTOCOL_VIOLATION,
    });
    await expect(ctrl.handleCancelTask('', {}, authedReq)).rejects.toMatchObject({
      code: ErrorCode.AI_PROTOCOL_VIOLATION,
    });

    // 仅内存 TaskRegistry 回退查询
    const memId = newAiTaskId();
    reg.registerOwnership(memId, 't1', 'un_1');
    reg.createTask(memId, TaskStatus.RUNNING);
    const memRes = await ctrl.handleGetTask(memId, authedReq);
    expect(memRes.code).toBe(ErrorCode.SUCCESS);
    expect(memRes.data.id).toBe(memId);
  });
});
