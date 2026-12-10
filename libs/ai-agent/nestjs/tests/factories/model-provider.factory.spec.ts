import { describe, it, expect, vi } from 'vitest';
import { streamText, tool, jsonSchema } from 'ai';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { ModelProviderFactory } from '../../src/factories/model-provider.factory';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import type { AiModelModuleOptions } from '../../src/tokens/ai-model.tokens';

describe('ModelProviderFactory (TC-NEST-PROV-01 ~ TC-NEST-PROV-04)', () => {
  const capabilityRegistry = new ModelCapabilityRegistryService();

  it('TC-NEST-PROV-01: DeepSeek 空工具定义拦截清洗 (真实 streamText 调用链路)', async () => {
    let capturedBody: any = null;

    const mockFetch = vi.fn(async (_url: any, init?: any) => {
      if (init?.body) {
        capturedBody = JSON.parse(init.body);
      }
      return new Response(
        'data: {"id":"1","choices":[{"delta":{"content":"pong"}}]}\n\ndata: [DONE]\n\n',
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    });

    const factory = new ModelProviderFactory(undefined, capabilityRegistry);
    const model = factory.getModel('deepseek-chat', {
      apiKey: 'sk-test-key-empty-tools',
      customFetch: mockFetch as any,
    });

    // 1. 传入空工具配置：tools: {}
    const result1 = streamText({
      model,
      tools: {},
      messages: [{ role: 'user', content: 'hi' }],
    });

    // 消费流以触发 fetch
    for await (const _part of result1.textStream) {
      // consume
    }

    expect(capturedBody).not.toBeNull();
    // 底层 HTTP 请求体中绝对不包含 "tools" 属性键 (既不是 tools: [] 也不是 tools: null)
    expect(capturedBody).not.toHaveProperty('tools');
    expect(capturedBody).not.toHaveProperty('tool_choice');

    // 2. 传入非空工具配置时，正常保留 tools 数组
    const validTool = tool({
      description: 'Get weather',
      parameters: jsonSchema({
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      }),
    });

    const result2 = streamText({
      model,
      tools: {
        getWeather: validTool,
      },
      messages: [{ role: 'user', content: 'what is the weather' }],
    });

    for await (const _part of result2.textStream) {
      // consume
    }

    expect(capturedBody).toHaveProperty('tools');
    expect(Array.isArray(capturedBody.tools)).toBe(true);
    expect(capturedBody.tools.length).toBe(1);
    expect(capturedBody.tools[0].function.name).toBe('getWeather');
  });

  it('TC-NEST-PROV-02: DeepSeek-R1 推理模型冲突参数自动屏蔽 (真实 streamText 调用链路)', async () => {
    let capturedBody: any = null;

    const mockFetch = vi.fn(async (_url: any, init?: any) => {
      if (init?.body) {
        capturedBody = JSON.parse(init.body);
      }
      return new Response(
        'data: {"id":"1","choices":[{"delta":{"content":"reasoning done"}}]}\n\ndata: [DONE]\n\n',
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    });

    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    // 1. 调用 deepseek-reasoner 推理模型，传入 temperature 与 top_p
    const reasonerModel = factory.getModel('deepseek-reasoner', {
      apiKey: 'sk-test-reasoner',
      customFetch: mockFetch as any,
    });

    const result1 = streamText({
      model: reasonerModel,
      temperature: 0.7,
      topP: 0.95,
      presencePenalty: 0.5,
      frequencyPenalty: 0.5,
      messages: [{ role: 'user', content: 'solve math problem' }],
    });

    for await (const _part of result1.textStream) {
      // consume
    }

    expect(capturedBody).not.toBeNull();
    // 推理模型下发给上游 API 时，冲突参数被自动屏蔽剔除
    expect(capturedBody).not.toHaveProperty('temperature');
    expect(capturedBody).not.toHaveProperty('top_p');
    expect(capturedBody).not.toHaveProperty('presence_penalty');
    expect(capturedBody).not.toHaveProperty('frequency_penalty');

    // 2. 调用通用模型 deepseek-chat，相同参数正常保留
    const chatModel = factory.getModel('deepseek-chat', {
      apiKey: 'sk-test-chat',
      customFetch: mockFetch as any,
    });

    const result2 = streamText({
      model: chatModel,
      temperature: 0.7,
      topP: 0.95,
      messages: [{ role: 'user', content: 'hello' }],
    });

    for await (const _part of result2.textStream) {
      // consume
    }

    expect(capturedBody).toHaveProperty('temperature');
    expect(capturedBody.temperature).toBe(0.7);
    expect(capturedBody).toHaveProperty('top_p');
    expect(capturedBody.top_p).toBe(0.95);
  });

  it('TC-NEST-PROV-03: Provider 缓存键凭据安全摘要与单变量严格隔离 (5 组单变量对照)', () => {
    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    // 组 A (基准)
    const fixtureA = {
      tenantId: 'T1',
      providerId: 'deepseek-official',
      apiKey: 'sk-abc1234567890def',
      organization: 'org-1',
      headers: { 'x-trace': '1' },
      endpoint: 'https://api.deepseek.com',
    };

    // 组 B (仅更换密钥，前缀后缀一致以模拟脱敏串相同)
    const fixtureB = {
      ...fixtureA,
      apiKey: 'sk-abc9999999990def',
    };

    // 组 C (仅更换组织)
    const fixtureC = {
      ...fixtureA,
      organization: 'org-2',
    };

    // 组 D (仅更换请求头)
    const fixtureD = {
      ...fixtureA,
      headers: { 'x-trace': '2' },
    };

    // 组 E (仅更换租户)
    const fixtureE = {
      ...fixtureA,
      tenantId: 'T2',
    };

    const keyA = factory.computeCacheKey(fixtureA);
    const keyB = factory.computeCacheKey(fixtureB);
    const keyC = factory.computeCacheKey(fixtureC);
    const keyD = factory.computeCacheKey(fixtureD);
    const keyE = factory.computeCacheKey(fixtureE);

    // 断言 5 组缓存键两两互不相同
    const allKeys = [keyA, keyB, keyC, keyD, keyE];
    const uniqueKeys = new Set(allKeys);
    expect(uniqueKeys.size).toBe(5);

    // 获取 Provider 实例
    const provA = factory.getProvider(
      { providerId: fixtureA.providerId, provider: 'deepseek', apiKey: fixtureA.apiKey, baseURL: fixtureA.endpoint, organization: fixtureA.organization, headers: fixtureA.headers },
      fixtureA.tenantId,
    );
    const provB = factory.getProvider(
      { providerId: fixtureB.providerId, provider: 'deepseek', apiKey: fixtureB.apiKey, baseURL: fixtureB.endpoint, organization: fixtureB.organization, headers: fixtureB.headers },
      fixtureB.tenantId,
    );
    const provC = factory.getProvider(
      { providerId: fixtureC.providerId, provider: 'deepseek', apiKey: fixtureC.apiKey, baseURL: fixtureC.endpoint, organization: fixtureC.organization, headers: fixtureC.headers },
      fixtureC.tenantId,
    );
    const provD = factory.getProvider(
      { providerId: fixtureD.providerId, provider: 'deepseek', apiKey: fixtureD.apiKey, baseURL: fixtureD.endpoint, organization: fixtureD.organization, headers: fixtureD.headers },
      fixtureD.tenantId,
    );
    const provE = factory.getProvider(
      { providerId: fixtureE.providerId, provider: 'deepseek', apiKey: fixtureE.apiKey, baseURL: fixtureE.endpoint, organization: fixtureE.organization, headers: fixtureE.headers },
      fixtureE.tenantId,
    );

    // 断言 5 个 Provider 客户端物理引用互不相等
    expect(provA).not.toBe(provB);
    expect(provA).not.toBe(provC);
    expect(provA).not.toBe(provD);
    expect(provA).not.toBe(provE);
    expect(provB).not.toBe(provC);

    // 相同参数重复调用组 A，断言命中缓存并返回 100% 相同物理引用
    const provA2 = factory.getProvider(
      { providerId: fixtureA.providerId, provider: 'deepseek', apiKey: fixtureA.apiKey, baseURL: fixtureA.endpoint, organization: fixtureA.organization, headers: fixtureA.headers },
      fixtureA.tenantId,
    );
    expect(provA2).toBe(provA);
  });

  it('TC-NEST-PROV-04: OpenAI 兼容端点适配 (DashScope, Ollama 等驱动装配)', () => {
    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    const dashscopeConfig = {
      providerId: 'dashscope-proxy',
      provider: 'dashscope' as const,
      apiKey: 'sk-dashscope-secret',
      baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      headers: { 'x-dashscope-mode': 'standard' },
    };

    const prov = factory.getProvider(dashscopeConfig, 'tenant-corp');
    expect(prov).toBeDefined();
    expect(typeof prov).toBe('function');

    const modelInstance = prov('qwen-max');
    expect(modelInstance).toBeDefined();
    expect(modelInstance.modelId).toBe('qwen-max');
  });

  it('TC-NEST-PROV-05: 兼容现有 AiAgentModelFactory 接口 (createModel 与 clearCache)', () => {
    const factory = new ModelProviderFactory(
      {
        defaultModelId: 'gpt-4o',
        providers: [
          { providerId: 'openai-direct', provider: 'openai', apiKey: 'sk-test-openai' },
          { providerId: 'deepseek-official', provider: 'deepseek', apiKey: 'sk-test-deepseek' },
        ],
      },
      capabilityRegistry,
    );

    // 1. 传入空 body，使用 defaultModelId
    const m1 = factory.createModel({}, { tenantId: 'tenant-1' });
    expect(m1).toBeDefined();
    expect(m1.modelId).toBe('gpt-4o');

    // 2. 传入自定义 modelId
    const m2 = factory.createModel({ modelId: 'deepseek-chat' });
    expect(m2).toBeDefined();
    expect(m2.modelId).toBe('deepseek-chat');

    // 3. 传入 model 别名字段
    const m3 = factory.createModel({ model: 'deepseek-reasoner' });
    expect(m3).toBeDefined();
    expect(m3.modelId).toBe('deepseek-reasoner');

    // 3.1 传入 providerId
    const m4 = factory.createModel({ modelId: 'gpt-4o', providerId: 'openai-direct' });
    expect(m4).toBeDefined();
    expect(m4.modelId).toBe('gpt-4o');

    // 4. 清理缓存后重新获取
    const prov1 = factory.getProvider({ providerId: 'p-1', provider: 'deepseek', apiKey: 'sk-1' }, 't-1');
    factory.clearCache();
    const prov2 = factory.getProvider({ providerId: 'p-1', provider: 'deepseek', apiKey: 'sk-1' }, 't-1');
    expect(prov1).not.toBe(prov2);
  });

  it('TC-NEST-PROV-06: 覆盖预设配置合并、非 JSON 报文清洗与全局 Fetch 降级分支', async () => {
    const factory = new ModelProviderFactory(
      {
        providers: [
          {
            providerId: 'deepseek-official',
            provider: 'deepseek',
            apiKey: 'sk-preset-key',
            baseURL: 'https://preset.api',
            organization: 'preset-org',
            headers: { 'x-preset': '1' },
            timeoutMs: 8000,
          },
        ],
        defaultTimeoutMs: 15000,
      },
      capabilityRegistry,
    );

    // 1. 命中 matchedOption 各种属性合并
    const m1 = factory.getModel('deepseek-chat', {
      timeoutMs: 9000,
      headers: { 'x-tenant': 'tenant-header' },
    });
    expect(m1).toBeDefined();

    // 2. 验证非 JSON 报文经过 sanitizingFetch 原样放行
    const customFetch = vi.fn().mockResolvedValue(new Response('ok'));
    const prov = factory.getProvider(
      { providerId: 'deepseek-official', provider: 'deepseek', apiKey: 'sk-1' },
      't-non-json',
      customFetch,
    );
    expect(prov).toBeDefined();
    // 触发内部 fetch
    const sanitizingFetch = (factory as any).createSanitizingFetch(customFetch);
    await sanitizingFetch('https://api.test', {
      method: 'POST',
      body: 'plain non json text',
    });
    expect(customFetch).toHaveBeenCalledWith(
      'https://api.test',
      expect.objectContaining({ body: 'plain non json text' }),
    );

    // 3. 验证无 customFetch 时降级为 globalThis.fetch
    const defaultFetch = (factory as any).createSanitizingFetch();
    expect(defaultFetch).toBeDefined();
  });

  it('TC-NEST-PROV-07: 环境变量凭据回退、模型不支持报错与未配 Key 阻断', () => {
    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    // 1. providerId 显式传入但不支持该模型：抛出 MODEL_CAPABILITY_MISMATCH
    expect(() => {
      factory.getModel('deepseek-chat', {
        providerId: 'unsupported-provider',
        apiKey: 'sk-test',
      });
    }).toThrowError();

    // 2. 无 apiKey 且无环境变量时抛出 MODEL_AUTH_FAILED
    const oldDeepseekKey = process.env.DEEPSEEK_API_KEY;
    const oldOpenaiKey = process.env.OPENAI_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      expect(() => {
        factory.getModel('deepseek-chat');
      }).toThrowError(/请前往「AI 智能体 -> AI 模型供应商」/);

      expect(() => {
        factory.getModel('gpt-4o');
      }).toThrowError(/请前往「AI 智能体 -> AI 模型供应商」/);

      // 3. 设置 DEEPSEEK_API_KEY 后，deepseek 模型正常创建
      process.env.DEEPSEEK_API_KEY = 'sk-env-deepseek';
      const m1 = factory.getModel('deepseek-chat');
      expect(m1).toBeDefined();

      // 4. 设置 OPENAI_API_KEY 后，openai 模型正常创建
      process.env.OPENAI_API_KEY = 'sk-env-openai';
      const m2 = factory.getModel('gpt-4o');
      expect(m2).toBeDefined();
    } finally {
      if (oldDeepseekKey) process.env.DEEPSEEK_API_KEY = oldDeepseekKey;
      else delete process.env.DEEPSEEK_API_KEY;
      if (oldOpenaiKey) process.env.OPENAI_API_KEY = oldOpenaiKey;
      else delete process.env.OPENAI_API_KEY;
    }
  });

  it('TC-NEST-PROV-08: 超时控制与 AbortSignal.timeout 集成', async () => {
    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    const hangingFetch = vi.fn((_url: any, init?: any) => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal) {
          if (init.signal.aborted) {
            reject(new Error('The operation was aborted due to timeout'));
            return;
          }
          init.signal.addEventListener('abort', () => {
            reject(new Error('The operation was aborted due to timeout'));
          });
        }
      });
    });

    const sanitizingFetch = (factory as any).createSanitizingFetch(hangingFetch, 50);
    await expect(
      sanitizingFetch('https://api.test', { method: 'POST', body: '{}' }),
    ).rejects.toThrow();

    // 2. 外部 signal 已经 aborted
    const alreadyAbortedController = new AbortController();
    alreadyAbortedController.abort('already cancelled');
    await expect(
      sanitizingFetch('https://api.test', {
        method: 'POST',
        body: '{}',
        signal: alreadyAbortedController.signal,
      }),
    ).rejects.toThrow();

    // 3. 外部 signal 在 timeout 之前触发 abort
    const externalController = new AbortController();
    const delayedHangingFetch = vi.fn((_url: any, init?: any) => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal) {
          if (init.signal.aborted) {
            reject(new Error('external abort triggered'));
            return;
          }
          init.signal.addEventListener('abort', () => {
            reject(new Error('external abort triggered'));
          });
        }
      });
    });
    const fetchWithSignal = (factory as any).createSanitizingFetch(delayedHangingFetch, 2000);
    const fetchPromise = fetchWithSignal('https://api.test', {
      method: 'POST',
      body: JSON.stringify({ tools: [], tool_choice: 'auto' }),
      signal: externalController.signal,
    });
    externalController.abort('caller cancelled');
    await expect(fetchPromise).rejects.toThrow('external abort triggered');
  });

  it('TC-NEST-PROV-09: 流式响应体空闲超时与正常消费闭环', async () => {
    const factory = new ModelProviderFactory(undefined, capabilityRegistry);

    // 1. 正常消费流式响应体
    const normalStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk1'));
        controller.enqueue(new TextEncoder().encode('chunk2'));
        controller.close();
      },
    });
    const normalFetch = vi.fn().mockResolvedValue(new Response(normalStream));
    const wrappedFetch = (factory as any).createSanitizingFetch(normalFetch, 1000);
    const resp = await wrappedFetch('https://api.test', { method: 'POST', body: '{}' });
    const text = await resp.text();
    expect(text).toBe('chunk1chunk2');

    // 2. 流式响应体在 chunk 之间挂起导致超时
    const hangingStream = new ReadableStream({
      pull(_controller) {
        // 不 enqueue 也不 close，等待挂起
      },
    });
    const streamHangingFetch = vi.fn().mockResolvedValue(new Response(hangingStream));
    const timeoutFetch = (factory as any).createSanitizingFetch(streamHangingFetch, 50);
    const timeoutResp = await timeoutFetch('https://api.test', { method: 'POST' });
    await expect(timeoutResp.text()).rejects.toThrow();

    // 3. cancel 触发
    const cancellableStream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('data'));
      },
      cancel: vi.fn(),
    });
    const cancelFetch = vi.fn().mockResolvedValue(new Response(cancellableStream));
    const fetchWithCancel = (factory as any).createSanitizingFetch(cancelFetch, 1000);
    const cancelResp = await fetchWithCancel('https://api.test');
    const reader = cancelResp.body!.getReader();
    await reader.read();
    await reader.cancel('user cancel');
  });

  it('TC-NEST-PROV-10: GPT-4o 结构化输出生成 response_format.type: json_schema 及完整 schema 约束', async () => {
    let capturedBody: any;
    const mockFetch = vi.fn().mockImplementation(async (_url: string, opts: any) => {
      if (opts?.body) {
        capturedBody = JSON.parse(opts.body);
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"id":"1","choices":[{"delta":{"content":"{\\"orderId\\":\\"123\\",\\"amount\\":10}"}}]}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });

    const options: AiModelModuleOptions = {
      defaultProviderId: 'openai-direct',
      providers: [
        {
          providerId: 'openai-direct',
          provider: 'openai',
          apiKey: 'sk-test-openai',
        },
      ],
    };
    const registry = new ModelCapabilityRegistryService();
    const factory = new ModelProviderFactory(options, registry);

    const schema = {
      type: 'object',
      properties: {
        orderId: { type: 'string' },
        amount: { type: 'number' },
      },
      required: ['orderId', 'amount'],
    };

    const reqBody = {
      modelId: 'gpt-4o',
      response_format: {
        type: 'json_schema',
        schema,
      },
    };

    const model = factory.createModel(reqBody, {
      customFetch: mockFetch as any,
      tenantId: 'tenant-struct-test',
    });
    const { streamText, Output, jsonSchema } = await import('ai');

    const result = streamText({
      model,
      prompt: 'Extract order info',
      experimental_output: Output.object({
        schema: jsonSchema(schema as any),
      }),
    });

    for await (const _ of result.fullStream) {}

    expect(capturedBody).toBeDefined();
    expect(capturedBody.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: {
        schema,
        strict: true,
        name: 'response',
      },
    });
  });

  it('TC-NEST-PROV-11: structuredOutput.schema 入口在端到端调用中保留完整 Schema 约束', async () => {
    let capturedBody: any;
    const mockFetch = vi.fn().mockImplementation(async (_url: string, opts: any) => {
      if (opts?.body) {
        capturedBody = JSON.parse(opts.body);
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"id":"1","choices":[{"delta":{"content":"{\\"userId\\":\\"U123\\",\\"role\\":\\"admin\\"}"}}]}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });

    const options: AiModelModuleOptions = {
      defaultProviderId: 'openai-direct',
      providers: [
        {
          providerId: 'openai-direct',
          provider: 'openai',
          apiKey: 'sk-test-openai',
        },
      ],
    };
    const registry = new ModelCapabilityRegistryService();
    const factory = new ModelProviderFactory(options, registry);

    const schema = {
      type: 'object',
      properties: {
        userId: { type: 'string' },
        role: { type: 'string' },
      },
      required: ['userId', 'role'],
    };

    const reqBody = {
      modelId: 'gpt-4o',
      structuredOutput: {
        schema,
      },
    };

    const model = factory.createModel(reqBody, {
      customFetch: mockFetch as any,
      tenantId: 'tenant-struct-so-test',
    });
    const { streamText } = await import('ai');
    const { buildStructuredOutputOptions } = await import('../../src/controllers/ai-agent-gateway.controller');

    const result = streamText({
      model,
      prompt: 'Extract user info',
      ...buildStructuredOutputOptions(reqBody),
    });

    for await (const _ of result.fullStream) {}

    expect(capturedBody).toBeDefined();
    expect(capturedBody.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: {
        schema,
        strict: true,
        name: 'response',
      },
    });
  });

  it('TC-NEST-PROV-11: resolveModelWithMeta 在未显式传 modelId 时按环境变量回退 deepseek-chat 或 gpt-4o', async () => {
    const prevDeepseek = process.env.DEEPSEEK_API_KEY;
    const prevOpenai = process.env.OPENAI_API_KEY;
    try {
      process.env.DEEPSEEK_API_KEY = 'sk-ds-env';
      delete process.env.OPENAI_API_KEY;
      const dsFactory = new ModelProviderFactory(undefined, capabilityRegistry);
      const dsMeta = await dsFactory.resolveModelWithMeta({});
      expect(dsMeta.modelId).toBe('deepseek-chat');

      delete process.env.DEEPSEEK_API_KEY;
      process.env.OPENAI_API_KEY = 'sk-oai-env';
      const oaiFactory = new ModelProviderFactory(undefined, capabilityRegistry);
      const oaiMeta = await oaiFactory.resolveModelWithMeta({});
      expect(oaiMeta.modelId).toBe('gpt-4o');
    } finally {
      if (prevDeepseek !== undefined) process.env.DEEPSEEK_API_KEY = prevDeepseek;
      else delete process.env.DEEPSEEK_API_KEY;
      if (prevOpenai !== undefined) process.env.OPENAI_API_KEY = prevOpenai;
      else delete process.env.OPENAI_API_KEY;
    }
  });
});
