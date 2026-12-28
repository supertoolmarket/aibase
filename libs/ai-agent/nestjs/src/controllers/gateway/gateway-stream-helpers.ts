import type { Logger } from '@nestjs/common';
import type { Response } from 'express';
import {
  ErrorCode,
  TaskStatus,
  deserializeAiStreamError,
  type AgentExitReason,
  type AgentTaskSnapshot,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';
import type { RingChunkBufferService, ChunkItem } from '../../services/ring-chunk-buffer.service';
import type { TaskEventBuffer } from '../../runtime/task-event-buffer';
import type { TaskRegistryService } from '../../services/task-registry.service';
import type { RunAbortManager } from '../../runtime/run-abort-manager';
import type { TokenBudgetTracker } from '../../runtime/agent-loop-controller';
import type { TokenCounterService } from '../../telemetry/token-counter';
import type { AiMetricsCollectorService } from '../../telemetry/metrics.interceptor';
import type { OtelTracingService } from '../../telemetry/otel-tracing';
import type { TenantQuotaService } from '../../quota/rate-limiter.guard';
import {
  accumulateUsage,
  appendReasoningDelta,
  appendReasoningSignature,
  appendRedactedReasoning,
  settleDanglingToolInvocationsOnMessage,
} from './gateway-protocol.utils';
import { normalizeV7Usage } from '../../utils/ai-sdk-bridge';

export interface StepUsageCacheMeta {
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
}

/**
 * 幂等累加单步模型用量至任务上下文数据（按 stepKey 去重）
 */
export function commitStepUsageOnTaskRecord(
  taskRecordData: any,
  stepKey: string,
  usage: any,
  cacheMeta?: StepUsageCacheMeta,
): void {
  if (!taskRecordData) return;
  taskRecordData.settledSteps = taskRecordData.settledSteps || new Set<string>();
  if (taskRecordData.settledSteps.has(stepKey)) return;
  taskRecordData.settledSteps.add(stepKey);
  const normalizedUsage = normalizeV7Usage(usage) ?? usage;
  taskRecordData.usage = accumulateUsage(taskRecordData.usage, normalizedUsage, cacheMeta);
}

/**
 * Extract DeepSeek / OpenAI prompt cache metrics from AI SDK providerMetadata or v7 usage details.
 */
export function extractProviderCacheTokens(event: any): StepUsageCacheMeta {
  const meta = (event?.providerMetadata || event?.experimental_providerMetadata) as any;
  let hit: number | undefined;
  let miss: number | undefined;
  if (meta?.deepseek) {
    hit = meta.deepseek.promptCacheHitTokens ?? meta.deepseek.prompt_cache_hit_tokens;
    miss = meta.deepseek.promptCacheMissTokens ?? meta.deepseek.prompt_cache_miss_tokens;
  } else if (meta?.openai) {
    hit = meta.openai.cachedPromptTokens;
  }
  const usageDetails = event?.usage?.inputTokenDetails;
  if (hit === undefined && typeof usageDetails?.cacheReadTokens === 'number') {
    hit = usageDetails.cacheReadTokens;
  }
  if (miss === undefined && typeof usageDetails?.noCacheTokens === 'number') {
    miss = usageDetails.noCacheTokens;
  }
  return {
    promptCacheHitTokens: hit,
    promptCacheMissTokens: miss,
  };
}

/**
 * Settle token usage, cache hit metrics, and budget tracker from streamText onFinish events.
 */
export function settleStepUsageOnFinish(params: {
  taskRecordData: any;
  stepKey: string;
  event: any;
  budgetTracker?: TokenBudgetTracker;
  requestId: string;
}): StepUsageCacheMeta {
  const { taskRecordData, stepKey, event, budgetTracker, requestId } = params;
  const cacheMeta = extractProviderCacheTokens(event);
  const normalizedUsage = normalizeV7Usage(event?.usage);
  if (taskRecordData) {
    if (cacheMeta.promptCacheHitTokens !== undefined) {
      taskRecordData.promptCacheHitTokens =
        (taskRecordData.promptCacheHitTokens ?? 0) + cacheMeta.promptCacheHitTokens;
    }
    if (cacheMeta.promptCacheMissTokens !== undefined) {
      taskRecordData.promptCacheMissTokens =
        (taskRecordData.promptCacheMissTokens ?? 0) + cacheMeta.promptCacheMissTokens;
    }
    if (normalizedUsage) {
      commitStepUsageOnTaskRecord(taskRecordData, stepKey, normalizedUsage, cacheMeta);
    }
  }
  if (budgetTracker && normalizedUsage) {
    budgetTracker.settle(requestId, normalizedUsage as any);
  }
  return cacheMeta;
}

/**
 * Attach catch handlers to all Promise-like properties on AI SDK v7 StreamTextResult
 * to prevent unhandled rejections when streams abort or end without a finish chunk.
 */
export function attachStreamSafePromiseCatchers(result: any): void {
  if (!result) return;
  const promiseProps = [
    'text',
    'finishReason',
    'rawFinishReason',
    'warnings',
    'usage',
    'totalUsage',
    'response',
    'request',
    'steps',
    'content',
    'reasoning',
    'reasoningText',
    'sources',
    'files',
    'toolCalls',
    'toolResults',
    'providerMetadata',
    'output',
  ];
  for (const prop of promiseProps) {
    const val = result[prop];
    if (val && typeof val.then === 'function') {
      Promise.resolve(val).catch(() => {});
    }
  }
}

export interface WrapGatewayResponseStreamParams {
  res: Response;
  taskId: string;
  taskRecord: any;
  body: any;
  getModel: () => any;
  tools: Record<string, any> | undefined;
  requestStartedAt: number;
  getEstInputTokensForQuota: () => number;
  storageCtxForChat: AiStorageRequestContext;
  context: any;
  composedSystemPrompt?: string;
  activeSkillsForStream?: any[];
  kbCitationsForStream?: any[];
  chunkBuffer?: RingChunkBufferService;
  tokenCounterService?: TokenCounterService;
  tenantQuotaService?: TenantQuotaService;
  metricsCollector?: AiMetricsCollectorService;
  otelTracing?: OtelTracingService;
  logger: Logger;
  appendGatewayEvent: (taskId: string, raw: string) => ChunkItem;
  processToolCallMetadataAndTicket: (
    taskId: string,
    taskRecord: any,
    tc: { toolCallId: string; toolName: string; args?: any },
    tools: Record<string, any> | undefined,
    lastMsg: any,
    options?: { alreadyValidatedByAiSdk?: boolean },
  ) => {
    metaItem: Record<string, any>;
    metaChunk: string;
    executor: 'server' | 'client';
    normalizedArgs: Record<string, any>;
  };
  collectExpectedClientToolIds: (data: any) => string[];
  collectExpectedHitlToolIds: (data: any) => string[];
  hasHitlPreflightTools?: (data: any) => boolean;
}

/**
 * 包装 Express Response 的 write/end，拦截 AI SDK 4 Data Stream 协议行并转为带序号的 SSE 帧，
 * 同步维护 lastMsg 快照、工具调用/结果状态、用量账本、遥测指标与 OTel 链路跨度。
 */
export function wrapGatewayResponseStream(params: WrapGatewayResponseStreamParams): void {
  const {
    res,
    taskId,
    taskRecord,
    body,
    getModel,
    tools,
    requestStartedAt,
    getEstInputTokensForQuota,
    storageCtxForChat,
    context,
    composedSystemPrompt,
    activeSkillsForStream = [],
    kbCitationsForStream = [],
    chunkBuffer,
    tokenCounterService,
    tenantQuotaService,
    metricsCollector,
    otelTracing,
    logger,
    appendGatewayEvent,
    processToolCallMetadataAndTicket,
    collectExpectedClientToolIds,
    collectExpectedHitlToolIds,
    hasHitlPreflightTools,
  } = params;

  let lineBuffer = '';

  if (chunkBuffer && typeof res.write === 'function' && !(res as any).__chunkBufferWrapped) {
    const originalWrite = res.write.bind(res);
    (res as any).__chunkBufferWrapped = true;
    (res as any).__originalWrite = originalWrite;

    res.write = (chunk: any, ...args: any[]): boolean => {
      const raw =
        typeof chunk === 'string'
          ? chunk
          : chunk instanceof Uint8Array || Buffer.isBuffer(chunk)
          ? Buffer.from(chunk).toString('utf-8')
          : String(chunk || '');
      if (raw) {
        // 若已经是标准 SSE 格式分块（如 resume 广播写入），直接原样透传，绝不重复入缓冲引发环路
        if (raw.startsWith('id: ') || raw.startsWith('data: ') || raw.startsWith('event: ') || raw.startsWith(': ')) {
          return originalWrite(chunk, ...args);
        }

        lineBuffer += raw;
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() ?? '';

        for (const line of lines) {
          let trimmed = line.trim();
          if (!trimmed) continue;

          if (taskRecord?.data) {
            taskRecord.data.streamStarted = true;
            if (!taskRecord.data.firstTokenAt) {
              taskRecord.data.firstTokenAt = Date.now();
            }
            if (taskRecord.data.messages) {
              let lastMsg = taskRecord.data.messages[taskRecord.data.messages.length - 1];
              if (!lastMsg || lastMsg.role !== 'assistant') {
                lastMsg = {
                  id: taskRecord.data.assistantMessageId || `asst_${taskId}`,
                  role: 'assistant',
                  content: '',
                  parts: [],
                };
                taskRecord.data.messages.push(lastMsg);
                taskRecord.data.assistantMessageId = lastMsg.id;
              }
            }
          }

          let item: ChunkItem | undefined;
          const lastMsg = taskRecord?.data?.messages?.[taskRecord.data.messages.length - 1];

          // 拦截 9: 工具调用帧，同步解析并追加结构化 tool_metadata 与签名动作票据 (M4/M13)
          if (trimmed.startsWith('9:')) {
            try {
              const tc = JSON.parse(trimmed.slice(2));
              const { metaItem, metaChunk, normalizedArgs } = processToolCallMetadataAndTicket(
                taskId,
                taskRecord,
                tc,
                tools,
                lastMsg,
                { alreadyValidatedByAiSdk: true },
              );
              if (taskRecord?.data?.traceBuilder && tc?.toolCallId && tc?.toolName) {
                taskRecord.data.toolSpans = taskRecord.data.toolSpans || new Map();
                taskRecord.data.toolSpans.set(
                  tc.toolCallId,
                  taskRecord.data.traceBuilder.startSpan(
                    'tool_execute',
                    `ai.tool.execute:${tc.toolName}`,
                  ),
                );
              }
              if (tc.args !== undefined) {
                tc.args = normalizedArgs;
                trimmed = `9:${JSON.stringify(tc)}`;
              }
              const hasMeta = lastMsg?.annotations?.some(
                (a: any) =>
                  (a?.type === 'tool_metadata' || a?.tool_metadata) &&
                  a.toolCallId === tc.toolCallId,
              );
              if (!hasMeta) {
                const metaBuf = appendGatewayEvent(taskId, metaChunk);
                originalWrite(`id: ${metaBuf.seq}\ndata: ${metaChunk}\n\n`);
                if (lastMsg) {
                  lastMsg.annotations = lastMsg.annotations || [];
                  lastMsg.annotations.push(metaItem);
                }
              }
            } catch {
              // ignore
            }
            item = appendGatewayEvent(taskId, trimmed);
          } else {
            if (!trimmed.startsWith('d:') && !trimmed.startsWith('3:')) {
              item = appendGatewayEvent(taskId, trimmed);
            }

            if (lastMsg) {
              if (trimmed.startsWith('0:')) {
                try {
                  const text = JSON.parse(trimmed.slice(2));
                  lastMsg.content = (lastMsg.content || '') + text;
                  lastMsg.parts = lastMsg.parts || [];
                  const lastP = lastMsg.parts[lastMsg.parts.length - 1];
                  if (lastP && lastP.type === 'text') {
                    lastP.text += text;
                  } else {
                    lastMsg.parts.push({ type: 'text', text });
                  }
                } catch {
                  // ignore
                }
              } else if (
                trimmed.startsWith('g:') ||
                (trimmed.startsWith('f:') && trimmed.includes('"text"'))
              ) {
                // g: 真实思考链增量 (REASONING_DELTA)
                try {
                  const r = JSON.parse(trimmed.slice(2));
                  const rText = typeof r === 'string' ? r : r?.text || JSON.stringify(r);
                  appendReasoningDelta(lastMsg, rText);
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('f:')) {
                // f: 步骤开始标志 (START_STEP) - 首帧对齐前端 stepCount=1，后续步骤递增
                if (!taskRecord.data.hasSeenStepFrame) {
                  taskRecord.data.hasSeenStepFrame = true;
                } else {
                  taskRecord.data.stepCount = (taskRecord.data.stepCount || 1) + 1;
                }
                try {
                  const parsed = JSON.parse(trimmed.slice(2));
                  parsed.messageId = parsed.messageId || lastMsg.id;
                  trimmed = `f:${JSON.stringify(parsed)}`;
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('h:')) {
                // h: 引用来源 (Source Part)
                try {
                  const src = JSON.parse(trimmed.slice(2));
                  lastMsg.sources = lastMsg.sources || [];
                  lastMsg.sources.push(src);
                  lastMsg.parts = lastMsg.parts || [];
                  lastMsg.parts.push({ type: 'source', source: src });
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('k:')) {
                // k: 文件分块 (File Part)
                try {
                  const f = JSON.parse(trimmed.slice(2));
                  lastMsg.files = lastMsg.files || [];
                  lastMsg.files.push(f);
                  lastMsg.parts = lastMsg.parts || [];
                  lastMsg.parts.push({ type: 'file', ...f });
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('i:')) {
                // i: 脱敏思考内容 (Redacted Reasoning)
                try {
                  const rr = JSON.parse(trimmed.slice(2));
                  const rrText = typeof rr === 'string' ? rr : (rr?.data || rr?.text || JSON.stringify(rr));
                  appendRedactedReasoning(lastMsg, rrText);
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('j:')) {
                // j: 思考签名校验 (Reasoning Signature)
                try {
                  const parsed = JSON.parse(trimmed.slice(2));
                  const sig = typeof parsed === 'string' ? parsed : (parsed?.signature || '');
                  appendReasoningSignature(lastMsg, sig);
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('8:')) {
                // 消息注解 (Message Annotations)
                try {
                  const ann = JSON.parse(trimmed.slice(2));
                  lastMsg.annotations = lastMsg.annotations || [];
                  if (Array.isArray(ann)) {
                    lastMsg.annotations.push(...ann);
                  } else {
                    lastMsg.annotations.push(ann);
                  }
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('a:')) {
                // 工具结果 (Tool Result)
                try {
                  const tr = JSON.parse(trimmed.slice(2));
                  lastMsg.toolInvocations = lastMsg.toolInvocations || [];
                  const inv = lastMsg.toolInvocations.find(
                    (p: any) => p.toolCallId === tr.toolCallId,
                  );
                  if (inv) {
                    inv.state = 'result';
                    inv.result = tr.result;
                  }
                  if (Array.isArray(lastMsg.parts)) {
                    const partInv = lastMsg.parts.find(
                      (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === tr.toolCallId,
                    );
                    if (partInv?.toolInvocation) {
                      partInv.toolInvocation.state = 'result';
                      partInv.toolInvocation.result = tr.result;
                    }
                  }
                  const resolvedToolName = inv?.toolName || tr.toolName;
                  taskRecord?.data?.toolSpans?.get(tr.toolCallId)?.end('ok');
                  taskRecord.data.stepServerResults = taskRecord.data.stepServerResults || [];
                  taskRecord.data.stepServerResults.push({
                    toolCallId: tr.toolCallId,
                    toolName: resolvedToolName,
                    args: inv?.args,
                    result: tr.result,
                    isWriteOperation: Boolean(resolvedToolName && tools?.[resolvedToolName]?.isWriteOperation),
                  });
                  if (taskRecord.data.pendingTools) {
                    taskRecord.data.pendingTools = taskRecord.data.pendingTools.filter(
                      (p: any) => p.toolCallId !== tr.toolCallId,
                    );
                  }
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('3:')) {
                // 3: 流错误分块 (ERROR_PART) - 暂存错误信息供 reader 退出后统一收口
                try {
                  const errPayload = JSON.parse(trimmed.slice(2));
                  const normalizedError =
                    typeof errPayload === 'string'
                      ? deserializeAiStreamError(errPayload)
                      : errPayload;
                  taskRecord.data.error = normalizedError;
                  settleDanglingToolInvocationsOnMessage(
                    lastMsg,
                    {
                      error: normalizedError?.message || 'Tool execution failed',
                      ...(normalizedError?.code !== undefined
                        ? { code: normalizedError.code }
                        : {}),
                    },
                    false,
                  );
                } catch {
                  // ignore
                }
                continue;
              } else if (trimmed.startsWith('e:')) {
                // e: 步骤完成帧 (FINISH_STEP)
                try {
                  const e = JSON.parse(trimmed.slice(2));
                  if (e.finishReason) {
                    taskRecord.data.lastFinishReason = e.finishReason;
                  }
                } catch {
                  // ignore
                }
              } else if (trimmed.startsWith('d:')) {
                // 结束帧与用量 (Finish / Usage)
                try {
                  const d = JSON.parse(trimmed.slice(2));
                  if (d.finishReason) {
                    taskRecord.data.lastFinishReason = d.finishReason;
                  }
                  const hit =
                    taskRecord?.data?.promptCacheHitTokens ??
                    d.usage?.promptCacheHitTokens ??
                    (d.usage as any)?.cachedPromptTokens;
                  const miss =
                    taskRecord?.data?.promptCacheMissTokens ??
                    d.usage?.promptCacheMissTokens;

                  if (d.usage) {
                    commitStepUsageOnTaskRecord(taskRecord?.data, 'step-0', d.usage, {
                      promptCacheHitTokens: hit,
                      promptCacheMissTokens: miss,
                    });
                  }

                  const totalHit =
                    taskRecord?.data?.usage?.promptCacheHitTokens ??
                    taskRecord?.data?.promptCacheHitTokens ??
                    hit;
                  const totalMiss =
                    taskRecord?.data?.usage?.promptCacheMissTokens ??
                    taskRecord?.data?.promptCacheMissTokens ??
                    miss;

                  if (
                    d.finishReason !== 'tool-calls' &&
                    !taskRecord?.data?.usageAnnotationEmitted &&
                    (totalHit !== undefined || totalMiss !== undefined || taskRecord?.data?.usage)
                  ) {
                    taskRecord.data.usageAnnotationEmitted = true;
                    const durationMs = Date.now() - requestStartedAt;
                    const ttftMs = Math.max(0, taskRecord.data.firstTokenAt - requestStartedAt);
                    const activeModelId = String(body?.modelId || getModel()?.modelId || 'deepseek-chat');
                    const breakdown = tokenCounterService?.computeUsageBreakdown({
                      modelId: activeModelId,
                      usage: {
                        ...(taskRecord?.data?.usage || d.usage || {}),
                        promptCacheHitTokens: totalHit ?? 0,
                        ...(totalMiss !== undefined ? { promptCacheMissTokens: totalMiss } : {}),
                      },
                      ttftMs,
                      durationMs,
                    });
                    if (breakdown && taskRecord?.data) {
                      taskRecord.data.lastBreakdown = breakdown;
                    }

                    if (
                      tenantQuotaService &&
                      storageCtxForChat?.tenantId &&
                      breakdown &&
                      !taskRecord?.data?.quotaSettled
                    ) {
                      taskRecord.data.quotaSettled = true;
                      void tenantQuotaService
                        .settleUsage(
                          storageCtxForChat,
                          {
                            tenantId: storageCtxForChat.tenantId,
                            memberId: storageCtxForChat.memberId,
                            sessionId: body?.sessionId,
                            taskId,
                            modelId: activeModelId,
                            usage: breakdown,
                          },
                          taskRecord?.data?.reservedQuotaTokens ?? getEstInputTokensForQuota(),
                        )
                        .catch((err: any) =>
                          logger.warn(`Quota settleUsage failed: ${err?.message || err}`),
                        );
                    }

                    if (metricsCollector && storageCtxForChat?.tenantId) {
                      metricsCollector.recordSample({
                        tenantId: storageCtxForChat.tenantId,
                        modelId: activeModelId,
                        ttftMs,
                        totalDurationMs: durationMs,
                        promptTokens: breakdown?.promptTokens ?? 0,
                        completionTokens: breakdown?.completionTokens ?? 0,
                        estimatedCostCny: breakdown?.estimatedCostCny ?? 0,
                        ok: !taskRecord?.data?.error,
                      });
                    }

                    if (
                      otelTracing &&
                      storageCtxForChat?.tenantId &&
                      taskRecord?.data?.traceBuilder &&
                      taskRecord?.data?.lastFinishReason !== 'tool-calls'
                    ) {
                      taskRecord.data.tracePersisted = true;
                      taskRecord.data.llmSpan?.end(taskRecord?.data?.error ? 'error' : 'ok');
                      void otelTracing
                        .finishAndPersist(
                          storageCtxForChat,
                          taskRecord.data.traceBuilder,
                          {
                            status: taskRecord?.data?.error ? 'error' : 'ok',
                            ttftMs,
                            totalDurationMs: durationMs,
                            promptTokens: breakdown?.promptTokens ?? 0,
                            completionTokens: breakdown?.completionTokens ?? 0,
                            estimatedCostCny: breakdown?.estimatedCostCny ?? 0,
                            errorMessage: taskRecord?.data?.error?.message,
                          },
                        )
                        .catch((err: any) =>
                          logger.warn(`Otel finishAndPersist failed: ${err?.message || err}`),
                        );
                    }

                    const usageMetaItem = {
                      type: 'usage_metadata',
                      promptCacheHitTokens: breakdown?.promptCacheHitTokens ?? totalHit ?? 0,
                      promptCacheMissTokens: breakdown?.promptCacheMissTokens ?? totalMiss ?? 0,
                      ...(breakdown
                        ? {
                            estimatedCostCny: breakdown.estimatedCostCny,
                            cacheSavedCny: breakdown.cacheSavedCny,
                            cacheHitRate: breakdown.cacheHitRate,
                            ttftMs: breakdown.ttftMs,
                            durationMs: breakdown.durationMs,
                          }
                        : {}),
                    };
                    const annChunk = `8:${JSON.stringify([usageMetaItem])}`;
                    const annBuf = appendGatewayEvent(taskId, annChunk);
                    originalWrite(`id: ${annBuf.seq}\ndata: ${annChunk}\n\n`);
                    if (lastMsg) {
                      lastMsg.annotations = lastMsg.annotations || [];
                      lastMsg.annotations.push(usageMetaItem);
                    }

                    const allowDebugProbe =
                      (process.env.NODE_ENV !== 'production' ||
                        storageCtxForChat?.isPlatformOperator) &&
                      body?.debug !== false;
                    if (allowDebugProbe && !taskRecord?.data?.debugProbeEmitted) {
                      taskRecord.data.debugProbeEmitted = true;
                      const probePayload = {
                        taskId,
                        modelId: activeModelId,
                        ttftMs: breakdown?.ttftMs,
                        durationMs: breakdown?.durationMs ?? durationMs,
                        systemPrompt: composedSystemPrompt,
                        viewport: body?.viewport
                          ? {
                              pathname: body.viewport.pathname,
                              title: body.viewport.title,
                              matchedRoute: body.viewport.matchedRoute,
                            }
                          : undefined,
                        businessContext: body?.viewport?.businessContext,
                        activatedSkills: activeSkillsForStream,
                        kbCitations: kbCitationsForStream,
                        usage: breakdown,
                        createdAt: new Date().toISOString(),
                      };
                      const probeItem = { type: 'debug_probe', payload: probePayload };
                      const probeChunk = `8:${JSON.stringify([probeItem])}`;
                      const probeBuf = appendGatewayEvent(taskId, probeChunk);
                      originalWrite(`id: ${probeBuf.seq}\ndata: ${probeChunk}\n\n`);
                      if (lastMsg) {
                        lastMsg.annotations = lastMsg.annotations || [];
                        lastMsg.annotations.push(probeItem);
                      }
                    }
                  }

                  // 完成帧读取已结算的累计结果，不再覆盖累计值
                  if (d.usage && taskRecord?.data?.usage) {
                    d.usage = taskRecord.data.usage;
                    trimmed = `d:${JSON.stringify(d)}`;
                  }
                } catch {
                  // ignore
                }

                const expectedClientIds = collectExpectedClientToolIds(taskRecord?.data);
                const expectedHitlIds = collectExpectedHitlToolIds(taskRecord?.data);
                const isToolCallsStep =
                  taskRecord?.data?.lastFinishReason === 'tool-calls' ||
                  (taskRecord?.data?.pendingTools?.length ?? 0) > 0 ||
                  expectedClientIds.length > 0 ||
                  expectedHitlIds.length > 0;
                if (!isToolCallsStep && !taskRecord?.data?.interactive) {
                  // 若为非 interactive 正常终结，抑制 AI SDK 原生 d: 帧透传，交由 finalizeTaskLifecycle 统一落库后权威下发
                  continue;
                }
                if (
                  expectedHitlIds.length > 0 &&
                  !taskRecord?.data?.waitingApprovalLifecycleEmitted &&
                  !hasHitlPreflightTools?.(taskRecord?.data)
                ) {
                  taskRecord.data.waitingApprovalLifecycleEmitted = true;
                  const lifecycleChunk = `8:${JSON.stringify([{ type: 'task_lifecycle', status: TaskStatus.WAITING_APPROVAL }])}`;
                  const lifecycleBuf = appendGatewayEvent(taskId, lifecycleChunk);
                  originalWrite(`id: ${lifecycleBuf.seq}\ndata: ${lifecycleChunk}\n\n`);
                }

                item = appendGatewayEvent(taskId, trimmed);
              }
            }
          }

          // 权威序号与标准 SSE 帧格式下发
          if (item) {
            originalWrite(`id: ${item.seq}\ndata: ${trimmed}\n\n`);
          } else {
            originalWrite(`data: ${trimmed}\n\n`);
          }
        }
      }
      return true;
    };
  }

  if (chunkBuffer && typeof res.end === 'function') {
    const originalEnd = res.end.bind(res);
    res.end = (...args: any[]): Response => {
      if (lineBuffer.trim()) {
        const trimmed = lineBuffer.trim();
        if (!trimmed.startsWith('3:') && !trimmed.startsWith('d:')) {
          const item = appendGatewayEvent(taskId, trimmed);
          (res.write as any)(`id: ${item.seq}\ndata: ${trimmed}\n\n`);
        }
        lineBuffer = '';
      }
      return (originalEnd as any)(...args);
    };
  }
}

export interface ConsumeDataStreamReaderParams {
  dataStream: ReadableStream<Uint8Array | string>;
  res: Response;
  taskId: string;
  taskRecord: any;
  context: any;
  body: any;
  stepAbortCtx?: { dispose: () => void };
  taskRegistry?: TaskRegistryService;
  runAbortManager?: RunAbortManager;
  chunkBuffer?: RingChunkBufferService;
  eventBuffer?: TaskEventBuffer;
  logger: Logger;
  collectExpectedClientToolIds: (data: any) => string[];
  collectExpectedHitlToolIds: (data: any) => string[];
  finalizeTaskLifecycle: (
    taskId: string,
    record: any,
    outcome: any,
    writeFn?: (frame: ChunkItem) => void,
  ) => Promise<void>;
  persistAssistantProgress: (taskId: string, record: any) => Promise<void>;
  handleToolCallsStepFinish: (
    taskId: string,
    record: any,
    context: any,
    body: any,
    writeToRes?: (frame: ChunkItem) => void,
  ) => Promise<void>;
}

/**
 * 安全消费 AI SDK dataStream，处理 AbortError 取消快照及连接结束前的终态收口。
 */
export async function consumeDataStreamReader(params: ConsumeDataStreamReaderParams): Promise<void> {
  const {
    dataStream,
    res,
    taskId,
    taskRecord,
    context,
    body,
    stepAbortCtx,
    taskRegistry,
    runAbortManager,
    chunkBuffer,
    eventBuffer,
    logger,
    collectExpectedClientToolIds,
    collectExpectedHitlToolIds,
    finalizeTaskLifecycle,
    persistAssistantProgress,
    handleToolCallsStepFinish,
  } = params;

  const reader = dataStream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.writableEnded) {
        res.write(value);
      }
    }
  } catch (err: any) {
    if (
      err?.name === 'AbortError' ||
      err?.code === 20 ||
      (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') ||
      String(err?.message || '').toLowerCase().includes('aborted')
    ) {
      logger.debug(`[AiAgentGateway] Chat stream gracefully aborted for task ${taskId}`);
      const abortReason = runAbortManager?.getAbortReason(taskId) ?? 'user_abort';
      const cancelSnapshot: AgentTaskSnapshot = {
        isSnapshot: true,
        taskId,
        status: TaskStatus.CANCELLED,
        snapshotSeq: chunkBuffer?.getMaxSeq(taskId) ?? 0,
        messages: taskRecord?.data?.messages || [],
        assistantMessageId: taskRecord?.data?.assistantMessageId || `asst_${taskId}`,
        isUsageAvailable: false,
        stepCount: taskRecord?.data?.stepCount ?? 1,
        pendingTools: [],
        exitReason: abortReason,
        durationMs: Date.now() - (taskRecord?.createdAt ?? Date.now()),
      };
      taskRegistry?.setTaskStatus(taskId, TaskStatus.CANCELLED, {
        snapshot: cancelSnapshot,
      });
      runAbortManager?.dispose(taskId);
      chunkBuffer?.finishTask(taskId);
      eventBuffer?.finishTask(taskId);
    } else {
      logger.warn(`[AiAgentGateway] Chat stream read error for task ${taskId}: ${err?.message || err}`);
    }
  } finally {
    stepAbortCtx?.dispose();
    try {
      await reader.cancel().catch(() => {});
    } catch {
      // ignore
    }

    if (!res.writableEnded) {
      const writeToRes = (frameItem: ChunkItem) => {
        if (!res.writableEnded && !taskRecord?.data?.transportDisconnected) {
          try {
            res.write(`id: ${frameItem.seq}\ndata: ${frameItem.raw}\n\n`);
          } catch {
            // transport disconnected, safely ignore
          }
        }
      };

      try {
        const taskInfo = taskRegistry?.getTask(taskId);
        const currentRecord = taskInfo?.record;
        if (currentRecord && (currentRecord.status as TaskStatus) === TaskStatus.RUNNING && !currentRecord.data?.lifecycleFinalized) {
          if (currentRecord.data?.error) {
            await finalizeTaskLifecycle(
              taskId,
              currentRecord,
              {
                status: TaskStatus.FAILED,
                exitReason: 'error',
                error: currentRecord.data.error,
              },
              writeToRes,
            );
          } else if (res.statusCode >= 400 || (currentRecord.data && !currentRecord.data.streamStarted)) {
            const errObj = {
              code: ErrorCode.INTERNAL_ERROR,
              message: `HTTP ${res.statusCode} ${res.statusMessage || 'Request terminated before stream completion'}`,
            };
            await finalizeTaskLifecycle(
              taskId,
              currentRecord,
              {
                status: TaskStatus.FAILED,
                exitReason: 'error',
                error: errObj,
              },
              writeToRes,
            );
          } else {
            const lastFinishReason = currentRecord.data?.lastFinishReason;
            const expectedClientIds = collectExpectedClientToolIds(currentRecord.data);
            const expectedHitlIds = collectExpectedHitlToolIds(currentRecord.data);
            const isToolCallsStep =
              lastFinishReason === 'tool-calls' ||
              (currentRecord.data?.pendingTools?.length ?? 0) > 0 ||
              expectedClientIds.length > 0 ||
              expectedHitlIds.length > 0;

            if (isToolCallsStep) {
              await persistAssistantProgress(taskId, currentRecord);
              await handleToolCallsStepFinish(
                taskId,
                currentRecord,
                currentRecord.data?.latestContext || context,
                body,
                writeToRes,
              );
            } else {
              const finishReason = lastFinishReason || 'stop';
              const exitReason: AgentExitReason =
                finishReason === 'stop' ? 'natural_finish' : 'max_steps_exceeded';

              await finalizeTaskLifecycle(
                taskId,
                currentRecord,
                {
                  status: finishReason === 'stop' ? TaskStatus.COMPLETED : TaskStatus.FAILED,
                  exitReason,
                  finishReason,
                  usage: currentRecord.data?.usage,
                  stepResult: {
                    step: 1,
                    finishReason,
                    toolCalls: [],
                    usage: currentRecord.data?.usage,
                  },
                },
                writeToRes,
              );
            }
          }
        }
      } catch (finalizeErr: any) {
        logger.error(`[handleChat:finally] Task ${taskId} finalize error: ${finalizeErr?.message}`, finalizeErr?.stack);
      }

      res.end();
    }
  }
}
