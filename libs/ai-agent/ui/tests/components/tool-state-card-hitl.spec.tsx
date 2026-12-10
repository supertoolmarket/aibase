import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ErrorCode, ExecutionMode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import { ToolStateCard } from '../../src/components/ToolStateCard';
import { AiMessageList, type AiChatMessage } from '../../src/components/AiMessageList';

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
    expect(screen.getByText('提案 v1')).toBeDefined();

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

  it('异步批准失败时在卡片内部渲染 Alert 错误条并支持填写理由拒绝；支持票据过期提示与刷新', async () => {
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
        actionTicket="v1.expired"
        ticketExpiresAt={Date.now() - 5_000}
        proposalVersion={1}
        onApprove={onApprove}
        onReject={onReject}
        onRefreshTicket={onRefreshTicket}
      />,
    );

    expect(screen.getByText('审批票据已过期')).toBeDefined();

    // 点击批准触发异步拒绝 -> 卡片内部 Alert 展示错误
    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      const alertEl = screen.getByTestId('hitl-card-error-alert');
      expect(alertEl.textContent).toContain('审批票据已失效或被占用');
    });

    // 刷新票据
    fireEvent.click(screen.getByTestId('hitl-refresh-ticket-btn'));
    await waitFor(() => {
      expect(onRefreshTicket).toHaveBeenCalledTimes(1);
    });

    // 输入拒绝原因并拒绝
    const reasonInput = screen.getByTestId('hitl-reject-reason-input');
    fireEvent.change(reasonInput, { target: { value: '收件人不对' } });
    fireEvent.click(screen.getByTestId('hitl-reject-btn'));

    await waitFor(() => {
      expect(onReject).toHaveBeenCalledWith('收件人不对');
    });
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

    expect(screen.getByText('已拒绝')).toBeDefined();
    expect(screen.getByText('拒绝原因：暂由本人处理')).toBeDefined();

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

    expect(screen.getByText('待审批确认')).toBeDefined();
    expect(screen.getByText('已拒绝')).toBeDefined();

    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      expect(onApproveTool).toHaveBeenCalledWith({
        toolCallId: 'call_msg_1',
        actionTicket: 'v1.msg_ticket',
        modifiedArgs: { taskId: 'bpmn_9', targetUserId: 'un_wangwu' },
      });
    });
  });
});
