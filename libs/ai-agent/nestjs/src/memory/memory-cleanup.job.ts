import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN,
  DEFAULT_MEMORY_GOVERNANCE_POLICY,
  type AiMemoryGovernancePolicy,
  type AiMemoryGovernanceProvider,
  type AiStorageRequestContext,
  type AiUserMemoryItem,
  type MemoryCleanupRunOptions,
  type MemoryCleanupSummary,
  type MemoryClusterProposal,
  type UpsertAiMemoryGovernancePolicyInput,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import {
  MemoryClusteringService,
  evaluateSoftArchiveCandidates,
} from './memory-clustering.service';
import type { InMemoryAiMemoryProvider } from './user-memory.service';

/**
 * 内存兜底记忆治理适配器：直接联动 InMemoryAiMemoryProvider，支持零数据库独立单测
 */
export class InMemoryAiMemoryGovernanceProvider implements AiMemoryGovernanceProvider {
  private readonly policies = new Map<string, AiMemoryGovernancePolicy>();

  constructor(private readonly memoryProvider?: InMemoryAiMemoryProvider) {}

  async getPolicy(ctx: AiStorageRequestContext): Promise<AiMemoryGovernancePolicy> {
    const existing = this.policies.get(ctx.tenantId);
    if (existing) return { ...existing };
    return {
      tenantId: ctx.tenantId,
      ...DEFAULT_MEMORY_GOVERNANCE_POLICY,
      updatedAt: new Date().toISOString(),
    };
  }

