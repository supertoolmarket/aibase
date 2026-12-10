import { describe, it, expect, vi } from 'vitest';
import {
  ErrorCode,
  BusinessException,
  TaskStatus,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';
import { z } from 'zod';
import {
  ContextCompressorService,
  calculateCompressionWatermark,
} from '../../src/runtime/context-compressor';
import { TaskFallbackService } from '../../src/task/fallback.service';
import { SagasCoordinator } from '../../src/task/sagas.coordinator';
import { TaskRecoveryCoordinatorService } from '../../src/task/task-recovery-coordinator.service';
import { WorkflowEngineService } from '../../src/workflows/workflow-engine.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { RobustJsonParser } from '../../src/parsers/robust-json.parser';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { TaskAggregationService } from '../../src/services/task-aggregation.service';
import { PostgresSearchService } from '../../src/services/postgres-search.service';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import {
  compileStrictJsonSchema,
  inspectZodSchemaFeatures,
  stripZodTransforms,
} from '../../src/utils/json-schema-validator';
import { estimateRequestInputTokens } from '../../src/utils/token-estimator';
import { IdempotencyService } from '../../src/task/idempotency.service';
import { TaskCancellationService } from '../../src/task/task-cancellation.service';
import { DeepSeekProtocolAdapter } from '../../src/adapters/deepseek-protocol.adapter';
import { awaitWithAbort } from '../../src/utils/abort-helpers';
import { SkillRegistryService } from '../../src/skills/skill-registry.service';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-rt-cov',
  memberId: 'member-rt-1',
  accountId: 'acc-rt-1',
};

