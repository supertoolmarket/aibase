import { describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import {
  commitStepUsageOnTaskRecord,
  extractProviderCacheTokens,
  settleStepUsageOnFinish,
  attachStreamSafePromiseCatchers,
  wrapGatewayResponseStream,
  consumeDataStreamReader,
} from '../../../src/controllers/gateway/gateway-stream-helpers';
import { RingChunkBufferService } from '../../../src/services/ring-chunk-buffer.service';
import { TaskRegistryService } from '../../../src/services/task-registry.service';

describe('gateway-stream-helpers', () => {
  it('commitStepUsageOnTaskRecord, extractProviderCacheTokens, settleStepUsageOnFinish are idempotent', () => {
    commitStepUsageOnTaskRecord(undefined, 'step-0', { promptTokens: 10 });

    const data: any = {};
    commitStepUsageOnTaskRecord(data, 'step-0', { promptTokens: 10, completionTokens: 5 });
    commitStepUsageOnTaskRecord(data, 'step-0', { promptTokens: 99, completionTokens: 99 });
    expect(data.usage.promptTokens).toBe(10);

    expect(
      extractProviderCacheTokens({
        providerMetadata: { deepseek: { prompt_cache_hit_tokens: 4, prompt_cache_miss_tokens: 6 } },
      }),
    ).toEqual({ promptCacheHitTokens: 4, promptCacheMissTokens: 6 });
    expect(
      extractProviderCacheTokens({
        experimental_providerMetadata: { openai: { cachedPromptTokens: 8 } },
      }),
    ).toEqual({ promptCacheHitTokens: 8, promptCacheMissTokens: undefined });

    const budgetTracker = { settle: vi.fn() } as any;
    settleStepUsageOnFinish({
      taskRecordData: data,
      stepKey: 'step-1',
      event: {
        usage: { promptTokens: 12, completionTokens: 8 },
        providerMetadata: { deepseek: { promptCacheHitTokens: 5, promptCacheMissTokens: 7 } },
      },
      budgetTracker,
      requestId: 'req-1',
    });
    expect(data.promptCacheHitTokens).toBe(5);
    expect(data.promptCacheMissTokens).toBe(7);
    expect(budgetTracker.settle).toHaveBeenCalledWith(
      'req-1',
      expect.objectContaining({ promptTokens: 12, completionTokens: 8 }),
    );
  });

  it('attachStreamSafePromiseCatchers attaches catch handlers to rejected promises without unhandled rejection', async () => {
    attachStreamSafePromiseCatchers(undefined);
    attachStreamSafePromiseCatchers({
      text: Promise.reject(new Error('t')),
      finishReason: Promise.reject(new Error('f')),
      warnings: Promise.reject(new Error('w')),
      usage: Promise.reject(new Error('u')),
      response: Promise.reject(new Error('r')),
    });
    await new Promise((r) => setTimeout(r, 10));
  });

  it('wrapGatewayResponseStream handles all AI SDK frame prefixes, SSE passthrough, telemetry, debugProbe, and res.end flush', () => {
    const writes: string[] = [];
    const res: any = {
      writableEnded: false,
      write: vi.fn((chunk: any) => {
        writes.push(String(chunk));
        return true;
      }),
      end: vi.fn(),
    };
    const chunkBuffer = new RingChunkBufferService(100);
    const taskRecord: any = {
      data: {
        messages: [{ id: 'u1', role: 'user', content: 'hello' }],
        traceBuilder: { startSpan: vi.fn(() => ({ end: vi.fn() })) },
        llmSpan: { end: vi.fn() },
        interactive: true,
        pendingTools: [],
        expectedClientToolIds: [],
        expectedHitlToolIds: [],
      },
    };
    const tokenCounterService = {
      computeUsageBreakdown: vi.fn(() => ({
        promptTokens: 10,
        completionTokens: 5,
        promptCacheHitTokens: 3,
        promptCacheMissTokens: 7,
        estimatedCostCny: 0.01,
        cacheSavedCny: 0.002,
        cacheHitRate: 0.3,
        ttftMs: 5,
        durationMs: 20,
      })),
    } as any;
    const tenantQuotaService = { settleUsage: vi.fn().mockRejectedValue(new Error('quota err')) } as any;
    const metricsCollector = { recordSample: vi.fn() } as any;
    const otelTracing = { finishAndPersist: vi.fn().mockRejectedValue(new Error('otel err')) } as any;

    wrapGatewayResponseStream({
      res,
      taskId: 't_wrap_1',
      taskRecord,
      body: { sessionId: 's1', modelId: 'deepseek-chat', viewport: { pathname: '/x', title: 'X' } },
      getModel: () => ({ modelId: 'deepseek-chat' }),
      tools: { myTool: { isWriteOperation: true } },
      requestStartedAt: Date.now() - 10,
      getEstInputTokensForQuota: () => 50,
      storageCtxForChat: { tenantId: 't1', memberId: 'm1', isPlatformOperator: true } as any,
      context: {},
      composedSystemPrompt: 'sys',
      activeSkillsForStream: [],
      kbCitationsForStream: [],
      chunkBuffer,
      tokenCounterService,
      tenantQuotaService,
      metricsCollector,
      otelTracing,
      logger: new Logger('TestStreamHelpers'),
      appendGatewayEvent: (id, raw) => chunkBuffer.append(id, raw),
      processToolCallMetadataAndTicket: (_id, _rec, tc) => ({
        metaItem: { type: 'tool_metadata', toolCallId: tc.toolCallId, toolName: tc.toolName },
        metaChunk: `8:${JSON.stringify([{ type: 'tool_metadata', toolCallId: tc.toolCallId, toolName: tc.toolName }])}`,
        executor: 'server',
        normalizedArgs: tc.args || {},
      }),
      collectExpectedClientToolIds: () => [],
      collectExpectedHitlToolIds: (d) => d?.expectedHitlToolIds || [],
    });

    // SSE passthrough
    res.write('id: 99\ndata: pass\n\n');
    expect(writes[0]).toBe('id: 99\ndata: pass\n\n');

    // Buffer + frames
    res.write(Buffer.from('f:{"messageId":"m1"}\n'));
    res.write('f:{"step":2}\n');
    res.write('g:"thinking"\n');
    res.write('i:{"data":"secret"}\n');
    res.write('j:{"signature":"sig1"}\n');
    res.write('0:"hello "\n');
    res.write('0:"world"\n');
    res.write('h:{"url":"https://example.com"}\n');
    res.write('k:{"name":"a.txt"}\n');
    res.write('8:[{"custom":1}]\n');
    res.write('8:{"custom":2}\n');
    res.write('9:{"toolCallId":"tc1","toolName":"myTool","args":{"a":1}}\n');
    res.write('a:{"toolCallId":"tc1","result":{"ok":true}}\n');
    res.write('e:{"finishReason":"stop"}\n');
    taskRecord.data.expectedHitlToolIds = ['tc1'];
    res.write('d:{"finishReason":"stop","usage":{"promptTokens":10,"completionTokens":5,"promptCacheHitTokens":3,"promptCacheMissTokens":7}}\n');
    // Unterminated line flushed on res.end
    res.write('0:"tail"');
    res.end();

    const lastMsg = taskRecord.data.messages[taskRecord.data.messages.length - 1];
    expect(lastMsg.content).toBe('hello world');
    expect(lastMsg.sources).toHaveLength(1);
    expect(lastMsg.files).toHaveLength(1);
    expect(taskRecord.data.debugProbeEmitted).toBe(true);
    expect(taskRecord.data.waitingApprovalLifecycleEmitted).toBe(true);
    expect(metricsCollector.recordSample).toHaveBeenCalled();

    // 3: error frame branch
    res.write('3:"bad stream"\n');
    expect(taskRecord.data.error).toBeDefined();
  });

  it('consumeDataStreamReader handles AbortError and non-abort read errors cleanly', async () => {
    const taskRegistry = new TaskRegistryService();
    const chunkBuffer = new RingChunkBufferService(100);
    taskRegistry.registerOwnership('t_abort', 't1', 'u1', 's1');
    const rec = taskRegistry.createTask('t_abort');
    rec.data = { messages: [], stepCount: 1 };

    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const abortStream = new ReadableStream({
      pull() {
        return Promise.reject(abortErr);
      },
    });
    const res: any = { writableEnded: false, statusCode: 200, write: vi.fn(), end: vi.fn() };
    await consumeDataStreamReader({
      dataStream: abortStream,
      res,
      taskId: 't_abort',
      taskRecord: rec,
      context: {},
      body: {},
      taskRegistry,
      chunkBuffer,
      logger: new Logger('TestAbort'),
      collectExpectedClientToolIds: () => [],
      collectExpectedHitlToolIds: () => [],
      finalizeTaskLifecycle: vi.fn(),
      persistAssistantProgress: vi.fn(),
      handleToolCallsStepFinish: vi.fn(),
    });
    expect(taskRegistry.getTask('t_abort')?.tombstone?.status).toBe(TaskStatus.CANCELLED);

    // Non-abort read error + finalize error branch
    taskRegistry.registerOwnership('t_err', 't1', 'u1', 's1');
    const rec2 = taskRegistry.createTask('t_err');
    rec2.data = { messages: [], streamStarted: false };
    const errStream = new ReadableStream({
      pull() {
        return Promise.reject(new Error('network boom'));
      },
    });
    const res2: any = { writableEnded: false, statusCode: 500, statusMessage: 'Err', write: vi.fn(), end: vi.fn() };
    await consumeDataStreamReader({
      dataStream: errStream,
      res: res2,
      taskId: 't_err',
      taskRecord: rec2,
      context: {},
      body: {},
      taskRegistry,
      chunkBuffer,
      logger: new Logger('TestErr'),
      collectExpectedClientToolIds: () => [],
      collectExpectedHitlToolIds: () => [],
      finalizeTaskLifecycle: vi.fn().mockRejectedValue(new Error('finalize boom')),
      persistAssistantProgress: vi.fn(),
      handleToolCallsStepFinish: vi.fn(),
    });
    expect(res2.end).toHaveBeenCalled();
  });
});
