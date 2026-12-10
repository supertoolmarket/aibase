import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { CodeBlock } from '../../src/components/CodeBlock';

describe('CodeBlock Component (UT-UI-07, REQ-01-12)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('展示代码语言徽标与源码内容及词法高亮', () => {
    const code = 'const answer = 42;\nconsole.log(answer);';
    const { container } = render(<CodeBlock code={code} language="typescript" />);

    expect(screen.getByText('typescript')).toBeDefined();
    expect(screen.getByText('const').className).toContain('text-purple-400');
    expect(screen.getByText('42').className).toContain('text-amber-300');
    expect(container.querySelector('code')?.textContent).toContain('const answer = 42;');
    expect(container.querySelector('code')?.textContent).toContain('console.log(answer);');
  });

  it('默认渲染行号，支持 showLineNumbers=false 隐藏行号', () => {
    const code = 'line 1\nline 2\nline 3';
    const { rerender, container } = render(<CodeBlock code={code} showLineNumbers={true} />);

    // 默认展示行号 1, 2, 3
    const lineNumbersGutter = container.querySelector('.pr-3.text-right');
    expect(lineNumbersGutter?.textContent).toContain('1');
    expect(lineNumbersGutter?.textContent).toContain('2');
    expect(lineNumbersGutter?.textContent).toContain('3');

    // 隐藏行号
    rerender(<CodeBlock code={code} showLineNumbers={false} />);
    const lineNumSpan = container.querySelector('.select-none.pr-3');
    expect(lineNumSpan).toBeNull();
  });

  it('一键复制代码写入 clipboard，切换对勾反馈并在 2000ms 后自动复原', async () => {
    const code = 'SELECT * FROM bpm_inst WHERE status = 1;';
    const handleCopy = vi.fn();

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: writeTextMock,
      },
      writable: true,
      configurable: true,
    });

    render(<CodeBlock code={code} language="sql" onCopy={handleCopy} />);

    const copyBtn = screen.getByRole('button', { name: /复制/i });
    expect(copyBtn).toBeDefined();

    // 点击复制
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeTextMock).toHaveBeenCalledWith(code);
    expect(handleCopy).toHaveBeenCalledWith(code);
    expect(screen.getByText('已复制')).toBeDefined();

    // 前进 2000ms，恢复为“复制”
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(screen.getByText('复制')).toBeDefined();
  });

  it('clipboard 抛错时优雅降级不中断', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('Clipboard permission denied')),
      },
      writable: true,
      configurable: true,
    });

    render(<CodeBlock code="alert(1)" />);
    const copyBtn = screen.getByRole('button', { name: /复制/i });

    await act(async () => {
      fireEvent.click(copyBtn);
    });

    // 即使失败，界面依然稳定保持“复制”
    expect(screen.getByText('复制')).toBeDefined();
  });
});
