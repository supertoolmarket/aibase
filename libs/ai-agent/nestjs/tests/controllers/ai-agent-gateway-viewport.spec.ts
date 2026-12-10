import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createAiAgentGatewayController,
  DefaultAiAgentModelFactory,
  AiAgentGatewayController,
} from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import { AiExceptionFilter } from '../../src/filters/ai-exception.filter';
import {
  ErrorCode,
  BusinessException,
  TaskStatus,
  formatAiErrorPayloadString,
} from '@supertoolmarket/ai-agent-core';
import type { Response, Request } from 'express';

function createMockSseResponse() {
  const writtenChunks: string[] = [];
  const eventListeners: Record<string, Function[]> = {};

  const res = {
    writtenChunks,
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader: vi.fn(),
    writeHead: vi.fn(),
    write: vi.fn().mockImplementation((chunk: any) => {
      writtenChunks.push(chunk ? chunk.toString() : '');
      return true;
    }),
    end: vi.fn().mockImplementation(() => {
      (res as any).writableEnded = true;
      eventListeners['finish']?.forEach((cb) => cb());
    }),
    on: vi.fn().mockImplementation((event: string, cb: Function) => {
      if (!eventListeners[event]) eventListeners[event] = [];
      eventListeners[event].push(cb);
    }),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  } as unknown as Response & { writtenChunks: string[] };

  return res;
}

function createMockExpressRequest(overrides: Partial<Request> = {}): Request {
  return {
    headers: {
      'x-agent-task-id': 'task-default-001',
      'x-agent-task-timestamp': String(Date.now()),
      'x-agent-timestamp': String(Date.now()),
      ...overrides.headers,
    },
    on: vi.fn(),
    ...overrides,
  } as unknown as Request;
}

