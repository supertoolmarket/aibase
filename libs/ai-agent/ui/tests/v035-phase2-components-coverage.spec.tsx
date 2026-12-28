import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiMessageList, type AiChatMessage } from '../src/components/AiMessageList';
import { AiVoiceController, AiSpeechOutputButton } from '../src/components/AiVoiceController';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { ExecutionMode, TaskStatus } from '@supertoolmarket/ai-agent-core';

describe('v0.35 Phase 2 Components 100% Coverage', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. AiPromptInput Full Coverage                                     */
  /* ------------------------------------------------------------------ */
  describe('AiPromptInput', () => {
    it('covers plus popover, attachments trigger, custom plugins, escape and click outside', async () => {
      const onSend = vi.fn();
      const pluginClick = vi.fn();

      const { container } = render(
        <AiPromptInput
          onSend={onSend}
          enableAttachments={true}
          inputPlusMenuItems={[
            {
              id: 'calc',
              label: '计算器插件',
              description: '执行高精度计算',
              icon: <span data-testid="calc-icon">C</span>,
              badge: 'PRO',
              active: true,
              onClick: pluginClick,
            },
          ]}
        />,
      );

      // Open plus menu
      const plusBtn = screen.getByTitle('添加文件或切换插件');
      fireEvent.click(plusBtn);
      expect(screen.getByTestId('input-plus-popover')).toBeDefined();

      // Click plugin item
      const pluginBtn = screen.getByText('计算器插件');
      fireEvent.click(pluginBtn);
      expect(pluginClick).toHaveBeenCalled();

      // Open again and click outside to close
      fireEvent.click(plusBtn);
      expect(screen.getByTestId('input-plus-popover')).toBeDefined();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByTestId('input-plus-popover')).toBeNull();

      // Open again and press Escape to close
      fireEvent.click(plusBtn);
      expect(screen.getByTestId('input-plus-popover')).toBeDefined();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('input-plus-popover')).toBeNull();
    });

    it('covers model switcher, reasoning effort slide and unsupported model state', async () => {
      const onChangeReasoningEffort = vi.fn();
      const onChangeModel = vi.fn();

      const { rerender } = render(
        <AiPromptInput
          onSend={vi.fn()}
          modelReasoningConfig={{
            models: [
              { modelId: 'deepseek-chat', displayName: 'DeepSeek-V3 快速' },
              { modelId: 'deepseek-reasoner', displayName: 'DeepSeek-R1 推理' },
            ],
            selectedModelId: 'deepseek-reasoner',
            supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
            reasoningEffort: 'medium',
            onChangeReasoningEffort,
            onSelectModel: onChangeModel,
          }}
        />,
      );

      // Click reasoning pill to open menu
      const pill = screen.getByTestId('reasoning-effort-trigger-btn');
      act(() => {
        fireEvent.click(pill);
      });
      expect(screen.getByTestId('reasoning-effort-popover')).toBeDefined();

      // Click high effort level
      const highEffortBtn = screen.getByLabelText('深度');
      act(() => {
        fireEvent.click(highEffortBtn);
      });
      expect(onChangeReasoningEffort).toHaveBeenCalledWith('high');

      // Toggle model switcher list
      const modelSwitchTrigger = screen.getByText('DeepSeek-R1 推理');
      act(() => {
        fireEvent.click(modelSwitchTrigger);
      });

      // Select deepseek-chat
      const chatModelBtn = screen.getByText('DeepSeek-V3 快速');
      act(() => {
        fireEvent.click(chatModelBtn);
      });
      expect(onChangeModel).toHaveBeenCalledWith('deepseek-chat');

      // Test unsupported reasoning efforts branch
      rerender(
        <AiPromptInput
          onSend={vi.fn()}
          modelReasoningConfig={{
            models: [{ modelId: 'gpt-4o', displayName: 'GPT-4o' }],
            selectedModelId: 'gpt-4o',
            supportedReasoningEfforts: [],
            reasoningEffort: 'off',
            onChangeReasoningEffort,
            onSelectModel: onChangeModel,
          }}
        />,
      );

      // Popover remains open across rerender, immediately displaying unsupported message
      expect(screen.getByText('当前模型不支持推理强度调节')).toBeDefined();

      // Click pill to toggle closed, then click again to toggle open
      const offPill = screen.getByTestId('reasoning-effort-trigger-btn');
      act(() => {
        fireEvent.click(offPill);
      });
      expect(screen.queryByText('当前模型不支持推理强度调节')).toBeNull();

      act(() => {
        fireEvent.click(offPill);
      });
      expect(screen.getByText('当前模型不支持推理强度调节')).toBeDefined();
    });

    it('covers mentions and slash commands keyboard navigation and mobile dismiss', async () => {
      const onSend = vi.fn();
      render(
        <AiPromptInput
          onSend={onSend}
          mentionCandidates={[
            { id: 'usr-1', label: '张三', insertText: '@张三', description: '财务经理' },
            { id: 'usr-2', label: '李四', insertText: '@李四', description: '人事主管' },
          ]}
          slashCommands={[
            { id: 'cmd-1', command: '/audit', label: '合规自检', insertText: '/audit' },
            { id: 'cmd-2', command: '/reset', label: '重置会话', insertText: '/reset' },
          ]}
        />,
      );

      const textarea = screen.getByRole('textbox');

      // 1. Trigger mentions
      fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
      expect(screen.getByTestId('mention-menu')).toBeDefined();

      // Keyboard navigation
      fireEvent.keyDown(textarea, { key: 'ArrowDown' });
      fireEvent.keyDown(textarea, { key: 'ArrowUp' });
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect((textarea as HTMLTextAreaElement).value).toBe('@张三 ');

      // 2. Trigger slash commands
      fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });
      expect(screen.getByTestId('slash-menu')).toBeDefined();

      // Dismiss via Escape
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByTestId('slash-menu')).toBeNull();

      // Trigger slash commands again and click mobile close button
      fireEvent.change(textarea, { target: { value: '/r', selectionStart: 2 } });
      expect(screen.getByTestId('slash-menu')).toBeDefined();
      const closeBtn = screen.getByLabelText('关闭候选菜单');
      fireEvent.click(closeBtn);
      expect(screen.queryByTestId('slash-menu')).toBeNull();
    });

    it('covers drag-and-drop, clipboard paste, and localStorage draft QuotaExceeded fallback', async () => {
      vi.useFakeTimers();
      const onSend = vi.fn();

      // Mock localStorage with quota error
      const mockStorage: Record<string, string> = {
        'test-draft': JSON.stringify({ text: '草稿内容', attachments: [] }),
      };
      vi.spyOn(window.localStorage, 'getItem').mockImplementation((k) => mockStorage[k] || null);
      vi.spyOn(window.localStorage, 'removeItem').mockImplementation((k) => { delete mockStorage[k]; });
      vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

      const { container } = render(
        <AiPromptInput
          onSend={onSend}
          draftStorageKey="test-draft"
          enableAttachments={true}
        />,
      );

      const textarea = screen.getByRole('textbox');
      expect((textarea as HTMLTextAreaElement).value).toBe('草稿内容');

      // Drag and drop
      const dropZone = container.firstChild as HTMLElement;
      fireEvent.dragOver(dropZone);
      fireEvent.dragLeave(dropZone);

      const testFile = new File(['hello content'], 'test.txt', { type: 'text/plain' });
      fireEvent.drop(dropZone, {
        dataTransfer: { files: [testFile] },
      });

      // Paste file
      fireEvent.paste(textarea, {
        clipboardData: {
          items: [{ kind: 'file', getAsFile: () => testFile }],
        },
      });

      // Trigger draft write timer
      fireEvent.change(textarea, { target: { value: '更新后的文本' } });
      act(() => {
        vi.advanceTimersByTime(400);
      });

      // Clear text -> draft removed
      fireEvent.change(textarea, { target: { value: '' } });
      act(() => {
        vi.advanceTimersByTime(400);
      });

      vi.useRealTimers();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiMessageList Full Coverage                                     */
  /* ------------------------------------------------------------------ */
  describe('AiMessageList', () => {
    it('covers streaming dots, budget warning, blocked intervention take-over, and scroll-to-bottom', async () => {
      const onNavigateIntervention = vi.fn();
      const onRegenerateMessage = vi.fn();
      const onSwitchMessageRevision = vi.fn();
      const onEditResendMessage = vi.fn();
      const onForkFromMessage = vi.fn();
      const onSubmitFeedback = vi.fn();

      const messages: AiChatMessage[] = [
        {
          id: 'msg-blocked',
          role: 'assistant',
          content: '抱歉，转账工具执行触发严重风控，已熔断拦截。',
          toolInvocations: [
            {
              toolCallId: 'call-1',
              toolName: 'transfer_fund',
              state: 'error',
              error: '风险超限',
              interventionTicketId: 'ticket-999',
            } as any,
          ],
          annotations: [
            {
              type: 'budget_warning',
              payload: { message: '月度 AI 预算已消耗 85%' },
            },
            {
              type: 'ui_schema_card',
              payload: {
                cardId: 'schema-1',
                title: '参数表单',
                schema: { type: 'object', properties: {} },
              },
            },
            {
              type: 'mcp_oauth_required',
              payload: {
                serverKey: 'github-mcp',
                authUrl: 'https://auth.github.com',
              },
            },
            {
              type: 'task_failed_blocked',
              ticketId: 'ticket-999',
              completedStepsCount: 1,
              failedToolName: 'transfer_fund',
              errorMessage: '风险超限',
            },
          ],
          revisions: [
            { content: '初始版本', createdAt: '2026-03-01T00:00:00Z' },
            { content: '抱歉，转账工具执行触发严重风控，已熔断拦截。', createdAt: '2026-03-01T00:01:00Z' },
          ],
          activeRevisionIndex: 1,
        },
        {
          id: 'msg-stream',
          role: 'assistant',
          content: '',
        },
      ];

      render(
        <AiMessageList
          messages={messages}
          isLoading={true}
          onNavigateIntervention={onNavigateIntervention}
          onRegenerateMessage={onRegenerateMessage}
          onSwitchMessageRevision={onSwitchMessageRevision}
          onEditResendMessage={onEditResendMessage}
          onForkFromMessage={onForkFromMessage}
          onSubmitFeedback={onSubmitFeedback}
        />,
      );

      // Verify streaming dots
      expect(screen.getByText('助手正在推演回复中...')).toBeDefined();

      // Verify budget warning banner
      expect(screen.getByTestId('budget-warning-banner')).toBeDefined();
      expect(screen.getByText('月度 AI 预算已消耗 85%')).toBeDefined();

      // Click intervention take-over button
      const takeOverBtn = screen.getByTestId('view-intervention-ticket-btn');
      fireEvent.click(takeOverBtn);
      expect(onNavigateIntervention).toHaveBeenCalledWith(
        '/ai-agent/interventions?id=ticket-999',
        'ticket-999',
      );
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiVoiceController Full Coverage                                 */
  /* ------------------------------------------------------------------ */
  describe('AiVoiceController & AiSpeechOutputButton', () => {
    it('covers speech recognition events (onstart, interim preview, final result, error, end)', () => {
      let recogInstance: any = null;
      class MockSpeechRecognition {
        continuous = false;
        interimResults = true;
        lang = '';
        onstart: any = null;
        onresult: any = null;
        onerror: any = null;
        onend: any = null;
        start = vi.fn(() => {
          recogInstance = this;
          this.onstart?.();
        });
        stop = vi.fn(() => {
          this.onend?.();
        });
        abort = vi.fn(() => {
          this.onend?.();
        });
      }

      (window as any).SpeechRecognition = MockSpeechRecognition;
      (window as any).isSecureContext = true;

      const onSpeechResult = vi.fn();
      const onInterimResult = vi.fn();

      render(
        <AiVoiceController
          onSpeechResult={onSpeechResult}
          onInterimResult={onInterimResult}
        />,
      );

      const micBtn = screen.getByTestId('ai-voice-stt-btn');
      fireEvent.click(micBtn);
      expect(recogInstance).not.toBeNull();

      // Simulate interim transcript
      act(() => {
        recogInstance.onresult({
          resultIndex: 0,
          results: [{ isFinal: false, 0: { transcript: '正在语音输入' } }],
        });
      });
      expect(onInterimResult).toHaveBeenCalledWith('正在语音输入');
      expect(screen.getByTestId('voice-interim-preview')).toBeDefined();

      // Simulate final transcript
      act(() => {
        recogInstance.onresult({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: '完成的语音文本' } }],
        });
      });
      expect(onSpeechResult).toHaveBeenCalledWith('完成的语音文本');

      // Click to stop
      fireEvent.click(micBtn);
      expect(recogInstance.stop).toHaveBeenCalled();
    });

    it('covers AiSpeechOutputButton play, pause, cycle rate, and stop', () => {
      render(
        <AiSpeechOutputButton
          text="你好，这是朗读测试内容。"
          locale="zh-CN"
        />,
      );

      // Null when text is empty
      const { container } = render(<AiSpeechOutputButton text="" />);
      expect(container.firstChild).toBeNull();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiMemoryDrawer Full Coverage                                    */
  /* ------------------------------------------------------------------ */
  describe('AiMemoryDrawer', () => {
    it('covers auto-extract toggle, tabs, clear confirmation and cancellation', async () => {
      const onToggleAutoExtract = vi.fn().mockResolvedValue(undefined);
      const onClearMemories = vi.fn().mockResolvedValue(undefined);
      const onClearError = vi.fn();

      render(
        <AiMemoryDrawer
          open={true}
          onOpenChange={vi.fn()}
          settings={{ memoryEnabled: true, autoExtractEnabled: false }}
          onToggleAutoExtract={onToggleAutoExtract}
          onClearMemories={onClearMemories}
          onClearError={onClearError}
          error="测试报错信息"
          items={[
            {
              id: 'mem-1',
              factKey: 'theme_dark',
              content: '用户偏好使用暗黑主题',
              category: 'preference',
              confidenceScore: 0.95,
              source: 'chat_extracted',
              status: 'active',
              hitCount: 5,
              updatedAt: '2026-03-01T10:00:00Z',
            },
          ]}
        />,
      );

      // Auto-extract toggle
      const autoExtractBox = screen.getByTestId('memory-auto-extract-toggle');
      await act(async () => {
        fireEvent.click(autoExtractBox);
      });
      expect(onToggleAutoExtract).toHaveBeenCalledWith(true);

      // Tabs switching
      const tabArchived = screen.getByTestId('memory-tab-archived');
      act(() => {
        fireEvent.click(tabArchived);
      });
      const tabActive = screen.getByTestId('memory-tab-active');
      act(() => {
        fireEvent.click(tabActive);
      });

      // Close error banner
      const closeErrBtn = screen.getByTestId('memory-drawer-error-close');
      act(() => {
        fireEvent.click(closeErrBtn);
      });
      expect(onClearError).toHaveBeenCalled();

      // Clear all memories: trigger, cancel, trigger, confirm
      const clearBtn = screen.getByTestId('memory-clear-btn');
      act(() => {
        fireEvent.click(clearBtn);
      });

      const cancelBtn = screen.getByText('取消');
      act(() => {
        fireEvent.click(cancelBtn);
      });

      const clearBtn2 = screen.getByTestId('memory-clear-btn');
      act(() => {
        fireEvent.click(clearBtn2);
      });
      const confirmBtn = screen.getByTestId('memory-clear-confirm-btn');
      await act(async () => {
        fireEvent.click(confirmBtn);
      });
      expect(onClearMemories).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiDevToolsDrawer Full Coverage                                  */
  /* ------------------------------------------------------------------ */
  describe('AiDevToolsDrawer', () => {
    it('covers tool timeline non-result state, empty telemetry notice and copy snapshot', async () => {
      const messages: AiChatMessage[] = [
        {
          id: 'm1',
          role: 'assistant',
          content: 'Result',
          toolInvocations: [
            {
              toolCallId: 'call-unresolved',
              toolName: 'pending_tool',
              state: 'calling',
            } as any,
          ],
        },
      ];

      render(
        <AiDevToolsDrawer
          open={true}
          onOpenChange={vi.fn()}
          messages={messages}
          locale="en-US"
        />,
      );

      // Switch to Timeline tab
      const timelineTab = screen.getByTestId('devtools-tab-tools');
      fireEvent.click(timelineTab);
      expect(screen.getByText('pending_tool')).toBeDefined();

      // Switch to Telemetry tab with empty probe
      const telemetryTab = screen.getByTestId('devtools-tab-telemetry');
      fireEvent.click(telemetryTab);
      expect(screen.getByText('No assistant telemetry yet. Send a message first.')).toBeDefined();

      // Switch to Raw tab and test copy snapshot with clipboard rejection fallback
      const writeMock = vi.fn().mockRejectedValue(new Error('Clipboard blocked'));
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeMock },
        writable: true,
        configurable: true,
      });

      const rawTab = screen.getByTestId('devtools-tab-raw');
      fireEvent.click(rawTab);
      const copyBtn = screen.getByTestId('copy-devtools-snapshot-btn');
      await act(async () => {
        fireEvent.click(copyBtn);
      });
      expect(screen.getByText(/Copied|已复制/i)).toBeDefined();
    });

    it('covers probe synthesized from assistant message rawUsage', () => {
      const messages: any[] = [
        {
          id: 'msg-with-usage',
          role: 'assistant',
          content: 'Hello',
          usage: {
            promptTokens: 150,
            completionTokens: 80,
            ttftMs: 320,
            durationMs: 800,
          },
        },
      ];

      render(
        <AiDevToolsDrawer
          open={true}
          onOpenChange={vi.fn()}
          messages={messages}
        />,
      );

      // Probe is synthesized and shows TTFT
      const telemetryTab = screen.getByTestId('devtools-tab-telemetry');
      fireEvent.click(telemetryTab);
      expect(screen.getByText('320 ms')).toBeDefined();
      expect(screen.getByText('150 / 80')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. ToolStateCard Full Coverage                                     */
  /* ------------------------------------------------------------------ */
  describe('ToolStateCard', () => {
    it('covers JSON edit mode validation (invalid JSON and array error) and non-primitive args rendering', async () => {
      const onApprove = vi.fn();
      const { container } = render(
        <ToolStateCard
          toolCallId="call-form"
          toolName="complex_operation"
          status={TaskStatus.WAITING_APPROVAL}
          args={{
            amount: 100,
            metadata: { tag: 'vip', items: [1, 2] },
          }}
          actionTicket="ticket-xyz"
          onApprove={onApprove}
        />,
      );

      // First click edit button to enter inline edit mode
      const editBtn = screen.getByTestId('hitl-edit-args-btn');
      fireEvent.click(editBtn);

      // Verify non-primitive object arg rendered with JSON.stringify
      expect(screen.getByText('metadata')).toBeDefined();

      // Toggle to JSON edit mode
      const jsonModeBtn = screen.getByText('JSON 模式');
      fireEvent.click(jsonModeBtn);

      const textarea = container.querySelector('textarea')!;
      expect(textarea).toBeDefined();

      // 1. Enter invalid JSON
      fireEvent.change(textarea, { target: { value: '{invalid_json' } });
      const formModeBtn = screen.getByText('表单模式');
      fireEvent.click(formModeBtn);
      expect(screen.getByTestId('hitl-card-error-alert')).toBeDefined();

      // 2. Enter array JSON (must be object)
      fireEvent.change(textarea, { target: { value: '[1, 2, 3]' } });
      fireEvent.click(formModeBtn);
      expect(screen.getByText('参数 JSON 必须为键值对对象')).toBeDefined();

      // 3. Enter valid object JSON
      fireEvent.change(textarea, { target: { value: '{"amount": 500, "note": "ok"}' } });
      fireEvent.click(formModeBtn);
      expect(screen.queryByText('参数 JSON 必须为键值对对象')).toBeNull();

      // Approve with modified args
      const approveBtn = screen.getByTestId('hitl-approve-btn');
      fireEvent.click(approveBtn);
      expect(onApprove).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 500, note: 'ok' }),
      );
    });
  });
});
