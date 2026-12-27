import type { ModelMessage, ToolResultPart } from 'ai';

type ToolResultOutput = ToolResultPart['output'];

export type LegacyDataStreamPartType =
  | 'text'
  | 'reasoning'
  | 'redacted_reasoning'
  | 'reasoning_signature'
  | 'source'
  | 'file'
  | 'data'
  | 'message_annotations'
  | 'tool_call'
  | 'tool_result'
  | 'finish_step'
  | 'finish_message'
  | 'start_step'
  | 'error';

const DATA_STREAM_PART_PREFIX: Record<LegacyDataStreamPartType, string> = {
  text: '0',
  data: '2',
  error: '3',
  message_annotations: '8',
  tool_call: '9',
  tool_result: 'a',
  finish_message: 'd',
  finish_step: 'e',
  start_step: 'f',
  reasoning: 'g',
  source: 'h',
  redacted_reasoning: 'i',
  reasoning_signature: 'j',
  file: 'k',
};

/**
 * Format a single line in the framed data stream protocol consumed by SessionChatManager.
 */
export function formatDataStreamPart(type: LegacyDataStreamPartType, value: unknown): string {
  const prefix = DATA_STREAM_PART_PREFIX[type];
  return `${prefix}:${JSON.stringify(value)}\n`;
}

export interface NormalizedUsagePayload {
  promptTokens: number | undefined;
  completionTokens: number | undefined;
  totalTokens: number | undefined;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
  hasUnknownStep?: boolean;
  isComplete?: boolean;
  [key: string]: unknown;
}

