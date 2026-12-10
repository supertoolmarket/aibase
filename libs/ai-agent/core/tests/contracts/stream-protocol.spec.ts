import { describe, it, expect } from 'vitest';
import {
  StreamChunkType,
  VALID_STREAM_CHUNK_PREFIXES,
  stripSseOptionalLeadingSpace,
  parseAiSdkChunk,
} from '../../src/contracts/stream-protocol';

describe('TC-CORE-02: AI SDK 4 全量分块前缀与 W3C 单空格剥除编解码', () => {
  it('应包含《01 M02 实现计划》定义的全部 16 种合法分块前缀', () => {
    const expectedPrefixes = [
      '0', '2', '3', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k',
    ];
    for (const prefix of expectedPrefixes) {
      expect(VALID_STREAM_CHUNK_PREFIXES.has(prefix)).toBe(true);
    }
    expect(VALID_STREAM_CHUNK_PREFIXES.size).toBe(16);
  });

  it('W3C SSE 规范：冒号后至多剥除一个 ASCII 空格，后续空格原样保留', () => {
    // 1. 无空格：不变
    expect(stripSseOptionalLeadingSpace('data:0:"hello"')).toBe('data:0:"hello"');
    // 2. 一个空格：剥除
    expect(stripSseOptionalLeadingSpace('data: 0:"hello"')).toBe('data:0:"hello"');
    // 3. 两个空格：剥除第一个，保留第二个
    expect(stripSseOptionalLeadingSpace('data:  0:"hello"')).toBe('data: 0:"hello"');
    // 4. 三个空格：剥除第一个，保留后两个
    expect(stripSseOptionalLeadingSpace('data:   hello')).toBe('data:  hello');
    // 5. 无冒号行：原样返回
    expect(stripSseOptionalLeadingSpace('event')).toBe('event');
  });

  it('parseAiSdkChunk 应正确解析各类型分块且拒绝非法前缀', () => {
    // 文本分块
    const chunk0 = parseAiSdkChunk('0:"hello world"');
    expect(chunk0).toEqual({
      type: StreamChunkType.TEXT_DELTA,
      payload: 'hello world',
      raw: '0:"hello world"',
    });

    // 思考推理分块 (g:)
    const chunkG = parseAiSdkChunk('g:"正在思考业务规则"');
    expect(chunkG).toEqual({
      type: StreamChunkType.REASONING_DELTA,
      payload: '正在思考业务规则',
      raw: 'g:"正在思考业务规则"',
    });

    // 来源分块 (h:)
    const chunkH = parseAiSdkChunk('h:{"sourceType":"url","id":"s1","url":"https://example.com","title":"Doc"}');
    expect(chunkH).toEqual({
      type: StreamChunkType.SOURCE_PART,
      payload: { sourceType: 'url', id: 's1', url: 'https://example.com', title: 'Doc' },
      raw: 'h:{"sourceType":"url","id":"s1","url":"https://example.com","title":"Doc"}',
    });

    // 注解分块 (8:)
    const chunk8 = parseAiSdkChunk('8:[{"type":"usage","promptTokens":10}]');
    expect(chunk8).toEqual({
      type: StreamChunkType.MESSAGE_ANNOTATION,
      payload: [{ type: 'usage', promptTokens: 10 }],
      raw: '8:[{"type":"usage","promptTokens":10}]',
    });

    // 非法非标前缀 (如 z:) 应返回 null
    expect(parseAiSdkChunk('z:"unknown"')).toBeNull();
    // 空行应返回 null
    expect(parseAiSdkChunk('')).toBeNull();
  });
});
