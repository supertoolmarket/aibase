import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ReasoningAccordion } from '../../src/components/ReasoningAccordion';

describe('Spike V-04: ReasoningAccordion 思考链折叠展示组件 (TC-UI-02, TC-V04-04)', () => {
  it('默认折叠，点击展开查看完整推理细节', () => {
    render(
      <ReasoningAccordion
        reasoning="根据当前租户规则，单笔报销金额大于 5000 元需主管审批"
        durationSeconds={3}
      />
    );

    // 默认折叠：内容不在 DOM 中
    expect(screen.getByTestId('reasoning-accordion')).toBeDefined();
    expect(screen.getByText(/思考过程 \(用时 3 秒\)/)).toBeDefined();
    expect(screen.queryByTestId('reasoning-content')).toBeNull();

    // 点击切换展开
    const toggleBtn = screen.getByTestId('reasoning-toggle');
    fireEvent.click(toggleBtn);

    // 展开后显示思考内容
    const content = screen.getByTestId('reasoning-content');
    expect(content).toBeDefined();
    expect(content.textContent).toContain('根据当前租户规则，单笔报销金额大于 5000 元需主管审批');

    // 再次点击折叠
    fireEvent.click(toggleBtn);
    expect(screen.queryByTestId('reasoning-content')).toBeNull();

  });

  it('空文本时优雅返回 null', () => {
    const { container } = render(<ReasoningAccordion reasoning="" />);
    expect(container.firstChild).toBeNull();
  });
});
