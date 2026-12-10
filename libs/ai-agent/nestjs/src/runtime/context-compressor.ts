import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ModelCapabilityMetadata } from '@supertoolmarket/ai-agent-core';
import { ModelCapabilityRegistryService } from '../services/model-capability-registry.service';
import { estimateRequestInputTokens } from '../utils/token-estimator';

export interface CompressionWatermark {
  modelId: string;
  maxContextTokens: number;
  maxOutputTokens: number;
  ratio: number;
  triggerTokens: number;
}

export interface CompressMessagesParams {
  messages: any[];
  modelId?: string;
  providerId?: string;
  systemPrompt?: string;
  tools?: Record<string, any>;
  modelSpec?: Partial<Pick<ModelCapabilityMetadata, 'maxContextTokens' | 'maxOutputTokens'>>;
  compressionThresholdRatio?: number;
  keepRecentTurns?: number;
  toolPruneMinChars?: number;
}

export interface CompressMessagesStats {
  modelId: string;
  triggerTokens: number;
  originalTokens: number;
  compressedTokens: number;
  prunedToolOutputs: number;
  evictedTurnCount: number;
  summaryInjected: boolean;
}

export interface CompressMessagesResult<T extends any[] = any[]> {
  messages: T;
  stats: CompressMessagesStats;
}

const DEFAULT_MAX_CONTEXT_TOKENS = 64_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;
const DEFAULT_COMPRESSION_RATIO = 0.7;
const DEFAULT_KEEP_RECENT_TURNS = 2;
const DEFAULT_TOOL_PRUNE_MIN_CHARS = 800;

/**
 * 动态计算当前激活模型的上下文压缩水位线
 */
export function calculateCompressionWatermark(params: {
  modelId?: string;
  maxContextTokens?: number;
  maxOutputTokens?: number;
  ratio?: number;
}): CompressionWatermark {
  const maxContextTokens = Math.max(
    4_096,
    Number(params.maxContextTokens || DEFAULT_MAX_CONTEXT_TOKENS),
  );
  const maxOutputTokens = Math.max(
    256,
    Number(params.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS),
  );
  const ratio =
    typeof params.ratio === 'number' && params.ratio > 0.2 && params.ratio < 0.95
      ? params.ratio
      : DEFAULT_COMPRESSION_RATIO;

  const triggerTokens = Math.max(
    1_024,
    Math.floor(maxContextTokens * ratio) - maxOutputTokens,
  );

  return {
    modelId: params.modelId || 'default',
    maxContextTokens,
    maxOutputTokens,
    ratio,
    triggerTokens,
  };
}

/**
 * 将消息数组切分为不可分割的原子轮次（每轮以 user 开始，包含其后完整的 assistant + tool 调用链）
 */
export function splitIntoAtomicTurns(messages: any[]): any[][] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const turns: any[][] = [];
  let current: any[] = [];

  for (const msg of messages) {
    if (msg?.role === 'user') {
      if (current.length > 0) {
        turns.push(current);
      }
      current = [msg];
    } else {
      if (current.length === 0) {
        // 丢弃位于任何 user 之前且无归属的孤立 tool 消息，防止 API 400
        if (msg?.role === 'tool') continue;
        current = [msg];
      } else {
        current.push(msg);
      }
    }
  }
  if (current.length > 0) {
    turns.push(current);
  }
  return turns;
}

export function summarizePrunedToolPayload(toolName: string, rawPayload: unknown): Record<string, unknown> {
  const rawStr = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload ?? '');
  let parsed: any = rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      parsed = rawPayload;
    }
  }

  const stub: Record<string, unknown> = {
    _pruned: true,
    toolName: toolName || 'tool',
    originalChars: rawStr.length,
  };

  if (Array.isArray(parsed)) {
    stub.count = parsed.length;
    stub.summary = `已归档 ${parsed.length} 条记录`;
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.items)) stub.count = parsed.items.length;
    else if (Array.isArray(parsed.list)) stub.count = parsed.list.length;
    else if (typeof parsed.total === 'number') stub.count = parsed.total;

    const keyFields: Record<string, unknown> = {};
    for (const k of ['id', 'status', 'code', 'title', 'amount', 'totalAmount', 'message', 'summary']) {
      if (parsed[k] !== undefined && typeof parsed[k] !== 'object') {
        keyFields[k] = parsed[k];
      }
    }
    if (Object.keys(keyFields).length > 0) {
      stub.keyFields = keyFields;
    }
    stub.summary = `历史工具 [${toolName || 'tool'}] 大载荷已压缩为轻量存根`;
  } else {
    stub.summary = `${rawStr.slice(0, 120)}...`;
  }

  return stub;
}

