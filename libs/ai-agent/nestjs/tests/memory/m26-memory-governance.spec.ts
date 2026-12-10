import { describe, it, expect, beforeEach } from 'vitest';
import type { AiStorageRequestContext } from '@supertoolmarket/ai-agent-core';
import {
  InMemoryAiMemoryProvider,
  UserMemoryService,
} from '../../src/memory/user-memory.service';
import { MemoryClusteringService } from '../../src/memory/memory-clustering.service';
import {
  InMemoryAiMemoryGovernanceProvider,
  MemoryCleanupJob,
} from '../../src/memory/memory-cleanup.job';

describe('M26 高级记忆治理、向量相似度聚类与半衰期软归档 (REQ-02-09)', () => {
  let memoryProvider: InMemoryAiMemoryProvider;
  let memoryService: UserMemoryService;
  let governanceProvider: InMemoryAiMemoryGovernanceProvider;
  let clusteringService: MemoryClusteringService;
  let cleanupJob: MemoryCleanupJob;

  const ctxT1U1: AiStorageRequestContext = { tenantId: 't1', memberId: 'u1' };
  const ctxT2U1: AiStorageRequestContext = { tenantId: 't2', memberId: 'u1' };

  beforeEach(() => {
    memoryProvider = new InMemoryAiMemoryProvider();
    governanceProvider = new InMemoryAiMemoryGovernanceProvider(memoryProvider);
    memoryService = new UserMemoryService(memoryProvider, undefined, undefined, governanceProvider);
    clusteringService = new MemoryClusteringService();
    cleanupJob = new MemoryCleanupJob(clusteringService, governanceProvider);
  });

  it('1. 10 条超过 14 天未访问的语义相近偏好应被自动聚类合并为 1 条规范偏好并保留 hitCount 与 PII 脱敏', async () => {
    const oldIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
    await governanceProvider.upsertPolicy(ctxT1U1, { similarityThreshold: 0.72 });

    for (let i = 0; i < 10; i++) {
      const saved = await memoryProvider.upsertMemory(ctxT1U1, {
        category: 'preference',
        factKey: `pref:frag_${i}`,
        content: `审批回复请使用简洁要点列表，不要输出冗长段落（联系方式 13800138000，第${i + 1}次强调）`,
        confidence: 0.8 + i * 0.01,
        source: 'auto',
      });
      // 回溯设置 hitCount 与 20 天未访问时间
      const bucket = (memoryProvider as any).memories.get('t1::u1') as any[];
      const target = bucket.find((m) => m.id === saved.id);
      target.hitCount = 2;
      target.lastUsedAt = oldIso;
      target.updatedAt = oldIso;
    }

    const summary = await cleanupJob.runForTenant(ctxT1U1);
    expect(summary.scannedCount).toBe(10);
    expect(summary.clusteredGroups).toBe(1);
    expect(summary.mergedSourceCount).toBe(10);
    expect(summary.createdCanonicalCount).toBe(1);

    const active = await memoryProvider.listMemories(ctxT1U1, { status: 'active' });
    expect(active).toHaveLength(1);
    expect(active[0].hitCount).toBe(20);
    expect(active[0].mergedFromIds).toHaveLength(10);
    expect(active[0].content).not.toContain('13800138000');

    const merged = await memoryProvider.listMemories(ctxT1U1, { status: 'merged' });
    expect(merged).toHaveLength(10);
    expect(merged.every((m) => m.mergedIntoId === active[0].id)).toBe(true);
  });

  it('2. 超过半衰期的低频临时记忆自动软归档且不再注入上下文，置顶记忆完整豁免', async () => {
    const staleIso = new Date(Date.now() - 90 * 86_400_000).toISOString();

    const tempMem = await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'domain_fact',
      factKey: 'domain:stale_temp',
      content: '临时关注 Q3 差旅预算核对',
      confidence: 0.65,
      isPinned: false,
    });
    const pinnedMem = await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'profile',
      factKey: 'profile:pinned_base',
      content: '常驻办公地点：上海张江',
      confidence: 0.65,
      isPinned: true,
    });

    const bucket = (memoryProvider as any).memories.get('t1::u1') as any[];
    for (const m of bucket) {
      m.lastUsedAt = staleIso;
      m.updatedAt = staleIso;
    }

    const summary = await cleanupJob.runForTenant(ctxT1U1);
    expect(summary.archivedCount).toBe(1);

    const active = await memoryProvider.listMemories(ctxT1U1, { status: 'active' });
    expect(active.map((m) => m.id)).toEqual([pinnedMem.id]);

    const archived = await memoryProvider.listMemories(ctxT1U1, { status: 'archived' });
    expect(archived.map((m) => m.id)).toEqual([tempMem.id]);

    const promptBlock = await memoryService.buildMemoryPromptBlock(ctxT1U1);
    expect(promptBlock).toContain('上海张江');
    expect(promptBlock).not.toContain('Q3 差旅预算核对');
  });

  it('3. restoreMemory 应将已归档记忆恢复为 active 并重新参与上下文注入', async () => {
    const staleIso = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const mem = await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'workflow_habit',
      factKey: 'wf:restore_test',
      content: '审批超时超过 48 小时优先标红提醒',
      confidence: 0.6,
    });
    const bucket = (memoryProvider as any).memories.get('t1::u1') as any[];
    bucket[0].lastUsedAt = staleIso;
    bucket[0].updatedAt = staleIso;

    await cleanupJob.runForTenant(ctxT1U1);
    expect(await memoryService.buildMemoryPromptBlock(ctxT1U1)).toBeUndefined();

    const restored = await memoryService.restoreMemory(ctxT1U1, mem.id);
    expect(restored?.status).toBe('active');

    const promptBlock = await memoryService.buildMemoryPromptBlock(ctxT1U1);
    expect(promptBlock).toContain('审批超时超过 48 小时优先标红提醒');
  });

  it('4. dryRun 模式仅预览不改库、跨租户隔离、且低于 14 天的活跃记忆不被提前误合并', async () => {
    const recentIso = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const staleIso = new Date(Date.now() - 90 * 86_400_000).toISOString();

    await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'preference',
      factKey: 'p1',
      content: '审批回复请使用简洁要点列表并突出风险项',
      confidence: 0.9,
    });
    await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'preference',
      factKey: 'p2',
      content: '审批回复请使用简洁要点列表并标出风险项',
      confidence: 0.9,
    });
    const t2Mem = await memoryProvider.upsertMemory(ctxT2U1, {
      category: 'domain_fact',
      factKey: 't2_stale',
      content: '租户2 过期记忆',
      confidence: 0.5,
    });

    const t1Bucket = (memoryProvider as any).memories.get('t1::u1') as any[];
    t1Bucket.forEach((m) => {
      m.lastUsedAt = recentIso;
      m.updatedAt = recentIso;
    });
    const t2Bucket = (memoryProvider as any).memories.get('t2::u1') as any[];
    t2Bucket[0].lastUsedAt = staleIso;
    t2Bucket[0].updatedAt = staleIso;

    // 1. t1 低于 14 天不被提前误合并
    const t1Summary = await cleanupJob.runForTenant(ctxT1U1);
    expect(t1Summary.clusteredGroups).toBe(0);
    expect(t1Summary.archivedCount).toBe(0);

    // 2. t2 dryRun 仅返回计数不修改实际状态
    const drySummary = await cleanupJob.runForTenant(ctxT2U1, { dryRun: true });
    expect(drySummary.archivedCount).toBe(1);
    expect(drySummary.dryRun).toBe(true);
    const t2ActiveAfterDry = await memoryProvider.listMemories(ctxT2U1, { status: 'active' });
    expect(t2ActiveAfterDry.map((m) => m.id)).toEqual([t2Mem.id]);
  });

  it('5. buildMemoryPromptBlock 应动态遵循租户策略中的 minConfidenceFloor 过滤低置信度记忆', async () => {
    await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'domain_fact',
      factKey: 'low_conf',
      content: '低置信度事实不应注入',
      confidence: 0.65,
    });
    await memoryProvider.upsertMemory(ctxT1U1, {
      category: 'domain_fact',
      factKey: 'high_conf',
      content: '高置信度事实应当注入',
      confidence: 0.9,
    });

    await governanceProvider.upsertPolicy(ctxT1U1, { minConfidenceFloor: 0.8 });
    const block = await memoryService.buildMemoryPromptBlock(ctxT1U1);
    expect(block).toContain('高置信度事实应当注入');
    expect(block).not.toContain('低置信度事实不应注入');
  });
});
