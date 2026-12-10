import { Injectable } from '@nestjs/common';
import { StreamChunkType } from '@supertoolmarket/ai-agent-core';

export interface DeepSeekChunkInput {
  textDelta?: string;
  reasoningDelta?: string;
  sourcePart?: {
    id: string;
    url: string;
    title?: string;
  };
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  };
}

export interface TransformedProtocolChunk {
  type: StreamChunkType;
  prefix: string;
  payload: any;
  rawString: string;
}

/**
 * 具备增量状态机与跨分块标签缓冲的流式解析器
 * 确保即使 <think> 与 </think> 标签被网络拆分在不同分块中，也绝对不泄漏至正文
 */
export class DeepSeekStreamParser {
  private inThink: boolean = false;
  private buffer: string = '';

  public get isInThink(): boolean {
    return this.inThink;
  }

  public feedText(delta: string): { reasoningDeltas: string[]; contentDeltas: string[] } {
    this.buffer += delta;
    const reasoningDeltas: string[] = [];
    const contentDeltas: string[] = [];

    const OPEN_TAG = '<think>';
    const CLOSE_TAG = '</think>';

    while (this.buffer.length > 0) {
      if (!this.inThink) {
        const openIdx = this.buffer.indexOf(OPEN_TAG);
        if (openIdx !== -1) {
          if (openIdx > 0) {
            contentDeltas.push(this.buffer.slice(0, openIdx));
          }
          this.inThink = true;
          this.buffer = this.buffer.slice(openIdx + OPEN_TAG.length);
        } else {
          // 检查末尾是否含有 <think> 的不完整前缀
          let partialMatchLen = 0;
          for (let len = Math.min(OPEN_TAG.length - 1, this.buffer.length); len > 0; len--) {
            if (OPEN_TAG.startsWith(this.buffer.slice(-len))) {
              partialMatchLen = len;
              break;
            }
          }

          if (partialMatchLen > 0) {
            const safeContent = this.buffer.slice(0, -partialMatchLen);
            if (safeContent) {
              contentDeltas.push(safeContent);
            }
            this.buffer = this.buffer.slice(-partialMatchLen);
            break;
          } else {
            contentDeltas.push(this.buffer);
            this.buffer = '';
          }
        }
      } else {
        const closeIdx = this.buffer.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            reasoningDeltas.push(this.buffer.slice(0, closeIdx));
          }
          this.inThink = false;
          this.buffer = this.buffer.slice(closeIdx + CLOSE_TAG.length);
        } else {
          // 检查末尾是否含有 </think> 的不完整前缀
          let partialMatchLen = 0;
          for (let len = Math.min(CLOSE_TAG.length - 1, this.buffer.length); len > 0; len--) {
            if (CLOSE_TAG.startsWith(this.buffer.slice(-len))) {
              partialMatchLen = len;
              break;
            }
          }

          if (partialMatchLen > 0) {
            const safeReasoning = this.buffer.slice(0, -partialMatchLen);
            if (safeReasoning) {
              reasoningDeltas.push(safeReasoning);
            }
            this.buffer = this.buffer.slice(-partialMatchLen);
            break;
          } else {
            reasoningDeltas.push(this.buffer);
            this.buffer = '';
          }
        }
      }
    }

    return { reasoningDeltas, contentDeltas };
  }

  public flush(): { reasoningDeltas: string[]; contentDeltas: string[] } {
    const reasoningDeltas: string[] = [];
    const contentDeltas: string[] = [];
    if (this.buffer.length > 0) {
      if (this.inThink) {
        reasoningDeltas.push(this.buffer);
      } else {
        contentDeltas.push(this.buffer);
      }
      this.buffer = '';
    }
    return { reasoningDeltas, contentDeltas };
  }
}

@Injectable()
export class DeepSeekProtocolAdapter {
  private readonly streamParsers = new Map<string, DeepSeekStreamParser>();

  public createStreamParser(): DeepSeekStreamParser {
    return new DeepSeekStreamParser();
  }

  public getOrCreateParser(streamId: string = 'default'): DeepSeekStreamParser {
    let parser = this.streamParsers.get(streamId);
    if (!parser) {
      parser = new DeepSeekStreamParser();
      this.streamParsers.set(streamId, parser);
    }
    return parser;
  }

  public clearParser(streamId: string = 'default'): void {
    this.streamParsers.delete(streamId);
  }

