import { zodSchema } from 'ai';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

/**
 * 估算工具清单（名称、描述与实际发送给模型的 Schema）序列化字符长度
 */
export function estimateToolDefinitionsCharLen(tools: Record<string, any> | undefined): number {
  if (!tools || typeof tools !== 'object') return 0;
  let len = 0;
  for (const [name, toolDef] of Object.entries(tools)) {
    if (!toolDef || typeof toolDef !== 'object') continue;
    len += name.length;
    if (typeof toolDef.description === 'string') {
      len += toolDef.description.length;
    }
    const params = toolDef.inputSchema ?? toolDef.parameters;
    if (params) {
      try {
        if (params.jsonSchema) {
          len += JSON.stringify(params.jsonSchema).length;
        } else if (typeof params._def === 'object' && params._def !== null) {
          len += JSON.stringify(zodSchema(params).jsonSchema).length;
        } else {
          len += JSON.stringify(params).length;
        }
      } catch {
        try {
          len += JSON.stringify(params).length;
        } catch {
          // 忽略不可序列化的扩展字段
        }
      }
    }
  }
  return len;
}

/** 单张多模态图片固定视觉 Token 估值（1,000 Tokens * 4 等效字符），避免 Base64 Data URL 计长导致误拦截 */
const IMAGE_PART_EQUIVALENT_CHAR_LEN = 1_000 * 4;

function estimateMessageContentCharLen(content: unknown): number {
  if (typeof content === 'string') {
    return content.length;
  }
  if (Array.isArray(content)) {
    let len = 0;
    for (const part of content) {
      if (!part || typeof part !== 'object') {
        len += String(part ?? '').length;
        continue;
      }
      if (part.type === 'image' || part.type === 'image_url') {
        len += IMAGE_PART_EQUIVALENT_CHAR_LEN;
      } else if (part.type === 'text' && typeof part.text === 'string') {
        len += part.text.length;
      } else {
        len += JSON.stringify(part).length;
      }
    }
    return len;
  }
  return JSON.stringify(content).length;
}

/**
 * 按实际提交给模型的完整消息（含 content/reasoning/toolInvocations/parts）、系统提示词、工具定义与结构化 Schema 文本估算输入 Token
 * 始终基于服务端计算完整估值，并校验客户端估值有限非负后取两者较大值，防止 estimatedTokens: 0 或负数绕过预算门禁
 */
export function estimateRequestInputTokens(params: {
  messages?: any[];
  prompt?: string;
  systemPrompt?: string;
  tools?: Record<string, any>;
  schemaText?: string;
  baseEstimatedTokens?: number;
}): number {
  const systemLen = params.systemPrompt ? params.systemPrompt.length : 0;
  const schemaLen = params.schemaText ? params.schemaText.length : 0;
  const toolsLen = estimateToolDefinitionsCharLen(params.tools) + schemaLen;

  const messagesLen = (Array.isArray(params.messages) ? params.messages : []).reduce(
    (acc: number, m: any) => {
      let itemLen = 0;
      if (m?.content !== undefined) {
        itemLen += estimateMessageContentCharLen(m.content);
      }
      if (typeof m?.reasoning === 'string' && m.reasoning.length > 0) {
        itemLen += m.reasoning.length;
      }
      if (Array.isArray(m?.toolInvocations) && m.toolInvocations.length > 0) {
        itemLen += JSON.stringify(m.toolInvocations).length;
      }
      if (Array.isArray(m?.parts) && m.parts.length > 0) {
        itemLen += JSON.stringify(m.parts).length;
      }
      if (m?.experimental_attachments) {
        itemLen += JSON.stringify(m.experimental_attachments).length;
      }
      return acc + itemLen;
    },
    params.prompt ? String(params.prompt).length : 0,
  );

  const serverEstimate = Math.max(1, Math.ceil((messagesLen + systemLen + toolsLen) / 4));

  if (params.baseEstimatedTokens !== undefined) {
    if (
      typeof params.baseEstimatedTokens !== 'number' ||
      !Number.isFinite(params.baseEstimatedTokens) ||
      params.baseEstimatedTokens < 0
    ) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Invalid estimatedTokens: must be a finite non-negative number.',
      );
    }
    const systemTokens = systemLen ? Math.ceil(systemLen / 4) : 0;
    const toolsTokens = toolsLen ? Math.ceil(toolsLen / 4) : 0;
    const clientEstimate = params.baseEstimatedTokens + systemTokens + toolsTokens;
    return Math.max(serverEstimate, clientEstimate);
  }

  return serverEstimate;
}
