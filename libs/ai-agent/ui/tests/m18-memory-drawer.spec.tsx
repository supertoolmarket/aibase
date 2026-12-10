import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { AiMemorySettings, AiUserMemoryItem } from '@supertoolmarket/ai-agent-core';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';

const MOCK_SETTINGS: AiMemorySettings = {
  tenantId: 'tnt_demo',
  memberId: 'mem_1',
  memoryEnabled: true,
  autoExtractEnabled: true,
  maxInjectItems: 20,
  updatedAt: '2026-11-20T12:00:00.000Z',
};

const MOCK_ITEMS: AiUserMemoryItem[] = [
  {
    id: 'aimem_1',
    tenantId: 'tnt_demo',
    memberId: 'mem_1',
    category: 'profile',
    factKey: 'profile:base_location',
    content: '常驻办公地点：北京',
    confidence: 0.95,
    source: 'auto',
    hitCount: 3,
    isPinned: false,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
  },
  {
    id: 'aimem_2',
    tenantId: 'tnt_demo',
    memberId: 'mem_1',
    category: 'preference',
    factKey: 'preference:response_style',
    content: '输出偏好：审批意见只需列出两点',
    confidence: 0.9,
    source: 'manual',
    hitCount: 1,
    isPinned: true,
    createdAt: '2026-11-20T11:00:00.000Z',
    updatedAt: '2026-11-20T11:00:00.000Z',
  },
];

describe('M18 AiMemoryDrawer 长期记忆治理抽屉 ([REQ-02-08])', () => {
  it('1. 应正确渲染记忆列表、分类筛选与关键词搜索', () => {
    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={MOCK_ITEMS}
        settings={MOCK_SETTINGS}
      />,
    );

    expect(screen.getAllByTestId('memory-card').length).toBe(2);
    expect(screen.getByTestId('memory-count-badge').textContent).toBe('2');

    // 按分类筛选：个人画像
    fireEvent.click(screen.getByTestId('memory-filter-profile'));
    expect(screen.getAllByTestId('memory-card').length).toBe(1);
    expect(screen.getByText('常驻办公地点：北京')).toBeTruthy();

    // 恢复全部并关键词搜索
    fireEvent.click(screen.getByTestId('memory-filter-all'));
    fireEvent.change(screen.getByTestId('memory-search-input'), {
      target: { value: '两点' },
    });
    expect(screen.getAllByTestId('memory-card').length).toBe(1);
    expect(screen.getByText('输出偏好：审批意见只需列出两点')).toBeTruthy();
  });

  it('2. 全局开关切换应触发回调，关闭态应展示提示条', async () => {
    const onToggle = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={MOCK_ITEMS}
        settings={MOCK_SETTINGS}
        onToggleMemoryEnabled={onToggle}
      />,
    );

    fireEvent.click(screen.getByTestId('memory-enabled-toggle'));
    await waitFor(() => {
      expect(onToggle).toHaveBeenCalledWith(false);
    });

    rerender(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={MOCK_ITEMS}
        settings={{ ...MOCK_SETTINGS, memoryEnabled: false }}
        onToggleMemoryEnabled={onToggle}
      />,
    );
    expect(screen.getByTestId('memory-disabled-banner')).toBeTruthy();
  });

  it('3. 应支持手动新增、行内编辑保存、单条物理删除及接口报错时抽屉内 role="alert" 展示', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockRejectedValue(new Error('模拟删除失败'));

    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={MOCK_ITEMS}
        settings={MOCK_SETTINGS}
        onCreateMemory={onCreate}
        onUpdateMemory={onUpdate}
        onDeleteMemory={onDelete}
      />,
    );

    // 手动新增
    fireEvent.click(screen.getByTestId('memory-add-toggle-btn'));
    fireEvent.change(screen.getByTestId('memory-create-content'), {
      target: { value: '我常查的部门是市场二部' },
    });
    fireEvent.click(screen.getByTestId('memory-create-submit'));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        category: 'preference',
        content: '我常查的部门是市场二部',
      });
    });

    // 行内编辑保存
    fireEvent.click(screen.getByTestId('memory-edit-btn-aimem_1'));
    fireEvent.change(screen.getByTestId('memory-edit-textarea-aimem_1'), {
      target: { value: '常驻办公地点：上海' },
    });
    fireEvent.click(screen.getByTestId('memory-edit-save-aimem_1'));
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith('aimem_1', {
        category: 'profile',
        content: '常驻办公地点：上海',
      });
    });

    // 删除报错应在抽屉内部以 role="alert" 展示
    fireEvent.click(screen.getByTestId('memory-delete-btn-aimem_1'));
    await waitFor(() => {
      const alertEl = screen.getByTestId('memory-drawer-error');
      expect(alertEl.getAttribute('role')).toBe('alert');
      expect(alertEl.textContent).toContain('模拟删除失败');
    });
  });

  it('4. 外部传入 error 时点击关闭按钮应触发 onClearError 回调', () => {
    const onClearError = vi.fn();
    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={MOCK_ITEMS}
        settings={MOCK_SETTINGS}
        error="加载长期记忆失败"
        onClearError={onClearError}
      />,
    );

    expect(screen.getByTestId('memory-drawer-error').textContent).toContain('加载长期记忆失败');
    fireEvent.click(screen.getByTestId('memory-drawer-error-close'));
    expect(onClearError).toHaveBeenCalledTimes(1);
  });
});
