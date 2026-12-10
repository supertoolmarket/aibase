import { describe, it, expect, vi } from 'vitest';
import { Module, Injectable, Inject, OnModuleInit } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request, Response } from 'express';
import { MockLanguageModelV1 } from 'ai/test';
import { jsonSchema } from 'ai';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  defineServerTool,
} from '@supertoolmarket/ai-agent-core';
import { AiAgentModule } from '../../src/ai-agent.module';
import { AiAgentToolsCoreModule } from '../../src/tools/server-tool.module';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import {
  buildToolExecutionContext,
  createAiAgentGatewayController,
  estimateRequestInputTokens,
  type AiAgentGatewayController,
} from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { RobustJsonParser } from '../../src/parsers/robust-json.parser';
import { ToolExecutionGateway } from '../../src/gateways/tool-execution.gateway';

@Injectable()
class MockHostBusinessToolsService implements OnModuleInit {
  constructor(
    @Inject(ServerToolRegistry)
    public readonly registry: ServerToolRegistry,
  ) {}

  onModuleInit() {
    this.registry.registerTool(
      defineServerTool({
        name: 'host_registered_tool',
        label: '宿主业务工具',
        description: '验证宿主子模块与网关核心共享单例注册表',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({ q: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
  }
}

@Module({
  imports: [AiAgentToolsCoreModule],
  providers: [MockHostBusinessToolsService],
  exports: [MockHostBusinessToolsService],
})
class MockHostBusinessModule {}

describe('Gateway Tool Security, Singleton Module & Mixed E2E Loop (UT-M06-GW-01 ~ GW-03)', () => {
  it('UT-M06-GW-01: 正确组装 ToolExecutionContext 并在客户端重名冲突时抛出 AI_TOOL_NAME_CONFLICT', async () => {
    const ctx = buildToolExecutionContext(
      {
        tenantId: 'tenant_acme',
        user: {
          id: 'emp_001',
          name: '李晓',
          permissions: ['op:approval:todo', 'op:approval:my'],
        },
      },
      { viewport: { menuCode: 'approval_todo' } },
      'en-US',
    );

    expect(ctx).toMatchObject({
      tenantId: 'tenant_acme',
      userId: 'emp_001',
      userName: '李晓',
      permissions: ['op:approval:todo', 'op:approval:my'],
      menuCode: 'approval_todo',
      locale: 'en-US',
    });

    // 同名冲突拦截测试
    const registry = new ServerToolRegistry();
    registry.registerTool(
      defineServerTool({
        name: 'todo_query',
        label: '查询待办',
        description: '官方服务端查询工具',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({}),
        outputSchema: z.object({ total: z.number() }),
        execute: async () => ({ total: 0 }),
      }),
    );

    const ControllerClass = createAiAgentGatewayController('tc-gw-conflict');
    const controller = new ControllerClass(
      { createModel: vi.fn() } as any,
      () => ({
        tenantId: 'tenant_acme',
        user: { id: 'emp_001', permissions: ['op:approval:todo'] },
      }),
      new TaskRegistryService(),
      new RingChunkBufferService(),
      new TaskAggregationService(),
      undefined,
      undefined,
      registry,
    );

    const mockRes = { setHeader: vi.fn(), on: vi.fn(), write: vi.fn(), end: vi.fn() } as unknown as Response;
    const mockReq = {
      headers: {
        'x-agent-task-id': '01933076-7e3e-4539-81bc-569055818001',
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await expect(
      controller.chat(
        {
          prompt: 'hi',
          tools: {
            todo_query: { parameters: { type: 'object', properties: {} } },
          },
        },
        mockRes,
        mockReq,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_NAME_CONFLICT });
  });

  it('UT-M06-GW-02: @Global() AiAgentToolsCoreModule 在 AiAgentModule 与宿主模块间严格共享同一个单例 Registry', async () => {
    const aiAgentDynamicMod = AiAgentModule.forRoot({
      endpoint: 'ai-gw-singleton-test',
    });
    const GatewayControllerClass = aiAgentDynamicMod.controllers?.[0] as any;

    const moduleRef = await Test.createTestingModule({
      imports: [aiAgentDynamicMod, MockHostBusinessModule],
    }).compile();

    await moduleRef.init();

    const registryFromCore = moduleRef.get(ServerToolRegistry);
    const hostService = moduleRef.get(MockHostBusinessToolsService);
    const controller = moduleRef.get(GatewayControllerClass, { strict: false }) as AiAgentGatewayController & {
      serverToolRegistry?: ServerToolRegistry;
    };

    // 三方获取的 Registry 必须是严格同引用实例
    expect(registryFromCore).toBe(hostService.registry);
    expect(controller['serverToolRegistry']).toBe(registryFromCore);
    // 宿主模块在 onModuleInit 中注册的工具，在网关中立即可见
    expect(registryFromCore.getTool('host_registered_tool')).toBeDefined();

    await moduleRef.close();
  });

  it('UT-M06-GW-03 (场景 A): 混合工具端到端闭环与多轮交互 —— 结果未齐备绝不提前续步，每轮仅续步一次', async () => {
    const registry = new ServerToolRegistry();
    const serverExecSpy = vi.fn(async (args: { keyword?: string }) => {
      await new Promise((r) => setTimeout(r, 25));
      return { total: 1, items: [{ taskId: 'task_99', title: `报销单:${args.keyword || 'all'}` }] };
    });

    registry.registerTool(
      defineServerTool({
        name: 'todo_query',
        label: '查询待办',
        description: '查询服务端待办任务',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({ keyword: z.string().optional() }),
        outputSchema: z.object({
          total: z.number(),
          items: z.array(z.object({ taskId: z.string(), title: z.string() })),
        }),
        execute: serverExecSpy,
      }),
    );

    let modelCallCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        modelCallCount++;
        if (modelCallCount === 1) {
          // 第 1 轮：同时调用服务端工具 todo_query + 客户端工具 client_filter
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_srv_1',
                    toolName: 'todo_query',
                    args: '{"keyword":"差旅"}',
                  });
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_cli_1',
                    toolName: 'client_filter',
                    args: '{"status":"pending"}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 20, completionTokens: 15 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }

        if (modelCallCount === 2) {
          // 第 2 轮续步：再次发起混合工具调用（多轮嵌套闭环）
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_srv_2',
                    toolName: 'todo_query',
                    args: '{"keyword":"采购"}',
                  });
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_cli_2',
                    toolName: 'client_filter',
                    args: '{"status":"highlight"}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 30, completionTokens: 20 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          });
        }

        // 第 3 轮：模型收到全部结果后收口回复
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: '已完成差旅与采购待办统计分析。' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 40, completionTokens: 15 },
                });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-mixed-e2e');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({
        tenantId: 'tenant_demo',
        user: { id: 'u_01', name: '王五', permissions: ['op:approval:todo'] },
      }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      registry,
    );

    const continueSpy = vi.spyOn(controller as any, 'continueModelStep');

    const taskId = '01933076-7e3e-4539-81bc-569055818002';
    const eventListeners: Record<string, Function[]> = {};
    const sseChunks: string[] = [];
    const mockRes = {
      statusCode: 200,
      writableEnded: false,
      headersSent: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn((c: any) => {
        sseChunks.push(String(c));
        return true;
      }),
      end: vi.fn(() => {
        (mockRes as any).writableEnded = true;
        eventListeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        eventListeners[ev] = eventListeners[ev] || [];
        eventListeners[ev].push(cb);
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    // 1. 发起首轮 /chat（携带客户端工具定义，服务端工具从 Registry 自动合并注入）
    await controller.chat(
      {
        prompt: '帮我查差旅待办并筛选视图',
        tools: {
          client_filter: {
            description: '客户端视图筛选',
            parameters: jsonSchema({ type: 'object', properties: { status: { type: 'string' } } }),
          },
        },
      },
      mockRes,
      mockReq,
    );

    await new Promise((r) => setTimeout(r, 80));

    // 验证首流服务端工具已被执行，产物 a: 帧已写入流和缓冲；但因为客户端工具 tc_cli_1 未提交，任务停留在 WAITING_INPUT 且绝未提前触发续步！
    expect(serverExecSpy).toHaveBeenCalledTimes(1);
    expect(continueSpy).toHaveBeenCalledTimes(0);
    expect(taskRegistry.getTask(taskId).record?.status).toBe(TaskStatus.WAITING_INPUT);
    expect(sseChunks.some((chunk) => chunk.includes('"tc_srv_1"') && chunk.includes('报销单:差旅'))).toBe(true);

    // 2. 客户端提交第 1 轮 /client-tools
    const ctRes1 = { json: vi.fn() } as unknown as Response;
    await controller.clientTools(
      {
        taskId,
        results: [{ toolCallId: 'tc_cli_1', result: { filtered: true } }],
      },
      ctRes1,
      mockReq,
    );
    expect(ctRes1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ joined: true }),
      }),
    );

    await new Promise((r) => setTimeout(r, 80));

    // 第 2 轮已执行，触发过 1 次 continueModelStep；因为第 2 轮又产生了 tc_cli_2，故再次停在 WAITING_INPUT，绝不跳步至第 3 轮！
    expect(continueSpy).toHaveBeenCalledTimes(1);
    expect(serverExecSpy).toHaveBeenCalledTimes(2);
    expect(modelCallCount).toBe(2);
    expect(taskRegistry.getTask(taskId).record?.status).toBe(TaskStatus.WAITING_INPUT);

    // 3. 客户端提交第 2 轮 /client-tools
    const ctRes2 = { json: vi.fn() } as unknown as Response;
    await controller.clientTools(
      {
        taskId,
        results: [{ toolCallId: 'tc_cli_2', result: { highlighted: true } }],
      },
      ctRes2,
      mockReq,
    );
    expect(ctRes2.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ joined: true }),
      }),
    );

    await new Promise((r) => setTimeout(r, 80));

    // 第 3 轮完成最终收口，总共且仅调用 2 次 continueModelStep（每轮工具交互严格只续步 1 次）
    expect(continueSpy).toHaveBeenCalledTimes(2);
    expect(modelCallCount).toBe(3);

    const taskFinal = taskRegistry.getTask(taskId);
    const finalStatus = taskFinal.tombstone?.status || taskFinal.record?.status;
    expect(finalStatus).toBe(TaskStatus.COMPLETED);

    const allBufferedChunks = chunkBuffer.getChunksAfter(taskId, 0).chunks.map((c) => c.raw);
    expect(allBufferedChunks.some((c) => c.includes('a:') && c.includes('tc_srv_1'))).toBe(true);
    expect(allBufferedChunks.some((c) => c.includes('a:') && c.includes('tc_cli_1'))).toBe(true);
    expect(allBufferedChunks.some((c) => c.includes('a:') && c.includes('tc_srv_2'))).toBe(true);
    expect(allBufferedChunks.some((c) => c.includes('a:') && c.includes('tc_cli_2'))).toBe(true);
    expect(allBufferedChunks.some((c) => c.includes('已完成差旅与采购待办统计分析'))).toBe(true);
  });

  it('UT-M06-GW-03 (场景 B): 客户端工具早于服务端慢工具提交 /client-tools —— 严禁提前续步，待双端齐备后单次合流推进', async () => {
    const registry = new ServerToolRegistry();
    registry.registerTool(
      defineServerTool({
        name: 'slow_server_tool',
        label: '慢速服务端查询',
        description: '模拟需要 90ms 的重查询',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({}),
        outputSchema: z.object({ done: z.boolean() }),
        execute: async () => {
          await new Promise((r) => setTimeout(r, 90));
          return { done: true };
        },
      }),
    );

    let modelCallCount = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        modelCallCount++;
        if (modelCallCount === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_cli_fast',
                    toolName: 'fast_client_tool',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_srv_slow',
                    toolName: 'slow_server_tool',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 10, completionTokens: 10 },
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
                c.enqueue({ type: 'text-delta', textDelta: '双向结果已合流收口。' });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 15, completionTokens: 8 },
                });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-early-client');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({
        tenantId: 'tenant_demo',
        user: { id: 'u_02', name: '赵六', permissions: ['op:approval:todo'] },
      }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      registry,
    );

    const continueSpy = vi.spyOn(controller as any, 'continueModelStep');

    const taskId = '01933076-7e3e-4539-81bc-569055818003';
    const eventListeners: Record<string, Function[]> = {};
    const mockRes = {
      statusCode: 200,
      writableEnded: false,
      headersSent: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(() => {
        (mockRes as any).writableEnded = true;
        eventListeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        eventListeners[ev] = eventListeners[ev] || [];
        eventListeners[ev].push(cb);
      }),
    } as unknown as Response;

    const mockReq = {
      headers: {
        'x-agent-task-id': taskId,
        'x-agent-task-timestamp': String(Date.now()),
      },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat(
      {
        prompt: '并发测试',
        tools: {
          fast_client_tool: { parameters: jsonSchema({ type: 'object' }) },
        },
      },
      mockRes,
      mockReq,
    );

    // 仅等待 25ms，此时慢速服务端工具仍在运行中，客户端抢先提交 /client-tools
    await new Promise((r) => setTimeout(r, 25));
    const earlyCtRes = { json: vi.fn() } as unknown as Response;
    await controller.clientTools(
      { taskId, results: [{ toolCallId: 'tc_cli_fast', result: { ack: true } }] },
      earlyCtRes,
      mockReq,
    );

    // 客户端结果虽已到达，因服务端尚未就绪，joined 为 false，严禁提前调用 continueModelStep！
    expect(earlyCtRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ joined: false }),
      }),
    );
    expect(continueSpy).toHaveBeenCalledTimes(0);

    // 等待慢速服务端工具结束与续步完成
    await new Promise((r) => setTimeout(r, 140));

    expect(continueSpy).toHaveBeenCalledTimes(1);
    expect(modelCallCount).toBe(2);
    const finalStatus = taskRegistry.getTask(taskId).tombstone?.status || taskRegistry.getTask(taskId).record?.status;
    expect(finalStatus).toBe(TaskStatus.COMPLETED);
  });

  it('Codex-P1-1: 挂起等待客户端工具期间用户被撤权后，续步重算可见工具并阻断越权工具执行', async () => {
    const registry = new ServerToolRegistry();
    const protectedExec = vi.fn(async () => ({ items: [] }));
    registry.registerTool(
      defineServerTool({
        name: 'todo_query',
        label: '待办查询',
        description: '受权限点保护的待办查询工具',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({}),
        outputSchema: z.object({ items: z.array(z.any()) }),
        execute: protectedExec,
      }),
    );

    let currentPermissions = ['op:approval:todo'];
    const capturedStep2Tools: any[] = [];
    let step = 0;

    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        step++;
        if (step === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'cli_step1',
                    toolName: 'client_confirm',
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
          doStream: async (opts: any) => {
            capturedStep2Tools.push(opts?.mode?.tools || opts?.tools || []);
            return {
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({ type: 'text-delta', textDelta: '已重新核验权限。' });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'stop',
                    usage: { promptTokens: 5, completionTokens: 5 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          },
        });
      }),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-revoked-perm');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({
        tenantId: 'tenant_demo',
        user: { id: 'u_03', name: '周七', permissions: [...currentPermissions] },
      }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      registry,
    );

    const taskId = '01933076-7e3e-4539-81bc-569055818004';
    const listeners: Record<string, Function[]> = {};
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(() => {
        (res as any).writableEnded = true;
        listeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
    } as unknown as Response;
    const req = {
      headers: { 'x-agent-task-id': taskId, 'x-agent-task-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat(
      {
        prompt: '先走客户端工具',
        tools: { client_confirm: { parameters: jsonSchema({ type: 'object' }) } },
      },
      res,
      req,
    );
    await new Promise((r) => setTimeout(r, 40));

    // 等待期间撤销 op:approval:todo 权限
    currentPermissions = [];
    await controller.clientTools(
      { taskId, results: [{ toolCallId: 'cli_step1', result: { ok: true } }] },
      { json: vi.fn() } as any,
      req,
    );
    await new Promise((r) => setTimeout(r, 60));

    expect(step).toBe(2);
    // 第 2 步发送给模型的工具列表中严禁再出现 todo_query
    const serializedStep2Tools = JSON.stringify(capturedStep2Tools);
    expect(serializedStep2Tools).not.toContain('todo_query');
    expect(protectedExec).not.toHaveBeenCalled();
  });

  it('Codex-P1-2 & P1-3: 提前增量提交部分客户端工具不提前封口 ACK，且即刻更新消息与快照并等完整集合齐备后单次续步', async () => {
    const registry = new ServerToolRegistry();
    registry.registerTool(
      defineServerTool({
        name: 'slow_srv',
        label: '慢工具',
        description: '慢服务端工具',
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return { ok: true };
        },
      }),
    );

    let step = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        step++;
        if (step === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                async start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'cli_1',
                    toolName: 'client_tool_a',
                    args: '{}',
                  });
                  await new Promise((r) => setTimeout(r, 35));
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'cli_2',
                    toolName: 'client_tool_b',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'srv_1',
                    toolName: 'slow_srv',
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
                c.enqueue({ type: 'text-delta', textDelta: '全部双向工具齐备后收敛。' });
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

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-seal-snapshot');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({ tenantId: 'tenant_demo', user: { id: 'u_04', name: '陈八', permissions: [] } }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      registry,
    );
    const continueSpy = vi.spyOn(controller as any, 'continueModelStep');

    const taskId = '01933076-7e3e-4539-81bc-569055818005';
    const listeners: Record<string, Function[]> = {};
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(() => {
        (res as any).writableEnded = true;
        listeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
    } as unknown as Response;
    const req = {
      headers: { 'x-agent-task-id': taskId, 'x-agent-task-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat(
      {
        prompt: '多客户端并发测试',
        tools: {
          client_tool_a: { parameters: jsonSchema({ type: 'object' }) },
          client_tool_b: { parameters: jsonSchema({ type: 'object' }) },
        },
      },
      res,
      req,
    );

    // 15ms 时仅 cli_1 已输出（cli_2 尚未到达流），客户端提前提交 cli_1
    await new Promise((r) => setTimeout(r, 15));
    const earlyRes = { json: vi.fn() } as any;
    await controller.clientTools(
      { taskId, results: [{ toolCallId: 'cli_1', result: { stepA: 'done' } }] },
      earlyRes,
      req,
    );
    expect(earlyRes.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SUCCESS', data: expect.objectContaining({ joined: false }) }),
    );

    // P1-3 验证：在 slow_srv 与 cli_2 尚未结束时查询 snapshot，cli_1 必须已是 result 状态且移出 pendingTools
    const midSnapshot = await controller.handleSnapshot(taskId, req);
    expect(midSnapshot.data.pendingTools.map((p: any) => p.toolCallId)).not.toContain('cli_1');
    const asstInMidSnap = midSnapshot.data.messages.find((m: any) => m.role === 'assistant');
    const cli1Inv = asstInMidSnap?.toolInvocations?.find((inv: any) => inv.toolCallId === 'cli_1');
    expect(cli1Inv).toMatchObject({ state: 'result', result: { stepA: 'done' } });

    // 等待 slow_srv 与 cli_2 到达流并封口（应进入 WAITING_INPUT 等待 cli_2，绝不提前 continueModelStep）
    await new Promise((r) => setTimeout(r, 130));
    expect(continueSpy).toHaveBeenCalledTimes(0);
    expect(taskRegistry.getTask(taskId).record?.status).toBe(TaskStatus.WAITING_INPUT);

    // 后置提交 cli_2（不应被旧 ACK 拦截）
    const lateRes = { json: vi.fn() } as any;
    await controller.clientTools(
      { taskId, results: [{ toolCallId: 'cli_2', result: { stepB: 'done' } }] },
      lateRes,
      req,
    );
    await new Promise((r) => setTimeout(r, 60));

    expect(lateRes.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SUCCESS', data: expect.objectContaining({ joined: true }) }),
    );
    expect(continueSpy).toHaveBeenCalledTimes(1);
    const finalSnap = taskRegistry.getTask(taskId).tombstone?.snapshot;
    expect(finalSnap?.status).toBe(TaskStatus.COMPLETED);
    const asstFinal = finalSnap?.messages?.find((m: any) => m.role === 'assistant');
    expect(asstFinal?.toolInvocations?.map((i: any) => i.toolCallId)).toEqual(
      expect.arrayContaining(['cli_1', 'cli_2', 'srv_1']),
    );
  });

  it('Codex-P1-4: 续步上下文预算必须计入 toolInvocations 大结果与工具定义 Schema，超出窗口抛出 CONTEXT_LENGTH_EXCEEDED', async () => {
    const { ModelCapabilityRegistryService } = await import('../../src/services/model-capability-registry.service');
    const capRegistry = new ModelCapabilityRegistryService();
    capRegistry.registerModel({
      modelId: 'tiny-window-model',
      providerId: 'test',
      provider: 'openai',
      displayName: 'Tiny Model',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 500,
      maxOutputTokens: 200,
    });

    const registry = new ServerToolRegistry();
    registry.registerTool(
      defineServerTool({
        name: 'heavy_detail_tool',
        label: '大单据详情',
        description: '返回超大表单快照',
        parameters: z.object({ id: z.string() }),
        outputSchema: z.object({ blob: z.string() }),
        execute: async () => ({ blob: 'X'.repeat(4000) }),
      }),
    );

    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () =>
        new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({
                  type: 'tool-call',
                  toolCallType: 'function',
                  toolCallId: 'srv_heavy',
                  toolName: 'heavy_detail_tool',
                  args: '{"id":"1"}',
                });
                c.enqueue({
                  type: 'finish',
                  finishReason: 'tool-calls',
                  usage: { promptTokens: 10, completionTokens: 10 },
                });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        }),
      ),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-budget');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({ tenantId: 'tenant_demo', user: { id: 'u_05', name: '钱九', permissions: [] } }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      capRegistry,
      { defaultModelId: 'tiny-window-model' },
      registry,
    );

    const taskId = '01933076-7e3e-4539-81bc-569055818006';
    const listeners: Record<string, Function[]> = {};
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(() => {
        (res as any).writableEnded = true;
        listeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
    } as unknown as Response;
    const req = {
      headers: { 'x-agent-task-id': taskId, 'x-agent-task-timestamp': String(Date.now()) },
      on: vi.fn(),
    } as unknown as Request;

    await controller.chat({ prompt: '查大单据', modelId: 'tiny-window-model' }, res, req);
    await new Promise((r) => setTimeout(r, 80));

    // 首轮仅 prompt '查大单据' 不超 500 tokens，但 toolInvocations 回填 4000 字符结果后续步必然超限失败并下发 3: CONTEXT_LENGTH_EXCEEDED
    const taskInfo = taskRegistry.getTask(taskId);
    expect(taskInfo.tombstone?.status || taskInfo.record?.status).toBe(TaskStatus.FAILED);
    const errPayload = taskInfo.tombstone?.error || taskInfo.record?.data?.error;
    expect(errPayload?.code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED);
    const { chunks } = chunkBuffer.getChunksAfter(taskId, 0);
    expect(chunks.some((c) => c.raw.startsWith('3:'))).toBe(true);
  });

  it('Codex-R2: 严格拒绝未注册与终态任务提交、对齐 step_1 ACK、拒绝伪造/冲突 ID 并防 estimatedTokens:0 绕过', async () => {
    const { ModelCapabilityRegistryService } = await import('../../src/services/model-capability-registry.service');
    const capRegistry = new ModelCapabilityRegistryService();
    capRegistry.registerModel({
      modelId: 'small-budget-r2',
      providerId: 'test',
      provider: 'openai',
      displayName: 'Small R2',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 500,
      maxOutputTokens: 100,
    });

    const registry = new ServerToolRegistry();
    registry.registerTool(
      defineServerTool({
        name: 'slow_r2_srv',
        label: '慢工具R2',
        description: '慢服务端工具',
        parameters: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          await new Promise((r) => setTimeout(r, 70));
          return { ok: true };
        },
      }),
    );

    let step = 0;
    const mockFactory = {
      createModel: vi.fn().mockImplementation(async () => {
        step++;
        if (step === 1) {
          return new MockLanguageModelV1({
            doStream: async () => ({
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'cli_r2_1',
                    toolName: 'client_step_tool',
                    args: '{}',
                  });
                  c.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'srv_r2_1',
                    toolName: 'slow_r2_srv',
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
                c.enqueue({
                  type: 'tool-call',
                  toolCallType: 'function',
                  toolCallId: 'cli_r2_2',
                  toolName: 'client_step_tool',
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
      }),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-gw-r2');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({ tenantId: 'tenant_demo', user: { id: 'u_r2', name: '林十', permissions: [] } }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      capRegistry,
      { defaultModelId: 'small-budget-r2' },
      registry,
    );

    const makeReq = (id: string) =>
      ({
        headers: { 'x-agent-task-id': id, 'x-agent-task-timestamp': String(Date.now()) },
        on: vi.fn(),
      }) as unknown as Request;

    // 1.1 未注册 taskId 绝不允许写入 chunkBuffer
    const ghostId = '01933076-7e3e-4539-81bc-569055819001';
    await expect(
      controller.clientTools(
        { taskId: ghostId, results: [{ toolCallId: 'x', result: 1 }] },
        { json: vi.fn() } as any,
        makeReq(ghostId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TASK_NOT_FOUND });
    expect(chunkBuffer.getLength(ghostId)).toBe(0);

    // 1.2 Codex-R3-P1: 活跃任务尚未输出任何客户端工具（expectedClientIds 为空）时，任何未登记 toolCallId 必须被拒绝
    const blankWhitelistTaskId = '01933076-7e3e-4539-81bc-569055819004';
    taskRegistry.registerOwnership(blankWhitelistTaskId, 'tenant_demo', 'u_r2');
    const blankRec = taskRegistry.createTask(blankWhitelistTaskId);
    blankRec.data = { stepCount: 1, pendingTools: [], expectedClientToolIds: [] };
    await expect(
      controller.clientTools(
        { taskId: blankWhitelistTaskId, stepId: 'step_1', results: [{ toolCallId: 'spoofed_before_tool_call', result: { ok: 1 } }] },
        { json: vi.fn() } as any,
        makeReq(blankWhitelistTaskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    expect(chunkBuffer.getLength(blankWhitelistTaskId)).toBe(0);

    // 1.3 Codex-R3-P2: 缺少 result 字段或 result 为 undefined 时直接拒绝，显式 null (void 结果) 合法放行
    blankRec.data.pendingTools = [{ toolCallId: 'cli_void_1', executor: 'client' }];
    await expect(
      controller.clientTools(
        { taskId: blankWhitelistTaskId, stepId: 'step_1', results: [{ toolCallId: 'cli_void_1' }] },
        { json: vi.fn() } as any,
        makeReq(blankWhitelistTaskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    expect(chunkBuffer.getLength(blankWhitelistTaskId)).toBe(0);

    await controller.clientTools(
      { taskId: blankWhitelistTaskId, stepId: 'step_1', results: [{ toolCallId: 'cli_void_1', result: null }] },
      { json: vi.fn() } as any,
      makeReq(blankWhitelistTaskId),
    );
    expect(blankRec.data.receivedClientResults?.['cli_void_1']?.result).toBeNull();

    // 2. 传入 estimatedTokens: 0 或 -5 不可绕过预算门禁
    const budgetTaskId = '01933076-7e3e-4539-81bc-569055819002';
    await expect(
      controller.chat(
        {
          prompt: 'Z'.repeat(2500),
          modelId: 'small-budget-r2',
          estimatedTokens: 0,
        },
        { setHeader: vi.fn(), writeHead: vi.fn(), write: vi.fn(), end: vi.fn(), on: vi.fn() } as any,
        makeReq(budgetTaskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONTEXT_LENGTH_EXCEEDED });

    await expect(
      controller.chat(
        {
          prompt: 'hello',
          modelId: 'small-budget-r2',
          estimatedTokens: -5,
        },
        { setHeader: vi.fn(), writeHead: vi.fn(), write: vi.fn(), end: vi.fn(), on: vi.fn() } as any,
        makeReq(budgetTaskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });

    // 3. 混合并发任务：测试非法 ID 拦截、不可变冲突校验、提前 step_1 提交与 Step 2 重试 step_1 ACK
    const taskId = '01933076-7e3e-4539-81bc-569055819003';
    const listeners: Record<string, Function[]> = {};
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(() => {
        (res as any).writableEnded = true;
        listeners['finish']?.forEach((cb) => cb());
      }),
      on: vi.fn((ev: string, cb: any) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(cb);
      }),
    } as unknown as Response;

    await controller.chat(
      {
        prompt: 'R2 测试',
        modelId: 'small-budget-r2',
        tools: { client_step_tool: { parameters: jsonSchema({ type: 'object' }) } },
      },
      res,
      makeReq(taskId),
    );
    await new Promise((r) => setTimeout(r, 20));

    // 3.1 禁止伪造服务端调用 ID、缺失 toolCallId、同批次冲突以及非本轮额外 ID
    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_1', results: [{ result: 1 }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    await expect(
      controller.clientTools(
        {
          taskId,
          stepId: 'step-1',
          results: [
            { toolCallId: 'cli_r2_1', result: { nested: [1, 2], flag: true } },
            { toolCallId: 'cli_r2_1', result: { nested: [1, 3], flag: true } },
          ],
        },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    await expect(
      controller.clientTools(
        { taskId, stepId: 'bad_step', results: [{ toolCallId: 'cli_r2_1', result: { ok: 1 } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_1', results: [{ toolCallId: 'srv_r2_1', result: { hacked: true } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_1', results: [{ toolCallId: 'extra_id', result: { foo: 1 } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });

    // 3.2 正常提前提交 step_1 的合法客户端调用 cli_r2_1，并验证键序不同但语义一致的不可变幂等重复提交放行
    await controller.clientTools(
      { taskId, stepId: 'step_1', results: [{ toolCallId: 'cli_r2_1', result: { ok: 1, items: [1, { x: 2, y: 3 }] } }] },
      { json: vi.fn() } as any,
      makeReq(taskId),
    );
    await controller.clientTools(
      { taskId, stepId: 'step-1', results: [{ toolCallId: 'cli_r2_1', result: { items: [1, { y: 3, x: 2 }], ok: 1 } }] },
      { json: vi.fn() } as any,
      makeReq(taskId),
    );

    // 3.3 不可变幂等校验：以不同 result 篡改已接收结果必须被拒绝
    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_1', results: [{ toolCallId: 'cli_r2_1', result: { ok: 999 } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });

    // 等待 slow_r2_1 完成并封口自动合流进入 Step 2 (cli_r2_2 等待输入)
    await new Promise((r) => setTimeout(r, 120));
    expect(step).toBe(2);

    // 3.4 进入 Step 2 后重试提交 step_1 -> 命中已固化的 step_1 ACK 直接幂等返回
    const retryAckRes = { json: vi.fn() } as any;
    await controller.clientTools(
      { taskId, stepId: 'step_1', results: [{ toolCallId: 'cli_r2_1', result: { ok: 1 } }] },
      retryAckRes,
      makeReq(taskId),
    );
    expect(retryAckRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ joined: true, stepId: 'step_1' }),
      }),
    );

    // 3.5 提交不属于当前活跃轮次（step_99）的请求被拒绝
    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_99', results: [{ toolCallId: 'cli_r2_2', result: { ok: 2 } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });

    // 4. 取消任务进入墓碑后，禁止继续追加结果，但已存在的 step_1 ACK 仍允许幂等读取
    taskRegistry.cancelTask(taskId, 'tenant_demo', 'u_r2');
    aggregation.cancelTask(taskId);
    const cancelledAckRes = { json: vi.fn() } as any;
    await controller.clientTools(
      { taskId, stepId: 'step_1', results: [{ toolCallId: 'cli_r2_1', result: { ok: 1 } }] },
      cancelledAckRes,
      makeReq(taskId),
    );
    expect(cancelledAckRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'SUCCESS',
        data: expect.objectContaining({ joined: true, stepId: 'step_1' }),
      }),
    );

    await expect(
      controller.clientTools(
        { taskId, stepId: 'step_2', results: [{ toolCallId: 'cli_r2_2', result: { ok: 2 } }] },
        { json: vi.fn() } as any,
        makeReq(taskId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });

    // 5. 空 results 数组、非法活跃状态、以及完整多模态/附件/工具定义预算估算分支校验
    const activeCheckId = '01933076-7e3e-4539-81bc-569055819005';
    taskRegistry.registerOwnership(activeCheckId, 'tenant_demo', 'u_r2');
    const activeCheckRec = taskRegistry.createTask(activeCheckId);
    activeCheckRec.data = { stepCount: 1, pendingTools: [{ toolCallId: 'c1', executor: 'client' }] };
    await expect(
      controller.clientTools({ taskId: activeCheckId, results: [] }, { json: vi.fn() } as any, makeReq(activeCheckId)),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });

    activeCheckRec.status = TaskStatus.WAITING_APPROVAL;
    await expect(
      controller.clientTools(
        { taskId: activeCheckId, results: [{ toolCallId: 'c1', result: 1 }] },
        { json: vi.fn() } as any,
        makeReq(activeCheckId),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_CONCURRENT_CONFLICT });

    const richTokens = estimateRequestInputTokens({
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'analysis' }],
          reasoning: 'deep thought chain',
          toolInvocations: [{ toolCallId: 't1', state: 'result', result: { a: 1 } }],
          parts: [{ type: 'text', text: 'part1' }],
          experimental_attachments: [{ name: 'doc.pdf', contentType: 'application/pdf' }],
        },
      ],
      systemPrompt: 'sys prompt',
      tools: {
        zodTool: { description: 'z tool', parameters: z.object({ q: z.string() }) },
        jsonTool: { description: 'j tool', parameters: jsonSchema({ type: 'object', properties: { id: { type: 'string' } } }) },
        plainTool: { description: 'p tool', parameters: { type: 'object' } },
      },
      baseEstimatedTokens: 10,
    });
    expect(richTokens).toBeGreaterThan(20);
    expect(() => estimateRequestInputTokens({ prompt: 'hi', baseEstimatedTokens: Number.NaN })).toThrow(
      BusinessException,
    );
  });

  it('UT-M07-INT-02: handleChat 与 continueModelStep 双入口 streamText 自动挂载工具自愈、累加 repair-* 步键消耗且钳制上限 <= 3', async () => {
    const parser = new RobustJsonParser();
    const gateway = new ToolExecutionGateway(parser);
    const registry = new ServerToolRegistry();
    const srvExec = vi.fn(async (args) => ({ done: args.q }));

    registry.registerTool(
      defineServerTool({
        name: 'lookup_item',
        label: '查询条目',
        description: 'lookup item by required q',
        requiredOpCode: 'op:approval:todo',
        parameters: z.object({ q: z.string().min(1) }),
        outputSchema: z.object({ done: z.string() }),
        execute: srvExec,
      }),
    );

    let streamTurn = 0;
    let repairTurn = 0;
    const mockFactory = {
      createModel: vi.fn(() => {
        streamTurn += 1;
        const curTurn = streamTurn;
        return new MockLanguageModelV1({
          doStream: async () => {
            if (curTurn === 1) {
              // 首轮 handleChat: 服务端缺必填 q + 客户端字符串化数字均需自愈
              return {
                stream: new ReadableStream({
                  start(c) {
                    c.enqueue({
                      type: 'tool-call',
                      toolCallType: 'function',
                      toolCallId: 'm07_srv_1',
                      toolName: 'lookup_item',
                      args: '{}',
                    });
                    c.enqueue({
                      type: 'tool-call',
                      toolCallType: 'function',
                      toolCallId: 'm07_cli_1',
                      toolName: 'ui_step',
                      args: '{"step":"1"}',
                    });
                    c.enqueue({
                      type: 'finish',
                      finishReason: 'tool-calls',
                      usage: { promptTokens: 20, completionTokens: 10 },
                    });
                    c.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              };
            }
            if (curTurn === 2) {
              // 续步 continueModelStep: lookup_item 再次缺失必填参数触发续步自愈
              return {
                stream: new ReadableStream({
                  start(c) {
                    c.enqueue({
                      type: 'tool-call',
                      toolCallType: 'function',
                      toolCallId: 'm07_srv_2',
                      toolName: 'lookup_item',
                      args: '{}',
                    });
                    c.enqueue({
                      type: 'finish',
                      finishReason: 'tool-calls',
                      usage: { promptTokens: 30, completionTokens: 10 },
                    });
                    c.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              };
            }
            return {
              stream: new ReadableStream({
                start(c) {
                  c.enqueue({ type: 'text-delta', textDelta: '全部完成。' });
                  c.enqueue({
                    type: 'finish',
                    finishReason: 'stop',
                    usage: { promptTokens: 15, completionTokens: 5 },
                  });
                  c.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          },
          doGenerate: async () => {
            repairTurn += 1;
            // 验证传入 maxModelAttempts: 99 时绝不会超出服务端硬上限 3；首次请求即自愈成功
            return {
              text:
                repairTurn === 1
                  ? '{"toolName":"lookup_item","arguments":{"q":"fixed-1"}}'
                  : '{"toolName":"lookup_item","arguments":{"q":"fixed-2"}}',
              finishReason: 'stop',
              usage: { promptTokens: 7, completionTokens: 3 },
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          },
        });
      }),
    };

    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(200);
    const aggregation = new TaskAggregationService();
    const ControllerClass = createAiAgentGatewayController('tc-m07-int-02');
    const controller = new ControllerClass(
      mockFactory as any,
      () => ({
        tenantId: 'tenant_demo',
        user: { id: 'u_01', name: '李晓', permissions: ['op:approval:todo'] },
      }),
      taskRegistry,
      chunkBuffer,
      aggregation,
      undefined,
      undefined,
      registry,
      gateway,
    );

    const taskId = '01933076-7e3e-4539-81bc-569055819901';
    const makeRes = () => {
      const listeners: Record<string, Function[]> = {};
      const chunks: string[] = [];
      const resObj: any = {
        statusCode: 200,
        writableEnded: false,
        headersSent: false,
        setHeader: vi.fn(),
        writeHead: vi.fn(),
        write: vi.fn((c: any) => {
          chunks.push(String(c));
          return true;
        }),
        end: vi.fn(() => {
          resObj.writableEnded = true;
          listeners['finish']?.forEach((cb) => cb());
        }),
        on: vi.fn((ev: string, cb: any) => {
          listeners[ev] = listeners[ev] || [];
          listeners[ev].push(cb);
        }),
      };
      return { resObj: resObj as Response, chunks };
    };
    const makeReq = () =>
      ({
        headers: {
          'x-agent-task-id': taskId,
          'x-agent-task-timestamp': String(Date.now()),
        },
        on: vi.fn(),
      }) as unknown as Request;

    const { resObj } = makeRes();
    await controller.chat(
      {
        prompt: 'trigger chat & continue repair',
        toolCallRepair: { maxModelAttempts: 99 },
        tools: {
          ui_step: {
            description: 'ui step',
            parameters: {
              type: 'object',
              required: ['step'],
              properties: { step: { type: 'integer' } },
            },
          },
        },
      },
      resObj,
      makeReq(),
    );
    await new Promise((r) => setTimeout(r, 80));

    expect(srvExec).toHaveBeenCalledWith({ q: 'fixed-1' }, expect.anything());
    // handleChat usage = step-0 (20+10=30) + repair-1 (7+3=10) = 40
    const recAfterStep0 = taskRegistry.getTask(taskId).record!;
    expect(recAfterStep0.data.settledSteps.has('repair-1')).toBe(true);
    expect(recAfterStep0.data.settledSteps.has('step-0')).toBe(true);
    expect(recAfterStep0.data.usage.totalTokens).toBe(40);

    // 提交 client-tools 触发 continueModelStep，再度自愈并累计 step-1-repair-1
    await controller.clientTools(
      {
        taskId,
        results: [{ toolCallId: 'm07_cli_1', result: { ok: true } }],
      },
      { json: vi.fn() } as any,
      makeReq(),
    );
    await new Promise((r) => setTimeout(r, 120));

    expect(srvExec).toHaveBeenCalledWith({ q: 'fixed-2' }, expect.anything());
    expect(repairTurn).toBe(2);
    // 总用量: step-0(30) + repair-1(10) + continue step(40) + continue repair(10) + final step(20) = 110
    const finalInfo = taskRegistry.getTask(taskId);
    const finalStatus = finalInfo.tombstone?.status || finalInfo.record?.status;
    expect(finalStatus).toBe(TaskStatus.COMPLETED);
    const finalUsage =
      finalInfo.tombstone?.usage ??
      finalInfo.tombstone?.snapshot?.usage ??
      finalInfo.record?.data?.usage;
    expect(finalUsage?.totalTokens).toBe(110);
  });
});