describe('AiAgentGatewayController Viewport & i18n Suite (UT-NESTJS-01 ~ UT-NESTJS-04)', () => {
  let factory: DefaultAiAgentModelFactory;
  let taskRegistry: TaskRegistryService;
  let chunkBuffer: RingChunkBufferService;
  let aggregation: TaskAggregationService;
  let capabilityRegistry: ModelCapabilityRegistryService;
  let ControllerClass: any;
  let controller: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    factory = new DefaultAiAgentModelFactory();
    taskRegistry = new TaskRegistryService();
    chunkBuffer = new RingChunkBufferService();
    aggregation = new TaskAggregationService();
    capabilityRegistry = new ModelCapabilityRegistryService();

    ControllerClass = createAiAgentGatewayController('viewport-test-chat');
    controller = new ControllerClass(
      factory,
      undefined,
      taskRegistry,
      chunkBuffer,
      aggregation,
      capabilityRegistry
    );
  });

  it('UT-NESTJS-01: handleChat parses viewport/locale and persists systemPrompt & locale in taskRecord', async () => {
    const taskId = 'task-viewport-persist-01';
    const now = String(Date.now());
    const mockRes = createMockSseResponse();
    const mockReq = createMockExpressRequest({
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-task-timestamp': now,
        'x-agent-timestamp': now,
        'accept-language': 'en-US,en;q=0.9',
      },
    });

    const body = {
      taskId,
      prompt: '审批流程如何办理？',
      interactive: true,
      viewport: {
        pathname: '/approval/leave',
        title: '请假申请',
        search: '?taskId=9001',
        metadata: { formId: 'leave_2026', urgent: true },
        timestamp: Date.now(),
      },
    };

    await controller.chat(body, mockRes, mockReq);
    await new Promise((r) => setTimeout(r, 60));

    // 1. 验证 taskRecord 存在并成功持久化 systemPrompt 与 locale
    const taskInfo = taskRegistry.getTask(taskId);
    expect(taskInfo).toBeDefined();
    const taskData = taskInfo?.record?.data || taskInfo?.tombstone?.data;
    expect(taskData?.locale).toBe('en-US');

    const persistedPrompt: string = taskData?.systemPrompt;
    expect(persistedPrompt).toBeDefined();
    expect(persistedPrompt).toContain('<user_current_viewport>');
    expect(persistedPrompt).toContain('/approval/leave');
    expect(persistedPrompt).toContain('请假申请');
    expect(persistedPrompt).toContain('<language_instruction>');
    expect(persistedPrompt).toContain('English (en-US)');
  });

  it('UT-NESTJS-02: token budget comparison rejects when viewport pushes context over limit (0 model calls)', async () => {
    // 注册模型：最大上下文 600 tokens，单次最大输出 100 tokens
    capabilityRegistry.registerModel({
      modelId: 'comparison-test-model',
      providerId: 'mock-provider',
      provider: 'openai',
      displayName: 'Comparison Test Model',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: false,
      isReasoningModel: false,
      maxContextTokens: 600,
      maxOutputTokens: 100,
    });

    const modelFactorySpy = vi.spyOn(factory, 'createModel');

    // 对照组 A：基础输入约 350 tokens (1400 字符)，无超限视口，在 600 预算内，正常放行
    const taskIdA = 'task-budget-compare-01';
    const nowA = String(Date.now());
    const mockReqA = createMockExpressRequest({
      headers: {
        'x-agent-task-id': taskIdA,
        'x-agent-task-timestamp': nowA,
        'x-agent-timestamp': nowA,
      },
    });
    const bodyA = {
      taskId: taskIdA,
      modelId: 'comparison-test-model',
      prompt: 'A'.repeat(1400),
    };
    await controller.chat(bodyA, createMockSseResponse(), mockReqA);
    expect(modelFactorySpy).toHaveBeenCalledTimes(1);

    modelFactorySpy.mockClear();

    // 对照组 B：携带视口提示词（约 200 tokens），总 Token 达到 550 tokens（550 + 100 > 600），触发超窗
    const taskIdB = 'task-budget-compare-02';
    const nowB = String(Date.now());
    const mockReqB = createMockExpressRequest({
      headers: {
        'x-agent-task-id': taskIdB,
        'x-agent-task-timestamp': nowB,
        'x-agent-timestamp': nowB,
      },
    });
    const bodyB = {
      taskId: taskIdB,
      modelId: 'comparison-test-model',
      prompt: 'A'.repeat(1400),
      viewport: {
        pathname: '/approval/todo',
        title: 'B'.repeat(400),
        metadata: { info: 'C'.repeat(400) },
        timestamp: Date.now(),
      },
    };

    let caughtError: any;
    try {
      await controller.chat(bodyB, createMockSseResponse(), mockReqB);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(BusinessException);
    expect(caughtError.code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED);
    // 核心安全断言：拦截后底层模型 0 次调用
    expect(modelFactorySpy).not.toHaveBeenCalled();
  });

  it('UT-NESTJS-03: continueModelStep inherits persisted systemPrompt and localized error frame', async () => {
    const taskId = 'task-step-err-loc-01';
    const now = String(Date.now());

    // 1. 初始化处于 WAITING_INPUT 等待客户端工具的任务，设定语言为 en-US，并包含持久化系统提示词
    taskRegistry.registerOwnership(taskId, 'default', 'anonymous');
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.status = TaskStatus.WAITING_INPUT;
    taskRecord.data = {
      stepCount: 1,
      messages: [{ id: 'msg_1', role: 'user', content: 'approve task' }],
      locale: 'en-US',
      systemPrompt: '<user_current_viewport>\nPath: /approval/todo\n</user_current_viewport>',
      pendingTools: [
        {
          toolCallId: 'call_123',
          toolName: 'approve_task',
          executor: 'client',
        },
      ],
      initialRequestBody: {
        taskId,
        tools: {
          approve_task: {
            description: 'Approve task',
            parameters: { type: 'object', properties: { approved: { type: 'boolean' } } },
          },
        },
      },
    };

    aggregation.initTask(taskId, false);

    // 2. 模拟下游模型 Provider 在工具续步推演时抛出超时异常
    vi.spyOn(factory, 'createModel').mockImplementation(() => {
      const timeoutErr: any = new Error('Upstream provider timed out with status 504');
      timeoutErr.status = 504;
      throw timeoutErr;
    });

    // 3. 调用 POST /client-tools
    const mockReq = createMockExpressRequest({
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-task-timestamp': now,
        'x-agent-timestamp': now,
      },
    });

    const submitResult = await controller.handleClientTools(
      {
        taskId,
        clientResults: [{ toolCallId: 'call_123', result: { approved: true } }],
      },
      mockReq
    );
    expect(submitResult.code).toBe('SUCCESS');

    // 4. 等待后台异步续步任务执行收口
    await new Promise((r) => setTimeout(r, 60));

    // 5. 通过 RingChunkBuffer 读取输出分块
    const { chunks } = chunkBuffer.getChunksAfter(taskId, 0);
    const errorChunk = chunks.find((c) => typeof c.raw === 'string' && c.raw.startsWith('3:'));
    expect(errorChunk).toBeDefined();

    // 6. 反序列化 3: 数据帧内容
    const rawPayload = (errorChunk!.raw as string).slice(2);
    const errorObj = JSON.parse(rawPayload.trim());
    const finalErr = typeof errorObj === 'string' ? JSON.parse(errorObj) : errorObj;

    // 核心断言：错误码为 MODEL_GATEWAY_TIMEOUT (10504)，且文案匹配持久化语言 (en-US 对应英文)
    expect(finalErr.code).toBe(ErrorCode.MODEL_GATEWAY_TIMEOUT);
    expect(finalErr.message).toBe('Model gateway request timed out');

    // 7. 验证任务状态被标记为终态 FAILED (活跃记录或终态墓碑)
    const updatedTask = taskRegistry.getTask(taskId);
    const terminalStatus = updatedTask.record?.status ?? updatedTask.tombstone?.status;
    expect(terminalStatus).toBe(TaskStatus.FAILED);
  });

  it('UT-NESTJS-04: AiExceptionFilter returns localized response matching Accept-Language header', () => {
    const filter = new AiExceptionFilter();
    const exception = new BusinessException(
      ErrorCode.RATE_LIMIT_EXCEEDED,
      '模型当前访问频率超限，请稍候再试'
    );

    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });

    const mockResponse = {
      headersSent: false,
      status: statusMock,
    } as unknown as Response;

    const mockRequestEn = {
      headers: { 'accept-language': 'en-US,en;q=0.9' },
      method: 'POST',
      url: '/api/ai-agent/chat',
    } as unknown as Request;

    const hostMockEn = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => mockRequestEn,
      }),
    } as any;

    filter.catch(exception, hostMockEn);

    expect(statusMock).toHaveBeenCalledWith(429);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.RATE_LIMIT_EXCEEDED,
        message: 'Model rate limit exceeded, please retry later',
      })
    );
  });

  it('UT-NESTJS-05: body.estimatedTokens includes composed system prompt tokens in budget validation', async () => {
    const mockModel = {
      doStream: vi.fn(),
    };
    const mockFactory = {
      getModel: vi.fn().mockReturnValue(mockModel),
    } as unknown as DefaultAiAgentModelFactory;

    const taskRegistry = new TaskRegistryService();
    const ringBuffer = new RingChunkBufferService();
    const capabilityRegistry = new ModelCapabilityRegistryService();

    // 注册一个小窗口模型 (4000 tokens)
    capabilityRegistry.registerModel({
      modelId: 'test-small-model',
      providerId: 'test-provider',
      provider: 'openai',
      displayName: 'Small Model',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 4000,
      maxOutputTokens: 2000,
    });

    const ControllerClass = createAiAgentGatewayController('viewport-test-small');
    const controller = new ControllerClass(
      mockFactory,
      undefined,
      taskRegistry,
      ringBuffer,
      undefined,
      capabilityRegistry,
      { defaultModelId: 'test-small-model' }
    );

    const taskId = 'task-budget-test';
    const now = Date.now().toString();
    const req = createMockExpressRequest({
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-timestamp': now,
      },
    });
    const res = createMockSseResponse();

    // 客户端传入 estimatedTokens = 3900，单独看 < 4000，但加上 viewport system prompt (约 150 tokens) 后将超过 4000
    const body = {
      taskId,
      prompt: 'hello',
      modelId: 'test-small-model',
      estimatedTokens: 3950,
      viewport: {
        pathname: '/approval/todo',
        title: 'Long Title '.repeat(10),
        metadata: { category: 'urgent', data: 'x'.repeat(100) },
        timestamp: Date.now(),
      },
    };

    await expect(controller.handleChat(body, res, req)).rejects.toThrow(BusinessException);
    expect(mockModel.doStream).not.toHaveBeenCalled();
  });
});
