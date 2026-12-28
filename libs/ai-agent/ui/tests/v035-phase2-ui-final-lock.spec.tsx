import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ExecutionMode, TaskStatus, type ResolvedSkillView } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiAttachmentUploader, processAttachmentFiles } from '../src/components/AiAttachmentUploader';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiSessionShareModal } from '../src/components/AiSessionShareModal';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiVoiceController, AiSpeechOutputButton } from '../src/components/AiVoiceController';
import { AgentChatPanel } from '../src/components/AgentChatPanel';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { AiSessionSidebar } from '../src/components/AiSessionSidebar';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { AiMarkdownViewer } from '../src/components/AiMarkdownViewer';

const superAdminAuth = {
  user: { id: 'user-admin', username: 'admin', isSuperAdmin: true, isPlatformOperator: false },
  hasPermission: () => true,
  currentTenantId: 'tenant-default',
  currentUserId: 'user-admin',
  roles: ['super_admin'],
};

describe('v0.35 Phase 2: UI Final 100% Lock Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      configurable: true,
      writable: true,
    });
  });

  /* ------------------------------------------------------------------ */
  /* 1. AiPromptInput candidates, keyboard nav, outside click, & send  */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput outside click, arrow navigation, candidate apply, and voice append', async () => {
    const onSend = vi.fn();
    render(
      <div>
        <div data-testid="outside-element">Outside</div>
        <AiPromptInput
          onSend={onSend}
          enableMention={true}
          enableSlash={true}
          slashCommands={[
            {
              id: 'cmd-audit',
              command: '/audit',
              label: '合规审计',
              description: '发起合规审查',
              insertText: '/audit',
            },
            {
              id: 'cmd-clear',
              command: '/clear',
              label: '清空上下文',
              description: '重置当前上下文',
              insertText: '/clear',
            },
          ]}
          mentionCandidates={[
            { id: 'm-1', label: '差旅报销制度', kind: 'knowledge' },
            { id: 'm-2', label: '发票审查规范', kind: 'knowledge' },
          ]}
          enableReasoningEffort={true}
          locale="en-US"
          customActions={
            <AiVoiceController
              onVoiceInput={() => {}}
              locale="en-US"
            />
          }
        />
      </div>,
    );

    const textarea = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;

    // Type /au to trigger slash menu
    fireEvent.change(textarea, { target: { value: '/au', selectionStart: 3 } });
    expect(screen.getByTestId('slash-menu')).toBeDefined();

    // Arrow down and up
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'ArrowUp' });

    // Click candidate with mouseDown
    const candidateBtn = screen.getByRole('option', { name: /合规审计/ });
    fireEvent.mouseDown(candidateBtn);

    // Type @ to trigger mention
    fireEvent.change(textarea, { target: { value: '@差', selectionStart: 2 } });
    expect(screen.getByTestId('mention-menu')).toBeDefined();

    // Close on outside click
    fireEvent.mouseDown(screen.getByTestId('outside-element'));

    // Send with text
    fireEvent.change(textarea, { target: { value: 'Analyze this' } });
    const sendBtn = screen.getByTestId('chat-send-btn');
    fireEvent.click(sendBtn);

    expect(onSend).toHaveBeenCalledWith('Analyze this');
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiMessageList scrolling, ticket refresh, and multi revisions     */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList wheel/scroll events, tool ticket refresh, and multi-revisions', () => {
    const onRefreshToolTicket = vi.fn();
    const onSwitchRevision = vi.fn();

    const messages = [
      {
        id: 'msg-1',
        role: 'assistant' as const,
        content: 'Assistant answer v2',
        revisions: [
          { version: 1, content: 'Assistant answer v1', createdAt: '2026-11-20T00:00:00Z' },
          { version: 2, content: 'Assistant answer v2', createdAt: '2026-11-20T00:01:00Z' },
        ],
        activeRevisionIndex: 1,
        toolInvocations: [
          {
            toolCallId: 'call-1',
            toolName: 'approval_exec',
            state: 'call' as const,
            executionMode: ExecutionMode.HITL_CONFIRM,
            args: { comment: 'initial comment' },
          },
        ],
      },
    ];

    const { container } = render(
      <AiMessageList
        messages={messages}
        onRefreshToolTicket={onRefreshToolTicket}
        onSwitchMessageRevision={onSwitchRevision}
      />,
    );

    const scrollContainer = container.querySelector('[role="log"]') || container.firstChild;
    if (scrollContainer) {
      fireEvent.wheel(scrollContainer);
      fireEvent.scroll(scrollContainer);
    }

    expect(screen.getByTestId('revision-switcher-msg-1')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiAttachmentUploader parser error and status handling           */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader parser error fallback', async () => {
    const customParser = vi.fn().mockRejectedValue(new Error('Parse error from worker'));
    const onChange = vi.fn();

    const { container } = render(
      <AiAttachmentUploader
        attachments={[]}
        onChange={onChange}
        customParser={customParser}
        maxFileSizeMb={1}
      />,
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['fail data'], 'corrupt.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. AgentDrawer mobile visual height, width clamping, & English mode switch  */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer mobile visual height, width clamping, and English mode switch', () => {
    const onWidthChange = vi.fn();
    render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        isMobile={true}
        visualHeight={500}
        offsetTop={20}
        sidebarWidth={900}
        onSidebarWidthChange={onWidthChange}
        returnMode="fullscreen"
      >
        <div>Mobile Drawer Content</div>
      </AgentDrawer>,
    );

    expect(screen.getByText('Mobile Drawer Content')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiSessionShareModal copy link to clipboard & revoke link        */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionShareModal copy to clipboard and revoke link', async () => {
    const onRevoke = vi.fn().mockResolvedValue(undefined);
    const onCreate = vi.fn().mockResolvedValue({
      id: 'aishr_1',
      tenantId: 't1',
      sessionId: 's1',
      shareToken: 'tok_secure_123',
      title: 'Share Title',
      watermarkText: 'Acme',
      signatureHash: 'hash',
      sanitizedMessages: [],
      createdBy: 'u1',
      viewCount: 0,
      createdAt: '2026-11-22T00:00:00Z',
    });

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      configurable: true,
      writable: true,
    });

    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        messages={[{ id: 'm1', role: 'user', content: 'test msg' } as any]}
        existingShares={[
          {
            id: 'aishr_1',
            tenantId: 't1',
            sessionId: 's1',
            shareToken: 'tok_secure_123',
            title: 'Share Title',
            watermarkText: 'Acme',
            signatureHash: 'hash',
            sanitizedMessages: [],
            createdBy: 'u1',
            viewCount: 0,
            isRevoked: false,
            createdAt: '2026-11-22T00:00:00Z',
          },
        ]}
        onCreateShareLink={onCreate}
        onRevokeShareLink={onRevoke}
        locale="en-US"
      />,
    );

    // Click generate link
    const genBtn = screen.getByRole('button', { name: /create read-only link/i });
    fireEvent.click(genBtn);

    await waitFor(() => {
      expect(screen.getByDisplayValue(/tok_secure_123/)).toBeDefined();
    });

    // Click copy link
    const copyBtn = screen.getByRole('button', { name: /copy/i });
    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalled();

    // Click revoke link in existing shares
    const revokeBtn = screen.getByRole('button', { name: /revoke/i });
    fireEvent.click(revokeBtn);
    await waitFor(() => {
      expect(onRevoke).toHaveBeenCalledWith('aishr_1');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiProviderManager action error catches & dialog reset           */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager test connection error and dialog reset', async () => {
    const http = {
      get: vi.fn().mockResolvedValue({
        items: [
          {
            id: 'prov-1',
            tenantId: 't1',
            providerId: 'openai-1',
            displayName: 'Provider 1',
            vendorPreset: 'openai',
            driverType: 'openai',
            apiKeyMasked: 'sk-***',
            keyVersion: 'v1',
            defaultModelId: 'gpt-4o',
            models: [],
            timeoutMs: 30000,
            isDefault: true,
            enabled: true,
            createdAt: '2026-01-01',
          },
        ],
        presets: [],
        cacheStats: null,
      }),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/test')) {
          return Promise.reject(new Error('Test connection failed'));
        }
        return Promise.resolve({});
      }),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Provider 1')).toBeDefined();
    });

    // Test connection button
    const testBtn = screen.getByRole('button', { name: '测试' });
    fireEvent.click(testBtn);

    await waitFor(() => {
      expect(screen.getByText('Test connection failed')).toBeDefined();
    });

    // Open create dialog and close it to trigger reset
    const addBtn = screen.getByRole('button', { name: '新增模型供应商' });
    fireEvent.click(addBtn);
    expect(screen.getByRole('dialog')).toBeDefined();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiInterventionManager dialog close reset & status filters       */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager dialog close reset and status filter', async () => {
    const ticketRecord = {
      id: 't-1',
      sessionTitle: 'Session 1',
      stepIndex: 1,
      toolName: 'approval_transfer',
      failedToolName: 'approval_transfer',
      status: 'PENDING',
      requiresAudit: true,
      createdAt: '2026-11-20T00:00:00Z',
      executionDurationMs: 120,
      args: { amount: 5000 },
      completedStepsSummary: [],
      taskRunId: 'tr-1',
      memberId: 'm-1',
      memberName: '张三',
    };

    const http = {
      get: vi.fn().mockResolvedValue({
        items: [ticketRecord],
        total: 1,
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiInterventionManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('approval_transfer')).toBeDefined();
    });

    // Click 解决 to open dialog then close it
    const resolveBtn = screen.getByRole('button', { name: '解决' });
    fireEvent.click(resolveBtn);

    expect(screen.getByRole('dialog')).toBeDefined();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiKnowledgeManager dialog close reset & file title auto set     */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager dialog close reset and file title auto set', async () => {
    const doc1 = {
      id: 'doc-1',
      title: '差旅报销制度',
      categoryId: 'finance',
      fileExt: 'pdf',
      chunkCount: 10,
      updatedAt: '2026-11-20',
      parentChunkCount: 2,
      childChunkCount: 8,
      status: 'indexed',
      createdAt: '2026-11-20',
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/categories')) {
          return Promise.resolve({ categories: [{ id: 'finance', name: '财务' }] });
        }
        return Promise.resolve([doc1]);
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('差旅报销制度')).toBeDefined();
    });

    // Open upload dialog
    const uploadBtn = screen.getByRole('button', { name: '上传制度文档' });
    fireEvent.click(uploadBtn);

    // Auto set title on file change
    const fileInput = document.getElementById('kb-file') as HTMLInputElement;
    if (fileInput) {
      const file = new File(['test'], 'financial_policy_2026.docx', { type: 'application/docx' });
      fireEvent.change(fileInput, { target: { files: [file] } });
    }

    // Close dialog
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  });

  /* ------------------------------------------------------------------ */
  /* 9. AiAuditLogViewer export success & failure handling              */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer export success and failure handling', async () => {
    const mockBlob = new Blob(['col1,col2\nv1,v2'], { type: 'text/csv' });
    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: () => Promise.resolve(mockBlob),
    });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:http://localhost/fake-blob');
    URL.revokeObjectURL = vi.fn();

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/export')) {
          return Promise.resolve({ exportUrl: 'https://example.com/audit.csv' });
        }
        return Promise.resolve({
          items: [
            {
              id: 'log-1',
              epochId: 'ep_12345678901234',
              seqInEpoch: 1,
              eventType: 'audit.query',
              operator: 'user-admin',
              createdAt: '2026-11-20T00:00:00Z',
              entryHash: 'hash_12345678901234',
              payload: {},
            },
          ],
          total: 1,
        });
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('audit.query')).toBeDefined();
    });

    const exportCsvBtn = screen.getByRole('button', { name: '导出 CSV' });
    fireEvent.click(exportCsvBtn);

    const exportJsonBtn = screen.getByRole('button', { name: '导出 JSON' });
    fireEvent.click(exportJsonBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalled();
    });

    global.fetch = originalFetch;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  /* ------------------------------------------------------------------ */
  /* 10. DynamicSchemaCard date/number/textarea, unit, and chart title  */
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard date/number/textarea fields, units, and chart titles', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    const { rerender } = render(
      <DynamicSchemaCard
        payload={{
          title: '动态表单',
          fields: [
            { name: 'dueDate', label: '截止日期', type: 'date', required: true },
            { name: 'amount', label: '金额', type: 'number', required: true, min: 10, max: 100 },
            { name: 'notes', label: '备注', type: 'textarea', placeholder: '请输入备注' },
            { name: 'agree', label: '同意条款', type: 'checkbox', required: true },
          ],
          chart: {
            title: '预算使用率',
            items: [
              { label: '已用', value: 80, unit: '万元' },
              { label: '剩余', value: 20, unit: '万元' },
            ],
          },
          cancelLabel: '放弃填报',
          submitLabel: '立即提交',
        }}
        onSubmit={onSubmit}
        onCancel={onCancel}
        locale="zh-CN"
      />,
    );

    expect(screen.getByText('预算使用率')).toBeDefined();
    expect(screen.getByText(/80 万元/)).toBeDefined();

    // Cancel
    fireEvent.click(screen.getByRole('button', { name: '放弃填报' }));
    expect(onCancel).toHaveBeenCalled();

    // Fill and submit on fresh render
    rerender(
      <DynamicSchemaCard
        payload={{
          title: '动态表单',
          fields: [
            { name: 'amount', label: '金额', type: 'number', required: true },
          ],
          submitLabel: '立即提交',
        }}
        onSubmit={onSubmit}
        locale="zh-CN"
      />,
    );
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: '立即提交' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. McpElicitationCard re-authorized badge and decline in en       */
  /* ------------------------------------------------------------------ */
  it('covers McpElicitationCard re-authorized and decline in en locale', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <McpElicitationCard
        oauthRequired={{
          serverKey: 'github',
          authUrl: 'https://auth.example.com',
          reason: 'Token expired',
        }}
        onRefreshOAuth={onRefresh}
        locale="en-US"
      />,
    );

    const tokenInput = screen.getByTestId('mcp-oauth-token-input');
    fireEvent.change(tokenInput, { target: { value: 'ghp_secret_token' } });
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));

    await waitFor(() => {
      expect(screen.getByText('Re-authorized')).toBeDefined();
    });
  });

  it('covers McpElicitationCard decline in schema mode', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(
      <McpElicitationCard
        request={{
          elicitationId: 'el-1',
          sessionId: 's-1',
          toolCallId: 'tc-1',
          serverKey: 'jira',
          message: 'Please provide issue key',
          schema: {
            type: 'object',
            properties: {
              issueKey: { type: 'string', title: 'Issue Key' },
            },
            required: ['issueKey'],
          },
        }}
        onSubmitElicitation={onSubmit}
        locale="en-US"
      />,
    );

    const declineBtn = screen.getByTestId('mcp-elicitation-decline-btn');
    fireEvent.click(declineBtn);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith('el-1', { action: 'decline' });
      expect(screen.getByText('Declined')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 12. SkillSwitchModal disabled skill tooltip and styling           */
  /* ------------------------------------------------------------------ */
  it('covers SkillSwitchModal disabled skill tooltip and styling', () => {
    const onToggle = vi.fn();
    const skills: ResolvedSkillView[] = [
      {
        id: 'skill-locked',
        version: '1.0.0',
        name: '合规校验',
        description: '全局策略强制锁定',
        triggerKeywords: [],
        instructionPrompt: '',
        requiredTools: ['tool_verify'],
        policy: 'mandatory',
        effectiveEnabled: true,
        locked: true,
        source: 'tenant_mandatory',
      },
      {
        id: 'skill-disabled-global',
        version: '1.0.0',
        name: '代码生成',
        description: '管理员已全局禁用',
        triggerKeywords: [],
        instructionPrompt: '',
        requiredTools: [],
        policy: 'optional',
        effectiveEnabled: false,
        locked: true,
        source: 'manifest_default',
      },
      {
        id: 'skill-optional-off',
        version: '1.0.0',
        name: '图表生成',
        description: '可选未开启',
        triggerKeywords: [],
        instructionPrompt: '',
        requiredTools: [],
        policy: 'optional',
        effectiveEnabled: false,
        locked: false,
        source: 'manifest_default',
      },
    ];

    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={skills}
        onToggleSkill={onToggle}
      />,
    );

    expect(screen.getByTitle('管理员已全局禁用，不可开启')).toBeDefined();
    expect(screen.getByTitle('点击在本会话开启该技能')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiAssistantWorkspace onRefreshMemories callback                */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace onRefreshMemories callback', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        onRefreshMemories={onRefresh}
        renderChat={() => <div data-testid="chat-rendered">Chat</div>}
      />,
    );

    expect(screen.getByTestId('chat-rendered')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 14. AgentDrawer keyboard open styling, width clamp, & English mode */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer keyboard open styling, width constraint enforcement, and exit fullscreen in English', () => {
    const origInnerHeight = window.innerHeight;
    const origVisualViewport = window.visualViewport;
    window.innerHeight = 800;
    window.visualViewport = {
      height: 400,
      offsetTop: 20,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as any;

    const onWidthChange = vi.fn();
    const onModeChange = vi.fn();
    const { rerender, container } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="sidebar"
        sidebarWidth={900}
        onSidebarWidthChange={onWidthChange}
        onModeChange={onModeChange}
        locale="en-US"
      >
        <div>Drawer Content</div>
      </AgentDrawer>,
    );

    rerender(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="fullscreen"
        returnMode="sidebar"
        onModeChange={onModeChange}
        locale="en-US"
      >
        <div>Drawer Content Fullscreen</div>
      </AgentDrawer>,
    );

    const minBtn = document.querySelector('button[title="Sidebar Mode"]');
    if (minBtn) fireEvent.click(minBtn);
    expect(onModeChange).toHaveBeenCalledWith('sidebar');

    window.innerHeight = origInnerHeight;
    window.visualViewport = origVisualViewport;
  });

  /* ------------------------------------------------------------------ */
  /* 15. SkillSwitchModal busySkillId, spinning refresh, & loading zh   */
  /* ------------------------------------------------------------------ */
  it('covers SkillSwitchModal busySkillId toggle block, spinning refresh, and loading empty in zh', async () => {
    let resolveToggle: () => void = () => {};
    const onToggle = vi.fn().mockImplementation(() => new Promise<void>((resolve) => { resolveToggle = resolve; }));
    const onRefresh = vi.fn();

    const skills: ResolvedSkillView[] = [
      {
        id: 'skill-1',
        version: '1.0.0',
        name: '技能1',
        description: '测试技能',
        triggerKeywords: [],
        instructionPrompt: '',
        requiredTools: [],
        policy: 'optional',
        effectiveEnabled: false,
        locked: false,
        source: 'manifest_default',
      },
    ];

    const { rerender } = render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={skills}
        onToggleSkill={onToggle}
        onRefresh={onRefresh}
        loading={true}
        locale="zh-CN"
      />,
    );

    expect(screen.getByTitle('刷新技能列表')).toBeDefined();

    const toggleBtn = screen.getByTestId('skill-switch-skill-1');
    fireEvent.click(toggleBtn);
    fireEvent.click(toggleBtn);
    resolveToggle();

    rerender(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={[]}
        onToggleSkill={onToggle}
        loading={true}
        locale="zh-CN"
      />,
    );
    expect(screen.getByText('正在加载技能治理配置...')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 16. AiAssistantWorkspace pinned items, extensions, & storage error */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace pinned item clicks, extensions menu, and localStorage error', () => {
    const origSetItem = window.localStorage.setItem;
    window.localStorage.setItem = vi.fn().mockImplementation(() => {
      throw new Error('Quota exceeded');
    });
    const onManageExtensions = vi.fn();

    render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        sessionArtifacts={[{ id: 'art-1', title: 'Artifact 1', kind: 'markdown', content: '# Hello' } as any]}
        renderChat={() => <div>Chat</div>}
        canManageSkills={true}
        onManageExtensions={onManageExtensions}
      />,
    );

    const extBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(extBtn);

    const pinMemBtn = screen.getAllByLabelText('固定')[0];
    fireEvent.click(pinMemBtn);

    const extMem = screen.getByText('记忆');
    fireEvent.click(extMem);

    fireEvent.click(screen.getByTestId('extensions-menu-btn'));
    const extArt = screen.getByText('成果物');
    fireEvent.click(extArt);

    fireEvent.click(screen.getByTestId('extensions-menu-btn'));
    const manageBtn = screen.getByTestId('manage-skills-extensions-btn');
    fireEvent.click(manageBtn);
    expect(onManageExtensions).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('extensions-menu-btn'));
    const closeExtBtn = screen.getByLabelText('关闭扩展菜单');
    fireEvent.click(closeExtBtn);

    window.localStorage.setItem = origSetItem;
  });

  /* ------------------------------------------------------------------ */
  /* 17. ApprovalActionCard English mode, conflicts, and apply action   */
  /* ------------------------------------------------------------------ */
  it('covers ApprovalActionCard in English mode with approved, rejected, applied, and conflicts', async () => {
    const onAction = vi.fn().mockResolvedValue({ applied: true });
    const { rerender } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-1',
          title: 'Approval 1',
          variant: 'approval_decision',
          status: 'pending',
          diffs: [{ fieldName: 'price', label: '价格', originalValue: '100', incomingValue: null }],
        }}
        onAction={onAction}
        locale="en-US"
      />,
    );

    render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-appr',
          title: 'Approval 1',
          variant: 'approval_decision',
          status: 'approved',
        }}
        locale="en-US"
      />,
    );
    expect(screen.getByTestId('status-approved-badge')).toBeDefined();

    render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-rej',
          title: 'Approval 1',
          variant: 'approval_decision',
          status: 'rejected',
        }}
        locale="en-US"
      />,
    );
    expect(screen.getByTestId('status-rejected-badge')).toBeDefined();

    render(
      <ApprovalActionCard
        payload={{
          cardId: 'card-appl',
          title: 'Approval 1',
          variant: 'approval_decision',
          status: 'applied',
        }}
        locale="en-US"
      />,
    );
    expect(screen.getByTestId('status-applied-badge')).toBeDefined();

    rerender(
      <ApprovalActionCard
        payload={{
          cardId: 'card-1',
          title: 'Risk Warning',
          variant: 'risk_warning',
          status: 'pending',
          riskItems: ['High risk level'],
        }}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Potential Compliance Risks')).toBeDefined();

    const onActionConflict = vi.fn().mockResolvedValue({
      conflict: true,
      conflicts: [{ fieldName: 'amount', label: '金额', originalValue: 10, incomingValue: 20 }],
    });
    rerender(
      <ApprovalActionCard
        payload={{
          cardId: 'card-1',
          title: 'Approval 1',
          variant: 'approval_decision',
          status: 'pending',
        }}
        onAction={onActionConflict}
        locale="zh-CN"
      />,
    );
    const approveBtn = screen.getByTestId('approve-action-btn');
    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(screen.getByTestId('concurrency-conflict-alert')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 18. DynamicSchemaCard in English mode, select without placeholder  */
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard in English mode, select without placeholder, and invalid number', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Form server error'));
    render(
      <DynamicSchemaCard
        payload={{
          cardId: 'card-dyn-en',
          title: 'Dynamic Form',
          fields: [
            { name: 'category', label: 'Category', type: 'select', options: [{ label: 'Cat A', value: 'a' }] },
            { name: 'score', label: 'Score', type: 'number', required: true },
          ],
          table: {
            columns: [{ key: 'col1', label: 'Column 1' }],
            rows: [{ col1: 'Row 1' }],
          },
          chart: {
            items: [{ label: 'Zero Item', value: 0 }],
          },
          readOnly: false,
        }}
        onSubmit={onSubmit}
        locale="en-US"
      />,
    );

    expect(screen.getByText('Details')).toBeDefined();
    expect(screen.getByText('Distribution')).toBeDefined();

    const scoreInput = screen.getByRole('spinbutton');
    fireEvent.change(scoreInput, { target: { value: 'not-a-number' } });

    const submitBtn = screen.getByTestId('dynamic-schema-submit-card-dyn-en');
    fireEvent.click(submitBtn);

    fireEvent.change(scoreInput, { target: { value: '42' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByText('Form server error')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 19. McpElicitationCard English mode, number empty vs value, boolean */
  /* ------------------------------------------------------------------ */
  it('covers McpElicitationCard English mode, number empty vs value, boolean field, and null request', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <McpElicitationCard
        request={{
          elicitationId: 'el-num',
          sessionId: 's-1',
          toolCallId: 'tc-num',
          serverKey: 'server-1',
          message: 'Fill parameters',
          schema: {
            type: 'object',
            properties: {
              active: { type: 'boolean', title: 'Is Active' },
              count: { type: 'number', title: 'Item Count' },
              choice: { type: 'string', title: 'Option', enum: ['opt1', 'opt2'] },
            },
            required: ['count'],
          },
        }}
        onSubmitElicitation={onSubmit}
        locale="en-US"
      />,
    );

    const countInput = screen.getByRole('spinbutton');
    fireEvent.change(countInput, { target: { value: '' } });
    fireEvent.change(countInput, { target: { value: '15' } });

    const boolInput = screen.getByRole('checkbox');
    fireEvent.click(boolInput);

    const selectElem = screen.getByRole('combobox');
    fireEvent.change(selectElem, { target: { value: 'opt1' } });

    const submitBtn = screen.getByTestId('mcp-elicitation-submit-btn');
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByText('Submitted')).toBeDefined();
    });

    const { container } = render(<McpElicitationCard />);
    expect(container.firstChild).toBeNull();
  });

  /* ------------------------------------------------------------------ */
  /* 20. AgentChatPanel quickPromptItems, click while loading, & error   */
  /* ------------------------------------------------------------------ */
  it('covers AgentChatPanel quickPromptItems, loading block, and generic error title', () => {
    const onSend = vi.fn();
    const { rerender } = render(
      <AgentChatPanel
        messages={[]}
        onSend={onSend}
        quickPromptItems={[{ id: 'qp-1', title: '快速总结', prompt: '请总结' }]}
        isLoading={true}
        error={{} as any}
      />,
    );

    const qpBtn = screen.getByText('快速总结');
    fireEvent.click(qpBtn);
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getAllByText('请求发生异常')[0]).toBeDefined();

    rerender(
      <AgentChatPanel
        messages={[]}
        onSend={onSend}
        quickPrompts={undefined}
        isLoading={false}
      />,
    );
  });

  /* ------------------------------------------------------------------ */
  /* 21. AiArtifactsPanel empty list, CSV missing cells, & download en  */
  /* ------------------------------------------------------------------ */
  it('covers AiArtifactsPanel in English mode with CSV preview, view toggle, and download', () => {
    const { rerender } = render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        artifacts={[]}
        locale="en-US"
      />,
    );
    expect(screen.getByText('No artifacts generated in this session yet')).toBeDefined();

    const csvArt = {
      id: 'art-csv',
      title: 'Report.csv',
      kind: 'csv' as const,
      content: 'col1,col2\nval1\nvalA,valB',
      createdAt: '2026-11-20',
    };

    rerender(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        artifacts={[csvArt]}
        activeArtifactId="art-csv"
        locale="en-US"
      />,
    );

    const toggleBtn = screen.getByTestId('artifact-toggle-view-btn');
    fireEvent.click(toggleBtn);
    expect(screen.getByText('Preview')).toBeDefined();

    fireEvent.click(toggleBtn);
    expect(screen.getByText('Source')).toBeDefined();

    const downloadBtn = screen.getByTestId('artifact-download-btn');
    fireEvent.click(downloadBtn);

    const copyBtn = screen.getByTestId('artifact-copy-btn');
    fireEvent.click(copyBtn);
    expect(screen.getByText('Copied')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 22. AiMemoryDrawer English form, category select, cancel, & close  */
  /* ------------------------------------------------------------------ */
  it('covers AiMemoryDrawer in English mode, creation form, category change, edit cancel, and close', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={onClose}
        items={[]}
        loading={true}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Loading memories...')).toBeDefined();

    rerender(
      <AiMemoryDrawer
        open={true}
        onOpenChange={onClose}
        items={[
          {
            id: 'mem-1',
            category: 'profile',
            content: 'User prefers dark mode',
            pinned: false,
            createdAt: '2026-11-20',
          },
        ]}
        loading={false}
        onCreateMemory={vi.fn()}
        onUpdateMemory={vi.fn()}
        locale="en-US"
      />,
    );

    fireEvent.click(screen.getByTestId('memory-drawer-close-btn'));
    expect(onClose).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByTestId('memory-add-toggle-btn'));
    const catSelect = screen.getByTestId('memory-create-category');
    fireEvent.change(catSelect, { target: { value: 'rule' } });
    fireEvent.click(screen.getByText('Cancel'));

    fireEvent.click(screen.getByTestId('memory-edit-btn-mem-1'));
    const editForm = screen.getByTestId('memory-edit-form-mem-1');
    const editCat = editForm.querySelector('select');
    if (editCat) fireEvent.change(editCat, { target: { value: 'preference' } });
    fireEvent.click(screen.getByText('Cancel'));
  });

  /* ------------------------------------------------------------------ */
  /* 23. ToolStateCard copy string args/result, JSON edit, error, reset */
  /* ------------------------------------------------------------------ */
  it('covers ToolStateCard copy string args/result, toggle JSON edit mode, syntax error, and reset args', () => {
    render(
      <ToolStateCard
        toolCallId="tc-edit-1"
        toolName="calculator"
        args="plain-text-arg"
        result="plain-text-result"
        executionMode={ExecutionMode.HITL_CONFIRM}
        state="call"
        defaultExpanded={true}
      />,
    );

    const copyArgsBtn = screen.getByTitle('复制入参');
    fireEvent.click(copyArgsBtn);

    const copyResBtn = screen.getByTitle('复制结果');
    fireEvent.click(copyResBtn);

    render(
      <ToolStateCard
        toolCallId="tc-edit-2"
        toolName="db_update"
        args={{ count: 10, dryRun: false }}
        executionMode={ExecutionMode.HITL_CONFIRM}
        status={TaskStatus.WAITING_APPROVAL}
        defaultExpanded={true}
      />,
    );

    fireEvent.click(screen.getByTestId('hitl-edit-args-btn'));
    fireEvent.click(screen.getByText('JSON 模式'));

    const jsonArea = screen.getByTestId('hitl-edit-args-json');
    fireEvent.change(jsonArea, { target: { value: 'invalid json {' } });

    fireEvent.click(screen.getByText('表单模式'));
    expect(screen.getByText(/JSON 格式不正确|Unexpected/)).toBeDefined();

    fireEvent.click(screen.getByText('重置原参数'));
  });

  /* ------------------------------------------------------------------ */
  /* 24. AiDevToolsDrawer English snapshot copy, unnamed skills, etc.    */
  /* ------------------------------------------------------------------ */
  it('covers AiDevToolsDrawer English snapshot copy, unnamed skills, and untitled citations', async () => {
    render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        probe={{
          taskId: 't-1',
          activatedSkills: [{ id: 'unnamed-skill-1' } as any],
          kbCitations: [{ documentId: 'doc-without-title', snippet: 'some snippet' } as any],
          usage: { promptTokens: 10, completionTokens: 20 },
        }}
        locale="en-US"
      />,
    );

    expect(screen.getByText('unnamed-skill-1')).toBeDefined();
    expect(screen.getByText('doc-without-title')).toBeDefined();

    const rawTab = screen.getByTestId('devtools-tab-raw');
    fireEvent.click(rawTab);

    const copyBtn = screen.getByTestId('copy-devtools-snapshot-btn');
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(screen.getByText('Copied')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 25. AiSessionSidebar clear search, cancel clear, English delete     */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionSidebar clear search, cancel clear all, English mode delete, and dateless sessions', () => {
    const onClear = vi.fn();
    const onDelete = vi.fn();
    render(
      <AiSessionSidebar
        sessions={[
          { id: 's-no-date', title: 'Dateless Session' } as any,
          { id: 's-to-del', title: 'Session To Delete', createdAt: '2026-11-20' } as any,
        ]}
        currentSessionId="s-to-del"
        onSelectSession={vi.fn()}
        onClearSessions={onClear}
        onDeleteSession={onDelete}
        locale="en-US"
      />,
    );

    const searchInput = screen.getByPlaceholderText('Search sessions...');
    fireEvent.change(searchInput, { target: { value: 'dateless' } });
    const clearSearchBtn = screen.getByLabelText('清空搜索');
    fireEvent.click(clearSearchBtn);

    const openClearBtn = screen.getByTestId('open-clear-all-dialog-btn');
    fireEvent.click(openClearBtn);
    expect(screen.getByText('Clear all active sessions?')).toBeDefined();
    fireEvent.click(screen.getByTestId('cancel-clear-all-btn'));

    const targetRow = screen.getByText('Session To Delete').closest('.group') as HTMLElement;
    const menuBtns = Array.from(targetRow.querySelectorAll('[aria-label="会话操作菜单"]'));
    fireEvent.click(menuBtns[0] || screen.getAllByLabelText('会话操作菜单')[1]);
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByText('Delete session?')).toBeDefined();
    fireEvent.click(screen.getByLabelText('确认删除'));
    expect(onDelete).toHaveBeenCalledWith('s-to-del');
  });

  /* ------------------------------------------------------------------ */
  /* 26. AiVoiceController English TTS speaking, paused, rate, and stop  */
  /* ------------------------------------------------------------------ */
  it('covers AiVoiceController in English mode with speaking, paused, rate, and stop buttons', () => {
    (window as any).speechSynthesis = {
      speaking: false,
      paused: false,
      speak: vi.fn(),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      getVoices: vi.fn().mockReturnValue([]),
    };
    (window as any).SpeechSynthesisUtterance = vi.fn();

    render(
      <AiSpeechOutputButton
        locale="en-US"
        text="Hello world speech test"
      />,
    );

    expect(screen.getByTitle('Read aloud')).toBeDefined();
    expect(screen.getByText('Speak')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 27. AiAuditLogViewer export error and retention validation error   */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer export failure and retention validation error', async () => {
    const origFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });

    const http = {
      get: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    const exportBtn = screen.getByRole('button', { name: '导出 CSV' });
    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(screen.getByText(/导出失败/)).toBeDefined();
    });

    const retentionBtn = screen.getByRole('button', { name: '保留策略' });
    fireEvent.click(retentionBtn);

    const retentionInput = screen.getByLabelText(/日志保留天数/);
    fireEvent.change(retentionInput, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存策略' }));
    expect(screen.getByText(/合规底线要求审计保留天数必须为大于等于 7 的整数/)).toBeDefined();

    global.fetch = origFetch;
  });

  /* ------------------------------------------------------------------ */
  /* 28. AiSkillStudio load error, version note, rollback, error toasts */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio load error, version change note, rollback, and action error toasts', async () => {
    const failHttp = {
      get: vi.fn().mockRejectedValue(new Error('Studio load failure')),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={failHttp}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Studio load failure')).toBeDefined();
    });

    const customSkill = {
      recordId: 'rec-1',
      id: 'custom_code_review',
      name: '代码审查专家',
      category: 'engineering',
      description: '自动化审查 PR 代码规范',
      triggerKeywords: ['review', 'code'],
      instructionPrompt: 'Please review code thoroughly',
      requiredTools: ['git_diff'],
      allowedRoleCodes: ['developer'],
      boundKbCategoryIds: [],
      status: 'published' as const,
      versionNumber: 2,
    };
    const successHttp = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/versions')) {
          return Promise.resolve({
            versions: [
              { versionNumber: 1, changeNote: 'Initial release', createdAt: '2026-11-19T00:00:00Z' },
              { versionNumber: 2, changeNote: '', createdAt: '2026-11-20T00:00:00Z' },
            ],
          });
        }
        return Promise.resolve({
          builtinSkills: [],
          customSkills: [customSkill],
          tools: [{ name: 'git_diff', label: 'Git Diff' }],
        });
      }),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/rollback')) {
          return Promise.resolve({ ...customSkill, versionNumber: 3 });
        }
        return Promise.reject(new Error('Action failed'));
      }),
      put: vi.fn().mockRejectedValue(new Error('Update status error')),
      delete: vi.fn().mockRejectedValue(new Error('Delete error')),
      patch: vi.fn().mockRejectedValue(new Error('Update status error')),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={successHttp}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('代码审查专家')).toBeDefined();
    });

    const editBtn = screen.getByRole('button', { name: '编辑' });
    fireEvent.click(editBtn);
    const noteInput = document.getElementById('skill-note');
    if (noteInput) {
      fireEvent.change(noteInput, { target: { value: 'Refactored prompt' } });
    }
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    const toggleBtn = screen.getByRole('button', { name: '停用' });
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(screen.getByText('Update status error')).toBeDefined();
    });

    const deleteBtn = screen.getByLabelText('删除');
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(screen.getByText('Delete error')).toBeDefined();
    });

    const historyBtn = screen.getByRole('button', { name: '版本' });
    fireEvent.click(historyBtn);
    await waitFor(() => {
      expect(screen.getByText('Initial release')).toBeDefined();
    });
    const rollbackBtn = screen.getByRole('button', { name: '回滚到此版本' });
    fireEvent.click(rollbackBtn);
    await waitFor(() => {
      expect(screen.getByText(/已成功回滚至 v1/)).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 29. AiToolMarketplace load error, required config, openChange, err */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace load error, required config, openChange, and action errors', async () => {
    const failHttp = {
      get: vi.fn().mockRejectedValue(new Error('Marketplace load error')),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={failHttp}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Marketplace load error')).toBeDefined();
    });

    const plugin = {
      pluginKey: 'weather_hub',
      name: '天气预报插件',
      description: '查询全球天气',
      category: 'tool',
      installed: true,
      enabled: true,
      configSchema: [
        { key: 'apiKey', label: 'API 密钥', type: 'password', required: true },
      ],
      managedToolNames: ['get_weather'],
    };
    const successHttp = {
      get: vi.fn().mockResolvedValue({ plugins: [plugin] }),
      post: vi.fn().mockRejectedValue(new Error('Toggle failed')),
      put: vi.fn().mockRejectedValue(new Error('Install failed')),
      delete: vi.fn().mockRejectedValue(new Error('Uninstall failed')),
      patch: vi.fn().mockRejectedValue(new Error('Toggle failed')),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={successHttp}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('天气预报插件')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: '配置' }));
    fireEvent.click(screen.getByRole('button', { name: '保存并启用' }));
    expect(screen.getByText('请填写必填配置项「API 密钥」')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    fireEvent.click(screen.getByRole('button', { name: '禁用' }));
    await waitFor(() => {
      expect(screen.getByText('Toggle failed')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: '卸载' }));
    await waitFor(() => {
      expect(screen.getByText('Uninstall failed')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 30. AiInterventionManager dismiss note, error, ticket fallbacks    */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager dismiss empty note, submit error, and ticket detail fallbacks', async () => {
    const ticket = {
      id: 't-fallback',
      sessionTitle: 'Fallback Session',
      stepIndex: 2,
      toolName: 'approval_payment',
      failedToolName: 'approval_payment',
      status: 'PENDING',
      requiresAudit: true,
      createdAt: '2026-11-20T00:00:00Z',
      executionDurationMs: 150,
      args: { invoiceId: 'inv-99' },
      errorCode: 'ERR_INVOICE_EXPIRED',
      handlerMemberId: 'member_456',
      taskRunId: 'tr-fallback',
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/t-fallback')) {
          return Promise.resolve(ticket);
        }
        return Promise.resolve({ items: [ticket], total: 1 });
      }),
      post: vi.fn().mockRejectedValue(new Error('Dismiss submit error')),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiInterventionManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('[ERR_INVOICE_EXPIRED]')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: '忽略' }));

    fireEvent.click(screen.getByRole('button', { name: '确认提交' }));
    expect(screen.getByText('请填写忽略或关闭工单原因')).toBeDefined();

    const noteArea = screen.getByLabelText(/忽略或无需介入原因/);
    fireEvent.change(noteArea, { target: { value: 'Duplicate ticket' } });
    fireEvent.click(screen.getByRole('button', { name: '确认提交' }));
    await waitFor(() => {
      expect(screen.getByText('Dismiss submit error')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 31. AiKnowledgeManager list/upload/delete/search errors, citations */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager list/upload/delete/search errors, empty search, and citations', async () => {
    const failHttp = {
      get: vi.fn().mockRejectedValue(new Error('List documents failed')),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={failHttp}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('List documents failed')).toBeDefined();
    });

    const doc = {
      id: 'doc-cit',
      title: '合规制度手册',
      categoryId: 'compliance',
      fileExt: 'pdf',
      chunkCount: 5,
      updatedAt: '2026-11-20',
      parentChunkCount: 1,
      childChunkCount: 4,
      status: 'indexed',
      createdAt: '2026-11-20',
    };
    const actionHttp = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/categories')) {
          return Promise.resolve({ categories: [{ id: 'compliance', name: '合规' }] });
        }
        return Promise.resolve([doc]);
      }),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/search')) {
          return Promise.reject(new Error('Search failed'));
        }
        return Promise.reject(new Error('Upload failed'));
      }),
      delete: vi.fn().mockRejectedValue(new Error('Delete document failed')),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    cleanup();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={actionHttp}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('合规制度手册')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(screen.getByText('Delete document failed')).toBeDefined();
    });

    const searchInput = screen.getAllByPlaceholderText(/输入问题或精确单据编号/)[0];
    fireEvent.change(searchInput, { target: { value: '报销流程' } });
    fireEvent.click(screen.getByRole('button', { name: '混合检索测试' }));
    await waitFor(() => {
      expect(screen.getByText('Search failed')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 32. AiOpsDashboard load/budget errors, empty budget input, tags     */
  /* ------------------------------------------------------------------ */
  it('covers AiOpsDashboard load/budget errors, empty budget input, and feedback tags', async () => {
    const failHttp = {
      get: vi.fn().mockRejectedValue(new Error('Ops load failure')),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={failHttp}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Ops load failure')).toBeDefined();
    });

    const successHttp = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/feedback')) {
          return Promise.resolve({
            items: [
              {
                id: 'fb-1',
                rating: 'down',
                reasonTags: ['inaccurate', 'slow_response'],
                comment: 'Response was delayed',
                createdAt: '2026-11-20',
              },
            ],
            total: 1,
          });
        }
        return Promise.resolve({
          overview: { totalTokens: 1000, promptTokens: 600, completionTokens: 400, estimatedCostCny: 0.5 },
          budget: { monthlyBudgetCny: 500, usedCny: 120, alertThresholdPercent: 80 },
          items: [],
          models: [],
        });
      }),
      post: vi.fn().mockRejectedValue(new Error('Save budget failed')),
      put: vi.fn().mockRejectedValue(new Error('Save budget failed')),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    cleanup();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={successHttp}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('inaccurate')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: '配置预算熔断' }));
    const budgetInput = document.getElementById('budget-cny') as HTMLInputElement;
    if (budgetInput) fireEvent.change(budgetInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存策略' }));
    await waitFor(() => {
      expect(screen.getByText('Save budget failed')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 33. AiMessageList scrollend, ticket refresh, & download artifact   */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList scrollend event, onRefreshTicket callback, and download artifact click', async () => {
    const onRefreshToolTicket = vi.fn();
    const onApproveTool = vi.fn().mockRejectedValueOnce(new Error('审批票据已失效或被占用'));

    const { container } = render(
      <AiMessageList
        messages={[
          {
            id: 'msg-art',
            role: 'assistant',
            content: 'Here is your report',
            annotations: [
              {
                type: 'artifact',
                payload: {
                  id: 'art-report',
                  fileName: 'Summary.md',
                  kind: 'markdown',
                  content: '# Summary',
                  sizeBytes: 10,
                },
              },
            ],
            toolInvocations: [
              {
                toolCallId: 'tc-refresh',
                toolName: 'approval_exec',
                state: 'call',
                status: TaskStatus.WAITING_APPROVAL,
                executionMode: ExecutionMode.HITL_CONFIRM,
                actionTicket: 'ticket-1',
                args: { note: 'orig note' },
              },
            ],
          },
        ]}
        onApproveTool={onApproveTool}
        onRefreshToolTicket={onRefreshToolTicket}
      />,
    );

    const scrollContainer = container.querySelector('[role="log"]') || container.firstChild;
    if (scrollContainer) {
      fireEvent(scrollContainer, new Event('scrollend'));
    }

    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    const refreshBtn = await screen.findByTestId('hitl-refresh-ticket-btn');
    fireEvent.click(refreshBtn);
    await waitFor(() => {
      expect(onRefreshToolTicket).toHaveBeenCalledWith({
        toolCallId: 'tc-refresh',
        modifiedArgs: { note: 'orig note' },
      });
    });

    const dlBtn = screen.getByTestId('artifact-download-btn-art-report');
    fireEvent.click(dlBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 34. AiPromptInput reasoning outside click & auto prompt text       */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput reasoning outside click and sending attachments without text', () => {
    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb: any) => { cb(0); return 0; };
    const origRemoveItem = window.localStorage.removeItem;
    window.localStorage.removeItem = vi.fn().mockImplementation(() => {
      throw new Error('Storage fail');
    });

    const onSend = vi.fn();
    window.localStorage.setItem(
      'draft-key-test',
      JSON.stringify({
        text: '',
        attachments: [
          { id: 'att-1', name: 'data.csv', kind: 'document', sizeBytes: 100, mimeType: 'text/csv', status: 'ready', estimatedTokens: 50 },
        ],
      }),
    );

    render(
      <div>
        <div data-testid="outside-box">Outside</div>
        <AiPromptInput
          onSend={onSend}
          enableMention={true}
          enableSlash={true}
          draftStorageKey="draft-key-test"
          modelReasoningConfig={{
            models: [{ modelId: 'm1', name: 'DeepSeek R1', provider: 'deepseek', supportsReasoning: true }],
            selectedModelId: 'm1',
            onSelectModel: vi.fn(),
            reasoningEffort: 'medium',
            supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
            onChangeReasoningEffort: vi.fn(),
          }}
        />
      </div>,
    );

    const effortBtn = screen.getByTestId('reasoning-effort-trigger-btn');
    fireEvent.click(effortBtn);
    const popover = screen.getByTestId('reasoning-effort-popover');
    expect(popover.style.bottom).toBe('100%');
    expect(popover.textContent).toContain('中等');
    expect(popover.textContent).toContain('平衡思考深度与速度');
    const resetEffortBtn = screen.getByLabelText(/恢复默认|Reset to default/);
    fireEvent.click(resetEffortBtn);
    fireEvent.mouseDown(screen.getByTestId('outside-box'));

    const textarea = screen.getByRole('textbox');
    const badFile = new File(['binary'], 'virus.exe', { type: 'application/x-msdownload' });
    fireEvent.drop(textarea, { dataTransfer: { files: [badFile] } });
    fireEvent.paste(textarea, { clipboardData: { files: [badFile] } });

    const sendBtn = screen.getByTestId('chat-send-btn');
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledWith(
      expect.stringContaining('请分析我上传的附件（data.csv）'),
      expect.any(Array),
    );

    window.requestAnimationFrame = origRaf;
    window.localStorage.removeItem = origRemoveItem;
    window.localStorage.removeItem('draft-key-test');
  });

  /* ------------------------------------------------------------------ */
  /* 35. AiMarkdownViewer container click outside anchor                */
  /* ------------------------------------------------------------------ */
  it('covers AiMarkdownViewer container click outside anchor', () => {
    const onLinkClick = vi.fn();
    const { container } = render(
      <AiMarkdownViewer
        content="Here is some regular text without any links"
        onLinkClick={onLinkClick}
      />,
    );

    fireEvent.click(container.firstChild as HTMLElement);
    expect(onLinkClick).not.toHaveBeenCalled();
  });

  /* ------------------------------------------------------------------ */
  /* 36. AiSessionShareModal select expiry change and close button      */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionShareModal select expiry change and close button', () => {
    const onClose = vi.fn();
    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={onClose}
        sessionId="s-share-1"
        sessionTitle="Share Session"
        messages={[]}
        onCreateShareLink={vi.fn().mockResolvedValue({ id: 'sh-1', shareUrl: 'http://test/s/1' })}
      />,
    );
    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: '30' } });
    const closeBtn = screen.getByLabelText(/关闭|close/i);
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledWith(false);
  });

  /* ------------------------------------------------------------------ */
  /* 37. AiAttachmentUploader FileReader error & multiple items mapping */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader FileReader error and multiple items mapping', async () => {
    const origFileReader = global.FileReader;
    class MockErrorFileReader {
      onload: any = null;
      onerror: any = null;
      readAsDataURL() {
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
      readAsText() {
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
    }
    (global as any).FileReader = MockErrorFileReader;

    const onChange = vi.fn();
    const onParse = vi.fn().mockRejectedValue(new Error('Parser failure'));
    const { container } = render(
      <AiAttachmentUploader
        attachments={[
          { id: 'att-1', name: 'f1.txt', kind: 'document', status: 'ready', sizeBytes: 10 },
          { id: 'att-2', name: 'f2.txt', kind: 'document', status: 'parsing', sizeBytes: 10 },
        ]}
        onChange={onChange}
        onParseFile={onParse}
      />,
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    if (input) {
      const file = new File(['hello'], 'test.txt', { type: 'text/plain' });
      fireEvent.change(input, { target: { files: [file] } });
    }

    (global as any).FileReader = origFileReader;
  });

  /* ------------------------------------------------------------------ */
  /* 38. AiPromptInput voice recognition callback                       */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput voice recognition callback', async () => {
    let capturedRecognition: any = null;
    class MockSpeechRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: any = null;
      onerror: any = null;
      onend: any = null;
      start() {
        capturedRecognition = this;
      }
      stop() {}
      abort() {}
    }
    (window as any).isSecureContext = true;
    (window as any).webkitSpeechRecognition = MockSpeechRecognition;

    const onSend = vi.fn();
    render(<AiPromptInput onSend={onSend} locale="zh-CN" />);
    const voiceBtn = screen.getByTestId('ai-voice-stt-btn');
    fireEvent.click(voiceBtn);
    expect(capturedRecognition).toBeDefined();

    capturedRecognition.onresult({
      resultIndex: 0,
      results: [[{ transcript: '语音第一句' }]],
    });
    await waitFor(() => {
      expect((screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement).value).toBe('语音第一句');
    });

    capturedRecognition.onresult({
      resultIndex: 0,
      results: [[{ transcript: '第二句' }]],
    });
    await waitFor(() => {
      expect((screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement).value).toBe('语音第一句 第二句');
    });

    delete (window as any).webkitSpeechRecognition;
    delete (window as any).isSecureContext;
  });

  /* ------------------------------------------------------------------ */
  /* 39. processAttachmentFiles parsing success and error branches      */
  /* ------------------------------------------------------------------ */
  it('covers processAttachmentFiles with custom onParseFile success and failure over multiple items', async () => {
    let state: any[] = [
      { id: 'item-existing', name: 'exist.txt', kind: 'document', status: 'ready', sizeBytes: 10 },
    ];
    const onChange = vi.fn((updater) => {
      state = typeof updater === 'function' ? updater(state) : updater;
    });

    const fileSuccess = new File(['content'], 'sample.pdf', { type: 'application/pdf' });
    const onParseFileSuccess = vi.fn().mockResolvedValue({
      extractedText: 'parsed pdf text',
      dataUrl: 'data:application/pdf;base64,123',
      estimatedTokens: 42,
      truncated: false,
      originalTokens: 42,
      warnings: [],
    });

    await processAttachmentFiles({
      files: [fileSuccess],
      attachments: state,
      currentCount: state.length,
      onChange,
      onParseFile: onParseFileSuccess,
    });

    expect(state.length).toBe(2);
    expect(state.some((i) => i.id === 'item-existing')).toBe(true);
    expect(state.some((i) => i.status === 'ready' && i.extractedText === 'parsed pdf text')).toBe(true);

    const fileFail = new File(['content'], 'error.pdf', { type: 'application/pdf' });
    const onParseFileFail = vi.fn().mockRejectedValue(new Error('Parse engine failed'));

    await processAttachmentFiles({
      files: [fileFail],
      attachments: state,
      currentCount: state.length,
      onChange,
      onParseFile: onParseFileFail,
    });

    expect(state.some((i) => i.status === 'error' && i.errorMessage === 'Parse engine failed')).toBe(true);
  });

  /* ------------------------------------------------------------------ */
  /* 40. AiAssistantWorkspace togglePinTool localStorage throw catch     */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace togglePinTool localStorage throw catch', async () => {
    const origSetItem = window.localStorage.setItem;
    window.localStorage.setItem = vi.fn().mockImplementation(() => {
      throw new Error('Quota exceeded');
    });

    render(
      <AiAssistantWorkspace
        open={true}
        sessionId="s-test-ws"
        messages={[]}
        pinnedToolIds={['tool-1']}
        canManageSkills={true}
        onManageExtensions={vi.fn()}
        renderChat={() => <div data-testid="chat-area" />}
      />,
    );

    const extBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(extBtn);

    const pinBtn = screen.getAllByRole('button', { name: /固定|取消固定/i })[0];
    if (pinBtn) {
      fireEvent.click(pinBtn);
    }

    window.localStorage.setItem = origSetItem;
  });

  /* ------------------------------------------------------------------ */
  /* 41. AiToolMarketplace dialog onOpenChange cancel                   */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace dialog onOpenChange cancel', async () => {
    cleanup();
    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/marketplace')) {
          return Promise.resolve({
            plugins: [
              {
                pluginKey: 'web-search',
                name: 'WebSearch Plugin',
                version: '1.0.0',
                enabled: true,
                installed: true,
                configSchema: [
                  { key: 'apiKey', label: 'API Key', type: 'string', required: true },
                ],
              },
            ],
          });
        }
        return Promise.resolve({});
      }),
      post: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider httpClient={http as any} auth={superAdminAuth as any}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('WebSearch Plugin')).toBeDefined();
    });

    const configBtn = screen.getByRole('button', { name: '配置' });
    fireEvent.click(configBtn);

    expect(screen.getByText(/配置插件：WebSearch Plugin/)).toBeDefined();

    const closeBtn = screen.getByLabelText('关闭');
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByText(/配置插件：WebSearch Plugin/)).toBeNull();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 42. AiAssistantWorkspace artifacts extension onClick               */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace artifacts extension onClick', async () => {
    cleanup();
    render(
      <AiAssistantWorkspace
        open={true}
        sessionId="s-test-ws"
        messages={[
          {
            id: 'm-art',
            role: 'assistant',
            content: '```svg\n<svg></svg>\n```',
          } as any,
        ]}
        renderChat={({ inputPlusMenuItems }) => (
          <div>
            <button
              data-testid="chat-plus-artifacts-btn"
              onClick={() => {
                const item = inputPlusMenuItems?.find((i) => i.id === 'artifacts');
                item?.onClick?.();
              }}
            >
              Plus Artifacts
            </button>
          </div>
        )}
      />,
    );

    const plusArtBtn = screen.getByTestId('chat-plus-artifacts-btn');
    fireEvent.click(plusArtBtn);
    expect(screen.getByTestId('ai-artifacts-panel')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 43. AiAttachmentUploader FileReader onerror in dataUrl and text    */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader FileReader onerror in dataUrl and text', async () => {
    const origFileReader = global.FileReader;
    class MockErrorFileReader {
      onload: any = null;
      onerror: any = null;
      readAsDataURL() {
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
      readAsText() {
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
    }
    (global as any).FileReader = MockErrorFileReader;

    let items: any[] = [];
    const onChange = vi.fn((updater) => {
      items = typeof updater === 'function' ? updater(items) : updater;
    });

    const imgFile = new File(['fakeimg'], 'test.png', { type: 'image/png' });
    await processAttachmentFiles({
      files: [imgFile],
      attachments: items,
      currentCount: 0,
      onChange,
    });
    expect(items.some((i) => i.status === 'error')).toBe(true);

    const txtFile = new File(['faketxt'], 'test.txt', { type: 'text/plain' });
    await processAttachmentFiles({
      files: [txtFile],
      attachments: items,
      currentCount: items.length,
      onChange,
    });
    expect(items.some((i) => i.name === 'test.txt' && i.status === 'error')).toBe(true);

    (global as any).FileReader = origFileReader;
  });

  /* ------------------------------------------------------------------ */
  /* 44. AiPromptInput mobile menu backdrop click                       */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput mobile menu backdrop click', async () => {
    const onSend = vi.fn();
    const { container } = render(
      <AiPromptInput
        onSend={onSend}
        enableSlash={true}
        slashCommands={[{ id: 'c1', command: '/help', label: '帮助', insertText: '/help' }]}
      />,
    );

    const textarea = screen.getByTestId('chat-input-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });
    expect(screen.getByTestId('slash-menu')).toBeDefined();

    const backdrop = container.querySelector('.sm\\:hidden.fixed.inset-0');
    expect(backdrop).toBeDefined();
    if (backdrop) {
      fireEvent.click(backdrop);
    }
    await waitFor(() => {
      expect(screen.queryByTestId('slash-menu')).toBeNull();
    });
  });
});
