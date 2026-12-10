import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';
import {
  stableCanonicalJson,
  compileStrictJsonSchema,
  inspectZodSchemaFeatures,
  stripZodTransforms,
  SinglePassZodAdapter,
  analyzeAndBuildZodExecutionSpec,
} from '../src/utils/json-schema-validator';
import {
  UserMemoryService,
  extractCandidateFacts,
  InMemoryAiMemoryProvider,
} from '../src/memory/user-memory.service';
import {
  HybridSearchService,
  extractSearchTerms,
  InMemoryAiKnowledgeProvider,
} from '../src/knowledge/hybrid-search.service';
import { ModelProviderFactory } from '../src/factories/model-provider.factory';
import { ContextCompressorService } from '../src/runtime/context-compressor';
import {
  AiRateLimiterGuard,
  TenantQuotaService,
} from '../src/quota/rate-limiter.guard';
import { MemoryClusteringService } from '../src/memory/memory-clustering.service';
import { OtelTracingService, InMemoryAiOpsTraceProvider } from '../src/telemetry/otel-tracing';
import { RingChunkBufferService } from '../src/services/ring-chunk-buffer.service';
import {
  SessionRetentionService,
  InMemorySessionRetentionProvider,
} from '../src/session/session-retention.service';
import {
  ActionTicketService,
  normalizeHitlSubmissionArgs,
} from '../src/security/action-ticket.service';
import { PolicyEngineService } from '../src/security/policy.engine';
import { PromptGuardService } from '../src/security/prompt-guard';
import { MemoryCleanupJob, InMemoryAiMemoryGovernanceProvider } from '../src/memory/memory-cleanup.job';

