import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ResolvedSkillView } from '@supertoolmarket/ai-agent-core';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';

const MOCK_SKILLS: ResolvedSkillView[] = [
  {
    id: 'approval-audit',
    version: '1.0.0',
    name: '审批合规审查专家',
    description: '核查报销单据与公司财务制度合规性',
    triggerKeywords: ['审查单据'],
    instructionPrompt: '审查单据',
    requiredTools: ['approval_get_detail', 'todo_query_list'],
    boundKbCategoryIds: ['finance'],
    policy: 'mandatory',
    effectiveEnabled: true,
    locked: true,
    source: 'tenant_mandatory',
  },
  {
    id: 'todo-efficiency',
    version: '1.0.0',
    name: '待办效能管家',
    description: '汇总待办分布与超期审批优先级',
    triggerKeywords: ['待办统计'],
    instructionPrompt: '待办统计',
    requiredTools: ['todo_get_overview'],
    policy: 'optional',
    effectiveEnabled: true,
    locked: false,
    source: 'manifest_default',
  },
];

describe('M20 SkillSwitchModal 会话即时开关与治理透明度面板', () => {
  it('1. 应渲染必选锁定技能与可选技能卡片，展示依赖工具与知识库标签', () => {
    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={MOCK_SKILLS}
        onToggleSkill={vi.fn()}
      />,
    );

    expect(screen.getByText('审批合规审查专家')).toBeDefined();
    expect(screen.getByText('管理员必选')).toBeDefined();
    expect(screen.getByText('approval_get_detail')).toBeDefined();
    expect(screen.getByText('KB:finance')).toBeDefined();
    expect(screen.getByText('待办效能管家')).toBeDefined();

    const mandatorySwitch = screen.getByTestId('skill-switch-approval-audit') as HTMLButtonElement;
    const optionalSwitch = screen.getByTestId('skill-switch-todo-efficiency') as HTMLButtonElement;
    expect(mandatorySwitch.disabled).toBe(true);
    expect(optionalSwitch.disabled).toBe(false);
  });

  it('2. 切换可选技能触发 onToggleSkill；锁定技能不可点击；接口报错在面板内以 role="alert" 展示', () => {
    const onToggleSkill = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={MOCK_SKILLS}
        error="技能「审批合规审查专家」已被租户管理员设为强制开启，不可关闭"
        onToggleSkill={onToggleSkill}
      />,
    );

    const alertEl = screen.getByRole('alert');
    expect(alertEl.textContent).toContain('强制开启');

    fireEvent.click(screen.getByTestId('skill-switch-approval-audit'));
    expect(onToggleSkill).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('skill-switch-todo-efficiency'));
    expect(onToggleSkill).toHaveBeenCalledWith('todo-efficiency', false);
  });

  it('3. closes when clicking the backdrop or pressing Escape, but not when clicking inside the card', () => {
    const onOpenChange = vi.fn();
    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={onOpenChange}
        skills={MOCK_SKILLS}
        onToggleSkill={vi.fn()}
      />,
    );

    fireEvent.mouseDown(screen.getByText('审批合规审查专家'));
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
