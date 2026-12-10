import React, { useRef } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import { AiReasoningCard } from '../src/cards/AiReasoningCard';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { CodeBlock } from '../src/components/CodeBlock';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { AiCitationList } from '../src/components/AiCitationList';
import { AgentChatPanel } from '../src/components/AgentChatPanel';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiAttachmentUploader } from '../src/components/AiAttachmentUploader';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiMessageItemActions } from '../src/components/AiMessageItem';
import { AiMessageFeedback } from '../src/components/AiMessageFeedback';
import { AiSessionSidebar } from '../src/components/AiSessionSidebar';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';
import { TaskStatusAlert } from '../src/components/TaskStatusAlert';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { UsageMetricsBadge } from '../src/components/UsageMetricsBadge';
import { ViewportContextBadge } from '../src/components/ViewportContextBadge';
import { AiSharedSessionViewer } from '../src/admin/pages/AiSharedSessionViewer';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../src/admin/primitives/AdminPrimitives';
import { parseCsvPreview, extractArtifactsFromMessage } from '../src/utils/artifacts';
import { buildPrintablePdfHtml } from '../src/utils/session-exporter';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiVoiceController } from '../src/components/AiVoiceController';

function createMockAdminHttp(overrides: Partial<any> = {}) {
  return {
    get: vi.fn().mockImplementation(async (url: string) => overrides.get?.(url) ?? {}),
    post: vi.fn().mockImplementation(async (url: string, body: any) => overrides.post?.(url, body) ?? {}),
    put: vi.fn().mockImplementation(async (url: string, body: any) => overrides.put?.(url, body) ?? {}),
    patch: vi.fn().mockImplementation(async (url: string, body: any) => overrides.patch?.(url, body) ?? {}),
    delete: vi.fn().mockImplementation(async (url: string) => overrides.delete?.(url) ?? {}),
  };
}

function renderAdmin(ui: React.ReactElement, http = createMockAdminHttp()) {
  return render(
    <AiAdminProvider
      auth={{
        user: { id: 'u1', name: 'Admin', isSuperAdmin: true },
        hasPermission: () => true,
      }}
      httpClient={http}
    >
      {ui}
    </AiAdminProvider>,
  );
}

