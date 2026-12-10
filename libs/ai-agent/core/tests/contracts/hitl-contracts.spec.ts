import { describe, expect, it } from 'vitest';
import {
  ExecutionMode,
  isHumanOnlyMode,
  isToolOutputDenied,
  TaskStatus,
  type ActionTicketPayload,
  type TaskRecoveryContext,
  type ToolExecutionContext,
  type ToolExecutionMetadata,
} from '../../src';

describe('M13 Core HITL 契约与纯函数守卫测试 (TC-M13-CORE-001 ~ 002)', () => {
  it('【TC-M13-CORE-001】isToolOutputDenied 与 isHumanOnlyMode 纯函数守卫边界校验', () => {
    const standardDenied = {
      type: 'tool-output-denied',
      status: 'denied',
      approved: false,
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      reason: '暂不转办',
      timestamp: new Date().toISOString(),
    };
    expect(isToolOutputDenied(standardDenied)).toBe(true);
    expect(isToolOutputDenied({ status: 'denied' })).toBe(true);
    expect(isToolOutputDenied({ status: 'rejected' })).toBe(true);

    expect(isToolOutputDenied(null)).toBe(false);
    expect(isToolOutputDenied(undefined)).toBe(false);
    expect(isToolOutputDenied('denied')).toBe(false);
    expect(isToolOutputDenied({ ok: true })).toBe(false);
    expect(isToolOutputDenied({ isError: true, status: 'error', message: 'DB error' })).toBe(false);

    expect(isHumanOnlyMode(ExecutionMode.HUMAN_ONLY)).toBe(true);
    expect(isHumanOnlyMode(ExecutionMode.AUTONOMOUS)).toBe(false);
    expect(isHumanOnlyMode(ExecutionMode.HITL_CONFIRM)).toBe(false);
    expect(isHumanOnlyMode(undefined)).toBe(false);
  });

  it('【TC-M13-CORE-002】快照、恢复上下文与工具执行上下文 HITL 契约完备性校验', () => {
    const metadata: ToolExecutionMetadata = {
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      toolLabel: '转交待办审批任务',
      args: { taskId: 'task_1', assignee: 'xiaowang', comment: '代办' },
      executor: 'server',
      executionMode: ExecutionMode.HITL_CONFIRM,
      requiresApproval: true,
      actionTicket: 'at_v1.payload.sig',
      ticketExpiresAt: Date.now() + 300_000,
      proposalVersion: 2,
      status: 'WAITING_APPROVAL',
    };

    const recoveryCtx: TaskRecoveryContext = {
      lastAssistantMessageId: 'msg_1',
      model: 'deepseek-chat',
      streamEpoch: 1,
      pendingTools: [
        {
          toolCallId: 'tc_1',
          toolName: 'approval_transfer_task',
          toolLabel: '转交待办审批任务',
          args: { taskId: 'task_1', assignee: 'xiaowang', comment: '代办' },
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
          actionTicket: 'at_v1.payload.sig',
          ticketNonce: '0123456789abcdef0123456789abcdef',
          ticketExpiresAt: Date.now() + 300_000,
          proposalVersion: 2,
          argsHash: 'abc123',
        },
      ],
    };

    const execCtx: ToolExecutionContext = {
      tenantId: 'tnt_demo',
      userId: 'un_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      actionTicket: 'at_v1.payload.sig',
    };

    const ticketPayload: ActionTicketPayload = {
      v: 1,
      nonce: '0123456789abcdef0123456789abcdef',
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      argsHash: 'abc123',
      proposalVersion: 2,
      issuedAt: 1000,
      expiresAt: 301_000,
    };

    expect(metadata.status).toBe('WAITING_APPROVAL');
    expect(TaskStatus.WAITING_APPROVAL).toBe('waiting_approval');
    expect(TaskStatus.REJECTED).toBe('rejected');
    expect(recoveryCtx.pendingTools?.[0].proposalVersion).toBe(2);
    expect(execCtx.toolCallId).toBe('tc_1');
    expect(ticketPayload.v).toBe(1);
  });
});