describe('v0.35 Runtime, Tasks, Sagas, Workflows, Services & Utils 100% Coverage Suite', () => {
  describe('1. ContextCompressor edge cases', () => {
    it('ContextCompressorService resolveWatermark and compressMessages', () => {
      const compressor = new ContextCompressorService();
      const watermark = compressor.resolveWatermark({
        modelId: 'test-model',
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 1024 },
        compressionThresholdRatio: 0.8,
      });
      expect(watermark.maxContextTokens).toBe(4096);
      expect(watermark.triggerTokens).toBeGreaterThan(0);

      // empty messages
      const emptyRes = compressor.compressMessages({
        messages: [],
        modelId: 'test-model',
      });
      expect(emptyRes.messages).toHaveLength(0);
    });

    it('compressMessages pruning tool messages and early turns', () => {
      const compressor = new ContextCompressorService();
      const messagesWithTools = [
        { role: 'user', content: 'Query tools: ' + 'large context question '.repeat(200) },
        {
          role: 'tool',
          toolName: 'heavy_tool',
          content: 'A'.repeat(8000),
        },
        {
          role: 'tool',
          toolName: 'heavy_tool_array',
          content: [
            {
              type: 'tool-result',
              toolName: 'heavy_tool_array',
              result: 'B'.repeat(8000),
            },
          ],
        },
        { role: 'assistant', content: 'Results ready' },
        { role: 'user', content: 'Next question' },
      ];

      const compressed = compressor.compressMessages({
        messages: messagesWithTools,
        keepRecentTurns: 1,
        toolPruneMinChars: 100,
        modelSpec: { maxContextTokens: 4096 },
        compressionThresholdRatio: 0.25, // trigger aggressive compression
      });
      expect(compressed.stats.prunedToolOutputs).toBeGreaterThan(0);
    });
  });

  describe('2. FallbackService, SagasCoordinator & TaskRecoveryCoordinator edge cases', () => {
    it('TaskFallbackService skipped ticket and synthetic write snapshot', async () => {
      const mockStorage = {
        failTaskAndCreateInterventionTicket: vi.fn().mockResolvedValue({
          skipped: true,
          ticket: null,
        }),
        getTask: vi.fn().mockResolvedValue({
          id: 'task-fb-1',
          data: {
            stepCount: 2,
            stepServerResults: [
              { isWriteOperation: true, succeeded: true, toolName: 'write_rec', result: { ok: true } },
            ],
          },
        }),
      };
      const mockLedgerStorage = {
        listWriteOperations: vi.fn().mockRejectedValue(new Error('DB read fail')),
      };

      const fallbackService = new TaskFallbackService(
        mockStorage as any,
        mockLedgerStorage as any,
      );

      const res = await fallbackService.executeFallbackBlock(CTX, {
        taskId: 'task-fb-1',
        failedStepIndex: 2,
        errorMessage: 'Step execution failed',
      });
      expect(res.skipped).toBe(true);
    });

    it('SagasCoordinator timeout, handler overrides, primitive outputs and error recovery', async () => {
      const mockLedgerStorage = {
        listWriteOperations: vi.fn().mockResolvedValue([
          {
            id: 'ledger-prim',
            stepIndex: 1,
            callIndex: 0,
            toolName: 'tool_prim',
            callStatus: 'call_completed',
            outputResult: 'plain string output',
          },
        ]),
        updateLedgerStatus: vi.fn().mockResolvedValue(undefined),
      };

      const mockFallback = {
        executeFallbackBlock: vi.fn().mockResolvedValue({ created: true }),
      };

      const coordinator = new SagasCoordinator(
        undefined,
        mockLedgerStorage as any,
        undefined,
        mockFallback as any,
      );

      // compensateHandlersOverride with custom timeout
      const report = await coordinator.compensateTask(CTX, {
        taskId: 'task-saga-1',
        compensateHandlersOverride: {
          tool_prim: {
            handler: vi.fn().mockResolvedValue({ compensated: true }),
            timeoutMs: 5000,
            maxRetries: 1,
          },
        },
      } as any);

      expect(report.compensatedStepsCount).toBe(1);
    });

    it('TaskRecoveryCoordinatorService taskStateService fail branch, missing reconcile probe, and task failure catch', async () => {
      const mockTaskState = {
        transitionState: vi.fn().mockResolvedValue(undefined),
      };
      const mockLedgerStorage = {
        listWriteOperations: vi.fn().mockResolvedValue([
          {
            id: 'ledg-rec',
            stepIndex: 1,
            callIndex: 0,
            toolName: 'missing_probe_tool',
            callStatus: 'call_pending',
            idempotencyKey: 'idemp-1',
            inputArgs: {},
          },
        ]),
        updateLedgerStatus: vi.fn().mockResolvedValue(undefined),
        takeoverExpiredWriteOperation: vi.fn().mockResolvedValue({ success: true, newFencingToken: 'fence-1' }),
      };
      const mockToolRegistry = {
        getTool: vi.fn().mockReturnValue({ name: 'missing_probe_tool' }), // no reconcile probe
      };
      const mockTaskStorage = {
        findUnfinishedTaskRuns: vi.fn().mockResolvedValue([
          { id: 'task-throw', status: TaskStatus.RUNNING, tenantId: CTX.tenantId, userId: CTX.memberId },
        ]),
        getTask: vi.fn().mockRejectedValue(new Error('Database corrupted')),
      };

      const recovery = new TaskRecoveryCoordinatorService(
        mockTaskStorage as any,
        mockToolRegistry as any,
        mockLedgerStorage as any,
        mockTaskState as any,
      );

      // recoverUnfinishedTasks catches task error and records failed
      const summary = await recovery.recoverUnfinishedTasks();
      expect(summary.failed).toBe(1);
    });
  });

  describe('3. WorkflowEngineService & RingChunkBufferService edge cases', () => {
    it('WorkflowEngineService resumeWorkflow not found and onError skip & fallback branches', async () => {
      const engine = new WorkflowEngineService();

      // resumeWorkflow with missing definition throws NOT_FOUND
      await expect(
        engine.resumeWorkflow(
          { workflowId: 'missing-wf', runId: 'run-1', status: 'waiting_approval', currentState: 'node-1' } as any,
          { approveNodeId: 'node-1' },
        ),
      ).rejects.toThrow('Workflow "missing-wf" not found');

      // register workflow with onError: skip and onError: fallback_node
      engine.registerWorkflow({
        id: 'wf-error-handling',
        initialState: 'step-error-skip',
        nodes: {
          'step-error-skip': {
            id: 'step-error-skip',
            type: 'task',
            execute: async () => {
              throw new Error('Skip this step');
            },
            onError: 'skip',
            next: 'step-fallback',
          },
          'step-fallback': {
            id: 'step-fallback',
            type: 'task',
            execute: async () => {
              throw new Error('Redirect to fallback');
            },
            onError: 'step-final',
            next: 'step-end',
          },
          'step-final': {
            id: 'step-final',
            type: 'task',
            execute: async () => ({ resolved: true }),
            next: null,
          },
        },
      });

      const trace = await engine.executeWorkflow('wf-error-handling');
      expect(trace.status).toBe('completed');
    });

    it('RingChunkBufferService unsubscribe onEnd, live chunks before replay and finishTask listener error', () => {
      const buffer = new RingChunkBufferService(10);
      const taskId = 'task-ring-cov';

      // push first chunk
      buffer.append(taskId, 'chunk-1');

      // subscribeAndGetChunksAfter with listener and onEnd
      let ended = false;
      const onEnd = vi.fn().mockImplementation(() => {
        ended = true;
      });
      const received: any[] = [];
      const { chunks, unsubscribe } = buffer.subscribeAndGetChunksAfter(
        taskId,
        0,
        (item) => received.push(item.raw),
        onEnd,
      );
      expect(chunks).toHaveLength(1);

      // push second chunk
      buffer.append(taskId, 'chunk-2');
      expect(received).toContain('chunk-2');

      // finishTask
      buffer.finishTask(taskId);
      expect(onEnd).toHaveBeenCalled();

      // unsubscribe cleans up onEnd
      unsubscribe();
    });
  });

  describe('4. Parsers, Registries & Schema Validators edge cases', () => {
    it('RobustJsonParser aiSdkSchema non-Zod error, schema types and inferExpectType', async () => {
      const parser = new RobustJsonParser();

      // non-Zod error in aiSdkSchema.validate
      const nonZodSchema = {
        [Symbol.for('vercel.ai.schema')]: true,
        jsonSchema: { type: 'object' },
        validate: () => ({ success: false, error: new Error('Custom validation error') }),
      };
      const res = await parser.preValidateStructural('{"key": 1}', {
        aiSdkSchema: nonZodSchema as any,
      });
      expect(res.ok).toBe(false);
      expect(res.diagnostics?.[0].message).toBe('Custom validation error');

      // schema with properties without type -> ['object']
      const objTypes = (parser as any).getSchemaTypes({ properties: { a: { type: 'string' } } });
      expect(objTypes).toEqual(['object']);

      // schema with items without type -> ['array']
      const arrTypes = (parser as any).getSchemaTypes({ items: { type: 'string' } });
      expect(arrTypes).toEqual(['array']);

      // inferExpectType unknown type -> 'any'
      const inferUnknown = (parser as any).inferExpectType({ type: 'unknown' as any });
      expect(inferUnknown).toBe('any');

      // unwrapNestedJsonString edge cases
      expect((parser as any).unwrapNestedJsonString('', 'any', 3, []).didUnwrap).toBe(false);
      expect((parser as any).unwrapNestedJsonString('{{{{', 'any', 3, []).didUnwrap).toBe(false);
      expect((parser as any).unwrapNestedJsonString('123', 'any', 3, []).didUnwrap).toBe(false);
      expect((parser as any).unwrapNestedJsonString('```json\n123\n```', 'any', 3, []).didUnwrap).toBe(false);

      // non-Zod error without message in aiSdkSchema.validate
      const nonZodSchemaNoMsg = {
        [Symbol.for('vercel.ai.schema')]: true,
        jsonSchema: { type: 'object' },
        validate: () => ({ success: false, error: {} }),
      };
      const resNoMsg = await parser.preValidateStructural('{"key": 1}', {
        aiSdkSchema: nonZodSchemaNoMsg as any,
      });
      expect(resNoMsg.diagnostics?.[0].message).toBe('Schema validation failed');

      // preValidateStructural with single-pass adapter without toolCallId
      const { wrapToolSchemaWithSinglePassAdapter } = await import('../../src/utils/json-schema-validator');
      const { z } = await import('zod');
      const wrapped = wrapToolSchemaWithSinglePassAdapter(z.object({ a: z.number() }));
      const repRes = await parser.preValidateStructural('{"a":1}', { aiSdkSchema: wrapped });
      expect(repRes.ok).toBe(true);
    });

    it('TaskRegistryService session update and tombstone error ignore', () => {
      const registry = new TaskRegistryService();
      registry.registerOwnership('t-1', 'ten-1', 'user-1');

      // re-register with session updates session
      registry.registerOwnership('t-1', 'ten-1', 'user-1', 'sess-new');

      // cleanExpiredTombstones with throwing callback
      registry.setTaskStatus('t-tomb', TaskStatus.COMPLETED);
      registry.setOnPurgeCallback(() => {
        throw new Error('Purge callback failed');
      });
      // advance time
      const purged = registry.cleanExpiredTombstones(Date.now() + 86400000);
      expect(purged).toBe(1);
    });

    it('TaskAggregationService registerClientResults new state and resetAggregation on CANCELLED', () => {
      const agg = new TaskAggregationService();

      // registerClientResults when state doesn't exist yet
      const regRes = agg.registerClientResults('task-new-agg', { clientData: true });
      expect(regRes).toBe(true);

      // resetAggregation on CANCELLED task returns early
      agg.cancelTask('task-new-agg');
      agg.resetAggregation('task-new-agg');
      expect(agg.getState('task-new-agg')?.status).toBe(TaskStatus.CANCELLED);
    });

    it('PostgresSearchService TIER_1_VECTOR and TIER_2_ZH_CONFIG branches', async () => {
      const searchService = new PostgresSearchService();

      // TIER_1_VECTOR
      const mockClientTier1 = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('pg_extension')) {
            return Promise.resolve({ rows: [{ extname: 'vector' }] });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      const tier1 = await searchService.detectSearchTier(mockClientTier1 as any);
      expect(tier1).toBe('TIER_1_VECTOR');

      // TIER_2_ZH_CONFIG
      vi.spyOn<any, any>(searchService as any, 'detectValidZhConfig').mockResolvedValue('zhcfg');
      const mockClientTier2 = {
        query: vi.fn().mockResolvedValue({ rows: [] }),
      };
      const tier2 = await searchService.detectSearchTier(mockClientTier2 as any);
      expect(tier2).toBe('TIER_2_ZH_CONFIG');
    });

    it('ModelCapabilityRegistryService getModel iteration matches', () => {
      const registry = new ModelCapabilityRegistryService();
      registry.registerModel({
        modelId: 'special-iter-model',
        name: 'Special Model',
        providerId: 'prov-special',
        provider: 'deepseek',
      });

      // match with providerId through iteration
      const foundWithProv = registry.getModel('special-iter-model', 'prov-special');
      expect(foundWithProv?.name).toBe('Special Model');

      // match without providerId through iteration
      const foundWithoutProv = registry.getModel('special-iter-model');
      expect(foundWithoutProv?.name).toBe('Special Model');
    });

    it('JsonSchemaValidator async schema rejection and Zod unions/intersections', () => {
      // async schema rejected
      expect(() =>
        compileStrictJsonSchema({
          $async: true,
          type: 'object',
        } as any),
      ).toThrow('Async JSON Schemas ($async: true) are not supported');

      // inspectZodSchemaFeatures on ZodIntersection and ZodDiscriminatedUnion
      const unionSchema = z.discriminatedUnion('type', [
        z.object({ type: z.literal('a'), valA: z.string() }),
        z.object({ type: z.literal('b'), valB: z.number() }),
      ]);
      const unionFeatures = inspectZodSchemaFeatures(unionSchema);
      expect(unionFeatures).toBeDefined();

      const intersectSchema = z.intersection(
        z.object({ name: z.string() }),
        z.object({ age: z.number() }),
      );
      const intersectFeatures = inspectZodSchemaFeatures(intersectSchema);
      expect(intersectFeatures).toBeDefined();
    });

    it('TokenEstimator throwing params schema, non-object array element, and object content', () => {
      // throwing params schema
      const throwingParams = {
        get jsonSchema() {
          throw new Error('jsonSchema access failure');
        },
      };
      const tokenLen = estimateRequestInputTokens({
        messages: [
          { role: 'user', content: ['not-an-object', null, { type: 'text', text: 'hi' }] as any },
          { role: 'user', content: undefined },
        ],
        tools: {
          t1: { description: 'desc', parameters: throwingParams } as any,
          t2: null as any,
          t3: 'string-not-object' as any,
        },
        systemPrompt: '',
        baseEstimatedTokens: 5,
      });
      expect(tokenLen).toBeGreaterThan(0);
    });

    it('IdempotencyService, TaskCancellationService, Sagas, DeepSeek & SkillRegistry edge cases', async () => {
      // 1. IdempotencyService missing storage providers throws INTERNAL_ERROR
      const idempotencyNoStorage = new IdempotencyService();
      await expect(
        idempotencyNoStorage.executeWithIdempotencyLedger(
          CTX,
          'task-1',
          1,
          0,
          { name: 'write_tool', isWriteOperation: true } as any,
          {},
          async () => ({}),
        ),
      ).rejects.toThrow('Task/Ledger storage provider is not configured');

      // 2. TaskFallbackService transient validation and synthetic snapshots
      const fallbackService = new TaskFallbackService();
      const classifyRes = fallbackService.classifyError(
        new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, 'Validation err'),
        { repairExhausted: false },
      );
      expect(classifyRes.severity).toBe('RETRYABLE');

      // 3. DeepSeekProtocolAdapter
      const deepSeek = new DeepSeekProtocolAdapter();
      const parser = deepSeek.createStreamParser();
      // content before think
      const deltas1 = parser.feedText('content_before<think>internal thought</think>content_after');
      expect(deltas1.contentDeltas).toContain('content_before');
      expect(deltas1.reasoningDeltas).toContain('internal thought');
      expect(deltas1.contentDeltas).toContain('content_after');

      // reasoning without closing, with partial tag buffer
      const parser2 = deepSeek.getOrCreateParser('stream-2');
      parser2.feedText('<think>ongoing reasoning...</thi');
      const flushed = parser2.flush();
      expect(flushed.reasoningDeltas).toContain('</thi');

      // content with partial open tag buffer flushed
      const parser3 = deepSeek.getOrCreateParser('stream-3');
      parser3.feedText('plain text<thi');
      const flushed3 = parser3.flush();
      expect(flushed3.contentDeltas).toContain('<thi');

      // 4. awaitWithAbort aborted at resolution
      const ctl = new AbortController();
      const resolvedPromise = Promise.resolve('ok');
      ctl.abort();
      await expect(awaitWithAbort(resolvedPromise, ctl.signal)).rejects.toThrow();

      // 5. SkillRegistryService resolveEffectiveSkills without memberId
      const mockSkillProvider = {
        listTenantPolicies: vi.fn().mockResolvedValue([]),
        listUserPreferences: vi.fn().mockResolvedValue([]),
      };
      const skillRegistry = new SkillRegistryService(undefined, mockSkillProvider as any);
      const skills = await skillRegistry.resolveEffectiveSkills({ tenantId: 'tenant-1' } as any);
      expect(skills).toBeDefined();

      // 6. stripZodTransforms edge cases
      const prepSchema = z.preprocess((v) => v, z.string());
      expect(stripZodTransforms(prepSchema)).toBe(prepSchema);

      const refineWithTransform = z
        .object({ a: z.string().transform((s) => s.length) })
        .refine((obj) => obj.a > 0);
      const strippedRefine = stripZodTransforms(refineWithTransform);
      expect(strippedRefine).toBeDefined();

      const interSchema = z.intersection(
        z.object({ a: z.string().transform((s) => Number(s)) }),
        z.object({ b: z.string() }),
      );
      const strippedInter = stripZodTransforms(interSchema);
      expect(strippedInter).toBeDefined();

      // 7. AgentLoopController & AgentLoopSession
      const { AgentLoopController, AgentLoopSession } = await import(
        '../../src/runtime/agent-loop-controller'
      );
      const loopSession = new AgentLoopSession();
      expect(loopSession.getSawHitlDenied()).toBe(false);
      loopSession.setSawHitlDenied(true);
      expect(loopSession.getSawHitlDenied()).toBe(true);

      const loopController = new AgentLoopController();
      const sig1 = loopController.computeToolCallSignature('tool1', '{"a":1}');
      const sig2 = loopController.computeToolCallSignature('tool1', '{invalid-json');
      expect(sig1).toBeDefined();
      expect(sig2).toBeDefined();

      const prepStep = loopController.prepareExecutionStep({
        completedSteps: 0,
        options: { maxSteps: 5 },
      });
      expect(prepStep.allowed).toBe(true);

      // evaluateStepOutcome with error having errorMessage
      const errOutcome = await loopController.evaluateStepOutcome({
        step: 1,
        completedSteps: 1,
        stepResult: {
          toolResults: [{ isError: true, errorMessage: 'Custom error msg' } as any],
          finishReason: 'stop',
        },
        options: { maxSteps: 5 },
        session: loopSession,
      });
      expect(errOutcome).toBeDefined();

      // evaluateStepOutcome with force_settle_success
      const forceSettle = await loopController.evaluateStepOutcome({
        step: 5,
        completedSteps: 5,
        stepResult: {
          toolCalls: [],
          finishReason: 'stop',
        },
        options: { maxSteps: 5, enableForceSettle: true },
        session: loopSession,
      });
      expect(forceSettle.exitReason).toBe('force_settle_success');

      // isToolResultError variations
      expect(loopController.isToolResultError({ isError: true, message: 'msg' }).message).toBe('msg');
      expect(loopController.isToolResultError({ isError: true, errorMessage: 'err msg' }).message).toBe('err msg');
      expect(loopController.isToolResultError({ isError: true }).message).toBeUndefined();
      expect(loopController.isToolResultError({ status: 'error', errorCode: 500 }).errorCode).toBe(500);
      expect(loopController.isToolResultError({ status: 'error', errorCode: '500' }).errorCode).toBeUndefined();

      // settleStepUsage promptTokens without completionTokens & vice versa
      const testUsageSess = new AgentLoopSession();
      testUsageSess.budgetTracker.settle('r1', { promptTokens: 10 } as any);
      testUsageSess.budgetTracker.settle('r2', { completionTokens: 10 } as any);

      // recordCallSignature with default options (maxConsecutiveIdenticalCalls ?? 5)
      testUsageSess.recordCallSignature('sig1');

      // evaluateStepOutcome maxSteps fallback and maxSteps = 1
      const defaultCtrl = new AgentLoopController();
      const transFallback = await defaultCtrl.evaluateStepOutcome({
        step: 5,
        completedSteps: 5,
        options: {},
        stepResult: { finishReason: 'stop', toolCalls: [] },
        session: testUsageSess,
      });
      expect(transFallback.exitReason).toBe('force_settle_success');
      const transMin = await defaultCtrl.evaluateStepOutcome({
        step: 1,
        completedSteps: 1,
        options: { maxSteps: 1 },
        stepResult: { finishReason: 'stop', toolCalls: [] },
        session: testUsageSess,
      });
      expect(transMin.exitReason).toBe('natural_finish');

      // 8. TaskEventBuffer subscriber count, throwing listener, replay overrun & timer clear
      const { TaskEventBuffer } = await import('../../src/runtime/task-event-buffer');
      const eventBuf = new TaskEventBuffer();
      expect(eventBuf.getSubscriberCount('t-none')).toBe(0);

      // listener throwing inside append
      const unsubThrow = eventBuf.subscribe('t-sub', () => {
        throw new Error('Listener explosion');
      });
      eventBuf.append('t-sub', 'frame-1');
      expect(eventBuf.getSubscriberCount('t-sub')).toBe(1);

      // markTerminal with throwing listener and clearing existing timer
      eventBuf.subscribe(
        't-timer',
        () => {},
        () => {
          throw new Error('End error');
        },
      );
      eventBuf.append('t-timer', 'event-timer');
      eventBuf.markTerminal('t-timer', 10_000);
      // markTerminal again to clear existing timer
      eventBuf.markTerminal('t-timer', 0);

      // subscribeAndGetFramesAfter with future cursor / overrun
      const futureReplay = eventBuf.subscribeAndGetFramesAfter('t-sub', 9999, () => {});
      expect(futureReplay.isFutureCursor).toBe(true);

      unsubThrow();
    });

    // 9. TaskRegistryService lifecycle, null session, missing fields, string abort
    it('TaskRegistryService lifecycle timer, session edge cases, and abort exceptions', () => {
      const registry = new TaskRegistryService();
      registry.onModuleInit();
      registry.onModuleDestroy();

      expect(registry.getActiveTaskBySession('', 't1', 'u1')).toBeNull();

      registry.registerOwnership('task-empty-data', 't1', 'u1', 'sess-empty');
      const rec = registry.createTask('task-empty-data', TaskStatus.RUNNING);
      rec.data = undefined;
      const snap = registry.getActiveTaskBySession('sess-empty', 't1', 'u1');
      expect(snap).toBeDefined();
      expect(snap?.messages).toEqual([]);
      expect(snap?.snapshotSeq).toBe(0);
      expect(snap?.pendingTools).toEqual([]);

      const taskToAbort = registry.createTask('task-string-abort', TaskStatus.RUNNING);
      taskToAbort.abortController.abort = () => {
        throw 'String abort exception';
      };
      expect(() => registry.cancelTask('task-string-abort')).not.toThrow();
    });

    // 10. PostgresSearchService isSuperuser and tryCreateExtension
    it('PostgresSearchService isSuperuser extension creation', async () => {
      const searchService = new PostgresSearchService();
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (sql.includes('pg_extension')) return { rows: [] };
          if (sql.includes('pg_available_extensions')) return { rows: [{ name: 'vector' }] };
          return { rows: [] };
        }),
      };
      vi.spyOn(searchService as any, 'tryCreateExtensionWithSavepoint').mockResolvedValue(true);
      const tier = await searchService.detectSearchTier(mockClient as any, { isSuperuser: true });
      expect(tier).toBe('TIER_1_VECTOR');
    });

    // 11. McpClientManagerService empty disconnect error and throwing cleanup transport
    it('McpClientManagerService error normalization and cleanup throwing transport', async () => {
      const { McpClientManagerService } = await import('../../src/services/mcp-client-manager.service');
      const manager = new McpClientManagerService({
        name: 'test-mcp',
        transportType: 'sse',
        url: 'http://localhost:3000',
      });
      // handleTransportDisconnect with empty error (err.message is undefined)
      (manager as any).handleTransportDisconnect({});
      expect((manager as any).status).toBe('RECONNECTING');

      // cleanup with transport.close throwing
      (manager as any).transport = {
        close: () => {
          throw new Error('Sync transport close explosion');
        },
      };
      expect(() => manager.cleanup()).not.toThrow();
    });

    // 12. RunAbortManager edge cases
    it('RunAbortManager scheduleGlobalTimer, stepContext without global timeout, and dispose error handling', async () => {
      const { RunAbortManager } = await import('../../src/runtime/run-abort-manager');
      const abortMgr = new RunAbortManager();

      const ac = new AbortController();
      abortMgr.startRun({
        taskId: 'task-mgr-test',
        tenantId: 't1',
        userId: 'u1',
        abortController: ac,
        totalTimeoutMs: 100,
        onTimeout: async () => {
          throw new Error('Timeout callback error');
        },
      });

      // Reschedule timer while timer exists
      (abortMgr as any).scheduleGlobalTimer((abortMgr as any).runs.get('task-mgr-test'), 50);

      // Schedule timer with <= 0 timeout
      (abortMgr as any).scheduleGlobalTimer((abortMgr as any).runs.get('task-mgr-test'), 0);

      // Trigger timer execution when already aborted
      ac.abort();
      const record = (abortMgr as any).runs.get('task-mgr-test');
      record.abortController = ac;

      // createStepAbortContext with totalTimeoutMs = 0
      record.totalTimeoutMs = 0;
      const stepCtx = abortMgr.createStepAbortContext('task-mgr-test', 2000);
      expect(stepCtx).toBeDefined();

      // Dispose throwing error in step context
      record.stepContexts.add({
        dispose: () => {
          throw new Error('step dispose error');
        },
      });
      expect(() => abortMgr.dispose('task-mgr-test')).not.toThrow();

      // test line 121 (timer fires while aborted)
      vi.useFakeTimers();
      const acAborted = new AbortController();
      acAborted.abort();
      const recAborted = {
        taskId: 't-abort-early',
        isPaused: false,
        abortReason: undefined,
        abortController: acAborted,
        remainingTimeoutMs: 100,
        totalTimeoutMs: 100,
      };
      (abortMgr as any).scheduleGlobalTimer(recAborted, 10);
      vi.advanceTimersByTime(15);

      // test line 137 (timer fires, onTimeout throws)
      const acTimeout = new AbortController();
      const recTimeout = {
        taskId: 't-timeout-throw',
        isPaused: false,
        abortReason: undefined,
        abortController: acTimeout,
        remainingTimeoutMs: 100,
        totalTimeoutMs: 100,
        onTimeout: vi.fn().mockRejectedValue(new Error('timeout fail')),
      };
      (abortMgr as any).scheduleGlobalTimer(recTimeout, 10);
      await vi.advanceTimersByTimeAsync(15);
      vi.useRealTimers();

      // test line 254 (activeElapsed when isPaused is true)
      abortMgr.startRun({
        taskId: 'task-paused-scope',
        tenantId: 't1',
        userId: 'u1',
        totalTimeoutMs: 1000,
      });
      (abortMgr as any).runs.get('task-paused-scope').isPaused = true;
      const pausedScope = abortMgr.createStepAbortContext('task-paused-scope', 2000);
      expect(pausedScope).toBeDefined();
    });

    // 13. TaskEventBuffer concurrent live frames during replay
    it('TaskEventBuffer pendingLiveFrames queue handling during replay', async () => {
      const { TaskEventBuffer } = await import('../../src/runtime/task-event-buffer');
      const buf = new TaskEventBuffer();
      buf.append('t-conc', 'frame-1');
      buf.append('t-conc', 'frame-2');

      const origGet = buf.getFramesAfter.bind(buf);
      vi.spyOn(buf, 'getFramesAfter').mockImplementation((tid: any, seq: any) => {
        const result = origGet(tid, seq);
        buf.append(tid, 'live-concurrent-frame');
        return result;
      });

      const captured: any[] = [];
      const res = buf.subscribeAndGetFramesAfter('t-conc', 0, (f) => captured.push(f));
      expect(res.frames.length).toBeGreaterThanOrEqual(1);

      // Test cursor seq where arg1 is string and arg2 is undefined
      const seqVal = buf.getFramesAfter('t-single-arg' as any);
      expect(seqVal.isOverrun).toBe(false);
    });

    // 14. ContextCompressor payload summary, multi-part messages, and early threshold return
    it('ContextCompressor payload variations, tool pruning parts, and early token return', () => {
      const compressor = new ContextCompressorService();

      // 3 turns so turn 0 is pruned with keepRecentTurns: 1
      // large payloads so originalTokens > 1024 (triggerTokens minimum)
      const messagesWithTools = [
        { role: 'user', content: 'turn 1 question' },
        {
          role: 'tool',
          toolName: 'my-list-tool',
          content: JSON.stringify({ list: [1, 2, 3], id: '123', status: 'ok', extra: 'a'.repeat(6000) }),
        },
        {
          role: 'tool',
          toolName: 'my-total-tool',
          content: JSON.stringify({ total: 100, summary: 'big total', extra: 'b'.repeat(3000) }),
        },
        {
          role: 'tool',
          toolName: '',
          content: JSON.stringify(['item1', 'item2', 'item3', 'c'.repeat(3000)]),
        },
        { role: 'user', content: 'turn 2 question' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'analyzing...' },
            { type: 'tool-result', result: { status: 'success' } },
            { type: 'tool-result', result: 'plain string result' },
            { type: 'other', something: true },
          ],
        },
        { role: 'user', content: 'turn 3 question' },
      ];

      // triggerTokens will be 1024, original tokens will be > 3000, after pruning < 1024
      const result = compressor.compressMessages({
        messages: messagesWithTools as any,
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 256 },
        compressionThresholdRatio: 0.3,
        keepRecentTurns: 1,
        toolPruneMinChars: 10,
      });
      expect(result.messages.length).toBeGreaterThan(0);
      expect(result.stats.prunedToolOutputs).toBeGreaterThan(0);
      expect(result.stats.summaryInjected).toBe(false);

      // Multi-part tool message in tool role
      const multiPartToolMsg = [
        { role: 'user', content: 'run tool' },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolName: 'part-tool',
              result: JSON.stringify({ items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], extra: 'd'.repeat(6000) }),
            },
            { type: 'text', text: 'some text' },
          ],
        },
        { role: 'user', content: 'second turn' },
      ];
      const multiPartResult = compressor.compressMessages({
        messages: multiPartToolMsg as any,
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 256 },
        compressionThresholdRatio: 0.3,
        keepRecentTurns: 1,
        toolPruneMinChars: 10,
      });
      expect(multiPartResult.messages).toBeDefined();

      // Non-user leading messages eviction when sliding window drops turn 0
      const nonUserLeading = [
        { role: 'user', content: 'first turn question ' + 'x'.repeat(5000) },
        { role: 'assistant', content: 'first turn answer ' + 'y'.repeat(5000) },
        { role: 'assistant', content: 'orphan assistant in turn 2 ' + 'z'.repeat(5000) },
        { role: 'user', content: 'actual user question ' + 'w'.repeat(100) },
      ];
      const evictedLeading = compressor.compressMessages({
        messages: nonUserLeading as any,
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 256 },
        compressionThresholdRatio: 0.3,
        keepRecentTurns: 1,
      });
      expect(evictedLeading.messages[0]?.role).toBe('user');

      // Turn with multi-part array user message, tool message with unchanged parts, tool message with non-array/non-string content
      const complexTurns = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'complex part 1 ' + 'x'.repeat(3000) },
            { type: 'tool-result', result: 'string result ' + 'y'.repeat(3000) },
            { type: 'tool-result', result: { obj: 1, extra: 'z'.repeat(3000) } },
            { type: 'other' },
          ],
        },
        {
          role: 'tool',
          toolName: '',
          content: [
            { type: 'text', text: 'short text' },
            { type: 'tool-result', result: { small: 1 } },
            { type: 'tool-result', result: { big: 'b'.repeat(200) } },
          ],
        },
        {
          role: 'tool',
          content: 123 as any,
        },
        { role: 'user', content: 'final user turn' },
      ];
      const complexRes = compressor.compressMessages({
        messages: complexTurns as any,
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 256 },
        compressionThresholdRatio: 0.1,
        keepRecentTurns: 1,
        toolPruneMinChars: 50,
      });
      expect(complexRes.messages.length).toBeGreaterThan(0);

      // compressMessages without system message
      const noSysMessages = [
        { role: 'user', content: 'u1 ' + 'x'.repeat(4000) },
        { role: 'assistant', content: 'a1 ' + 'y'.repeat(4000) },
        { role: 'user', content: 'u2' },
      ];
      const noSysRes = compressor.compressMessages({
        messages: noSysMessages as any,
        modelSpec: { maxContextTokens: 4096, maxOutputTokens: 256 },
        compressionThresholdRatio: 0.3,
        keepRecentTurns: 1,
      });
      expect(noSysRes.messages.length).toBeGreaterThan(0);
    });

    // 15. SessionForkService full coverage
    it('SessionForkService without storage, title fallbacks, and getSessionTree', async () => {
      const { SessionForkService, InMemorySessionForkProvider } = await import(
        '../../src/session/session-fork.service'
      );

      // Provider without storage throws INTERNAL_ERROR
      const noStorageProvider = new InMemorySessionForkProvider();
      await expect(
        noStorageProvider.forkSession(CTX, 'sess-1', { messageId: 'm-1' }),
      ).rejects.toThrow('AiStorageProvider is not available');

      // Successful fork with fallback title
      const mockStorage = {
        getSession: vi.fn(),
        listMessages: vi.fn(),
        createSession: vi.fn(),
        appendMessages: vi.fn(),
        upsertMessages: vi.fn().mockResolvedValue({ success: true }),
      };
      const forkProvider = new InMemorySessionForkProvider(mockStorage as any);
      mockStorage.getSession.mockResolvedValue({ id: 'sess-src', title: '' });
      mockStorage.listMessages.mockResolvedValue({
        messages: [
          { id: 'm-1', seq: 1, role: 'user', content: 'msg1' },
          { id: 'm-2', seq: 2, role: 'assistant', content: 'msg2' },
        ],
      });
      mockStorage.createSession.mockResolvedValue({
        id: 'sess-forked-1',
        title: '新对话 (分支)',
        tenantId: CTX.tenantId,
      });

      const forkRes = await forkProvider.forkSession(CTX, 'sess-src', { messageId: 'm-1' });
      expect(forkRes.newSession.id).toBe('sess-forked-1');

      // listBranches where meta is fetched from storage (clearing sessionsMeta so line 168-170 runs)
      (forkProvider as any).sessionsMeta.clear();
      mockStorage.getSession.mockResolvedValueOnce({
        id: 'sess-forked-1',
        title: undefined,
        createdAt: undefined,
      });
      const tree = await forkProvider.listBranches(CTX, 'sess-forked-1');
      expect(tree.length).toBeGreaterThan(0);

      // listBranches where getSession returns null (line 168 ?? undefined)
      (forkProvider as any).sessionsMeta.clear();
      mockStorage.getSession.mockResolvedValueOnce(null);
      const treeNull = await forkProvider.listBranches(CTX, 'sess-forked-1');
      expect(treeNull).toBeDefined();

      // SessionForkService with forkProvider
      const mockForkProvider: any = {
        forkSession: vi.fn().mockResolvedValue({ newSession: { id: 'fb-sess' } }),
        listBranches: vi.fn().mockResolvedValue([]),
      };
      const serviceWithForkProvider = new SessionForkService(mockForkProvider);
      expect((serviceWithForkProvider as any).provider).toBe(mockForkProvider);
      await serviceWithForkProvider.forkSession(CTX, 's-1', { messageId: 'm-1' });
      expect(mockForkProvider.forkSession).toHaveBeenCalled();
      await serviceWithForkProvider.listBranches(CTX, 's-1');
      expect(mockForkProvider.listBranches).toHaveBeenCalled();

      // SessionForkService with fallbackProvider (forkProvider is undefined)
      const serviceWithFallback = new SessionForkService(undefined, mockStorage as any);
      expect((serviceWithFallback as any).provider).toBe(
        (serviceWithFallback as any).fallbackProvider,
      );
    });
  });
});
