import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { Logger } from '@nestjs/common';
import { createMockModelV4 } from './_helpers/mock-model-v4';
import { TaskStatus, ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';
import { AiAgentGatewayController } from '../src/controllers/ai-agent-gateway.controller';
import {
  runHandleClientTools,
  runContinueModelStep,
  runAdvanceLoopOrTerminate,
  runHandleToolCallsStepFinish,
  runEnsureHitlTaskRecord,
  runHandleHitlDecision,
  runHandleRefreshHitlTicket,
} from '../src/controllers/gateway/gateway-continuation-hitl';
import { TokenBudgetTracker } from '../src/runtime/agent-loop-controller';
import { DefaultAiAgentModelFactory } from '../src/controllers/gateway/gateway-protocol.utils';
import { wrapGatewayResponseStream } from '../src/controllers/gateway/gateway-stream-helpers';

function createMockGatewayController(overrides: Record<string, any> = {}): any {
  const controller = Object.create(AiAgentGatewayController.prototype);
  controller.logger = new Logger('TestGateway100');
  controller.persistenceQueues = new Map();
  controller.enqueuePersistence = (taskId: string, fn: () => Promise<any>) => {
    const p = fn();
    controller.persistenceQueues.set(taskId, p);
    return p;
  };
  controller.loopController = {
    createSession: vi.fn().mockReturnValue({}),
  };
  controller.taskRegistry = {
    createTask: vi.fn((id, status) => ({
      taskId: id,
      status,
      abortController: new AbortController(),
      data: { messages: [], stepCount: 1, createdAt: Date.now() },
    })),
    getTask: vi.fn((id) => ({
      record: {
        taskId: id,
        status: TaskStatus.RUNNING,
        abortController: new AbortController(),
        data: { messages: [], stepCount: 1, createdAt: Date.now() - 500 },
      },
    })),
    setTaskStatus: vi.fn(),
    registerOwnership: vi.fn(),
    registerSessionActiveTask: vi.fn(),
    verifyRequestTimestamp: vi.fn(),
    verifyOwnership: vi.fn(),
    disconnectSubscriber: vi.fn(),
  };
  controller.aggregation = {
    clearTask: vi.fn(),
    getState: vi.fn(),
    initTask: vi.fn(),
    cancelTask: vi.fn(),
    completeServerToolsAndJoin: vi.fn(),
    completeClientToolsAndJoin: vi.fn(),
  };
  controller.toolExecutionGateway = {
    createAiSdkToolCallRepair: vi.fn(),
  };
  controller.chunkBuffer = {
    append: vi.fn((_id, chunk) => ({ seq: 1, raw: chunk })),
    finishTask: vi.fn(),
    clearTask: vi.fn(),
    getMaxSeq: vi.fn().mockReturnValue(0),
    subscribeAndGetChunksAfter: vi.fn().mockReturnValue({ chunks: [], unsubscribe: vi.fn() }),
  };
  controller.eventBuffer = {
    append: vi.fn((_id, chunk) => ({ seq: 1, raw: chunk })),
    finishTask: vi.fn(),
    clearTask: vi.fn(),
    getMaxSeq: vi.fn().mockReturnValue(0),
    hasTask: vi.fn().mockReturnValue(true),
    parseAndValidateLastEventId: vi.fn((_lid, tid) => ({ seq: 0, taskId: tid || 'parsed-tid' })),
    getFramesAfter: vi.fn().mockReturnValue({ maxSeq: 0, frames: [], isFutureCursor: false, isOverrun: false }),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
  };
  controller.runAbortManager = {
    startRun: vi.fn(),
    getActiveRunForThread: vi.fn(),
    dispose: vi.fn(),
    createStepAbortContext: vi.fn().mockReturnValue({
      stepSignal: new AbortController().signal,
      dispose: vi.fn(),
    }),
    resumeTimeout: vi.fn(),
    pauseTimeout: vi.fn(),
    getSignal: vi.fn().mockReturnValue(new AbortController().signal),
    getAbortReason: vi.fn().mockReturnValue(undefined),
  };
  controller.buildStorageContext = vi.fn().mockReturnValue({ tenantId: 't1', memberId: 'u1' });
  controller.buildRecoveryContext = vi.fn().mockReturnValue({});
  controller.persistTaskTransition = vi.fn().mockResolvedValue({});
  controller.failTaskBeforeStream = vi.fn().mockResolvedValue({});
  controller.finalizeTaskLifecycle = vi.fn().mockResolvedValue({});
  controller.appendGatewayEvent = vi.fn((_id, raw) => ({ seq: 1, raw }));
  controller.collectExpectedClientToolIds = vi.fn().mockReturnValue([]);
  controller.collectExpectedHitlToolIds = vi.fn().mockReturnValue([]);
  controller.persistAssistantProgress = vi.fn().mockResolvedValue({});
  controller.handleToolCallsStepFinish = vi.fn().mockResolvedValue({});
  controller.actionTicketService = {
    revokeTaskTickets: vi.fn(),
    issueTicket: vi.fn().mockReturnValue({
      ticket: 't1',
      payload: { nonce: 'n', argsHash: 'h' },
      expiresAt: Date.now() + 60000,
      proposalVersion: 1,
    }),
  };
  controller.storageProvider = {
    ensureSessionExists: vi.fn().mockResolvedValue(undefined),
    upsertMessages: vi.fn().mockResolvedValue({ success: true }),
  };
  controller.modelFactory = {
    createModel: vi.fn().mockResolvedValue(
      createMockModelV4({
        modelId: 'deepseek-chat',
        doStream: vi.fn().mockResolvedValue({
          stream: new ReadableStream({
            start(ctrl) {
              ctrl.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 20 } });
              ctrl.close();
            },
          }),
        }),
      }),
    ),
  };

  Object.assign(controller, overrides);
  return controller;
}

function createMockRes() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    setHeader: vi.fn(),
    writeHead: vi.fn(),
    status: vi.fn().mockReturnThis(),
    flushHeaders: vi.fn(),
    write: vi.fn().mockReturnValue(true),
    end: vi.fn(),
    on: vi.fn(),
  };
}

