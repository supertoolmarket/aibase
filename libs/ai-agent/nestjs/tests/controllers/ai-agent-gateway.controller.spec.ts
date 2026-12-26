import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { jsonSchema, convertToCoreMessages } from 'ai';
import { MockLanguageModelV1 } from 'ai/test';
import {
  AiAgentGatewayController,
  createAiAgentGatewayController,
  DefaultAiAgentModelFactory,
  normalizeEndpoint,
  normalizeToolsForAiSdk,
  accumulateUsage,
  isUsageValidAndAvailable,
  buildStructuredOutputOptions,
  appendReasoningDelta,
  appendRedactedReasoning,
  appendReasoningSignature,
  buildToolExecutionContext,
  resolveStructuredOutputSpec,
  normalizeToolResultsList,
  sanitizeDanglingToolInvocations,
} from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { TaskCancellationService } from '../../src/task/task-cancellation.service';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import { ErrorCode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import type { Response, Request } from 'express';

describe('AiAgentGatewayController Unit', () => {
  it('appendReasoningDelta / appendReasoningSignature / appendRedactedReasoning 多签名推理与遮蔽推理详情契约', () => {
    const msg: any = {};
    // 1. 追加第一段推理文本
    appendReasoningDelta(msg, 'thought-1');
    expect(msg.reasoning).toBe('thought-1');
    expect(msg.parts[0].details).toEqual([{ type: 'text', text: 'thought-1' }]);

    // 2. 签署第一段推理
    appendReasoningSignature(msg, 'sig-1');
    expect(msg.reasoningSignature).toBe('sig-1');
    expect(msg.parts[0].details[0].signature).toBe('sig-1');

    // 3. 追加第二段推理文本（由于第一段已签署，应当开启新的 detail）
    appendReasoningDelta(msg, 'thought-2');
    expect(msg.reasoning).toBe('thought-1thought-2');
    expect(msg.parts[0].details).toHaveLength(2);
    expect(msg.parts[0].details[1]).toEqual({ type: 'text', text: 'thought-2' });

    // 4. 签署第二段推理
    appendReasoningSignature(msg, 'sig-2');
    expect(msg.parts[0].details[1].signature).toBe('sig-2');

    // 5. 写入遮蔽推理
    appendRedactedReasoning(msg, 'redacted-data');
    expect(msg.redactedReasoning).toBe('redacted-data');
    expect(msg.parts[0].details).toHaveLength(3);
    expect(msg.parts[0].details[2]).toEqual({ type: 'redacted', data: 'redacted-data' });

    // 边缘防御：空参数
    appendReasoningDelta(msg, '');
    appendReasoningSignature(msg, '');
    appendRedactedReasoning(msg, '');
    expect(msg.parts[0].details).toHaveLength(3);

    // 6. 插入非 reasoning 部件（如 tool-invocation），验证跨边界时不再向前回溯污染旧 reasoning
    msg.parts.push({ type: 'tool-invocation', toolInvocation: { toolCallId: 't1' } });
    appendReasoningDelta(msg, 'thought-step2');
    expect(msg.parts).toHaveLength(3); // [reasoning1, tool-invocation, reasoning2]
    expect(msg.parts[2].type).toBe('reasoning');
    expect(msg.parts[2].details).toEqual([{ type: 'text', text: 'thought-step2' }]);
    expect(msg.parts[0].details).toHaveLength(3); // 原始推理部件保持隔离不变
  });

  it('normalizeEndpoint 正确格式化端点并去除冗余斜杠', () => {
    expect(normalizeEndpoint('/api/ai-agent/chat/')).toBe('api/ai-agent/chat');
    expect(normalizeEndpoint('custom/stream')).toBe('custom/stream');
    expect(normalizeEndpoint('')).toBe('ai-agent/chat');
    expect(normalizeEndpoint('   ///   ')).toBe('ai-agent/chat');
    expect(normalizeEndpoint(undefined)).toBe('ai-agent/chat');
  });

  it('DefaultAiAgentModelFactory 正确产出包含就绪文本的 MockLanguageModelV1', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const model = factory.createModel({});
    expect(model.modelId).toBeDefined();

    const doStreamResult = await model.doStream({
      inputFormat: 'prompt',
      mode: { type: 'regular' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    });

    const reader = doStreamResult.stream.getReader();
    const { value } = await reader.read();
    expect(value).toEqual({
      type: 'text-delta',
      textDelta: 'AI Agent Gateway Ready',
    });
  });

  it('DefaultAiAgentModelFactory 支持 mock:quota_exceeded 流前抛出 BusinessException', () => {
    const factory = new DefaultAiAgentModelFactory();
    expect(() => factory.createModel({ prompt: 'mock:quota_exceeded' })).toThrow('AI 调用配额已耗尽');
  });

  it('DefaultAiAgentModelFactory 支持 mock:stream_business_error 流中抛出业务异常', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const model = factory.createModel({ prompt: 'mock:stream_business_error' });
    const doStreamResult = await model.doStream({
      inputFormat: 'prompt',
      mode: { type: 'regular' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'mock:stream_business_error' }] }],
    });
    const reader = doStreamResult.stream.getReader();
    const chunk1 = await reader.read();
    expect(chunk1.value?.type).toBe('text-delta');
    const chunk2 = await reader.read();
    expect(chunk2.value?.type).toBe('error');
    expect((chunk2.value as any)?.error?.message).toContain('权限不足');
  });

  it('DefaultAiAgentModelFactory 支持 mock:unhandled_native_error 流中抛出原生错误', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const model = factory.createModel({ messages: [{ role: 'user', content: 'mock:unhandled_native_error' }] });
    const doStreamResult = await model.doStream({
      inputFormat: 'prompt',
      mode: { type: 'regular' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'mock:unhandled_native_error' }] }],
    });
    const reader = doStreamResult.stream.getReader();
    const chunk1 = await reader.read();
    expect(chunk1.value?.type).toBe('text-delta');
    const chunk2 = await reader.read();
    expect(chunk2.value?.type).toBe('error');
    expect((chunk2.value as any)?.error?.message).toContain('底层网络连接异常断开');
  });

  it('createAiAgentGatewayController 动态生成指定路径的控制器类', () => {
    const CustomControllerClass = createAiAgentGatewayController('custom-route/chat');
    expect(CustomControllerClass).toBeDefined();
    expect(CustomControllerClass.name).toContain('custom_route_chat');
  });

  it('chat 方法通过真实管道写入流并调用 pipeDataStreamToResponse', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const controller = new (createAiAgentGatewayController('test-chat'))(factory);

    const setHeaderMock = vi.fn();
    const writeHeadMock = vi.fn();
    const writeMock = vi.fn().mockReturnValue(true);
    const endMock = vi.fn();

    const mockRes = {
      setHeader: setHeaderMock,
      writeHead: writeHeadMock,
      write: writeMock,
      end: endMock,
      headersSent: false,
    } as unknown as Response;

    await controller.chat({ prompt: 'test' }, mockRes);

    expect(writeHeadMock).toHaveBeenCalledWith(
      200,
      undefined,
      expect.objectContaining({
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Vercel-AI-Data-Stream': 'v1',
      }),
    );

    // 覆盖 messages 分支与兜底 'Hello' 分支
    await controller.chat({ messages: [{ role: 'user', content: 'hello from messages' }] }, mockRes);
    await controller.chat({}, mockRes);
  });

  it('全生命周期集成：任务注册、分块缓冲、续流断点补发、快照查询与取消闭环', async () => {
    const mockModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-delta', textDelta: 'Hello from mock model' });
            controller.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 't1',
              toolName: 'testTool',
              args: '{}',
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'tool-calls',
              usage: { promptTokens: 10, completionTokens: 5 },
            });
            controller.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const factory = {
      createModel: vi.fn().mockResolvedValue(mockModel),
    };
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const ControllerClass = createAiAgentGatewayController('full-lifecycle-chat');
    const controller = new ControllerClass(
      factory as any,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation
    );

    const TASK_UUID = '01933076-7e3e-4539-81bc-569055811001';
    const timestamp = Date.now();

    const writtenChunks: string[] = [];
    const setHeaderMock = vi.fn();
    const writeHeadMock = vi.fn();
    const writeMock = vi.fn().mockImplementation((chunk: any) => {
      writtenChunks.push(chunk.toString());
      return true;
    });

    const eventListeners: Record<string, Function[]> = {};
    const onMock = vi.fn().mockImplementation((event: string, cb: Function) => {
      if (!eventListeners[event]) eventListeners[event] = [];
      eventListeners[event].push(cb);
    });
    const endMock = vi.fn().mockImplementation(() => {
      eventListeners['finish']?.forEach((cb) => cb());
    });

    const mockRes = {
      setHeader: setHeaderMock,
      writeHead: writeHeadMock,
      write: writeMock,
      end: endMock,
      on: onMock,
      headersSent: false,
      writableEnded: false,
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': TASK_UUID,
        'x-agent-timestamp': String(timestamp),
      },
      user: { id: 'test_user', tenantId: 'default' },
      on: vi.fn(),
    } as unknown as Request;

    // 1. 发起 /chat 请求 (模拟交互式长推演任务，生命周期贯穿断线续流与工具聚合)
    const testTools = {
      testTool: {
        description: 'Test client tool',
        parameters: jsonSchema({ type: 'object', properties: {} }),
      },
    };
    await controller.chat({ prompt: 'hello agent', interactive: true, tools: testTools }, mockRes, mockReq);
    await new Promise((r) => setTimeout(r, 60));

    expect(setHeaderMock).toHaveBeenCalledWith('x-agent-task-id', TASK_UUID);
    expect(taskRegistry.getTask(TASK_UUID).record?.status).toBe(TaskStatus.WAITING_INPUT);
    expect(chunkBuffer.getLength(TASK_UUID)).toBeGreaterThan(0);

    // 2. 模拟触发 close 事件，验证退订而不终止
    const closeListener = (mockReq.on as any).mock.calls.find((c: any) => c[0] === 'close')?.[1];
    expect(closeListener).toBeDefined();
    closeListener();
    expect(taskRegistry.getTask(TASK_UUID).record?.subscriberCount).toBe(0);

    // 3. /snapshot 快照查询
    const jsonMock = vi.fn();
    const snapshotRes = { json: jsonMock } as unknown as Response;
    await controller.snapshot(TASK_UUID, snapshotRes, mockReq);
    expect(jsonMock).toHaveBeenCalledWith(expect.objectContaining({
      code: 'SUCCESS',
      data: expect.objectContaining({
        taskId: TASK_UUID,
        status: TaskStatus.WAITING_INPUT,
      }),
    }));

    // 4. /resume 续流补发 (运行中状态实时流衔接)
    const resumeResWritten: string[] = [];
    const resumeRes = {
      setHeader: vi.fn(),
      write: vi.fn().mockImplementation((c: any) => resumeResWritten.push(c.toString())),
      end: vi.fn(),
    } as unknown as Response;

    let resumeCloseCb: any;
    const resumeReq = {
      headers: {
        'last-event-id': `${TASK_UUID}:0`,
        'x-agent-task-id': TASK_UUID,
      },
      user: { id: 'test_user', tenantId: 'default' },
      on: vi.fn((event: string, cb: any) => {
        if (event === 'close') resumeCloseCb = cb;
      }),
    } as unknown as Request;

    await controller.resume({}, resumeRes, resumeReq);
    expect(resumeResWritten.length).toBeGreaterThan(0);
    // 模拟客户端主动断开
    resumeCloseCb?.();

    let repeatCloseCb: any;
    const repeatReq = {
      headers: {
        'x-agent-task-id': TASK_UUID,
        'x-agent-timestamp': String(Date.now()),
      },
      user: { id: 'test_user', tenantId: 'default' },
      on: vi.fn((event: string, cb: any) => {
        if (event === 'close') repeatCloseCb = cb;
      }),
    } as unknown as Request;
    // 4.1 测试并发重复调用 chat 复用活跃流
    await controller.chat({ prompt: 'repeat chat' }, mockRes, repeatReq);
    repeatCloseCb?.();

    // 5. /client-tools 本地工具提交与双向聚合驱动
    const liveTaskRec = taskRegistry.getTask(TASK_UUID).record;
    if (liveTaskRec?.data) {
      liveTaskRec.data.pendingTools = [{ toolCallId: 't1', executor: 'client' }];
    }
    aggregation.completeServerToolsAndJoin(TASK_UUID, { serverResult: 'ok' });
    const clientToolsJson = vi.fn();
    const clientToolsRes = { json: clientToolsJson } as unknown as Response;
    // 覆盖单对象与数组两种格式
    await controller.clientTools({ taskId: TASK_UUID, results: { toolCallId: 't1', result: 1 } }, clientToolsRes, mockReq);
    expect(clientToolsJson).toHaveBeenCalledWith(expect.objectContaining({
      code: 'SUCCESS',
      data: expect.objectContaining({ joined: true }),
    }));

    // 6. TaskCancellationService 显式取消 (取代已回收的 /chat/cancel)
    const cancellationService = new TaskCancellationService(
      undefined,
      undefined,
      taskRegistry,
      new RunAbortManager(),
      new ServerToolRegistry(),
      aggregation,
      chunkBuffer,
    );
    const cancelRes = await cancellationService.cancelTask(
      { tenantId: 'default', memberId: 'test_user' },
      TASK_UUID,
    );
    expect(cancelRes).toMatchObject({
      code: ErrorCode.SUCCESS,
      data: expect.objectContaining({
        taskId: TASK_UUID,
        cancelStage: 'pre_execution',
      }),
    });
    expect(taskRegistry.getTask(TASK_UUID).tombstone?.status).toBe(TaskStatus.CANCELLED);

    // 7. 终态任务 resume 仅回放缓冲并触发 res.end
    const completedResumeWritten: string[] = [];
    const completedResumeRes = {
      setHeader: vi.fn(),
      write: vi.fn().mockImplementation((c: any) => completedResumeWritten.push(c.toString())),
      end: vi.fn(),
    } as unknown as Response;
    await controller.resume({}, completedResumeRes, resumeReq);
    expect(completedResumeRes.end).toHaveBeenCalled();
    expect(completedResumeWritten.length).toBeGreaterThan(0);
  });

  it('控制器异常边界：缺失 taskId、缺失 chunkBuffer 与 contextResolver 覆盖', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const contextResolver = vi.fn().mockReturnValue({ user: { id: 'u1' }, tenantId: 't1' });
    const ControllerClass = createAiAgentGatewayController('err-boundary-chat');
    const controller = new ControllerClass(factory, contextResolver);

    const mockRes = { json: vi.fn(), setHeader: vi.fn(), write: vi.fn(), end: vi.fn() } as unknown as Response;

    // 1. snapshot 缺失 taskId
    await expect(controller.snapshot('', mockRes, {} as Request)).rejects.toThrowError(/Missing taskId/);

    // 2.1 snapshot 不存在任务异常分支覆盖
    const taskRegistry = new TaskRegistryService();
    const ctrlWithRegistry = new ControllerClass(factory, undefined, taskRegistry);
    await expect(ctrlWithRegistry.snapshot('01933076-7e3e-4539-81bc-569055811000', mockRes, {} as Request)).rejects.toThrowError(/not found/);

    // 3. clientTools 缺失 taskId
    await expect(controller.clientTools({}, mockRes, {} as Request)).rejects.toThrowError(/Missing taskId/);

    // 3.1 clientTools 带有 contextResolver 与无 toolCallId 补齐分支
    const aggregation = new TaskAggregationService();
    const chunkBuffer = new RingChunkBufferService();
    const taskIdForContext = '01933076-7e3e-4539-81bc-569055811111';
    taskRegistry.registerOwnership(taskIdForContext, 't1', 'u1');
    const ctxTaskRecord = taskRegistry.createTask(taskIdForContext);
    ctxTaskRecord.data = {
      stepCount: 1,
      pendingTools: [{ toolCallId: 'client_tool_call', executor: 'client' }],
    };
    const ctrlWithContext = new ControllerClass(factory, contextResolver, taskRegistry, chunkBuffer, aggregation);
    await ctrlWithContext.clientTools({ taskId: taskIdForContext, results: { pureVal: 100 } }, mockRes, {} as Request);
    await ctrlWithContext.snapshot(taskIdForContext, mockRes, {} as Request);

    // 4. resume 未配置 chunkBuffer
    await expect(controller.resume({ taskId: 't1' }, mockRes, {} as Request)).rejects.toThrowError(/Chunk buffer not configured/);
  });

  it('普通任务在响应完成且无未决工具时权威进入 COMPLETED 终态并落墓碑快照', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const controller = new (createAiAgentGatewayController('test-complete'))(
      factory,
      undefined,
      taskRegistry,
      chunkBuffer
    );

    const taskId = '01933076-7e3e-4539-81bc-569055811999';
    const eventListeners: Record<string, Function[]> = {};
    const mockRes = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn().mockImplementation(() => {
        eventListeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn().mockImplementation((ev, cb) => {
        if (!eventListeners[ev]) eventListeners[ev] = [];
        eventListeners[ev].push(cb);
      }),
      headersSent: false,
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat({ prompt: 'standard prompt' }, mockRes, mockReq);
    await new Promise((r) => setTimeout(r, 60));

    // 验证普通任务已从 activeTasks 移除并进入 COMPLETED 墓碑
    const taskInfo = taskRegistry.getTask(taskId);
    expect(taskInfo.record).toBeUndefined();
    expect(taskInfo.tombstone?.status).toBe(TaskStatus.COMPLETED);
    expect(taskInfo.tombstone?.snapshot?.messages.length).toBeGreaterThan(0);
  });

  it('res.write 拦截器完整解析 f:, 8:, 9:, a:, d: 协议分块并记录至快照与用量', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();
    const controller = new (createAiAgentGatewayController('test-protocol-chunks'))(
      factory,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation
    );

    const taskId = '01933076-7e3e-4539-81bc-569055811888';
    const mockReq = {
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    const mockRes = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(),
      on: vi.fn(),
      headersSent: false,
    } as unknown as Response;

    await controller.chat({ prompt: 'test' }, mockRes, mockReq);

    // 直接调用被包装的 mockRes.write 模拟分块到达
    mockRes.write('f:{"text":"thinking..."}\n');
    mockRes.write('8:[{"type":"tool_metadata","toolCallId":"c1"}]\n');
    mockRes.write('9:{"toolCallId":"c1","toolName":"dbQuery","args":{"q":"select"}}\n');
    mockRes.write('a:{"toolCallId":"c1","result":{"count":42}}\n');
    mockRes.write('h:{"sourceId":"s1","url":"https://example.com"}\n');
    mockRes.write('k:{"name":"doc.pdf","size":1024}\n');
    mockRes.write('i:{"text":"redacted"}\n');
    mockRes.write('j:{"signature":"sig123"}\n');
    mockRes.write('d:{"finishReason":"stop","usage":{"promptTokens":10,"completionTokens":5}}\n');

    const task = taskRegistry.getTask(taskId);
    expect(task.record).toBeDefined();
    const msg = task.record?.data?.messages?.find((m: any) => m.role === 'assistant');
    expect(msg).toBeDefined();
    expect(msg.reasoning).toContain('thinking...');
    expect(msg.annotations?.length).toBeGreaterThan(0);
    expect(msg.toolInvocations?.length).toBeGreaterThan(0);
    expect(msg.sources?.length).toBe(1);
    expect(msg.files?.length).toBe(1);
    expect(msg.redactedReasoning).toContain('redacted');
    expect(msg.reasoningSignature).toBe('sig123');
    expect(task.record?.data?.usage?.promptTokens).toBe(10);
    expect(task.record?.data?.lastFinishReason).toBe('stop');
  });

  it('clientTools 驱动 continueModelStep 在抛出异常时标记 FAILED', async () => {
    const errorFactory = {
      createModel: vi.fn().mockImplementation(() => {
        throw new Error('Model creation failed during continuation');
      }),
    } as any;
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();
    const controller = new (createAiAgentGatewayController('test-continue-fail'))(
      errorFactory,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation
    );

    const taskId = '01933076-7e3e-4539-81bc-569055811666';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const failTaskRecord = taskRegistry.createTask(taskId);
    failTaskRecord.data = {
      stepCount: 1,
      pendingTools: [{ toolCallId: 't2', executor: 'client' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsJson = vi.fn();
    const clientToolsRes = { json: clientToolsJson } as unknown as Response;
    const mockReq = {
      headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request;

    await controller.clientTools({ taskId, tools: [{ toolCallId: 't2', result: 2 }] }, clientToolsRes, mockReq);
    await new Promise((r) => setTimeout(r, 60));

    const task = taskRegistry.getTask(taskId);
    expect(task.tombstone?.status).toBe(TaskStatus.FAILED);

    // 未配置 aggregation 时的兜底分支覆盖（使用独立的未终结已登记任务）
    const taskIdNoAgg = '01933076-7e3e-4539-81bc-569055811667';
    taskRegistry.registerOwnership(taskIdNoAgg, 'default', 'anonymous');
    const noAggTaskRecord = taskRegistry.createTask(taskIdNoAgg);
    noAggTaskRecord.data = {
      stepCount: 1,
      pendingTools: [{ toolCallId: 't3', executor: 'client' }],
    };
    const ctrlNoAgg = new (createAiAgentGatewayController('test-no-agg'))(
      errorFactory,
      undefined,
      taskRegistry,
      chunkBuffer
    );
    const noAggRes = { json: vi.fn() } as unknown as Response;
    await ctrlNoAgg.clientTools({ taskId: taskIdNoAgg, tools: [{ toolCallId: 't3', result: 3 }] }, noAggRes, {
      headers: { 'x-agent-task-id': taskIdNoAgg, 'x-agent-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request);
    expect(noAggRes.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'SUCCESS',
      data: expect.objectContaining({ joined: false }),
    }));
  });

  it('clientTools 覆盖 toolInvocations 已存在状态更新与无 assistant 消息自动创建分支', async () => {
    const factory = new DefaultAiAgentModelFactory();
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const ControllerClass = createAiAgentGatewayController('tool-inv-branch-chat');
    const controller = new ControllerClass(factory, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811777';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    // 预先放置包含 call 状态的 assistant 消息
    taskRecord.data = {
      pendingTools: [{ toolCallId: 't-exist', executor: 'client' }],
      messages: [
        {
          id: `asst_${taskId}`,
          role: 'assistant',
          content: '',
          toolInvocations: [{ state: 'call', toolCallId: 't-exist', toolName: 'existTool', args: {} }],
        },
      ],
    };

    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = { json: vi.fn() } as unknown as Response;
    const mockReq = {
      headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-exist', result: { val: 100 } }] },
      clientToolsRes,
      mockReq
    );
    await new Promise((r) => setTimeout(r, 60));

    const task = taskRegistry.getTask(taskId);
    const msgs = task.record?.data?.messages || task.tombstone?.snapshot?.messages;
    const asst = msgs?.find((m: any) => m.toolInvocations?.some((inv: any) => inv.toolCallId === 't-exist'));
    expect(asst).toBeDefined();
    expect(asst.toolInvocations[0].state).toBe('result');
    expect(asst.toolInvocations[0].result).toEqual({ val: 100 });

    // 测试无 assistant 消息自动初始化分支
    const taskId2 = '01933076-7e3e-4539-81bc-569055811888';
    taskRegistry.registerOwnership(taskId2, 'default', 'anonymous');
    const taskRecord2 = taskRegistry.createTask(taskId2);
    taskRecord2.data = { messages: [], pendingTools: [{ toolCallId: 't-new', executor: 'client' }] };
    aggregation.initTask(taskId2);
    aggregation.completeServerToolsAndJoin(taskId2, { ok: true });
    await controller.clientTools(
      { taskId: taskId2, results: [{ toolCallId: 't-new', result: 200 }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId2, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );
    await new Promise((r) => setTimeout(r, 60));
    const task2 = taskRegistry.getTask(taskId2);
    const msgs2 = task2.record?.data?.messages || task2.tombstone?.snapshot?.messages;
    expect(msgs2?.find((m: any) => m.role === 'assistant')).toBeDefined();
  });

  it('clientTools 续步模型返回 finishReason: tool-calls 时任务保持 WAITING_INPUT', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'need more tool' });
                c.enqueue({ type: 'reasoning', textDelta: 'thinking next tool' });
                c.enqueue({
                  type: 'tool-call',
                  toolCallType: 'function',
                  toolCallId: 't-new-step',
                  toolName: 'newStepTool',
                  args: '{"q":"test"}',
                });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'tool-calls',
                  usage: { promptTokens: 10, completionTokens: 10 },
                });
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-wait-input-chat');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811999';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      initialRequestBody: {
        tools: {
          newStepTool: {
            parameters: jsonSchema({ type: 'object' }),
          },
        },
      },
      messages: [{ id: 'asst_old', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-tc' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      write: vi.fn(),
      end: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-tc', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );
    await new Promise((r) => setTimeout(r, 100));

    const task = taskRegistry.getTask(taskId);
    expect(task.record?.status).toBe(TaskStatus.WAITING_INPUT);
    expect(task.record?.data?.pendingTools?.length).toBe(1);
    expect(task.record?.data?.pendingTools?.[0]?.toolCallId).toBe('t-new-step');
  });

  it('clientTools 续步模型包含 error 事件时任务安全收口为 FAILED', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: 'error', error: new Error('Model stream error') });
                controller.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-error-chat');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811988';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-err' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      write: vi.fn(),
      end: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-err', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId }, on: vi.fn() } as any
    );
    await new Promise((r) => setTimeout(r, 100));

    const task = taskRegistry.getTask(taskId);
    expect(task.tombstone?.status).toBe(TaskStatus.FAILED);
  });

  it('normalizeToolsForAiSdk 正确将普通 JSON Schema 重建为 AI SDK Schema 并保留已有合法 Schema', () => {
    expect(normalizeToolsForAiSdk(undefined)).toBeUndefined();
    expect(normalizeToolsForAiSdk({} as any)).toBeUndefined();

    const raw = {
      weather: {
        description: 'get weather',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
        },
      },
    };
    const normalized = normalizeToolsForAiSdk(raw);
    expect(normalized).toBeDefined();
    expect(normalized?.weather?.parameters?.[Symbol.for('vercel.ai.schema')]).toBe(true);

    // 已有合法 Schema 保留
    const alreadySchema = {
      calculator: {
        description: 'calculate',
        parameters: jsonSchema({ type: 'object' }),
      },
    };
    const res2 = normalizeToolsForAiSdk(alreadySchema);
    expect(res2?.calculator?.parameters?.[Symbol.for('vercel.ai.schema')]).toBe(true);
  });

  it('TaskCancellationService.cancelTask 显式调用 finishTask 唤醒并关闭续流订阅者', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const taskId = '01933076-7e3e-4539-81bc-569055811999';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    taskRegistry.createTask(taskId);

    let endListenerCalled = false;
    chunkBuffer.subscribe(
      taskId,
      () => {},
      () => {
        endListenerCalled = true;
      }
    );

    const cancellationService = new TaskCancellationService(
      undefined,
      undefined,
      taskRegistry,
      new RunAbortManager(),
      new ServerToolRegistry(),
      aggregation,
      chunkBuffer,
    );

    const cancelResult = await cancellationService.cancelTask(
      { tenantId: 'default', memberId: 'anonymous' },
      taskId,
    );
    expect(cancelResult.code).toBe(ErrorCode.SUCCESS);
    expect(endListenerCalled).toBe(true);
  });

  it('continueModelStep 识别服务端工具并在 fullStream 中消费 tool-result', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const serverToolResult = { temp: 25, condition: 'Sunny' };
    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(controller) {
                // 1. 发射 tool-call (服务端工具)
                controller.enqueue({
                  type: 'tool-call',
                  toolCallType: 'function',
                  toolCallId: 'call_srv_1',
                  toolName: 'getServerWeather',
                  args: JSON.stringify({ city: 'Beijing' }),
                });
                // 2. 发射 tool-result
                controller.enqueue({
                  type: 'tool-result',
                  toolCallId: 'call_srv_1',
                  toolName: 'getServerWeather',
                  result: serverToolResult,
                } as any);
                // 3. 正常完成
                controller.enqueue({ type: 'text-delta', textDelta: 'Done' });
                controller.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-server-tool');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811777';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-client-prev' }],
      initialRequestBody: {
        tools: {
          getServerWeather: {
            description: 'server weather',
            parameters: jsonSchema({ type: 'object', properties: { city: { type: 'string' } } }),
            execute: async () => serverToolResult,
          },
        },
      },
    };
    aggregation.initTask(taskId, false);

    const clientToolsRes = {
      write: vi.fn(),
      end: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-client-prev', result: 'client-done' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId }, on: vi.fn() } as any
    );
    await new Promise((r) => setTimeout(r, 100));

    // 验证 tool-result 被正确写入 chunkBuffer (a: 分块)
    const chunks = chunkBuffer.getChunksAfter(taskId, 0).chunks;
    const aChunk = chunks.find((c) => c.raw.startsWith('a:') && c.raw.includes('call_srv_1'));
    expect(aChunk).toBeDefined();
    expect(aChunk?.raw).toContain('call_srv_1');
    expect(aChunk?.raw).toContain('Sunny');
  });

  it('首轮仅有服务端工具且无客户端未决工具时，自动发起下一轮推演', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    let stepCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(() =>
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                stepCount++;
                if (stepCount === 1) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'call_srv_first',
                    toolName: 'serverLookup',
                    args: '{"id":123}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 5, completionTokens: 5 },
                  });
                } else {
                  c.enqueue({ type: 'text-delta', textDelta: 'Found record 123' });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'stop',
                    usage: { promptTokens: 10, completionTokens: 10 },
                  });
                }
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-auto-step');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811666';
    let finishHandler: (() => void) | undefined;
    const mockRes = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn().mockImplementation(() => {
        finishHandler?.();
      }),
      on: vi.fn().mockImplementation((event, handler) => {
        if (event === 'finish') finishHandler = handler;
      }),
      headersSent: false,
    } as unknown as Response;

    await controller.chat(
      {
        prompt: 'lookup',
        tools: {
          serverLookup: {
            parameters: jsonSchema({ type: 'object' }),
            execute: async () => ({ status: 'found' }),
          },
        },
      },
      mockRes,
      {
        headers: {
          'x-agent-task-id': taskId,
          'x-agent-timestamp': String(Date.now()),
        },
        on: vi.fn(),
      } as any
    );

    // 等待首轮推演完成及 setImmediate 触发续步完成
    await new Promise((r) => setTimeout(r, 200));

    expect(stepCount).toBe(2);
    const task = taskRegistry.getTask(taskId);
    expect(task.tombstone?.snapshot?.status).toBe(TaskStatus.COMPLETED);
  });

  it('clientTools 提交已有 stepId 时直接返回 stepSubmissionAcks 幂等确认', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const ControllerClass = createAiAgentGatewayController('tc-ack-chat');
    const controller = new ControllerClass({} as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811777';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      stepCount: 1,
      stepSubmissionAcks: {
        1: { joined: true, stepId: 1, cached: true },
      },
    };

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, stepId: 1, results: [{ toolCallId: 't-1', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    expect(clientToolsRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ cached: true, stepId: 1 }),
      })
    );
  });

  it('continueModelStep 接收并处理 source, file, redacted-reasoning, reasoning-signature 分块', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'answer' });
                c.enqueue({ type: 'text-delta', textDelta: ' continued' });
                c.enqueue({ type: 'reasoning', textDelta: 'thinking process' });
                c.enqueue({ type: 'reasoning', textDelta: ' more thinking' });
                c.enqueue({ type: 'reasoning-signature', signature: 'sig-123' });
                c.enqueue({ type: 'redacted-reasoning', data: 'hidden-thoughts' });
                c.enqueue({ type: 'source', source: { sourceType: 'url', id: 's1', url: 'https://example.com' } });
                c.enqueue({ type: 'file', mimeType: 'text/plain', data: 'abc' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 5, completionTokens: 5 },
                });
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-parts-chat');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811666';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-p' }],
      promptCacheHitTokens: 10,
      promptCacheMissTokens: 5,
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-p', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    await new Promise((r) => setTimeout(r, 100));

    const task = taskRegistry.getTask(taskId);
    const msgs = task.record?.data?.messages || task.tombstone?.snapshot?.messages;
    const asst = msgs?.[msgs.length - 1];
    expect(asst?.sources?.length).toBe(1);
    expect(asst?.files?.length).toBe(1);
    expect(asst?.redactedReasoning).toBe('hidden-thoughts');
    expect(asst?.reasoningSignature).toBe('sig-123');
    expect(asst?.reasoning).toContain('thinking process');
    expect(Array.isArray(asst?.parts)).toBe(true);
    expect(asst?.parts?.some((p: any) => p.type === 'reasoning' && p.signature === 'sig-123')).toBe(true);
    expect(
      asst?.parts?.some(
        (p: any) => p.type === 'reasoning' && p.details?.some((d: any) => d.type === 'redacted' && d.data === 'hidden-thoughts')
      )
    ).toBe(true);
    expect(
      asst?.parts?.some(
        (p: any) => p.type === 'reasoning' && p.details?.some((d: any) => d.type === 'text' && d.signature === 'sig-123')
      )
    ).toBe(true);
  });

  it('clientTools 缺失必要工具时抛出 AI_PROTOCOL_VIOLATION 异常', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const ControllerClass = createAiAgentGatewayController('tc-missing-tool-chat');
    const controller = new ControllerClass({} as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811555';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      pendingTools: [{ toolCallId: 't-required', executor: 'client' }],
    };

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await expect(
      controller.clientTools(
        { taskId, results: [{ toolCallId: 't-other', result: 'ok' }] },
        clientToolsRes,
        { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
      )
    ).rejects.toThrow();
  });

  it('continueModelStep 中模型再次返回服务端工具且 finishReason 为 tool-calls 时自动触发下一轮', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    let stepRunCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        stepRunCount++;
        if (stepRunCount === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 't-srv-2',
                    toolName: 'srvTool2',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 5, completionTokens: 5 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'final answer after 2nd server tool' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 5, completionTokens: 5 },
                });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    const ControllerClass = createAiAgentGatewayController('tc-continue-srv-step');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811444';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      initialRequestBody: {
        tools: {
          srvTool2: {
            parameters: jsonSchema({ type: 'object' }),
            execute: async () => ({ status: 'step 2 srv done' }),
          },
        },
      },
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-prev-client' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-prev-client', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    // 等待两次推演执行
    await new Promise((r) => setTimeout(r, 200));

    expect(stepRunCount).toBe(2);
    const task = taskRegistry.getTask(taskId);
    expect(task.record?.status || task.tombstone?.snapshot?.status).toBe(TaskStatus.COMPLETED);
  });

  it('continueModelStep 中模型续步推演抛错时任务置为 FAILED 并关闭 chunkBuffer', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    let stepRunCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        stepRunCount++;
        if (stepRunCount === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 't-srv-err',
                    toolName: 'srvToolErr',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 5, completionTokens: 5 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }
        throw new Error('Async step error in continueModelStep');
      }),
    };

    const timeline: string[] = [];
    const mockStorageProvider = {
      saveSnapshot: vi.fn().mockResolvedValue({ success: true }),
      getSnapshot: vi.fn().mockResolvedValue(null),
      upsertMessages: vi.fn().mockImplementation(async (_ctx, _tid, msgs) => {
        if (msgs?.some((m: any) => m.role === 'assistant')) {
          timeline.push('persist_assistant_messages');
        }
        return { success: true, count: 1 };
      }),
      getMessages: vi.fn().mockResolvedValue([]),
    };

    const ControllerClass = createAiAgentGatewayController('tc-continue-srv-err');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);
    (controller as any).storageProvider = mockStorageProvider;

    const origAppend = controller.appendGatewayEvent.bind(controller);
    vi.spyOn(controller as any, 'appendGatewayEvent').mockImplementation((...args: any[]) => {
      const [tid, raw, ev] = args;
      if (typeof raw === 'string' && raw.startsWith('3:')) {
        timeline.push('emit_error_frame');
      }
      return origAppend(tid, raw, ev);
    });

    const taskId = '01933076-7e3e-4539-81bc-569055811333';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      threadId: 'thread-srv-err-01',
      initialRequestBody: {
        tools: {
          srvToolErr: {
            parameters: jsonSchema({ type: 'object' }),
            execute: async () => ({ status: 'done' }),
          },
        },
      },
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-prev-1' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-prev-1', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    // 等待两次推演执行与 setImmediate
    await new Promise((r) => setTimeout(r, 200));

    expect(stepRunCount).toBe(2);
    const task = taskRegistry.getTask(taskId);
    const finalStatus = task.record?.status || task.tombstone?.status || task.tombstone?.snapshot?.status;
    expect(finalStatus).toBe(TaskStatus.FAILED);

    // 核心时序与幂等断言：必须先落库、再发布唯一错误帧 (避免重复回调与历史丢失)
    const firstErrorIdx = timeline.indexOf('emit_error_frame');
    const lastPersistIdx = timeline.lastIndexOf('persist_assistant_messages');
    expect(firstErrorIdx).toBeGreaterThan(lastPersistIdx);
    expect(timeline.filter((e) => e === 'emit_error_frame').length).toBe(1);
    const { chunks } = chunkBuffer.getChunksAfter(taskId, 0);
    const errorChunks = chunks.filter((c) => typeof c.raw === 'string' && c.raw.startsWith('3:'));
    expect(errorChunks.length).toBe(1);
  });

  it('continueModelStep 遇到 AbortError 时任务收口为 FAILED 且 exitReason 为 user_abort', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    let stepRunCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        stepRunCount++;
        if (stepRunCount === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 't-srv-abort',
                    toolName: 'srvToolAbort',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 5, completionTokens: 5 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }
        const abortErr = new Error('The operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }),
    };

    const ControllerClass = createAiAgentGatewayController('tc-continue-srv-abort');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811334';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      initialRequestBody: {
        tools: {
          srvToolAbort: {
            parameters: jsonSchema({ type: 'object' }),
            execute: async () => ({ status: 'done' }),
          },
        },
      },
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-prev-abort' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-prev-abort', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    await new Promise((r) => setTimeout(r, 200));

    const task = taskRegistry.getTask(taskId);
    const tombstone = task.tombstone;
    expect(tombstone?.status).toBe(TaskStatus.CANCELLED);
    expect(tombstone?.snapshot?.exitReason).toBe('user_abort');
  });

  it('continueModelStep 中 forceSettle 为 true 且自然结束时 exitReason 为 force_settle_success', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'force settled answer' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 5, completionTokens: 5 },
                });
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-continue-srv-fs');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811335';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      forceSettle: true,
      initialRequestBody: {},
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-prev-fs' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-prev-fs', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    await new Promise((r) => setTimeout(r, 200));

    const task = taskRegistry.getTask(taskId);
    const tombstone = task.tombstone;
    expect(tombstone?.status).toBe(TaskStatus.COMPLETED);
    expect(tombstone?.snapshot?.exitReason).toBe('force_settle_success');
  });

  it('continueModelStep 中模型 finishReason 为 error 时抛出异常进入 FAILED 终态', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'err part' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'error',
                  usage: { promptTokens: 5, completionTokens: 5 },
                });
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-finish-err');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-569055811222';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      messages: [{ id: 'asst_1', role: 'assistant', content: 'prev' }],
      pendingTools: [{ toolCallId: 't-prev-2' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, { ok: true });

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    await controller.clientTools(
      { taskId, results: [{ toolCallId: 't-prev-2', result: 'ok' }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    await new Promise((r) => setTimeout(r, 100));

    const task = taskRegistry.getTask(taskId);
    const finalStatus = task.record?.status || task.tombstone?.status || task.tombstone?.snapshot?.status;
    expect(finalStatus).toBe(TaskStatus.FAILED);
  });

  it('TC-NEST-GW-03: 严格下发顺序 (8: usage_metadata 早于 d: finish 帧)', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const writtenFrames: string[] = [];

    const mockFactory = {
      createModel: vi.fn().mockReturnValue(
        new MockLanguageModelV1({
          doStream: async () => ({
            rawCall: { rawPrompt: null, rawSettings: {} },
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'Hello world' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: {
                    promptTokens: 100,
                    completionTokens: 50,
                  },
                  providerMetadata: {
                    deepseek: {
                      promptCacheHitTokens: 1024,
                      promptCacheMissTokens: 256,
                    },
                  },
                });
                c.close();
              },
            }),
          }),
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-nest-gw-03');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer);

    const taskId = '01933076-7e3e-4539-81bc-569055819999';
    const mockRes = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((data: string) => {
        writtenFrames.push(data);
        return true;
      }),
      end: vi.fn(),
      on: vi.fn(),
      headersSent: false,
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat({ prompt: 'test ordering' }, mockRes, mockReq);
    await new Promise((r) => setTimeout(r, 60));

    // 筛选所有包含 8: 和 d: 的帧
    const index8 = writtenFrames.findIndex((f) => f.includes('data: 8:'));
    const indexD = writtenFrames.findIndex((f) => f.includes('data: d:'));

    expect(index8).not.toBe(-1);
    expect(indexD).not.toBe(-1);
    // 严格时序铁律：8: 必须早于 d:
    expect(index8).toBeLessThan(indexD);

    const frame8 = writtenFrames[index8];
    expect(frame8).toContain('usage_metadata');
    expect(frame8).toContain('1024');
  });

  it('TC-NEST-GW-04: 双向时钟容差门禁校验 (缺失或超期直接抛出 AI_REQUEST_TIMEOUT)', async () => {
    const taskRegistry = new TaskRegistryService();
    const ControllerClass = createAiAgentGatewayController('tc-nest-gw-04');
    const controller = new ControllerClass(new DefaultAiAgentModelFactory(), undefined, taskRegistry);

    const mockRes = {
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn(),
      headersSent: false,
    } as unknown as Response;

    // 1. 缺失时间戳头
    const mockReqMissing = {
      headers: { 'x-agent-task-id': 'task-ts-1' },
      on: vi.fn(),
    } as unknown as Request;

    await expect(controller.chat({ prompt: 'hi' }, mockRes, mockReqMissing)).rejects.toMatchObject({
      code: 10015, // ErrorCode.AI_REQUEST_TIMEOUT
    });

    // 2. 超出 30s 过去时间戳 (35s 过去)
    const mockReqExpired = {
      headers: {
        'x-agent-task-id': 'task-ts-2',
        'x-agent-task-timestamp': String(Date.now() - 35_000),
      },
      on: vi.fn(),
    } as unknown as Request;

    await expect(controller.chat({ prompt: 'hi' }, mockRes, mockReqExpired)).rejects.toMatchObject({
      code: 10015,
    });

    // 3. 超出 5s 未来时钟抖动 (10s 未来)
    const mockReqFuture = {
      headers: {
        'x-agent-task-id': 'task-ts-3',
        'x-agent-task-timestamp': String(Date.now() + 10_000),
      },
      on: vi.fn(),
    } as unknown as Request;

    await expect(controller.chat({ prompt: 'hi' }, mockRes, mockReqFuture)).rejects.toMatchObject({
      code: 10015,
    });
  });

  it('GET /capabilities 端点拉取系统当前可用模型列表', async () => {
    const capabilityRegistry = new (await import('../../src/services/model-capability-registry.service')).ModelCapabilityRegistryService();
    const ControllerClass = createAiAgentGatewayController('tc-cap-list');
    const controller = new ControllerClass(new DefaultAiAgentModelFactory(), undefined, undefined, undefined, undefined, capabilityRegistry);

    const mockRes = {
      json: vi.fn(),
    } as unknown as Response;

    await controller.capabilities(mockRes);
    expect(mockRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 0,
        data: expect.arrayContaining([
          expect.objectContaining({ modelId: 'deepseek-chat' }),
        ]),
      }),
    );
  });

  it('accumulateUsage 累加多步 token 与缓存消耗', () => {
    expect(accumulateUsage(undefined, undefined)).toBeUndefined();

    const u1 = accumulateUsage(undefined, { promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(u1).toMatchObject({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });

    const u2 = accumulateUsage(
      u1,
      { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      { promptCacheHitTokens: 8, promptCacheMissTokens: 12 },
    );
    expect(u2).toMatchObject({
      promptTokens: 30,
      completionTokens: 15,
      totalTokens: 45,
      promptCacheHitTokens: 8,
      promptCacheMissTokens: 12,
    });

    const cacheOnly = accumulateUsage(undefined, undefined, { promptCacheHitTokens: 5, promptCacheMissTokens: 2 });
    expect(cacheOnly.promptTokens).toBeUndefined();
    expect(cacheOnly.completionTokens).toBeUndefined();
    expect(cacheOnly.totalTokens).toBeUndefined();
    expect(cacheOnly.promptCacheHitTokens).toBe(5);
    expect(cacheOnly.promptCacheMissTokens).toBe(2);

    // 未知 Token 用量 (NaN / undefined) 保持语义，严禁误转为 0
    const unknownUsage = accumulateUsage(undefined, { promptTokens: NaN, completionTokens: 10, totalTokens: NaN });
    expect(unknownUsage.promptTokens).toBeUndefined();
    expect(unknownUsage.completionTokens).toBe(10);
    expect(unknownUsage.totalTokens).toBe(10);

    // 单边 totalTokens 与单边缓存指标测试
    const singleSide = accumulateUsage({ totalTokens: 100, promptCacheHitTokens: 20 }, { completionTokens: 10 });
    expect(singleSide.totalTokens).toBe(100);
    expect(singleSide.promptCacheHitTokens).toBe(20);
    expect(isUsageValidAndAvailable(singleSide)).toBe(false);

    // 单边具备 totalTokens 时的可信推导
    const stepWithDeduced = accumulateUsage(undefined, { promptTokens: 30, totalTokens: 100 });
    expect(stepWithDeduced.promptTokens).toBe(30);
    expect(stepWithDeduced.completionTokens).toBe(70);
    expect(stepWithDeduced.totalTokens).toBe(100);
    expect(stepWithDeduced.hasUnknownStep).toBe(false);
    expect(isUsageValidAndAvailable(stepWithDeduced)).toBe(true);

    const stepWithDeducedPrompt = accumulateUsage(undefined, { completionTokens: 40, totalTokens: 100 });
    expect(stepWithDeducedPrompt.promptTokens).toBe(60);
    expect(stepWithDeducedPrompt.completionTokens).toBe(40);
    expect(stepWithDeducedPrompt.totalTokens).toBe(100);
    expect(stepWithDeducedPrompt.hasUnknownStep).toBe(false);
    expect(isUsageValidAndAvailable(stepWithDeducedPrompt)).toBe(true);

    // 验证“已知→未知”状态流转：第1步完整有效，第2步缺失/NaN，任务累计标记为不可完整计量
    const step1Known = accumulateUsage(undefined, { promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(isUsageValidAndAvailable(step1Known)).toBe(true);
    const step2Unknown = accumulateUsage(step1Known, { promptTokens: NaN, completionTokens: NaN, totalTokens: NaN });
    expect(step2Unknown.hasUnknownStep).toBe(true);
    expect(step2Unknown.totalTokens).toBe(15);
    expect(isUsageValidAndAvailable(step2Unknown)).toBe(false);

    // 验证“未知→已知”状态流转：前序存在未知步骤，后续哪怕有完整步骤，单向粘滞标记不可完整计量
    const step3Known = accumulateUsage(step2Unknown, { promptTokens: 20, completionTokens: 10, totalTokens: 30 });
    expect(step3Known.hasUnknownStep).toBe(true);
    expect(step3Known.totalTokens).toBe(45);
    expect(isUsageValidAndAvailable(step3Known)).toBe(false);

    const emptyAccum = accumulateUsage(undefined, undefined);
    expect(emptyAccum).toBeUndefined();
  });

  it('buildStructuredOutputOptions 支持布尔值与 schema 对象', () => {
    expect(buildStructuredOutputOptions({})).toEqual({});
    expect(buildStructuredOutputOptions(undefined)).toEqual({});

    const boolOpt = buildStructuredOutputOptions({ structuredOutput: true });
    expect(boolOpt.experimental_output).toBeDefined();

    const schemaOpt = buildStructuredOutputOptions({
      response_format: { type: 'json_schema', schema: { type: 'object', properties: { count: { type: 'number' } } } },
    });
    expect(schemaOpt.experimental_output).toBeDefined();

    const soSchemaOpt = buildStructuredOutputOptions({
      structuredOutput: {
        schema: { type: 'object', properties: { username: { type: 'string' } }, required: ['username'] },
      },
    });
    expect(soSchemaOpt.experimental_output).toBeDefined();
  });

  it('首轮建模失败 (createModel抛错) 任务原子标记为 FAILED 并不被 finish 误标为 COMPLETED', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const failingFactory = {
      createModel: vi.fn().mockImplementation(() => {
        throw new Error('Missing API Key or unauthorized');
      }),
    };

    const ControllerClass = createAiAgentGatewayController('tc-pre-stream-err');
    const controller = new ControllerClass(failingFactory, undefined, taskRegistry, chunkBuffer);

    let finishCallback: () => void = () => {};
    const mockRes = {
      statusCode: 401,
      statusMessage: 'Unauthorized',
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn((event: string, cb: any) => {
        if (event === 'finish') finishCallback = cb;
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-fail-pre',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await expect(controller.chat({ prompt: 'test' }, mockRes, mockReq)).rejects.toThrow('Missing API Key');

    const task = taskRegistry.getTask('task-fail-pre');
    const finalStatus = task?.record?.status || task?.tombstone?.status;
    const finalSnapshotStatus = task?.record?.data?.snapshot?.status || task?.tombstone?.snapshot?.status;
    expect(finalStatus).toBe(TaskStatus.FAILED);
    expect(finalSnapshotStatus).toBe(TaskStatus.FAILED);

    // 模拟随后 Express 触发 res.finish 事件，确认不会篡改 FAILED 状态为 COMPLETED
    finishCallback();
    const taskAfterFinish = taskRegistry.getTask('task-fail-pre');
    const statusAfterFinish = taskAfterFinish?.record?.status || taskAfterFinish?.tombstone?.status;
    expect(statusAfterFinish).toBe(TaskStatus.FAILED);
  });

  it('res.statusCode >= 400 时 finish 事件将 RUNNING 任务标记为 FAILED', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const ControllerClass = createAiAgentGatewayController('tc-status-err');
    const controller = new ControllerClass(new DefaultAiAgentModelFactory(), undefined, taskRegistry, chunkBuffer);

    let finishCallback: () => void = () => {};
    const mockRes = {
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn((event: string, cb: any) => {
        if (event === 'finish') finishCallback = cb;
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-status-500',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    // 先启动 handleChat，它会注册为 RUNNING 任务并监听 finish
    (controller as any).handleChat({ prompt: 'hi', taskId: 'task-status-500' }, mockRes, mockReq).catch(() => {});
    finishCallback();

    const task = taskRegistry.getTask('task-status-500');
    const finalStatus = task?.record?.status || task?.tombstone?.status;
    const finalSnapshotStatus = task?.record?.data?.snapshot?.status || task?.tombstone?.snapshot?.status;
    expect(finalStatus).toBe(TaskStatus.FAILED);
    expect(finalSnapshotStatus).toBe(TaskStatus.FAILED);
  });

  it('res 触发 close 事件时任务保持 RUNNING（等待断点续流，不被提前标记为 FAILED）', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const ControllerClass = createAiAgentGatewayController('tc-close-persist');
    const controller = new ControllerClass(new DefaultAiAgentModelFactory(), undefined, taskRegistry, chunkBuffer);

    let closeCallback: () => void = () => {};
    const mockRes = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn((event: string, cb: any) => {
        if (event === 'close') closeCallback = cb;
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-close-bg',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    (controller as any).handleChat({ prompt: 'hi', taskId: 'task-close-bg' }, mockRes, mockReq).catch(() => {});
    await closeCallback();

    const task = taskRegistry.getTask('task-close-bg');
    expect(task?.record?.status).toBe(TaskStatus.RUNNING);
    expect(task?.record?.data?.lifecycleFinalized).toBeFalsy();
  });

  it('res 触发 error 事件时由真实监听器承接防止未捕获异常崩溃，且任务保持 RUNNING 后台执行', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const ControllerClass = createAiAgentGatewayController('tc-res-err-real');
    const controller = new ControllerClass(new DefaultAiAgentModelFactory(), undefined, taskRegistry, chunkBuffer);

    const resEmitter = new EventEmitter();
    const mockRes = Object.assign(resEmitter, {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    }) as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-res-err-real',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    (controller as any).handleChat({ prompt: 'hi', taskId: 'task-res-err-real' }, mockRes, mockReq).catch(() => {});

    // 使用真实 EventEmitter.emit 触发 error，断言不发生 unhandled error 崩溃
    expect(() => {
      mockRes.emit('error', new Error('ECONNRESET: socket hang up'));
    }).not.toThrow();

    const task = taskRegistry.getTask('task-res-err-real');
    expect(task?.record?.status).toBe(TaskStatus.RUNNING);
    expect(task?.record?.data?.transportDisconnected).toBe(true);
  });

  it('interactive: true 且模型纯文本正常结束时，统一持久化收口并进入 COMPLETED 终态', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const mockStorageProvider = {
      saveSnapshot: vi.fn().mockResolvedValue({ success: true }),
      getSnapshot: vi.fn().mockResolvedValue(null),
      upsertMessages: vi.fn().mockResolvedValue({ success: true, count: 1 }),
      getMessages: vi.fn().mockResolvedValue([]),
    };

    const mockModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-delta', textDelta: 'Interactive text finished' });
            controller.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 5 } });
            controller.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(mockModel),
    };

    const ControllerClass = createAiAgentGatewayController('tc-interactive-complete');
    const controller = new ControllerClass(
      mockFactory as any,
      undefined,
      taskRegistry,
      chunkBuffer
    );
    (controller as any).storageProvider = mockStorageProvider;

    const resEmitter = new EventEmitter();
    const writtenFrames: string[] = [];
    const mockRes = Object.assign(resEmitter, {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((chunk: string) => {
        writtenFrames.push(chunk);
        return true;
      }),
      end: vi.fn(),
    }) as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-inter-done-01',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await (controller as any).handleChat(
      { prompt: 'interactive prompt', taskId: 'task-inter-done-01', threadId: 'thread-inter-01', interactive: true },
      mockRes,
      mockReq
    );
    await new Promise((r) => setTimeout(r, 60));

    // 验证任务权威收敛为 COMPLETED，而不是悬挂在 RUNNING
    const task = taskRegistry.getTask('task-inter-done-01');
    const finalStatus = task?.record?.status || task?.tombstone?.status;
    expect(finalStatus).toBe(TaskStatus.COMPLETED);

    // 验证消息已持久化
    expect(mockStorageProvider.upsertMessages).toHaveBeenCalled();

    // 验证接收到权威 d: 结束帧
    const joined = writtenFrames.join('\n');
    expect(joined).toContain('data: d:');
  });

  it('模型流中途输出文本后下发 3: 错误帧时，活动记录不提前销毁，由 finally 统一持久化已输出内容并收口为 FAILED 墓碑', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const timeline: string[] = [];
    const mockStorageProvider = {
      saveSnapshot: vi.fn().mockResolvedValue({ success: true }),
      getSnapshot: vi.fn().mockResolvedValue(null),
      upsertMessages: vi.fn().mockImplementation(async (_ctx, _tid, msgs) => {
        if (msgs?.some((m: any) => m.role === 'assistant')) {
          timeline.push('persist_assistant_messages');
        }
        return { success: true, count: 1 };
      }),
      getMessages: vi.fn().mockResolvedValue([]),
    };

    const mockModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-delta', textDelta: 'Partial output before failure' });
            controller.enqueue({
              type: 'error',
              error: new Error('Rate limit exceeded during generation'),
            });
            controller.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(mockModel),
    };

    const ControllerClass = createAiAgentGatewayController('tc-partial-fail');
    const controller = new ControllerClass(
      mockFactory as any,
      undefined,
      taskRegistry,
      chunkBuffer
    );
    (controller as any).storageProvider = mockStorageProvider;

    const resEmitter = new EventEmitter();
    const writtenFrames: string[] = [];
    const mockRes = Object.assign(resEmitter, {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((chunk: string) => {
        writtenFrames.push(chunk);
        if (chunk.includes('data: 3:')) {
          timeline.push('emit_error_frame');
        }
        return true;
      }),
      end: vi.fn(),
    }) as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-partial-fail-01',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await (controller as any).handleChat(
      { prompt: 'test partial fail', taskId: 'task-partial-fail-01', threadId: 'thread-fail-01' },
      mockRes,
      mockReq
    );
    await new Promise((r) => setTimeout(r, 60));

    // 1. 验证终态正确落入 FAILED
    const task = taskRegistry.getTask('task-partial-fail-01');
    const finalStatus = task?.record?.status || task?.tombstone?.status;
    expect(finalStatus).toBe(TaskStatus.FAILED);

    // 2. 验证 partial text 即使遭遇流中报错也通过 upsertMessages 成功持久化
    expect(mockStorageProvider.upsertMessages).toHaveBeenCalled();
    const allPersisted = mockStorageProvider.upsertMessages.mock.calls.flatMap((call: any) => call[2] || []);
    const asstMsg = allPersisted.find((m: any) => m.role === 'assistant');
    expect(asstMsg).toBeDefined();
    expect(asstMsg.content).toContain('Partial output before failure');
    expect(asstMsg.isError).toBe(true);

    // 3. 验证落库完成前不发布失败终态，且同一错误仅发布一次权威错误帧 (避免重复回调与历史丢失)
    expect(timeline).toEqual(['persist_assistant_messages', 'emit_error_frame']);
    const errorFrames = writtenFrames.filter((f) => f.includes('data: 3:'));
    expect(errorFrames.length).toBe(1);

    const joinedFrames = writtenFrames.join('\n');
    expect(joinedFrames).toContain('data: 3:');
    expect(joinedFrames).toContain('data: d:');
  });

  it('首轮与多轮续步用量按 step 幂等结算，且最终快照用量准确累计', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    const mockModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-delta', textDelta: 'Step 1 response' });
            controller.enqueue({
              type: 'finish',
              finishReason: 'stop',
              usage: { promptTokens: 15, completionTokens: 10 },
            });
            controller.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const factory = {
      createModel: vi.fn().mockReturnValue(mockModel),
    };

    const ControllerClass = createAiAgentGatewayController('tc-step-usage');
    const controller = new ControllerClass(factory, undefined, taskRegistry, chunkBuffer);

    let finishCallback: any;
    const writtenChunks: string[] = [];
    const mockRes = {
      statusCode: 200,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((chunk) => {
        writtenChunks.push(String(chunk));
        return true;
      }),
      end: vi.fn(() => {
        if (finishCallback) finishCallback();
      }),
      on: vi.fn((event: string, cb: any) => {
        if (event === 'finish') finishCallback = cb;
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': 'task-usage-step-1',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await (controller as any).handleChat({ prompt: 'Hello', taskId: 'task-usage-step-1' }, mockRes, mockReq);
    await new Promise((r) => setTimeout(r, 100));
    mockRes.end();

    const snapshot = await (controller as any).handleSnapshot('task-usage-step-1');
    expect(snapshot.data.isUsageAvailable).toBe(true);
    expect(snapshot.data.usage).toMatchObject({
      promptTokens: 15,
      completionTokens: 10,
      totalTokens: 25,
    });
  });

  it('多步 ReAct 推演构造独立 assistant 消息并保证 convertToCoreMessages 历史因果顺序严格正确 (P1)', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const aggregation = new TaskAggregationService();

    let capturedMessages: any[] = [];
    const mockFactory = {
      createModel: vi.fn().mockResolvedValue(
        new MockLanguageModelV1({
          doStream: async (callOpts: any) => {
            capturedMessages = callOpts?.prompt ? [] : [];
            return {
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({ type: 'reasoning', textDelta: 'Reasoning B' });
                  c.enqueue({ type: 'text-delta', textDelta: 'Final Answer' });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'stop',
                    usage: { promptTokens: 20, completionTokens: 10 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          },
        })
      ),
    };

    const ControllerClass = createAiAgentGatewayController('tc-react-steps');
    const controller = new ControllerClass(mockFactory as any, undefined, taskRegistry, chunkBuffer, aggregation);

    const taskId = '01933076-7e3e-4539-81bc-step-order-test';
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);

    // 第一步：包含用户问题、第一步推理 A、以及工具调用 call_1
    taskRecord.data = {
      stepCount: 1,
      messages: [
        { role: 'user', content: 'What is the balance?' },
        {
          id: `${taskId}-asst-step-1`,
          role: 'assistant',
          content: '',
          reasoning: 'Reasoning A',
          parts: [
            {
              type: 'reasoning',
              reasoning: 'Reasoning A',
              details: [{ type: 'text', text: 'Reasoning A' }],
            },
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'call',
                toolCallId: 'call_1',
                toolName: 'queryBalance',
                args: { account: '123' },
              },
            },
          ],
          toolInvocations: [
            {
              state: 'call',
              toolCallId: 'call_1',
              toolName: 'queryBalance',
              args: { account: '123' },
            },
          ],
        },
      ],
      pendingTools: [{ toolCallId: 'call_1' }],
    };
    aggregation.initTask(taskId, false);
    aggregation.completeServerToolsAndJoin(taskId, []);

    const clientToolsRes = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as Response;

    // 提交客户端工具结果，触发 continueModelStep 推进至第二步
    await controller.clientTools(
      { taskId, results: [{ toolCallId: 'call_1', result: { balance: 1000 } }] },
      clientToolsRes,
      { headers: { 'x-agent-task-id': taskId, 'x-agent-timestamp': String(Date.now()) }, on: vi.fn() } as any
    );

    await new Promise((r) => setTimeout(r, 100));

    const task = taskRegistry.getTask(taskId);
    const msgs = task.record?.data?.messages || task.tombstone?.snapshot?.messages;
    expect(msgs).toBeDefined();

    // 核心断言 1：多步推演必须为不同步数构造独立的 assistant 消息
    const assistantMsgs = msgs.filter((m: any) => m.role === 'assistant');
    expect(assistantMsgs.length).toBe(2);

    const step1Msg = assistantMsgs[0];
    const step2Msg = assistantMsgs[1];

    expect(step1Msg.id).toBe(`${taskId}-asst-step-1`);
    expect(step1Msg.reasoning).toBe('Reasoning A');
    expect(step1Msg.toolInvocations[0].state).toBe('result');
    expect(step1Msg.toolInvocations[0].result).toEqual({ balance: 1000 });

    expect(step2Msg.id).toBe(`${taskId}-asst-step-2`);
    expect(step2Msg.reasoning).toBe('Reasoning B');
    expect(step2Msg.content).toBe('Final Answer');

    // 核心断言 2：经 AI SDK convertToCoreMessages 转换后，历史因果顺序必须严格正确：
    // [CoreUserMessage, CoreAssistantMessage(Reasoning A, call_1), CoreToolMessage(result), CoreAssistantMessage(Reasoning B, Final Answer)]
    const coreMsgs = convertToCoreMessages(msgs);
    expect(coreMsgs.length).toBe(4);

    expect(coreMsgs[0].role).toBe('user');
    expect(coreMsgs[1].role).toBe('assistant');
    expect(coreMsgs[2].role).toBe('tool');
    expect(coreMsgs[3].role).toBe('assistant');

    // 工具结果必须先于第二步的推理 B
    const toolMsg = coreMsgs[2] as any;
    expect(toolMsg.content[0].type).toBe('tool-result');
    expect(toolMsg.content[0].toolCallId).toBe('call_1');

    const asst2Msg = coreMsgs[3] as any;
    const reasoningInAsst2 = asst2Msg.content.find((c: any) => c.type === 'reasoning');
    expect(reasoningInAsst2).toBeDefined();
    expect(reasoningInAsst2.text).toBe('Reasoning B');
  });

  it('covers helper edge branches (appendReasoning, buildToolExecutionContext, empty sig/rText)', () => {
    // 1. appendRedactedReasoning early return and non-reasoning last part
    const msg1: any = { parts: [{ type: 'text', text: 'hello' }] };
    appendRedactedReasoning(msg1, '');
    expect(msg1.parts.length).toBe(1);
    appendRedactedReasoning(msg1, 'secret');
    expect(msg1.parts.length).toBe(2);
    expect(msg1.parts[1].type).toBe('reasoning');

    // 2. appendReasoningSignature early return and fallback search
    const msg2: any = { parts: [{ type: 'reasoning', details: [{ type: 'text', text: 't1', signature: 's1' }] }] };
    appendReasoningSignature(msg2, '');
    expect(msg2.reasoningSignature).toBeUndefined();
    appendReasoningSignature(msg2, 'fallback-sig');
    expect(msg2.parts[0].details[0].signature).toBe('fallback-sig');

    // appendReasoningSignature with empty parts or non-array
    appendReasoningSignature({}, 'sig');
    appendReasoningSignature({ parts: [{ type: 'text' }] }, 'sig');

    // 3. buildToolExecutionContext branches
    const ctx1 = buildToolExecutionContext(undefined, {});
    expect(ctx1.tenantId).toBeUndefined();
    expect(ctx1.userId).toBeUndefined();
    expect(ctx1.permissions).toEqual([]);

    const ctx2 = buildToolExecutionContext(
      { permissions: ['p1'], user: { tenantId: 'tnt-from-user', userId: 'u123', userName: 'Alice' } },
      { viewport: { menuCode: 'menu-1' } },
      'en-US'
    );
    expect(ctx2.tenantId).toBe('tnt-from-user');
    expect(ctx2.userId).toBe('u123');
    expect(ctx2.userName).toBe('Alice');
    expect(ctx2.permissions).toEqual(['p1']);
    expect(ctx2.menuCode).toBe('menu-1');
    expect(ctx2.locale).toBe('en-US');

    const ctx3 = buildToolExecutionContext(
      { tenantId: 'tnt-direct', user: { sub: 'sub-user', displayName: 'Bob', permissions: ['p2'] } },
      {}
    );
    expect(ctx3.tenantId).toBe('tnt-direct');
    expect(ctx3.userId).toBe('sub-user');
    expect(ctx3.userName).toBe('Bob');
    expect(ctx3.permissions).toEqual(['p2']);
  });

  it('covers resolveStructuredOutputSpec, normalizeToolResultsList, normalizeEndpoint branches', () => {
    // 1. resolveStructuredOutputSpec branches
    expect(resolveStructuredOutputSpec(undefined)).toEqual({
      isStructured: false,
      isJsonSchema: false,
      schema: undefined,
    });
    expect(resolveStructuredOutputSpec({ response_format: { schema: { type: 'object' } } })).toEqual({
      isStructured: true,
      isJsonSchema: true,
      schema: { type: 'object' },
    });
    expect(resolveStructuredOutputSpec({ response_format: { type: 'json_schema' } })).toEqual({
      isStructured: true,
      isJsonSchema: true,
      schema: undefined,
    });
    expect(resolveStructuredOutputSpec({ structuredOutput: { type: 'object' } })).toEqual({
      isStructured: true,
      isJsonSchema: true,
      schema: { type: 'object' },
    });
    expect(resolveStructuredOutputSpec({ structuredOutput: { properties: { a: { type: 'string' } } } })).toEqual({
      isStructured: true,
      isJsonSchema: true,
      schema: { properties: { a: { type: 'string' } } },
    });

    // 2. normalizeToolResultsList branches
    expect(normalizeToolResultsList(null)).toEqual([]);
    expect(normalizeToolResultsList(123)).toEqual([]);
    expect(normalizeToolResultsList('string')).toEqual([]);
    expect(normalizeToolResultsList([{ toolCallId: 'c1', result: 1 }])).toEqual([{ toolCallId: 'c1', result: 1 }]);
    expect(normalizeToolResultsList({ client: [{ toolCallId: 'c2', result: 2 }], server: [{ toolCallId: 's1', result: 3 }] })).toEqual([
      { toolCallId: 's1', result: 3 },
      { toolCallId: 'c2', result: 2 },
    ]);
    expect(normalizeToolResultsList({ c3: { ok: true } })).toEqual([{ toolCallId: 'c3', result: { ok: true } }]);

    // 3. normalizeEndpoint branches
    expect(normalizeEndpoint(undefined)).toBe('ai-agent/chat');
    expect(normalizeEndpoint('/custom/api/')).toBe('custom/api');
  });

  it('sanitizeDanglingToolInvocations settles incomplete tool calls so convertToCoreMessages succeeds', () => {
    const raw = [
      { role: 'user', content: '核验 60000 元采购单' },
      {
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_policy_rejected',
            toolName: 'workflow_approval_precheck',
            args: { title: '年度服务器采购', amount: 60000 },
          },
        ],
        parts: [
          {
            type: 'tool-invocation',
            toolInvocation: {
              state: 'call',
              toolCallId: 'call_policy_rejected',
              toolName: 'workflow_approval_precheck',
              args: { title: '年度服务器采购', amount: 60000 },
            },
          },
        ],
      },
      { role: 'user', content: '继续下一个问题' },
    ];

    const sanitized = sanitizeDanglingToolInvocations(raw)!;
    expect(sanitized[1].toolInvocations[0].state).toBe('result');
    expect(sanitized[1].toolInvocations[0].result).toEqual(
      expect.objectContaining({ aborted: true }),
    );
    expect(sanitized[1].parts[0].toolInvocation.state).toBe('result');
    expect(() => convertToCoreMessages(sanitized as any)).not.toThrow();
  });

  it('finalizeTaskLifecycle swallows persistTaskTransition errors without crashing', async () => {
    const ControllerClass = createAiAgentGatewayController('finalize-persist-err');
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService();
    const runAbortManager = new RunAbortManager();
    const failingTaskStorage = {
      transitionState: vi.fn().mockRejectedValue(new Error('安全上下文缺失：未通过身份认证的请求禁止建立租户数据库上下文')),
    };

    const controller = new ControllerClass(
      new DefaultAiAgentModelFactory(),
      undefined,
      taskRegistry,
      chunkBuffer,
      undefined,
      runAbortManager,
    );
    (controller as any).taskStorage = failingTaskStorage;
    (controller as any).taskStateService = { transitionState: failingTaskStorage.transitionState };

    const taskId = 'aitask_finalize_err';
    const record = taskRegistry.createTask(taskId);
    record.status = TaskStatus.RUNNING;
    record.data = {
      startedAt: Date.now(),
      messages: [],
      initialContext: { tenantId: 't1', memberId: 'm1' },
    };

    await expect(
      (controller as any).finalizeTaskLifecycle(taskId, record, {
        status: TaskStatus.FAILED,
        exitReason: 'error',
        error: { code: ErrorCode.INTERNAL_ERROR, message: 'boom' },
      }),
    ).resolves.toBeUndefined();

    expect(failingTaskStorage.transitionState).toHaveBeenCalledTimes(1);
    expect(taskRegistry.getTask(taskId).tombstone?.status).toBe(TaskStatus.FAILED);
  });

  it('applyToolSearchIfEnabled extracts preserveToolNames from recent turns and filters tools', async () => {
    const ControllerClass = createAiAgentGatewayController('tool-search-preserve');
    const selectToolsForQuery = vi.fn().mockResolvedValue({
      result: { activated: true, selectedToolNames: ['t_kept'] },
      tools: { t_kept: { description: 'kept' } },
    });
    const controller = new ControllerClass(
      new DefaultAiAgentModelFactory(),
      undefined,
      new TaskRegistryService(),
      new RingChunkBufferService(),
    );
    (controller as any).toolSearchService = { selectToolsForQuery };

    const allTools = {
      t_kept: { description: 'kept' },
      t_other: { description: 'other' },
    };
    const messages = [
      { role: 'user', content: '第一轮问题' },
      {
        role: 'assistant',
        content: '',
        toolInvocations: [{ state: 'result', toolCallId: 'c1', toolName: 't_kept', args: {}, result: {} }],
      },
      { role: 'user', content: '第二轮追问' },
    ];

    const filtered = await (controller as any).applyToolSearchIfEnabled(allTools, messages, {});
    expect(selectToolsForQuery).toHaveBeenCalledWith(
      '第一轮问题\n第二轮追问',
      allTools,
      expect.objectContaining({
        preserveToolNames: ['t_kept'],
      }),
    );
    expect(Object.keys(filtered)).toEqual(['t_kept']);
  });
});
