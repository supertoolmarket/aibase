import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AgentChatPanel } from '../src/components/AgentChatPanel';

describe('M24 移动端响应式与无障碍可访问性 (REQ-01-15)', () => {
  it('1. AgentChatPanel 与 AiMessageList 具备 role="log"、aria-live="polite" 与实时状态播报', () => {
    const onSend = vi.fn();
    const { rerender } = render(
      <AgentChatPanel
        messages={[
          { id: 'u1', role: 'user', content: '你好' },
          { id: 'a1', role: 'assistant', content: '您好，有什么可以帮您？' },
        ]}
        isLoading={false}
        onSend={onSend}
      />,
    );

    const logEl = screen.getByTestId('ai-message-list-container');
    expect(logEl.getAttribute('role')).toBe('log');
    expect(logEl.getAttribute('aria-live')).toBe('polite');
    expect(logEl.getAttribute('aria-relevant')).toBe('additions text');

    const announcer = screen.getByTestId('chat-live-announcer');
    expect(announcer.getAttribute('aria-live')).toBe('polite');
    expect(announcer.textContent).toContain('回复已更新');

    rerender(
      <AgentChatPanel
        messages={[{ id: 'u1', role: 'user', content: '你好' }]}
        isLoading={true}
        onSend={onSend}
      />,
    );
    expect(screen.getByTestId('chat-live-announcer').textContent).toContain('正在生成');
  });

  it('2. 支持纯键盘输入并回车发送，且 AgentDrawer 窄屏具备 max-sm 全屏自适应类名', () => {
    const onSend = vi.fn();
    render(
      <AgentDrawer open={true} onOpenChange={vi.fn()} mode="sidebar" sidebarPosition="inline" sidebarWidth={420}>
        <AgentChatPanel messages={[]} isLoading={false} onSend={onSend} />
      </AgentDrawer>,
    );

    const sidebar = screen.getByTestId('agent-sidebar');
    expect(sidebar.style.width).toBe('');
    expect(sidebar.style.getPropertyValue('--agent-sidebar-width')).toBe('420px');
    expect(sidebar.className).toContain('sm:w-[var(--agent-sidebar-width)]');
    expect(sidebar.className).toContain('max-sm:fixed');
    expect(sidebar.className).toContain('max-sm:w-full');
    expect(sidebar.className).toContain('max-sm:inset-0');

    const textarea = screen.getByTestId('chat-input-textarea');
    fireEvent.change(textarea, { target: { value: '键盘发送测试', selectionStart: 6 } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(onSend).toHaveBeenCalledWith('键盘发送测试');
  });
});
