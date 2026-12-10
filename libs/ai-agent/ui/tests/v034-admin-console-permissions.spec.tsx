import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AI_PERMISSIONS,
  createFetchAiAdminHttpClient,
  type AiAdminHttpClient,
  type AiHostAuthAdapter,
  type AiPermissionCode,
} from '@supertoolmarket/ai-agent-core';
import {
  AiAdminConsole,
  AiAdminProvider,
  AiAssistantWorkspace,
  AiOpsDashboard,
  AiProviderManager,
  AiSharedSessionViewer,
  AiSkillStudio,
  AiToolMarketplace,
} from '../src';

function makeAuth(perms: AiPermissionCode[], isSuperAdmin = false): AiHostAuthAdapter {
  return {
    user: { id: 'u1', name: 'Test User', tenantId: 't1', isSuperAdmin },
    hasPermission: (required) => {
      if (isSuperAdmin) return true;
      const list = Array.isArray(required) ? required : [required];
      return list.some((code) => perms.includes(code));
    },
  };
}

function makeMockHttp(): AiAdminHttpClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path.includes('/ops/summary')) {
        return {
          budget: {
            allowed: true,
            status: 'ok',
            monthlyBudgetCny: 500,
            monthlySpentCny: 120,
            usageRatio: 0.24,
            warnRatio: 0.8,
            hardCapEnabled: true,
          },
          latency: {
            sampleCount: 10,
            avgTtftMs: 420,
            p50TtftMs: 380,
            p95TtftMs: 920,
            avgTotalDurationMs: 1800,
            errorRate: 0,
          },
          feedback: {
            totalCount: 5,
            upCount: 4,
            downCount: 1,
            positiveRate: 0.8,
            topReasons: [],
          },
          modelBreakdown: [],
        };
      }
      if (path.includes('/ops/traces') || path.includes('/ops/feedback')) {
        return { items: [] };
      }
      if (path.includes('/marketplace')) {
        return {
          plugins: [
            {
              pluginKey: 'builtin-web-search',
              name: '联网搜索',
              description: '实时检索',
              category: 'search',
              version: '1.0.0',
              managedToolNames: ['web_search'],
              configSchema: [],
              isBuiltinToolPlugin: true,
              installed: true,
              enabled: true,
            },
          ],
        };
      }
      if (path.includes('/providers')) {
        return { items: [], presets: [], cacheStats: null };
      }
      return { items: [] };
    }),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
  };
}

