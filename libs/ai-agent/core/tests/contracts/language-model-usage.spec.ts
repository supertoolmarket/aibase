import { describe, it, expect } from 'vitest';
import {
  normalizeLanguageModelUsage,
  isUsageAvailable,
} from '../../src/contracts/language-model-usage';

describe('TC-CORE-03: LanguageModelUsage 强类型补齐与 NaN 契约规范化', () => {
  it('当用量完整提供时，自动计算并补齐 totalTokens', () => {
    const usage = normalizeLanguageModelUsage({
      promptTokens: 100,
      completionTokens: 50,
      promptCacheHitTokens: 80,
    });

    expect(usage.promptTokens).toBe(100);
    expect(usage.completionTokens).toBe(50);
    expect(usage.totalTokens).toBe(150);
    expect(usage.promptCacheHitTokens).toBe(80);
    expect(isUsageAvailable(usage)).toBe(true);
  });

  it('当用量缺失或未知时，回退为 NaN 强类型标准结构，并标记为不可计费', () => {
    // 缺失场景 1: undefined
    const usageUndefined = normalizeLanguageModelUsage(undefined);
    expect(Number.isNaN(usageUndefined.promptTokens)).toBe(true);
    expect(Number.isNaN(usageUndefined.completionTokens)).toBe(true);
    expect(Number.isNaN(usageUndefined.totalTokens)).toBe(true);
    expect(isUsageAvailable(usageUndefined)).toBe(false);

    // 缺失场景 2: null
    const usageNull = normalizeLanguageModelUsage(null);
    expect(Number.isNaN(usageNull.promptTokens)).toBe(true);
    expect(Number.isNaN(usageNull.completionTokens)).toBe(true);
    expect(Number.isNaN(usageNull.totalTokens)).toBe(true);
    expect(isUsageAvailable(usageNull)).toBe(false);

    // 缺失场景 3: 空对象
    const usageEmpty = normalizeLanguageModelUsage({});
    expect(Number.isNaN(usageEmpty.promptTokens)).toBe(true);
    expect(Number.isNaN(usageEmpty.completionTokens)).toBe(true);
    expect(Number.isNaN(usageEmpty.totalTokens)).toBe(true);
    expect(isUsageAvailable(usageEmpty)).toBe(false);

    // 未知步骤标记 (hasUnknownStep: true / isComplete: false) 单向粘滞不可判定为可用
    const usageWithUnknownStep = normalizeLanguageModelUsage({
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      hasUnknownStep: true,
      isComplete: false,
    });
    expect(usageWithUnknownStep.hasUnknownStep).toBe(true);
    expect(usageWithUnknownStep.isComplete).toBe(false);
    expect(isUsageAvailable(usageWithUnknownStep)).toBe(false);
  });

  it('单侧 Token 字段缺失时的可信推导与未知状态保持', () => {
    // 场景 1: promptTokens 具备且 totalTokens 可信，可推导 completionTokens
    const deducedCompletion = normalizeLanguageModelUsage({
      promptTokens: 100,
      totalTokens: 150,
    });
    expect(deducedCompletion.promptTokens).toBe(100);
    expect(deducedCompletion.completionTokens).toBe(50);
    expect(deducedCompletion.totalTokens).toBe(150);
    expect(deducedCompletion.isComplete).toBe(true);
    expect(isUsageAvailable(deducedCompletion)).toBe(true);

    // 场景 2: completionTokens 具备且 totalTokens 可信，可推导 promptTokens
    const deducedPrompt = normalizeLanguageModelUsage({
      completionTokens: 60,
      totalTokens: 200,
    });
    expect(deducedPrompt.promptTokens).toBe(140);
    expect(deducedPrompt.completionTokens).toBe(60);
    expect(deducedPrompt.totalTokens).toBe(200);
    expect(deducedPrompt.isComplete).toBe(true);
    expect(isUsageAvailable(deducedPrompt)).toBe(true);

    // 场景 3: 仅单侧有值但无 totalTokens，禁止补零，保留 NaN 与未知状态
    const missingTotal = normalizeLanguageModelUsage({
      promptTokens: 100,
    });
    expect(missingTotal.promptTokens).toBe(100);
    expect(Number.isNaN(missingTotal.completionTokens)).toBe(true);
    expect(Number.isNaN(missingTotal.totalTokens)).toBe(true);
    expect(missingTotal.hasUnknownStep).toBe(true);
    expect(missingTotal.isComplete).toBe(false);
    expect(isUsageAvailable(missingTotal)).toBe(false);

    // 场景 4: totalTokens 小于单侧分项（不可信数据），保留未知状态
    const invalidTotal = normalizeLanguageModelUsage({
      promptTokens: 100,
      totalTokens: 80,
    });
    expect(invalidTotal.promptTokens).toBe(100);
    expect(Number.isNaN(invalidTotal.completionTokens)).toBe(true);
    expect(invalidTotal.hasUnknownStep).toBe(true);
    expect(invalidTotal.isComplete).toBe(false);
    expect(isUsageAvailable(invalidTotal)).toBe(false);

    // 场景 5: 仅有 totalTokens 但无任何分项，保留未知状态
    const onlyTotal = normalizeLanguageModelUsage({
      totalTokens: 100,
    });
    expect(Number.isNaN(onlyTotal.promptTokens)).toBe(true);
    expect(Number.isNaN(onlyTotal.completionTokens)).toBe(true);
    expect(onlyTotal.totalTokens).toBe(100);
    expect(onlyTotal.hasUnknownStep).toBe(true);
    expect(onlyTotal.isComplete).toBe(false);
    expect(isUsageAvailable(onlyTotal)).toBe(false);
  });
});
