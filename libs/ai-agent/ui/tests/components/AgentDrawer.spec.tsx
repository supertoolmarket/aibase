import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { AgentDrawer } from '../../src/components/AgentDrawer';

describe('AgentDrawer Component (TC-UI-DRAWER-01)', () => {
  it('受控 open 属性准确切换渲染，点击关闭按钮触发 onOpenChange(false)', () => {
    const handleOpenChange = vi.fn();

    // 1. open=false: 不展示抽屉主体内容
    const { rerender } = render(
      <AgentDrawer open={false} onOpenChange={handleOpenChange}>
        <div data-testid="drawer-inner-content">AI 助手工作区</div>
      </AgentDrawer>,
    );
    expect(screen.queryByTestId('drawer-inner-content')).toBeNull();

    // 2. rerender open=true: 成功挂载内容与 Dialog 角色
    rerender(
      <AgentDrawer open={true} onOpenChange={handleOpenChange}>
        <div data-testid="drawer-inner-content">AI 助手工作区</div>
      </AgentDrawer>,
    );
    expect(screen.getByTestId('drawer-inner-content')).toBeDefined();
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByText('AI 业务智能助手')).toBeDefined();

    // 3. 点击关闭按钮，验证触发 onOpenChange(false)
    const closeButton = screen.getByRole('button', { name: /close|关闭/i });
    fireEvent.click(closeButton);
    expect(handleOpenChange).toHaveBeenCalledWith(false);
  });

  it('按 ESC 快捷键触发 onOpenChange(false) 模态退出', () => {
    const handleOpenChange = vi.fn();
    render(
      <AgentDrawer open={true} onOpenChange={handleOpenChange}>
        <div>内容</div>
      </AgentDrawer>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeDefined();

    // 模拟按下 ESC 键
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
    expect(handleOpenChange).toHaveBeenCalledWith(false);
  });

  it('支持传入自定义 contentClassName 覆盖默认容器类名', () => {
    render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        contentClassName="custom-full-screen-chat"
      >
        <div data-testid="chat-panel">自定义聊天面板</div>
      </AgentDrawer>,
    );

    const chatContent = screen.getByTestId('chat-panel');
    expect(chatContent.parentElement?.className).toContain('custom-full-screen-chat');
  });

  it('支持 sidebar 侧边栏分栏模式渲染、拖拽调宽与模式切换', () => {
    const handleOpenChange = vi.fn();
    const handleModeChange = vi.fn();
    const handleWidthChange = vi.fn();

    // 1. open=false 时不渲染 aside
    const { rerender } = render(
      <AgentDrawer
        open={false}
        mode="sidebar"
        onOpenChange={handleOpenChange}
        onModeChange={handleModeChange}
        onSidebarWidthChange={handleWidthChange}
        sidebarWidth={450}
      >
        <div>侧栏内容</div>
      </AgentDrawer>,
    );
    expect(screen.queryByTestId('agent-sidebar')).toBeNull();

    // 2. open=true 时渲染 aside 侧边栏
    rerender(
      <AgentDrawer
        open={true}
        mode="sidebar"
        onOpenChange={handleOpenChange}
        onModeChange={handleModeChange}
        onSidebarWidthChange={handleWidthChange}
        sidebarWidth={450}
      >
        <div>侧栏内容</div>
      </AgentDrawer>,
    );
    const sidebar = screen.getByTestId('agent-sidebar');
    expect(sidebar).toBeDefined();
    expect(
      sidebar.style.width || sidebar.style.getPropertyValue('--agent-sidebar-width'),
    ).toBe('450px');

    // 3. 拖拽把柄触发 mousemove / mouseup 调宽
    const resizeHandle = screen.getByRole('separator', { name: /调整侧边栏宽度/i });
    expect(resizeHandle).toBeDefined();

    fireEvent.mouseDown(resizeHandle, { clientX: 500 });
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 450 }));
    expect(handleWidthChange).toHaveBeenCalledWith(500); // 450 + (500 - 450) = 500
    window.dispatchEvent(new MouseEvent('mouseup'));

    // 4. 点击模式切换按钮（全屏与恢复抽屉）
    const fullscreenBtn = screen.getByLabelText(/全屏|fullscreen/i);
    fireEvent.click(fullscreenBtn);
    expect(handleModeChange).toHaveBeenCalledWith('fullscreen');

    const drawerBtn = screen.getByLabelText(/抽屉|drawer/i);
    fireEvent.click(drawerBtn);
    expect(handleModeChange).toHaveBeenCalledWith('drawer');

    // 5. 点击侧栏关闭按钮
    const closeBtn = screen.getByLabelText(/close|关闭/i);
    fireEvent.click(closeBtn);
    expect(handleOpenChange).toHaveBeenCalledWith(false);
  });

  it('支持 fullscreen 全屏沉浸式工作台渲染与退出全屏', () => {
    const handleOpenChange = vi.fn();
    const handleModeChange = vi.fn();

    render(
      <AgentDrawer
        open={true}
        mode="fullscreen"
        onOpenChange={handleOpenChange}
        onModeChange={handleModeChange}
      >
        <div data-testid="fullscreen-content">全屏工作区</div>
      </AgentDrawer>,
    );

    expect(screen.getByTestId('agent-fullscreen')).toBeDefined();
    expect(screen.getByTestId('fullscreen-content')).toBeDefined();

    // 退出全屏按钮
    const exitFullscreenBtn = screen.getByLabelText(/退出全屏|抽屉|drawer/i);
    fireEvent.click(exitFullscreenBtn);
    expect(handleModeChange).toHaveBeenCalledWith('drawer');

    // 切换到侧边栏模式
    const sidebarBtn = screen.getByRole('button', { name: '侧边栏固定模式' });
    fireEvent.click(sidebarBtn);
    expect(handleModeChange).toHaveBeenCalledWith('sidebar');
  });

  it('抽屉模式下配置 onModeChange 展现模式切换工具栏', () => {
    const handleModeChange = vi.fn();
    render(
      <AgentDrawer
        open={true}
        mode="drawer"
        onOpenChange={vi.fn()}
        onModeChange={handleModeChange}
      >
        <div>抽屉内容</div>
      </AgentDrawer>,
    );

    const fullscreenBtn = screen.getByLabelText(/全屏|fullscreen/i);
    fireEvent.click(fullscreenBtn);
    expect(handleModeChange).toHaveBeenCalledWith('fullscreen');

    const sidebarBtn = screen.getByRole('button', { name: '侧边栏固定模式' });
    fireEvent.click(sidebarBtn);
    expect(handleModeChange).toHaveBeenCalledWith('sidebar');
  });

  it('支持 sidebarPosition="inline" 嵌入式渲染，窄屏降级不覆写持久化 mode，退出全屏回退原模式', () => {
    const prevWidth = window.innerWidth;
    try {
      window.innerWidth = 1280;
      const handleModeChange = vi.fn();
      const { rerender } = render(
        <AgentDrawer
          open={true}
          mode="sidebar"
          sidebarPosition="inline"
          sidebarWidth={440}
          onOpenChange={vi.fn()}
          onModeChange={handleModeChange}
        >
          <div data-testid="inline-body">嵌入式侧栏</div>
        </AgentDrawer>,
      );

      const inlineAside = screen.getByTestId('agent-sidebar');
      expect(inlineAside.className).toContain('relative');
      expect(inlineAside.className.split(/\s+/)).not.toContain('fixed');
      expect(inlineAside.getAttribute('data-sidebar-position')).toBe('inline');

      // 从 sidebar 进入 fullscreen 再退出全屏 -> 必须回退到 sidebar
      rerender(
        <AgentDrawer
          open={true}
          mode="fullscreen"
          sidebarPosition="inline"
          sidebarWidth={440}
          onOpenChange={vi.fn()}
          onModeChange={handleModeChange}
        >
          <div data-testid="inline-body">全屏内容</div>
        </AgentDrawer>,
      );
      const exitBtn = screen.getByLabelText(/^退出全屏$/);
      fireEvent.click(exitBtn);
      expect(handleModeChange).toHaveBeenLastCalledWith('sidebar');

      // 窄屏自动降级仅在组件内部切换为 dialog，绝不触发 onModeChange('drawer')
      handleModeChange.mockClear();
      window.innerWidth = 500;
      rerender(
        <AgentDrawer
          open={true}
          mode="sidebar"
          sidebarPosition="inline"
          sidebarWidth={440}
          onOpenChange={vi.fn()}
          onModeChange={handleModeChange}
        >
          <div data-testid="inline-body">窄屏降级抽屉</div>
        </AgentDrawer>,
      );
      expect(screen.queryByTestId('agent-sidebar')).toBeNull();
      expect(screen.getByRole('dialog')).toBeDefined();
      expect(handleModeChange).not.toHaveBeenCalled();
    } finally {
      window.innerWidth = prevWidth;
    }
  });
});