  async upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertAiMemoryGovernancePolicyInput,
  ): Promise<AiMemoryGovernancePolicy> {
    const cur = await this.getPolicy(ctx);
    const next: AiMemoryGovernancePolicy = {
      ...cur,
      ...(dto.enabled !== undefined ? { enabled: Boolean(dto.enabled) } : {}),
      ...(dto.halfLifeDays !== undefined ? { halfLifeDays: Math.max(7, Math.min(365, dto.halfLifeDays)) } : {}),
      ...(dto.archiveScoreThreshold !== undefined
        ? { archiveScoreThreshold: Math.max(0.05, Math.min(0.9, dto.archiveScoreThreshold)) }
        : {}),
      ...(dto.coldArchiveDays !== undefined ? { coldArchiveDays: Math.max(14, Math.min(3650, dto.coldArchiveDays)) } : {}),
      ...(dto.clusterMinInactiveDays !== undefined
        ? { clusterMinInactiveDays: Math.max(0, Math.min(365, dto.clusterMinInactiveDays)) }
        : {}),
      ...(dto.similarityThreshold !== undefined
        ? { similarityThreshold: Math.max(0.6, Math.min(0.99, dto.similarityThreshold)) }
        : {}),
      ...(dto.minConfidenceFloor !== undefined
        ? { minConfidenceFloor: Math.max(0, Math.min(1, dto.minConfidenceFloor)) }
        : {}),
      ...(dto.enableLlmConsolidation !== undefined
        ? { enableLlmConsolidation: Boolean(dto.enableLlmConsolidation) }
        : {}),
      updatedBy: ctx.memberId,
      updatedAt: new Date().toISOString(),
    };
    this.policies.set(ctx.tenantId, next);
    return { ...next };
  }

  async listGovernanceCandidates(
    ctx: AiStorageRequestContext,
    opts?: { memberId?: string },
  ): Promise<AiUserMemoryItem[]> {
    if (!this.memoryProvider) return [];
    return this.memoryProvider.listTenantActiveMemoriesForGovernance(ctx.tenantId, opts?.memberId);
  }

  async applyArchiveBatch(
    ctx: AiStorageRequestContext,
    items: Array<{ id: string; decayScore: number }>,
  ): Promise<number> {
    if (!this.memoryProvider || items.length === 0) return 0;
    return this.memoryProvider.archiveTenantMemoriesForGovernance(ctx.tenantId, items);
  }

  async applyClusterConsolidation(
    ctx: AiStorageRequestContext,
    proposal: MemoryClusterProposal,
  ): Promise<AiUserMemoryItem | null> {
    if (!this.memoryProvider) return null;
    return this.memoryProvider.consolidateTenantMemoriesForGovernance(ctx.tenantId, {
      id: `aimem_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      ...proposal,
    });
  }

  async restoreMemory(ctx: AiStorageRequestContext, memoryId: string): Promise<AiUserMemoryItem | null> {
    if (!this.memoryProvider) return null;
    return this.memoryProvider.restoreMemory(ctx, memoryId);
  }
}

@Injectable()
export class MemoryCleanupJob {
  private readonly logger = new Logger(MemoryCleanupJob.name);
  private readonly governanceProvider: AiMemoryGovernanceProvider;

  constructor(
    @Inject(MemoryClusteringService)
    private readonly clusteringService: MemoryClusteringService,
    @Optional()
    @Inject(AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN)
    governanceProvider?: AiMemoryGovernanceProvider,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {
    this.governanceProvider = governanceProvider || new InMemoryAiMemoryGovernanceProvider();
  }

  /**
   * 针对指定租户执行完整冷热治理流水线：半衰期软归档 -> 向量相似度聚类合并 -> 审计留痕
   */
  async runForTenant(
    ctx: AiStorageRequestContext,
    options?: MemoryCleanupRunOptions,
  ): Promise<MemoryCleanupSummary> {
    const dryRun = Boolean(options?.dryRun);
    const nowMs = options?.nowMs ?? Date.now();
    const policy = await this.governanceProvider.getPolicy(ctx);

    if (!policy.enabled && !options?.forceRun) {
      return {
        tenantsScanned: 1,
        membersProcessed: 0,
        scannedCount: 0,
        archivedCount: 0,
        clusteredGroups: 0,
        mergedSourceCount: 0,
        createdCanonicalCount: 0,
        dryRun,
      };
    }

    const candidates = await this.governanceProvider.listGovernanceCandidates(ctx, {
      memberId: options?.memberId,
    });

    if (candidates.length === 0) {
      return {
        tenantsScanned: 1,
        membersProcessed: 0,
        scannedCount: 0,
        archivedCount: 0,
        clusteredGroups: 0,
        mergedSourceCount: 0,
        createdCanonicalCount: 0,
        dryRun,
      };
    }

    const memberSet = new Set(candidates.map((c) => c.memberId));

    // 阶段一：半衰期时间衰减软归档
    const { toArchive, remainingActive } = evaluateSoftArchiveCandidates(
      candidates,
      policy,
      nowMs,
    );
    let archivedCount = toArchive.length;
    if (!dryRun && toArchive.length > 0) {
      archivedCount = await this.governanceProvider.applyArchiveBatch(
        ctx,
        toArchive,
        'half_life_decay_sweep',
      );
    }

    // 阶段二：向量/语义相似度聚类与规范合并
    const clusters = await this.clusteringService.clusterSimilarMemories(remainingActive, policy, {
      overrideMinInactiveDays: options?.overrideMinInactiveDays,
      nowMs,
    });

    let mergedSourceCount = 0;
    let createdCanonicalCount = 0;

    for (const cluster of clusters) {
      const proposal = this.clusteringService.consolidateCluster(cluster);
      mergedSourceCount += proposal.sourceIds.length;
      if (dryRun) {
        createdCanonicalCount += 1;
      } else {
        const created = await this.governanceProvider.applyClusterConsolidation(ctx, proposal);
        if (created) createdCanonicalCount += 1;
      }
    }

    // 阶段三：合规审计留痕
    if (!dryRun && (archivedCount > 0 || createdCanonicalCount > 0)) {
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `mem_gov_${ctx.tenantId}_${Date.now()}`,
          actorMemberId: ctx.memberId || 'system-memory-governance',
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: {
            action: 'memory_governance_cleanup',
            scannedCount: candidates.length,
            archivedCount,
            clusteredGroups: clusters.length,
            mergedSourceCount,
            createdCanonicalCount,
          },
        })
        .catch((err: any) =>
          this.logger.debug(`[MemoryCleanupJob] audit skipped: ${err?.message || err}`),
        );
    }

    return {
      tenantsScanned: 1,
      membersProcessed: memberSet.size,
      scannedCount: candidates.length,
      archivedCount,
      clusteredGroups: clusters.length,
      mergedSourceCount,
      createdCanonicalCount,
      dryRun,
    };
  }
}
