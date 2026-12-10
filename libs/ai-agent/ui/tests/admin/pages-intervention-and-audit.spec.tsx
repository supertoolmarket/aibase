import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiAdminHttpClient, AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../../src/admin/context/AiAdminContext';
import { AiInterventionManager } from '../../src/admin/pages/AiInterventionManager';
import { AiAuditLogViewer } from '../../src/admin/pages/AiAuditLogViewer';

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

function createInterventionAndAuditHttp(overrides?: Partial<AiAdminHttpClient>): AiAdminHttpClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path === '/ai-agent/interventions' || path === '/ai-agent/interventions/tic-1') {
        const ticket = {
          id: 'tic-1',
          taskRunId: 'run-1',
          sessionId: 's-1',
          status: 'PENDING',
          failedStepIndex: 2,
          failedToolName: 'transfer_task',
          errorMessage: '审批人无权限',
          completedStepsSummary: [{ stepIndex: 1, toolName: 'check_budget', args: { id: 1 } }],
          createdAt: '2026-11-22T01:00:00Z',
        };
        if (path === '/ai-agent/interventions/tic-1') return ticket;
        return { items: [ticket], total: 1, page: 1, pageSize: 20 };
      }
      if (path === '/ai-agent/audit/logs') {
        return {
          items: [
            {
              id: 'log-1',
              epochId: 'ep-1',
              seqInEpoch: 1,
              eventType: 'tool_call',
              outcome: 'SUCCESS',
              toolName: 'todo_overview',
              actorName: '李笑',
              entryHash: 'hash1234567890',
              createdAt: '2026-11-22T01:00:00Z',
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        };
      }
      if (path === '/ai-agent/audit/epochs') {
        return [
          {
            id: 'ep-1',
            tenantId: 'demo',
            epochStart: '2026-11-01T00:00:00Z',
            genesisHash: '0000',
            latestHash: 'hash1234567890',
            recordCount: 1,
            status: 'ACTIVE',
          },
        ];
      }
      if (path === '/ai-agent/audit/retention') {
        return { retentionDays: 180, archiveBeforeDrop: true };
      }
      return {};
    }),
    post: vi.fn(async (path: string) => {
      if (path === '/ai-agent/audit/verify') {
        return { valid: true, totalChecked: 1, brokenAtSeq: null };
      }
      return {};
    }),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
    ...overrides,
  };
}

describe('AiInterventionManager & AiAuditLogViewer 3-state permissions & workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('AiInterventionManager enforces no-perm, view-only, and manage resolve with inline validation', async () => {
    const http = createInterventionAndAuditHttp();

    // 1. No permission
    const r0 = renderWithAuth(<AiInterventionManager />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. View-only (ai:intervention:view)
    const rView = renderWithAuth(<AiInterventionManager />, ['ai:intervention:view'], http);
    await waitFor(() => expect(screen.getByText('transfer_task')).toBeDefined());
    expect(screen.queryByRole('button', { name: /标记已接管|标记已处理|驳回/ })).toBeNull();
    rView.unmount();

    // 3. Manage (ai:intervention:view + ai:intervention:manage)
    const failResolveHttp = createInterventionAndAuditHttp({
      post: vi.fn(async () => {
        throw new Error('工单状态已变更');
      }),
    });
    renderWithAuth(
      <AiInterventionManager />,
      ['ai:intervention:view', 'ai:intervention:manage'],
      failResolveHttp,
    );
    await waitFor(() => expect(screen.getByText('transfer_task')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: '解决' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());

    const noteInput = screen.getByRole('dialog').querySelector('textarea, input') as HTMLInputElement;
    fireEvent.change(noteInput, { target: { value: '已人工介入完成' } });
    fireEvent.click(screen.getByRole('button', { name: /确认|提交/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    expect(screen.getByText('工单状态已变更')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // Open detail drawer
    fireEvent.click(screen.getByRole('button', { name: '详细' }));
    await waitFor(() => expect(screen.getByText(/check_budget/)).toBeDefined());
  });

  it('AiAuditLogViewer enforces no-perm, view-only, export, and manage hash verify', async () => {
    const http = createInterventionAndAuditHttp();

    // 1. No permission
    const r0 = renderWithAuth(<AiAuditLogViewer />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. View-only (ai:audit:view) -> hides export & rollover
    const rView = renderWithAuth(<AiAuditLogViewer />, ['ai:audit:view'], http);
    await waitFor(() => expect(screen.getByText('todo_overview')).toBeDefined());
    expect(screen.queryByRole('button', { name: /导出 CSV/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /纪元轮转/ })).toBeNull();
    rView.unmount();

    // 3. Full audit permissions -> verify hash chain
    renderWithAuth(
      <AiAuditLogViewer />,
      ['ai:audit:view', 'ai:audit:export', 'ai:audit:manage'],
      http,
    );
    await waitFor(() => expect(screen.getByText('todo_overview')).toBeDefined());
    expect(screen.getByRole('button', { name: /导出 CSV/ })).toBeDefined();

    // Filter inputs, reset, query
    const selects = document.querySelectorAll('select');
    selects.forEach((sel) => {
      fireEvent.change(sel, { target: { value: sel.options[1]?.value || '' } });
    });
    const textInputs = document.querySelectorAll('input');
    textInputs.forEach((inp) => {
      fireEvent.change(inp, { target: { value: 'test' } });
    });
    const resetBtn = screen.queryByRole('button', { name: /重置|清空/ });
    if (resetBtn) fireEvent.click(resetBtn);
    const queryBtn = screen.queryByRole('button', { name: /查询|刷新/ });
    if (queryBtn) fireEvent.click(queryBtn);

    fireEvent.click(screen.getByRole('button', { name: /校验哈希链/ }));
    await waitFor(() => expect(http.post).toHaveBeenCalledWith('/ai-agent/audit/verify', expect.anything()));

    // Export CSV & JSON
    fireEvent.click(screen.getByRole('button', { name: /导出 CSV/ }));
    fireEvent.click(screen.getByRole('button', { name: /导出 JSON/ }));

    // Rollover & retention modal
    fireEvent.click(screen.getByRole('button', { name: /归档结转纪元/ }));
    await waitFor(() =>
      expect(http.post).toHaveBeenCalledWith('/ai-agent/audit/epochs/rollover', expect.anything()),
    );

    const retentionBtn = screen.queryByRole('button', { name: /留存策略|保留策略/ });
    if (retentionBtn) {
      fireEvent.click(retentionBtn);
      await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
      const dlg = screen.getByRole('dialog');
      const numInp = dlg.querySelector('input[type="number"], input');
      if (numInp) fireEvent.change(numInp, { target: { value: '365' } });
      const chkInp = dlg.querySelector('input[type="checkbox"]');
      if (chkInp) fireEvent.click(chkInp);
      fireEvent.submit(dlg.querySelector('form')!);
      const cancelBtn = screen.queryByRole('button', { name: '取消' });
      if (cancelBtn) fireEvent.click(cancelBtn);
      fireEvent.keyDown(document, { key: 'Escape' });
    }

    const detailBtn = screen.queryByRole('button', { name: /详情/ });
    if (detailBtn) {
      fireEvent.click(detailBtn);
    }
  });
});
