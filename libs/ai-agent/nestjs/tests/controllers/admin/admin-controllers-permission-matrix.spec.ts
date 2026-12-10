import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import {
  AI_PERMISSIONS,
  BusinessException,
  ErrorCode,
  createAiSecurityContext,
  type AiPermissionCode,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_ADMIN_CONTROLLERS,
  AI_PERMISSIONS_KEY,
  AiAdminPermissionGuard,
  AiAttachmentController,
  AiAuditController,
  AiInterventionController,
  AiKnowledgeController,
  AiMcpController,
  AiMcpServerController,
  AiMemoryController,
  AiMemoryGovernanceController,
  AiModelProviderController,
  AiOpsController,
  AiQuotaController,
  AiSessionController,
  AiSessionGovernanceController,
  AiSkillController,
  AiToolMarketplaceController,
} from '../../../src/index';

function createExecContext(handler: any, controllerClass: any, secCtx: any): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => controllerClass,
    switchToHttp: () => ({
      getRequest: () => ({ __aiSecurityContext: secCtx }),
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

describe('15 Admin Controllers × 3-State Permission Matrix', () => {
  const reflector = new Reflector();

  it('covers all 15 controllers and enforces no-perm / view-only / manage / superadmin / platformOperator', async () => {
    expect(AI_ADMIN_CONTROLLERS).toHaveLength(15);

    let totalRoutes = 0;
    let protectedRoutes = 0;

    for (const ControllerClass of AI_ADMIN_CONTROLLERS) {
      const proto = ControllerClass.prototype;
      const methodNames = Object.getOwnPropertyNames(proto).filter(
        (m) => m !== 'constructor' && typeof proto[m] === 'function',
      );

      for (const methodName of methodNames) {
        const handler = proto[methodName];
        const routePath = Reflect.getMetadata(PATH_METADATA, handler);
        const httpMethod = Reflect.getMetadata(METHOD_METADATA, handler);
        if (routePath === undefined && httpMethod === undefined) continue;
        totalRoutes++;

        const required = reflector.getAllAndOverride<AiPermissionCode[]>(AI_PERMISSIONS_KEY, [
          handler,
          ControllerClass,
        ]);

        if (!required || required.length === 0) {
          // Public/authenticated route without specific permission code
          const guard = new AiAdminPermissionGuard(reflector);
          const ctx = createExecContext(
            handler,
            ControllerClass,
            createAiSecurityContext({ tenantId: 't1', userId: 'u1', permissions: [] }),
          );
          expect(await guard.canActivate(ctx)).toBe(true);
          continue;
        }

        protectedRoutes++;
        const guard = new AiAdminPermissionGuard(reflector);

        // 1. No permissions -> AI_PERMISSION_DENIED
        await expect(
          guard.canActivate(
            createExecContext(
              handler,
              ControllerClass,
              createAiSecurityContext({ tenantId: 't1', userId: 'u1', permissions: [] }),
            ),
          ),
        ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });

        // 1.5 Read-only admin (*:view + ai:assistant:use) -> denied on pure write/export routes
        if (!required.some((c) => c.endsWith(':view') || c === 'ai:assistant:use')) {
          const readonlyPerms = Object.values(AI_PERMISSIONS).filter(
            (c) => c.endsWith(':view') || c === 'ai:assistant:use',
          );
          await expect(
            guard.canActivate(
              createExecContext(
                handler,
                ControllerClass,
                createAiSecurityContext({
                  tenantId: 't1',
                  userId: 'readonly-user',
                  permissions: readonlyPerms,
                }),
              ),
            ),
          ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });
        }

        // 2. First required permission (e.g. *:view or *:manage) -> allowed (OR semantics)
        expect(
          await guard.canActivate(
            createExecContext(
              handler,
              ControllerClass,
              createAiSecurityContext({
                tenantId: 't1',
                userId: 'u1',
                permissions: [required[0]],
              }),
            ),
          ),
        ).toBe(true);

        // 3. SuperAdmin & PlatformOperator -> always allowed
        expect(
          await guard.canActivate(
            createExecContext(
              handler,
              ControllerClass,
              createAiSecurityContext({
                tenantId: 't1',
                userId: 'sa',
                isSuperAdmin: true,
                permissions: [],
              }),
            ),
          ),
        ).toBe(true);

        expect(
          await guard.canActivate(
            createExecContext(
              handler,
              ControllerClass,
              createAiSecurityContext({
                tenantId: 't1',
                userId: 'ops',
                isPlatformOperator: true,
                permissions: [],
              }),
            ),
          ),
        ).toBe(true);
      }
    }

    expect(totalRoutes).toBeGreaterThanOrEqual(55);
    expect(protectedRoutes).toBeGreaterThanOrEqual(50);
  });

  it('exercises core controller methods, parameter validation, and response headers', async () => {
    const sec = createAiSecurityContext({
      tenantId: 't1',
      userId: 'm1',
      isSuperAdmin: true,
      permissions: ['*'],
      metadata: { accountId: 'acc1' },
    });

    // 1. AiQuotaController
    const quotaProvider = {
      getPeriodUsage: vi.fn(async () => ({ used: 10 })),
      upsertQuotaConfig: vi.fn(async (_c, dto) => dto),
    };
    const quotaCtrl = new AiQuotaController(quotaProvider as any);
    expect(await quotaCtrl.getSummary(sec)).toEqual({ used: 10 });
    await quotaCtrl.updateConfig(sec, { monthlyTokenLimit: 1000 } as any);
    expect(quotaProvider.upsertQuotaConfig).toHaveBeenCalled();

    // 2. AiAttachmentController
    const parser = {
      parseBuffer: vi.fn(({ filename }) => ({ filename, text: 'parsed' })),
    };
    const attachCtrl = new AiAttachmentController(parser as any);
    await expect(attachCtrl.parseAttachment(undefined as any)).rejects.toBeInstanceOf(
      BusinessException,
    );
    const latin1Name = Buffer.from('制度文档.txt', 'utf8').toString('latin1');
    const parsed = await attachCtrl.parseAttachment({
      originalname: latin1Name,
      mimetype: 'text/plain',
      size: 4,
      buffer: Buffer.from('test'),
    });
    expect(parsed.filename).toBe('制度文档.txt');

    // 3. AiAuditController
    const auditAdapter = {
      queryLogs: vi.fn(async () => ({ items: [], total: 0 })),
      getLogById: vi.fn(async () => null),
      listEpochs: vi.fn(async () => []),
      verifyEpochChain: vi.fn(async () => ({ ok: true })),
      rolloverEpoch: vi.fn(async () => ({ id: 'ep-2' })),
      getRetentionRule: vi.fn(async () => ({ retentionDays: 180 })),
      upsertRetentionRule: vi.fn(async (_c, b) => b),
      exportLogs: vi.fn(async () => ({ contentType: 'text/csv', filename: 'a.csv', content: 'id,event\n1,test' })),
    };
    const auditCtrl = new AiAuditController(auditAdapter as any);
    await auditCtrl.listLogs(sec, {} as any);
    await auditCtrl.verifyChain(sec, {});
    const setHeader = vi.fn();
    const send = vi.fn();
    const status = vi.fn(() => ({ send }));
    await auditCtrl.exportLogs(sec, { setHeader, status } as any, 'csv');
    expect(setHeader).toHaveBeenCalledWith('Content-Type', expect.stringContaining('text/csv'));
    expect(send).toHaveBeenCalledWith('id,event\n1,test');

    // 4. AiInterventionController
    const fbAdapter = {
      listTickets: vi.fn(async () => ({ items: [], total: 0 })),
      getTicketById: vi.fn(async () => ({ id: 't1' })),
      resolveTicket: vi.fn(async () => ({ id: 't1', status: 'RESOLVED' })),
      dismissTicket: vi.fn(async () => ({ id: 't1', status: 'DISMISSED' })),
    };
    const intCtrl = new AiInterventionController(fbAdapter as any);
    await intCtrl.listTickets(sec, {} as any);
    await intCtrl.resolveTicket(sec, 't1', { resolutionNote: 'ok' });

    // 5. AiModelProviderController
    const providerSvc = {
      listProviders: vi.fn(async () => ({ items: [], presets: [] })),
      getCacheStats: vi.fn(() => ({ size: 0 })),
      createProvider: vi.fn(async (_c, b) => b),
      setDefaultProvider: vi.fn(async () => ({})),
      deleteProvider: vi.fn(async () => ({ deleted: true })),
      testProviderConnection: vi.fn(async () => ({ ok: true })),
    };
    const provCtrl = new AiModelProviderController(providerSvc as any);
    await provCtrl.listProviders(sec);
    await provCtrl.testProviderConnection(sec, 'p1');

    // 6. AiSessionController
    const storageSvc = {
      listSessions: vi.fn(async () => ({ items: [], total: 0 })),
      createSession: vi.fn(async () => ({ id: 's1' })),
      getSession: vi.fn(async () => ({ id: 's1' })),
      updateSession: vi.fn(async () => {}),
      deleteSession: vi.fn(async () => {}),
      clearSessions: vi.fn(async () => ({ count: 0 })),
      listMessages: vi.fn(async () => []),
    };
    const sessCtrl = new AiSessionController(storageSvc as any);
    await sessCtrl.listSessions(sec, {} as any);
    await sessCtrl.getSession(sec, 's1');

    // 7. AiMemoryController & AiMemoryGovernanceController
    const memSvc = {
      getOverview: vi.fn(async () => ({ items: [], settings: {} })),
      upsertManualMemory: vi.fn(async (_c, b) => b),
      updateMemory: vi.fn(async () => ({})),
      deleteMemory: vi.fn(async () => ({ deleted: true })),
      clearMemories: vi.fn(async () => ({ deletedCount: 0 })),
      updateSettings: vi.fn(async () => ({})),
      restoreMemory: vi.fn(async () => ({})),
    };
    const memCtrl = new AiMemoryController(memSvc as any);
    await memCtrl.listMemories(sec);

    const memGovProvider = {
      getPolicy: vi.fn(async () => ({ halfLifeDays: 30 })),
      upsertPolicy: vi.fn(async (_c, b) => b),
    };
    const memGovCtrl = new AiMemoryGovernanceController(memGovProvider as any);
    await memGovCtrl.getPolicy(sec);

    // 8. AiSessionGovernanceController
    const retSvc = {
      searchTenantSessions: vi.fn(async () => ({ items: [], total: 0 })),
      getPolicy: vi.fn(async () => ({ retentionDays: 90 })),
      upsertPolicy: vi.fn(async (_c, b) => b),
      transferSessions: vi.fn(async () => ({ transferredCount: 0 })),
      runRetentionSweep: vi.fn(async () => ({ archivedCount: 0, deletedCount: 0 })),
    };
    const sessGovCtrl = new AiSessionGovernanceController(retSvc as any);
    await sessGovCtrl.getPolicy(sec);

    // 9. AiKnowledgeController
    const kbProvider = {
      listDocuments: vi.fn(async () => []),
      ingestDocument: vi.fn(async () => ({ id: 'd1' })),
      deleteDocument: vi.fn(async () => ({ deleted: true })),
    };
    const hybridSearch = {
      search: vi.fn(async () => ({ hits: [] })),
    };
    const kbCtrl = new AiKnowledgeController(kbProvider as any, hybridSearch as any);
    await kbCtrl.listDocuments(sec);

    // 10. AiSkillController
    const skillReg = {
      resolveEffectiveSkills: vi.fn(async () => []),
      getSessionSkillOverrides: vi.fn(async () => ({})),
    };
    const skillGov = {
      listCustomSkills: vi.fn(async () => []),
      listAvailableTools: vi.fn(() => []),
      upsertTenantPolicy: vi.fn(async () => ({})),
      createCustomSkill: vi.fn(async () => ({ id: 'cs1' })),
    };
    const skillCtrl = new AiSkillController(skillReg as any, skillGov as any);
    await skillCtrl.listSkills(sec);

    // 11. AiMcpController & AiMcpServerController
    const mcpCfg = { listServers: vi.fn(async () => []) };
    const mcpClient = { getConnectionStatus: vi.fn(() => ({ state: 'connected' })) };
    const mcpCtrl = new AiMcpController(mcpCfg as any, mcpClient as any);
    await mcpCtrl.listServers(sec);

    const mcpServerSvc = {
      listPublicTools: vi.fn(() => []),
      handleJsonRpc: vi.fn(async () => ({ jsonrpc: '2.0', id: 1, result: {} })),
    };
    const mcpSrvCtrl = new AiMcpServerController(mcpServerSvc as any);
    expect(mcpSrvCtrl).toBeDefined();

    // 12. AiToolMarketplaceController
    const mktSvc = { listMarketplace: vi.fn(async () => ({ plugins: [] })) };
    const mktCtrl = new AiToolMarketplaceController(mktSvc as any);
    await mktCtrl.listPlugins(sec);

    // 13. AiOpsController
    const opsProv = {
      getMetricsSummary: vi.fn(async () => ({})),
      listTraces: vi.fn(async () => ({ items: [] })),
      getTraceById: vi.fn(async () => null),
    };
    const opsCtrl = new AiOpsController(undefined, opsProv as any);
    await opsCtrl.getSummary(sec);
  });
});
