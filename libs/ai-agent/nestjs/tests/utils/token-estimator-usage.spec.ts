import { describe, it, expect } from 'vitest';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import {
  awaitWithAbort,
  createAbortError,
  isAbortLikeError,
} from '../../src/utils/abort-helpers';
import { estimateRequestInputTokens } from '../../src/utils/token-estimator';
import {
  accumulateUsage,
  createUnknownUsageRecord,
  isUsageValidAndAvailable,
} from '../../src/utils/usage-accounting';

describe('UT-M07-UTIL-01: 共享 Token 估算器与未知用量保真记账', () => {
  it('estimateRequestInputTokens 精准计入 schemaText 开销并严格拦截非法 baseEstimatedTokens', () => {
    const base = estimateRequestInputTokens({
      prompt: 'extract object',
      systemPrompt: 'sys',
    });
    const withSchema = estimateRequestInputTokens({
      prompt: 'extract object',
      systemPrompt: 'sys',
      schemaText: 'x'.repeat(400),
    });

    expect(withSchema - base).toBe(100);

    expect(() =>
      estimateRequestInputTokens({ prompt: 'hi', baseEstimatedTokens: -1 }),
    ).toThrow(BusinessException);

    try {
      estimateRequestInputTokens({ prompt: 'hi', baseEstimatedTokens: Number.NaN });
    } catch (err: any) {
      expect(err).toBeInstanceOf(BusinessException);
      expect(err.code).toBe(ErrorCode.AI_PROTOCOL_VIOLATION);
    }
  });

  it('createUnknownUsageRecord 与 accumulateUsage 严格保留未知用量语义、绝不伪造为 0', () => {
    const unknown = createUnknownUsageRecord();
    expect(unknown.hasUnknownStep).toBe(true);
    expect(unknown.isComplete).toBe(false);
    expect(unknown.totalTokens).toBeUndefined();
    expect(isUsageValidAndAvailable(unknown)).toBe(false);

    const step1 = { promptTokens: 50, completionTokens: 20, totalTokens: 70 };
    expect(isUsageValidAndAvailable(step1)).toBe(true);

    const merged = accumulateUsage(step1, unknown);
    expect(merged.hasUnknownStep).toBe(true);
    expect(merged.isComplete).toBe(false);
    expect(merged.promptTokens).toBe(50);
    expect(merged.completionTokens).toBe(20);
    expect(merged.totalTokens).toBe(70);
    expect(isUsageValidAndAvailable(merged)).toBe(false);

    const mergedNaN = accumulateUsage(undefined, {
      promptTokens: Number.NaN,
      completionTokens: 10,
      totalTokens: 10,
    });
    expect(mergedNaN.hasUnknownStep).toBe(true);
    expect(mergedNaN.isComplete).toBe(false);
    expect(isUsageValidAndAvailable(mergedNaN)).toBe(false);
  });

  it('abort-helpers 覆盖 pre-abort、异步抛错透传与 Error/DOMException reason 语义', async () => {
    const preCtrl = new AbortController();
    preCtrl.abort(new Error('custom_abort_err'));
    await expect(
      awaitWithAbort(Promise.reject(new Error('late_reject')), preCtrl.signal),
    ).rejects.toMatchObject({ message: 'custom_abort_err' });

    const activeCtrl = new AbortController();
    await expect(
      awaitWithAbort(Promise.reject(new Error('inner_boom')), activeCtrl.signal),
    ).rejects.toThrow('inner_boom');

    expect(createAbortError().name).toBe('AbortError');
    expect(isAbortLikeError(null)).toBe(false);
    expect(isAbortLikeError(new DOMException('Request was aborted', 'DOMException'))).toBe(true);
  });
});
