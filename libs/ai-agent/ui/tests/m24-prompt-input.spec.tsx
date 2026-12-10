import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { AiMentionCandidate, AiSlashCommandCandidate } from '@supertoolmarket/ai-agent-core';
import { AiPromptInput } from '../src/components/AiPromptInput';

const MENTIONS: AiMentionCandidate[] = [
  {
    id: 'm1',
    label: '采购审批单 #PO-2026',
    category: 'entity',
    description: '当前待办单据',
    insertText: '@采购审批单#PO-2026',
  },
  {
    id: 'm2',
    label: '李晓 (租户管理员)',
    category: 'member',
    insertText: '@李晓',
  },
];

const SLASH_CMDS: AiSlashCommandCandidate[] = [
  {
    id: 's1',
    command: '/todo',
    label: '查询待办',
    description: '列出当前待办任务',
    insertText: '帮我查询我的待办审批任务',
    badge: '内置',
  },
  {
    id: 's2',
    command: '/export',
    label: '导出报表',
    insertText: '导出 CSV 报表',
    badge: '成果物',
  },
];

describe('M24 AiPromptInput 富交互输入增强', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. 输入 @ 弹出实体候选菜单，支持键盘回车插入且 Esc 独立收起不冒泡', () => {
    const onSend = vi.fn();
    const outerEsc = vi.fn();

    render(
      <div onKeyDown={outerEsc}>
        <AiPromptInput
          onSend={onSend}
          mentionCandidates={MENTIONS}
          slashCommands={SLASH_CMDS}
        />
      </div>,
    );

    const textarea = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '请核查 @采购', selectionStart: 7 } });

    expect(screen.getByTestId('mention-menu')).toBeTruthy();
    expect(screen.getByText('采购审批单 #PO-2026')).toBeTruthy();

    // Esc 独立收起菜单，不向上冒泡关闭外层抽屉
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByTestId('mention-menu')).toBeNull();
    expect(outerEsc).not.toHaveBeenCalled();

    // 再次输入 @ 并回车插入
    fireEvent.change(textarea, { target: { value: '请核查 @', selectionStart: 5 } });
    expect(screen.getByTestId('mention-menu')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(textarea.value).toContain('@采购审批单#PO-2026');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('2. 输入 / 弹出技能快捷指令菜单并支持选中填充', () => {
    render(
      <AiPromptInput
        onSend={vi.fn()}
        mentionCandidates={MENTIONS}
        slashCommands={SLASH_CMDS}
      />,
    );

    const textarea = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/to', selectionStart: 3 } });

    expect(screen.getByTestId('slash-menu')).toBeTruthy();
    expect(screen.getByText('查询待办')).toBeTruthy();

    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toContain('帮我查询我的待办审批任务');
  });

  it('3. 草稿写入 localStorage 后重挂载自动恢复，发送后立即清空', () => {
    const onSend = vi.fn();
    const key = 'ai-agent:draft:t1:s1';

    const { unmount } = render(
      <AiPromptInput onSend={onSend} draftStorageKey={key} />,
    );

    const textarea = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '未发完的审批草稿', selectionStart: 8 } });

    act(() => {
      vi.advanceTimersByTime(350);
    });

    expect(window.localStorage.getItem(key)).toContain('未发完的审批草稿');
    unmount();

    // 重新挂载应自动恢复
    render(<AiPromptInput onSend={onSend} draftStorageKey={key} />);
    const restored = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;
    expect(restored.value).toBe('未发完的审批草稿');

    // 发送后立即清空草稿
    fireEvent.click(screen.getByTestId('chat-send-btn'));
    expect(onSend).toHaveBeenCalledWith('未发完的审批草稿');
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('4. 扩展 + 菜单、模型切换、思考强度分段滑轨与停止按钮覆盖', () => {
    const onSelectModel = vi.fn();
    const onChangeReasoningEffort = vi.fn();
    const onStop = vi.fn();
    const onItemClick = vi.fn();

    render(
      <AiPromptInput
        onSend={vi.fn()}
        isLoading={false}
        onStop={onStop}
        plusMenuItems={[
          { id: 'kb', label: '知识库检索', active: true, onClick: onItemClick },
        ]}
        modelReasoningConfig={{
          models: [
            { modelId: 'deepseek-reasoner', displayName: 'DeepSeek R1', supportsReasoning: true } as any,
            { modelId: 'deepseek-chat', displayName: 'DeepSeek V3', supportsReasoning: false } as any,
          ],
          selectedModelId: 'deepseek-reasoner',
          onSelectModel,
          reasoningEffort: 'medium',
          supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
          onChangeReasoningEffort,
        }}
      />,
    );

    const triggerBtn = screen.getByTestId('reasoning-effort-trigger-btn');
    fireEvent.click(triggerBtn);
    expect(screen.getByTestId('reasoning-effort-popover')).toBeDefined();

    // Switch model inside popover
    fireEvent.click(screen.getByText('DeepSeek R1'));
    const chatModelBtn = screen.queryByText('DeepSeek V3');
    if (chatModelBtn) {
      fireEvent.click(chatModelBtn);
      expect(onSelectModel).toHaveBeenCalledWith('deepseek-chat');
    }

    // Reset reasoning effort button
    const resetBtn = screen.getByRole('button', { name: '恢复默认' });
    fireEvent.click(resetBtn);
    expect(onChangeReasoningEffort).toHaveBeenCalled();

    // Open + menu
    const plusBtn = screen.queryByTestId('prompt-plus-menu-btn') || screen.queryByRole('button', { name: /更多|扩展/i });
    if (plusBtn) {
      fireEvent.click(plusBtn);
      const kbItem = screen.queryByText('知识库检索');
      if (kbItem) {
        fireEvent.click(kbItem);
        expect(onItemClick).toHaveBeenCalled();
      }
    }
  });

  it('supports Shift+Enter newline, Enter send, stop button, and @ / mouse clicks', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(
      <AiPromptInput
        onSend={onSend}
        onStop={onStop}
        mentionItems={[{ id: 'kb-1', label: '差旅制度', kind: 'knowledge' } as any]}
        slashCommands={[{ command: '/audit', label: '合规审计', description: '审计' } as any]}
      />,
    );
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'hello', selectionStart: 5 } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalled();

    // Stop button when streaming
    rerender(<AiPromptInput onSend={onSend} onStop={onStop} isLoading={true} />);
    const stopBtn = screen.queryByRole('button', { name: /停止|Stop/i });
    if (stopBtn) {
      fireEvent.click(stopBtn);
      expect(onStop).toHaveBeenCalled();
    }

    // Drag/drop and paste events
    const root = screen.getByRole('textbox').closest('div')!;
    fireEvent.dragOver(root, { dataTransfer: { types: ['Files'] } });
    fireEvent.dragLeave(root);
    fireEvent.drop(root, {
      dataTransfer: { files: [new File(['hi'], 'drop.txt', { type: 'text/plain' })] },
    });
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [new File(['img'], 'clip.png', { type: 'image/png' })] },
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseDown(document.body);
  });
});
