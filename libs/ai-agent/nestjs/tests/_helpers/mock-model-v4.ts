import { MockLanguageModelV4 } from 'ai/test';

export { MockLanguageModelV4 };

export function v4Usage(input = 0, output = 0, cacheRead = 0) {
  return {
    inputTokens: {
      total: input,
      noCache: Math.max(0, input - cacheRead),
      cacheRead,
      cacheWrite: 0,
    },
    outputTokens: {
      total: output,
      text: output,
      reasoning: 0,
    },
  };
}

export function v4FinishReason(reason: string = 'stop') {
  const unified = (
    ['stop', 'length', 'content-filter', 'tool-calls', 'error', 'interrupted', 'other'].includes(reason)
      ? reason
      : 'other'
  ) as 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other';
  return { unified, raw: reason };
}

function normalizeUsageArg(u: any) {
  if (!u || typeof u !== 'object') {
    return v4Usage(undefined as any, undefined as any);
  }
  if (u.inputTokens && typeof u.inputTokens === 'object') {
    return u;
  }
  const input =
    typeof u.inputTokens === 'number'
      ? u.inputTokens
      : typeof u.promptTokens === 'number'
      ? u.promptTokens
      : undefined;
  const output =
    typeof u.outputTokens === 'number'
      ? u.outputTokens
      : typeof u.completionTokens === 'number'
      ? u.completionTokens
      : undefined;
  const cacheRead =
    typeof u.promptCacheHitTokens === 'number'
      ? u.promptCacheHitTokens
      : typeof u.inputTokenDetails?.cacheReadTokens === 'number'
      ? u.inputTokenDetails.cacheReadTokens
      : undefined;
  const noCache =
    typeof u.promptCacheMissTokens === 'number'
      ? u.promptCacheMissTokens
      : typeof u.inputTokenDetails?.noCacheTokens === 'number'
      ? u.inputTokenDetails.noCacheTokens
      : input !== undefined && cacheRead !== undefined
      ? Math.max(0, input - cacheRead)
      : input;
  return {
    inputTokens: {
      total: input,
      noCache,
      cacheRead,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: output,
      text: output,
      reasoning: undefined,
    },
  };
}

function normalizeFinishReasonArg(fr: any) {
  if (fr && typeof fr === 'object' && 'unified' in fr) return fr;
  return v4FinishReason(typeof fr === 'string' ? fr : 'stop');
}

