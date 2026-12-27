import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  generateObject,
  generateText,
  JSONParseError,
  NoObjectGeneratedError,
  streamObject,
  TypeValidationError,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { convertGatewayMessagesToModelMessages, normalizeV7Usage } from '../utils/ai-sdk-bridge';
import { z } from 'zod';
import { BusinessException, ErrorCode, isAiBusinessException } from '@supertoolmarket/ai-agent-core';
import { AI_AGENT_MODEL_FACTORY, type AiAgentModelFactory } from '../controllers/ai-agent-gateway.controller';
import { ModelProviderFactory } from '../factories/model-provider.factory';
import { RobustJsonParser } from '../parsers/robust-json.parser';
import { ModelCapabilityRegistryService } from '../services/model-capability-registry.service';
import {
  analyzeAndBuildZodExecutionSpec,
  compileStrictJsonSchema,
  formatZodErrorDiagnostics,
  isDeepEqualJson,
  isZodSchema,
  type JSONSchema7,
  type SchemaValidationDiagnostic,
  type ZodExecutionSpec,
} from '../utils/json-schema-validator';
import { normalizeProviderError } from '../utils/normalize-provider-error';
import { awaitWithAbort, createAbortError, isAbortLikeError } from '../utils/abort-helpers';
import { estimateRequestInputTokens } from '../utils/token-estimator';
import {
  accumulateUsage,
  createUnknownUsageRecord,
  isStepUsageComplete,
  type TrackedUsageRecord,
} from '../utils/usage-accounting';

const MAX_REPAIR_ATTEMPTS_CAP = 3;
const DEFAULT_MAX_REPAIR_ATTEMPTS = 2;
const DEFAULT_OUTPUT_TOKENS = 2048;

export type StructuredOutputMode = 'auto' | 'json' | 'tool';
export type StructuredOutputShape = 'object' | 'array';
export type StructuredOutputValue<T, O extends StructuredOutputShape = 'object'> = O extends 'array' ? T[] : T;

export interface StructuredOutputBaseOptions<T, O extends StructuredOutputShape = 'object'> {
  modelId: string;
  providerId?: string;
  /** Optional directly injected LanguageModel instance (preferred) */
  model?: LanguageModel;
  schema: z.ZodType<T>;
  /** Explicit wire schema required when schema contains z.preprocess() */
  wireSchema?: z.ZodTypeAny | JSONSchema7;
  schemaName?: string;
  schemaDescription?: string;
  output?: O;
  mode?: StructuredOutputMode;
  system?: string;
  prompt?: string;
  messages?: ModelMessage[];
  temperature?: number;
  maxTokens?: number;
  maxOutputTokensBudget?: number;
  estimatedTokens?: number;
  abortSignal?: AbortSignal;
  /** 全生命周期 Token 实时记账回调（成功、失败与反思去重唯一记账） */
  onUsage?: (
    usage: TrackedUsageRecord | LanguageModelUsage,
    meta: { phase: 'initial' | 'reflection'; attempt: number },
  ) => void;
}

export interface ExtractStructuredObjectOptions<T, O extends StructuredOutputShape = 'object'>
  extends StructuredOutputBaseOptions<T, O> {
  /** 最大外层 LLM 反思重试次数（默认 2，硬上限 3） */
  maxRepairAttempts?: number;
}

export interface ExtractStructuredObjectResult<T, O extends StructuredOutputShape = 'object'> {
  object: StructuredOutputValue<T, O>;
  usage: TrackedUsageRecord;
  finishReason?: string;
  warnings?: unknown[];
  modeUsed: StructuredOutputMode;
  repairMeta: {
    deterministicRepaired: boolean;
    modelRepairAttempts: number;
  };
}

export interface StreamStructuredObjectOptions<T, O extends StructuredOutputShape = 'object'>
  extends StructuredOutputBaseOptions<T, O> {
  /**
   * 流式尾帧解析/校验经 Tier-1 确定性修复仍失败时，是否触发一次有界外层反思提取兜底
   * 默认 false（维持纯粹流式契约与可预期开销）
   */
  fallbackToRepairExtract?: boolean;
  maxRepairAttempts?: number;
}

export interface StructuredStreamEvent<T, O extends StructuredOutputShape = 'object'> {
  type: 'partial' | 'final';
  data: O extends 'array' ? unknown[] | T[] : unknown | T;
  repaired?: boolean;
  replacesPartial?: boolean;
}

export interface StreamStructuredObjectResult<T, O extends StructuredOutputShape = 'object'> {
  partialObjectStream: ReadableStream<any>;
  elementStream: ReadableStream<T>;
  eventStream: ReadableStream<StructuredStreamEvent<T, O>>;
  object: Promise<StructuredOutputValue<T, O>>;
  usage: Promise<TrackedUsageRecord>;
  finishReason: Promise<string>;
  warnings: Promise<unknown[]>;
  modeUsed: StructuredOutputMode;
}

interface StructuredWireContract<T, O extends StructuredOutputShape> {
  output: O;
  userSchema: z.ZodType<T>;
  zodSpec: ZodExecutionSpec<T>;
  /** 专供 AI SDK generateObject/streamObject 的无 .transform() 驱动 Schema（array 时为元素 Schema） */
  sdkDriverSchema: any;
  /** 与 AI SDK 实际底层报文对齐的线格式 JSON Schema（array 时为 { elements: [...] } 包装） */
  wireEnvelopeJsonSchema: JSONSchema7;
  wireEnvelopeAjvValidator: ReturnType<typeof compileStrictJsonSchema>;
  wireEnvelopeDriverZod?: z.ZodTypeAny;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: any) => void;
}

/**
 * M07 [REQ-03-12] 严格结构化输出原语服务
 * - 统一覆盖 extractObject 与 streamStructuredObject；
 * - 严格分离无 .transform() 驱动层与单次 userSchema 终态转换层，彻底消除 arrayOutputStrategy 重复验证与丢失 transform 问题；
 * - 全面对齐 ai@4.3.19 StreamObjectResult（派生 finishReason 来自 fullStream），兜底 error 分片、异常 EOF、Abort 与前缀冲突护栏。
 */
