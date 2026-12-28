import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ErrorCode, ExecutionMode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import { ToolStateCard } from '../../src/components/ToolStateCard';
import { AiMessageList, type AiChatMessage } from '../../src/components/AiMessageList';
import { AgentChatPanel } from '../../src/components/AgentChatPanel';

describe('M13 ToolStateCard & AiMessageList HITL 交互测试 (TC-M13-UI-001)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('支持待审批工具的内联参数微调并携修改后参数调用 onApprove', async () => {
    const onApprove = vi.fn().mockResolvedValue(undefined);
    const onReject = vi.fn();

    render(
      <ToolStateCard
        toolCallId="call_transfer_1"
        toolName="approval_transfer_task"
        executionMode={ExecutionMode.HITL_CONFIRM}
        status={TaskStatus.WAITING_APPROVAL}
        args={{ taskId: 'bpmn_100', targetUserId: 'un_lisi', reason: '休假转办' }}
        actionTicket="v1.ticket_abc"
        ticketExpiresAt={Date.now() + 120_000}
        proposalVersion={1}
        onApprove={onApprove}
        onReject={onReject}
      />,
    );

    expect(screen.getByText('转办审批任务')).toBeDefined();
    expect(screen.queryByText('提案 v1')).toBeNull();
    expect(screen.queryByTestId('hitl-reject-reason-input')).toBeNull();
    expect(screen.queryByTestId('hitl-refresh-ticket-btn')).toBeNull();

    // 展开内联参数编辑
    fireEvent.click(screen.getByTestId('hitl-edit-args-btn'));

    const targetInput = screen.getByTestId('hitl-arg-input-targetUserId') as HTMLInputElement;
    fireEvent.change(targetInput, { target: { value: 'un_zhaoliu' } });

    fireEvent.click(screen.getByTestId('hitl-approve-btn'));

    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledTimes(1);
    });
    expect(onApprove).toHaveBeenCalledWith({
      taskId: 'bpmn_100',
      targetUserId: 'un_zhaoliu',
      reason: '休假转办',
    });
  });

  it('异步批准失败时在卡片内部渲染 Alert 错误条并支持填写理由拒绝与主动刷新票据', async () => {
    const onApprove = vi.fn().mockRejectedValueOnce(new Error('审批票据已失效或被占用'));
    const onReject = vi.fn().mockResolvedValue(undefined);
    const onRefreshTicket = vi.fn().mockResolvedValue({
      actionTicket: 'v1.ticket_v2',
      ticketExpiresAt: Date.now() + 120_000,
      proposalVersion: 2,
      args: { taskId: 'bpmn_100', targetUserId: 'un_lisi' },
    });

    render(
      <ToolStateCard
        toolCallId="call_transfer_2"
        toolName="approval_transfer_task"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ taskId: 'bpmn_100', targetUserId: 'un_lisi' }}
        actionTicket="v1.active"
        ticketExpiresAt={Date.now() + 120_000}
        proposalVersion={1}
        onApprove={onApprove}
        onReject={onReject}
        onRefreshTicket={onRefreshTicket}
      />,
    );

    // 点击批准触发异步拒绝 -> 卡片内部 Alert 展示错误，并按需显现刷新票据按钮
    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      const alertEl = screen.getByTestId('hitl-card-error-alert');
      expect(alertEl.textContent).toContain('审批票据已失效或被占用');
    });

    // 上下文刷新票据按钮仅在票据异常时出现
    fireEvent.click(screen.getByTestId('hitl-refresh-ticket-btn'));
    await waitFor(() => {
      expect(onRefreshTicket).toHaveBeenCalledTimes(1);
    });

    // 点击取消触发 onReject(undefined)
    fireEvent.click(screen.getByTestId('hitl-reject-btn'));

    await waitFor(() => {
      expect(onReject).toHaveBeenCalledWith(undefined);
    });
  });

  it('automatically flips HITL card to expired state, hides dead controls, explains why, and triggers regenerate', () => {
    vi.useFakeTimers();
    try {
      const onRegenerate = vi.fn();
      const onApprove = vi.fn();
      const onReject = vi.fn();
      const onRefreshTicket = vi.fn();

      render(
        <ToolStateCard
          toolCallId="call_expiring_1"
          toolName="bpmn_start_process"
          toolLabel="发起审批流程"
          status={TaskStatus.WAITING_APPROVAL}
          args={{ processKeyOrId: 'leave_multi_form_demo' }}
          actionTicket="v1.expiring"
          ticketExpiresAt={Date.now() + 1_000}
          proposalVersion={1}
          onApprove={onApprove}
          onReject={onReject}
          onRefreshTicket={onRefreshTicket}
          onRegenerate={onRegenerate}
        />,
      );

      expect(screen.getByText('待确认')).toBeDefined();
      expect(screen.getByTestId('hitl-approve-btn')).toBeDefined();
      expect(screen.queryByTestId('hitl-expired-notice')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1_100);
      });

      expect(screen.getByTestId('hitl-expired-badge').textContent).toContain('已过期');
      expect(screen.getByTestId('hitl-expired-notice').textContent).toContain('确认已过期');
      expect(screen.getByTestId('hitl-expired-notice').textContent).toContain('系统未执行任何操作');
      expect(screen.queryByTestId('hitl-approve-btn')).toBeNull();
      expect(screen.queryByTestId('hitl-reject-btn')).toBeNull();
      expect(screen.queryByTestId('hitl-refresh-ticket-btn')).toBeNull();
      expect(screen.queryByTestId('hitl-edit-args-btn')).toBeNull();
      expect(screen.queryByTestId('hitl-reject-reason-input')).toBeNull();

      fireEvent.click(screen.getByTestId('hitl-regenerate-btn'));
      expect(onRegenerate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('transitions HITL card to expired notice when backend reports Task ... not found', async () => {
    const onApprove = vi.fn().mockRejectedValue(new Error('Task aisess_stale123 not found'));
    const onRegenerate = vi.fn();

    render(
      <ToolStateCard
        toolCallId="call_stale_1"
        toolName="bpmn_start_process"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ processKeyOrId: 'leave_multi_form_demo' }}
        actionTicket="v1.stale"
        ticketExpiresAt={Date.now() + 60_000}
        proposalVersion={1}
        onApprove={onApprove}
        onReject={vi.fn()}
        onRefreshTicket={vi.fn()}
        onRegenerate={onRegenerate}
      />,
    );

    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('hitl-expired-notice')).toBeDefined();
    });
    expect(screen.getByTestId('hitl-expired-badge').textContent).toContain('已过期');
    expect(screen.queryByTestId('hitl-approve-btn')).toBeNull();
    expect(screen.queryByTestId('hitl-refresh-ticket-btn')).toBeNull();
    expect(screen.getByTestId('hitl-regenerate-btn').textContent).toContain('重新生成确认表单');

    fireEvent.click(screen.getByTestId('hitl-regenerate-btn'));
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('正确渲染 tool-output-denied 已拒绝理由与 HUMAN_ONLY 仅限人工引导提示', () => {
    const { rerender } = render(
      <ToolStateCard
        toolName="approval_transfer_task"
        status={TaskStatus.REJECTED}
        result={{
          type: 'tool-output-denied',
          toolCallId: 'call_r1',
          toolName: 'approval_transfer_task',
          reason: '暂由本人处理',
        }}
      />,
    );

    expect(screen.getByText('已取消')).toBeDefined();
    expect(screen.getByText('取消原因：暂由本人处理')).toBeDefined();

    rerender(
      <ToolStateCard
        toolName="approval_force_terminate"
        status={TaskStatus.FAILED}
        errorMessage="该操作禁止由 AI 代理执行"
        result={{
          errorCode: ErrorCode.AI_HUMAN_ONLY_ACTION,
          manualActionGuide: '请前往审批监控台 -> 流程实例详情 -> 点击【终止流程】人工完成操作。',
        }}
      />,
    );

    expect(screen.getByTestId('human-only-guide-alert')).toBeDefined();
    expect(
      screen.getByText('请前往审批监控台 -> 流程实例详情 -> 点击【终止流程】人工完成操作。'),
    ).toBeDefined();
  });

  it('AiMessageList 自动识别 HITL 待审批工具与 tool-output-denied 并透传决策回调', async () => {
    const onApproveTool = vi.fn().mockResolvedValue(undefined);
    const onRejectTool = vi.fn().mockResolvedValue(undefined);
    const onRefreshToolTicket = vi.fn().mockResolvedValue(undefined);

    const messages: AiChatMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        content: '正在为您发起转办申请，请确认以下参数：',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_msg_1',
            toolName: 'approval_transfer_task',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: 'v1.msg_ticket',
            proposalVersion: 1,
            args: { taskId: 'bpmn_9', targetUserId: 'un_wangwu' },
          },
          {
            state: 'result',
            toolCallId: 'call_msg_2',
            toolName: 'approval_transfer_task',
            result: {
              type: 'tool-output-denied',
              toolCallId: 'call_msg_2',
              toolName: 'approval_transfer_task',
              reason: '历史拒绝测试',
            },
          },
        ],
      },
    ];

    render(
      <AiMessageList
        messages={messages}
        onApproveTool={onApproveTool}
        onRejectTool={onRejectTool}
        onRefreshToolTicket={onRefreshToolTicket}
      />,
    );

    expect(screen.getByText('待确认')).toBeDefined();
    expect(screen.getByText('已取消')).toBeDefined();

    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      expect(onApproveTool).toHaveBeenCalledWith({
        toolCallId: 'call_msg_1',
        actionTicket: 'v1.msg_ticket',
        modifiedArgs: { taskId: 'bpmn_9', targetUserId: 'un_wangwu' },
      });
    });
  });

  it('wires hitl-regenerate-btn in AiMessageList to onRegenerateMessage with disableWriteTools false', () => {
    const onRegenerateMessage = vi.fn();
    const messages: AiChatMessage[] = [
      {
        id: 'm-expired',
        role: 'assistant',
        content: '请确认以下参数：',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_expired_msg',
            toolName: 'bpmn_start_process',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: 'v1.old_ticket',
            ticketExpiresAt: Date.now() - 10_000,
            proposalVersion: 1,
            args: { processKeyOrId: 'leave_multi_form_demo' },
          },
        ],
      },
    ];

    render(
      <AiMessageList
        messages={messages}
        onApproveTool={vi.fn()}
        onRejectTool={vi.fn()}
        onRefreshToolTicket={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />,
    );

    expect(screen.getByTestId('hitl-expired-notice')).toBeDefined();
    expect(screen.queryByTestId('hitl-approve-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('hitl-regenerate-btn'));
    expect(onRegenerateMessage).toHaveBeenCalledWith({
      messageId: 'm-expired',
      disableWriteTools: false,
    });
  });

  it('sends a forward continuation prompt via onSend when clicking 重新生成确认表单 in AgentChatPanel', () => {
    const onSend = vi.fn();
    const onRegenerateMessage = vi.fn();
    const messages: AiChatMessage[] = [
      { id: 'u-1', role: 'user', content: '帮我请2天年假' },
      {
        id: 'm-expired',
        role: 'assistant',
        content: '请确认发起申请：',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_expired_panel',
            toolName: 'bpmn_start_process',
            toolLabel: '发起审批流程',
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: 'v1.old_ticket',
            ticketExpiresAt: Date.now() - 10_000,
            proposalVersion: 1,
            args: { processKeyOrId: 'leave_multi_form_demo' },
          },
        ],
      },
    ];

    render(
      <AgentChatPanel
        messages={messages}
        isLoading={false}
        onSend={onSend}
        onApproveTool={vi.fn()}
        onRejectTool={vi.fn()}
        onRefreshToolTicket={vi.fn()}
        onRegenerateMessage={onRegenerateMessage}
      />,
    );

    fireEvent.click(screen.getByTestId('hitl-regenerate-btn'));
    expect(onRegenerateMessage).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      '上一次「发起审批流程」的确认表单已过期，请基于当前信息重新生成一份新的确认表单。',
    );
  });
});
