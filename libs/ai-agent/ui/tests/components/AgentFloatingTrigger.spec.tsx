import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { AgentFloatingTrigger } from '../../src/components/AgentFloatingTrigger';

describe('AgentFloatingTrigger Component (TC-UI-FLOAT-01)', () => {
  it('成功渲染悬浮球按钮并具备标准 aria-label', () => {
    const handleClick = vi.fn();
    render(<AgentFloatingTrigger onClick={handleClick} />);

    const button = screen.getByRole('button', { name: /ai助手|智能助手/i });
    expect(button).toBeDefined();

    fireEvent.click(button);
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('根据 isOpen 状态切换图标与 aria-expanded', () => {
    const { rerender } = render(<AgentFloatingTrigger isOpen={false} />);
    const button = screen.getByRole('button', { name: /ai助手|智能助手/i });
    expect(button.getAttribute('aria-expanded')).toBe('false');

    rerender(<AgentFloatingTrigger isOpen={true} />);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('支持传入 unreadCount 渲染未读红点徽标，超过 99 时显示 99+，并在展开时隐藏', () => {
    const { rerender } = render(<AgentFloatingTrigger unreadCount={5} isOpen={false} />);
    expect(screen.getByTestId('agent-unread-badge').textContent).toBe('5');
    expect(screen.getByRole('button').getAttribute('aria-label')).toContain('5 条未读消息');

    // 超过 99 条显示 99+
    rerender(<AgentFloatingTrigger unreadCount={120} isOpen={false} />);
    expect(screen.getByTestId('agent-unread-badge').textContent).toBe('99+');

    // 展开状态下隐藏徽标
    rerender(<AgentFloatingTrigger unreadCount={5} isOpen={true} />);
    expect(screen.queryByTestId('agent-unread-badge')).toBeNull();
  });

  it('支持自定义 badge 节点并优先渲染', () => {
    render(<AgentFloatingTrigger badge={<span data-testid="custom-dot">●</span>} isOpen={false} />);
    expect(screen.getByTestId('custom-dot')).toBeDefined();
  });

  it('展开状态下默认应用隐藏防遮挡类名，支持 autoHideOnOpen=false 保持显示', () => {
    const { rerender } = render(<AgentFloatingTrigger isOpen={false} />);
    const button = screen.getByRole('button', { name: /ai助手|智能助手/i });
    expect(button.className).not.toContain('opacity-0');

    // 默认 autoHideOnOpen=true，展开时带有隐藏防遮挡类名
    rerender(<AgentFloatingTrigger isOpen={true} />);
    expect(button.className).toContain('opacity-0');
    expect(button.className).toContain('pointer-events-none');

    // autoHideOnOpen=false 时展开不带隐藏类名
    rerender(<AgentFloatingTrigger isOpen={true} autoHideOnOpen={false} />);
    expect(button.className).not.toContain('opacity-0');
  });
});

