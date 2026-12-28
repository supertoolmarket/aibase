import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import { ToolStateCard } from '../../src/components/ToolStateCard';

describe('ToolStateCard Component', () => {
  it('渲染待审批状态并触发 approve 和 reject 回调', () => {
    const handleApprove = vi.fn();
    const handleReject = vi.fn();

    render(
      <ToolStateCard
        toolName="bpm_batch_assign"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ processInstanceId: 'pi-123', targetUser: 'zhangsan' }}
        onApprove={handleApprove}
        onReject={handleReject}
      />,
    );

    expect(screen.getByText('bpm_batch_assign')).toBeDefined();
    expect(screen.getByText('待确认')).toBeDefined();
    expect(screen.getByText(/"processInstanceId": "pi-123"/)).toBeDefined();

    const approveButton = screen.getByRole('button', { name: '确认执行' });
    fireEvent.click(approveButton);
    expect(handleApprove).toHaveBeenCalledTimes(1);

    const rejectButton = screen.getByRole('button', { name: '取消' });
    fireEvent.click(rejectButton);
    expect(handleReject).toHaveBeenCalledTimes(1);
  });

  it('渲染执行中与完成状态', () => {
    const { rerender } = render(
      <ToolStateCard
        toolName="query_db"
        status="executing"
      />,
    );
    expect(screen.getByText('执行中')).toBeDefined();

    rerender(
      <ToolStateCard
        toolName="query_db"
        status={TaskStatus.COMPLETED}
        result={{ rowsCount: 5 }}
      />,
    );
    expect(screen.getByText('执行完成')).toBeDefined();
    expect(screen.getByText(/"rowsCount": 5/)).toBeDefined();
  });

  it('渲染错误与已拒绝状态', () => {
    const { rerender } = render(
      <ToolStateCard
        toolName="delete_user"
        status={TaskStatus.FAILED}
        errorMessage="权限校验不通过"
      />,
    );
    expect(screen.getByText('执行失败')).toBeDefined();
    expect(screen.getByText('权限校验不通过')).toBeDefined();

    rerender(
      <ToolStateCard
        toolName="delete_user"
        status={TaskStatus.REJECTED}
      />,
    );
    expect(screen.getByText('已取消')).toBeDefined();
  });

  it('renders native English labels for HITL and expired states when locale is en-US', () => {
    const { rerender } = render(
      <ToolStateCard
        toolName="bpmn_start_process"
        toolLabel="发起审批流程"
        locale="en-US"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ processKeyOrId: 'leave_multi_form_demo' }}
        onApprove={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByText('Server')).toBeDefined();
    expect(screen.getByText('Start Approval Process')).toBeDefined();
    expect(screen.getByText('Needs confirmation')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Confirm & Start' })).toBeDefined();
    expect(screen.queryByTestId('hitl-reject-reason-input')).toBeNull();
    expect(screen.queryByTestId('hitl-refresh-ticket-btn')).toBeNull();

    rerender(
      <ToolStateCard
        toolName="bpmn_start_process"
        locale="en-US"
        status={TaskStatus.WAITING_APPROVAL}
        ticketExpiresAt={Date.now() - 5_000}
        args={{ processKeyOrId: 'leave_multi_form_demo' }}
        onApprove={vi.fn()}
        onRegenerate={vi.fn()}
      />,
    );

    expect(screen.getByTestId('hitl-expired-badge').textContent).toContain('Expired');
    expect(screen.getByTestId('hitl-expired-notice').textContent).toContain('Confirmation expired');
    expect(screen.getByTestId('hitl-regenerate-btn').textContent).toContain('Regenerate confirmation');
  });

  it('精准区分前端动作与后端服务工具徽标与别名展示', () => {
    // 1. 后端服务默认推断 (如 todo_overview)
    const { rerender } = render(
      <ToolStateCard
        toolName="todo_overview"
        status="success"
      />,
    );
    expect(screen.getByTestId('tool-executor-server')).toBeDefined();
    expect(screen.getByText('后端服务')).toBeDefined();
    expect(screen.getByText('待办全貌统计')).toBeDefined();
    expect(screen.getByText('todo_overview')).toBeDefined();

    // 2. 前端动作默认推断 (如 ui_switch_tab)
    rerender(
      <ToolStateCard
        toolName="ui_switch_tab"
        status="success"
      />,
    );
    expect(screen.getByTestId('tool-executor-client')).toBeDefined();
    expect(screen.getByText('前端动作')).toBeDefined();
    expect(screen.getByText('切换标签页')).toBeDefined();

    // 3. 显式 executor 覆盖
    rerender(
      <ToolStateCard
        toolName="custom_tool"
        executor="client"
        toolLabel="自定义客户端操作"
        status="success"
      />,
    );
    expect(screen.getByTestId('tool-executor-client')).toBeDefined();
    expect(screen.getByText('自定义客户端操作')).toBeDefined();
  });

  it('支持 Copilot 风格折叠/展开交互与一键复制入参和结果', async () => {
    // Mock navigator.clipboard
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    render(
      <ToolStateCard
        toolName="todo_overview"
        status="success"
        args={{ lang: 'zh-CN' }}
        result={{ total: 41 }}
        defaultExpanded={false}
      />,
    );

    // 默认折叠时，入参和结果不在 DOM 中
    expect(screen.queryByText('调用入参')).toBeNull();
    expect(screen.queryByText('执行结果')).toBeNull();

    // 点击头部展开
    const headerBtn = screen.getByRole('button');
    fireEvent.click(headerBtn);

    // 展开后显示调用入参与执行结果
    expect(screen.getByText('调用入参')).toBeDefined();
    expect(screen.getByText('执行结果')).toBeDefined();
    expect(screen.getByText(/"lang": "zh-CN"/)).toBeDefined();
    expect(screen.getByText(/"total": 41/)).toBeDefined();

    // 点击复制入参
    const copyArgsBtn = screen.getByTitle('复制入参');
    fireEvent.click(copyArgsBtn);
    expect(writeText).toHaveBeenCalledWith(JSON.stringify({ lang: 'zh-CN' }, null, 2));

    // 点击复制结果
    const copyResultBtn = screen.getByTitle('复制结果');
    fireEvent.click(copyResultBtn);
    expect(writeText).toHaveBeenCalledWith(JSON.stringify({ total: 41 }, null, 2));

    // 切换展开全部 / 收起高度
    const expandBtn = screen.getByText('展开全部');
    fireEvent.click(expandBtn);
    expect(screen.getByText('收起高度')).toBeDefined();
    fireEvent.click(screen.getByText('收起高度'));
    expect(screen.getByText('展开全部')).toBeDefined();

    // 再次点击头部折叠
    fireEvent.click(headerBtn);
    expect(screen.queryByText('调用入参')).toBeNull();
  });

  it('支持字符串化入参与纯文本结果', () => {
    render(
      <ToolStateCard
        toolName="todo_query"
        status="success"
        args='{"keyword":"财务"}'
        result="OK"
      />,
    );
    expect(screen.getByText('{"keyword":"财务"}')).toBeDefined();
    expect(screen.getByText('OK')).toBeDefined();
  });

  it('renders copy-error and retry recovery controls on failed tool cards', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    const onRetry = vi.fn();

    render(
      <ToolStateCard
        toolName="todo_query"
        status={TaskStatus.FAILED}
        errorMessage="数据库连接超时"
        onRetry={onRetry}
      />,
    );

    expect(screen.getByTestId('tool-error-alert').textContent).toContain('数据库连接超时');
    fireEvent.click(screen.getByText('复制错误'));
    expect(writeText).toHaveBeenCalledWith('数据库连接超时');

    fireEvent.click(screen.getByTestId('tool-retry-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

