import { describe, it, expect, vi } from 'vitest';
import {
  createAiSecurityContext,
  BusinessException,
  ErrorCode,
  type AiSecurityContext,
} from '@supertoolmarket/ai-agent-core';
import {
  toAiStorageContext,
  throwMappedAdminError,
} from '../src/controllers/admin/admin-controller.utils';
import {
  AiRequirePermissions,
  AiBypassTransform,
  AiCurrentContext,
  AI_SECURITY_CONTEXT_REQUEST_KEY,
} from '../src/security/admin-auth/ai-permissions.decorator';
import { AiAttachmentController } from '../src/controllers/admin/ai-attachment.controller';
import { AiAuditController } from '../src/controllers/admin/ai-audit.controller';
import { AiInterventionController } from '../src/controllers/admin/ai-intervention.controller';
import { AiKnowledgeController } from '../src/controllers/admin/ai-knowledge.controller';
import { AiMcpServerController } from '../src/controllers/admin/ai-mcp-server.controller';
import { AiMcpController } from '../src/controllers/admin/ai-mcp.controller';
import { AiOpsController } from '../src/controllers/admin/ai-ops.controller';
import {
  AiSessionController,
  extractAutoTitle,
} from '../src/controllers/admin/ai-session.controller';
import { AiSkillController } from '../src/controllers/admin/ai-skill.controller';
import { AiQuotaController } from '../src/controllers/admin/ai-quota.controller';
import { AiToolMarketplaceController } from '../src/controllers/admin/ai-tool-marketplace.controller';
import { AiMemoryController } from '../src/controllers/admin/ai-memory.controller';
import { AiMemoryGovernanceController } from '../src/controllers/admin/ai-memory-governance.controller';
import { AiSessionGovernanceController } from '../src/controllers/admin/ai-session-governance.controller';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';