function isFiniteNonNeg(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

/**
 * Normalize AI SDK v7 LanguageModelUsage (or legacy prompt/completion usage) into
 * the gateway's internal { promptTokens, completionTokens, totalTokens } shape
 * without coercing undefined or NaN to 0.
 */
export function normalizeV7Usage(
  usage: any,
  providerMetadata?: any,
): NormalizedUsagePayload | undefined {
  if (!usage || typeof usage !== 'object') {
    return undefined;
  }

  let rawPrompt: unknown;
  let rawCompletion: unknown;
  let rawTotal: unknown = usage.totalTokens;
  let cacheHit: number | undefined;
  let cacheMiss: number | undefined;

  if (usage.inputTokens && typeof usage.inputTokens === 'object') {
    // Nested LanguageModelV4Usage shape
    rawPrompt = usage.inputTokens.total;
    rawCompletion =
      usage.outputTokens && typeof usage.outputTokens === 'object'
        ? usage.outputTokens.total
        : undefined;
    if (isFiniteNonNeg(usage.inputTokens.cacheRead)) {
      cacheHit = usage.inputTokens.cacheRead;
    }
    if (isFiniteNonNeg(usage.inputTokens.noCache)) {
      cacheMiss = usage.inputTokens.noCache;
    }
  } else if ('inputTokens' in usage || 'outputTokens' in usage) {
    // AI SDK v7 LanguageModelUsage shape
    rawPrompt = usage.inputTokens;
    rawCompletion = usage.outputTokens;
    if (isFiniteNonNeg(usage.inputTokenDetails?.cacheReadTokens)) {
      cacheHit = usage.inputTokenDetails.cacheReadTokens;
    }
    if (isFiniteNonNeg(usage.inputTokenDetails?.noCacheTokens)) {
      cacheMiss = usage.inputTokenDetails.noCacheTokens;
    }
  } else {
    rawPrompt = usage.promptTokens;
    rawCompletion = usage.completionTokens;
  }

  if (providerMetadata && typeof providerMetadata === 'object') {
    const ds = providerMetadata.deepseek;
    const oai = providerMetadata.openai;
    if (cacheHit === undefined && ds) {
      const dsHit = ds.promptCacheHitTokens ?? ds.prompt_cache_hit_tokens;
      if (isFiniteNonNeg(dsHit)) cacheHit = dsHit;
    }
    if (cacheMiss === undefined && ds) {
      const dsMiss = ds.promptCacheMissTokens ?? ds.prompt_cache_miss_tokens;
      if (isFiniteNonNeg(dsMiss)) cacheMiss = dsMiss;
    }
    if (cacheHit === undefined && oai && isFiniteNonNeg(oai.cachedPromptTokens)) {
      cacheHit = oai.cachedPromptTokens;
    }
  }

  if (cacheHit === undefined && isFiniteNonNeg(usage.promptCacheHitTokens)) {
    cacheHit = usage.promptCacheHitTokens;
  }
  if (cacheHit === undefined && isFiniteNonNeg(usage.cachedPromptTokens)) {
    cacheHit = usage.cachedPromptTokens;
  }
  if (cacheMiss === undefined && isFiniteNonNeg(usage.promptCacheMissTokens)) {
    cacheMiss = usage.promptCacheMissTokens;
  }

  const promptTokens = typeof rawPrompt === 'number' ? rawPrompt : undefined;
  const completionTokens = typeof rawCompletion === 'number' ? rawCompletion : undefined;
  let totalTokens = typeof rawTotal === 'number' ? rawTotal : undefined;

  if (totalTokens === undefined && isFiniteNonNeg(promptTokens) && isFiniteNonNeg(completionTokens)) {
    totalTokens = promptTokens + completionTokens;
  }

  const result: NormalizedUsagePayload = {
    promptTokens,
    completionTokens,
    totalTokens,
  };

  if (cacheHit !== undefined) {
    result.promptCacheHitTokens = cacheHit;
  }
  if (cacheMiss !== undefined) {
    result.promptCacheMissTokens = cacheMiss;
  }
  if (usage.hasUnknownStep !== undefined) {
    result.hasUnknownStep = Boolean(usage.hasUnknownStep);
  }
  if (usage.isComplete !== undefined) {
    result.isComplete = Boolean(usage.isComplete);
  }

  return result;
}

/**
 * Convert an arbitrary JS value into a strict JSON-serializable value safe for AI SDK v7 tool outputs.
 */
export function toSafeJsonValue(value: unknown, seen = new WeakSet<object>(), depth = 0): any {
  if (depth > 32) return '[MaxDepth]';
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[Circular]';

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => toSafeJsonValue(item, seen, depth + 1));
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = toSafeJsonValue(v, seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function isAlreadyToolResultOutput(val: unknown): val is ToolResultOutput {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  const t = obj.type;
  if (t === 'text' && typeof obj.value === 'string') return true;
  if (t === 'error-text' && typeof obj.value === 'string') return true;
  if (t === 'json' && 'value' in obj) return true;
  if (t === 'error-json' && 'value' in obj) return true;
  if (t === 'execution-denied') return true;
  if (t === 'content' && Array.isArray(obj.value)) return true;
  return false;
}

/**
 * Convert an arbitrary tool result into an AI SDK v7 ToolResultOutput discriminated union.
 */
export function toV7ToolResultOutput(val: unknown): ToolResultOutput {
  if (isAlreadyToolResultOutput(val)) {
    return val;
  }
  if (typeof val === 'string') {
    return { type: 'text', value: val };
  }
  return { type: 'json', value: toSafeJsonValue(val) };
}

function normalizeUserContent(content: unknown): any {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content ?? '');
  const parts: any[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') {
      parts.push({ type: 'text', text: String(part ?? '') });
      continue;
    }
    if (part.type === 'text') {
      parts.push({ type: 'text', text: String(part.text ?? '') });
    } else if (part.type === 'image') {
      const normalized: Record<string, any> = {
        type: 'image',
        image: part.image,
      };
      if (part.mediaType) normalized.mediaType = part.mediaType;
      if (part.providerOptions) normalized.providerOptions = part.providerOptions;
      parts.push(normalized);
    } else if (part.type === 'image_url') {
      const urlVal = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
      parts.push({
        type: 'image',
        image: urlVal ?? '',
      });
    } else if (part.type === 'file') {
      parts.push({
        type: 'file',
        data: part.data,
        mediaType: part.mediaType || part.mimeType || 'application/octet-stream',
        ...(part.filename ? { filename: part.filename } : {}),
      });
    } else {
      parts.push({ type: 'text', text: JSON.stringify(part) });
    }
  }
  return parts;
}

/**
 * Convert gateway/UI message history into strict AI SDK v7 ModelMessage[].
 * Handles legacy toolInvocations, UI tool-invocation parts, reasoning parts,
 * multimodal image parts, and already-valid ModelMessage entries.
 */
