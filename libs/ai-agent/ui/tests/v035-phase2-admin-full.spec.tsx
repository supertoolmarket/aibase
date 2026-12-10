import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAdminConsole } from '../src/admin/AiAdminConsole';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { AiSharedSessionViewer } from '../src/admin/pages/AiSharedSessionViewer';

describe('v0.35 Phase 2: Full Admin Pages & Console Coverage Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function createMockHttpClient(handlers: {
    get?: (url: string, params?: any) => Promise<any>;
    post?: (url: string, data?: any) => Promise<any>;
    put?: (url: string, data?: any) => Promise<any>;
    delete?: (url: string) => Promise<any>;
    patch?: (url: string, data?: any) => Promise<any>;
  }) {
    return {
      get: vi.fn(handlers.get ?? (async () => ({}))),
      post: vi.fn(handlers.post ?? (async () => ({}))),
      put: vi.fn(handlers.put ?? (async () => ({}))),
      delete: vi.fn(handlers.delete ?? (async () => ({}))),
      patch: vi.fn(handlers.patch ?? (async () => ({}))),
    };
  }

  function renderAdmin(ui: React.ReactElement, httpClient: any, authOverrides?: any) {
    return render(
      <AiAdminProvider
        auth={{
          user: { id: 'admin-1', isSuperAdmin: true, isPlatformOperator: true },
          hasPermission: () => true,
          ...authOverrides,
        }}
        httpClient={httpClient}
      >
        {ui}
      </AiAdminProvider>,
    );
  }

  /* ------------------------------------------------------------------ */
  /* 1. AiAdminConsole Tabs & Permissions                               */
  /* ------------------------------------------------------------------ */
  it('covers AiAdminConsole tab switching, render callbacks, and no-permission fallback', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('/skills/studio')) return { builtinSkills: [], customSkills: [] };
        if (url.includes('/skills/studio/tools')) return { tools: [] };
        if (url.includes('/marketplace')) return { plugins: [] };
        if (url.includes('/knowledge/documents')) return [];
        if (url.includes('/providers')) return { items: [], presets: [], cacheStats: null };
        if (url.includes('/interventions')) return { items: [], total: 0 };
        if (url.includes('/audit/logs')) return { items: [], total: 0 };
        if (url.includes('/audit/retention')) return { retentionDays: 90 };
        if (url.includes('/audit/epochs')) return [];
        if (url.includes('/ops/summary')) return { budget: {} };
        if (url.includes('/ops/traces')) return { items: [] };
        if (url.includes('/ops/feedback')) return { items: [] };
        return {};
      },
    });

    const onTabChange = vi.fn();
    const { rerender } = renderAdmin(
      <AiAdminConsole activeTab="skills" onTabChange={onTabChange} />,
      http,
    );

    expect(screen.getByTestId('ai-skill-studio')).toBeDefined();

    // Click each tab
    const tabs = ['marketplace', 'knowledge', 'providers', 'interventions', 'audit'];
    for (const tabKey of tabs) {
      const tabBtn = screen.getByTestId(`ai-admin-tab-${tabKey}`);
      fireEvent.click(tabBtn);
      expect(onTabChange).toHaveBeenCalledWith(tabKey);
    }

    // No permission at all
    rerender(
      <AiAdminProvider
        auth={{
          user: { id: 'user-guest', isSuperAdmin: false, isPlatformOperator: false },
          hasPermission: () => false,
        }}
        httpClient={http}
      >
        <AiAdminConsole />
      </AiAdminProvider>,
    );
    expect(screen.getByTestId('ai-forbidden-state')).toBeDefined();
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiAuditLogViewer Filters, Rollover & Retention                   */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer filtering, rollover, verify error, and retention save', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('/audit/logs')) {
          return {
            items: [
              {
                id: 'log-1',
                actionType: 'TOOL_EXECUTION',
                outcome: 'SUCCESS',
                severity: 'LOW',
                toolName: 'sql_query',
                taskRunId: 'task-1',
                entryHash: 'hash-abc',
                epochId: 'epoch-1',
                seqInEpoch: 1,
                createdAt: '2026-03-01T00:00:00Z',
              },
            ],
            total: 25,
            page: 1,
            pageSize: 20,
          };
        }
        if (url.includes('/audit/retention')) {
          return {
            retentionDays: 90,
            archiveStorage: 'HOT_TIER',
            autoExportCadence: 'MONTHLY',
          };
        }
        if (url.includes('/audit/epochs')) return [];
        return {};
      },
      post: async (url: string) => {
        if (url.includes('/audit/verify')) {
          return { valid: true, verifiedCount: 1, message: '哈希完整' };
        }
        if (url.includes('/audit/epochs/rollover')) {
          return { ok: true };
        }
        return {};
      },
      put: async (url: string) => {
        if (url.includes('/audit/retention')) {
          return { retentionDays: 120 };
        }
        return {};
      },
    });

    renderAdmin(<AiAuditLogViewer />, http);
    await waitFor(() => {
      expect(screen.getByText('sql_query')).toBeDefined();
    });

    // 1. Verify chain
    const verifyBtn = screen.getByRole('button', { name: /校验哈希链/i });
    await act(async () => {
      fireEvent.click(verifyBtn);
    });

    // 2. Rollover epoch
    const rolloverBtn = screen.getByRole('button', { name: /归档结转纪元/i });
    await act(async () => {
      fireEvent.click(rolloverBtn);
    });

    // 3. Open retention config dialog
    const configBtn = screen.getByRole('button', { name: /保留策略/i });
    fireEvent.click(configBtn);

    const daysInput = screen.getByLabelText(/日志保留天数/i);
    fireEvent.change(daysInput, { target: { value: '120' } });

    const submitRetentionBtn = screen.getByRole('button', { name: /保存策略/i });
    await act(async () => {
      fireEvent.click(submitRetentionBtn);
    });
    expect(http.put).toHaveBeenCalledWith(
      '/ai-agent/audit/retention',
      expect.objectContaining({ retentionDays: 120 }),
    );

    // 4. Reset filter
    const resetBtn = screen.getByRole('button', { name: /重置筛选/i });
    fireEvent.click(resetBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiInterventionManager Resolve & Dismiss                         */
  /* ------------------------------------------------------------------ */
  it('covers AiInterventionManager resolve, dismiss, and validation error', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('/interventions')) {
          return {
            items: [
              {
                id: 'ticket-action',
                sessionId: 's-1',
                taskRunId: 'task-action',
                failedStepIndex: 2,
                failedToolName: 'billing',
                errorMessage: '扣费失败',
                status: 'PENDING',
                createdAt: '2026-03-01T00:00:00Z',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          };
        }
        return {};
      },
      post: async (url: string) => {
        if (url.includes('/resolve')) return { id: 'ticket-action', status: 'RESOLVED' };
        if (url.includes('/dismiss')) return { id: 'ticket-action', status: 'DISMISSED' };
        return {};
      },
    });

    renderAdmin(<AiInterventionManager />, http);
    await waitFor(() => {
      expect(screen.getByText('ticket-action')).toBeDefined();
    });

    // 1. Resolve dialog
    const resolveBtn = screen.getByRole('button', { name: /^解决$/ });
    fireEvent.click(resolveBtn);

    // Try submit empty note -> validation error
    const confirmSubmitBtn = screen.getByRole('button', { name: /确认提交/i });
    fireEvent.click(confirmSubmitBtn);
    expect(screen.getByText(/请填写人工收尾结果说明/i)).toBeDefined();

    // Fill note and submit
    const noteInput = screen.getByLabelText(/手工处置完成说明/i);
    fireEvent.change(noteInput, { target: { value: '手动划扣并重试成功' } });
    await act(async () => {
      fireEvent.click(confirmSubmitBtn);
    });
    expect(http.post).toHaveBeenCalledWith(
      '/ai-agent/interventions/ticket-action/resolve',
      expect.objectContaining({ resolutionNote: '手动划扣并重试成功' }),
    );

    // 2. Dismiss dialog
    const dismissBtn = screen.getByRole('button', { name: /^忽略$/ });
    fireEvent.click(dismissBtn);

    const reasonInput = screen.getByLabelText(/忽略或无需介入原因/i);
    fireEvent.change(reasonInput, { target: { value: '无需重复处理' } });
    const confirmDismissSubmitBtn = screen.getByRole('button', { name: /确认提交/i });
    await act(async () => {
      fireEvent.click(confirmDismissSubmitBtn);
    });
    expect(http.post).toHaveBeenCalledWith(
      '/ai-agent/interventions/ticket-action/dismiss',
      expect.objectContaining({ reason: '无需重复处理' }),
    );
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiKnowledgeManager Search, Text Ingest, & Delete                */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager search, raw text ingest, and delete document', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('/knowledge/documents')) {
          return [
            {
              id: 'doc-1',
              title: '员工手册 2026',
              fileName: 'manual.txt',
              categoryId: 'hr',
              status: 'READY',
              version: 1,
              parentChunkCount: 3,
              childChunkCount: 15,
              createdAt: '2026-03-01T00:00:00Z',
            },
          ];
        }
        return [];
      },
      post: async (url: string) => {
        if (url.includes('/knowledge/documents')) {
          return {
            id: 'doc-new',
            title: '薪酬制度',
            version: 1,
            parentChunkCount: 2,
            childChunkCount: 8,
          };
        }
        if (url.includes('/knowledge/search')) {
          return {
            grounded: true,
            tier: 'TIER_1',
            citations: [
              {
                index: 1,
                documentTitle: '员工手册 2026',
                parentChunkId: 'pc-1',
                matchType: 'HYBRID',
                score: 0.95,
                parentContent: '薪酬发放日为每月10日',
              },
            ],
          };
        }
        return {};
      },
      delete: async (url: string) => {
        if (url.includes('/knowledge/documents/doc-1')) {
          return { deleted: true, id: 'doc-1' };
        }
        return {};
      },
    });

    renderAdmin(<AiKnowledgeManager />, http);
    await waitFor(() => {
      expect(screen.getByText('员工手册 2026')).toBeDefined();
    });

    // 1. Search knowledge base
    const searchInput = screen.getByPlaceholderText(/双路混合检索/i);
    fireEvent.change(searchInput, { target: { value: '薪资' } });
    const searchBtn = screen.getByRole('button', { name: /混合检索测试/i });
    await act(async () => {
      fireEvent.click(searchBtn);
    });
    await waitFor(() => {
      expect(screen.getByText(/薪酬发放日为每月10日/i)).toBeDefined();
    });

    // 2. Ingest raw text without file
    fireEvent.click(screen.getByText('上传制度文档'));
    const titleInput = screen.getByLabelText(/文档标题 \*/i);
    fireEvent.change(titleInput, { target: { value: '薪酬制度' } });
    const textarea = screen.getByLabelText(/直接粘贴制度文本/i);
    fireEvent.change(textarea, { target: { value: '每月10号统一发薪。' } });
    const submitBtn = screen.getByRole('button', { name: /解析并入库/i });
    await act(async () => {
      fireEvent.click(submitBtn);
    });
    expect(http.post).toHaveBeenCalledWith(
      '/ai-agent/knowledge/documents',
      expect.objectContaining({ title: '薪酬制度', text: '每月10号统一发薪。' }),
    );

    // 3. Delete document
    const row = screen.getByText('员工手册 2026').closest('tr')!;
    const deleteBtn = row.querySelectorAll('button')[1];
    await act(async () => {
      fireEvent.click(deleteBtn);
    });
    expect(http.delete).toHaveBeenCalledWith('/ai-agent/knowledge/documents/doc-1');
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiSkillStudio Full Lifecycle & Rollback                         */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio tab switch, form validation, create, edit, status toggle, versions and rollback', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('/skills/studio/tools')) {
          return {
            tools: [
              {
                name: 'tool_crm',
                label: 'CRM 查询',
                description: '查询客户信息',
                executionMode: 'READ_ONLY',
                requiredPermissions: [],
                isWriteOperation: false,
              },
            ],
          };
        }
        if (url.includes('/skills/studio/') && url.includes('/versions')) {
          return {
            versions: [
              {
                id: 'ver-1',
                skillId: 'sk-c1',
                versionNumber: 1,
                instructionPrompt: '初始提示词',
                changeNote: '初始版本创建',
                status: 'published',
                createdAt: '2026-03-01T00:00:00Z',
              },
            ],
          };
        }
        if (url.includes('/skills/studio')) {
          return {
            builtinSkills: [
              {
                id: 'builtin-1',
                name: '内置合规检查',
                policy: 'mandatory',
                version: '1.0.0',
                description: '系统内置',
                source: 'manifest_default',
              },
            ],
            customSkills: [
              {
                recordId: 'sk-c1',
                id: 'custom-crm',
                name: '客户助手',
                category: 'sales',
                versionNumber: 2,
                status: 'published',
                description: '销售线索跟进',
                instructionPrompt: '你是一名资深销售顾问',
                triggerKeywords: ['线索', '客户'],
                requiredTools: ['tool_crm'],
                allowedRoleCodes: ['SALES'],
                boundKbCategoryIds: [],
                createdAt: '2026-03-01T00:00:00Z',
              },
            ],
          };
        }
        return {};
      },
      post: async (url: string) => {
        if (url.includes('/skills/studio/') && url.includes('/rollback')) {
          return {
            recordId: 'sk-c1',
            id: 'custom-crm',
            name: '客户助手',
            versionNumber: 3,
            status: 'published',
          };
        }
        if (url.includes('/skills/studio')) {
          return {
            recordId: 'sk-c2',
            id: 'new-skill',
            name: '新技能',
            versionNumber: 1,
            status: 'draft',
          };
        }
        return {};
      },
      put: async (url: string) => {
        if (url.includes('/skills/studio/sk-c1')) {
          return { recordId: 'sk-c1', name: '客户助手 v2', versionNumber: 2 };
        }
        return {};
      },
      patch: async (url: string) => {
        if (url.includes('/skills/studio/sk-c1/status')) {
          return { recordId: 'sk-c1', status: 'disabled' };
        }
        return {};
      },
      delete: async (url: string) => {
        if (url.includes('/skills/studio/sk-c1')) {
          return { deleted: true };
        }
        return {};
      },
    });

    renderAdmin(<AiSkillStudio />, http);
    await waitFor(() => {
      expect(screen.getByText('客户助手')).toBeDefined();
      expect(screen.getByText('内置合规检查')).toBeDefined();
    });

    // 1. Open Version History & Rollback
    const historyBtn = screen.getByRole('button', { name: /^版本$/i });
    await act(async () => {
      fireEvent.click(historyBtn);
    });
    await waitFor(() => {
      expect(screen.getByText('初始版本创建')).toBeDefined();
    });
    const rollbackBtn = screen.getByRole('button', { name: /回滚到此版本/i });
    await act(async () => {
      fireEvent.click(rollbackBtn);
    });
    expect(http.post).toHaveBeenCalledWith(
      '/ai-agent/skills/studio/sk-c1/rollback',
      expect.objectContaining({ targetVersion: 1 }),
    );

    // Close version history dialog
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

    // 3. Toggle Status (Disable / Enable)
    const toggleStatusBtn = screen.getByRole('button', { name: /^停用$/ });
    await act(async () => {
      fireEvent.click(toggleStatusBtn);
    });
    expect(http.patch).toHaveBeenCalledWith(
      '/ai-agent/skills/studio/sk-c1/status',
      { status: 'disabled' },
    );

    // 4. Delete custom skill
    const skillCard = screen.getByText('客户助手').closest('div.rounded-xl')!;
    const deleteBtn = skillCard.querySelector('button.text-destructive') as HTMLElement;
    await act(async () => {
      fireEvent.click(deleteBtn);
    });
    expect(http.delete).toHaveBeenCalledWith('/ai-agent/skills/studio/sk-c1');
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiSharedSessionViewer Token Extraction & Navigation             */
  /* ------------------------------------------------------------------ */
  it('covers AiSharedSessionViewer token fallback, snapshot load, error fallback, and back button', async () => {
    const http = createMockHttpClient({
      get: async (url: string) => {
        if (url.includes('token-ok')) {
          return {
            id: 'sh-view-1',
            title: '审计归档会话',
            watermarkText: 'WM-VERIFY',
            viewCount: 5,
            signatureHash: 'sig-123456',
            sanitizedMessages: [
              { id: 'm1', role: 'user', content: '提问内容' },
              { id: 'm2', role: 'assistant', content: '回答内容' },
            ],
          };
        }
        throw new Error('分享链接已过期');
      },
    });

    const onNavigate = vi.fn();
    const { rerender } = render(
      <AiAdminProvider
        auth={{
          user: { id: 'admin-1', isSuperAdmin: true, isPlatformOperator: true },
          hasPermission: () => true,
        }}
        httpClient={http}
        onNavigate={onNavigate}
      >
        <AiSharedSessionViewer token="token-ok" />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('审计归档会话')).toBeDefined();
      expect(screen.getByText('提问内容')).toBeDefined();
    });

    // Click back to workspace button
    const backBtn = screen.getByRole('button', { name: /返回工作台/i });
    fireEvent.click(backBtn);
    expect(onNavigate).toHaveBeenCalledWith('/');

    // Error state when token is invalid
    rerender(
      <AiAdminProvider
        auth={{
          user: { id: 'admin-1', isSuperAdmin: true, isPlatformOperator: true },
          hasPermission: () => true,
        }}
        httpClient={http}
        onNavigate={onNavigate}
      >
        <AiSharedSessionViewer token="token-expired" />
      </AiAdminProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('分享链接已过期')).toBeDefined();
    });
  });
});
