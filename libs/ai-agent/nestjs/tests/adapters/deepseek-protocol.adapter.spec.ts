import { describe, it, expect, beforeEach } from 'vitest';
import { StreamChunkType } from '@supertoolmarket/ai-agent-core';
import { DeepSeekProtocolAdapter, DeepSeekStreamParser } from '../../src/adapters/deepseek-protocol.adapter';

describe('Spike V-04: DeepSeekProtocolAdapter 思考链与 Token 缓存透传测试套件 (TC-V04-01 ~ TC-V04-03)', () => {
  let adapter: DeepSeekProtocolAdapter;

  beforeEach(() => {
    adapter = new DeepSeekProtocolAdapter();
  });

  it('TC-V04-01: <think> 标签物理隔离与流式提取断言', () => {
    const mixedInput = '<think>正在分析业务规则，核实审批人权限</think>根据规则核准通过';
    const { reasoning, content } = adapter.parseMixedThinkText(mixedInput);

    expect(reasoning).toBe('正在分析业务规则，核实审批人权限');
    expect(content).toBe('根据规则核准通过');

    // 转换成协议分块
    const chunks = adapter.transformChunk({ textDelta: mixedInput });
    expect(chunks).toHaveLength(2);

    const reasoningChunk = chunks.find((c) => c.type === StreamChunkType.REASONING_DELTA);
    expect(reasoningChunk).toBeDefined();
    expect(reasoningChunk?.prefix).toBe('g:');
    expect(reasoningChunk?.payload).toBe('正在分析业务规则，核实审批人权限');

    const textChunk = chunks.find((c) => c.type === StreamChunkType.TEXT_DELTA);
    expect(textChunk).toBeDefined();
    expect(textChunk?.prefix).toBe('0:');
    expect(textChunk?.payload).toBe('根据规则核准通过');
    expect(textChunk?.payload).not.toContain('<think>');
  });

  it('跨分块拆分 <think> 与 </think> 标签缓冲与零正文泄漏断言', () => {
    const streamId = 'stream-cross-chunk-01';

    // 分块 1: 前置正文与被截断的开始标签 `<th`
    const chunk1 = adapter.transformChunk({ textDelta: '前置正文 <th' }, streamId);
    expect(chunk1).toHaveLength(1);
    expect(chunk1[0].prefix).toBe('0:');
    expect(chunk1[0].payload).toBe('前置正文 ');

    // 分块 2: 开始标签下半部分 `ink>`、思考正文以及被截断的结束标签 `</th`
    const chunk2 = adapter.transformChunk({ textDelta: 'ink>正在深度推演业务逻辑</th' }, streamId);
    expect(chunk2).toHaveLength(1);
    expect(chunk2[0].prefix).toBe('g:');
    expect(chunk2[0].payload).toBe('正在深度推演业务逻辑');

    // 分块 3: 结束标签下半部分 `ink>` 以及后续最终正文
    const chunk3 = adapter.transformChunk({ textDelta: 'ink>后续最终结论' }, streamId);
    expect(chunk3).toHaveLength(1);
    expect(chunk3[0].prefix).toBe('0:');
    expect(chunk3[0].payload).toBe('后续最终结论');

    // 流结束 flush
    const flushed = adapter.flushStream(streamId);
    expect(flushed).toHaveLength(0);
  });

  it('TC-V04-02: 原生 reasoning_content 与来源分块物理映射断言', () => {
    const chunks = adapter.transformChunk({
      reasoningDelta: '逐步推演结论',
      textDelta: '最终呈现正文',
      sourcePart: {
        id: 'src-01',
        url: 'https://docs.example.com/rules',
        title: '审批规范',
      },
    });

    expect(chunks).toHaveLength(3);

    // 思考推理增量严格通过 g: 分块
    const gChunk = chunks.find((c) => c.prefix === 'g:');
    expect(gChunk?.payload).toBe('逐步推演结论');

    // 引用来源通过 h: 分块
    const hChunk = chunks.find((c) => c.prefix === 'h:');
    expect(hChunk?.payload).toEqual({
      sourceType: 'url',
      id: 'src-01',
      url: 'https://docs.example.com/rules',
      title: '审批规范',
    });

    // 正文内容通过 0: text_delta 分块
    const textChunk = chunks.find((c) => c.prefix === '0:');
    expect(textChunk?.payload).toBe('最终呈现正文');
  });

  it('TC-V04-03: Token 缓存命中指标全链路透传与成本折扣断言', () => {
    const chunks = adapter.transformChunk({
      usage: {
        prompt_tokens: 1500,
        completion_tokens: 500,
        prompt_cache_hit_tokens: 1200,
        prompt_cache_miss_tokens: 300,
      },
    });

    // 8: usage annotation 下发
    const usageChunk = chunks.find((c) => c.prefix === '8:');
    expect(usageChunk).toBeDefined();
    expect(usageChunk?.payload[0]).toEqual({
      type: 'usage',
      promptTokens: 1500,
      completionTokens: 500,
      totalTokens: 2000,
      promptCacheHitTokens: 1200,
      promptCacheMissTokens: 300,
    });

    // 成本折算断言：
    // 基础费率: 1元/1M tokens, 命中折扣: 0.1折 (0.1元/1M)
    // 1200 hit * 0.1 / 1M = 0.00012
    // 300 miss * 1.0 / 1M = 0.00030
    // Total = 0.00042
    const cost = adapter.calculateCostWithCacheDiscount(1500, 1200, 1.0, 0.1);
    expect(cost).toBeCloseTo(0.00042, 6);

    // 默认费率参数覆盖
    const defaultCost = adapter.calculateCostWithCacheDiscount(1500, 1200);
    expect(defaultCost).toBeCloseTo(0.00042, 6);
  });

  it('仅包含思考标签无额外正文时的分块转换', () => {
    const onlyThink = '<think>只有思考</think>';
    const chunks = adapter.transformChunk({ textDelta: onlyThink });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].prefix).toBe('g:');
    expect(chunks[0].payload).toBe('只有思考');
  });

  it('独立的 StreamParser flush 缓冲残留覆盖', () => {
    const parser = new DeepSeekStreamParser();
    const fed = parser.feedText('<think>中间思考</th');
    expect(fed.reasoningDeltas).toEqual(['中间思考']);
    expect(parser.isInThink).toBe(true);
    // 残留的 </th 缓冲在流结束时 flush
    const res = parser.flush();
    expect(res.reasoningDeltas).toEqual(['</th']);

    const parser2 = new DeepSeekStreamParser();
    const fed2 = parser2.feedText('前置正文<th');
    expect(fed2.contentDeltas).toEqual(['前置正文']);
    // 残留的 <th 缓冲在流结束时 flush
    const res2 = parser2.flush();
    expect(res2.contentDeltas).toEqual(['<th']);

    // Adapter 级别的 flushStream 包含残留思考与正文
    adapter.transformChunk({ textDelta: '<think>未完结思考</th' }, 's-flush-1');
    const flushed1 = adapter.flushStream('s-flush-1');
    expect(flushed1).toHaveLength(1);
    expect(flushed1[0].prefix).toBe('g:');

    adapter.transformChunk({ textDelta: '未完结正文<th' }, 's-flush-2');
    const flushed2 = adapter.flushStream('s-flush-2');
    expect(flushed2).toHaveLength(1);
    expect(flushed2[0].prefix).toBe('0:');
  });
});
