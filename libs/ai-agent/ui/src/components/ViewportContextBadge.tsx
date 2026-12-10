import React, { useState } from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Eye, Check, Copy, ChevronDown, ChevronUp, Layers } from 'lucide-react';
import { ViewportContextPayload } from '@supertoolmarket/ai-agent-core';
import { getLocaleDictionary } from '../locales';
import { AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';

export interface ViewportContextBadgeProps {
  viewport?: ViewportContextPayload | null;
  active?: boolean;
  locale?: string;
  i18n?: Partial<AgentLocaleMessages>;
  className?: string;
  onCopy?: () => void;
}

export function ViewportContextBadge({
  viewport,
  active = true,
  locale,
  i18n,
  className,
  onCopy,
}: ViewportContextBadgeProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const dict = getLocaleDictionary(locale, i18n);
  const vpText = dict.viewport;

  if (!viewport || !viewport.pathname || !active) {
    return null;
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const payloadStr = JSON.stringify(viewport, null, 2);
      await navigator.clipboard.writeText(payloadStr);
      setCopied(true);
      if (onCopy) onCopy();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 忽略剪贴板写入失败
    }
  };

  const hasMetadata = viewport.metadata && Object.keys(viewport.metadata).length > 0;
  const displayTitle = viewport.title || viewport.matchedRoute || viewport.pathname;

  return (
    <div className={twMerge(clsx('relative inline-flex flex-col', className))}>
      {/* 视口感知徽标条 */}
      <button
        type="button"
        data-testid="viewport-context-badge"
        onClick={() => setIsOpen((prev) => !prev)}
        title={vpText.badgeTooltip}
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors cursor-pointer select-none"
      >
        <span className="relative flex h-1.5 w-1.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
        </span>
        <Eye className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate max-w-[120px]">{displayTitle}</span>
        {isOpen ? (
          <ChevronUp className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <ChevronDown className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
        )}
      </button>

      {/* 展开的详情 Popover */}
      {isOpen && (
        <div
          data-testid="viewport-context-popover"
          className="absolute z-50 left-0 top-full mt-1.5 w-72 rounded-lg bg-white dark:bg-neutral-900 p-3 shadow-lg border border-neutral-200 dark:border-neutral-800 text-xs text-neutral-700 dark:text-neutral-300 animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="flex items-center justify-between border-b border-neutral-100 dark:border-neutral-800 pb-2 mb-2">
            <span className="font-semibold text-neutral-900 dark:text-neutral-100 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-primary" />
              {vpText.popoverTitle}
            </span>
            <button
              type="button"
              data-testid="viewport-copy-btn"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 px-1.5 py-0.5 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  <span className="text-emerald-600 dark:text-emerald-400">{dict.common.copied}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{dict.common.copy}</span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-1.5">
            <div>
              <div className="text-[10px] text-neutral-400 uppercase tracking-wider">{vpText.pageTitle}</div>
              <div className="font-medium text-neutral-800 dark:text-neutral-200 truncate">{viewport.title || '-'}</div>
            </div>

            <div>
              <div className="text-[10px] text-neutral-400 uppercase tracking-wider">{vpText.currentPath}</div>
              <div className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400 break-all bg-neutral-50 dark:bg-neutral-800/50 p-1 rounded">
                {viewport.pathname}
                {viewport.search}
                {viewport.hash}
              </div>
            </div>

            <div>
              <div className="text-[10px] text-neutral-400 uppercase tracking-wider">{vpText.metadata}</div>
              {hasMetadata ? (
                <div className="font-mono text-[10px] text-neutral-600 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-800/50 p-1.5 rounded max-h-24 overflow-y-auto space-y-0.5">
                  {Object.entries(viewport.metadata!).map(([key, val]) => (
                    <div key={key} className="flex justify-between gap-2">
                      <span className="text-neutral-500 shrink-0">{key}:</span>
                      <span className="truncate text-right">{typeof val === 'object' ? JSON.stringify(val) : String(val)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-neutral-400 italic text-[11px]">{vpText.noMetadata}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