export function convertGatewayMessagesToModelMessages(
  messages: any[] | undefined,
): ModelMessage[] | undefined {
  if (!Array.isArray(messages)) return undefined;

  const result: ModelMessage[] = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const role = msg.role;

    if (role === 'system') {
      const content =
        typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
          ? msg.content.map((p: any) => (typeof p === 'string' ? p : p?.text ?? '')).join('\n')
          : String(msg.content ?? '');
      result.push({
        role: 'system',
        content,
        ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
      });
      continue;
    }

    if (role === 'user') {
      result.push({
        role: 'user',
        content: normalizeUserContent(msg.content),
        ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
      });
      continue;
    }

    if (role === 'tool') {
      const items = Array.isArray(msg.content) ? msg.content : [];
      const toolParts: any[] = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'tool-approval-response') {
          toolParts.push(item);
          continue;
        }
        const rawOut = 'output' in item ? item.output : item.result;
        toolParts.push({
          type: 'tool-result',
          toolCallId: String(item.toolCallId || ''),
          toolName: String(item.toolName || 'tool'),
          output: toV7ToolResultOutput(rawOut),
          ...(item.providerOptions ? { providerOptions: item.providerOptions } : {}),
        });
      }
      if (toolParts.length > 0) {
        result.push({
          role: 'tool',
          content: toolParts,
          ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
        });
      }
      continue;
    }

    if (role === 'assistant') {
      const assistantParts: any[] = [];
      const completedToolResults: any[] = [];
      const toolCallIndex = new Map<string, { toolCallId: string; toolName: string; input: unknown; hasResult: boolean; result?: unknown }>();

      const registerInvocation = (inv: any) => {
        if (!inv || typeof inv !== 'object' || !inv.toolCallId) return;
        const id = String(inv.toolCallId);
        const existing = toolCallIndex.get(id);
        const toolName = String(inv.toolName || existing?.toolName || 'tool');
        const input =
          inv.input !== undefined
            ? inv.input
            : inv.args !== undefined
            ? inv.args
            : existing?.input ?? {};
        const hasResult = inv.state === 'result' || ('result' in inv && inv.result !== undefined) || ('output' in inv && inv.output !== undefined);
        const resultVal = 'output' in inv && inv.output !== undefined ? inv.output : inv.result;
        toolCallIndex.set(id, {
          toolCallId: id,
          toolName,
          input,
          hasResult: hasResult || Boolean(existing?.hasResult),
          result: hasResult ? resultVal : existing?.result,
        });
      };

      const hasUiToolInvocations = Array.isArray(msg.toolInvocations) && msg.toolInvocations.length > 0;
      const hasParts = Array.isArray(msg.parts) && msg.parts.length > 0;
      const hasContentArray = Array.isArray(msg.content);

      if (hasUiToolInvocations) {
        for (const inv of msg.toolInvocations) {
          registerInvocation(inv);
        }
      }

      if (hasParts) {
        const emittedCallIds = new Set<string>();
        for (const part of msg.parts) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
            assistantParts.push({ type: 'text', text: part.text });
          } else if (part.type === 'reasoning') {
            const text = typeof part.text === 'string' ? part.text : typeof part.reasoning === 'string' ? part.reasoning : '';
            if (text.length > 0) {
              assistantParts.push({ type: 'reasoning', text });
            }
          } else if (part.type === 'tool-invocation' && part.toolInvocation) {
            const inv = part.toolInvocation;
            registerInvocation(inv);
            const id = String(inv.toolCallId || '');
            if (id && !emittedCallIds.has(id)) {
              const info = toolCallIndex.get(id)!;
              assistantParts.push({
                type: 'tool-call',
                toolCallId: info.toolCallId,
                toolName: info.toolName,
                input: toSafeJsonValue(info.input ?? {}),
              });
              emittedCallIds.add(id);
            }
          } else if (part.type === 'tool-call') {
            const id = String(part.toolCallId || '');
            const infoInput = part.input !== undefined ? part.input : part.args ?? {};
            assistantParts.push({
              type: 'tool-call',
              toolCallId: id,
              toolName: String(part.toolName || 'tool'),
              input: toSafeJsonValue(infoInput),
            });
            if (id) emittedCallIds.add(id);
          } else if (part.type === 'tool-result') {
            const rawOut = 'output' in part ? part.output : part.result;
            assistantParts.push({
              type: 'tool-result',
              toolCallId: String(part.toolCallId || ''),
              toolName: String(part.toolName || 'tool'),
              output: toV7ToolResultOutput(rawOut),
            });
          } else if (part.type === 'file') {
            assistantParts.push({
              type: 'file',
              data: part.data,
              mediaType: part.mediaType || part.mimeType || 'application/octet-stream',
              ...(part.filename ? { filename: part.filename } : {}),
            });
          }
        }

        // Append any toolInvocations that were not present in msg.parts
        for (const [id, info] of toolCallIndex.entries()) {
          if (!emittedCallIds.has(id)) {
            assistantParts.push({
              type: 'tool-call',
              toolCallId: info.toolCallId,
              toolName: info.toolName,
              input: toSafeJsonValue(info.input ?? {}),
            });
            emittedCallIds.add(id);
          }
        }
      } else if (hasContentArray) {
        for (const part of msg.content) {
          if (!part || typeof part !== 'object') {
            const text = String(part ?? '');
            if (text.length > 0) assistantParts.push({ type: 'text', text });
            continue;
          }
          if (part.type === 'text') {
            if (typeof part.text === 'string' && part.text.length > 0) {
              assistantParts.push({
                type: 'text',
                text: part.text,
                ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
              });
            }
          } else if (part.type === 'reasoning') {
            const text = typeof part.text === 'string' ? part.text : typeof part.reasoning === 'string' ? part.reasoning : '';
            if (text.length > 0) {
              assistantParts.push({
                type: 'reasoning',
                text,
                ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
              });
            }
          } else if (part.type === 'tool-call') {
            assistantParts.push({
              type: 'tool-call',
              toolCallId: String(part.toolCallId || ''),
              toolName: String(part.toolName || 'tool'),
              input: toSafeJsonValue(part.input !== undefined ? part.input : part.args ?? {}),
              ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
            });
          } else if (part.type === 'tool-result') {
            const rawOut = 'output' in part ? part.output : part.result;
            assistantParts.push({
              type: 'tool-result',
              toolCallId: String(part.toolCallId || ''),
              toolName: String(part.toolName || 'tool'),
              output: toV7ToolResultOutput(rawOut),
              ...(part.providerOptions ? { providerOptions: part.providerOptions } : {}),
            });
          } else if (part.type === 'file') {
            assistantParts.push(part);
          }
        }
        for (const info of toolCallIndex.values()) {
          const already = assistantParts.some(
            (p) => p.type === 'tool-call' && p.toolCallId === info.toolCallId,
          );
          if (!already) {
            assistantParts.push({
              type: 'tool-call',
              toolCallId: info.toolCallId,
              toolName: info.toolName,
              input: toSafeJsonValue(info.input ?? {}),
            });
          }
        }
      } else {
        if (typeof msg.reasoning === 'string' && msg.reasoning.length > 0) {
          assistantParts.push({ type: 'reasoning', text: msg.reasoning });
        }
        if (typeof msg.content === 'string' && msg.content.length > 0) {
          assistantParts.push({ type: 'text', text: msg.content });
        }
        for (const info of toolCallIndex.values()) {
          assistantParts.push({
            type: 'tool-call',
            toolCallId: info.toolCallId,
            toolName: info.toolName,
            input: toSafeJsonValue(info.input ?? {}),
          });
        }
      }

      for (const info of toolCallIndex.values()) {
        if (info.hasResult) {
          completedToolResults.push({
            type: 'tool-result',
            toolCallId: info.toolCallId,
            toolName: info.toolName,
            output: toV7ToolResultOutput(info.result),
          });
        }
      }

      if (assistantParts.length > 0) {
        result.push({
          role: 'assistant',
          content: assistantParts,
          ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
        });
      } else if (typeof msg.content === 'string') {
        result.push({
          role: 'assistant',
          content: msg.content,
          ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
        });
      }

      if (completedToolResults.length > 0) {
        result.push({
          role: 'tool',
          content: completedToolResults,
        });
      }
      continue;
    }
  }

  return result;
}

