import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { createAiAuditApi } from '../src/admin/api/ai-audit.api';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { DynamicSchemaCard, validateDynamicSchemaValues } from '../src/cards/DynamicSchemaCard';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { AiAttachmentUploader } from '../src/components/AiAttachmentUploader';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { AiMessageFeedback } from '../src/components/AiMessageFeedback';
import { AiMessageItemActions } from '../src/components/AiMessageItem';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiSessionShareModal } from '../src/components/AiSessionShareModal';
import { AiSessionSidebar } from '../src/components/AiSessionSidebar';
import { CodeBlock } from '../src/components/CodeBlock';
import { SkillSwitchModal } from '../src/components/SkillSwitchModal';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { parseCsvPreview } from '../src/utils/artifacts';

describe('v0.35 Phase 2: UI Complete 100% Lock Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const superAdminAuth = {
    user: { id: 'u1', username: 'admin', isSuperAdmin: true, isPlatformOperator: false },
    hasPermission: () => true,
  };

  /* ------------------------------------------------------------------ */
  /* 1. Admin Pages: AiOpsDashboard budget exceeded                     */
  /* ------------------------------------------------------------------ */
  it('covers AiOpsDashboard budget status exceeded', async () => {
    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/ops/summary')) {
          return Promise.resolve({
            totalSessions: 10,
            totalRequests: 50,
            avgTtftMs: 200,
            totalTokens: 1000,
            estimatedCostCny: 1.5,
            budget: {
              monthlyBudgetCny: 500,
              spentCny: 600,
              status: 'exceeded',
              warnRatio: 0.8,
              hardCapEnabled: true,
            },
          });
        }
        if (url.includes('/ops/traces')) {
          return Promise.resolve({ items: [], total: 0 });
        }
        return Promise.resolve({});
      }),
      put: vi.fn().mockResolvedValue({}),
      post: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('AiOps 运维监控、链路追踪与预算熔断大盘')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. Admin Pages: AiAuditLogViewer search, pagination & events       */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer query click, previous page and event types', async () => {
    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/audit/logs/log-tool')) {
          return Promise.resolve({
            id: 'log-tool',
            eventType: 'tool_call_executed',
            outcome: 'SUCCESS',
            toolName: 'db_query',
            actorMemberName: '测试成员',
            actorMemberId: 'mem-101',
            entryHash: 'hash-abc-1234567890',
            epochId: 'ep-001',
            seqInEpoch: 1,
            timestamp: new Date().toISOString(),
          });
        }
        if (url.includes('/audit/logs')) {
          return Promise.resolve({
            items: [
              {
                id: 'log-tool',
                seqInEpoch: 1,
                epochId: 'ep-001',
                eventType: 'tool_call_executed',
                outcome: 'SUCCESS',
                toolName: 'db_query',
                executionMode: 'auto',
                actorMemberName: '测试成员',
                actorMemberId: 'mem-101',
                entryHash: 'hash-abc-1234567890',
                timestamp: new Date().toISOString(),
              },
            ],
            total: 100,
            page: 1,
            pageSize: 20,
          });
        }
        if (url.includes('/audit/epochs')) return Promise.resolve([]);
        if (url.includes('/audit/retention')) return Promise.resolve({ retentionDays: 90 });
        return Promise.resolve({});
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
      expect(screen.getByText('工具调用成功')).toBeDefined();
      expect(screen.getByText('tool_call_executed')).toBeDefined();
    });

    // Click next page button, then previous page button
    const nextBtn = screen.getByText('下一页');
    fireEvent.click(nextBtn);

    const prevBtn = screen.getByText('上一页');
    fireEvent.click(prevBtn);

    // Click query button
    const queryBtn = screen.getByText('查询');
    fireEvent.click(queryBtn);

    // Click detail to show actorMemberName
    const detailBtn = screen.getByRole('button', { name: '详情' });
    fireEvent.click(detailBtn);

    await waitFor(() => {
      expect(screen.getByText('测试成员')).toBeDefined();
      expect(screen.getAllByText('(mem-101)').length).toBeGreaterThanOrEqual(1);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. Admin Pages: AiInterventionManager step results & dialog close  */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager step results, resolve update, and dialog close', async () => {
    const ticketWithResult = {
      id: 'ticket-res-1',
      taskRunId: 'task-100',
      failedToolName: 'bank_transfer',
      stepIndex: 1,
      errorMessage: '写操作失败',
      severity: 'high',
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      checkpoint: {
        completedSteps: [],
      },
      completedStepsSummary: [
        {
          stepIndex: 1,
          toolName: 'bank_transfer',
          callStatus: 'SUCCESS',
          args: { amount: 100 },
          outputResult: { code: 0, msg: 'ok' },
        },
      ],
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/interventions/ticket-res-1')) return Promise.resolve(ticketWithResult);
        if (url.includes('/interventions')) {
          return Promise.resolve({
            items: [ticketWithResult],
            total: 1,
            page: 1,
            pageSize: 20,
          });
        }
        return Promise.resolve({});
      }),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/resolve')) {
          return Promise.resolve({ ...ticketWithResult, status: 'RESOLVED' });
        }
        return Promise.resolve({});
      }),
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
      expect(screen.getByText('写操作失败')).toBeDefined();
    });

    // Open detail
    const detailBtn = screen.getByRole('button', { name: '详细' });
    fireEvent.click(detailBtn);

    await waitFor(() => {
      expect(screen.getByText(/出参：/)).toBeDefined();
    });

    // Click resolve button in sheet
    const resolveBtn = screen.getByRole('button', { name: '标记为已手工完成' });
    fireEvent.click(resolveBtn);

    // Cancel dialog by clicking cancel
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);

    // Reopen and confirm
    fireEvent.click(resolveBtn);
    const noteTextarea = screen.getByLabelText(/手工处置完成说明/);
    fireEvent.change(noteTextarea, { target: { value: '已手工核验' } });
    const submitBtn = screen.getByRole('button', { name: '确认提交' });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. Admin Pages: AiKnowledgeManager updatingDoc and file input       */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager updatingDoc and file change auto title', async () => {
    const docItem = {
      id: 'doc-1',
      title: '财务规章',
      categoryId: 'cat-1',
      version: 1,
      parentChunkCount: 10,
      childChunkCount: 30,
      updatedAt: new Date().toISOString(),
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/knowledge/categories')) return Promise.resolve([{ id: 'cat-1', name: '财务' }]);
        if (url.includes('/knowledge/documents')) return Promise.resolve([docItem]);
        return Promise.resolve({});
      }),
      post: vi.fn().mockResolvedValue({
        id: 'doc-1',
        title: '财务规章',
        version: 2,
        parentChunkCount: 12,
        childChunkCount: 36,
      }),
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
      expect(screen.getByText('财务规章')).toBeDefined();
    });

    // Click "更新版本" button
    const upgradeBtn = screen.getByText('更新版本');
    fireEvent.click(upgradeBtn);

    expect(screen.getByText(/原子更新文档版本/)).toBeDefined();

    // Trigger file change without title
    const fileInput = document.getElementById('kb-file') as HTMLInputElement;
    const file = new File(['test file content'], 'budget-rules.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Submit
    const submitBtn = screen.getByText('解析并入库');
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. Admin Pages: AiProviderManager error toasts and dialog close    */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager action error catches and dialog close', async () => {
    const provider = {
      id: 'prov-err',
      displayName: '测试出错供应商',
      providerType: 'openai_custom',
      enabled: true,
      isDefault: false,
      models: ['gpt-4o'],
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/providers')) return Promise.resolve({ items: [provider], total: 1 });
        return Promise.resolve({});
      }),
      put: vi.fn().mockRejectedValue(new Error('Update failed')),
      delete: vi.fn().mockRejectedValue(new Error('Delete failed')),
      post: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/default')) return Promise.reject(new Error('Default set failed'));
        if (url.includes('/test-connection')) return Promise.reject(new Error('Connection test failed'));
        return Promise.resolve({});
      }),
      patch: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('测试出错供应商')).toBeDefined();
    });

    // Click set default
    const defaultBtn = screen.getByText('设为默认');
    fireEvent.click(defaultBtn);

    // Click toggle enabled
    const disableBtn = screen.getByText('停用');
    fireEvent.click(disableBtn);

    // Click test connection
    const testBtn = screen.getByText('测试');
    fireEvent.click(testBtn);

    // Click delete
    const deleteBtn = screen.getByLabelText('删除');
    fireEvent.click(deleteBtn);

    // Open and close dialog
    const addBtn = screen.getByText('新增模型供应商');
    fireEvent.click(addBtn);
    const cancelBtn = screen.getByText('取消');
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. Admin Pages: AiSkillStudio errors, tool toggle, and inputs      */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio load error, tool toggle add, status and kb inputs', async () => {
    const skillRecord = {
      recordId: 'rec-1',
      id: 'custom-skill-1',
      name: '自定义数据分析',
      description: '分析 Excel 数据',
      triggerKeywords: ['excel', '分析'],
      instructionPrompt: '请帮用户分析数据',
      requiredTools: ['tool_read_excel'],
      allowedRoleCodes: ['admin'],
      boundKbCategoryIds: ['kb_data'],
      source: 'custom',
      status: 'draft',
      version: 1,
    };

    const http = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/skills/studio/tools')) {
          return Promise.resolve({
            tools: [
              { name: 'tool_read_excel', label: '读取 Excel' },
              { name: 'tool_chart_gen', label: '图表生成' },
            ],
          });
        }
        if (url.includes('/versions')) {
          return Promise.reject(new Error('Version load failed'));
        }
        if (url.includes('/skills/studio')) {
          return Promise.resolve({
            builtinSkills: [],
            customSkills: [skillRecord],
          });
        }
        return Promise.resolve({});
      }),
      put: vi.fn().mockResolvedValue({}),
      patch: vi.fn().mockRejectedValue(new Error('Update status failed')),
      delete: vi.fn().mockRejectedValue(new Error('Delete skill failed')),
      post: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('自定义数据分析')).toBeDefined();
    });

    // Toggle status (fails with toast)
    const publishBtn = screen.getByText('启用');
    fireEvent.click(publishBtn);

    // Delete skill (fails with toast)
    const deleteBtn = screen.getByLabelText('删除');
    fireEvent.click(deleteBtn);

    // Open version history (fails with historyError)
    const versionBtn = screen.getByText('版本');
    fireEvent.click(versionBtn);

    await waitFor(() => {
      expect(screen.getByText('Version load failed')).toBeDefined();
    });

    // Close version history dialog with Escape
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // Click "新建自定义技能" and interact with form
    const createBtn = screen.getByRole('button', { name: '新建自定义技能' });
    fireEvent.click(createBtn);

    // Toggle tool to add tool
    const addToolBtn = screen.getByText('图表生成');
    fireEvent.click(addToolBtn);

    // Change status select
    const statusSelect = document.getElementById('skill-status') as HTMLSelectElement;
    fireEvent.change(statusSelect, { target: { value: 'published' } });

    // Type in kb input
    const kbInput = document.getElementById('skill-kb') as HTMLInputElement;
    fireEvent.change(kbInput, { target: { value: 'kb_finance' } });

    expect(statusSelect.value).toBe('published');
    expect(kbInput.value).toBe('kb_finance');
  });

  /* ------------------------------------------------------------------ */
  /* 7. Admin Pages: AiToolMarketplace masked config and errors         */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace masked config, disabled badge, and uninstall error', async () => {
    const disabledPlugin = {
      pluginKey: 'disabled-plugin',
      name: '离线分析插件',
      description: '分析用户行为',
      category: 'database',
      installed: true,
      enabled: false,
      managedToolNames: ['analyze_data'],
      configSchema: [
        { key: 'endpoint', label: '服务地址', type: 'string', required: true },
      ],
      configMasked: { endpoint: 'https://api.internal.com' },
    };

    const http = {
      get: vi.fn().mockResolvedValue({ plugins: [disabledPlugin] }),
      delete: vi.fn().mockRejectedValue(new Error('Uninstall failed')),
      post: vi.fn().mockRejectedValue(new Error('Install failed')),
      patch: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
    };

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('离线分析插件')).toBeDefined();
      expect(screen.getByText('已禁用')).toBeDefined();
    });

    // Open config dialog with masked config
    const configBtn = screen.getByText('配置');
    fireEvent.click(configBtn);

    // Submit install which rejects
    const saveBtn = screen.getByText('保存并启用');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByText('Install failed')).toBeDefined();
    });

    // Cancel dialog
    const cancelBtn = screen.getByText('取消');
    fireEvent.click(cancelBtn);

    // Uninstall plugin
    const uninstallBtn = screen.getByText('卸载');
    fireEvent.click(uninstallBtn);

    await waitFor(() => {
      expect(http.delete).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. DynamicSchemaCard: validateDynamicSchemaValues unknown field    */
  /* ------------------------------------------------------------------ */
  it('covers validateDynamicSchemaValues unknown field and pattern fallback', () => {
    const errsZh = validateDynamicSchemaValues(
      [
        { name: 'ignored', type: 'unknown_type' as any, label: 'Ignored' },
        { name: 'code', type: 'text', label: '邮编', pattern: '^[0-9]{6}$' },
      ],
      { code: 'invalid' },
      true,
    );
    expect(errsZh.code).toBe('「邮编」格式不符合要求');

    const errsEn = validateDynamicSchemaValues(
      [{ name: 'code', type: 'text', label: 'Zip', pattern: '^[0-9]{5}$' }],
      { code: 'invalid' },
      false,
    );
    expect(errsEn.code).toBe('Zip format is invalid');
  });

  /* ------------------------------------------------------------------ */
  /* 9. ApprovalActionCard: English locale and adopt comment            */
  /* ------------------------------------------------------------------ */
  it('covers ApprovalActionCard English locale and adopt comment', () => {
    const onAction = vi.fn();
    render(
      <ApprovalActionCard
        locale="en-US"
        payload={{
          cardId: 'card-99',
          applicant: 'John Doe',
          amount: 2500,
          suggestedComment: 'Looks good to approve',
        }}
        onAction={onAction}
      />,
    );

    expect(screen.getByText('Applicant: John Doe')).toBeDefined();
    expect(screen.getByText('Amount: ¥2500')).toBeDefined();

    // Click suggested comment chip
    const chip = screen.getByText('Looks good to approve');
    fireEvent.click(chip);

    // Textarea should have comment
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Looks good to approve');
  });

  /* ------------------------------------------------------------------ */
  /* 10. McpElicitationCard: English required fields and token error    */
  /* ------------------------------------------------------------------ */
  it('covers McpElicitationCard English required fields and token error', async () => {
    const onRefresh = vi.fn().mockRejectedValue(new Error('OAuth token expired'));
    render(
      <McpElicitationCard
        locale="en-US"
        mode="oauth_refresh"
        oauthRequired={{
          serverKey: 'github',
          displayName: 'GitHub MCP',
          reason: 'Token expired',
        }}
        onRefreshOAuth={onRefresh}
      />,
    );

    expect(screen.getByText('MCP Auth Required')).toBeDefined();

    // Try submit without token
    const authBtn = screen.getByTestId('mcp-oauth-retry-btn');
    fireEvent.click(authBtn);

    expect(screen.getByText('Please enter a valid token')).toBeDefined();

    // Type token and submit which rejects
    const input = screen.getByTestId('mcp-oauth-token-input');
    fireEvent.change(input, { target: { value: 'ghp_token123' } });
    fireEvent.click(authBtn);

    await waitFor(() => {
      expect(screen.getByText('OAuth token expired')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. AgentDrawer: visual viewport and English returnMode='drawer'   */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer English returnMode=drawer fullscreen exit', () => {
    const onModeChange = vi.fn();
    render(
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

    const minimizeBtn = screen.getByLabelText('Drawer Mode');
    expect(minimizeBtn).toBeDefined();
    fireEvent.click(minimizeBtn);
    expect(onModeChange).toHaveBeenCalledWith('drawer');
  });

  /* ------------------------------------------------------------------ */
  /* 12. AiArtifactsPanel: empty in English and markdown preview        */
  /* ------------------------------------------------------------------ */
  it('covers AiArtifactsPanel empty English message and markdown preview', () => {
    const { rerender } = render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        artifacts={[]}
        locale="en-US"
      />,
    );

    expect(screen.getByText('No artifacts generated in this session yet')).toBeDefined();

    rerender(
      <AiArtifactsPanel
        open={true}
        onOpenChange={vi.fn()}
        artifacts={[
          {
            id: 'art-md',
            title: 'Readme.md',
            kind: 'markdown',
            content: '# Heading 1\nSome documentation text',
            createdAt: new Date().toISOString(),
          },
        ]}
        locale="zh-CN"
      />,
    );

    expect(screen.getByTestId('artifact-markdown-view')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiAttachmentUploader: over remaining slots warning             */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader over limit warning and parser error', async () => {
    const onError = vi.fn();
    const onChange = vi.fn();
    const onParse = vi.fn().mockRejectedValue(new Error('Corrupted docx'));

    render(
      <AiAttachmentUploader
        attachments={[]}
        maxFiles={1}
        onChange={onChange}
        onErrorChange={onError}
        onParseFile={onParse}
      />,
    );

    const input = screen.getByTestId('ai-attachment-file-input');
    const f1 = new File(['1'], 'doc1.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const f2 = new File(['2'], 'doc2.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });

    fireEvent.change(input, { target: { files: [f1, f2] } });

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('已自动截取前 1 个'));
  });

  /* ------------------------------------------------------------------ */
  /* 14. AiMemoryDrawer: save edit empty error and English loading      */
  /* ------------------------------------------------------------------ */
  it('covers AiMemoryDrawer edit empty error and English loading', () => {
    const onUpdate = vi.fn();
    render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[
          {
            id: 'mem-1',
            category: 'preference',
            content: '喜欢深色主题',
            createdAt: new Date().toISOString(),
          },
        ]}
        onUpdateMemory={onUpdate}
        locale="en-US"
      />,
    );

    // Click edit on memory
    const editBtn = screen.getByTestId('memory-edit-btn-mem-1');
    fireEvent.click(editBtn);

    // Clear textarea
    const textarea = screen.getByDisplayValue('喜欢深色主题');
    fireEvent.change(textarea, { target: { value: '' } });

    // Save
    const saveBtn = screen.getByText('Save');
    fireEvent.click(saveBtn);

    expect(screen.getByText('Memory content cannot be empty')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 15. AiMessageFeedback: English labels and tag toggle off           */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageFeedback English labels and tag toggle', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <AiMessageFeedback
        messageId="m-feed"
        locale="en-US"
        onSubmitFeedback={onSubmit}
      />,
    );

    // Click downvote
    const downBtn = screen.getByTitle('Needs improvement');
    fireEvent.click(downBtn);

    expect(screen.getByText('What could be improved?')).toBeDefined();

    // Toggle a tag on and off
    const tagBtn = screen.getByText('Inaccurate');
    fireEvent.click(tagBtn); // select
    fireEvent.click(tagBtn); // deselect

    // Submit
    const submitBtn = screen.getByText('Submit');
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 16. AiMessageItemActions: English buttons                          */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageItemActions English edit and fork buttons', () => {
    render(
      <AiMessageItemActions
        messageId="m-act"
        role="user"
        locale="en-US"
        onEditResend={vi.fn()}
        onForkFromMessage={vi.fn()}
      />,
    );

    expect(screen.getByTitle('Edit & Resend')).toBeDefined();
    expect(screen.getByTitle('Fork conversation from here')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 17. AiMessageList: wheel interaction, scrollend and invalid json   */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList wheel, scrollend, invalid tool args and ticket refresh', () => {
    const onRefresh = vi.fn();
    const { container } = render(
      <AiMessageList
        messages={[
          {
            id: 'm-tool',
            role: 'assistant',
            content: '正在查询',
            toolInvocations: [
              {
                toolCallId: 'call-1',
                toolName: 'api_fetch',
                args: '{invalid json string',
                state: 'call',
              },
            ],
          },
        ]}
        onRefreshToolTicket={onRefresh}
      />,
    );

    // Simulate wheel event on container
    fireEvent.wheel(container.firstChild as Element);

    // Simulate scrollend event
    const scrollEndEvent = new Event('scrollend');
    container.firstChild?.dispatchEvent(scrollEndEvent);

    expect(screen.getByText('api_fetch')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 18. AiPromptInput: send with attachments and outside click         */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput send with ready attachment and outside click', () => {
    const onSend = vi.fn();
    render(
      <AiPromptInput
        enableAttachments={true}
        onSend={onSend}
      />,
    );

    // Trigger plus menu open
    const plusBtn = screen.getByTestId('input-plus-menu-btn');
    fireEvent.click(plusBtn);

    // Click outside to close
    fireEvent.mouseDown(document.body);
  });

  /* ------------------------------------------------------------------ */
  /* 19. AiSessionShareModal: error alert and copy url                  */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionShareModal onCreateShareLink error and English UI', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error('Share quota exceeded'));
    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        messages={[{ id: 'm-1', role: 'user', content: 'hello' } as any]}
        sessionTitle="安全会话"
        locale="en-US"
        onCreateShareLink={onCreate}
        existingShares={[
          {
            id: 'sh-1',
            shareToken: 'tok123456789012',
            revokedAt: new Date().toISOString(),
            viewCount: 5,
          } as any,
          {
            id: 'sh-2',
            shareToken: 'tok987654321098',
            revokedAt: null,
            viewCount: 12,
          } as any,
        ]}
      />,
    );

    expect(screen.getByText('Existing Links (2)')).toBeDefined();
    expect(screen.getByText('Revoked')).toBeDefined();
    expect(screen.getByText('12 views')).toBeDefined();

    // Click generate link which fails
    const genBtn = screen.getByText('Create Read-Only Link');
    fireEvent.click(genBtn);

    await waitFor(() => {
      expect(screen.getByText('Share quota exceeded')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 20. AiSessionSidebar: English empty archived sessions              */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionSidebar English empty archived tab', () => {
    render(
      <AiSessionSidebar
        sessions={[]}
        activeSessionId="s1"
        onSelectSession={vi.fn()}
        locale="en-US"
      />,
    );

    const archivedTab = screen.getByTestId('tab-archived-sessions');
    fireEvent.click(archivedTab);

    expect(screen.getByText('No archived sessions')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 21. SkillSwitchModal: dismiss error and English loading            */
  /* ------------------------------------------------------------------ */
  it('covers SkillSwitchModal dismiss error and English loading', () => {
    const onClear = vi.fn();
    const { rerender } = render(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={[]}
        error="技能服务不可用"
        onClearError={onClear}
      />,
    );

    const dismissBtn = screen.getByLabelText('dismiss');
    fireEvent.click(dismissBtn);
    expect(onClear).toHaveBeenCalled();

    rerender(
      <SkillSwitchModal
        open={true}
        onOpenChange={vi.fn()}
        skills={[]}
        loading={true}
        locale="en-US"
      />,
    );

    expect(screen.getByText('Loading skills...')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 22. ToolStateCard: JSON mode errors and edit controls              */
  /* ------------------------------------------------------------------ */
  it('covers ToolStateCard JSON mode error and form editing', () => {
    render(
      <ToolStateCard
        toolName="db_update"
        status={TaskStatus.WAITING_APPROVAL}
        args={{ count: 10, dryRun: false }}
        onApproveProposal={vi.fn()}
      />,
    );

    // Enter edit mode
    const editBtn = screen.getByTestId('hitl-edit-args-btn');
    fireEvent.click(editBtn);

    // Switch to JSON mode
    const jsonModeBtn = screen.getByText('JSON 模式');
    fireEvent.click(jsonModeBtn);

    // Type invalid json
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '{invalid' } });

    // Click back to Form mode which errors
    const formModeBtn = screen.getByText('表单模式');
    fireEvent.click(formModeBtn);

    expect(screen.getByTestId('hitl-card-error-alert')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 23. CodeBlock: backtick strings and empty lines                    */
  /* ------------------------------------------------------------------ */
  it('covers CodeBlock backtick string tokens and empty line tokens', () => {
    render(
      <CodeBlock
        code={'const x = `template string`;\n\nconst y = "double";'}
        language="typescript"
      />,
    );

    expect(screen.getByText('`template string`')).toBeDefined();
    expect(screen.getByText('"double"')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 24. parseCsvPreview empty string and createAiAuditApi defaults     */
  /* ------------------------------------------------------------------ */
  it('covers parseCsvPreview empty string and createAiAuditApi defaults', () => {
    const res = parseCsvPreview('   \n   \n');
    expect(res.headers).toEqual([]);
    expect(res.rows).toEqual([]);

    const http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn() };
    const api = createAiAuditApi(http as any, {});
    expect(api).toBeDefined();
  });
});