@Injectable()
export class StructuredOutputService {
  private readonly logger = new Logger(StructuredOutputService.name);

  constructor(
    @Optional()
    @Inject(AI_AGENT_MODEL_FACTORY)
    private readonly modelFactory?: AiAgentModelFactory,
    @Optional()
    @Inject(ModelProviderFactory)
    private readonly defaultProviderFactory?: ModelProviderFactory,
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    private readonly capabilityRegistry?: ModelCapabilityRegistryService,
    @Optional()
    @Inject(RobustJsonParser)
    private readonly robustJsonParser: RobustJsonParser = new RobustJsonParser(),
  ) {}

  async extractObject<T>(
    options: ExtractStructuredObjectOptions<T, 'object'>,
  ): Promise<ExtractStructuredObjectResult<T, 'object'>>;
  async extractObject<T>(
    options: ExtractStructuredObjectOptions<T, 'array'>,
  ): Promise<ExtractStructuredObjectResult<T, 'array'>>;
  async extractObject<T, O extends StructuredOutputShape = 'object'>(
    options: ExtractStructuredObjectOptions<T, O>,
  ): Promise<ExtractStructuredObjectResult<T, O>>;
  async extractObject<T, O extends StructuredOutputShape = 'object'>(
    options: ExtractStructuredObjectOptions<T, O>,
  ): Promise<ExtractStructuredObjectResult<T, O>> {
    if (options.abortSignal?.aborted) {
      throw createAbortError(options.abortSignal.reason);
    }

    const output = (options.output ?? 'object') as O;
    const contract = this.buildStructuredContract(options.schema, output, options.wireSchema);
    const { effectiveSystem, modeUsed } = this.negotiateModeAndSystem(
      options.modelId,
      options.providerId,
      options.mode,
      options.system,
      contract.wireEnvelopeJsonSchema,
    );

    const initialBudget = this.assertCapabilityAndBudget({
      modelId: options.modelId,
      providerId: options.providerId,
      systemPrompt: effectiveSystem,
      prompt: options.prompt,
      messages: options.messages,
      schemaJsonText: JSON.stringify(contract.wireEnvelopeJsonSchema),
      baseEstimatedTokens: options.estimatedTokens,
      maxOutputTokensBudget: options.maxOutputTokensBudget ?? options.maxTokens,
      requiresStructuredOutput: true,
      modeUsed,
    });

    const model = await this.resolveLanguageModel(options, modeUsed);

    let totalUsage: TrackedUsageRecord | undefined;
    let deterministicRepaired = false;

    const recordStepUsage = (
      rawStepUsage: unknown,
      meta: { phase: 'initial' | 'reflection'; attempt: number },
    ) => {
      const normalized = normalizeV7Usage(rawStepUsage);
      const stepRecord =
        normalized && isStepUsageComplete(normalized)
          ? (normalized as TrackedUsageRecord)
          : createUnknownUsageRecord();
      totalUsage = accumulateUsage(totalUsage, stepRecord);
      options.onUsage?.(stepRecord, meta);
    };

    let seedRawText: string | undefined;
    let seedDiagnostics: SchemaValidationDiagnostic[] = [];
    let upstreamErrorToFallback: unknown;

    try {
      const modelMessages =
        options.messages && options.messages.length > 0
          ? convertGatewayMessagesToModelMessages(options.messages)
          : undefined;
      const genRes = await generateObject({
        model,
        schema: contract.sdkDriverSchema,
        ...(options.schemaName ? { schemaName: options.schemaName } : {}),
        ...(options.schemaDescription ? { schemaDescription: options.schemaDescription } : {}),
        ...(output === 'array' ? { output: 'array' } : {}),
        ...(effectiveSystem ? { instructions: effectiveSystem } : {}),
        ...(modelMessages && modelMessages.length > 0
          ? { messages: modelMessages }
          : { prompt: options.prompt || '' }),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        maxOutputTokens: initialBudget.effectiveMaxTokens,
        abortSignal: options.abortSignal,
        repairText: async ({ text }: { text: string }) => {
          try {
            const rescue = await awaitWithAbort(
              this.tryDeterministicWirePrecheck(text, contract),
              options.abortSignal,
            );
            if (!rescue.ok) {
              return null;
            }
            deterministicRepaired = true;
            return JSON.stringify(rescue.wireValue);
          } catch {
            return null;
          }
        },
      } as any);

      recordStepUsage(genRes.usage, { phase: 'initial', attempt: 0 });

      const finalConvert = await awaitWithAbort(
        this.convertValidatedRawOutput(genRes.object, contract),
        options.abortSignal,
      );
      if (finalConvert.ok) {
        return {
          object: finalConvert.value,
          usage: totalUsage!,
          finishReason: genRes.finishReason,
          warnings: genRes.warnings,
          modeUsed,
          repairMeta: {
            deterministicRepaired,
            modelRepairAttempts: 0,
          },
        };
      }

      // 仅在存在 post-transform .refine() / preprocess 终态检验未过时进入 Stage-2 反思闭环
      seedRawText =
        output === 'array'
          ? JSON.stringify({ elements: genRes.object })
          : JSON.stringify(genRes.object);
      seedDiagnostics = finalConvert.diagnostics;
    } catch (err: any) {
      if (!totalUsage) {
        if (NoObjectGeneratedError.isInstance(err)) {
          recordStepUsage(err.usage, { phase: 'initial', attempt: 0 });
        } else {
          // 凡已向模型发起请求的失败（含 Abort / 超时 / 上游异常），均按已知或未知用量记账一次再上抛
          recordStepUsage((err as any)?.usage, { phase: 'initial', attempt: 0 });
        }
      }

      if (isAbortLikeError(err) || options.abortSignal?.aborted) {
        throw err;
      }

      if (!isRepairableStructuredError(err)) {
        if (isAiBusinessException(err)) throw err;
        const norm = normalizeProviderError(err);
        throw new BusinessException(norm.code, norm.message, norm.data);
      }

      seedRawText = NoObjectGeneratedError.isInstance(err) ? err.text : undefined;
      seedDiagnostics = extractStructuredErrorDiagnostics(err);
      upstreamErrorToFallback = err;
    }

    const maxAttempts = clampAttempts(options.maxRepairAttempts);
    if (maxAttempts <= 0) {
      const diagMsg = formatInlineDiagnostics(seedDiagnostics);
      const errMsg = diagMsg || (upstreamErrorToFallback as any)?.message || 'Schema validation failed';
      throw new BusinessException(
        ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
        `Structured output validation failed: ${errMsg}`,
        { diagnostics: seedDiagnostics },
      );
    }

    const reflected = await this.runOuterStructuredReflectionLoop({
      model,
      options,
      contract,
      modeUsed,
      seedRawText,
      seedDiagnostics,
      maxAttempts,
      onReflectionUsage: (u, attempt) => recordStepUsage(u, { phase: 'reflection', attempt }),
    });

    return {
      object: reflected.value,
      usage: totalUsage!,
      finishReason: reflected.finishReason,
      warnings: reflected.warnings,
      modeUsed,
      repairMeta: {
        deterministicRepaired,
        modelRepairAttempts: reflected.attemptsUsed,
      },
    };
  }

