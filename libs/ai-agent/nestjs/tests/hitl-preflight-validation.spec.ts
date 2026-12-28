import { describe, expect, it, vi } from 'vitest';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import { runHandleToolCallsStepFinish } from '../src/controllers/gateway/gateway-continuation-hitl';

function createMockDeps(manifestMap: Record<string, any>) {
  const events: Array<{ seq: number; raw: string }> = [];
  const writtenFrames: Array<{ seq: number; raw: string }> = [];
  const auditEvents: any[] = [];
  let seq = 0;

  const deps = {
    serverToolRegistry: {
      getTool: (name: string) => manifestMap[name],
    },
    collectExpectedHitlToolIds: (data: any) => {
      if (!data) return [];
      const expected = data.expectedHitlToolIds ?? [];
      const pendingHitlIds = (data.pendingTools ?? [])
        .filter((pt: any) => pt?.requiresApproval === true && pt?.toolCallId)
        .map((pt: any) => pt.toolCallId);
      return Array.from(new Set([...expected, ...pendingHitlIds]));
    },
    collectExpectedClientToolIds: () => [],
    buildStorageContext: () => ({ tenantId: 't_demo', memberId: 'm_1' }),
    persistAssistantProgress: vi.fn(async () => {}),
    appendGatewayEvent: vi.fn((_taskId: string, raw: string) => {
      const frame = { seq: ++seq, raw };
      events.push(frame);
      return frame;
    }),
    aiAuditService: {
      recordBestEffort: vi.fn(async (_ctx: any, payload: any) => {
        auditEvents.push(payload);
      }),
    },
    runAbortManager: {
      pauseTimeout: vi.fn(),
    },
    aggregation: {
      getState: vi.fn(() => ({ status: TaskStatus.RUNNING })),
      completeServerToolsAndJoin: vi.fn((_taskId: string, serverResults: any[]) => ({
        joined: true,
        cancelled: false,
        aggregatedResults: { server: serverResults },
      })),
    },
    taskRegistry: {
      setTaskStatus: vi.fn(),
    },
    advanceLoopOrTerminate: vi.fn(),
    taskStorage: undefined,
    buildRecoveryContext: vi.fn(),
    persistTaskCheckpoint: vi.fn(),
    persistTaskTransition: vi.fn(),
  };

  const writeToRes = (frame: { seq: number; raw: string }) => {
    writtenFrames.push(frame);
  };

  return { deps, events, writtenFrames, auditEvents, writeToRes };
}

function createPendingRecord(args: Record<string, any> = { role: 'finance' }) {
  return {
    status: TaskStatus.RUNNING,
    data: {
      stepCount: 2,
      locale: 'zh-CN',
      effectiveSessionId: 'sess_1',
      initialContext: { tenantId: 't_demo', user: { membershipId: 'm_1' } },
      expectedHitlToolIds: ['tc_design_1'],
      pendingTools: [
        {
          toolCallId: 'tc_design_1',
          toolName: 'bpmn_design_process',
          args,
          executor: 'server',
          requiresApproval: true,
          actionTicket: 'ticket_abc',
          ticketExpiresAt: Date.now() + 60_000,
          proposalVersion: 1,
        },
      ],
      receivedHitlResults: {},
      stepServerResults: [],
      waitingApprovalLifecycleEmitted: false,
      messages: [
        {
          id: 'asst_1',
          role: 'assistant',
          content: '',
          toolInvocations: [
            {
              state: 'call',
              toolCallId: 'tc_design_1',
              toolName: 'bpmn_design_process',
              args,
              requiresApproval: true,
              actionTicket: 'ticket_abc',
              ticketExpiresAt: Date.now() + 60_000,
              proposalVersion: 1,
            },
          ],
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'call',
                toolCallId: 'tc_design_1',
                toolName: 'bpmn_design_process',
                args,
                requiresApproval: true,
                actionTicket: 'ticket_abc',
                ticketExpiresAt: Date.now() + 60_000,
                proposalVersion: 1,
              },
            },
          ],
        },
      ],
    },
  };
}

