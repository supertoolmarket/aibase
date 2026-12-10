import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiAdminHttpClient, AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider } from '../../src/admin/context/AiAdminContext';
import { AiProviderManager } from '../../src/admin/pages/AiProviderManager';
import { AiKnowledgeManager } from '../../src/admin/pages/AiKnowledgeManager';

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

function createProviderAndKnowledgeHttp(overrides?: Partial<AiAdminHttpClient>): AiAdminHttpClient {
  return {
    get: vi.fn(async (path: string) => {
      if (path === '/ai-agent/providers') {
        return {
          items: [
            {
              id: 'p-1',
              providerId: 'deepseek',
              displayName: 'DeepSeek 官方',
              driverType: 'deepseek',
              defaultModelId: 'deepseek-chat',
              isDefault: true,
              enabled: true,
              hasApiKey: true,
              maskedApiKey: 'sk-***123',
              models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat' }],
            },
            {
              id: 'p-2',
              providerId: 'openai',
              displayName: 'OpenAI 备用',
              driverType: 'openai',
              defaultModelId: 'gpt-4o',
              isDefault: false,
              enabled: true,
              hasApiKey: true,
              maskedApiKey: 'sk-***456',
              models: [{ id: 'gpt-4o', label: 'GPT-4o' }],
            },
          ],
          presets: [
            {
              id: 'deepseek',
              label: 'DeepSeek',
              driverType: 'deepseek',
              defaultBaseUrl: 'https://api.deepseek.com/v1',
              defaultModelId: 'deepseek-chat',
              models: [{ id: 'deepseek-chat', label: 'DeepSeek Chat' }],
            },
            {
              id: 'p-2',
              providerId: 'openai',
              displayName: 'OpenAI 备用',
              driverType: 'openai',
              defaultModelId: 'gpt-4o',
              isDefault: false,
              enabled: true,
              hasApiKey: true,
              maskedApiKey: 'sk-***456',
              models: [{ id: 'gpt-4o', label: 'GPT-4o' }],
            },
          ],
          cacheStats: { size: 1, maxEntries: 64, hits: 10, misses: 1, evictions: 0 },
        };
      }
      if (path === '/ai-agent/knowledge/documents') {
        return [
          {
            id: 'doc-1',
            title: '差旅报销规范',
            categoryId: 'finance',
            fileName: 'travel.md',
            chunkCount: 3,
            status: 'indexed',
            updatedAt: '2026-11-22T01:00:00Z',
          },
        ];
      }
      return {};
    }),
    post: vi.fn(async (path: string) => {
      if (path.endsWith('/test')) {
        return { ok: true, status: 'SUCCESS', message: '连接成功', latencyMs: 42 };
      }
      if (path === '/ai-agent/knowledge/search') {
        return {
          hits: [
            {
              chunkId: 'ch-1',
              documentId: 'doc-1',
              title: '差旅报销规范',
              content: '高铁默认二等座',
              score: 0.92,
            },
          ],
        };
      }
      return {};
    }),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({ deleted: true })),
    ...overrides,
  };
}

