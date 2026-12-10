import { describe, it, expect, vi } from 'vitest';
import { createAiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiAttachmentController } from '../../../src/controllers/admin/ai-attachment.controller';
import { AiAuditController } from '../../../src/controllers/admin/ai-audit.controller';
import { AiInterventionController } from '../../../src/controllers/admin/ai-intervention.controller';
import { AiKnowledgeController } from '../../../src/controllers/admin/ai-knowledge.controller';
import { AiMcpServerController } from '../../../src/controllers/admin/ai-mcp-server.controller';
import { AiMcpController } from '../../../src/controllers/admin/ai-mcp.controller';
import { AiMemoryGovernanceController } from '../../../src/controllers/admin/ai-memory-governance.controller';
import { AiMemoryController } from '../../../src/controllers/admin/ai-memory.controller';
import { AiModelProviderController } from '../../../src/controllers/admin/ai-model-provider.controller';
import { AiOpsController } from '../../../src/controllers/admin/ai-ops.controller';
import { AiQuotaController } from '../../../src/controllers/admin/ai-quota.controller';
import { AiSessionGovernanceController } from '../../../src/controllers/admin/ai-session-governance.controller';
import { AiSessionController } from '../../../src/controllers/admin/ai-session.controller';
import { AiSkillController } from '../../../src/controllers/admin/ai-skill.controller';
import { AiToolMarketplaceController } from '../../../src/controllers/admin/ai-tool-marketplace.controller';

