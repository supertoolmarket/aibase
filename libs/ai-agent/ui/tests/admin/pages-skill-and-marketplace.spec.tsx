import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiAdminHttpClient, AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../../src/admin/context/AiAdminContext';
import { AiSkillStudio } from '../../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../../src/admin/pages/AiToolMarketplace';

function renderWithAuth(
  ui: React.ReactElement,
  permissions: AiPermissionCode[],
  http: AiAdminHttpClient,
  locale?: string,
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
      locale={locale}
    >
      {ui}
    </AiAdminProvider>,
  );
}

function createSkillAndMarketplaceHttp(overrides?: Partial<AiAdminHttpClient>): AiAdminHttpClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path === '/ai-agent/skills/studio') {
        return {
          builtinSkills: [
            {
              id: 'approval-audit',
              name: '审批合规审计',
              description: '内置审计技能',
              policy: 'optional',
              enabled: true,
              requiredTools: ['todo_overview'],
              triggerKeywords: ['审计'],
            },
          ],
          customSkills: [
            {
              id: 'cs-1',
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
              currentVersion: 1,
              updatedAt: '2026-11-22T01:00:00Z',
            },
          ],
        };
      }
      if (path === '/ai-agent/skills/studio/tools') {
        return {
          tools: [
            {
              name: 'todo_overview',
              label: '待办概览',
              description: '查询待办',
              executionMode: 'auto',
              requiredPermissions: ['ai:assistant:use'],
              isWriteOperation: false,
            },
          ],
        };
      }
      if (path.endsWith('/versions')) {
        return {
          versions: [
            {
              id: 'v-1',
              version: 1,
              changeNote: '初始版本',
              createdAt: '2026-11-22T01:00:00Z',
            },
          ],
        };
      }
      if (path === '/ai-agent/marketplace') {
        return {
          plugins: [
            {
              pluginKey: 'mcp-feishu',
              name: '飞书集成',
              description: '连接飞书消息与日程',
              category: 'collaboration',
              icon: 'Plug',
              version: '1.0.0',
              managedToolNames: ['feishu_send'],
              installed: true,
              enabled: true,
              configSchema: [
                { key: 'serverUrl', label: '服务地址', type: 'text', required: true },
              ],
            },
            {
              pluginKey: 'mcp-jira',
              name: 'Jira 插件',
              description: '工单协同',
              category: 'dev',
              icon: 'Wrench',
              version: '1.0.0',
              managedToolNames: ['jira_issue'],
              installed: false,
              enabled: false,
              configSchema: [
                { key: 'apiToken', label: 'API Token', type: 'secret', required: true },
              ],
            },
          ],
        };
      }
      return {};
    }),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({ deleted: true })),
    ...overrides,
  };
}

