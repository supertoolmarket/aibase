import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAiErrorState } from '../../src/hooks/use-ai-error-state';

describe('useAiErrorState Hook (UT-REACT-08 ~ 10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('UT-REACT-08: 结构化错误捕获与可重试标志解析', () => {
    const onError = vi.fn();
    const { result } = renderHook(() => useAiErrorState({ onError }));

    expect(result.current.error).toBeNull();
    expect(result.current.isRetryable).toBe(true);

    // 捕获不可重试错误 (如 401)
    act(() => {
      result.current.catchError({
        code: 401,
        message: '认证已失效',
        data: { isRetryable: false },
      });
    });

    expect(result.current.error?.code).toBe(401);
    expect(result.current.isRetryable).toBe(false);
    expect(result.current.retryCountdown).toBe(0);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('UT-REACT-09: 绝对时间戳倒计时与重开接续能力', () => {
    const { result } = renderHook(() => useAiErrorState());

    // 捕获 429 限流错误，retryAfterMs = 5000 (5秒)
    act(() => {
      result.current.catchError({
        code: 429,
        message: '频率超限',
        data: { retryAfterMs: 5000, isRetryable: true },
      });
    });

    expect(result.current.isRetryable).toBe(true);
    expect(result.current.retryCountdown).toBe(5);
    expect(result.current.retryUntilTimestamp).not.toBeNull();

    // 时间前进 3 秒
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.retryCountdown).toBe(2);

    // 再过 2 秒倒计时结束
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.retryCountdown).toBe(0);
    expect(result.current.retryUntilTimestamp).toBeNull();
  });

  it('UT-REACT-10: 手动清除错误与定时器清理', () => {
    const { result, unmount } = renderHook(() => useAiErrorState());

    act(() => {
      result.current.catchError({
        code: 429,
        message: '限流',
        data: { retryAfterMs: 10000 },
      });
    });
    expect(result.current.retryCountdown).toBe(10);

    // 手动调用 clearError
    act(() => {
      result.current.clearError();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.retryCountdown).toBe(0);

    // 卸载组件不抛异常
    unmount();
  });

  it('UT-REACT-11: 未指定 retryAfterMs 的可重试错误使用默认 3s 冷却退避', () => {
    const { result } = renderHook(() => useAiErrorState());

    act(() => {
      // 模拟断网抛出的普通网络异常 (无 retryAfterMs)
      result.current.catchError(new TypeError('Failed to fetch'));
    });

    expect(result.current.isRetryable).toBe(true);
    expect(result.current.retryCountdown).toBe(3);

    // 前进 1 秒
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.retryCountdown).toBe(2);

    // 再过 2 秒倒计时结束
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.retryCountdown).toBe(0);
    expect(result.current.retryUntilTimestamp).toBeNull();
  });

  it('UT-REACT-12: sessionId 变更自动清空错误状态', () => {
    let sessionId = 'session-1';
    const { result, rerender } = renderHook(
      (props) => useAiErrorState(props),
      { initialProps: { sessionId } }
    );

    act(() => {
      result.current.catchError(new Error('test'));
    });
    expect(result.current.error).not.toBeNull();

    rerender({ sessionId: 'session-2' });
    expect(result.current.error).toBeNull();
  });
});
