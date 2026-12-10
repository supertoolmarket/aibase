import { describe, it, expect } from 'vitest';
import type {
  AgentExitReason,
  AgentToolCallRecord,
  AgentStepResult,
  AgentLoopOptions,
  AgentLoopDecision,
  AgentTaskSnapshot,
} from '../../src';

describe('agent-loop-contracts (CT-01)', () => {
  it('CT-01: AgentExitReason 11 种枚举与快照契约保真', () => {
    const reasons: AgentExitReason[] = [
      'natural_finish',
      'user_abort',
      'force_settle_success',
      'hitl_denied',
      'terminal_tool_called',
      'circuit_breaker_loop',
      'timeout_exceeded',
      'token_budget_exceeded',
      'max_steps_exceeded',
      'quota_depleted',
      'error',
    ];

    expect(reasons).toHaveLength(11);

    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: 'task-1',
      status: 'COMPLETED' as any,
      snapshotSeq: 10,
      messages: [],
      isUsageAvailable: true,
      stepCount: 3,
      exitReason: 'force_settle_success',
      durationMs: 1250,
    };

    expect(snapshot.exitReason).toBe('force_settle_success');
    expect(snapshot.durationMs).toBe(1250);

    const toolRecord: AgentToolCallRecord = {
      toolCallId: 'call-1',
      toolName: 'query_user',
      args: { id: '1' },
      terminal: true,
      succeeded: true,
      isError: false,
    };

    expect(toolRecord.terminal).toBe(true);
    expect(toolRecord.succeeded).toBe(true);
  });
});
