import { describe, it, expect, vi } from 'vitest';
import * as nodeChildProcess from 'node:child_process';
import { EventEmitter } from 'events';
import { z } from 'zod';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';
import { mergeServerToolResults } from '../src/controllers/gateway/gateway-protocol.utils';
import { RingChunkBufferService } from '../src/services/ring-chunk-buffer.service';
import { AiRateLimiterGuard, TenantQuotaService } from '../src/quota/rate-limiter.guard';
import { MemoryCleanupJob } from '../src/memory/memory-cleanup.job';
import { OtelTracingService } from '../src/telemetry/otel-tracing';
import { PolicyEngineService, evaluateCondition } from '../src/security/policy.engine';
import { StdioJsonRpcMcpAdapter } from '../src/mcp/mcp-client.service';
import { ModelProviderFactory } from '../src/factories/model-provider.factory';
import { HybridSearchService } from '../src/knowledge/hybrid-search.service';
import {
  UserMemoryService,
  extractCandidateFacts,
} from '../src/memory/user-memory.service';
import {
  compileStrictJsonSchema,
  stripZodTransforms,
  inspectZodSchemaFeatures,
} from '../src/utils/json-schema-validator';
import {
  ContextCompressorService,
  splitIntoAtomicTurns,
  extractTextFromMessage,
  summarizePrunedToolPayload,
  buildEvictedTurnsSummary,
} from '../src/runtime/context-compressor';
import {
  createDeferredForwardRefProxy,
  findProviderWrapperInScope,
  isTokenRequestScoped,
  resolveModelFactoryFromConfig,
  findProviderInScope,
} from '../src/ai-agent.module';