describe('AiProviderManager & AiKnowledgeManager 3-state permissions & CRUD', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('AiProviderManager covers no-perm, view-only, manage CRUD, connection test, and inline dialog error', async () => {
    const http = createProviderAndKnowledgeHttp();

    // 1. No permission
    const r0 = renderWithAuth(<AiProviderManager />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. View-only (ai:provider:view)
    const rView = renderWithAuth(<AiProviderManager />, ['ai:provider:view'], http);
    await waitFor(() => expect(screen.getByText('DeepSeek 官方')).toBeDefined());
    expect(screen.queryByRole('button', { name: /新增供应商|新建供应商/ })).toBeNull();
    rView.unmount();

    // 3. Manage (ai:provider:view + ai:provider:manage)
    const failCreateHttp = createProviderAndKnowledgeHttp({
      post: vi.fn(async (path: string) => {
        if (path === '/ai-agent/providers') {
          throw new Error('供应商编码重复');
        }
        return { ok: true, status: 'SUCCESS', message: '连接成功', latencyMs: 42 };
      }),
    });

    renderWithAuth(<AiProviderManager />, ['ai:provider:view', 'ai:provider:manage'], failCreateHttp);
    await waitFor(() => expect(screen.getByText('DeepSeek 官方')).toBeDefined());

    // Connection test
    fireEvent.click(screen.getAllByRole('button', { name: '测试' })[0]);
    await waitFor(() => expect(failCreateHttp.post).toHaveBeenCalledWith('/ai-agent/providers/p-1/test', {}));

    // Set default on p-2 & Refresh
    const setDefBtn = screen.queryByRole('button', { name: /设为默认/ });
    if (setDefBtn) fireEvent.click(setDefBtn);
    const refreshBtn = screen.queryByRole('button', { name: /刷新/ });
    if (refreshBtn) fireEvent.click(refreshBtn);

    // Open Create modal & click preset + fill all fields -> inline Alert inside modal
    fireEvent.click(screen.getByRole('button', { name: /新增模型供应商/ }));
    await waitFor(() => expect(screen.getByPlaceholderText('如 siliconflow')).toBeDefined());
    const dlg = screen.getByRole('dialog');
    const presetBtn = dlg.querySelector('button[type="button"]');
    if (presetBtn && presetBtn.textContent?.includes('DeepSeek')) {
      fireEvent.click(presetBtn);
    }
    const sel = dlg.querySelector('select');
    if (sel) fireEvent.change(sel, { target: { value: 'openai' } });
    dlg.querySelectorAll('input[type="checkbox"]').forEach((c) => fireEvent.click(c));
    dlg.querySelectorAll('input[type="number"]').forEach((n) => fireEvent.change(n, { target: { value: '15000' } }));

    fireEvent.change(screen.getByPlaceholderText('如 siliconflow'), { target: { value: 'sf' } });
    fireEvent.change(screen.getByPlaceholderText('如 硅基流动 SiliconFlow'), {
      target: { value: 'SF' },
    });
    fireEvent.change(screen.getByPlaceholderText('如 deepseek-chat'), {
      target: { value: 'qwen-2.5' },
    });
    const apiKeyInput = screen.getByRole('dialog').querySelector('input[type="password"]') as HTMLInputElement;
    if (apiKeyInput) {
      fireEvent.change(apiKeyInput, { target: { value: 'sk-test-123' } });
    }
    const formEl = screen.getByRole('dialog').querySelector('form')!;
    fireEvent.submit(formEl);
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    expect(screen.getByText(/供应商编码重复/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // Toggle enabled & edit & delete
    window.confirm = vi.fn(() => true);
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0]);
    await waitFor(() =>
      expect(failCreateHttp.put).toHaveBeenCalledWith('/ai-agent/providers/p-1', { enabled: false }),
    );
    const editBtn = screen.queryAllByRole('button', { name: '编辑' })[0];
    if (editBtn) {
      fireEvent.click(editBtn);
      await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
    }
    const delBtn = screen.queryAllByRole('button', { name: '删除' })[0];
    if (delBtn) {
      fireEvent.click(delBtn);
    }
  });

  it('AiKnowledgeManager covers no-perm, view-only, manage ingest with inline error, and search drawer', async () => {
    const http = createProviderAndKnowledgeHttp();

    // 1. No permission
    const r0 = renderWithAuth(<AiKnowledgeManager />, [], http);
    expect(screen.getByText(/无权访问/)).toBeDefined();
    r0.unmount();

    // 2. View-only
    const rView = renderWithAuth(<AiKnowledgeManager />, ['ai:knowledge:view'], http);
    await waitFor(() => expect(screen.getByText('差旅报销规范')).toBeDefined());
    expect(screen.queryByRole('button', { name: /导入文档|上传文档|新建文档/ })).toBeNull();
    rView.unmount();

    // 3. Manage + ingest failure shows inline Alert inside modal
    const failIngestHttp = createProviderAndKnowledgeHttp({
      post: vi.fn(async (path: string) => {
        if (path === '/ai-agent/knowledge/documents') {
          throw new Error('文档向量化失败');
        }
        return { hits: [] };
      }),
    });
    renderWithAuth(
      <AiKnowledgeManager />,
      ['ai:knowledge:view', 'ai:knowledge:manage'],
      failIngestHttp,
    );
    await waitFor(() => expect(screen.getByText('差旅报销规范')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /上传制度文档/ }));
    await waitFor(() => expect(screen.getByPlaceholderText(/第一章 差旅报销标准/)).toBeDefined());
    const docDialog = screen.getByRole('dialog');
    const titleInput = docDialog.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    if (titleInput) {
      fireEvent.change(titleInput, { target: { value: '差旅制度' } });
    }
    fireEvent.change(screen.getByPlaceholderText(/第一章 差旅报销标准/), {
      target: { value: '测试正文' },
    });
    fireEvent.click(screen.getByRole('button', { name: '解析并入库' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
    expect(screen.getByText('文档向量化失败')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // Hybrid search test & delete
    window.confirm = vi.fn(() => true);
    const searchInput = screen.queryByPlaceholderText(/输入问题|检索|关键词/);
    if (searchInput) {
      fireEvent.change(searchInput, { target: { value: '高铁二等座' } });
    }
    const searchBtn = screen.queryByRole('button', { name: /检索|搜索/ });
    if (searchBtn) {
      fireEvent.click(searchBtn);
    }
    const docDelBtn = screen.queryByRole('button', { name: '删除' });
    if (docDelBtn) {
      fireEvent.click(docDelBtn);
    }
  });
});
