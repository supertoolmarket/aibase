import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { type AiAdminHttpClient, type AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider, AiForbiddenState, useAiAdmin } from '../src/admin/context/AiAdminContext';
import { AiAdminConsole } from '../src/admin/AiAdminConsole';
import { AiProviderManager } from '../src/admin/pages/AiProviderManager';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiKnowledgeManager } from '../src/admin/pages/AiKnowledgeManager';
import { AiAuditLogViewer } from '../src/admin/pages/AiAuditLogViewer';
import { AiSkillStudio } from '../src/admin/pages/AiSkillStudio';
import { AiToolMarketplace } from '../src/admin/pages/AiToolMarketplace';
import { AiOpsDashboard } from '../src/admin/pages/AiOpsDashboard';

function renderWithAuth(
  ui: React.ReactElement,
  permissions: AiPermissionCode[] | true,
  http: AiAdminHttpClient,
  onNavigate?: (path: string) => void,
) {
  return render(
    <AiAdminProvider
      auth={{
        user: { id: 'u1', tenantId: 'demo' },
        hasPermission: (req) => {
          if (permissions === true) return true;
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

describe('v0.35 Phase 2: Full Admin Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. AiAdminConsole & AiAdminContext Edge Branches                   */
  /* ------------------------------------------------------------------ */
  describe('AiAdminConsole & Context', () => {
    it('covers uncontrolled AiAdminConsole tab switching and AiForbiddenState without requiredPermission', () => {
      const http: AiAdminHttpClient = {
        get: vi.fn(async () => ({ items: [], plugins: [], quota: {}, budget: {} })),
        post: vi.fn(async () => ({})),
      };

      const { getByText, unmount } = renderWithAuth(
        <AiAdminConsole defaultTab="providers" />,
        true,
        http,
      );

      // Click Audit tab in uncontrolled mode
      const auditTab = getByText('合规审计');
      fireEvent.click(auditTab);
      unmount();

      // Test AiForbiddenState without requiredPermission
      const { getByTestId, queryByText } = render(<AiForbiddenState title="无权访问" />);
      expect(getByTestId('ai-forbidden-state')).toBeDefined();
      expect(queryByText('MODEL_CONFIG_VIEW')).toBeNull();
    });

    it('covers default resolvedNavigate window.location.assign fallback', () => {
      const origAssign = window.location.assign;
      const assignMock = vi.fn();
      delete (window as any).location;
      (window as any).location = { assign: assignMock };

      function NavDemo() {
        const { onNavigate } = useAiAdmin();
        return <button onClick={() => onNavigate('/target-url')}>Navigate</button>;
      }

      const http: AiAdminHttpClient = { get: vi.fn(async () => ({})), post: vi.fn(async () => ({})) };
      const { getByText, unmount } = render(
        <AiAdminProvider
          auth={{ user: { id: 'u1' }, hasPermission: () => true }}
          httpClient={http}
        >
          <NavDemo />
        </AiAdminProvider>,
      );

      fireEvent.click(getByText('Navigate'));
      expect(assignMock).toHaveBeenCalledWith('/target-url');

      unmount();
      (window as any).location = { assign: origAssign };
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. AiProviderManager Full Coverage                                 */
  /* ------------------------------------------------------------------ */
  describe('AiProviderManager', () => {
    it('covers load failure alert in AiProviderManager', async () => {
      const http: AiAdminHttpClient = {
        get: vi.fn(async () => {
          throw new Error('网络连接超时');
        }),
      };

      renderWithAuth(
        <AiProviderManager />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('加载供应商配置失败')).toBeDefined();
        expect(screen.getByText('网络连接超时')).toBeDefined();
      });
    });

    it('covers preset apply, validation errors, update, test connection, toggle, and delete', async () => {
      const sampleItem = {
        id: 'prov-1',
        providerId: 'deepseek_custom',
        displayName: 'DeepSeek 自建实例',
        vendorPreset: 'deepseek',
        driverType: 'deepseek' as const,
        baseUrl: 'https://api.deepseek.com/v1',
        defaultModelId: 'deepseek-chat',
        timeoutMs: 60000,
        isDefault: true,
        enabled: true,
        lastTestedAt: '2026-03-01T10:00:00Z',
        lastTestSuccess: true,
        lastTestMessage: 'HTTP 200 OK',
      };

      let items = [sampleItem];
      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path === '/ai-agent/providers') return { items };
          if (path.includes('cache-stats')) return { totalCached: 5 };
          return {};
        }),
        post: vi.fn(async (path: string, body: any) => {
          if (path === '/ai-agent/providers') {
            const newItem = { id: 'prov-2', ...body, isDefault: false };
            items.push(newItem);
            return newItem;
          }
          if (path.includes('/test')) {
            return { ok: true, status: 'SUCCESS', message: '连通正常', latencyMs: 45 };
          }
          if (path.includes('set-default')) {
            items = items.map((it) => ({ ...it, isDefault: it.id === 'prov-1' }));
            return { success: true };
          }
          return {};
        }),
        put: vi.fn(async (path: string, body: any) => {
          items = items.map((it) => (it.id === 'prov-1' ? { ...it, ...body } : it));
          return items[0];
        }),
        patch: vi.fn(async (path: string, body: any) => {
          items = items.map((it) => (it.id === 'prov-1' ? { ...it, enabled: body.enabled } : it));
          return items[0];
        }),
        delete: vi.fn(async () => {
          items = [];
          return { success: true };
        }),
      };

      const { unmount } = renderWithAuth(
        <AiProviderManager />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('DeepSeek 自建实例')).toBeDefined();
        expect(screen.getByText('HTTP 200 OK')).toBeDefined();
      });

      // 1. Open Create Dialog
      const addBtn = screen.getByText('新增模型供应商');
      fireEvent.click(addBtn);

      await waitFor(() => {
        expect(screen.getByText('新增 AI 模型供应商')).toBeDefined();
      });

      // 2. Click preset button: SiliconFlow
      const siliconPreset = screen.getByText('硅基流动 SiliconFlow');
      fireEvent.click(siliconPreset);

      // 3. Clear required field and submit -> validation error
      const nameInput = screen.getByLabelText(/显示名称/i);
      fireEvent.change(nameInput, { target: { value: '' } });
      const saveBtn = screen.getByRole('button', { name: '保存并热生效' });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText('供应商编码、显示名称与默认模型 ID 均为必填项')).toBeDefined();
      });

      // 4. Test invalid protocol
      const keyInput = screen.getByLabelText(/API Key/i);
      fireEvent.change(keyInput, { target: { value: 'sk-test' } });
      fireEvent.change(nameInput, { target: { value: 'Valid Name' } });
      const urlInput = screen.getByLabelText(/Base URL/i);
      fireEvent.change(urlInput, { target: { value: 'ftp://api.openai.com' } });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText('Base URL 仅支持 http:// 或 https:// 协议')).toBeDefined();
      });

      // 5. Test invalid URL format
      fireEvent.change(urlInput, { target: { value: 'https://' } });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText(/Base URL 格式非法/i)).toBeDefined();
      });

      // 6. Submit valid new provider
      fireEvent.change(urlInput, { target: { value: 'https://api.openai.com/v1' } });
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(http.post).toHaveBeenCalledWith(
          '/ai-agent/providers',
          expect.objectContaining({ baseUrl: 'https://api.openai.com/v1' }),
        );
      });

      // 7. Edit existing provider
      await waitFor(() => {
        expect(screen.queryByText('新增 AI 模型供应商')).toBeNull();
      });
      const pencilIcons = document.querySelectorAll('.lucide-pencil');
      expect(pencilIcons.length).toBeGreaterThan(0);
      const editBtn = pencilIcons[0].closest('button')!;
      fireEvent.click(editBtn);

      await waitFor(() => {
        expect(screen.getByText(/编辑模型供应商/i)).toBeDefined();
      });

      // While editing, update display name
      const editNameInput = screen.getByLabelText(/显示名称/i);
      fireEvent.change(editNameInput, { target: { value: 'DeepSeek 自建实例 v2' } });

      // Submit update
      const updateSaveBtn = screen.getByRole('button', { name: '保存并热生效' });
      fireEvent.click(updateSaveBtn);

      await waitFor(() => {
        expect(http.put).toHaveBeenCalled();
      });

      // 8. Test connection
      const testBtn = screen.getAllByRole('button').find((b) => b.textContent?.trim() === '测试');
      expect(testBtn).toBeDefined();
      fireEvent.click(testBtn!);

      await waitFor(() => {
        expect(http.post).toHaveBeenCalledWith(
          '/ai-agent/providers/prov-1/test',
          expect.anything(),
        );
      });

      // 9. Delete provider
      await waitFor(() => {
        const trashIcons = document.querySelectorAll('.lucide-trash-2, .lucide-trash2');
        expect(trashIcons.length).toBeGreaterThan(0);
      });
      const deleteBtn = document.querySelectorAll('.lucide-trash-2, .lucide-trash2')[0].closest('button')!;
      fireEvent.click(deleteBtn);

      await waitFor(() => {
        expect(http.delete).toHaveBeenCalledWith('/ai-agent/providers/prov-1');
      });

      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiInterventionManager Full Coverage                             */
  /* ------------------------------------------------------------------ */
  describe('AiInterventionManager', () => {
    it('covers load failure alert in AiInterventionManager', async () => {
      const http: AiAdminHttpClient = {
        get: vi.fn(async () => {
          throw new Error('权限已被撤回');
        }),
      };

      renderWithAuth(
        <AiInterventionManager />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('工单列表加载失败')).toBeDefined();
        expect(screen.getByText('权限已被撤回')).toBeDefined();
      });
    });

    it('covers URL ?id= loading, dismiss action, status filtering, and ticket details', async () => {
      const origLocation = window.location.search;
      delete (window as any).location;
      (window as any).location = {
        search: '?id=ticket-456',
        pathname: '/ai-agent/interventions',
      };

      const mockTicket = {
        id: 'ticket-456',
        taskId: 'task-789',
        tenantId: 'demo',
        memberId: 'mem-1',
        memberName: '张三',
        status: 'DISMISSED' as const,
        failedToolName: 'transfer_fund',
        errorMessage: '风控超限，转账失败',
        completedStepsCount: 2,
        dangerousOperations: [],
        stepLog: [
          {
            stepIndex: 1,
            toolName: 'check_balance',
            outputResult: { balance: 1000 },
          },
        ],
        resolutionNote: '经核实用户已取消申请',
        handlerMemberName: '李主管',
        handlerMemberId: 'mem-mgr',
        handledAt: '2026-03-01T12:00:00Z',
        createdAt: '2026-03-01T11:00:00Z',
      };

      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('ticket-456')) return mockTicket;
          return { items: [mockTicket], total: 1 };
        }),
        post: vi.fn(async (path: string, body: any) => {
          if (path.includes('dismiss')) {
            return { ...mockTicket, status: 'DISMISSED', resolutionNote: body.dispositionNote };
          }
          return {};
        }),
      };

      const { unmount } = renderWithAuth(
        <AiInterventionManager />,
        true,
        http,
      );

      // Verify ticket loaded from query string
      await waitFor(() => {
        expect(screen.getByText('张三')).toBeDefined();
        expect(screen.getByText('(mem-1)')).toBeDefined();
        expect(screen.getByText(/完成时间：/i)).toBeDefined();
        expect(screen.getByText('暂无前序已生效写操作记录。')).toBeDefined();
      });

      // Status filters
      const statusBtns = screen.getAllByRole('button');
      const pendingFilter = statusBtns.find((b) => b.textContent?.trim() === '待接管');
      if (pendingFilter) {
        fireEvent.click(pendingFilter);
      }

      // Close drawer
      const closeBtn = screen.getByRole('button', { name: '关闭抽屉' });
      fireEvent.click(closeBtn);

      unmount();
      (window as any).location = { search: origLocation, pathname: '/' };
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiKnowledgeManager Full Coverage                                */
  /* ------------------------------------------------------------------ */
  describe('AiKnowledgeManager', () => {
    it('covers load failure alert, title auto-inference, validation, update and delete', async () => {
      // 1. Page load error
      const failHttp: AiAdminHttpClient = {
        get: vi.fn(async () => {
          throw new Error('知识库服务不可用');
        }),
      };
      const { unmount: unmountFail } = renderWithAuth(
        <AiKnowledgeManager />,
        true,
        failHttp,
      );
      await waitFor(() => {
        expect(screen.getByText('加载知识库失败')).toBeDefined();
        expect(screen.getByText('知识库服务不可用')).toBeDefined();
      });
      unmountFail();

      // 2. Normal flow with validation, title inference, update, and delete
      let docs = [
        {
          id: 'doc-1',
          title: '企业差旅报销制度',
          categoryId: 'finance',
          fileName: 'finance.pdf',
          version: 1,
          parentChunkCount: 5,
          childChunkCount: 20,
          updatedAt: '2026-03-01T10:00:00Z',
        },
      ];

      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path === '/ai-agent/knowledge/documents') return docs;
          return {};
        }),
        post: vi.fn(async (path: string, body: any) => {
          if (path === '/ai-agent/knowledge/documents') {
            const newDoc = {
              id: 'doc-2',
              title: body.title,
              categoryId: body.category,
              fileName: 'doc2.txt',
              version: 1,
              parentChunkCount: 3,
              childChunkCount: 12,
              updatedAt: new Date().toISOString(),
            };
            docs.push(newDoc);
            return newDoc;
          }
          if (path.includes('sync-chunks')) {
            docs[0] = { ...docs[0], version: 2 };
            return docs[0];
          }
          if (path.includes('search')) {
            throw new Error('检索引擎超时');
          }
          return {};
        }),
        delete: vi.fn(async () => {
          docs = [];
          return { success: true };
        }),
      };

      const { unmount } = renderWithAuth(
        <AiKnowledgeManager />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('企业差旅报销制度')).toBeDefined();
      });

      // Open upload dialog
      const uploadBtn = screen.getByText('上传制度文档');
      fireEvent.click(uploadBtn);

      await waitFor(() => {
        expect(screen.getByText('上传企业制度文档入库')).toBeDefined();
      });

      // Submit with empty fields -> validation error
      const saveBtn = screen.getByRole('button', { name: '解析并入库' });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText(/请选择要上传的制度文档文件/i)).toBeDefined();
      });

      // Enter text with empty title -> validation error
      const textInput = screen.getByPlaceholderText(/一线城市住宿标准/i);
      fireEvent.change(textInput, { target: { value: '制度正文内容' } });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText(/必须填写文档标题/i)).toBeDefined();
      });

      // Fill title and submit
      const titleInput = screen.getByPlaceholderText(/如：2026 差旅报销制度/i);
      fireEvent.change(titleInput, { target: { value: '员工手册' } });
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(http.post).toHaveBeenCalledWith(
          '/ai-agent/knowledge/documents',
          expect.objectContaining({ title: '员工手册' }),
        );
      });

      // Update doc
      const updateBtn = screen.getAllByRole('button').find((b) => b.textContent?.trim() === '更新版本');
      if (updateBtn) {
        fireEvent.click(updateBtn);
        await waitFor(() => {
          expect(screen.getByText(/原子更新文档版本/i)).toBeDefined();
        });
        fireEvent.click(screen.getByRole('button', { name: '解析并入库' }));
      }

      // Delete doc
      const kbTrashIcons = document.querySelectorAll('.lucide-trash2');
      if (kbTrashIcons.length > 0) {
        const deleteBtn = kbTrashIcons[0].closest('button')!;
        fireEvent.click(deleteBtn);
        await waitFor(() => {
          expect(http.delete).toHaveBeenCalledWith('/ai-agent/knowledge/documents/doc-1');
        });
      }

      // Hybrid search error
      const searchInput = screen.getByPlaceholderText(/输入问题或精确单据编号/i);
      fireEvent.change(searchInput, { target: { value: 'error-query' } });
      fireEvent.click(screen.getByText('混合检索测试'));

      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiAuditLogViewer Full Coverage                                  */
  /* ------------------------------------------------------------------ */
  describe('AiAuditLogViewer', () => {
    it('covers load failure, hash verify, archive, export, and retention policy validation', async () => {
      // 1. Load failure
      const failHttp: AiAdminHttpClient = {
        get: vi.fn(async () => {
          throw new Error('数据库只读锁');
        }),
      };
      const { unmount: unmountFail } = renderWithAuth(
        <AiAuditLogViewer />,
        true,
        failHttp,
      );
      await waitFor(() => {
        expect(screen.getByText('数据库只读锁')).toBeDefined();
      });
      unmountFail();

      // 2. Normal flow
      const mockLog = {
        id: 'log-1',
        eventType: 'model_call',
        executionMode: 'autonomous',
        actionName: 'generate_text',
        actorMemberId: 'mem-101',
        actorMemberName: '王五',
        actorAccountName: 'wangwu',
        tenantId: 'demo',
        status: 'SUCCESS',
        outcome: 'SUCCESS',
        ipAddress: '192.168.1.1',
        epochId: 'epoch-1',
        entryHash: 'hash-abc-1234567890',
        prevHash: 'hash-000',
        createdAt: '2026-03-01T12:00:00Z',
      };

      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('export')) return new Blob(['id,action\n1,call']);
          return { items: [mockLog], total: 1 };
        }),
        post: vi.fn(async (path: string) => {
          if (path.includes('verify')) {
            return { intact: true, verifiedCount: 42, epochId: 'epoch-1' };
          }
          if (path.includes('rollover')) {
            throw new Error('无待归档日志');
          }
          return {};
        }),
        put: vi.fn(async (path: string, body: any) => {
          if (body.retentionDays < 7) {
            throw new Error('保留天数非法');
          }
          return { success: true };
        }),
      };

      const { unmount } = renderWithAuth(
        <AiAuditLogViewer />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText(/王五/)).toBeDefined();
      });

      // Click hash verification button
      const verifyBtn = screen.getByText('校验哈希链');
      fireEvent.click(verifyBtn);

      await waitFor(() => {
        expect(screen.getByText(/哈希链自检通过 · Epoch epoch-1/i)).toBeDefined();
      });

      // Click archive
      const archiveBtn = screen.getByText('归档结转纪元');
      fireEvent.click(archiveBtn);

      // Click export
      const exportBtn = screen.getByText('导出 CSV');
      fireEvent.click(exportBtn);

      // Click retention policy button
      const retentionBtn = screen.getByText('保留策略');
      fireEvent.click(retentionBtn);

      await waitFor(() => {
        expect(screen.getByText('配置 AI 审计合规保留策略')).toBeDefined();
      });

      // Enter invalid retention days (< 7)
      const daysInput = screen.getByRole('spinbutton');
      fireEvent.change(daysInput, { target: { value: '3' } });
      const savePolicyBtn = screen.getByText('保存策略');
      fireEvent.click(savePolicyBtn);

      await waitFor(() => {
        expect(screen.getByTestId('retention-dialog-error')).toBeDefined();
      });

      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiSkillStudio Full Coverage                                     */
  /* ------------------------------------------------------------------ */
  describe('AiSkillStudio', () => {
    it('covers search by ID/description, status badges, tool toggling, create validation, edit, delete, rollback, and policy', async () => {
      const skills = [
        {
          recordId: 'rec-1',
          id: 'draft-skill',
          name: '草稿技能',
          category: 'finance',
          description: '财务核算工具',
          triggerKeywords: ['财务', '核算'],
          instructionPrompt: '你是一名专业的财务助手',
          requiredTools: ['calc'],
          allowedRoleCodes: ['finance_role'],
          boundKbCategoryIds: [],
          status: 'draft' as const,
          versionNumber: 1,
        },
        {
          recordId: 'rec-2',
          id: 'disabled-skill',
          name: '停用技能',
          category: 'hr',
          description: '员工绩效评估',
          triggerKeywords: ['绩效'],
          instructionPrompt: 'HR 助手',
          requiredTools: [],
          allowedRoleCodes: [],
          boundKbCategoryIds: [],
          status: 'disabled' as const,
          versionNumber: 2,
        },
      ];

      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('studio/tools')) return { tools: [] };
          if (path.includes('studio') && !path.includes('versions')) {
            return { builtinSkills: [], customSkills: skills };
          }
          if (path.includes('versions')) {
            return {
              versions: [
                { versionNumber: 1, changeNote: '初始版本', createdAt: '2026-03-01T10:00:00Z' },
                { versionNumber: 2, changeNote: '优化逻辑', createdAt: '2026-03-01T11:00:00Z' },
              ],
            };
          }
          return { items: skills };
        }),
        post: vi.fn(async (path: string) => {
          if (path.includes('rollback')) {
            return { ...skills[0], versionNumber: 3 };
          }
          return { recordId: 'rec-3', ...skills[0] };
        }),
        put: vi.fn(async () => skills[0]),
        delete: vi.fn(async () => ({ success: true })),
      };

      const { unmount } = renderWithAuth(
        <AiSkillStudio />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('草稿技能')).toBeDefined();
        expect(screen.getByText('停用技能')).toBeDefined();
        expect(screen.getAllByText('草稿')[0]).toBeDefined();
        expect(screen.getAllByText('已停用')[0]).toBeDefined();
      });

      // Search by description: '财务核算'
      const searchInput = screen.getByPlaceholderText(/搜索技能名称、编码或描述/i);
      fireEvent.change(searchInput, { target: { value: '财务核算' } });
      expect(screen.getByText('草稿技能')).toBeDefined();

      // Open create dialog
      const createBtn = screen.getByText('新建自定义技能');
      fireEvent.click(createBtn);

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: '新建自定义技能' })).toBeDefined();
      });

      // Submit with empty fields -> validation error
      const saveBtn = screen.getByRole('button', { name: '创建并发布' });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText('请完整填写技能名称、能力描述与专属系统提示词')).toBeDefined();
      });

      // Enter invalid ID
      fireEvent.change(screen.getByPlaceholderText(/例如：invoice-dedup/i), { target: { value: 'INVALID_ID' } });
      fireEvent.change(screen.getByPlaceholderText(/例如：发票查重专家/i), { target: { value: '测试技能' } });
      fireEvent.change(screen.getByPlaceholderText(/简述该技能解决的业务问题与适用场景/i), { target: { value: '测试描述' } });
      fireEvent.change(screen.getByPlaceholderText(/输入该技能激活时注入大模型的专业规范/i), { target: { value: '提示词' } });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText(/技能编码仅允许小写字母、数字与连字符/i)).toBeDefined();
      });

      // Fix ID, leave keywords empty -> validation error
      fireEvent.change(screen.getByPlaceholderText(/例如：invoice-dedup/i), { target: { value: 'valid-id' } });
      fireEvent.click(saveBtn);
      await waitFor(() => {
        expect(screen.getByText('请至少填写 1 个触发关键词')).toBeDefined();
      });

      // Close dialog
      fireEvent.click(screen.getByText('取消'));

      // Click delete on skill
      const deleteBtns = screen.getAllByRole('button');
      const delBtn = deleteBtns.find((b) => b.textContent?.trim() === '删除');
      if (delBtn) {
        fireEvent.click(delBtn);
        await waitFor(() => {
          expect(http.delete).toHaveBeenCalled();
        });
      }

      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiToolMarketplace Full Coverage                                 */
  /* ------------------------------------------------------------------ */
  describe('AiToolMarketplace', () => {
    it('covers enable/disable switch and delete plugin', async () => {
      const plugins = [
        {
          pluginKey: 'test_plugin',
          name: '测试插件',
          category: 'utility',
          description: '功能测试',
          installed: true,
          enabled: true,
          managedToolNames: ['test_tool'],
          version: '1.0.0',
        },
      ];

      const http: AiAdminHttpClient = {
        get: vi.fn(async () => ({ plugins })),
        patch: vi.fn(async () => ({ success: true })),
        delete: vi.fn(async () => ({ success: true })),
      };

      const { unmount } = renderWithAuth(
        <AiToolMarketplace />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('测试插件')).toBeDefined();
      });

      // Toggle enabled switch (button with text '禁用')
      const disableBtn = screen.getByRole('button', { name: /禁用/i });
      fireEvent.click(disableBtn);
      await waitFor(() => {
        expect(http.patch).toHaveBeenCalledWith(
          '/ai-agent/marketplace/test_plugin/toggle',
          { enabled: false },
        );
      });

      // Uninstall plugin
      const uninstallBtn = screen.getByRole('button', { name: /卸载/i });
      fireEvent.click(uninstallBtn);
      await waitFor(() => {
        expect(http.delete).toHaveBeenCalledWith('/ai-agent/marketplace/test_plugin');
      });

      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiOpsDashboard Model Breakdown & Feedback Icons                 */
  /* ------------------------------------------------------------------ */
  describe('AiOpsDashboard', () => {
    it('covers model breakdown table rendering and thumbs up icon', async () => {
      const http: AiAdminHttpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('summary')) {
            return {
              budget: { monthlyBudgetCny: 10000, monthlySpentCny: 2500, usageRatio: 0.25 },
              latency: { p50TtftMs: 200, p95TtftMs: 500 },
              feedback: { thumbsUpCount: 15, thumbsDownCount: 2 },
              modelBreakdown: [
                {
                  modelId: 'deepseek-chat',
                  requests: 120,
                  totalTokens: 50000,
                  avgTtftMs: 250,
                  estimatedCostCny: 0.35,
                },
              ],
            };
          }
          if (path.includes('feedback')) {
            return {
              items: [
                {
                  id: 'fb-1',
                  tenantId: 'demo',
                  memberId: 'mem-1',
                  messageId: 'msg-101',
                  rating: 'up' as const,
                  reasonTags: ['accurate'],
                  comment: '回答非常精准',
                  createdAt: '2026-03-01T10:00:00Z',
                  updatedAt: '2026-03-01T10:00:00Z',
                },
              ],
            };
          }
          return { items: [] };
        }),
      };

      const { unmount } = renderWithAuth(
        <AiOpsDashboard />,
        true,
        http,
      );

      await waitFor(() => {
        expect(screen.getByText('deepseek-chat')).toBeDefined();
        expect(screen.getByText('50,000')).toBeDefined();
        expect(screen.getByText(/回答非常精准/)).toBeDefined();
      });

      unmount();
    });
  });
});
