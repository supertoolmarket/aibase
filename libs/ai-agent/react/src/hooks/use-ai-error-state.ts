import { useState, useCallback, useEffect, useRef } from 'react';
import type { AiErrorPayload } from '@supertoolmarket/ai-agent-core';
import { normalizeAiError } from '../utils/error-normalize';

export interface UseAiErrorStateOptions {
  /** 会话标识（切换会话/租户自动清理错误与倒计时） */
  sessionId?: string;
  /** 捕获错误回调 */
  onError?: (error: AiErrorPayload) => void;
  /** 可重试错误在未指定 retryAfterMs 时的默认退避时长 (ms)，默认 3000ms (3s 冷却) */
  defaultRetryAfterMs?: number;
}

export interface UseAiErrorStateReturn {
  /** 结构化同构错误对象 */
  error: AiErrorPayload | null;
  /** 是否属于可重试错误 */
  isRetryable: boolean;
  /** 绝对截止时间戳 (ms)，若无倒计时则为 null */
  retryUntilTimestamp: number | null;
  /** 当前剩余倒计时秒数（基于 retryUntilTimestamp 实时计算，<= 0 表示无需等待） */
  retryCountdown: number;
  /** 捕获并规范化错误，自动根据 retryAfterMs 启动绝对倒计时 */
  catchError: (err: unknown) => void;
  /** 手动清理错误与定时器 */
  clearError: () => void;
}

/**
 * AI 错误与重试倒计时常驻状态 Hook
 * 统一在全局 Provider 层持有；采用绝对时间戳，抽屉关闭重开无缝接续倒计时。
 */
export function useAiErrorState(options: UseAiErrorStateOptions = {}): UseAiErrorStateReturn {
  const { onError, defaultRetryAfterMs = 3000 } = options;

  const [error, setError] = useState<AiErrorPayload | null>(null);
  const [retryUntilTimestamp, setRetryUntilTimestamp] = useState<number | null>(null);
  const [retryCountdown, setRetryCountdown] = useState<number>(0);

  const timerRef = useRef<any>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearError = useCallback(() => {
    clearTimer();
    setError(null);
    setRetryUntilTimestamp(null);
    setRetryCountdown(0);
  }, [clearTimer]);

  // 会话/租户隔离：切换 sessionId 时自动清空旧会话的错误与倒计时
  const prevSessionIdRef = useRef<string | undefined>(options.sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current !== options.sessionId) {
      prevSessionIdRef.current = options.sessionId;
      clearError();
    }
  }, [options.sessionId, clearError]);

  const catchError = useCallback(
    (err: unknown) => {
      clearTimer();
      const normalized = normalizeAiError(err);
      setError(normalized);

      // 可重试性判定与退避时长解析：若服务端未下发 retryAfterMs 但属于可重试错误，赋予默认 3s 冷却退避
      const isExplicitNonRetryable = normalized.data?.isRetryable === false;
      const explicitRetryAfter = normalized.data?.retryAfterMs;

      let effectiveRetryAfterMs = 0;
      if (!isExplicitNonRetryable) {
        if (typeof explicitRetryAfter === 'number' && explicitRetryAfter > 0) {
          effectiveRetryAfterMs = explicitRetryAfter;
        } else if (typeof defaultRetryAfterMs === 'number' && defaultRetryAfterMs > 0) {
          effectiveRetryAfterMs = defaultRetryAfterMs;
        }
      }

      if (effectiveRetryAfterMs > 0) {
        const until = Date.now() + effectiveRetryAfterMs;
        setRetryUntilTimestamp(until);
        const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
        setRetryCountdown(remaining);

        timerRef.current = setInterval(() => {
          const nextRemaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
          setRetryCountdown(nextRemaining);
          if (nextRemaining <= 0) {
            clearTimer();
            setRetryUntilTimestamp(null);
          }
        }, 1000);
      } else {
        setRetryUntilTimestamp(null);
        setRetryCountdown(0);
      }

      onError?.(normalized);
    },
    [clearTimer, onError, defaultRetryAfterMs],
  );

  // 卸载时清理定时器，杜绝内存泄漏
  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  // 可重试性判断：仅在明确声明 isRetryable === false 时为不可重试
  const isRetryable = error ? error.data?.isRetryable !== false : true;

  return {
    error,
    isRetryable,
    retryUntilTimestamp,
    retryCountdown,
    catchError,
    clearError,
  };
}