  streamStructuredObject<T>(
    options: StreamStructuredObjectOptions<T, 'object'>,
  ): StreamStructuredObjectResult<T, 'object'>;
  streamStructuredObject<T>(
    options: StreamStructuredObjectOptions<T, 'array'>,
  ): StreamStructuredObjectResult<T, 'array'>;
  streamStructuredObject<T, O extends StructuredOutputShape = 'object'>(
    options: StreamStructuredObjectOptions<T, O>,
  ): StreamStructuredObjectResult<T, O>;
  streamStructuredObject<T, O extends StructuredOutputShape = 'object'>(
    options: StreamStructuredObjectOptions<T, O>,
  ): StreamStructuredObjectResult<T, O> {
    if (options.abortSignal?.aborted) {
      throw createAbortError(options.abortSignal.reason);
    }

    const output = (options.output ?? 'object') as O;
    const contract = this.buildStructuredContract(options.schema, output, options.wireSchema);
    const { effectiveSystem, modeUsed } = this.negotiateModeAndSystem(
      options.modelId,
      options.providerId,
      options.mode,
      options.system,
      contract.wireEnvelopeJsonSchema,
    );

    const initialBudget = this.assertCapabilityAndBudget({
      modelId: options.modelId,
      providerId: options.providerId,
      systemPrompt: effectiveSystem,
      prompt: options.prompt,
      messages: options.messages,
      schemaJsonText: JSON.stringify(contract.wireEnvelopeJsonSchema),
      baseEstimatedTokens: options.estimatedTokens,
      maxOutputTokensBudget: options.maxOutputTokensBudget ?? options.maxTokens,
      requiresStructuredOutput: true,
      modeUsed,
    });

    const partialStreamControl = createControllableReadableStream<any>();
    const elementStreamControl = createControllableReadableStream<T>();
    const eventStreamControl = createControllableReadableStream<StructuredStreamEvent<T, O>>();

    const objectDeferred = createDeferred<StructuredOutputValue<T, O>>();
    const usageDeferred = createDeferred<TrackedUsageRecord>();
    const finishReasonDeferred = createDeferred<string>();
    const warningsDeferred = createDeferred<unknown[]>();

    // 防 Node v24 UnhandledRejection 进程崩溃：当调用方仅消费流且捕获流错误时仍安全，同时 await result.object 依旧抛出原始异常
    objectDeferred.promise.catch(() => {});

    void this.driveStreamObjectLifecycle({
      options,
      output,
      contract,
      effectiveSystem,
      modeUsed,
      effectiveMaxTokens: initialBudget.effectiveMaxTokens,
      partialStreamControl,
      elementStreamControl,
      eventStreamControl,
      objectDeferred,
      usageDeferred,
      finishReasonDeferred,
      warningsDeferred,
    });

    return {
      partialObjectStream: partialStreamControl.stream,
      elementStream: elementStreamControl.stream,
      eventStream: eventStreamControl.stream,
      object: objectDeferred.promise,
      usage: usageDeferred.promise,
      finishReason: finishReasonDeferred.promise,
      warnings: warningsDeferred.promise,
      modeUsed,
    };
  }

