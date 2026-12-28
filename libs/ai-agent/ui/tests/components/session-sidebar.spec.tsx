import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import React from 'react';
import { ChatDrawer } from '../../src/drawer/ChatDrawer';
import { SessionSidebar, type AiSessionSummary } from '../../src/drawer/SessionSidebar';

describe('UI 侧边栏与交互测试 (TC-UI-001)', () => {
  // 锁定在正午 12:00，避免凌晨 00:00~04:00 运行时减小时数跨入昨天导致 Today 分组用例随机失败
  const now = new Date(2026, 10, 18, 12, 0, 0, 0);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  const mockSessions: AiSessionSummary[] = [
    // 2 个置顶会话
    {
      id: 'sess-pin-1',
      title: '财务季度对账工作流',
      isPinned: true,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 10).toISOString(),
    },
    {
      id: 'sess-pin-2',
      title: '差旅审批标准政策咨询',
      isPinned: true,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 30).toISOString(),
    },
    // 5 个今日会话
    {
      id: 'sess-today-1',
      title: '今日待办查询',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 5).toISOString(),
    },
    {
      id: 'sess-today-empty',
      title: '',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 15).toISOString(),
    },
    {
      id: 'sess-today-2',
      title: '请假申请预审',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60).toISOString(),
    },
    {
      id: 'sess-today-3',
      title: '考勤异常分析',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 120).toISOString(),
    },
    {
      id: 'sess-today-4',
      title: '发票报销规则',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 180).toISOString(),
    },
    {
      id: 'sess-today-5',
      title: '组织架构变动通知',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 240).toISOString(),
    },
    // 2 个前 7 天会话 (3 天前)
    {
      id: 'sess-7d-1',
      title: '前几天的招聘审批',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 3).toISOString(),
    },
    {
      id: 'sess-7d-2',
      title: '团队周报汇总分析',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 4).toISOString(),
    },
    // 3 个更早会话 (30 天前)
    {
      id: 'sess-early-1',
      title: '上月绩效评估汇总',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 30).toISOString(),
    },
    {
      id: 'sess-early-2',
      title: '年度预算草案核对',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 40).toISOString(),
    },
    {
      id: 'sess-early-3',
      title: '采购供应商入库审批',
      isPinned: false,
      updatedAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 50).toISOString(),
    },
  ];

  it('【TC-UI-001】侧边栏置顶分区、普通历史与折叠交互', () => {
    const handleSelectSession = vi.fn();
    const handleCreateSession = vi.fn();
    const handleRenameSession = vi.fn();
    const handleTogglePinSession = vi.fn();
    const handleDeleteSession = vi.fn();

    // 1. 渲染 ChatDrawer
    render(
      <ChatDrawer
        open={true}
        onOpenChange={() => {}}
        showSessionSidebar={true}
        sessions={mockSessions}
        currentSessionId="sess-today-1"
        onSelectSession={handleSelectSession}
        onCreateSession={handleCreateSession}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
        onDeleteSession={handleDeleteSession}
      >
        <div data-testid="chat-content">聊天主区域</div>
      </ChatDrawer>
    );

    // 2. 点击左上角“历史会话”侧栏展开按钮
    const toggleButton = screen.getByRole('button', { name: '历史会话' });
    expect(toggleButton).toBeDefined();

    // 初始折叠
    expect(screen.queryByTestId('session-sidebar')).toBeNull();

    // 点击展开
    fireEvent.click(toggleButton);

    // 3. 断言侧边栏平滑展开，包含“置顶对话”与“今天”/“更早”独立分区
    const sidebar = screen.getByTestId('session-sidebar');
    expect(sidebar).toBeDefined();

    expect(screen.getByText('置顶对话')).toBeDefined();
    expect(screen.getByText('今天')).toBeDefined();
    expect(screen.getByText('更早')).toBeDefined();

    // 4. 断言置顶项带有 📌 标识 (Pin 图标 aria-label)
    const pinIcons = screen.getAllByLabelText('置顶');
    expect(pinIcons.length).toBeGreaterThanOrEqual(2);

    // 5. 点击“新建对话”触发空会话创建回调
    const createBtn = screen.getByRole('button', { name: /新建对话|New Chat/i });
    fireEvent.click(createBtn);
    expect(handleCreateSession).toHaveBeenCalled();

    // 6. 点击会话项触发 onSelectSession 回调
    const sessionItem = screen.getByTestId('session-item-sess-today-2');
    fireEvent.click(sessionItem);
    expect(handleSelectSession).toHaveBeenCalledWith('sess-today-2');
  });

  it('单条会话悬浮操作菜单支持重命名、切换置顶与删除二次确认', async () => {
    const handleRenameSession = vi.fn();
    const handleTogglePinSession = vi.fn();
    const handleDeleteSession = vi.fn();

    render(
      <SessionSidebar
        sessions={mockSessions}
        currentSessionId="sess-today-1"
        onSelectSession={() => {}}
        onCreateSession={() => {}}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
        onDeleteSession={handleDeleteSession}
      />
    );

    // 1. 查找 sess-today-1 的操作菜单按钮
    const menuButtons = screen.getAllByRole('button', { name: '会话操作菜单' });
    expect(menuButtons.length).toBeGreaterThan(0);

    // 打开第一个操作菜单
    fireEvent.click(menuButtons[0]);

    // 验证下拉浮层菜单展示
    expect(screen.getByText('重命名')).toBeDefined();
    expect(screen.getByText('删除对话')).toBeDefined();

    // 2. 测试切换置顶 (第一个是置顶会话，所以应展示取消置顶)
    const pinToggleBtn = screen.getByText('取消置顶');
    fireEvent.click(pinToggleBtn);
    expect(handleTogglePinSession).toHaveBeenCalledWith('sess-pin-1', false);

    // 3. 打开第二个菜单测试重命名
    fireEvent.click(menuButtons[1]);
    const renameBtn = screen.getByText('重命名');
    fireEvent.click(renameBtn);

    const input = screen.getByLabelText('编辑会话标题');
    fireEvent.change(input, { target: { value: '修改后的标题' } });
    const confirmRenameBtn = screen.getByLabelText('确认重命名');
    fireEvent.click(confirmRenameBtn);
    expect(handleRenameSession).toHaveBeenCalledWith('sess-pin-2', '修改后的标题');
    await waitFor(() => {
      expect(screen.queryByLabelText('编辑会话标题')).toBeNull();
    });

    // 4. 打开第三个菜单测试删除确认与取消
    fireEvent.click(menuButtons[2]);
    const deleteBtn = screen.getByText('删除对话');
    fireEvent.click(deleteBtn);

    // 验证展示二次确认提示并点击取消
    expect(screen.getByText('确认删除此对话？')).toBeDefined();
    const cancelDelBtn = screen.getByLabelText('取消删除');
    fireEvent.click(cancelDelBtn);
    expect(screen.queryByText('确认删除此对话？')).toBeNull();

    // 再次打开菜单并确认删除
    fireEvent.click(menuButtons[2]);
    fireEvent.click(screen.getByText('删除对话'));
    const confirmDelBtn = screen.getByLabelText('确认删除');
    fireEvent.click(confirmDelBtn);
    expect(handleDeleteSession).toHaveBeenCalledWith('sess-today-1');

    // 5. 测试非置顶项置顶操作与重命名取消 (Escape & 取消按钮)
    const itemToday2 = screen.getByTestId('session-item-sess-today-2');
    const menuBtnToday2 = within(itemToday2).getByRole('button', { name: '会话操作菜单' });
    fireEvent.click(menuBtnToday2);
    const pinAddBtn = screen.getByText('置顶');
    fireEvent.click(pinAddBtn);
    expect(handleTogglePinSession).toHaveBeenCalledWith('sess-today-2', true);

    // 打开重命名并按 Escape 取消
    const itemToday3 = screen.getByTestId('session-item-sess-today-3');
    const menuBtnToday3 = within(itemToday3).getByRole('button', { name: '会话操作菜单' });
    fireEvent.click(menuBtnToday3);
    fireEvent.click(screen.getByText('重命名'));
    const escInput = screen.getByLabelText('编辑会话标题');
    fireEvent.keyDown(escInput, { key: 'Escape' });
    expect(screen.queryByLabelText('编辑会话标题')).toBeNull();

    // 重新获取取消后的新 DOM 节点并按 Enter 提交
    const itemToday3Refreshed = screen.getByTestId('session-item-sess-today-3');
    const menuBtnToday3Refreshed = within(itemToday3Refreshed).getByRole('button', { name: '会话操作菜单' });
    fireEvent.click(menuBtnToday3Refreshed);
    fireEvent.click(screen.getByText('重命名'));
    const enterInput = screen.getByLabelText('编辑会话标题');
    fireEvent.change(enterInput, { target: { value: '回车确认标题' } });
    fireEvent.keyDown(enterInput, { key: 'Enter' });
    expect(handleRenameSession).toHaveBeenCalledWith('sess-today-3', '回车确认标题');
    await waitFor(() => {
      expect(screen.queryByLabelText('编辑会话标题')).toBeNull();
    });

    // 打开重命名并点击 X 按钮取消
    const itemToday4 = screen.getByTestId('session-item-sess-today-4');
    const menuBtnToday4 = within(itemToday4).getByRole('button', { name: '会话操作菜单' });
    fireEvent.click(menuBtnToday4);
    fireEvent.click(screen.getByText('重命名'));
    const cancelRenameBtn = screen.getByLabelText('取消重命名');
    fireEvent.click(cancelRenameBtn);
    expect(screen.queryByLabelText('编辑会话标题')).toBeNull();
  });

  it('空会话列表友好展示暂无历史对话占位', () => {
    render(
      <SessionSidebar
        sessions={[]}
        onSelectSession={() => {}}
        onCreateSession={() => {}}
      />
    );
    expect(screen.getByText('暂无历史对话')).toBeDefined();
  });

  it('英文模式 (locale="en-US") 正确渲染国际化文本与操作', () => {
    const handleRename = vi.fn();
    const handleDelete = vi.fn();

    const { rerender } = render(
      <SessionSidebar
        sessions={mockSessions}
        locale="en-US"
        onSelectSession={() => {}}
        onCreateSession={() => {}}
        onRenameSession={handleRename}
        onDeleteSession={handleDelete}
      />
    );

    expect(screen.getAllByText('New Chat').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Pinned')).toBeDefined();
    expect(screen.getByText('Today')).toBeDefined();
    expect(screen.getByText('Previous 7 Days')).toBeDefined();
    expect(screen.getByText('Earlier')).toBeDefined();

    // 空列表英文展示
    rerender(
      <SessionSidebar
        sessions={[]}
        locale="en-US"
        onSelectSession={() => {}}
        onCreateSession={() => {}}
      />
    );
    expect(screen.getByText('No history sessions')).toBeDefined();
  });

  it('ChatDrawer 支持全屏与受控侧边栏展开状态', () => {
    const handleSidebarOpenChange = vi.fn();

    const { rerender } = render(
      <ChatDrawer
        open={true}
        onOpenChange={() => {}}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        onSessionSidebarOpenChange={handleSidebarOpenChange}
        sessions={mockSessions}
        mode="drawer"
      >
        <div>Drawer Body</div>
      </ChatDrawer>
    );

    expect(screen.getByTestId('session-sidebar')).toBeDefined();
    const historyBtn = screen.getByRole('button', { name: '历史会话' });
    fireEvent.click(historyBtn);
    expect(handleSidebarOpenChange).toHaveBeenCalledWith(false);

    // 全屏模式带有侧边栏展开
    rerender(
      <ChatDrawer
        open={true}
        onOpenChange={() => {}}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sessions={mockSessions}
        mode="fullscreen"
      >
        <div>Fullscreen Body</div>
      </ChatDrawer>
    );
    expect(screen.getByTestId('agent-fullscreen')).toBeDefined();
    expect(screen.getByTestId('session-sidebar')).toBeDefined();

    // 侧栏模式
    rerender(
      <ChatDrawer
        open={true}
        onOpenChange={() => {}}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sessions={mockSessions}
        mode="sidebar"
      >
        <div>Sidebar Body</div>
      </ChatDrawer>
    );
    expect(screen.getByTestId('session-sidebar')).toBeDefined();
  });

  it('auto-collapses session sidebar when clicking outside while keeping inside clicks open', () => {
    const onSidebarOpenChange = vi.fn();
    render(
      <div>
        <div data-testid="outside-page">Outside Page</div>
        <ChatDrawer
          open={true}
          onOpenChange={() => {}}
          showSessionSidebar={true}
          onSessionSidebarOpenChange={onSidebarOpenChange}
          sessions={mockSessions}
          mode="sidebar"
        >
          <div data-testid="chat-body">Chat Body</div>
        </ChatDrawer>
      </div>,
    );

    const toggleBtn = screen.getByRole('button', { name: '历史会话' });
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('session-sidebar')).toBeDefined();
    expect(onSidebarOpenChange).toHaveBeenLastCalledWith(true);

    // Clicking inside the sidebar keeps it open
    fireEvent.mouseDown(screen.getByTestId('session-sidebar'));
    expect(screen.getByTestId('session-sidebar')).toBeDefined();
    expect(onSidebarOpenChange).toHaveBeenCalledTimes(1);

    // Clicking outside the sidebar collapses it
    fireEvent.mouseDown(screen.getByTestId('chat-body'));
    expect(screen.queryByTestId('session-sidebar')).toBeNull();
    expect(onSidebarOpenChange).toHaveBeenLastCalledWith(false);

    // Re-open and click on host page outside drawer
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('session-sidebar')).toBeDefined();
    fireEvent.mouseDown(screen.getByTestId('outside-page'));
    expect(screen.queryByTestId('session-sidebar')).toBeNull();
  });
});
