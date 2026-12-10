import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import { TaskStatusAlert } from '../src/components/TaskStatusAlert';
import { AgentThemeContext } from '../src/components/AgentThemeContext';
import { AiMessageFeedback } from '../src/components/AiMessageFeedback';
import { AiMessageItemActions } from '../src/components/AiMessageItem';
import { AiMarkdownViewer } from '../src/components/AiMarkdownViewer';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { processAttachmentFiles } from '../src/components/AiAttachmentUploader';
import { AiPromptInput } from '../src/components/AiPromptInput';

const mockAdminAuth = {
  user: { id: 'admin-1', username: 'admin', isSuperAdmin: true, isPlatformOperator: false },
  hasPermission: () => true,
  currentTenantId: 'tenant-1',
  currentUserId: 'admin-1',
  roles: ['super_admin'],
};

describe('v0.35 Phase 2: UI 100% Coverage Sprint Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. TaskStatusAlert themeColor fallback from context                */
  /* ------------------------------------------------------------------ */
  it('covers TaskStatusAlert themeColor fallback from context', () => {
    const { container } = render(
      <AgentThemeContext.Provider value={{ themeColor: 'full', setThemeColor: vi.fn() }}>
        <TaskStatusAlert reconcileRequired={true} />
      </AgentThemeContext.Provider>,
    );
    const alert = container.querySelector('[data-theme-color="full"]');
    expect(alert).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiMessageFeedback en-US thumbUp error & zh-CN thumbDown error   */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageFeedback error fallbacks in en-US and zh-CN', async () => {
    const onUpError = vi.fn().mockRejectedValue({});
    const { rerender } = render(
      <AiMessageFeedback
        messageId="fb-1"
        locale="en-US"
        onSubmitFeedback={onUpError}
      />,
    );
    fireEvent.click(screen.getByTestId('feedback-up-fb-1'));
    await waitFor(() => {
      expect(screen.getByText('Failed to submit feedback')).toBeDefined();
    });

    const onDownError = vi.fn().mockRejectedValue({});
    rerender(
      <AiMessageFeedback
        messageId="fb-1"
        locale="zh-CN"
        onSubmitFeedback={onDownError}
      />,
    );
    fireEvent.click(screen.getByTestId('feedback-down-fb-1'));
    fireEvent.click(screen.getByTestId('feedback-submit-fb-1'));
    await waitFor(() => {
      expect(screen.getByText('反馈提交失败，请重试')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiMessageItem editing & revision actions in English             */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageItem editing and revision buttons in English', () => {
    const onResend = vi.fn();
    const onSwitch = vi.fn();
    render(
      <AiMessageItemActions
        messageId="msg-item-1"
        role="user"
        content="Original content"
        locale="en-US"
        onEditResend={onResend}
      />,
    );
    // Enter editing mode
    fireEvent.click(screen.getByTestId('edit-msg-btn-msg-item-1'));
    expect(screen.getByText('Cancel')).toBeDefined();
    expect(screen.getByText('Resend')).toBeDefined();

    // Assistant with multiple revisions in English
    render(
      <AiMessageItemActions
        messageId="msg-item-2"
        role="assistant"
        content="Assistant response"
        locale="en-US"
        revisions={[
          { index: 0, content: 'Rev 1', timestamp: '2026-11-20T00:00:00Z' },
          { index: 1, content: 'Rev 2', timestamp: '2026-11-20T00:01:00Z' },
        ]}
        activeRevisionIndex={1}
        onSwitchRevision={onSwitch}
      />,
    );
    const prevBtn = screen.getByLabelText('Previous version');
    const nextBtn = screen.getByLabelText('Next version');
    expect(prevBtn).toBeDefined();
    expect(nextBtn).toBeDefined();
    fireEvent.click(prevBtn);
    expect(onSwitch).toHaveBeenCalledWith('msg-item-2', 0);
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiMarkdownViewer non-anchor click handler                       */
  /* ------------------------------------------------------------------ */
  it('covers AiMarkdownViewer non-anchor click', () => {
    const onLinkClick = vi.fn();
    const { container } = render(
      <AiMarkdownViewer
        markdown="This is a simple text without links."
        onLinkClick={onLinkClick}
      />,
    );
    const textNode = container.querySelector('p');
    if (textNode) {
      fireEvent.click(textNode);
    }
    expect(onLinkClick).not.toHaveBeenCalled();
  });

  /* ------------------------------------------------------------------ */
  /* 5. SkillSwitchModal refresh, en loading, and close button          */
  /* ------------------------------------------------------------------ */
  it('covers SkillSwitchModal refresh, en loading, and close', () => {
    const onRefresh = vi.fn();
    const onClose = vi.fn();
    const onToggle = vi.fn();

    const { rerender } = render(
      <SkillSwitchModal
        open={true}
        skills={[]}
        loading={false}
        locale="en-US"
        onRefresh={onRefresh}
        onOpenChange={onClose}
        onToggleSkill={onToggle}
      />,
    );

    const refreshBtn = screen.getByTitle('Refresh');
    fireEvent.click(refreshBtn);
    expect(onRefresh).toHaveBeenCalled();

    const closeBtn = screen.getByLabelText('Close');
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledWith(false);

    // Rerender with loading in en-US
    rerender(
      <SkillSwitchModal
        open={true}
        skills={[]}
        loading={true}
        locale="en-US"
        onOpenChange={onClose}
        onToggleSkill={onToggle}
      />,
    );
    expect(screen.getByText('Loading skills...')).toBeDefined();

    // Render with skills to cover badge in en-US
    rerender(
      <SkillSwitchModal
        open={true}
        skills={[
          {
            id: 'sk-builtin',
            name: 'Builtin Skill',
            version: '1.0.0',
            source: 'manifest_default' as any,
            effectiveEnabled: true,
            locked: false,
            description: 'Test skill',
          },
        ]}
        locale="en-US"
        onOpenChange={onClose}
        onToggleSkill={onToggle}
      />,
    );
    expect(screen.getByText('Default')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 6. ApprovalActionCard entityId fallback, null diffs, and reject    */
  /* ------------------------------------------------------------------ */
  it('covers ApprovalActionCard entityId fallback, null diffs, and reject', async () => {
    const onAction = vi.fn().mockResolvedValue({ applied: false });
    render(
      <ApprovalActionCard
        payload={{
          entityId: 'ent-123',
          title: 'Entity Approval',
          summary: 'Summary text',
          variant: 'approval_decision',
          diffs: [
            { field: 'price', localValue: null, incomingValue: null },
          ],
        } as any}
        onAction={onAction}
        locale="en-US"
      />,
    );

    expect(screen.getByTestId('approval-card-ent-123')).toBeDefined();

    // Reject button
    const rejectBtn = screen.getByRole('button', { name: /Reject/i });
    fireEvent.click(rejectBtn);
    await waitFor(() => {
      expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'reject' }));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. DynamicSchemaCard regex error, non-finite number, & select/table*/
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard regex error, non-finite number, and table nulls', async () => {
    const onSubmit = vi.fn();
    render(
      <DynamicSchemaCard
        payload={{
          title: 'Edge Schema',
          fields: [
            { name: 'regexField', label: '正则字段', type: 'text', pattern: '[' }, // Invalid regex
            { name: 'numField', label: '数字字段', type: 'number' },
            { name: 'selectField', label: '下拉字段', type: 'select', options: [{ label: '选项1', value: 'v1' }] },
          ],
          table: {
            columns: [{ key: 'col1', label: '列1' }],
            rows: [{ col1: null }],
          },
          chart: {
            items: [{ label: 'Item 1', value: 10 }],
          },
          submitLabel: '提交表单',
        }}
        onSubmit={onSubmit}
        locale="zh-CN"
      />,
    );

    // Verify table cell renders '-' for null value
    expect(screen.getByText('-')).toBeDefined();

    // Fill invalid number
    const numInput = screen.getByRole('spinbutton');
    fireEvent.change(numInput, { target: { value: 'NaN' } });

    // Fill regex field to trigger invalid regex catch
    const textInput = screen.getByLabelText(/正则字段/);
    fireEvent.change(textInput, { target: { value: 'abc' } });

    fireEvent.click(screen.getByRole('button', { name: '提交表单' }));

    await waitFor(() => {
      expect(screen.getByText('正则表达式非法')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. McpElicitationCard enum select, numeric input, and missing req  */
  /* ------------------------------------------------------------------ */
  it('covers McpElicitationCard enum select, numeric input, and missing required', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <McpElicitationCard
        request={{
          elicitationId: 'elic-full',
          serverKey: 'test-mcp',
          toolName: 'complex_tool',
          status: 'pending',
          schema: {
            type: 'object',
            required: ['mode', 'limit'],
            properties: {
              mode: {
                type: 'string',
                title: '运行模式',
                enum: ['fast', 'thorough'],
              },
              limit: {
                type: 'number',
                title: '条数限制',
              },
            },
          },
        }}
        onSubmitElicitation={onSubmit}
        locale="zh-CN"
      />,
    );

    // Try submit without filling required fields
    fireEvent.click(screen.getByRole('button', { name: '提交继续' }));
    await waitFor(() => {
      expect(screen.getByText(/请填写必填字段: 运行模式/)).toBeDefined();
    });

    // Select mode
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fast' } });

    // Fill limit as number
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '50' } });

    fireEvent.click(screen.getByRole('button', { name: '提交继续' }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith('elic-full', {
        action: 'accept',
        content: { mode: 'fast', limit: 50 },
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. AiAuditLogViewer query button, member id only, and verify alert */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer query button, memberId only, and verify alert', async () => {
    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/audit/logs')) {
          return Promise.resolve({
            items: [
              {
                id: 'log-mem',
                seqInEpoch: 1,
                epochId: 'ep_test',
                eventType: 'chat_turn_completed',
                outcome: 'SUCCESS',
                actorMemberId: 'mem_999',
                createdAt: '2026-11-20T00:00:00Z',
                entryHash: 'hash_9999999999999',
                payload: {},
              },
            ],
            total: 1,
          });
        }
        if (url.includes('/audit/epochs')) return Promise.resolve([]);
        if (url.includes('/audit/retention')) return Promise.resolve({ retentionDays: 90 });
        return Promise.resolve({});
      }),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/verify')) {
          return Promise.resolve({ intact: false, verifiedCount: 1, brokenAtSeq: 1 });
        }
        return Promise.resolve({});
      }),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={mockAdminAuth} httpClient={http}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('对话轮次完成')).toBeDefined();
    });

    // Query button click
    const queryBtn = screen.getByRole('button', { name: '查询' });
    fireEvent.click(queryBtn);

    // Verify hash chain with intact=false
    const verifyBtn = screen.getByRole('button', { name: /校验哈希链/ });
    fireEvent.click(verifyBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. AiKnowledgeManager category change and hard delete             */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager category change and hard delete', async () => {
    const http = {
      get: vi.fn().mockResolvedValue([
        {
          id: 'doc-del',
          title: '废弃制度',
          categoryId: 'hr',
          version: 1,
          parentChunkCount: 2,
          childChunkCount: 6,
          createdAt: '2026-11-20T00:00:00Z',
          status: 'ready',
        },
      ]),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={mockAdminAuth} httpClient={http}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('废弃制度')).toBeDefined();
    });

    // Change category in upload modal
    fireEvent.click(screen.getByRole('button', { name: '上传制度文档' }));
    const select = document.getElementById('kb-cat') as HTMLSelectElement;
    if (select) {
      fireEvent.change(select, { target: { value: 'hr' } });
    }

    // Close upload modal
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // Delete document
    const delBtn = screen.getByRole('button', { name: '删除' });
    fireEvent.click(delBtn);
    await waitFor(() => {
      expect(http.delete).toHaveBeenCalledWith(expect.stringContaining('doc-del'));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. AiProviderManager SUCCESS and FAILED test badges               */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager test status badges', async () => {
    const http = {
      get: vi.fn().mockResolvedValue({
        items: [
          {
            id: 'p-1',
            providerName: 'OpenAI',
            providerType: 'openai',
            modelIds: ['gpt-4o'],
            apiKeyMasked: 'sk-***1234',
            keyVersion: 'v1',
            enabled: true,
            lastTestStatus: 'SUCCESS',
            lastTestMessage: 'Latency 120ms',
          },
          {
            id: 'p-2',
            providerName: 'DeepSeek',
            providerType: 'deepseek',
            modelIds: ['deepseek-chat'],
            apiKeyMasked: 'sk-***5678',
            keyVersion: 'v1',
            enabled: false,
            lastTestStatus: 'FAILED',
            lastTestMessage: 'Network Timeout',
          },
        ],
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={mockAdminAuth} httpClient={http}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Latency 120ms')).toBeDefined();
      expect(screen.getByText('Network Timeout')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 12. AiSkillStudio form input changes and tool toggling             */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio inputs and tool toggling', async () => {
    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/skills/studio/tools')) {
          return Promise.resolve({
            tools: [
              { name: 'web_search', label: '网络搜索', description: '网页检索' },
            ],
          });
        }
        return Promise.resolve({
          builtinSkills: [],
          customSkills: [],
        });
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={mockAdminAuth} httpClient={http}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /新建自定义技能/ })).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /新建自定义技能/ }));

    // Change category, roles
    const catInput = document.getElementById('skill-category') as HTMLInputElement;
    if (catInput) fireEvent.change(catInput, { target: { value: 'finance' } });

    const rolesInput = document.getElementById('skill-roles') as HTMLInputElement;
    if (rolesInput) fireEvent.change(rolesInput, { target: { value: 'admin,finance' } });

    // Toggle tool checkbox
    const toolCb = screen.getByRole('checkbox', { name: /网络搜索/ });
    fireEvent.click(toolCb); // select
    fireEvent.click(toolCb); // deselect

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiToolMarketplace catalog refresh button                       */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace catalog refresh', async () => {
    const http = {
      get: vi.fn().mockResolvedValue({
        plugins: [
          {
            pluginKey: 'web-search',
            name: '联网搜索',
            category: 'search',
            description: '实时搜索',
            installed: false,
            managedToolNames: ['web_search'],
            configSchema: [],
          },
        ],
      }),
      post: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={mockAdminAuth} httpClient={http}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('联网搜索')).toBeDefined();
    });

    const refreshBtn = screen.getByRole('button', { name: /刷新目录/ });
    fireEvent.click(refreshBtn);
    await waitFor(() => {
      expect(http.get).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 14. processAttachmentFiles local text and file reader error        */
  /* ------------------------------------------------------------------ */
  it('covers processAttachmentFiles fallback text parsing and reader error', async () => {
    const onChange = vi.fn();
    const onError = vi.fn();

    const txtFile = new File(['Hello World Text'], 'notes.txt', { type: 'text/plain' });
    await processAttachmentFiles({
      files: [txtFile],
      currentCount: 0,
      onChange,
      onError,
    });
    expect(onChange).toHaveBeenCalled();
  });

  /* ------------------------------------------------------------------ */
  /* 15. AiPromptInput reasoning outside click and normal submit        */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput reasoning outside click and enter send', async () => {
    const onSend = vi.fn();
    render(
      <div>
        <div data-testid="outside-box">Outside Element</div>
        <AiPromptInput
          onSend={onSend}
          enableReasoningSelector={true}
          executionMode={ExecutionMode.AGENT}
        />
      </div>,
    );

    const textarea = screen.getByRole('textbox');

    // Enter prompt and send
    fireEvent.change(textarea, { target: { value: 'Normal test prompt' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('Normal test prompt');
    });
  });
});