  private async driveStreamObjectLifecycle<T, O extends StructuredOutputShape>(params: {
    options: StreamStructuredObjectOptions<T, O>;
    output: O;
    contract: StructuredWireContract<T, O>;
    effectiveSystem?: string;
    modeUsed: StructuredOutputMode;
    effectiveMaxTokens: number;
    partialStreamControl: ControllableStream<any>;
    elementStreamControl: ControllableStream<T>;
    eventStreamControl: ControllableStream<StructuredStreamEvent<T, O>>;
    objectDeferred: Deferred<StructuredOutputValue<T, O>>;
    usageDeferred: Deferred<TrackedUsageRecord>;
    finishReasonDeferred: Deferred<string>;
    warningsDeferred: Deferred<unknown[]>;
  }): Promise<void> {
    const {
      options,
      output,
      contract,
      effectiveSystem,
      modeUsed,
      effectiveMaxTokens,
      partialStreamControl,
      elementStreamControl,
      eventStreamControl,
      objectDeferred,
      usageDeferred,
      finishReasonDeferred,
      warningsDeferred,
    } = params;

    let totalUsage: TrackedUsageRecord | undefined;
    let initialUsageReported = false;

    const recordInitialUsageOnce = (rawUsage?: unknown) => {
      if (initialUsageReported) return;
      initialUsageReported = true;
      const normalized = normalizeV7Usage(rawUsage);
      const stepRecord =
        normalized && isStepUsageComplete(normalized)
          ? (normalized as TrackedUsageRecord)
          : createUnknownUsageRecord();
      totalUsage = accumulateUsage(totalUsage, stepRecord);
      options.onUsage?.(stepRecord, { phase: 'initial', attempt: 0 });
    };

    const failAllAndSettle = (err: unknown, finishReasonStr: string, warningsVal: unknown[] = []) => {
      partialStreamControl.error(err);
      elementStreamControl.error(err);
      eventStreamControl.error(err);
      usageDeferred.resolve(totalUsage || createUnknownUsageRecord());
      finishReasonDeferred.resolve(finishReasonStr);
      warningsDeferred.resolve(warningsVal);
      objectDeferred.reject(err);
    };

    try {
      let model: LanguageModel;
      try {
        model = await this.resolveLanguageModel(options, modeUsed);
      } catch (resolveErr) {
        failAllAndSettle(resolveErr, 'error', []);
        return;
      }

      const streamMessages =
        options.messages && options.messages.length > 0
          ? convertGatewayMessagesToModelMessages(options.messages)
          : undefined;
      const sdkStreamResult: any = streamObject({
        model,
        schema: contract.sdkDriverSchema,
        ...(options.schemaName ? { schemaName: options.schemaName } : {}),
        ...(options.schemaDescription ? { schemaDescription: options.schemaDescription } : {}),
        ...(output === 'array' ? { output: 'array' } : {}),
        ...(effectiveSystem ? { instructions: effectiveSystem } : {}),
        ...(streamMessages && streamMessages.length > 0
          ? { messages: streamMessages }
          : { prompt: options.prompt || '' }),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        maxOutputTokens: effectiveMaxTokens,
        abortSignal: options.abortSignal,
      } as any);

    // 仅挂载 ai@4.3.19 StreamObjectResult 真实存在属性的拒绝防护（严禁访问不存在的 result.finishReason）
    sdkStreamResult.object?.catch?.(() => {});
    sdkStreamResult.usage?.catch?.(() => {});
    sdkStreamResult.warnings?.catch?.(() => {});
    sdkStreamResult.response?.catch?.(() => {});
    sdkStreamResult.request?.catch?.(() => {});
    sdkStreamResult.providerMetadata?.catch?.(() => {});

    let accumulatedText = '';
    let sawFinish = false;
    let finishReasonVal = 'unknown';
    let streamErrorPart: unknown = null;
    let iteratorError: unknown = null;
    const emittedRawPrefix: unknown[] = [];
    const transformedCache = new Map<number, T>();
    let elementStreamFrozen = false;
    let lastPartialSnapshot: unknown;

    try {
      for await (const part of sdkStreamResult.fullStream as AsyncIterable<any>) {
        if (options.abortSignal?.aborted) {
          break;
        }

        if (part.type === 'text-delta') {
          accumulatedText += part.textDelta;
          continue;
        }

        if (part.type === 'object') {
          if (output === 'array' && Array.isArray(part.object)) {
            if (!elementStreamFrozen) {
              for (let idx = emittedRawPrefix.length; idx < part.object.length; idx += 1) {
                const rawItem = part.object[idx];
                const elCheck = await awaitWithAbort(
                  contract.userSchema.safeParseAsync(rawItem),
                  options.abortSignal,
                );
                if (!elCheck.success) {
                  // 若遇 post-refine 等元素校验未通过，立即冻结 elementStream 推送，等待终态或恢复路径裁决
                  elementStreamFrozen = true;
                  break;
                }
                emittedRawPrefix.push(cloneJsonValue(rawItem));
                transformedCache.set(idx, elCheck.data);
                elementStreamControl.enqueue(elCheck.data);
              }
            }
            const partialArraySnapshot = part.object.map((item: unknown, idx: number) =>
              transformedCache.has(idx) ? transformedCache.get(idx) : item,
            );
            lastPartialSnapshot = partialArraySnapshot;
            partialStreamControl.enqueue(partialArraySnapshot);
            eventStreamControl.enqueue({ type: 'partial', data: partialArraySnapshot });
          } else {
            lastPartialSnapshot = part.object;
            partialStreamControl.enqueue(part.object);
            eventStreamControl.enqueue({ type: 'partial', data: part.object });
          }
          continue;
        }

        if (part.type === 'finish') {
          sawFinish = true;
          finishReasonVal = typeof part.finishReason === 'string' ? part.finishReason : 'stop';
          recordInitialUsageOnce(part.usage);
          continue;
        }

        if (part.type === 'error') {
          streamErrorPart = part.error;
          break;
        }
      }
    } catch (loopErr: any) {
      iteratorError = loopErr;
    }

    const abortTriggered = Boolean(
      options.abortSignal?.aborted ||
        isAbortLikeError(streamErrorPart) ||
        isAbortLikeError(iteratorError),
    );

    if (abortTriggered) {
      const abortErr = createAbortError(
        options.abortSignal?.reason || streamErrorPart || iteratorError,
      );
      recordInitialUsageOnce(await boundedResolveUsage(sdkStreamResult));
      failAllAndSettle(abortErr, 'abort');
      return;
    }

    // 结算 warnings（真实来自 StreamObjectResult，带非阻塞保底）
    const finalWarnings = await boundedResolveWarnings(sdkStreamResult);

    // 若既到达了 finish，且未收到 error chunk / 迭代异常，检验原生 result.object
    let sdkObjectError: unknown = null;
    let sdkObjectValue: unknown;
    if (sawFinish && !streamErrorPart && !iteratorError) {
      try {
        sdkObjectValue = await sdkStreamResult.object;
      } catch (objErr) {
        sdkObjectError = objErr;
      }
    }

    if (sawFinish && !streamErrorPart && !iteratorError && !sdkObjectError) {
      const finalConvert = await awaitWithAbort(
        this.convertValidatedRawOutput(sdkObjectValue, contract, {
          emittedRawPrefix,
          transformedCache,
        }),
        options.abortSignal,
      );

      if (finalConvert.ok) {
        elementStreamControl.close();

        if (!isDeepEqualJson(lastPartialSnapshot, finalConvert.value)) {
          partialStreamControl.enqueue(finalConvert.value);
        }
        eventStreamControl.enqueue({
          type: 'final',
          data: finalConvert.value,
          repaired: false,
        });
        partialStreamControl.close();
        eventStreamControl.close();
        usageDeferred.resolve(totalUsage!);
        finishReasonDeferred.resolve(finishReasonVal);
        warningsDeferred.resolve(finalWarnings);
        objectDeferred.resolve(finalConvert.value);
        return;
      }

      // 原生 SDK 返回通过结构校验但未通过最终 userSchema (如元素 post-transform .refine())
      sdkObjectError = new TypeValidationError({
        value: sdkObjectValue,
        cause: new Error(formatInlineDiagnostics(finalConvert.diagnostics)),
      });
    }

    // ==================== 失败 / streamError / !sawFinish 异常 EOF / 校验失败统一收口与恢复 ====================
    const primaryFailure =
      sdkObjectError ??
      streamErrorPart ??
      iteratorError ??
      new BusinessException(
        ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
        'Structured output stream ended unexpectedly without a completion frame.',
      );

    if (!initialUsageReported) {
      const errUsage = NoObjectGeneratedError.isInstance(primaryFailure) ? primaryFailure.usage : undefined;
      const sdkUsage = await boundedResolveUsage(sdkStreamResult);
      recordInitialUsageOnce(errUsage ?? sdkUsage);
    }

    // 检查是否可修复恢复（Auth / RateLimit / Permission 等上游错误不可尝试虚假 JSON 修复）
    const isAbnormalEofWithText = !sawFinish && !streamErrorPart && !iteratorError && accumulatedText.trim().length > 0;
    const canAttemptRescue =
      isAbnormalEofWithText ||
      isRepairableStructuredError(primaryFailure) ||
      isRepairableStructuredError(sdkObjectError);

    if (canAttemptRescue) {
      const rawTextToRescue =
        (NoObjectGeneratedError.isInstance(primaryFailure) && primaryFailure.text) ||
        accumulatedText;

      // 阶段 1：零 Token Tier-1 确定性抢救（先过无转换 sdkDriverSchema 并复用前缀 transformedCache！）
      let rescued:
        | {
            ok: true;
            finalValue: StructuredOutputValue<T, O>;
            prefixIntact: boolean;
            repairedByModel: boolean;
          }
        | { ok: false; diagnostics: SchemaValidationDiagnostic[] } = {
        ok: false,
        diagnostics: extractStructuredErrorDiagnostics(primaryFailure),
      };

      if (rawTextToRescue.trim()) {
        const preRescue = await awaitWithAbort(
          this.tryDeterministicWirePrecheck(rawTextToRescue, contract),
          options.abortSignal,
        );
        if (preRescue.ok) {
          const converted = await awaitWithAbort(
            this.convertValidatedRawOutput(preRescue.unwrappedValue, contract, {
              emittedRawPrefix,
              transformedCache,
            }),
            options.abortSignal,
          );
          if (converted.ok) {
            rescued = {
              ok: true,
              finalValue: converted.value,
              prefixIntact: converted.prefixIntact,
              repairedByModel: false,
            };
          } else {
            rescued = { ok: false, diagnostics: converted.diagnostics };
          }
        } else {
          rescued = { ok: false, diagnostics: preRescue.diagnostics };
        }
      }

      // 阶段 2：若 Tier-1 未果且显式开启 fallbackToRepairExtract，执行有界外层反思（同样先校前缀、复用 transformedCache！）
      if (!rescued.ok && options.fallbackToRepairExtract === true) {
        const maxAttempts = clampAttempts(options.maxRepairAttempts);
        if (maxAttempts > 0) {
          try {
            const reflected = await this.runOuterStructuredReflectionLoop({
              model,
              options,
              contract,
              modeUsed,
              seedRawText: rawTextToRescue,
              seedDiagnostics: rescued.diagnostics,
              maxAttempts,
              emittedRawPrefix,
              transformedCache,
              onReflectionUsage: (u, attempt) => {
                const stepRec = isStepUsageComplete(u)
                  ? (u as TrackedUsageRecord)
                  : createUnknownUsageRecord();
                totalUsage = accumulateUsage(totalUsage, stepRec);
                options.onUsage?.(stepRec, { phase: 'reflection', attempt });
              },
            });
            rescued = {
              ok: true,
              finalValue: reflected.value,
              prefixIntact: reflected.prefixIntact,
              repairedByModel: true,
            };
          } catch (fallbackErr) {
            // 若反思期 Abort 则直接中止
            if (isAbortLikeError(fallbackErr) || options.abortSignal?.aborted) {
              failAllAndSettle(fallbackErr, 'abort', finalWarnings);
              return;
            }
          }
        }
      }

      if (rescued.ok) {
        if (output === 'array') {
          const finalArr = rescued.finalValue as T[];
          if (rescued.prefixIntact) {
            for (let i = emittedRawPrefix.length; i < finalArr.length; i += 1) {
              elementStreamControl.enqueue(finalArr[i]);
            }
            elementStreamControl.close();
          } else {
            elementStreamControl.error(
              new BusinessException(
                ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
                'Streamed elementStream prefix diverged from repaired final array; consume eventStream or await result.object for canonical array.',
              ),
            );
          }
        } else {
          elementStreamControl.close();
        }

        partialStreamControl.enqueue(rescued.finalValue);
        partialStreamControl.close();
        eventStreamControl.enqueue({
          type: 'final',
          data: rescued.finalValue,
          repaired: true,
          replacesPartial: true,
        });
        eventStreamControl.close();
        usageDeferred.resolve(totalUsage!);
        finishReasonDeferred.resolve(sawFinish ? finishReasonVal : 'repaired');
        warningsDeferred.resolve(finalWarnings);
        objectDeferred.resolve(rescued.finalValue);
        return;
      }
    }

      const finalBizErr = toStructuredOrNormalizedException(primaryFailure);
      failAllAndSettle(finalBizErr, 'error', finalWarnings);
    } catch (fatalErr: any) {
      // 最外层生命周期异常收敛：即使 userSchema.transform()/refine() 直接抛错，也绝不悬挂流与 Deferred Promise
      if (!initialUsageReported) {
        recordInitialUsageOnce(undefined);
      }
      if (isAbortLikeError(fatalErr) || options.abortSignal?.aborted) {
        failAllAndSettle(createAbortError(options.abortSignal?.reason || fatalErr), 'abort', []);
        return;
      }
      const wrappedErr = isAiBusinessException(fatalErr)
        ? fatalErr
        : new BusinessException(
            ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
            fatalErr?.message || 'Unexpected structured output stream failure',
          );
      failAllAndSettle(wrappedErr, 'error', []);
    }
  }

