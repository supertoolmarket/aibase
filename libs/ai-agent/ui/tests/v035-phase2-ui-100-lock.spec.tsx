import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAdminConsole } from '../src/admin/AiAdminConsole';
import { AiSharedSessionViewer } from '../src/admin/pages/AiSharedSessionViewer';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { AgentDrawer } from '../src/components/AgentDrawer';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiAttachmentUploader } from '../src/components/AiAttachmentUploader';
import { AiCitationList } from '../src/components/AiCitationList';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { CodeBlock } from '../src/components/CodeBlock';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { extractArtifactsFromMessage, parseCsvPreview } from '../src/utils/artifacts';

describe('v0.35 Phase 2: UI 100% Lock Suite', () => {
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
              eventType: 'user_prompt',
              outcome: 'success',
              entryHash: 'hash-12345678901234',
              timestamp: new Date().toISOString(),
            },
          ],
          total: 1,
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
              errorMessage: 'failed',
              status: 'PENDING',
              createdAt: '2026-03-01T00:00:00Z',
            },
            {
              id: 'tk-2',
              taskRunId: 'tr-2',
              failedToolName: 'transfer',
              stepIndex: 1,
              completedStepsBefore: [],
              errorMessage: 'err',
              status: 'UNKNOWN',
              createdAt: 'invalid-date',
            },
          ],
          total: 2,
          page: 1,
          pageSize: 20,
        });
      }
      if (url.includes('/knowledge/documents')) {
        return Promise.resolve([
          {
            id: 'doc-1',
            title: '制度规范',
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
              modelId: 'deepseek-chat',
              status: 'ok',
              ttftMs: 150,
              totalDurationMs: 800,
              sampledReason: 'sampled',
              spans: [
                { spanId: 'sp-1', name: 'llm_call', startOffsetMs: 10, durationMs: 200, status: 'ok' },
                { spanId: 'sp-2', name: 'tool_call', startOffsetMs: 220, durationMs: 100, status: 'error' },
              ],
            },
          ],
        });
      }
      if (url.includes('/ops/feedback')) {
        return Promise.resolve({
          items: [{ id: 'fb-1', rating: 'up', messageId: 'm-1', reasonTags: ['accurate'], comment: 'good', updatedAt: '2026-03-01T00:00:00Z' }],
        });
      }
      if (url.includes('/providers/presets')) {
        return Promise.resolve([
          {
            providerId: 'deepseek-official',
            displayName: 'DeepSeek 官方',
            vendorPreset: 'deepseek',
            driverType: 'deepseek',
            defaultBaseUrl: 'https://api.deepseek.com',
            defaultModelId: 'deepseek-chat',
          },
        ]);
      }
      if (url.includes('/providers')) {
        return Promise.resolve({
          items: [
            {
              id: 'p-1',
              providerId: 'deepseek',
              displayName: 'DeepSeek Provider',
              vendorPreset: 'deepseek',
              driverType: 'deepseek',
              baseUrl: 'https://api.deepseek.com',
              isDefault: true,
              enabled: true,
              maskedApiKey: 'sk-***',
            },
          ],
        });
      }
      if (url.includes('/skills/studio/tools')) return Promise.resolve({ tools: [{ name: 'query_db', label: 'DB Query' }] });
      if (url.includes('/skills/studio')) {
        return Promise.resolve({
          builtinSkills: [
            { id: 'builtin-1', name: '内置技能', version: '1.0', description: 'desc', policy: 'optional', locked: false, tools: [] },
          ],
          customSkills: [
            {
              recordId: 'cr-1',
              id: 'custom-skill-1',
              name: '核销技能',
              category: '财务',
              description: 'desc',
              triggerKeywords: ['核销'],
              instructionPrompt: 'prompt',
              requiredTools: ['query_db'],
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
              description: 'desc',
              version: '1.0',
              author: 'gocats',
              icon: 'Search',
              enabled: true,
              installed: true,
              tools: [],
              managedToolNames: ['web_search'],
              configSchema: [{ key: 'apiKey', label: 'API Key', type: 'secret', required: true }],
            },
          ],
        });
      }
      return Promise.resolve({});
    }),
    post: vi.fn().mockResolvedValue({}),
    put: vi.fn().mockResolvedValue({}),
    patch: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  });

  /* ------------------------------------------------------------------ */
  /* 1. AiAdminConsole Tabs Render                                      */
  /* ------------------------------------------------------------------ */
  it('renders all 7 tabs in AiAdminConsole', async () => {
    const http = createMockHttp();
    const tabs = ['ops', 'skills', 'marketplace', 'knowledge', 'providers', 'interventions', 'audit'] as const;
    for (const tab of tabs) {
      const { unmount } = render(
        <AiAdminProvider auth={superAdminAuth} httpClient={http}>
          <AiAdminConsole defaultTab={tab} />
        </AiAdminProvider>,
      );
      expect(screen.getByTestId('ai-admin-console')).toBeDefined();
      unmount();
    }
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiAdminContext without httpClient fallback                      */
  /* ------------------------------------------------------------------ */
  it('renders AiAdminProvider without explicit httpClient', () => {
    render(
      <AiAdminProvider auth={superAdminAuth}>
        <div data-testid="test-child">Child</div>
      </AiAdminProvider>,
    );
    expect(screen.getByTestId('test-child')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiSharedSessionViewer token fallback                            */
  /* ------------------------------------------------------------------ */
  it('handles AiSharedSessionViewer when pathname does not match token', async () => {
    window.history.pushState({}, '', '/non-shared-path');
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiSharedSessionViewer />
      </AiAdminProvider>,
    );
    expect(screen.getByText('无效的分享链接令牌')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiAuditLogViewer Edge Branches                                  */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer export, rollover, retention error, and invalid date', async () => {
    const http = createMockHttp();
    http.post.mockRejectedValueOnce(new Error('哈希链校验失败')); // verify
    http.post.mockRejectedValueOnce(new Error('结转失败')); // rollover
    http.put.mockRejectedValueOnce(new Error('保留策略更新失败')); // retention

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiAuditLogViewer />
      </AiAdminProvider>,
    );

    // Wait for table to load
    await waitFor(() => {
      expect(screen.getByText('AI 全链路 SOC2 防篡改审计日志')).toBeDefined();
    });

    // Verify hash chain error
    const verifyBtn = screen.getByRole('button', { name: /校验哈希链/ });
    fireEvent.click(verifyBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });

    // Rollover error
    const rolloverBtn = screen.getByRole('button', { name: /归档结转纪元/ });
    fireEvent.click(rolloverBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });

    // Retention dialog open, invalid input, error, and close
    const configRetentionBtn = screen.getByRole('button', { name: /保留策略/ });
    fireEvent.click(configRetentionBtn);
    expect(screen.getByText('配置 AI 审计合规保留策略')).toBeDefined();

    const daysInput = screen.getByLabelText(/日志保留天数/);
    fireEvent.change(daysInput, { target: { value: '3' } }); // < 7
    const saveRetentionBtn = screen.getByRole('button', { name: '保存策略' });
    fireEvent.click(saveRetentionBtn);
    expect(screen.getByText('合规底线要求审计保留天数必须为大于等于 7 的整数')).toBeDefined();

    // Valid number but API fails
    fireEvent.change(daysInput, { target: { value: '30' } });
    fireEvent.click(saveRetentionBtn);
    await waitFor(() => {
      expect(screen.getByTestId('retention-dialog-error')).toBeDefined();
    });

    // Close retention modal via escape
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiInterventionManager Edge Branches                             */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager status filters, unknown status, navigation sync, and dialog dismiss', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiInterventionManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('AI 多步任务人工接管工单')).toBeDefined();
    });

    // Filter status buttons
    const pendingFilter = screen.getByRole('button', { name: '待接管' });
    fireEvent.click(pendingFilter);
    const resolvedFilter = screen.getByRole('button', { name: '已手工完成' });
    fireEvent.click(resolvedFilter);
    const dismissedFilter = screen.getByRole('button', { name: '已忽略' });
    fireEvent.click(dismissedFilter);
    const allFilter = screen.getByRole('button', { name: '全部' });
    fireEvent.click(allFilter);

    // Popstate and custom navigate event
    window.dispatchEvent(new Event('popstate'));
    window.dispatchEvent(new Event('gocats:navigate'));

    // Open resolve dialog and dismiss
    const resolveBtn = screen.getByRole('button', { name: '解决' });
    fireEvent.click(resolveBtn);
    expect(screen.getByText('确认标记工单为已手工解决')).toBeDefined();
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiKnowledgeManager Updating Doc & Dialog Dismiss                */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager updating document, category filter, and dialog dismiss', async () => {
    const http = createMockHttp();
    http.post.mockResolvedValueOnce({ id: 'doc-1', title: '更新制度', version: 2, parentChunkCount: 3, childChunkCount: 8 });

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiKnowledgeManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('制度规范')).toBeDefined();
    });

    // Category filter select
    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'cat-1' } });

    // Open upload modal
    const uploadBtn = screen.getByRole('button', { name: /上传制度文档/ });
    fireEvent.click(uploadBtn);
    expect(screen.getByText('上传企业制度文档入库')).toBeDefined();

    // Close modal
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiOpsDashboard Waterfall, Feedback Filters & Budget Form Errors */
  /* ------------------------------------------------------------------ */
  it('covers AiOpsDashboard waterfall modal, feedback filters, and budget form validation', async () => {
    const http = createMockHttp();
    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('AiOps 运维监控、链路追踪与预算熔断大盘')).toBeDefined();
    });

    // Open waterfall modal
    const waterfallBtn = screen.getByRole('button', { name: /瀑布流/ });
    fireEvent.click(waterfallBtn);
    expect(screen.getAllByText(/Span 瀑布流/).length).toBeGreaterThan(0);
    // Dismiss waterfall modal
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // Click feedback filters
    const upBtn = screen.getByRole('button', { name: '点赞' });
    fireEvent.click(upBtn);
    const downBtn = screen.getByRole('button', { name: '点踩' });
    fireEvent.click(downBtn);

    // Open budget modal
    const budgetBtn = screen.getByTestId('ops-config-budget-btn');
    fireEvent.click(budgetBtn);
    expect(screen.getByText('配置租户月度 AI 预算与硬熔断')).toBeDefined();

    // Invalid budget < 0
    const budgetInput = screen.getByLabelText(/月度费用上限/);
    fireEvent.change(budgetInput, { target: { value: '-10' } });
    const saveBudgetBtn = screen.getByRole('button', { name: '保存策略' });
    fireEvent.click(saveBudgetBtn);
    expect(screen.getByText('月度预算金额必须为大于 0 的数字（留空表示不限制）')).toBeDefined();

    // Invalid warn ratio > 1
    fireEvent.change(budgetInput, { target: { value: '1000' } });
    const ratioInput = screen.getByLabelText(/软告警阈值比例/);
    fireEvent.change(ratioInput, { target: { value: '2' } });
    fireEvent.click(saveBudgetBtn);
    expect(screen.getByText('软告警阈值比例必须介于 0 和 1 之间（如 0.8）')).toBeDefined();

    // Close budget modal
    const cancelBudgetBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBudgetBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiProviderManager Preset, Test Connection & Error Handling      */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager preset filling, test connection failure, and dialog dismiss', async () => {
    const http = createMockHttp();
    http.post.mockResolvedValueOnce({ ok: false, message: 'API Key 已失效' });

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiProviderManager />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('DeepSeek Provider')).toBeDefined();
    });

    // Test connection failure
    const testConnBtn = screen.getByRole('button', { name: '测试' });
    fireEvent.click(testConnBtn);
    await waitFor(() => {
      expect(http.post).toHaveBeenCalled();
    });

    // Open preset create dialog
    const presetBtn = screen.getByRole('button', { name: '+ DeepSeek Official' });
    fireEvent.click(presetBtn);
    expect(screen.getByText(/新增 AI 模型供应商/)).toBeDefined();

    // Close dialog
    const cancelBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(cancelBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 9. AiSkillStudio Update Skill, Toggle Tool, and Policy Failure     */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio custom skill update, tool uncheck, and policy failure', async () => {
    const http = createMockHttp();
    http.put.mockRejectedValueOnce(new Error('网络超时')); // builtin policy update fails

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('核销技能')).toBeDefined();
    });

    // Builtin policy change failure
    const optionalPolicyBtn = screen.getByRole('button', { name: '可选' });
    fireEvent.click(optionalPolicyBtn);
    await waitFor(() => {
      expect(http.put).toHaveBeenCalled();
    });

    // Edit custom skill
    const editBtn = screen.getByRole('button', { name: '编辑' });
    fireEvent.click(editBtn);
    expect(screen.getByText(/编辑自定义技能/)).toBeDefined();

    // Toggle tool off
    const toolCheckbox = screen.getByRole('checkbox', { name: /query_db/ });
    fireEvent.click(toolCheckbox); // uncheck

    // Submit edit
    const submitBtn = screen.getByRole('button', { name: '保存新版本' });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(http.put).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. AiToolMarketplace Config Validation, Toggle & Uninstall        */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace config validation, toggle, and uninstall', async () => {
    const http = createMockHttp();
    http.patch.mockRejectedValueOnce(new Error('切换状态失败')); // toggle fails

    render(
      <AiAdminProvider auth={superAdminAuth} httpClient={http}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('联网检索')).toBeDefined();
    });

    // Toggle plugin error
    const toggleBtn = screen.getByRole('button', { name: '禁用' });
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(http.patch).toHaveBeenCalled();
    });

    // Configure plugin validation
    const configBtn = screen.getByRole('button', { name: '配置' });
    fireEvent.click(configBtn);
    expect(screen.getByText(/配置插件/)).toBeDefined();

    // Submit empty required key
    const confirmBtn = screen.getByRole('button', { name: '保存并启用' });
    fireEvent.click(confirmBtn);
    expect(screen.getByText('请填写必填配置项「API Key」')).toBeDefined();

    // Uninstall plugin
    const closeBtn = screen.getByRole('button', { name: '取消' });
    fireEvent.click(closeBtn);
    const uninstallBtn = screen.getByRole('button', { name: '卸载' });
    fireEvent.click(uninstallBtn);
    await waitFor(() => {
      expect(http.delete).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. DynamicSchemaCard English Validations                          */
  /* ------------------------------------------------------------------ */
  it('covers DynamicSchemaCard English min/max and regex catch', async () => {
    const onSubmit = vi.fn();
    render(
      <DynamicSchemaCard
        payload={{
          title: 'Expense Form',
          fields: [
            { name: 'amount', label: 'Amount', type: 'number', min: 10, max: 100 },
            { name: 'comment', label: 'Comment', type: 'text', minLength: 5, maxLength: 20, pattern: '(?[' },
          ],
        }}
        locale="en-US"
        onSubmit={onSubmit}
      />,
    );

    // Fill invalid amount and comment
    const amountInput = screen.getByLabelText(/Amount/);
    fireEvent.change(amountInput, { target: { value: '5' } }); // < min
    const commentInput = screen.getByLabelText(/Comment/);
    fireEvent.change(commentInput, { target: { value: 'hi' } }); // < minLength

    const submitBtn = screen.getByRole('button', { name: 'Submit' });
    fireEvent.click(submitBtn);
    expect(screen.getByText('Amount must be >= 10')).toBeDefined();

    // Now test > max and invalid regex catch
    fireEvent.change(amountInput, { target: { value: '200' } }); // > max
    fireEvent.change(commentInput, { target: { value: 'valid length string' } });
    fireEvent.click(submitBtn);
    expect(screen.getByText('Amount must be <= 100')).toBeDefined();
    expect(screen.getByText('Invalid regular expression')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 12. AgentDrawer ResizeObserver and ReturnMode                      */
  /* ------------------------------------------------------------------ */
  it('covers AgentDrawer ResizeObserver when leftNav exists', () => {
    const leftNav = document.createElement('div');
    leftNav.setAttribute('data-sidebar', 'sidebar');
    document.body.appendChild(leftNav);

    const observeMock = vi.fn();
    const disconnectMock = vi.fn();
    (window as any).ResizeObserver = vi.fn(function () {
      return {
        observe: observeMock,
        disconnect: disconnectMock,
      };
    });

    const { unmount } = render(
      <AgentDrawer
        open={true}
        onOpenChange={vi.fn()}
        mode="sidebar"
        onModeChange={vi.fn()}
      >
        <div>Content</div>
      </AgentDrawer>,
    );

    expect(observeMock).toHaveBeenCalled();
    unmount();
    expect(disconnectMock).toHaveBeenCalled();
    document.body.removeChild(leftNav);
    delete (window as any).ResizeObserver;
  });

  /* ------------------------------------------------------------------ */
  /* 13. AiAssistantWorkspace KB Active Badge                           */
  /* ------------------------------------------------------------------ */
  it('covers AiAssistantWorkspace kbActive badge and memory onRefresh', async () => {
    const onRefreshMemories = vi.fn().mockResolvedValue(undefined);
    let workspaceCallbacks: any = null;

    render(
      <AiAssistantWorkspace
        open={true}
        enableKnowledgeBase={true}
        onRefreshMemories={onRefreshMemories}
        renderChat={(cbs) => {
          workspaceCallbacks = cbs;
          return <div>Chat Area</div>;
        }}
      />,
    );

    // Open plus menu and verify kb active badge
    const plusItems = workspaceCallbacks.inputPlusMenuItems;
    const kbItem = plusItems.find((m: any) => m.id === 'kb');
    expect(kbItem).toBeDefined();

    // Click puzzle icon to open workspace extension panel
    const puzzleBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(puzzleBtn);
    expect(screen.getByText('已开启')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 14. AiAttachmentUploader Failure without parseDocument             */
  /* ------------------------------------------------------------------ */
  it('covers AiAttachmentUploader document parse error when parseDocument is omitted', async () => {
    const onChange = vi.fn();
    render(
      <AiAttachmentUploader
        attachments={[]}
        onChange={onChange}
      />,
    );

    const file = new File(['%PDF-1.4 test content'], 'invoice.pdf', { type: 'application/pdf' });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 15. AiMessageList Tool Invocations requiresApproval & Citations    */
  /* ------------------------------------------------------------------ */
  it('covers AiMessageList kb_citations annotation and requiresApproval write tool', () => {
    render(
      <AiMessageList
        messages={[
          {
            id: 'm-cit',
            role: 'assistant',
            content: 'Here is information',
            annotations: [
              {
                type: 'kb_citations',
                citations: [
                  { index: 1, documentTitle: '合规准则', snippet: '规定说明' },
                ],
              },
            ],
            toolInvocations: [
              {
                toolCallId: 'tc-write',
                toolName: 'execute_payout',
                state: 'result',
                args: {},
                requiresApproval: true,
              } as any,
            ],
          },
        ]}
        onRegenerateMessage={vi.fn()}
      />,
    );

    expect(screen.getByText('合规准则')).toBeDefined();
    expect(screen.getByTitle('重新生成阐述（已锁定写操作，不会重复执行）')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 16. AiPromptInput Reasoning Button & Voice Result                  */
  /* ------------------------------------------------------------------ */
  it('covers AiPromptInput reasoning button English label and onSpeechResult callback', () => {
    render(
      <AiPromptInput
        locale="en-US"
        modelReasoningConfig={{
          enabled: true,
          reasoningEffort: 'off',
          supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
          selectedModelId: 'deepseek-chat',
          models: [],
          onEffortChange: vi.fn(),
          onModelChange: vi.fn(),
        }}
        onSend={vi.fn()}
      />,
    );

    expect(screen.getByText('Reasoning · Off')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 17. CodeBlock SQL & JS Comment Parsing                             */
  /* ------------------------------------------------------------------ */
  it('covers CodeBlock single line SQL and JS comments', () => {
    const { rerender } = render(
      <CodeBlock code="-- This is a SQL comment" language="sql" />,
    );
    expect(screen.getByText('-- This is a SQL comment')).toBeDefined();

    rerender(<CodeBlock code="// This is a JS comment" language="javascript" />);
    expect(screen.getByText('// This is a JS comment')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 18. ToolStateCard KeyDown, Reset Draft Args & Invalid JSON Array   */
  /* ------------------------------------------------------------------ */
  it('covers ToolStateCard keyboard toggle, invalid args string, and json array rejection', () => {
    const { rerender } = render(
      <ToolStateCard
        toolName="query_db"
        toolCallId="tc-1"
        args="{ invalid json"
        status="success"
      />,
    );

    // Keydown toggle
    const header = screen.getAllByRole('button')[0];
    fireEvent.keyDown(header, { key: 'Enter' });
    fireEvent.keyDown(header, { key: ' ' });

    // Render with editable args and switch to json mode
    rerender(
      <ToolStateCard
        toolName="execute_sql"
        toolCallId="tc-edit"
        args={{ sql: 'SELECT 1' }}
        status={TaskStatus.WAITING_APPROVAL}
        isApprovalRequired={true}
        onApprove={vi.fn()}
      />,
    );

    // In WAITING_APPROVAL status, it auto-expands; find edit args button
    const editBtn = screen.getByTestId('hitl-edit-args-btn');
    fireEvent.click(editBtn);

    // Reset draft args
    const resetBtn = screen.getByRole('button', { name: '重置原参数' });
    fireEvent.click(resetBtn);

    // JSON array error
    const jsonTab = screen.getByRole('button', { name: 'JSON 模式' });
    fireEvent.click(jsonTab);
    const textarea = screen.getByTestId('hitl-edit-args-json');
    fireEvent.change(textarea, { target: { value: '[1, 2, 3]' } });

    const approveBtn = screen.getByTestId('hitl-approve-btn');
    fireEvent.click(approveBtn);
    expect(screen.getByText('参数 JSON 必须为键值对对象')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 19. AiDevToolsDrawer English Labels                                */
  /* ------------------------------------------------------------------ */
  it('covers AiDevToolsDrawer English labels and empty tools', () => {
    render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={vi.fn()}
        locale="en-US"
        messages={[
          {
            id: 'm-dev',
            role: 'assistant',
            content: 'Hello',
            annotations: [
              {
                type: 'debug_probe',
                payload: {
                  taskId: 't-1',
                  modelId: 'deepseek-chat',
                  activatedSkills: [{ id: 'sk-1', name: 'Compliance' }],
                  kbCitations: [{ documentId: 'doc-1', title: 'HR Guide', snippet: 'Rule text' }],
                  usage: { estimatedCostCny: 0.05 },
                },
              },
            ],
          },
        ]}
      />,
    );

    // Telemetry tab
    const telemTab = screen.getByTestId('devtools-tab-telemetry');
    fireEvent.click(telemTab);
    expect(screen.getByText('Estimated Net Cost')).toBeDefined();

    // Tools tab empty
    const toolsTab = screen.getByTestId('devtools-tab-tools');
    fireEvent.click(toolsTab);
    expect(screen.getByText('No tool invocations in current session')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 20. Artifacts Utils Edge Cases                                     */
  /* ------------------------------------------------------------------ */
  it('covers artifacts.ts edge cases: non-string content, empty csv, codefence without lang', () => {
    // Non-string content in annotation
    const items = extractArtifactsFromMessage({
      id: 'm-art',
      role: 'assistant',
      content: '``` title="notes.txt"\nsome notes\n```',
      annotations: [
        {
          type: 'artifact',
          payload: {
            fileName: 'data.json',
            content: null as any,
          },
        },
      ],
    });
    expect(items.length).toBe(2);

    // Empty CSV parse
    const csvResult = parseCsvPreview('');
    expect(csvResult.headers).toEqual([]);
    expect(csvResult.rows).toEqual([]);
  });
});
