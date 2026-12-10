import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiAdminHttpClient, AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../../src/admin/context/AiAdminContext';
import { AiOpsDashboard } from '../../src/admin/pages/AiOpsDashboard';
import { AiSharedSessionViewer } from '../../src/admin/pages/AiSharedSessionViewer';
import { AiAdminConsole } from '../../src/admin/AiAdminConsole';

function renderWithAuth(
  ui: React.ReactElement,
  permissions: AiPermissionCode[],
  http: AiAdminHttpClient,
  onNavigate = vi.fn(),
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
      onNavigate={onNavigate}
    >
      {ui}
    </AiAdminProvider>,
  );
}

function createOpsHttp(overrides?: Partial<AiAdminHttpClient>): AiAdminHttpClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path === '/ai-agent/ops/summary') {
        return {
          budget: {
            monthlySpentCny: 420,
            monthlyBudgetCny: 500,
            budgetWarnRatio: 0.8,
            budgetHardCapEnabled: true,
            status: 'warning',
          },
          latency: {
            p50TtftMs: 120,
            p95TtftMs: 340,
            avgTotalDurationMs: 420,
          },
          totals: {
            requests: 42,
            errors: 2,
            blocked: 1,
            tokens: 12000,
            estimatedCostCny: 1.5,
          },
          topModels: [{ modelId: 'deepseek-chat', requests: 30, tokens: 9000, costCny: 1.1 }],
        };
      }
      if (path === '/ai-agent/ops/traces') {
        return {
          items: [
            {
              traceId: 'tr-1',
              sessionId: 's-1',
              modelId: 'deepseek-chat',
              status: 'ok',
              stepCount: 2,
              toolCallCount: 1,
              totalTokens: 800,
              estimatedCostCny: 0.05,
              durationMs: 310,
              createdAt: '2026-11-22T01:00:00Z',
              spans: [{ name: 'llm.call', durationMs: 200, status: 'ok' }],
            },
          ],
        };
      }
      if (path === '/ai-agent/ops/feedback') {
        return {
          items: [
            {
              id: 'fb-1',
              messageId: 'm-1',
              rating: 'down',
              reasonTags: ['不准确'],
              comment: '需补充引用',
              updatedAt: '2026-11-22T01:00:00Z',
            },
          ],
        };
      }
      if (path.startsWith('/ai-agent/sessions/shares/')) {
        const tok = path.split('/').pop();
        if (tok === 'expired') {
          throw new Error('分享链接不存在、已过期或已被撤销');
        }
        return {
          id: 'sh-1',
          title: '审批分析会话快照',
          watermarkText: 'demo / u1',
          viewCount: 3,
          signatureHash: 'abc123def456',
          sanitizedMessages: [
            { id: 'm1', role: 'user', content: '请汇总待办' },
            { id: 'm2', role: 'assistant', content: '已完成汇总' },
          ],
        };
      }
      return {};
    }),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({ quota: {}, budget: {} })),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
    ...overrides,
  };
}

describe('AiOpsDashboard, AiSharedSessionViewer & AiAdminConsole', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('AiOpsDashboard enforces 3-state permissions, trace detail, and inline budget validation/error', async () => {
    // 1. No permission -> AiForbiddenState
    const http = createOpsHttp();
    const { unmount } = renderWithAuth(<AiOpsDashboard />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    unmount();

    // 2. View-only (ai:ops:view) -> loads metrics & trace, hides budget button
    const viewRender = renderWithAuth(<AiOpsDashboard />, ['ai:ops:view'], http);
    await waitFor(() => expect(screen.getByText(/¥420\.00/)).toBeDefined());
    expect(screen.queryByRole('button', { name: /配置预算熔断/ })).toBeNull();

    // Open trace detail modal
    fireEvent.click(screen.getByRole('button', { name: /瀑布流/ }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
    fireEvent.keyDown(document, { key: 'Escape' });
    viewRender.unmount();

    // 3. Manage (ai:ops:view + ai:quota:manage) -> opens budget modal, validates inline error, saves
    const failPutHttp = createOpsHttp({
      put: vi.fn(async () => {
        throw new Error('预算接口异常');
      }),
    });
    renderWithAuth(<AiOpsDashboard />, ['ai:ops:view', 'ai:quota:manage'], failPutHttp);
    await waitFor(() => expect(screen.getByRole('button', { name: /配置预算熔断/ })).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /配置预算熔断/ }));
    await waitFor(() => expect(screen.getByText('配置租户月度 AI 预算与硬熔断')).toBeDefined());

    const warnInput = screen.getByPlaceholderText('0.8') as HTMLInputElement;
    fireEvent.change(warnInput, { target: { value: '1.5' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());

    fireEvent.change(warnInput, { target: { value: '0.85' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(screen.getByText('预算接口异常')).toBeDefined());
  });

  it('AiSharedSessionViewer renders snapshot, handles expired token, and responds to prop token changes', async () => {
    const http = createOpsHttp();
    const onNav = vi.fn();
    const { rerender } = renderWithAuth(<AiSharedSessionViewer token="" />, [], http, onNav);
    await waitFor(() => expect(screen.getByText('无效的分享链接令牌')).toBeDefined());

    rerender(
      <AiAdminProvider
        auth={{ user: { id: 'u1' }, hasPermission: () => true }}
        httpClient={http}
        onNavigate={onNav}
      >
        <AiSharedSessionViewer token="valid-tok" />
      </AiAdminProvider>,
    );
    await waitFor(() => expect(screen.getByText('审批分析会话快照')).toBeDefined());
    expect(screen.getByText('请汇总待办')).toBeDefined();

    rerender(
      <AiAdminProvider
        auth={{ user: { id: 'u1' }, hasPermission: () => true }}
        httpClient={http}
        onNavigate={onNav}
      >
        <AiSharedSessionViewer token="expired" />
      </AiAdminProvider>,
    );
    await waitFor(() => expect(screen.getByText('分享链接不存在、已过期或已被撤销')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /返回工作台/ }));
    expect(onNav).toHaveBeenCalledWith('/');
  });

  it('AiAdminConsole filters tabs by permissions and supports tab switching', async () => {
    const http = createOpsHttp();
    const onTabChange = vi.fn();
    renderWithAuth(
      <AiAdminConsole activeTab="ops" onTabChange={onTabChange} />,
      ['ai:ops:view', 'ai:audit:view'],
      http,
    );

    await waitFor(() => expect(screen.getByText(/¥420\.00/)).toBeDefined());
    expect(screen.queryByRole('button', { name: /模型供应商/ })).toBeNull();
    const auditBtn = screen.getByRole('button', { name: /审计|Audit/i });
    fireEvent.click(auditBtn);
    expect(onTabChange).toHaveBeenCalledWith('audit');
  });
});