  /**
   * 构造兼容 AI SDK output:'object'|'array' 真实协议的双层校验契约
   */
  private buildStructuredContract<T, O extends StructuredOutputShape>(
    userSchema: z.ZodType<T>,
    output: O,
    wireSchema?: z.ZodTypeAny | JSONSchema7,
  ): StructuredWireContract<T, O> {
    const zodSpec = analyzeAndBuildZodExecutionSpec(userSchema, wireSchema);

    if (output === 'object') {
      return {
        output,
        userSchema,
        zodSpec,
        sdkDriverSchema: zodSpec.driverSchema,
        wireEnvelopeJsonSchema: zodSpec.wireJsonSchema,
        wireEnvelopeAjvValidator: zodSpec.ajvValidator,
        wireEnvelopeDriverZod: zodSpec.driverSchema,
      };
    }

    // output === 'array': 对齐 ai@4.3.19 arrayOutputStrategy -> { elements: item[] }
    const { $schema: _omitSchema, definitions, $defs, ...itemSchemaBody } = zodSpec.wireJsonSchema as any;
    const wireEnvelopeJsonSchema: JSONSchema7 = {
      type: 'object',
      properties: {
        elements: {
          type: 'array',
          items: itemSchemaBody,
        },
      },
      required: ['elements'],
      additionalProperties: false,
      ...(definitions ? { definitions } : {}),
      ...($defs ? { $defs } : {}),
    };

    const wireEnvelopeAjvValidator = compileStrictJsonSchema(wireEnvelopeJsonSchema);
    const wireEnvelopeDriverZod = z.object({ elements: z.array(zodSpec.driverSchema) }).strict();

    return {
      output,
      userSchema,
      zodSpec,
      sdkDriverSchema: zodSpec.driverSchema,
      wireEnvelopeJsonSchema,
      wireEnvelopeAjvValidator,
      wireEnvelopeDriverZod,
    };
  }

