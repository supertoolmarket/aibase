import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import {
  AiQuickPrompts,
  resolveContextualQuickPrompts,
} from '../src/components/AiQuickPrompts';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { AiMessageList, type AiChatMessage } from '../src/components/AiMessageList';
import { extractArtifactsFromMessages, parseCsvPreview } from '../src/utils/artifacts';

describe('M24 AiQuickPrompts & AiArtifactsPanel', () => {
  it('1. resolveContextualQuickPrompts 根据路由与业务上下文返回场景化引导词并可点击触发', () => {
    const todoPrompts = resolveContextualQuickPrompts({
      pathname: '/bpm/todo',
      businessContext: { entityType: 'approval', entityId: 'inst_888' },
      locale: 'zh-CN',
    });
    expect(todoPrompts.length).toBeGreaterThanOrEqual(3);
    expect(todoPrompts[0].prompt).toContain('inst_888');

    const monitorPrompts = resolveContextualQuickPrompts({
      pathname: '/bpm/monitor',
      locale: 'zh-CN',
    });
    expect(monitorPrompts[0].title).toContain('超时');

    const onSelect = vi.fn();
    render(
      <AiQuickPrompts
        items={todoPrompts}
        variant="empty"
        contextLabel="审批单 #inst_888"
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByTestId(`quick-prompt-card-${todoPrompts[0].id}`));
    expect(onSelect).toHaveBeenCalledWith(todoPrompts[0].prompt);
  });

  it('2. 支持从注解与围栏代码块提取成果物、在消息卡片展示并在抽屉中渲染 CSV 表格与源码切换', () => {
    const messages: AiChatMessage[] = [
      {
        id: 'm-art-1',
        role: 'assistant',
        content: [
          '已为您生成本周审批耗时统计表：',
          '',
          '```csv title="weekly-sla.csv"',
          '流程名称,平均耗时,超时数',
          '通用审批,2.4h,1',
          '采购申请,5.1h,0',
          '```',
        ].join('\n'),
        annotations: [
          {
            type: 'artifact',
            payload: {
              id: 'art-md-1',
              title: '合规审计说明',
              fileName: 'audit-note.md',
              kind: 'markdown',
              mimeType: 'text/markdown',
              content: '# 审计结论\n\n- 全部通过',
              createdAt: '2026-11-21T10:00:00.000Z',
            },
          },
        ],
      },
    ];

    const extracted = extractArtifactsFromMessages(messages);
    expect(extracted.length).toBe(2);
    expect(extracted[0].fileName).toBe('audit-note.md');
    expect(extracted[1].fileName).toBe('weekly-sla.csv');

    const csvParsed = parseCsvPreview(extracted[1].content);
    expect(csvParsed.headers).toEqual(['流程名称', '平均耗时', '超时数']);
    expect(csvParsed.rows).toHaveLength(2);
    expect(csvParsed.truncated).toBe(false);

    // 验证超过 maxRows 行时 truncated 准确为 true（off-by-one 回归验证）
    const manyRowsCsv = ['col1,col2', ...Array.from({ length: 55 }, (_, i) => `r${i + 1},v${i + 1}`)].join('\n');
    const truncatedPreview = parseCsvPreview(manyRowsCsv, 50);
    expect(truncatedPreview.rows).toHaveLength(50);
    expect(truncatedPreview.truncated).toBe(true);

    const onOpenArtifact = vi.fn();
    render(<AiMessageList messages={messages} onOpenArtifact={onOpenArtifact} />);
    expect(screen.getByText('audit-note.md')).toBeTruthy();
    expect(screen.getByText('weekly-sla.csv')).toBeTruthy();

    fireEvent.click(screen.getByTestId(`artifact-preview-btn-${extracted[1].id}`));
    expect(onOpenArtifact).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'weekly-sla.csv' }));

    // 渲染成果物抽屉，验证 CSV 表格视图与源码视图切换
    render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        artifacts={extracted}
        activeArtifactId={extracted[1].id}
      />,
    );
    const csvView = screen.getByTestId('artifact-csv-view');
    expect(csvView).toBeTruthy();
    expect(within(csvView).getByText('通用审批')).toBeTruthy();

    fireEvent.click(screen.getByTestId('artifact-toggle-view-btn'));
    expect(screen.getByTestId('artifact-source-view')).toBeTruthy();
  });
});