describe('v0.35 Phase 3: Admin Controllers & Auth Decorators Full Coverage', () => {
  const sec = createAiSecurityContext({
    tenantId: 'tenant-1',
    userId: 'user-1',
    metadata: { accountId: 'acc-1' },
    permissions: ['*'],
    isSuperAdmin: true,
    isPlatformOperator: true,
  });

  /* ------------------------------------------------------------------ */
  /* 1. admin-controller.utils.ts                                      */
  /* ------------------------------------------------------------------ */
  describe('admin-controller.utils', () => {
    it('toAiStorageContext converts security context or throws unauthorized', () => {
      expect(() => toAiStorageContext(undefined)).toThrowError(
        '缺少租户身份上下文，无法访问 AI 管理接口',
      );
      expect(() => toAiStorageContext({ tenantId: '' } as any)).toThrowError();

      const ctx1 = toAiStorageContext(sec);
      expect(ctx1.tenantId).toBe('tenant-1');
      expect(ctx1.memberId).toBe('user-1');
      expect(ctx1.accountId).toBe('acc-1');
      expect(ctx1.isPlatformOperator).toBe(true);

      const ctx2 = toAiStorageContext(
        createAiSecurityContext({
          tenantId: 't2',
          userId: 'u2',
          isSuperAdmin: false,
          isPlatformOperator: false,
        }),
      );
      expect(ctx2.accountId).toBe('u2');
      expect(ctx2.isPlatformOperator).toBe(false);
    });

    it('throwMappedAdminError throws corresponding BusinessException for each code', () => {
      expect(() => throwMappedAdminError('NOT_FOUND', 'not found')).toThrow(
        expect.objectContaining({ code: ErrorCode.NOT_FOUND }),
      );
      expect(() => throwMappedAdminError('FORBIDDEN', 'denied')).toThrow(
        expect.objectContaining({ code: ErrorCode.AI_PERMISSION_DENIED }),
      );
      expect(() => throwMappedAdminError('UNAUTHORIZED', 'unauth')).toThrow(
        expect.objectContaining({ code: ErrorCode.UNAUTHORIZED }),
      );
      expect(() => throwMappedAdminError('SERVICE_UNAVAILABLE', 'unavail')).toThrow(
        expect.objectContaining({ code: ErrorCode.AI_SANDBOX_UNAVAILABLE }),
      );
      expect(() => throwMappedAdminError('BAD_REQUEST', 'bad req')).toThrow(
        expect.objectContaining({ code: ErrorCode.AI_TOOL_VALIDATION_FAILED }),
      );
      expect(() => throwMappedAdminError('UNKNOWN_CODE', 'internal')).toThrow(
        expect.objectContaining({ code: ErrorCode.INTERNAL_ERROR }),
      );
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. ai-permissions.decorator.ts                                     */
  /* ------------------------------------------------------------------ */
  describe('ai-permissions.decorator', () => {
    it('AiRequirePermissions and AiBypassTransform decorate targets', () => {
      class Target {
        @AiRequirePermissions('ai:audit:view', 'ai:audit:manage')
        @AiBypassTransform()
        method() {}
      }
      expect(Reflect.getMetadata('ai:required_permissions', Target.prototype.method)).toEqual([
        'ai:audit:view',
        'ai:audit:manage',
      ]);
      expect(Reflect.getMetadata('ai:bypass_transform', Target.prototype.method)).toBe(true);
    });

    it('AiCurrentContext extracts security context from request', () => {
      class SampleController {
        testMethod(@AiCurrentContext() _ctx: AiSecurityContext) {}
      }
      const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, SampleController, 'testMethod');
      const paramKey = Object.keys(metadata)[0];
      const factory = metadata[paramKey].factory;

      const mockReq = { [AI_SECURITY_CONTEXT_REQUEST_KEY]: sec };
      const mockExecutionContext = {
        switchToHttp: () => ({
          getRequest: () => mockReq,
        }),
      };
      const result = factory(null, mockExecutionContext);
      expect(result).toBe(sec);

      const emptyExecutionContext = {
        switchToHttp: () => ({
          getRequest: () => null,
        }),
      };
      expect(factory(null, emptyExecutionContext)).toBeUndefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. ai-attachment.controller.ts                                    */
  /* ------------------------------------------------------------------ */
  describe('AiAttachmentController', () => {
    it('handles file validation, latin1 decoding, and parser exceptions', async () => {
      const attachmentParser = {
        parseBuffer: vi.fn(),
      };
      const ctrl = new AiAttachmentController(attachmentParser as any);

      // Missing file
      await expect(ctrl.parseAttachment(undefined)).rejects.toThrow();
      await expect(ctrl.parseAttachment({ buffer: undefined } as any)).rejects.toThrow();

      // Successful parse with latin1 decoding
      attachmentParser.parseBuffer.mockReturnValueOnce({
        filename: '中文测试.pdf',
        mimeType: 'application/pdf',
        size: 100,
        text: 'test text',
      });
      // simulate latin1 encoded Chinese filename
      const latin1Filename = Buffer.from('中文测试.pdf', 'utf8').toString('latin1');
      const res = await ctrl.parseAttachment({
        buffer: Buffer.from('content'),
        originalname: latin1Filename,
        mimetype: 'application/pdf',
      } as any);
      expect(res.filename).toBe('中文测试.pdf');

      // Parser throws BusinessException
      attachmentParser.parseBuffer.mockImplementationOnce(() => {
        throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, 'parse failed');
      });
      await expect(
        ctrl.parseAttachment({
          buffer: Buffer.from('content'),
          originalname: 'file.txt',
          mimetype: 'text/plain',
        } as any),
      ).rejects.toThrow();

      // Parser throws generic Error
      const genericError = new Error('generic parse error');
      attachmentParser.parseBuffer.mockImplementationOnce(() => {
        throw genericError;
      });
      await expect(
        ctrl.parseAttachment({
          buffer: Buffer.from('content'),
          originalname: 'file.txt',
          mimetype: 'text/plain',
        } as any),
      ).rejects.toThrow(genericError);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. ai-audit.controller.ts                                         */
  /* ------------------------------------------------------------------ */
  describe('AiAuditController', () => {
    it('handles queryLogs pagination defaults and verifyChain query/body variations', async () => {
      const auditAdapter = {
        queryLogs: vi.fn(async (_c, opts) => ({ items: [], total: 0, ...opts })),
        getLogDetail: vi.fn(async () => ({ id: 'log1' })),
        listEpochs: vi.fn(async () => []),
        verifyEpochChain: vi.fn(async (_c, epochId) => ({ intact: true, epochId })),
        rolloverEpoch: vi.fn(async () => ({ newEpochId: 'ep2' })),
        getRetentionRule: vi.fn(async () => ({ retentionDays: 90 })),
        updateRetentionRule: vi.fn(async (_c, b) => b),
        exportLogs: vi.fn(async (_c, fmt, f) => ({ format: fmt, ...f })),
      };
      const ctrl = new AiAuditController(auditAdapter as any);

      // queryLogs with page and pageSize provided
      const res1 = await ctrl.listLogs(
        sec,
        'tool_call',
        'ALLOW',
        'my_tool',
        'task1',
        'mem1',
        '2026-01-01',
        '2026-01-02',
        '2',
        '50',
      );
      expect(res1).toEqual(
        expect.objectContaining({
          eventType: 'tool_call',
          outcome: 'ALLOW',
          page: 2,
          pageSize: 50,
        }),
      );

      // queryLogs without optional params
      const res2 = await ctrl.listLogs(
        sec,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      );
      expect(res2).toEqual(
        expect.objectContaining({
          page: 1,
          pageSize: 20,
        }),
      );

      // verifyChain with bodyEpochId
      const v1 = await ctrl.verifyChain(sec, undefined, 'body-epoch-1');
      expect(v1).toEqual(expect.objectContaining({ epochId: 'body-epoch-1' }));

      // verifyChain with queryEpochId
      const v2 = await ctrl.verifyChain(sec, 'query-epoch-2', undefined);
      expect(v2).toEqual(expect.objectContaining({ epochId: 'query-epoch-2' }));

      // verifyChain without epochId
      const v3 = await ctrl.verifyChain(sec, undefined, undefined);
      expect(v3).toEqual(expect.objectContaining({ epochId: undefined }));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. ai-intervention.controller.ts                                  */
  /* ------------------------------------------------------------------ */
  describe('AiInterventionController', () => {
    it('handles listTickets and resolve/dismiss ticket fallback parameters', async () => {
      const fallbackAdapter = {
        listTickets: vi.fn(async (_c, q) => ({ items: [], total: 0, ...q })),
        getTicket: vi.fn(async (_c, id) => ({ id })),
        resolveTicket: vi.fn(async (_c, id, note) => ({ id, resolved: true, note })),
        dismissTicket: vi.fn(async (_c, id, reason) => ({ id, dismissed: true, reason })),
      };
      const ctrl = new AiInterventionController(fallbackAdapter as any);

      // listTickets with and without params
      const list1 = await ctrl.listTickets(sec, 'PENDING', '3', '10');
      expect(list1).toEqual(expect.objectContaining({ status: 'PENDING', page: 3, pageSize: 10 }));
      const list2 = await ctrl.listTickets(sec, undefined, undefined, undefined);
      expect(list2).toEqual(expect.objectContaining({ status: undefined, page: 1, pageSize: 20 }));

      // resolveTicket with resolutionNote vs note vs empty
      const r1 = await ctrl.resolveTicket(sec, 't1', 'res note', undefined);
      expect(r1.note).toBe('res note');
      const r2 = await ctrl.resolveTicket(sec, 't2', undefined, 'plain note');
      expect(r2.note).toBe('plain note');
      const r3 = await ctrl.resolveTicket(sec, 't3', undefined, undefined);
      expect(r3.note).toBe('');

      // dismissTicket with reason vs resolutionNote vs empty
      const d1 = await ctrl.dismissTicket(sec, 't1', 'my reason', undefined);
      expect(d1.reason).toBe('my reason');
      const d2 = await ctrl.dismissTicket(sec, 't2', undefined, 'fallback reason');
      expect(d2.reason).toBe('fallback reason');
      const d3 = await ctrl.dismissTicket(sec, 't3', undefined, undefined);
      expect(d3.reason).toBe('');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. ai-knowledge.controller.ts                                     */
  /* ------------------------------------------------------------------ */
  describe('AiKnowledgeController', () => {
    it('handles file upload latin1 decode, filename fallback, and title parsing', async () => {
      const hybridSearchService = {
        ingestDocument: vi.fn(async (_c, doc) => ({ id: 'doc1', ...doc })),
      };
      const kbAdapter = {
        listDocuments: vi.fn(async () => []),
        getDocument: vi.fn(async () => ({ id: 'doc1' })),
        deleteDocument: vi.fn(async () => undefined),
        replaceDocumentWithChunks: vi.fn(async () => ({ id: 'doc1' })),
      };
      const ctrl = new AiKnowledgeController(
        hybridSearchService as any,
        kbAdapter as any,
        undefined,
      );

      // 1. With latin1 originalname and title
      const latin1 = Buffer.from('企业员工手册.md', 'utf8').toString('latin1');
      const res1 = await ctrl.ingestDocument(
        sec,
        { buffer: Buffer.from('abc'), originalname: latin1, mimetype: 'text/markdown' } as any,
        { title: '员工手册' },
      );
      expect(res1.title).toBe('员工手册');
      expect(res1.fileName).toBe('企业员工手册.md');

      // 2. Without title or originalname fallback to default
      const res2 = await ctrl.ingestDocument(
        sec,
        undefined,
        {} as any,
      );
      expect(res2.title).toBe('未命名制度文档');
      expect(res2.fileName).toBe('未命名制度文档.txt');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. ai-mcp-server.controller.ts                                    */
  /* ------------------------------------------------------------------ */
  describe('AiMcpServerController', () => {
    it('enforces tenant context and handles rpc and sse paths', async () => {
      const mcpServerService = {
        handleHttpRpc: vi.fn(async () => undefined),
        handleJsonRpc: vi.fn(async () => ({ jsonrpc: '2.0', id: 1, result: {} })),
        handleSseStream: vi.fn(),
      };
      const ctrl = new AiMcpServerController(mcpServerService as any);

      // Throws FORBIDDEN when user or tenantId missing
      await expect(
        ctrl.handleRpc({} as any, { id: 1, jsonrpc: '2.0', method: 'ping' }, {} as any),
      ).rejects.toThrow();

      // SuperAdmin gets '*' permission
      const superAdminSec = createAiSecurityContext({
        tenantId: 't1',
        userId: 'u1',
        isSuperAdmin: true,
        permissions: ['read'],
      });
      const resObj = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        setHeader: vi.fn().mockReturnThis(),
        write: vi.fn().mockReturnThis(),
        flushHeaders: vi.fn().mockReturnThis(),
        on: vi.fn().mockReturnThis(),
        end: vi.fn(),
      } as any;
      await ctrl.handleRpc(superAdminSec, { id: 1, jsonrpc: '2.0', method: 'tools/list' }, resObj);
      expect(mcpServerService.handleJsonRpc).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ permissions: expect.arrayContaining(['*']) }),
      );

      // SSE handler with originalUrl stripping
      const reqObj = { originalUrl: '/api/v1/mcp/sse?token=123' } as any;
      await ctrl.handleSse(superAdminSec, reqObj, resObj);
      expect(resObj.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream; charset=utf-8');

      // SSE fallback to default endpoint when originalUrl empty
      const reqObj2 = { originalUrl: '/sse' } as any;
      await ctrl.handleSse(superAdminSec, reqObj2, resObj);
      expect(resObj.write).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. ai-mcp.controller.ts                                           */
  /* ------------------------------------------------------------------ */
  describe('AiMcpController', () => {
    it('validates required uri and prompt name parameters', async () => {
      const mcpClientService = {
        readResource: vi.fn(async () => ({ contents: [] })),
        listPrompts: vi.fn(async () => []),
        getPrompt: vi.fn(async () => ({ messages: [] })),
      };
      const mcpConfigAdapter = {
        listServers: vi.fn(async () => []),
      };
      const ctrl = new AiMcpController(mcpConfigAdapter as any, mcpClientService as any);

      // readResource uri validation
      await expect(ctrl.readResource(sec, 'srv1', { uri: '' })).rejects.toThrow('资源 URI 不能为空');
      await ctrl.readResource(sec, 'srv1', { uri: 'res://test' });
      expect(mcpClientService.readResource).toHaveBeenCalled();

      // getPrompt name validation
      await expect(ctrl.getPrompt(sec, 'srv1', { name: '' })).rejects.toThrow('Prompt 名称不能为空');
      await ctrl.getPrompt(sec, 'srv1', { name: 'summarize' });
      expect(mcpClientService.getPrompt).toHaveBeenCalled();

      // listPrompts
      await ctrl.listPrompts(sec, 'srv1');
      expect(mcpClientService.listPrompts).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. ai-ops.controller.ts                                           */
  /* ------------------------------------------------------------------ */
  describe('AiOpsController', () => {
    it('validates feedback rating and provider availability', async () => {
      const opsTraceAdapter = {
        getMetricsSummary: vi.fn(async () => ({})),
        listTraces: vi.fn(async () => ({ items: [] })),
        getTraceById: vi.fn(async () => ({ id: 'tr1' })),
      };
      const feedbackProvider = {
        upsertFeedback: vi.fn(async (_c, b) => b),
        listFeedback: vi.fn(async () => [{ id: 'fb1' }]),
        getFeedbackSummary: vi.fn(async () => ({})),
      };

      // With feedback provider
      const ctrlWithFb = new AiOpsController(
        undefined,
        undefined,
        undefined,
        opsTraceAdapter as any,
        feedbackProvider as any,
      );

      // Invalid rating or missing messageId
      await expect(ctrlWithFb.submitFeedback(sec, { messageId: '', rating: 'up' })).rejects.toThrow(
        'messageId 与有效 rating (up/down) 不能为空',
      );
      await expect(
        ctrlWithFb.submitFeedback(sec, { messageId: 'm1', rating: 'invalid' as any }),
      ).rejects.toThrow();

      // Valid feedback submission
      const subRes = await ctrlWithFb.submitFeedback(sec, { messageId: 'm1', rating: 'up' });
      expect(subRes.rating).toBe('up');

      // listFeedback with params
      const listRes1 = await ctrlWithFb.listFeedback(sec, 'up', '20', '0');
      expect(listRes1.items).toHaveLength(1);

      // Without feedback provider
      const ctrlWithoutFb = new AiOpsController(
        undefined,
        undefined,
        undefined,
        opsTraceAdapter as any,
        undefined,
      );
      await expect(
        ctrlWithoutFb.submitFeedback(sec, { messageId: 'm1', rating: 'up' }),
      ).rejects.toThrow('AiFeedbackProvider 未就绪');
      const listRes2 = await ctrlWithoutFb.listFeedback(sec);
      expect(listRes2.items).toEqual([]);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. ai-session.controller.ts                                      */
  /* ------------------------------------------------------------------ */
  describe('AiSessionController', () => {
    it('sanitizes nested message parts and validates expiresInDays in share snapshot', async () => {
      const storageSvc = {
        getSession: vi.fn(async () => ({ id: 's1', title: 'Session 1' })),
        listMessages: vi.fn(async () => [
          {
            id: 'm1',
            role: 'assistant',
            content: 'Hello 13800138000',
            parts: [
              { type: 'text', text: 'Call 13800138000' },
              { type: 'tool-invocation', toolInvocation: { result: { phone: '13800138000' } } },
            ],
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
      };
      const shareProvider = {
        createShare: vi.fn(async (_c, dto) => ({ shareToken: 'tok123', ...dto })),
      };

      const ctrl = new AiSessionController(
        storageSvc as any,
        undefined,
        undefined,
        shareProvider as any,
      );

      // Create share with expiresInDays = 7
      const share1 = await ctrl.createSessionShare(sec, 's1', {
        title: 'Public Share',
        expiresInDays: 7,
      });
      expect(share1.shareToken).toBe('tok123');

      // Create share without expiresInDays
      const share2 = await ctrl.createSessionShare(sec, 's1', {
        title: '',
        expiresInDays: 0,
      });
      expect(share2.title).toBe('Session 1');

      // getSharedSnapshot branches
      const ctrlNoShare = new AiSessionController(storageSvc as any);
      await expect(ctrlNoShare.getSharedSnapshot(sec, 'tok')).rejects.toThrow('会话分享功能未启用');

      (shareProvider as any).getShareByToken = vi.fn(async (_c, tok) => (tok === 'valid' ? { id: 'sh1', sessionId: 's1', viewCount: 1 } : null));
      await expect(ctrl.getSharedSnapshot(sec, 'invalid')).rejects.toThrow('分享链接不存在');

      const mockAudit = { recordBestEffort: vi.fn(async () => {}) };
      const ctrlWithAudit = new AiSessionController(
        storageSvc as any,
        undefined,
        undefined,
        shareProvider as any,
        undefined,
        mockAudit as any,
      );
      const snapshot = await ctrlWithAudit.getSharedSnapshot(sec, 'valid');
      expect((snapshot as any).id).toBe('sh1');
      expect(mockAudit.recordBestEffort).toHaveBeenCalled();

      // autoTitle, deleteSession, listMessages
      (storageSvc as any).updateSession = vi.fn(async () => {});
      (storageSvc as any).deleteSession = vi.fn(async () => {});
      (storageSvc as any).listMessages = vi.fn(async () => ({ messages: [{ id: 'm1' }] }));
      const mockTaskRegistry = {
        getActiveTaskBySession: vi.fn(() => ({ id: 'task-active-1' })),
      };
      const ctrlFull = new AiSessionController(
        storageSvc as any,
        mockTaskRegistry as any,
      );
      const titleRes = await ctrlFull.autoTitle(sec, 's1', { prompt: 'How to write a unit test?' });
      expect(titleRes.title).toBeTruthy();
      expect(await ctrlFull.deleteSession(sec, 's1')).toEqual({ success: true });
      const msgsRes = await ctrlFull.listMessages(sec, 's1');
      expect(msgsRes.messages.length).toBe(1);
      expect((msgsRes.activeTask as any)?.id).toBe('task-active-1');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. ai-skill.controller.ts                                        */
  /* ------------------------------------------------------------------ */
  describe('AiSkillController', () => {
    it('validates skill status and rollback targetVersion', async () => {
      const skillGovernanceService = {
        setSkillStatus: vi.fn(async (_c, id, s) => ({ id, status: s })),
        deleteSkill: vi.fn(async () => true),
        listSkillVersions: vi.fn(async () => [{ version: 1 }]),
        rollbackSkill: vi.fn(async (_c, id, v, n) => ({ id, version: v, note: n })),
      };
      const ctrl = new AiSkillController(
        {} as any,
        skillGovernanceService as any,
        undefined,
      );

      // updateStudioSkillStatus: invalid status
      await expect(
        ctrl.updateStudioSkillStatus(sec, 'sk1', { status: 'invalid' as any }),
      ).rejects.toThrow('status 仅允许 draft / published / disabled');

      // valid status
      const resDraft = await ctrl.updateStudioSkillStatus(sec, 'sk1', { status: 'draft' });
      expect(resDraft.status).toBe('draft');

      // deleteStudioSkill
      const delRes = await ctrl.deleteStudioSkill(sec, 'sk1');
      expect(delRes.deleted).toBe(true);

      // listStudioSkillVersions
      const verRes = await ctrl.listStudioSkillVersions(sec, 'sk1');
      expect(verRes.versions).toHaveLength(1);

      // rollbackStudioSkill: invalid version
      await expect(
        ctrl.rollbackStudioSkill(sec, 'sk1', { targetVersion: 0 } as any),
      ).rejects.toThrow('targetVersion 必须为正整数');
      await expect(
        ctrl.rollbackStudioSkill(sec, 'sk1', { targetVersion: -1 } as any),
      ).rejects.toThrow('targetVersion 必须为正整数');

      // valid rollback
      const rollRes = await ctrl.rollbackStudioSkill(sec, 'sk1', {
        targetVersion: 2,
        changeNote: 'revert',
      });
      expect(rollRes.version).toBe(2);
    });
  });

  /* ------------------------------------------------------------------ */
  /* 12. ai-quota, marketplace, memory controllers edge bodies         */
  /* ------------------------------------------------------------------ */
  describe('AiQuota, Marketplace, Memory, and Governance Controllers edge bodies', () => {
    it('handles empty body fallback in quota, marketplace, and memory', async () => {
      // 1. Quota
      const quotaSvc = {
        upsertQuotaConfig: vi.fn(async (_c, b) => b),
      };
      const quotaCtrl = new AiQuotaController(quotaSvc as any);
      await quotaCtrl.updateConfig(sec, undefined as any);
      expect(quotaSvc.upsertQuotaConfig).toHaveBeenCalledWith(expect.anything(), {});

      // 2. Marketplace
      const marketplaceSvc = {
        installPlugin: vi.fn(async (_c, key, cfg) => ({ key, cfg })),
      };
      const mktCtrl = new AiToolMarketplaceController(marketplaceSvc as any);
      await mktCtrl.installPlugin(sec, 'feishu', undefined as any);
      expect(marketplaceSvc.installPlugin).toHaveBeenCalledWith(expect.anything(), 'feishu', {});

      // 3. Memory
      const memoryAdapter = {
        updateSettings: vi.fn(async (_c, b) => b),
        updateMemory: vi.fn(async (_c, id, b) => ({ id, ...b })),
      };
      const memCtrl = new AiMemoryController(memoryAdapter as any);
      await memCtrl.updateSettings(sec, undefined as any);
      expect(memoryAdapter.updateSettings).toHaveBeenCalledWith(expect.anything(), {});
      await memCtrl.updateMemory(sec, 'mem1', undefined as any);
      expect(memoryAdapter.updateMemory).toHaveBeenCalledWith(expect.anything(), 'mem1', {});

      // 4. Memory Governance with auditService and dryRun
      const memGovAdapter = {
        upsertPolicy: vi.fn(async (_c, b) => ({ ...b })),
      };
      const cleanupJob = {
        runForTenant: vi.fn(async (_c, opts) => ({ dryRun: Boolean(opts?.dryRun) })),
      };
      const auditService = {
        record: vi.fn(async () => undefined),
        recordBestEffort: vi.fn(async () => undefined),
      };
      const memGovCtrl = new AiMemoryGovernanceController(
        memGovAdapter as any,
        cleanupJob as any,
        auditService as any,
      );
      // dryRun true should not record audit
      await memGovCtrl.runGovernance(sec, { dryRun: true } as any);
      expect(auditService.recordBestEffort).not.toHaveBeenCalled();

      // dryRun false should record audit
      await memGovCtrl.runGovernance(sec, { dryRun: false } as any);
      expect(auditService.recordBestEffort).toHaveBeenCalled();

      // updatePolicy records audit
      await memGovCtrl.updatePolicy(sec, { halfLifeDays: 30 } as any);
      expect(auditService.recordBestEffort).toHaveBeenCalledTimes(2);

      // 5. Session Governance with auditService
      const retentionSvc = {
        runRetentionSweep: vi.fn(async () => ({ purgedSessions: 3 })),
        transferMemberSessions: vi.fn(async () => ({ transferredCount: 5 })),
      };
      const sessGovCtrl = new AiSessionGovernanceController(retentionSvc as any, auditService as any);
      await sessGovCtrl.triggerSweep(sec);
      expect(auditService.recordBestEffort).toHaveBeenCalled();
      await sessGovCtrl.transferMemberSessions(sec, { fromMemberId: 'm1', toMemberId: 'm2' });
      expect(auditService.recordBestEffort).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 13. Admin Controllers Missing Branches Sprint to 100%               */
  /* ------------------------------------------------------------------ */
  describe('Admin Controllers 100% Branch Coverage Sprint', () => {
    it('covers AiAttachmentController fallback filename, regular Error rethrow, and code without message', async () => {
      const parser = {
        parseBuffer: vi.fn(({ filename }) => {
          if (filename === 'rethrow.txt') {
            throw new Error('regular non-business error');
          }
          if (filename === 'no-msg.txt') {
            throw { code: 400 };
          }
          return { text: 'ok' };
        }),
      };
      const ctrl = new AiAttachmentController(parser as any);

      // Falsy originalname falls back to 'attachment'
      const res = await ctrl.parseAttachment({
        buffer: Buffer.from('hello'),
        originalname: '',
        mimetype: 'text/plain',
      });
      expect(res.text).toBe('ok');
      expect(parser.parseBuffer).toHaveBeenCalledWith(
        expect.objectContaining({ filename: 'attachment' }),
      );

      // Regular error rethrown
      await expect(
        ctrl.parseAttachment({
          buffer: Buffer.from('hello'),
          originalname: 'rethrow.txt',
          mimetype: 'text/plain',
        }),
      ).rejects.toThrow('regular non-business error');

      // Error with code but no message
      await expect(
        ctrl.parseAttachment({
          buffer: Buffer.from('hello'),
          originalname: 'no-msg.txt',
          mimetype: 'text/plain',
        }),
      ).rejects.toThrow('附件校验或解析失败');
    });

    it('covers AiKnowledgeController search with undefined body', async () => {
      const kbSvc = {
        search: vi.fn(async (_ctx, q) => ({ query: q.query, results: [] })),
      };
      const ctrl = new AiKnowledgeController(kbSvc as any);
      const res = await ctrl.searchKnowledge(sec, undefined as any);
      expect(res.query).toBe('');
      expect(kbSvc.search).toHaveBeenCalledWith(expect.anything(), { query: '' });
    });

    it('covers AiMcpServerController context building without admin / permissions / metadata', async () => {
      const serverSvc = {
        getRegistry: vi.fn(() => ({ listTools: () => [] })),
        handleJsonRpc: vi.fn(async () => ({ jsonrpc: '2.0', id: '1', result: { tools: [] } })),
      };
      const ctrl = new AiMcpServerController(serverSvc as any);

      // Non-superadmin, no metadata, undefined permissions
      const plainSec: AiSecurityContext = {
        tenantId: 't-plain',
        userId: 'u-plain',
        isSuperAdmin: false,
        isPlatformOperator: false,
        permissions: undefined as any,
        metadata: undefined,
      };

      const resMock = {
        setHeader: vi.fn(),
        write: vi.fn(),
        end: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
        on: vi.fn(),
      } as any;

      await ctrl.handleRpc(plainSec, { jsonrpc: '2.0', id: '1', method: 'tools/list' }, resMock);
      expect(resMock.json).toHaveBeenCalled();

      // With metadata accountId
      const secWithAcc = {
        ...plainSec,
        metadata: { accountId: 'acc-explicit' },
      };
      await ctrl.handleRpc(secWithAcc, { jsonrpc: '2.0', id: '2', method: 'tools/list' }, resMock);
      expect(resMock.json).toHaveBeenCalled();

      // handleSse with base URL
      await ctrl.handleSse(plainSec, { originalUrl: '/api/ai-agent/mcp-server/sse' } as any, resMock);
      expect(resMock.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream; charset=utf-8');
    });

    it('covers AiMcpController listServers runtimeState fallbacks and oauthRefresh validation', async () => {
      const mcpConfig = {
        listServers: vi.fn(async () => [
          { serverKey: 's1', lastStatus: 'CONNECTED' },
          { serverKey: 's2', lastStatus: undefined },
        ]),
      };
      const mcpClient = {
        getServerRuntimeState: vi.fn(() => undefined), // force fallback
        refreshServerAuthAndRetry: vi.fn(async () => ({ success: true })),
      };
      const ctrl = new AiMcpController(mcpConfig as any, mcpClient as any);

      const listRes = await ctrl.listServers(sec);
      expect(listRes.items[0].runtimeState).toBe('CONNECTED');
      expect(listRes.items[1].runtimeState).toBe('OFFLINE');

      // oauthRefresh with empty or whitespace token
      await expect(
        ctrl.oauthRefresh(sec, 's1', { token: '' }),
      ).rejects.toThrow('新凭据 token 不能为空');
      await expect(
        ctrl.oauthRefresh(sec, 's1', { token: '   ' }),
      ).rejects.toThrow('新凭据 token 不能为空');

      // valid token
      const refreshRes = await ctrl.oauthRefresh(sec, 's1', { token: 'tok-123', pendingRequestId: 'p-1' });
      expect(refreshRes.success).toBe(true);
    });

    it('covers AiMemoryGovernanceController updatePolicy with undefined body', async () => {
      const govSvc = {
        upsertPolicy: vi.fn(async (_c, b) => ({ ...b, saved: true })),
      };
      const cleanupJob = {
        runForTenant: vi.fn(async () => ({ dryRun: false, cleaned: 3 })),
      };
      const ctrl = new AiMemoryGovernanceController(govSvc as any, cleanupJob as any);
      const res = await ctrl.updatePolicy(sec, undefined as any);
      expect(res.saved).toBe(true);
      expect(govSvc.upsertPolicy).toHaveBeenCalledWith(expect.anything(), {});

      const runRes = await ctrl.runGovernance(sec, undefined);
      expect(runRes.cleaned).toBe(3);
    });

    it('covers AiOpsController otelTracing fallback, null providers, updateBudget, and submitFeedback validation', async () => {
      const otelTracing = {
        getMetricsSummary: vi.fn(async () => ({
          latency: { avgTtftMs: 120, errorRate: 0.01 },
          modelBreakdown: [{ modelId: 'gpt-4o', count: 10 }],
        })),
        listTraces: vi.fn(async () => [{ traceId: 'tr-otel-1' }]),
        getTraceById: vi.fn(async (_c, id) => (id === 'tr-found' ? { traceId: 'tr-found' } : null)),
      };
      const quotaService = {
        upsertQuota: vi.fn(async (_c, dto) => ({ id: 'q-1', ...dto })),
      };
      const budgetEnforcer = {
        evaluateBudget: vi.fn(async () => ({ allowed: true, status: 'ok', monthlyBudgetCny: 100 })),
      };

      // 1. constructor(budgetEnforcer?, quotaService?, otelTracing?, traceProvider?, feedbackProvider?)
      // Without traceProvider, falls back to otelTracing; with budgetEnforcer provided, invalid-days tests fallback
      const ctrlWithOtel = new AiOpsController(
        budgetEnforcer as any,
        quotaService as any,
        otelTracing as any,
        null, // traceProvider
        null, // feedbackProvider
      );

      const summary = await ctrlWithOtel.getSummary(sec, 'invalid-days');
      expect(summary.latency.avgTtftMs).toBe(120);
      expect(summary.budget.monthlyBudgetCny).toBe(100);

      const traces = await ctrlWithOtel.listTraces(sec, 'ok', 'gpt-4o', 'invalid-limit', '5');
      expect(traces.items).toHaveLength(1);

      const traceDetail = await ctrlWithOtel.getTraceDetail(sec, 'tr-found');
      expect(traceDetail.traceId).toBe('tr-found');

      await expect(ctrlWithOtel.getTraceDetail(sec, 'tr-missing')).rejects.toThrow(
        'Trace "tr-missing" 不存在',
      );

      // 2. completely empty controller: listTraces -> [], getTraceDetail -> NOT_FOUND, updateBudget -> SERVICE_UNAVAILABLE
      const ctrlNoQuota = new AiOpsController(null, null, null, null, null);
      const emptyTraces = await ctrlNoQuota.listTraces(sec);
      expect(emptyTraces.items).toEqual([]);

      await expect(ctrlNoQuota.getTraceDetail(sec, 'tr-any')).rejects.toThrow('不存在');
      await expect(ctrlNoQuota.updateBudget(sec, {})).rejects.toThrow('TenantQuotaService 未就绪');

      // updateBudget with quotaService and budgetEnforcer, without monthlyBudgetCny
      const ctrlWithBudget = new AiOpsController(
        budgetEnforcer as any,
        quotaService as any,
        null,
        null,
        null,
      );
      const budgetRes = await ctrlWithBudget.updateBudget(sec, {
        budgetWarnRatio: 0.85,
        budgetHardCapEnabled: true,
      });
      expect(budgetRes.budget).toEqual(expect.objectContaining({ allowed: true }));

      // 3. submitFeedback validation
      await expect(ctrlWithBudget.submitFeedback(sec, { messageId: '', rating: 'up' })).rejects.toThrow(
        'messageId 与有效 rating (up/down) 不能为空',
      );
      await expect(ctrlWithBudget.submitFeedback(sec, { messageId: 'm1', rating: 'invalid' as any })).rejects.toThrow(
        'messageId 与有效 rating (up/down) 不能为空',
      );
      await expect(ctrlWithBudget.submitFeedback(sec, { messageId: 'm1', rating: 'up' })).rejects.toThrow(
        'AiFeedbackProvider 未就绪',
      );

      // listFeedback without provider, invalid limitStr
      const fbList = await ctrlWithBudget.listFeedback(sec, undefined, 'not-a-number', '0');
      expect(fbList.items).toEqual([]);
    });

    it('covers AiSessionGovernanceController searchSessions filter options and undefined bodies', async () => {
      const retentionSvc = {
        searchTenantSessions: vi.fn(async (_c, opts) => ({ items: [], total: 0, ...opts })),
        upsertPolicy: vi.fn(async (_c, b) => b),
        runRetentionSweep: vi.fn(async () => ({ archivedCount: 1, purgedCount: 0 })),
        transferMemberSessions: vi.fn(async (_c, b) => b),
      };
      const auditService = {
        recordBestEffort: vi.fn(async () => undefined),
      };
      const ctrl = new AiSessionGovernanceController(retentionSvc as any, auditService as any);

      // Search with active filters
      const searchRes = await ctrl.searchSessions(
        sec,
        '  m123  ',
        '  kw  ',
        '  active  ',
        'true',
        '  2026-01-01  ',
        '  2026-01-31  ',
        '2',
        '50',
      );
      expect(searchRes.memberId).toBe('m123');
      expect(searchRes.keyword).toBe('kw');
      expect(searchRes.status).toBe('active');
      expect(searchRes.isArchived).toBe(true);
      expect(searchRes.fromDate).toBe('2026-01-01');
      expect(searchRes.toDate).toBe('2026-01-31');
      expect(searchRes.page).toBe(2);
      expect(searchRes.pageSize).toBe(50);

      // Search with NO filters at all (covers all undefined branches)
      const searchEmpty = await ctrl.searchSessions(sec);
      expect(searchEmpty.memberId).toBeUndefined();
      expect(searchEmpty.keyword).toBeUndefined();
      expect(searchEmpty.status).toBeUndefined();
      expect(searchEmpty.isArchived).toBeUndefined();
      expect(searchEmpty.fromDate).toBeUndefined();
      expect(searchEmpty.toDate).toBeUndefined();
      expect(searchEmpty.page).toBe(1);
      expect(searchEmpty.pageSize).toBe(20);

      // updatePolicy and transferMemberSessions with undefined bodies
      await ctrl.updatePolicy(sec, undefined as any);
      expect(retentionSvc.upsertPolicy).toHaveBeenCalledWith(expect.anything(), {});

      // updatePolicy without auditService
      const ctrlNoAudit = new AiSessionGovernanceController(retentionSvc as any);
      await ctrlNoAudit.updatePolicy(sec, { retentionDays: 90 });
      await ctrlNoAudit.triggerSweep(sec);
      await ctrlNoAudit.transferMemberSessions(sec, { fromMemberId: 'm1', toMemberId: 'm2' } as any);

      await ctrl.transferMemberSessions(sec, undefined as any);
      expect(retentionSvc.transferMemberSessions).toHaveBeenCalledWith(expect.anything(), {});
    });

    it('covers AiSessionController missing providers, validations, autoTitle fallback, and maskDeep', async () => {
      const storage = {
        getSession: vi.fn(async (_c, id) =>
          id === 's-found' || id === 's-no-user' || id === 's-no-messages'
            ? { id, title: 'Old' }
            : id === 's-no-title'
            ? { id: 's-no-title', title: '' }
            : null,
        ),
        createSession: vi.fn(async (_c, b) => ({ id: 's-created', ...(b || {}) })),
        updateSession: vi.fn(async (_c, id, b) => ({ id, ...(b || {}) })),
        listSessions: vi.fn(async (_c, opts) => ({ items: [], total: 0, ...opts })),
        listMessages: vi.fn(async (_c, id) => {
          if (id === 's-no-messages') {
            return { messages: undefined } as any;
          }
          if (id === 's-no-user') {
            return { messages: [{ id: 'm0', role: 'assistant', content: 'assistant only' }] };
          }
          return {
            messages: [
              {
                id: 'm1',
                role: 'user',
                content: 'My credit card is 1234-5678-9012-3456',
                parts: [{ type: 'text', text: 'My nested secret', count: 42, flag: true }],
                createdAt: '2026-11-23T00:00:00Z',
              },
            ],
            activeTask: null,
          };
        }),
        deleteSession: vi.fn(async () => undefined),
      };

      const ctrlNoShareOrFork = new AiSessionController(storage as any, {} as any, null, null, null);

      // listSessions with defaults and custom
      await ctrlNoShareOrFork.listSessions(sec);
      await ctrlNoShareOrFork.listSessions(sec, '1', '10', 'active', 'false', '  test  ');

      // revokeSharedSnapshot without shareProvider
      await expect(ctrlNoShareOrFork.revokeSharedSnapshot(sec, 'sh-1')).rejects.toThrow(
        '会话分享功能未启用',
      );

      // getSession not found
      await expect(ctrlNoShareOrFork.getSession(sec, 's-missing')).rejects.toThrow(
        '会话 s-missing 不存在',
      );

      // updateSession title validation
      await expect(
        ctrlNoShareOrFork.updateSession(sec, 's-found', { title: '' }),
      ).rejects.toThrow('会话标题不能为空且不能超过 200 个字符');
      await expect(
        ctrlNoShareOrFork.updateSession(sec, 's-found', { title: 'a'.repeat(201) }),
      ).rejects.toThrow('会话标题不能为空且不能超过 200 个字符');
      await expect(
        ctrlNoShareOrFork.updateSession(sec, 's-found', { title: 123 as any }),
      ).rejects.toThrow('会话标题不能为空且不能超过 200 个字符');

      // autoTitle session not found
      await expect(ctrlNoShareOrFork.autoTitle(sec, 's-missing')).rejects.toThrow(
        '会话 s-missing 不存在',
      );

      // extractAutoTitle with stripped prompt
      expect(extractAutoTitle('请帮我')).toBe('新对话');
      expect(extractAutoTitle('a'.repeat(30))).toBe(`${'a'.repeat(18)}...`);
      expect(extractAutoTitle()).toBe('新对话');
      expect(extractAutoTitle(123 as any)).toBe('新对话');
      const created = await ctrlNoShareOrFork.createSession(sec, undefined as any);
      expect(created.id).toBe('s-created');
      await ctrlNoShareOrFork.updateSession(sec, 's-found', undefined as any);

      // autoTitle fallback to reading messages (with user message)
      const titleRes = await ctrlNoShareOrFork.autoTitle(sec, 's-found', {});
      expect(titleRes.title).toBeDefined();

      // autoTitle fallback when no user messages exist
      const titleNoUser = await ctrlNoShareOrFork.autoTitle(sec, 's-no-user', {});
      expect(titleNoUser.title).toBe('新对话');

      // autoTitle fallback when messages array is undefined
      const titleNoMessages = await ctrlNoShareOrFork.autoTitle(sec, 's-no-messages', {});
      expect(titleNoMessages.title).toBe('新对话');

      // forkSession & listBranches without forkService
      await expect(ctrlNoShareOrFork.forkSession(sec, 's-found', {} as any)).rejects.toThrow(
        'SessionForkService 未装配',
      );
      const branchesRes = await ctrlNoShareOrFork.listBranches(sec, 's-found');
      expect(branchesRes.items).toEqual([]);

      // createSessionShare without shareProvider
      await expect(ctrlNoShareOrFork.createSessionShare(sec, 's-found')).rejects.toThrow(
        'AiSessionShareProvider 未装配',
      );
      const shareListEmpty = await ctrlNoShareOrFork.listSessionShares(sec, 's-found');
      expect(shareListEmpty.items).toEqual([]);

      // With shareProvider, piiMasker, and auditService
      const shareProvider = {
        revokeShare: vi.fn(async (_c, id) => id === 'sh-valid'),
        createShare: vi.fn(async (_c, s) => ({ id: 'sh-new', ...s })),
      };
      const piiMasker = {
        maskText: vi.fn((text: string) => ({ masked: text.replace(/\d+/g, '****') })),
      };
      const auditService = {
        recordBestEffort: vi.fn(async () => undefined),
      };

      const ctrlFull = new AiSessionController(
        storage as any,
        {} as any, // taskRegistry
        null, // forkService
        shareProvider as any, // shareProvider
        piiMasker as any, // piiMasker
        auditService as any, // auditService
      );

      // revokeShare failure
      await expect(ctrlFull.revokeSharedSnapshot(sec, 'sh-invalid')).rejects.toThrow(
        '分享记录 sh-invalid 不存在',
      );
      const revOk = await ctrlFull.revokeSharedSnapshot(sec, 'sh-valid');
      expect(revOk.success).toBe(true);

      // createSessionShare session not found
      await expect(ctrlFull.createSessionShare(sec, 's-missing')).rejects.toThrow(
        '会话 s-missing 不存在',
      );

      // createSessionShare success with maskDeep (primitive in parts) and fallback title
      const createdShare = await ctrlFull.createSessionShare(sec, 's-no-title', {
        expiresInDays: 7,
      });
      expect(createdShare.id).toBe('sh-new');
      expect(piiMasker.maskText).toHaveBeenCalled();
      expect(auditService.recordBestEffort).toHaveBeenCalled();

      // forkSession with forkService and undefined body
      const forkServiceMock = { forkSession: vi.fn(async (_c, id, b) => ({ id, ...b })) };
      const ctrlWithFork = new AiSessionController(storage as any, {} as any, forkServiceMock as any, null, null);
      await ctrlWithFork.forkSession(sec, 's-found', undefined as any);
      expect(forkServiceMock.forkSession).toHaveBeenCalledWith(expect.anything(), 's-found', {});

      // createSessionShare without piiMasker, with empty content, and parts undefined
      const storageWithEmptyMsg = {
        ...storage,
        listMessages: vi.fn(async () => ({
          messages: [{ id: 'm-empty', role: 'user', content: '', parts: undefined }],
        })),
      };
      const ctrlNoMasker = new AiSessionController(
        storageWithEmptyMsg as any,
        {} as any,
        null,
        shareProvider as any,
        null, // piiMasker null -> tests mask() fallback to text
      );
      const shareNoMask = await ctrlNoMasker.createSessionShare(sec, 's-found', { title: 'Explicit' });
      expect(shareNoMask.id).toBe('sh-new');
    });

    it('covers AiSkillController role mapping, session skill patch options, ensureGovernance, and studio tools', async () => {
      const skillRegistry = {
        resolveEffectiveSkills: vi.fn(async () => []),
        updateSessionSkillOverrides: vi.fn(async (_c, _id, patch) => patch),
        getSessionSkillOverrides: vi.fn(async () => ({})),
        upsertUserPreference: vi.fn(async () => ({ success: true })),
        upsertTenantPolicy: vi.fn(async () => ({ success: true })),
      };
      const serverToolRegistry = {
        getAllTools: vi.fn(() => [
          { name: 't1', label: undefined, description: undefined, executionMode: 'auto' },
        ]),
      };

      const ctrlNoGov = new AiSkillController(
        skillRegistry as any,
        undefined,
        serverToolRegistry as any,
      );

      // listSkills with roles containing object with code, name, and string
      const userWithComplexRoles = {
        ...sec,
        roles: [{ code: 'admin_role' }, { name: 'viewer_role' }, {}, 'direct_string_role'],
      } as any;
      await ctrlNoGov.listSkills(userWithComplexRoles, 'sess-1');
      expect(skillRegistry.resolveEffectiveSkills).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({
          roleCodes: ['admin_role', 'viewer_role', 'direct_string_role'],
        }),
      );

      // listSkills with user having NO roles or roleCodes
      const userNoRoles = { tenantId: 't-none', userId: 'u-none' } as any;
      await ctrlNoGov.listSkills(userNoRoles);
      expect(skillRegistry.resolveEffectiveSkills).toHaveBeenCalledWith(
        expect.anything(),
        undefined,
        expect.objectContaining({ roleCodes: undefined }),
      );

      // updateSessionSkills with skillId & enabled
      const patchRes = await ctrlNoGov.updateSessionSkills(sec, 'sess-1', {
        skillId: 'sk-a',
        enabled: true,
      });
      expect(patchRes.sessionOverrides).toEqual({ 'sk-a': true });

      // updateSessionSkills with explicit overrides object
      const patchResObj = await ctrlNoGov.updateSessionSkills(sec, 'sess-1', {
        overrides: { 'sk-b': false },
      });
      expect(patchResObj.sessionOverrides).toEqual({ 'sk-b': false });

      // updateSessionSkills with empty body throws BAD_REQUEST
      await expect(ctrlNoGov.updateSessionSkills(sec, 'sess-1', {})).rejects.toThrow(
        '缺少有效的技能开关配置',
      );

      // listStudioSkills without governance throws SERVICE_UNAVAILABLE
      await expect(ctrlNoGov.listStudioSkills(sec)).rejects.toThrow(
        'SkillGovernanceService 未就绪',
      );

      // updateUserPreference and updateTenantPolicy
      await ctrlNoGov.updateUserPreference(sec, 'sk-a', { enabled: true });
      await ctrlNoGov.updateUserPreference(sec, 'sk-a', undefined as any);
      await expect(
        ctrlNoGov.updateTenantPolicy(sec, 'sk-a', { policy: 'invalid' as any }),
      ).rejects.toThrow('policy 仅允许 mandatory / optional / disabled');
      await expect(ctrlNoGov.updateTenantPolicy(sec, 'sk-a', undefined as any)).rejects.toThrow(
        'policy 仅允许 mandatory / optional / disabled',
      );
      const polRes = await ctrlNoGov.updateTenantPolicy(sec, 'sk-a', { policy: 'mandatory' });
      expect(polRes.success).toBe(true);

      // listStudioTools formats tool fallback label
      const toolsRes = await ctrlNoGov.listStudioTools(sec);
      expect(toolsRes.tools[0].label).toBe('t1');

      // listStudioTools without serverToolRegistry
      const ctrlNoToolReg = new AiSkillController(skillRegistry as any, undefined, undefined);
      const noTools = await ctrlNoToolReg.listStudioTools(sec);
      expect(noTools.tools).toEqual([]);
    });
  });
});
