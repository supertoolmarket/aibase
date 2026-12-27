import { describe, it, expect } from 'vitest';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import {
  settleDanglingToolInvocationsOnMessage,
  sanitizeDanglingToolInvocations,
  appendReasoningDelta,
  appendRedactedReasoning,
  appendReasoningSignature,
  buildToolExecutionContext,
  filterWriteToolsForRegenerate,
  parseCanonicalStepNumber,
  formatStepAckKey,
  mergeServerToolResults,
  lookupStepAck,
  stableJsonSerialize,
  normalizeToolsForAiSdk,
  DefaultAiAgentModelFactory,
  resolveStructuredOutputSpec,
  buildStructuredOutputOptions,
  normalizeToolResultsList,
  normalizeEndpoint,
} from '../../../src/controllers/gateway/gateway-protocol.utils';

describe('gateway-protocol.utils', () => {
  it('settleDanglingToolInvocationsOnMessage handles null, settled invocations, parts fallback, and cloning', () => {
    expect(settleDanglingToolInvocationsOnMessage(null, { ok: false })).toBeNull();

    const msg: any = {
      role: 'assistant',
      toolInvocations: [
        null,
        { toolCallId: 'c1', state: 'result', result: { already: true } },
        { toolCallId: 'c2', state: 'call' },
      ],
      parts: [
        { type: 'text', text: 'hi' },
        { type: 'tool-invocation', toolInvocation: { toolCallId: 'c1', state: 'result', result: { already: true } } },
        { type: 'tool-invocation', toolInvocation: { toolCallId: 'c3', state: 'call', result: 'preset' } },
        { type: 'tool-invocation', toolInvocation: { toolCallId: 'c4', state: 'call' } },
      ],
    };

    const cloned = settleDanglingToolInvocationsOnMessage(msg, { fallback: true }, true);
    expect(cloned).not.toBe(msg);
    expect(cloned.toolInvocations[1].result).toEqual({ already: true });
    expect(cloned.toolInvocations[2].result).toEqual({ fallback: true });
    expect(cloned.parts[2].toolInvocation.result).toBe('preset');
    expect(cloned.parts[3].toolInvocation.result).toEqual({ fallback: true });
  });

  it('sanitizeDanglingToolInvocations leaves non-array or non-assistant messages intact and settles dangling calls', () => {
    expect(sanitizeDanglingToolInvocations(undefined)).toBeUndefined();
    const msgs = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', toolInvocations: [{ toolCallId: 'tc1', state: 'call' }] },
    ];
    const out = sanitizeDanglingToolInvocations(msgs)!;
    expect(out[0]).toEqual({ role: 'user', content: 'hi' });
    expect(out[1].toolInvocations[0].state).toBe('result');
    expect(out[1].toolInvocations[0].result.aborted).toBe(true);
  });

  it('sanitizeDanglingToolInvocations marks unconfirmed HITL tool calls as expired instead of aborted', () => {
    const msgs = [
      {
        role: 'assistant',
        toolInvocations: [
          {
            toolCallId: 'hitl_1',
            toolName: 'bpmn_start_process',
            state: 'call',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            ticketExpiresAt: Date.now() - 10_000,
          },
          {
            toolCallId: 'read_1',
            toolName: 'todo_query',
            state: 'call',
          },
        ],
        parts: [
          {
            type: 'tool-invocation',
            toolInvocation: {
              toolCallId: 'hitl_1',
              toolName: 'bpmn_start_process',
              state: 'call',
              executionMode: ExecutionMode.HITL_CONFIRM,
              requiresApproval: true,
            },
          },
          {
            type: 'tool-invocation',
            toolInvocation: {
              toolCallId: 'read_1',
              toolName: 'todo_query',
              state: 'call',
            },
          },
        ],
      },
    ];

    const out = sanitizeDanglingToolInvocations(msgs)!;
    const hitlInv = out[0].toolInvocations[0];
    const readInv = out[0].toolInvocations[1];
    expect(hitlInv.state).toBe('result');
    expect(hitlInv.result).toMatchObject({
      status: 'expired',
      expired: true,
      executed: false,
    });
    expect(hitlInv.result.aborted).toBeUndefined();
    expect(out[0].parts[0].toolInvocation.result).toMatchObject({
      status: 'expired',
      expired: true,
      executed: false,
    });

    expect(readInv.state).toBe('result');
    expect(readInv.result.aborted).toBe(true);
    expect(out[0].parts[1].toolInvocation.result.aborted).toBe(true);
  });

  it('appendReasoningDelta, appendRedactedReasoning, appendReasoningSignature handle empty and non-empty inputs', () => {
    const msg: any = {};
    appendReasoningDelta(msg, '');
    appendRedactedReasoning(msg, '');
    appendReasoningSignature(msg, '');
    expect(msg.parts).toBeUndefined();

    appendReasoningDelta(msg, 'step1');
    appendReasoningDelta(msg, ' step2');
    expect(msg.reasoning).toBe('step1 step2');
    expect(msg.parts).toEqual([{ type: 'reasoning', reasoning: 'step1 step2', details: [{ type: 'text', text: 'step1 step2' }] }]);

    appendRedactedReasoning(msg, 'redacted');
    appendReasoningSignature(msg, 'sig-123');
    expect(msg.parts[0].details).toHaveLength(2);
    expect(msg.parts[0].details[1]).toEqual({ type: 'redacted', data: 'redacted' });
    expect(msg.parts[0].details[0].signature).toBe('sig-123');

    const msg2: any = {};
    appendRedactedReasoning(msg2, 'only-redacted');
    appendReasoningSignature(msg2, 'sig-only');
    expect(msg2.parts[0].details).toEqual([{ type: 'redacted', data: 'only-redacted' }]);
    expect(msg2.parts[0].signature).toBe('sig-only');
  });

  it('mergeServerToolResults & lookupStepAck cover extra items without toolCallId and non-matching acks', () => {
    const merged = mergeServerToolResults(
      [{ toolCallId: 'a', val: 1 }],
      [{ toolCallId: 'a', extra: 2 }, { extraRaw: true }],
    );
    expect(merged).toEqual([
      { toolCallId: 'a', val: 1, extra: 2 },
      { toolCallId: 'extraRaw', result: true },
    ]);
    expect(mergeServerToolResults([], [{ toolCallId: 'b' }])).toEqual([{ toolCallId: 'b' }]);
    expect(mergeServerToolResults([{ toolCallId: 'b' }], [])).toEqual([{ toolCallId: 'b' }]);

    expect(lookupStepAck(undefined, 'step_1', 1)).toBeUndefined();
    expect(lookupStepAck({ step_2: { ok: true } }, 'step_2', 1)).toEqual({ ok: true });
    expect(lookupStepAck({ step_3: { ok: true } }, 3, 1)).toEqual({ ok: true });
    expect(lookupStepAck({ step_1: { ok: true } }, 'not-a-step', 1)).toBeUndefined();
    expect(parseCanonicalStepNumber('step_4')).toBe(4);
    expect(formatStepAckKey(4)).toBe('step_4');
  });

  it('stableJsonSerialize, normalizeToolsForAiSdk, filterWriteToolsForRegenerate, buildToolExecutionContext, normalizeEndpoint', () => {
    expect(stableJsonSerialize([1, { b: 2, a: 1 }, null])).toBe('[1,{"a":1,"b":2},null]');
    expect(normalizeToolsForAiSdk(undefined)).toBeUndefined();
    expect(
      normalizeToolsForAiSdk({
        t1: { parameters: { type: 'object', properties: { x: { type: 'string' } } } },
        t2: { parameters: { type: 'object', properties: { y: { type: 'number' } } } },
      }),
    ).toBeDefined();

    const filtered = filterWriteToolsForRegenerate(
      { readTool: { executionMode: ExecutionMode.AUTONOMOUS }, writeTool: { isWriteOperation: true } },
    );
    expect(filtered).toEqual({ readTool: { executionMode: ExecutionMode.AUTONOMOUS } });
    expect(filterWriteToolsForRegenerate(undefined as any)).toEqual({});

    const execCtx = buildToolExecutionContext({ user: { tenantId: 't1', userId: 'u1' } }, 'task_1');
    expect(execCtx.tenantId).toBe('t1');
    expect(normalizeEndpoint('/api/v1/chat/')).toBe('api/v1/chat');
    expect(normalizeToolResultsList([{ toolCallId: '1' }])).toEqual([{ toolCallId: '1' }]);
    expect(normalizeToolResultsList({ a: { result: 1 } })).toEqual([{ toolCallId: 'a', result: { result: 1 } }]);
    expect(normalizeToolResultsList(null)).toEqual([]);
  });

  it('DefaultAiAgentModelFactory createModel handles __think mock mode & resolveStructuredOutputSpec', async () => {
    const factory = new DefaultAiAgentModelFactory({ defaultModelId: 'gpt-4o' });
    const thinkModel = await factory.createModel({ prompt: 'mock:think' }, {});
    const streamRes = await thinkModel.doStream({
      inputFormat: 'prompt',
      mode: { type: 'regular' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: '__think' }] }],
    });
    const reader = streamRes.stream.getReader();
    const chunks: any[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(chunks.some((c) => c.type === 'text-delta' && String(c.delta ?? c.textDelta).includes('<think>'))).toBe(true);

    expect(resolveStructuredOutputSpec({ response_format: { type: 'json_object' } })).toBeTruthy();
    expect(buildStructuredOutputOptions({ response_format: { type: 'json_object' } })).toBeDefined();
  });
});
