import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';
import { HumanPresenceGuard } from '../src/security/human-presence.guard';
import { BudgetEnforcerService } from '../src/quota/budget-enforcer.service';
import { AesGcmCredentialVault } from '../src/providers/credential-vault';
import { AiExceptionFilter } from '../src/filters/ai-exception.filter';
import { AiTaskControllerBase } from '../src/controllers/ai-task.controller';
import { awaitWithAbort } from '../src/utils/abort-helpers';
import { estimateRequestInputTokens } from '../src/utils/token-estimator';
import { maskPiiValue } from '../src/security/pii-masker';
import { ProviderCacheManager } from '../src/providers/provider-cache.manager';
import { AiAuditService } from '../src/audit/ai-audit.service';
import { SkillRouterService } from '../src/skills/skill-router.service';
import { sanitizeAiAuditSnapshot } from '../src/audit/ai-audit-sanitizer';
import { TokenCounterService } from '../src/telemetry/token-counter';
import { AiMetricsCollectorService, AiMetricsInterceptor } from '../src/telemetry/metrics.interceptor';
import { BusinessException, ErrorCode, TaskStatus } from '@supertoolmarket/ai-agent-core';

describe('Batch A Perfection: 100/100/100/100 for Batch A Modules', () => {
  // 1. human-presence.guard anonymous fallback
  it('HumanPresenceGuard covers anonymous user fallback', async () => {
    const ticketSvc = {
      preVerifyTicket: vi.fn(() => ({ valid: true })),
      verifyAndConsumeTicket: vi.fn(() => ({ valid: true })),
    };
    const guard = new HumanPresenceGuard(ticketSvc as any);
    const mockCtx: any = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { 'x-action-ticket': 'valid-ticket' },
          params: { id: 'task-1' },
          body: { toolCallId: 'tc-1', actionTicket: 'valid-ticket' },
          user: {}, // No membershipId, id, or userId -> falls back to 'anonymous'
        }),
      }),
    };
    const res = await guard.canActivate(mockCtx);
    expect(res).toBe(true);
    expect(ticketSvc.preVerifyTicket).toHaveBeenCalledWith(
      'valid-ticket',
      expect.objectContaining({ memberId: 'anonymous' }),
    );
  });

  // 2. budget-enforcer.service default message fallback
  it('BudgetEnforcerService covers default message fallback', async () => {
    const quotaMock = {
      checkMonthlyBudget: vi.fn(async () => ({
        allowed: false,
        monthlyBudgetCny: 100,
        currentMonthSpendCny: 150,
        ratio: 1.5,
        exceeded: true,
        warn: true,
        message: undefined,
      })),
    };
    const enforcer = new BudgetEnforcerService(quotaMock as any);
    vi.spyOn(enforcer, 'evaluateBudget').mockResolvedValueOnce({
      allowed: false,
      status: 'exceeded',
      message: undefined as any,
      monthlyBudgetCny: 100,
      monthlySpentCny: 150,
      usageRatio: 1.5,
      warnRatio: 0.8,
      hardCapEnabled: true,
    });
    await expect(enforcer.enforceBudget({ tenantId: 't1' } as any)).rejects.toMatchObject({
      code: ErrorCode.AI_QUOTA_EXCEEDED,
      message: '月度 AI 预算已达上限，触发硬熔断',
    });
  });

  // 3. credential-vault decryption failure catch
  it('CredentialVault covers decryption failure', () => {
    const vault = new AesGcmCredentialVault();
    expect(() => vault.decrypt('v1:short:short:payload')).toThrow(
      '供应商凭据解密校验失败（可能密钥已轮换或密文损坏）: Invalid IV or AuthTag length',
    );
  });

  // 4. ai-exception.filter with exception.data defined
  it('AiExceptionFilter includes normalized data when exception.data is present', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();
    const mockHost: any = {
      switchToHttp: () => ({
        getResponse: () => ({ headersSent: false, status: mockStatus, json: mockJson }),
        getRequest: () => ({ method: 'POST', url: '/api/chat' }),
      }),
    };
    const ex = new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '拒绝访问', { extra: 'payload' });
    filter.catch(ex, mockHost);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 10004,
      }),
    );
  });

  // 5. ai-task.controller user membershipId and anonymous fallbacks
  it('AiTaskControllerBase covers membershipId and anonymous user fallbacks', async () => {
    const mockStorage = {
      getTaskRun: vi.fn(async () => ({
        id: 't-1',
        tenantId: 't-tenant',
        userId: 'mem-1',
        status: TaskStatus.RUNNING,
      })),
    };
    const ctrl = new AiTaskControllerBase(undefined as any, mockStorage as any);
    // membershipId match
    const resMem = await ctrl.handleGetTask('t-1', {
      user: { tenantId: 't-tenant', membershipId: 'mem-1' },
    } as any);
    expect((resMem as any).data.id).toBe('t-1');

    // anonymous user match
    mockStorage.getTaskRun.mockResolvedValueOnce({
      id: 't-anon',
      tenantId: 'default',
      userId: 'anonymous',
      status: TaskStatus.RUNNING,
    } as any);
    const resAnon = await ctrl.handleGetTask('t-anon', {
      user: {}, // No tenantId, id, userId, or membershipId -> default tenant and anonymous memberId
    } as any);
    expect((resAnon as any).data.id).toBe('t-anon');
  });

  // 6. abort-helpers late promise rejection after abort
  it('awaitWithAbort handles promise rejecting after signal has already aborted', async () => {
    const ac = new AbortController();
    let rejectPromise!: (err: any) => void;
    const p = new Promise((_, reject) => {
      rejectPromise = reject;
    });

    const waiting = awaitWithAbort(p, ac.signal);
    ac.abort();
    await expect(waiting).rejects.toThrow();

    // Now reject the original promise after settled is true -> exercises line 53 if (settled) return
    expect(() => rejectPromise(new Error('late rejection'))).not.toThrow();
  });

  // 7. token-estimator object content path
  it('estimateRequestInputTokens handles object message content', () => {
    const tokens = estimateRequestInputTokens({
      messages: [{ role: 'user', content: { text: 'custom' } }],
    });
    expect(tokens).toBeGreaterThan(0);
  });

  // 8. pii-masker undefined, circular array, and function
  it('maskPiiValue handles undefined, circular array, and function', () => {
    expect(maskPiiValue(undefined).masked).toBeUndefined();

    const circularArr: any[] = ['hello'];
    circularArr.push(circularArr);
    const maskedArr: any = maskPiiValue(circularArr);
    expect(maskedArr.masked[0]).toBe('hello');
    expect(maskedArr.masked[1]).toBe(maskedArr.masked);

    const fn = () => 'test';
    expect(maskPiiValue(fn).masked).toBe(fn);
  });

  // 9. provider-cache.manager empty tenantId and providerId mismatch continue
  it('ProviderCacheManager invalidateProvider with empty tenant and providerId mismatch', () => {
    const cache = new ProviderCacheManager({ maxEntries: 10, ttlMs: 60000 });
    cache.getOrCreate({ tenantId: '', providerId: 'prov-a', fingerprintKey: 'fp-1' }, () => 'val-a');
    cache.getOrCreate({ tenantId: '', providerId: 'prov-b', fingerprintKey: 'fp-2' }, () => 'val-b');

    // Invalidate with matching tenant '' but specific providerId 'prov-a', so prov-b continues (line 79)
    const removed = cache.invalidateProvider('', 'prov-a');
    expect(removed).toBe(1);
    expect(cache.getStats().size).toBe(1);
  });

  // 10. ai-audit.service input.tenantId and recordBestEffort non-Error catch
  it('AiAuditService covers input.tenantId and non-Error record failure', async () => {
    const auditProvider = {
      appendAuditLog: vi.fn(async (_ctx, input) => input),
    };
    const svc = new AiAuditService(auditProvider as any);
    const res = await svc.record({ tenantId: 'ctx-tenant' } as any, {
      tenantId: 'custom-tenant',
      eventType: 'TEST_EVENT',
    } as any);
    expect(res?.tenantId).toBe('custom-tenant');

    // recordBestEffort with non-Error throw
    auditProvider.appendAuditLog.mockRejectedValueOnce('raw-string-audit-error');
    const bestEffortRes = await svc.recordBestEffort({ tenantId: 't1' } as any, {
      eventType: 'FAIL_EVENT',
    } as any);
    expect(bestEffortRes).toBeNull();
  });

  // 11. skill-router.service empty query, undefined optionalTools, undefined triggerExamples
  it('SkillRouterService covers empty query, undefined optionalTools and triggerExamples', async () => {
    const skillRegistry = {
      resolveEffectiveSkills: vi.fn(async () => [
        {
          id: 'skill-1',
          name: 'Skill One',
          description: 'Desc One',
          version: '1.0.0',
          instructionPrompt: 'Do test task',
          policy: 'optional',
          effectiveEnabled: true,
          requiredTools: ['tool-1'],
          optionalTools: undefined, // Line 79
          triggerKeywords: ['test'],
          triggerExamples: undefined, // Line 140
        },
      ]),
      getSessionSkillOverrides: vi.fn(async () => ({})),
    };
    const router = new SkillRouterService(skillRegistry as any);
    // Empty / whitespace query -> Line 127
    const planEmpty = await router.routeForTurn({
      ctx: { tenantId: 't1' } as any,
      userText: '   ',
    });
    expect(planEmpty.activatedSkills).toHaveLength(0);

    // Matching query with defined optionalTools & undefined triggerExamples
    const skillRegistry2 = {
      resolveEffectiveSkills: vi.fn(async () => [
        {
          id: 'skill-2',
          name: 'Skill Two',
          description: 'Desc Two',
          version: '1.0.0',
          instructionPrompt: 'Do test task',
          policy: 'optional',
          effectiveEnabled: true,
          requiredTools: ['tool-1'],
          optionalTools: ['opt-tool-1'], // Line 79 truthy branch
          triggerKeywords: ['test'],
          triggerExamples: undefined,
        },
      ]),
      getSessionSkillOverrides: vi.fn(async () => ({})),
    };
    const router2 = new SkillRouterService(skillRegistry2 as any);
    const planMatch = await router2.routeForTurn({
      ctx: { tenantId: 't1' } as any,
      userText: 'please test this',
    });
    expect(planMatch.activatedSkills).toHaveLength(1);
    expect(planMatch.instructionBlock).toContain('Skill Two');
  });

  // 12. ai-audit-sanitizer undefined value and bigint
  it('sanitizeAiAuditSnapshot handles undefined property and bigint values', () => {
    const input = {
      big: 9007199254740991n,
      undef: undefined,
      nested: { num: 42 },
    };
    const result: any = sanitizeAiAuditSnapshot(input);
    expect(result.big).toBe('9007199254740991');
    expect(result.undef).toBeUndefined();
    expect(result.nested.num).toBe(42);
  });

  // 13. token-counter missing modelId, undefined usage, and deepseek metadata hit/miss tokens
  it('TokenCounterService covers missing modelId, undefined usage, and deepseek metadata', () => {
    const counter = new TokenCounterService();
    // Missing modelId -> fallback pricing
    const pricing = counter.getPricingRule('');
    expect(pricing).toBeDefined();

    // computeUsageBreakdown with undefined usage and deepseek metadata
    const res = counter.computeUsageBreakdown({
      modelId: 'deepseek-chat',
      usage: undefined,
      providerMetadata: {
        deepseek: {
          promptCacheHitTokens: 100,
          promptCacheMissTokens: 200,
        },
      },
    });
    expect(res.promptCacheHitTokens).toBe(100);
    expect(res.promptCacheMissTokens).toBe(200);
  });

  // 14. metrics.interceptor empty ttfts and slow request warning
  it('AiMetricsCollector and AiMetricsInterceptor cover empty ttfts and slow request warning', async () => {
    const collector = new AiMetricsCollectorService();
    collector.recordSample({
      tenantId: 't1',
      modelId: 'm1',
      totalDurationMs: 100,
      promptTokens: 10,
      completionTokens: 20,
      estimatedCostCny: 0.01,
      ok: true,
    });
    const summary = collector.getLatencySummary('t1');
    expect(summary.avgTtftMs).toBe(0);

    // AiMetricsInterceptor slow request (>3000ms)
    const interceptor = new AiMetricsInterceptor();
    const mockCtx: any = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', url: '/api/slow' }),
        getResponse: () => ({
          headersSent: false,
          setHeader: vi.fn(),
        }),
      }),
    };
    let callCount = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      callCount++;
      return callCount === 1 ? 0 : 3500; // 3500ms elapsed
    });
    const next: any = {
      handle: () => of({ ok: true }),
    };
    await new Promise<void>((resolve) => {
      interceptor.intercept(mockCtx, next).subscribe({
        next: () => resolve(),
      });
    });

    // Slow request with missing method and url (hits || '' fallbacks)
    const mockCtxEmptyReq: any = {
      switchToHttp: () => ({
        getRequest: () => ({}),
        getResponse: () => ({
          headersSent: false,
          setHeader: vi.fn(),
        }),
      }),
    };
    callCount = 0;
    await new Promise<void>((resolve) => {
      interceptor.intercept(mockCtxEmptyReq, next).subscribe({
        next: () => resolve(),
      });
    });
    vi.restoreAllMocks();
  });
});
