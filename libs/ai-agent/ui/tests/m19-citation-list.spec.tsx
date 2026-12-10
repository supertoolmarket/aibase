import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AiKnowledgeCitation } from '@supertoolmarket/ai-agent-core';
import { AiCitationList } from '../src/components/AiCitationList';

const MOCK_CITATIONS: AiKnowledgeCitation[] = [
  {
    index: 1,
    documentId: 'aikbd_1',
    documentTitle: '2026 差旅报销制度',
    categoryId: 'finance',
    parentChunkId: 'aikbp_1',
    sectionTitle: '第一章 交通标准',
    pageNumber: 2,
    snippet: '高铁默认报销二等座',
    parentContent: '第一章 交通标准：员工出差乘坐高铁默认报销二等座，特殊情况需提前审批。',
    score: 0.032,
    matchType: 'hybrid',
  },
  {
    index: 2,
    documentId: 'aikbd_2',
    documentTitle: '财务审批权限表',
    categoryId: 'finance',
    parentChunkId: 'aikbp_2',
    sectionTitle: '第三条 专项审批',
    pageNumber: 5,
    snippet: '超过 5000 元需财务总监复核',
    parentContent: '第三条 专项审批：单笔金额超过 5000 元的差旅报销需财务总监复核。',
    score: 0.016,
    matchType: 'sparse',
  },
];

describe('M19 AiCitationList 知识库引用溯源角标 ([REQ-02-05])', () => {
  it('应渲染 [1]、[2] 角标，点击原位展开制度父段落原文，再次点击收起', () => {
    render(<AiCitationList citations={MOCK_CITATIONS} locale="zh-CN" />);

    const badge1 = screen.getByTestId('citation-badge-1');
    const badge2 = screen.getByTestId('citation-badge-2');
    expect(badge1.textContent).toContain('[1]');
    expect(badge1.textContent).toContain('2026 差旅报销制度');
    expect(badge2.textContent).toContain('[2]');
    expect(screen.queryByTestId('citation-detail-panel')).toBeNull();

    // 点击 [1] 展开制度原文
    fireEvent.click(badge1);
    const panel = screen.getByTestId('citation-detail-panel');
    expect(panel.textContent).toContain('第 2 页');
    expect(screen.getByTestId('citation-parent-content').textContent).toContain(
      '员工出差乘坐高铁默认报销二等座',
    );

    // 切换点击 [2] 展示第二条原文
    fireEvent.click(badge2);
    expect(screen.getByTestId('citation-parent-content').textContent).toContain(
      '单笔金额超过 5000 元',
    );

    // 再次点击 [2] 收起
    fireEvent.click(badge2);
    expect(screen.queryByTestId('citation-detail-panel')).toBeNull();
  });

  it('renders custom matchType in both zh and en locales', () => {
    const customCitation: AiKnowledgeCitation = {
      index: 1,
      documentId: 'doc-custom',
      documentTitle: 'Custom Doc',
      categoryId: 'default',
      parentChunkId: 'chunk-1',
      snippet: 'custom snippet',
      parentContent: 'custom parent content',
      score: 0.99,
      matchType: 'custom_graph' as any,
    };

    const { rerender } = render(<AiCitationList citations={[customCitation]} locale="zh-CN" />);
    fireEvent.click(screen.getByTestId('citation-badge-1'));
    expect(screen.getByText('custom_graph')).toBeDefined();

    rerender(<AiCitationList citations={[customCitation]} locale="en-US" />);
    expect(screen.getByText('custom_graph')).toBeDefined();
  });
});
