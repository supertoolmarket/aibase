import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { jsonSchema, Output, type LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  isHumanOnlyMode,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { upgradeAiSdkSchemaWithValidator } from '../../utils/json-schema-validator';
import { AI_AGENT_CONTEXT_RESOLVER } from '../../constants';
import { estimateRequestInputTokens } from '../../utils/token-estimator';
import {
  isValidTokenNumber,
  isUsageValidAndAvailable,
  isStepUsageComplete,
  accumulateUsage,
} from '../../utils/usage-accounting';

export {
  estimateRequestInputTokens,
  isValidTokenNumber,
  isUsageValidAndAvailable,
  isStepUsageComplete,
  accumulateUsage,
  AI_AGENT_CONTEXT_RESOLVER,
};

/**
 * 兜底清理 assistant 消息中未完成的 toolInvocations / tool-invocation parts（例如上轮因策略拦截 10027、超时或中断导致缺少 result），
 * 防止后续轮次传入 streamText 时触发 AI SDK `ToolInvocation must have a result` 500 异常
 */
export function settleDanglingToolInvocationsOnMessage(
  msg: any,
  fallbackResult:
    | Record<string, unknown>
    | ((inv: any) => Record<string, unknown>),
  clone = false,
): any {
  if (!msg || msg.role !== 'assistant') return msg;
  const hasDanglingInv =
    Array.isArray(msg.toolInvocations) &&
    msg.toolInvocations.some((inv: any) => inv && inv.state !== 'result');
  const hasDanglingPart =
    Array.isArray(msg.parts) &&
    msg.parts.some(
      (p: any) =>
        p?.type === 'tool-invocation' &&
        p.toolInvocation &&
        p.toolInvocation.state !== 'result',
    );
  if (!hasDanglingInv && !hasDanglingPart) return msg;

  const resolveFallback = (inv: any): Record<string, unknown> =>
    typeof fallbackResult === 'function' ? fallbackResult(inv) : fallbackResult;

  const target = clone ? { ...msg } : msg;
  const settledByCallId = new Map<string, any>();

  if (Array.isArray(target.toolInvocations)) {
    target.toolInvocations = target.toolInvocations.map((inv: any) => {
      if (!inv) return inv;
      if (inv.state === 'result') {
        if (inv.toolCallId) settledByCallId.set(inv.toolCallId, inv.result);
        return inv;
      }
      const nextResult = inv.result ?? resolveFallback(inv);
      if (inv.toolCallId) settledByCallId.set(inv.toolCallId, nextResult);
      return { ...inv, state: 'result', result: nextResult };
    });
  }

  if (Array.isArray(target.parts)) {
    target.parts = target.parts.map((p: any) => {
      if (
        p?.type !== 'tool-invocation' ||
        !p.toolInvocation ||
        p.toolInvocation.state === 'result'
      ) {
        return p;
      }
      const callId = p.toolInvocation.toolCallId;
      const resolvedResult =
        (callId && settledByCallId.has(callId)
          ? settledByCallId.get(callId)
          : undefined) ??
        p.toolInvocation.result ??
        resolveFallback(p.toolInvocation);
      return {
        ...p,
        toolInvocation: {
          ...p.toolInvocation,
          state: 'result',
          result: resolvedResult,
        },
      };
    });
  }

  return target;
}

export function sanitizeDanglingToolInvocations(
  messages: any[] | undefined,
): any[] | undefined {
  if (!Array.isArray(messages)) return messages;
  const expiredHitlResult: Record<string, unknown> = {
    status: 'expired',
    expired: true,
    executed: false,
    reason:
      'The previous confirmation form expired before user approval. No write action was executed. When the user asks to proceed or regenerate, call the tool again to issue a fresh confirmation form.',
  };
  const abortedResult: Record<string, unknown> = {
    aborted: true,
    error: 'Tool execution did not complete (aborted or rejected).',
  };
  return messages.map((m) =>
    settleDanglingToolInvocationsOnMessage(
      m,
      (inv: any) => {
        const isHitl =
          inv?.executionMode === ExecutionMode.HITL_CONFIRM ||
          inv?.executionMode === 'hitl_confirm' ||
          Boolean(inv?.requiresApproval);
        return isHitl ? expiredHitlResult : abortedResult;
      },
      true,
    ),
  );
}

/**
 * 将思考链增量写入当前推理块的 text detail 中，符合 AI SDK 4 消息协议
 */
export function appendReasoningDelta(targetMsg: any, rDelta: string): void {
  if (!rDelta) return;
  targetMsg.reasoning = (targetMsg.reasoning || '') + rDelta;
  targetMsg.parts = targetMsg.parts || [];
  const lastP = targetMsg.parts[targetMsg.parts.length - 1];
  if (lastP && lastP.type === 'reasoning') {
    lastP.reasoning = (lastP.reasoning || '') + rDelta;
    lastP.details = lastP.details || [];
    const lastD = lastP.details[lastP.details.length - 1];
    if (lastD && lastD.type === 'text' && !lastD.signature) {
      lastD.text += rDelta;
    } else {
      lastP.details.push({ type: 'text', text: rDelta });
    }
  } else {
    targetMsg.parts.push({
      type: 'reasoning',
      reasoning: rDelta,
      details: [{ type: 'text', text: rDelta }],
    });
  }
}

/**
 * 将遮蔽思考内容同步写入 reasoning.details，符合 AI SDK 4 消息协议
 */
export function appendRedactedReasoning(targetMsg: any, rText: string): void {
  if (!rText) return;
  targetMsg.redactedReasoning = (targetMsg.redactedReasoning || '') + rText;
  targetMsg.parts = targetMsg.parts || [];
  const lastP = targetMsg.parts[targetMsg.parts.length - 1];
  let rPart: any;
  if (lastP && lastP.type === 'reasoning') {
    rPart = lastP;
  } else {
    rPart = { type: 'reasoning', reasoning: '', details: [] };
    targetMsg.parts.push(rPart);
  }
  rPart.details = rPart.details || [];
  rPart.details.push({ type: 'redacted', data: rText });
}

/**
 * 将思考链签名写入当前末尾推理块尚未签名的 text detail 中，符合 AI SDK 4 消息协议
 */
export function appendReasoningSignature(targetMsg: any, sig: string): void {
  if (!sig) return;
  targetMsg.reasoningSignature = sig;
  if (Array.isArray(targetMsg.parts)) {
    const p = targetMsg.parts[targetMsg.parts.length - 1];
    if (p && p.type === 'reasoning') {
      p.signature = sig;
      if (Array.isArray(p.details)) {
        let matched = false;
        for (let j = p.details.length - 1; j >= 0; j--) {
          if (p.details[j]?.type === 'text' && !p.details[j].signature) {
            p.details[j].signature = sig;
            matched = true;
            break;
          }
        }
        if (!matched) {
          for (let j = p.details.length - 1; j >= 0; j--) {
            if (p.details[j]?.type === 'text') {
              p.details[j].signature = sig;
              break;
            }
          }
        }
      }
    }
  }
}

export const AI_AGENT_MODEL_FACTORY = Symbol('AI_AGENT_MODEL_FACTORY');

export interface AiAgentChatContext {
  user?: any;
  tenantId?: string;
  req?: Request;
  [key: string]: any;
}

export function buildToolExecutionContext(
  chatContext: AiAgentChatContext | undefined,
  body: any,
  locale?: string,
  taskId?: string,
  stepIndex?: number,
  callIndex?: number,
): ToolExecutionContext {
  const user = chatContext?.user;
  const tenantId = chatContext?.tenantId || user?.tenantId;
  const userId = user?.id || user?.userId || user?.sub || user?.membershipId;
  const userName = user?.name || user?.userName || user?.displayName;

  let permissions: string[] = [];
  if (Array.isArray(user?.permissions)) {
    permissions = user.permissions;
  } else if (Array.isArray(chatContext?.permissions)) {
    permissions = chatContext.permissions;
  }

  return {
    tenantId,
    userId,
    userName,
    sessionId: body?.sessionId || body?.threadId,
    taskId,
    stepIndex,
    callIndex,
    permissions,
    menuCode: body?.viewport?.menuCode,
    locale,
    extra: { rawContext: chatContext },
  };
}

export function filterWriteToolsForRegenerate(
  tools: Record<string, any>,
  resolveManifest?: (name: string) => { executionMode?: ExecutionMode; writeProtocol?: string } | undefined,
): Record<string, any> {
  const filtered: Record<string, any> = {};
  for (const [name, def] of Object.entries(tools || {})) {
    const manifest = resolveManifest?.(name);
    const mode = manifest?.executionMode ?? def?.executionMode;
    const writeProtocol = manifest?.writeProtocol ?? def?.writeProtocol;
    if (mode === ExecutionMode.AUTONOMOUS && !writeProtocol) {
      filtered[name] = def;
    }
  }
  return filtered;
}

export function parseCanonicalStepNumber(rawStepId: unknown): number | undefined {
  if (typeof rawStepId === 'number') {
    return Number.isInteger(rawStepId) && rawStepId >= 1 ? rawStepId : undefined;
  }
  if (typeof rawStepId === 'string') {
    const match = /^(?:step[_-])?(\d+)$/i.exec(rawStepId.trim());
    if (match) {
      const parsed = Number(match[1]);
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
    }
  }
  return undefined;
}

export function formatStepAckKey(stepNum: number): string {
  return `step_${stepNum}`;
}

export function mergeServerToolResults(stepServerResults: any, aggServerResults: any): any[] {
  const stepList = normalizeToolResultsList(stepServerResults);
  const aggList = normalizeToolResultsList(aggServerResults);
  if (aggList.length === 0) return stepList;
  if (stepList.length === 0) return aggList;
  const merged = new Map<string, any>();
  for (const item of [...stepList, ...aggList]) {
    if (item?.toolCallId) {
      merged.set(item.toolCallId, { ...(merged.get(item.toolCallId) || {}), ...item });
    }
  }
  return Array.from(merged.values());
}

export function lookupStepAck(
  acks: Record<string, any> | undefined,
  rawStepId: unknown,
  fallbackStepNum: number,
): any | undefined {
  if (!acks) return undefined;
  const candidate = rawStepId ?? fallbackStepNum;
  if (Object.prototype.hasOwnProperty.call(acks, String(candidate))) {
    return acks[String(candidate)];
  }
  const canonical = parseCanonicalStepNumber(candidate);
  if (canonical !== undefined) {
    return acks[formatStepAckKey(canonical)] ?? acks[String(canonical)];
  }
  return undefined;
}

export function stableJsonSerialize(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJsonSerialize(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJsonSerialize(v)}`)
    .join(',')}}`;
}

export function normalizeToolsForAiSdk(
  rawTools: Record<string, any> | undefined,
): Record<string, any> | undefined {
  if (!rawTools || typeof rawTools !== 'object') {
    return undefined;
  }
  const normalized: Record<string, any> = {};
  for (const [key, t] of Object.entries(rawTools)) {
    if (!t || typeof t !== 'object') continue;
    if (isHumanOnlyMode((t as any).executionMode)) continue;
    const rawParams = t.inputSchema ?? t.parameters;
    const upgradedParams = rawParams
      ? upgradeAiSdkSchemaWithValidator(rawParams, (t as any).wireSchema)
      : undefined;
    normalized[key] = {
      ...t,
      ...(upgradedParams ? { inputSchema: upgradedParams, parameters: upgradedParams } : {}),
    };
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export interface AiAgentModelFactory {
  createModel(
    body: any,
    context?: AiAgentChatContext,
  ): LanguageModel | Promise<LanguageModel>;
}

@Injectable()
export class DefaultAiAgentModelFactory implements AiAgentModelFactory {
  createModel(body: any, _context?: AiAgentChatContext): LanguageModel {
    const promptText =
      body?.prompt ||
      (Array.isArray(body?.messages) ? body.messages[body.messages.length - 1]?.content : '') ||
      body?.scenario ||
      '';

    if (
      typeof promptText === 'string' &&
      (promptText.includes('mock:quota_exceeded') || promptText === 'pre-stream-error')
    ) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'AI 调用配额已耗尽，请联系管理员扩容',
      );
    }

    const isStreamBusinessError =
      typeof promptText === 'string' &&
      (promptText.includes('mock:stream_business_error') || promptText === 'stream-business-error');
    const isUnhandledNativeError =
      typeof promptText === 'string' &&
      (promptText.includes('mock:unhandled_native_error') || promptText === 'stream-generic-error');
    const isThinkMock =
      typeof promptText === 'string' &&
      (promptText.includes('mock:think') || promptText.includes('借款') || promptText.includes('思考'));

    let pullCount = 0;
    return new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          pull: async (controller) => {
            if (pullCount === 0) {
              let delta = 'AI Agent Gateway Ready';
              if (isStreamBusinessError) {
                delta = '正在为您查询业务数据...\n';
              } else if (isUnhandledNativeError) {
                delta = '正在处理系统指令...\n';
              } else if (isThinkMock) {
                delta =
                  '<think>1. 正在检索企业规章知识库...\n2. 比对单据金额：借款申请 500,000 元，超过 200,000 元阈值\n3. 权限判定：需呈报董事长特别核准</think>根据《企业财务审批制度细则》第 5 条规约：\n本笔借款申请金额为 500,000 元（已超 200,000 元限额），需呈报董事长审批。';
              }
              controller.enqueue({ type: 'text-start', id: 'text-1' });
              controller.enqueue({ type: 'text-delta', id: 'text-1', delta });
              controller.enqueue({ type: 'text-end', id: 'text-1' });
              pullCount++;
            } else if (pullCount === 1) {
              if (isStreamBusinessError) {
                controller.enqueue({
                  type: 'error',
                  error: new BusinessException(
                    ErrorCode.AI_PROVIDER_ERROR,
                    '权限不足，已终止后续生成',
                  ),
                });
                controller.close();
              } else if (isUnhandledNativeError) {
                controller.enqueue({
                  type: 'error',
                  error: new Error('底层网络连接异常断开'),
                });
                controller.close();
              } else {
                controller.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'stop', raw: 'stop' },
                  usage: {
                    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 20, text: 20, reasoning: 0 },
                  },
                });
                controller.close();
              }
              pullCount++;
            }
          },
        }),
      }),
    });
  }
}

