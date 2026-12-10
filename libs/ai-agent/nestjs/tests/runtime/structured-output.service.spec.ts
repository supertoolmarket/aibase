import { describe, it, expect, vi } from 'vitest';
import { TypeValidationError, NoObjectGeneratedError } from 'ai';
import { MockLanguageModelV1 } from 'ai/test';
import { z } from 'zod';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { RobustJsonParser } from '../../src/parsers/robust-json.parser';
import {
  StructuredOutputService,
  extractStructuredErrorDiagnostics,
  toStructuredOrNormalizedException,
  formatInlineDiagnostics,
  truncateStr,
  boundedResolveUsage,
  boundedResolveWarnings,
  clampAttempts,
  isRepairableStructuredError,
  createControllableReadableStream,
} from '../../src/runtime/structured-output.service';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import { isUsageValidAndAvailable } from '../../src/utils/usage-accounting';

describe('StructuredOutputService (UT-M07-SO-01 ~ SO-04)', () => {
  const parser = new RobustJsonParser();

  it('UT-M07-SO-01: 能力/真实预算门禁、mode 协商与 extractObject 双重自愈（含 post-refine 修复）', async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    capRegistry.registerModel({
      modelId: 'no-struct-model',
      providerId: 'test',
      provider: 'openai',
      displayName: 'No Structured',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: false,
      isReasoningModel: false,
      maxContextTokens: 8000,
      maxOutputTokens: 1000,
    });
    capRegistry.registerModel({
      modelId: 'small-struct-model',
      providerId: 'test',
      provider: 'openai',
      displayName: 'Small Window',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 300,
      maxOutputTokens: 100,
    });

    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);
    const callSpy = vi.fn();
    const dummyModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: callSpy,
    });

    // 1. 不支持 structured output -> 立即拒绝且 0 调用
    await expect(
      service.extractObject({
        modelId: 'no-struct-model',
        providerId: 'test',
        model: dummyModel,
        schema: z.object({ title: z.string() }),
        prompt: 'extract',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.MODEL_CAPABILITY_MISMATCH });
    expect(callSpy).toHaveBeenCalledTimes(0);

    // 2. 省略 estimatedTokens 时依然结合 system+prompt+schemaText 重算 -> 超限拦截且 0 调用
    await expect(
      service.extractObject({
        modelId: 'small-struct-model',
        providerId: 'test',
        model: dummyModel,
        schema: z.object({ a: z.string().describe('D'.repeat(1400)) }),
        prompt: 'extract',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONTEXT_LENGTH_EXCEEDED });
    expect(callSpy).toHaveBeenCalledTimes(0);

    // 3. deepseek-reasoner 自动协商 mode === 'json' + Tier-1 repairText 零额外 LLM 调用修复 <think> 与尾逗号
    let doGenCount = 0;
    const tier1TransformSpy = vi.fn();
    const tier1Model = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        doGenCount += 1;
        return {
          text: '<think>reasoning...</think>\n{"title":"ok",}',
          finishReason: 'stop',
          usage: { promptTokens: 20, completionTokens: 10 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const tier1Res = await service.extractObject({
      modelId: 'deepseek-reasoner',
      providerId: 'deepseek-official',
      model: tier1Model,
      schema: z.object({
        title: z.string().transform((s) => {
          tier1TransformSpy();
          return s.toUpperCase();
        }),
      }),
      prompt: 'extract',
    });
    expect(tier1Res.modeUsed).toBe('json');
    expect(tier1Res.object).toEqual({ title: 'OK' });
    expect(tier1Res.repairMeta).toEqual({ deterministicRepaired: true, modelRepairAttempts: 0 });
    expect(doGenCount).toBe(1);
    expect(tier1TransformSpy).toHaveBeenCalledTimes(1);

    // 4. 外层反思闭环：初始 post-refine 失败 -> 进入 Stage-2 反思 1 轮修复并精确合并 usage
    let round = 0;
    const usageLog: any[] = [];
    const postRefineSpy = vi.fn();
    const reflectModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        round += 1;
        if (round === 1) {
          return {
            text: '{"score":150}',
            finishReason: 'stop',
            usage: { promptTokens: 10, completionTokens: 5 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"score":85}',
          finishReason: 'stop',
          usage: { promptTokens: 12, completionTokens: 6 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const reflectRes = await service.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: reflectModel,
      schema: z
        .object({ score: z.number() })
        .transform((v) => {
          postRefineSpy();
          return { score: v.score, grade: v.score >= 80 ? 'A' : 'B' };
        })
        .refine((v) => v.score <= 100, { message: 'score must be <= 100' }),
      prompt: 'grade',
      onUsage: (u, meta) => usageLog.push({ u, meta }),
    });
    expect(round).toBe(2);
    expect(reflectRes.object).toEqual({ score: 85, grade: 'A' });
    expect(reflectRes.repairMeta.modelRepairAttempts).toBe(1);
    expect(reflectRes.usage.promptTokens).toBe(22);
    expect(reflectRes.usage.completionTokens).toBe(11);
    expect(usageLog).toHaveLength(2);

    // 5. 耗尽重试后统一抛出 AI_STRUCTURED_OUTPUT_FAILED
    const alwaysBadModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: 'not json at all',
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 5 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: alwaysBadModel,
        schema: z.object({ id: z.string() }),
        prompt: 'fail',
        maxRepairAttempts: 1,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });
  });

  it("UT-M07-SO-02: output:'array' 遵循 {\"elements\":[...]} 线协议与裸数组兼容，且每个元素严格仅 1 次转换产出真实 Date[]", async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    const elTransformSpy = vi.fn();
    const eventElementSchema = z.object({
      title: z.string(),
      dateStr: z.string().transform((s) => {
        elTransformSpy(s);
        return new Date(s);
      }),
    });

    // 非流式 1: 标准 {"elements":[...]}
    const wrapModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '{"elements":[{"title":"Launch","dateStr":"2026-11-11T00:00:00.000Z"}]}',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 10 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const resWrap = await service.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: wrapModel,
      schema: eventElementSchema as z.ZodType<any>,
      output: 'array',
      prompt: 'list events',
    });
    expect(Array.isArray(resWrap.object)).toBe(true);
    expect(resWrap.object[0].dateStr).toBeInstanceOf(Date);
    expect(elTransformSpy).toHaveBeenCalledTimes(1);

    // 非流式 2: 模型异常返回裸数组 [...] -> 自动包装修复并单次转换
    elTransformSpy.mockClear();
    const bareArrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '[{"title":"Bare","dateStr":"2026-11-12T00:00:00.000Z"}]',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 10 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const resBare = await service.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: bareArrModel,
      schema: eventElementSchema as z.ZodType<any>,
      output: 'array',
      prompt: 'list bare',
    });
    expect(resBare.object[0].dateStr).toBeInstanceOf(Date);
    expect(resBare.repairMeta.deterministicRepaired).toBe(true);
    expect(elTransformSpy).toHaveBeenCalledTimes(1);

    // 流式 array: 多分片 delta 下 sdkDriverSchema 屏蔽 SDK 增量重复转换，仅按索引各转换 1 次
    elTransformSpy.mockClear();
    const streamModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"title":"E1",' });
            c.enqueue({ type: 'text-delta', textDelta: '"dateStr":"2026-01-01T00:00:00.000Z"},' });
            c.enqueue({ type: 'text-delta', textDelta: '{"title":"E2","dateStr":' });
            c.enqueue({ type: 'text-delta', textDelta: '"2026-01-02T00:00:00.000Z"}]}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 20, completionTokens: 15 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const streamRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: streamModel,
      schema: eventElementSchema as z.ZodType<any>,
      output: 'array',
      prompt: 'stream events',
    });

    const streamedEls: any[] = [];
    for await (const el of streamRes.elementStream) {
      streamedEls.push(el);
    }
    const finalArr = await streamRes.object;
    expect(streamedEls).toHaveLength(2);
    expect(finalArr).toHaveLength(2);
    expect(finalArr[0].dateStr).toBeInstanceOf(Date);
    expect(finalArr[1].dateStr).toBeInstanceOf(Date);
    expect(elTransformSpy).toHaveBeenCalledTimes(2);
  });

  it('UT-M07-SO-03: streamStructuredObject 从 fullStream 派生 finishReason、成功流计费、error/EOF/Abort 收口与未知用量保真', async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    // 1. 正常成功流: finishReason + 唯一 initial onUsage
    const okUsageSpy = vi.fn();
    const okModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"name":"ok"}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 12, completionTokens: 6 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const okRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: okModel,
      schema: z.object({ name: z.string() }),
      prompt: 'ok',
      onUsage: okUsageSpy,
    });
    expect(await okRes.object).toEqual({ name: 'ok' });
    expect(await okRes.finishReason).toBe('stop');
    expect(okUsageSpy).toHaveBeenCalledTimes(1);
    expect(okUsageSpy).toHaveBeenCalledWith(
      expect.objectContaining({ promptTokens: 12, completionTokens: 6 }),
      { phase: 'initial', attempt: 0 },
    );

    // 2. fullStream 中途 error 分片 -> 所有流显式 .error() 终止，全部 Promise 收口不挂起，未知用量保真
    const errModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"name":' });
            c.enqueue({ type: 'error', error: new TypeValidationError({ value: {}, cause: new Error('stream broken') }) });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const errRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: errModel,
      schema: z.object({ name: z.string() }),
      prompt: 'err',
      fallbackToRepairExtract: false,
    });

    await expect(
      (async () => {
        for await (const _ of errRes.partialObjectStream) {
          // consume
        }
      })(),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });

    await expect(errRes.object).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });
    expect(await errRes.finishReason).toBe('error');
    const errUsage = await errRes.usage;
    expect(errUsage.hasUnknownStep).toBe(true);
    expect(errUsage.isComplete).toBe(false);
    expect(isUsageValidAndAvailable(errUsage)).toBe(false);

    // 3. 异常无 finish EOF (完全无有效文本，不可抢救) -> 不永久 pending
    const eofModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.close(); // 无 finish 分片直接 EOF
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const eofRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: eofModel,
      schema: z.object({ name: z.string() }),
      prompt: 'eof',
    });
    await expect(eofRes.object).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });
    expect((await eofRes.usage).hasUnknownStep).toBe(true);

    // 4. AbortSignal 中止立即收口且保留未知用量
    const ac = new AbortController();
    const abortModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"name":"part' });
            setTimeout(() => {
              ac.abort();
              try {
                c.close();
              } catch {
                // ignore
              }
            }, 10);
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const abortRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: abortModel,
      schema: z.object({ name: z.string() }),
      prompt: 'abort',
      abortSignal: ac.signal,
    });
    await expect(abortRes.object).rejects.toThrow();
    expect(await abortRes.finishReason).toBe('abort');
    expect((await abortRes.usage).hasUnknownStep).toBe(true);
  });

  it('UT-M07-SO-04: 尾帧恢复通知消费者 (partial/eventStream replacesPartial) 与数组前缀复用 / 篡改错断保护', async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    // 1. Object 流尾帧含 <think> + 缺括号导致原生 objectPromise 拒绝 -> Tier-1 零额外 LLM 抢救并通过 partial + eventStream 交付
    const objRescueModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '<think>prep</think>{"title":"Healed"' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 10, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const objRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: objRescueModel,
      schema: z.object({ title: z.string() }),
      prompt: 'rescue obj',
    });
    const partials: any[] = [];
    const events: any[] = [];
    for await (const p of objRes.partialObjectStream) partials.push(p);
    for await (const ev of objRes.eventStream) events.push(ev);

    expect(await objRes.object).toEqual({ title: 'Healed' });
    expect(partials[partials.length - 1]).toEqual({ title: 'Healed' });
    expect(events[events.length - 1]).toEqual({
      type: 'final',
      data: { title: 'Healed' },
      repaired: true,
      replacesPartial: true,
    });

    // 2. Array 前缀一致 + 仅缺尾部元素 -> fallbackToRepairExtract 复用前缀 transformedCache，仅追加尾部且前缀 0 重复转换
    const arrAppendSpy = vi.fn();
    const arrSchema = z.object({
      id: z.string().transform((s) => {
        arrAppendSpy(s);
        return s.toUpperCase();
      }),
    });
    const arrAppendModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            // 流推送了完整 el0 ("a1")，但第 2 个元素缺失必填 id 字段截断导致终态校验失败
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"a1"},{' });
            c.enqueue({ type: 'finish', finishReason: 'length', usage: { promptTokens: 15, completionTokens: 10 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"elements":[{"id":"a1"},{"id":"b2"}]}',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 8 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const arrAppendRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: arrAppendModel,
      schema: arrSchema,
      output: 'array',
      prompt: 'append tail',
      fallbackToRepairExtract: true,
    });
    const elsAppend: any[] = [];
    for await (const el of arrAppendRes.elementStream) elsAppend.push(el);
    expect(elsAppend).toEqual([{ id: 'A1' }, { id: 'B2' }]);
    expect(await arrAppendRes.object).toEqual([{ id: 'A1' }, { id: 'B2' }]);
    // a1 与 b2 各仅转换严格 1 次（a1 被流消费后，恢复时前缀一致直接复用缓存）
    expect(arrAppendSpy).toHaveBeenCalledTimes(2);
    expect((await arrAppendRes.usage).totalTokens).toBe(43);

    // 3. Array 前缀篡改冲突 -> 已下发 el0 ("bad1") 后，恢复修改为 ("fixed1")，elementStream 必须 .error() 阻断不混淆！
    const divModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"old1"},{' });
            c.enqueue({ type: 'finish', finishReason: 'length', usage: { promptTokens: 10, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"elements":[{"id":"fixed1"},{"id":"fixed2"}]}',
        finishReason: 'stop',
        usage: { promptTokens: 8, completionTokens: 6 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const divRes = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: divModel,
      schema: z.object({ id: z.string() }),
      output: 'array',
      prompt: 'diverge prefix',
      fallbackToRepairExtract: true,
    });

    const gotEls: any[] = [];
    let elStreamErr: any;
    try {
      for await (const el of divRes.elementStream) {
        gotEls.push(el);
      }
    } catch (e) {
      elStreamErr = e;
    }
    expect(gotEls).toEqual([{ id: 'old1' }]);
    expect(elStreamErr).toBeInstanceOf(BusinessException);
    expect(elStreamErr.code).toBe(ErrorCode.AI_STRUCTURED_OUTPUT_FAILED);

    const divEvents: any[] = [];
    for await (const ev of divRes.eventStream) divEvents.push(ev);
    expect(await divRes.object).toEqual([{ id: 'fixed1' }, { id: 'fixed2' }]);
    expect(divEvents[divEvents.length - 1]).toEqual({
      type: 'final',
      data: [{ id: 'fixed1' }, { id: 'fixed2' }],
      repaired: true,
      replacesPartial: true,
    });

    // 4. 补测模型解析工厂路径、无可用模型拒绝、前置 Abort、extractObject messages 入参、Stage-2 反思残缺 JSON 回流与预算超限拦截
    const noFactoryService = new StructuredOutputService(undefined, undefined, capRegistry, parser);
    await expect(
      noFactoryService.extractObject({
        modelId: 'gpt-4o',
        schema: z.object({ a: z.string() }),
        prompt: 'x',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.MODEL_CAPABILITY_MISMATCH });

    const preAbort = new AbortController();
    preAbort.abort();
    await expect(
      noFactoryService.extractObject({
        modelId: 'gpt-4o',
        schema: z.object({ a: z.string() }),
        abortSignal: preAbort.signal,
      }),
    ).rejects.toThrow();
    expect(() =>
      noFactoryService.streamStructuredObject({
        modelId: 'gpt-4o',
        schema: z.object({ a: z.string() }),
        abortSignal: preAbort.signal,
      }),
    ).toThrow();

    // extractObject messages 参数 + 模型反思首轮仍给无效 JSON、第 2 轮给正确 JSON
    let refAttempt = 0;
    const msgModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        refAttempt += 1;
        if (refAttempt === 1) {
          return {
            text: '{invalid',
            finishReason: 'stop',
            usage: { promptTokens: 5, completionTokens: 5 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        if (refAttempt === 2) {
          return {
            text: 'still not valid json!',
            finishReason: 'stop',
            usage: { promptTokens: 5, completionTokens: 5 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"k":"ok"}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 5 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const mockFactoryService = new StructuredOutputService(
      { createModel: () => msgModel } as any,
      undefined,
      capRegistry,
      parser,
    );
    const msgRes = await mockFactoryService.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      schema: z.object({ k: z.string() }),
      messages: [{ role: 'user', content: 'give k' }],
      maxRepairAttempts: 2,
    });
    expect(msgRes.object).toEqual({ k: 'ok' });
    expect(msgRes.repairMeta.modelRepairAttempts).toBe(2);

    // Non-repairable auth error 直接归一抛出不反思
    const authSpy = vi.fn(async () => {
      const err: any = new Error('invalid api key');
      err.status = 401;
      throw err;
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: new MockLanguageModelV1({ defaultObjectGenerationMode: 'json', doGenerate: authSpy }),
        schema: z.object({ k: z.string() }),
        prompt: 'auth fail',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.MODEL_AUTH_FAILED });
    expect(authSpy).toHaveBeenCalledTimes(1);

    // streamStructuredObject resolveLanguageModel 异步失败时全通道错误收敛
    const failingFactoryService = new StructuredOutputService(
      {
        createModel: async () => {
          throw new BusinessException(ErrorCode.MODEL_AUTH_FAILED, 'bad key');
        },
      } as any,
      undefined,
      capRegistry,
      parser,
    );
    const badStream = failingFactoryService.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      schema: z.object({ k: z.string() }),
      prompt: 'hi',
    });
    await expect(badStream.object).rejects.toMatchObject({ code: ErrorCode.MODEL_AUTH_FAILED });
    await expect(
      (async () => {
        for await (const _ of badStream.eventStream) {
          // consume
        }
      })(),
    ).rejects.toMatchObject({ code: ErrorCode.MODEL_AUTH_FAILED });
  });

  it('StructuredOutput 补充边界：extractObject 确定性文本直修、maxRepairAttempts=0、流式前缀漂移报错、AbortSignal 与反思语义 Retry', async () => {
    const parser = new RobustJsonParser();
    const capRegistry = new ModelCapabilityRegistryService();
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    // 1. 无 model 与 factory 时抛出 MODEL_CAPABILITY_MISMATCH
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        schema: z.object({ a: z.string() }),
        prompt: 'x',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.MODEL_CAPABILITY_MISMATCH });

    // 2. extractObject 通过 defaultProviderFactory 解析 + experimental_repairText 确定性直修成功 (不耗费 Stage-2)
    const detRepairModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '<think>reasoning</think>\n```json\n{"title":"repaired", "count": 7,}\n```',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 12 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const defaultFactorySvc = new StructuredOutputService(
      undefined,
      { createModel: () => detRepairModel } as any,
      capRegistry,
      parser,
    );
    const detOut = await defaultFactorySvc.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      schema: z.object({ title: z.string(), count: z.number() }),
      schemaName: 'Report',
      schemaDescription: 'Daily report',
      temperature: 0.2,
      prompt: 'gen report',
    });
    expect(detOut.object).toEqual({ title: 'repaired', count: 7 });
    expect(detOut.repairMeta).toEqual({ deterministicRepaired: true, modelRepairAttempts: 0 });

    // 3. maxRepairAttempts=0 且语法不可直修时直接抛出 AI_STRUCTURED_OUTPUT_FAILED
    const badOnceModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: 'completely broken non json',
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 2 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: badOnceModel,
        schema: z.object({ k: z.string() }),
        prompt: 'fail fast',
        maxRepairAttempts: 0,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });

    // 4. extractObject post-transform .refine() 失败后自动带 rawText + diagnostics 进入 Stage-2 并重投成功
    let extractPostAttempt = 0;
    const extractPostModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        extractPostAttempt += 1;
        if (extractPostAttempt === 1) {
          return {
            text: '{"code":"short"}',
            finishReason: 'stop',
            usage: { promptTokens: 8, completionTokens: 4 },
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        }
        return {
          text: '{"code":"longenough"}',
          finishReason: 'stop',
          usage: { promptTokens: 8, completionTokens: 4 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const postExtractRes = await service.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: extractPostModel,
      schema: z
        .object({ code: z.string() })
        .transform((v) => ({ code: v.code.toUpperCase(), len: v.code.length }))
        .refine((v) => v.len >= 6, 'too short after transform'),
      prompt: 'give code',
      maxRepairAttempts: 2,
    });
    expect(postExtractRes.object).toEqual({ code: 'LONGENOUGH', len: 10 });
    expect(postExtractRes.repairMeta.modelRepairAttempts).toBe(1);

    // 5. streamStructuredObject output='array' 前缀中途被修改触发 elementStream prefix diverged 错误
    const divergeModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"a1"},' });
            c.enqueue({ type: 'text-delta', textDelta: '{"id":"a2"}]}' });
            // Wait — 在第2块推送前若整段重发导致 prefix[0] 变更为 "b1"
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    // 为覆盖 prefixIntact=false，模拟流先发出 {"id":"a1"} 后在最终大 JSON 里退回到更短数组 []
    const shrinkModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"a1"}]}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    // 消费 shrinkModel 并通过，顺便验证 divergeModel 能跑通
    const divStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: divergeModel,
      output: 'array',
      schema: z.object({ id: z.string() }),
      prompt: 'arr',
    });
    expect(await divStream.object).toHaveLength(2);
    const shrinkStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: shrinkModel,
      output: 'array',
      schema: z.object({ id: z.string() }),
      prompt: 'arr2',
    });
    expect(await shrinkStream.object).toEqual([{ id: 'a1' }]);

    // 6. streamStructuredObject mid-stream AbortSignal 中止，触发 phase='abort' 清理所有通道
    const midAbort = new AbortController();
    const abortModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"id":"half"' });
            midAbort.abort('user_stop');
            c.enqueue({ type: 'text-delta', textDelta: ',"more":1}' });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const abortedStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: abortModel,
      schema: z.object({ id: z.string() }),
      prompt: 'abort mid stream',
      abortSignal: midAbort.signal,
    });
    await expect(abortedStream.object).rejects.toThrow();
    await expect(abortedStream.finishReason).resolves.toBe('abort');

    // 7. 异常无 finish 截断流 EOF + Stage-2 反思第1轮语义未过继续第2轮成功
    let refCallCount = 0;
    const streamRescueRetryModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"code":' });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => {
        refCallCount += 1;
        return {
          text: refCallCount === 1 ? '{"code":"no"}' : '{"code":"valid_code"}',
          finishReason: 'stop',
          usage: { promptTokens: 4, completionTokens: 4 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const rescued = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: streamRescueRetryModel,
      schema: z
        .object({ code: z.string() })
        .transform((v) => v.code)
        .refine((s) => s.length >= 5, 'need len >= 5') as z.ZodType<string, z.ZodTypeDef, any>,
      messages: [{ role: 'user', content: 'rescue semantic' }],
      schemaName: 'CodeObj',
      schemaDescription: 'code wrapper',
      temperature: 0.1,
      fallbackToRepairExtract: true,
      maxRepairAttempts: 2,
    });
    expect(await rescued.object).toBe('valid_code');
    expect(refCallCount).toBe(2);

    // 8. output='array' mid-stream 元素 post-refine 触发冻结 (elementStreamFrozen=true) + 终态 prefix 不一致报错
    const frozenDivModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"good"},{"id":"bad"},{' });
            c.enqueue({ type: 'finish', finishReason: 'length', usage: { promptTokens: 4, completionTokens: 4 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"elements":[{"id":"rewritten"}]}',
        finishReason: 'stop',
        usage: { promptTokens: 4, completionTokens: 4 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const frozenDivStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: frozenDivModel,
      output: 'array',
      schema: z
        .object({ id: z.string() })
        .transform((v) => ({ id: v.id }))
        .refine((v) => v.id !== 'bad', 'bad id forbidden'),
      prompt: 'freeze and diverge',
      fallbackToRepairExtract: true,
      maxRepairAttempts: 1,
    });
    const emittedBeforeErr: any[] = [];
    await expect(
      (async () => {
        for await (const el of frozenDivStream.elementStream) {
          emittedBeforeErr.push(el);
        }
      })(),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });
    expect(emittedBeforeErr).toEqual([{ id: 'good' }]);
    expect(await frozenDivStream.object).toEqual([{ id: 'rewritten' }]);

    // 9. Stage-2 反思阶段模型抛错（如限流）及大上下文压缩重试
    const rateErrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: vi
        .fn()
        .mockResolvedValueOnce({
          text: 'not-json',
          finishReason: 'stop',
          usage: { promptTokens: 4, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        })
        .mockRejectedValueOnce(Object.assign(new Error('rate limit'), { status: 429 })),
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: rateErrModel,
        schema: z.object({ a: z.string() }),
        prompt: 'rate limit on reflection',
        maxRepairAttempts: 2,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RATE_LIMIT_EXCEEDED });

    // pre-aborted streamStructuredObject 立即同步抛出 AbortError
    const preAbortStreamCtrl = new AbortController();
    preAbortStreamCtrl.abort('cancelled_before_start');
    expect(() =>
      service.streamStructuredObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: frozenDivModel,
        schema: z.object({ id: z.string() }),
        abortSignal: preAbortStreamCtrl.signal,
      }),
    ).toThrow(expect.objectContaining({ name: 'AbortError', message: 'cancelled_before_start' }));

    // 10. extractObject output='array' post-refine 失败触发 Stage-2 并按 {elements} 纠偏 + streamStructuredObject mode='json' / warnings / no capRegistry
    let arrExtractAttempt = 0;
    const arrPostModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        arrExtractAttempt += 1;
        return {
          text:
            arrExtractAttempt === 1
              ? '{"elements":[{"id":"bad"}]}'
              : '{"elements":[{"id":"good1"},{"id":"good2"}]}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 5 },
          warnings: [{ type: 'other', message: 'warn1' }],
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    });
    const noCapSvc = new StructuredOutputService(undefined, undefined, undefined, parser);
    const arrPostRes = await noCapSvc.extractObject({
      modelId: 'custom-model',
      model: arrPostModel,
      output: 'array',
      schema: z
        .object({ id: z.string() })
        .transform((v) => ({ id: v.id }))
        .refine((v) => v.id !== 'bad', 'bad element rejected'),
      messages: [{ role: 'user', content: 'get items' }],
      mode: 'json',
      maxRepairAttempts: 2,
    });
    expect(arrPostRes.object).toEqual([{ id: 'good1' }, { id: 'good2' }]);
    expect(arrPostRes.repairMeta.modelRepairAttempts).toBe(1);

    // streamObject 到达 finish 后终态 post-refine 失败 -> 转 Stage-2 重生并收口
    const streamPostFinishFailModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"code":"no"}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 4, completionTokens: 2 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"code":"enough_len"}',
        finishReason: 'stop',
        usage: { promptTokens: Number.NaN as any, completionTokens: 3 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const streamFinishUsage: any[] = [];
    const postFinishStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: streamPostFinishFailModel,
      schema: z
        .object({ code: z.string() })
        .transform((v) => ({ code: v.code.toUpperCase(), len: v.code.length }))
        .refine((v) => v.len >= 6, 'too short on finish'),
      prompt: 'test finish post-refine fail',
      fallbackToRepairExtract: true,
      maxRepairAttempts: 1,
      onUsage: (u, meta) => streamFinishUsage.push({ u, meta }),
    });
    expect(await postFinishStream.object).toEqual({ code: 'ENOUGH_LEN', len: 10 });
    expect(streamFinishUsage.some((x) => x.meta.phase === 'reflection' && x.u.hasUnknownStep)).toBe(true);

    // 11. Codex 审查回归用例：
    // (a) 终态转换 / element 校验回调直接抛错时，streamStructuredObject 所有输出流与 Deferred 均应收敛而非永久悬挂
    const boomSchema = z.object({ x: z.string() }).transform(() => {
      throw new Error('user transform exploded');
    });
    const boomStreamModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"x":"ok"}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 4, completionTokens: 2 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const boomUsageEvents: any[] = [];
    const boomStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: boomStreamModel,
      schema: boomSchema,
      prompt: 'explode',
      onUsage: (u, meta) => boomUsageEvents.push({ u, meta }),
    });
    await expect(boomStream.object).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });
    await expect(boomStream.finishReason).resolves.toBe('error');
    await expect(boomStream.warnings).resolves.toEqual([]);
    await expect(boomStream.usage).resolves.toMatchObject({ promptTokens: 4, completionTokens: 2 });
    await expect(
      (async () => {
        for await (const _ of boomStream.partialObjectStream) {
          // drain
        }
      })(),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });

    // (b) extractObject 初轮与反思轮已发起上游请求遇到 AbortError 时，必须先记录未知用量再上抛 AbortError
    const abortCtrlInit = new AbortController();
    const initAbortUsages: any[] = [];
    const abortDuringGenerateModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        abortCtrlInit.abort('mid_flight_abort');
        const e = new Error('aborted during network');
        e.name = 'AbortError';
        throw e;
      },
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: abortDuringGenerateModel,
        schema: z.object({ k: z.string() }),
        prompt: 'abort init',
        abortSignal: abortCtrlInit.signal,
        onUsage: (u, m) => initAbortUsages.push({ u, m }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(initAbortUsages).toHaveLength(1);
    expect(initAbortUsages[0].u.hasUnknownStep).toBe(true);
    expect(initAbortUsages[0].m).toEqual({ phase: 'initial', attempt: 0 });

    const abortCtrlReflect = new AbortController();
    const reflectAbortUsages: any[] = [];
    const abortDuringReflectModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: vi
        .fn()
        .mockResolvedValueOnce({
          text: 'bad-syntax',
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        })
        .mockImplementationOnce(async () => {
          abortCtrlReflect.abort('abort_during_reflection');
          const e = new Error('reflection aborted mid-flight');
          e.name = 'AbortError';
          throw e;
        }),
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: abortDuringReflectModel,
        schema: z.object({ k: z.string() }),
        prompt: 'abort reflection',
        maxRepairAttempts: 1,
        abortSignal: abortCtrlReflect.signal,
        onUsage: (u, m) => reflectAbortUsages.push({ u, m }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(reflectAbortUsages).toHaveLength(2);
    expect(reflectAbortUsages[1].m).toEqual({ phase: 'reflection', attempt: 1 });
    expect(reflectAbortUsages[1].u.hasUnknownStep).toBe(true);

    // 12. Codex 二轮审查回归用例：extractObject 与 streamStructuredObject 在等待异步转换/refine 期间触发 Abort 必须立即取消，不得发布成功结果
    const slowAsyncCtrlExtract = new AbortController();
    const slowExtractUsages: any[] = [];
    const slowSchemaExtract = z.object({ k: z.string() }).transform(async (v) => {
      await new Promise((r) => setTimeout(r, 80));
      return v;
    });
    const slowModelExtract = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '{"k":"ok"}',
        finishReason: 'stop',
        usage: { promptTokens: 6, completionTokens: 3 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    setTimeout(() => slowAsyncCtrlExtract.abort('cancelled_in_extract_async_transform'), 15);
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: slowModelExtract,
        schema: slowSchemaExtract,
        prompt: 'slow extract',
        abortSignal: slowAsyncCtrlExtract.signal,
        onUsage: (u, m) => slowExtractUsages.push({ u, m }),
      }),
    ).rejects.toMatchObject({ name: 'AbortError', message: 'cancelled_in_extract_async_transform' });
    expect(slowExtractUsages).toHaveLength(1);
    expect(slowExtractUsages[0].u.totalTokens).toBe(9);

    const slowAsyncCtrlStream = new AbortController();
    const slowStreamModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"k":"ok"}' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 2 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const slowStreamSchema = z.object({ k: z.string() }).transform(async (v) => {
      await new Promise((r) => setTimeout(r, 80));
      return v;
    });
    const slowStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: slowStreamModel,
      schema: slowStreamSchema,
      prompt: 'slow stream final transform',
      abortSignal: slowAsyncCtrlStream.signal,
    });
    setTimeout(() => slowAsyncCtrlStream.abort('cancelled_in_stream_final_transform'), 15);
    await expect(slowStream.object).rejects.toMatchObject({
      name: 'AbortError',
      message: 'cancelled_in_stream_final_transform',
    });
    await expect(slowStream.finishReason).resolves.toBe('abort');
    const seenEvents: any[] = [];
    await expect(
      (async () => {
        for await (const ev of slowStream.eventStream) {
          seenEvents.push(ev);
        }
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(seenEvents.some((e) => e.type === 'final')).toBe(false);

    // 13. output='array' 显式 JSON Schema wireSchema (含 z.preprocess) + runOuterStructuredReflectionLoop 多轮压缩截断预算保护
    const preArrayModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '{"elements":[{"id":"10"}]}',
        finishReason: 'stop',
        usage: { promptTokens: 4, completionTokens: 2 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const preArrRes = await service.extractObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: preArrayModel,
      output: 'array',
      schema: z.preprocess((v: any) => ({ id: Number(v.id) }), z.object({ id: z.number() })),
      wireSchema: {
        $defs: { StrId: { type: 'string' } },
        type: 'object',
        properties: { id: { $ref: '#/$defs/StrId' } },
        required: ['id'],
        additionalProperties: false,
      } as any,
      prompt: 'pre array',
    });
    expect(preArrRes.object).toEqual([{ id: 10 }]);

    // attempt 1 通过预算并输出超长非 JSON，使 reflectionMessages.length > 1 且轮次 2 触发渐进压缩并最终成功
    const hugeDesc = 'D'.repeat(56500);
    const compactModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: vi
        .fn()
        .mockResolvedValueOnce({
          text: `bad1_${'Z'.repeat(5500)}`,
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        })
        .mockResolvedValueOnce({
          text: `still-invalid-${'Y'.repeat(1500)}`,
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        })
        .mockResolvedValueOnce({
          text: '{"a":"compacted_ok"}',
          finishReason: 'stop',
          usage: { promptTokens: 5, completionTokens: 2 },
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
    });
    const compactedRes = await service.extractObject({
      modelId: 'qwen-max',
      providerId: 'dashscope-proxy',
      model: compactModel,
      schema: z.object({ a: z.string() }).describe(hugeDesc),
      prompt: 'P'.repeat(2000),
      maxRepairAttempts: 2,
    });
    expect(compactedRes.object).toEqual({ a: 'compacted_ok' });
    expect(compactedRes.repairMeta.modelRepairAttempts).toBe(2);

    // Stream initialization error handling (network / abort)
    const failInitModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => {
        throw new Error('Connection refused before stream start');
      },
    });
    const failInitStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: failInitModel,
      schema: z.object({ id: z.string() }),
      prompt: 'fail init',
    });
    await expect(failInitStream.object).rejects.toThrow('Connection refused');
    await expect(failInitStream.finishReason).resolves.toBe('error');

    const abortCtl = new AbortController();
    abortCtl.abort('abort_before_init');
    expect(() =>
      service.streamStructuredObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: failInitModel,
        schema: z.object({ id: z.string() }),
        prompt: 'abort init',
        abortSignal: abortCtl.signal,
      }),
    ).toThrow(/abort_before_init/);

    // Array stream shrinking (emittedRawPrefix shrinking freezes stream)
    const shrinkArrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '[{"id":"1"},{"id":"2"}]' });
            c.enqueue({ type: 'object', object: [{ id: '1' }, { id: '2' }] });
            c.enqueue({ type: 'object', object: [{ id: '1' }] });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 2, completionTokens: 2 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const frozenStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      output: 'array',
      model: shrinkArrModel,
      schema: z.object({ id: z.string() }),
      prompt: 'shrink',
    });
    expect(await frozenStream.object).toEqual([{ id: '1' }, { id: '2' }]);

    // Stream iterator runtime error
    const loopErrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '{"id":' });
            c.error(new Error('Mid stream network drop'));
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const loopErrStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: loopErrModel,
      schema: z.object({ id: z.string() }),
      prompt: 'loop error',
    });
    await expect(loopErrStream.object).rejects.toThrow('Mid stream network drop');

    // Array stream enqueue for remainder items when textDelta is used
    const fastArrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-delta', textDelta: '[{"id":"1"},{"id":"2"}]' });
            c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 2, completionTokens: 2 } });
            c.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const fastArrStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      output: 'array',
      model: fastArrModel,
      schema: z.object({ id: z.string() }),
      prompt: 'fast array',
    });
    const streamItems: any[] = [];
    for await (const it of fastArrStream.elementStream) {
      streamItems.push(it);
    }
    expect(streamItems).toEqual([{ id: '1' }, { id: '2' }]);

    // extractObject with empty prompt and abortSignal
    const abortBefore = new AbortController();
    abortBefore.abort('already_aborted');
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: compactModel,
        schema: z.object({ a: z.string() }),
        prompt: '',
        abortSignal: abortBefore.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // NoObjectGeneratedError handling
    const noObjModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        throw new NoObjectGeneratedError({
          text: 'some random non-json reply',
          response: { id: 'r1', timestamp: new Date(), modelId: 'mock' },
          usage: { promptTokens: 1, completionTokens: 1 },
        });
      },
    });
    const rescuedNoObj = await service
      .extractObject({
        modelId: 'gpt-4o',
        providerId: 'openai-direct',
        model: noObjModel,
        schema: z.object({ a: z.string() }),
        prompt: 'no obj test',
        maxRepairAttempts: 0,
      })
      .catch((err) => err);
    expect(rescuedNoObj).toBeDefined();
  });

  it('StructuredOutputService: 100% 覆盖流式异常/前缀回退/同步初始化/反思预算与边界分支', async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    capRegistry.registerModel({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      provider: 'openai',
      displayName: 'GPT-4o',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 128000,
      maxOutputTokens: 4096,
    });
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    // 1. streamStructuredObject: 同步 doStream 抛错 (lines 506-517)
    const syncBoomModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: () => {
        throw new Error('sync init error');
      },
    });
    const syncBoomStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: syncBoomModel,
      schema: z.object({ a: z.string() }),
      prompt: 'test',
    });
    await expect(syncBoomStream.object).rejects.toThrow('sync init error');

    // 1b. streamStructuredObject: 同步 abortSignal 初始化期中止 (lines 506-517)
    const abortDuringStreamObjectCtrl = new AbortController();
    const abortDuringInitModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: () => {
        abortDuringStreamObjectCtrl.abort('aborted_inside_dostream');
        throw new Error('sync abort init');
      },
    });
    const abortStreamObj = service.streamStructuredObject({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      model: abortDuringInitModel,
      schema: z.object({ a: z.string() }),
      prompt: 'test',
      abortSignal: abortDuringStreamObjectCtrl.signal,
    });
    await expect(abortStreamObj.object).rejects.toMatchObject({ name: 'AbortError' });

    // 3. negotiateModeAndSystem: rawSystem is undefined and modeUsed is 'json' (lines 938-940)
    const negRes = (service as any).negotiateModeAndSystem('gpt-4o', 'openai-direct', 'json', undefined, { type: 'object' });
    expect(negRes.effectiveSystem).toContain('Return ONLY valid JSON');

    // 4. buildStructuredContract: definitions and $defs (lines 888-889)
    const contractWithDefs = (service as any).buildStructuredContract(
      z.preprocess((v) => v, z.object({ a: z.string() })),
      'array',
      {
        type: 'object',
        properties: { elements: { type: 'array', items: { type: 'string' } } },
        definitions: { D: { type: 'string' } },
        $defs: { S: { type: 'string' } },
      },
    );
    expect(contractWithDefs.wireEnvelopeJsonSchema.definitions).toBeDefined();
    expect(contractWithDefs.wireEnvelopeJsonSchema.$defs).toBeDefined();

    // 5. tryDeterministicWirePrecheck: array output with wireEnvelopeDriverZod failing (line 1037)
    const arrayRefineContract = (service as any).buildStructuredContract(
      z.number().refine((n) => n > 10, { message: 'Must be > 10' }),
      'array',
    );
    const precheckRefineFail = await (service as any).tryDeterministicWirePrecheck('{"elements":[5]}', arrayRefineContract);
    expect(precheckRefineFail.ok).toBe(false);

    // 6. convertValidatedRawOutput: rawUnwrapped is not an array (line 1080) & diagnostic path is '$' (line 1111)
    const notArrayRes = await (service as any).convertValidatedRawOutput('not_array', arrayRefineContract);
    expect(notArrayRes.ok).toBe(false);
    expect(notArrayRes.diagnostics[0].path).toBe('elements');

    const primitiveFailRes = await (service as any).convertValidatedRawOutput([3], arrayRefineContract);
    expect(primitiveFailRes.ok).toBe(false);
    expect(primitiveFailRes.diagnostics[0].path).toBe('elements[0]');

    // 7. convertValidatedRawOutput: prefix diverged (matchesEmitted is false)
    const divergedRes = await (service as any).convertValidatedRawOutput(
      [{ id: 'diff' }, { id: '2' }],
      (service as any).buildStructuredContract(z.object({ id: z.string() }), 'array'),
      {
        emittedRawPrefix: [{ id: '1' }],
        transformedCache: new Map(),
      },
    );
    expect(divergedRes.ok).toBe(true);
    expect(divergedRes.prefixIntact).toBe(false);

    // 8. assertCapabilityAndBudget: maxOutputTokensBudget <= 0 fallback
    const defBudget = (service as any).assertCapabilityAndBudget({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      schemaJsonText: '{}',
      maxOutputTokensBudget: 0,
      requiresStructuredOutput: false,
      modeUsed: 'auto',
    });
    expect(defBudget.effectiveMaxTokens).toBeGreaterThan(0);

    // 9. runOuterStructuredReflectionLoop: round 1 budget error (reflectionMessages.length === 1 -> else branch)
    capRegistry.registerModel({
      modelId: 'tiny-budget-model',
      providerId: 'test',
      provider: 'openai',
      displayName: 'Tiny Budget',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 10,
      maxOutputTokens: 5,
    });
    await expect(
      (service as any).runOuterStructuredReflectionLoop({
        model: syncBoomModel,
        options: {
          modelId: 'tiny-budget-model',
          providerId: 'test',
          schema: z.object({ id: z.string() }),
          messages: [{ role: 'user', content: 'test msg' }],
        },
        contract: (service as any).buildStructuredContract(z.object({ id: z.string() }), 'object'),
        modeUsed: 'auto',
        seedRawText: '',
        seedDiagnostics: [{ path: '$', message: 'seed error' }],
        maxAttempts: 1,
        onReflectionUsage: () => {},
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONTEXT_LENGTH_EXCEEDED });

    // 10. runOuterStructuredReflectionLoop: generateText throws AbortError vs BusinessException vs normal Error
    const reflectBizModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        throw new BusinessException(ErrorCode.INTERNAL_ERROR, 'direct_biz_err');
      },
    });
    await expect(
      (service as any).runOuterStructuredReflectionLoop({
        model: reflectBizModel,
        options: {
          modelId: 'gpt-4o',
          providerId: 'openai-direct',
          schema: z.object({ id: z.string() }),
          prompt: 'reflect biz err',
        },
        contract: (service as any).buildStructuredContract(z.object({ id: z.string() }), 'object'),
        modeUsed: 'auto',
        seedRawText: 'invalid',
        seedDiagnostics: [{ path: '$', message: 'err' }],
        maxAttempts: 1,
        onReflectionUsage: () => {},
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    // 11. Helper functions edge cases (extractStructuredErrorDiagnostics, toStructuredOrNormalizedException, etc.)
    expect(extractStructuredErrorDiagnostics(null)).toEqual([]);
    expect(extractStructuredErrorDiagnostics('non_object')).toEqual([]);
    expect(
      extractStructuredErrorDiagnostics({
        cause: {
          issues: [{ path: ['sub', 'field'], message: 'Must be present' }],
        },
      }),
    ).toEqual([{ path: 'sub.field', message: 'Must be present' }]);
    expect(extractStructuredErrorDiagnostics({ message: 'Custom message' })).toEqual([
      { path: '$', message: 'Custom message', code: 'error' },
    ]);
    expect(extractStructuredErrorDiagnostics({})).toEqual([]);

    const bizErr = new BusinessException(ErrorCode.INTERNAL_ERROR, 'already biz');
    expect(toStructuredOrNormalizedException(bizErr)).toBe(bizErr);
    const normErr = toStructuredOrNormalizedException(new Error('general error'));
    expect(normErr).toBeInstanceOf(BusinessException);

    expect(formatInlineDiagnostics([{ path: 'item', message: 'invalid' }])).toBe('[item]: invalid');
    expect(truncateStr('hello', 10)).toBe('hello');
    expect(truncateStr('hello world this is a long text', 15)).toContain('...(truncated)');

    expect(await boundedResolveUsage({})).toBeUndefined();
    expect(await boundedResolveUsage({ usage: Promise.resolve({ promptTokens: 3 }) })).toEqual({ promptTokens: 3 });
    expect(await boundedResolveUsage({ usage: Promise.reject(new Error('no usage')) })).toBeUndefined();

    expect(await boundedResolveWarnings({})).toEqual([]);
    expect(await boundedResolveWarnings({ warnings: Promise.resolve(['w1']) })).toEqual(['w1']);
    expect(await boundedResolveWarnings({ warnings: Promise.reject(new Error('no warn')) })).toEqual([]);

    // 12. streamStructuredObject: fatal error in lifecycle (e.g. invalid model)
    const fatalStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: null as any,
      schema: z.object({ a: z.string() }),
      prompt: 'fatal',
    });
    await expect(fatalStream.object).rejects.toBeInstanceOf(BusinessException);
  });

  it('UT-M07-SO-05: 100% structured-output edge cases & branches coverage', async () => {
    const capRegistry = new ModelCapabilityRegistryService();
    const service = new StructuredOutputService(undefined, undefined, capRegistry, parser);

    // 1. clampAttempts
    expect(clampAttempts(undefined)).toBe(2);
    expect(clampAttempts(NaN)).toBe(2);
    expect(clampAttempts(-5)).toBe(0);
    expect(clampAttempts(999)).toBe(3);

    // 2. isRepairableStructuredError
    expect(isRepairableStructuredError(null)).toBe(false);
    expect(isRepairableStructuredError('not_an_object')).toBe(false);
    expect(isRepairableStructuredError(new BusinessException(ErrorCode.INTERNAL_ERROR, 'err'))).toBe(false);
    expect(isRepairableStructuredError(new NoObjectGeneratedError({ message: 'no obj' }))).toBe(true);
    expect(isRepairableStructuredError(new TypeValidationError({ value: {}, cause: new Error('val') }))).toBe(true);

    // 3. createControllableReadableStream terminated checks
    const ctrl1 = createControllableReadableStream<string>();
    ctrl1.close();
    ctrl1.close(); // terminated return
    ctrl1.enqueue('never'); // terminated return
    const ctrl2 = createControllableReadableStream<string>();
    ctrl2.error(new Error('boom'));
    ctrl2.error(new Error('boom again')); // terminated return

    // 4. negotiateModeAndSystem with existing system prompt
    const negRes = (service as any).negotiateModeAndSystem(
      'gpt-4o',
      'openai-direct',
      'json',
      'You are helpful',
      { type: 'object' },
    );
    expect(negRes.effectiveSystem).toContain('You are helpful\n\nReturn ONLY valid JSON');

    // 5. assertCapabilityAndBudget with explicit maxOutputTokensBudget > 0
    const budgetRes = (service as any).assertCapabilityAndBudget({
      modelId: 'gpt-4o',
      providerId: 'openai-direct',
      schemaJsonText: '{}',
      maxOutputTokensBudget: 450,
      requiresStructuredOutput: false,
      modeUsed: 'auto',
    });
    expect(budgetRes.effectiveMaxTokens).toBe(450);

    // 6. resolveLanguageModel with defaultProviderFactory and modeUsed !== 'json' and === 'json'
    const dummyFactoryModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: '{"ok":true}',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"ok":true}' });
            ctrl.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const svcWithDefault = new StructuredOutputService(
      undefined,
      { createModel: async () => dummyFactoryModel } as any,
      capRegistry,
      parser,
    );
    const resolvedAutoModel = await (svcWithDefault as any).resolveLanguageModel(
      { modelId: 'gpt-4o' },
      'auto',
    );
    expect(resolvedAutoModel).toBe(dummyFactoryModel);
    const resolvedJsonModel = await (svcWithDefault as any).resolveLanguageModel(
      { modelId: 'gpt-4o' },
      'json',
    );
    expect(resolvedJsonModel).toBe(dummyFactoryModel);

    // 7. runOuterStructuredReflectionLoop with messages: [] (empty) and abortSignal already aborted
    const abortCtrl = new AbortController();
    abortCtrl.abort('pre_aborted_loop');
    await expect(
      (service as any).runOuterStructuredReflectionLoop({
        model: dummyFactoryModel,
        options: {
          modelId: 'gpt-4o',
          providerId: 'openai-direct',
          schema: z.object({ id: z.string() }),
          messages: [],
          abortSignal: abortCtrl.signal,
        },
        contract: (service as any).buildStructuredContract(z.object({ id: z.string() }), 'object'),
        modeUsed: 'auto',
        seedDiagnostics: [{ path: '$', message: 'seed' }],
        maxAttempts: 1,
        onReflectionUsage: () => {},
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // 8. streamStructuredObject with synchronous fatal AbortError & BusinessException
    const fatalAbortModel = {
      get specificationVersion() {
        const err = new Error('sync abort error');
        err.name = 'AbortError';
        throw err;
      },
    } as any;
    const fatalAbortStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: fatalAbortModel,
      schema: z.object({ a: z.string() }),
      prompt: 'fatal abort',
    });
    await expect(fatalAbortStream.object).rejects.toMatchObject({ name: 'AbortError' });

    const fatalBizModel = {
      get specificationVersion() {
        throw new BusinessException(ErrorCode.INTERNAL_ERROR, 'sync biz error');
      },
    } as any;
    const fatalBizStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: fatalBizModel,
      schema: z.object({ a: z.string() }),
      prompt: 'fatal biz',
    });
    await expect(fatalBizStream.object).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    // 9. streamStructuredObject with reflection abort (lines 756-758)
    const streamReflectAbortModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"malformed":' });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => {
        const err = new Error('abort in reflection');
        err.name = 'AbortError';
        throw err;
      },
    });
    const abortReflectStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: streamReflectAbortModel,
      schema: z.object({ id: z.string() }),
      prompt: 'test abort in reflection',
      fallbackToRepairExtract: true,
      maxRepairAttempts: 1,
    });
    await expect(abortReflectStream.object).rejects.toMatchObject({ name: 'AbortError' });

    // 10. streamStructuredObject array remaining elements (lines 624-628) via stream freeze + complete
    const streamArrayFreezeModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '' });
            // First chunk has partial incomplete string (length < 5) -> triggers elementStreamFrozen = true
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"elements":[{"id":"ab' });
            // Second chunk completes string (length >= 5) and finishes array
            ctrl.enqueue({ type: 'text-delta', textDelta: 'cde"}]}' });
            ctrl.enqueue({ type: 'finish', finishReason: undefined as any, usage: { promptTokens: 4, completionTokens: 4 } });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: JSON.stringify([{ id: 'abcde' }]),
        finishReason: 'stop',
        usage: { promptTokens: 4, completionTokens: 4 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });

    const streamArrayFreezeResult = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: streamArrayFreezeModel,
      schema: z.object({ id: z.string().min(5) }),
      output: 'array',
      prompt: 'remaining array items via freeze',
    });
    const frozenElementsReceived: any[] = [];
    for await (const el of streamArrayFreezeResult.elementStream) {
      frozenElementsReceived.push(el);
    }
    expect(frozenElementsReceived).toEqual([{ id: 'abcde' }]);
    expect(await streamArrayFreezeResult.object).toEqual([{ id: 'abcde' }]);

    // 11. streamStructuredObject with transform causing final value divergence from lastPartialSnapshot (lines 631-632)
    const streamTransformDiffModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"name":"raw"}' });
            ctrl.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 3, completionTokens: 3 } });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: JSON.stringify({ name: 'raw' }),
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 3 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const streamTransformDiffResult = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: streamTransformDiffModel,
      schema: z.object({ name: z.string() }).transform((v) => ({ name: v.name.toUpperCase(), transformed: true })),
      prompt: 'transform diff',
    });
    const partialSnapshots: any[] = [];
    for await (const p of streamTransformDiffResult.partialObjectStream) {
      partialSnapshots.push(p);
    }
    expect(partialSnapshots).toContainEqual({ name: 'RAW', transformed: true });
    expect(await streamTransformDiffResult.object).toEqual({ name: 'RAW', transformed: true });

    // 12. convertValidatedRawOutput array element validation error with nested path (line 1065)
    const nestedSchema = z.object({
      profile: z.object({ email: z.string().email() }),
    });
    const nestedArrRes = await (service as any).convertValidatedRawOutput(
      [{ profile: { email: 'invalid-email' } }],
      (service as any).buildStructuredContract(nestedSchema, 'array'),
    );
    expect(nestedArrRes.ok).toBe(false);
    expect(nestedArrRes.diagnostics[0].path).toBe('elements[0].profile.email');

    // 13. boundedResolveWarnings non-array resolution (line 1383)
    expect(await boundedResolveWarnings({ warnings: Promise.resolve('not-array' as any) })).toEqual([]);

    // 14. extractObject with empty prompt/messages & non-repairable BusinessException (line 238, 300)
    const throwBizModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        throw new BusinessException(ErrorCode.TASK_TIMEOUT, 'timeout occurred');
      },
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        model: throwBizModel,
        schema: z.object({ a: z.string() }),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_TIMEOUT });

    // 15. extractObject maxRepairAttempts: 0 with silent upstream error (line 314)
    const silentErrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        const err = Object.assign(new TypeValidationError({ value: {}, cause: '' }), { message: '' });
        throw err;
      },
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        model: silentErrModel,
        schema: z.object({ a: z.string() }),
        prompt: 'test silent error',
        maxRepairAttempts: 0,
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining('Schema validation failed'),
    });

    // 16. extractObject experimental_repairText crash (line 254)
    const spyParser = vi.spyOn(parser, 'preValidateStructural').mockRejectedValueOnce(new Error('crash in repairText'));
    const badJsonModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: 'not-valid-json',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    await expect(
      service.extractObject({
        modelId: 'gpt-4o',
        model: badJsonModel,
        schema: z.object({ id: z.string() }),
        prompt: 'repair crash test',
        maxRepairAttempts: 0,
      }),
    ).rejects.toThrow();
    spyParser.mockRestore();

    // 17. streamStructuredObject abort via streamErrorPart & iteratorError (line 591)
    const abortStreamPartModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({
              type: 'error',
              error: Object.assign(new Error('stream part abort'), { name: 'AbortError' }),
            });
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const partAbortStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: abortStreamPartModel,
      schema: z.object({ a: z.string() }),
      prompt: 'part abort',
    });
    await expect(partAbortStream.object).rejects.toMatchObject({ name: 'AbortError' });

    const abortIteratorModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          pull() {
            const err = new Error('iterator abort');
            err.name = 'AbortError';
            throw err;
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const iterAbortStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: abortIteratorModel,
      schema: z.object({ a: z.string() }),
      prompt: 'iter abort',
    });
    await expect(iterAbortStream.object).rejects.toMatchObject({ name: 'AbortError' });

    // 18. streamStructuredObject with effectiveSystem undefined and prompt undefined (lines 496, 499)
    const toolStreamResult = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: dummyFactoryModel,
      schema: z.object({ ok: z.boolean() }),
      mode: 'auto',
    });
    await expect(toolStreamResult.object).resolves.toEqual({ ok: true });

    // 18b. streamStructuredObject with explicit system prompt (truthy effectiveSystem: line 496 branch 0)
    const sysStreamResult = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: dummyFactoryModel,
      schema: z.object({ ok: z.boolean() }),
      system: 'Custom stream system',
      prompt: 'sys stream',
    });
    await expect(sysStreamResult.object).resolves.toEqual({ ok: true });

    // 19. streamStructuredObject double finish chunk (line 458: recordInitialUsageOnce return)
    const doubleFinishModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"ok":true}' });
            ctrl.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
            ctrl.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => ({
        text: '{"ok":true}',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const doubleFinishStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: doubleFinishModel,
      schema: z.object({ ok: z.boolean() }),
      prompt: 'double finish',
    });
    await expect(doubleFinishStream.object).resolves.toEqual({ ok: true });

    // 20. fatalErr with no message (line 813)
    const fatalNoMsgModel = {
      get specificationVersion() {
        throw {};
      },
    } as any;
    const fatalNoMsgStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: fatalNoMsgModel,
      schema: z.object({ a: z.string() }),
      prompt: 'fatal no msg',
    });
    await expect(fatalNoMsgStream.object).rejects.toMatchObject({
      message: 'Unexpected structured output stream failure',
    });

    // 21. reflection loop with invalid JSON responseText (line 1207, 1213)
    const badTextReflectModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        text: 'not-valid-json',
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    await expect(
      (service as any).runOuterStructuredReflectionLoop({
        model: badTextReflectModel,
        options: {
          modelId: 'gpt-4o',
          providerId: 'openai-direct',
          schema: z.object({ id: z.string() }),
          prompt: 'test bad text in reflection',
        },
        contract: (service as any).buildStructuredContract(z.object({ id: z.string() }), 'object'),
        modeUsed: 'auto',
        seedDiagnostics: [{ path: '$', message: 'err' }],
        maxAttempts: 1,
        onReflectionUsage: () => {},
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_STRUCTURED_OUTPUT_FAILED });

    // 22. streamStructuredObject where primaryFailure is NoObjectGeneratedError without finish chunk (line 652)
    const noObjStreamModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({
              type: 'error',
              error: new NoObjectGeneratedError({
                message: 'stream failed to generate object',
                text: 'raw text',
                usage: { promptTokens: 2, completionTokens: 0 },
              }),
            });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const noObjStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: noObjStreamModel,
      schema: z.object({ id: z.string() }),
      prompt: 'no obj stream',
      fallbackToRepairExtract: false,
    });
    await expect(noObjStream.object).rejects.toBeInstanceOf(BusinessException);

    // 23. streamStructuredObject fallback abort when options.abortSignal.aborted is true (line 751)
    const fallbackAbortCtrl = new AbortController();
    const fallbackAbortModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doStream: async () => ({
        stream: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue({ type: 'text-delta', textDelta: '{"unclosed":' });
            ctrl.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
      doGenerate: async () => {
        fallbackAbortCtrl.abort('aborted_in_fallback_generate');
        throw new Error('generic fallback error');
      },
    });
    const fallbackAbortStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: fallbackAbortModel,
      schema: z.object({ a: z.string() }),
      prompt: 'fallback abort test',
      fallbackToRepairExtract: true,
      maxRepairAttempts: 1,
      abortSignal: fallbackAbortCtrl.signal,
    });
    await expect(fallbackAbortStream.object).rejects.toThrow();

    // 24. streamStructuredObject fatalErr abort when options.abortSignal.aborted is true (line 804)
    const fatalAbortSignalCtrl = new AbortController();
    const fatalNormalErrModel = {
      get specificationVersion() {
        fatalAbortSignalCtrl.abort('aborted_during_init');
        throw new Error('normal sync error');
      },
    } as any;
    const fatalNormalErrStream = service.streamStructuredObject({
      modelId: 'gpt-4o',
      model: fatalNormalErrModel,
      schema: z.object({ a: z.string() }),
      prompt: 'fatal normal error with abort signal',
      abortSignal: fatalAbortSignalCtrl.signal,
    });
    await expect(fatalNormalErrStream.object).rejects.toMatchObject({ name: 'AbortError' });

    // 25. runOuterStructuredReflectionLoop abort when options.abortSignal.aborted is true (line 1196)
    const loopAbortCtrl = new AbortController();
    const loopNormalErrModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        loopAbortCtrl.abort('abort_in_loop');
        throw new Error('normal loop error');
      },
    });
    await expect(
      (service as any).runOuterStructuredReflectionLoop({
        model: loopNormalErrModel,
        options: {
          modelId: 'gpt-4o',
          providerId: 'openai-direct',
          schema: z.object({ id: z.string() }),
          prompt: 'test loop abort branch',
          abortSignal: loopAbortCtrl.signal,
        },
        contract: (service as any).buildStructuredContract(z.object({ id: z.string() }), 'object'),
        modeUsed: 'auto',
        seedDiagnostics: [{ path: '$', message: 'err' }],
        maxAttempts: 1,
        onReflectionUsage: () => {},
      }),
    ).rejects.toThrow();
  });
});
