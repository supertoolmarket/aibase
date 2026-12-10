import { describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { ErrorCode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import {
  runAdvanceLoopOrTerminate,
  runHandleToolCallsStepFinish,
} from '../../../src/controllers/gateway/gateway-continuation-hitl';

describe('gateway-continuation-hitl', () => {
  const makeBaseDeps = (overrides: Record<string, any> = {}) => ({
    logger: new Logger('TestContinuationHitl'),
    buildStorageContext: vi.fn(() => ({ tenantId: 't1', memberId: 'm1', accountId: 'a1' })),
    buildRecoveryContext: vi.fn(() => ({ streamEpoch: 1 })),
    buildMergedTools: vi.fn(() => ({ my_write: { isWriteOperation: true } })),
    collectExpectedClientToolIds: vi.fn((d) => d?.expectedClientToolIds || []),
    collectExpectedHitlToolIds: vi.fn((d) => d?.expectedHitlToolIds || []),
    finalizeTaskLifecycle: vi.fn().mockResolvedValue(undefined),
    persistAssistantProgress: vi.fn().mockResolvedValue(undefined),
    persistTaskCheckpoint: vi.fn().mockResolvedValue(undefined),
    persistTaskTransition: vi.fn().mockResolvedValue(undefined),
    appendGatewayEvent: vi.fn(),
    advanceLoopOrTerminate: vi.fn(),
    continueModelStep: vi.fn().mockResolvedValue(undefined),
    taskRegistry: { setTaskStatus: vi.fn() },
    runAbortManager: { pauseTimeout: vi.fn(), resumeTimeout: vi.fn() },
    aggregation: {
      getState: vi.fn(() => ({ status: TaskStatus.RUNNING })),
      completeServerToolsAndJoin: vi.fn(() => ({ cancelled: false, allReady: true, aggregatedResults: {} })),
      completeClientToolsAndJoin: vi.fn(() => ({ joined: true, cancelled: false, aggregatedResults: {} })),
    },
    ...overrides,
  });

  it('runAdvanceLoopOrTerminate triggers sagasCoordinator COMPENSATED, ESCALATED_TO_FALLBACK, and executeFallbackBlock', async () => {
    for (const scenario of ['COMPENSATED', 'ESCALATED_TO_FALLBACK', 'NO_SAGA'] as const) {
      const record: any = {
        data: {
          stepCount: 1,
          effectiveSessionId: 's1',
          stepServerResults: [{ toolCallId: 'tc1', toolName: 'my_write', result: { isError: true, message: 'boom' } }],
        },
      };
      const sagasCoordinator =
        scenario === 'NO_SAGA'
          ? undefined
          : {
              compensateTask: vi.fn().mockResolvedValue({
                outcome: scenario,
                fallbackChunk: scenario === 'ESCALATED_TO_FALLBACK' ? { type: 'fb', payload: {} } : undefined,
              }),
            };
      const taskFallbackService = {
        hasCompletedWriteOperations: vi.fn().mockResolvedValue(1),
        classifyError: vi.fn(() => ({
          shouldTriggerFallback: true,
          errorCode: ErrorCode.AI_TOOL_EXECUTION_FAILED,
          errorMessage: 'boom',
        })),
        executeFallbackBlock: vi.fn().mockResolvedValue({ skipped: false, chunk: { type: 'fb_exec', payload: {} } }),
      };
      const deps = makeBaseDeps({ sagasCoordinator, taskFallbackService });

      await runAdvanceLoopOrTerminate(deps, 'task_fb', record, {} as any, { sessionId: 's1' }, {});
      expect(deps.finalizeTaskLifecycle).toHaveBeenCalledWith(
        'task_fb',
        record,
        expect.objectContaining({ status: TaskStatus.FAILED, exitReason: 'error' }),
      );
      expect(record.data.pendingFallbackChunk).toBeDefined();
    }
  });

  it('runAdvanceLoopOrTerminate handles loopController terminate (hitl_denied, terminal_tool_called, failed), force_settle, and continueModelStep rejection', async () => {
    for (const exitReason of ['hitl_denied', 'terminal_tool_called', 'circuit_breaker'] as const) {
      const record: any = {
        data: {
          stepCount: 1,
          messages: [],
          loopSession: {},
          stepServerResults: [{ toolCallId: 'tc1', toolName: 't1', result: { ok: true } }],
        },
      };
      const deps = makeBaseDeps({
        loopController: {
          evaluateStepOutcome: vi.fn().mockResolvedValue({ allowed: false, action: 'terminate', exitReason }),
        },
      });
      await runAdvanceLoopOrTerminate(deps, 't_term', record, {} as any, {}, {});
      const expectedStatus =
        exitReason === 'terminal_tool_called'
          ? TaskStatus.COMPLETED
          : exitReason === 'hitl_denied'
          ? TaskStatus.REJECTED
          : TaskStatus.FAILED;
      expect(deps.finalizeTaskLifecycle).toHaveBeenCalledWith(
        't_term',
        record,
        expect.objectContaining({ status: expectedStatus, exitReason }),
      );
    }

    const recordForce: any = {
      data: {
        stepCount: 1,
        messages: [],
        loopSession: {},
        stepServerResults: [{ toolCallId: 'tc1', toolName: 't1', result: { ok: true } }],
      },
    };
    const depsForce = makeBaseDeps({
      loopController: {
        evaluateStepOutcome: vi.fn().mockResolvedValue({ allowed: true, action: 'force_settle' }),
      },
      continueModelStep: vi.fn().mockRejectedValue(new Error('continue fail')),
    });
    await runAdvanceLoopOrTerminate(depsForce, 't_force', recordForce, {} as any, {}, {});
    await new Promise((r) => setTimeout(r, 10));
    expect(recordForce.data.forceSettle).toBe(true);
    expect(depsForce.finalizeTaskLifecycle).toHaveBeenCalledWith(
      't_force',
      recordForce,
      expect.objectContaining({ status: TaskStatus.FAILED, exitReason: 'error' }),
    );
  });

  it('runHandleToolCallsStepFinish covers HITL waiting audit, CANCELLED guard, WAITING_INPUT checkpoint, and serverJoin checkpoint', async () => {
    // 1. HITL uncollected -> audit + pauseTimeout
    const depsHitl = makeBaseDeps({
      aiAuditService: { recordBestEffort: vi.fn().mockResolvedValue(undefined) },
    });
    const recHitl: any = { data: { expectedHitlToolIds: ['h1'], receivedHitlResults: {} } };
    await runHandleToolCallsStepFinish(depsHitl, 't_hitl', recHitl, {} as any, {});
    expect(depsHitl.appendGatewayEvent).toHaveBeenCalled();
    expect(depsHitl.aiAuditService.recordBestEffort).toHaveBeenCalled();

    // 2. HITL cancelled short-circuit
    const depsCancel = makeBaseDeps({
      aggregation: { getState: vi.fn(() => ({ status: TaskStatus.CANCELLED })) },
    });
    await runHandleToolCallsStepFinish(depsCancel, 't_cancel', { data: { expectedHitlToolIds: ['h1'], receivedHitlResults: {} } }, {} as any, {});
    expect(depsCancel.runAbortManager.pauseTimeout).not.toHaveBeenCalled();

    // 3. Client tools uncollected with taskStorage -> persistTaskCheckpoint + persistTaskTransition(WAITING_INPUT)
    const depsClientWait = makeBaseDeps({ taskStorage: {} });
    await runHandleToolCallsStepFinish(
      depsClientWait,
      't_cli_wait',
      { data: { expectedClientToolIds: ['c1'], receivedClientResults: {}, stepCount: 2 } },
      {} as any,
      {},
    );
    expect(depsClientWait.persistTaskCheckpoint).toHaveBeenCalled();
    expect(depsClientWait.persistTaskTransition).toHaveBeenCalledWith(
      expect.anything(),
      't_cli_wait',
      [TaskStatus.RUNNING],
      TaskStatus.WAITING_INPUT,
      expect.anything(),
      expect.anything(),
    );

    // 4. Client tools all collected with taskStorage -> persistTaskCheckpoint + advanceLoopOrTerminate
    const depsClientDone = makeBaseDeps({ taskStorage: {} });
    await runHandleToolCallsStepFinish(
      depsClientDone,
      't_cli_done',
      { data: { expectedClientToolIds: ['c1'], receivedClientResults: { c1: { ok: true } }, stepCount: 2 } },
      {} as any,
      {},
    );
    expect(depsClientDone.persistTaskCheckpoint).toHaveBeenCalled();
    expect(depsClientDone.advanceLoopOrTerminate).toHaveBeenCalled();

    // 5. Server-only tools with taskStorage -> persistTaskCheckpoint + advanceLoopOrTerminate
    const depsServer = makeBaseDeps({ taskStorage: {} });
    await runHandleToolCallsStepFinish(
      depsServer,
      't_srv',
      { data: { expectedClientToolIds: [], stepCount: 1 } },
      {} as any,
      {},
    );
    expect(depsServer.persistTaskCheckpoint).toHaveBeenCalled();
    expect(depsServer.advanceLoopOrTerminate).toHaveBeenCalled();
  });
});
