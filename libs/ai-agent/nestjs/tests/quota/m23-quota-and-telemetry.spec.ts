import { describe, it, expect, beforeEach } from 'vitest';
import { TokenCounterService } from '../../src/telemetry/token-counter';
import {
  InMemoryAiQuotaProvider,
  TenantQuotaService,
} from '../../src/quota/rate-limiter.guard';

describe('M23 TokenCounterService & TenantQuotaService 三维计量与配额限流', () => {
  let counter: TokenCounterService;
  let quotaProvider: InMemoryAiQuotaProvider;
  let quotaService: TenantQuotaService;
  let fakeNow = 1_700_000_000_000;

  beforeEach(() => {
    counter = new TokenCounterService();
    quotaProvider = new InMemoryAiQuotaProvider();
    quotaService = new TenantQuotaService(quotaProvider);
    fakeNow = 1_700_000_000_000;
    quotaService.setClock(() => fakeNow);
  });

  it('1. 应精确计算三维 Token（输入 / 输出 / Prompt Cache 命中）与缓存节省成本，严禁 NaN', () => {
    const res = counter.computeUsageBreakdown({
      modelId: 'deepseek-chat',
      usage: {
        promptTokens: 1_000_000,
        completionTokens: 500_000,
        totalTokens: 1_500_000,
        promptCacheHitTokens: 800_000,
      },
      ttftMs: 245.7,
      durationMs: 1230.2,
    });

    expect(res.promptTokens).toBe(1_000_000);
    expect(res.completionTokens).toBe(500_000);
    expect(res.promptCacheHitTokens).toBe(800_000);
    expect(res.promptCacheMissTokens).toBe(200_000);
    expect(res.cacheHitRate).toBe(0.8);
    // 0.2M * 2.0 + 0.8M * 0.2 + 0.5M * 8.0 = 0.4 + 0.16 + 4.0 = 4.56
    expect(res.estimatedCostCny).toBe(4.56);
    // 0.8M * (2.0 - 0.2) = 1.44
    expect(res.cacheSavedCny).toBe(1.44);
    expect(res.ttftMs).toBe(246);
    expect(res.durationMs).toBe(1230);

    // NaN / 缺失值防护
    const nanRes = counter.computeUsageBreakdown({
      modelId: 'deepseek-chat',
      usage: { promptTokens: NaN, completionTokens: undefined },
    });
    expect(Number.isNaN(nanRes.estimatedCostCny)).toBe(false);
    expect(nanRes.totalTokens).toBe(0);
  });

  it('2. 滑动窗口 RPM 与 TPM 超限时应拦截并返回精确 retryAfterSeconds', async () => {
    const ctx = { tenantId: 't-rate', memberId: 'u1' };
    await quotaProvider.upsertQuotaConfig(ctx, {
      rpmLimit: 2,
      tpmLimit: 5000,
      dailyTokenLimit: 100_000,
      monthlyTokenLimit: 1_000_000,
    });

    expect((await quotaService.checkAndReserve(ctx, 1000)).allowed).toBe(true);
    fakeNow += 10_000;
    expect((await quotaService.checkAndReserve(ctx, 1000)).allowed).toBe(true);

    // 第 3 次请求触发 RPM 上限
    const rpmBlock = await quotaService.checkAndReserve(ctx, 1000);
    expect(rpmBlock.allowed).toBe(false);
    expect(rpmBlock.reason).toBe('rpm_exceeded');
    expect(rpmBlock.retryAfterSeconds).toBe(50);

    // 时间推进 61s 后窗口过期，恢复放行，但超大估计 Token 触发 TPM 上限
    fakeNow += 61_000;
    const tpmBlock = await quotaService.checkAndReserve(ctx, 6000);
    expect(tpmBlock.allowed).toBe(false);
    expect(tpmBlock.reason).toBe('tpm_exceeded');
  });

  it('3. 日配额耗尽后应前置礼貌阻断（不可重试 daily_quota_exceeded）', async () => {
    const ctx = { tenantId: 't-daily', memberId: 'u1' };
    await quotaProvider.upsertQuotaConfig(ctx, {
      rpmLimit: 100,
      tpmLimit: 100_000,
      dailyTokenLimit: 2000,
      monthlyTokenLimit: 100_000,
    });

    await quotaService.settleUsage(ctx, {
      tenantId: 't-daily',
      memberId: 'u1',
      modelId: 'deepseek-chat',
      usage: counter.computeUsageBreakdown({
        modelId: 'deepseek-chat',
        usage: { promptTokens: 1500, completionTokens: 600, totalTokens: 2100 },
      }),
    });

    const check = await quotaService.checkAndReserve(ctx, 100);
    expect(check.allowed).toBe(false);
    expect(check.reason).toBe('daily_quota_exceeded');
  });

  it('4. getPricingRule 应优先精确匹配与最长前缀命中（gpt-4o-mini 不得误命中 gpt-4o）', () => {
    const miniRule = counter.getPricingRule('gpt-4o-mini');
    const miniVariantRule = counter.getPricingRule('openai/gpt-4o-mini-2024-07-18');
    const gpt4oRule = counter.getPricingRule('gpt-4o');

    expect(miniRule.inputPer1M).toBe(1.08);
    expect(miniVariantRule.inputPer1M).toBe(1.08);
    expect(gpt4oRule.inputPer1M).toBe(18.0);
  });
});
