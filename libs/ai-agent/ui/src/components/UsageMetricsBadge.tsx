import React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Zap, AlertCircle } from 'lucide-react';

export interface UsageMetricsBadgeProps {
  isUsageAvailable?: boolean;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    promptCacheHitTokens?: number;
    promptCacheMissTokens?: number;
  };
  className?: string;
}

export function UsageMetricsBadge({
  isUsageAvailable = true,
  usage,
  className,
}: UsageMetricsBadgeProps) {
  const isAvailable =
    isUsageAvailable &&
    usage != null &&
    !Number.isNaN(usage.promptTokens) &&
    typeof usage.promptTokens === 'number';

  if (!isAvailable) {
    return (
      <div
        data-testid="usage-unavailable-badge"
        className={twMerge(
          clsx(
            'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/60',
            className
          )
        )}
      >
        <AlertCircle className="w-3 h-3 text-amber-500" />
        <span>不可计费 / 用量未提供</span>
      </div>
    );
  }

  const prompt = usage.promptTokens ?? 0;
  const completion = usage.completionTokens ?? 0;
  const total = usage.totalTokens ?? prompt + completion;
  const hit = usage.promptCacheHitTokens ?? 0;
  const hitRate = prompt > 0 ? Math.round((hit / prompt) * 100) : 0;

  return (
    <div
      data-testid="usage-metrics-badge"
      className={twMerge(
        clsx(
          'inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-[11px] bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700 font-mono',
          className
        )
      )}
    >
      <div className="flex items-center gap-1 font-semibold text-neutral-700 dark:text-neutral-200">
        <Zap className="w-3 h-3 text-amber-500" />
        <span>Total: {total.toLocaleString()} tokens</span>
      </div>

      <span className="text-neutral-300 dark:text-neutral-600">|</span>

      <span>Prompt: {prompt.toLocaleString()}</span>
      <span>Completion: {completion.toLocaleString()}</span>

      {hit > 0 && (
        <>
          <span className="text-neutral-300 dark:text-neutral-600">|</span>
          <span className="text-emerald-600 dark:text-emerald-400 font-semibold" data-testid="cache-hit-metric">
            缓存命中: {hit.toLocaleString()} ({hitRate}%)
          </span>
        </>
      )}
    </div>
  );
}
