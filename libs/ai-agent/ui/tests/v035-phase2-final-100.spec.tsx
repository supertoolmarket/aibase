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
  AiAuditLogViewer,
  AgentDrawer,
  AiMemoryDrawer,
  AiMessageList,
  AiPromptInput,
  AiSessionSidebar,
  AiVoiceController,
  AiSpeechOutputButton,
  ToolStateCard,
  AiDevToolsDrawer,
  DynamicSchemaCard,
  McpElicitationCard,
} from '../src';
import type {
  AiAdminHttpClient,
  AiChatMessage,
  AiSessionSummary,
  AiUserMemoryItem,
} from '@supertoolmarket/ai-agent-core';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

describe('v0.35 Phase 2: Final 100% Branch Coverage Lock', () => {
  let originalInnerWidth: number;

  beforeEach(() => {
    originalInnerWidth = window.innerWidth;
    window.innerWidth = 1200;
  });

  afterEach(() => {
    window.innerWidth = originalInnerWidth;
    vi.restoreAllMocks();
  });

  it('covers DynamicSchemaCard and McpElicitationCard in zh-CN and en-US errors', async () => {
    // 1. DynamicSchemaCard null value
    const { unmount: u1 } = render(
      <DynamicSchemaCard
        payload={{
          cardId: 'dyn-null',
          title: 'Null Check',
          fields: [
            { name: 'optionalField', label: 'Optional', type: 'text', required: false },
          ],
          initialValues: {},
        }}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /提交/ }));
    u1();

    // 2. McpElicitationCard failure in zh-CN (fallback message)
    const rejectZh = vi.fn().mockRejectedValue({});
    const { unmount: u2 } = render(
      <McpElicitationCard
        request={{
          elicitationId: 'elic-err-zh',
          prompt: '请输入凭证',
          schema: {
            properties: {
              token: { type: 'string', title: 'Token' },
            },
          },
        }}
        onSubmitElicitation={rejectZh}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tok-zh' } });
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    await waitFor(() => {
      expect(screen.getByText('提交失败，请重试')).toBeDefined();
    });
    u2();

    // 3. McpElicitationCard failure in en-US
    const rejectEn = vi.fn().mockRejectedValue({});
    const { unmount: u3 } = render(
      <McpElicitationCard
        request={{
          elicitationId: 'elic-err-en',
          prompt: 'Enter credentials',
          schema: {
            properties: {
              token: { type: 'string', title: 'Token' },
            },
          },
        }}
        onSubmitElicitation={rejectEn}
        locale="en-US"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tok-en' } });
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    await waitFor(() => {
      expect(screen.getByText('Submission failed')).toBeDefined();
    });
    u3();
  });

  it('covers AgentDrawer sidebarWidth variations, and null leftNav resize', () => {
    // 1. Expanded without sidebarWidth (defaults to 680)
    const { unmount: u1 } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sidebarWidth={0}
        sessions={[]}
      >
        <div>Drawer Default</div>
      </AgentDrawer>,
    );
    expect(screen.getByText('Drawer Default')).toBeDefined();
    u1();

    // 2. Expanded with sidebarWidth + 256
    const { unmount: u2 } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sidebarWidth={500}
        sessions={[]}
      >
        <div>Drawer Expanded</div>
      </AgentDrawer>,
    );
    expect(screen.getByText('Drawer Expanded')).toBeDefined();

    // Drag resize when leftNav is null
    const resizeHandle = document.querySelector('[data-testid="sidebar-resize-handle"]');
    if (resizeHandle) {
      fireEvent.mouseDown(resizeHandle, { clientX: 100 });
      fireEvent.mouseMove(window, { clientX: 150 });
      fireEvent.mouseUp(window);
    }
    u2();
  });

  it('covers AiMemoryDrawer empty edit in zh-CN and en-US, undefined callbacks, and loading refresh', async () => {
    const memoryItem: AiUserMemoryItem = {
      id: 'mem-1',
      category: 'work',
      content: 'Likes TypeScript',
      pinned: false,
      createdAt: '2026-11-23T00:00:00Z',
      updatedAt: '2026-11-23T00:00:00Z',
    };

    // 1. Edit empty in zh-CN
    const { unmount: u1 } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[memoryItem]}
        settings={{ enabled: true, maxItems: 10, retentionDays: 30 }}
        loading={true}
        onUpdateMemory={vi.fn()}
      />,
    );

    const editBtnZh = screen.getByTitle('编辑记忆');
    fireEvent.click(editBtnZh);
    const inputZh = screen.getByDisplayValue('Likes TypeScript');
    fireEvent.change(inputZh, { target: { value: '   ' } });
    const saveBtnZh = screen.getByRole('button', { name: /保存/ });
    fireEvent.click(saveBtnZh);
    expect(screen.getByText('记忆内容不能为空')).toBeDefined();
    u1();

    // 2. Edit empty in en-US
    const { unmount: u2 } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[memoryItem]}
        settings={{ enabled: true, maxItems: 10, retentionDays: 30 }}
        loading={true}
        onUpdateMemory={vi.fn()}
        locale="en-US"
      />,
    );

    const editBtnEn = screen.getByTitle('Edit');
    fireEvent.click(editBtnEn);
    const inputEn = screen.getByDisplayValue('Likes TypeScript');
    fireEvent.change(inputEn, { target: { value: '   ' } });
    const saveBtnEn = screen.getByRole('button', { name: /Save/i });
    fireEvent.click(saveBtnEn);
    expect(screen.getByText('Memory content cannot be empty')).toBeDefined();
    u2();
  });

  it('covers AiMessageList usageRatio fallback, interventionUrl, programmatic scroll, and revisions fallback', () => {
    const msg: AiChatMessage = {
      id: 'msg-budget',
      role: 'assistant',
      content: 'Operation blocked',
      annotations: [
        {
          type: 'budget_warning',
          payload: { usageRatio: 0 },
        },
        {
          type: 'task_failed_blocked',
          interventionUrl: '/custom-intervention-url',
          ticketId: 'tkt-custom',
          failedToolName: 'payment',
          errorMessage: 'Blocked for human review',
        },
      ],
      revisions: [
        { id: 'r1', content: undefined as any },
      ],
      activeRevisionIndex: 0,
    };

    const onNav = vi.fn();
    const { unmount } = render(
      <AiMessageList
        messages={[msg]}
        onNavigateIntervention={onNav}
        onSwitchMessageRevision={vi.fn()}
      />,
    );

    expect(screen.getByText(/月度 AI 预算已使用 0%/)).toBeDefined();
    const btn = screen.getByTestId('view-intervention-ticket-btn');
    fireEvent.click(btn);
    expect(onNav).toHaveBeenCalledWith('/custom-intervention-url', 'tkt-custom');

    // Scroll simulation
    const scrollContainer = document.querySelector('[data-testid="ai-message-list-container"]');
    if (scrollContainer) {
      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 1000, configurable: true });
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 500, configurable: true });
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 100, configurable: true });
      fireEvent.scroll(scrollContainer);
    }
    unmount();
  });

  it('covers AiPromptInput corrupted draft, parsing attachment send block, and empty drop/paste', () => {
    // 1. Invalid JSON in localStorage
    window.localStorage.setItem('test-draft-bad-json', '{ invalid json [');

    const onSend = vi.fn();
    const { unmount } = render(
      <AiPromptInput
        onSend={onSend}
        draftStorageKey="test-draft-bad-json"
        enableAttachments={true}
        modelReasoningConfig={{
          enabled: true,
          models: [{ modelId: 'm1', displayName: 'Model 1' }],
          currentModelId: 'm1',
          onChangeModel: vi.fn(),
          supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
          reasoningEffort: 'low',
          onChangeReasoningEffort: vi.fn(),
        }}
      />,
    );

    const textarea = screen.getByRole('textbox');
    // Drop without dataTransfer files
    fireEvent.drop(textarea, { dataTransfer: {} });
    // Paste without clipboardData items
    fireEvent.paste(textarea, { clipboardData: {} });

    unmount();
    window.localStorage.removeItem('test-draft-bad-json');
  });

  it('covers AiSessionSidebar Archive and Unarchive in en-US, undefined title, and clearing state', async () => {
    const sessions: AiSessionSummary[] = [
      {
        id: 's-active-1',
        title: '',
        status: 'active',
        createdAt: '2026-11-23T00:00:00Z',
        updatedAt: '2026-11-23T00:00:00Z',
        messageCount: 1,
        pinned: false,
      },
      {
        id: 's-archived-1',
        title: '',
        status: 'archived',
        createdAt: '2026-11-23T00:00:00Z',
        updatedAt: '2026-11-23T00:00:00Z',
        messageCount: 1,
        pinned: false,
      },
    ];

    let resolveClear: () => void = () => {};
    const onClear = vi.fn(() => new Promise<void>((resolve) => { resolveClear = resolve; }));

    const { unmount } = render(
      <AiSessionSidebar
        sessions={sessions}
        currentSessionId="s-active-1"
        onSelectSession={vi.fn()}
        onCreateSession={vi.fn()}
        onArchiveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onClearSessions={onClear}
        locale="en-US"
      />,
    );

    // 1. Menu on active session shows "Archive" in en-US
    const menuBtnActive = screen.getByLabelText('会话操作菜单');
    fireEvent.click(menuBtnActive);
    expect(screen.getByText('Archive')).toBeDefined();

    // 2. Clear all confirm in en-US while clearing
    const openClearBtn = screen.getByTestId('open-clear-all-dialog-btn');
    fireEvent.click(openClearBtn);
    const confirmClearBtn = screen.getByTestId('confirm-clear-all-btn');
    fireEvent.click(confirmClearBtn);
    expect(screen.getByText('Clearing...')).toBeDefined();
    resolveClear();

    // 3. Switch to archived tab and menu shows "Unarchive"
    const archivedTab = screen.getByTestId('tab-archived-sessions');
    fireEvent.click(archivedTab);
    const menuBtnArchived = screen.getByLabelText('会话操作菜单');
    fireEvent.click(menuBtnArchived);
    expect(screen.getByText('Unarchive')).toBeDefined();

    unmount();
  });

  it('covers AiVoiceController disabled guard, STT stop, and TTS paused in en-US', async () => {
    let resultHandler: ((e: any) => void) | null = null;
    let recInstance: any = null;
    const MockSpeechRecognition = vi.fn().mockImplementation(() => {
      recInstance = {
        start: vi.fn(),
        stop: vi.fn(),
        abort: vi.fn(),
        onstart: null,
        onend: null,
        onerror: null,
        onresult: null as any,
      };
      Object.defineProperty(recInstance, 'onresult', {
        set(fn) {
          resultHandler = fn;
        },
        get() {
          return resultHandler;
        },
      });
      return recInstance;
    });
    (window as any).SpeechRecognition = MockSpeechRecognition;

    const mockUtterance = vi.fn();
    (window as any).SpeechSynthesisUtterance = mockUtterance;
    let currentUtterance: any = null;
    (window as any).speechSynthesis = {
      speak: vi.fn((u) => {
        currentUtterance = u;
        if (u.onstart) u.onstart({});
      }),
      cancel: vi.fn(),
      pause: vi.fn(() => {
        if (currentUtterance?.onpause) currentUtterance.onpause({});
      }),
      resume: vi.fn(() => {
        if (currentUtterance?.onresume) currentUtterance.onresume({});
      }),
    };

    // 1. STT voice controller disabled
    const { unmount: u1 } = render(
      <AiVoiceController
        onTranscript={vi.fn()}
        disabled={true}
        locale="en-US"
      />,
    );
    const sttBtn = screen.getByTestId('ai-voice-stt-btn');
    fireEvent.click(sttBtn);
    u1();

    // 2. STT voice controller onresult after stop
    const { unmount: u2 } = render(
      <AiVoiceController
        onTranscript={vi.fn()}
        locale="en-US"
      />,
    );
    const sttBtn2 = screen.getByTestId('ai-voice-stt-btn');
    fireEvent.click(sttBtn2);
    // Stop recognition
    fireEvent.click(sttBtn2);
    // Result fired after stop -> hits recognitionRef.current !== recognition
    if (resultHandler) {
      (resultHandler as any)({
        resultIndex: undefined,
        results: undefined,
      });
    }
    u2();

    // 3. TTS speech output button paused in en-US
    const { unmount: u3 } = render(
      <AiSpeechOutputButton
        text="Hello world"
        locale="en-US"
      />,
    );
    const ttsToggle = screen.getByTestId('ai-voice-tts-toggle-btn');
    // Click 1: speak
    fireEvent.click(ttsToggle);
    await waitFor(() => {
      expect(screen.getByLabelText('Pause reading')).toBeDefined();
    });

    // Click 2: pause -> shows Resume
    fireEvent.click(ttsToggle);
    await waitFor(() => {
      expect(screen.getByTitle('Resume reading')).toBeDefined();
      expect(screen.getByText('Resume')).toBeDefined();
    });

    // Click 3: resume
    fireEvent.click(ttsToggle);
    u3();

    delete (window as any).SpeechRecognition;
    delete (window as any).SpeechSynthesisUtterance;
    delete (window as any).speechSynthesis;
  });

  it('covers ToolStateCard action while isSubmitting and reset args with undefined', () => {
    const { unmount } = render(
      <ToolStateCard
        toolName="test_tool"
        args={undefined}
        status={TaskStatus.WAITING_APPROVAL}
        onApprove={() => new Promise(() => {})}
      />,
    );

    const approveBtn = screen.getByRole('button', { name: /批准执行/ });
    fireEvent.click(approveBtn);
    fireEvent.click(approveBtn);
    unmount();
  });

  it('covers AiDevToolsDrawer assistant message with ttftMs only', () => {
    const assistantMsg: AiChatMessage = {
      id: 'msg-assist',
      role: 'assistant',
      content: 'Assistant reply',
      modelUsage: {
        ttftMs: 150,
      },
    };

    const { unmount } = render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        messages={[assistantMsg]}
        currentSessionId="s-assist"
      />,
    );

    const metricsTab = screen.getByTestId('devtools-tab-telemetry');
    fireEvent.click(metricsTab);

    expect(screen.getByText('150 ms')).toBeDefined();
    unmount();
  });

  it('covers AiAuditLogViewer openDetail reject', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/audit/logs/')) {
          throw new Error('Audit detail fetch failed');
        }
        return {
          items: [
            {
              id: 'audit-err-1',
              action: 'TOOL_EXECUTE',
              actorType: 'USER',
              actorAccountId: 'acc-1',
              clientIp: '127.0.0.1',
              riskLevel: 'LOW',
              tamperEvident: true,
              createdAt: '2026-11-23T00:00:00Z',
            },
          ],
          total: 1,
        };
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /详情/ })[0]).toBeDefined();
    });
    fireEvent.click(screen.getAllByRole('button', { name: /详情/ })[0]);
    unmount();
  });

  it('covers AiKnowledgeManager empty title, empty search, and empty file change', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async () => []),
      post: vi.fn(async (path: string, body: any) => {
        if (path.includes('/ai-agent/knowledge/documents/ingest')) {
          return {
            id: 'doc-auto',
            title: body.title || 'Auto Title',
            parentChunkCount: 1,
            childChunkCount: 2,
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

    // 1. Ingest with blank title and text
    fireEvent.click(screen.getByText('上传制度文档'));
    const textInput = screen.getByLabelText(/直接粘贴制度文本/);
    fireEvent.change(textInput, { target: { value: 'Plain text knowledge' } });
    fireEvent.click(screen.getByRole('button', { name: '解析并入库' }));

    // 2. File input change with empty files
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    if (fileInput) {
      fireEvent.change(fileInput, { target: { files: [] } });
    }

    // 3. Search form submit with empty query
    const searchForm = document.querySelector('form') as HTMLFormElement;
    if (searchForm) {
      fireEvent.submit(searchForm);
    }
    unmount();
  });

  it('covers AiProviderManager update with non-empty apiKey and create with empty baseUrl', async () => {
    const existingProvider = {
      id: 'prov-1',
      providerId: 'custom-prov',
      displayName: 'Custom Provider',
      vendorPreset: 'openai',
      driverType: 'openai',
      baseUrl: '',
      defaultModelId: 'gpt-4o',
      timeoutMs: 0,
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
      expect(screen.getByText('Custom Provider')).toBeDefined();
    });

    // 1. Update with non-empty apiKey
    const editBtn = document.querySelector('button .lucide-pencil')?.parentElement as HTMLElement;
    fireEvent.click(editBtn);

    const apiKeyInput = document.getElementById('provider-key') as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: 'sk-updated-key' } });

    fireEvent.click(screen.getByRole('button', { name: '保存并热生效' }));
    await waitFor(() => {
      expect(adminHttp.put).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/providers/prov-1'),
        expect.objectContaining({ apiKey: 'sk-updated-key' }),
      );
    });

    // 2. Create provider with empty baseUrl and empty timeoutMs
    fireEvent.click(screen.getByText('新增模型供应商'));
    fireEvent.change(document.getElementById('provider-id') as HTMLElement, { target: { value: 'prov-new' } });
    fireEvent.change(document.getElementById('provider-name') as HTMLElement, { target: { value: 'New Provider' } });
    fireEvent.change(document.getElementById('provider-model') as HTMLElement, { target: { value: 'gpt-4' } });
    fireEvent.change(document.getElementById('provider-key') as HTMLElement, { target: { value: 'sk-test' } });
    fireEvent.change(document.getElementById('provider-url') as HTMLElement, { target: { value: '   ' } });
    fireEvent.change(document.getElementById('provider-timeout') as HTMLElement, { target: { value: '   ' } });

    fireEvent.click(screen.getByRole('button', { name: '保存并热生效' }));
    await waitFor(() => {
      expect(adminHttp.post).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/providers'),
        expect.objectContaining({ baseUrl: null, timeoutMs: 60000 }),
      );
    });

    unmount();
  });

  it('covers AiSkillStudio create/update empty category fallback and rollback without historySkill', async () => {
    const minimalSkill = {
      recordId: 'rec-min',
      id: 'skill-min',
      name: 'Minimal Skill',
      category: '',
      description: 'Desc',
      triggerKeywords: ['test-kw'],
      instructionPrompt: 'Prompt',
      requiredTools: [],
      allowedRoleCodes: [],
      boundKbCategoryIds: null,
      status: 'draft',
      versionNumber: 1,
    };

    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/skills/studio/tools')) {
          return { tools: [] };
        }
        return {
          builtinSkills: [],
          customSkills: [minimalSkill],
        };
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Minimal Skill')).toBeDefined();
    });

    // 1. Edit skill and submit with empty category -> category: undefined
    fireEvent.click(screen.getByText('编辑'));
    const catInput = screen.getByLabelText('业务分类');
    fireEvent.change(catInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存新版本' }));

    await waitFor(() => {
      expect(adminHttp.put).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/skills/studio/rec-min'),
        expect.objectContaining({ category: undefined }),
      );
    });

    // 2. Create skill with empty category -> category: undefined
    fireEvent.click(screen.getByText('新建自定义技能'));
    fireEvent.change(document.getElementById('skill-id') as HTMLElement, { target: { value: 'custom-skill-2' } });
    fireEvent.change(document.getElementById('skill-name') as HTMLElement, { target: { value: 'Skill Two' } });
    fireEvent.change(document.getElementById('skill-category') as HTMLElement, { target: { value: '   ' } });
    fireEvent.change(document.getElementById('skill-desc') as HTMLElement, { target: { value: 'Description' } });
    fireEvent.change(document.getElementById('skill-keywords') as HTMLElement, { target: { value: 'kw1' } });
    fireEvent.change(document.getElementById('skill-prompt') as HTMLElement, { target: { value: 'You are helpful' } });
    fireEvent.click(screen.getByRole('button', { name: '创建并发布' }));

    await waitFor(() => {
      expect(adminHttp.post).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/skills/studio'),
        expect.objectContaining({ category: undefined }),
      );
    });

    unmount();
  });

  it('covers AiToolMarketplace required validation error and masked bypass', async () => {
    const pluginWithSchema = {
      pluginKey: 'plug-masked',
      name: 'Masked Plugin',
      description: 'Test plugin',
      category: 'crm',
      installed: true,
      enabled: true,
      configMasked: { secretKey: true },
      configSchema: [
        { key: 'secretKey', label: 'Secret Key', type: 'password', required: true },
        { key: 'endpoint', label: 'Endpoint', type: 'text', required: true },
      ],
    };

    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async () => ({ plugins: [pluginWithSchema] })),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Masked Plugin')).toBeDefined();
    });

    // Click config
    fireEvent.click(screen.getByText('配置'));

    // 1. Submit with empty endpoint -> required validation error for Endpoint
    fireEvent.click(screen.getByRole('button', { name: '保存并启用' }));
    expect(screen.getByText('请填写必填配置项「Endpoint」')).toBeDefined();

    // 2. Fill endpoint, leave secretKey empty (which is masked) -> bypasses secretKey required check!
    const endpointInput = screen.getByLabelText(/Endpoint/);
    fireEvent.change(endpointInput, { target: { value: 'https://api.test.com' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并启用' }));

    await waitFor(() => {
      expect(adminHttp.post).toHaveBeenCalledWith(
        expect.stringContaining('/ai-agent/marketplace/plug-masked/install'),
        expect.anything(),
      );
    });

    unmount();
  });
});
