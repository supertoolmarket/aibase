import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UsageMetricsBadge } from '../../src/components/UsageMetricsBadge';

describe('Spike V-04: UsageMetricsBadge Token 用量与缓存命中看板 (TC-UI-03, TC-V04-03)', () => {
  it('缺失用量或用量不可用时，呈现不可计费状态看板', () => {
    // 场景 A: isUsageAvailable === false
    const { rerender } = render(
      <UsageMetricsBadge isUsageAvailable={false} />
    );
    expect(screen.getByTestId('usage-unavailable-badge').textContent).toContain('不可计费 / 用量未提供');

    // 场景 B: promptTokens 为 NaN
    rerender(
      <UsageMetricsBadge
        isUsageAvailable={true}
        usage={{ promptTokens: NaN, completionTokens: NaN, totalTokens: NaN }}
      />
    );
    expect(screen.getByTestId('usage-unavailable-badge')).toBeDefined();
  });

  it('有效用量与缓存命中时，完整呈现度量指标', () => {
    render(
      <UsageMetricsBadge
        isUsageAvailable={true}
        usage={{
          promptTokens: 1000,
          completionTokens: 200,
          totalTokens: 1200,
          promptCacheHitTokens: 800,
        }}
      />
    );

    expect(screen.getByTestId('usage-metrics-badge')).toBeDefined();
    expect(screen.getByText(/Total: 1,200 tokens/)).toBeDefined();
    expect(screen.getByText(/Prompt: 1,000/)).toBeDefined();
    expect(screen.getByText(/Completion: 200/)).toBeDefined();

    const cacheHitMetric = screen.getByTestId('cache-hit-metric');
    expect(cacheHitMetric).toBeDefined();
    expect(cacheHitMetric.textContent).toContain('缓存命中: 800 (80%)');
  });

  it('promptTokens 为 0 且无显式 totalTokens 时正常计算', () => {
    // 场景 C: promptTokens 为 0 且无显式 totalTokens
    render(
      <UsageMetricsBadge
        isUsageAvailable={true}
        usage={{
          promptTokens: 0,
          completionTokens: 50,
        }}
      />
    );
    expect(screen.getByText(/Total: 50 tokens/)).toBeDefined();
    expect(screen.queryByTestId('cache-hit-metric')).toBeNull();
  });

  it('covers omitted promptTokens and completionTokens defaults', () => {
    render(
      <UsageMetricsBadge
        isUsageAvailable={true}
        usage={{
          promptTokens: 10,
        }}
      />
    );
    expect(screen.getByText(/Total: 10 tokens/)).toBeDefined();
  });
});
