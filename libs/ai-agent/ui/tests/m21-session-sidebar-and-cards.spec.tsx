import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiSessionSummary, ApprovalActionCardPayload } from '@supertoolmarket/ai-agent-core';
import { AiSessionSidebar, groupSessionsByDate } from '../src/components/AiSessionSidebar';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { AiMessageList } from '../src/components/AiMessageList';

afterEach(() => {
  cleanup();
});

const now = new Date();
const todayIso = now.toISOString();
const yesterdayIso = new Date(
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 2 * 60 * 60 * 1000,
).toISOString();
const threeDaysAgoIso = new Date(
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 3 * 24 * 60 * 60 * 1000,
).toISOString();
const thirtyDaysAgoIso = new Date(
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 30 * 24 * 60 * 60 * 1000,
).toISOString();

const MOCK_SESSIONS: AiSessionSummary[] = [
  {
    id: 's-pinned',
    tenantId: 't1',
    userId: 'u1',
    title: '重要年度报销置顶',
    pinned: true,
    status: 'active',
    isArchived: false,
    lastSeq: 1,
    createdAt: thirtyDaysAgoIso,
    updatedAt: thirtyDaysAgoIso,
  },
  {
    id: 's-today',
    tenantId: 't1',
    userId: 'u1',
    title: '今日采购审批核查',
    pinned: false,
    status: 'active',
    isArchived: false,
    lastSeq: 1,
    createdAt: todayIso,
    updatedAt: todayIso,
  },
  {
    id: 's-yesterday',
    tenantId: 't1',
    userId: 'u1',
    title: '昨日出差费用咨询',
    pinned: false,
    status: 'active',
    isArchived: false,
    lastSeq: 1,
    createdAt: yesterdayIso,
    updatedAt: yesterdayIso,
  },
  {
    id: 's-7d',
    tenantId: 't1',
    userId: 'u1',
    title: '近7天合同审查',
    pinned: false,
    status: 'active',
    isArchived: false,
    lastSeq: 1,
    createdAt: threeDaysAgoIso,
    updatedAt: threeDaysAgoIso,
  },
  {
    id: 's-earlier',
    tenantId: 't1',
    userId: 'u1',
    title: '上月制度问询',
    pinned: false,
    status: 'active',
    isArchived: false,
    lastSeq: 1,
    createdAt: thirtyDaysAgoIso,
    updatedAt: thirtyDaysAgoIso,
  },
  {
    id: 's-archived',
    tenantId: 't1',
    userId: 'u1',
    title: '已归档历史办结单',
    pinned: false,
    status: 'active',
    isArchived: true,
    lastSeq: 1,
    createdAt: thirtyDaysAgoIso,
    updatedAt: thirtyDaysAgoIso,
  },
];