  private negotiateModeAndSystem(
    modelId: string,
    providerId: string | undefined,
    explicitMode: StructuredOutputMode | undefined,
    rawSystem: string | undefined,
    wireEnvelopeJsonSchema: JSONSchema7,
  ): { effectiveSystem?: string; modeUsed: StructuredOutputMode } {
    const meta = this.capabilityRegistry?.getModel(modelId, providerId);
    const modeUsed: StructuredOutputMode = explicitMode
      ? explicitMode
      : meta?.isReasoningModel || meta?.supportsToolCalling === false
        ? 'json'
        : 'auto';

    let effectiveSystem = rawSystem;
    if (modeUsed === 'json') {
      const schemaInstruction = `Return ONLY valid JSON conforming strictly to this JSON schema:\n${JSON.stringify(wireEnvelopeJsonSchema)}`;
      effectiveSystem = effectiveSystem
        ? `${effectiveSystem}\n\n${schemaInstruction}`
        : schemaInstruction;
    }
    return { effectiveSystem, modeUsed };
  }

  private assertCapabilityAndBudget(params: {
    modelId: string;
    providerId?: string;
    systemPrompt?: string;
    prompt?: string;
    messages?: ModelMessage[];
    schemaJsonText: string;
    baseEstimatedTokens?: number;
    maxOutputTokensBudget?: number;
    requiresStructuredOutput: boolean;
    modeUsed: StructuredOutputMode;
  }): { effectiveMaxTokens: number } {
    const requestedMax =
      (params.maxOutputTokensBudget ?? 0) > 0
        ? params.maxOutputTokensBudget!
        : DEFAULT_OUTPUT_TOKENS;

    const estimatedTokens = estimateRequestInputTokens({
      systemPrompt: params.systemPrompt,
      prompt: params.prompt,
      messages: params.messages,
      schemaText: params.schemaJsonText,
      baseEstimatedTokens: params.baseEstimatedTokens,
    });

    if (this.capabilityRegistry) {
      const res = this.capabilityRegistry.validateTaskCapability(
        params.modelId,
        {
          requiresVision: false,
          requiresToolCalling: params.modeUsed === 'tool',
          requiresStructuredOutput: params.requiresStructuredOutput,
          estimatedTokens,
          maxOutputTokensBudget: requestedMax,
        },
        params.providerId,
      );
      return { effectiveMaxTokens: res.effectiveMaxTokens };
    }

    return { effectiveMaxTokens: requestedMax };
  }

  private async resolveLanguageModel<T, O extends StructuredOutputShape>(
    options: StructuredOutputBaseOptions<T, O>,
    modeUsed: StructuredOutputMode,
  ): Promise<LanguageModel> {
    if (options.model) {
      return options.model;
    }
    const body = {
      modelId: options.modelId,
      providerId: options.providerId,
      response_format: {
        type: modeUsed === 'json' ? 'json_object' : 'json_schema',
      },
    };
    if (this.modelFactory) {
      return await this.modelFactory.createModel(body);
    }
    if (this.defaultProviderFactory) {
      return await this.defaultProviderFactory.createModel(body);
    }
    throw new BusinessException(
      ErrorCode.MODEL_CAPABILITY_MISMATCH,
      `No LanguageModel or ModelProviderFactory available to resolve model [${options.modelId}].`,
    );
  }

  /**
   * 仅用无 .transform() 驱动 Schema 验证原始 JSON 线格式文本
   */
  private async tryDeterministicWirePrecheck<T, O extends StructuredOutputShape>(
    rawText: string,
    contract: StructuredWireContract<T, O>,
  ): Promise<
    | { ok: true; wireValue: unknown; unwrappedValue: unknown }
    | { ok: false; diagnostics: SchemaValidationDiagnostic[] }
  > {
    const preRes = await this.robustJsonParser.preValidateStructural(rawText, {
      wireProtocol: contract.output === 'array' ? 'elements-wrapper' : 'object',
      jsonSchema: contract.wireEnvelopeJsonSchema,
      ajvValidator: contract.wireEnvelopeAjvValidator,
      zodSpec: contract.output === 'object' ? contract.zodSpec : undefined,
    });

    if (!preRes.ok) {
      return { ok: false, diagnostics: preRes.diagnostics };
    }

    if (contract.output === 'array' && contract.wireEnvelopeDriverZod) {
      const driverRes = await contract.wireEnvelopeDriverZod.safeParseAsync(preRes.normalizedRawValue);
      if (!driverRes.success) {
        return { ok: false, diagnostics: formatZodErrorDiagnostics(driverRes.error) };
      }
    }

    const unwrappedValue =
      contract.output === 'array'
        ? (preRes.normalizedRawValue as any)?.elements
        : preRes.normalizedRawValue;

    return {
      ok: true,
      wireValue: preRes.normalizedRawValue,
      unwrappedValue,
    };
  }

