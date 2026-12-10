import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';
import { ErrorCode, type AiStorageRequestContext } from '@supertoolmarket/ai-agent-core';
import {
  AiMetricsCollectorService,
  AiMetricsInterceptor,
  computePercentile,
} from '../../src/telemetry/metrics.interceptor';
import { OtelTracingService } from '../../src/telemetry/otel-tracing';
import { BudgetEnforcerService } from '../../src/quota/budget-enforcer.service';
import {
  InMemoryAiQuotaProvider,
  TenantQuotaService,
} from '../../src/quota/rate-limiter.guard';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-m33',
  memberId: 'member-1',
  accountId: 'acc-1',
};

describe('M33 AiOps Telemetry, Tracing & Budget Enforcer Suite', () => {
  it('1. BudgetEnforcerService 三态：正常放行、80% 软告警去重、100% 硬熔断抛 AI_QUOTA_EXCEEDED', async () => {
    const quotaProvider = new InMemoryAiQuotaProvider();
    const quotaService = new TenantQuotaService(quotaProvider);
    const auditMock = { recordBestEffort: vi.fn().mockResolvedValue(undefined) };
    const enforcer = new BudgetEnforcerService(quotaService, auditMock as any);

    await expect(
      quotaProvider.upsertQuotaConfig(CTX, { monthlyBudgetCny: -10 }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });
    await expect(
      quotaProvider.upsertQuotaConfig(CTX, { budgetWarnRatio: 1.5 }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    await quotaService.upsertQuota(CTX, {
      monthlyBudgetCny: 100,
      budgetWarnRatio: 0.8,
      budgetHardCapEnabled: true,
    });

    // < 80%: 50 元 -> ok
    await quotaService.settleUsage(CTX, {
      tenantId: CTX.tenantId,
      memberId: CTX.memberId!,
      modelId: 'deepseek-chat',
      usage: {
        promptTokens: 100,
        completionTokens: 100,
        totalTokens: 200,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: 100,
        cacheHitRate: 0,
        estimatedCostCny: 50,
        cacheSavedCny: 0,
      },
    });
    const okRes = await enforcer.enforceBudget(CTX);
    expect(okRes.status).toBe('ok');
    expect(okRes.allowed).toBe(true);

    // 80% ~ 99.9%: 再加 35 元 -> 85 元 (warning，同月仅写 1 次审计)
    await quotaService.settleUsage(CTX, {
      tenantId: CTX.tenantId,
      memberId: CTX.memberId!,
      modelId: 'deepseek-chat',
      usage: {
        promptTokens: 100,
        completionTokens: 100,
        totalTokens: 200,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: 100,
        cacheHitRate: 0,
        estimatedCostCny: 35,
        cacheSavedCny: 0,
      },
    });
    const warn1 = await enforcer.enforceBudget(CTX);
    const warn2 = await enforcer.enforceBudget(CTX);
    expect(warn1.status).toBe('warning');
    expect(warn2.status).toBe('warning');
    expect(auditMock.recordBestEffort).toHaveBeenCalledTimes(1);
    expect(auditMock.recordBestEffort).toHaveBeenCalledWith(
      CTX,
      expect.objectContaining({ eventType: 'budget_warning_triggered' }),
    );

    // >= 100%: 再加 20 元 -> 105 元 -> 硬熔断
    await quotaService.settleUsage(CTX, {
      tenantId: CTX.tenantId,
      memberId: CTX.memberId!,
      modelId: 'deepseek-chat',
      usage: {
        promptTokens: 100,
        completionTokens: 100,
        totalTokens: 200,
        promptCacheHitTokens: 0,
        promptCacheMissTokens: 100,
        cacheHitRate: 0,
        estimatedCostCny: 20,
        cacheSavedCny: 0,
      },
    });
    await expect(enforcer.enforceBudget(CTX)).rejects.toMatchObject({
      code: ErrorCode.AI_QUOTA_EXCEEDED,
    });
    expect(auditMock.recordBestEffort).toHaveBeenLastCalledWith(
      CTX,
      expect.objectContaining({
        eventType: 'budget_cap_blocked',
        outcome: 'BLOCKED',
      }),
    );
  });

  it('2. OtelTracingService 采样率防膨胀：sampleRate=0 时跳过常规快请求，但 100% 强采异常与慢请求', async () => {
    const tracing = new OtelTracingService();
    tracing.setSampleRate(0);

    // 常规快请求不落盘
    const fastBuilder = tracing.startTrace(CTX, { modelId: 'deepseek-chat', taskId: 't-fast' });
    const fastSpan = fastBuilder.startSpan('llm_stream', 'ai.llm.stream');
    fastSpan.end('ok');
    const savedFast = await tracing.finishAndPersist(CTX, fastBuilder, {
      status: 'ok',
      ttftMs: 200,
      totalDurationMs: 900,
    });
    expect(savedFast).toBeNull();

    // 异常请求 100% 强制落盘
    const errBuilder = tracing.startTrace(CTX, { modelId: 'deepseek-chat', taskId: 't-err' });
    const errSpan = errBuilder.startSpan('tool_execute', 'ai.tool.execute:web_search');
    errSpan.end('error', undefined, 'upstream timeout');
    const savedErr = await tracing.finishAndPersist(CTX, errBuilder, {
      status: 'error',
      ttftMs: 400,
      totalDurationMs: 1200,
      errorMessage: 'upstream timeout',
    });
    expect(savedErr).not.toBeNull();
    expect(savedErr?.sampledReason).toBe('error');
    expect(savedErr?.spans.length).toBe(2);

    // 慢请求 (ttftMs > 3000) 100% 强制落盘
    const slowBuilder = tracing.startTrace(CTX, { modelId: 'deepseek-chat', taskId: 't-slow' });
    const savedSlow = await tracing.finishAndPersist(CTX, slowBuilder, {
      status: 'ok',
      ttftMs: 3500,
      totalDurationMs: 5000,
    });
    expect(savedSlow?.sampledReason).toBe('slow');

    // 同 traceId 重复落盘应幂等覆盖更新而非产生多条重复记录
    await tracing.finishAndPersist(CTX, slowBuilder, {
      status: 'ok',
      ttftMs: 3500,
      totalDurationMs: 6200,
    });
    const listAfterDup = await tracing.listTraces(CTX);
    expect(listAfterDup.filter((t) => t.traceId === slowBuilder.traceId)).toHaveLength(1);
    expect(listAfterDup.find((t) => t.traceId === slowBuilder.traceId)?.totalDurationMs).toBe(6200);
  });

  it('3. AiMetricsCollectorService 精确计算 P50/P95 TTFT 与 AiMetricsInterceptor 耗时头注入', async () => {
    expect(computePercentile([100, 200, 300, 400, 1000], 50)).toBe(300);
    expect(computePercentile([100, 200, 300, 400, 1000], 95)).toBe(1000);

    const collector = new AiMetricsCollectorService();
    collector.recordSample({
      tenantId: 't-lat',
      modelId: 'm1',
      ttftMs: 150,
      totalDurationMs: 800,
      promptTokens: 10,
      completionTokens: 20,
      estimatedCostCny: 0.01,
      ok: true,
    });
    collector.recordSample({
      tenantId: 't-lat',
      modelId: 'm1',
      ttftMs: 950,
      totalDurationMs: 2200,
      promptTokens: 10,
      completionTokens: 20,
      estimatedCostCny: 0.02,
      ok: false,
    });
    const summary = collector.getLatencySummary('t-lat');
    expect(summary.sampleCount).toBe(2);
    expect(summary.p50TtftMs).toBe(150);
    expect(summary.p95TtftMs).toBe(950);
    expect(summary.errorRate).toBe(0.5);

    const interceptor = new AiMetricsInterceptor();
    const setHeader = vi.fn();
    const mockCtx: any = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', url: '/ai-agent/ops/summary' }),
        getResponse: () => ({ headersSent: false, setHeader }),
      }),
    };
    await new Promise<void>((resolve) => {
      interceptor.intercept(mockCtx, { handle: () => of({ ok: true }) }).subscribe({
        complete: () => resolve(),
      });
    });
    expect(setHeader).toHaveBeenCalledWith('X-Response-Time-Ms', expect.any(String));
  });
});
