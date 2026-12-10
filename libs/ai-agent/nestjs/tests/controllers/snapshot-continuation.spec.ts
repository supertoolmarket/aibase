import { describe, it, expect, vi } from 'vitest';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import { MockLanguageModelV1 } from 'ai/test';
import { createAiAgentGatewayController } from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import { AgentRunner } from '../../src/runtime/agent-runner';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { AgentLoopController } from '../../src/runtime/agent-loop-controller';

describe('clientToolsSnapshot continuation test', () => {
  it('reproduces clientToolsSnapshot handling in continueModelStep', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const serverToolRegistry = new ServerToolRegistry();
    const aggregation = new TaskAggregationService();
    const runAbortManager = new RunAbortManager();
    const loopController = new AgentLoopController();
    const agentRunner = new AgentRunner(runAbortManager, loopController);

    let stepCallCount = 0;
    const modelFactory = {
      createModel: vi.fn(async () => {
        stepCallCount++;
        return new MockLanguageModelV1({
          doStream: async () => {
            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({ type: 'text-delta', textDelta: 'Hello from step ' + stepCallCount });
                  controller.enqueue({
                    type: 'finish',
                    finishReason: 'stop',
                    usage: { promptTokens: 10, completionTokens: 10 },
                  });
                  controller.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          },
        });
      }),
    };

    const ControllerClass = createAiAgentGatewayController('snapshot-continuation');
    const controller = new ControllerClass(
      modelFactory as any,
      undefined, // contextResolver
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined, // capabilityRegistry
      undefined, // modelOptions
      serverToolRegistry,
      undefined, // toolExecutionGateway
      runAbortManager,
      loopController,
      agentRunner,
    );

    const taskId = '01933076-7e3e-4539-81bc-snapshot001';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      stepCount: 1,
      messages: [
        { role: 'user', content: '我手头有哪些待办？' },
        {
          id: `asst_${taskId}`,
          role: 'assistant',
          content: '我先带您进入待办审批中心查看。',
          toolInvocations: [
            {
              state: 'call',
              toolCallId: 'call_nav_1',
              toolName: 'ui_navigate',
              args: { path: '/approval/todo' },
              step: 0,
            },
          ],
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'call',
                toolCallId: 'call_nav_1',
                toolName: 'ui_navigate',
                args: { path: '/approval/todo' },
                step: 0,
              },
            },
          ],
        },
      ],
      initialRequestBody: {
        taskId,
        prompt: '我手头有哪些待办？',
        tools: {
          ui_navigate: {
            description: 'Navigate to route',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
              },
            },
          },
        },
      },
      expectedClientToolIds: ['call_nav_1'],
      stepToolsSealed: true,
      pendingTools: [
        { toolCallId: 'call_nav_1', toolName: 'ui_navigate', executor: 'client' },
      ],
    };

    const req: any = {
      headers: { 'x-agent-task-id': taskId },
      on: vi.fn(),
    };
    const res: any = {
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      writeHead: vi.fn(),
      flush: vi.fn(),
    };

    // Client submits ui_navigate result with activeToolsSnapshot
    const clientToolsSubmission = {
      taskId,
      stepId: '1',
      clientResults: [
        {
          toolCallId: 'call_nav_1',
          toolName: 'ui_navigate',
          args: { path: '/approval/todo' },
          result: {
            success: true,
            navigated: true,
            currentRoute: '/approval/todo',
            activeToolsSnapshot: [
              {
                name: 'ui_filter_todo',
                description: 'Filter todo',
                parameters: {
                  type: 'object',
                  properties: {
                    category: { type: 'string' },
                    keyword: { type: 'string' },
                  },
                },
              },
              {
                name: 'ui_open_approval_detail',
                description: 'Open detail',
                parameters: {
                  type: 'object',
                  properties: {
                    taskId: { type: 'string' },
                    processInstanceId: { type: 'string' },
                    itemIndex: { type: 'number' },
                  },
                },
              },
              {
                name: 'ui_switch_approval_tab',
                description: 'Switch tab',
                parameters: {
                  type: 'object',
                  properties: {
                    tab: { type: 'string', enum: ['task', 'resubmit', 'all'] },
                  },
                  required: ['tab'],
                },
              },
              {
                name: 'ui_navigate',
                description: 'Navigate to route',
                parameters: {
                  type: 'object',
                  properties: {
                    path: { type: 'string' },
                  },
                  required: ['path'],
                },
              },
            ],
          },
        },
      ],
    };

    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const submissionResult = await controller.handleClientTools(
      clientToolsSubmission,
      req,
    );

    expect(submissionResult.code).toBe('SUCCESS');
    expect(submissionResult.data.joined).toBe(true);

    // Wait for continueModelStep promise to execute
    await new Promise((resolve) => setTimeout(resolve, 500));

    console.log('taskRecord status:', taskRecord.status);
    console.log('taskRecord error:', taskRecord.data?.error);
    expect(taskRecord.status).not.toBe('failed');

    const capabilities = await controller.handleCapabilities();
    expect(capabilities.code).toBe(0);
    expect(capabilities.data).toBeDefined();
  });

  it('handles abort error during continueModelStep', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const serverToolRegistry = new ServerToolRegistry();
    const aggregation = new TaskAggregationService();
    const runAbortManager = new RunAbortManager();
    const loopController = new AgentLoopController();
    const agentRunner = new AgentRunner(runAbortManager, loopController);

    const modelFactory = {
      createModel: vi.fn(async () => {
        return new MockLanguageModelV1({
          doStream: async () => {
            throw new DOMException('Aborted by user', 'AbortError');
          },
        });
      }),
    };

    const ControllerClass = createAiAgentGatewayController('snapshot-continuation-abort');
    const controller = new ControllerClass(
      modelFactory as any,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation,
      serverToolRegistry,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agentRunner,
      undefined,
      runAbortManager
    );

    const taskId = 'task-abort-test';
    const req: any = {
      user: { id: 'usr_demo', tenantId: 'tnt_demo' },
      tenantId: 'tnt_demo',
      headers: {
        'x-tenant-id': 'tnt_demo',
        'x-user-id': 'usr_demo',
        'x-agent-timestamp': Date.now().toString(),
      },
    };

    taskRegistry.registerOwnership(taskId, 'tnt_demo', 'usr_demo', 'sess_01');
    const taskRecord = taskRegistry.createTask(taskId, TaskStatus.RUNNING);
    taskRecord.data = {
      body: {},
      stepCount: 1,
      messages: [{ id: 'user_1', role: 'user', content: 'test' }],
      expectedClientToolIds: ['t1'],
      stepToolsSealed: true,
      pendingTools: [{ toolCallId: 't1', toolName: 't1', executor: 'client' }],
    };

    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    await controller.handleClientTools(
      {
        taskId,
        results: [{ toolCallId: 't1', result: { ok: true }, isSuccess: true }],
      },
      req
    );

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(taskRecord.status).toBe('failed');
  });

  it('handles regular error during continueModelStep', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const serverToolRegistry = new ServerToolRegistry();
    const aggregation = new TaskAggregationService();
    const runAbortManager = new RunAbortManager();
    const loopController = new AgentLoopController();
    const agentRunner = new AgentRunner(runAbortManager, loopController);

    const modelFactory = {
      createModel: vi.fn(async () => {
        return new MockLanguageModelV1({
          doStream: async () => {
            throw new Error('Upstream LLM network timeout');
          },
        });
      }),
    };

    const ControllerClass = createAiAgentGatewayController('snapshot-continuation-err');
    const controller = new ControllerClass(
      modelFactory as any,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation,
      serverToolRegistry,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agentRunner,
      undefined,
      runAbortManager
    );

    const taskId = 'task-err-test';
    const req: any = {
      user: { id: 'usr_demo', tenantId: 'tnt_demo' },
      tenantId: 'tnt_demo',
      headers: {
        'x-tenant-id': 'tnt_demo',
        'x-user-id': 'usr_demo',
        'x-agent-timestamp': Date.now().toString(),
      },
    };

    taskRegistry.registerOwnership(taskId, 'tnt_demo', 'usr_demo', 'sess_01');
    const taskRecord = taskRegistry.createTask(taskId, TaskStatus.RUNNING);
    taskRecord.data = {
      body: {},
      stepCount: 1,
      messages: [{ id: 'user_1', role: 'user', content: 'test' }],
      expectedClientToolIds: ['t1'],
      stepToolsSealed: true,
      pendingTools: [{ toolCallId: 't1', toolName: 't1', executor: 'client' }],
    };

    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    await controller.handleClientTools(
      {
        taskId,
        results: [{ toolCallId: 't1', result: { ok: true }, isSuccess: true }],
      },
      req
    );

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(taskRecord.status).toBe('failed');
  });

  it('covers persistAssistantProgress with targetMessageId, conflict retry, and finalizeTaskLifecycle', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const ControllerClass = createAiAgentGatewayController('snapshot-persist-test');

    let upsertCount = 0;
    const mockStorageProvider = {
      upsertMessages: vi.fn(async () => {
        upsertCount++;
        if (upsertCount === 1) {
          return { success: false, conflict: { isTerminal: false, messageId: 'm1' } };
        }
        return { success: true };
      }),
      listMessages: vi.fn(),
      getSession: vi.fn(),
      updateSession: vi.fn(),
      deleteSession: vi.fn(),
      createSession: vi.fn(),
      listSessions: vi.fn(),
    };

    const controller = new ControllerClass(
      {} as any,
      undefined,
      taskRegistry,
      chunkBuffer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockStorageProvider as any,
    );

    const taskId = 'task-persist-cov-01';
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      initialRequestBody: { threadId: 'thread-01' },
      stepCount: 1,
      messages: [
        { id: 'asst_1', role: 'assistant', content: 'step 1' },
        { id: 'asst_2', role: 'assistant', content: 'step 2' },
      ],
    };

    // 1. targetMessageId specified
    await controller.persistAssistantProgress(taskId, taskRecord, 'asst_1');
    expect(mockStorageProvider.upsertMessages).toHaveBeenCalledTimes(2);

    // 2. targetMessageId not specified, falls back to latest assistant
    await controller.persistAssistantProgress(taskId, taskRecord);
    expect(mockStorageProvider.upsertMessages).toHaveBeenCalledTimes(3);

    // 3. finalizeTaskLifecycle awaits persistence queue
    await (controller as any).finalizeTaskLifecycle(taskId, taskRecord, {
      status: 'completed',
      exitReason: 'natural_finish',
      finishReason: 'stop',
    });
    expect(taskRecord.data.lifecycleFinalized).toBe(true);

    // 4. Persistence retry failure throws and degrades finalizeTaskLifecycle to FAILED (Finding 4 & 5)
    const failTaskId = 'task-persist-fail-01';
    const failRecord = taskRegistry.createTask(failTaskId);
    failRecord.data = {
      initialRequestBody: { threadId: 'thread-02' },
      stepCount: 1,
      messages: [{ id: 'asst_fail', role: 'assistant', content: 'failed msg' }],
    };

    mockStorageProvider.upsertMessages.mockResolvedValue({
      success: false,
      conflict: { isTerminal: false, messageId: 'm_conflict' },
    });

    const persistRes = await controller.persistAssistantProgress(failTaskId, failRecord);
    expect(persistRes?.success).toBe(false);
    expect(failRecord.data.persistenceFailure).toBe(true);

    // 4.1 前序中间持久化失败时，即使最终 upsertMessages 恢复成功，构造持久化行也必须标为 isError: true 并降级为 failed (问题 4)
    mockStorageProvider.upsertMessages.mockResolvedValueOnce({ success: true });
    await (controller as any).finalizeTaskLifecycle(failTaskId, failRecord, {
      status: 'completed',
      exitReason: 'natural_finish',
      finishReason: 'stop',
    });
    expect(failRecord.status).toBe('failed');
    expect(failRecord.data.error).toBeDefined();
    // 校验落库消息体中的 isError 与 exitReason 与真实失败终态严格一致
    const lastUpsertCall = mockStorageProvider.upsertMessages.mock.calls.slice(-1)[0] as any[];
    expect(lastUpsertCall[2][0].isError).toBe(true);
    expect(lastUpsertCall[2][0].exitReason).toBe('error');

    // 4.2 最终写入直接抛出数据库异常时，向调用方传递异常并降级为 failed，绝不标为 completed (问题 1)
    const fatalTaskId = 'task-persist-fatal-01';
    const fatalRecord = taskRegistry.createTask(fatalTaskId);
    fatalRecord.data = {
      initialRequestBody: { threadId: 'thread-03' },
      stepCount: 1,
      messages: [{ id: 'asst_fatal', role: 'assistant', content: 'fatal db crash' }],
    };
    mockStorageProvider.upsertMessages.mockRejectedValue(new Error('fatal db connection timeout'));

    await (controller as any).finalizeTaskLifecycle(fatalTaskId, fatalRecord, {
      status: 'completed',
      exitReason: 'natural_finish',
      finishReason: 'stop',
    });
    expect(fatalRecord.status).toBe('failed');
    expect(fatalRecord.data.error).toBeDefined();
    expect(fatalRecord.data.error.message).toContain('fatal db connection timeout');

    // 4.3 当 enqueuePersistence 返回 undefined (未返回有效结果) 且配置了 storageProvider 时，COMPLETED 降级为 FAILED
    const undefTaskId = 'task-persist-undef-01';
    const undefRecord = taskRegistry.createTask(undefTaskId);
    undefRecord.data = {
      initialRequestBody: { threadId: 'thread-04' },
      stepCount: 1,
      messages: [{ id: 'asst_undef', role: 'assistant', content: 'undef persist' }],
    };
    vi.spyOn(controller as any, 'enqueuePersistence').mockResolvedValueOnce(undefined);
    await (controller as any).finalizeTaskLifecycle(undefTaskId, undefRecord, {
      status: 'completed',
      exitReason: 'natural_finish',
      finishReason: 'stop',
    });
    expect(undefRecord.status).toBe('failed');
    expect(undefRecord.data.error).toBeDefined();
    expect(undefRecord.data.error.message).toContain('empty persistence response');
  });
});
