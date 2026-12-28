import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import {
  TaskStatus,
  type AiAdminHttpClient,
  type AiPermissionCode,
  type MessageItem,
  type AiMemoryItem,
  type AiAuditRecord,
} from '@supertoolmarket/ai-agent-core';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';
import { AgentChatPanel } from '../src/components/AgentChatPanel';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiSessionShareModal } from '../src/components/AiSessionShareModal';
import { AiVoiceController, AiSpeechOutputButton } from '../src/components/AiVoiceController';
import { AiAttachmentUploader, processAttachmentFiles } from '../src/components/AiAttachmentUploader';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiSessionSidebar } from '../src/components/AiSessionSidebar';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiMessageList } from '../src/components/AiMessageList';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';

describe('v0.35 Phase 2: Complete 100% Branch Coverage Lock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    cleanup();
  });

  /* ------------------------------------------------------------------ */
  /* 1. SkillSwitchModal                                                */
  /* ------------------------------------------------------------------ */
  it('covers SkillSwitchModal toggle execution', async () => {
    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={[
          {
            id: 'skill-active',
            name: 'Active Skill',
            description: 'Can toggle',
            effectiveEnabled: false,
            locked: false,
            source: 'workspace',
          },
        ]}
        onToggleSkill={onToggle}
      />,
    );

    const switchBtn = screen.getByTestId('skill-switch-skill-active');
    fireEvent.click(switchBtn);
    expect(onToggle).toHaveBeenCalledWith('skill-active', true);
  });

  /* ------------------------------------------------------------------ */
  /* 2. AgentChatPanel                                                  */
  /* ------------------------------------------------------------------ */
  it('covers AgentChatPanel quick prompt send', () => {
    const onSend = vi.fn();
    render(
      <AgentChatPanel
        isLoading={false}
        onSend={onSend}
        quickPrompts={['Test Prompt']}
        messages={[]}
      />,
    );
    const btn = screen.getByText('Test Prompt');
    fireEvent.click(btn);
    expect(onSend).toHaveBeenCalledWith('Test Prompt');
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiArtifactsPanel                                                */
  /* ------------------------------------------------------------------ */
  it('covers AiArtifactsPanel truncated CSV in en-US locale', () => {
    const csvLines = ['col1,col2', ...Array(60).fill('val1,val2')].join('\n');
    render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        artifacts={[
          {
            id: 'art-csv',
            title: 'data.csv',
            kind: 'csv',
            content: csvLines,
            sizeBytes: 120,
            truncated: true,
            totalRows: 100,
          },
        ]}
      />,
    );
    expect(screen.getByText(/Showing first 50 rows/)).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 4. ApprovalActionCard                                              */
  /* ------------------------------------------------------------------ */
  it('covers ApprovalActionCard edge branches', async () => {
    const onAction = vi.fn().mockResolvedValue(undefined);
    const { unmount: unmount1 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-filter-1',
          version: 1,
          variant: 'todo_filter',
          title: 'Filtered Todos',
          filterConditions: { status: 'pending', priority: 'high' },
        }}
        onAction={onAction}
      />,
    );
    fireEvent.click(screen.getByTestId('apply-filter-btn'));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'card-filter-1',
        action: 'apply_filter',
      }),
    );
    unmount1();

    const { unmount: unmount2 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-risk-1',
          version: 1,
          variant: 'risk_warning',
          title: 'High Risk Action',
          riskLevel: 'high',
          suggestion: 'Adopt defensive rollback policy',
        }}
        onAction={onAction}
      />,
    );
    fireEvent.click(screen.getByTestId('adopt-suggestion-btn'));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'card-risk-1',
        action: 'adopt_comment',
      }),
    );
    unmount2();

    const { unmount: unmount3 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-reject-1',
          version: 1,
          variant: 'approval_decision',
          title: 'Standard Approval',
        }}
        onAction={onAction}
      />,
    );
    const commentInput = screen.getByLabelText('审批意见 / 备忘说明');
    fireEvent.change(commentInput, { target: { value: 'Rejected because invalid' } });
    fireEvent.click(screen.getByTestId('reject-action-btn'));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'card-reject-1',
        action: 'reject',
        comment: 'Rejected because invalid',
      }),
    );
    unmount3();

    const onResolve = vi.fn();
    const { unmount: unmount4 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-conflict-1',
          version: 1,
          variant: 'approval_decision',
          title: 'Conflict Decision',
          status: 'conflict',
          diffs: [
            { field: 'amount', incomingValue: 100, localValue: 200 },
            { field: 'note', incomingValue: 'inc', localValue: 'loc' },
          ],
        }}
        onResolveConflict={onResolve}
      />,
    );
    expect(screen.getByTestId('concurrency-conflict-alert')).toBeDefined();
    fireEvent.click(screen.getByTestId('refresh-latest-data-btn'));
    unmount4();

    render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-conflict-nulls',
          version: 1,
          variant: 'approval_decision',
          title: 'Conflict Nulls',
          status: 'conflict',
          diffs: [{ field: 'price', incomingValue: null, localValue: null }],
        }}
      />,
    );
    expect(screen.getByText('price:')).toBeDefined();
    expect(screen.getAllByText('空')).toHaveLength(2);
  });

  /* ------------------------------------------------------------------ */
  /* 5. DynamicSchemaCard                                               */
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard edge branches and locales', async () => {
    const onCancel = vi.fn();
    const { unmount: u1 } = render(
      <DynamicSchemaCard
        locale="zh-CN"
        payload={{
          cardId: 'card-schema-zh-cancel',
          title: 'Schema Form ZH',
          fields: [
            { name: 'amount', label: '金额', type: 'number', defaultValue: 'invalid-num' },
            { name: 'desc', label: '描述', type: 'textarea', defaultValue: 'some desc' },
            { name: 'category', label: '分类', type: 'select', defaultValue: 'opt1', options: [{ label: 'Option 1', value: 'opt1' }] },
          ],
        }}
        onCancel={onCancel}
        onSubmit={vi.fn().mockRejectedValue({})}
      />,
    );

    fireEvent.click(screen.getByText('取消'));
    expect(onCancel).toHaveBeenCalledWith('card-schema-zh-cancel');

    fireEvent.click(screen.getByTestId('dynamic-schema-submit-card-schema-zh-cancel'));
    await waitFor(() => {
      expect(screen.getByText('「金额」必须为有效数字')).toBeDefined();
    });

    const numInput = screen.getByLabelText('金额');
    fireEvent.change(numInput, { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('dynamic-schema-submit-card-schema-zh-cancel'));
    await waitFor(() => {
      expect(screen.getByText('提交失败，请重试')).toBeDefined();
    });
    u1();

    const { unmount: u2 } = render(
      <DynamicSchemaCard
        locale="en-US"
        payload={{
          cardId: 'card-schema-en-cancel',
          title: 'Schema Form EN',
          fields: [
            { name: 'title', label: 'Title', type: 'text' },
            { name: 'count', label: 'Count', type: 'number', defaultValue: 'bad-num' },
          ],
        }}
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledWith('card-schema-en-cancel');

    fireEvent.click(screen.getByTestId('dynamic-schema-submit-card-schema-en-cancel'));
    await waitFor(() => {
      expect(screen.getByText('Count must be a valid number')).toBeDefined();
    });
    u2();
  });

  /* ------------------------------------------------------------------ */
  /* 6. McpElicitationCard                                              */
  /* ------------------------------------------------------------------ */
  it('covers McpElicitationCard edge branches', async () => {
    const { unmount: u1 } = render(
      <McpElicitationCard
        locale="zh-CN"
        oauthRequired={{
          serverKey: 'srv-1',
          serverName: 'Server 1',
          pendingRequestId: 'req-1',
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));
    u1();

    const onRefreshOAuth = vi.fn().mockRejectedValue({});
    const { unmount: u2 } = render(
      <McpElicitationCard
        locale="zh-CN"
        oauthRequired={{
          serverKey: 'srv-1',
          serverName: 'Server 1',
          pendingRequestId: 'req-1',
        }}
        onRefreshOAuth={onRefreshOAuth}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));
    expect(screen.getByText('请输入有效的授权凭据 (Token)')).toBeDefined();

    const tokenInput = screen.getByTestId('mcp-oauth-token-input');
    fireEvent.change(tokenInput, { target: { value: 'token-xyz' } });
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));
    await waitFor(() => {
      expect(screen.getByText('重新授权失败，请检查凭据是否有效')).toBeDefined();
    });
    u2();

    const { container: elicContainer, unmount: u3 } = render(
      <McpElicitationCard
        locale="en-US"
        request={{
          elicitationId: 'el-en-test',
          serverName: 'Server EN',
          status: 'pending',
          schema: {
            type: 'object',
            properties: {
              age: { type: 'number' },
            },
            required: ['age'],
          },
        }}
        onSubmitElicitation={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    expect(screen.getByText('Required field missing: age')).toBeDefined();

    const ageInput = elicContainer.querySelector('#elic-el-en-test-age') as HTMLInputElement;
    fireEvent.change(ageInput, { target: { value: '25' } });
    fireEvent.change(ageInput, { target: { value: '' } });
    u3();
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiDevToolsDrawer                                                */
  /* ------------------------------------------------------------------ */
  it('covers AiDevToolsDrawer rawUsage missing tokens, ttftMs only, and ZH copy label', async () => {
    const messages: MessageItem[] = [
      {
        id: 'msg-ast',
        role: 'assistant',
        content: 'Assistant reply',
        createdAt: new Date().toISOString(),
        usage: {
          ttftMs: 150,
        } as any,
      },
      {
        id: 'msg-ast-probe',
        role: 'assistant',
        content: 'Assistant with probe',
        createdAt: new Date().toISOString(),
        annotations: [{ type: 'debug_probe', payload: { taskId: 'task-123' } }],
        usage: {
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          ttftMs: 250,
          durationMs: 800,
        } as any,
      },
    ];

    render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="zh-CN"
        messages={messages}
      />,
    );

    fireEvent.click(screen.getByTestId('devtools-tab-raw'));
    const copyBtn = screen.getByTestId('copy-devtools-snapshot-btn');
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(screen.getByText('已复制')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiAssistantWorkspace                                            */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace pinned tools toggle and knowledge base toggle', async () => {
    localStorage.setItem('gocats_ai_pinned_tools', JSON.stringify(['share', 'kb']));
    const onLoadShares = vi.fn().mockResolvedValue([]);
    const { unmount } = render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        currentSessionId="s-1"
        enableKnowledgeBase={true}
        onLoadShares={onLoadShares}
        viewport={{ width: 1024, height: 768 }}
        renderChat={() => <div>Chat Area</div>}
      />,
    );

    const kbBtn = screen.getByTestId('toggle-kb-btn');
    expect(kbBtn).toBeDefined();

    const shareBtn = screen.getByTestId('open-share-modal-btn');
    fireEvent.click(shareBtn);
    await waitFor(() => {
      expect(onLoadShares).toHaveBeenCalledWith('s-1');
    });
    unmount();
  });

  /* ------------------------------------------------------------------ */
  /* 9. AiSessionShareModal                                             */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionShareModal export markdown and copy link in ZH and EN', async () => {
    const { unmount: u1 } = render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        sessionTitle=""
        messages={[{ id: 'm1', role: 'user', content: 'test', createdAt: '' }]}
      />,
    );
    fireEvent.click(screen.getByTestId('export-markdown-btn'));
    u1();

    const createdRecord = {
      shareToken: 'tok_abc_123',
      shareUrl: 'http://localhost/ai-agent/shared/tok_abc_123',
      signatureHash: 'hash123',
      watermarkText: 'DEMO WATERMARK',
    };
    const onCreateShareLink = vi.fn().mockResolvedValue(createdRecord);

    const { unmount: u2 } = render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        locale="zh-CN"
        sessionTitle="My Session"
        messages={[{ id: 'm1', role: 'user', content: 'test', createdAt: '' }]}
        onCreateShareLink={onCreateShareLink}
      />,
    );
    fireEvent.click(screen.getByTestId('create-share-link-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('copy-share-link-btn')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('copy-share-link-btn'));
    expect(screen.getByText('已复制')).toBeDefined();
    u2();

    const { unmount: u3 } = render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        sessionTitle="My Session EN"
        messages={[{ id: 'm1', role: 'user', content: 'test', createdAt: '' }]}
        onCreateShareLink={onCreateShareLink}
      />,
    );
    fireEvent.click(screen.getByTestId('create-share-link-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('copy-share-link-btn')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('copy-share-link-btn'));
    expect(screen.getByText('Copied')).toBeDefined();
    u3();

    const onFailShare = vi.fn().mockRejectedValue({});
    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        locale="zh-CN"
        sessionTitle="Fail session"
        messages={[{ id: 'm1', role: 'user', content: 'test', createdAt: '' }]}
        onCreateShareLink={onFailShare}
      />,
    );
    fireEvent.click(screen.getByTestId('create-share-link-btn'));
    await waitFor(() => {
      expect(screen.getByText('生成团队分享链接失败')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. AiVoiceController                                              */
  /* ------------------------------------------------------------------ */
  it('covers AiVoiceController recognition callbacks and speech buttons in ZH & EN', () => {
    let capturedOnResult: any = null;
    let capturedOnError: any = null;
    let capturedOnEnd: any = null;

    class MockRecognition {
      continuous = false;
      interimResults = true;
      lang = '';
      onstart: any = null;
      onresult: any = null;
      onerror: any = null;
      onend: any = null;
      start() {
        capturedOnResult = this.onresult;
        capturedOnError = this.onerror;
        capturedOnEnd = this.onend;
      }
      stop() {}
      abort() {}
    }

    (window as any).isSecureContext = true;
    (window as any).SpeechRecognition = MockRecognition;

    const onSpeechResult = vi.fn();
    const onInterimResult = vi.fn();

    const { unmount: u1 } = render(
      <AiVoiceController
        onSpeechResult={onSpeechResult}
        onInterimResult={onInterimResult}
      />,
    );
    fireEvent.click(screen.getByTestId('ai-voice-stt-btn'));

    if (capturedOnResult) {
      capturedOnResult({
        resultIndex: undefined,
        results: [
          { 0: { transcript: ' interim' }, isFinal: false },
          { 0: { transcript: ' final' }, isFinal: true },
        ],
      });
      expect(onInterimResult).toHaveBeenCalledWith(' interim');
      expect(onSpeechResult).toHaveBeenCalledWith('final');
    }

    if (capturedOnError) {
      capturedOnError();
    }
    if (capturedOnEnd) {
      capturedOnEnd();
    }
    u1();

    (window as any).speechSynthesis = {
      speak: vi.fn(),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: () => [],
    };

    const { unmount: u2 } = render(
      <AiSpeechOutputButton text="Hello speech" locale="zh-CN" />,
    );
    expect(screen.getByText('朗读')).toBeDefined();
    u2();

    const { unmount: u3 } = render(
      <AiSpeechOutputButton text="Hello EN" locale="en-US" />,
    );
    expect(screen.getByText('Speak')).toBeDefined();
    fireEvent.click(screen.getByTestId('ai-voice-tts-toggle-btn'));
    u3();

    render(
      <AiVoiceController
        isListening={true}
        disabled={true}
        onSpeechResult={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('ai-voice-stt-btn'));
  });

  /* ------------------------------------------------------------------ */
  /* 11. AiAttachmentUploader                                           */
  /* ------------------------------------------------------------------ */
  it('covers processAttachmentFiles file types, names, and error fallbacks', async () => {
    const onChange = vi.fn();
    const onError = vi.fn();

    const noTypeFile = new File(['data'], '', { type: '' });
    await processAttachmentFiles({
      files: [noTypeFile],
      currentCount: 0,
      onChange,
      onError,
    });
    expect(onError).toHaveBeenCalled();

    const onParseFail = vi.fn().mockRejectedValue({});
    const txtFile = new File(['hello'], 'test.txt', { type: '' });
    await processAttachmentFiles({
      files: [txtFile],
      currentCount: 0,
      onParseFile: onParseFail,
      onChange,
    });

    const { unmount } = render(
      <AiAttachmentUploader
        locale="zh-CN"
        attachments={[
          {
            id: 'att-warn',
            name: 'warn.txt',
            mimeType: 'text/plain',
            sizeBytes: 200,
            kind: 'document',
            estimatedTokens: 50,
            status: 'ready',
            warnings: ['存在特殊字符'],
          },
          {
            id: 'att-err-zh',
            name: 'err.txt',
            mimeType: 'text/plain',
            sizeBytes: 100,
            kind: 'document',
            estimatedTokens: 25,
            status: 'error',
          },
        ]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('解析失败')).toBeDefined();
    unmount();

    render(
      <AiAttachmentUploader
        locale="en-US"
        attachments={[
          {
            id: 'att-parsing',
            name: 'parsing.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1024,
            kind: 'document',
            status: 'parsing',
          },
          {
            id: 'att-err-en',
            name: 'error.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1024,
            kind: 'document',
            status: 'error',
          },
          {
            id: 'att-trunc',
            name: 'large.txt',
            mimeType: 'text/plain',
            sizeBytes: 10240,
            kind: 'document',
            status: 'ready',
            truncated: true,
            estimatedTokens: 2500,
          },
        ]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Parsing...')).toBeDefined();
    expect(screen.getByText('Failed')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 12. AiPromptInput                                                  */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput slash navigation, plus popover in EN, and reasoning config', () => {
    const onSend = vi.fn();
    render(
      <AiPromptInput
        locale="en-US"
        onSend={onSend}
        enableAttachments={true}
        inputPlusMenuItems={[{ id: 'plug-1', label: 'Plugin 1', onClick: vi.fn() }]}
        slashCommands={[
          { id: 'cmd-clear', name: '/clear', description: 'Clear context' },
          { id: 'cmd-test', name: '/test', description: 'Run test' },
        ]}
        modelReasoningConfig={{
          models: [{ modelId: 'm1', displayName: 'Model 1', supportedReasoningEfforts: [] }],
          selectedModelId: 'm1',
          onSelectModel: vi.fn(),
          reasoningEffort: 'off',
          supportedReasoningEfforts: [],
          defaultReasoningEffort: 'off',
          onChangeReasoningEffort: vi.fn(),
        }}
      />,
    );

    const plusBtn = screen.getByTestId('input-plus-menu-btn');
    fireEvent.click(plusBtn);
    expect(screen.getByText('Add')).toBeDefined();
    expect(screen.getByText('Files and images')).toBeDefined();
    expect(screen.getByText('Plugins')).toBeDefined();

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });
    fireEvent.select(textarea, { target: { selectionStart: 1 } });

    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'ArrowUp' });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    const effortBtn = screen.getByTestId('reasoning-effort-trigger-btn');
    fireEvent.click(effortBtn);
    expect(screen.getByText('Not supported for this model')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiSessionSidebar                                               */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionSidebar pin, unpin, archive, unarchive, and confirm clear in EN', () => {
    const onTogglePinSession = vi.fn();
    const onArchiveSession = vi.fn();
    const onClearSessions = vi.fn().mockResolvedValue(undefined);

    const { unmount: u1 } = render(
      <AiSessionSidebar
        open={true}
        locale="en-US"
        sessions={[
          { id: 's-pin', title: 'Pinned Session', isPinned: true, updatedAt: new Date().toISOString() },
          { id: 's-arch', title: 'Archived Session', isArchived: true, updatedAt: new Date().toISOString() },
        ]}
        onTogglePinSession={onTogglePinSession}
        onArchiveSession={onArchiveSession}
        onClearSessions={onClearSessions}
      />,
    );

    const menuBtns = screen.getAllByLabelText('会话操作菜单');
    fireEvent.click(menuBtns[0]);
    expect(screen.getByText('Unpin')).toBeDefined();

    fireEvent.click(menuBtns[0]);

    fireEvent.click(screen.getByTestId('open-clear-all-dialog-btn'));
    expect(screen.getByText('Confirm')).toBeDefined();
    u1();

    const { unmount: u2 } = render(
      <AiSessionSidebar
        open={true}
        locale="en-US"
        sessions={[
          { id: 's-empty-title', title: '', updatedAt: new Date().toISOString() },
        ]}
      />,
    );
    fireEvent.change(screen.getByTestId('session-search-input'), { target: { value: 'non-existent' } });
    expect(screen.getByText('No matching sessions')).toBeDefined();
    u2();

    render(
      <AiSessionSidebar
        open={true}
        locale="en-US"
        sessions={[]}
      />,
    );
    fireEvent.click(screen.getByTestId('tab-archived-sessions'));
    expect(screen.getByText('No archived sessions')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 14. AiMemoryDrawer                                                 */
  /* ------------------------------------------------------------------ */
  it('covers AiMemoryDrawer validation errors, delete and clear confirm in EN', async () => {
    const onCreateMemory = vi.fn().mockResolvedValue(undefined);
    const onClearMemories = vi.fn().mockResolvedValue(undefined);
    const onRestoreMemory = vi.fn().mockResolvedValue(undefined);
    const onTogglePin = vi.fn().mockResolvedValue(undefined);
    const onDeleteMemory = vi.fn().mockResolvedValue(undefined);

    const { unmount: u1 } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        onRefresh={vi.fn()}
        locale="en-US"
        onCreateMemory={onCreateMemory}
        onClearMemories={onClearMemories}
        items={[
          {
            id: 'mem-1',
            factKey: 'user_profile',
            category: 'profile',
            content: 'User prefers concise responses',
            confidence: 0.95,
            isPinned: true,
            effectiveStatus: 'active',
            source: 'manual',
            createdAt: new Date().toISOString(),
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByTestId('memory-add-toggle-btn'));
    fireEvent.click(screen.getByTestId('memory-create-submit'));
    expect(screen.getByText('Memory content cannot be empty')).toBeDefined();

    fireEvent.click(screen.getByTestId('memory-clear-btn'));
    expect(screen.getByText('Permanently clear all memories?')).toBeDefined();
    expect(screen.getByText('Confirm')).toBeDefined();
    u1();

    const { unmount: uLoading } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        loading={true}
        items={[]}
      />,
    );
    expect(screen.getByText('Loading memories...')).toBeDefined();
    uLoading();

    const { unmount: u2 } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        onRestoreMemory={onRestoreMemory}
        onTogglePin={onTogglePin}
        onDeleteMemory={onDeleteMemory}
        items={[
          {
            id: 'mem-disabled',
            factKey: 'k1',
            category: 'custom-cat' as any,
            content: 'Disabled memory',
            confidence: 0.8,
            isEnabled: false,
            status: 'archived',
            source: 'manual',
            createdAt: new Date().toISOString(),
          },
        ]}
      />,
    );
    expect(screen.getByText('Restore')).toBeDefined();
    fireEvent.click(screen.getByText('Restore'));
    expect(onRestoreMemory).toHaveBeenCalledWith('mem-disabled');
    u2();

    const onUpdateMemory = vi.fn().mockResolvedValue(undefined);

    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        onUpdateMemory={onUpdateMemory}
        onDeleteMemory={onDeleteMemory}
        items={[
          {
            id: 'mem-pinned',
            factKey: 'k2',
            category: 'profile',
            content: 'Pinned memory',
            confidence: 0.9,
            isPinned: true,
            status: 'active',
            source: 'manual',
            createdAt: new Date().toISOString(),
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByTitle('Unpin'));
    await waitFor(() => {
      expect(onUpdateMemory).toHaveBeenCalledWith('mem-pinned', { isPinned: false });
    });
    fireEvent.click(screen.getByTitle('Delete memory'));
    await waitFor(() => {
      expect(onDeleteMemory).toHaveBeenCalledWith('mem-pinned');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 15. AgentDrawer                                                    */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer custom widths and drawer style combinations', () => {
    const leftNav = document.createElement('div');
    leftNav.setAttribute('data-sidebar', 'sidebar');
    Object.defineProperty(leftNav, 'getBoundingClientRect', {
      value: () => ({ width: 220 }),
    });
    document.body.appendChild(leftNav);

    const { unmount: u1 } = render(
      <AgentDrawer
        open={true}
        mode="drawer"
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sidebarWidth={400}
        width=""
        customThemeColor="full"
      >
        <div>Content</div>
      </AgentDrawer>,
    );
    u1();
    document.body.removeChild(leftNav);

    render(
      <AgentDrawer
        open={true}
        mode="drawer"
        showSessionSidebar={false}
        sidebarWidth={400}
        width=""
      >
        <div>Content</div>
      </AgentDrawer>,
    );
  });

  /* ------------------------------------------------------------------ */
  /* 16. AiMessageList                                                  */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList budget warning and revision display', () => {
    const messages: MessageItem[] = [
      {
        id: 'msg-budget',
        role: 'assistant',
        content: 'Budget message',
        createdAt: new Date().toISOString(),
        revisions: [
          { content: 'Rev 1', createdAt: new Date().toISOString() },
          { content: 'Rev 2', createdAt: new Date().toISOString() },
        ],
        annotations: [
          {
            type: 'budget_warning',
            payload: { usageRatio: 0.85 },
          },
        ],
      },
      {
        id: 'msg-complex',
        role: 'assistant',
        content: 'Complex msg',
        createdAt: new Date().toISOString(),
        toolInvocations: [
          {
            toolCallId: 'call-1',
            toolName: '',
            state: 'result',
            result: { error: 'Failed execution' },
          } as any,
        ],
        annotations: [
          {
            type: 'task_failed_blocked',
            payload: {
              completedStepsCount: 3,
              failedToolName: 'delete_db',
              errorMessage: 'Permission denied',
              ticketId: 't-999',
              interventionUrl: '/custom/interventions/t-999',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-1',
              title: 'report.pdf',
              kind: 'pdf',
              sizeBytes: 4096,
            },
          },
        ],
      },
    ];

    render(
      <AiMessageList
        messages={messages}
        locale="en-US"
        onOpenArtifact={vi.fn()}
        onNavigateIntervention={vi.fn()}
      />,
    );

    expect(screen.getByText(/月度 AI 预算已使用 85%/)).toBeDefined();
    expect(screen.getByText('Preview')).toBeDefined();
    expect(screen.getByText('Download')).toBeDefined();
    expect(screen.getAllByText(/Failed execution/)[0]).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 17. ToolStateCard                                                  */
  /* ------------------------------------------------------------------ */
  it('covers ToolStateCard themeColor and JSON edit error', async () => {
    const { unmount } = render(
      <ToolStateCard
        toolName="execute_sql"
        status="waiting_approval"
        args={{ sql: 'SELECT 1' }}
        themeColor="full"
      />,
    );

    fireEvent.click(screen.getByText('修改参数'));
    expect(screen.getByText('JSON 模式')).toBeDefined();

    fireEvent.click(screen.getByText('JSON 模式'));
    expect(screen.getByText('表单模式')).toBeDefined();
    unmount();

    const onApproveClient = vi.fn().mockRejectedValue({});
    render(
      <ToolStateCard
        toolName="client_export"
        status="waiting_approval"
        args={{ file: 'data.csv' }}
        onApprove={onApproveClient}
      />,
    );
    expect(screen.getByTestId('tool-executor-client')).toBeDefined();
    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      expect(screen.getByText('操作失败，请重试')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 18. Admin Pages: action failures & detailed branches               */
  /* ------------------------------------------------------------------ */
  it('covers Admin Pages action failures and edge branches', async () => {
    const logItem: AiAuditRecord = {
      id: 'log-1',
      traceId: 'tr-1',
      tenantId: 'demo',
      eventType: 'tool.invoke',
      outcome: 'success',
      createdAt: '2026-11-23T01:00:00Z',
      seqInEpoch: 1,
      actorMemberName: 'Admin',
      entryHash: 'abc123def4567890',
    };

    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/audit/logs/log-1')) {
          throw new Error('');
        }
        if (path.includes('/ai-agent/audit/logs')) {
          return { items: [logItem], total: 1 };
        }
        if (path.includes('/ai-agent/audit/epochs')) {
          return [{ epochId: 'ep-1', createdAt: '2026-11-23T00:00:00Z', startSeq: 1, endSeq: 10, isCurrent: true, hash: 'h1' }];
        }
        if (path.includes('/ai-agent/ops/traces')) {
          return { items: [{ traceId: 'tr-1', reasonTags: ['high_latency'] }] };
        }
        if (path.includes('/ai-agent/ops/metrics')) {
          return { totalCalls: 100, errorCalls: 2, p95DurationMs: 400 };
        }
        return { items: [] };
      }),
      post: vi.fn().mockRejectedValue({}),
      put: vi.fn().mockRejectedValue({}),
      patch: vi.fn().mockRejectedValue({}),
      delete: vi.fn().mockRejectedValue({}),
    };

    const { unmount: u1 } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('校验哈希链')).toBeDefined();
    });

    fireEvent.click(screen.getByText('校验哈希链'));
    fireEvent.click(screen.getByText('归档结转纪元'));
    fireEvent.click(screen.getByText('导出 CSV'));
    u1();

    const { unmount: u2 } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('ops-config-budget-btn')).toBeDefined();
    });
    fireEvent.click(screen.getByTestId('ops-config-budget-btn'));
    await waitFor(() => {
      expect(screen.getByText('保存策略')).toBeDefined();
    });
    fireEvent.click(screen.getByText('保存策略'));
    u2();
  });

  /* ------------------------------------------------------------------ */
  /* 19. Final Cards Branches                                           */
  /* ------------------------------------------------------------------ */
  it('covers ApprovalActionCard conflict without conflicts array and English error', async () => {
    const onApplyPatchConflict = vi.fn().mockResolvedValue({ conflict: true });
    const { unmount: u1 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-c1',
          variant: 'approval_decision',
          title: 'Approval',
          documentNumber: 'DOC-1',
          version: 1,
        }}
        onAction={onApplyPatchConflict}
      />,
    );
    fireEvent.click(screen.getByTestId('approve-action-btn'));
    await waitFor(() => {
      expect(onApplyPatchConflict).toHaveBeenCalled();
    });
    u1();

    const onApplyPatchFail = vi.fn().mockRejectedValue(new Error('Network Fail'));
    const { unmount: u2 } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-c2',
          variant: 'approval_decision',
          title: 'Approval',
          documentNumber: 'DOC-2',
          version: 1,
        }}
        locale="en-US"
        onAction={onApplyPatchFail}
      />,
    );
    fireEvent.click(screen.getByTestId('approve-action-btn'));
    await waitFor(() => {
      expect(screen.getByText('Network Fail')).toBeDefined();
    });
    u2();
  });

  it('covers DynamicSchemaCard submitted badges in en-US and zh-CN, and empty raw values', () => {
    const { unmount: u1 } = render(
      <DynamicSchemaCard
        payload={{
          cardId: 'dyn-s1',
          title: 'Dyn Schema Zh',
          fields: [{ name: 'f1', label: 'Field 1', type: 'text', required: true }],
          readOnly: true,
        }}
        locale="zh-CN"
      />,
    );
    expect(screen.getByText('已提交')).toBeDefined();
    u1();

    const { unmount: u2 } = render(
      <DynamicSchemaCard
        payload={{
          cardId: 'dyn-s2',
          title: 'Dyn Schema En',
          fields: [{ name: 'f1', label: 'Field 1', type: 'text', required: true }],
          readOnly: true,
        }}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Submitted')).toBeDefined();
    u2();
  });

  it('covers McpElicitationCard schema without properties, omitted submit, and en-US error', async () => {
    // 1. Omitted onSubmitElicitation
    const { unmount: u1 } = render(
      <McpElicitationCard
        request={{
          elicitationId: 'el-no-prop',
          serverName: 'test-server',
          schema: {},
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    u1();

    // 2. en-US submission error
    const onSubFail = vi.fn().mockRejectedValue(new Error('Submission boom'));
    const { unmount: u2 } = render(
      <McpElicitationCard
        request={{
          elicitationId: 'el-err',
          serverName: 'test-server',
          schema: { properties: {} },
        }}
        locale="en-US"
        onSubmitElicitation={onSubFail}
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    await waitFor(() => {
      expect(screen.getByText('Submission boom')).toBeDefined();
    });
    u2();
  });

  /* ------------------------------------------------------------------ */
  /* 20. DevTools & Components Remaining Branches                       */
  /* ------------------------------------------------------------------ */
  it('covers AiDevToolsDrawer fallback usage calculation without totalTokens and for assistant messages', () => {
    // payload without usage, rawUsage without totalTokens -> pt + ct
    const { unmount: u1 } = render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        messages={[
          {
            id: 'm-dev-1',
            role: 'assistant',
            content: 'Hello',
            annotations: [
              {
                type: 'debug_probe',
                payload: {
                  taskId: 't-1',
                  modelId: 'm-1',
                  systemPrompt: 'sys',
                },
              },
            ],
            usage: {
              promptTokens: 15,
              completionTokens: 25,
            } as any,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId('devtools-tab-telemetry'));
    expect(screen.getByText('15 / 25')).toBeDefined();
    u1();

    // Assistant message with usage directly, with and without totalTokens
    const { unmount: u2 } = render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        messages={[
          {
            id: 'm-dev-2',
            role: 'assistant',
            content: 'Direct usage without probe',
            usage: {
              promptTokens: 10,
              completionTokens: 20,
              totalTokens: 30,
            } as any,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId('devtools-tab-telemetry'));
    expect(screen.getByText('10 / 20')).toBeDefined();
    u2();
  });

  it('covers AgentDrawer leftNav detection and sidebar width expansions', () => {
    const leftNav = document.createElement('div');
    leftNav.setAttribute('data-sidebar', 'sidebar');
    leftNav.getBoundingClientRect = () => ({ width: 200, height: 800, top: 0, left: 0, right: 200, bottom: 800, x: 0, y: 0, toJSON: () => {} });
    document.body.appendChild(leftNav);

    const { unmount: u1 } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
        sidebarWidth={450}
        data-theme-color="full"
      >
        <div>Drawer content</div>
      </AgentDrawer>,
    );
    expect(screen.getByText('Drawer content')).toBeDefined();
    u1();

    const { unmount: u2 } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        showSessionSidebar={true}
        isSessionSidebarOpen={true}
      >
        <div>Drawer default width</div>
      </AgentDrawer>,
    );
    expect(screen.getByText('Drawer default width')).toBeDefined();
    u2();

    document.body.removeChild(leftNav);
  });

  it('covers processAttachmentFiles with empty array and file input change with null', async () => {
    const onChange = vi.fn();
    await processAttachmentFiles({
      files: [],
      currentCount: 0,
      onChange,
    });
    expect(onChange).not.toHaveBeenCalled();

    const { unmount } = render(
      <AiAttachmentUploader
        attachments={[]}
        onChange={onChange}
      />,
    );
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: null } });
    expect(onChange).not.toHaveBeenCalled();
    unmount();
  });

  it('covers AiMemoryDrawer refresh icon when not loading and uncontrolled toggles', () => {
    const { unmount } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[]}
        loading={false}
        locale="zh-CN"
      />,
    );
    // Uncontrolled memory enabled toggle
    const enabledToggle = screen.getByTestId('memory-enabled-toggle');
    fireEvent.click(enabledToggle);

    // Uncontrolled auto extract toggle
    const autoExtractToggle = screen.getByTestId('memory-auto-extract-toggle');
    fireEvent.click(autoExtractToggle);

    unmount();

    // Loading in zh-CN
    const { unmount: u2 } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[]}
        loading={true}
        locale="zh-CN"
      />,
    );
    expect(screen.getByText('正在加载长期记忆...')).toBeDefined();
    u2();
  });

  it('covers AiMessageList missing branches: toolName fallback, budget ratio, artifact without sizeBytes, revisions', () => {
    const onNav = vi.fn();
    const { unmount } = render(
      <AiMessageList
        messages={[
          {
            id: 'm-list-1',
            role: 'assistant',
            content: 'Tool invocation with empty name',
            toolInvocations: [
              {
                toolCallId: 'tc-empty',
                toolName: '',
                state: 'call',
              } as any,
            ],
            annotations: [
              {
                type: 'budget_warning',
                payload: {
                  usageRatio: 0.88,
                },
              },
              {
                type: 'artifact',
                payload: {
                  id: 'art-no-size',
                  title: 'Doc without size',
                  language: 'markdown',
                  content: '# Hello',
                },
              },
              {
                type: 'task_failed_blocked',
                ticketId: 'tkt-no-url',
                failedToolName: 'payment',
              },
            ],
            revisions: [
              { id: 'rev-0', content: 'Rev 0 content' },
              { id: 'rev-1', content: 'Rev 1 content' },
            ],
            activeRevisionIndex: 0,
          },
        ]}
        onNavigateIntervention={onNav}
      />,
    );
    expect(screen.getByText('月度 AI 预算已使用 88%，请注意控制额度。')).toBeDefined();
    expect(screen.getByText('artifact-1.md')).toBeDefined();
    expect(screen.getByText('Rev 0 content')).toBeDefined();

    const viewTktBtn = screen.getByTestId('view-intervention-ticket-btn');
    fireEvent.click(viewTktBtn);
    expect(onNav).toHaveBeenCalledWith('/ai-agent/interventions?id=tkt-no-url', 'tkt-no-url');

    unmount();
  });

  it('covers AiPromptInput draft corruption, mention description match, and reasoning effort toggle', () => {
    localStorage.setItem('test-draft-corrupt', JSON.stringify({ text: 999, attachments: 'bad' }));
    const onEffort = vi.fn();
    const { unmount } = render(
      <AiPromptInput
        draftStorageKey="test-draft-corrupt"
        onSend={vi.fn()}
        mentionCandidates={[
          {
            id: 'c-desc',
            label: 'Target Label',
            description: 'special-keyword',
          },
        ]}
        modelReasoningConfig={{
          models: [{ modelId: 'm1', displayName: 'Model 1' }],
          selectedModelId: 'm1',
          supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
          reasoningEffort: 'high',
          onChangeReasoningEffort: onEffort,
        }}
      />,
    );

    const textarea = screen.getByTestId('chat-input-textarea');
    fireEvent.change(textarea, { target: { value: '@special-keyword' } });
    expect(screen.getByText('Target Label')).toBeDefined();

    // Open reasoning menu and click 'off'
    const effortTrigger = screen.getByTestId('reasoning-effort-trigger-btn');
    fireEvent.click(effortTrigger);
    const offBtn = screen.getByRole('button', { name: '关闭' });
    fireEvent.click(offBtn);
    expect(onEffort).toHaveBeenCalledWith('off');

    unmount();
  });

  it('covers AiSessionShareModal with 0 days (never expires)', async () => {
    const onCreateShare = vi.fn().mockResolvedValue({
      shareToken: 'tok-never',
      signatureHash: 'sig-1',
    });
    const { unmount } = render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        sessionTitle="Permanent Share"
        messages={[{ id: 'm1', role: 'user', content: 'hello', createdAt: '' }]}
        onCreateShareLink={onCreateShare}
      />,
    );

    // Change expiration to 0 days (never)
    const select = screen.getByLabelText('链接有效期');
    fireEvent.change(select, { target: { value: '0' } });

    const createBtn = screen.getByTestId('create-share-link-btn');
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(onCreateShare).toHaveBeenCalledWith({
        title: 'Permanent Share',
        expiresInDays: null,
      });
    });

    unmount();
  });

  it('covers AiSessionSidebar empty titles, en-US actions, and clearing states', async () => {
    const { unmount: u1 } = render(
      <AiSessionSidebar
        sessions={[
          {
            id: 's-empty-title',
            title: '',
            createdAt: '2026-11-23T00:00:00Z',
            updatedAt: '2026-11-23T00:00:00Z',
            messageCount: 1,
            isArchived: false,
          },
        ]}
        locale="en-US"
        onArchiveSession={vi.fn()}
      />,
    );

    // Open menu to test en-US Archive label
    const menuBtn = screen.getByLabelText('会话操作菜单');
    fireEvent.click(menuBtn);
    expect(screen.getByTestId('toggle-archive-s-empty-title')).toBeDefined();
    u1();

    // Empty archived tab in zh-CN
    const { unmount: u2 } = render(
      <AiSessionSidebar
        sessions={[]}
        locale="zh-CN"
      />,
    );
    fireEvent.click(screen.getByTestId('tab-archived-sessions'));
    expect(screen.getByText('暂无归档对话')).toBeDefined();
    u2();
  });

  it('covers AiVoiceController when SpeechRecognition is missing and output button states', () => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    // 1. window.SpeechRecognition missing on click
    const origSR = (window as any).SpeechRecognition;
    const origWSR = (window as any).webkitSpeechRecognition;
    const { unmount: u1 } = render(<AiVoiceController onSpeechResult={vi.fn()} />);
    delete (window as any).SpeechRecognition;
    delete (window as any).webkitSpeechRecognition;
    const voiceBtn = screen.getByTestId('ai-voice-stt-btn');
    fireEvent.click(voiceBtn);
    u1();

    (window as any).SpeechRecognition = origSR;
    (window as any).webkitSpeechRecognition = origWSR;

    // 2. AiSpeechOutputButton empty text early return
    const { container: c1 } = render(<AiSpeechOutputButton text="" />);
    expect(c1.firstChild).toBeNull();
  });

  it('covers ToolStateCard theme context and reset draft args', () => {
    const { unmount } = render(
      <ToolStateCard
        toolCallId="tc-theme"
        toolName="system_query"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ amount: 100 }}
      />,
    );
    const editBtn = screen.getByTestId('hitl-edit-args-btn');
    fireEvent.click(editBtn);

    const resetBtn = screen.getByText('重置原参数');
    fireEvent.click(resetBtn);

    unmount();
  });

  /* ------------------------------------------------------------------ */
  /* 21. Admin Pages Final Branches                                     */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer missing entryHash and actorAccountName fallback', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/audit/logs/log-no-hash')) {
          return {
            id: 'log-no-hash',
            eventType: 'TOOL_CALL',
            outcome: 'SUCCESS',
            traceId: 'tr-99',
            entryHash: '',
            actorAccountName: 'backup_admin',
            createdAt: '2026-11-23T00:00:00Z',
          };
        }
        if (path.includes('/ai-agent/audit/logs')) {
          return {
            items: [
              {
                id: 'log-no-hash',
                eventType: 'TOOL_CALL',
                outcome: 'SUCCESS',
                traceId: 'tr-99',
                entryHash: '',
                actorAccountName: 'backup_admin',
                createdAt: '2026-11-23T00:00:00Z',
              },
            ],
            total: 1,
          };
        }
        return { items: [] };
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
    await waitFor(() => {
      expect(screen.getAllByText(/backup_admin/)[0]).toBeDefined();
    });
    unmount();
  });

  it('covers AiInterventionManager status filter buttons, errorCode, and handler fallback', async () => {
    const ticketItem = {
      id: 'tkt-err',
      status: 'RESOLVED',
      taskRunId: 'tr-1',
      memberId: 'm-1',
      failedStepIndex: 2,
      failedToolName: 'transfer_funds',
      errorCode: 'ERR_INSUFFICIENT_FUNDS',
      errorMessage: 'Account balance too low',
      resolutionNote: 'Approved manual bypass',
      handlerMemberId: 'operator-01',
      createdAt: '2026-11-23T00:00:00Z',
      handledAt: '2026-11-23T00:05:00Z',
    };

    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/interventions/tkt-err')) {
          return ticketItem;
        }
        return { items: [ticketItem], total: 1 };
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiInterventionManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '全部' })).toBeDefined();
    });

    // Click status filters
    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    fireEvent.click(screen.getByRole('button', { name: '待接管' }));
    fireEvent.click(screen.getByRole('button', { name: '已手工完成' }));

    // Open detail
    fireEvent.click(screen.getByText('详细'));
    await waitFor(() => {
      expect(screen.getAllByText(/Account balance too low/).length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText(/operator-01/)).toBeDefined();
    });

    unmount();
  });

  it('covers AiKnowledgeManager title fallback, blank search, and citation metadata', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/knowledge/documents')) {
          return [
            {
              id: 'doc-1',
              title: 'Manual Title',
              parentChunkCount: 2,
              childChunkCount: 6,
              version: 1,
              createdAt: '2026-11-23T00:00:00Z',
            },
          ];
        }
        return [];
      }),
      post: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/knowledge/search')) {
          return {
            query: 'test query',
            grounded: true,
            citations: [
              {
                index: 1,
                parentChunkId: 'pc-1',
                documentId: 'doc-1',
                documentTitle: 'Guide',
                sectionTitle: 'Installation',
                pageNumber: 5,
                matchType: 'hybrid',
                score: 0.95,
                content: 'Citation sample',
              },
            ],
          };
        }
        return { id: 'doc-new', title: 'Auto Title', parentChunkCount: 1, childChunkCount: 2, version: 1 };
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
      expect(screen.getByText('混合检索测试')).toBeDefined();
    });

    // Test search with valid query
    const searchInput = screen.getByPlaceholderText('输入问题或精确单据编号测试双路混合检索（如：高铁票报销标准 / #BX-2026-088）');
    fireEvent.change(searchInput, { target: { value: 'test query' } });
    fireEvent.submit(searchInput.closest('form')!);
    await waitFor(() => {
      expect(screen.getByText(/Installation/)).toBeDefined();
      expect(screen.getByText(/(P.5)/)).toBeDefined();
    });

    unmount();
  });

  it('covers AiOpsDashboard feedback with and without reason tags', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/ops/feedback')) {
          return {
            items: [
              {
                id: 'fb-1',
                messageId: 'msg-1',
                rating: 'up',
                reasonTags: ['accurate'],
                comment: 'Great response',
                updatedAt: '2026-11-23T00:00:00Z',
              },
              {
                id: 'fb-2',
                messageId: 'msg-2',
                rating: 'down',
                reasonTags: undefined,
                updatedAt: '2026-11-23T00:00:00Z',
              },
            ],
          };
        }
        if (path.includes('/ai-agent/ops/traces')) {
          return { items: [] };
        }
        if (path.includes('/ai-agent/ops/metrics')) {
          return { totalCalls: 10, errorCalls: 0, p95DurationMs: 200 };
        }
        return {};
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('accurate')).toBeDefined();
      expect(screen.getByText('msg-2')).toBeDefined();
    });

    unmount();
  });

  it('covers AiProviderManager empty baseUrl, enabling toggles, and driver select', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async () => ({
        items: [
          {
            id: 'prov-disabled',
            providerId: 'prov-1',
            displayName: 'Disabled Provider',
            enabled: false,
            isDefault: false,
            driverType: 'deepseek',
          },
        ],
        presets: [],
      })),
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
      expect(screen.getByText('Disabled Provider')).toBeDefined();
    });

    // Toggle to enable
    fireEvent.click(screen.getByText('启用'));

    // Open add dialog and change driver type to openai
    fireEvent.click(screen.getByText('新增模型供应商'));
    await waitFor(() => {
      expect(screen.getByLabelText('SDK 驱动协议')).toBeDefined();
    });
    fireEvent.change(screen.getByLabelText('SDK 驱动协议'), { target: { value: 'openai' } });

    unmount();
  });

  it('covers AiSkillStudio skill toggles and AiToolMarketplace plugin toggles', async () => {
    const adminHttp: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path.includes('/ai-agent/skills/studio/tools')) {
          return { tools: [] };
        }
        if (path.includes('/ai-agent/skills/studio')) {
          return {
            builtinSkills: [],
            customSkills: [
              {
                recordId: 'rec-disabled',
                id: 'skill-dis',
                name: 'Disabled Skill',
                status: 'disabled',
                versionNumber: 1,
                allowedRoleCodes: [],
                requiredTools: [],
              },
            ],
          };
        }
        if (path.includes('/ai-agent/marketplace')) {
          return {
            plugins: [
              {
                pluginKey: 'plug-dis',
                name: 'Disabled Plugin',
                description: 'Plugin for test',
                category: 'crm',
                installed: true,
                enabled: false,
                configSchema: [],
              },
            ],
          };
        }
        return { items: [], tools: [] };
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    // 1. Skill studio toggle from disabled to published
    const { unmount: u1 } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Disabled Skill')).toBeDefined();
    });
    fireEvent.click(screen.getByText('启用'));
    u1();

    // 2. Tool marketplace toggle from disabled to enabled
    const { unmount: u2 } = render(
      <AiAdminProvider auth={{ user: { id: 'u1' }, hasPermission: () => true }} httpClient={adminHttp}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Disabled Plugin')).toBeDefined();
    });
    fireEvent.click(screen.getByText('启用'));
    u2();
  });
});