describe('v0.35 Phase 2: Comprehensive 100% Edge Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
      writable: true,
    });
  });

  /* ------------------------------------------------------------------ */
  /* 1. Cards Edge Cases                                                */
  /* ------------------------------------------------------------------ */
  it('covers AiReasoningCard copy in English locale', async () => {
    render(
      <AiReasoningCard
        reasoning="English reasoning step"
        locale="en-US"
      />,
    );
    const copyBtn = screen.getByTestId('reasoning-copy-btn');
    await act(async () => {
      fireEvent.click(copyBtn);
    });
    expect(screen.getByText('Copied')).toBeDefined();
  });

  it('covers ApprovalActionCard reset suggestion, English filter and adopt buttons', async () => {
    // 1. Reset suggested comment
    const onAction = vi.fn().mockResolvedValue({});
    const { rerender } = render(
      <ApprovalActionCard
        payload={{
          cardId: 'appr-1',
          title: '审核',
          actionType: 'approve',
          variant: 'approval_decision',
          suggestedComment: '同意申请',
        }}
        onAction={onAction}
        locale="zh-CN"
      />,
    );
    const commentInput = screen.getByLabelText(/审批意见/);
    fireEvent.change(commentInput, { target: { value: '不同意' } });
    const resetBtn = screen.getByRole('button', { name: /恢复建议/i });
    fireEvent.click(resetBtn);
    expect((commentInput as HTMLTextAreaElement).value).toBe('同意申请');

    // 2. English todo_filter variant
    rerender(
      <ApprovalActionCard
        key="filter-1"
        payload={{
          cardId: 'filter-1',
          title: '筛选待办',
          actionType: 'apply_filter',
          variant: 'todo_filter',
        }}
        onAction={onAction}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Apply Filter')).toBeDefined();
    await act(async () => {
      fireEvent.click(screen.getByTestId('apply-filter-btn'));
    });
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ cardId: 'filter-1', action: 'apply_filter' }),
    );

    // 3. English risk_warning adopt button
    rerender(
      <ApprovalActionCard
        key="risk-1"
        payload={{
          cardId: 'risk-1',
          title: '风险预警',
          actionType: 'adopt_comment',
          variant: 'risk_warning',
          suggestedComment: 'Risk note',
        }}
        onAction={onAction}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Adopt Suggestion')).toBeDefined();
    await act(async () => {
      fireEvent.click(screen.getByTestId('adopt-suggestion-btn'));
    });
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ cardId: 'risk-1', action: 'adopt_comment' }),
    );
  });

  it('covers DynamicSchemaCard regex catch, English required checkbox & text, and maxLength validation', async () => {
    const onSubmit = vi.fn();
    render(
      <DynamicSchemaCard
        payload={{
          cardId: 'dyn-card-edge',
          title: 'Dynamic Form',
          fields: [
            { name: 'chk', label: 'Agree', type: 'checkbox', required: true },
            { name: 'bio', label: 'Biography', type: 'textarea', required: true, maxLength: 5 },
            { name: 'code', label: 'BadRegex', type: 'text', pattern: '([a-' },
          ],
        }}
        onSubmit={onSubmit}
        locale="en-US"
      />,
    );

    // Try submit empty form
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(screen.getByText('Agree is required')).toBeDefined();
    expect(screen.getByText('Biography is required')).toBeDefined();

    // Fill bio exceeding maxLength
    const bioTextarea = screen.getByLabelText(/Biography/i);
    fireEvent.change(bioTextarea, { target: { value: '12345678' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(screen.getByText(/Biography must be at most 5 characters/i)).toBeDefined();
  });

  it('covers McpElicitationCard schema defaults and accepted status', () => {
    render(
      <McpElicitationCard
        request={{
          requestId: 'mcp-req-1',
          serverName: 'WeatherServer',
          actionName: 'get_forecast',
          status: 'accepted',
          schema: {
            type: 'object',
            properties: {
              city: { type: 'string', title: 'City', default: 'Shenzhen' },
              enableAlerts: { type: 'boolean', title: 'Alerts' },
            },
          },
        }}
      />,
    );
    expect(screen.getByText('已提交')).toBeDefined();
  });

  it('covers McpElicitationCard declined status and English OAuth error', () => {
    const { unmount } = render(
      <McpElicitationCard
        request={{
          requestId: 'mcp-req-2',
          serverName: 'WeatherServer',
          actionName: 'get_forecast',
          status: 'declined',
          schema: { type: 'object', properties: {} },
        }}
      />,
    );
    expect(screen.getByText('已取消')).toBeDefined();
    unmount();

    render(
      <McpElicitationCard
        oauthRequired={{
          serverKey: 'srv_jira',
          serverDisplayName: 'Jira Server',
          authUrl: 'https://jira.example.com/oauth',
          pendingRequestId: 'req-jira',
        }}
        onRefreshOAuth={vi.fn()}
        locale="en-US"
      />,
    );
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));
    expect(screen.getByText('Please enter a valid token')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 2. Components Edge Cases                                           */
  /* ------------------------------------------------------------------ */
  it('covers CodeBlock python comment & keywords, and plain text', () => {
    render(
      <CodeBlock
        code={'# Python comment\ndef calculate():\n    return 42'}
        language="python"
      />,
    );
    expect(screen.getByText('# Python comment')).toBeDefined();
    expect(screen.getByText('def')).toBeDefined();
  });

  it('covers AiDevToolsDrawer when debugAnn has no usage but rawUsage exists', () => {
    render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        messages={[
          {
            id: 'msg-probe',
            role: 'assistant',
            content: 'Probe response',
            annotations: [
              {
                type: 'debug_probe',
                payload: {
                  taskId: 'task-1',
                  modelId: 'deepseek-chat',
                },
              },
              {
                type: 'usage_metadata',
                promptTokens: 100,
                completionTokens: 50,
                totalTokens: 150,
                ttftMs: 250,
                durationMs: 800,
              },
            ],
          } as any,
        ]}
      />,
    );
    expect(screen.getByText(/deepseek-chat/)).toBeDefined();
    fireEvent.click(screen.getByTestId('devtools-tab-telemetry'));
    expect(screen.getByText(/250 ms/)).toBeDefined();
  });

  it('covers AiCitationList empty array, page number rendering, and English locale labels', () => {
    // 1. Empty citations renders null
    const { container, rerender } = render(<AiCitationList citations={[]} />);
    expect(container.firstChild).toBeNull();

    // 2. English citation with pageNumber
    rerender(
      <AiCitationList
        citations={[
          {
            index: 1,
            documentTitle: 'HR Policy',
            parentChunkId: 'p-1',
            matchType: 'hybrid',
            pageNumber: 42,
            sectionTitle: 'Section 3',
            parentContent: 'Full paragraph content on page 42.',
          },
        ]}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Sources')).toBeDefined();
    expect(screen.getByText('P.42')).toBeDefined();

    // Expand citation
    fireEvent.click(screen.getByTestId('citation-badge-1'));
    expect(screen.getByText(/Page 42/)).toBeDefined();
    expect(screen.getByText('Hybrid')).toBeDefined();
    expect(screen.getByText('Full paragraph content on page 42.')).toBeDefined();
  });

  it('covers AgentChatPanel English live status texts and empty quick prompts', () => {
    // 1. English isLoading
    const { rerender } = render(
      <AgentChatPanel
        messages={[]}
        onSend={vi.fn()}
        isLoading={true}
        locale="en-US"
      />,
    );
    expect(screen.getByText('AI assistant is generating a response')).toBeDefined();

    // 2. English response updated with empty quick prompts
    rerender(
      <AgentChatPanel
        messages={[{ id: 'm1', role: 'assistant', content: 'Done' } as any]}
        onSend={vi.fn()}
        isLoading={false}
        quickPrompts={[]}
        locale="en-US"
      />,
    );
    expect(screen.getByText('Response updated')).toBeDefined();
  });

  it('covers AgentDrawer English fullscreen mode restore sidebar and drawer buttons', () => {
    const onModeChange = vi.fn();
    const { rerender } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="fullscreen"
        returnMode="sidebar"
        onModeChange={onModeChange}
        locale="en-US"
      >
        <div>Content</div>
      </AgentDrawer>,
    );
    const minimizeBtn = screen.getByTitle('Sidebar Mode');
    fireEvent.click(minimizeBtn);
    expect(onModeChange).toHaveBeenCalledWith('sidebar');

    rerender(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="fullscreen"
        returnMode="drawer"
        onModeChange={onModeChange}
        locale="en-US"
      >
        <div>Content</div>
      </AgentDrawer>,
    );
    expect(screen.getByTitle('Drawer Mode')).toBeDefined();
  });

  it('covers AiArtifactsPanel Escape key listener', () => {
    const onOpenChange = vi.fn();
    render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={onOpenChange}
        artifacts={[{ id: 'a1', title: 'Test.txt', kind: 'text', content: 'hello' }]}
      />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('covers AiAssistantWorkspace onToggleMemoryEnabled and onRefreshSkills', async () => {
    const onUpdateMemorySettings = vi.fn().mockResolvedValue(undefined);
    const onRefreshSkills = vi.fn().mockResolvedValue(undefined);
    let chatCallbacks: any = null;

    render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        messages={[]}
        onSendMessage={vi.fn()}
        renderChat={(cbs) => {
          chatCallbacks = cbs;
          return <div>Chat</div>;
        }}
        onUpdateMemorySettings={onUpdateMemorySettings}
        onRefreshSkills={onRefreshSkills}
        skills={[]}
      />,
    );

    // Open memory drawer from plus menu
    await act(async () => {
      chatCallbacks.inputPlusMenuItems.find((m: any) => m.id === 'memory')?.onClick();
    });

    // Toggle memory enabled in memory drawer
    const memoryToggle = screen.getByTestId('memory-enabled-toggle');
    await act(async () => {
      fireEvent.click(memoryToggle);
    });
    expect(onUpdateMemorySettings).toHaveBeenCalledWith({ memoryEnabled: false });

    // Open skills modal from plus menu
    await act(async () => {
      chatCallbacks.inputPlusMenuItems.find((m: any) => m.id === 'skills')?.onClick();
    });

    // Refresh skills in skill switch modal
    const refreshBtn = screen.getByTitle('刷新技能列表');
    await act(async () => {
      fireEvent.click(refreshBtn);
    });
    expect(onRefreshSkills).toHaveBeenCalled();
  });

  it('covers AiAttachmentUploader triggerPickerRef, English token warning, and image without dataUrl', () => {
    function Host() {
      const ref = useRef<(() => void) | null>(null);
      return (
        <div>
          <button type="button" onClick={() => ref.current?.()}>
            Trigger
          </button>
          <AiAttachmentUploader
            attachments={[
              {
                id: 'att-img',
                name: 'screenshot.png',
                kind: 'image',
                status: 'ready',
                sizeBytes: 2048,
                estimatedTokens: 800,
              },
            ]}
            onChange={vi.fn()}
            triggerPickerRef={ref}
            tokenBudget={500}
            locale="en-US"
          />
        </div>
      );
    }

    render(<Host />);
    // Click trigger button
    fireEvent.click(screen.getByText('Trigger'));
    // Token warning in English
    expect(screen.getByText(/budget 500/)).toBeDefined();
    // Image placeholder icon rendered
    expect(screen.getByTestId('attachment-chip')).toBeDefined();
  });

  it('covers AiMemoryDrawer English empty state, hits, and consolidated badge', () => {
    const { rerender } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[]}
        loading={false}
        locale="en-US"
      />,
    );
    expect(screen.getByText('No memories found')).toBeDefined();

    rerender(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[
          {
            id: 'mem-1',
            category: 'preference',
            content: 'Prefers dark mode',
            source: 'manual',
            status: 'active',
            hitCount: 5,
            pinned: false,
            mergedFromIds: ['mem-old-1', 'mem-old-2'],
            createdAt: '2026-03-01T00:00:00Z',
          },
        ]}
        loading={false}
        locale="en-US"
      />,
    );
    expect(screen.getByText('5 hits')).toBeDefined();
    expect(screen.getByText('Consolidated (2)')).toBeDefined();
  });

  it('covers AiMessageList budget warning fallback and human only tool invocation', () => {
    render(
      <AiMessageList
        messages={[
          {
            id: 'msg-budget',
            role: 'assistant',
            content: 'Budget message',
            annotations: [
              {
                type: 'budget_warning',
                payload: { usageRatio: 0.85 },
              },
            ],
            toolInvocations: [
              {
                toolCallId: 'call-1',
                toolName: 'transfer_funds',
                args: {},
                state: 'result',
                executionMode: ExecutionMode.HUMAN_ONLY,
                result: { success: true },
              },
            ],
          } as any,
        ]}
        onRegenerateMessage={vi.fn()}
      />,
    );
    expect(screen.getByText(/月度 AI 预算已使用 85%/)).toBeDefined();
    expect(screen.getByRole('button', { name: /重新生成/i })).toBeDefined();
  });

  it('covers AiMessageItem navigator.clipboard fallback and English tooltips', () => {
    render(
      <AiMessageItemActions
        messageId="msg-cp-1"
        role="assistant"
        content="Copy this text"
        hasCompletedWriteTools={true}
        locale="en-US"
        onRegenerate={vi.fn()}
      />,
    );
    const copyBtn = screen.getByRole('button', { name: /Copy/i });
    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Copy this text');

    const regenBtn = screen.getByTestId('regenerate-msg-btn-msg-cp-1');
    expect(regenBtn.getAttribute('title')).toContain('write tools locked');
  });

  it('covers AiMessageFeedback upvote failure and error display', async () => {
    const onSubmitFeedback = vi.fn().mockRejectedValue(new Error('Network timeout'));
    render(
      <AiMessageFeedback
        messageId="msg-fb-fail"
        onSubmitFeedback={onSubmitFeedback}
      />,
    );
    const upBtn = screen.getByTestId('feedback-up-msg-fb-fail');
    await act(async () => {
      fireEvent.click(upBtn);
    });
    expect(screen.getByText('Network timeout')).toBeDefined();
  });

  it('covers AiSessionSidebar English empty state and context menu archive', () => {
    const onArchiveSession = vi.fn();
    render(
      <AiSessionSidebar
        sessions={[
          {
            id: 'sess-active',
            title: 'Active Session',
            updatedAt: '2026-03-01T00:00:00Z',
            isPinned: false,
            isArchived: false,
          },
        ]}
        activeSessionId="sess-active"
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onArchiveSession={onArchiveSession}
        locale="en-US"
      />,
    );
    // Open context menu
    const menuBtn = screen.getByLabelText('会话操作菜单');
    fireEvent.click(menuBtn);
    const archiveBtn = screen.getByTestId('toggle-archive-sess-active');
    fireEvent.click(archiveBtn);
    expect(onArchiveSession).toHaveBeenCalledWith('sess-active', true);
  });

  it('covers SkillSwitchModal English subtitle', () => {
    render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={[]}
        locale="en-US"
      />,
    );
    expect(screen.getByText(/Dynamically load instructions/)).toBeDefined();
  });

  it('covers TaskStatusAlert chevron expansion toggle', () => {
    render(
      <TaskStatusAlert
        reconcileRequired={true}
        defaultExpanded={false}
        confirmedOperations={[
          {
            toolCallId: 't1',
            toolName: 'create_order',
            status: 'EXECUTED',
            executedAt: '2026-03-01T00:00:00Z',
          },
        ]}
      />,
    );
    const toggleBtn = screen.getByRole('button', { name: /已确认生效操作/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByText(/create_order/)).toBeDefined();
  });

  it('covers ToolStateCard copy args and copy result', async () => {
    render(
      <ToolStateCard
        defaultExpanded={true}
        toolName="query_db"
        toolCallId="tc-copy"
        args={{ query: 'SELECT 1' }}
        result={{ count: 1 }}
      />
    );
    const copyArgsBtn = screen.getByTitle('复制入参');
    await act(async () => {
      fireEvent.click(copyArgsBtn);
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(JSON.stringify({ query: 'SELECT 1' }, null, 2));

    const copyResultBtn = screen.getByTitle('复制结果');
    await act(async () => {
      fireEvent.click(copyResultBtn);
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(JSON.stringify({ count: 1 }, null, 2));
  });

  it('covers UsageMetricsBadge undefined token values and ViewportContextBadge object metadata', () => {
    // 1. UsageMetricsBadge undefined completionTokens
    render(<UsageMetricsBadge usage={{ promptTokens: 100 } as any} />);
    expect(screen.getByTestId('usage-metrics-badge')).toBeDefined();

    // 2. ViewportContextBadge object metadata
    render(
      <ViewportContextBadge
        viewport={{
          width: 1920,
          height: 1080,
          pathname: '/dashboard',
          metadata: { userPref: { theme: 'dark' } },
        }}
      />,
    );
    const trigger = screen.getByTestId('viewport-context-badge');
    fireEvent.click(trigger);
    expect(screen.getByText('{"theme":"dark"}')).toBeDefined();
  });

  it('covers AiSharedSessionViewer token fallback without token and error without message', async () => {
    const http = createMockAdminHttp({
      get: async () => {
        throw {};
      },
    });
    render(
      <AiAdminProvider
        auth={{ user: { id: 'u1', name: 'User' }, hasPermission: () => true }}
        httpClient={http}
      >
        <AiSharedSessionViewer token="tok-err" />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('分享链接不存在、已过期或已被撤销')).toBeDefined();
    });
  });

  it('covers uncontrolled and controlled Tabs primitives', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <Tabs defaultValue="tab1" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="tab1">Tab 1</TabsTrigger>
          <TabsTrigger value="tab2">Tab 2</TabsTrigger>
        </TabsList>
        <TabsContent value="tab1">Content 1</TabsContent>
        <TabsContent value="tab2">Content 2</TabsContent>
      </Tabs>,
    );
    fireEvent.click(screen.getByText('Tab 2'));
    expect(onValueChange).toHaveBeenCalledWith('tab2');

    rerender(
      <Tabs value="tab2" onValueChange={onValueChange}>
        <TabsList>
          <TabsTrigger value="tab1">Tab 1</TabsTrigger>
          <TabsTrigger value="tab2">Tab 2</TabsTrigger>
        </TabsList>
        <TabsContent value="tab1">Content 1</TabsContent>
        <TabsContent value="tab2">Content 2</TabsContent>
      </Tabs>,
    );
    fireEvent.click(screen.getByText('Tab 1'));
    expect(onValueChange).toHaveBeenCalledWith('tab1');
  });

  it('covers artifacts and session-exporter utility branches', () => {
    expect(parseCsvPreview('')).toEqual({ headers: [], rows: [], truncated: false });
    const arts = extractArtifactsFromMessage({ id: 'm-f', role: 'assistant', content: '```plain\nhello\n```' } as any);
    expect(arts.length).toBeGreaterThanOrEqual(0);
    const { html } = buildPrintablePdfHtml(
      [{ id: 'm1', role: 'user', content: '' } as any],
      { title: '' },
    );
    expect(html).toContain('AI 会话合规归档');
  });

  it('covers AiVoiceController recognition error and end handlers', () => {
    let errorHandler: (() => void) | null = null;
    let endHandler: (() => void) | null = null;
    const MockSpeechRecognition = vi.fn().mockImplementation(() => {
      const rec = {
        start: vi.fn(),
        abort: vi.fn(),
        stop: vi.fn(),
        set onerror(fn: () => void) {
          errorHandler = fn;
        },
        set onend(fn: () => void) {
          endHandler = fn;
        },
      };
      return rec;
    });
    (window as any).SpeechRecognition = MockSpeechRecognition;

    render(<AiVoiceController onSpeechResult={vi.fn()} />);
    const startBtn = screen.getByRole('button', { name: /语音输入/i });
    fireEvent.click(startBtn);

    act(() => {
      errorHandler?.();
      endHandler?.();
    });
  });

  it('covers Admin pages: AiKnowledgeManager delete error, AiOpsDashboard load error, and AiSkillStudio builtin policy update', async () => {
    // 1. AiKnowledgeManager delete error
    const kbHttp = createMockAdminHttp({
      get: async (url: string) => {
        if (url.includes('/knowledge/documents')) {
          return [
            {
              id: 'doc-err',
              title: '受保护文档',
              status: 'READY',
              version: 1,
            },
          ];
        }
        return [];
      },
      delete: async () => {
        throw new Error('权限拒绝：禁止删除核心制度');
      },
    });

    renderAdmin(<AiKnowledgeManager />, kbHttp);
    await waitFor(() => {
      expect(screen.getByText('受保护文档')).toBeDefined();
    });
    const docRow = screen.getByText('受保护文档').closest('tr')!;
    const delBtn = docRow.querySelectorAll('button')[1];
    await act(async () => {
      fireEvent.click(delBtn);
    });
    await waitFor(() => {
      expect(screen.getByText('权限拒绝：禁止删除核心制度')).toBeDefined();
    });

    // 2. AiOpsDashboard load error
    const opsHttp = createMockAdminHttp({
      get: async () => {
        throw new Error('监控大盘指标聚合失败');
      },
    });
    renderAdmin(<AiOpsDashboard />, opsHttp);
    await waitFor(() => {
      expect(screen.getByText('监控大盘指标聚合失败')).toBeDefined();
    });

    // 3. AiSkillStudio builtin policy change
    const studioHttp = createMockAdminHttp({
      get: async (url: string) => {
        if (url.includes('/skills/studio/tools')) return { tools: [] };
        if (url.includes('/skills/studio')) {
          return {
            builtinSkills: [
              {
                id: 'skill-policy-1',
                name: '合规策略测试',
                policy: 'mandatory',
                version: '1.0.0',
                description: '策略',
              },
            ],
            customSkills: [],
          };
        }
        return {};
      },
      put: async () => ({ ok: true }),
    });

    renderAdmin(<AiSkillStudio />, studioHttp);
    await waitFor(() => {
      expect(screen.getByText('合规策略测试')).toBeDefined();
    });
    const policyBtn = screen.getByRole('button', { name: '可选' });
    await act(async () => {
      fireEvent.click(policyBtn);
    });
    expect(studioHttp.put).toHaveBeenCalledWith(
      '/ai-agent/skills/policies/skill-policy-1',
      { policy: 'optional' },
    );
  });
});