describe('AiSkillStudio & AiToolMarketplace 3-state permissions & interactions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('AiSkillStudio enforces ai:skill:manage, renders builtin/custom skills, and opens create/version dialogs', async () => {
    const http = createSkillAndMarketplaceHttp();

    // 1. No permission -> forbidden
    const r0 = renderWithAuth(<AiSkillStudio />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. Manage permission -> loads skills, opens create dialog, handles inline error
    const failCreateHttp = createSkillAndMarketplaceHttp({
      post: vi.fn(async (path: string) => {
        if (path === '/ai-agent/skills/studio') {
          throw new Error('技能编码已存在');
        }
        return {};
      }),
    });
    renderWithAuth(<AiSkillStudio />, ['ai:skill:manage'], failCreateHttp);
    await waitFor(() => expect(screen.getByText('发票查重专家')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /新建自定义技能/ }));
    await waitFor(() => expect(screen.getByPlaceholderText('例如：invoice-dedup')).toBeDefined());

    fireEvent.change(screen.getByPlaceholderText('例如：invoice-dedup'), {
      target: { value: 'dup-skill' },
    });
    fireEvent.change(screen.getByPlaceholderText('例如：发票查重专家'), {
      target: { value: '重复技能' },
    });
    fireEvent.change(screen.getByPlaceholderText('简述该技能解决的业务问题与适用场景'), {
      target: { value: '测试描述' },
    });
    fireEvent.change(screen.getByPlaceholderText('查重, 发票, 报销核验'), {
      target: { value: '测试' },
    });
    fireEvent.change(
      screen.getByPlaceholderText(/输入该技能激活时注入大模型的专业规范与步骤指导/),
      { target: { value: '请执行检查' } },
    );
    fireEvent.click(screen.getByRole('button', { name: '创建并发布' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    expect(screen.getByText('技能编码已存在')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Search filter & status filter & refresh
    const refreshBtn = screen.queryByRole('button', { name: /刷新/ });
    if (refreshBtn) fireEvent.click(refreshBtn);
    for (const st of ['已发布', '草稿', '已归档', '全部']) {
      const stBtn = screen.queryByRole('button', { name: st });
      if (stBtn) fireEvent.click(stBtn);
    }
    const searchInput = screen.getByPlaceholderText('搜索技能名称、编码或描述...');
    fireEvent.change(searchInput, { target: { value: '发票' } });
    expect(screen.getByText('发票查重专家')).toBeDefined();

    // Toggle status (archive/publish)
    window.confirm = vi.fn(() => true);
    const statusBtns = screen.queryAllByRole('button', { name: /^(下线|停用|归档)$/ });
    if (statusBtns.length > 0) {
      fireEvent.click(statusBtns[0]);
    }
    // Edit dialog
    const editBtns = screen.queryAllByRole('button', { name: '编辑' });
    if (editBtns.length > 0) {
      fireEvent.click(editBtns[0]);
      await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
    }
    // Open history dialog & rollback if present
    const historyBtns = screen.queryAllByRole('button', { name: /版本|历史/ });
    if (historyBtns.length > 0) {
      fireEvent.click(historyBtns[0]);
      await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
      const rbBtn = screen.queryByRole('button', { name: /回滚/ });
      if (rbBtn) fireEvent.click(rbBtn);
    }
    // Delete custom skill
    const delBtns = screen.queryAllByRole('button', { name: '删除' });
    if (delBtns.length > 0) {
      fireEvent.click(delBtns[0]);
    }
    // Builtin policy change
    const forceBtns = screen.queryAllByRole('button', { name: '强制' });
    if (forceBtns.length > 0) {
      fireEvent.click(forceBtns[0]);
    }
  });

  it('AiToolMarketplace enforces no-perm, view-only (ai:mcp:view), and manage (ai:mcp:manage)', async () => {
    const http = createSkillAndMarketplaceHttp();

    // 1. No permission
    const r0 = renderWithAuth(<AiToolMarketplace />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. View-only (ai:mcp:view) -> shows plugins, hides install/toggle buttons
    const rView = renderWithAuth(<AiToolMarketplace />, ['ai:mcp:view'], http);
    await waitFor(() => expect(screen.getByText('飞书集成')).toBeDefined());
    expect(screen.getByText('Jira 插件')).toBeDefined();
    expect(screen.queryByRole('button', { name: /安装|卸载|禁用/ })).toBeNull();
    rView.unmount();

    // 3. Manage (ai:mcp:view + ai:mcp:manage) -> toggle & install dialog
    renderWithAuth(<AiToolMarketplace />, ['ai:mcp:view', 'ai:mcp:manage'], http);
    await waitFor(() => expect(screen.getByText('Jira 插件')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /禁用/ }));
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith('/ai-agent/marketplace/mcp-feishu/toggle', {
        enabled: false,
      }),
    );

    // Open install dialog for Jira plugin
    fireEvent.click(screen.getByRole('button', { name: '安装' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
  });

  it('AiToolMarketplace localizes builtin-web-search in en-US with known and unknown configSchema fields', async () => {
    const http = createSkillAndMarketplaceHttp({
      get: vi.fn(async (path: string) => {
        if (path === '/ai-agent/marketplace') {
          return {
            plugins: [
              {
                pluginKey: 'builtin-web-search',
                name: '互联网实时搜索 (Web Search)',
                description: '中文描述',
                category: 'search',
                icon: 'Globe',
                version: '1.0.0',
                managedToolNames: ['web_search'],
                installed: false,
                enabled: false,
                configSchema: [
                  { key: 'tavilyApiKey', label: '原始 Tavily Key', type: 'secret', required: false },
                  { key: 'extraField', label: 'Extra Field', type: 'text', required: false },
                ],
              },
            ],
          };
        }
        return {};
      }),
    });

    renderWithAuth(<AiToolMarketplace />, ['ai:mcp:view', 'ai:mcp:manage'], http, 'en-US');
    await waitFor(() => expect(screen.getByText('Web Search (Real-time)')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
    expect(screen.getByLabelText('Tavily API Key')).toBeDefined();
    expect(screen.getByLabelText('Extra Field')).toBeDefined();
  });
});
