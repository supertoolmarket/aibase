import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  AgentChatPanel,
  AgentDrawer,
  AgentFloatingTrigger,
  ReasoningAccordion,
  CodeBlock,
} from '../../src';

describe('UT-UI-03: Components i18n Adaptation', () => {
  it('should render English texts in AgentChatPanel when locale is en-US', () => {
    const onSend = vi.fn();
    render(
      <AgentChatPanel
        locale="en-US"
        messages={[]}
        isLoading={false}
        onSend={onSend}
      />
    );

    const textarea = screen.getByTestId('chat-input-textarea');
    expect(textarea.getAttribute('placeholder')).toBe(
      'Type a message, Enter to send, Shift + Enter for new line...'
    );

    const sendBtn = screen.getByTestId('chat-send-btn');
    expect(sendBtn.getAttribute('aria-label')).toBe('Send');

    // 验证空列表提示文本
    expect(screen.getByTestId('ai-message-list-empty').textContent).toContain(
      'Hello! I am your AI assistant, how can I help you today?'
    );
  });

  it('should render Japanese texts in AgentDrawer and mode controls', () => {
    const onOpenChange = vi.fn();
    const onModeChange = vi.fn();

    render(
      <AgentDrawer
        open={true}
        onOpenChange={onOpenChange}
        onModeChange={onModeChange}
        mode="drawer"
        locale="ja-JP"
      >
        <div>Content</div>
      </AgentDrawer>
    );

    // 默认标题回退到日文字典
    expect(screen.getByText('AIビジネスアシスタント')).toBeDefined();

    // 关闭按钮 aria-label 走日文
    const closeBtn = screen.getByRole('button', { name: 'アシスタントパネルを閉じる' });
    expect(closeBtn).toBeDefined();

    // 模式切换按钮走日文
    const fullscreenBtn = screen.getByRole('button', { name: '全画面モード' });
    expect(fullscreenBtn).toBeDefined();
  });

  it('should render correct aria-label and title in AgentFloatingTrigger for en-US', () => {
    render(
      <AgentFloatingTrigger
        locale="en-US"
        unreadCount={3}
        isOpen={false}
      />
    );

    const triggerBtn = screen.getByRole('button');
    expect(triggerBtn.getAttribute('aria-label')).toBe('AI Assistant (3 unread messages)');
    expect(triggerBtn.getAttribute('title')).toBe('AI Assistant (Ctrl+J)');
  });

  it('should render localized toggle label in ReasoningAccordion', () => {
    const { unmount } = render(
      <ReasoningAccordion
        reasoning="Here is the detailed thought process"
        locale="en-US"
        durationSeconds={3}
      />
    );

    expect(screen.getByTestId('reasoning-toggle').textContent).toContain('Reasoning process (3s)');
    unmount();

    render(
      <ReasoningAccordion
        reasoning="深く思考中"
        locale="ja-JP"
        isStreaming={true}
      />
    );
    expect(screen.getByTestId('reasoning-toggle').textContent).toContain('深く思考・推論中...');
  });

  it('should render localized copy button in CodeBlock', () => {
    render(
      <CodeBlock
        code="const a = 1;"
        language="ts"
        locale="en-US"
      />
    );

    const copyBtn = screen.getByRole('button', { name: 'Copy' });
    expect(copyBtn).toBeDefined();
  });
});