  /**
   * 唯一终态 userSchema 转换与语义校验（支持 array 前缀 cached 元素零重复转换）
   */
  private async convertValidatedRawOutput<T, O extends StructuredOutputShape>(
    rawUnwrapped: unknown,
    contract: StructuredWireContract<T, O>,
    prefixCache?: {
      emittedRawPrefix: unknown[];
      transformedCache: Map<number, T>;
    },
  ): Promise<
    | { ok: true; value: StructuredOutputValue<T, O>; prefixIntact: boolean }
    | { ok: false; diagnostics: SchemaValidationDiagnostic[] }
  > {
    if (contract.output === 'object') {
      const res = await contract.userSchema.safeParseAsync(rawUnwrapped);
      if (!res.success) {
        return { ok: false, diagnostics: formatZodErrorDiagnostics(res.error) };
      }
      return {
        ok: true,
        value: res.data as StructuredOutputValue<T, O>,
        prefixIntact: true,
      };
    }

    if (!Array.isArray(rawUnwrapped)) {
      return {
        ok: false,
        diagnostics: [{ path: 'elements', message: 'Expected elements array', code: 'invalid_type' }],
      };
    }

    const emittedPrefix = prefixCache?.emittedRawPrefix || [];
    const cacheMap = prefixCache?.transformedCache;
    let prefixIntact = rawUnwrapped.length >= emittedPrefix.length;

    const finalElements: T[] = [];
    for (let i = 0; i < rawUnwrapped.length; i += 1) {
      const rawEl = rawUnwrapped[i];
      if (i < emittedPrefix.length) {
        const matchesEmitted = isDeepEqualJson(rawEl, emittedPrefix[i]);
        if (!matchesEmitted) {
          prefixIntact = false;
        } else if (cacheMap?.has(i)) {
          // 精确复用已缓存前缀元素的转换结果，绝对不重复执行 .transform()
          finalElements.push(cacheMap.get(i)!);
          continue;
        }
      }

      const elRes = await contract.userSchema.safeParseAsync(rawEl);
      if (!elRes.success) {
        return {
          ok: false,
          diagnostics: formatZodErrorDiagnostics(elRes.error).map((d) => ({
            ...d,
            path: d.path === '$' ? `elements[${i}]` : `elements[${i}].${d.path}`,
          })),
        };
      }
      finalElements.push(elRes.data);
    }

    return {
      ok: true,
      value: finalElements as StructuredOutputValue<T, O>,
      prefixIntact,
    };
  }

  /**
   * 共享 Stage-2 有界外层反思自愈循环（每轮动态重算完整输入与剩余预算）
   */
  private async runOuterStructuredReflectionLoop<T, O extends StructuredOutputShape>(params: {
    model: LanguageModel;
    options: StructuredOutputBaseOptions<T, O>;
    contract: StructuredWireContract<T, O>;
    modeUsed: StructuredOutputMode;
    seedRawText?: string;
    seedDiagnostics: SchemaValidationDiagnostic[];
    maxAttempts: number;
    emittedRawPrefix?: unknown[];
    transformedCache?: Map<number, T>;
    onReflectionUsage: (usage: unknown, attempt: number) => void;
  }): Promise<{
    value: StructuredOutputValue<T, O>;
    prefixIntact: boolean;
    finishReason?: string;
    warnings?: unknown[];
    attemptsUsed: number;
  }> {
    const {
      model,
      options,
      contract,
      modeUsed,
      seedRawText,
      seedDiagnostics,
      maxAttempts,
      emittedRawPrefix,
      transformedCache,
      onReflectionUsage,
    } = params;

    const schemaJsonText = JSON.stringify(contract.wireEnvelopeJsonSchema);
    const reflectionSystem = [
      'You are a strict structured JSON repair assistant.',
      'Return ONLY a single valid JSON entity matching the target JSON Schema without markdown fences or prose.',
      options.output === 'array'
        ? 'Wrap the array strictly inside {"elements": [...]}.'
        : '',
    ]
      .filter(Boolean)
      .join(' ');

    const originalIntent = truncateStr(
      options.prompt ||
        (Array.isArray(options.messages) && options.messages.length > 0
          ? JSON.stringify(options.messages.slice(-3))
          : ''),
      2000,
    );

    const reflectionMessages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          originalIntent ? `Original task intent:\n${originalIntent}` : '',
          `Target JSON Schema:\n${schemaJsonText}`,
          seedRawText ? `\nPrevious malformed output:\n${truncateStr(seedRawText, 6000)}` : '',
          `\nValidation diagnostics:\n${formatInlineDiagnostics(seedDiagnostics)}`,
          '\nFix ALL errors and return ONLY the compliant JSON.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    let lastDiagnostics = seedDiagnostics;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (options.abortSignal?.aborted) {
        throw createAbortError(options.abortSignal.reason);
      }

      // 每轮调用前重算完整反思消息 + Schema 的真实输入与剩余输出预算，超限绝不盲发上游
      let roundBudget: { effectiveMaxTokens: number };
      try {
        roundBudget = this.assertCapabilityAndBudget({
          modelId: options.modelId,
          providerId: options.providerId,
          systemPrompt: reflectionSystem,
          messages: reflectionMessages,
          schemaJsonText,
          maxOutputTokensBudget: options.maxOutputTokensBudget ?? options.maxTokens,
          requiresStructuredOutput: false,
          modeUsed,
        });
      } catch (budgetErr) {
        // 渐进压缩一次再重算
        if (reflectionMessages.length > 1) {
          reflectionMessages.splice(1, reflectionMessages.length - 2);
          reflectionMessages[0] = {
            role: 'user',
            content: `Target Schema:\n${schemaJsonText}\nErrors:\n${truncateStr(formatInlineDiagnostics(lastDiagnostics), 1000)}\nReturn ONLY valid JSON.`,
          };
          roundBudget = this.assertCapabilityAndBudget({
            modelId: options.modelId,
            providerId: options.providerId,
            systemPrompt: reflectionSystem,
            messages: reflectionMessages,
            schemaJsonText,
            maxOutputTokensBudget: options.maxOutputTokensBudget ?? options.maxTokens,
            requiresStructuredOutput: false,
            modeUsed,
          });
        } else {
          throw budgetErr;
        }
      }

