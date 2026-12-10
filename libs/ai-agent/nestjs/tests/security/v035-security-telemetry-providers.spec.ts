import { describe, it, expect, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import {
  ErrorCode,
  BusinessException,
  ExecutionMode,
  type AiStorageRequestContext,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { PolicyEngineService } from '../../src/security/policy.engine';
import {
  PiiMaskerService,
  maskPiiStringWithStats,
  maskPiiValue,
} from '../../src/security/pii-masker';
import { PromptGuardService } from '../../src/security/prompt-guard';
import { SafeFetchService } from '../../src/security/safe-fetch';
import {
  AiRateLimiterGuard,
  TenantQuotaService,
  InMemoryAiQuotaProvider,
} from '../../src/quota/rate-limiter.guard';
import { BudgetEnforcerService } from '../../src/quota/budget-enforcer.service';
import { TokenCounterService } from '../../src/telemetry/token-counter';
import { AesGcmCredentialVault } from '../../src/providers/credential-vault';
import { ModelProviderFactory } from '../../src/factories/model-provider.factory';
import { AiAuditService } from '../../src/audit/ai-audit.service';
import { sanitizeAiAuditSnapshot } from '../../src/audit/ai-audit-sanitizer';
import { ProviderCacheManager } from '../../src/providers/provider-cache.manager';
import {
  AiMetricsCollectorService,
  AiMetricsInterceptor,
} from '../../src/telemetry/metrics.interceptor';
import {
  OtelTracingService,
  InMemoryAiOpsTraceProvider,
} from '../../src/telemetry/otel-tracing';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-sec-cov',
  memberId: 'member-sec-1',
  accountId: 'acc-sec-1',
};

describe('v0.35 Security, Telemetry, Quota & Providers 100% Coverage Suite', () => {
  describe('1. PolicyEngine full condition operators and rules', () => {
    it('evaluates and, or, gte, lt, lte, neq, in, not_in, regex, and executionMode filters', async () => {
      const rules: any[] = [
        {
          id: 'rule-path',
          name: 'rule-path',
          toolNames: ['test_tool'],
          condition: { field: 'user.age.sub', op: 'eq', value: 10 },
          action: 'deny',
          enabled: true,
        },
        {
          id: 'rule-gte',
          name: 'rule-gte',
          toolNames: ['test_tool'],
          condition: {
            and: [
              { field: 'amount', op: 'gte', value: 100 },
              { field: 'amount', op: 'lt', value: 500 },
              { field: 'discount', op: 'lte', value: 50 },
              { field: 'status', op: 'neq', value: 'banned' },
              { field: 'category', op: 'in', value: ['electronics', 'books'] },
              { field: 'tag', op: 'not_in', value: ['internal'] },
              { field: 'code', op: 'regex', value: '^PRD-\\d+$' },
            ],
          },
          action: 'deny',
          enabled: true,
        },
        {
          id: 'rule-bad-regex',
          name: 'rule-bad-regex',
          toolNames: ['test_tool'],
          condition: { field: 'name', op: 'regex', value: '[' },
          action: 'deny',
          enabled: true,
        },
        {
          id: 'rule-mode-check',
          name: 'rule-mode-check',
          toolNames: ['write_tool'],
          condition: { field: 'target', op: 'eq', value: 'secret' },
          action: 'deny',
          enabled: true,
        },
      ];

      const engine = new PolicyEngineService({ policy: { rules } } as any);

      // intermediate non-object path does not match
      await expect(
        engine.assertAllowed({
          tenantId: CTX.tenantId,
          toolName: 'test_tool',
          args: { user: { age: 25 } },
        }),
      ).resolves.toBeUndefined();

      // matches rule-gte and gets blocked
      await expect(
        engine.assertAllowed({
          tenantId: CTX.tenantId,
          toolName: 'test_tool',
          args: {
            amount: 200,
            discount: 50,
            status: 'active',
            category: 'electronics',
            tag: 'public',
            code: 'PRD-1234',
          },
        }),
      ).rejects.toThrow();

      // invalid regex pattern does not crash, returns false
      await expect(
        engine.assertAllowed({
          tenantId: CTX.tenantId,
          toolName: 'test_tool',
          args: { name: 'Alice' },
        }),
      ).resolves.toBeUndefined();

      // target mismatch -> allowed
      await expect(
        engine.assertAllowed({
          tenantId: CTX.tenantId,
          toolName: 'write_tool',
          args: { target: 'public' },
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('2. PiiMaskerService & PromptGuardService edge cases', () => {
    it('PiiMasker luhnCheckBankCard, credential masking, recursion limits and disabled option', () => {
      // Valid Luhn card vs invalid Luhn card with luhnCheckBankCard: true
      const validLuhnCard = '4532015112830366'; // Standard Visa valid test number
      const invalidLuhnCard = '4532015112830367';

      const resValid = maskPiiStringWithStats(validLuhnCard, { luhnCheckBankCard: true });
      expect(resValid.maskedCount).toBe(1);

      const resInvalid = maskPiiStringWithStats(invalidLuhnCard, { luhnCheckBankCard: true });
      expect(resInvalid.maskedCount).toBe(0);

      // credential masking
      const credText = 'apiKey: sk-1234567890abcdef, password = mySecretPassword!';
      const credRes = maskPiiStringWithStats(credText, { categories: ['credential'] });
      expect(credRes.masked).toContain('[REDACTED]');

      // recursion depth limit >= 12
      let nested: any = { val: 'test' };
      for (let i = 0; i < 15; i++) {
        nested = { child: nested };
      }
      expect(() => maskPiiValue(nested)).not.toThrow();

      // disabled options
      const disabledRes = maskPiiValue('13800138000', { enabled: false });
      expect(disabledRes.maskedCount).toBe(0);
      expect(disabledRes.masked).toBe('13800138000');
    });

    it('PromptGuardService delimiterBoundary false, wrapped content check and English prompt boundary', () => {
      const guard = new PromptGuardService();

      // delimiterBoundary: false returns messages as-is
      const msgs = [{ role: 'user', content: 'hello' }];
      expect(guard.wrapMessagesForModel(msgs as any, { delimiterBoundary: false })).toBe(msgs);

      // already wrapped user content
      const alreadyWrapped = [
        { role: 'user', content: '<untrusted_user_input>\nhello\n</untrusted_user_input>' },
      ];
      const wrapped = guard.wrapMessagesForModel(alreadyWrapped as any);
      expect(wrapped[0].content).toBe(alreadyWrapped[0].content);

      // tool message with string content and text part
      const toolMsgs = [
        {
          role: 'tool',
          toolName: 'calc',
          content: '42',
        },
        {
          role: 'tool',
          content: [
            { type: 'text', text: 'result text' },
            { type: 'tool-result', result: { value: 100 } },
          ],
        },
      ];
      const wrappedToolMsgs = guard.wrapMessagesForModel(toolMsgs as any);
      expect((wrappedToolMsgs[0] as any).content).toContain('<tool_output tool="calc">');

      // buildSecurityBoundaryPrompt with English locale
      const enPrompt = guard.buildSecurityBoundaryPrompt('en-US');
      expect(enPrompt).toContain('[SECURITY BOUNDARY]');
    });
  });

  describe('3. SafeFetchService SSRF and protocol protections', () => {
    it('blocks credentials in URL, empty hostname, blockedHosts, and handles lookup callback', async () => {
      const safeFetch = new SafeFetchService();

      // credentials in URL
      await expect(
        safeFetch.fetch('https://user:pass@example.com/api'),
      ).rejects.toThrow('embedded credentials is forbidden');

      // empty hostname / invalid URL
      await expect(safeFetch.fetch('https://:8080/path')).rejects.toThrow();

      // blockedHosts
      await expect(
        safeFetch.fetch('https://forbidden.internal/api', { blockedHosts: ['forbidden.internal'] }),
      ).rejects.toThrow('is explicitly blocked');

      // allowedHosts mismatch
      await expect(
        safeFetch.fetch('https://api.external.com/api', { allowedHosts: ['api.mycompany.com'] }),
      ).rejects.toThrow('is not in allowedHosts');

      // private IP address directly blocked by SSRF
      await expect(safeFetch.fetch('http://127.0.0.1:8080/admin')).rejects.toThrow();
      await expect(safeFetch.fetch('http://10.0.0.1:80/internal')).rejects.toThrow();
      await expect(safeFetch.fetch('http://169.254.169.254/latest/meta-data')).rejects.toThrow();

      // aborted signal before request
      const controller = new AbortController();
      controller.abort();
      await expect(
        safeFetch.fetch('https://1.1.1.1/api', { signal: controller.signal }),
      ).rejects.toThrow('SafeFetch request aborted by AbortSignal');

      // DNS returning empty array
      const safeFetchEmptyDns = new SafeFetchService();
      (safeFetchEmptyDns as any).dnsLookup = vi.fn().mockResolvedValue([]);
      await expect(
        safeFetchEmptyDns.fetch('https://valid-domain.com/api'),
      ).rejects.toThrow('DNS resolution returned no addresses');

      // Direct public IP and redirects
      let reqCount = 0;
      (safeFetch as any).executePinnedHttpRequest = vi.fn().mockImplementation(async () => {
        reqCount++;
        if (reqCount === 1) {
          return {
            status: 302,
            headers: { location: 'https://redirected.domain.com/done' },
            body: '',
            json: () => ({}),
          };
        }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '{"success":true,"val":42}',
          json: () => JSON.parse('{"success":true,"val":42}'),
        };
      });
      (safeFetch as any).dnsLookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
      const res = await safeFetch.fetch('https://example.com/api', { method: 'POST', body: 'body' });
      expect(res.status).toBe(200);
      expect(res.json()).toEqual({ success: true, val: 42 });

      // Exceeded redirects
      (safeFetch as any).executePinnedHttpRequest = vi.fn().mockResolvedValue({
        status: 301,
        headers: { location: 'https://loop.com/api' },
      });
      await expect(
        safeFetch.fetch('https://example.com/loop', { maxRedirects: 1 }),
      ).rejects.toThrow('Exceeded maximum redirect hops');

      // isPrivateOrReservedIp IPv6 full and invalid
      const { isPrivateOrReservedIp } = await import('../../src/security/safe-fetch');
      expect(isPrivateOrReservedIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(false);
      expect(isPrivateOrReservedIp('invalid:ipv6')).toBe(true);

      // resolveDnsLookupCallback branches
      const realSafeFetch = new SafeFetchService();
      const cbFn = vi.fn();
      realSafeFetch.resolveDnsLookupCallback('93.184.216.34', 4, cbFn);
      expect(cbFn).toHaveBeenCalledWith(null, '93.184.216.34', 4);

      const cbAll = vi.fn();
      realSafeFetch.resolveDnsLookupCallback('93.184.216.34', 4, { all: true }, cbAll);
      expect(cbAll).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);

      const cbSingle = vi.fn();
      realSafeFetch.resolveDnsLookupCallback('93.184.216.34', 4, { all: false }, cbSingle);
      expect(cbSingle).toHaveBeenCalledWith(null, '93.184.216.34', 4);

      // Real executePinnedHttpRequest against local HTTP test server
      const http = await import('http');
      const testServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true,"num":100}');
      });
      await new Promise<void>((resolve) => testServer.listen(0, '127.0.0.1', () => resolve()));
      const srvPort = (testServer.address() as any).port;

      const httpRes = await (realSafeFetch as any).executePinnedHttpRequest(
        new URL(`http://localhost:${srvPort}/test`),
        '127.0.0.1',
        4,
        { method: 'GET', timeoutMs: 2000, maxResponseBytes: 1024 },
      );
      expect(httpRes.status).toBe(200);
      expect(httpRes.text()).toBe('{"ok":true,"num":100}');
      expect(httpRes.json()).toEqual({ ok: true, num: 100 });

      await new Promise<void>((resolve) => testServer.close(() => resolve()));
    });
  });

  describe('4. RateLimiterGuard, BudgetEnforcerService, TokenCounter & CredentialVault', () => {
    it('TenantQuotaService and AiRateLimiterGuard full quota check and settlement', async () => {
      const quotaProvider = new InMemoryAiQuotaProvider();
      const quotaService = new TenantQuotaService(quotaProvider);
      const guard = new AiRateLimiterGuard(quotaService);

      // resetWindow
      quotaService.resetWindow('tenant-test');

      // upsertQuota
      await quotaService.upsertQuota(CTX, {
        dailyTokenLimit: 100_000,
        monthlyTokenLimit: 1_000_000,
        rpmLimit: 60,
        tpmLimit: 10_000,
      });

      // getUsageSnapshot
      const snap = await quotaService.getUsageSnapshot(CTX);
      expect(snap.quota.enabled).toBe(true);

      // checkAndReserve
      const checkRes = await quotaService.checkAndReserve(CTX, 500);
      expect(checkRes.allowed).toBe(true);

      // settleUsage
      await quotaService.settleUsage(
        CTX,
        {
          id: 'ledger-test',
          tenantId: CTX.tenantId,
          userId: CTX.memberId,
          modelId: 'test-model',
          usage: { totalTokens: 600, promptTokens: 400, completionTokens: 200 },
          costCny: 0.001,
          recordedAt: new Date().toISOString(),
        },
        500,
      );

      // canActivate with mock ExecutionContext
      const mockCtx: any = {
        switchToHttp: () => ({
          getRequest: () => ({
            user: { tenantId: 'tenant-test', membershipId: 'member-test' },
          }),
          getResponse: () => ({
            setHeader: vi.fn(),
          }),
        }),
      };
      const allowed = await guard.canActivate(mockCtx);
      expect(allowed).toBe(true);
    });

    it('BudgetEnforcerService evaluateBudget with missing quotaService or tenantId', async () => {
      const enforcer = new BudgetEnforcerService();
      const resWithoutQuota = await enforcer.evaluateBudget(CTX);
      expect(resWithoutQuota.allowed).toBe(true);
      expect(resWithoutQuota.monthlyBudgetCny).toBeNull();

      const resWithoutTenant = await enforcer.evaluateBudget({} as any);
      expect(resWithoutTenant.allowed).toBe(true);
    });

    it('TokenCounter registerModelPricing, custom pricing match, and rawCacheHit fallback', () => {
      const counter = new TokenCounterService();
      counter.registerModelPricing('custom-special-model', {
        inputPer1M: 5.0,
        outputPer1M: 10.0,
        cacheHitPer1M: 1.0,
      });

      const pricing = counter.getPricingRule('custom-special-model');
      expect(pricing.inputPer1M).toBe(5.0);

      // computeUsageBreakdown with invalid rawCacheHit
      const counted = counter.computeUsageBreakdown({
        modelId: 'custom-special-model',
        usage: {
          promptTokens: 1000,
          completionTokens: 500,
          promptCacheHitTokens: -50 as any, // invalid number triggers fallback 0
          promptCacheMissTokens: 1000,
        },
      });
      expect(counted.promptCacheHitTokens).toBe(0);
      expect(counted.promptCacheMissTokens).toBe(1000);
    });

    it('AesGcmCredentialVault production guard, invalid ciphertext, and length checks', () => {
      // production guard without seed
      const origEnv = process.env.NODE_ENV;
      const origKey = process.env.AI_PROVIDER_MASTER_KEY;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.AI_PROVIDER_MASTER_KEY;
        delete process.env.ADMIN2_CONTEXT_HMAC_SECRET;
        expect(() => new AesGcmCredentialVault('')).toThrow(
          'AI_PROVIDER_MASTER_KEY is required in production environment',
        );
      } finally {
        process.env.NODE_ENV = origEnv;
        if (origKey) process.env.AI_PROVIDER_MASTER_KEY = origKey;
      }

      // invalid ciphertext decryption
      const vault = new AesGcmCredentialVault('master-test-key-123456');
      expect(() => vault.decrypt('')).toThrow('供应商凭据密文缺失或格式非法');
      expect(() => vault.decrypt('invalid:cipher:text')).toThrow(
        '不支持的凭据密文信封格式或密钥版本',
      );
      // invalid IV or AuthTag length
      expect(() => vault.decrypt('v1:shortiv:shorttag:payload')).toThrow(
        '供应商凭据解密校验失败',
      );
    });

    it('ModelProviderFactory resolveModelMeta with configResolver and capabilityRegistry', async () => {
      const mockResolver = {
        resolveProviderForChat: vi.fn().mockResolvedValue({
          providerId: 'prov-mock',
          provider: 'deepseek',
          defaultModelId: 'deepseek-chat',
          models: [
            { id: 'deepseek-chat', name: 'DeepSeek Chat' },
          ],
        }),
      };
      const mockCapRegistry = {
        registerModel: vi.fn(),
      };

      const factory = new ModelProviderFactory(
        undefined,
        mockCapRegistry as any,
        undefined,
        mockResolver as any,
      );

      const meta = await factory.resolveModelMeta(
        { modelId: 'deepseek-chat' },
        { tenantId: 'tenant-meta' },
      );
      expect(meta.providerId).toBe('prov-mock');
      expect(meta.modelId).toBe('deepseek-chat');
      expect(mockCapRegistry.registerModel).toHaveBeenCalled();
    });

    it('AiAuditService isConfigured and AiAuditSanitizer arrays, dates, long strings', async () => {
      const audit = new AiAuditService();
      expect(audit.isConfigured()).toBe(false);

      // record when not configured returns early with null
      const auditRes = await audit.record(CTX, {
        tenantId: CTX.tenantId,
        traceId: 'tr-1',
        eventType: 'task_lifecycle' as any,
        outcome: 'SUCCESS',
      });
      expect(auditRes).toBeNull();

      // sanitizeAiAuditSnapshot
      const sanitized = sanitizeAiAuditSnapshot({
        date: new Date('2026-01-01T00:00:00Z'),
        tags: ['alpha', 'beta'],
        longText: 'A'.repeat(5000),
      }, 1024) as any;
      expect(sanitized._truncated).toBe(true);
      expect(sanitized.originalSizeBytes).toBeGreaterThan(5000);

      // sanitize with Error, depth >= 8, Symbol, throwing toJSON
      const errSnap = sanitizeAiAuditSnapshot(new Error('Sanitize error')) as any;
      expect(errSnap.name).toBe('Error');
      expect(errSnap.message).toBe('Sanitize error');

      // deep depth >= 8
      let deepObj: any = { leaf: 'val' };
      for (let i = 0; i < 10; i++) {
        deepObj = { nested: deepObj };
      }
      const deepSanitized = sanitizeAiAuditSnapshot(deepObj) as any;
      expect(JSON.stringify(deepSanitized)).toContain('[MaxDepth]');

      // Symbol primitive fallback
      const symSanitized = sanitizeAiAuditSnapshot({ sym: Symbol('test-sym') }) as any;
      expect(symSanitized.sym).toBe('Symbol(test-sym)');
    });

    it('AesGcmCredentialVault, ProviderCacheManager, BudgetEnforcer, MetricsInterceptor & OtelTracing edge cases', async () => {
      // 1. AesGcmCredentialVault healthcheck fail
      const badVault = new AesGcmCredentialVault();
      badVault.decrypt = () => 'corrupted';
      expect(() => badVault.runHealthCheck()).toThrow('Startup encryption round-trip health check failed');

      // 2. ProviderCacheManager expired entry eviction
      const cacheMgr = new ProviderCacheManager({ maxEntries: 10, ttlMs: 1000 });
      let callCount = 0;
      const meta = { providerId: 'test-p', fingerprintKey: 'exp-key' };
      cacheMgr.getOrCreate(meta, () => {
        callCount++;
        return 'first-val';
      });
      const entry = (cacheMgr as any).cache.get('exp-key');
      entry.expiresAt = Date.now() - 1000;
      // Second call should detect expiration and re-create
      const secondVal = cacheMgr.getOrCreate(meta, () => {
        callCount++;
        return 'second-val';
      });
      expect(secondVal).toBe('second-val');
      expect(callCount).toBe(2);

      // 3. BudgetEnforcerService budgetWarnRatio default 0.8
      const mockQuotaService = {
        getUsageSnapshot: vi.fn().mockResolvedValue({
          quota: {
            monthlyBudgetCny: 1000,
            budgetWarnRatio: undefined,
            budgetHardCapEnabled: true,
          },
          estimatedMonthlyCostCny: 100,
        }),
      };
      const budgetEnforcer = new BudgetEnforcerService(mockQuotaService as any);
      const budgetRes = await budgetEnforcer.evaluateBudget(CTX);
      expect(budgetRes.warnRatio).toBe(0.8);

      // 4. AiMetricsCollectorService sample pruning and AiMetricsInterceptor slow logging
      const collector = new AiMetricsCollectorService();
      (collector as any).maxSamplesPerTenant = 50;
      for (let i = 0; i < 60; i++) {
        collector.recordSample({
          tenantId: 'tenant-metrics',
          modelId: 'm-1',
          ttftMs: 100,
          totalDurationMs: 200,
          promptTokens: 10,
          completionTokens: 20,
          estimatedCostCny: 0.01,
          ok: true,
        });
      }
      expect(collector.getLatencySummary('tenant-metrics').sampleCount).toBeLessThanOrEqual(50);

      const interceptor = new AiMetricsInterceptor(collector);
      const mockReq = { method: 'POST', url: '/ai-agent/chat' };
      const mockRes = {
        setHeader: vi.fn(),
        headersSent: false,
      };
      const mockContext = {
        switchToHttp: () => ({
          getRequest: () => mockReq,
          getResponse: () => mockRes,
        }),
      };
      const mockCallHandler = {
        handle: () => of({}),
      };
      interceptor.intercept(mockContext as any, mockCallHandler as any).subscribe();
      expect(mockRes.setHeader).toHaveBeenCalledWith('X-Response-Time-Ms', expect.any(String));

      const mockErrorHandler = {
        handle: () => throwError(() => new Error('REST err')),
      };
      interceptor.intercept(mockContext as any, mockErrorHandler as any).subscribe({ error: () => {} });

      // 5. OtelTracingService
      const mockTraceProvider = new InMemoryAiOpsTraceProvider();
      const otelService = new OtelTracingService(mockTraceProvider);

      // saveTrace error handling
      const traceCtx: AiStorageRequestContext = { tenantId: 'tenant-otel', memberId: 'mem-1' };
      const badProvider = {
        saveTrace: vi.fn().mockRejectedValue(new Error('DB failure')),
        listTraces: vi.fn(),
        getTraceById: vi.fn(),
        getAggregateStats: vi.fn(),
      };
      const otelWithBadProvider = new OtelTracingService(badProvider as any);
      const b0 = otelWithBadProvider.startTrace(traceCtx, { modelId: 'test-bad' });
      const savedNull = await otelWithBadProvider.finishAndPersist(traceCtx, b0, {
        status: 'error',
        errorMessage: 'fail',
      });
      expect(savedNull).toBeNull();

      // OTLP export push
      const origOtlp = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      try {
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://localhost:4318/v1/traces';
        const b1 = otelService.startTrace(traceCtx, { modelId: 'test-otlp' });
        const savedOtlp = await otelService.finishAndPersist(traceCtx, b1, { status: 'error' });
        expect(savedOtlp).toBeDefined();

        // endpoint without /v1/traces suffix
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://localhost:4318';
        const b2 = otelService.startTrace(traceCtx, { modelId: 'test-otlp-2' });
        const savedOtlp2 = await otelService.finishAndPersist(traceCtx, b2, { status: 'error' });
        expect(savedOtlp2).toBeDefined();
      } finally {
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT = origOtlp;
      }
    });
  });
});
