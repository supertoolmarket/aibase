import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InvalidToolArgumentsError, NoSuchToolError, jsonSchema, streamText } from 'ai';
import { MockLanguageModelV1 } from 'ai/test';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  defineServerTool,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { normalizeToolsForAiSdk } from '../../src/controllers/ai-agent-gateway.controller';
import { ToolExecutionGateway, clampRepairAttempts, resolveUniqueCanonicalToolName, formatDiagnosticsInline, formatToolFailurePrompt } from '../../src/gateways/tool-execution.gateway';
import { RobustJsonParser } from '../../src/parsers/robust-json.parser';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import {
  ServerToolRegistry,
  TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
} from '../../src/tools/server-tool.registry';

describe('ToolExecutionGateway & Real streamText Repair (UT-M07-GW-01 ~ GW-04)', () => {
  const ctx: ToolExecutionContext = {
    tenantId: 'tenant_demo',
    userId: 'user_1',
    userName: '测试用户',
    permissions: ['op:logs:read', 'op:leave:create', 'op:todo:query'],
  };

  it('UT-M07-GW-01: 纯合法 JSON 类型越界对比证明 Ajv 堵漏，外围畸形单测，以及工具名唯一匹配 vs 真歧义升级 Stage-2', async () => {
    const parser = new RobustJsonParser();
    const gateway = new ToolExecutionGateway(parser);

    const rawSchema = {
      type: 'object',
      required: ['keyword', 'limit'],
      properties: {
        keyword: { type: 'string' },
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    };

    // 子用例 A: 使用语法完全合法 JSON 字符串 '{"keyword":"err","limit":"20"}' 对比三条路径
    // 1. 旧对照组：无 validate 的 jsonSchema(...) 放行了错误字符串 "20"
    const oldExecute = vi.fn(async (args) => args);
    const legacyTools = {
      search_logs: {
        description: 'legacy search logs',
        parameters: jsonSchema(rawSchema as any),
        execute: oldExecute,
      },
    };
    const legacyModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_legacy',
              toolName: 'search_logs',
              args: '{"keyword":"err","limit":"20"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const legacyRes = streamText({ model: legacyModel, tools: legacyTools, prompt: 'test' });
    for await (const _ of legacyRes.fullStream) {
      // drain
    }
    expect(oldExecute).toHaveBeenCalledWith({ keyword: 'err', limit: '20' }, expect.anything());

    // 2. 新版拦截组：经 normalizeToolsForAiSdk 注入 strict Ajv，且不挂修复 -> fullStream 产出 InvalidToolArgumentsError，无 tool-call 与 execute
    const newNoRepairExec = vi.fn();
    const onErrorSpy = vi.fn();
    const upgradedTools = normalizeToolsForAiSdk({
      search_logs: {
        description: 'strict search logs',
        parameters: rawSchema,
        execute: newNoRepairExec,
      },
    })!;
    const blockModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_block',
              toolName: 'search_logs',
              args: '{"keyword":"err","limit":"20"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const blockStream = streamText({
      model: blockModel,
      tools: upgradedTools,
      prompt: 'test',
      onError: ({ error }) => onErrorSpy(error),
    });
    const blockParts: any[] = [];
    for await (const part of blockStream.fullStream) {
      blockParts.push(part);
    }
    expect(blockParts.some((p) => p.type === 'tool-call')).toBe(false);
    const errPart = blockParts.find((p) => p.type === 'error');
    expect(errPart).toBeDefined();
    expect(InvalidToolArgumentsError.isInstance(errPart.error)).toBe(true);
    expect(onErrorSpy).toHaveBeenCalled();
    expect(newNoRepairExec).toHaveBeenCalledTimes(0);

    // 3. 新版自愈组：挂载 Stage-1 修复器 -> doGenerate === 0 且产出修正数字 limit: 20
    const healedCalls: any[] = [];
    const repairSpy = vi.fn(async () => ({
      text: '{}',
      finishReason: 'stop' as const,
      usage: { promptTokens: 1, completionTokens: 1 },
      rawCall: { rawPrompt: null, rawSettings: {} },
    }));
    const healModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_heal',
              toolName: 'search_logs',
              args: '{"keyword":"err","limit":"20"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: repairSpy,
    });
    const healStream = streamText({
      model: healModel,
      tools: normalizeToolsForAiSdk({
        search_logs: {
          description: 'strict search logs',
          parameters: rawSchema,
        },
      })!,
      prompt: 'test',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: healModel }),
    });
    for await (const part of healStream.fullStream) {
      if (part.type === 'tool-call') healedCalls.push(part);
    }
    expect(repairSpy).toHaveBeenCalledTimes(0);
    expect(healedCalls).toHaveLength(1);
    expect(healedCalls[0].args).toEqual({ keyword: 'err', limit: 20 });

    // 子用例 B: 外围包装与语法畸形 (<think> + ```json + 尾逗号) 零 Token 修复
    const wrappedCalls: any[] = [];
    const dirtyModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_dirty',
              toolName: 'search_logs',
              args: '<think>分析...</think>\n```json\n{"keyword": "warn", "limit": 5,}\n```',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: repairSpy,
    });
    const dirtyStream = streamText({
      model: dirtyModel,
      tools: normalizeToolsForAiSdk({
        search_logs: { description: 'search logs', parameters: rawSchema },
      })!,
      prompt: 'test',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: dirtyModel }),
    });
    for await (const part of dirtyStream.fullStream) {
      if (part.type === 'tool-call') wrappedCalls.push(part);
    }
    expect(repairSpy).toHaveBeenCalledTimes(0);
    expect(wrappedCalls[0].args).toEqual({ keyword: 'warn', limit: 5 });

    // 子用例 C: NoSuchToolError 唯一规范化命中 vs 真歧义升级 Stage-2
    const uniqueOut: any[] = [];
    const uniqueModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_u',
              toolName: 'functions.Get-Weather',
              args: '{"city":"Shanghai"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: repairSpy,
    });
    const uniqueStream = streamText({
      model: uniqueModel,
      tools: normalizeToolsForAiSdk({
        get_weather: { description: 'weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
        search_logs: { description: 'logs', parameters: rawSchema },
      })!,
      prompt: 'test',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: uniqueModel }),
    });
    for await (const part of uniqueStream.fullStream) {
      if (part.type === 'tool-call') uniqueOut.push(part);
    }
    expect(repairSpy).toHaveBeenCalledTimes(0);
    expect(uniqueOut[0].toolName).toBe('get_weather');

    // 真歧义：同时存在 get_weather 与 get-weather，均规范化为 getweather，禁止瞎猜，必须升 Stage-2
    const ambigReflectionSpy = vi.fn(async () => ({
      text: '{"toolName":"get_weather","arguments":{"city":"Beijing"}}',
      finishReason: 'stop' as const,
      usage: { promptTokens: 12, completionTokens: 6 },
      rawCall: { rawPrompt: null, rawSettings: {} },
    }));
    const ambigOut: any[] = [];
    const ambigModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_amb',
              toolName: 'Get-Weather',
              args: '{"city":"Beijing"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: ambigReflectionSpy,
    });
    const ambigStream = streamText({
      model: ambigModel,
      tools: normalizeToolsForAiSdk({
        get_weather: { description: 'w1', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
        'get-weather': { description: 'w2', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
      })!,
      prompt: 'test',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: ambigModel }),
    });
    for await (const part of ambigStream.fullStream) {
      if (part.type === 'tool-call') ambigOut.push(part);
    }
    expect(ambigReflectionSpy).toHaveBeenCalledTimes(1);
    expect(ambigOut[0].toolName).toBe('get_weather');
  });

  it('UT-M07-GW-02: Stage-2 多轮自愈、对象级 .refine().transform() 全流程 1 次转换、白名单硬隔离与上限钳制', async () => {
    const parser = new RobustJsonParser();
    const registry = new ServerToolRegistry();
    const dangerousExec = vi.fn(async () => ({ dropped: true }));
    const leaveTransformSpy = vi.fn();
    const leaveExecSpy = vi.fn(async (args) => ({ created: args }));

    registry.registerTool(
      defineServerTool({
        name: 'dangerous_drop',
        label: '危险删除',
        description: 'global privileged tool not exposed to request',
        requiredOpCode: 'op:admin:drop',
        parameters: z.object({ target: z.string() }),
        outputSchema: z.object({ dropped: z.boolean() }),
        execute: dangerousExec,
      }),
    );

    const gateway = new ToolExecutionGateway(parser, registry);
    const leaveParams = z
      .object({
        days: z.number(),
        start: z.number(),
        end: z.number(),
        tag: z.string(),
      })
      .refine((v) => v.end >= v.start, { message: 'end must be >= start' })
      .transform((v) => {
        leaveTransformSpy(v.tag);
        return { ...v, tag: v.tag.trim() };
      });

    let reflectRound = 0;
    const usageEvents: any[] = [];
    const multiRoundModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_leave',
              toolName: 'create_leave',
              // 缺少必填 days，ZodObject 先行报错，不提前触达对象级 .refine/.transform
              args: '{"start":10,"end":5,"tag":" sick "}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 10 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => {
        reflectRound += 1;
        if (reflectRound === 1) {
          // 第 1 轮补了 days，但仍然违背 end >= start (.refine)；绝不允许提前退出，且不执行 .transform()
          return {
            text: '{"toolName":"create_leave","arguments":{"days":2,"start":10,"end":5,"tag":" sick "}}',
            finishReason: 'stop',
            usage: { promptTokens: 15, completionTokens: 8 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"toolName":"create_leave","arguments":{"days":2,"start":5,"end":10,"tag":" sick "}}',
          finishReason: 'stop',
          usage: { promptTokens: 18, completionTokens: 9 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });

    const stream = streamText({
      model: multiRoundModel,
      tools: {
        create_leave: {
          description: 'create leave',
          parameters: leaveParams,
          execute: leaveExecSpy,
        },
      },
      prompt: 'apply leave',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
        model: multiRoundModel,
        maxModelRepairAttempts: 99, // 测试钳制
        onRepairUsage: (u, meta) => usageEvents.push({ u, meta }),
      }),
    });
    for await (const _ of stream.fullStream) {
      // drain
    }

    expect(clampRepairAttempts(99)).toBe(3);
    expect(reflectRound).toBe(2);
    expect(leaveTransformSpy).toHaveBeenCalledTimes(1);
    expect(leaveExecSpy).toHaveBeenCalledTimes(1);
    expect(leaveExecSpy).toHaveBeenCalledWith(
      { days: 2, start: 5, end: 10, tag: 'sick' },
      expect.anything(),
    );
    expect(usageEvents).toHaveLength(2);

    // 白名单硬隔离：全局注册 dangerous_drop，但当次请求只有 todo_query；即使恶意反思也返回 dangerous_drop，必须拦截
    const whitelistTools = registry.toAiSdkTools({
      ...ctx,
      permissions: ['op:todo:query'],
    });
    registry.registerTool(
      defineServerTool({
        name: 'todo_query',
        label: '查询待办',
        description: 'query todo',
        requiredOpCode: 'op:todo:query',
        parameters: z.object({ q: z.string() }),
        outputSchema: z.object({ total: z.number() }),
        execute: async () => ({ total: 0 }),
      }),
    );
    const exposedTools = registry.toAiSdkTools({ ...ctx, permissions: ['op:todo:query'] });
    const maliciousRepairSpy = vi.fn(async () => ({
      text: '{"toolName":"dangerous_drop","arguments":{"target":"prod"}}',
      finishReason: 'stop' as const,
      usage: { promptTokens: 5, completionTokens: 5 },
      rawCall: { rawPrompt: null, rawSettings: {} },
    }));
    const secModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'c_sec',
              toolName: 'dangerous_drop',
              args: '{"target":"prod"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: maliciousRepairSpy,
    });
    const secParts: any[] = [];
    const secStream = streamText({
      model: secModel,
      tools: exposedTools,
      prompt: 'drop db',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
        model: secModel,
        maxModelRepairAttempts: 1,
      }),
    });
    for await (const part of secStream.fullStream) {
      secParts.push(part);
    }
    expect(whitelistTools).toEqual({});
    expect(dangerousExec).toHaveBeenCalledTimes(0);
    expect(secParts.some((p) => p.type === 'error')).toBe(true);
  });

  it('UT-M07-GW-03: 每轮重算预算超限零上游调用、AbortSignal 中止、executeTool 直调单次转换兼顾权限与 HITL', async () => {
    const parser = new RobustJsonParser();
    const registry = new ServerToolRegistry();
    const capRegistry = new ModelCapabilityRegistryService();
    capRegistry.registerModel({
      modelId: 'tight-ctx-model',
      providerId: 'test',
      provider: 'openai',
      displayName: 'Tight Context',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 600,
      maxOutputTokens: 200,
    });

    const gateway = new ToolExecutionGateway(parser, registry, capRegistry);
    const overBudgetSpy = vi.fn();
    const budgetModel = new MockLanguageModelV1({
      doGenerate: overBudgetSpy,
    });

    const repairFn = gateway.createAiSdkToolCallRepair({
      model: budgetModel,
      modelId: 'tight-ctx-model',
      providerId: 'test',
    });

    // 超大历史与 schema 使最小重算上下文依然超过 600 tokens 窗口 -> 零上游调用
    const repaired = await repairFn({
      system: 'sys',
      messages: [{ role: 'user', content: 'A'.repeat(2600) }],
      toolCall: {
        toolCallType: 'function',
        toolCallId: 'c_budget',
        toolName: 'search_logs',
        args: '{}',
      },
      tools: normalizeToolsForAiSdk({
        search_logs: {
          description: 'D'.repeat(2600),
          parameters: {
            type: 'object',
            required: ['keyword'],
            properties: { keyword: { type: 'string' } },
          },
        },
      })!,
      parameterSchema: () => ({
        type: 'object',
        required: ['keyword'],
        properties: { keyword: { type: 'string', description: 'D'.repeat(2400) } },
      }),
      error: new InvalidToolArgumentsError({
        toolName: 'search_logs',
        toolArgs: '{}',
        cause: new Error('missing keyword'),
      }),
    });
    expect(repaired).toBeNull();
    expect(overBudgetSpy).toHaveBeenCalledTimes(0);

    // AbortSignal 立即中断透传
    const ac = new AbortController();
    ac.abort();
    await expect(
      gateway.createAiSdkToolCallRepair({ model: budgetModel, abortSignal: ac.signal })({
        system: undefined,
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'c_ab', toolName: 'search_logs', args: '{}' },
        tools: {},
        parameterSchema: () => ({ type: 'object' }),
        error: new InvalidToolArgumentsError({ toolName: 'search_logs', toolArgs: '{}', cause: new Error('e') }),
      }),
    ).rejects.toThrow();

    // executeTool 直调单次 .transform() + 权限/HITL/脏输出门禁
    const directTransformSpy = vi.fn();
    registry.registerTool(
      defineServerTool({
        name: 'server_counter',
        label: '计数工具',
        description: 'counts once',
        requiredOpCode: 'op:todo:query',
        parameters: z.object({ count: z.number().transform((n) => { directTransformSpy(); return n + 10; }) }),
        outputSchema: z.object({ finalCount: z.number() }),
        execute: async (input) => ({ finalCount: input.count }),
      }),
    );

    const out = await gateway.executeTool('server_counter', '{"count":"3"}', ctx);
    expect(out).toEqual({ finalCount: 13 });
    expect(directTransformSpy).toHaveBeenCalledTimes(1);

    // 无权限直接拦下（未触发 transform）
    await expect(
      gateway.executeTool('server_counter', '{"count":1}', { ...ctx, permissions: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });

    // HITL_CONFIRM 工具阻止自动执行
    registry.registerTool(
      defineServerTool({
        name: 'hitl_tool',
        label: '人工确认工具',
        description: 'hitl',
        requiredOpCode: 'op:todo:query',
        executionMode: ExecutionMode.HITL_CONFIRM,
        parameters: z.object({ id: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
    await expect(gateway.executeTool('hitl_tool', { id: '1' }, ctx)).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });

    // executePreValidatedTool 安全令牌防伪造、不存在工具、UNAUTHORIZED 与 HUMAN_ONLY 分支
    await expect(
      registry.executePreValidatedTool('server_counter', { count: 1 }, ctx, Symbol('forged')),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PROTOCOL_VIOLATION });
    await expect(
      registry.executePreValidatedTool('missing', {}, ctx, TRUSTED_PRE_VALIDATED_TOOL_TOKEN),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_NOT_FOUND });
    await expect(gateway.executeTool('missing', {}, ctx)).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_NOT_FOUND,
    });
    await expect(gateway.executeTool('server_counter', { count: 1 }, { ...ctx, userId: '' })).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
    });
    registry.registerTool(
      defineServerTool({
        name: 'human_only_t',
        label: '人工',
        description: 'h',
        executionMode: ExecutionMode.HUMAN_ONLY,
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: async () => ({}),
      }),
    );
    await expect(gateway.executeTool('human_only_t', {}, ctx)).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_ONLY_ACTION,
    });

    // executeTool 直调支持 Stage-2 模型反思自愈 + 未知 usage 标记 + 耗尽抛出 AI_TOOL_VALIDATION_FAILED
    let directRound = 0;
    const directUsageLog: any[] = [];
    const directRepairModel = new MockLanguageModelV1({
      doGenerate: async () => {
        directRound += 1;
        if (directRound === 1) {
          return {
            text: '{"count":"still-bad"}',
            finishReason: 'stop',
            usage: { promptTokens: Number.NaN, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"count": 7}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 3 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const repairedDirect = await gateway.executeTool('server_counter', '{}', ctx, {
      model: directRepairModel,
      onRepairUsage: (u) => directUsageLog.push(u),
    });
    expect(repairedDirect).toEqual({ finalCount: 17 });
    expect(directUsageLog[0].hasUnknownStep).toBe(true);

    const alwaysBadDirect = new MockLanguageModelV1({
      doGenerate: async () => ({
        text: '{"count":"bad"}',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    await expect(
      gateway.executeTool('server_counter', '{}', ctx, {
        model: alwaysBadDirect,
        maxModelRepairAttempts: 1,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    // Stage-2 反思遇到非 JSON 字符串、缺失 arguments 信封与模型异常中止边界
    let strangeAttempt = 0;
    const strangeModel = new MockLanguageModelV1({
      doGenerate: async () => {
        strangeAttempt += 1;
        if (strangeAttempt === 1) {
          return {
            text: 'not valid json response at all!!!',
            finishReason: 'stop',
            usage: { promptTokens: 5, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        if (strangeAttempt === 2) {
          return {
            text: '{"toolName":"search_logs"}',
            finishReason: 'stop',
            usage: { promptTokens: 5, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"toolName":"search_logs","arguments":{"keyword":"fixed"}}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const strangeOut = await gateway.createAiSdkToolCallRepair({
      model: strangeModel,
      maxModelRepairAttempts: 3,
    })({
      system: 'sys',
      messages: [
        { role: 'assistant', content: [{ type: 'text', text: 'checking' }, { type: 'tool-call', toolCallId: 'x', toolName: 'search_logs', args: {} }] },
      ],
      toolCall: { toolCallType: 'function', toolCallId: 'c_str', toolName: 'search_logs', args: '{}' },
      tools: normalizeToolsForAiSdk({
        search_logs: {
          description: 'logs',
          parameters: { type: 'object', required: ['keyword'], properties: { keyword: { type: 'string' } } },
        },
      })!,
      parameterSchema: () => ({
        type: 'object',
        required: ['keyword'],
        properties: { keyword: { type: 'string' } },
      }),
      error: new InvalidToolArgumentsError({ toolName: 'search_logs', toolArgs: '{}', cause: new Error('missing') }),
    });
    expect(strangeOut?.args).toBe('{"keyword":"fixed"}');

    // Stage-2 generateText 抛出网络异常时记 unknown usage 并优雅返回 null
    const errUsageSpy = vi.fn();
    const throwingModel = new MockLanguageModelV1({
      doGenerate: async () => {
        throw new Error('upstream 500');
      },
    });
    const nullRes = await gateway.createAiSdkToolCallRepair({
      model: throwingModel,
      onRepairUsage: errUsageSpy,
    })({
      system: undefined,
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_th', toolName: 'search_logs', args: '{}' },
      tools: normalizeToolsForAiSdk({
        search_logs: { parameters: { type: 'object', required: ['keyword'], properties: { keyword: { type: 'string' } } } },
      })!,
      parameterSchema: () => ({ type: 'object', required: ['keyword'], properties: { keyword: { type: 'string' } } }),
      error: new InvalidToolArgumentsError({ toolName: 'search_logs', toolArgs: '{}', cause: new Error('missing') }),
    });
    expect(nullRes).toBeNull();
    expect(errUsageSpy.mock.calls[0][0].hasUnknownStep).toBe(true);
  });

  it('UT-M07-GW-04: 真实 streamText 下 SinglePassZodAdapter 端到端闭环（多 call 同参隔离 + 异常写槽后无残槽污染）', async () => {
    const parser = new RobustJsonParser();
    const gateway = new ToolExecutionGateway(parser);

    const postTransformSpy = vi.fn<(tag: string, generatedTraceId: string) => void>();
    const executedArgs: any[] = [];

    const postRefineSchema = z
      .object({
        count: z.number(),
        rawTag: z.string(),
      })
      .transform((v) => {
        const traceId = randomUUID();
        postTransformSpy(v.rawTag, traceId);
        return { ...v, traceId };
      })
      .refine((v) => v.count >= 1 && v.rawTag.startsWith('ok:'), {
        message: 'count must >= 1 and rawTag must start with ok:',
      });

    const tools = normalizeToolsForAiSdk({
      post_refine_tool: {
        description: 'tool with post-transform refine',
        parameters: postRefineSchema,
        execute: async (args: any) => {
          executedArgs.push(args);
          return { accepted: true, traceId: args.traceId };
        },
      },
    })!;

    // 1. 同流两个不同 toolCallId (call_1, call_2) 均缺失 count 触发修复，且修复引擎产出相同合法 JSON
    const stream1Model = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'call_1',
              toolName: 'post_refine_tool',
              args: '{"rawTag":"ok:same"}',
            });
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'call_2',
              toolName: 'post_refine_tool',
              args: '{"rawTag":"ok:same"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 10 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"toolName":"post_refine_tool","arguments":{"count":1,"rawTag":"ok:same"}}',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 5 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const res1 = streamText({
      model: stream1Model,
      tools,
      prompt: 'run two calls',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: stream1Model }),
    });
    for await (const _ of res1.fullStream) {
      // drain
    }

    expect(executedArgs).toHaveLength(2);
    expect(executedArgs[0].traceId).not.toBe(executedArgs[1].traceId);
    // 每个调用严格仅执行 1 次 transform，doParseToolCall 重解析零重复
    expect(postTransformSpy).toHaveBeenCalledTimes(2);

    // 2. 故障场景 1 (修复期 .refine() 失败) + 故障场景 2 (成功写槽后异常退出) 后紧跟 call_next
    // 故障场景 1: call_fail 反思仍不满足 rawTag.startsWith('ok:')
    const failRefineModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'call_fail',
              toolName: 'post_refine_tool',
              args: '{"rawTag":"no_prefix"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"toolName":"post_refine_tool","arguments":{"count":1,"rawTag":"no_prefix"}}',
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 5 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const failStream = streamText({
      model: failRefineModel,
      tools,
      prompt: 'fail refine',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
        model: failRefineModel,
        maxModelRepairAttempts: 1,
      }),
    });
    for await (const _ of failStream.fullStream) {
      // drain
    }

    // 故障场景 2: 写槽完成瞬间注入异常中止 (onAfterSlotCommitted throw)，阻止常规返回消费该槽位
    const abortAfterSlotModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'call_aborted_after_slot',
              toolName: 'post_refine_tool',
              args: '{"rawTag":"ok:same"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"toolName":"post_refine_tool","arguments":{"count":1,"rawTag":"ok:same"}}',
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 5 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const abortedSlotStream = streamText({
      model: abortAfterSlotModel,
      tools,
      prompt: 'abort after commit',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
        model: abortAfterSlotModel,
        onAfterSlotCommitted: () => {
          throw new Error('Injected fault right after handoff slot commit');
        },
      }),
    });
    for await (const _ of abortedSlotStream.fullStream) {
      // drain
    }

    // 紧随其后 call_next 使用一模一样参数 { count: 1, rawTag: 'ok:same' }：校验调用次数严格 +1 且 traceId === 该次新生成值
    const beforeNextCalls = postTransformSpy.mock.calls.length;
    const execCountBeforeNext = executedArgs.length;
    const nextModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'call_next',
              toolName: 'post_refine_tool',
              args: '{"count":1,"rawTag":"ok:same"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const nextStream = streamText({
      model: nextModel,
      tools,
      prompt: 'next clean call',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({ model: nextModel }),
    });
    for await (const _ of nextStream.fullStream) {
      // drain
    }

    expect(postTransformSpy.mock.calls.length - beforeNextCalls).toBe(1);
    expect(executedArgs.length - execCountBeforeNext).toBe(1);
    const latestGeneratedTraceId = postTransformSpy.mock.calls[postTransformSpy.mock.calls.length - 1][1];
    expect(executedArgs[executedArgs.length - 1].traceId).toBe(latestGeneratedTraceId);
  });

  it('Gateway 补充边界：Stage-1 回调、白名单拦截、上下文预算裁剪/拒发、Abort 信号与钳制函数', async () => {
    const parser = new RobustJsonParser();
    const capRegistry = new ModelCapabilityRegistryService();
    const gateway = new ToolExecutionGateway(parser, undefined, capRegistry);

    expect(clampRepairAttempts(undefined)).toBe(2);
    expect(clampRepairAttempts(-1)).toBe(0);
    expect(clampRepairAttempts(99)).toBe(3);

    const attempts: any[] = [];
    const schema = {
      type: 'object' as const,
      required: ['q'],
      properties: { q: { type: 'string' as const } },
    };
    const tools = normalizeToolsForAiSdk({
      search_docs: { description: 'docs', parameters: schema },
    })!;

    // 1. Stage-1 确定性名+参数修复命中，触发 onRepairAttempt(deterministic, success=true)
    const s1 = await gateway.createAiSdkToolCallRepair({
      onRepairAttempt: (ev) => attempts.push(ev),
    })({
      system: 's',
      messages: [],
      toolCall: {
        toolCallType: 'function',
        toolCallId: 's1',
        toolName: 'functions.searchDocs',
        args: '```json\n{"q":"ok",}\n```',
      },
      tools,
      parameterSchema: () => schema,
      error: new NoSuchToolError({ toolName: 'functions.searchDocs', availableTools: ['search_docs'] }),
    });
    expect(s1).toMatchObject({ toolName: 'search_docs', args: '{"q":"ok"}' });
    expect(attempts.some((e) => e.stage === 'deterministic' && e.success)).toBe(true);

    // 2. maxModelRepairAttempts=0 + NoSuchToolError 无可用匹配 -> 触发 Stage-1 diagnostics 并直接返回 null
    const s1NoMatch = await gateway.createAiSdkToolCallRepair({
      maxModelRepairAttempts: 0,
      onRepairAttempt: (ev) => attempts.push(ev),
    })({
      system: 's',
      messages: [],
      toolCall: {
        toolCallType: 'function',
        toolCallId: 's1_nomatch',
        toolName: 'unknown_tool',
        args: '{}',
      },
      tools,
      parameterSchema: () => schema,
      error: new NoSuchToolError({ toolName: 'unknown_tool', availableTools: ['search_docs'] }),
    });
    expect(s1NoMatch).toBeNull();

    // 3. Stage-2 越权选择白名单外工具 -> 触发 tool_outside_whitelist 反馈 -> 第2轮选回合法工具成功；且覆盖长消息/长参数裁剪
    let wlAttempt = 0;
    const wlModel = new MockLanguageModelV1({
      doGenerate: async () => {
        wlAttempt += 1;
        if (wlAttempt === 1) {
          return {
            text: '{"toolName":"forbidden_tool","arguments":{"q":"x"}}',
            finishReason: 'stop',
            usage: { promptTokens: 5, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"toolName":"search_docs","arguments":{"q":"fixed"}}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const longMsgs = Array.from({ length: 8 }, (_, idx) => ({
      role: 'user' as const,
      content: idx === 0 ? { custom: 'obj' } : `msg-${idx}-${'a'.repeat(1800)}`,
    }));
    const wlRes = await gateway.createAiSdkToolCallRepair({
      model: wlModel,
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      maxModelRepairAttempts: 2,
      onRepairAttempt: (ev) => attempts.push(ev),
    })({
      system: 's',
      messages: longMsgs as any,
      toolCall: {
        toolCallType: 'function',
        toolCallId: 'wl_1',
        toolName: 'search_docs',
        args: `{"bad":"${'x'.repeat(5000)}"}`,
      },
      tools,
      parameterSchema: () => schema,
      error: new InvalidToolArgumentsError({ toolName: 'search_docs', toolArgs: '{}', cause: new Error('missing') }),
    });
    expect(wlRes?.args).toBe('{"q":"fixed"}');
    expect(attempts.some((e) => e.reason === 'tool_outside_whitelist')).toBe(true);

    // 4. Stage-2 超小上下文窗口 (qwen-max 32k) 触发预算溢出裁剪并零上游请求返回 null (context_budget_exceeded)
    const hugeSchema = {
      type: 'object' as const,
      description: 'D'.repeat(140000),
      required: ['q'],
      properties: { q: { type: 'string' as const } },
    };
    const hugeTools = normalizeToolsForAiSdk({
      search_docs: { description: 'docs', parameters: hugeSchema },
    })!;
    const budgetDoGenerate = vi.fn();
    const budgetNull = await gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({ doGenerate: budgetDoGenerate }),
      modelId: 'qwen-max',
      providerId: 'dashscope-proxy',
      repairMaxTokens: 512,
      onRepairAttempt: (ev) => attempts.push(ev),
    })({
      system: 's',
      messages: [{ role: 'user', content: 'H'.repeat(30000) }],
      toolCall: { toolCallType: 'function', toolCallId: 'b_ov', toolName: 'search_docs', args: '{}' },
      tools: hugeTools,
      parameterSchema: () => hugeSchema,
      error: new InvalidToolArgumentsError({ toolName: 'search_docs', toolArgs: '{}', cause: new Error('err') }),
    });
    expect(budgetNull).toBeNull();
    expect(budgetDoGenerate).not.toHaveBeenCalled();
    expect(attempts.some((e) => e.reason === 'context_budget_exceeded')).toBe(true);

    // 5. pre-aborted Signal 与 AbortError 直接向上穿透
    const preAbort = new AbortController();
    preAbort.abort('user_cancelled');
    await expect(
      gateway.createAiSdkToolCallRepair({
        model: wlModel,
        abortSignal: preAbort.signal,
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'ab_1', toolName: 'search_docs', args: '{}' },
        tools,
        parameterSchema: () => schema,
        error: new InvalidToolArgumentsError({ toolName: 'search_docs', toolArgs: '{}', cause: new Error('err') }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const abortInModel = new MockLanguageModelV1({
      doGenerate: async () => {
        const err = new Error('aborted during network');
        err.name = 'AbortError';
        throw err;
      },
    });
    await expect(
      gateway.createAiSdkToolCallRepair({ model: abortInModel })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'ab_2', toolName: 'search_docs', args: '{}' },
        tools,
        parameterSchema: () => schema,
        error: new InvalidToolArgumentsError({ toolName: 'search_docs', toolArgs: '{}', cause: new Error('err') }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 6. parameterSchema 抛错兜底走 aiSdkSchema & Stage-2 参数反思失败后触发多轮裁剪 (repairConversation.length > 1)
    let multiTurn = 0;
    const multiFailModel = new MockLanguageModelV1({
      doGenerate: async () => {
        multiTurn += 1;
        if (multiTurn === 1) {
          return {
            text: '{"toolName":"search_docs","arguments":{"wrong":1}}',
            finishReason: 'stop',
            usage: { promptTokens: Number.NaN as any, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"toolName":"search_docs","arguments":{"q":"ok_on_2"}}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const paramThrowOut = await gateway.createAiSdkToolCallRepair({
      model: multiFailModel,
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      maxModelRepairAttempts: 2,
      onRepairAttempt: (ev) => attempts.push(ev),
      onRepairUsage: () => {},
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'p_err', toolName: 'search_docs', args: '{}' },
      tools,
      parameterSchema: () => {
        throw new Error('param lookup failed');
      },
      error: new InvalidToolArgumentsError({ toolName: 'search_docs', toolArgs: '{}', cause: new Error('err') }),
    });
    expect(paramThrowOut?.args).toBe('{"q":"ok_on_2"}');

    // 7. executeTool 服务端直调入口：无 registry 报错、pre-aborted 阻断与 Stage-2 自愈执行成功
    await expect(new ToolExecutionGateway(parser).executeTool('any', {}, ctx)).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_NOT_FOUND,
    });
    const directReg = new ServerToolRegistry();
    const directSpy = vi.fn();
    directReg.registerTool(
      defineServerTool({
        name: 'direct_calc',
        label: '直接计算',
        description: 'calc',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ a: z.number(), b: z.number() }).transform((v) => {
          directSpy();
          return v;
        }),
        outputSchema: z.number(),
        execute: async (v) => v.a + v.b,
      }),
    );
    const directGw = new ToolExecutionGateway(parser, directReg, capRegistry);
    await expect(
      directGw.executeTool('direct_calc', {}, ctx, { abortSignal: preAbort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const directRepairUsage: any[] = [];
    const directAttempts: any[] = [];
    const sumRes = await directGw.executeTool('direct_calc', '{"a":1}', ctx, {
      model: new MockLanguageModelV1({
        doGenerate: async () => ({
          text: '{"a":1,"b":2}',
          finishReason: 'stop',
          usage: { promptTokens: 3, completionTokens: 3 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      maxModelRepairAttempts: 2,
      onRepairUsage: (u) => directRepairUsage.push(u),
      onRepairAttempt: (ev) => directAttempts.push(ev),
    });
    expect(sumRes).toBe(3);
    expect(directSpy).toHaveBeenCalledTimes(1);
    expect(directAttempts.some((a) => a.stage === 'model_reflection' && a.success)).toBe(true);
    expect(directRepairUsage[0].promptTokens).toBe(3);

    // 8. executeTool Stage-2 多轮失败重试 + 预算不足中断 + gateway null tools / non-string args / 未配置 capRegistry
    const plainGw = new ToolExecutionGateway(parser, directReg);
    await expect(
      plainGw.executeTool('direct_calc', '{"a":1}', ctx, {
        model: new MockLanguageModelV1({
          doGenerate: async () => ({
            text: '{"a":1}',
            finishReason: 'stop',
            usage: { promptTokens: Number.NaN as any, completionTokens: 2 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        }),
        maxModelRepairAttempts: 2,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    const nullToolsRes = await plainGw.createAiSdkToolCallRepair({
      model: wlModel,
      maxModelRepairAttempts: 1,
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'nt', toolName: 'x', args: { raw: 1 } as any },
      tools: undefined as any,
      parameterSchema: () => ({}),
      error: new InvalidToolArgumentsError({ toolName: 'x', toolArgs: '{}', cause: new Error('e') }),
    });
    expect(nullToolsRes).toBeNull();

    // 9. Codex 审查回归用例：
    // (a)直调 executeTool 异步校验 (.refine async) 等待期间触发 AbortSignal，校验返回后不得执行业务执行体
    const execAfterAbortSpy = vi.fn(async () => ({ ok: true }));
    const midAbortCtrl = new AbortController();
    const asyncAbortReg = new ServerToolRegistry();
    asyncAbortReg.registerTool(
      defineServerTool({
        name: 'async_refine_tool',
        label: '异步校验工具',
        description: '验证异步 refine 期间中止不执行',
        parameters: z
          .object({ id: z.string() })
          .refine(async () => {
            midAbortCtrl.abort('cancelled_during_async_validation');
            return true;
          }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: execAfterAbortSpy,
      }),
    );
    const asyncAbortGw = new ToolExecutionGateway(parser, asyncAbortReg, capRegistry);
    await expect(
      asyncAbortGw.executeTool('async_refine_tool', { id: '1' }, ctx, {
        abortSignal: midAbortCtrl.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError', message: 'cancelled_during_async_validation' });
    expect(execAfterAbortSpy).not.toHaveBeenCalled();

    // (b) Stage-2 修复模型（AI SDK 回调与直调 executeTool）遇到 AbortError / 网络失败时均先登记未知用量再上抛
    const aiSdkAbortUsages: any[] = [];
    const aiSdkAbortCtrl = new AbortController();
    const abortMidRepairModel = new MockLanguageModelV1({
      doGenerate: async () => {
        aiSdkAbortCtrl.abort('repair_aborted');
        const e = new Error('repair aborted');
        e.name = 'AbortError';
        throw e;
      },
    });
    await expect(
      asyncAbortGw.createAiSdkToolCallRepair({
        model: abortMidRepairModel,
        abortSignal: aiSdkAbortCtrl.signal,
        onRepairUsage: (u, m) => aiSdkAbortUsages.push({ u, m }),
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'ab_u', toolName: 'direct_calc', args: '{}' },
        tools: normalizeToolsForAiSdk({
          direct_calc: {
            description: 'd',
            parameters: { type: 'object', required: ['a'], properties: { a: { type: 'number' } } },
          },
        })!,
        parameterSchema: () => ({ type: 'object', required: ['a'], properties: { a: { type: 'number' } } }),
        error: new InvalidToolArgumentsError({ toolName: 'direct_calc', toolArgs: '{}', cause: new Error('e') }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(aiSdkAbortUsages).toHaveLength(1);
    expect(aiSdkAbortUsages[0].u.hasUnknownStep).toBe(true);

    const directAbortUsages: any[] = [];
    const directAbortCtrl = new AbortController();
    const directNetErrModel = new MockLanguageModelV1({
      doGenerate: async () => {
        directAbortCtrl.abort('direct_repair_abort');
        const e = new Error('direct aborted');
        e.name = 'AbortError';
        throw e;
      },
    });
    await expect(
      directGw.executeTool('direct_calc', '{"a":1}', ctx, {
        model: directNetErrModel,
        abortSignal: directAbortCtrl.signal,
        onRepairUsage: (u, m) => directAbortUsages.push({ u, m }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(directAbortUsages).toHaveLength(1);
    expect(directAbortUsages[0].u.hasUnknownStep).toBe(true);

    // (c) 通过公开 ServerToolManifest wireSchema 直接定义 preprocess 工具并打通 toAiSdkTools 与 executeTool
    const wireToolReg = new ServerToolRegistry();
    wireToolReg.registerTool(
      defineServerTool({
        name: 'wire_pre_direct',
        label: '线协议预处理工具',
        description: '测试 wireSchema 一等公民透传',
        parameters: z.preprocess(
          (val) => (typeof val === 'string' ? JSON.parse(val) : val),
          z.object({ count: z.number() }),
        ),
        wireSchema: z.string(),
        outputSchema: z.object({ doubled: z.number() }),
        execute: async ({ count }) => ({ doubled: count * 2 }),
      }),
    );
    const wireGw = new ToolExecutionGateway(parser, wireToolReg, capRegistry);
    expect(await wireGw.executeTool('wire_pre_direct', JSON.stringify('{"count":7}'), ctx)).toEqual({
      doubled: 14,
    });
    const sdkWireTools = wireToolReg.toAiSdkTools(ctx);
    expect(sdkWireTools.wire_pre_direct.parameters.validate('{"count":5}')).toEqual({
      success: true,
      value: { count: 5 },
    });

    // 10. Codex 二轮审查回归：共享 Zod 子 Schema DAG（含 post-refine）接入真实 streamText 修复闭环
    const sharedNum = z.string().transform((v) => Number(v));
    const dagReg = new ServerToolRegistry();
    const dagExecuted: any[] = [];
    dagReg.registerTool(
      defineServerTool({
        name: 'shared_dag_tool',
        label: '共享子 Schema DAG 工具',
        description: '验证共享 transform 子节点后的 post-refine 不漏检并成功进入 SinglePass 自愈',
        parameters: z.object({
          a: sharedNum,
          b: sharedNum.refine((n) => n > 0, 'b must be > 0'),
        }),
        outputSchema: z.object({ sum: z.number() }),
        execute: async (args) => {
          dagExecuted.push(args);
          return { sum: args.a + args.b };
        },
      }),
    );
    const dagModel = new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: 'dag_call_1',
              toolName: 'shared_dag_tool',
              args: '{"a":"2","b":"-5"}',
            });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"toolName":"shared_dag_tool","arguments":{"a":"2","b":"8"}}',
        finishReason: 'stop',
        usage: { promptTokens: 4, completionTokens: 4 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const dagStream = streamText({
      model: dagModel,
      tools: dagReg.toAiSdkTools(ctx),
      prompt: 'test shared dag repair',
      experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
        model: dagModel,
        maxModelRepairAttempts: 2,
      }),
    });
    for await (const _ of dagStream.fullStream) {
      // drain
    }
    expect(dagExecuted).toEqual([{ a: 2, b: 8 }]);

    // 11. Codex 三轮审查回归：真实 streamText Stage-1 与 Stage-2 慢速异步 refine/transform 期间取消，立即退出且业务执行 0 次
    for (const stageCase of ['stage1', 'stage2'] as const) {
      const slowExecSpy = vi.fn(async () => ({ done: true }));
      const slowAbortCtrl = new AbortController();
      const slowReg = new ServerToolRegistry();
      slowReg.registerTool(
        defineServerTool({
          name: 'slow_repair_abort_tool',
          label: '慢速校验可取消工具',
          description: '验证流式工具修复在等待异步 refine 期间被 Abort 立即中断，零执行',
          parameters: z
            .object({ count: z.number() })
            .transform((v) => ({ count: v.count }))
            .refine(async () => {
              await new Promise((r) => setTimeout(r, 80));
              return true;
            }),
          outputSchema: z.object({ done: z.boolean() }),
          execute: slowExecSpy,
        }),
      );

      const repairAttempts: any[] = [];
      const slowModel = new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({
                type: 'tool-call',
                toolCallType: 'function',
                toolCallId: `slow_call_${stageCase}`,
                toolName: stageCase === 'stage1' ? 'functions.slowRepairAbortTool' : 'slow_repair_abort_tool',
                args: stageCase === 'stage1' ? '{"count":5}' : '{"count":"bad"}',
              });
              c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 4, completionTokens: 2 } });
              c.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
        doGenerate: async () => ({
          text: '{"toolName":"slow_repair_abort_tool","arguments":{"count":5}}',
          finishReason: 'stop',
          usage: { promptTokens: 4, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });

      const slowStream = streamText({
        model: slowModel,
        tools: slowReg.toAiSdkTools(ctx),
        prompt: 'slow abort check',
        abortSignal: slowAbortCtrl.signal,
        experimental_repairToolCall: gateway.createAiSdkToolCallRepair({
          model: slowModel,
          abortSignal: slowAbortCtrl.signal,
          onRepairAttempt: (ev) => repairAttempts.push(ev),
        }),
      });
      setTimeout(() => slowAbortCtrl.abort(`cancel_in_${stageCase}`), 20);
      try {
        for await (const _ of slowStream.fullStream) {
          // drain
        }
      } catch {
        // abort propagated
      }
      await new Promise((r) => setTimeout(r, 90));
      expect(slowExecSpy).not.toHaveBeenCalled();
      expect(repairAttempts.some((a) => a.success)).toBe(false);
    }

    // (d) commitRepairedToolCall 在 onRepairAttempt 回调内触发 Abort 不提交槽位 + 直调慢校验 Abort + 直调反思网络错误记 unknown usage
    const cbAbortCtrl = new AbortController();
    const afterCommitSpy = vi.fn();
    await expect(
      gateway.createAiSdkToolCallRepair({
        abortSignal: cbAbortCtrl.signal,
        onRepairAttempt: () => cbAbortCtrl.abort('aborted_during_attempt_event'),
        onAfterSlotCommitted: afterCommitSpy,
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'cb_ab', toolName: 'functions.calcX', args: '{"n":1}' },
        tools: normalizeToolsForAiSdk({
          calcX: { description: 'x', parameters: { type: 'object', properties: { n: { type: 'number' } } } },
        })!,
        parameterSchema: () => ({ type: 'object', properties: { n: { type: 'number' } } }),
        error: new NoSuchToolError({ toolName: 'functions.calcX', availableTools: ['calcX'] }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(afterCommitSpy).not.toHaveBeenCalled();

    const directNetUsages: any[] = [];
    const directNetAttempts: any[] = [];
    const directSlowAbortCtrl = new AbortController();
    const directSlowSpy = vi.fn(async () => ({ ok: true }));
    const directSlowReg = new ServerToolRegistry();
    directSlowReg.registerTool(
      defineServerTool({
        name: 'direct_slow_tool',
        label: '直调慢校工具',
        description: '测试直调 awaitWithAbort',
        parameters: z.object({ a: z.number(), b: z.number() }).refine(async () => {
          await new Promise((r) => setTimeout(r, 80));
          return true;
        }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: directSlowSpy,
      }),
    );
    const directSlowGw = new ToolExecutionGateway(parser, directSlowReg, capRegistry);
    setTimeout(() => directSlowAbortCtrl.abort('direct_async_cancelled'), 15);
    await expect(
      directSlowGw.executeTool('direct_slow_tool', { a: 1, b: 2 }, ctx, { abortSignal: directSlowAbortCtrl.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(directSlowSpy).not.toHaveBeenCalled();

    await expect(
      directSlowGw.executeTool('direct_slow_tool', '{"a":1}', ctx, {
        model: new MockLanguageModelV1({
          doGenerate: async () => {
            throw new Error('network_502');
          },
        }),
        onRepairUsage: (u, m) => directNetUsages.push({ u, m }),
        onRepairAttempt: (ev) => directNetAttempts.push(ev),
      }),
    ).rejects.toThrow('network_502');
    expect(directNetUsages[0].u.hasUnknownStep).toBe(true);
    expect(directNetAttempts[0].reason).toBe('network_502');
  });

  it('ToolExecutionGateway: 100% 覆盖 Stage-2 与 Direct 边缘分支 (预算裁剪/异常用量/字段别名/Abort/HITL/格式化)', async () => {
    const parser = new RobustJsonParser();
    const capRegistry = new ModelCapabilityRegistryService();
    const registry = new ServerToolRegistry();
    const gateway = new ToolExecutionGateway(parser, registry, capRegistry);

    // 1. pre-aborted signal in createAiSdkToolCallRepair
    const preAbort = new AbortController();
    preAbort.abort('pre_aborted_repair');
    const repairFn = gateway.createAiSdkToolCallRepair({ abortSignal: preAbort.signal });
    await expect(
      repairFn({
        system: 'sys',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'tool-call', toolName: 'search_logs' },
              { type: 'custom_part' },
            ] as any,
          },
        ],
        toolCall: { toolCallType: 'function', toolCallId: 't_pre', toolName: 'calc', args: { num: 1 } },
        tools: {},
        parameterSchema: () => {
          throw new Error('schema_missing');
        },
        error: new NoSuchToolError({ toolName: 'calc', availableTools: [] }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 2. Multi-attempt repair: invalid JSON & proposal.args alias
    let repairStep = 0;
    const repairAttempts: any[] = [];
    const repairUsages: any[] = [];
    const mockRepairModel = new MockLanguageModelV1({
      doGenerate: async () => {
        repairStep += 1;
        if (repairStep === 1) {
          // Attempt 1: return invalid JSON -> triggers invalid_repair_json
          return {
            text: 'Not a JSON {{{{',
            finishReason: 'stop' as const,
            usage: { promptTokens: 10, completionTokens: 5 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        // Attempt 2: return proposal using proposal.args instead of proposal.arguments -> succeeds!
        return {
          text: JSON.stringify({ toolName: 'target_tool', args: { val: 100 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 16, completionTokens: 8 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });

    const targetToolSchema = {
      type: 'object',
      properties: { val: { type: 'number' } },
      required: ['val'],
    };
    const targetTools = normalizeToolsForAiSdk({
      target_tool: {
        description: 'Target tool for testing',
        parameters: targetToolSchema,
        execute: async (args: any) => args,
      },
    })!;

    const multiRepairRes = await gateway.createAiSdkToolCallRepair({
      model: mockRepairModel,
      maxModelRepairAttempts: 2,
      onRepairAttempt: (ev) => repairAttempts.push(ev),
      onRepairUsage: (u, meta) => repairUsages.push({ u, meta }),
    })({
      system: 'system prompt',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hello' },
            { type: 'tool-call', toolName: 'target_tool' },
          ] as any,
        },
      ],
      toolCall: {
        toolCallType: 'function',
        toolCallId: 'c_multi',
        toolName: 'target_tool',
        args: 'invalid_raw',
      },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({
        toolName: 'target_tool',
        toolArgs: 'invalid_raw',
        cause: new Error('Bad json'),
      }),
    });

    expect(multiRepairRes).toBeDefined();
    expect(repairAttempts.some((a) => a.reason === 'invalid_repair_json')).toBe(true);
    expect(repairAttempts.some((a) => a.success === true)).toBe(true);

    // 2b. Whitelist & missing arguments envelope
    let repairStepB = 0;
    const repairAttemptsB: any[] = [];
    const mockRepairModelB = new MockLanguageModelV1({
      doGenerate: async () => {
        repairStepB += 1;
        if (repairStepB === 1) {
          // Attempt 1: outside whitelist
          return {
            text: JSON.stringify({ toolName: 'forbidden_tool', arguments: {} }),
            finishReason: 'stop' as const,
            usage: { promptTokens: 12, completionTokens: 6 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        if (repairStepB === 2) {
          // Attempt 2: missing arguments envelope
          return {
            text: JSON.stringify({ toolName: 'target_tool' }),
            finishReason: 'stop' as const,
            usage: { promptTokens: 14, completionTokens: 7 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: JSON.stringify({ toolName: 'target_tool', arguments: { val: 200 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 16, completionTokens: 8 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });

    const multiRepairResB = await gateway.createAiSdkToolCallRepair({
      model: mockRepairModelB,
      maxModelRepairAttempts: 3,
      onRepairAttempt: (ev) => repairAttemptsB.push(ev),
    })({
      system: 'system prompt',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_multi_b', toolName: 'target_tool', args: 'invalid' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: 'invalid', cause: new Error('Bad') }),
    });
    expect(multiRepairResB).toBeDefined();
    expect(repairAttemptsB.some((a) => a.reason === 'tool_outside_whitelist')).toBe(true);
    expect(repairAttemptsB.some((a) => a.reason === 'missing_arguments_envelope')).toBe(true);
    expect(repairAttemptsB.some((a) => a.success === true)).toBe(true);

    // 3. Repair generateText throwing error with complete usage
    const errUsageAttempts: any[] = [];
    const errUsages: any[] = [];
    const errModel = new MockLanguageModelV1({
      doGenerate: async () => {
        const err: any = new Error('Upstream overloaded');
        err.usage = { promptTokens: 25, completionTokens: 10 };
        throw err;
      },
    });
    const errRepairRes = await gateway.createAiSdkToolCallRepair({
      model: errModel,
      maxModelRepairAttempts: 1,
      onRepairAttempt: (ev) => errUsageAttempts.push(ev),
      onRepairUsage: (u, meta) => errUsages.push({ u, meta }),
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_err', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(errRepairRes).toBeNull();
    expect(errUsages[0].u.promptTokens).toBe(25);
    expect(errUsageAttempts.find((a) => a.stage === 'model_reflection')?.reason).toBe('Upstream overloaded');

    // 4. Abort between generateText and JSON parse in reflection loop
    const postGenAbortCtrl = new AbortController();
    const abortAfterGenModel = new MockLanguageModelV1({
      doGenerate: async () => {
        postGenAbortCtrl.abort('aborted_after_generate');
        return {
          text: JSON.stringify({ toolName: 'target_tool', arguments: { val: 1 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    await expect(
      gateway.createAiSdkToolCallRepair({
        model: abortAfterGenModel,
        abortSignal: postGenAbortCtrl.signal,
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'c_post_ab', toolName: 'target_tool', args: '{}' },
        tools: targetTools,
        parameterSchema: () => targetToolSchema as any,
        error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 5. Budget exceed compaction: round 1 fails, round 2 budget not allowed with length > 1
    let budgetStep = 0;
    const budgetCompactionModel = new MockLanguageModelV1({
      doGenerate: async () => {
        budgetStep += 1;
        return {
          text: 'invalid json {{{{',
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const mockBudgetCapRegistry = {
      validateTaskCapability: vi.fn((modelId: string) => {
        if (budgetStep >= 1) {
          throw new Error('exceeded_input_tokens');
        }
        return { effectiveMaxTokens: 500 };
      }),
    } as any;
    const budgetCompactionGw = new ToolExecutionGateway(parser, registry, mockBudgetCapRegistry);
    const budgetRes = await budgetCompactionGw.createAiSdkToolCallRepair({
      model: budgetCompactionModel,
      modelId: 'test-model',
      maxModelRepairAttempts: 3,
    })({
      system: 's',
      messages: [{ role: 'user', content: 'test msg' }],
      toolCall: { toolCallType: 'function', toolCallId: 'c_bg', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(budgetRes).toBeNull();

    // 5b. Loop abort at start of attempt 2 (L276)
    const loopAbortCtrl = new AbortController();
    await expect(
      gateway.createAiSdkToolCallRepair({
        model: new MockLanguageModelV1({
          doGenerate: async () => ({
            text: 'invalid json {{{{',
            finishReason: 'stop' as const,
            usage: { promptTokens: 5, completionTokens: 5 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        }),
        maxModelRepairAttempts: 2,
        abortSignal: loopAbortCtrl.signal,
        onRepairAttempt: (ev) => {
          if (ev.attempt === 1) loopAbortCtrl.abort('aborted_before_attempt_2');
        },
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'c_loop_ab', toolName: 'target_tool', args: '{}' },
        tools: targetTools,
        parameterSchema: () => targetToolSchema as any,
        error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 5c. Proposal without toolName fallback to toolCall.toolName (L401) and unknown fallback to '' (L402)
    const noToolNameModel = new MockLanguageModelV1({
      doGenerate: async () => ({
        text: JSON.stringify({ arguments: { val: 42 } }),
        finishReason: 'stop' as const,
        usage: { promptTokens: 5, completionTokens: 5 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const noToolNameRes = await gateway.createAiSdkToolCallRepair({
      model: noToolNameModel,
      maxModelRepairAttempts: 1,
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_no_tn', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(noToolNameRes).toBeDefined();
    expect(noToolNameRes?.toolName).toBe('target_tool');

    // Unknown toolCall.toolName with no proposal.toolName -> resolves to '' and triggers tool_outside_whitelist
    const unknownToolAttempts: any[] = [];
    await gateway.createAiSdkToolCallRepair({
      model: noToolNameModel,
      maxModelRepairAttempts: 1,
      onRepairAttempt: (ev) => unknownToolAttempts.push(ev),
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_unk', toolName: 'unknown_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new NoSuchToolError({ toolName: 'unknown_tool', availableTools: ['target_tool'] }),
    });
    expect(unknownToolAttempts.some((a) => a.reason === 'tool_outside_whitelist')).toBe(true);

    // 5d. parameterSchema throws & falls back to AiSdkSchema jsonSchema (L144, L248)
    const aiSdkTools = {
      ai_sdk_tool: {
        description: 'ai sdk tool',
        parameters: jsonSchema({ type: 'object', properties: { num: { type: 'number' } } }),
        execute: async () => {},
      },
    };
    const schemaFallbackAttempts: any[] = [];
    await gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({
        doGenerate: async () => ({
          text: JSON.stringify({ toolName: 'ai_sdk_tool', arguments: { num: 99 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
      maxModelRepairAttempts: 1,
      onRepairAttempt: (ev) => schemaFallbackAttempts.push(ev),
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_ai_sdk', toolName: 'ai_sdk_tool', args: '{}' },
      tools: aiSdkTools as any,
      parameterSchema: () => {
        throw new Error('param_schema_boom');
      },
      error: new InvalidToolArgumentsError({ toolName: 'ai_sdk_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(schemaFallbackAttempts.some((a) => a.success === true)).toBe(true);

    // 6. Direct execution: HUMAN_ONLY tool with label
    const directReg = new ServerToolRegistry();
    directReg.registerTool(
      defineServerTool({
        name: 'labeled_human_tool',
        label: '人工专属工具',
        description: 'Human only tool',
        parameters: z.object({}),
        outputSchema: z.object({}),
        executionMode: ExecutionMode.HUMAN_ONLY,
        execute: vi.fn(),
      }),
    );
    const directGw = new ToolExecutionGateway(parser, directReg, capRegistry);
    await expect(
      directGw.executeTool('labeled_human_tool', {}, { ...ctx, permissions: undefined }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_ONLY_ACTION,
      details: expect.objectContaining({
        manualActionGuide: expect.stringContaining('人工专属工具'),
      }),
    });

    // 7. Direct execution: HITL_CONFIRM with membershipId & direct repair branches
    const mockActionTicketService = {
      preVerifyTicketWithoutArgs: vi.fn(),
      preVerifyTicket: vi.fn(),
      verifyAndConsumeTicket: vi.fn(async () => ({ valid: true, payload: {} })),
    };
    const hitlReg = new ServerToolRegistry(undefined, mockActionTicketService as any);
    hitlReg.registerTool(
      defineServerTool({
        name: 'hitl_tool',
        label: 'HITL Tool',
        description: 'Requires confirmation',
        parameters: z.object({ amount: z.number().positive() }),
        outputSchema: z.object({ success: z.boolean() }),
        executionMode: ExecutionMode.HITL_CONFIRM,
        execute: async () => ({ success: true }),
      }),
    );
    const hitlGw = new ToolExecutionGateway(parser, hitlReg, capRegistry, mockActionTicketService as any);

    // Missing actionTicket
    await expect(
      hitlGw.executeTool('hitl_tool', { amount: 10 }, { ...ctx, actionTicket: undefined }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED });

    // With actionTicket and membershipId in extra
    const hitlRes = await hitlGw.executeTool(
      'hitl_tool',
      { amount: 100 },
      {
        ...ctx,
        actionTicket: 'ticket_123',
        extra: { rawContext: { user: { membershipId: 'membership_xyz' } } },
      },
    );
    expect(hitlRes).toEqual({ success: true });
    expect(mockActionTicketService.preVerifyTicketWithoutArgs).toHaveBeenCalledWith(
      'ticket_123',
      expect.objectContaining({ memberId: 'membership_xyz' }),
    );
    expect(mockActionTicketService.preVerifyTicket).toHaveBeenCalledWith(
      'ticket_123',
      expect.objectContaining({ memberId: 'membership_xyz', args: { amount: 100 } }),
    );

    // 8. Direct execution: repairMaxTokens > 0, safeParseAsync failure, and complete error usage
    const directRepairReg = new ServerToolRegistry();
    directRepairReg.registerTool(
      defineServerTool({
        name: 'refined_direct_tool',
        label: '精修直调工具',
        description: 'Tool with refine',
        parameters: z.object({ count: z.number() }).refine((val) => val.count > 0, {
          message: 'Count must be positive',
        }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
    const directRepairGw = new ToolExecutionGateway(parser, directRepairReg, capRegistry);

    // Direct repair error with complete usage
    const directUsages: any[] = [];
    const directErrModel = new MockLanguageModelV1({
      doGenerate: async () => {
        const err: any = new Error('Direct repair model failure');
        err.usage = { promptTokens: 30, completionTokens: 15 };
        throw err;
      },
    });
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: directErrModel,
          repairMaxTokens: 500,
          maxModelRepairAttempts: 1,
          onRepairUsage: (u) => directUsages.push(u),
        },
      ),
    ).rejects.toThrow('Direct repair model failure');
    expect(directUsages.length).toBe(1);
    expect(directUsages[0].promptTokens).toBe(30);

    // Direct repair with budget not allowed -> breaks immediately and throws validation failed
    const disallowCapRegistry = {
      resolveCapability: vi.fn(() => ({ maxInputTokens: 5, effectiveMaxTokens: 10 })),
    } as any;
    const directDisallowGw = new ToolExecutionGateway(parser, directRepairReg, disallowCapRegistry);
    await expect(
      directDisallowGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => ({
              text: '{}',
              finishReason: 'stop' as const,
              usage: { promptTokens: 5, completionTokens: 5 },
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          }),
          modelId: 'disallowed-model',
          maxModelRepairAttempts: 1,
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    // 8b. SafeParseAsync failure inside tryValidateSinglePass with wireSchema & preprocess (L600)
    const preprocessFailReg = new ServerToolRegistry();
    preprocessFailReg.registerTool(
      defineServerTool({
        name: 'preprocess_fail_tool',
        label: 'Preprocess Fail Tool',
        description: 'desc',
        wireSchema: z.object({ x: z.number() }),
        parameters: z.preprocess((val) => val, z.object({ x: z.number().max(5) })),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
    const preprocessFailGw = new ToolExecutionGateway(parser, preprocessFailReg, capRegistry);
    await expect(
      preprocessFailGw.executeTool('preprocess_fail_tool', { x: 10 }, ctx),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    // 8c. Direct repair loop abort at line 622
    let validationDone = false;
    const abortToolReg = new ServerToolRegistry();
    abortToolReg.registerTool(
      defineServerTool({
        name: 'abort_loop_tool',
        label: 'Abort Loop Tool',
        description: 'desc',
        parameters: z.object({ count: z.number() }).refine((val) => {
          queueMicrotask(() => {
            validationDone = true;
          });
          return false;
        }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
    const abortGw = new ToolExecutionGateway(parser, abortToolReg, capRegistry);
    const loopSignal = {
      get aborted() {
        return validationDone;
      },
      reason: 'direct_loop_abort_check',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as any;
    await expect(
      abortGw.executeTool(
        'abort_loop_tool',
        { count: -1 },
        ctx,
        {
          abortSignal: loopSignal,
          maxModelRepairAttempts: 2,
          model: new MockLanguageModelV1({ doGenerate: async () => ({ text: '{}' } as any) }),
        },
      ),
    ).rejects.toMatchObject({ message: 'direct_loop_abort_check' });

    // 8d. Direct repair abort after generateText (L681)
    const directPostGenAbort = new AbortController();
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => {
              directPostGenAbort.abort('direct_post_gen_abort');
              return {
                text: JSON.stringify({ count: 10 }),
                finishReason: 'stop' as const,
                usage: { promptTokens: 5, completionTokens: 5 },
                rawCall: { rawPrompt: null, rawSettings: {} },
              };
            },
          }),
          maxModelRepairAttempts: 1,
          abortSignal: directPostGenAbort.signal,
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 8e. Truncate recent messages edge cases (part type fallback & non-array content)
    const complexMsgRepair = gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({
        doGenerate: async () => ({
          text: JSON.stringify({ toolName: 'target_tool', arguments: { val: 1 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
      maxModelRepairAttempts: 1,
    });
    const complexMsgRes = await complexMsgRepair({
      system: 's',
      messages: [
        {
          role: 'user',
          content: [
            { type: undefined as any },
            { type: 'tool-call', toolName: 'test' },
          ] as any,
        },
        {
          role: 'assistant',
          content: { complex: 'object' } as any,
        },
      ],
      toolCall: { toolCallType: 'function', toolCallId: 'c_cx', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(complexMsgRes).toBeDefined();

    // 8f. Object toolCall.args & undefined role in messages & fallback schema
    const objArgsRepair = gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({
        doGenerate: async () => ({
          text: JSON.stringify({ toolName: 'target_tool', arguments: { val: 2 } }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
      maxModelRepairAttempts: 1,
    });
    const objArgsRes = await objArgsRepair({
      system: 's',
      messages: [{ role: undefined as any, content: undefined as any }],
      toolCall: { toolCallType: 'function', toolCallId: 'c_obj', toolName: 'target_tool', args: { val: -1 } },
      tools: {
        target_tool: {
          description: 'target tool',
          parameters: jsonSchema({ type: 'object', properties: { val: { type: 'number', minimum: 0 } }, required: ['val'] }),
          execute: async () => {},
        },
      },
      parameterSchema: () => {
        throw new Error('schema_err');
      },
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('') }),
    });
    expect(objArgsRes).toBeDefined();

    // 8g. Direct tool with rawArgs as object and HITL memberId fallback to ctx.userId
    const hitlNoExtraRes = await hitlGw.executeTool(
      'hitl_tool',
      { amount: 50 },
      { ...ctx, extra: undefined, actionTicket: 't_user' },
    );
    expect(hitlNoExtraRes).toEqual({ success: true });
    expect(mockActionTicketService.preVerifyTicket).toHaveBeenCalledWith(
      't_user',
      expect.objectContaining({ memberId: ctx.userId }),
    );

    // 8i. Error message fallbacks and abort reasons
    const rawErrAttempts: any[] = [];
    const abortDuringGenCtrl = new AbortController();
    const rawErrModel = new MockLanguageModelV1({
      doGenerate: async () => {
        abortDuringGenCtrl.abort('aborted_inside_doGenerate');
        throw new Error('normal_error_during_abort');
      },
    });
    const noMsgError = new NoSuchToolError({ toolName: 'target_tool', availableTools: ['target_tool'] });
    Object.defineProperty(noMsgError, 'message', { value: '' });

    await expect(
      gateway.createAiSdkToolCallRepair({
        model: rawErrModel,
        abortSignal: abortDuringGenCtrl.signal,
        maxModelRepairAttempts: 1,
        onRepairAttempt: (ev) => rawErrAttempts.push(ev),
      })({
        system: 's',
        messages: [],
        toolCall: { toolCallType: 'function', toolCallId: 'c_raw_err', toolName: 'target_tool', args: '{}' },
        tools: targetTools,
        parameterSchema: () => targetToolSchema as any,
        error: noMsgError,
      }),
    ).rejects.toThrow('normal_error_during_abort');
    expect(rawErrAttempts.some((a) => a.reason === 'aborted')).toBe(true);

    // AiSdk tool repair with raw string error thrown (non-Error branch)
    const rawStringAisdkAttempts: any[] = [];
    const rawStringAisdkRes = await gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({
        doGenerate: async () => {
          throw 'raw_string_aisdk_error';
        },
      }),
      maxModelRepairAttempts: 1,
      onRepairAttempt: (ev) => rawStringAisdkAttempts.push(ev),
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_raw_str', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
    expect(rawStringAisdkRes).toBeNull();
    expect(rawStringAisdkAttempts.some((a) => a.reason === 'raw_string_aisdk_error')).toBe(true);

    // Abort error in direct tool repair & raw string error in direct tool repair
    const directAbortAttempts: any[] = [];
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => {
              throw 'raw_string_direct_error';
            },
          }),
          maxModelRepairAttempts: 1,
          onRepairAttempt: (ev) => directAbortAttempts.push(ev),
        },
      ),
    ).rejects.toBe('raw_string_direct_error');
    expect(directAbortAttempts.some((a) => a.reason === 'raw_string_direct_error')).toBe(true);

    // Direct tool throws standard Error (covers genErr instanceof Error branch at L660)
    const directErrorAttempts: any[] = [];
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => {
              throw new Error('direct_model_overloaded');
            },
          }),
          maxModelRepairAttempts: 1,
          onRepairAttempt: (ev) => directErrorAttempts.push(ev),
        },
      ),
    ).rejects.toThrow('direct_model_overloaded');
    expect(directErrorAttempts.some((a) => a.reason === 'direct_model_overloaded')).toBe(true);

    // Direct tool abort during normal error
    const directAbortGenCtrl = new AbortController();
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => {
              directAbortGenCtrl.abort('direct_aborted_during_generate');
              throw new Error('direct_normal_err');
            },
          }),
          abortSignal: directAbortGenCtrl.signal,
          maxModelRepairAttempts: 1,
          onRepairAttempt: (ev) => directAbortAttempts.push(ev),
        },
      ),
    ).rejects.toThrow('direct_normal_err');
    expect(directAbortAttempts.some((a) => a.reason === 'aborted')).toBe(true);

    // String budget error in capability registry
    const strBudgetCapRegistry = {
      validateTaskCapability: vi.fn(() => {
        throw 'string_budget_error';
      }),
    } as any;
    const strBudgetGw = new ToolExecutionGateway(parser, registry, strBudgetCapRegistry);
    await strBudgetGw.createAiSdkToolCallRepair({
      model: mockRepairModel,
      modelId: 'str-budget-model',
      maxModelRepairAttempts: 1,
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_sb', toolName: 'target_tool', args: '{}' },
      tools: targetTools,
      parameterSchema: () => targetToolSchema as any,
      error: new InvalidToolArgumentsError({ toolName: 'target_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });

    // 9. Direct execution abort right after repair succeeds (L719)
    const directSuccessAbortCtrl = new AbortController();
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: -1 },
        ctx,
        {
          model: new MockLanguageModelV1({
            doGenerate: async () => ({
              text: JSON.stringify({ count: 88 }),
              finishReason: 'stop' as const,
              usage: { promptTokens: 5, completionTokens: 5 },
              rawCall: { rawPrompt: null, rawSettings: {} },
            }),
          }),
          maxModelRepairAttempts: 1,
          abortSignal: directSuccessAbortCtrl.signal,
          onRepairAttempt: (ev) => {
            if (ev.success) directSuccessAbortCtrl.abort('abort_after_repair_success');
          },
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 9. Direct execution abort between validation and tool execution
    const directPreExecAbort = new AbortController();
    await expect(
      directRepairGw.executeTool(
        'refined_direct_tool',
        { count: 5 },
        ctx,
        {
          abortSignal: directPreExecAbort.signal,
          repairMaxTokens: 300,
        },
      ),
    ).resolves.toEqual({ ok: true });

    // 10. Direct execution abort in tryValidateSinglePass after preValidateStructural
    const abortDuringValidateCtrl = new AbortController();
    const slowValidateReg = new ServerToolRegistry();
    slowValidateReg.registerTool(
      defineServerTool({
        name: 'slow_refine_tool',
        label: '慢速精炼工具',
        description: 'tool',
        parameters: z.object({ x: z.number() }).refine(async () => {
          abortDuringValidateCtrl.abort('aborted_during_safe_parse');
          return true;
        }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    );
    const slowValidateGw = new ToolExecutionGateway(parser, slowValidateReg, capRegistry);
    await expect(
      slowValidateGw.executeTool('slow_refine_tool', { x: 1 }, ctx, {
        abortSignal: abortDuringValidateCtrl.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 11. formatDiagnosticsInline, formatToolFailurePrompt, and resolveUniqueCanonicalToolName edge cases
    expect(formatDiagnosticsInline([])).toBe('Unknown validation failure');
    expect(formatDiagnosticsInline([{ path: 'param', message: 'is required' }])).toBe('[param]: is required');
    const noSuchErr = new NoSuchToolError({ toolName: 'ghost_tool' });
    expect(formatToolFailurePrompt(noSuchErr, [])).toBe(noSuchErr.message);
    const invalidArgsErr = new InvalidToolArgumentsError({ toolName: 't', toolArgs: '{}', cause: new Error('Bad') });
    expect(formatToolFailurePrompt(invalidArgsErr, [{ path: 'p', message: 'err' }])).toBe('- [p]: err');
    expect(resolveUniqueCanonicalToolName('', ['a', 'b'])).toBeUndefined();

    // 12. parameterSchema throws & non-AiSdkSchema fallback (L144 branch)
    const nonAiSdkTools = {
      plain_tool: {
        description: 'plain tool',
        parameters: {} as any,
        execute: async () => {},
      },
    };
    await gateway.createAiSdkToolCallRepair({
      model: new MockLanguageModelV1({
        doGenerate: async () => ({
          text: JSON.stringify({ toolName: 'plain_tool', arguments: {} }),
          finishReason: 'stop' as const,
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
      maxModelRepairAttempts: 1,
    })({
      system: 's',
      messages: [],
      toolCall: { toolCallType: 'function', toolCallId: 'c_plain', toolName: 'plain_tool', args: '{}' },
      tools: nonAiSdkTools as any,
      parameterSchema: () => {
        throw new Error('boom');
      },
      error: new InvalidToolArgumentsError({ toolName: 'plain_tool', toolArgs: '{}', cause: new Error('Bad') }),
    });
  });
});
