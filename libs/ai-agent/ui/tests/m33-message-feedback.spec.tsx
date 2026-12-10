import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AiMessageFeedback } from '../src/components/AiMessageFeedback';

afterEach(() => {
  cleanup();
});

describe('M33 AiMessageFeedback Component', () => {
  it('1. 点击点赞立即触发 onSubmitFeedback({ messageId, rating: "up" }) 并高亮', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AiMessageFeedback messageId="msg-1" sessionId="sess-1" onSubmitFeedback={onSubmit} />);

    const upBtn = screen.getByTestId('feedback-up-msg-1');
    fireEvent.click(upBtn);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        messageId: 'msg-1',
        sessionId: 'sess-1',
        traceId: undefined,
        modelId: undefined,
        rating: 'up',
      });
    });
    expect(upBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('2. 点击点踩展开原因标签与说明框，精确提交 reasonTags 与 comment', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AiMessageFeedback messageId="msg-2" onSubmitFeedback={onSubmit} />);

    fireEvent.click(screen.getByTestId('feedback-down-msg-2'));
    expect(screen.getByTestId('feedback-down-panel-msg-2')).toBeDefined();

    fireEvent.click(screen.getByTestId('feedback-tag-inaccurate'));
    fireEvent.click(screen.getByTestId('feedback-tag-slow'));
    fireEvent.change(screen.getByTestId('feedback-comment-msg-2'), {
      target: { value: '数据引用过时' },
    });
    fireEvent.click(screen.getByTestId('feedback-submit-msg-2'));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        messageId: 'msg-2',
        sessionId: undefined,
        traceId: undefined,
        modelId: undefined,
        rating: 'down',
        reasonTags: ['inaccurate', 'slow'],
        comment: '数据引用过时',
      });
    });
  });

  it('3. 提交接口抛错时在面板内部展示错误提示且不丢失用户输入', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('网络超时'));
    render(<AiMessageFeedback messageId="msg-3" onSubmitFeedback={onSubmit} />);

    fireEvent.click(screen.getByTestId('feedback-down-msg-3'));
    const input = screen.getByTestId('feedback-comment-msg-3') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '保留我的输入' } });
    fireEvent.click(screen.getByTestId('feedback-submit-msg-3'));

    await waitFor(() => {
      expect(screen.getByTestId('feedback-error-msg-3').textContent).toContain('网络超时');
    });
    expect((screen.getByTestId('feedback-comment-msg-3') as HTMLInputElement).value).toBe(
      '保留我的输入',
    );
  });

  it('4. covers disabled state, cancel button, and error fallback strings', async () => {
    const onSubmit = vi.fn().mockRejectedValue({});
    const { rerender } = render(
      <AiMessageFeedback messageId="msg-4" disabled={true} onSubmitFeedback={onSubmit} />,
    );

    // Disabled click does nothing
    fireEvent.click(screen.getByTestId('feedback-up-msg-4'));
    expect(onSubmit).not.toHaveBeenCalled();

    // Thumb up error with fallback message
    rerender(<AiMessageFeedback messageId="msg-4" disabled={false} onSubmitFeedback={onSubmit} />);
    fireEvent.click(screen.getByTestId('feedback-up-msg-4'));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });

    // Cancel button closes down panel
    fireEvent.click(screen.getByTestId('feedback-down-msg-4'));
    expect(screen.getByTestId('feedback-down-panel-msg-4')).toBeDefined();
    fireEvent.click(screen.getByText('取消'));
    expect(screen.queryByTestId('feedback-down-panel-msg-4')).toBeNull();

    // Down submit with fallback message in en-US
    rerender(
      <AiMessageFeedback
        messageId="msg-4"
        locale="en-US"
        disabled={false}
        onSubmitFeedback={onSubmit}
      />,
    );
    fireEvent.click(screen.getByTestId('feedback-down-msg-4'));
    fireEvent.click(screen.getByTestId('feedback-submit-msg-4'));
    await waitFor(() => {
      expect(screen.getByTestId('feedback-error-msg-4').textContent).toContain(
        'Failed to submit feedback',
      );
    });
  });
});