export function extractTextFromMessage(msg: any): string {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((p: any) => {
        if (p?.type === 'text' && typeof p.text === 'string') return p.text;
        if (p?.type === 'tool-result' && p.result !== undefined) {
          return typeof p.result === 'string' ? p.result : JSON.stringify(p.result);
        }
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

/**
 * 从被滑动窗口淘汰的早期轮次中提炼紧凑滚动纪要（保留关键单据号、金额与核心诉求）
 */
export function buildEvictedTurnsSummary(evictedTurns: any[][]): string {
  const highlights: string[] = [];
  const entitySet = new Set<string>();

  for (let i = 0; i < evictedTurns.length; i++) {
    const turn = evictedTurns[i];
    const userMsg = turn.find((m) => m?.role === 'user');
    const asstMsg = [...turn].reverse().find((m) => m?.role === 'assistant');

    const userText = extractTextFromMessage(userMsg).replace(/\s+/g, ' ').trim();
    const asstText = extractTextFromMessage(asstMsg).replace(/\s+/g, ' ').trim();

    // 提取关键业务单据编号（如 #BX-2026-088, INV-2026-001, EXP-001）与金额
    const combined = `${userText} ${asstText}`;
    const docIds = combined.match(/(?:#?[A-Z]{2,6}-\d{2,6}(?:-\d{1,6})?)/g) || [];
    for (const id of docIds) entitySet.add(id);

    if (userText) {
      const briefUser = userText.slice(0, 60);
      const briefAsst = asstText ? ` -> ${asstText.slice(0, 60)}` : '';
      if (highlights.length < 6) {
        highlights.push(`- 第${i + 1}轮: ${briefUser}${briefAsst}`);
      }
    }
  }

  const entitiesLine =
    entitySet.size > 0 ? `关键单据/编号: ${Array.from(entitySet).slice(0, 12).join(', ')}\n` : '';
  return [
    `[早期 ${evictedTurns.length} 轮历史对话滚动纪要（系统自动压缩以维持安全上下文水位）]`,
    entitiesLine.trim(),
    ...highlights,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * M19 模型自适应超长上下文压缩与原子滑动窗口服务 ([REQ-02-10])
 * - 严禁修改顶部 System Prompt，完整保护 DeepSeek Prompt Cache 前缀命中率；
 * - 阶梯一：就地修剪早期轮次的大体积工具输出为轻量结构化存根；
 * - 阶梯二：按原子轮次滑动窗口淘汰最早轮次，确保首条必为 user 且零孤立 tool-call/tool-result；
 * - 阶梯三：将淘汰轮次核心单据与决议生成滚动纪要插入历史消息头部。
 */
@Injectable()
export class ContextCompressorService {
  constructor(
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    private readonly capabilityRegistry?: ModelCapabilityRegistryService,
  ) {}

  public resolveWatermark(params: {
    modelId?: string;
    providerId?: string;
    modelSpec?: Partial<Pick<ModelCapabilityMetadata, 'maxContextTokens' | 'maxOutputTokens'>>;
    compressionThresholdRatio?: number;
  }): CompressionWatermark {
    const meta = params.modelId
      ? this.capabilityRegistry?.getModel(params.modelId, params.providerId)
      : undefined;

    return calculateCompressionWatermark({
      modelId: params.modelId || meta?.modelId,
      maxContextTokens: params.modelSpec?.maxContextTokens ?? meta?.maxContextTokens,
      maxOutputTokens: params.modelSpec?.maxOutputTokens ?? meta?.maxOutputTokens,
      ratio: params.compressionThresholdRatio,
    });
  }

  public compressMessages<T extends any[]>(
    params: CompressMessagesParams & { messages: T },
  ): CompressMessagesResult<T> {
    const {
      messages,
      systemPrompt,
      tools,
      keepRecentTurns = DEFAULT_KEEP_RECENT_TURNS,
      toolPruneMinChars = DEFAULT_TOOL_PRUNE_MIN_CHARS,
    } = params;

    const watermark = this.resolveWatermark({
      modelId: params.modelId,
      providerId: params.providerId,
      modelSpec: params.modelSpec,
      compressionThresholdRatio: params.compressionThresholdRatio,
    });

    if (!Array.isArray(messages) || messages.length === 0) {
      return {
        messages,
        stats: {
          modelId: watermark.modelId,
          triggerTokens: watermark.triggerTokens,
          originalTokens: 0,
          compressedTokens: 0,
          prunedToolOutputs: 0,
          evictedTurnCount: 0,
          summaryInjected: false,
        },
      };
    }

    const estimate = (msgs: any[]) =>
      estimateRequestInputTokens({
        messages: msgs,
        systemPrompt,
        tools,
      });

    const originalTokens = estimate(messages);
    if (originalTokens <= watermark.triggerTokens) {
      return {
        messages,
        stats: {
          modelId: watermark.modelId,
          triggerTokens: watermark.triggerTokens,
          originalTokens,
          compressedTokens: originalTokens,
          prunedToolOutputs: 0,
          evictedTurnCount: 0,
          summaryInjected: false,
        },
      };
    }

    // 阶梯一：历史工具大载荷就地修剪（保留最近 keepRecentTurns 轮完整工具出参）
    const turns = splitIntoAtomicTurns(messages);
    const pruneCutoffTurnIdx = Math.max(0, turns.length - Math.max(1, keepRecentTurns));
    let prunedToolOutputs = 0;

    const prunedTurns = turns.map((turn, turnIdx) => {
      if (turnIdx >= pruneCutoffTurnIdx) return turn;
      return turn.map((msg) => {
        if (msg?.role !== 'tool') return msg;
        if (typeof msg.content === 'string' && msg.content.length >= toolPruneMinChars) {
          prunedToolOutputs += 1;
          return {
            ...msg,
            content: JSON.stringify(
              summarizePrunedToolPayload(msg.toolName || 'tool', msg.content),
            ),
          };
        }
        if (Array.isArray(msg.content)) {
          let changed = false;
          const nextParts = msg.content.map((part: any) => {
            if (part?.type === 'tool-result' && part.result !== undefined) {
              const serialized =
                typeof part.result === 'string' ? part.result : JSON.stringify(part.result);
              if (serialized.length >= toolPruneMinChars) {
                changed = true;
                prunedToolOutputs += 1;
                return {
                  ...part,
                  result: summarizePrunedToolPayload(part.toolName || 'tool', part.result),
                };
              }
            }
            return part;
          });
          return changed ? { ...msg, content: nextParts } : msg;
        }
        return msg;
      });
    });

    let workingTurns = prunedTurns;
    let flattened = workingTurns.flat();
    let currentTokens = estimate(flattened);

    if (currentTokens <= watermark.triggerTokens) {
      return {
        messages: flattened as T,
        stats: {
          modelId: watermark.modelId,
          triggerTokens: watermark.triggerTokens,
          originalTokens,
          compressedTokens: currentTokens,
          prunedToolOutputs,
          evictedTurnCount: 0,
          summaryInjected: false,
        },
      };
    }

    // 阶梯二：原子轮次滑动窗口（始终至少保留最新 1 个完整原子轮次，确保首条必为 user）
    const evictedTurns: any[][] = [];
    while (workingTurns.length > 1 && currentTokens > watermark.triggerTokens) {
      const oldest = workingTurns.shift()!;
      evictedTurns.push(oldest);
      flattened = workingTurns.flat();
      currentTokens = estimate(flattened);
    }

    // 确保首条保留消息必为 user（防御极端非标准历史）
    while (flattened.length > 0 && flattened[0]?.role !== 'user') {
      flattened.shift();
    }

    // 阶梯三：历史头部滚动纪要（绝不修改顶部 System Prompt，挂载为历史头部 user 摘要消息，并补齐 assistant 确认消息以保持 user/assistant 严格交替）
    let summaryInjected = false;
    if (evictedTurns.length > 0) {
      const summaryText = buildEvictedTurnsSummary(evictedTurns);
      if (summaryText) {
        flattened = [
          { role: 'user', content: summaryText },
          { role: 'assistant', content: '已了解早期对话纪要，继续处理。' },
          ...flattened,
        ];
        summaryInjected = true;
      }
    }

    const compressedTokens = estimate(flattened);
    return {
      messages: flattened as T,
      stats: {
        modelId: watermark.modelId,
        triggerTokens: watermark.triggerTokens,
        originalTokens,
        compressedTokens,
        prunedToolOutputs,
        evictedTurnCount: evictedTurns.length,
        summaryInjected,
      },
    };
  }
}
