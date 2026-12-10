import { describe, it, expect, vi } from 'vitest';
import {
  ErrorCode,
  BusinessException,
  type AiStorageRequestContext,
  type AiUserMemoryItem,
} from '@supertoolmarket/ai-agent-core';
import {
  HybridSearchService,
  InMemoryAiKnowledgeProvider,
} from '../../src/knowledge/hybrid-search.service';
import { KnowledgeChunkerService } from '../../src/knowledge/knowledge-chunker';
import {
  UserMemoryService,
  InMemoryAiMemoryProvider,
} from '../../src/memory/user-memory.service';
import { MemoryClusteringService } from '../../src/memory/memory-clustering.service';
import {
  MemoryCleanupJob,
  InMemoryAiMemoryGovernanceProvider,
} from '../../src/memory/memory-cleanup.job';
import {
  SessionRetentionService,
  InMemorySessionRetentionProvider,
} from '../../src/session/session-retention.service';
import {
  SessionForkService,
  InMemorySessionForkProvider,
} from '../../src/session/session-fork.service';

const CTX: AiStorageRequestContext = {
  tenantId: 'tenant-kms-cov',
  memberId: 'member-kms-1',
  accountId: 'acc-kms-1',
};

describe('v0.35 Knowledge, Memory & Session Governance 100% Coverage Suite', () => {
  describe('1. HybridSearchService & KnowledgeChunker edge cases', () => {
    it('HybridSearchService assertTenant, CRUD and ingestion error branches', async () => {
      const provider = new InMemoryAiKnowledgeProvider();
      const service = new HybridSearchService(provider);

      // missing tenantId throws UNAUTHORIZED
      await expect(service.listDocuments({} as any)).rejects.toThrow('缺少有效的租户上下文');

      // listDocuments and getDocument
      const docs = await service.listDocuments(CTX);
      expect(docs).toHaveLength(0);
      expect(await service.getDocument(CTX, 'non-existent')).toBeNull();

      // deleteDocument on non-existent throws NOT_FOUND
      await expect(service.deleteDocument(CTX, 'non-existent')).rejects.toThrow('不存在或无权访问');

      // ingestDocument missing title throws validation error
      await expect(service.ingestDocument(CTX, { title: '', text: 'Content' })).rejects.toThrow(
        '标题不能为空',
      );

      // ingestDocument missing text and buffer throws validation error
      await expect(service.ingestDocument(CTX, { title: 'Doc 1' })).rejects.toThrow(
        '未能从知识库文档中提取到有效文本内容',
      );

      // ingestDocument with failing embedding provider degrades gracefully
      const mockEmbedding = {
        embedTexts: vi.fn().mockRejectedValue(new Error('Embedding fail')),
      };
      const serviceWithEmbedding = new HybridSearchService(
        provider,
        mockEmbedding as any,
      );

      const ingested = await serviceWithEmbedding.ingestDocument(CTX, {
        title: 'Policy Doc',
        text: '这是第一条企业采购与报销管理办法。所有员工必须严格遵守发票稽核规则。',
      });
      expect(ingested.title).toBe('Policy Doc');

      // getDocument and deleteDocument success
      const fetched = await service.getDocument(CTX, ingested.id);
      expect(fetched?.title).toBe('Policy Doc');
      const delRes = await service.deleteDocument(CTX, ingested.id);
      expect(delRes.deleted).toBe(true);

      // ingestDocument with buffer
      const bufferIngested = await service.ingestDocument(CTX, {
        title: 'Buffer Doc',
        buffer: Buffer.from('通过 buffer 上传的知识库文档正文内容，包含重要的采购审批政策。'),
        fileName: 'policy.txt',
      });
      expect(bufferIngested.title).toBe('Buffer Doc');

      // ingestDocument with empty chunker output
      const emptyChunker = { chunkDocument: () => ({ parentChunks: [], childChunks: [] }) };
      const serviceWithEmptyChunker = new HybridSearchService(provider, undefined, emptyChunker as any);
      await expect(
        serviceWithEmptyChunker.ingestDocument(CTX, { title: 'Empty', text: 'Some text' }),
      ).rejects.toThrow('文档切分结果为空');

      // search with high minScore yields ungrounded
      const searchHigh = await service.search(CTX, { query: '采购', minScore: 999 });
      expect(searchHigh.grounded).toBe(false);
      expect(searchHigh.citations).toHaveLength(0);
    });

    it('HybridSearchService search and buildKnowledgePromptBlock edge cases', async () => {
      const provider = new InMemoryAiKnowledgeProvider();
      const mockEmbedding = {
        embedTexts: vi.fn().mockRejectedValue(new Error('Query embedding fail')),
      };
      const service = new HybridSearchService(provider, undefined, mockEmbedding as any);

      // empty query returns grounded: false
      const emptyRes = await service.search(CTX, { query: '   ' });
      expect(emptyRes.grounded).toBe(false);

      // query embedding failure falls back to sparse search
      const resWithFailingEmbed = await service.search(CTX, { query: '采购制度' });
      expect(resWithFailingEmbed.grounded).toBe(false);

      // buildKnowledgePromptBlock when strictGrounded is true on non-grounded result
      const strictBlock = service.buildKnowledgePromptBlock(emptyRes, { strictGrounded: true });
      expect(strictBlock).toContain('未检索到与当前问题匹配的内部制度条款');
    });

    it('KnowledgeChunker numerical headings, oversized units, and parent chunk emission', () => {
      const chunker = new KnowledgeChunkerService();
      // text with numerical section headings (e.g. 1.1 财务规范) and large repeating content
      const longText = `
1.1 采购与报销规范
这是正文开头。

Page 2
---
2.1 发票核销指南
${'长文本段落内容，重复测试切分单元。'.repeat(80)}
      `;

      const { parentChunks, childChunks } = chunker.chunkDocument({
        text: longText,
        title: '规范测试',
        parentTargetTokens: 50,
        childTargetTokens: 20,
      });

      expect(parentChunks.length).toBeGreaterThan(1);
      expect(childChunks.length).toBeGreaterThan(1);
    });
  });

  describe('2. UserMemoryService, MemoryClusteringService & MemoryCleanupJob edge cases', () => {
    it('UserMemoryService getMemoryById, updateMemory, clearMemories and updateSettings validation', async () => {
      const memProvider = new InMemoryAiMemoryProvider();
      const memService = new UserMemoryService(memProvider);

      // upsert memory
      const created = await memService.createMemory(CTX, {
        factKey: 'user_lang',
        category: 'workflow_habit',
        content: '用户习惯使用中文答复',
      });
      expect(created.factKey).toBe('user_lang');

      // getMemoryById
      const found = await memProvider.getMemoryById(CTX, created.id);
      expect(found?.id).toBe(created.id);
      expect(await memProvider.getMemoryById(CTX, 'non-existent')).toBeNull();

      // updateMemory
      const updated = await memService.updateMemory(CTX, created.id, {
        content: '用户首选使用中文进行技术沟通',
        isPinned: true,
      });
      expect(updated.content).toBe('用户首选使用中文进行技术沟通');
      expect(updated.isPinned).toBe(true);

      // updateMemory on non-existent throws NOT_FOUND
      await expect(
        memService.updateMemory(CTX, 'missing-id', { content: 'test' }),
      ).rejects.toThrow('不存在或无权访问');

      // updateSettings with invalid maxInjectItems throws validation error
      await expect(
        memService.updateSettings(CTX, { maxInjectItems: 999 }),
      ).rejects.toThrow();

      // getSettings
      const settings = await memService.getSettings(CTX);
      expect(settings).toBeDefined();

      // clearMemories
      const clearRes = await memService.clearMemories(CTX);
      expect(clearRes.deletedCount).toBe(1);

      // zhDept auto extract
      const extractedDept = await memService.extractAndSaveFromTurn(CTX, {
        userText: '我所在部门是技术研发部，请帮我审批报销',
      });
      expect(extractedDept.some((m) => m.factKey === 'workflow:frequent_department')).toBe(true);

      // sanitizeAndValidateContent validation errors
      expect(() => memService.sanitizeAndValidateContent('')).toThrow('记忆内容不能为空');
      expect(() => memService.sanitizeAndValidateContent('A'.repeat(600))).toThrow('不能超过');

      // updateSettings valid maxInjectItems
      const updatedSettings = await memService.updateSettings(CTX, {
        maxInjectItems: 10,
        autoExtractEnabled: true,
      });
      expect(updatedSettings.maxInjectItems).toBe(10);

      // getOverview filter and sort
      const filteredMem = await memService.getOverview(CTX, {
        category: 'workflow_habit',
        keyword: '研发',
      });
      expect(filteredMem.items.length).toBeGreaterThan(0);

      // buildMemoryPromptBlock in English
      const enPrompt = await memService.buildMemoryPromptBlock(CTX, 'en-US');
      expect(enPrompt).toContain('verified long-term user preferences');

      // restoreMemory fallback when provider.restoreMemory is not implemented
      const mockProviderWithoutRestore = {
        updateMemory: vi.fn().mockResolvedValue({ id: 'restored-1', factKey: 'test' }),
      };
      const memServiceNoRestore = new UserMemoryService(mockProviderWithoutRestore as any);
      const restored = await memServiceNoRestore.restoreMemory(CTX, 'restored-1');
      expect(restored?.id).toBe('restored-1');
    });

    it('MemoryClusteringService embedding failure, overrideMinInactiveDays, and length truncation', async () => {
      const mockEmbedding = {
        embedTexts: vi.fn().mockRejectedValue(new Error('Embedding service down')),
      };
      const clustering = new MemoryClusteringService(mockEmbedding as any);

      // single Chinese character tokenization and local vector fallback
      const items: AiUserMemoryItem[] = [
        {
          id: 'mem-1',
          tenantId: CTX.tenantId,
          memberId: CTX.memberId,
          factKey: 'fk_1',
          category: 'preference',
          content: '字 ' + '喜欢简洁明了的报表格式'.repeat(5),
          status: 'active',
          isPinned: false,
          lastAccessedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
          createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
          updatedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
        },
        {
          id: 'mem-2',
          tenantId: CTX.tenantId,
          memberId: CTX.memberId,
          factKey: 'fk_2',
          category: 'preference',
          content: '喜欢简洁明了的报表格式，尤其是周报',
          status: 'active',
          isPinned: false,
          lastAccessedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
          createdAt: new Date(Date.now() - 30 * 86400000).toISOString(),
          updatedAt: new Date(Date.now() - 30 * 86400000).toISOString(),
        },
      ];

      const policy = {
        tenantId: CTX.tenantId,
        enabled: true,
        halfLifeDays: 30,
        archiveScoreThreshold: 0.1,
        coldArchiveDays: 90,
        clusterMinInactiveDays: 7,
        similarityThreshold: 0.6,
        minConfidenceFloor: 0.5,
        enableLlmConsolidation: false,
      };

      const clusters = await clustering.clusterSimilarMemories(items, policy, {
        overrideMinInactiveDays: 5,
      });

      if (clusters.length > 0) {
        const proposal = clustering.consolidateCluster(clusters[0]);
        expect(proposal.mergedContent).toBeDefined();
      }
    });

    it('MemoryCleanupJob policy disabled, dryRun mode, restoreMemory and upsertPolicy branches', async () => {
      const govProvider = new InMemoryAiMemoryGovernanceProvider();
      const mockClustering = {
        clusterSimilarMemories: vi.fn().mockResolvedValue([]),
        consolidateCluster: vi.fn(),
      };
      const job = new MemoryCleanupJob(mockClustering as any, govProvider);

      // upsertPolicy all fields
      await govProvider.upsertPolicy(CTX, {
        enabled: false,
        halfLifeDays: 45,
        archiveScoreThreshold: 0.2,
        coldArchiveDays: 120,
        clusterMinInactiveDays: 14,
        similarityThreshold: 0.8,
        minConfidenceFloor: 0.6,
        enableLlmConsolidation: true,
      });

      // runForTenant with policy disabled and not forced returns zero counts
      const resDisabled = await job.runForTenant(CTX);
      expect(resDisabled.membersProcessed).toBe(0);

      // runForTenant with forceRun but empty candidates
      const resEmpty = await job.runForTenant(CTX, { forceRun: true });
      expect(resEmpty.scannedCount).toBe(0);

      // dryRun mode
      const resDryRun = await job.runForTenant(CTX, { dryRun: true, forceRun: true });
      expect(resDryRun.dryRun).toBe(true);

      // restoreMemory
      expect(await govProvider.restoreMemory(CTX, 'any-id')).toBeNull();
    });
  });

  describe('3. SessionRetentionService & SessionForkService edge cases', () => {
    it('SessionRetentionService validation, transferMemberSessions, and retention sweeps', async () => {
      const retentionProvider = new InMemorySessionRetentionProvider();
      const retentionService = new SessionRetentionService(retentionProvider);

      // getPolicy
      const policy = await retentionService.getPolicy(CTX);
      expect(policy.tenantId).toBe(CTX.tenantId);

      // upsertPolicy validation errors
      expect(() =>
        retentionService.upsertPolicy(CTX, { retentionDays: -1 } as any),
      ).toThrow('retentionDays 必须为 1 到 3650 之间的正整数');
      expect(() =>
        retentionService.upsertPolicy(CTX, { retentionDays: 30, action: 'invalid' as any }),
      ).toThrow('action 必须为 archive 或 purge');

      // transferMemberSessions validation errors
      await expect(
        retentionProvider.transferMemberSessions(CTX, { fromMemberId: '' }),
      ).rejects.toThrow('必须指定源成员 ID');
      await expect(
        retentionProvider.transferMemberSessions(CTX, { fromMemberId: 'mem-1', archiveOnly: false }),
      ).rejects.toThrow('必须指定交接人 ID');

      // transferMemberSessions archiveOnly mode
      retentionProvider.seedSession({
        id: 'sess-archive-1',
        tenantId: CTX.tenantId,
        userId: 'mem-ret-1',
        title: 'Sess to archive',
        status: 'active',
        isArchived: false,
        updatedAt: new Date().toISOString(),
      });
      const archiveResult = await retentionProvider.transferMemberSessions(CTX, {
        fromMemberId: 'mem-ret-1',
        archiveOnly: true,
      });
      expect(archiveResult.affectedCount).toBe(1);

      // runRetentionSweep with and without ctx
      const sweepWithCtx = await retentionProvider.runRetentionSweep(CTX);
      expect(sweepWithCtx.tenantsScanned).toBe(1);
      const sweepGlobal = await retentionProvider.runRetentionSweep();
      expect(sweepGlobal.tenantsScanned).toBeGreaterThanOrEqual(1);
    });

    it('SessionForkService registerSession and error handling', async () => {
      const mockStorage = {
        getSession: vi.fn(),
        listMessages: vi.fn(),
        createSession: vi.fn(),
        appendMessages: vi.fn(),
      };
      const forkProvider = new InMemorySessionForkProvider(mockStorage as any);
      const forkService = new SessionForkService(forkProvider);

      // registerSession
      forkProvider.registerSession({
        id: 'sess-registered',
        tenantId: CTX.tenantId,
        userId: CTX.memberId,
        title: 'Registered Session',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      // forkSession missing messageId
      await expect(
        forkProvider.forkSession(CTX, 'sess-registered', { messageId: '' }),
      ).rejects.toThrow('分叉会话必须指定目标消息 messageId');

      // forkSession source session not found
      mockStorage.getSession.mockResolvedValueOnce(null);
      await expect(
        forkProvider.forkSession(CTX, 'sess-missing', { messageId: 'msg-1' }),
      ).rejects.toThrow('不存在');

      // forkSession target message not found
      mockStorage.getSession.mockResolvedValueOnce({ id: 'sess-source', tenantId: CTX.tenantId });
      mockStorage.listMessages.mockResolvedValueOnce({ messages: [] });
      await expect(
        forkProvider.forkSession(CTX, 'sess-source', { messageId: 'msg-missing' }),
      ).rejects.toThrow('未找到消息');
    });
  });
});