describe('M21 AiSessionSidebar 5段分组、搜索、归档与清空确认', () => {
  it('1. 应正确将活跃会话划分为 5 段分组（置顶/今天/昨天/近7天/更早）', () => {
    const activeOnly = MOCK_SESSIONS.filter((s) => !s.isArchived);
    const grouped = groupSessionsByDate(activeOnly);

    expect(grouped.pinned.map((s) => s.id)).toEqual(['s-pinned']);
    expect(grouped.today.map((s) => s.id)).toEqual(['s-today']);
    expect(grouped.yesterday.map((s) => s.id)).toEqual(['s-yesterday']);
    expect(grouped.previous7Days.map((s) => s.id)).toEqual(['s-7d']);
    expect(grouped.earlier.map((s) => s.id)).toEqual(['s-earlier']);
  });

  it('2. 应支持关键词即时搜索、活跃/已归档双视图切换及一键清空二次确认', async () => {
    const onClearSessions = vi.fn().mockResolvedValue(undefined);
    const onArchiveSession = vi.fn().mockResolvedValue(undefined);

    render(
      <AiSessionSidebar
        sessions={MOCK_SESSIONS}
        currentSessionId="s-today"
        onSelectSession={vi.fn()}
        onCreateSession={vi.fn()}
        onArchiveSession={onArchiveSession}
        onClearSessions={onClearSessions}
      />,
    );

    // 默认在活跃视图，不显示已归档会话
    expect(screen.getByText('今日采购审批核查')).toBeTruthy();
    expect(screen.queryByText('已归档历史办结单')).toBeNull();

    // 关键词搜索过滤
    const searchInput = screen.getByTestId('session-search-input');
    fireEvent.change(searchInput, { target: { value: '合同' } });
    expect(screen.getByText('近7天合同审查')).toBeTruthy();
    expect(screen.queryByText('今日采购审批核查')).toBeNull();

    // 清空搜索
    fireEvent.change(searchInput, { target: { value: '' } });

    // 切换至已归档视图
    fireEvent.click(screen.getByTestId('tab-archived-sessions'));
    expect(screen.getByText('已归档历史办结单')).toBeTruthy();
    expect(screen.queryByText('今日采购审批核查')).toBeNull();

    // 切回活跃视图并测试一键清空二次确认
    fireEvent.click(screen.getByTestId('tab-active-sessions'));
    fireEvent.click(screen.getByTestId('open-clear-all-dialog-btn'));
    expect(screen.getByTestId('clear-all-confirm-banner')).toBeTruthy();

    fireEvent.click(screen.getByTestId('confirm-clear-all-btn'));
    await waitFor(() => {
      expect(onClearSessions).toHaveBeenCalledTimes(1);
    });
  });

  it('3. quick-archive hover button supports archive/restore in zh-CN and en-US with archived count badge', async () => {
    const onSelectSession = vi.fn();
    const onArchiveSession = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <AiSessionSidebar
        sessions={MOCK_SESSIONS}
        currentSessionId="s-today"
        onSelectSession={onSelectSession}
        onCreateSession={vi.fn()}
        onArchiveSession={onArchiveSession}
        locale="zh-CN"
      />,
    );

    // Count badge displays archived count
    expect(screen.getByTestId('archived-sessions-count').textContent).toBe('1');

    // Quick archive active session in zh-CN without triggering select
    const quickArchiveBtn = screen.getByTestId('quick-archive-s-today');
    expect(quickArchiveBtn.getAttribute('aria-label')).toBe('归档会话');
    expect(quickArchiveBtn.getAttribute('title')).toBe('归档会话');
    fireEvent.click(quickArchiveBtn);
    await waitFor(() => {
      expect(onArchiveSession).toHaveBeenCalledWith('s-today', true);
    });
    expect(onSelectSession).not.toHaveBeenCalled();

    // Switch to archived tab and quick restore in zh-CN
    fireEvent.click(screen.getByTestId('tab-archived-sessions'));
    const quickRestoreBtn = screen.getByTestId('quick-archive-s-archived');
    expect(quickRestoreBtn.getAttribute('aria-label')).toBe('恢复会话');
    expect(quickRestoreBtn.getAttribute('title')).toBe('恢复会话');
    fireEvent.click(quickRestoreBtn);
    await waitFor(() => {
      expect(onArchiveSession).toHaveBeenCalledWith('s-archived', false);
    });

    // en-US labels for both archived and active items (including status === 'archived')
    rerender(
      <AiSessionSidebar
        sessions={[
          ...MOCK_SESSIONS,
          {
            id: 's-status-archived',
            tenantId: 't1',
            userId: 'u1',
            title: 'Status archived',
            pinned: false,
            status: 'archived',
            isArchived: false,
            lastSeq: 1,
            createdAt: thirtyDaysAgoIso,
            updatedAt: thirtyDaysAgoIso,
          },
        ]}
        currentSessionId="s-today"
        onSelectSession={onSelectSession}
        onCreateSession={vi.fn()}
        onArchiveSession={onArchiveSession}
        locale="en-US"
      />,
    );
    expect(screen.getByTestId('archived-sessions-count').textContent).toBe('2');
    const enRestoreBtn = screen.getByTestId('quick-archive-s-status-archived');
    expect(enRestoreBtn.getAttribute('aria-label')).toBe('Restore Conversation');
    expect(enRestoreBtn.getAttribute('title')).toBe('Restore Conversation');

    fireEvent.click(screen.getByTestId('tab-active-sessions'));
    const enArchiveBtn = screen.getByTestId('quick-archive-s-today');
    expect(enArchiveBtn.getAttribute('aria-label')).toBe('Archive Conversation');
    expect(enArchiveBtn.getAttribute('title')).toBe('Archive Conversation');

    // Badge hidden when there are no archived sessions
    rerender(
      <AiSessionSidebar
        sessions={MOCK_SESSIONS.filter((s) => !s.isArchived)}
        currentSessionId="s-today"
        onSelectSession={onSelectSession}
        onCreateSession={vi.fn()}
        locale="zh-CN"
      />,
    );
    expect(screen.queryByTestId('archived-sessions-count')).toBeNull();
    expect(screen.queryByTestId('quick-archive-s-today')).toBeNull();
  });

  it('4. AiAssistantWorkspace renders archived conversation banner and supports restore', async () => {
    const onArchiveSession = vi.fn().mockResolvedValue(undefined);
    const baseProps = {
      open: true,
      onOpenChange: vi.fn(),
      mode: 'sidebar' as const,
      onModeChange: vi.fn(),
      sessions: MOCK_SESSIONS,
      onSelectSession: vi.fn(),
      onCreateSession: vi.fn(),
      messages: [],
      enableKnowledgeBase: false,
      onToggleKnowledgeBase: vi.fn(),
      skills: [],
      renderChat: () => <div data-testid="chat-body" />,
    };

    const { rerender } = render(
      <AiAssistantWorkspace
        {...baseProps}
        currentSessionId="s-archived"
        onArchiveSession={onArchiveSession}
        locale="zh-CN"
      />,
    );
    expect(screen.getByTestId('archived-session-banner').textContent).toContain('当前会话已归档');
    fireEvent.click(screen.getByTestId('restore-archived-session-btn'));
    await waitFor(() => {
      expect(onArchiveSession).toHaveBeenCalledWith('s-archived', false);
    });

    // en-US without onArchiveSession hides restore button
    rerender(
      <AiAssistantWorkspace
        {...baseProps}
        sessions={[
          ...MOCK_SESSIONS,
          {
            id: 's-status-arch',
            tenantId: 't1',
            userId: 'u1',
            title: 'Archived by status',
            pinned: false,
            status: 'archived',
            isArchived: false,
            lastSeq: 1,
            createdAt: thirtyDaysAgoIso,
            updatedAt: thirtyDaysAgoIso,
          },
        ]}
        currentSessionId="s-status-arch"
        locale="en-US"
      />,
    );
    expect(screen.getByTestId('archived-session-banner').textContent).toContain(
      'This conversation is archived.',
    );
    expect(screen.queryByTestId('restore-archived-session-btn')).toBeNull();

    // Active session hides banner
    rerender(
      <AiAssistantWorkspace
        {...baseProps}
        currentSessionId="s-today"
        onArchiveSession={onArchiveSession}
        locale="zh-CN"
      />,
    );
    expect(screen.queryByTestId('archived-session-banner')).toBeNull();
  });
});

