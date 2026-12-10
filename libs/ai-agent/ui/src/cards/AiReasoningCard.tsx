import React, { useEffect, useRef, useState } from 'react';
import { Brain, Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';
import { getLocaleDictionary } from '../locales';

export interface AiReasoningCardProps {
  /** 模型深度思考链纯文本 */
  reasoning: string;
  /** 初始是否展开 */
  defaultExpanded?: boolean;
  /** 外部指定的思考耗时（秒） */
  durationSeconds?: number;
  /** 自定义类名 */
  className?: string;
  /** 当前思考链是否正在流式输出中 */
  isStreaming?: boolean;
  /** 是否已经开始输出最终正文（用于触发思考完毕自动折叠） */
  hasFinalContent?: boolean;
  /** 当前语言 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
}

/**
 * M17 深度思考链（Reasoning）可视化卡片 ([REQ-01-08])
 * - 思考推演中自动展开并实时计时；
 * - 推演完毕（收到正文或流结束）自动平滑折叠，用户手动干预后尊重用户选择；
 * - 等宽字体物理分层渲染，支持一键复制完整思维链。
 */
export function AiReasoningCard({
  reasoning,
  defaultExpanded = false,
  durationSeconds,
  className,
  isStreaming = false,
  hasFinalContent = false,
  locale,
  i18n,
}: AiReasoningCardProps) {
  const isActivelyReasoning = isStreaming && !hasFinalContent;
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded || isActivelyReasoning);
  const [copied, setCopied] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number | undefined>(durationSeconds);

  const userToggledRef = useRef<boolean>(false);
  const startTimeRef = useRef<number | null>(isActivelyReasoning ? Date.now() : null);
  const prevActiveRef = useRef<boolean>(isActivelyReasoning);
  const dict = getLocaleDictionary(locale, i18n);

  // 实时计时与思考完成自动折叠状态机
  useEffect(() => {
    if (isActivelyReasoning) {
      if (startTimeRef.current === null) {
        startTimeRef.current = Date.now();
      }
      if (!userToggledRef.current) {
        setIsExpanded(true);
      }
      const timer = setInterval(() => {
        if (startTimeRef.current !== null) {
          const sec = Number(((Date.now() - startTimeRef.current) / 1000).toFixed(1));
          setElapsedSeconds(sec);
        }
      }, 100);
      prevActiveRef.current = true;
      return () => clearInterval(timer);
    }

    // 从思考中切换为完成态：定格耗时并自动折叠（未手动干预时）
    if (prevActiveRef.current) {
      if (startTimeRef.current !== null && durationSeconds === undefined) {
        const finalSec = Number(((Date.now() - startTimeRef.current) / 1000).toFixed(1));
        setElapsedSeconds(finalSec);
      }
      if (!userToggledRef.current && !defaultExpanded) {
        setIsExpanded(false);
      }
      prevActiveRef.current = false;
    }
  }, [isActivelyReasoning, durationSeconds, defaultExpanded]);

  useEffect(() => {
    if (durationSeconds !== undefined) {
      setElapsedSeconds(durationSeconds);
    }
  }, [durationSeconds]);

  if (!reasoning || reasoning.trim() === '') {
    return null;
  }

  const isZh = !locale || locale.startsWith('zh');
  const displayDuration = durationSeconds ?? elapsedSeconds;
  const durationText =
    displayDuration !== undefined
      ? isZh
        ? ` (用时 ${displayDuration} 秒)`
        : ` (${displayDuration}s)`
      : '';

  const toggleLabel = isActivelyReasoning
    ? `${dict.messageList.reasoningRunning}${displayDuration !== undefined ? ` · ${displayDuration}s` : ''}`
    : `${dict.messageList.reasoningToggle}${durationText}`;

  const handleToggle = () => {
    userToggledRef.current = true;
    setIsExpanded((prev) => !prev);
  };

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(reasoning);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      data-testid="reasoning-accordion"
      className={twMerge(
        clsx(
          'my-2 rounded-md border border-neutral-200 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-900/60 overflow-hidden text-xs transition-all',
          className,
        ),
      )}
    >
      <div className="w-full flex items-center justify-between px-3 py-2 text-neutral-600 dark:text-neutral-400">
        <button
          type="button"
          data-testid="reasoning-toggle"
          onClick={handleToggle}
          className="flex-1 flex items-center gap-1.5 font-medium hover:text-neutral-900 dark:hover:text-neutral-200 transition-colors select-none text-left cursor-pointer"
          aria-expanded={isExpanded}
        >
          <Brain
            className={clsx(
              'w-3.5 h-3.5 text-blue-500 shrink-0',
              isActivelyReasoning && 'animate-pulse',
            )}
          />
          <span>{toggleLabel}</span>
          <span className="ml-1 text-neutral-400">
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
        </button>

        <button
          type="button"
          data-testid="reasoning-copy-btn"
          onClick={handleCopy}
          title={isZh ? '复制思考过程' : 'Copy reasoning'}
          aria-label={isZh ? '复制思考过程' : 'Copy reasoning'}
          className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-800 text-[11px] text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors cursor-pointer shrink-0"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-600" />
              <span>{isZh ? '已复制' : 'Copied'}</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>{isZh ? '复制' : 'Copy'}</span>
            </>
          )}
        </button>
      </div>

      {isExpanded && (
        <div
          data-testid="reasoning-content"
          className="px-3 pb-3 pt-1.5 border-t border-neutral-200/60 dark:border-neutral-800/60 text-neutral-600 dark:text-neutral-300 whitespace-pre-wrap leading-relaxed font-mono select-text max-h-80 overflow-y-auto"
        >
          {reasoning}
          {isActivelyReasoning && (
            <span
              className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-blue-500/80 animate-pulse"
              aria-hidden="true"
            />
          )}
        </div>
      )}
    </div>
  );
}
