import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  AiAdminProvider,
  AiKnowledgeManager,
  AiProviderManager,
  AiSkillStudio,
  AiToolMarketplace,
  AiInterventionManager,
  AgentDrawer,
  AiMemoryDrawer,
  AiMessageList,
  AiPromptInput,
  AiSessionSidebar,
  AiVoiceController,
  ToolStateCard,
  AiDevToolsDrawer,
  DynamicSchemaCard,
  AgentThemeProvider,
} from '../src';
import { validateDynamicSchemaValues } from '../src/cards/DynamicSchemaCard';
import type {
  AiAdminHttpClient,
  AiChatMessage,
  AiSessionSummary,
  AiUserMemoryItem,
} from '@supertoolmarket/ai-agent-core';
import { TaskStatus, ExecutionMode } from '@supertoolmarket/ai-agent-core';

describe('v0.35 Phase 2: Lock 100% Branches Final Sweep', () => {
  let originalInnerWidth: number;

  beforeEach(() => {
    originalInnerWidth = window.innerWidth;
    window.innerWidth = 1200;
  });

  afterEach(() => {
    window.innerWidth = originalInnerWidth;
    vi.restoreAllMocks();
  });

  it('covers DynamicSchemaCard raw defined and undefined in direct validation', () => {
    // 1. undefined raw
    const errs1 = validateDynamicSchemaValues(
      [{ name: 'f1', label: 'Field 1', type: 'text', required: true }],
      {},
    );
    expect(errs1.f1).toBeDefined();

    // 2. defined raw
    const errs2 = validateDynamicSchemaValues(
      [{ name: 'f1', label: 'Field 1', type: 'text', required: true }],
      { f1: 'val' },
    );
    expect(errs2.f1).toBeUndefined();

    render(
      <DynamicSchemaCard
        payload={{
          cardId: 'dyn-both',
          title: 'Both Values',
          fields: [
            { name: 'withVal', label: 'With Value', type: 'text', required: true },
            { name: 'withoutVal', label: 'Without Value', type: 'text', required: false },
          ],
        }}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /提交/ }));
  });

  it('covers AgentDrawer contextTheme themeColor full and leftNav present vs absent in resize', () => {
    // 1. With mock [data-sidebar="sidebar"] and mode="sidebar"
    const mockNav = document.createElement('div');
    mockNav.setAttribute('data-sidebar', 'sidebar');
    Object.defineProperty(mockNav, 'getBoundingClientRect', {
      value: () => ({ width: 200 }),
    });
    document.body.appendChild(mockNav);

    const onWidthChange = vi.fn();
    const { unmount } = render(
      <AgentThemeProvider themeColor="full">
        <AgentDrawer
          open={true}
          onOpenChange={vi.fn()}
          mode="sidebar"
          showSessionSidebar={true}
          isSessionSidebarOpen={true}
          sidebarWidth={400}
          onSidebarWidthChange={onWidthChange}
          sessions={[]}
        >
          <div>Drawer Content</div>
        </AgentDrawer>
      </AgentThemeProvider>,
    );

    const resizeHandle = screen.getByLabelText('调整侧边栏宽度');
    fireEvent.mouseDown(resizeHandle, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 120 });
    fireEvent.mouseUp(window);
    expect(onWidthChange).toHaveBeenCalled();

    unmount();
    mockNav.remove();

    // 2. Without mock leftNav (leftNav is null) and fallback auto
    const { unmount: unmount2 } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="sidebar"
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sidebarWidth={400}
        onSidebarWidthChange={onWidthChange}
        sessions={[]}
      >
        <div>Drawer Content</div>
      </AgentDrawer>,
    );

    const resizeHandle2 = screen.getByLabelText('调整侧边栏宽度');
    fireEvent.mouseDown(resizeHandle2, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 80 });
    fireEvent.mouseUp(window);

    unmount2();
  });

  it('covers AiMemoryDrawer en-US error fallback and loading with onRefresh', async () => {
    const memoryItem: AiUserMemoryItem = {
      id: 'mem-1',
      category: 'work',
      content: 'Likes Rust',
      pinned: false,
      createdAt: '2026-11-23T00:00:00Z',
      updatedAt: '2026-11-23T00:00:00Z',
    };

    const onRefresh = vi.fn();
    const { unmount } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[memoryItem]}
        settings={{ enabled: true, maxItems: 10, retentionDays: 30 }}
        loading={true}
        onRefresh={onRefresh}
        onUpdateMemory={vi.fn().mockRejectedValue({})}
        locale="en-US"
      />,
    );

    fireEvent.click(screen.getByTitle('Edit'));
    fireEvent.click(screen.getByRole('button', { name: /Save/i }));

    await waitFor(() => {
      expect(screen.getByText('Operation failed')).toBeDefined();
    });

    unmount();
  });

  it('covers AiMessageList fallback URLs, empty keys for annotations, revisions, user copy, and tool invocations', async () => {
    // Mock navigator.clipboard
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    // 1. Default props
    const { unmount: unmountDef } = render(<AiMessageList />);
    unmountDef();

    // 2. Revisions with activeRevisionIndex defined and undefined, plus annotations fallbacks
    const msg: AiChatMessage = {
      id: 'msg-fallbacks',
      role: 'assistant',
      content: 'Fallback MCPs',
      revisions: [
        { id: 'rev-0', content: 'Rev 0 content', createdAt: '2026-11-23T00:00:00Z' },
        { id: 'rev-1', content: 'Rev 1 content', createdAt: '2026-11-23T00:01:00Z' },
      ],
      activeRevisionIndex: 0,
      toolInvocations: [
        {
          toolCallId: 'call-1',
          toolName: 'sensitive_tool',
          state: 'result',
          executionMode: ExecutionMode.HUMAN_ONLY,
          result: { success: true },
        },
        {
          toolCallId: 'call-2',
          toolName: 'approval_tool',
          state: 'result',
          requiresApproval: true,
          result: { success: true },
        },
      ],
      annotations: [
        {
          type: 'task_failed_blocked',
          ticketId: '',
          failedToolName: 'test_tool',
          errorMessage: 'Failed step',
        },
        {
          type: 'mcp_oauth_required',
          payload: {
            authUrl: 'https://oauth.example.com',
          },
        },
        {
          type: 'mcp_elicitation',
          payload: {
            message: 'Provide info',
            schema: {},
          },
        },
        {
          type: 'ui_schema_card',
          payload: {
            title: 'Dynamic Form',
            fields: [],
          },
        },
        {
          type: 'ui_card',
          payload: {
            title: 'Action proposal',
            actions: [],
          },
        },
        {
          type: 'budget_warning',
          payload: {
            usageRatio: 0.88,
          },
        },
        {
          type: 'budget_warning',
          payload: {
            message: 'Custom warning message',
            usageRatio: 0.95,
          },
        },
      ],
    };

    const userMsg: AiChatMessage = {
      id: 'msg-user-1',
      role: 'user',
      content: 'Hello AI assistant',
    };

    const onNav = vi.fn();
    const { unmount } = render(
      <AiMessageList
        messages={[userMsg, msg]}
        locale="zh-CN"
        onNavigateIntervention={onNav}
        onRegenerateMessage={vi.fn()}
        onEditResendMessage={vi.fn()}
      />,
    );

    // User message copy
    const copyBtn = screen.getAllByTitle('复制内容')[0];
    fireEvent.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith('Hello AI assistant');

    const takeOverBtn = screen.getByTestId('view-intervention-ticket-btn');
    fireEvent.click(takeOverBtn);
    expect(onNav).toHaveBeenCalledWith('/ai-agent/interventions?id=', '');
    expect(screen.getByText('Custom warning message')).toBeDefined();

    // Scroll > 80 to show "回到底部" button and test programmatic scroll intermediate branch
    const scrollContainer = document.querySelector('[data-testid="ai-message-list-container"]');
    if (scrollContainer) {
      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 1000, configurable: true });
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 200, configurable: true });
      fireEvent.scroll(scrollContainer);
    }
    const scrollToBottomBtn = screen.getByTestId('scroll-to-bottom-btn');
    fireEvent.click(scrollToBottomBtn);
    // While isProgrammaticScrollRef is true, fire scroll with distanceToBottom > 40
    if (scrollContainer) {
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 400, configurable: true });
      fireEvent.scroll(scrollContainer);
    }

    unmount();

    // 3. Message with onForkFromMessage alone (testing the other side of onEditResendMessage || onForkFromMessage)
    const { unmount: unmount3 } = render(
      <AiMessageList
        messages={[userMsg]}
        locale="zh-CN"
        onForkFromMessage={vi.fn()}
      />,
    );
    unmount3();

    // 4. Message with revision whose content is undefined -> falls back to ?? msg.content
    const msgWithUndefRevContent: AiChatMessage = {
      id: 'msg-undef-rev-content',
      role: 'assistant',
      content: 'Fallback Base Content',
      revisions: [
        { id: 'rev-empty', content: undefined as any, createdAt: '2026-11-23T00:00:00Z' },
      ],
      activeRevisionIndex: 0,
    };
    const { unmount: unmount4 } = render(
      <AiMessageList
        messages={[msgWithUndefRevContent]}
        onRegenerateMessage={vi.fn()}
      />,
    );
    expect(screen.getByText('Fallback Base Content')).toBeDefined();
    unmount4();

    // 5. User message with NO action callbacks (hits false branch of (onEditResendMessage || onForkFromMessage))
    const { unmount: uPlainUser } = render(
      <AiMessageList
        messages={[{ id: 'u-plain', role: 'user', content: 'Plain user' }]}
      />,
    );
    uPlainUser();

    // 6. Assistant message with ONLY onSubmitFeedback (canShowActions is false, canShowFeedback is true)
    const { unmount: uFeedbackOnly } = render(
      <AiMessageList
        messages={[{ id: 'ast-feedback-only', role: 'assistant', content: 'Feedback only' }]}
        onSubmitFeedback={vi.fn()}
      />,
    );
    uFeedbackOnly();

    // 7. Assistant message with BOTH action and feedback
    const { unmount: uBoth } = render(
      <AiMessageList
        messages={[{ id: 'ast-both', role: 'assistant', content: 'Both actions and feedback' }]}
        onRegenerateMessage={vi.fn()}
        onSubmitFeedback={vi.fn()}
      />,
    );
    uBoth();

    // 8. Multiple assistant messages while isLoading is true (idx < length - 1 vs idx === length - 1)
    const { unmount: uStreamingMultiple } = render(
      <AiMessageList
        messages={[
          { id: 'ast-first', role: 'assistant', content: 'Previous assistant output' },
          { id: 'ast-streaming', role: 'assistant', content: 'Streaming right now' },
        ]}
        isLoading={true}
        onRegenerateMessage={vi.fn()}
      />,
    );
    uStreamingMultiple();
  });

  it('covers AiPromptInput send with only attachments and effort off display', () => {
    const storageKey = 'test-prompt-draft';
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        text: '',
        attachments: [
          {
            id: 'att-ready',
            name: 'doc.pdf',
            size: 1024,
            status: 'ready',
          },
        ],
        updatedAt: new Date().toISOString(),
      }),
    );

    const onSend = vi.fn();
    const { unmount } = render(
      <AiPromptInput
        onSend={onSend}
        draftStorageKey={storageKey}
        modelReasoningConfig={{
          currentModelId: 'm1',
          models: [{ modelId: 'm1', displayName: 'Model 1' }],
          reasoningEffort: 'off',
          supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
          onChangeModel: vi.fn(),
          onChangeReasoningEffort: vi.fn(),
        }}
      />,
    );

    // Click send with empty text but ready attachment -> sends auto prompt
    const sendBtn = screen.getByTestId('chat-send-btn');
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledWith(
      '请分析我上传的附件（doc.pdf）',
      expect.arrayContaining([expect.objectContaining({ id: 'att-ready' })]),
    );

    // Open reasoning popover to render effort 'off' active circle
    const effortBtn = screen.getByTestId('reasoning-effort-trigger-btn');
    fireEvent.click(effortBtn);
    expect(screen.getByLabelText('关闭')).toBeDefined();

    unmount();
    window.localStorage.removeItem(storageKey);

    // 2. Click send when isLoading is true -> returns early
    const onSend2 = vi.fn();
    const { unmount: uLoading } = render(
      <AiPromptInput
        onSend={onSend2}
        isLoading={true}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onSend2).not.toHaveBeenCalled();
    uLoading();
  });

  it('covers AiVoiceController interim results', () => {
    let resultHandler: ((e: any) => void) | null = null;
    (window as any).isSecureContext = true;
    (window as any).SpeechRecognition = vi.fn().mockImplementation(() => {
      const inst = {
        start: vi.fn(),
        stop: vi.fn(),
        abort: vi.fn(),
        onstart: null,
        onend: null,
        onerror: null,
        onresult: null as any,
      };
      Object.defineProperty(inst, 'onresult', {
        set(fn) {
          resultHandler = fn;
        },
        get() {
          return resultHandler;
        },
      });
      return inst;
    });

    const onInterim = vi.fn();
    const { unmount } = render(
      <AiVoiceController
        onInterimResult={onInterim}
      />,
    );

    fireEvent.click(screen.getByTestId('ai-voice-stt-btn'));
    if (resultHandler) {
      // 1. Interim text result
      (resultHandler as any)({
        resultIndex: 0,
        results: [{ 0: { transcript: 'interim text' }, isFinal: false }],
      });
      expect(onInterim).toHaveBeenCalledWith('interim text');

      // 2. Missing text result
      (resultHandler as any)({
        resultIndex: 0,
        results: [{ 0: undefined, isFinal: false }],
      });
    }

    unmount();
    delete (window as any).SpeechRecognition;
  });

  it('covers ToolStateCard draft reset and themeColor modes', () => {
    const { unmount } = render(
      <ToolStateCard
        toolName="test_tool"
        args={{ foo: 'bar' }}
        status={TaskStatus.WAITING_APPROVAL}
        canEditArgs={true}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '修改参数' }));
    fireEvent.click(screen.getByRole('button', { name: '重置原参数' }));
    unmount();

    const { unmount: u1 } = render(
      <ToolStateCard
        toolName="test_tool"
        args={{}}
        themeColor="full"
        status={TaskStatus.COMPLETED}
      />,
    );
    u1();

    const { unmount: u2 } = render(
      <AgentThemeProvider themeColor="auto">
        <ToolStateCard
          toolName="test_tool"
          args={{}}
          status={TaskStatus.COMPLETED}
        />
      </AgentThemeProvider>,
    );
    u2();
  });

  it('covers AiSessionSidebar empty title rename and en-US archive labels', () => {
    const activeSession: AiSessionSummary = {
      id: 's-empty-title',
      title: '',
      status: 'active',
      createdAt: '2026-11-23T00:00:00Z',
      updatedAt: '2026-11-23T00:00:00Z',
      messageCount: 0,
      pinned: false,
    };

    const archivedSession: AiSessionSummary = {
      id: 's-archived',
      title: 'Archived 1',
      status: 'archived',
      createdAt: '2026-11-23T00:00:00Z',
      updatedAt: '2026-11-23T00:00:00Z',
      messageCount: 0,
      pinned: false,
    };

    const { unmount } = render(
      <AiSessionSidebar
        sessions={[activeSession, archivedSession]}
        currentSessionId="s-empty-title"
        onSelectSession={vi.fn()}
        onCreateSession={vi.fn()}
        onArchiveSession={vi.fn()}
        onRenameSession={vi.fn()}
        locale="en-US"
      />,
    );

    // 1. Active session menu in en-US -> shows 'Archive'
    const menuBtns = screen.getAllByLabelText('会话操作菜单');
    fireEvent.click(menuBtns[0]);
    expect(screen.getByText('Archive')).toBeDefined();

    // Start rename with empty title -> setEditingTitle('')
    fireEvent.click(screen.getByText('Rename'));
    expect(screen.getByLabelText('编辑会话标题')).toBeDefined();

    // 2. Switch to archived tab and check 'Unarchive' in en-US
    fireEvent.click(screen.getByTestId('tab-archived-sessions'));
    const archivedMenuBtn = screen.getByLabelText('会话操作菜单');
    fireEvent.click(archivedMenuBtn);
    expect(screen.getByText('Unarchive')).toBeDefined();

    unmount();

    // 3. Active session menu in zh-CN -> shows '归档会话'
    const { unmount: uZh } = render(
      <AiSessionSidebar
        sessions={[activeSession]}
        currentSessionId="s-empty-title"
        onArchiveSession={vi.fn()}
        locale="zh-CN"
      />,
    );
    const zhMenuBtn = screen.getByLabelText('会话操作菜单');
    fireEvent.click(zhMenuBtn);
    expect(screen.getByText('归档会话')).toBeDefined();
    uZh();
  });

  it('covers AiDevToolsDrawer debug probe with rawUsage missing promptTokens and completionTokens', () => {
    const msg: AiChatMessage = {
      id: 'msg-probe-ttft',
      role: 'assistant',
      content: 'Output',
      annotations: [
        {
          type: 'debug_probe',
          payload: {
            taskId: 't-1',
            modelId: 'gpt-4',
            systemPrompt: 'Sys',
          },
        },
        {
          type: 'usage_metadata',
          ttftMs: 99,
        },
      ],
    };

    const { unmount } = render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        messages={[msg]}
        currentSessionId="s-1"
      />,
    );

    const telemetryTab = screen.getByTestId('devtools-tab-telemetry');
    fireEvent.click(telemetryTab);

    expect(screen.getByText('99 ms')).toBeDefined();
    unmount();
  });

  it('covers AiKnowledgeManager ingest with file and empty title', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async () => []),
      post: vi.fn(async (path: string, body: any) => {
        if (path.includes('/ai-agent/knowledge/documents/ingest')) {
          return {
            id: 'doc-auto-title',
            title: body.title || 'Untitled Doc',
            parentChunkCount: 1,
            childChunkCount: 1,
            version: 1,
          };
        }
        return {};
      }),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('上传制度文档')).toBeDefined();
    });

    fireEvent.click(screen.getByText('上传制度文档'));

    // Upload file with empty title
    const file = new File(['制度文本内容'], 'company-policy.txt', { type: 'text/plain' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Clear auto-filled title so title.trim() is empty
    const titleInput = document.getElementById('kb-title') as HTMLElement;
    fireEvent.change(titleInput, { target: { value: '   ' } });

    fireEvent.click(screen.getByRole('button', { name: '解析并入库' }));

    await waitFor(() => {
      expect(adminHttp.post).toHaveBeenCalledWith(
        '/ai-agent/knowledge/documents',
        expect.any(FormData),
      );
      const fd = adminHttp.post.mock.calls[0][1] as FormData;
      expect(fd.get('title')).toBeNull();
    });

    unmount();
  });

  it('covers AiProviderManager edit mode with empty timeoutMs', async () => {
    const existingProvider = {
      id: 'prov-timeout',
      providerId: 'prov-timeout',
      displayName: 'Timeout Provider',
      vendorPreset: 'openai',
      driverType: 'openai',
      baseUrl: 'https://api.openai.com',
      defaultModelId: 'gpt-4',
      timeoutMs: 30000,
      isDefault: false,
      enabled: true,
      hasApiKey: true,
    };

    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async () => ({ items: [existingProvider], presets: [], cacheStats: null })),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Timeout Provider')).toBeDefined();
    });

    // Edit and clear timeoutMs
    const editBtn = document.querySelector('button .lucide-pencil')?.parentElement as HTMLElement;
    fireEvent.click(editBtn);

    const timeoutInput = document.getElementById('provider-timeout') as HTMLElement;
    fireEvent.change(timeoutInput, { target: { value: '   ' } });

    fireEvent.click(screen.getByRole('button', { name: '保存并热生效' }));

    await waitFor(() => {
      expect(adminHttp.put).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/providers/prov-timeout'),
        expect.objectContaining({ timeoutMs: 60000 }),
      );
    });

    unmount();
  });
});
