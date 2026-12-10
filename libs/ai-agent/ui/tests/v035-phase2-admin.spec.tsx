import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AI_PERMISSIONS, type AiAdminHttpClient, type AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiSharedSessionViewer } from '../src/admin/pages/AiSharedSessionViewer';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { Alert, useAdminToast } from '../src/admin/primitives/AdminPrimitives';

function renderWithAuth(
  ui: React.ReactElement,
  permissions: AiPermissionCode[],
  http: AiAdminHttpClient,
) {
  return render(
    <AiAdminProvider
      auth={{
        user: { id: 'u1', tenantId: 'demo' },
        hasPermission: (req) => {
          const arr = Array.isArray(req) ? req : [req];
          return arr.some((p) => permissions.includes(p));
        },
      }}
      httpClient={http}
    >
      {ui}
    </AiAdminProvider>,
  );
}

describe('v0.35 Phase 2: Admin Pages & Primitives Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. AdminPrimitives: Alert & useAdminToast timer                      */
  /* ------------------------------------------------------------------ */
  it('covers Alert default variant and useAdminToast auto-dismiss timer', () => {
    vi.useFakeTimers();
    function ToastDemo() {
      const { toasts, toast } = useAdminToast();
      return (
        <div>
          <Alert data-testid="default-alert">Default Alert Content</Alert>
          <button onClick={() => toast.success('Auto dismiss test')}>Toast Success</button>
          <div data-testid="toast-count">{toasts.length}</div>
        </div>
      );
    }

    const { getByTestId, getByText } = render(<ToastDemo />);
    expect(getByTestId('default-alert')).toBeDefined();

    act(() => {
      fireEvent.click(getByText('Toast Success'));
    });
    expect(getByTestId('toast-count').textContent).toBe('1');

    act(() => {
      vi.advanceTimersByTime(3700);
    });
    expect(getByTestId('toast-count').textContent).toBe('0');
    vi.useRealTimers();
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiAuditLogViewer: rollover, retention, formatDateTime, detail     */
  /* ------------------------------------------------------------------ */
  it('covers AiAuditLogViewer rollover, retention validation & detail view', async () => {
    const postMock = vi.fn(async (path: string, body?: any) => {
      if (path === '/ai-agent/audit/epochs/rollover') {
        return { success: true, epochId: 'ep-2' };
      }
      return {};
    });
    const putMock = vi.fn(async (path: string, body?: any) => {
      if (path === '/ai-agent/audit/retention') {
        return { retentionDays: body?.retentionDays, archiveBeforeDrop: body?.archiveBeforeDrop };
      }
      return {};
    });

    const http: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/audit/logs') {
          return {
            items: [
              {
                id: 'log-1',
                epochId: 'ep-1',
                seqInEpoch: 1,
                eventType: 'tool_call',
                outcome: 'SUCCESS',
                toolName: 'my_tool',
                actorName: 'Alice',
                entryHash: 'hash-abc',
                createdAt: 'invalid-date',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          };
        }
        if (path === '/ai-agent/audit/epochs') {
          return [{ id: 'ep-1', tenantId: 'demo', epochStart: '2026-11-23', genesisHash: 'h0', latestHash: 'h1', recordCount: 1, status: 'OPEN' }];
        }
        if (path === '/ai-agent/audit/retention') {
          return { retentionDays: 90, archiveBeforeDrop: true };
        }
        if (path === '/ai-agent/audit/logs/log-1') {
          return {
            id: 'log-1',
            epochId: 'ep-1',
            seqInEpoch: 1,
            eventType: 'tool_call',
            outcome: 'SUCCESS',
            toolName: 'my_tool',
            actorName: 'Alice',
            entryHash: 'hash-abc',
            createdAt: '2026-11-23T00:00:00Z',
          };
        }
        return {};
      }),
      post: postMock,
      put: putMock,
      delete: vi.fn(async () => ({})),
    };

    renderWithAuth(
      <AiAuditLogViewer />,
      [AI_PERMISSIONS.AUDIT_VIEW, AI_PERMISSIONS.AUDIT_MANAGE, AI_PERMISSIONS.AUDIT_EXPORT],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('AI 全链路 SOC2 防篡改审计日志')).toBeDefined();
    });

    // 1. Rollover epoch
    const rolloverBtn = screen.getByText('归档结转纪元');
    fireEvent.click(rolloverBtn);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/ai-agent/audit/epochs/rollover', expect.anything());
    });

    // 2. Open log detail
    const detailBtns = screen.getAllByRole('button', { name: /详情/i });
    fireEvent.click(detailBtns[0]);
    await waitFor(() => {
      expect(http.get).toHaveBeenCalledWith('/ai-agent/audit/logs/log-1');
    });

    // 3. Open retention settings and test invalid days (< 7)
    const settingsBtns = screen.getAllByRole('button');
    const retentionBtn = settingsBtns.find((b) => b.textContent?.includes('保留策略') || b.innerHTML.includes('lucide-settings'));
    if (retentionBtn) {
      fireEvent.click(retentionBtn);
      const daysInput = screen.getByLabelText(/保留天数/i);
      fireEvent.change(daysInput, { target: { value: '3' } });
      const submitBtn = screen.getByText('保存策略');
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/合规底线要求审计保留天数必须为大于等于 7 的整数/i)).toBeDefined();
      });

      // Valid days
      fireEvent.change(daysInput, { target: { value: '30' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(putMock).toHaveBeenCalledWith('/ai-agent/audit/retention', expect.objectContaining({ retentionDays: 30 }));
      });
    }
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiKnowledgeManager: search results, citations, forbidden state   */
  /* ------------------------------------------------------------------ */
  it('covers AiKnowledgeManager grounded citations, fallback message, and forbidden state', async () => {
    const http: AiAdminHttpClient = {
      get: vi.fn(async () => []),
      post: vi.fn(async (path: string, body?: any) => {
        if (path === '/ai-agent/knowledge/search') {
          if (body?.query === 'grounded-test') {
            return {
              grounded: true,
              tier: 'TIER_1',
              citations: [
                {
                  index: 1,
                  parentChunkId: 'c1',
                  documentTitle: '测试入职手册',
                  category: 'hr',
                  content: '报销要求发票抬头正确',
                  score: 0.98,
                },
              ],
            };
          }
          return {
            grounded: false,
            tier: 'TIER_FALLBACK',
            fallbackMessage: '抱歉，未检索到相关内容',
            citations: [],
          };
        }
        return {};
      }),
      delete: vi.fn(async () => ({})),
    };

    // 1. Forbidden state
    const { unmount } = renderWithAuth(<AiKnowledgeManager />, [], http);
    expect(screen.getByText('无权访问 AI 企业知识库')).toBeDefined();
    unmount();

    // 2. View permission and search testing
    renderWithAuth(
      <AiKnowledgeManager />,
      [AI_PERMISSIONS.KNOWLEDGE_VIEW, AI_PERMISSIONS.KNOWLEDGE_MANAGE],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('AI 企业知识库与父子切片治理')).toBeDefined();
    });

    const searchInput = screen.getByPlaceholderText(/输入问题或精确单据编号/i);
    const categorySelect = screen.getByRole('combobox');
    fireEvent.change(categorySelect, { target: { value: 'hr' } });

    // Grounded search
    fireEvent.change(searchInput, { target: { value: 'grounded-test' } });
    fireEvent.click(screen.getByText('混合检索测试'));

    await waitFor(() => {
      expect(screen.getByText(/测试入职手册/i)).toBeDefined();
    });

    // Fallback ungrounded search
    fireEvent.change(searchInput, { target: { value: 'unknown-query' } });
    fireEvent.click(screen.getByText('混合检索测试'));

    await waitFor(() => {
      expect(screen.getByText('抱歉，未检索到相关内容')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiOpsDashboard: budget validation, forbidden state, error catch  */
  /* ------------------------------------------------------------------ */
  it('covers AiOpsDashboard budget validation, forbidden state, and save handling', async () => {
    const putMock = vi.fn(async () => ({ quota: {}, budget: {} }));
    const http: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/ops/summary') {
          return {
            budget: { monthlyBudgetCny: 5000, monthlySpentCny: 1200, usageRatio: 0.24, budgetWarnRatio: 0.8, budgetHardCapEnabled: true },
            latency: { p50TtftMs: 320, p95TtftMs: 850 },
            feedback: { thumbsUpCount: 120, thumbsDownCount: 4 },
          };
        }
        if (path === '/ai-agent/ops/traces') {
          return { items: [] };
        }
        if (path === '/ai-agent/ops/feedback') {
          return { items: [] };
        }
        return {};
      }),
      post: vi.fn(async () => ({})),
      put: putMock,
      delete: vi.fn(async () => ({})),
    };

    // 1. Forbidden state
    const { unmount } = renderWithAuth(<AiOpsDashboard />, [], http);
    expect(screen.getByText('无权访问 AiOps 运维监控大盘')).toBeDefined();
    unmount();

    // 2. Manage permission
    renderWithAuth(
      <AiOpsDashboard />,
      [AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.QUOTA_MANAGE],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('月度费用预算水位')).toBeDefined();
    });

    const budgetConfigBtn = screen.getByTestId('ops-config-budget-btn');
    fireEvent.click(budgetConfigBtn);

    const budgetInput = screen.getByLabelText(/月度费用上限/i);
    const ratioInput = screen.getByLabelText(/软告警阈值比例/i);
    const submitBtn = screen.getByText('保存策略');

    // Invalid budget <= 0
    fireEvent.change(budgetInput, { target: { value: '-100' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByText(/月度预算金额必须为大于 0 的数字/i)).toBeDefined();
    });

    // Invalid ratio > 1
    fireEvent.change(budgetInput, { target: { value: '8000' } });
    fireEvent.change(ratioInput, { target: { value: '1.5' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByText(/软告警阈值比例必须介于 0 和 1 之间/i)).toBeDefined();
    });

    // Valid inputs
    fireEvent.change(ratioInput, { target: { value: '0.85' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith(
        '/ai-agent/ops/budget',
        expect.objectContaining({ monthlyBudgetCny: 8000, budgetWarnRatio: 0.85 }),
      );
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiProviderManager: forbidden state, dialog error reset, delete   */
  /* ------------------------------------------------------------------ */
  it('covers AiProviderManager forbidden state, dialog error reset, and delete failure', async () => {
    const http: AiAdminHttpClient = {
      get: vi.fn(async () => ({
        items: [
          {
            id: 'prov-1',
            providerId: 'openai-main',
            displayName: 'OpenAI 商业主线',
            driverType: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKeyMasked: 'sk-***1234',
            defaultModelId: 'gpt-4o',
            enabled: true,
            isDefault: true,
            models: [{ id: 'gpt-4o', displayName: 'GPT-4o', maxTokens: 8192, defaultModel: true }],
          },
        ],
        presets: [],
        cacheStats: null,
      })),
      post: vi.fn(async () => {
        throw new Error('Connection test failed');
      }),
      delete: vi.fn(async () => {
        throw new Error('Delete failed due to bound tasks');
      }),
    };

    // 1. Forbidden state
    const { unmount } = renderWithAuth(<AiProviderManager />, [], http);
    expect(screen.getByText('无权访问 AI 模型供应商配置')).toBeDefined();
    unmount();

    // 2. Manage permission
    renderWithAuth(
      <AiProviderManager />,
      [AI_PERMISSIONS.PROVIDER_VIEW, AI_PERMISSIONS.PROVIDER_MANAGE],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('OpenAI 商业主线')).toBeDefined();
    });

    // Click delete which triggers error toast
    const deleteBtns = screen.getAllByRole('button');
    const deleteBtn = deleteBtns.find((b) => b.querySelector('svg.lucide-trash-2'));
    if (deleteBtn) {
      fireEvent.click(deleteBtn);
      await waitFor(() => {
        expect(http.delete).toHaveBeenCalledWith('/ai-agent/providers/prov-1');
      });
    }

    // Open add dialog and trigger error
    const addBtn = screen.getByText('新增模型供应商');
    fireEvent.click(addBtn);
    const saveBtn = screen.getByText('保存并热生效');
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(screen.getByTestId('provider-dialog-error')).toBeDefined();
    });

    // Close dialog
    const cancelBtn = screen.getByText('取消');
    fireEvent.click(cancelBtn);
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiSharedSessionViewer: popstate location sync and error fallback  */
  /* ------------------------------------------------------------------ */
  it('covers AiSharedSessionViewer popstate location sync and invalid token', async () => {
    const http: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/sessions/share/token-valid') {
          return {
            id: 'share-1',
            title: '共享会话标题',
            expiresAt: '2026-12-31T00:00:00Z',
            messages: [{ id: 'm1', role: 'user', content: 'hello' }],
          };
        }
        throw new Error('分享链接不存在或已过期');
      }),
    };

    // Mount without propToken
    const { unmount } = render(
      <AiAdminProvider auth={{ user: { id: 'u1', tenantId: 'demo' }, hasPermission: () => true }} httpClient={http}>
        <AiSharedSessionViewer />
      </AiAdminProvider>,
    );

    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await waitFor(() => {
      expect(screen.getByText(/无效的分享链接令牌|分享链接不存在或已过期/i)).toBeDefined();
    });

    unmount();
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiSkillStudio: history version rollback and error display        */
  /* ------------------------------------------------------------------ */
  it('covers AiSkillStudio version rollback and historyError alert', async () => {
    const http: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/skills/studio') {
          return {
            builtinSkills: [],
            customSkills: [
              {
                id: 'cs-1',
                recordId: 'cs-1',
                skillKey: 'invoice-dedup',
                name: '发票查重专家',
                category: 'finance',
                description: '发票重复报销核验',
                instructionPrompt: '核验发票号',
                triggerKeywords: ['发票', '查重'],
                requiredTools: ['todo_overview'],
                allowedRoleCodes: ['finance'],
                knowledgeCategoryIds: ['kb_finance'],
                status: 'published',
                versionNumber: 2,
                currentVersion: 2,
                updatedAt: '2026-11-22T01:00:00Z',
              },
            ],
          };
        }
        if (path === '/ai-agent/skills/studio/tools') {
          return { tools: [] };
        }
        if (path === '/ai-agent/skills/studio/cs-1/versions') {
          return {
            versions: [
              { id: 'v-2', skillId: 'cs-1', versionNumber: 2, changeNote: '现行版本', createdAt: '2026-11-23T00:00:00Z' },
              { id: 'v-1', skillId: 'cs-1', versionNumber: 1, changeNote: '初始提交', createdAt: '2026-11-22T00:00:00Z' },
            ],
          };
        }
        return [];
      }),
      post: vi.fn(async (path: string) => {
        if (path === '/ai-agent/skills/studio/cs-1/rollback') {
          throw new Error('回滚冲突');
        }
        return {};
      }),
    };

    renderWithAuth(
      <AiSkillStudio />,
      [AI_PERMISSIONS.SKILL_MANAGE],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('发票查重专家')).toBeDefined();
    });

    // Click version history button (text is '版本')
    const historyBtn = screen.getByText('版本');
    fireEvent.click(historyBtn);

    await waitFor(() => {
      expect(screen.getByText('初始提交')).toBeDefined();
    });

    // Click rollback to v1 which triggers rollback failure
    const rollbackBtn = screen.getByText('回滚到此版本');
    fireEvent.click(rollbackBtn);

    await waitFor(() => {
      expect(screen.getByText('回滚冲突')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiToolMarketplace: empty schema, masked secrets, helper text     */
  /* ------------------------------------------------------------------ */
  it('covers AiToolMarketplace empty schema and masked secrets', async () => {
    const http: AiAdminHttpClient = {
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/marketplace') {
          return {
            plugins: [
              {
                pluginKey: 'calculator',
                name: '无配置计算器',
                category: 'productivity',
                description: '通用基础四则运算',
                installed: false,
                enabled: false,
                managedToolNames: ['calc'],
                configSchema: [],
                version: '1.0.0',
              },
              {
                pluginKey: 'github_mcp',
                name: 'GitHub MCP 插件',
                category: 'mcp',
                description: '对接 GitHub MCP Server',
                installed: true,
                enabled: true,
                managedToolNames: ['gh_search'],
                version: '1.0.0',
                configSchema: [
                  {
                    key: 'token',
                    label: 'Personal Access Token',
                    type: 'secret',
                    required: true,
                    placeholder: 'ghp_xxx',
                    helperText: '需要 repo 与 workflow 读写权限',
                  },
                ],
                configMasked: { token: 'ghp_****1234' },
              },
            ],
          };
        }
        return {};
      }),
      post: vi.fn(async () => ({})),
    };

    renderWithAuth(
      <AiToolMarketplace />,
      [AI_PERMISSIONS.MCP_VIEW, AI_PERMISSIONS.MCP_MANAGE],
      http,
    );

    await waitFor(() => {
      expect(screen.getByText('无配置计算器')).toBeDefined();
    });

    // 1. Open config for plugin without schema (button is '安装')
    const installBtns = screen.getAllByRole('button');
    const installNoCfg = installBtns.find((b) => b.textContent?.trim() === '安装');
    if (installNoCfg) {
      fireEvent.click(installNoCfg);
      await waitFor(() => {
        expect(screen.getByText(/该插件无需额外密钥或端点配置/i)).toBeDefined();
      });
      fireEvent.click(screen.getByText('取消'));
    }

    // 2. Open config for plugin with secret and masked placeholder & helper text (button is '配置')
    const configBtns = screen.getAllByRole('button');
    const configBtn = configBtns.find((b) => b.textContent?.trim() === '配置');
    if (configBtn) {
      fireEvent.click(configBtn);

      await waitFor(() => {
        expect(screen.getByText('需要 repo 与 workflow 读写权限')).toBeDefined();
        const input = screen.getByPlaceholderText(/已配置 \(ghp_\*\*\*\*1234\)/i);
        expect(input).toBeDefined();
      });
    }
  });
});
