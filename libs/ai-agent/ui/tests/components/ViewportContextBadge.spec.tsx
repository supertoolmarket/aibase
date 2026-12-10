import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ViewportContextBadge } from '../../src/components/ViewportContextBadge';

describe('UT-UI-02: ViewportContextBadge Component', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      writable: true,
      configurable: true,
    });
  });

  it('should render null when viewport is not provided or active is false', () => {
    const { container: c1 } = render(<ViewportContextBadge viewport={null} />);
    expect(c1.firstChild).toBeNull();

    const { container: c2 } = render(
      <ViewportContextBadge
        viewport={{ pathname: '/todo', title: 'Todo Page', fullUrl: 'http://localhost/todo', timestamp: 1700000000000 }}
        active={false}
      />
    );
    expect(c2.firstChild).toBeNull();
  });

  it('should render badge with title and toggle popover details on click', () => {
    const viewport = {
      pathname: '/approval/tasks',
      title: '审批待办列表',
      search: '?taskId=1001',
      hash: '#step-2',
      fullUrl: 'http://localhost/approval/tasks?taskId=1001#step-2',
      timestamp: 1700000000000,
      metadata: {
        dept: 'Finance',
        amount: 5000,
      },
    };

    render(<ViewportContextBadge viewport={viewport} />);

    // 1. 验证徽标渲染
    const badge = screen.getByTestId('viewport-context-badge');
    expect(badge).toBeDefined();
    expect(badge.textContent).toContain('审批待办列表');

    // 2. 点击展开 Popover
    fireEvent.click(badge);
    const popover = screen.getByTestId('viewport-context-popover');
    expect(popover).toBeDefined();
    expect(popover.textContent).toContain('页面视口上下文');
    expect(popover.textContent).toContain('/approval/tasks?taskId=1001#step-2');
    expect(popover.textContent).toContain('Finance');
    expect(popover.textContent).toContain('5000');

    // 3. 再次点击折叠 Popover
    fireEvent.click(badge);
    expect(screen.queryByTestId('viewport-context-popover')).toBeNull();
  });

  it('should copy viewport payload to clipboard and trigger onCopy callback', async () => {
    const onCopy = vi.fn();
    const viewport = {
      pathname: '/tasks',
      title: '任务中心',
      fullUrl: 'http://localhost/tasks',
      timestamp: 1700000000000,
    };

    render(<ViewportContextBadge viewport={viewport} onCopy={onCopy} />);

    // 点击展开
    fireEvent.click(screen.getByTestId('viewport-context-badge'));

    const copyBtn = screen.getByTestId('viewport-copy-btn');
    expect(copyBtn).toBeDefined();

    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        JSON.stringify(viewport, null, 2)
      );
      expect(onCopy).toHaveBeenCalledTimes(1);
      expect(copyBtn.textContent).toContain('已复制');
    });
  });

  it('should handle clipboard error gracefully', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('Permission denied')),
      },
      writable: true,
      configurable: true,
    });

    const viewport = { pathname: '/tasks', title: 'Task', timestamp: 1700000000000 };
    render(<ViewportContextBadge viewport={viewport} />);
    fireEvent.click(screen.getByTestId('viewport-context-badge'));

    const copyBtn = screen.getByTestId('viewport-copy-btn');
    fireEvent.click(copyBtn);
    expect(copyBtn.textContent).toContain('复制');
  });

  it('should adapt to internationalized locales (en-US, ja-JP)', () => {
    const viewport = {
      pathname: '/settings',
      title: 'Settings',
      fullUrl: 'http://localhost/settings',
      timestamp: 1700000000000,
    };

    // 英文模式
    const { unmount } = render(<ViewportContextBadge viewport={viewport} locale="en-US" />);
    fireEvent.click(screen.getByTestId('viewport-context-badge'));
    const enPopover = screen.getByTestId('viewport-context-popover');
    expect(enPopover.textContent).toContain('Page Viewport Context');
    expect(enPopover.textContent).toContain('No additional business metadata');
    unmount();

    // 日文模式
    render(<ViewportContextBadge viewport={viewport} locale="ja-JP" />);
    fireEvent.click(screen.getByTestId('viewport-context-badge'));
    const jaPopover = screen.getByTestId('viewport-context-popover');
    expect(jaPopover.textContent).toContain('画面コンテキスト');
    expect(jaPopover.textContent).toContain('追加の業務メタデータはありません');
  });

  it('falls back to matchedRoute or pathname when title is omitted, and serializes object metadata', () => {
    const viewport = {
      pathname: '/order/detail',
      matchedRoute: '/order/:id',
      fullUrl: 'http://localhost/order/detail',
      timestamp: 1700000000000,
      metadata: {
        filter: { archived: false, limit: 10 },
      },
    };

    const { rerender } = render(<ViewportContextBadge viewport={viewport} />);
    expect(screen.getByTestId('viewport-context-badge').textContent).toContain('/order/:id');

    fireEvent.click(screen.getByTestId('viewport-context-badge'));
    expect(screen.getByText('-')).toBeDefined();
    expect(screen.getByText('{"archived":false,"limit":10}')).toBeDefined();

    // Fallback to pathname when matchedRoute is also omitted
    rerender(
      <ViewportContextBadge
        viewport={{
          pathname: '/pure/path',
          fullUrl: 'http://localhost/pure/path',
          timestamp: 1700000000000,
        }}
      />
    );
    expect(screen.getByTestId('viewport-context-badge').textContent).toContain('/pure/path');
  });
});
