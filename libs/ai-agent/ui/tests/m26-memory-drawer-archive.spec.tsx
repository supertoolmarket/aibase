import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AiUserMemoryItem } from '@supertoolmarket/ai-agent-core';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';

const ARCHIVED_ITEMS: AiUserMemoryItem[] = [
  {
    id: 'mem_arch_1',
    tenantId: 't1',
    memberId: 'u1',
    category: 'domain_fact',
    factKey: 'domain:old_1',
    content: '已归档的旧季度差旅审批偏好',
    confidence: 0.65,
    source: 'auto',
    hitCount: 1,
    isPinned: false,
    status: 'archived',
    archivedAt: '2026-11-20T00:00:00.000Z',
    mergedFromIds: ['mem_src_1', 'mem_src_2', 'mem_src_3'],
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
  },
];

describe('M26 AiMemoryDrawer 归档切换与一键恢复', () => {
  it('1. 支持切换已归档标签、展示语义合并溯源徽标并点击恢复触发回调', async () => {
    const onStatusFilterChange = vi.fn();
    const onRestoreMemory = vi.fn().mockResolvedValue(undefined);

    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={ARCHIVED_ITEMS}
        settings={null}
        statusFilter="archived"
        onStatusFilterChange={onStatusFilterChange}
        onRestoreMemory={onRestoreMemory}
      />,
    );

    fireEvent.click(screen.getByTestId('memory-tab-active'));
    expect(onStatusFilterChange).toHaveBeenCalledWith('active');

    expect(screen.getByTestId('memory-merged-badge-mem_arch_1').textContent).toContain('3');

    fireEvent.click(screen.getByTestId('memory-restore-btn-mem_arch_1'));
    expect(onRestoreMemory).toHaveBeenCalledWith('mem_arch_1');
  });
});
