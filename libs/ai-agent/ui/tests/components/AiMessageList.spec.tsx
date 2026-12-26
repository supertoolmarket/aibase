import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { AiMessageList, type AiChatMessage } from '../../src/components/AiMessageList';

describe('AiMessageList Component (UT-UI-12, UT-UI-13, REQ-01-03)', () => {
  beforeEach(() => {
    // Mock scrollIntoView
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('空状态展示友好提示', () => {
    render(<AiMessageList messages={[]} />);
    expect(screen.getByTestId('ai-message-list-empty')).toBeDefined();
    expect(screen.getByText(/暂无对话记录/)).toBeDefined();
  });

  it('正常渲染用户消息气泡、助手消息气泡与思考链折叠器 (UT-UI-12)', () => {
    const messages: AiChatMessage[] = [
      {
        id: '1',
        role: 'user',
        content: '请帮我查询当前的待办审批',
      },
      {
        id: '2',
        role: 'assistant',
        reasoning: '用户正在查询待办，需要调用 bpm_task 接口检索。',
        content: '为您查询到 2 条待办事项：\n1. 请假审批\n2. 采购申请',
      },
    ];

    render(<AiMessageList messages={messages} isLoading={false} />);

    // 用户气泡
    expect(screen.getByTestId('user-message-bubble')).toBeDefined();
    expect(screen.getByText('请帮我查询当前的待办审批')).toBeDefined();

    // 助手气泡
    expect(screen.getByTestId('assistant-message-bubble')).toBeDefined();
    expect(screen.getByText(/为您查询到 2 条待办事项/)).toBeDefined();

    // 思考过程组件
    expect(screen.getByTestId('reasoning-accordion')).toBeDefined();
    expect(screen.getByText('思考过程')).toBeDefined();
  });

  it('智能平滑吸底：初始挂载与消息更新触发 scrollIntoView', () => {
    const messages: AiChatMessage[] = [
      { id: '1', role: 'user', content: 'hello' },
    ];

    const { rerender } = render(<AiMessageList messages={messages} isLoading={false} />);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    // 助手消息流更新
    rerender(
      <AiMessageList
        messages={[
          ...messages,
          { id: '2', role: 'assistant', content: 'world' },
        ]}
        isLoading={true}
      />,
    );
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('向上滚动 > 80px 暂停自动吸底并显示“回到底部”悬浮按钮，点击后恢复 (UT-UI-13)', () => {
    const messages: AiChatMessage[] = [
      { id: '1', role: 'user', content: '长文本测试 1' },
      { id: '2', role: 'assistant', content: '长文本测试 2' },
    ];

    render(<AiMessageList messages={messages} isLoading={false} />);

    const container = screen.getByTestId('ai-message-list-container');

    // 模拟容器总高 1000px，可视区 400px，当前滚动在 400px (距底部 1000 - 400 - 400 = 200px > 80px)
    Object.defineProperty(container, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(container, 'scrollTop', { value: 400, configurable: true, writable: true });

    // 触发向上滚动
    act(() => {
      fireEvent.scroll(container);
    });

    // 出现“回到底部”悬浮按钮
    const scrollToBottomBtn = screen.getByTestId('scroll-to-bottom-btn');
    expect(scrollToBottomBtn).toBeDefined();

    // 点击“回到底部”
    act(() => {
      fireEvent.click(scrollToBottomBtn);
    });

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth' });
    // 按钮随即隐去
    expect(screen.queryByTestId('scroll-to-bottom-btn')).toBeNull();
  });

  it('正常渲染工具调用状态卡片列表 (ToolStateCard)', () => {
    const messages: AiChatMessage[] = [
      {
        id: '1',
        role: 'user',
        content: '查待办',
      },
      {
        id: '2',
        role: 'assistant',
        content: '这是您的待办列表',
        toolInvocations: [
          {
            state: 'result',
            toolCallId: 'tc-1',
            toolName: 'todo_overview',
            args: { lang: 'zh-CN' },
            result: { total: 41 },
          },
        ],
      },
    ];

    render(<AiMessageList messages={messages} isLoading={false} />);

    expect(screen.getByTestId('tool-invocations-list')).toBeDefined();
    expect(screen.getByText('todo_overview')).toBeDefined();
    expect(screen.getByText('执行完成')).toBeDefined();
  });

  it('用户消息支持鼠标选中文本与一键复制', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    const messages: AiChatMessage[] = [
      { id: '1', role: 'user', content: '请帮我查询当前的待办审批' },
    ];

    render(<AiMessageList messages={messages} isLoading={false} />);

    const textNode = screen.getByText('请帮我查询当前的待办审批');
    expect(textNode.classList.contains('select-text')).toBe(true);

    const copyBtn = screen.getByTitle('复制内容');
    fireEvent.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith('请帮我查询当前的待办审批');
  });

  it('folds consecutive completed preparatory tool steps into a collapsible Codex-style group while keeping final HITL card visible', () => {
    const messages: AiChatMessage[] = [
      { id: 'u1', role: 'user', content: '帮我发起员工请假' },
      {
        id: 'a1',
        role: 'assistant',
        content: '正在查询可发起流程列表',
        createdAt: 1700000000000,
        toolInvocations: [
          {
            state: 'result',
            toolCallId: 'tc-list',
            toolName: 'bpmn_list_launchable_processes',
            toolLabel: '查询可发起流程列表',
            result: { total: 1 },
          },
        ],
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '正在获取表单字段',
        createdAt: 1700000005000,
        toolInvocations: [
          {
            state: 'result',
            toolCallId: 'tc-form',
            toolName: 'bpmn_get_process_start_form',
            toolLabel: '获取流程发起表单结构',
            result: { fields: [] },
          },
        ],
      },
      {
        id: 'a3',
        role: 'assistant',
        content: '必填项已齐备，请核对后批准执行。',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'tc-start',
            toolName: 'bpmn_start_process',
            toolLabel: '发起审批流程',
            executionMode: 'hitl_confirm',
            requiresApproval: true,
            args: { processKeyOrId: 'leave_multi_form_demo' },
          },
        ],
      },
    ];

    render(
      <AiMessageList
        messages={messages}
        isLoading={false}
        onApproveTool={vi.fn()}
        onRejectTool={vi.fn()}
      />,
    );

    const group = screen.getByTestId('worked-steps-group');
    expect(group).toBeDefined();
    expect(screen.getByTestId('worked-steps-toggle').textContent).toContain('2 步操作');
    // Default collapsed: inner steps body is hidden until toggled
    expect(screen.queryByTestId('worked-steps-body')).toBeNull();
    // Final HITL card remains directly visible outside the folded group
    expect(screen.getByText('待审批确认')).toBeDefined();
    expect(screen.getByText('发起审批流程')).toBeDefined();

    // Expand folded group to inspect preparatory steps
    fireEvent.click(screen.getByTestId('worked-steps-toggle'));
    expect(screen.getByTestId('worked-steps-body')).toBeDefined();
    expect(screen.getByText('查询可发起流程列表')).toBeDefined();
    expect(screen.getByText('获取流程发起表单结构')).toBeDefined();
  });

  it('never folds failed tool calls into worked-steps-group and renders inline retry recovery', () => {
    const onRegenerate = vi.fn();
    const messages: AiChatMessage[] = [
      { id: 'u1', role: 'user', content: '查待办' },
      {
        id: 'a-fail',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'result',
            toolCallId: 'tc-err',
            toolName: 'todo_query',
            result: { isError: true, errorMessage: '上游服务超时' },
          },
        ],
      },
      {
        id: 'a-final',
        role: 'assistant',
        content: '查询遇到了临时故障。',
      },
    ];

    render(
      <AiMessageList
        messages={messages}
        isLoading={false}
        onRegenerateMessage={onRegenerate}
      />,
    );

    expect(screen.queryByTestId('worked-steps-group')).toBeNull();
    expect(screen.getByTestId('tool-error-alert').textContent).toContain('上游服务超时');
    fireEvent.click(screen.getByTestId('tool-retry-btn'));
    expect(onRegenerate).toHaveBeenCalledWith({
      messageId: 'a-fail',
      disableWriteTools: false,
    });
  });
});