export function resolveStructuredOutputSpec(body: any): {
  isStructured: boolean;
  isJsonSchema: boolean;
  schema?: Record<string, any>;
} {
  const rf = body?.response_format;
  const so = body?.structuredOutput;

  let schema: Record<string, any> | undefined;
  if (rf && typeof rf === 'object') {
    schema = rf.json_schema?.schema || rf.schema;
  }
  if (!schema && so && typeof so === 'object') {
    schema = so.schema || (so.type === 'object' || so.properties ? so : undefined);
  }

  const isJsonSchema = Boolean(schema || rf?.type === 'json_schema');
  const isStructured = Boolean(rf || so || isJsonSchema);

  return {
    isStructured,
    isJsonSchema,
    schema,
  };
}

export function buildStructuredOutputOptions(body: any): Record<string, any> {
  const spec = resolveStructuredOutputSpec(body);
  if (!spec.isStructured) return {};
  const schemaObj = spec.schema || { type: 'object' };
  return {
    output: Output.object({
      schema: jsonSchema(schemaObj),
    }),
  };
}

export function normalizeToolResultsList(
  val: any,
): Array<{ toolCallId: string; result: any; toolName?: string; args?: any; [key: string]: any }> {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val.flatMap((item) => normalizeToolResultsList(item));
  }
  if (typeof val === 'object') {
    if (val.toolCallId) return [val];
    if (val.client || val.server) {
      return [
        ...normalizeToolResultsList(val.server),
        ...normalizeToolResultsList(val.client),
      ];
    }
    return Object.entries(val).map(([k, v]) => ({ toolCallId: k, result: v }));
  }
  return [];
}

export function normalizeEndpoint(endpoint?: string): string {
  if (!endpoint) return 'ai-agent/chat';
  const clean = endpoint.trim().replace(/^\/+|\/+$/g, '');
  return clean || 'ai-agent/chat';
}