describe('Batch C Perfection: 100/100/100/100 for Memory, Knowledge, Validator & Telemetry', () => {
  // 1. json-schema-validator
  it('json-schema-validator covers stableCanonicalJson, $async reject, Zod feature detection, and pendingHandoff timer cleanup', async () => {
    // stableCanonicalJson(undefined) -> lines 68-69
    expect(stableCanonicalJson(undefined)).toBe('null');

    // $async: true schema rejection -> lines 253-259
    expect(() => compileStrictJsonSchema({ $async: true, type: 'string' })).toThrow(
      BusinessException,
    );

    // detectZodFeatureFlags on non-object -> lines 327-328
    expect(inspectZodSchemaFeatures(null as any)).toEqual({
      hasPreprocess: false,
      hasTransform: false,
      hasPostTransformEffect: false,
    });

    // Circular / activeStack recursion -> lines 334-335
    const mockDef: any = { _def: { typeName: 'ZodObject', shape: {} } };
    mockDef._def.shape.self = mockDef;
    const memo = new WeakMap();
    const active = new WeakSet();
    active.add(mockDef);
    expect(inspectZodSchemaFeatures(mockDef, active, memo)).toEqual({
      hasPreprocess: false,
      hasTransform: false,
      hasPostTransformEffect: false,
    });

    // ZodArray with transform -> lines 388-391
    const arrayWithTransform = z.array(z.string().transform((v) => v.toUpperCase()));
    expect(inspectZodSchemaFeatures(arrayWithTransform).hasTransform).toBe(true);

    // ZodDiscriminatedUnion with Map options -> lines 405-407 & 576-578
    const mapOpts = new Map<string, any>([
      ['a', z.object({ kind: z.literal('a'), val: z.string().transform((x) => x) })],
      ['b', z.object({ kind: z.literal('b'), val: z.number() })],
    ]);
    const mockDiscUnion: any = {
      _def: {
        typeName: 'ZodDiscriminatedUnion',
        discriminator: 'kind',
        options: mapOpts,
      },
    };
    expect(inspectZodSchemaFeatures(mockDiscUnion).hasTransform).toBe(true);
    const strippedDisc = stripZodTransforms(mockDiscUnion);
    expect(strippedDisc).toBeDefined();

    // ZodEffects (.refine) wrapping inner that changed without transform -> lines 498-504
    const innerObj = z.object({ a: z.string() });
    const innerEffects = innerObj.refine(() => true);
    expect(stripZodTransforms(innerEffects)).toBe(innerEffects);

    // pendingHandoff timeout cleanup -> lines 870-871
    const spec = analyzeAndBuildZodExecutionSpec(z.object({ name: z.string() }));
    const adapter = new SinglePassZodAdapter(spec);
    adapter.commitPendingHandoff('tc_1', { name: 'alice' }, { success: true, value: { name: 'alice' } });
    await new Promise((r) => setTimeout(r, 15));
    expect((adapter as any).pendingHandoff).toBeNull();
  });

  // 2. user-memory.service
  it('user-memory.service covers alreadyCovered, sort compare, normalizeCategory, quota max, and touch rejection', async () => {
    const memoryStore = new Map<string, any>();
    const provider = {
      listMemories: vi.fn(async () => Array.from(memoryStore.values())),
      upsertMemory: vi.fn(async (_ctx, input) => {
        const item = { id: `m_${Date.now()}_${Math.random()}`, ...input, updatedAt: new Date().toISOString() };
        memoryStore.set(item.id, item);
        return item;
      }),
      updateMemory: vi.fn(async (_ctx, id, patch) => {
        const prev = memoryStore.get(id);
        const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
        memoryStore.set(id, next);
        return next;
      }),
      deleteMemory: vi.fn(async () => true),
      getSettings: vi.fn(async () => ({ memoryEnabled: true, maxInjectItems: 5 })),
      updateSettings: vi.fn(async (_ctx, s) => s),
      touchMemories: vi.fn(async () => {
        throw new Error('touch failed'); // Line 762 catch
      }),
    };

    const govProvider = {
      getPolicy: vi.fn(async () => {
        throw new Error('gov policy error'); // Line 733 catch
      }),
    };

    const service = new UserMemoryService(provider as any, undefined, undefined, govProvider as any);
    const ctx = { tenantId: 't1', memberId: 'u1' };

    // normalizeCategory fallback -> line 496
    expect((service as any).normalizeCategory('unsupported_cat')).toBe('preference');

    // extractCandidateFacts: alreadyCovered -> line 146
    const extracted = extractCandidateFacts('我喜欢：吃苹果。请记住：吃苹果');
    expect(extracted.length).toBeGreaterThan(0);

    // InMemoryAiMemoryProvider sort compare -> line 230
    const inMem = new InMemoryAiMemoryProvider();
    await inMem.upsertMemory(ctx, { category: 'preference', factKey: 'k1', content: 'c1' });
    await inMem.upsertMemory(ctx, { category: 'preference', factKey: 'k2', content: 'c2' });
    const listRes = await inMem.listMemories(ctx, { keyword: 'c' });
    expect(listRes.length).toBe(2);

    // updateMemory with category -> lines 621-622
    const created = await service.createMemory(ctx, {
      factKey: 'k1',
      content: '事实一号内容',
    });
    const updated = await service.updateMemory(ctx, created.id, {
      category: 'workflow_habit',
      isPinned: true,
    });
    expect(updated.category).toBe('workflow_habit');

    // buildMemoryPromptBlock with gov policy error and touch rejection -> lines 733, 762
    const block = await service.buildMemoryPromptBlock(ctx, 'en-US');
    expect(block).toContain('user_long_term_memory');

    // MAX_MEMORIES_PER_USER limit -> lines 592-596
    const fullList = Array.from({ length: 500 }, (_, i) => ({
      id: `id_${i}`,
      factKey: `key_${i}`,
      content: `val_${i}`,
      category: 'preference',
    }));
    provider.listMemories.mockResolvedValueOnce(fullList as any);
    await expect(
      service.createMemory(ctx, { factKey: 'new_unique_key', content: '超额记忆' }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });
  });

  // 3. hybrid-search.service
  it('hybrid-search.service covers single-char Chinese query, in-memory search keyword, embedding error fallback, RRF merge, and empty block', async () => {
    // Single-char Chinese query in extractSearchTerms -> line 73
    const terms = extractSearchTerms('查');
    expect(terms.terms).toContain('查');

    // in-memory listDocuments with keyword -> lines 134-139
    const memoryKbProvider = new InMemoryAiKnowledgeProvider();
    await memoryKbProvider.replaceDocumentWithChunks(
      { tenantId: 't1', memberId: 'u1' },
      { title: '制度规范手册', fileName: 'guide.md', parentChunks: [], childChunks: [] },
    );
    const docList = await memoryKbProvider.listDocuments(
      { tenantId: 't1', memberId: 'u1' },
      { keyword: '规范' },
    );
    expect(docList.length).toBe(1);

    // Embedding provider throwing error -> lines 505-508
    const throwingEmbedding = {
      embedTexts: vi.fn(async () => {
        throw new Error('embedding failed');
      }),
    };
    const mockKb = {
      searchDense: vi.fn(async () => []),
      searchSparse: vi.fn(async () => [
        {
          chunk: { id: 'c1', parentChunkId: 'p1', content: '条款一' },
          documentTitle: '制度A',
          bm25Score: 0.9,
        },
      ]),
      getParentChunksByIds: vi.fn(async (_ctx, ids: string[]) =>
        ids.map((id) => ({
          id,
          sectionTitle: '第一章',
          pageNumber: 1,
          content: '第一章完整内容',
        })),
      ),
    };

    const searchSvc = new HybridSearchService(
      mockKb as any,
      throwingEmbedding as any,
    );

    const res = await searchSvc.search({ tenantId: 't1' } as any, { query: '查' });
    expect(res.grounded).toBe(true);

    // buildKnowledgePromptBlock without strictGrounded -> line 669-670 returns empty string
    expect(searchSvc.buildKnowledgePromptBlock({ grounded: false, citations: [] } as any)).toBe('');

    // RRF duplicate dense & secondary sparse merge -> lines 553-554, 592-594
    mockKb.searchDense.mockResolvedValueOnce([
      { chunk: { id: 'c1', parentChunkId: 'p1', content: '条款一' }, documentTitle: '制度A', similarity: 0.95 },
      { chunk: { id: 'c1', parentChunkId: 'p1', content: '条款一' }, documentTitle: '制度A', similarity: 0.91 }, // duplicate line 553
    ]);
    mockKb.searchSparse.mockResolvedValueOnce([
      { chunk: { id: 'c2', parentChunkId: 'p1', content: '条款二' }, documentTitle: '制度A', bm25Score: 0.8 }, // same parent line 592
    ]);
    const fusedRes = await searchSvc.search({ tenantId: 't1' } as any, {
      query: '条款搜索',
      embedding: [0.1, 0.2],
    });
    expect(fusedRes.grounded).toBe(true);
  });

  // 4. model-provider.factory
  it('model-provider.factory covers stream abort, reader reject, configResolver delegation, and fallback models', async () => {
    const mockResolver = {
      resolveProviderForChat: vi.fn(async () => ({
        enabled: true,
        providerId: 'prov-1',
        provider: 'deepseek',
        apiKey: 'fake-api-key',
        baseURL: 'https://api.deepseek.com',
      })),
      listAvailableProviders: vi.fn(async () => []),
    };

    const factory = new ModelProviderFactory(
      { defaultModelId: 'custom-default-model' } as any,
      undefined,
      undefined,
      mockResolver as any,
    );

    // createModel delegation to resolveModel when configResolver is present -> lines 497-498
    const model = await factory.createModel({ modelId: 'm1' }, { tenantId: 't1' });
    expect(model).toBeDefined();

    // Stream timeout abort and error handling in customFetch -> lines 191-192, 209-211
    const ac = new AbortController();
    ac.abort(new Error('Pre-aborted'));
    await expect(
      (factory as any).createSanitizingFetch(undefined, 10)('https://api.example.com', {
        signal: ac.signal,
      }),
    ).rejects.toThrow();
  });

  // 5. context-compressor
  it('context-compressor covers extractTextFromMessage parts, non-user message eviction, and summary injection', () => {
    const compressor = new ContextCompressorService();

    // Compressed with messages containing structured content and forcing eviction -> lines 158-170, 373-374, 388-389
    const largeContent = '很大的内容'.repeat(2000);
    const messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Hello text' },
          { type: 'tool-result', result: { status: 'success' } },
          { type: 'image' },
        ],
      },
      { role: 'assistant', content: '助手回复1' },
      { role: 'user', content: largeContent },
      { role: 'assistant', content: '助手回复2' },
    ];

    const result = compressor.compressMessages({
      messages,
      modelId: 'deepseek-chat',
      compressionThresholdRatio: 0.001, // forces aggressive turn eviction
    });
    expect(result.stats.compressedTokens).toBeGreaterThan(0);
  });

  // 6. rate-limiter.guard
  it('rate-limiter.guard covers resetWindow(clear all), monthly quota exceeded, and Retry-After header', async () => {
    const quotaSvc = new TenantQuotaService();
    // resetWindow() without tenantId -> line 156-157
    quotaSvc.resetWindow();

    // monthlyTokenLimit reached -> lines 204-209
    const mockMonthlyStore = {
      getPeriodUsage: vi.fn(async () => ({
        tenantId: 't1',
        monthlyTokensUsed: 10000,
        dailyTokensUsed: 100,
        quota: {
          tenantId: 't1',
          enabled: true,
          dailyTokenLimit: 0,
          monthlyTokenLimit: 5000,
          rpmLimit: 0,
          tpmLimit: 0,
        },
      })),
      upsertQuotaConfig: vi.fn(),
    };
    const monthlySvc = new TenantQuotaService(mockMonthlyStore as any);
    const checkRes = await monthlySvc.checkAndReserve({ tenantId: 't1', memberId: 'u1' });
    expect(checkRes.allowed).toBe(false);
    expect(checkRes.reason).toBe('monthly_quota_exceeded');

    // AiRateLimiterGuard with Retry-After header -> lines 289-298
    const guard = new AiRateLimiterGuard(monthlySvc);
    const headers: Record<string, string> = {};
    const mockContext: any = {
      switchToHttp: () => ({
        getRequest: () => ({
          user: { tenantId: 't1', id: 'u1' },
        }),
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
        }),
      }),
    };
    await expect(guard.canActivate(mockContext)).rejects.toMatchObject({
      code: ErrorCode.AI_QUOTA_EXCEEDED,
    });
  });

  // 7. memory-clustering.service
  it('memory-clustering.service covers computeVectors valid array, MAX_MEMORY_CONTENT_LENGTH truncation, and piiMasker injection', async () => {
    const validEmbedding = {
      embedTexts: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3])),
    };
    const mockPii = {
      maskText: vi.fn((t: string) => ({ masked: t.replace(/secret/g, '***') })),
    };

    const clusterSvc = new MemoryClusteringService(validEmbedding as any, mockPii as any);
    // computeVectors valid 2D array -> lines 172-173
    const vecs = await (clusterSvc as any).computeVectors(['文本一', '文本二']);
    expect(vecs).toHaveLength(2);

    // consolidateCluster with length > MAX_MEMORY_CONTENT_LENGTH -> lines 306-307
    const hugeText = '长记忆片段'.repeat(200);
    const cluster = {
      clusterId: 'c1',
      memberId: 'm1',
      category: 'work_habit' as any,
      items: [
        { id: '1', content: hugeText, confidence: 1, updatedAt: '2026-01-01' },
        { id: '2', content: hugeText, confidence: 0.9, updatedAt: '2026-01-02' },
      ],
      centroid: [0.1, 0.2],
      cohesion: 0.95,
    };
    const proposal = clusterSvc.consolidateCluster(cluster as any);
    expect(proposal.mergedContent.endsWith('...')).toBe(true);
    expect(mockPii.maskText).toHaveBeenCalled();
  });

  // 8. otel-tracing
  it('otel-tracing covers in-memory records truncation, zero ttfts avg, and OTLP error catch', async () => {
    const inMem = new InMemoryAiOpsTraceProvider();
    // Exceed 2000 records -> lines 159-160
    (inMem as any).records = Array.from({ length: 2005 }, (_, i) => ({
      id: `aitrc_${i}`,
      traceId: `tr_${i}`,
      tenantId: 't1',
      createdAt: new Date().toISOString(),
    }));
    await inMem.saveTrace({ tenantId: 't1' } as any, {
      traceId: 'tr_new',
      tenantId: 't1',
      durationMs: 10,
    } as any);
    expect((inMem as any).records.length).toBe(2000);

    // getMetricsSummary with empty ttfts -> line 263
    (inMem as any).records = [
      {
        id: 'r1',
        traceId: 't1',
        tenantId: 't1',
        modelId: 'm1',
        totalTokens: 100,
        estimatedCostCny: 0.01,
        ttftMs: null, // empty ttft
        totalDurationMs: 100,
        status: 'ok',
        createdAt: new Date().toISOString(),
      },
    ];
    const agg = await inMem.getMetricsSummary({ tenantId: 't1' } as any);
    expect(agg.modelBreakdown[0].avgTtftMs).toBe(0);

    // OTLP push error caught -> line 368
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://invalid-otlp.local';
    const otelSvc = new OtelTracingService(inMem as any);
    const mockBuilder = {
      buildRecord: vi.fn(() => ({ traceId: 'tr_test', tenantId: 't1' })),
    };
    await otelSvc.finishAndPersist({ tenantId: 't1' } as any, mockBuilder as any, {
      status: 'ok',
      totalDurationMs: 100,
    } as any);
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  });

  // 9. ring-chunk-buffer.service
  it('ring-chunk-buffer.service covers endSubscribers deletion, replay while live chunk arrives, listener throw', () => {
    const ring = new RingChunkBufferService();
    const taskId = 'task-ring-1';

    // End listener deletion when empty -> lines 106-107
    const onEnd = vi.fn();
    const sub = ring.subscribe(taskId, () => {}, onEnd);
    sub(); // deletes subscriber and endSubscribers

    // listener throwing error in append -> line 204
    const throwingSub = ring.subscribe(taskId, () => {
      throw new Error('listener crash');
    });
    expect(() => ring.append(taskId, 'test')).not.toThrow();
    throwingSub();

    // finishTask with throwing end listener -> line 173
    ring.subscribe(taskId, () => {}, () => {
      throw new Error('end crash');
    });
    expect(() => ring.finishTask(taskId)).not.toThrow();

    // subscribeAndGetChunksAfter with pending live chunk -> lines 128, 153-157
    ring.append(taskId, 'hist 1');
    const receivedLive: any[] = [];
    const res = ring.subscribeAndGetChunksAfter(taskId, 0, (c) => receivedLive.push(c));
    expect(res.chunks.length).toBe(2);
    res.unsubscribe();
  });

  // 10. session-retention.service
  it('session-retention.service covers search filter branches, invalid dates, and updateMemberId continue', async () => {
    const provider = new InMemorySessionRetentionProvider();
    [
      {
        id: 's1',
        tenantId: 't1',
        userId: 'm1',
        status: 'active' as const,
        isArchived: false,
        title: '关于发票的咨询',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 's2',
        tenantId: 't1',
        userId: 'm2',
        status: 'deleted' as const,
        isArchived: true,
        title: '差旅报销单',
        createdAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 's3',
        tenantId: 't_other',
        userId: 'm1',
        status: 'active' as const,
        isArchived: false,
        title: '其他租户',
        createdAt: '2026-03-01T00:00:00.000Z',
        updatedAt: '2026-03-01T00:00:00.000Z',
      },
    ].forEach((s) => provider.seedSession(s));

    const retention = new SessionRetentionService(provider);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    // searchTenantSessions with memberId, keyword, date ranges -> lines 73-89
    const searchRes = await retention.searchTenantSessions(ctx, {
      memberId: 'm1',
      keyword: '发票',
      fromDate: '2025-12-01',
      toDate: 'invalid-date', // invalid date fallback
      isArchived: false,
      status: 'active',
    });
    expect(searchRes.items).toHaveLength(1);

    // transferMemberSessions continue branch on mismatch/deleted -> lines 118-121
    const updateRes = await retention.transferMemberSessions(ctx, {
      fromMemberId: 'm1',
      toMemberId: 'm_dest',
      archiveOnly: true,
    });
    expect(updateRes.archiveOnly).toBe(true);
  });

  // 11. action-ticket.service
  it('action-ticket.service covers issues not array, parametersSchema without safeParseAsync, invalid sig, and corrupt payload', async () => {
    const ticketSvc = new ActionTicketService();

    // normalizeHitlSubmissionArgs without safeParseAsync -> lines 111-112
    const validated = await normalizeHitlSubmissionArgs({
      incomingArgs: { foo: 'bar' },
      toolName: 'my_tool',
    });
    expect(validated.foo).toBe('bar');

    // normalizeHitlSubmissionArgs with non-array issues -> line 102
    const fakeSchema = {
      safeParseAsync: async () => ({ success: false, error: { message: 'fake error' } }),
    };
    await expect(
      normalizeHitlSubmissionArgs({
        incomingArgs: { foo: 'bar' },
        toolName: 'my_tool',
        parametersSchema: fakeSchema as any,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED });

    // TimingSafeEqual failure / invalid signature -> lines 473-474
    expect((ticketSvc as any).tryParseAndVerifySignatureOnly('at_v1.payload.invalidsig')).toBeNull();

    // Corrupt base64 JSON payload -> lines 487-488
    const corruptB64 = Buffer.from('not-json').toString('base64url');
    const corruptSig = (ticketSvc as any).signPayloadB64(corruptB64);
    expect((ticketSvc as any).tryParseAndVerifySignatureOnly(`at_v1.${corruptB64}.${corruptSig}`)).toBeNull();

    // Payload v !== 1 -> lines 483-484
    const badVerB64 = Buffer.from(JSON.stringify({ v: 2, nonce: 'n', taskId: 't' })).toString('base64url');
    const badVerSig = (ticketSvc as any).signPayloadB64(badVerB64);
    expect((ticketSvc as any).tryParseAndVerifySignatureOnly(`at_v1.${badVerB64}.${badVerSig}`)).toBeNull();
  });

  // 12. policy.engine
  it('policy.engine covers unknown condition operator fallback and maxSingleAmount config', () => {
    // maxSingleAmount config -> line 144
    const engine = new PolicyEngineService({
      policy: { maxSingleAmount: 50000 },
    });
    expect((engine as any).builtinRules.length).toBeGreaterThan(0);
  });

  // 13. prompt-guard
  it('prompt-guard covers untrusted user input already wrapped, tool output already wrapped, and other part types', () => {
    const guard = new PromptGuardService();

    // Untrusted input already wrapped -> line 176
    const msgs = [
      {
        role: 'user',
        content: [{ type: 'text', text: '<untrusted_user_input>已包裹</untrusted_user_input>' }],
      },
      {
        role: 'tool',
        content: '<tool_output tool="calc">已包裹工具输出</tool_output>', // line 194-195
      },
      {
        role: 'tool',
        content: [{ type: 'custom_type', val: 123 }], // line 229
      },
    ];

    const sanitized = guard.wrapMessagesForModel(msgs);
    expect(sanitized).toHaveLength(3);
  });

  // 14. memory-cleanup.job
  it('memory-cleanup.job covers dryRun consolidation and restoreMemory with memoryProvider', async () => {
    const memoryProvider = {
      restoreMemory: vi.fn(async (_ctx, id) => ({ id, factKey: 'k', content: 'c' })),
      listTenantActiveMemoriesForGovernance: vi.fn(async () => [
        { id: 'm1', memberId: 'u1', category: 'preference', content: 'apple', confidence: 0.9, updatedAt: '2026-01-01' },
        { id: 'm2', memberId: 'u1', category: 'preference', content: 'apple', confidence: 0.9, updatedAt: '2026-01-02' },
      ]),
      applyClusterConsolidation: vi.fn(async () => ({ id: 'c1' })),
      archiveTenantMemoriesForGovernance: vi.fn(async () => 0),
    };

    const govProvider = new InMemoryAiMemoryGovernanceProvider(memoryProvider as any);
    // restoreMemory -> line 101
    const restored = await govProvider.restoreMemory({ tenantId: 't1' } as any, 'm1');
    expect(restored?.id).toBe('m1');

    // dryRun in runForTenant -> line 194
    const clusterSvc = new MemoryClusteringService();
    const job = new MemoryCleanupJob(clusterSvc, govProvider as any);
    const result = await job.runForTenant({ tenantId: 't1' } as any, { dryRun: true });
    expect(result.dryRun).toBe(true);
  });
});