describe('v0.34 Stage 1 · 下沉管理组件与三层权限裁剪', () => {
  it('1. 普通员工无任何管理权限访问 <AiAdminConsole /> 时展示 403 空态', () => {
    render(
      <AiAdminProvider auth={makeAuth([AI_PERMISSIONS.ASSISTANT_USE])} httpClient={makeMockHttp()}>
        <AiAdminConsole />
      </AiAdminProvider>,
    );
    expect(screen.getByTestId('ai-forbidden-state')).toBeTruthy();
    expect(screen.queryByTestId('ai-admin-console')).toBeNull();
  });

  it('2. 仅有 ai:ops:view 无 ai:quota:manage 时可查看 AiOps 大盘但隐藏「配置预算熔断」按钮', async () => {
    render(
      <AiAdminProvider auth={makeAuth([AI_PERMISSIONS.OPS_VIEW])} httpClient={makeMockHttp()}>
        <AiOpsDashboard />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('ai-ops-dashboard')).toBeTruthy();
    });
    expect(screen.queryByTestId('ops-config-budget-btn')).toBeNull();
  });

  it('3. 拥有 ai:quota:manage 时展示「配置预算熔断」按钮', async () => {
    render(
      <AiAdminProvider
        auth={makeAuth([AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.QUOTA_MANAGE])}
        httpClient={makeMockHttp()}
      >
        <AiOpsDashboard />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('ops-config-budget-btn')).toBeTruthy();
    });
  });

  it('4. 仅有 ai:mcp:view 时工具市场为严格只读态（不显示配置/禁用/卸载按钮）', async () => {
    render(
      <AiAdminProvider auth={makeAuth([AI_PERMISSIONS.MCP_VIEW])} httpClient={makeMockHttp()}>
        <AiToolMarketplace />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('联网搜索')).toBeTruthy();
    });
    expect(screen.getByText('只读浏览')).toBeTruthy();
    expect(screen.queryByText('卸载')).toBeNull();
  });

  it('5. 无 ai:skill:manage 时直接访问技能工作室显示 403 空态', () => {
    render(
      <AiAdminProvider auth={makeAuth([AI_PERMISSIONS.PROVIDER_VIEW])} httpClient={makeMockHttp()}>
        <AiSkillStudio />
      </AiAdminProvider>,
    );
    expect(screen.getByTestId('ai-forbidden-state')).toBeTruthy();
  });

  it('6. 仅有 ai:provider:view 时供应商管理隐藏新增按钮', async () => {
    render(
      <AiAdminProvider auth={makeAuth([AI_PERMISSIONS.PROVIDER_VIEW])} httpClient={makeMockHttp()}>
        <AiProviderManager />
      </AiAdminProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('ai-model-provider-page')).toBeTruthy();
    });
    expect(screen.queryByText('新增模型供应商')).toBeNull();
  });

  it('7. <AiAdminConsole /> 按权限自动裁剪可见 Tab（运维只读角色隐藏技能工作室 Tab）', async () => {
    render(
      <AiAdminProvider
        auth={makeAuth([AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.AUDIT_VIEW])}
        httpClient={makeMockHttp()}
      >
        <AiAdminConsole />
      </AiAdminProvider>,
    );
    expect(screen.getByTestId('ai-admin-tab-ops')).toBeTruthy();
    expect(screen.getByTestId('ai-admin-tab-audit')).toBeTruthy();
    expect(screen.queryByTestId('ai-admin-tab-skills')).toBeNull();
    expect(screen.queryByTestId('ai-admin-tab-providers')).toBeNull();
  });

  it('8. createFetchAiAdminHttpClient 正确提取嵌套 { error: { code, message } } 异常消息', async () => {
    const client = createFetchAiAdminHttpClient({
      fetchImpl: vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 'AI_QUOTA_EXCEEDED', message: '月度预算已耗尽' } }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        ),
      ) as any,
    });
    await expect(client.get('/ai-agent/ops/summary')).rejects.toThrow('月度预算已耗尽');
  });

  it('9. AiSharedSessionViewer 响应 propToken 变更并重新加载新会话快照', async () => {
    const http = makeMockHttp();
    (http.get as any).mockImplementation(async (path: string) => ({
      id: path,
      title: path.includes('tok_b') ? '会话 B 快照' : '会话 A 快照',
      watermarkText: 'wm',
      viewCount: 1,
      signatureHash: 'sig',
      sanitizedMessages: [],
    }));
    const { rerender } = render(
      <AiAdminProvider auth={makeAuth([])} httpClient={http}>
        <AiSharedSessionViewer token="tok_a" />
      </AiAdminProvider>,
    );
    await waitFor(() => expect(screen.getByText('会话 A 快照')).toBeTruthy());

    rerender(
      <AiAdminProvider auth={makeAuth([])} httpClient={http}>
        <AiSharedSessionViewer token="tok_b" />
      </AiAdminProvider>,
    );
    await waitFor(() => expect(screen.getByText('会话 B 快照')).toBeTruthy());
  });

  it('10. AiAssistantWorkspace 按 canManageSkills 控制拼图菜单底部「管理技能与扩展」入口', () => {
    const baseProps = {
      open: true,
      onOpenChange: () => {},
      mode: 'drawer' as const,
      onModeChange: () => {},
      sessions: [],
      currentSessionId: '',
      onSelectSession: () => {},
      onCreateSession: () => {},
      messages: [],
      enableKnowledgeBase: false,
      onToggleKnowledgeBase: () => {},
      skills: [],
      onManageExtensions: () => {},
      renderChat: () => <div>chat</div>,
    };

    const { rerender } = render(<AiAssistantWorkspace {...baseProps} canManageSkills={false} />);
    fireEvent.click(screen.getByTestId('extensions-menu-btn'));
    expect(screen.queryByTestId('manage-skills-extensions-btn')).toBeNull();

    rerender(<AiAssistantWorkspace {...baseProps} canManageSkills={true} />);
    expect(screen.getByTestId('manage-skills-extensions-btn')).toBeTruthy();
  });
});