describe('M21 ApprovalActionCard 与消息流集成', () => {
  const MOCK_CARD_PAYLOAD: ApprovalActionCardPayload = {
    cardId: 'card-1024',
    variant: 'approval_decision',
    entityId: 'DOC-1024',
    title: '研发部门服务器采购申请',
    applicant: '李明',
    amount: 48000,
    version: 2,
    summary: '预算充足，符合 Q4 IT 设备采购标准。',
    suggestedComment: '同意采购，请走财务复核。',
    suggestedAction: 'approve',
    status: 'pending',
  };

  it('3. 应渲染审批详情并回传意见与乐观锁 baseVersion，同意后转为终态徽标', async () => {
    const onAction = vi.fn().mockResolvedValue({
      applied: true,
      conflict: false,
      currentVersion: 3,
      baseVersion: 2,
      conflicts: [],
    });

    render(<ApprovalActionCard payload={MOCK_CARD_PAYLOAD} onAction={onAction} />);

    expect(screen.getByText('研发部门服务器采购申请')).toBeTruthy();
    expect(screen.getByText('DOC-1024')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();

    // 修改意见并点击同意
    const textarea = screen.getByLabelText(/审批意见/i);
    fireEvent.change(textarea, { target: { value: '核准通过，尽快安排采购' } });
    fireEvent.click(screen.getByTestId('approve-action-btn'));

    await waitFor(() => {
      expect(onAction).toHaveBeenCalledWith(
        expect.objectContaining({
          cardId: 'card-1024',
          action: 'approve',
          comment: '核准通过，尽快安排采购',
          baseVersion: 2,
        }),
      );
      expect(screen.getByTestId('status-approved-badge')).toBeTruthy();
    });
  });

  it('4. 并发版本冲突时应高亮差异字段并展示「刷新最新数据」按钮', async () => {
    const onAction = vi.fn().mockResolvedValue({
      applied: false,
      conflict: true,
      currentVersion: 3,
      baseVersion: 2,
      conflicts: [
        { field: 'amount', localValue: 52000, incomingValue: 48000 },
      ],
    });

    render(<ApprovalActionCard payload={MOCK_CARD_PAYLOAD} onAction={onAction} />);
    fireEvent.click(screen.getByTestId('approve-action-btn'));

    await waitFor(() => {
      const alert = screen.getByTestId('concurrency-conflict-alert');
      expect(alert).toBeTruthy();
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent).toContain('amount:');
      expect(alert.textContent).toContain('52000');
      expect(screen.getByTestId('refresh-latest-data-btn')).toBeTruthy();
    });
  });

  it('5. AiMessageList 应识别 ui_card 注解并渲染 ApprovalActionCard', async () => {
    const onCardAction = vi.fn();
    render(
      <AiMessageList
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: '已为您调出单据信息，请确认审批：',
            annotations: [
              {
                type: 'ui_card',
                cardType: 'approval_action',
                payload: MOCK_CARD_PAYLOAD,
              },
            ],
          },
        ]}
        onCardAction={onCardAction}
      />,
    );

    expect(screen.getByTestId('approval-card-card-1024')).toBeTruthy();
    fireEvent.click(screen.getByTestId('reject-action-btn'));
    await waitFor(() => {
      expect(onCardAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'reject',
          baseVersion: 2,
        }),
      );
    });
  });

  it('6. 冲突态点击「刷新最新数据」应复位为 pending 可操作态，异常抛出时应展示 role="alert" 错误提示', async () => {
    const onAction = vi
      .fn()
      .mockResolvedValueOnce({
        applied: false,
        conflict: true,
        currentVersion: 3,
        baseVersion: 2,
        conflicts: [{ field: 'amount', localValue: 52000, incomingValue: 48000 }],
      })
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('审批服务网络异常'));

    render(<ApprovalActionCard payload={MOCK_CARD_PAYLOAD} onAction={onAction} />);

    // 1. 触发冲突
    fireEvent.click(screen.getByTestId('approve-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('concurrency-conflict-alert')).toBeTruthy();
    });

    // 2. 点击刷新，应复位为 pending 并隐藏冲突框
    fireEvent.click(screen.getByTestId('refresh-latest-data-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('concurrency-conflict-alert')).toBeNull();
      expect(screen.getByTestId('approve-action-btn')).toBeTruthy();
    });

    // 3. 再次提交抛出异常，应展示错误警示条
    fireEvent.click(screen.getByTestId('approve-action-btn'));
    await waitFor(() => {
      const errAlert = screen.getByTestId('card-action-error-alert');
      expect(errAlert.getAttribute('role')).toBe('alert');
      expect(errAlert.textContent).toContain('审批服务网络异常');
    });
  });
});
