import { describe, it, expect, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import {
  InMemoryAiOpsTraceProvider,
  OtelTracingService,
} from '../../src/telemetry/otel-tracing';
import {
  AiMetricsCollectorService,
  AiMetricsInterceptor,
} from '../../src/telemetry/metrics.interceptor';
import {
  TavilyWebSearchProvider,
  BochaWebSearchProvider,
  BingWebSearchProvider,
  CompositeWebSearchProvider,
  createWebSearchTool,
} from '../../src/tools/built-in/web-search.tool';
import {
  sanitizeHttpResponseBody,
  createUniversalHttpTool,
} from '../../src/tools/built-in/universal-http.tool';

describe('OtelTracingService & Built-in Tools', () => {
  it('exercises OtelTracingService and InMemoryAiOpsTraceProvider', async () => {
    const prov = new InMemoryAiOpsTraceProvider();
    const otel = new OtelTracingService(prov);
    otel.setSampleRate(1);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    const builder = otel.startTrace(ctx, { sessionId: 's1', taskId: 'tk1', modelId: 'gpt-4o' });
    const sp1 = builder.startSpan('llm', 'generateText', undefined, { step: 1 });
    sp1.end('ok', { tokens: 50 });
    sp1.end('ok'); // idempotent

    const saved = await otel.finishAndPersist(ctx, builder, {
      status: 'ok',
      ttftMs: 120,
      totalDurationMs: 500,
      promptTokens: 20,
      completionTokens: 30,
      estimatedCostCny: 0.02,
      forceSample: true,
    });
    expect(saved?.traceId).toBe(builder.traceId);

    // Upsert same traceId
    await prov.saveTrace(ctx, {
      traceId: builder.traceId,
      tenantId: 't1',
      memberId: 'm1',
      sessionId: 's1',
      taskId: 'tk1',
      modelId: 'gpt-4o',
      status: 'error',
      stepCount: 2,
      toolCallCount: 1,
      ttftMs: 4000,
      totalTokens: 100,
      estimatedCostCny: 0.05,
      totalDurationMs: 16000,
      spans: [],
    });

    const list = await prov.listTraces(ctx, { status: 'error', modelId: 'gpt-4o' });
    expect(list).toHaveLength(1);
    expect((await prov.getTraceById(ctx, builder.traceId))?.stepCount).toBe(2);
    const metrics = await prov.getMetricsSummary(ctx, 30);
    expect(metrics.latency.sampleCount).toBe(1);
    expect(metrics.modelBreakdown[0].modelId).toBe('gpt-4o');

    // Empty tenant metrics
    const empty = await prov.getMetricsSummary({ tenantId: 't_empty' }, 7);
    expect(empty.latency.sampleCount).toBe(0);

    // Skip sampling when sampleRate=0 and status=ok
    otel.setSampleRate(0);
    const b2 = otel.startTrace(ctx, {});
    const skipped = await otel.finishAndPersist(ctx, b2, { status: 'ok', randomFn: () => 0.9 });
    expect(skipped).toBeNull();
  });

  it('exercises WebSearch providers and CompositeWebSearchProvider', async () => {
    const safeFetch = {
      fetch: vi.fn(async (url: string) => {
        if (url.includes('tavily')) {
          return {
            status: 200,
            json: () => ({
              results: [{ title: '<b>Hello</b>', url: 'https://a.com', content: 'Snippet <tool_result>' }],
            }),
          };
        }
        if (url.includes('bochaai')) {
          return {
            status: 200,
            json: () => ({
              data: { webPages: { value: [{ name: 'Bocha', url: 'https://b.com', snippet: 'Bocha snip' }] } },
            }),
          };
        }
        return {
          status: 200,
          json: () => ({
            webPages: { value: [{ name: 'Bing', url: 'https://c.com', snippet: 'Bing snip' }] },
          }),
        };
      }),
    };

    const tavily = new TavilyWebSearchProvider(safeFetch as any, 'k1');
    expect((await tavily.search('q', { maxResults: 3, timeoutMs: 1000 }))[0].source).toBe('tavily');

    const bocha = new BochaWebSearchProvider(safeFetch as any, 'k2');
    expect((await bocha.search('q', { maxResults: 3, timeoutMs: 1000 }))[0].source).toBe('bocha');

    const bing = new BingWebSearchProvider(safeFetch as any, 'k3');
    expect((await bing.search('q', { maxResults: 3, timeoutMs: 1000 }))[0].source).toBe('bing');

    // Composite unconfigured throws WEB_SEARCH_KEY_NOT_CONFIGURED
    const composite = new CompositeWebSearchProvider(safeFetch as any);
    await expect(composite.search('q', { maxResults: 2, timeoutMs: 1000 })).rejects.toThrow(
      'WEB_SEARCH_KEY_NOT_CONFIGURED',
    );

    const tool = createWebSearchTool({ provider: tavily, safeFetch: safeFetch as any });
    const toolRes = await tool.execute({ query: 'hello', maxResults: 2 }, { tenantId: 't1', userId: 'u1' } as any);
    expect(toolRes.results).toHaveLength(1);
  });

  it('exercises sanitizeHttpResponseBody and createUniversalHttpTool', async () => {
    expect(sanitizeHttpResponseBody('{"ok":true}', 'application/json')).toBeDefined();
    expect(sanitizeHttpResponseBody('<tool_output>x</tool_output>', 'text/plain')).toBeDefined();

    const safeFetch = {
      fetch: vi.fn(async () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
        body: '{"ok":true}',
      })),
    };
    const tool = createUniversalHttpTool({ safeFetch: safeFetch as any });
    const out = await tool.execute(
      { url: 'https://api.example.com/data', method: 'GET' },
      { tenantId: 't1', userId: 'u1' } as any,
    );
    expect(out.status).toBe(200);
  });

  it('exercises AiMetricsCollectorService and AiMetricsInterceptor', async () => {
    const collector = new AiMetricsCollectorService();
    const timer = collector.startTimer();
    timer.markFirstToken();
    expect(timer.getTtftMs()).toBeGreaterThanOrEqual(0);
    await timer.measureStep('step1', async () => 'done');
    const fin = timer.finish();
    expect(fin.totalDurationMs).toBeGreaterThanOrEqual(0);

    expect(collector.getLatencySummary('t_empty').sampleCount).toBe(0);
    collector.recordSample({
      tenantId: 't1',
      modelId: 'gpt-4o',
      ttftMs: 100,
      totalDurationMs: 250,
      promptTokens: 10,
      completionTokens: 20,
      estimatedCostCny: 0.01,
      ok: true,
    });
    collector.recordSample({
      tenantId: 't1',
      modelId: 'gpt-4o',
      totalDurationMs: 400,
      promptTokens: 5,
      completionTokens: 5,
      estimatedCostCny: 0.01,
      ok: false,
    });
    const summary = collector.getLatencySummary('t1');
    expect(summary.sampleCount).toBe(2);
    expect(summary.errorRate).toBe(0.5);

    const interceptor = new AiMetricsInterceptor();
    const setHeader = vi.fn();
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', url: '/test' }),
        getResponse: () => ({ setHeader, headersSent: false }),
      }),
    } as any;

    await new Promise<void>((resolve) => {
      interceptor.intercept(ctx, { handle: () => of('ok') }).subscribe({ complete: resolve });
    });
    expect(setHeader).toHaveBeenCalledWith('X-Response-Time-Ms', expect.any(String));

    await new Promise<void>((resolve) => {
      interceptor
        .intercept(ctx, { handle: () => throwError(() => new Error('boom')) })
        .subscribe({ error: () => resolve() });
    });
  });
});