describe('Admin Controllers Endpoints Coverage', () => {
  const sec = createAiSecurityContext({
    tenantId: 't1',
    userId: 'u1',
    accountId: 'acc1',
    permissions: ['*'],
    isSuperAdmin: true,
    isPlatformOperator: true,
  });

  it('exercises all endpoints across all 15 admin controllers', async () => {
    // 1. AiSessionController
    const storageSvc = {
      listSessions: vi.fn(async () => ({ items: [{ id: 's1' }], total: 1 })),
      clearSessions: vi.fn(async () => ({ deletedCount: 1 })),
      createSession: vi.fn(async () => ({ id: 's1' })),
      getSession: vi.fn(async () => ({ id: 's1', title: 'S1' })),
      updateSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
      listMessages: vi.fn(async () => [{ id: 'm1', role: 'user', content: 'hi' }]),
    };
    const sessGov = {
      getShareByToken: vi.fn(async () => ({ shareToken: 'tok1' })),
      revokeShare: vi.fn(async () => ({ revoked: true })),
      forkSession: vi.fn(async () => ({ newSession: { id: 's2' } })),
      listBranches: vi.fn(async () => []),
      listSharesBySession: vi.fn(async () => []),
      createShare: vi.fn(async () => ({ shareToken: 'tok2' })),
      searchTenantSessions: vi.fn(async () => ({ items: [], total: 0 })),
      getRetentionPolicy: vi.fn(async () => ({ retentionDays: 90 })),
      upsertRetentionPolicy: vi.fn(async (_c, b) => b),
      runRetentionSweep: vi.fn(async () => ({ purgedSessions: 0 })),
      transferMemberSessions: vi.fn(async () => ({ transferredCount: 1 })),
    };
    const taskRegistry = {
      clearSessionTasks: vi.fn(),
      getActiveTaskBySession: vi.fn(() => null),
    };
    const sessCtrl = new AiSessionController(
      storageSvc as any,
      taskRegistry as any,
      sessGov as any,
      sessGov as any,
      undefined,
      undefined,
    );
    await sessCtrl.listSessions(sec, '10', '0', undefined, 'all');
    await sessCtrl.clearSessions(sec);
    await sessCtrl.createSession(sec, { title: 'New' } as any);
    await sessCtrl.getSharedSnapshot(sec, 'tok1');
    await sessCtrl.revokeSharedSnapshot(sec, 'tok1');
    await sessCtrl.getSession(sec, 's1');
    await sessCtrl.updateSession(sec, 's1', { title: 'Updated' } as any);
    await sessCtrl.autoTitle(sec, 's1', { prompt: 'hello' } as any);
    await sessCtrl.deleteSession(sec, 's1');
    await sessCtrl.listMessages(sec, 's1');
    await sessCtrl.forkSession(sec, 's1', { messageId: 'm1' } as any);
    await sessCtrl.listBranches(sec, 's1');
    await sessCtrl.listSessionShares(sec, 's1');
    await sessCtrl.createSessionShare(sec, 's1', { title: 'Share' } as any);

    // 2. AiSessionGovernanceController
    const retentionSvc = {
      searchTenantSessions: vi.fn(async () => ({ items: [], total: 0 })),
      getPolicy: vi.fn(async () => ({ retentionDays: 90 })),
      upsertPolicy: vi.fn(async (_c, b) => b),
      runRetentionSweep: vi.fn(async () => ({ purgedSessions: 0 })),
      transferMemberSessions: vi.fn(async () => ({ transferredCount: 1 })),
    };
    const govCtrl = new AiSessionGovernanceController(retentionSvc as any);
    await govCtrl.searchSessions(sec, 'q', 'u1', 'active', '10', '0');
    await govCtrl.getPolicy(sec);
    await govCtrl.updatePolicy(sec, { retentionDays: 30 } as any);
    await govCtrl.triggerSweep(sec);
    await govCtrl.transferMemberSessions(sec, { fromMemberId: 'm1', toMemberId: 'm2' } as any);

    // 3. AiModelProviderController
    const provSvc = {
      listProviders: vi.fn(async () => ({ items: [], presets: [] })),
      createProvider: vi.fn(async (_c, b) => b),
      updateProvider: vi.fn(async (_c, id, b) => ({ id, ...b })),
      setDefaultProvider: vi.fn(async () => ({ ok: true })),
      deleteProvider: vi.fn(async () => ({ deleted: true })),
      testProviderConnection: vi.fn(async () => ({ ok: true })),
    };
    const provCtrl = new AiModelProviderController(provSvc as any);
    await provCtrl.listProviders(sec);
    await provCtrl.createProvider(sec, { providerId: 'p1' } as any);
    await provCtrl.updateProvider(sec, 'p1', { displayName: 'P1' } as any);
    await provCtrl.setDefaultProvider(sec, 'p1');
    await provCtrl.deleteProvider(sec, 'p1');
    await provCtrl.testProviderConnection(sec, 'p1');

    // 4. AiKnowledgeController
    const kbSvc = {
      listDocuments: vi.fn(async () => []),
      ingestDocument: vi.fn(async (_c, d) => ({ id: 'doc1', ...d })),
      deleteDocument: vi.fn(async () => ({ deleted: true })),
      search: vi.fn(async () => []),
    };
    const kbCtrl = new AiKnowledgeController(kbSvc as any);
    await kbCtrl.listDocuments(sec, 'hr');
    await kbCtrl.ingestDocument(sec, undefined, { title: 'Doc', content: 'Hello world' } as any);
    await kbCtrl.deleteDocument(sec, 'doc1');
    await kbCtrl.searchKnowledge(sec, { query: 'leave', topK: 5 } as any);

    // 5. AiInterventionController
    const intSvc = {
      listTickets: vi.fn(async () => ({ items: [], total: 0 })),
      getTicket: vi.fn(async () => ({ id: 't1' })),
      resolveTicket: vi.fn(async () => ({ id: 't1', status: 'RESOLVED' })),
      dismissTicket: vi.fn(async () => ({ id: 't1', status: 'DISMISSED' })),
    };
    const intCtrl = new AiInterventionController(intSvc as any);
    await intCtrl.listTickets(sec, {} as any);
    await intCtrl.getTicket(sec, 't1');
    await intCtrl.resolveTicket(sec, 't1', { resolutionNote: 'fixed' });
    await intCtrl.dismissTicket(sec, 't1', { reason: 'ignored' });

    // 6. AiAuditController
    const auditSvc = {
      queryLogs: vi.fn(async () => ({ items: [], total: 0 })),
      getLogDetail: vi.fn(async () => ({ id: 'log1' })),
      listEpochs: vi.fn(async () => []),
      verifyEpochChain: vi.fn(async () => ({ intact: true })),
      rolloverEpoch: vi.fn(async () => ({ id: 'ep2' })),
      getRetentionRule: vi.fn(async () => ({ retentionDays: 180 })),
      updateRetentionRule: vi.fn(async (_c, b) => b),
      exportLogs: vi.fn(async () => ({
        contentType: 'application/json',
        filename: 'audit.json',
        content: '[]',
      })),
    };
    const auditCtrl = new AiAuditController(auditSvc as any);
    await auditCtrl.listLogs(sec, {} as any);
    await auditCtrl.getLogDetail(sec, 'log1');
    await auditCtrl.listEpochs(sec);
    await auditCtrl.verifyChain(sec, { epochId: 'ep1' });
    await auditCtrl.rolloverEpoch(sec);
    await auditCtrl.getRetentionRule(sec);
    await auditCtrl.updateRetentionRule(sec, { retentionDays: 365 } as any);
    const send = vi.fn();
    await auditCtrl.exportLogs(sec, { setHeader: vi.fn(), status: vi.fn(() => ({ send })) } as any, 'json');

    // 7. AiMemoryController & AiMemoryGovernanceController
    const memSvc = {
      getOverview: vi.fn(async () => ({ items: [], settings: {} })),
      createMemory: vi.fn(async (_c, b) => b),
      updateSettings: vi.fn(async (_c, b) => b),
      updateMemory: vi.fn(async (_c, id, b) => ({ id, ...b })),
      restoreMemory: vi.fn(async (_c, id) => ({ id })),
      deleteMemory: vi.fn(async () => ({ deleted: true })),
      clearMemories: vi.fn(async () => ({ deletedCount: 0 })),
    };
    const memCtrl = new AiMemoryController(memSvc as any);
    await memCtrl.listMemories(sec);
    await memCtrl.createMemory(sec, { content: 'fact' } as any);
    await memCtrl.updateSettings(sec, { autoExtractEnabled: true } as any);
    await memCtrl.updateMemory(sec, 'mem1', { content: 'fact2' } as any);
    await memCtrl.restoreMemory(sec, 'mem1');
    await memCtrl.deleteMemory(sec, 'mem1');
    await memCtrl.clearMemories(sec);

    const memGovSvc = {
      getPolicy: vi.fn(async () => ({ halfLifeDays: 30 })),
      upsertPolicy: vi.fn(async (_c, b) => b),
    };
    const memCleanupJob = {
      runForTenant: vi.fn(async () => ({ decayedCount: 0 })),
    };
    const memGovCtrl = new AiMemoryGovernanceController(memGovSvc as any, memCleanupJob as any);
    await memGovCtrl.getPolicy(sec);
    await memGovCtrl.updatePolicy(sec, { halfLifeDays: 60 } as any);
    await memGovCtrl.runGovernance(sec);

    // 8. AiSkillController
    const skillReg = {
      resolveEffectiveSkills: vi.fn(async () => [{ id: 's1', name: 'Skill 1' }]),
      upsertTenantPolicy: vi.fn(async (_c, id, policy) => ({ id, policy })),
      getSkillDetail: vi.fn(async () => ({ id: 's1' })),
    };
    const customSkillSvc = {
      listCustomSkills: vi.fn(async () => []),
      createSkill: vi.fn(async (_c, b) => b),
      getSkill: vi.fn(async () => ({ id: 'cs1' })),
      updateSkill: vi.fn(async (_c, id, b) => ({ id, ...b })),
      setSkillStatus: vi.fn(async (_c, id, status) => ({ id, status })),
      deleteSkill: vi.fn(async () => true),
      listSkillVersions: vi.fn(async () => []),
      rollbackSkill: vi.fn(async () => ({ id: 'cs1', version: 1 })),
    };
    const skillCtrl = new AiSkillController(skillReg as any, customSkillSvc as any);
    await skillCtrl.listSkills(sec);
    await skillCtrl.updateTenantPolicy(sec, 's1', { policy: 'optional' } as any);
    await skillCtrl.listStudioSkills(sec);
    await skillCtrl.createStudioSkill(sec, { id: 'cs1', name: 'CS1' } as any);
    await skillCtrl.updateStudioSkill(sec, 'cs1', { name: 'CS1-v2' } as any);
    await skillCtrl.deleteStudioSkill(sec, 'cs1');
    await skillCtrl.listStudioSkillVersions(sec, 'cs1');
    await skillCtrl.rollbackStudioSkill(sec, 'cs1', { targetVersion: 1, changeNote: 'revert' } as any);

    // 9. AiToolMarketplaceController
    const mktSvc = {
      listMarketplace: vi.fn(async () => []),
      installPlugin: vi.fn(async (_c, k) => ({ pluginKey: k })),
      togglePlugin: vi.fn(async (_c, k, b) => ({ pluginKey: k, enabled: b })),
      uninstallPlugin: vi.fn(async () => ({ uninstalled: true })),
    };
    const mktCtrl = new AiToolMarketplaceController(mktSvc as any);
    await mktCtrl.listPlugins(sec);
    await mktCtrl.installPlugin(sec, 'mcp-feishu', { config: {} } as any);
    await mktCtrl.togglePlugin(sec, 'mcp-feishu', { enabled: false } as any);
    await mktCtrl.uninstallPlugin(sec, 'mcp-feishu');

    // 10. AiMcpController & AiMcpServerController
    const mcpCfgSvc = {
      listServers: vi.fn(async () => [{ serverKey: 's1', name: 'S1', transport: 'sse', url: 'https://a' }]),
      upsertServer: vi.fn(async (_c, b) => b),
      deleteServer: vi.fn(async () => true),
      getServer: vi.fn(async () => ({ serverKey: 's1', name: 'S1', transport: 'sse', url: 'https://a' })),
    };
    const mcpClientSvc = {
      getServerRuntimeState: vi.fn(() => 'connected'),
      getToolsForServer: vi.fn(() => []),
      connectServer: vi.fn(async () => ({ status: 'connected' })),
      disconnectServer: vi.fn(async () => undefined),
      reconnectServer: vi.fn(async () => ({ status: 'connected' })),
      refreshServerAuthAndRetry: vi.fn(async () => ({ refreshed: true })),
      listResources: vi.fn(async () => []),
      readResource: vi.fn(async () => ({ contents: [] })),
      listPrompts: vi.fn(async () => []),
      getPrompt: vi.fn(async () => ({ messages: [] })),
      submitElicitationResponse: vi.fn(async () => ({ accepted: true })),
    };
    const mcpCtrl = new AiMcpController(mcpCfgSvc as any, mcpClientSvc as any);
    await mcpCtrl.listServers(sec);
    await mcpCtrl.upsertServer(sec, { serverKey: 's1', name: 'S1', transport: 'sse', url: 'https://a' } as any);
    await mcpCtrl.deleteServer(sec, 's1');
    await mcpCtrl.reconnectServer(sec, 's1');
    await mcpCtrl.oauthRefresh(sec, 's1', { token: 'new-tok' } as any);
    await mcpCtrl.listResources(sec, 's1');
    await mcpCtrl.readResource(sec, 's1', { uri: 'res://1' } as any);
    await mcpCtrl.listPrompts(sec, 's1');
    await mcpCtrl.getPrompt(sec, 's1', { name: 'p1', arguments: {} } as any);
    await mcpCtrl.respondElicitation(sec, 's1', 'el1', { action: 'accept' } as any);

    const mcpServer = {
      handleJsonRpc: vi.fn(async () => ({ jsonrpc: '2.0', id: 1, result: {} })),
    };
    const mcpServerCtrl = new AiMcpServerController(mcpServer as any);
    await mcpServerCtrl.handleRpc(
      sec,
      { jsonrpc: '2.0', id: 1, method: 'tools/list' } as any,
      { status: vi.fn(() => ({ json: vi.fn(), send: vi.fn() })), json: vi.fn() } as any,
    );

    // 11. AiOpsController
    const opsTraceProv = {
      getMetricsSummary: vi.fn(async () => ({ totalRequests: 1 })),
      listTraces: vi.fn(async () => ({ items: [], total: 0 })),
      getTraceById: vi.fn(async () => ({ traceId: 'tr1' })),
    };
    const opsFeedbackProv = {
      upsertFeedback: vi.fn(async (_c, b) => b),
      listFeedback: vi.fn(async () => ({ items: [], total: 0 })),
      getFeedbackSummary: vi.fn(async () => ({ upCount: 1, downCount: 0 })),
    };
    const opsQuotaSvc = {
      getPeriodUsage: vi.fn(async () => ({ usedTokens: 0 })),
      upsertQuota: vi.fn(async (_c, b) => b),
    };
    const opsCtrl = new AiOpsController(
      undefined,
      opsQuotaSvc as any,
      undefined,
      opsTraceProv as any,
      opsFeedbackProv as any,
    );
    await opsCtrl.getSummary(sec, '24h');
    await opsCtrl.listTraces(sec, {} as any);
    await opsCtrl.getTraceDetail(sec, 'tr1');
    await opsCtrl.updateBudget(sec, { monthlyBudgetCny: 100 } as any);
    await opsCtrl.submitFeedback(sec, { messageId: 'm1', rating: 'up' } as any);
    await opsCtrl.listFeedback(sec, {} as any);

    // 12. AiQuotaController & AiAttachmentController
    const quotaCtrl = new AiQuotaController({
      getPeriodUsage: vi.fn(async () => ({ used: 0 })),
      upsertQuotaConfig: vi.fn(async (_c, b) => b),
    } as any);
    await quotaCtrl.getSummary(sec);
    await quotaCtrl.updateConfig(sec, { monthlyTokenLimit: 1000 } as any);

    const attCtrl = new AiAttachmentController({
      parseBuffer: vi.fn(({ filename }) => ({ filename, text: 'ok' })),
    } as any);
    const parsed = await attCtrl.parseAttachment({
      originalname: 'doc.txt',
      mimetype: 'text/plain',
      size: 2,
      buffer: Buffer.from('ok'),
    });
    expect(parsed.filename).toBe('doc.txt');
  });
});
