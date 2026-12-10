import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { AgentChatPanel } from '../../src/components/AgentChatPanel';

describe('AgentChatPanel Component (UT-UI-14, UT-UI-15, REQ-01-03)', () => {
  it('统一面板交互：输入框回车发送与快捷指令点击发送 (UT-UI-14)', () => {
    const handleSend = vi.fn();
    render(
      <AgentChatPanel
        messages={[]}
        isLoading={false}
        onSend={handleSend}
        quickPrompts={['查询审批待办', '发起采购流程']}
      />,
    );

    // 1. 点击快捷推荐指令
    const promptBtn = screen.getByText('查询审批待办');
    fireEvent.click(promptBtn);
    expect(handleSend).toHaveBeenCalledWith('查询审批待办');

    // 2. 输入框输入并按 Enter 发送
    const textarea = screen.getByTestId('chat-input-textarea');
    fireEvent.change(textarea, { target: { value: '请假 3 天' } });
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false });

    expect(handleSend).toHaveBeenCalledWith('请假 3 天');

    // 3. Shift + Enter 换行不发送
    fireEvent.change(textarea, { target: { value: '第一行' } });
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: true });
    expect(handleSend).toHaveBeenCalledTimes(2);

    // 4. 输入法 IME 组合中回车不发送
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', shiftKey: false, keyCode: 229 });
    expect(handleSend).toHaveBeenCalledTimes(2);
    fireEvent.compositionEnd(textarea);
  });

  it('生成中状态展示停止生成按钮，点击触发 onStop (UT-UI-14)', () => {
    const handleStop = vi.fn();
    render(
      <AgentChatPanel
        messages={[{ id: '1', role: 'user', content: '测试' }]}
        isLoading={true}
        onSend={vi.fn()}
        onStop={handleStop}
      />,
    );

    // 生成中展示停止按钮，不展示发送按钮
    const stopBtn = screen.getByTestId('chat-stop-btn');
    expect(stopBtn).toBeDefined();
    expect(screen.queryByTestId('chat-send-btn')).toBeNull();

    fireEvent.click(stopBtn);
    expect(handleStop).toHaveBeenCalled();
  });

  it('弹窗内 Alert 警示条：有错误时渲染警示条与错误码 (UT-UI-15)', () => {
    render(
      <AgentChatPanel
        messages={[]}
        isLoading={false}
        onSend={vi.fn()}
        error={{
          code: 500,
          message: '网关服务暂时不可用',
          data: { isRetryable: true },
        }}
      />,
    );

    expect(screen.getByTestId('chat-error-alert')).toBeDefined();
    expect(screen.getAllByText('网关服务暂时不可用').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('错误编码: 500')).toBeDefined();
  });

  it('倒计时锁定与不可重试状态控制 (UT-UI-15)', () => {
    const handleRetry = vi.fn();
    const { rerender } = render(
      <AgentChatPanel
        messages={[]}
        isLoading={false}
        onSend={vi.fn()}
        onRetry={handleRetry}
        error={{
          code: 429,
          message: '请求频次超限',
          data: { isRetryable: true, retryAfterMs: 5000 },
        }}
        isRetryable={true}
        retryCountdown={5}
      />,
    );

    // 倒计时中展示秒数，不展示重试按钮
    expect(screen.getByTestId('retry-countdown')).toBeDefined();
    expect(screen.getByText('5s 后重试')).toBeDefined();
    expect(screen.queryByTestId('retry-button')).toBeNull();

    // 倒计时归零，重试按钮激活
    rerender(
      <AgentChatPanel
        messages={[]}
        isLoading={false}
        onSend={vi.fn()}
        onRetry={handleRetry}
        error={{
          code: 429,
          message: '请求频次超限',
          data: { isRetryable: true },
        }}
        isRetryable={true}
        retryCountdown={0}
      />,
    );

    const retryBtn = screen.getByTestId('retry-button');
    expect(retryBtn).toBeDefined();
    fireEvent.click(retryBtn);
    expect(handleRetry).toHaveBeenCalled();

    // 不可重试错误：展示不可重试徽标，绝对隐藏重试按钮
    rerender(
      <AgentChatPanel
        messages={[]}
        isLoading={false}
        onSend={vi.fn()}
        error={{
          code: 403,
          message: '无权访问该资源',
          data: { isRetryable: false },
        }}
        isRetryable={false}
        retryCountdown={0}
      />,
    );

    expect(screen.getByTestId('non-retryable-badge')).toBeDefined();
    expect(screen.getByText('不可重试')).toBeDefined();
    expect(screen.queryByTestId('retry-button')).toBeNull();
  });
});
