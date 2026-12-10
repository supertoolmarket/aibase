import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { ExecutionMode, TaskStatus, createAiSecurityContext } from '@supertoolmarket/ai-agent-core';
import {
  PostgresAiAuditAdapter,
  PostgresAiCustomSkillAdapter,
  PostgresAiFallbackAdapter,
  PostgresAiFeedbackAdapter,
  PostgresAiKnowledgeAdapter,
  PostgresAiMcpConfigAdapter,
  PostgresAiMemoryAdapter,
  PostgresAiMemoryGovernanceAdapter,
  PostgresAiOpsTraceAdapter,
  PostgresAiProviderConfigService,
  PostgresAiQuotaAdapter,
  PostgresAiSessionGovernanceAdapter,
  PostgresAiSkillPolicyAdapter,
  PostgresAiStorageService,
  PostgresAiToolMarketplaceAdapter,
  PostgresLedgerStorageAdapter,
  PostgresTaskStorageAdapter,
  PostgresTenantDbExecutor,
  getStandaloneAiAgentSchemaSql,
} from '../../src/index';

describe('Standalone PostgreSQL Storage Adapters & RLS Integration', () => {
  const dbName = `ai_agent_pg_test_${Date.now()}`;
  const rlsRole = `ai_rls_user_${Date.now()}`;
  const adminConfig = {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_ADMIN_USER || 'superme',
    password: process.env.DB_ADMIN_PASSWORD || 'superme',
  };

  let adminPool: pg.Pool;
  let dbAdminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let executor: PostgresTenantDbExecutor;

  beforeAll(async () => {
    adminPool = new pg.Pool({ ...adminConfig, database: 'postgres' });
    await adminPool.query(`CREATE DATABASE "${dbName}"`);

    dbAdminPool = new pg.Pool({ ...adminConfig, database: dbName });
    await dbAdminPool.query(getStandaloneAiAgentSchemaSql());
    await dbAdminPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${rlsRole}') THEN
          CREATE ROLE ${rlsRole} WITH LOGIN PASSWORD 'rls_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO ${rlsRole};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${rlsRole};
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${rlsRole};
    `);

    runtimePool = new pg.Pool({
      host: adminConfig.host,
      port: adminConfig.port,
      user: rlsRole,
      password: 'rls_test_pw',
      database: dbName,
    });
    executor = new PostgresTenantDbExecutor(runtimePool);
  });

  afterAll(async () => {
    await runtimePool?.end().catch(() => {});
    await dbAdminPool?.end().catch(() => {});
    if (adminPool) {
      await adminPool
        .query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        )
        .catch(() => {});
      await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {});
      await adminPool.query(`DROP ROLE IF EXISTS ${rlsRole}`).catch(() => {});
      await adminPool.end().catch(() => {});
    }
  });

  it('exercises all 17 PG adapters under standalone schema + NOBYPASSRLS isolation', async () => {
    const tenantA = 'tenant_a';
    const tenantB = 'tenant_b';
    const ctxA = { tenantId: tenantA, memberId: 'mem_a', accountId: 'acc_a' };
    const ctxB = { tenantId: tenantB, memberId: 'mem_b', accountId: 'acc_b' };

    const aiStorage = new PostgresAiStorageService(executor);
    const taskStorage = new PostgresTaskStorageAdapter(executor);
    const ledgerStorage = new PostgresLedgerStorageAdapter(executor);
    const auditAdapter = new PostgresAiAuditAdapter(executor, undefined, dbAdminPool);
    const fallbackAdapter = new PostgresAiFallbackAdapter(executor, undefined, auditAdapter);
    const providerSvc = new PostgresAiProviderConfigService(executor);
    const memoryAdapter = new PostgresAiMemoryAdapter(executor);
    const memGovAdapter = new PostgresAiMemoryGovernanceAdapter(executor);
    const kbAdapter = new PostgresAiKnowledgeAdapter(executor);
    const skillPolicyAdapter = new PostgresAiSkillPolicyAdapter(executor);
    const customSkillAdapter = new PostgresAiCustomSkillAdapter(executor);
    const marketplaceAdapter = new PostgresAiToolMarketplaceAdapter(executor);
    const opsTraceAdapter = new PostgresAiOpsTraceAdapter(executor);
    const feedbackAdapter = new PostgresAiFeedbackAdapter(executor);
    const mcpAdapter = new PostgresAiMcpConfigAdapter(executor);
    const quotaAdapter = new PostgresAiQuotaAdapter(executor);
    const sessionGovAdapter = new PostgresAiSessionGovernanceAdapter(executor);

    // 1. Session & Messages
    const sessA = await aiStorage.createSession(ctxA, { title: 'Standalone Test' });
    await aiStorage.upsertMessages(ctxA, sessA.id, [
      { id: 'm1', role: 'user', content: 'Hello', parts: [{ type: 'text', text: 'Hello' }] },
      {
        id: 'm2',
        role: 'assistant',
        content: 'World',
        parts: [{ type: 'text', text: 'World' }],
        toolCalls: [{ toolCallId: 'tc1', toolName: 'ping', args: {}, state: 'result', result: { ok: true } }],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
    ]);
    await aiStorage.listSessions(ctxA, { keyword: 'Standalone', limit: 5, offset: 0 });
    const listB = await aiStorage.listSessions(ctxB, {});
    expect(listB.items).toHaveLength(0);
    expect((await aiStorage.getSession(ctxA, sessA.id))?.id).toBe(sessA.id);
    expect(await aiStorage.getSession(ctxA, 'nonexistent_sess')).toBeNull();
    await aiStorage.ensureSessionExists(ctxA, 'sess_ensured_1', 'Ensured');
    await aiStorage.updateSession(ctxA, sessA.id, {
      title: 'Updated Title',
      pinned: true,
      archived: false,
      metadata: { tag: 'v1' },
    });
    expect((await aiStorage.listMessages(ctxA, sessA.id)).messages.length).toBeGreaterThanOrEqual(2);
    await skillPolicyAdapter.getSessionSkillOverrides(ctxA, sessA.id);
    await skillPolicyAdapter.updateSessionSkillOverrides(ctxA, sessA.id, { 'skill-ov': true });
    await skillPolicyAdapter.updateSessionSkillOverrides(ctxA, sessA.id, {});

    // 2. Task & Ledger + Fallback
    const run = await taskStorage.createTaskRun(ctxA, { sessionId: sessA.id, prompt: 'Run step' });
    expect((await taskStorage.getTaskRun(ctxA, run.id))?.id).toBe(run.id);
    await taskStorage.transitionState(ctxA, run.id, run.status as any, 'running' as any);
    await taskStorage.appendCheckpoint(ctxA, run.id, {
      stepIndex: 1,
      messages: [],
      createdAt: new Date().toISOString(),
    } as any);
    await taskStorage.incrementStreamEpoch(ctxA, run.id);
    await taskStorage.findUnfinishedTaskRuns([TaskStatus.RUNNING], ctxA);
    const tx = await taskStorage.beginTransaction(ctxA);
    const locked = await taskStorage.getTaskRunForUpdate(ctxA, run.id, tx);
    expect(locked?.id).toBe(run.id);
    await tx.commit();

    const idemKey = `idem_${Date.now()}`;
    const bound = await ledgerStorage.preBindLedger(ctxA, {
      taskRunId: run.id,
      tenantId: tenantA,
      stepIndex: 1,
      callIndex: 0,
      toolName: 'write_tool',
      idempotencyKey: idemKey,
      writeProtocol: 'intra_db_transaction',
      isWriteOperation: true,
      callStatus: 'pending_call',
      inputArgs: { amount: 10 },
    });
    expect((await ledgerStorage.getLedger(ctxA, bound.ledger.id))?.id).toBe(bound.ledger.id);
    expect((await ledgerStorage.getLedgerByIdempotencyKey(ctxA, run.id, idemKey))?.id).toBe(bound.ledger.id);
    expect(await ledgerStorage.hasAnyWriteOperations(ctxA, run.id)).toBe(true);
    expect(await ledgerStorage.listWriteOperations(ctxA, run.id)).toHaveLength(1);
    const tok = await ledgerStorage.atomicIncrementFencingToken(ctxA, bound.ledger.id);
    await ledgerStorage.atomicTakeoverLease(ctxA, bound.ledger.id, 'worker-2', 5000, tok);
    await ledgerStorage.updateLedgerStatus(ctxA, bound.ledger.id, 'call_completed', {
      outputResult: { ok: true },
    });
    const fb = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
      taskId: run.id,
      sessionId: sessA.id,
      failedStepIndex: 2,
      failedToolName: 'step2',
      errorMessage: 'boom',
    });
    expect(fb.created).toBe(true);
    expect((await fallbackAdapter.listTickets(ctxB, {})).items).toHaveLength(0);
    await fallbackAdapter.getTicket(ctxA, fb.ticket!.id);
    await fallbackAdapter.resolveTicket(ctxA, fb.ticket!.id, 'resolved');
    const run2 = await taskStorage.createTaskRun(ctxA, { sessionId: sessA.id, prompt: 'Run step 2' });
    const fb2 = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
      taskId: run2.id,
      sessionId: sessA.id,
      failedStepIndex: 1,
      failedToolName: 'step1',
      errorMessage: 'boom 2',
    });
    if (fb2.ticket) {
      await fallbackAdapter.dismissTicket(ctxA, fb2.ticket.id, 'dismissed');
    }

    // 3. Audit & Chain Verify
    const verifyRes = await auditAdapter.verifyEpochChain(ctxA);
    expect(verifyRes.intact).toBe(true);
    const logsA = await auditAdapter.queryLogs(ctxA, {});
    expect(logsA.items.length).toBeGreaterThan(0);
    await auditAdapter.getLogDetail(ctxA, logsA.items[0].id);
    await auditAdapter.listEpochs(ctxA);
    await auditAdapter.getRetentionRule(ctxA);
    await auditAdapter.updateRetentionRule(ctxA, { retentionDays: 180 });
    await auditAdapter.exportLogs(ctxA, 'json', {});
    await auditAdapter.exportLogs(ctxA, 'csv', {});
    await auditAdapter.rolloverEpoch(ctxA);
    const cleanupAuditRes = await auditAdapter.cleanupExpiredEpochsViaScheduler();
    expect(cleanupAuditRes.tenantsScanned).toBeGreaterThanOrEqual(0);
    const noSchedAudit = new PostgresAiAuditAdapter(executor, undefined, undefined);
    await expect(noSchedAudit.cleanupExpiredEpochsViaScheduler()).rejects.toThrow('AI_AGENT_SCHEDULER_DATABASE_POOL');

    // 4. Provider Config (encrypted API key + RLS)
    const prov = await providerSvc.createProvider(ctxA, {
      providerId: 'ds-standalone',
      displayName: 'DeepSeek',
      driverType: 'deepseek',
      defaultModelId: 'deepseek-chat',
      apiKey: 'sk-secret-standalone',
      isDefault: true,
    });
    expect(prov.providerId).toBe('ds-standalone');
    expect((await providerSvc.listProviders(ctxB)).items).toHaveLength(0);
    await providerSvc.updateProvider(ctxA, prov.id, { displayName: 'DeepSeek V2' });
    await providerSvc.setDefaultProvider(ctxA, prov.id);
    await providerSvc.resolveProviderForChat({ tenantId: tenantA, providerId: 'ds-standalone' });
    await providerSvc.deleteProvider(ctxA, prov.id);

    // 5. Memory & Governance
    const mem = await memoryAdapter.upsertMemory(ctxA, {
      category: 'preference',
      factKey: 'lang',
      content: 'zh-CN',
    });
    expect(mem.content).toBe('zh-CN');
    expect((await memoryAdapter.listMemories(ctxB, {})).length).toBe(0);
    await memoryAdapter.getSettings(ctxA);
    await memoryAdapter.getMemoryById(ctxA, mem.id);
    await memoryAdapter.updateMemory(ctxA, mem.id, { content: 'en-US' });
    await memoryAdapter.updateSettings(ctxA, { autoExtractEnabled: true });
    await memoryAdapter.deleteMemory(ctxA, mem.id);
    await memoryAdapter.restoreMemory(ctxA, mem.id);
    await memGovAdapter.upsertPolicy(ctxA, { halfLifeDays: 45 });
    expect((await memGovAdapter.getPolicy(ctxA)).halfLifeDays).toBe(45);
    await memGovAdapter.listGovernanceCandidates(ctxA, { staleDays: 1, limit: 10 });
    await memGovAdapter.applyArchiveBatch(ctxA, []);
    await memGovAdapter.restoreMemory(ctxA, mem.id);

    // 6. Knowledge
    const doc = await kbAdapter.replaceDocumentWithChunks(ctxA, {
      title: 'Policy',
      categoryId: 'hr',
      fileName: 'policy.md',
      mimeType: 'text/markdown',
      fileSize: 24,
      contentHash: 'sha256_policy_1',
      parentChunks: [{ id: 'pc1', chunkIndex: 0, content: 'Annual leave is 15 days', tokenCount: 5 }],
      childChunks: [
        { id: 'cc1', parentChunkId: 'pc1', chunkIndex: 0, content: 'Annual leave is 15 days', tokenCount: 5 },
      ],
    });
    expect(doc.title).toBe('Policy');
    expect(await kbAdapter.listDocuments(ctxB, {})).toHaveLength(0);
    expect(await kbAdapter.listDocuments(ctxA, { categoryId: 'hr' })).toHaveLength(1);
    await kbAdapter.getDocument(ctxA, doc.id);
    expect(await kbAdapter.searchSparse(ctxA, { query: '   ', limit: 5 })).toHaveLength(0);
    expect(await kbAdapter.searchSparse(ctxA, { query: 'leave', categoryIds: ['hr'], limit: 5 })).toHaveLength(1);
    expect(await kbAdapter.searchSparse(ctxA, { query: 'a', limit: 5 })).toHaveLength(0);
    expect(await kbAdapter.getParentChunksByIds(ctxA, [])).toHaveLength(0);
    await kbAdapter.searchSparse(ctxA, { query: 'leave', limit: 5 });
    await kbAdapter.searchDense(ctxA, { embedding: [0.1, 0.2, 0.3], limit: 5 });
    await kbAdapter.getParentChunksByIds(ctxA, ['pc1']);

    // 7. Skills & Marketplace & MCP
    await skillPolicyAdapter.upsertTenantPolicy(ctxA, 'approval-audit', 'optional');
    expect((await skillPolicyAdapter.listTenantPolicies(ctxA)).length).toBeGreaterThanOrEqual(1);
    const cs = await customSkillAdapter.createCustomSkill(ctxA, {
      id: 'custom-check',
      name: 'Custom Check',
      description: 'desc',
      instructionPrompt: 'prompt',
      triggerKeywords: ['check'],
    });
    expect(cs.id).toBe('custom-check');
    await customSkillAdapter.listCustomSkills(ctxA);
    await customSkillAdapter.getCustomSkillById(ctxA, cs.recordId!);
    await customSkillAdapter.getCustomSkillByKey(ctxA, cs.id);
    await customSkillAdapter.updateCustomSkill(ctxA, cs.recordId!, { name: 'Custom Check V2' });
    await customSkillAdapter.updateCustomSkillStatus(ctxA, cs.recordId!, 'published');
    await customSkillAdapter.listSkillVersions(ctxA, cs.recordId!);
    await customSkillAdapter.rollbackSkillVersion(ctxA, cs.recordId!, 1, 'revert to v1');
    await customSkillAdapter.deleteCustomSkill(ctxA, cs.recordId!);
    await marketplaceAdapter.upsertInstallation(ctxA, {
      pluginKey: 'mcp-feishu',
      enabled: true,
      configCiphertext: 'enc',
      configMasked: { token: '***' },
      hasSecretConfig: true,
    });
    await marketplaceAdapter.getInstallation(ctxA, 'mcp-feishu');
    await marketplaceAdapter.listInstallations(ctxA);
    await marketplaceAdapter.setInstallationEnabled(ctxA, 'mcp-feishu', false);
    await marketplaceAdapter.deleteInstallation(ctxA, 'mcp-feishu');
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv1',
      name: 'Server 1',
      transport: 'sse',
      url: 'https://mcp.local/sse',
      authType: 'bearer',
      authToken: 'secret-tok',
    });
    // insert with defaults
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv_def',
    });
    const srvDef = await mcpAdapter.getServerByKey(ctxA, 'srv_def');
    expect(srvDef?.displayName).toBe('srv_def');
    expect(srvDef?.transportType).toBe('streamable_http');

    // update srv_def where existing has no authToken
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv_def',
      timeoutMs: 25000,
    });

    // update srv1 with minimal dto (existing fallback for all fields)
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv1',
    });
    // update srv1 with explicit endpointUrl and command
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv1',
      endpointUrl: 'https://mcp.local/updated',
      command: 'node',
    });
    await mcpAdapter.deleteServer(ctxA, 'srv_def');
    expect(await mcpAdapter.listServers(ctxB)).toHaveLength(0);
    await mcpAdapter.listServers(ctxA);
    await mcpAdapter.getServerByKey(ctxA, 'srv1');
    await mcpAdapter.getDecryptedAuthToken(ctxA, 'srv1');
    await mcpAdapter.updateServerStatus(ctxA, 'srv1', 'CONNECTED', null);
    await mcpAdapter.updateAuthToken(ctxA, 'srv1', 'secret-tok-2', 'CONNECTED');
    await mcpAdapter.upsertServer(ctxA, {
      serverKey: 'srv1',
      displayName: 'Server 1 Renamed',
      enabled: false,
      timeoutMs: 12000,
    });
    const srvRenamed = await mcpAdapter.getServerByKey(ctxA, 'srv1');
    expect(srvRenamed?.displayName).toBe('Server 1 Renamed');
    await mcpAdapter.deleteServer(ctxA, 'srv1');

    // 8. Quota, Ops Trace & Feedback
    const defQuotaB = await quotaAdapter.getQuotaConfig(ctxB);
    expect(defQuotaB.rpmLimit).toBe(60);
    expect(defQuotaB.monthlyBudgetCny).toBeNull();

    await quotaAdapter.upsertQuotaConfig(ctxB, {});
    await quotaAdapter.upsertQuotaConfig(ctxB, {
      monthlyBudgetCny: null,
      budgetWarnRatio: 0.5,
      budgetHardCapEnabled: false,
    });
    const quotaBConfig = await quotaAdapter.getQuotaConfig(ctxB);
    expect(quotaBConfig.budgetWarnRatio).toBe(0.5);
    expect(quotaBConfig.budgetHardCapEnabled).toBe(false);

    await quotaAdapter.upsertQuotaConfig(ctxB, {
      rpmLimit: 120,
    });
    // Upsert with undefined memberId to test null updatedBy
    await quotaAdapter.upsertQuotaConfig({ ...ctxB, memberId: undefined } as any, {
      rpmLimit: 150,
    });
    const nullUpdatedByQuota = await quotaAdapter.getQuotaConfig(ctxB);
    expect(nullUpdatedByQuota.updatedBy).toBeNull();

    const emptyUsageB = await quotaAdapter.getPeriodUsage(ctxB);
    expect(emptyUsageB.dailyTokensUsed).toBe(0);

    await quotaAdapter.upsertQuotaConfig(ctxA, {
      monthlyTokenLimit: 100000,
      monthlyBudgetCny: 500,
      budgetWarnRatio: 0.8,
      budgetHardCapEnabled: true,
    });
    // Update ctxA without monthlyBudgetCny to test copying prev.monthlyBudgetCny
    await quotaAdapter.upsertQuotaConfig(ctxA, {
      rpmLimit: 200,
    });
    await quotaAdapter.getQuotaConfig(ctxA);
    await quotaAdapter.recordUsageLedger(ctxA, {
      usage: {
        totalTokens: 100,
        promptTokens: 50,
        completionTokens: 50,
        promptCacheHitTokens: 25,
        estimatedCostCny: 0.01,
      },
    });
    await quotaAdapter.recordUsageLedger(ctxA, {
      usage: {
        totalTokens: 50,
        promptTokens: 20,
        completionTokens: 30,
        estimatedCostCny: 0,
        ttftMs: 150,
        durationMs: 300,
      },
    });
    await quotaAdapter.recordUsageLedger(ctxA, {
      usage: {
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostCny: undefined,
        ttftMs: undefined,
        durationMs: undefined,
      },
    });
    await quotaAdapter.getPeriodUsage(ctxA);
    await opsTraceAdapter.saveTrace(ctxA, {
      traceId: 'tr-standalone-1',
      sessionId: sessA.id,
      modelId: 'deepseek-chat',
      status: 'ok',
      stepCount: 1,
      toolCallCount: 1,
      totalTokens: 120,
      estimatedCostCny: 0.01,
      totalDurationMs: 250,
      spans: [],
    });
    expect(await opsTraceAdapter.getTraceById(ctxB, 'tr-standalone-1')).toBeNull();
    expect((await opsTraceAdapter.getTraceById(ctxA, 'tr-standalone-1'))?.traceId).toBe('tr-standalone-1');
    await opsTraceAdapter.listTraces(ctxA, {});
    await opsTraceAdapter.getMetricsSummary(ctxA, 24);
    await feedbackAdapter.upsertFeedback(ctxA, {
      messageId: 'm2',
      rating: 'up',
      reasonTags: ['准确'],
    });
    await feedbackAdapter.listFeedback(ctxA, {});
    await feedbackAdapter.getFeedbackSummary(ctxA);

    // 9. Session Governance (Fork & Share)
    const sessEmptyTitle = await aiStorage.createSession(ctxA, { title: '' });
    await aiStorage.upsertMessages(ctxA, sessEmptyTitle.id, [
      { id: 'm_emp', role: 'user', content: 'test', parts: [{ type: 'text', text: 'test' }] },
    ]);
    const forkedEmptyTitle = await sessionGovAdapter.forkSession(
      ctxA,
      sessEmptyTitle.id,
      { messageId: 'm_emp' },
    );
    expect(forkedEmptyTitle.newSession.title).toBe('test (分支)');

    const forked = await sessionGovAdapter.forkSession(ctxA, sessA.id, { messageId: 'm1' });
    expect(forked.newSession.id).toBeTruthy();
    const explicitFork = await sessionGovAdapter.forkSession(ctxA, sessA.id, { messageId: 'm1', title: 'Explicit Fork' });
    expect(explicitFork.newSession.title).toBe('Explicit Fork');
    // create a completed task so deleteSession performs soft delete instead of hard delete
    const runForFork = await taskStorage.createTaskRun(ctxA, { sessionId: explicitFork.newSession.id, prompt: 'Fork Task' });
    await taskStorage.transitionState(ctxA, runForFork.id, 'running' as any, 'completed' as any);
    await aiStorage.deleteSession(ctxA, explicitFork.newSession.id);
    const branchesWithDeleted = await sessionGovAdapter.listBranches(ctxA, sessA.id);
    expect(branchesWithDeleted.length).toBeGreaterThanOrEqual(1);


    const share = await sessionGovAdapter.createShare(ctxA, {
      sessionId: sessA.id,
      title: 'Shared Session',
      watermarkText: 'tenantA',
      signatureHash: 'sig123',
      sanitizedMessages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: new Date().toISOString() }],
    });
    expect(share.shareToken).toBeTruthy();
    await sessionGovAdapter.listSharesBySession(ctxA, sessA.id);
    await sessionGovAdapter.getShareByToken(ctxA, share.shareToken);
    await sessionGovAdapter.revokeShare(ctxA, share.id);
    // listSharesBySession again after revoke to verify revokedAt is truthy
    const revokedList = await sessionGovAdapter.listSharesBySession(ctxA, sessA.id);
    expect(revokedList.some(s => s.revokedAt !== null)).toBe(true);

    const futureShare = await sessionGovAdapter.createShare(ctxA, {
      sessionId: sessA.id,
      title: 'Future Share',
      watermarkText: 'tenantA',
      signatureHash: 'sig-fut',
      sanitizedMessages: [],
      expiresAt: new Date(Date.now() + 1000000).toISOString(),
    });
    const fetchedFuture = await sessionGovAdapter.getShareByToken(ctxA, futureShare.shareToken);
    expect(fetchedFuture?.expiresAt).toBeTruthy();

    const expiredShare = await sessionGovAdapter.createShare(ctxA, {
      sessionId: sessA.id,
      title: 'Expired Share',
      watermarkText: 'tenantA',
      signatureHash: 'sig-exp',
      sanitizedMessages: [],
      expiresAt: new Date(Date.now() - 100000).toISOString(),
    });
    expect(await sessionGovAdapter.getShareByToken(ctxA, expiredShare.shareToken)).toBeNull();
    const unforkedSess = await aiStorage.createSession(ctxA, { title: 'Unforked Session' });
    const unforkedBranches = await sessionGovAdapter.listBranches(ctxA, unforkedSess.id);
    expect(unforkedBranches).toHaveLength(1);
    expect(unforkedBranches[0].depth).toBe(0);

    const defaultPolicy = await sessionGovAdapter.getPolicy(ctxA);
    expect(defaultPolicy.retentionDays).toBe(180);
    const savedPolicy = await sessionGovAdapter.upsertPolicy(ctxA, { retentionDays: 90, action: 'purge', enabled: false });
    expect(savedPolicy.action).toBe('purge');
    const activePolicy = await sessionGovAdapter.getPolicy(ctxA);
    expect(activePolicy.action).toBe('purge');
    expect(activePolicy.enabled).toBe(false);
    const emptyUpsertPolicy = await sessionGovAdapter.upsertPolicy(ctxA, {});
    expect(emptyUpsertPolicy.retentionDays).toBe(90);
    const nullMemberPolicy = await sessionGovAdapter.upsertPolicy(
      { tenantId: tenantA, memberId: undefined as any },
      { retentionDays: 90 },
    );
    expect(nullMemberPolicy.updatedBy).toBeNull();
    const fetchedNullMemPolicy = await sessionGovAdapter.getPolicy({ tenantId: tenantA, memberId: undefined as any });
    expect(fetchedNullMemPolicy.updatedBy).toBeNull();

    const policyB = await sessionGovAdapter.upsertPolicy(ctxB, {});
    expect(policyB.retentionDays).toBe(180);

    const emptySearchRes = await sessionGovAdapter.searchTenantSessions(ctxA, {});
    expect(emptySearchRes.total).toBeGreaterThanOrEqual(1);

    await sessionGovAdapter.searchTenantSessions(ctxA, {
      page: 1,
      pageSize: 10,
      memberId: 'mem_a',
      keyword: 'Updated',
      status: 'active',
      isArchived: false,
      fromDate: '2026-01-01T00:00:00Z',
      toDate: '2027-01-01T00:00:00Z',
    });
    const transferRes = await sessionGovAdapter.transferMemberSessions(ctxA, {
      fromMemberId: 'mem_a',
      archiveOnly: true,
    });
    expect(transferRes.archiveOnly).toBe(true);

    expect(await sessionGovAdapter.runRetentionSweep(undefined as any)).toEqual({ tenantsScanned: 0, archivedCount: 0, purgedCount: 0 });
    const sweepRes = await sessionGovAdapter.runRetentionSweep(ctxA);
    expect(sweepRes.tenantsScanned).toBeGreaterThanOrEqual(1);
    // Fallback error cases
    await expect(fallbackAdapter.resolveTicket(ctxA, fb.ticket!.id, '   ')).rejects.toThrow('请填写人工接管处置说明');
    await expect(fallbackAdapter.resolveTicket(ctxA, 'non_existent_ticket_id', 'valid note')).rejects.toThrow('not found');

    // deleteSession branches
    await expect(aiStorage.deleteSession(ctxA, 'non_existent_sess')).rejects.toThrow('不存在');
    const sessActive = await aiStorage.createSession(ctxA, { title: 'Session Active' });
    const runActive = await taskStorage.createTaskRun(ctxA, { sessionId: sessActive.id, prompt: 'Active' });
    await taskStorage.transitionState(ctxA, runActive.id, runActive.status as any, 'running' as any);
    await expect(aiStorage.deleteSession(ctxA, sessActive.id)).rejects.toThrow('会话存在运行中或挂起任务');
    await taskStorage.transitionState(ctxA, runActive.id, 'running' as any, 'completed' as any);
    await aiStorage.deleteSession(ctxA, sessActive.id);
    const softDeleted = await aiStorage.getSession(ctxA, sessActive.id);
    expect(softDeleted?.status).toBe('deleted');

    const sessClean = await aiStorage.createSession(ctxA, { title: 'To Hard Delete' });
    await aiStorage.deleteSession(ctxA, sessClean.id);
    expect(await aiStorage.getSession(ctxA, sessClean.id)).toBeNull();

    // updateSession branches
    await expect(aiStorage.updateSession(ctxA, 'non_existent_sess', { title: 'x' })).rejects.toThrow('不存在');
    await aiStorage.updateSession(ctxA, sessA.id, {
      model: 'deepseek-chat',
      systemPrompt: 'system prompt test',
      status: 'active',
      pinned: true,
      isArchived: false,
      metadata: { env: 'integration-test' },
    });

    // upsertMessages terminal conflict branch
    await aiStorage.upsertMessages(ctxA, sessA.id, [
      {
        id: 'msg-term-1',
        role: 'assistant',
        content: 'Finished answer',
        parts: [{ type: 'text', text: 'Finished answer' }],
        completedAt: new Date().toISOString(),
        exitReason: 'stop',
      },
    ]);
    const conflictRes = await aiStorage.upsertMessages(ctxA, sessA.id, [
      {
        id: 'msg-term-1',
        role: 'assistant',
        content: 'Overwrite terminal',
      },
    ]);
    expect(conflictRes.success).toBe(false);

    // optimistic concurrency version mismatch triggers retry update (lines 703-750)
    const retryUpRes = await aiStorage.upsertMessages(ctxA, sessA.id, [
      {
        id: 'm2',
        role: 'assistant',
        content: 'World retry update',
        parts: [{ type: 'text', text: 'World retry update' }],
        version: 999, // triggers version mismatch and retry logic
      },
    ]);
    expect(retryUpRes.success).toBe(true);

    // 10. Additional Edge Cases across Adapters for 100% Coverage

    // Task & Ledger edge cases
    await expect(taskStorage.createTaskRun(ctxA, {})).rejects.toThrow('createTaskRun requires a valid sessionId');
    await expect(taskStorage.transitionState(ctxA, 'non_existent_task', 'running' as any, 'completed' as any)).rejects.toThrow('not found');
    await expect(taskStorage.transitionState(ctxA, run.id, 'waiting_input' as any, 'completed' as any)).rejects.toThrow('conflict');
    await expect(taskStorage.appendCheckpoint(ctxA, 'non_existent_task', { stepIndex: 1, messages: [] })).rejects.toThrow('not found');
    await expect(taskStorage.incrementStreamEpoch(ctxA, 'non_existent_task')).rejects.toThrow('not found');
    expect(await taskStorage.findUnfinishedTaskRuns([], ctxA)).toEqual([]);
    expect(await taskStorage.findUnfinishedTaskRuns([TaskStatus.RUNNING], undefined)).toEqual([]);
    await expect(taskStorage.beginTransaction({ ...ctxA, accountId: '' })).rejects.toThrow('accountId is required');

    // appendCheckpoint & incrementStreamEpoch with recoveryContext
    await taskStorage.appendCheckpoint(ctxA, run.id, { stepIndex: 2, messages: [] }, { reason: 'retry' });
    await taskStorage.incrementStreamEpoch(ctxA, run.id, { reason: 'stream' });
    const unfinishedFiltered = await taskStorage.findUnfinishedTaskRuns([TaskStatus.RUNNING], ctxA, { limit: 10, sessionId: sessA.id });
    expect(Array.isArray(unfinishedFiltered)).toBe(true);

    // beginTransaction rollback & settled branches
    const txRoll = await taskStorage.beginTransaction(ctxA);
    await txRoll.rollback();
    await txRoll.rollback(); // settled branch
    await txRoll.commit(); // settled branch

    // transitionState with all patch fields
    const runForPatch = await taskStorage.createTaskRun(ctxA, { sessionId: sessA.id, prompt: 'Patch run' });
    await taskStorage.transitionState(ctxA, runForPatch.id, 'running' as any, 'completed' as any, {
      streamEpoch: 1,
      currentStep: 2,
      maxSteps: 5,
      checkpoints: [{ stepIndex: 1, messages: [], createdAt: new Date().toISOString() }],
      recoveryContext: { rec: 1 },
      cancelRequested: false,
      cancelReason: 'none',
      cancelStage: 'none',
      errorCode: 0,
      errorMessage: 'none',
      metadata: { m: 1 },
      completedAt: new Date().toISOString(),
    });

    // Ledger edge cases
    const dupBound = await ledgerStorage.preBindLedger(ctxA, {
      taskRunId: run.id,
      tenantId: tenantA,
      stepIndex: 1,
      callIndex: 0,
      toolName: 'write_tool',
      idempotencyKey: idemKey,
      writeProtocol: 'intra_db_transaction',
      isWriteOperation: true,
      callStatus: 'call_completed',
      inputArgs: { amount: 10 },
    });
    expect(dupBound.isNew).toBe(false);
    expect(await ledgerStorage.getLedger(ctxA, 'non_existent_ledger')).toBeNull();
    expect(await ledgerStorage.getLedgerByIdempotencyKey(ctxA, run.id, 'non_existent_key')).toBeNull();
    await expect(ledgerStorage.atomicIncrementFencingToken(ctxA, 'non_existent_ledger')).rejects.toThrow('not found');
    await expect(ledgerStorage.updateLedgerStatus(ctxA, bound.ledger.id, 'pending_call', { expectedFencingToken: 9999 })).rejects.toThrow('Stale fencing token');
    await expect(ledgerStorage.updateLedgerStatus(ctxA, 'non_existent_ledger', 'call_failed')).rejects.toThrow('not found');
    const takeoverFail = await ledgerStorage.atomicTakeoverLease(ctxA, bound.ledger.id, 'worker-3', 5000, 9999);
    expect(takeoverFail.success).toBe(false);

    // updateLedgerStatus patch branches & atomicTakeoverLease success
    await ledgerStorage.updateLedgerStatus(ctxA, bound.ledger.id, 'call_failed', {
      errorInfo: { message: 'err' },
      leaseExpiresAt: null,
      completedAt: new Date().toISOString(),
    });
    const currentBound = await ledgerStorage.getLedger(ctxA, bound.ledger.id);
    await ledgerStorage.updateLedgerStatus(ctxA, bound.ledger.id, 'pending_call', {
      leaseExpiresAt: new Date(Date.now() - 10000).toISOString(),
    });
    const takeoverOk = await ledgerStorage.atomicTakeoverLease(
      ctxA,
      bound.ledger.id,
      'worker-new',
      5000,
      currentBound!.fencingToken,
    );
    expect(takeoverOk.success).toBe(true);

    // hasAnyWriteOperations & listWriteOperations with tx
    expect(await ledgerStorage.hasAnyWriteOperations(ctxA, run.id)).toBe(true);
    expect(await ledgerStorage.hasAnyWriteOperations(ctxA, 'non_existent_run')).toBe(false);
    const txWrites = await taskStorage.beginTransaction(ctxA);
    const writeOps = await ledgerStorage.listWriteOperations(ctxA, run.id, txWrites);
    expect(writeOps.length).toBeGreaterThanOrEqual(1);
    await txWrites.commit();

    // Fallback Adapter: createInterventionTicket, notification, error codes
    const manualTicket = await fallbackAdapter.createInterventionTicket(ctxA, {
      taskRunId: runForPatch.id,
      sessionId: sessA.id,
      failedStepIndex: 1,
      failedToolName: 'step1',
      errorMessage: 'manual ticket error',
    });
    expect(manualTicket.ticket.id).toBeTruthy();
    // Idempotent call
    const manualTicketDup = await fallbackAdapter.createInterventionTicket(ctxA, {
      id: manualTicket.ticket.id,
      taskRunId: runForPatch.id,
      sessionId: sessA.id,
      failedStepIndex: 1,
      failedToolName: 'step1',
      errorMessage: 'manual ticket error',
    });
    expect(manualTicketDup.created).toBe(false);

    // createInterventionTicket with inline tx client
    const runForTxTicket = await taskStorage.createTaskRun(ctxA, { sessionId: sessA.id, prompt: 'Tx ticket run' });
    await executor.withTenantContext(
      createAiSecurityContext({ tenantId: tenantA, accountId: ctxA.accountId, userId: ctxA.memberId }),
      async (safeClient) => {
        const rawTxClient = { rawConnection: { client: safeClient } };
        const manualTicketWithTx = await fallbackAdapter.createInterventionTicket(ctxA, {
          taskRunId: runForTxTicket.id,
          sessionId: sessA.id,
          failedStepIndex: 2,
          failedToolName: 'step2',
          errorMessage: 'manual ticket with tx',
        }, rawTxClient as any);
        expect(manualTicketWithTx.ticket.id).toBeTruthy();
      },
    );

    // notifyInterventionUrgent with mock channel
    const mockChannel = { send: vi.fn(async () => {}) };
    const fallbackWithChan = new PostgresAiFallbackAdapter(executor, mockChannel as any, auditAdapter);
    await fallbackWithChan.notifyInterventionUrgent(ctxA, {
      ticketId: manualTicket.ticket.id,
      taskRunId: run.id,
      failedToolName: 'toolX',
      completedStepsCount: 1,
      errorMessage: 'urgent error',
      interventionUrl: 'http://test.local',
    });
    expect(mockChannel.send).toHaveBeenCalled();

    // notifyInterventionUrgent error handling (warning log)
    const mockFailChannel = { send: vi.fn(async () => { throw new Error('dispatch err'); }) };
    const fallbackWithFailChan = new PostgresAiFallbackAdapter(executor, mockFailChannel as any, auditAdapter);
    await fallbackWithFailChan.notifyInterventionUrgent(ctxA, {
      ticketId: manualTicket.ticket.id,
      taskRunId: run.id,
      errorMessage: 'failing send',
      interventionUrl: 'http://test.local',
    });

    // failTaskAndCreateInterventionTicket on completed task returns skipped
    const skippedFb = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
      taskId: runActive.id, // already completed above
      sessionId: sessA.id,
      failedStepIndex: 1,
      errorMessage: 'skipped',
      errorCode: 500,
    });
    expect(skippedFb.skipped).toBe(true);

    // failTaskAndCreateInterventionTicket on waiting_input task with fallbackCompletedSteps & string errorCode
    const runForFail = await taskStorage.createTaskRun(ctxA, { sessionId: sessA.id, prompt: 'Fail test' });
    await taskStorage.transitionState(ctxA, runForFail.id, runForFail.status as any, 'waiting_input' as any);
    const failedFb = await fallbackAdapter.failTaskAndCreateInterventionTicket(ctxA, {
      taskId: runForFail.id,
      failedStepIndex: 1,
      failedToolName: 'toolFail',
      errorMessage: 'failed in step',
      errorCode: 'ERR_CUSTOM',
      fallbackCompletedSteps: [{
        stepIndex: 0,
        callIndex: 0,
        toolName: 'tool_prev',
        callStatus: 'call_completed',
        args: { a: 1 },
        outputResult: { r: 1 },
      }],
    });
    expect(failedFb.ticket?.id).toBeTruthy();
    expect(failedFb.completedStepsCount).toBe(1);

    // resolveTicket & dismissTicket validation and transitions
    await expect(fallbackAdapter.resolveTicket(ctxA, manualTicket.ticket.id, '  ')).rejects.toThrow('请填写人工接管处置说明或原因');
    await expect(fallbackAdapter.resolveTicket(ctxA, 'non_existent_ticket', 'note')).rejects.toThrow('not found');
    const resolvedTicket = await fallbackAdapter.resolveTicket(ctxA, manualTicket.ticket.id, 'Resolved manually');
    expect(resolvedTicket.status).toBe('RESOLVED');
    // Conflict on already resolved ticket
    await expect(fallbackAdapter.resolveTicket(ctxA, manualTicket.ticket.id, 'Resolve again')).rejects.toThrow('已完成处置');
    // Dismiss ticket on failedFb ticket
    const dismissedTicket = await fallbackAdapter.dismissTicket(ctxA, failedFb.ticket!.id, 'Dismissed reason');
    expect(dismissedTicket.status).toBe('DISMISSED');

    // Storage listMessages & terminal message conflict
    await expect(aiStorage.listMessages(ctxA, 'non_existent_session')).rejects.toThrow('不存在');
    // Create terminal message and attempt to patch it
    const termMsgId = 'msg_term_test';
    await aiStorage.upsertMessages(ctxA, sessA.id, [{
      id: termMsgId,
      role: 'assistant',
      content: 'Final answer',
      completedAt: new Date().toISOString(),
      exitReason: 'stop',
      parts: [{ type: 'text', text: 'Final answer' }],
    }]);
    // Upserting again on an already terminal message should report conflict isTerminal: true
    const termConflictRes = await aiStorage.upsertMessages(ctxA, sessA.id, [{
      id: termMsgId,
      role: 'assistant',
      content: 'Trying to change final',
      stepIndex: 1,
    }]);
    expect(termConflictRes.conflict?.isTerminal).toBe(true);

    // Audit exportLogs format: json
    const jsonLogs = await auditAdapter.exportLogs(ctxA, {}, 'json');
    expect(jsonLogs.contentType).toContain('application/json');
    expect(jsonLogs.filename).toContain('.json');

    // Custom Skill edge cases
    const csDup1 = await customSkillAdapter.createCustomSkill(ctxA, {
      id: 'custom-dup-test',
      name: 'Dup Check',
      description: 'd',
      instructionPrompt: 'p',
    });
    await expect(customSkillAdapter.createCustomSkill(ctxA, {
      id: 'custom-dup-test',
      name: 'Dup Check',
      description: 'd',
      instructionPrompt: 'p',
    })).rejects.toThrow('已存在');
    await expect(customSkillAdapter.updateCustomSkill(ctxA, 'non_existent_skill', {})).rejects.toThrow('不存在');
    await expect(customSkillAdapter.updateCustomSkillStatus(ctxA, 'non_existent_skill', 'disabled')).rejects.toThrow('不存在');
    await expect(customSkillAdapter.rollbackSkillVersion(ctxA, cs.recordId!, 999)).rejects.toThrow('不存在');
    const allCustomSkills = await customSkillAdapter.listCustomSkills(ctxA, { includeDraftAndDisabled: true });
    expect(allCustomSkills.length).toBeGreaterThanOrEqual(0);

    // Session Governance edge cases
    await expect(sessionGovAdapter.forkSession(ctxA, sessA.id, {} as any)).rejects.toThrow('messageId');
    await expect(sessionGovAdapter.forkSession(ctxA, 'non_existent_sess', { messageId: 'm1' })).rejects.toThrow('不存在');
    await expect(sessionGovAdapter.forkSession({ ...ctxA, memberId: 'other_member' }, sessA.id, { messageId: 'm1' })).rejects.toThrow('无权分叉');
    await expect(sessionGovAdapter.forkSession(ctxA, sessA.id, { messageId: 'non_existent_msg' })).rejects.toThrow('未找到消息');
    await expect(sessionGovAdapter.listBranches(ctxA, 'non_existent_sess')).rejects.toThrow('不存在');
    await expect(sessionGovAdapter.listBranches({ ...ctxA, memberId: 'other_member' }, sessA.id)).rejects.toThrow('无权访问');
    expect(await sessionGovAdapter.getShareByToken(ctxA, 'non_existent_token')).toBeNull();
    expect(await sessionGovAdapter.getShareByToken(ctxA, share.shareToken)).toBeNull(); // already revoked
    expect(await sessionGovAdapter.revokeShare(ctxB, share.id)).toBe(false);
    expect(await sessionGovAdapter.revokeShare(ctxA, 'non_existent_share')).toBe(false);
    await expect(
      sessionGovAdapter.revokeShare({ ...ctxA, memberId: 'other_member', isPlatformOperator: false }, share.id),
    ).rejects.toThrow('仅分享创建人或管理员');
    expect(await sessionGovAdapter.revokeShare({ ...ctxA, memberId: 'admin_member', isPlatformOperator: true }, share.id)).toBe(true);
    await expect(sessionGovAdapter.transferMemberSessions(ctxA, { fromMemberId: '' })).rejects.toThrow('必须指定源成员 ID');
    await expect(sessionGovAdapter.transferMemberSessions(ctxA, { fromMemberId: 'm1' })).rejects.toThrow('必须指定交接人 ID');

    // Knowledge edge cases
    const updatedDoc = await kbAdapter.replaceDocumentWithChunks(ctxA, {
      documentId: doc.id,
      title: 'Policy V2',
      categoryId: 'hr',
      fileName: 'policy_v2.md',
      mimeType: 'text/markdown',
      fileSize: 30,
      contentHash: 'sha256_policy_2',
      parentChunks: [{ id: 'pc2', chunkIndex: 0, content: 'Updated leave policy', tokenCount: 6 }],
      childChunks: [{ id: 'cc2', parentChunkId: 'pc2', chunkIndex: 0, content: 'Updated leave policy', tokenCount: 6 }],
    });
    expect(updatedDoc.version).toBe(2);
    expect(await kbAdapter.getDocument(ctxA, 'non_existent_doc')).toBeNull();
    expect(await kbAdapter.deleteDocument(ctxA, 'non_existent_doc')).toBe(false);
    expect(await kbAdapter.deleteDocument(ctxA, updatedDoc.id)).toBe(true);
    expect(await kbAdapter.searchDense(ctxA, { embedding: [], limit: 5, minSimilarity: 0.5 })).toEqual([]);

    // Provider Config validation & edge cases
    await expect(providerSvc.createProvider(ctxA, {
      providerId: 'invalid ID!@#',
      displayName: 'Name',
      driverType: 'deepseek',
      defaultModelId: 'm',
      apiKey: 'key',
    })).rejects.toThrow('providerId 必须为');
    await expect(providerSvc.createProvider(ctxA, {
      providerId: 'p_no_name',
      displayName: '  ',
      driverType: 'deepseek',
      defaultModelId: 'm',
      apiKey: 'key',
    })).rejects.toThrow('请填写供应商显示名称');
    await expect(providerSvc.createProvider(ctxA, {
      providerId: 'p_no_model',
      displayName: 'Name',
      driverType: 'deepseek',
      defaultModelId: '  ',
      apiKey: 'key',
    })).rejects.toThrow('请填写默认模型 ID');
    await expect(providerSvc.createProvider(ctxA, {
      providerId: 'p_no_key',
      displayName: 'Name',
      driverType: 'deepseek',
      defaultModelId: 'm',
      apiKey: '  ',
    })).rejects.toThrow('新增供应商时必须提供 API Key');
    await expect(providerSvc.updateProvider(ctxA, 'non_existent_prov', {})).rejects.toThrow('不存在');
    await expect(providerSvc.deleteProvider(ctxA, 'non_existent_prov')).rejects.toThrow('不存在');
    await expect(providerSvc.setDefaultProvider(ctxA, 'non_existent_prov')).rejects.toThrow('不存在');
    expect(await providerSvc.resolveProviderForChat({ tenantId: 'non_existent_tenant' })).toBeNull();

    await aiStorage.deleteSession(ctxA, forked.newSession.id);
    await aiStorage.clearSessions(ctxA);

    // Verify PostgresTenantDbExecutor honors AiSecurityContext directly
    const secRes = await executor.withTenantContext(
      createAiSecurityContext({ tenantId: tenantA, userId: 'u1' }),
      async (client) => client.query(`SELECT current_setting('app.current_tenant_id', true) AS tid`),
    );
    expect(secRes.rows[0].tid).toBe(tenantA);
  });
});