function wrapStreamToV4(src: ReadableStream<any>): ReadableStream<any> {
  const reader = src.getReader();
  let textOpen = false;
  let textSeq = 0;
  let currentTextId = '';
  let reasoningOpen = false;
  let reasoningSeq = 0;
  let currentReasoningId = '';

  const closeText = (controller: ReadableStreamDefaultController<any>) => {
    if (textOpen) {
      controller.enqueue({ type: 'text-end', id: currentTextId });
      textOpen = false;
    }
  };
  const closeReasoning = (controller: ReadableStreamDefaultController<any>) => {
    if (reasoningOpen) {
      controller.enqueue({ type: 'reasoning-end', id: currentReasoningId });
      reasoningOpen = false;
    }
  };

  return new ReadableStream<any>({
    async pull(controller) {
      const { value: part, done } = await reader.read();
      if (done) {
        closeReasoning(controller);
        closeText(controller);
        controller.close();
        return;
      }
      if (!part || typeof part !== 'object') return;

      if (part.type === 'text-delta' && 'textDelta' in part && !('delta' in part)) {
        closeReasoning(controller);
        if (!textOpen) {
          currentTextId = `text-${++textSeq}`;
          controller.enqueue({ type: 'text-start', id: currentTextId });
          textOpen = true;
        }
        controller.enqueue({ type: 'text-delta', id: currentTextId, delta: part.textDelta });
        return;
      }

      if (part.type === 'reasoning' && 'textDelta' in part) {
        closeText(controller);
        if (!reasoningOpen) {
          currentReasoningId = `reasoning-${++reasoningSeq}`;
          controller.enqueue({ type: 'reasoning-start', id: currentReasoningId });
          reasoningOpen = true;
        }
        controller.enqueue({ type: 'reasoning-delta', id: currentReasoningId, delta: part.textDelta });
        return;
      }

      if (part.type === 'tool-call' && 'args' in part && !('input' in part)) {
        closeReasoning(controller);
        closeText(controller);
        controller.enqueue({
          type: 'tool-call',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: typeof part.args === 'string' ? part.args : JSON.stringify(part.args),
          ...(part.providerMetadata ? { providerMetadata: part.providerMetadata } : {}),
        });
        return;
      }

      if (part.type === 'finish') {
        closeReasoning(controller);
        closeText(controller);
        controller.enqueue({
          type: 'finish',
          finishReason: normalizeFinishReasonArg(part.finishReason),
          usage: normalizeUsageArg(part.usage),
          ...(part.providerMetadata ? { providerMetadata: part.providerMetadata } : {}),
        });
        return;
      }

      if (part.type === 'text-start') textOpen = true;
      if (part.type === 'text-end') textOpen = false;
      if (part.type === 'reasoning-start') reasoningOpen = true;
      if (part.type === 'reasoning-end') reasoningOpen = false;

      if (part.type === 'error' || part.type === 'tool-call') {
        closeReasoning(controller);
        closeText(controller);
      }

      controller.enqueue(part);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

function normalizePromptForTestOptions(opts: any) {
  if (!opts || typeof opts !== 'object') return opts;
  const maxTokens = opts.maxTokens ?? opts.maxOutputTokens;
  if (!Array.isArray(opts.prompt)) {
    return { ...opts, maxTokens };
  }
  const prompt = opts.prompt.map((msg: any) => {
    if (msg?.role === 'tool' && Array.isArray(msg.content)) {
      return {
        ...msg,
        content: msg.content.map((part: any) => {
          if (part?.type === 'tool-result' && !('result' in part) && part.output) {
            const out = part.output;
            const result =
              out.type === 'json' || out.type === 'text' || out.type === 'error-json' || out.type === 'error-text'
                ? out.value
                : out;
            return { ...part, result };
          }
          return part;
        }),
      };
    }
    return msg;
  });
  return { ...opts, prompt, maxTokens };
}

/**
 * Helper that constructs a real AI SDK v7 MockLanguageModelV4 while allowing
 * concise test stream/generate payloads without repeating v4 boilerplate.
 */
export function createMockModelV4(config: {
  provider?: string;
  modelId?: string;
  defaultObjectGenerationMode?: string;
  supportsStructuredOutputs?: boolean;
  doGenerate?: (options: any) => Promise<any>;
  doStream?: (options: any) => Promise<any>;
}): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: config.provider,
    modelId: config.modelId,
    ...(config.doGenerate
      ? {
          doGenerate: async (options: any) => {
            const res = await config.doGenerate!(normalizePromptForTestOptions(options));
            if (res && Array.isArray(res.content)) {
              return {
                ...res,
                finishReason: normalizeFinishReasonArg(res.finishReason),
                usage: normalizeUsageArg(res.usage),
                warnings: res.warnings ?? [],
              };
            }
            const content: any[] = [];
            if (typeof res?.text === 'string' && res.text.length > 0) {
              content.push({ type: 'text', text: res.text });
            }
            if (Array.isArray(res?.toolCalls)) {
              for (const tc of res.toolCalls) {
                content.push({
                  type: 'tool-call',
                  toolCallId: tc.toolCallId,
                  toolName: tc.toolName,
                  input: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args ?? tc.input ?? {}),
                });
              }
            }
            return {
              content,
              finishReason: normalizeFinishReasonArg(res?.finishReason),
              usage: normalizeUsageArg(res?.usage),
              warnings: res?.warnings ?? [],
              ...(res?.providerMetadata ? { providerMetadata: res.providerMetadata } : {}),
              ...(res?.response ? { response: res.response } : {}),
              ...(res?.request ? { request: res.request } : {}),
            };
          },
        }
      : {}),
    ...(config.doStream
      ? {
          doStream: async (options: any) => {
            const res = await config.doStream!(normalizePromptForTestOptions(options));
            return {
              ...res,
              stream: wrapStreamToV4(res.stream),
            };
          },
        }
      : {}),
  });
}
