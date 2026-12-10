import { Injectable } from '@nestjs/common';
import type { AiTokenUsageBreakdown } from '@supertoolmarket/ai-agent-core';
import { isValidTokenNumber } from '../utils/usage-accounting';

export interface ModelPricingRule {
  inputPer1M: number;
  cacheHitPer1M: number;
  outputPer1M: number;
}

const DEFAULT_PRICING_TABLE: Record<string, ModelPricingRule> = {
  'deepseek-chat': { inputPer1M: 2.0, cacheHitPer1M: 0.2, outputPer1M: 8.0 },
  'deepseek-reasoner': { inputPer1M: 4.0, cacheHitPer1M: 1.0, outputPer1M: 16.0 },
  'gpt-4o': { inputPer1M: 18.0, cacheHitPer1M: 9.0, outputPer1M: 72.0 },
  'gpt-4o-mini': { inputPer1M: 1.08, cacheHitPer1M: 0.54, outputPer1M: 4.32 },
  'qwen-max': { inputPer1M: 2.4, cacheHitPer1M: 0.96, outputPer1M: 9.6 },
};

const FALLBACK_PRICING: ModelPricingRule = {
  inputPer1M: 2.0,
  cacheHitPer1M: 0.5,
  outputPer1M: 8.0,
};

/**
 * 三维 Token 精确计量与缓存成本核算服务 (M23 REQ-09-03)
 */
@Injectable()
export class TokenCounterService {
  private readonly customPricing = new Map<string, ModelPricingRule>();

  public registerModelPricing(modelId: string, rule: ModelPricingRule): void {
    this.customPricing.set(modelId.toLowerCase(), rule);
  }

  public getPricingRule(modelId?: string): ModelPricingRule {
    if (!modelId) return FALLBACK_PRICING;
    const normalized = modelId.trim().toLowerCase();
    if (this.customPricing.has(normalized)) {
      return this.customPricing.get(normalized)!;
    }
    if (Object.prototype.hasOwnProperty.call(DEFAULT_PRICING_TABLE, normalized)) {
      return DEFAULT_PRICING_TABLE[normalized];
    }
    const customSorted = Array.from(this.customPricing.entries()).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [key, rule] of customSorted) {
      if (normalized.includes(key)) {
        return rule;
      }
    }
    const defaultSorted = Object.entries(DEFAULT_PRICING_TABLE).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [key, rule] of defaultSorted) {
      if (normalized.includes(key)) {
        return rule;
      }
    }
    return FALLBACK_PRICING;
  }

  public computeUsageBreakdown(params: {
    modelId?: string;
    usage?: any;
    providerMetadata?: any;
    ttftMs?: number;
    durationMs?: number;
  }): AiTokenUsageBreakdown {
    const rawUsage = params.usage || {};
    const promptTokens = isValidTokenNumber(rawUsage.promptTokens) ? rawUsage.promptTokens : 0;
    const completionTokens = isValidTokenNumber(rawUsage.completionTokens)
      ? rawUsage.completionTokens
      : 0;
    const totalTokens = isValidTokenNumber(rawUsage.totalTokens)
      ? rawUsage.totalTokens
      : promptTokens + completionTokens;

    const rawCacheHit =
      rawUsage.promptCacheHitTokens ??
      params.providerMetadata?.deepseek?.promptCacheHitTokens ??
      0;
    const promptCacheHitTokens = isValidTokenNumber(rawCacheHit)
      ? Math.min(rawCacheHit, promptTokens || rawCacheHit)
      : 0;

    const rawCacheMiss =
      rawUsage.promptCacheMissTokens ?? params.providerMetadata?.deepseek?.promptCacheMissTokens;
    const promptCacheMissTokens = isValidTokenNumber(rawCacheMiss)
      ? rawCacheMiss
      : Math.max(0, promptTokens - promptCacheHitTokens);

    const cacheHitRate =
      promptTokens > 0 ? Number((promptCacheHitTokens / promptTokens).toFixed(4)) : 0;

    const pricing = this.getPricingRule(params.modelId);
    const uncachedCost = (promptCacheMissTokens / 1_000_000) * pricing.inputPer1M;
    const cachedCost = (promptCacheHitTokens / 1_000_000) * pricing.cacheHitPer1M;
    const outputCost = (completionTokens / 1_000_000) * pricing.outputPer1M;

    const estimatedCostCny = Number((uncachedCost + cachedCost + outputCost).toFixed(6));
    const cacheSavedCny = Number(
      (
        (promptCacheHitTokens / 1_000_000) *
        Math.max(0, pricing.inputPer1M - pricing.cacheHitPer1M)
      ).toFixed(6),
    );

    return {
      promptTokens,
      completionTokens,
      totalTokens,
      promptCacheHitTokens,
      promptCacheMissTokens,
      cacheHitRate,
      estimatedCostCny,
      cacheSavedCny,
      ...(typeof params.ttftMs === 'number' && Number.isFinite(params.ttftMs)
        ? { ttftMs: Math.max(0, Math.round(params.ttftMs)) }
        : {}),
      ...(typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? { durationMs: Math.max(0, Math.round(params.durationMs)) }
        : {}),
    };
  }
}