describe('HITL validateBeforeHitl pre-flight self-healing hook', () => {
  it('rejects invalid HITL proposal quietly and continues loop for model self-repair', async () => {
    const validateBeforeHitl = vi.fn(async () => ({
      valid: false,
      summary: 'Role "财务" not found in current tenant.',
      issues: [
        {
          code: 'ROLE_NOT_FOUND',
          path: 'steps[0].approver.roleNameOrId',
          message: 'Role "财务" not found in current tenant.',
          suggestion: 'Switch to user group finance_review.',
        },
      ],
    }));

    const { deps, events, writtenFrames, auditEvents, writeToRes } = createMockDeps({
      bpmn_design_process: { name: 'bpmn_design_process', validateBeforeHitl },
    });
    const record = createPendingRecord({ code: 'purchase_req' });

    await runHandleToolCallsStepFinish(deps, 'task_1', record, record.data.initialContext, {}, writeToRes);

    expect(validateBeforeHitl).toHaveBeenCalledTimes(1);
    expect(record.data.hitlPreflightRetries).toBe(1);
    expect(record.data.pendingTools).toHaveLength(0);
    expect(record.data.expectedHitlToolIds).toHaveLength(0);
    expect(record.data.waitingApprovalLifecycleEmitted).toBe(false);

    // Must NOT pause with WAITING_APPROVAL
    expect(deps.taskRegistry.setTaskStatus).toHaveBeenCalledWith('task_1', TaskStatus.RUNNING);
    expect(deps.advanceLoopOrTerminate).toHaveBeenCalledTimes(1);
    expect(deps.runAbortManager.pauseTimeout).not.toHaveBeenCalled();

    // Emitted tool result frame must stay quiet (no top-level error / isError / status: 'error')
    const toolResultEvent = events.find((e) => e.raw.startsWith('a:'));
    expect(toolResultEvent).toBeDefined();
    expect(writtenFrames.some((e) => e.raw.startsWith('a:'))).toBe(true);
    const payload = JSON.parse(toolResultEvent!.raw.slice(2));
    expect(payload.result.__hitlPreflightRejected).toBe(true);
    expect(payload.result.status).toBe('preflight_rejected');
    expect(payload.result.isError).toBeUndefined();
    expect(payload.result.error).toBeUndefined();
    expect(payload.result.issues[0].code).toBe('ROLE_NOT_FOUND');

    // Message invocation & part are transitioned to result with approval metadata stripped
    const inv = record.data.messages[0].toolInvocations[0];
    expect(inv.state).toBe('result');
    expect(inv.requiresApproval).toBeUndefined();
    expect(inv.actionTicket).toBeUndefined();
    expect(record.data.messages[0].parts[0].toolInvocation.state).toBe('result');
    expect(record.data.messages[0].parts[0].toolInvocation.actionTicket).toBeUndefined();

    expect(auditEvents[0]?.eventType).toBe('hitl_preflight_rejected');
  });

  it('pauses with WAITING_APPROVAL when validateBeforeHitl returns valid: true', async () => {
    const validateBeforeHitl = vi.fn(async () => ({ valid: true }));
    const { deps, events, writtenFrames, auditEvents, writeToRes } = createMockDeps({
      bpmn_design_process: { name: 'bpmn_design_process', validateBeforeHitl },
    });
    const record = createPendingRecord({ code: 'purchase_ok' });

    await runHandleToolCallsStepFinish(deps, 'task_2', record, record.data.initialContext, {}, writeToRes);

    expect(validateBeforeHitl).toHaveBeenCalledTimes(1);
    expect(record.data.waitingApprovalLifecycleEmitted).toBe(true);
    expect(deps.runAbortManager.pauseTimeout).toHaveBeenCalledWith('task_2');
    expect(deps.taskRegistry.setTaskStatus).toHaveBeenCalledWith(
      'task_2',
      TaskStatus.WAITING_APPROVAL,
    );
    expect(deps.advanceLoopOrTerminate).not.toHaveBeenCalled();

    const lifecycleEvent = events.find((e) => e.raw.startsWith('8:'));
    expect(lifecycleEvent).toBeDefined();
    expect(writtenFrames.some((e) => e.raw.startsWith('8:'))).toBe(true);
    expect(auditEvents[0]?.eventType).toBe('hitl_requested');
  });

  it('stops auto-retrying after MAX_HITL_PREFLIGHT_RETRIES (3) and pauses for human review', async () => {
    const validateBeforeHitl = vi.fn(async () => ({
      valid: false,
      summary: 'Still invalid',
      issues: [{ code: 'ROLE_NOT_FOUND', message: 'Still missing' }],
    }));
    const { deps, writeToRes } = createMockDeps({
      bpmn_design_process: { name: 'bpmn_design_process', validateBeforeHitl },
    });
    const record = createPendingRecord({ code: 'purchase_loop' });
    (record.data as any).hitlPreflightRetries = 3;

    await runHandleToolCallsStepFinish(deps, 'task_3', record, record.data.initialContext, {}, writeToRes);

    expect(validateBeforeHitl).not.toHaveBeenCalled();
    expect(deps.taskRegistry.setTaskStatus).toHaveBeenCalledWith(
      'task_3',
      TaskStatus.WAITING_APPROVAL,
    );
    expect(deps.advanceLoopOrTerminate).not.toHaveBeenCalled();
  });
});