      let genRes: any;
      try {
        genRes = await generateText({
          model,
          instructions: reflectionSystem,
          messages: reflectionMessages,
          maxOutputTokens: roundBudget.effectiveMaxTokens,
          abortSignal: options.abortSignal,
        });
      } catch (err: any) {
        onReflectionUsage((err as any)?.usage, attempt);
        if (isAbortLikeError(err) || options.abortSignal?.aborted) {
          throw err;
        }
        const norm = isAiBusinessException(err) ? err : toStructuredOrNormalizedException(err);
        throw norm;
      }

      onReflectionUsage(genRes?.usage, attempt);
      const responseText = genRes.text;

      // 先无副作用 precheck 筛除残缺格式（不浪费/污染 .transform）
      const wireCheck = await awaitWithAbort(
        this.tryDeterministicWirePrecheck(responseText, contract),
        options.abortSignal,
      );
      if (!wireCheck.ok) {
        lastDiagnostics = wireCheck.diagnostics;
        reflectionMessages.push(
          { role: 'assistant', content: truncateStr(responseText, 1200) },
          {
            role: 'user',
            content: `Still invalid JSON/schema:\n${formatInlineDiagnostics(lastDiagnostics)}\nReturn ONLY valid JSON.`,
          },
        );
        continue;
      }

      // 预检通过后按需复用前缀 cache 并执行唯一 1 次 userSchema 转换与语义核验
      const converted = await awaitWithAbort(
        this.convertValidatedRawOutput(
          wireCheck.unwrappedValue,
          contract,
          emittedRawPrefix && transformedCache
            ? { emittedRawPrefix, transformedCache }
            : undefined,
        ),
        options.abortSignal,
      );

      if (converted.ok) {
        return {
          value: converted.value,
          prefixIntact: converted.prefixIntact,
          finishReason: genRes.finishReason,
          warnings: genRes.warnings,
          attemptsUsed: attempt,
        };
      }

      lastDiagnostics = converted.diagnostics;
      reflectionMessages.push(
        { role: 'assistant', content: truncateStr(responseText, 1200) },
        {
          role: 'user',
          content: `Failed semantic constraints:\n${formatInlineDiagnostics(lastDiagnostics)}\nFix ALL errors and return ONLY valid JSON.`,
        },
      );
    }

    throw new BusinessException(
      ErrorCode.AI_STRUCTURED_OUTPUT_FAILED,
      `Structured output failed after ${maxAttempts} repair attempts: ${formatInlineDiagnostics(lastDiagnostics)}`,
      { diagnostics: lastDiagnostics },
    );
  }
}

export interface ControllableStream<T> {
  stream: ReadableStream<T>;
  enqueue: (chunk: T) => void;
  close: () => void;
  error: (err: unknown) => void;
}

export function createControllableReadableStream<T>(): ControllableStream<T> {
  let controllerRef!: ReadableStreamDefaultController<T>;
  let terminated = false;

  const stream = new ReadableStream<T>({
    start(ctrl) {
      controllerRef = ctrl;
    },
  });

  return {
    stream,
    enqueue(chunk: T) {
      if (terminated) return;
      controllerRef.enqueue(chunk);
    },
    close() {
      if (terminated) return;
      terminated = true;
      controllerRef.close();
    },
    error(err: unknown) {
      if (terminated) return;
      terminated = true;
      controllerRef.error(err);
    },
  };
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function clampAttempts(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_MAX_REPAIR_ATTEMPTS;
  }
  return Math.min(Math.max(Math.floor(raw), 0), MAX_REPAIR_ATTEMPTS_CAP);
}

export function isRepairableStructuredError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (isAiBusinessException(err)) return false;
  return (
    NoObjectGeneratedError.isInstance(err) ||
    JSONParseError.isInstance(err) ||
    TypeValidationError.isInstance(err)
  );
}

export function extractStructuredErrorDiagnostics(err: unknown): SchemaValidationDiagnostic[] {
  if (!err || typeof err !== 'object') return [];
  const cause = (err as any).cause ?? err;
  if (cause && Array.isArray((cause as any).issues)) {
    return formatZodErrorDiagnostics(cause as z.ZodError);
  }
  const msg = (cause as any)?.message || (err as any)?.message;
  return msg ? [{ path: '$', message: String(msg), code: (err as any)?.name || 'error' }] : [];
}

export function toStructuredOrNormalizedException(err: unknown): BusinessException {
  if (isAiBusinessException(err)) return err;
  const norm = normalizeProviderError(err);
  return new BusinessException(norm.code, norm.message, norm.data);
}

export function formatInlineDiagnostics(diagnostics: SchemaValidationDiagnostic[]): string {
  return diagnostics.map((d) => `[${d.path}]: ${d.message}`).join('; ');
}

function cloneJsonValue<T>(v: T): T {
  return structuredClone(v);
}

export function truncateStr(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 14))}...(truncated)`;
}

export async function boundedResolveUsage(sdkResult: any): Promise<unknown> {
  if (!sdkResult?.usage || typeof sdkResult.usage.then !== 'function') return undefined;
  return await Promise.race([
    sdkResult.usage.catch(() => undefined),
    new Promise((resolve) => setTimeout(() => resolve(undefined), 10)),
  ]);
}

export async function boundedResolveWarnings(sdkResult: any): Promise<unknown[]> {
  if (!sdkResult?.warnings || typeof sdkResult.warnings.then !== 'function') return [];
  const res = await Promise.race([
    sdkResult.warnings.catch(() => []),
    new Promise<unknown[]>((resolve) => setTimeout(() => resolve([]), 10)),
  ]);
  return Array.isArray(res) ? res : [];
}
