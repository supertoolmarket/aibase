import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { createAiAuditApi } from '../src/admin/api/ai-audit.api';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiSharedSessionViewer } from '../src/admin/pages/AiSharedSessionViewer';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiAttachmentUploader } from '../src/components/AiAttachmentUploader';
import { AiMemoryDrawer } from '../src/components/AiMemoryDrawer';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiSessionSidebar } from '../src/components/AiSessionSidebar';
import { AiMessageItemActions } from '../src/components/AiMessageItem';
import { resolveContextualQuickPrompts } from '../src/components/AiQuickPrompts';
import { CodeBlock } from '../src/components/CodeBlock';
import { AiVoiceController } from '../src/components/AiVoiceController';

describe('v0.35 Phase 2: UI Final 100% Lock Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const superAdminAuth = {
    user: { id: 'u1', username: 'admin', isSuperAdmin: true, isPlatformOperator: false },
    hasPermission: () => true,
  };

  const createMockHttp = (overrides?: Record<string, any>) => ({
    get: vi.fn().mockImplementation((url: string) => {
      if (overrides?.[url]) return Promise.resolve(overrides[url]);
      if (url.includes('/audit/logs')) {
        return Promise.resolve({
          items: [
            {
              id: 'log-1',
              seqInEpoch: 1,
              epochId: 'ep-12345678901234',
              eventType: 'custom_event',
              outcome: 'success',
              entryHash: 'hash-12345678901234',
              timestamp: new Date().toISOString(),
            },
          ],
          total: 100,
          page: 1,
          pageSize: 20,
        });
      }
      if (url.includes('/audit/epochs')) return Promise.resolve([]);
      if (url.includes('/audit/retention')) return Promise.resolve({ retentionDays: 90, archiveBeforeDrop: true });
      if (url.includes('/interventions')) {
        return Promise.resolve({
          items: [
            {
              id: 'tk-1',
              taskRunId: 'tr-1',
              failedToolName: 'payment',
              stepIndex: 2,
              completedStepsBefore: [],
              errorMessage: 'payment timeout',
              status: 'PENDING',
              createdAt: '2026-03-01T00:00:00Z',
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        });
      }
      if (url.includes('/knowledge/documents')) {
        return Promise.resolve([
          {
            id: 'doc-1',
            title: '差旅报销制度',
            categoryId: 'cat-1',
            version: 1,
            parentChunkCount: 2,
            childChunkCount: 6,
            updatedAt: '2026-03-01T00:00:00Z',
          },
        ]);
      }
      if (url.includes('/knowledge/categories')) return Promise.resolve([{ id: 'cat-1', name: '行政人事', documentCount: 1 }]);
      if (url.includes('/ops/summary')) {
        return Promise.resolve({
          totalSessions: 10,
          totalRequests: 50,
          avgTtftMs: 200,
          totalTokens: 1000,
          estimatedCostCny: 1.5,
          budget: { monthlyBudgetCny: null, warnRatio: 0.8, hardCapEnabled: true },
        });
      }
      if (url.includes('/ops/traces')) {
        return Promise.resolve({
          items: [
            {
              id: 'tr-1',
              traceId: 'trace-12345678901234',
              modelId: '',
              status: 'error',
              ttftMs: 150,
              totalDurationMs: 800,
              sampledReason: 'sampled',
              spans: [],
            },
          ],
        });
      }
      if (url.includes('/ops/feedback')) return Promise.resolve({ items: [] });
      if (url.includes('/providers/presets')) return Promise.resolve([]);
      if (url.includes('/providers')) {
        return Promise.resolve({
          items: [
            {
              id: 'p-1',
              providerId: 'deepseek',
              displayName: 'DeepSeek',
              vendorPreset: 'deepseek',
              driverType: 'deepseek',
              baseUrl: 'https://api.deepseek.com',
              isDefault: false,
              enabled: true,
              maskedApiKey: 'sk-***',
            },
          ],
        });
      }
      if (url.includes('/skills/studio/tools')) return Promise.resolve({ tools: [{ name: 'check_invoice', label: '发票查验' }] });
      if (url.includes('/skills/studio/custom/cr-1/versions')) {
        return Promise.resolve({
          versions: [
            { versionNumber: 1, name: '核销技能', status: 'published', changeSummary: '初始版', createdAt: '2026-03-01T00:00:00Z' },
          ],
        });
      }
      if (url.includes('/skills/studio')) {
        return Promise.resolve({
          builtinSkills: [],
          customSkills: [
            {
              recordId: 'cr-1',
              id: 'custom-skill-1',
              name: '核销技能',
              category: 'finance',
              description: '核销专用',
              triggerKeywords: ['核销'],
              instructionPrompt: 'prompt',
              requiredTools: ['check_invoice'],
              allowedRoleCodes: ['finance'],
              boundKbCategoryIds: ['cat-1'],
              status: 'published',
              versionNumber: 1,
              updatedAt: '2026-03-01T00:00:00Z',
            },
          ],
        });
      }
      if (url.includes('/marketplace')) {
        return Promise.resolve({
          plugins: [
            {
              pluginKey: 'web-search',
              name: '联网检索',
              description: '网络引擎',
              category: 'network',
              version: '1.0',
              author: 'gocats',
              icon: 'Globe',
              enabled: true,
              installed: true,
              tools: [],
              managedToolNames: ['web_search'],
              configSchema: [{ key: 'apiKey', label: 'API Key', type: 'secret', required: true }],
            },
            {
              pluginKey: 'webhook-caller',
              name: 'Webhook 触发器',
              description: 'Webhook 接入',
              category: 'workflow',
              version: '1.0',
              author: 'gocats',
              icon: 'Webhook',
              enabled: false,
              installed: false,
              tools: [],
              managedToolNames: [],
              configSchema: [],
            },
            {
              pluginKey: 'git-bridge',
              name: 'Git 连接器',
              description: '代码库协同',
              category: 'productivity',
              version: '1.0',
              author: 'gocats',
              icon: 'GitBranch',
              enabled: false,
              installed: false,
              tools: [],
              managedToolNames: [],
              configSchema: [],
            },
            {
              pluginKey: 'mcp-adapter',
              name: 'MCP 连接器',
              description: 'MCP 协议扩展',
              category: 'mcp',
              version: '1.0',
              author: 'gocats',
              icon: 'Plug',
              enabled: false,
              installed: false,
              tools: [],
              managedToolNames: [],
              configSchema: [],
            },
          ],
        });
      }
      if (url.includes('/sessions/shares/session-token-999')) {
        return Promise.resolve({
          shareToken: 'session-token-999',
          title: '已分享对话',
          watermarkText: 'DEMO',
          viewCount: 1,
          signatureHash: 'sig-1234567890',
          sanitizedMessages: [{ id: 'm-1', role: 'user', content: 'hello' }],
        });
      }
      return Promise.resolve({});
    }),
    post: vi.fn().mockImplementation((url: string) => {
      if (url.includes('/providers/p-1/test')) {
        return Promise.resolve({ ok: false, message: '连接超时' });
      }
      if (url.includes('/providers/p-1/default')) return Promise.resolve({});
      return Promise.resolve({});
    }),
    put: vi.fn().mockResolvedValue({}),
    patch: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  });

  /* ------------------------------------------------------------------ */
  /* 1. createAiAuditApi options & AiAuditLogViewer edge branches       */
  /* ------------------------------------------------------------------ */
  it('covers createAiAuditApi options and AiAuditLogViewer exports and pagination', async () => {
    const http = createMockHttp();
    const customAuditApi = createAiAuditApi(http, { apiBaseUrl: 'https://audit.custom.com/v1/' });
    expect(customAuditApi).toBeDefined();

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/共 100 条审计日志/)).toBeDefined();
    });

    // Pagination: click prev and next
    const prevBtn = screen.getByRole('button', { name: '上一页' });
    fireEvent.click(prevBtn);
    const nextBtn = screen.getByRole('button', { name: '下一页' });
    fireEvent.click(nextBtn);

    // Click refresh / query
    const queryBtn = screen.getByRole('button', { name: '查询' });
    fireEvent.click(queryBtn);

    // Click row to open detail modal and close it
    const detailBtn = screen.getByRole('button', { name: '详情' });
    fireEvent.click(detailBtn);
    expect(screen.getByText(/审计日志取证详情/)).toBeDefined();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // Export CSV
    const exportCsvBtn = screen.getByRole('button', { name: '导出 CSV' });
    fireEvent.click(exportCsvBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiSharedSessionViewer window.location token extraction          */
  /* ------------------------------------------------------------------ */
  it('covers AiSharedSessionViewer when token is in window location', async () => {
    const http = createMockHttp();
    const origPath = window.location.pathname;
    window.history.pushState({}, '', '/ai-agent/shared/session-token-999');

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiSharedSessionViewer />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('已分享对话')).toBeDefined();
    });

    window.history.pushState({}, '', origPath);
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiOpsDashboard refresh & hard cap toggle                        */
  /* ------------------------------------------------------------------ */
  it('covers AiOpsDashboard refresh and hard-cap checkbox toggle', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('AiOps 运维监控、链路追踪与预算熔断大盘')).toBeDefined();
    });

    // Refresh
    const refreshBtn = screen.getByRole('button', { name: '刷新' });
    fireEvent.click(refreshBtn);

    // Open budget dialog and toggle hard cap
    const budgetBtn = screen.getByTestId('ops-config-budget-btn');
    fireEvent.click(budgetBtn);
    const hardCapCheckbox = screen.getByRole('checkbox');
    fireEvent.click(hardCapCheckbox);
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiInterventionManager ticket detail sheet & action dialog       */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager detail sheet and action submission', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiInterventionManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('payment timeout')).toBeDefined();
    });

    // Click refresh
    const refreshBtn = screen.getByRole('button', { name: '刷新' });
    fireEvent.click(refreshBtn);

    // Click detail to open Sheet
    const detailBtn = screen.getByRole('button', { name: '详细' });
    fireEvent.click(detailBtn);
    expect(screen.getByText(/人工接管现场快照/)).toBeDefined();

    // Inside sheet, click ignore
    const dismissBtn = screen.getByRole('button', { name: '忽略工单' });
    fireEvent.click(dismissBtn);
    expect(screen.getByText('确认忽略并关闭接管工单')).toBeDefined();

    // Dismiss dialog
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);

    // Click complete in sheet
    const resolveBtn = screen.getByRole('button', { name: '标记为已手工完成' });
    fireEvent.click(resolveBtn);
    const noteInput = screen.getByLabelText(/手工处置完成说明/);
    fireEvent.change(noteInput, { target: { value: '已在后端手工处理完成' } });
    const confirmBtn = screen.getByRole('button', { name: '确认提交' });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiKnowledgeManager document delete & upload dialog              */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager delete doc and upload dialog submission', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('差旅报销制度')).toBeDefined();
    });

    // Refresh
    const refreshBtn = screen.getByRole('button', { name: '刷新' });
    fireEvent.click(refreshBtn);

    // Delete doc
    const deleteBtn = screen.getByRole('button', { name: '删除' });
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(http.delete).toHaveBeenCalled();
    });

    // Upload doc
    const uploadBtn = screen.getByRole('button', { name: '上传制度文档' });
    fireEvent.click(uploadBtn);
    const titleInput = screen.getByLabelText(/文档标题/);
    fireEvent.change(titleInput, { target: { value: '财务合规制度' } });
    const textarea = screen.getByLabelText(/直接粘贴制度文本/);
    fireEvent.change(textarea, { target: { value: '这是制度正文' } });

    const submitBtn = screen.getByRole('button', { name: '解析并入库' });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiProviderManager set default, toggle, and delete               */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager default toggle, status toggle, and delete', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('DeepSeek')).toBeDefined();
    });

    // Set default
    const setDefaultBtn = screen.getByRole('button', { name: '设为默认' });
    fireEvent.click(setDefaultBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });

    // Toggle enabled
    const disableBtn = screen.getByRole('button', { name: '停用' });
    fireEvent.click(disableBtn);
    await waitFor(() => {
      expect(http.put).toHaveBeenCalled();
    });

    // Delete provider
    const deleteBtn = screen.getByRole('button', { name: '删除' });
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(http.delete).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiSkillStudio create skill, version history, and delete         */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio create new skill, version history, and delete', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('核销技能')).toBeDefined();
    });

    // Version history
    const historyBtn = screen.getByRole('button', { name: '版本' });
    fireEvent.click(historyBtn);
    await waitFor(() => {
      expect(screen.getByText(/版本历史：/)).toBeDefined();
    });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // Toggle status
    const disableBtn = screen.getByRole('button', { name: '停用' });
    fireEvent.click(disableBtn);
    await waitFor(() => {
      expect(http.patch).toHaveBeenCalled();
    });

    // Create new skill
    const newBtn = screen.getByRole('button', { name: '新建自定义技能' });
    fireEvent.click(newBtn);
    const idInput = screen.getByLabelText(/技能编码/);
    fireEvent.change(idInput, { target: { value: 'custom-new-skill' } });
    const nameInput = screen.getByLabelText(/技能名称/);
    fireEvent.change(nameInput, { target: { value: '测试新建技能' } });
    const descInput = screen.getByLabelText(/能力描述/);
    fireEvent.change(descInput, { target: { value: '描述信息' } });
    const keywordsInput = screen.getByLabelText(/触发关键词/);
    fireEvent.change(keywordsInput, { target: { value: '测试, 新建' } });
    const promptInput = screen.getByLabelText(/专属系统提示词/);
    fireEvent.change(promptInput, { target: { value: '系统指令' } });

    const submitBtn = screen.getByRole('button', { name: '创建并发布' });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });

    // Delete skill
    const deleteBtn = screen.getByRole('button', { name: '删除' });
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(http.delete).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiToolMarketplace search query filter & configure install       */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace search query filter and configure install', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('联网检索')).toBeDefined();
    });

    // Search query
    const searchInput = screen.getByPlaceholderText(/搜索插件/);
    fireEvent.change(searchInput, { target: { value: 'Webhook' } });
    expect(screen.getByText('Webhook 触发器')).toBeDefined();

    // Reset search before category filtering
    fireEvent.change(searchInput, { target: { value: '' } });

    // Category filter
    const mcpTab = screen.getByRole('button', { name: 'MCP 生态' });
    fireEvent.click(mcpTab);
    expect(screen.getByText('MCP 连接器')).toBeDefined();

    // Configure plugin with input
    const allTab = screen.getByRole('button', { name: '全部插件' });
    fireEvent.click(allTab);
    const configBtn = screen.getAllByRole('button', { name: '配置' })[0];
    fireEvent.click(configBtn);
    const keyInput = screen.getByLabelText(/API Key/);
    fireEvent.change(keyInput, { target: { value: 'sk-test-key-12345' } });
    const saveBtn = screen.getByRole('button', { name: '保存并启用' });
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. DynamicSchemaCard edge cases: invalid number & Chinese length   */
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard invalid number and Chinese max length', () => {
    const onSubmit = vi.fn();
    render(
      <DynamicSchemaCard
        payload={{
          title: '表单校验',
          fields: [
            { name: 'score', label: '分数', type: 'number', defaultValue: 'not-a-number' as any },
            { name: 'bio', label: '简介', type: 'text', maxLength: 5, defaultValue: '超长个人简介文本' },
            { name: 'unknown', label: '未知', type: 'unsupported' as any },
          ],
        }}
        locale="zh-CN"
        onSubmit={onSubmit}
      />,
    );

    const submitBtn = screen.getByRole('button', { name: /确认提交/ });
    fireEvent.click(submitBtn);
    expect(screen.getByText('「分数」必须为有效数字')).toBeDefined();
    expect(screen.getByText('「简介」长度不能超过 5 个字符')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 10. AgentDrawer English mode title & sidebar width constraint      */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer English labels and width constraint', () => {
    const onWidthChange = vi.fn();
    const onModeChange = vi.fn();
    render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="fullscreen"
        returnMode="sidebar"
        onModeChange={onModeChange}
        locale="en-US"
        sidebarWidth={1500}
        onSidebarWidthChange={onWidthChange}
      >
        <div>Content</div>
      </AgentDrawer>,
    );

    const minimizeBtn = screen.getByLabelText(/Sidebar Mode/i);
    expect(minimizeBtn).toBeDefined();
    fireEvent.click(minimizeBtn);
    expect(onModeChange).toHaveBeenCalled();
  });

  /* ------------------------------------------------------------------ */
  /* 11. AiAssistantWorkspace localStorage error on pin & Drawer refresh*/
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace pin tool storage error and onRefresh', async () => {
    const onRefreshMemories = vi.fn().mockResolvedValue(undefined);
    const origSetItem = window.localStorage.setItem;
    window.localStorage.setItem = vi.fn().mockImplementation(() => {
      throw new Error('Storage full');
    });

    render(
      <AiAssistantWorkspace
        open={true}
        enableKnowledgeBase={true}
        onRefreshMemories={onRefreshMemories}
        renderChat={() => <div>Chat</div>}
      />,
    );

    // Open extension menu
    const puzzleBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(puzzleBtn);
    const pinBtn = screen.getAllByLabelText('固定')[0];
    fireEvent.click(pinBtn);

    window.localStorage.setItem = origSetItem;
  });

  /* ------------------------------------------------------------------ */
  /* 12. AiAttachmentUploader slot limits and parse failure             */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader slot overflow and parseDocument error', async () => {
    const onError = vi.fn();
    const onChange = vi.fn();
    const parseDoc = vi.fn().mockRejectedValue(new Error('损坏的 PDF'));

    const { rerender } = render(
      <AiAttachmentUploader
        attachments={[
          { id: '1', name: '1.pdf', size: 100, mimeType: 'application/pdf', kind: 'document', status: 'ready' },
          { id: '2', name: '2.pdf', size: 100, mimeType: 'application/pdf', kind: 'document', status: 'ready' },
          { id: '3', name: '3.pdf', size: 100, mimeType: 'application/pdf', kind: 'document', status: 'ready' },
        ]}
        maxFiles={3}
        onErrorChange={onError}
        onChange={onChange}
      />,
    );

    const file = new File(['test'], 'new.pdf', { type: 'application/pdf' });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    expect(onError).toHaveBeenCalledWith('单条消息最多附加 3 个文件');

    // Parse error
    rerender(
      <AiAttachmentUploader
        attachments={[]}
        maxFiles={5}
        parseDocument={parseDoc}
        onChange={onChange}
      />,
    );
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiMemoryDrawer empty validations & English disabled banner     */
  /* ------------------------------------------------------------------ */
  it('covers AiMemoryDrawer validation and English empty disabled state', () => {
    const { rerender } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[]}
        settings={{ memoryEnabled: false }}
        locale="en-US"
        onCreateMemory={vi.fn()}
      />,
    );

    expect(screen.getByTestId('memory-disabled-banner')).toBeDefined();
    expect(screen.getByText('No memories found')).toBeDefined();

    // Create empty validation
    rerender(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[]}
        settings={{ memoryEnabled: true }}
        locale="zh-CN"
        onCreateMemory={vi.fn()}
      />,
    );

    const addBtn = screen.getByTestId('memory-add-toggle-btn');
    fireEvent.click(addBtn);
    const saveBtn = screen.getByTestId('memory-create-submit');
    fireEvent.click(saveBtn);
    expect(screen.getByText('请输入要记住的偏好事实内容')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 14. AiMessageList tool invocation args & onRefreshToolTicket       */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList string args parsing, error status, and refresh ticket', () => {
    const onRefreshToolTicket = vi.fn();
    render(
      <AiMessageList
        messages={[
          {
            id: 'm-tools',
            role: 'assistant',
            content: '',
            toolInvocations: [
              {
                toolCallId: 'tc-valid',
                toolName: 'query_db',
                state: 'result',
                args: '{"sql":"SELECT 1"}',
                result: { status: 'error', errorMessage: 'Query failed' },
              } as any,
            ],
          },
        ]}
        onRefreshToolTicket={onRefreshToolTicket}
      />,
    );

    expect(screen.getByText('query_db')).toBeDefined();
    expect(screen.getByText('Query failed')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 15. AiPromptInput candidate mousedown, attachment trigger, voice   */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput mention candidate click and voice input append', () => {
    const onSend = vi.fn();
    render(
      <AiPromptInput
        enableAttachments={true}
        onSend={onSend}
      />,
    );

    // Open plus menu and click attachment trigger
    const plusBtn = screen.getByTestId('input-plus-menu-btn');
    fireEvent.click(plusBtn);
    const attachBtn = screen.getByTestId('attachment-trigger-btn');
    fireEvent.click(attachBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 16. AiSessionSidebar unarchive action and search empty message            */
  /* ------------------------------------------------------------------ */
  it('covers AiSessionSidebar unarchive action and search empty message', () => {
    const onArchive = vi.fn();
    const { rerender } = render(
      <AiSessionSidebar
        activeSessionId="s-1"
        sessions={[
          { id: 's-1', title: '归档对话', isArchived: true, updatedAt: new Date().toISOString() },
        ]}
        onSelectSession={vi.fn()}
        onNewSession={vi.fn()}
        onArchiveSession={onArchive}
      />,
    );

    // Switch to archived tab
    const archivedTab = screen.getByTestId('tab-archived-sessions');
    fireEvent.click(archivedTab);

    // Click menu button first to open dropdown
    const menuBtn = screen.getByRole('button', { name: '会话操作菜单' });
    fireEvent.click(menuBtn);

    const toggleArchiveBtn = screen.getByTestId('toggle-archive-s-1');
    expect(screen.getByText('恢复会话')).toBeDefined();
    fireEvent.click(toggleArchiveBtn);
    expect(onArchive).toHaveBeenCalled();

    // Type search keyword
    const searchInput = screen.getByTestId('session-search-input');
    fireEvent.change(searchInput, { target: { value: 'not-exist' } });
    expect(screen.getByText('无匹配的历史对话')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 17. AiMessageItem English regenerate response title                */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageItem English regenerate response title', () => {
    render(
      <AiMessageItemActions
        messageId="m-1"
        role="assistant"
        locale="en-US"
        onRegenerate={vi.fn()}
        hasCompletedWriteTools={false}
      />,
    );

    expect(screen.getByTitle('Regenerate response')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 18. resolveContextualQuickPrompts entityId in English locale       */
  /* ------------------------------------------------------------------ */
  it('covers resolveContextualQuickPrompts entityId in English locale', () => {
    const prompts = resolveContextualQuickPrompts({
      pathname: '/approval',
      locale: 'en-US',
      businessContext: { entityId: 'T-999' },
    });
    expect(prompts[0].prompt).toContain('approval #T-999');
  });

  /* ------------------------------------------------------------------ */
  /* 19. CodeBlock single quotes and empty language                     */
  /* ------------------------------------------------------------------ */
  it('covers CodeBlock single quote tokens and empty language fallback', () => {
    render(<CodeBlock code="const a = 'hello world';" language="" />);
    expect(screen.getByText("'hello world'")).toBeDefined();
    expect(screen.getByText('text')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 20. AiVoiceController start error catch                            */
  /* ------------------------------------------------------------------ */
  it('covers AiVoiceController start error catch', () => {
    const origSpeech = (window as any).SpeechRecognition;
    (window as any).SpeechRecognition = class MockSpeech {
      start() {
        throw new Error('Microphone permission denied');
      }
      abort() {}
      stop() {}
    };

    render(<AiVoiceController locale="zh-CN" onSpeechResult={vi.fn()} />);
    const micBtn = screen.getByRole('button');
    fireEvent.click(micBtn);

    (window as any).SpeechRecognition = origSpeech;
  });
});