  /**
   * 将含有 <think> 标签的混合文本解构为 reasoning 分块与纯净正文分块 (TC-V04-01)
   */
  public parseMixedThinkText(text: string): { reasoning: string; content: string } {
    let reasoning = '';
    let content = '';

    const thinkRegex = /<think>([\s\S]*?)<\/think>/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = thinkRegex.exec(text)) !== null) {
      content += text.substring(lastIndex, match.index);
      reasoning += match[1];
      lastIndex = thinkRegex.lastIndex;
    }

    content += text.substring(lastIndex);
    return { reasoning, content };
  }

  /**
   * 将 DeepSeek 输入转换为 AI SDK 4 标准分块流 (TC-V04-02, TC-V04-03)
   * 支持跨分块状态机增量解析与拆分标签平滑缓冲
   */
  public transformChunk(input: DeepSeekChunkInput, streamId: string = 'default'): TransformedProtocolChunk[] {
    const results: TransformedProtocolChunk[] = [];

    // 1. 处理显式思考推理增量 (g: reasoning_delta)
    if (input.reasoningDelta) {
      results.push({
        type: StreamChunkType.REASONING_DELTA,
        prefix: 'g:',
        payload: input.reasoningDelta,
        rawString: `g:${JSON.stringify(input.reasoningDelta)}\n`,
      });
    }

    // 2. 处理来源分块 (h: source_part)
    if (input.sourcePart) {
      const payload = {
        sourceType: 'url',
        id: input.sourcePart.id,
        url: input.sourcePart.url,
        title: input.sourcePart.title || '',
      };
      results.push({
        type: StreamChunkType.SOURCE_PART,
        prefix: 'h:',
        payload,
        rawString: `h:${JSON.stringify(payload)}\n`,
      });
    }

    // 3. 处理正文文本增量 (0: text_delta)，使用流式解析器隔离 <think> 标签
    if (input.textDelta !== undefined && input.textDelta !== null) {
      const parser = this.getOrCreateParser(streamId);
      const { reasoningDeltas, contentDeltas } = parser.feedText(input.textDelta);

      for (const r of reasoningDeltas) {
        if (r) {
          results.push({
            type: StreamChunkType.REASONING_DELTA,
            prefix: 'g:',
            payload: r,
            rawString: `g:${JSON.stringify(r)}\n`,
          });
        }
      }

      for (const c of contentDeltas) {
        if (c) {
          results.push({
            type: StreamChunkType.TEXT_DELTA,
            prefix: '0:',
            payload: c,
            rawString: `0:${JSON.stringify(c)}\n`,
          });
        }
      }
    }

    // 4. 处理 Token 缓存命中指标 (8: usage annotation)
    if (input.usage) {
      const payload = [
        {
          type: 'usage',
          promptTokens: input.usage.prompt_tokens,
          completionTokens: input.usage.completion_tokens,
          totalTokens: input.usage.prompt_tokens + input.usage.completion_tokens,
          promptCacheHitTokens: input.usage.prompt_cache_hit_tokens || 0,
          promptCacheMissTokens: input.usage.prompt_cache_miss_tokens || 0,
        },
      ];
      results.push({
        type: StreamChunkType.MESSAGE_ANNOTATION,
        prefix: '8:',
        payload,
        rawString: `8:${JSON.stringify(payload)}\n`,
      });
    }

    return results;
  }

  /**
   * 流结束时 flush 缓冲区残留并释放解析器状态
   */
  public flushStream(streamId: string = 'default'): TransformedProtocolChunk[] {
    const parser = this.streamParsers.get(streamId);
    if (!parser) return [];

    const { reasoningDeltas, contentDeltas } = parser.flush();
    this.clearParser(streamId);

    const results: TransformedProtocolChunk[] = [];
    for (const r of reasoningDeltas) {
      results.push({
        type: StreamChunkType.REASONING_DELTA,
        prefix: 'g:',
        payload: r,
        rawString: `g:${JSON.stringify(r)}\n`,
      });
    }
    for (const c of contentDeltas) {
      results.push({
        type: StreamChunkType.TEXT_DELTA,
        prefix: '0:',
        payload: c,
        rawString: `0:${JSON.stringify(c)}\n`,
      });
    }
    return results;
  }

  /**
   * 基于 Prompt 缓存命中的成本折扣计算器 (TC-V04-03)
   * 假设标准价 1元/1M tokens，缓存命中享受 0.1折 (0.1元/1M tokens)
   */
  public calculateCostWithCacheDiscount(
    promptTokens: number,
    cacheHitTokens: number,
    baseRatePerMillion: number = 1.0,
    hitDiscountRate: number = 0.1
  ): number {
    const missTokens = Math.max(0, promptTokens - cacheHitTokens);
    const hitCost = (cacheHitTokens / 1_000_000) * baseRatePerMillion * hitDiscountRate;
    const missCost = (missTokens / 1_000_000) * baseRatePerMillion;
    return hitCost + missCost;
  }
}