export interface LegacyFramedStreamOptions {
  sendReasoning?: boolean;
  sendSources?: boolean;
  getErrorMessage?: (error: unknown) => string;
}

/**
 * Convert an AI SDK v7 streamText() result into a UTF-8 ReadableStream using the
 * framed data stream protocol expected by our gateway wrapper and SessionChatManager.
 */
export function createLegacyFramedDataStream(
  result: any,
  options: LegacyFramedStreamOptions = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const sendReasoning = options.sendReasoning ?? true;
  const sendSources = options.sendSources ?? true;
  const getErrorMessage =
    options.getErrorMessage ?? ((err: unknown) => (err instanceof Error ? err.message : String(err)));

  let cancelled = false;
  let iterator: AsyncIterator<any> | undefined;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (chunk: string) => {
        if (cancelled) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cancelled = true;
        }
      };

      const fullStream = result?.fullStream;
      if (!fullStream || typeof fullStream[Symbol.asyncIterator] !== 'function') {
        if (!cancelled) {
          try {
            controller.close();
          } catch {}
        }
        return;
      }

      iterator = fullStream[Symbol.asyncIterator]();
      const invalidCallIds = new Set<string>();
      let lastProviderMetadata: any = undefined;
      try {
        while (!cancelled) {
          const { value: part, done } = await iterator!.next();
          if (done || cancelled) break;
          if (!part || typeof part !== 'object') continue;

          switch (part.type) {
            case 'text-delta': {
              const delta = part.text ?? part.textDelta;
              if (typeof delta === 'string' && delta.length > 0) {
                safeEnqueue(formatDataStreamPart('text', delta));
              }
              break;
            }
            case 'reasoning-delta':
            case 'reasoning': {
              if (!sendReasoning) break;
              const delta = part.text ?? part.textDelta;
              if (typeof delta === 'string' && delta.length > 0) {
                safeEnqueue(formatDataStreamPart('reasoning', delta));
              }
              break;
            }
            case 'source': {
              if (!sendSources) break;
              const src = part.source ?? part;
              safeEnqueue(formatDataStreamPart('source', src));
              break;
            }
            case 'file': {
              const mimeType = part.file?.mediaType || part.mimeType || 'application/octet-stream';
              const data = part.file?.base64 || part.data || '';
              safeEnqueue(formatDataStreamPart('file', { mimeType, data }));
              break;
            }
            case 'tool-call': {
              if (part.invalid) {
                if (part.toolCallId) {
                  invalidCallIds.add(part.toolCallId);
                }
                safeEnqueue(formatDataStreamPart('error', getErrorMessage(part.error)));
                break;
              }
              safeEnqueue(
                formatDataStreamPart('tool_call', {
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  args: part.input ?? part.args ?? {},
                }),
              );
              break;
            }
            case 'tool-result': {
              safeEnqueue(
                formatDataStreamPart('tool_result', {
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  result: part.output !== undefined ? part.output : part.result,
                }),
              );
              break;
            }
            case 'tool-error': {
              if (part.toolCallId && invalidCallIds.has(part.toolCallId)) {
                break;
              }
              safeEnqueue(
                formatDataStreamPart('tool_result', {
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  result: {
                    __isError: true,
                    isError: true,
                    error: part.error instanceof Error ? part.error.message : String(part.error),
                  },
                }),
              );
              break;
            }
            case 'finish-step': {
              if (part.providerMetadata) {
                lastProviderMetadata = part.providerMetadata;
              }
              safeEnqueue(
                formatDataStreamPart('finish_step', {
                  finishReason: part.finishReason,
                  usage: normalizeV7Usage(part.usage, part.providerMetadata),
                  isContinued: part.finishReason === 'tool-calls',
                }),
              );
              break;
            }
            case 'finish': {
              safeEnqueue(
                formatDataStreamPart('finish_message', {
                  finishReason: part.finishReason,
                  usage: normalizeV7Usage(
                    part.totalUsage ?? part.usage,
                    part.providerMetadata ?? lastProviderMetadata,
                  ),
                }),
              );
              break;
            }
            case 'error': {
              safeEnqueue(formatDataStreamPart('error', getErrorMessage(part.error)));
              break;
            }
            default:
              break;
          }
        }
      } catch (err) {
        if (!cancelled) {
          safeEnqueue(formatDataStreamPart('error', getErrorMessage(err)));
        }
      } finally {
        if (!cancelled) {
          try {
            controller.close();
          } catch {}
        }
      }
    },
    cancel() {
      cancelled = true;
      if (iterator && typeof iterator.return === 'function') {
        void Promise.resolve(iterator.return()).catch(() => {});
      }
    },
  });
}