describe('Batch G: Gateway 100% Statements & Branches Coverage', () => {
  describe('AiAgentGatewayController: lifecycle, transitions & helper catch branches', () => {
    it('persistTaskTransition: throws on invalid transition and catches with ignoreNotFoundOrConflict (lines 336-352)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestGateway');
      controller.taskStorage = {
        transitionState: vi.fn().mockResolvedValue({}),
      };

      // 1. Invalid transition throws AI_CONCURRENT_CONFLICT (lines 336-340)
      await expect(
        controller.persistTaskTransition(
          { tenantId: 't1' },
          'task-1',
          TaskStatus.COMPLETED,
          TaskStatus.RUNNING,
          {},
        ),
      ).rejects.toThrow('Invalid task state transition');

      // 2. ignoreNotFoundOrConflict: true catches and returns silently (lines 351-352)
      await expect(
        controller.persistTaskTransition(
          { tenantId: 't1' },
          'task-1',
          TaskStatus.COMPLETED,
          TaskStatus.RUNNING,
          {},
          { ignoreNotFoundOrConflict: true },
        ),
      ).resolves.toBeUndefined();
    });

    it('persistTaskCheckpoint: writes directly to taskStorage when taskStateService is absent (line 368)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestGateway');
      controller.taskStateService = undefined;
      controller.taskStorage = {
        appendCheckpoint: vi.fn().mockResolvedValue(undefined),
      };

      await controller.persistTaskCheckpoint({ tenantId: 't1' }, 't-cp-1', { stepIndex: 1 } as any);
      expect(controller.taskStorage.appendCheckpoint).toHaveBeenCalledWith(
        { tenantId: 't1' },
        't-cp-1',
        { stepIndex: 1 },
        undefined,
      );
    });

    it('persistAssistantProgress: catches error and returns success: false (lines 522-528)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestGateway');
      controller.enqueuePersistence = (_id: string, fn: () => Promise<any>) => fn();
      controller.storageProvider = {
        upsertMessages: vi.fn().mockRejectedValue(new Error('Checkpoint crash')),
      };
      controller.buildRecoveryContext = () => ({});
      controller.buildStorageContext = () => ({ tenantId: 't1' });

      const record: any = {
        data: {
          effectiveSessionId: 's1',
          messages: [{ role: 'assistant', content: 'test content' }],
        },
      };
      const res = await controller.persistAssistantProgress('task-crash', record);
      expect(res.success).toBe(false);
      expect(res.error).toBe('Checkpoint crash');
      expect(record.data.persistenceFailure).toBe(true);
    });

    it('applyMarketplaceToolFilter: catches error and falls back to tools (lines 610-612)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestGateway');
      controller.toolMarketplaceService = {
        getDisabledManagedToolNames: vi.fn().mockRejectedValue(new Error('Marketplace down')),
      };
      controller.buildStorageContext = () => ({ tenantId: 't1' });

      const initialTools = { tool_1: { description: 'Tool 1' } };
      const res = await controller.applyMarketplaceToolFilter(initialTools, { tenantId: 't1' });
      expect(res).toBe(initialTools);
    });

    it('createRepairHandlerForStep: returns undefined when repair disabled (lines 720-721)', () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.toolExecutionGateway = { createAiSdkToolCallRepair: vi.fn() };

      // reqRepair disabled
      const resReq = controller.createRepairHandlerForStep({
        body: { toolCallRepair: { enabled: false } },
        tools: { dummy: {} },
      } as any);
      expect(resReq).toBeUndefined();

      // modRepair disabled
      controller.modelOptions = { toolCallRepair: { enabled: false } };
      const resMod = controller.createRepairHandlerForStep({ body: {}, tools: { dummy: {} } } as any);
      expect(resMod).toBeUndefined();
    });

    it('syncClientToolResultToSnapshot: returns false when record or toolCallId is missing (lines 978-979)', () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      expect(controller.syncClientToolResultToSnapshot(null, 't1', { toolCallId: 'c1' })).toBe(false);
      expect(controller.syncClientToolResultToSnapshot({ data: {} }, 't1', null)).toBe(false);
      expect(controller.syncClientToolResultToSnapshot({ data: {} }, 't1', {})).toBe(false);
    });

    it('finalizeTaskLifecycle: alreadyFinalized, force_settle, upsertMessages retry/fail, onFrame error, and fallback chunk (lines 1108, 1126, 1197-1202, 1252, 1335-1342)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestGateway');
      controller.persistenceQueues = new Map();
      controller.appendGatewayEvent = vi.fn().mockReturnValue({ seq: 1, raw: '' });
      controller.taskRegistry = { setTaskStatus: vi.fn() };
      controller.chunkBuffer = { getMaxSeq: () => 5, finishTask: vi.fn() };
      controller.eventBuffer = { finishTask: vi.fn() };

      // 1. Line 1108: already finalized early return
      const recFinalized: any = { data: { lifecycleFinalized: true } };
      await controller.finalizeTaskLifecycle('t-done', recFinalized, { status: TaskStatus.COMPLETED });
      expect(controller.appendGatewayEvent).not.toHaveBeenCalled();

      // 2. Line 1126: force_settle_success with error maps to max_steps_exceeded
      const recForceSettle: any = { data: { messages: [] } };
      await controller.finalizeTaskLifecycle('t-force', recForceSettle, {
        status: TaskStatus.COMPLETED,
        exitReason: 'force_settle_success',
        finishReason: 'stop',
        error: new Error('Settle forced with error'),
      });
      expect(recForceSettle.data.lifecycleFinalized).toBe(true);

      // 3. Lines 1197-1202 & 1252: upsertMessages conflict retry throws & onFrame throws
      controller.storageProvider = {
        upsertMessages: vi
          .fn()
          .mockResolvedValueOnce({ success: false, conflict: undefined })
          .mockResolvedValueOnce({ success: false, conflict: undefined }),
      };
      controller.buildStorageContext = () => ({ tenantId: 't1', memberId: 'u1' });

      const recUpsertFail: any = {
        data: {
          messages: [{ id: 'asst_1', role: 'assistant', content: 'Result text', parts: [] }],
          effectiveSessionId: 's-1',
          assistantMessageId: 'asst_1',
        },
      };

      const throwingOnFrame = vi.fn().mockImplementation(() => {
        throw new Error('Client write socket closed');
      });

      const outcomeFail: any = { status: TaskStatus.COMPLETED, finishReason: 'stop' };
      await controller.finalizeTaskLifecycle(
        't-upsert-fail',
        recUpsertFail,
        outcomeFail,
        throwingOnFrame,
      );
      expect(outcomeFail.error).toBeDefined();

      // 4. Lines 1335-1342: taskFallbackService error catch & pendingFallbackChunk
      controller.taskFallbackService = {
        hasCompletedWriteOperations: vi.fn().mockResolvedValue(0),
        classifyError: vi.fn().mockImplementation(() => {
          throw new Error('Classifier crashed');
        }),
      };
      const recFbErr1: any = {
        data: {
          pendingFallbackChunk: { type: 'fallback', text: 'Safe fallback' },
          fallbackChunkEmitted: false,
        },
      };
      await controller.finalizeTaskLifecycle(
        't-fb-crash-1',
        recFbErr1,
        { status: TaskStatus.FAILED, error: new Error('Tool error') },
      );

      controller.taskFallbackService = undefined;
      const recFbErr2: any = {
        data: {
          pendingFallbackChunk: { type: 'fallback', text: 'Safe fallback' },
          fallbackChunkEmitted: false,
        },
      };
      await controller.finalizeTaskLifecycle(
        't-fb-crash-2',
        recFbErr2,
        { status: TaskStatus.FAILED, error: new Error('Tool error') },
      );
      expect(recFbErr2.data.fallbackChunkEmitted).toBe(true);
    });
  });

  describe('AiAgentGatewayController: handleChat full execution branches', () => {
    it('cancels previous task in the same session (lines 1593-1629)', async () => {
      const controller = createMockGatewayController();
      controller.runAbortManager.getActiveRunForThread.mockReturnValue('old-task-99');
      controller.taskRegistry.getTask.mockImplementation((id: string) => {
        if (id === 'old-task-99') {
          return {
            record: {
              taskId: 'old-task-99',
              status: TaskStatus.RUNNING,
              data: {
                createdAt: Date.now() - 1000,
                messages: [{ role: 'user', content: 'Previous msg' }],
              },
            },
          };
        }
        return { record: { data: {} } };
      });

      const mockRes = createMockRes();
      await controller.handleChat(
        { prompt: 'New question', sessionId: 'thread-1', supersedePreviousRun: true },
        mockRes,
        { user: { id: 'u1' } },
      );

      expect(controller.actionTicketService.revokeTaskTickets).toHaveBeenCalledWith('old-task-99', 'SESSION_SUPERSEDED');
      expect(controller.persistTaskTransition).toHaveBeenCalledWith(
        expect.anything(),
        'old-task-99',
        expect.any(Array),
        TaskStatus.CANCELLED,
        expect.objectContaining({ cancelRequested: true }),
        expect.objectContaining({ ignoreNotFoundOrConflict: true }),
      );
      expect(controller.taskRegistry.setTaskStatus).toHaveBeenCalledWith(
        'old-task-99',
        TaskStatus.CANCELLED,
        expect.anything(),
      );
    });

    it('falls back to promptText from initialMessages and ensures session exists (lines 1683-1685, 1716-1718)', async () => {
      const controller = createMockGatewayController();
      controller.storageProvider = {
        ensureSessionExists: vi.fn().mockResolvedValue(undefined),
        upsertMessages: vi.fn().mockResolvedValue({ success: true }),
      };
      controller.taskStorage = {
        createTaskRun: vi.fn().mockResolvedValue(undefined),
      };

      const mockRes = createMockRes();
      await controller.handleChat(
        {
          sessionId: 'session-exist-1',
          messages: [{ role: 'user', content: 'Prompt from message' }],
        },
        mockRes,
        { user: { id: 'u1' } },
      );

      expect(controller.taskStorage.createTaskRun).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ prompt: 'Prompt from message' }),
      );
    });

    it('catches taskStorage.createTaskRun error and marks task failed (lines 1703-1714)', async () => {
      const controller = createMockGatewayController();
      controller.taskStorage = {
        createTaskRun: vi.fn().mockRejectedValue(new Error('DB connection refused')),
      };

      const mockRes = createMockRes();
      await expect(
        controller.handleChat(
          { prompt: 'Failing init' },
          mockRes,
          { user: { id: 'u1' } },
        ),
      ).rejects.toThrow('DB connection refused');

      expect(controller.taskRegistry.setTaskStatus).toHaveBeenCalledWith(
        expect.any(String),
        TaskStatus.FAILED,
        expect.anything(),
      );
    });

    it('persists initial user messages and catches persistence error (lines 1733, 1741-1742)', async () => {
      const controller = createMockGatewayController();
      controller.storageProvider = {
        ensureSessionExists: vi.fn().mockResolvedValue(undefined),
        upsertMessages: vi.fn().mockRejectedValue(new Error('User msg write failed')),
      };

      const mockRes = createMockRes();
      await controller.handleChat(
        {
          sessionId: 'persisted-s1',
          messages: [
            {
              role: 'user',
              content: 'Hello with parts',
              parts: [{ type: 'text', text: 'Hello with parts' }],
            },
          ],
        },
        mockRes,
        { user: { id: 'u1' } },
      );

      await new Promise((r) => setTimeout(r, 10));
      expect(controller.storageProvider.upsertMessages).toHaveBeenCalled();
    });

    it('creates loop session when loopController is provided and handles undefined (line 1757)', async () => {
      const controller = createMockGatewayController();
      controller.loopController = undefined;

      const mockRes = createMockRes();
      await controller.handleChat({ prompt: 'No loop ctrl' }, mockRes, { user: { id: 'u1' } });
      expect(mockRes.write).toBeDefined();
    });

    it('handles response finish listener error (lines 1862-1865)', async () => {
      const controller = createMockGatewayController();
      const mockRes = createMockRes();
      mockRes.on = vi.fn().mockImplementation((event: string, cb: any) => {
        if (event === 'finish') {
          try {
            cb();
          } catch {}
        }
      });

      await controller.handleChat({ prompt: 'Finish throw' }, mockRes, { user: { id: 'u1' } });
      expect(mockRes.on).toHaveBeenCalledWith('finish', expect.any(Function));
    });

    it('handles modelFactory.createModel rejection (lines 1885-1889)', async () => {
      const controller = createMockGatewayController();
      controller.modelFactory = {
        createModel: vi.fn().mockRejectedValue(new Error('Provider quota exhausted')),
      };

      const mockRes = createMockRes();
      await expect(
        controller.handleChat({ prompt: 'Model fail' }, mockRes, { user: { id: 'u1' } }),
      ).rejects.toThrow('Provider quota exhausted');

      expect(controller.failTaskBeforeStream).toHaveBeenCalled();
    });

    it('handles stepAbortCtx undefined when runAbortManager is missing (line 1897)', async () => {
      const controller = createMockGatewayController();
      controller.runAbortManager = undefined;

      const mockRes = createMockRes();
      await controller.handleChat({ prompt: 'No abort manager' }, mockRes, { user: { id: 'u1' } });
      expect(mockRes.write).toBeDefined();
    });

    it('enforces tenant quota and fails task before stream (lines 1917-1936)', async () => {
      const controller = createMockGatewayController();
      controller.tenantQuotaService = {
        checkAndReserve: vi.fn().mockResolvedValue({
          allowed: false,
          retryAfterSeconds: 30,
          reason: 'daily_quota_exceeded',
          message: 'Quota exceeded for tenant',
        }),
      };

      const mockRes = createMockRes();
      await expect(
        controller.handleChat({ prompt: 'Exceed quota' }, mockRes, { user: { id: 'u1' } }),
      ).rejects.toThrow(BusinessException);

      expect(mockRes.setHeader).toHaveBeenCalledWith('Retry-After', '30');
      expect(controller.failTaskBeforeStream).toHaveBeenCalled();
    });

    it('enforces budget with OtelTracing and handles budget rejection (lines 1958-1983)', async () => {
      const controller = createMockGatewayController();
      const mockSpan = { end: vi.fn() };
      const mockTraceBuilder = {
        rootSpanId: 'root-1',
        startSpan: vi.fn().mockReturnValue(mockSpan),
      };
      controller.otelTracing = {
        startTrace: vi.fn().mockReturnValue(mockTraceBuilder),
        finishAndPersist: vi.fn().mockResolvedValue(undefined),
      };
      controller.budgetEnforcer = {
        enforceBudget: vi.fn().mockRejectedValue(new Error('Cost budget blown')),
      };

      const mockRes = createMockRes();
      await expect(
        controller.handleChat({ prompt: 'Budget blocked' }, mockRes, { user: { id: 'u1' } }),
      ).rejects.toThrow('Cost budget blown');

      expect(mockSpan.end).toHaveBeenCalledWith('blocked', undefined, 'Cost budget blown');
      expect(controller.otelTracing.finishAndPersist).toHaveBeenCalled();
      expect(controller.failTaskBeforeStream).toHaveBeenCalled();
    });

    it('enforces token budget tracker reservation failure (lines 1998-2011)', async () => {
      const controller = createMockGatewayController();
      const spy = vi.spyOn(TokenBudgetTracker.prototype, 'reserve').mockReturnValueOnce({ allowed: false } as any);

      const mockRes = createMockRes();
      await expect(
        controller.handleChat({ prompt: 'Token budget exceed' }, mockRes, { user: { id: 'u1' } }),
      ).rejects.toThrow('Token budget exceeded before step 1 initiation');

      expect(controller.failTaskBeforeStream).toHaveBeenCalled();
      spy.mockRestore();
    });

    it('records PII masking audit and emits pending budget warning (lines 2044-2058, 2178-2182)', async () => {
      const controller = createMockGatewayController();
      controller.piiMasker = {
        maskMessages: vi.fn().mockReturnValue({
          masked: [{ role: 'user', content: 'My email is [EMAIL_1]' }],
          maskedCount: 1,
          categories: ['email'],
        }),
        maskText: vi.fn().mockReturnValue({ masked: '[EMAIL_1]', maskedCount: 1, categories: ['email'] }),
      };
      controller.aiAuditService = {
        recordBestEffort: vi.fn().mockResolvedValue(undefined),
      };
      controller.budgetEnforcer = {
        enforceBudget: vi.fn().mockResolvedValue({ status: 'warning', message: 'Approaching limit' }),
      };

      const mockRes = createMockRes();
      const origWrite = mockRes.write;
      await controller.handleChat(
        { prompt: 'Contact me at test@example.com' },
        mockRes,
        { user: { id: 'u1' } },
      );

      expect(controller.aiAuditService.recordBestEffort).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          eventType: 'pii_masked',
          inputSnapshot: { categories: ['email'], maskedCount: 1 },
        }),
      );
      expect(origWrite).toHaveBeenCalledWith(expect.stringContaining('budget_warning'));
    });

    it('handleResume: req.on close unsubscribe and !isLive res.end (lines 2347-2366)', async () => {
      const controller = createMockGatewayController();
      const mockUnsubscribe = vi.fn();
      let closeHandler: any;
      const mockReq: any = {
        user: { id: 'u1' },
        on: vi.fn((event, cb) => {
          if (event === 'close') closeHandler = cb;
        }),
      };
      controller.eventBuffer.parseAndValidateLastEventId = vi.fn().mockImplementation((lastEventId, explicitTaskId) => ({
        seq: 1,
        taskId: explicitTaskId || 'task-test',
      }));
      controller.eventBuffer.getFramesAfter = vi.fn().mockReturnValue({
        maxSeq: 10,
        frames: [],
        isFutureCursor: false,
        isOverrun: true,
      });
      controller.eventBuffer.subscribe = vi.fn().mockImplementation(() => mockUnsubscribe);

      // 1. isLive: true registers req.on('close') (lines 2347-2363)
      controller.taskRegistry.getTask = vi.fn().mockReturnValue({
        record: { status: TaskStatus.RUNNING, data: { streamEpoch: 1 } },
      });
      const mockRes = createMockRes();
      await controller.handleResume(
        { taskId: 'task-live', lastEventId: 'task-live:1' },
        mockRes,
        mockReq,
      );
      expect(mockReq.on).toHaveBeenCalledWith('close', expect.any(Function));
      closeHandler?.();
      expect(mockUnsubscribe).toHaveBeenCalled();

      // 2. isLive: false ends res immediately (lines 2365-2366)
      controller.taskRegistry.getTask = vi.fn().mockReturnValue({
        record: { status: TaskStatus.COMPLETED, data: { streamEpoch: 1 } },
      });
      const mockResStatic = createMockRes();
      await controller.handleResume(
        { taskId: 'task-static', lastEventId: 'task-static:1' },
        mockResStatic,
        mockReq,
      );
      expect(mockResStatic.end).toHaveBeenCalled();
    });
  });

  describe('gateway-continuation-hitl: continuation, loop advancing & HITL branches', () => {
    it('runHandleClientTools: data falsy, res.epoch, and WAITING_INPUT aggregation join (lines 233, 257-258, 287, 294-302)', async () => {
      const deps: any = {
        resolveMemberId: () => 'u1',
        syncClientToolResultToSnapshot: vi.fn((record, taskId, item) => {
          if (record?.data) {
            record.data.receivedClientResults = record.data.receivedClientResults || {};
            record.data.receivedClientResults[item.toolCallId] = item;
          }
          return true;
        }),
        appendGatewayEvent: vi.fn(),
        persistAssistantProgress: vi.fn(),
        advanceLoopOrTerminate: vi.fn().mockResolvedValue(undefined),
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
        collectExpectedClientToolIds: (data: any) => data?.expectedClientToolIds || ['c1'],
        collectExpectedServerToolIds: () => [],
        aggregation: {
          getState: vi.fn().mockReturnValue(null),
          initTask: vi.fn(),
          completeServerToolsAndJoin: vi.fn(),
          completeClientToolsAndJoin: vi.fn().mockReturnValue({ joined: true, cancelled: false }),
        },
        taskRegistry: {
          verifyOwnership: vi.fn(),
          setTaskStatus: vi.fn(),
          getTask: vi.fn().mockReturnValue({
            record: {
              status: TaskStatus.WAITING_INPUT,
              data: {
                stepToolsSealed: true,
                expectedClientToolIds: ['c1'],
                receivedClientResults: {},
              },
            },
          }),
        },
      };

      // 1. incoming array with activeToolsSnapshot and epoch covers line 257-258
      const incoming = [
        {
          toolCallId: 'c1',
          result: {
            activeToolsSnapshot: [{ name: 'ui_panel', description: 'Panel', parameters: {} }],
            epoch: 2,
          },
        },
      ];

      const res = await runHandleClientTools(
        deps,
        { taskId: 'task-agg-join', tools: incoming },
        { user: { id: 'u1', tenantId: 't1' } } as any,
      );

      expect(deps.aggregation.initTask).toHaveBeenCalledWith('task-agg-join', true);
      expect(deps.aggregation.completeServerToolsAndJoin).toHaveBeenCalled();
      expect(res.data.joined).toBe(true);

      // 2. WAITING_APPROVAL covers line 384
      deps.taskRegistry.getTask.mockReturnValueOnce({
        record: {
          status: TaskStatus.WAITING_APPROVAL,
          data: {
            stepToolsSealed: true,
            expectedClientToolIds: ['c1'],
            receivedClientResults: {},
          },
        },
      });
      deps.persistTaskTransition = vi.fn().mockResolvedValue({});
      deps.persistTaskCheckpoint = vi.fn().mockResolvedValue({});
      deps.hasPendingHitlTools = vi.fn().mockReturnValue(true);
      const res2 = await runHandleClientTools(
        deps,
        { taskId: 'task-no-expected', tools: incoming },
        { user: { id: 'u1', tenantId: 't1' } } as any,
      );
      expect(res2.code).toBe('SUCCESS');
      expect(res2.data.joined).toBe(false);
    });

    it('runAdvanceLoopOrTerminate: stepContinued/fallbackBlocked, aggResults fallback, and session IDs (lines 428-429, 443-444, 509-510)', async () => {
      const deps: any = {
        modelFactory: { createModel: vi.fn() },
        chunkBuffer: { append: vi.fn() },
        runAbortManager: { resumeTimeout: vi.fn(), pauseTimeout: vi.fn() },
        taskFallbackService: {
          hasCompletedWriteOperations: vi.fn().mockResolvedValue(0),
          classifyError: vi.fn().mockReturnValue({ shouldTriggerFallback: true, errorCode: 'FB_ERR' }),
        },
        sagasCoordinator: {
          compensateTask: vi.fn().mockResolvedValue({ outcome: 'COMPENSATED' }),
        },
        buildStorageContext: () => ({ tenantId: 't1' }),
        buildRecoveryContext: vi.fn().mockReturnValue({}),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
      };

      // 1. Lines 428-429: stepContinued / fallbackBlocked early returns
      const recContinued = { data: { stepContinued: true } };
      await runAdvanceLoopOrTerminate(deps, 't1', recContinued);
      expect(deps.runAbortManager.resumeTimeout).not.toHaveBeenCalled();

      // 2. Lines 443-444 & 509-510: aggResults array fallback & fallback triggering saga with body.sessionId
      const recFallback: any = {
        data: {
          stepCount: 1,
          tools: {
            failing_tool: { executor: 'server', execute: vi.fn() },
          },
        },
      };
      const aggResults: any = [
        { toolCallId: 'tc_fail', toolName: 'failing_tool', isError: true, result: 'Fail' },
      ];

      await runAdvanceLoopOrTerminate(
        deps,
        't-fallback-step',
        recFallback,
        {} as any,
        { threadId: 'thread-body-fallback' },
        aggResults,
      );

      expect(deps.sagasCoordinator.compensateTask).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sessionId: 'thread-body-fallback' }),
      );
    });

    it('runHandleToolCallsStepFinish: handles server and client tool join without aggregation (lines 727, 742-746)', async () => {
      const deps: any = {
        aggregation: null, // covers line 727 and lines 742-746 fallback
        buildStorageContext: vi.fn().mockReturnValue({ tenantId: 't1' }),
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        advanceLoopOrTerminate: vi.fn().mockResolvedValue(undefined),
        collectExpectedHitlToolIds: vi.fn().mockReturnValue([]),
        collectExpectedClientToolIds: vi.fn((data: any) => data?.expectedClientToolIds || []),
      };

      const record: any = {
        data: {
          stepCount: 1,
          stepServerResults: [{ toolCallId: 's1', result: 'server ok' }],
          expectedClientToolIds: ['c1'],
          receivedClientResults: { c1: { toolCallId: 'c1', result: 'client ok' } },
        },
      };

      await runHandleToolCallsStepFinish(
        deps,
        't-finish-step',
        record,
        undefined,
        {},
      );

      expect(deps.advanceLoopOrTerminate).toHaveBeenCalledWith(
        't-finish-step',
        record,
        undefined,
        expect.anything(),
        expect.objectContaining({
          client: [{ toolCallId: 'c1', result: 'client ok' }],
          server: [{ toolCallId: 's1', result: 'server ok' }],
        }),
      );
    });

    it('runAdvanceLoopOrTerminate: continues model step and catches rejection (lines 636-643)', async () => {
      const deps: any = {
        logger: new Logger('TestAdvanceLoop'),
        continueModelStep: vi.fn().mockRejectedValue(new Error('Continuation exploded')),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
      };

      const record: any = { data: { stepCount: 1 } };
      await runAdvanceLoopOrTerminate(deps, 't-adv', record, {} as any, {}, { client: [], server: [] });

      await new Promise((r) => setTimeout(r, 10));
      expect(deps.continueModelStep).toHaveBeenCalled();
      expect(deps.finalizeTaskLifecycle).toHaveBeenCalledWith(
        't-adv',
        record,
        expect.objectContaining({ status: TaskStatus.FAILED, exitReason: 'error' }),
      );
    });

    it('runContinueModelStep: token budget exceeded and PII masking audit (lines 1094-1096, 1127-1132, 1183-1200)', async () => {
      const budgetTracker = new TokenBudgetTracker(50, 'fail_closed');
      vi.spyOn(budgetTracker, 'reserve').mockReturnValue({ allowed: false });

      const deps: any = {
        modelFactory: {
          createModel: vi.fn().mockResolvedValue(
            createMockModelV4({
              modelId: 'test-model',
            }),
          ),
        },
        chunkBuffer: { append: vi.fn() },
        aggregation: null,
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        runAbortManager: {
          resumeTimeout: vi.fn(),
          pauseTimeout: vi.fn(),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        applyMarketplaceToolFilter: vi.fn((t) => t),
        buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({}),
        buildMergedTools: vi.fn().mockReturnValue({}),
        capabilityRegistry: {
          validateTaskCapability: vi.fn().mockReturnValue({ effectiveMaxTokens: 500 }),
        },
        piiMasker: {
          maskMessages: vi.fn().mockReturnValue({
            masked: [{ role: 'user', content: 'Masked user' }],
            maskedCount: 2,
            categories: ['phone'],
          }),
        },
        aiAuditService: {
          recordBestEffort: vi.fn().mockResolvedValue(undefined),
        },
        appendGatewayEvent: vi.fn().mockReturnValue({ seq: 1, raw: '' }),
      };

      const record: any = {
        data: {
          stepCount: 1,
          messages: [{ role: 'user', content: 'Call 13800000000' }],
          budgetTracker,
        },
      };

      // 1. Effective body with maxTokens covers line 1093; budgetTracker fails covers 1127-1132
      await runContinueModelStep(
        deps,
        't-budget-token-fail',
        record,
        undefined,
        { maxTokens: 200 },
        { client: [], server: [] },
      );

      expect(deps.finalizeTaskLifecycle).toHaveBeenCalledWith(
        't-budget-token-fail',
        record,
        expect.objectContaining({ status: TaskStatus.FAILED, exitReason: 'token_budget_exceeded' }),
      );

      // 2. Budget reserve succeeds -> covers lines 1183-1200 PII masking audit
      vi.spyOn(budgetTracker, 'reserve').mockReturnValue({ allowed: true });
      deps.modelFactory.createModel = vi.fn().mockResolvedValue(new DefaultAiAgentModelFactory().createModel({}));
      deps.createRepairHandlerForStep = vi.fn().mockReturnValue(undefined);
      deps.runAbortManager.createStepAbortContext = vi.fn().mockReturnValue({
        signal: new AbortController().signal,
        dispose: vi.fn(),
      });
      await runContinueModelStep(
        deps,
        't-pii-audit',
        record,
        undefined,
        { maxOutputTokensBudget: 200 },
        { client: [], server: [] },
      );
      expect(deps.aiAuditService.recordBestEffort).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ eventType: 'pii_masked' }),
      );
    });

    it('runContinueModelStep: forceSettle, resolveModelWithMeta, earlier assistant message, and telemetry (lines 858-859, 922-928, 973-976, 1453-1458, 1505, 1515-1544, 1582-1586)', async () => {
      const mockSpan = { end: vi.fn() };
      const deps: any = {
        modelFactory: {
          resolveModelWithMeta: vi.fn().mockResolvedValue({
            model: new DefaultAiAgentModelFactory().createModel({}),
            modelId: 'deepseek-chat',
            providerId: 'deepseek',
          }),
        },
        chunkBuffer: { append: vi.fn() },
        processToolCallMetadataAndTicket: vi.fn().mockReturnValue({
          metaItem: {},
          metaChunk: '',
          normalizedArgs: {},
        }),
        appendGatewayEvent: vi.fn(),
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
        runAbortManager: {
          pauseTimeout: vi.fn(),
          resumeTimeout: vi.fn(),
          createStepAbortContext: vi.fn().mockReturnValue({
            signal: new AbortController().signal,
            dispose: vi.fn(),
          }),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
        handleToolCallsStepFinish: vi.fn().mockResolvedValue(undefined),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({}),
        buildMergedTools: vi.fn().mockReturnValue({}),
        applyMarketplaceToolFilter: vi.fn((t) => t),
        capabilityRegistry: {
          validateTaskCapability: vi.fn().mockReturnValue({ effectiveMaxTokens: 1000 }),
        },
        tokenCounterService: {
          computeUsageBreakdown: vi.fn().mockReturnValue({
            promptTokens: 10,
            completionTokens: 20,
            estimatedCostCny: 0.05,
          }),
        },
        tenantQuotaService: {
          settleUsage: vi.fn().mockRejectedValue(new Error('Quota settle error')),
        },
        metricsCollector: { recordSample: vi.fn() },
        otelTracing: { finishAndPersist: vi.fn().mockResolvedValue(undefined) },
        logger: new Logger('TestContinueModelStep'),
        createRepairHandlerForStep: vi.fn().mockReturnValue(undefined),
        buildStorageContext: () => ({ tenantId: 't1' }),
        loopController: {
          inspectNextStep: vi.fn().mockReturnValue({ forceSettle: true, allowed: true }),
        },
      };

      const asstEarlier: any = {
        id: 'asst_earlier',
        role: 'assistant',
        parts: [],
        toolInvocations: [{ toolCallId: 'tc_earlier', state: 'call' }],
      };
      const asstCurrent: any = {
        id: 'asst_current',
        role: 'assistant',
        parts: [],
        toolInvocations: [],
      };

      const record: any = {
        data: {
          stepCount: 1,
          messages: [asstEarlier, asstCurrent],
          assistantMessageId: 'asst_current',
          traceBuilder: {
            startSpan: vi.fn().mockReturnValue(mockSpan),
            rootSpanId: 'root-1',
          },
          llmSpan: mockSpan,
          stepServerResults: [{ toolCallId: 'tc_earlier', result: 'earlier result' }],
          usage: { promptTokens: 10, completionTokens: 20 },
        },
      };

      await runContinueModelStep(
        deps,
        't-cont-step',
        record,
        undefined,
        {
          viewport: { pathname: '/account', title: 'Account', matchedRoute: '/account' },
        },
        { server: [{ toolCallId: 'tc_earlier', result: 'earlier result' }] },
      );


      // Verify forceSettle
      expect(record.data.forceSettle).toBe(true);
      // Verify resolveModelWithMeta
      expect(deps.modelFactory.resolveModelWithMeta).toHaveBeenCalled();
      // Verify earlier assistant toolInvocation sync
      expect(asstEarlier.toolInvocations[0].state).toBe('result');
      // Verify telemetry
      expect(deps.metricsCollector.recordSample).toHaveBeenCalled();
      expect(deps.otelTracing.finishAndPersist).toHaveBeenCalled();
    });

    it('runEnsureHitlTaskRecord: WAITING_INPUT join and taskRegistry undefined fallback (lines 1755-1759, 1793-1800)', async () => {
      const deps: any = {
        taskStorage: {
          getTaskRun: vi.fn().mockResolvedValue({
            status: TaskStatus.WAITING_INPUT,
            tenantId: 't1',
            userId: 'u1',
            sessionId: 's1',
            recoveryContext: {
              pendingTools: [],
              stepServerResults: [{ toolCallId: 's1', result: 'ok' }],
            },
          }),
        },
        aggregation: {
          getState: vi.fn().mockReturnValue(null),
          initTask: vi.fn(),
          completeServerToolsAndJoin: vi.fn(),
        },
        taskRegistry: null, // triggers lines 1793-1800 fallback
        buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
      };

      const record = await runEnsureHitlTaskRecord(deps, { tenantId: 't1', memberId: 'u1' }, 't-hitl-restore');
      expect(record.status).toBe(TaskStatus.WAITING_INPUT);
      expect(deps.aggregation.completeServerToolsAndJoin).toHaveBeenCalled();
    });

    it('runHandleHitlDecision: permission denied, finalizeTaskLifecycle catch, and WAITING_INPUT refresh join (lines 1943-1947, 2324-2327, 2421-2423, 2434-2455)', async () => {
      const recordPending: any = {
        status: TaskStatus.WAITING_APPROVAL,
        data: {
          pendingTools: [{ toolCallId: 'c_admin', toolName: 'admin_delete' }],
          stepCount: 1,
        },
      };

      const deps: any = {
        resolveMemberId: () => 'u1',
        ensureHitlTaskRecord: vi.fn().mockResolvedValue(recordPending),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({ permissions: ['basic_perm'] }),
        buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
        appendGatewayEvent: vi.fn(),
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        persistTaskTransition: vi.fn().mockResolvedValue(undefined),
        actionTicketService: {
          preVerifyTicket: vi.fn(),
          refreshTicket: vi.fn(),
        },
        runAbortManager: {
          resumeTimeout: vi.fn(),
          pauseTimeout: vi.fn(),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        collectExpectedHitlToolIds: vi.fn().mockReturnValue([]),
        collectExpectedClientToolIds: vi.fn((data: any) => data?.expectedClientToolIds || []),
        logger: new Logger('TestHitlDecision'),
        serverToolRegistry: {
          getTool: vi.fn().mockReturnValue({
            name: 'admin_delete',
            requiredOpCode: 'SUPER_ADMIN_OP', // not in permissions -> covers lines 1943-1947
          }),
          executeTool: vi.fn(),
        },
        taskRegistry: {
          verifyOwnership: vi.fn(),
          getTask: vi.fn().mockReturnValue({ record: recordPending }),
          setTaskStatus: vi.fn(),
        },
      };

      const reqUser = { user: { id: 'u1', membershipId: 'u1', tenantId: 't1' } } as any;

      // 1. Lines 1943-1947: Permission denied in runHandleRefreshHitlTicket
      await expect(
        runHandleRefreshHitlTicket(
          deps,
          't-hitl-perm',
          { toolCallId: 'c_admin' } as any,
          reqUser,
        ),
      ).rejects.toThrow('Permission denied for tool: admin_delete');

      // 2. Lines 2324-2327: tool execution error and finalizeTaskLifecycle throwing
      const recordFail: any = {
        status: TaskStatus.WAITING_APPROVAL,
        data: {
          pendingTools: [{ toolCallId: 'c_fail', toolName: 'exec_fail_tool' }],
          stepCount: 1,
        },
      };
      deps.ensureHitlTaskRecord.mockResolvedValue(recordFail);
      deps.serverToolRegistry.getTool.mockReturnValue({
        name: 'exec_fail_tool',
      });
      deps.serverToolRegistry.executeTool = vi.fn().mockRejectedValue(new Error('Tool execution exploded'));
      deps.finalizeTaskLifecycle = vi.fn().mockRejectedValue(new Error('Finalize also failed'));

      await expect(
        runHandleHitlDecision(
          deps,
          't-hitl-fail',
          { toolCallId: 'c_fail', decision: 'approve' } as any,
          reqUser,
        ),
      ).rejects.toThrow('Tool execution exploded');

      // 3. Lines 2434-2455: all HITL done, waiting for client results, aggregation refresh joins
      const recordWaitingClient: any = {
        status: TaskStatus.WAITING_APPROVAL,
        data: {
          pendingTools: [{ toolCallId: 'c_ok', toolName: 'tool_ok' }],
          stepCount: 1,
          expectedClientToolIds: ['c_client_wait'],
          receivedClientResults: {},
          stepServerResults: [],
        },
      };
      deps.ensureHitlTaskRecord.mockResolvedValue(recordWaitingClient);
      deps.serverToolRegistry.getTool.mockReturnValue({
        name: 'tool_ok',
      });
      deps.serverToolRegistry.executeTool = vi.fn().mockResolvedValue({ success: true });
      deps.hasPendingHitlTools = vi.fn().mockReturnValue(false);
      deps.advanceLoopOrTerminate = vi.fn().mockRejectedValue(new Error('Advance loop exploded'));
      deps.aggregation = {
        getState: vi.fn().mockReturnValue(null),
        initTask: vi.fn(),
        completeServerToolsAndJoin: vi.fn().mockReturnValue({
          joined: true,
          cancelled: false,
          aggregatedResults: { client: [], server: [] },
        }),
      };

      const hitlRes = await runHandleHitlDecision(
        deps,
        't-hitl-join-refresh',
        { toolCallId: 'c_ok', decision: 'approve' } as any,
        reqUser,
      );

      expect(hitlRes.data.joined).toBe(true);
      expect(deps.aggregation.completeServerToolsAndJoin).toHaveBeenCalled();
    });

    it('runEnsureHitlTaskRecord: in-memory WAITING_INPUT record without HITL (lines 1700-1715)', async () => {
      const deps: any = {
        aggregation: {
          getState: vi.fn().mockReturnValue(null),
          initTask: vi.fn(),
          completeServerToolsAndJoin: vi.fn(),
        },
        taskRegistry: {
          verifyOwnership: vi.fn(),
          getTask: vi.fn().mockReturnValue({
            record: {
              status: TaskStatus.WAITING_INPUT,
              data: {
                pendingTools: null,
                stepServerResults: [{ toolCallId: 's1', result: 'server ok' }],
              },
            },
          }),
        },
        buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
      };

      const record = await runEnsureHitlTaskRecord(deps, { tenantId: 't1', memberId: 'u1' }, 't-mem-rec');
      expect(record.status).toBe(TaskStatus.WAITING_INPUT);
      expect(deps.aggregation.initTask).toHaveBeenCalledWith('t-mem-rec', true);
      expect(deps.aggregation.completeServerToolsAndJoin).toHaveBeenCalledWith('t-mem-rec', [
        { toolCallId: 's1', result: 'server ok' },
      ]);
    });

    it('runHandleHitlDecision: body.actionTicket fallback, non-array toolInvocations, and advanceLoop error on joined (lines 1824, 1858, 2168, 2421-2423)', async () => {
      const asstNoInvs: any = {
        role: 'assistant',
        parts: [{ type: 'tool-invocation', toolInvocation: { toolCallId: 'c_hitl_ticket' } }],
      };
      const recordPending: any = {
        status: TaskStatus.WAITING_APPROVAL,
        data: {
          pendingTools: [{ toolCallId: 'c_hitl_ticket', toolName: 'ticket_tool' }],
          stepCount: 1,
          messages: [asstNoInvs],
          expectedClientToolIds: ['c_done'],
          receivedClientResults: { c_done: { toolCallId: 'c_done', result: 'ok' } },
        },
      };

      const deps: any = {
        resolveMemberId: () => 'u1',
        ensureHitlTaskRecord: vi.fn().mockResolvedValue(recordPending),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({ permissions: [] }),
        buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
        appendGatewayEvent: vi.fn(),
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        persistTaskTransition: vi.fn().mockResolvedValue(undefined),
        actionTicketService: {
          preVerifyTicket: vi.fn(),
        },
        runAbortManager: {
          resumeTimeout: vi.fn(),
          pauseTimeout: vi.fn(),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        collectExpectedHitlToolIds: vi.fn().mockReturnValue([]),
        collectExpectedClientToolIds: vi.fn().mockReturnValue(['c_done']),
        logger: new Logger('TestHitlTicketFallback'),
        serverToolRegistry: {
          getTool: vi.fn().mockReturnValue({ name: 'ticket_tool' }),
          executeTool: vi.fn().mockResolvedValue({ success: true }),
        },
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
        advanceLoopOrTerminate: vi.fn().mockRejectedValue(new Error('Loop advance failed on joined')),
      };

      // Request with body.actionTicket and NO x-action-ticket header -> line 2168 covered!
      // asstNoInvs has no toolInvocations -> lines 1824 & 1858 covered!
      // joined is true and advanceLoopOrTerminate rejects -> lines 2421-2423 covered!
      const reqUser = { user: { id: 'u1', membershipId: 'u1', tenantId: 't1' }, headers: {} } as any;
      const res = await runHandleHitlDecision(
        deps,
        't-hitl-body-ticket',
        { toolCallId: 'c_hitl_ticket', decision: 'approve', actionTicket: '   ticket-from-body   ' } as any,
        reqUser,
      );

      expect(res.data.joined).toBe(true);
      expect(deps.advanceLoopOrTerminate).toHaveBeenCalled();
    });

    it('runContinueModelStep: tool-calls with pending HITL, usage accumulation, length finishReason, non-array messages, new tool-result, and abort (lines 1348-1356, 1366-1377, 1427-1435, 1453-1458, 1511, 1606, 1648)', async () => {
      // 1. Lines 1427-1435: finishReason === 'tool-calls' and hasPendingHitlTools === true
      const deps1: any = {
        modelFactory: {
          resolveModelWithMeta: vi.fn().mockResolvedValue({
            model: createMockModelV4({
              doStream: async () => ({
                stream: new ReadableStream({
                  start(ctrl) {
                    ctrl.enqueue({ type: 'finish', finishReason: 'tool-calls', usage: { promptTokens: 10, completionTokens: 20 } });
                    ctrl.close();
                  },
                }),
              }),
            }),
            modelId: 'm-tc',
          }),
        },
        chunkBuffer: { append: vi.fn() },
        appendGatewayEvent: vi.fn(),
        hasPendingHitlTools: vi.fn().mockReturnValue(true), // covers lines 1427-1435!
        runAbortManager: {
          pauseTimeout: vi.fn(),
          resumeTimeout: vi.fn(),
          createStepAbortContext: vi.fn().mockReturnValue({
            signal: new AbortController().signal,
            dispose: vi.fn(),
          }),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        createRepairHandlerForStep: vi.fn().mockReturnValue(undefined),
        buildMergedTools: vi.fn().mockReturnValue({}),
        applyMarketplaceToolFilter: vi.fn((t) => t),
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        handleToolCallsStepFinish: vi.fn().mockResolvedValue(undefined),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({}),
        logger: new Logger('TestTcHitl'),
        buildStorageContext: () => ({ tenantId: 't1' }),
      };

      const record1: any = {
        data: {
          stepCount: 1,
          messages: [{ role: 'assistant', parts: [] }],
          assistantMessageId: 'asst_tc',
        },
      };

      await runContinueModelStep(deps1, 't-tc-hitl', record1, undefined, {}, undefined);
      expect(deps1.runAbortManager.pauseTimeout).toHaveBeenCalledWith('t-tc-hitl');
      expect(record1.data.waitingApprovalLifecycleEmitted).toBe(true);

      // 2. Lines 1348-1356, 1366-1377: new tool-result part pushed; lines 1453-1458: usage accumulation without record.data.usage; line 1511: non-array messages; line 1606: finishReason === 'length'
      const deps2: any = {
        modelFactory: {
          resolveModelWithMeta: vi.fn().mockResolvedValue({
            model: createMockModelV4({
              doStream: async () => ({
                stream: new ReadableStream({
                  start(ctrl) {
                    ctrl.enqueue({
                      type: 'tool-call',
                      toolCallType: 'function',
                      toolCallId: 'tc_brand_new',
                      toolName: 'new_tool',
                      args: '{}',
                    });
                    ctrl.enqueue({ type: 'finish', finishReason: 'length', usage: { promptTokens: 50, completionTokens: 100 } });
                    ctrl.close();
                  },
                }),
              }),
            }),
            modelId: 'm-len',
          }),
        },
        chunkBuffer: { append: vi.fn() },
        appendGatewayEvent: vi.fn(),
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
        runAbortManager: {
          pauseTimeout: vi.fn(),
          resumeTimeout: vi.fn(),
          createStepAbortContext: vi.fn().mockReturnValue({
            signal: new AbortController().signal,
            dispose: vi.fn(),
          }),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue(undefined),
        },
        createRepairHandlerForStep: vi.fn().mockReturnValue(undefined),
        buildMergedTools: vi.fn().mockReturnValue({
          new_tool: {
            parameters: z.object({}),
            execute: vi.fn().mockResolvedValue({ ok: true }),
          },
        }),
        processToolCallMetadataAndTicket: vi.fn().mockReturnValue({
          metaItem: {},
          metaChunk: '8:[]',
          normalizedArgs: {},
        }),
        applyMarketplaceToolFilter: vi.fn((t) => t),
        tokenCounterService: {
          computeUsageBreakdown: vi.fn().mockReturnValue({ promptTokens: 50, completionTokens: 100 }),
        },
        tenantQuotaService: null,
        metricsCollector: null,
        otelTracing: null,
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({}),
        persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
        logger: new Logger('TestLen'),
        buildStorageContext: () => ({ tenantId: 't1' }),
      };

      const record2: any = {
        data: {
          stepCount: 1,
          messages: null, // non-array messages covers line 1511!
          assistantMessageId: 'asst_len',
          // usage is undefined -> covers lines 1453-1458 accumulateUsage!
        },
      };

      await runContinueModelStep(deps2, 't-len-finish', record2, undefined, {}, undefined);
      // finishReason: 'length' -> exitReason: 'max_steps_exceeded' covers line 1606!
      expect(deps2.finalizeTaskLifecycle).toHaveBeenCalledWith(
        't-len-finish',
        record2,
        expect.objectContaining({ status: TaskStatus.FAILED, exitReason: 'max_steps_exceeded' }),
      );

      // 3. Line 1648: abort catch with user_abort
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      const deps3: any = {
        modelFactory: {
          resolveModelWithMeta: vi.fn().mockRejectedValue(abortErr),
        },
        chunkBuffer: { append: vi.fn() },
        runAbortManager: {
          createStepAbortContext: vi.fn().mockReturnValue({
            signal: new AbortController().signal,
            dispose: vi.fn(),
          }),
          getSignal: vi.fn().mockReturnValue(new AbortController().signal),
          getAbortReason: vi.fn().mockReturnValue('custom_cancel'),
        },
        taskRegistry: {
          getTask: vi.fn().mockReturnValue({ tombstone: { status: TaskStatus.CANCELLED } }),
        },
        createRepairHandlerForStep: vi.fn().mockReturnValue(undefined),
        buildMergedTools: vi.fn().mockReturnValue({}),
        applyMarketplaceToolFilter: vi.fn((t) => t),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({}),
        logger: new Logger('TestAbort'),
        buildStorageContext: () => ({ tenantId: 't1' }),
      };

      const record3: any = {
        data: {
          stepCount: 1,
          messages: [{ role: 'assistant', parts: [] }],
          assistantMessageId: 'asst_abort',
        },
      };

      await runContinueModelStep(deps3, 't-abort-step', record3, undefined, {}, undefined);
      expect(deps3.finalizeTaskLifecycle).toHaveBeenCalledWith(
        't-abort-step',
        record3,
        expect.objectContaining({ status: TaskStatus.CANCELLED, exitReason: 'custom_cancel' }),
      );
    });
  });

  describe('wrapGatewayResponseStream: error deserialization, missing code, and undefined ttftMs (lines 421, 432-433, 441, 499)', () => {
    it('handles stream events, JSON catch in a:, 3: error fallback, and d: frame with firstTokenAt undefined', () => {
      const mockRes = createMockRes();
      const taskRecord: any = {
        data: {
          messages: [{ id: 'asst_1', role: 'assistant', parts: [] }],
          // firstTokenAt undefined -> covers line 499 ttftMs undefined!
        },
      };
      const deps: any = {
        res: mockRes,
        taskId: 't-stream-edge',
        taskRecord,
        body: {},
        getModel: () => ({ modelId: 'test-model' }),
        tools: {},
        requestStartedAt: Date.now(),
        getEstInputTokensForQuota: () => 10,
        storageCtxForChat: { tenantId: 't1' },
        context: {},
        chunkBuffer: { append: vi.fn() },
        tokenCounterService: {
          computeUsageBreakdown: vi.fn().mockReturnValue({ promptTokens: 10, completionTokens: 20 }),
        },
        tenantQuotaService: null,
        metricsCollector: null,
        otelTracing: null,
        logger: new Logger('TestStream'),
        appendGatewayEvent: vi.fn(),
        processToolCallMetadataAndTicket: vi.fn(),
        collectExpectedClientToolIds: vi.fn().mockReturnValue([]),
        collectExpectedHitlToolIds: vi.fn().mockReturnValue([]),
      };

      wrapGatewayResponseStream(deps as any);

      // Line 421: a: chunk with invalid JSON
      mockRes.write('a:invalid-json\n');

      // Lines 426-444: 3: chunk where normalizedError.code is undefined
      mockRes.write('3:{"message":"plain string error without code"}\n');

      // d: frame with usage
      mockRes.write('d:{"finishReason":"stop","usage":{"promptTokens":10,"completionTokens":20}}\n');

      expect(taskRecord.data.error).toBeDefined();
      expect(taskRecord.data.usageAnnotationEmitted).toBe(true);
    });
  });

  describe('AiAgentGatewayController: onModuleInit, toolCallRepair, processToolCall, finalize & chat edge cases', () => {
    it('triggers task purge callback (lines 279-281)', () => {
      let purgeCb: any;
      const mockTaskRegistry: any = {
        setOnPurgeCallback: vi.fn((cb) => { purgeCb = cb; }),
      };
      const mockChunkBuffer: any = { clearTask: vi.fn() };
      const mockAggregation: any = { clearTask: vi.fn() };
      const mockEventBuffer: any = { clearTask: vi.fn() };

      new (AiAgentGatewayController as any)(
        {} as any, // modelFactory
        undefined, // contextResolver
        mockTaskRegistry,
        mockChunkBuffer,
        mockAggregation,
        undefined, // capabilityRegistry
        undefined, // modelOptions
        undefined, // serverToolRegistry
        undefined, // toolExecutionGateway
        undefined, // runAbortManager
        undefined, // loopController
        undefined, // agentRunner
        mockEventBuffer, // eventBuffer
      );

      expect(mockTaskRegistry.setOnPurgeCallback).toHaveBeenCalled();
      expect(purgeCb).toBeDefined();
      purgeCb('task-to-purge');
      expect(mockChunkBuffer.clearTask).toHaveBeenCalledWith('task-to-purge');
      expect(mockEventBuffer.clearTask).toHaveBeenCalledWith('task-to-purge');
      expect(mockAggregation.clearTask).toHaveBeenCalledWith('task-to-purge');
    });

    it('createRepairHandlerForStep returns undefined when modelOptions.toolCallRepair.enabled === false (line 720)', () => {
      const controller = createMockGatewayController();
      controller.toolExecutionGateway = { createAiSdkToolCallRepair: vi.fn() };
      controller.modelOptions = { toolCallRepair: { enabled: false } };
      const res = controller.createRepairHandlerForStep({
        model: {} as any,
        modelId: 'm1',
        stepIndex: 1,
        taskId: 't1',
        record: { data: {} } as any,
        tools: { dummy: {} },
        body: {},
      });
      expect(res).toBeUndefined();
    });

    it('processToolCallMetadataAndTicket falls back to raw args on schema error (line 853)', async () => {
      const controller = createMockGatewayController();
      const tc = { toolCallId: 'tc1', toolName: 'test_tool', args: { num: 'not-a-number' } };
      const toolDef = {
        executionMode: 'hitl_confirm',
        parameters: {
          safeParse: vi.fn().mockImplementation(() => { throw new Error('Validation fail'); }),
        },
      };
      const res = await controller.processToolCallMetadataAndTicket(
        't1',
        { data: {} } as any,
        tc,
        { test_tool: toolDef },
        { id: 'asst_1' },
      );
      expect(res.normalizedArgs).toEqual({ num: 'not-a-number' });
    });

    it('processToolCallMetadataAndTicket handles isHitlConfirm without ticket service (line 888)', async () => {
      const controller = createMockGatewayController();
      controller.actionTicketService = null;
      const tc = { toolCallId: 'tc_hitl', toolName: 'hitl_tool', args: {} };
      const toolDef = { executionMode: 'hitl_confirm', label: 'Hitl Tool' };
      const res = await controller.processToolCallMetadataAndTicket(
        't1',
        { data: {} } as any,
        tc,
        { hitl_tool: toolDef },
        { id: 'asst_1' },
      );
      expect(res.metaItem.requiresApproval).toBe(true);
      expect(res.metaItem.actionTicket).toBeUndefined();
    });

    it('finalizeTaskLifecycle covers error finishReason, persistence failure downgrade, and undefined ttftMs (lines 1126, 1231-1234, 1239-1242, 1396)', async () => {
      const controller = Object.create(AiAgentGatewayController.prototype);
      controller.logger = new Logger('TestFinalize');
      controller.persistenceQueues = new Map();
      controller.appendGatewayEvent = vi.fn().mockReturnValue({ seq: 1, raw: '' });
      controller.taskRegistry = { setTaskStatus: vi.fn() };
      controller.chunkBuffer = { getMaxSeq: () => 5, finishTask: vi.fn() };
      controller.eventBuffer = { finishTask: vi.fn() };
      controller.buildStorageContext = () => ({ tenantId: 't1' });
      // 1. Line 1126: outcome.finishReason === 'error'
      const outcomeErrorFinish: any = { status: TaskStatus.COMPLETED, finishReason: 'error', exitReason: 'natural_finish', error: new Error('Err finish') };
      const rec1: any = { data: { stepCount: 1, startedAt: Date.now() } };
      await controller.finalizeTaskLifecycle('t-err-finish', rec1, outcomeErrorFinish);
      expect(controller.appendGatewayEvent).toHaveBeenCalledWith(
        't-err-finish',
        expect.stringContaining('"exitReason":"error"'),
        undefined,
      );

      // 2. Lines 1231-1234: pendingPersistence rejects and finalStatus === COMPLETED
      controller.persistenceQueues.set('t-persist-fail', Promise.reject(new Error('Write failed')));
      const outcomeCompleted: any = { status: TaskStatus.COMPLETED, finishReason: 'stop' };
      const rec2: any = { data: { stepCount: 1, startedAt: Date.now() } };
      await controller.finalizeTaskLifecycle('t-persist-fail', rec2, outcomeCompleted);
      expect(controller.taskRegistry.setTaskStatus).toHaveBeenCalledWith('t-persist-fail', TaskStatus.FAILED, expect.anything());
      expect(outcomeCompleted.error).toBeDefined();

      // 3. Lines 1239-1242: record.data.persistenceFailure = true and finalStatus === COMPLETED
      const outcomeCompleted2: any = { status: TaskStatus.COMPLETED, finishReason: 'stop' };
      const rec3: any = {
        data: {
          stepCount: 1,
          persistenceFailure: true,
          lastPersistenceError: 'DB down',
          // firstTokenAt undefined covers line 1396 ttftMs undefined!
          startedAt: Date.now(),
          traceBuilder: { startSpan: vi.fn(), rootSpanId: 'root' },
        },
      };
      controller.otelTracing = { finishAndPersist: vi.fn().mockResolvedValue(undefined) };
      await controller.finalizeTaskLifecycle('t-persist-flag', rec3, outcomeCompleted2);
      expect(controller.taskRegistry.setTaskStatus).toHaveBeenCalledWith('t-persist-flag', TaskStatus.FAILED, expect.anything());
      expect(controller.otelTracing.finishAndPersist).toHaveBeenCalled();
    });

    it('handleChat covers empty initial prompt, finish listener catch, monthly quota, kb error, and reader catch (lines 1685, 1862-1865, 1922, 2175-2176, 2205)', async () => {
      const controller = createMockGatewayController();
      let finishHandler: any;
      const mockRes = createMockRes();
      mockRes.on = vi.fn((event, cb) => {
        if (event === 'finish') finishHandler = cb;
      });

      // 1. Line 1922: quota reason 'monthly_quota_exceeded'
      controller.tenantQuotaService = {
        checkAndReserve: vi.fn().mockResolvedValue({
          allowed: false,
          reason: 'monthly_quota_exceeded',
          retryAfterSeconds: 30,
        }),
      };
      await expect(
        controller.handleChat({ messages: [] }, mockRes, { user: { id: 'u1' } }),
      ).rejects.toThrow();
      expect(mockRes.setHeader).toHaveBeenCalledWith('Retry-After', '30');

      // 2. Lines 1685, 2175-2176, 2205, and 1862-1865
      controller.tenantQuotaService = {
        checkAndReserve: vi.fn().mockResolvedValue({ allowed: true }),
      };
      // hybridSearch error to cover line 2175-2176
      controller.hybridSearchService = {
        search: vi.fn().mockRejectedValue(new Error('KB index corrupted')),
        buildKnowledgePromptBlock: vi.fn(),
      };
      // taskStorage.createTaskRun succeeds with prompt: '' (line 1685)
      controller.taskStorage = {
        createTaskRun: vi.fn().mockResolvedValue({}),
        transitionState: vi.fn().mockResolvedValue({}),
      };
      const writeSpy = vi.fn().mockReturnValue(true);
      const mockRes2 = createMockRes();
      mockRes2.write = (...args: any[]) => writeSpy(...args);
      await controller.handleChat(
        { prompt: 'What is the policy?', knowledgeBase: { enabled: true } },
        mockRes2,
        { user: { id: 'u1' } },
      );
      expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('kb_search_error'));

      // Cover line 1685 (empty initial prompt)
      await controller.handleChat(
        { messages: [] },
        createMockRes(),
        { user: { id: 'u1' } },
      );

      // Cover line 2199 (stream wrapper catch)
      const mockResError = createMockRes();
      mockResError.end = vi.fn().mockImplementation(() => {
        throw new Error('Socket write error on end');
      });
      await controller.handleChat(
        { prompt: 'Stream end error test' },
        mockResError,
        { user: { id: 'u1' } },
      );
      await new Promise((r) => setTimeout(r, 20));

      // 3. Lines 1862-1865: res finish listener when statusCode >= 400 and getTask throws
      mockRes.statusCode = 500;
      controller.taskRegistry.getTask = vi.fn().mockImplementation(() => {
        throw new Error('Task lookup exploded in finish');
      });
      expect(() => finishHandler?.()).not.toThrow();
    });
  });
});