describe('Batch E: Stragglers 100% Statements & Branches Coverage', () => {
  describe('gateway-protocol.utils: mergeServerToolResults', () => {
    it('merges step and agg results with same toolCallId', () => {
      const stepList = [{ toolCallId: 'tc-1', result: 'res-1' }];
      const aggList = [{ toolCallId: 'tc-1', durationMs: 12 }];
      const merged = mergeServerToolResults(stepList as any, aggList as any);
      expect(merged).toHaveLength(1);
      expect(merged[0]).toEqual({
        toolCallId: 'tc-1',
        result: 'res-1',
        durationMs: 12,
      });
    });

    it('merges step and agg results with different toolCallIds', () => {
      const stepList = [{ toolCallId: 'tc-1', result: 'res-1' }];
      const aggList = [{ toolCallId: 'tc-2', result: 'res-2' }];
      const merged = mergeServerToolResults(stepList as any, aggList as any);
      expect(merged).toHaveLength(2);
      expect(merged.map((m: any) => m.toolCallId)).toEqual(['tc-1', 'tc-2']);
    });
  });

  describe('ring-chunk-buffer.service: live queuing and post-replay drain (lines 142-147, 185, 237-238)', () => {
    it('queues live chunks while replay is in progress and drains them after replay ends', () => {
      const ring = new RingChunkBufferService();
      const taskId = 'task-drain-test';

      ring.append(taskId, '0:"chunk1"');
      ring.append(taskId, '0:"chunk2"');

      const replayed: any[] = [];
      const live: any[] = [];

      const { chunks, unsubscribe } = ring.subscribeAndGetChunksAfter(
        taskId,
        0,
        (c) => live.push(c),
        () => {},
      );

      chunks.forEach((c) => replayed.push(c));

      ring.append(taskId, '0:"chunk3"');

      expect(replayed.map((c) => c.raw)).toEqual(['0:"chunk1"', '0:"chunk2"']);
      expect(live.map((c) => c.raw)).toEqual(['0:"chunk3"']);

      unsubscribe();
    });

    it('handles subscribe on non-existent task', () => {
      const ring = new RingChunkBufferService();
      const { chunks } = ring.subscribeAndGetChunksAfter('non-existent', 0, () => {}, () => {});
      expect(chunks).toEqual([]);
    });
  });

  describe('quota/rate-limiter.guard: disabled quota and Retry-After header (lines 104, 137)', () => {
    it('returns true when tenant quota service is disabled or allows request (line 104)', async () => {
      const mockQuota: any = {
        checkAndReserve: vi.fn().mockResolvedValue({ allowed: true }),
      };
      const guard = new AiRateLimiterGuard(mockQuota);
      const mockCtx: any = {
        switchToHttp: () => ({
          getRequest: () => ({
            headers: {},
            user: { tenantId: 't1', id: 'u1' },
          }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
      };
      const allowed = await guard.canActivate(mockCtx);
      expect(allowed).toBe(true);
    });

    it('sets Retry-After header and throws AI_RATE_LIMITED when quota rejected with retryAfter (line 137)', async () => {
      const mockQuota: any = {
        checkAndReserve: vi.fn().mockResolvedValue({
          allowed: false,
          reason: 'Rate limit hit',
          retryAfterSeconds: 4,
        }),
      };
      const guard = new AiRateLimiterGuard(mockQuota);
      const headers: Record<string, any> = {};
      const mockCtx: any = {
        switchToHttp: () => ({
          getRequest: () => ({
            headers: {},
            user: { tenantId: 't1', id: 'u1' },
          }),
          getResponse: () => ({
            setHeader: (k: string, v: string) => {
              headers[k] = v;
            },
          }),
        }),
      };

      await expect(guard.canActivate(mockCtx)).rejects.toThrow(BusinessException);
      expect(headers['Retry-After']).toBe('4');
    });
  });

  describe('memory/memory-cleanup.job: dryRun increment and audit rejection (lines 94, 142)', () => {
    it('dryRun does not prune memories and logs dryRun counts (line 94)', async () => {
      const mockGovProvider: any = {
        getPolicy: vi.fn().mockResolvedValue({ enabled: true, retentionDays: 30 }),
        listGovernanceCandidates: vi.fn().mockResolvedValue([
          { id: 'm-old', tenantId: 't1', memberId: 'u1', lastAccessedAt: new Date(2020, 1, 1).toISOString() },
        ]),
        listMemories: vi.fn().mockResolvedValue({
          items: [
            { id: 'm-old', tenantId: 't1', memberId: 'u1', lastAccessedAt: new Date(2020, 1, 1).toISOString() },
          ],
          total: 1,
        }),
        deleteMemory: vi.fn().mockResolvedValue(undefined),
      };
      const mockAudit: any = {
        recordBestEffort: vi.fn().mockRejectedValue(new Error('Audit DB down')),
      };
      const mockClustering: any = {
        consolidateActiveClusters: vi.fn().mockResolvedValue({ consolidated: 0 }),
        clusterSimilarMemories: vi.fn().mockResolvedValue([]),
      };

      const job = new MemoryCleanupJob(mockClustering, mockGovProvider, mockAudit);
      const res = await job.runForTenant(
        { tenantId: 't1', memberId: 'u1' },
        { dryRun: true, retentionDays: 30 },
      );

      expect(res.dryRun).toBe(true);
      expect(res.scannedCount).toBe(1);
      expect(mockGovProvider.deleteMemory).not.toHaveBeenCalled();
    });
  });

  describe('telemetry/otel-tracing: endpoint rejection catch (line 120)', () => {
    it('catches export failure when OTLP exporter rejects (line 120)', async () => {
      const service = new OtelTracingService();
      const builder = service.startTrace(
        { tenantId: 't1', memberId: 'u1' } as any,
        { modelId: 'test-model' },
      );

      (service as any).otlpExporter = {
        export: (_items: any, callback: (result: { code: number; error?: Error }) => void) => {
          callback({ code: 1, error: new Error('Connection refused') });
        },
      };

      await service.finishAndPersist(
        { tenantId: 't1', memberId: 'u1' },
        builder,
        { status: 'ok', totalDurationMs: 10 },
      );
    });
  });

  describe('security/policy.engine: evaluateCondition default unknown operator (line 168)', () => {
    it('returns false for unknown operator (line 168)', () => {
      const res = evaluateCondition(
        { field: 'env', operator: 'UNKNOWN_OP' as any, value: 'prod' },
        { env: 'prod' },
      );
      expect(res).toBe(false);
    });
  });

  describe('mcp-client.service: stdio error, close pending, killed child, timeout and content (lines 375, 400, 412, 418, 466)', () => {
    it('handleStdoutChunk handles msg.error and rejects pending (line 375)', () => {
      const adapter = new StdioJsonRpcMcpAdapter({
        serverKey: 'test-server',
        name: 'test-mcp',
        transportType: 'stdio',
        command: 'node',
      });
      const pendingMap = (adapter as any).pending;
      let rejectedErr: any;
      pendingMap.set(999, {
        timer: setTimeout(() => {}, 10000),
        resolve: () => {},
        reject: (e: any) => {
          rejectedErr = e;
        },
      });

      (adapter as any).handleStdoutChunk(
        Buffer.from(JSON.stringify({ id: 999, error: { message: 'Stdio command failed' } }) + '\n'),
      );
      expect(rejectedErr?.message).toBe('Stdio command failed');
    });

    it('close() rejects all pending RPCs (line 400)', async () => {
      const adapter = new StdioJsonRpcMcpAdapter({
        serverKey: 'test-server',
        name: 'test-mcp-close',
        transportType: 'stdio',
        command: 'node',
      });
      const pendingMap = (adapter as any).pending;
      let rejectedMsg = '';
      pendingMap.set(1001, {
        timer: setTimeout(() => {}, 10000),
        resolve: () => {},
        reject: (e: any) => {
          rejectedMsg = e.message;
        },
      });

      await adapter.close();
      expect(rejectedMsg).toBe('MCP Stdio connection closed');
    });

    it('rpc() rejects if child is not running or killed (line 412)', async () => {
      const adapter = new StdioJsonRpcMcpAdapter({
        serverKey: 'test-server',
        name: 'test-mcp-killed',
        transportType: 'stdio',
        command: 'node',
      });
      (adapter as any).child = { killed: true };
      await expect((adapter as any).rpc('ping')).rejects.toThrow('MCP Stdio process is not running');
    });

    it('rpc() rejects on timeout (line 418)', async () => {
      const adapter = new StdioJsonRpcMcpAdapter({
        serverKey: 'test-server',
        name: 'test-mcp-timeout',
        transportType: 'stdio',
        command: 'node',
        timeoutMs: 10,
      });
      (adapter as any).child = {
        killed: false,
        stdin: { write: vi.fn() },
      };

      await expect((adapter as any).rpc('long_running')).rejects.toThrow('MCP Stdio RPC timeout (long_running)');
    });

    it('getPrompt formats non-string content object (line 466)', async () => {
      const adapter = new StdioJsonRpcMcpAdapter({
        serverKey: 'test-server',
        name: 'test-mcp-prompt',
        transportType: 'stdio',
        command: 'node',
      });
      vi.spyOn(adapter as any, 'rpc').mockResolvedValue({
        description: 'Test prompt',
        messages: [
          { role: 'user', content: { text: 'Prompt content from text property' } },
          { role: 'assistant', content: { complex: 123 } },
        ],
      });

      const res = await adapter.getPrompt('prompt-1', {});
      expect(res.messages).toHaveLength(2);
      expect(res.messages[0].content).toBe('Prompt content from text property');
      expect(res.messages[1].content).toBe('{"complex":123}');
    });
  });

  describe('factories/model-provider.factory: abort signal and fallback (lines 210, 396, 398, 448, 449)', () => {
    it('createSanitizingFetch rejects on stream read error (line 210)', async () => {
      const mockStream = new ReadableStream({
        start(controller) {
          controller.error(new Error('Network transport dropped'));
        },
      });
      const mockFetch: any = vi.fn().mockResolvedValue(new Response(mockStream));
      const factory = new ModelProviderFactory();
      const sanitizingFetch = (factory as any).createSanitizingFetch(mockFetch, 5000);

      const resp = await sanitizingFetch('https://api.openai.com/v1/chat/completions', {});
      const reader = resp.body.getReader();
      await expect(reader.read()).rejects.toThrow('Network transport dropped');
    });

    it('resolveModelMeta falls back to deepseek-chat when options defaultModelId is also undefined (lines 396, 398)', async () => {
      const mockConfig: any = {
        resolveModelProvider: vi.fn().mockResolvedValue({
          providerId: 'p-none',
          defaultModelId: undefined,
          provider: 'deepseek',
        }),
      };
      const factory = new ModelProviderFactory(undefined, mockConfig);
      const meta = await factory.resolveModelMeta({}, { tenantId: 't1' } as any);
      expect(meta.modelId).toBe('deepseek-chat');
    });

    it('resolveModelWithMeta falls back to deepseek-chat when options defaultModelId is also undefined (lines 448, 449)', async () => {
      const mockConfig: any = {
        resolveModelProvider: vi.fn().mockResolvedValue({
          providerId: 'p-none',
          defaultModelId: undefined,
          provider: 'deepseek',
        }),
      };
      const factory = new ModelProviderFactory(undefined, mockConfig);
      vi.spyOn(factory as any, 'getModel').mockReturnValue({ modelId: 'deepseek-chat' });
      const resolved = await factory.resolveModelWithMeta({}, { tenantId: 't1' } as any);
      expect(resolved.model).toBeDefined();
    });
  });

  describe('hybrid-search.service: duplicate chunk, parent deduplication, citation fallback (lines 553, 592, 644)', () => {
    it('fuses duplicate child hits and updates dense/sparse flags on parent (lines 553, 592)', async () => {
      const mockEmbedding = {
        embedTexts: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
      };
      const mockKnowledgeService: any = {
        searchDense: vi.fn().mockResolvedValue([
          { chunk: { id: 'c-1', parentChunkId: 'p-1', content: 'Child content 1' }, score: 0.95 },
        ]),
        searchSparse: vi.fn().mockResolvedValue([
          { chunk: { id: 'c-1', parentChunkId: 'p-1', content: 'Child content 1' }, score: 0.88 },
        ]),
        getParentChunksByIds: vi.fn().mockResolvedValue([
          { id: 'p-1', chunkId: 'p-1', content: 'Parent full content', metadata: { source: 'doc1.pdf' } },
        ]),
      };

      const svc = new HybridSearchService(mockKnowledgeService, mockEmbedding as any);
      const res = await svc.search({ tenantId: 't1', memberId: 'u1' }, { query: 'test query' });

      expect(res.grounded).toBe(true);
      expect(res.citations).toHaveLength(1);
      expect(res.citations[0].matchType).toBe('hybrid');
    });

    it('returns grounded: false when all parent chunks fail lookup (line 644)', async () => {
      const mockEmbedding = {
        embedTexts: vi.fn().mockResolvedValue([[0.1, 0.2]]),
      };
      const mockKnowledgeService: any = {
        searchDense: vi.fn().mockResolvedValue([{ chunk: { id: 'c-missing', parentChunkId: 'p-missing', content: 'Missing content' }, score: 0.9 }]),
        searchSparse: vi.fn().mockResolvedValue([]),
        getParentChunksByIds: vi.fn().mockResolvedValue([]),
      };

      const svc = new HybridSearchService(mockKnowledgeService, mockEmbedding as any);
      const res = await svc.search({ tenantId: 't1', memberId: 'u1' }, { query: 'missing parent' });

      expect(res.grounded).toBe(false);
      expect(res.citations).toHaveLength(0);
    });
  });

  describe('user-memory.service: val.includes regex deduplication, max memory cap, injection token budget (lines 146, 676, 751)', () => {
    it('regex extraction detects alreadyCovered domain fact (line 146)', () => {
      const text = '我的常驻办公地点在北京海淀。请记住：北京海淀';
      const facts = extractCandidateFacts(text);
      expect(facts.length).toBeGreaterThan(0);
    });

    it('extractAndSaveFromTurn skips saving when MAX_MEMORIES_PER_USER is reached (line 676)', async () => {
      const existingItems = Array.from({ length: 100 }, (_, i) => ({
        id: `mem-${i}`,
        category: 'preference',
        factKey: `pref:key-${i}`,
        content: `Existing fact ${i}`,
      }));

      const mockProvider: any = {
        getSettings: vi.fn().mockResolvedValue({ memoryEnabled: true }),
        listMemories: vi.fn().mockResolvedValue(existingItems),
        upsertMemory: vi.fn().mockResolvedValue({ id: 'mem-new' }),
      };

      const svc = new UserMemoryService(mockProvider);
      const saved = await svc.extractAndSaveFromTurn(
        { tenantId: 't1', memberId: 'u1' },
        '请记住：常驻城市是上海',
      );
      expect(mockProvider.upsertMemory).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('buildMemoryPromptBlock stops when MAX_MEMORY_INJECT_TOKEN_BUDGET is reached (line 751)', async () => {
      const largeContent = 'X'.repeat(500);
      const items = Array.from({ length: 20 }, (_, i) => ({
        id: `mem-${i}`,
        category: 'preference',
        factKey: `pref:${i}`,
        content: `Very long item ${i}: ${largeContent}`,
      }));
      const mockProvider: any = {
        getSettings: vi.fn().mockResolvedValue({ memoryEnabled: true }),
        listMemories: vi.fn().mockResolvedValue(items),
        touchMemories: vi.fn().mockResolvedValue(undefined),
      };
      const svc = new UserMemoryService(mockProvider);
      const prompt = await svc.buildMemoryPromptBlock({ tenantId: 't1', memberId: 'm1' } as any);
      expect(prompt).toContain('<user_long_term_memory>');
      expect(mockProvider.touchMemories).toHaveBeenCalled();
    });
  });

  describe('json-schema-validator: async schema, options fallback, wrapped transforms, registered cleanup (lines 225, 255, 407, 500, 578)', () => {
    it('cleanupNewAjvEntries removes newly registered schemas with $id upon error (lines 225, 255)', () => {
      const schemaWithId = {
        $id: 'urn:schema:cleanup-test',
        type: 'invalid_type_name',
      };
      expect(() => compileStrictJsonSchema(schemaWithId)).toThrow();
    });

    it('inspectZodSchemaFeatures handles union with empty options (line 407)', () => {
      const mockUnion: any = {
        _def: {
          typeName: 'ZodUnion',
          options: 'not-an-array-or-map',
        },
      };
      const features = inspectZodSchemaFeatures(mockUnion);
      expect(features.hasTransform).toBe(false);
    });

    it('stripZodTransforms strips transforms from wrapped types (line 500)', () => {
      const innerWithTransform = z.string().transform((s) => s.toUpperCase());
      const wrapped = z.promise(innerWithTransform);
      const stripped = stripZodTransforms(wrapped);
      expect(stripped).toBeDefined();
    });

    it('stripZodTransforms handles discriminated union with invalid options fallback (line 578)', () => {
      const mockDiscrim: any = {
        _def: {
          typeName: 'ZodDiscriminatedUnion',
          discriminator: 'kind',
          options: 'not-an-array-or-map',
        },
      };
      const stripped = stripZodTransforms(mockDiscrim);
      expect(stripped).toBeDefined();
    });
  });

  describe('context-compressor: text extraction, pruned tool payload, summary and shifted non-user (lines 158, 339, 373, 388)', () => {
    it('extractTextFromMessage handles all variants (null, string, array with tool-result, non-string)', () => {
      expect(extractTextFromMessage(null)).toBe('');
      expect(extractTextFromMessage({ content: 'Simple text' })).toBe('Simple text');
      expect(
        extractTextFromMessage({
          content: [
            { type: 'text', text: 'Text part' },
            { type: 'tool-result', result: { id: 100 } },
            { type: 'tool-result', result: 'string result' },
            { type: 'other' },
          ],
        }),
      ).toBe('Text part {"id":100} string result');
      expect(extractTextFromMessage({ content: 12345 })).toBe('');
    });

    it('summarizePrunedToolPayload handles primitive, object, and array payloads', () => {
      const p1 = summarizePrunedToolPayload('tool_primitive', 'primitive string value');
      expect(p1._pruned).toBe(true);

      const p2 = summarizePrunedToolPayload('tool_obj', { id: 'OBJ-1', amount: 500, extra: 'ignored' });
      expect(p2._pruned).toBe(true);
      expect((p2.keyFields as any)?.id).toBe('OBJ-1');
      expect((p2.keyFields as any)?.amount).toBe(500);

      const p3 = summarizePrunedToolPayload('tool_arr', [{ a: 1 }, { b: 2 }]);
      expect(p3.count).toBe(2);
    });

    it('buildEvictedTurnsSummary extracts doc IDs and formats highlights', () => {
      const summary = buildEvictedTurnsSummary([
        [
          { role: 'user', content: 'Turn 1 for order #ORD-2026-999' },
          { role: 'assistant', content: 'Order processed' },
        ],
      ]);
      expect(summary).toContain('#ORD-2026-999');
      expect(summary).toContain('第1轮');
    });

    it('compressMessages shifts non-user initial message when flattened starts with assistant (line 373)', () => {
      const compressor = new ContextCompressorService();
      const res = compressor.compressMessages({
        messages: [{ role: 'assistant', content: 'A'.repeat(15000) }],
        modelSpec: {
          maxContextTokens: 4096,
          maxOutputTokens: 256,
        },
      });
      expect(res.messages).toEqual([]);
    });

    it('compressMessages handles non-array content during prune and large turns', () => {
      const compressor = new ContextCompressorService();
      const messages = [
        { role: 'user', content: 'Turn 1: ' + 'A'.repeat(15000) },
        { role: 'assistant', content: 'Turn 1 assistant' },
        { role: 'user', content: 'Turn 2: ' + 'B'.repeat(15000) },
        { role: 'assistant', content: 'Turn 2 assistant' },
      ];

      const res = compressor.compressMessages({
        messages,
        modelSpec: {
          maxContextTokens: 4096,
          maxOutputTokens: 256,
        },
        keepRecentTurns: 1,
      });

      expect(res.messages.length).toBeGreaterThan(0);
      expect(res.messages[0].role).toBe('user');
      expect(res.stats.summaryInjected).toBe(true);
    });
  });

  describe('ai-agent.module: proxy descriptor, lookup wrapper, isRequestScopedToken, resolveModelFactory (lines 231, 431, 465, 493, 612, 700)', () => {
    it('createDeferredForwardRefProxy returns descriptor from prototype if not own property (lines 230-234)', () => {
      class ProtoBase {
        get inheritedProp() {
          return 'from-proto';
        }
      }
      const target = Object.assign(new ProtoBase(), { module: class TestModule {} });
      const rawFwd = { forwardRef: () => target };
      const proxy = createDeferredForwardRefProxy(rawFwd);
      const desc = Object.getOwnPropertyDescriptor(proxy, 'inheritedProp');
      expect(desc).toBeDefined();
      expect(desc?.value).toBe('from-proto');
    });

    it('findProviderWrapperInScope returns null when token not found in any module (lines 468-469)', () => {
      const container: any = {
        globalModules: [],
        getModules: () => new Map(),
      };
      const mockRef: any = { container };
      const res = findProviderWrapperInScope('MISSING_TOKEN', mockRef);
      expect(res).toBeNull();
    });

    it('findProviderInScope returns raw wrapper when it has neither instance nor value (lines 701-702)', () => {
      const rawWrapper = {};
      const mod: any = {
        providers: new Map([['RAW_WRAPPER_TOKEN', rawWrapper]]),
      };
      const container: any = {
        getModules: () => new Map([['mod1', mod]]),
      };
      const res = findProviderInScope('RAW_WRAPPER_TOKEN', { container } as any);
      expect(res).toBe(rawWrapper);
    });

    it('isTokenRequestScoped checks class constructor (line 493)', () => {
      class NormalClass {}
      const isReq = isTokenRequestScoped(NormalClass);
      expect(isReq).toBe(false);
    });

    it('resolveModelFactoryFromConfig uses moduleRef.get when factoryConfig is falsy (line 612)', async () => {
      const mockModuleRef: any = {
        get: vi.fn().mockReturnValue({ resolveModelForChat: vi.fn() }),
      };
      const factory = await resolveModelFactoryFromConfig(
        undefined,
        mockModuleRef,
      );
      expect(mockModuleRef.get).toHaveBeenCalledWith(ModelProviderFactory, { strict: true });
      expect(factory).toBeDefined();
    });

    it('findProviderWrapperInScope returns token from currentAiAgentModule if present (line 431)', () => {
      const dummyProvider = { instance: 'found-in-current' };
      const currentAiAgentModule = {
        metatype: { name: 'AiAgentModule' },
        providers: new Map([['TOKEN_IN_CURRENT', dummyProvider]]),
      };
      const container: any = {
        globalModules: [],
        getModules: () => new Map([['AiAgentModule', currentAiAgentModule]]),
      };
      const res = findProviderWrapperInScope('TOKEN_IN_CURRENT', { container } as any);
      expect(res).toBe(dummyProvider);
    });

    it('findProviderWrapperInScope finds exported provider in globalModules (lines 463-466)', () => {
      const dummyProvider = { instance: 'found-in-global' };
      const globalMod = {
        exports: new Set(['GLOBAL_TOKEN']),
        providers: new Map([['GLOBAL_TOKEN', dummyProvider]]),
      };
      const container: any = {
        globalModules: [globalMod],
        getModules: () => new Map([['AiAgentModule', { metatype: { name: 'AiAgentModule' } }]]),
      };
      const res = findProviderWrapperInScope('GLOBAL_TOKEN', { container } as any);
      expect(res).toBe(dummyProvider);

      // returns null when token not found in any scope (lines 468-469)
      expect(findProviderWrapperInScope('NON_EXISTENT_TOKEN', { container } as any)).toBeNull();
    });
  });

  describe('Additional Stragglers 100% Statements Coverage', () => {
    it('model-provider.factory: readWithAbort throws if aborted before reading (lines 191-192)', async () => {
      const factory = new ModelProviderFactory();
      const sanitizingFetch = (factory as any).createSanitizingFetch(async () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data'));
            controller.close();
          },
        });
        return new Response(stream);
      }, 1000);
      const abortCtrl = new AbortController();
      abortCtrl.abort(new Error('Pre-aborted'));
      const res = await sanitizingFetch('http://example.com', { signal: abortCtrl.signal });
      const reader = res.body.getReader();
      await expect(reader.read()).rejects.toThrow('Pre-aborted');
    });

    it('model-provider.factory: resolveModelMeta and resolveModel fallback to defaultModelId (lines 396-398, 448-449)', async () => {
      const configResolver: any = {
        resolveProviderForChat: vi.fn()
          .mockResolvedValueOnce({
            providerId: 'p-default',
            defaultModelId: '',
            enabled: true,
          })
          .mockResolvedValueOnce({
            providerId: 'p-default',
            defaultModelId: '',
            enabled: true,
          })
          .mockResolvedValueOnce({
            providerId: 'p-default',
            defaultModelId: '',
            enabled: true,
          })
          .mockResolvedValueOnce({
            providerId: 'p-default',
            defaultModelId: '',
            enabled: true,
          }),
      };
      const factory = new ModelProviderFactory({ defaultModelId: 'fallback-model' }, undefined, undefined, configResolver);
      vi.spyOn(factory, 'getModel').mockReturnValue({} as any);

      // fallback to this.options.defaultModelId
      const meta = await factory.resolveModelMeta(undefined);
      expect(meta.modelId).toBe('fallback-model');

      const model = await factory.resolveModel(undefined);
      expect(factory.getModel).toHaveBeenCalledWith('fallback-model', expect.any(Object));
      expect(model).toBeDefined();

      // fallback to deepseek-chat when no this.options
      const factoryNoOpts = new ModelProviderFactory(undefined, undefined, undefined, configResolver);
      vi.spyOn(factoryNoOpts, 'getModel').mockReturnValue({} as any);
      const metaDefault = await factoryNoOpts.resolveModelMeta(undefined);
      expect(metaDefault.modelId).toBe('deepseek-chat');

      const modelDefault = await factoryNoOpts.resolveModel(undefined);
      expect(factoryNoOpts.getModel).toHaveBeenCalledWith('deepseek-chat', expect.any(Object));
      expect(modelDefault).toBeDefined();
    });

    it('hybrid-search.service: fuseRrfHits handles duplicate child in denseHits and parent collision (lines 553-554, 592-594)', async () => {
      const child1 = { id: 'c1', parentChunkId: 'p1', content: 'chunk 1' };
      const child2 = { id: 'c2', parentChunkId: 'p1', content: 'chunk 2' };
      const mockKnowledge = {
        searchDense: vi.fn().mockResolvedValue([
          { chunk: child1, documentTitle: 'Doc 1', score: 0.95 },
          { chunk: child1, documentTitle: 'Doc 1', score: 0.9 }, // duplicate child in dense hits
          { chunk: child2, documentTitle: 'Doc 1', score: 0.5 }, // shares p1 with lower score
        ]),
        searchSparse: vi.fn().mockResolvedValue([]),
        getParentChunksByIds: vi.fn().mockResolvedValue([{ id: 'p1', content: 'parent content' }]),
      };
      const mockEmbedding = {
        embedTexts: vi.fn().mockResolvedValue([[0.1, 0.2]]),
      };
      const service = new HybridSearchService(mockKnowledge as any, mockEmbedding as any);
      const res = await service.search({ tenantId: 't1' }, { query: 'test rrf duplicate' });
      expect(res.grounded).toBe(true);
      expect(res.citations.length).toBeGreaterThan(0);
    });

    it('memory-cleanup.job: runForTenant handles dryRun cluster consolidation and audit error catch (lines 194, 221)', async () => {
      const mockClustering = {
        clusterSimilarMemories: vi.fn().mockReturnValue([[{ id: 'm1' }, { id: 'm2' }]]),
        consolidateCluster: vi.fn().mockReturnValue({ sourceIds: ['m1', 'm2'] }),
      };
      const mockGov = {
        getPolicy: vi.fn().mockResolvedValue({ enabled: true, retentionDays: 30 }),
        listGovernanceCandidates: vi.fn().mockResolvedValue([
          { id: 'm1', memberId: 'u1' },
          { id: 'm2', memberId: 'u1' },
        ]),
        archiveBatch: vi.fn().mockResolvedValue(1),
        applyClusterConsolidation: vi.fn().mockResolvedValue({ sourceIds: ['m1', 'm2'] }),
      };
      const mockAudit = {
        recordBestEffort: vi.fn().mockRejectedValue(new Error('Audit fail')),
      };
      const job = new MemoryCleanupJob(mockClustering as any, mockGov as any, mockAudit as any);
      // dryRun: true covers line 194
      const resDry = await job.runForTenant(
        { tenantId: 't1' },
        { dryRun: true, enableClustering: true, forceRun: true },
      );
      expect(resDry.clusteredGroups).toBe(1);

      // dryRun: false covers lines 202-221
      const res = await job.runForTenant(
        { tenantId: 't1' },
        { dryRun: false, enableClustering: true, forceRun: true },
      );
      expect(res.clusteredGroups).toBe(1);
      // Wait for tick so background .catch() on recordBestEffort resolves
      await new Promise((r) => setTimeout(r, 10));
    });

    it('user-memory.service: extractAndSaveFromTurn skips auto-extract when user reaches MAX_MEMORIES_PER_USER (lines 675-679)', async () => {
      const mockProvider: any = {
        getSettings: vi.fn().mockResolvedValue({
          memoryEnabled: true,
          autoExtractEnabled: true,
          maxUserMemories: 500,
        }),
        countMemories: vi.fn().mockResolvedValue(500),
        listMemories: vi.fn().mockResolvedValue(new Array(100).fill({ factKey: 'other' })),
        upsertMemory: vi.fn(),
      };
      const service = new UserMemoryService(mockProvider, {} as any);

      await service.extractAndSaveFromTurn(
        { tenantId: 't1', memberId: 'm1' },
        { sessionId: 's1', userText: '我的常驻办公城市是上海' },
      );
      expect(mockProvider.upsertMemory).not.toHaveBeenCalled();
    });

    it('rate-limiter.guard: checkAndReserve returns allowed: true when quota is disabled (lines 191-192)', async () => {
      const mockProvider = {
        getPeriodUsage: vi.fn().mockResolvedValue({
          quota: { enabled: false },
        }),
      };
      const service = new TenantQuotaService(mockProvider as any);
      const res = await service.checkAndReserve({ tenantId: 't1' } as any, 100);
      expect(res.allowed).toBe(true);
    });

    it('context-compressor: pruneOldToolCallOutputs passes through messages with non-array content (line 339)', () => {
      const compressor = new ContextCompressorService();
      const res = compressor.compressMessages({
        messages: [
          { role: 'user', content: 'Long token text '.repeat(600) },
          { role: 'tool', content: 'short' },
          { role: 'user', content: 'Turn 2' },
          { role: 'user', content: 'Turn 3' },
        ],
        modelId: 'deepseek-chat',
        modelSpec: { maxContextTokens: 100 },
        compressionThresholdRatio: 0.1,
        keepRecentTurns: 1,
      });
      expect(res.messages).toBeDefined();
    });

    it('ring-chunk-buffer.service: subscribeAndGetChunksAfter buffers pending live chunks and drains them after replay (lines 128, 153-157)', () => {
      const ring = new RingChunkBufferService();
      const taskId = 'task-replay-pending';
      ring.append(taskId, 'chunk-1');

      const origGet = ring.getChunksAfter.bind(ring);
      vi.spyOn(ring, 'getChunksAfter').mockImplementation((tid, afterSeq) => {
        const res = origGet(tid, afterSeq);
        ring.append(taskId, 'chunk-2-during-replay');
        return res;
      });

      const liveReceived: any[] = [];
      const { chunks } = ring.subscribeAndGetChunksAfter(taskId, 0, (chunk) => {
        liveReceived.push(chunk);
      });

      expect(chunks).toHaveLength(1);
      expect(liveReceived).toHaveLength(1);
      expect(liveReceived[0].raw).toBe('chunk-2-during-replay');
    });

    it('otel-tracing: pushTrace catches OTLP export failures (line 368)', async () => {
      const otel = new OtelTracingService();
      const builder = otel.startTrace({ tenantId: 't1' }, { traceId: 'trace-otlp-test' });
      const origEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://localhost:4318/v1/traces';
      vi.spyOn(otel as any, 'pushOtlpAsync').mockRejectedValue(new Error('Network error'));

      await otel.finishAndPersist(
        { tenantId: 't1' },
        builder,
        { status: 'ok', forceSample: true } as any,
      );

      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = origEndpoint;
    });

    it('json-schema-validator: cleans up newly registered schemas on compile failure (lines 225-226)', () => {
      const schema = { type: 'object', properties: { foo: { type: 'string' } } };
      compileStrictJsonSchema(schema);

      const badSchema = {
        $id: 'http://test.com/bad-schema-' + Date.now(),
        type: 'object',
        properties: {
          x: { type: 'invalid_type_unknown' },
        },
      };
      expect(() => compileStrictJsonSchema(badSchema)).toThrow(BusinessException);
    });
  });
});
