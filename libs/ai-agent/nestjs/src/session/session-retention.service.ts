import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_SESSION_RETENTION_PROVIDER_TOKEN,
  BusinessException,
  DEFAULT_SESSION_RETENTION_POLICY,
  ErrorCode,
  type AiSessionRetentionPolicy,
  type AiSessionRetentionProvider,
  type AiSessionSummary,
  type AiStorageRequestContext,
  type RetentionCleanupSummary,
  type SessionAuditQueryDto,
  type TransferMemberSessionsDto,
  type TransferMemberSessionsResult,
  type UpsertSessionRetentionPolicyDto,
} from '@supertoolmarket/ai-agent-core';

/**
 * 内存兜底会话留存与合规治理适配器（支持无外部数据库单测）
 */
@Injectable()
export class InMemorySessionRetentionProvider implements AiSessionRetentionProvider {
  private readonly policies = new Map<string, AiSessionRetentionPolicy>();
  private readonly sessions = new Map<string, AiSessionSummary>();
  private nowFn: () => number = () => Date.now();

  public setClock(nowFn: () => number): void {
    this.nowFn = nowFn;
  }

  public seedSession(session: AiSessionSummary): void {
    this.sessions.set(session.id, { ...session });
  }

  public getSeededSession(id: string): AiSessionSummary | undefined {
    return this.sessions.get(id);
  }

  async getPolicy(ctx: AiStorageRequestContext): Promise<AiSessionRetentionPolicy> {
    const existing = this.policies.get(ctx.tenantId);
    if (existing) return existing;
    return {
      tenantId: ctx.tenantId,
      ...DEFAULT_SESSION_RETENTION_POLICY,
    };
  }

  async upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertSessionRetentionPolicyDto,
  ): Promise<AiSessionRetentionPolicy> {
    validateRetentionDto(dto);
    const prev = await this.getPolicy(ctx);
    const next: AiSessionRetentionPolicy = {
      ...prev,
      ...(dto.retentionDays !== undefined ? { retentionDays: Math.round(dto.retentionDays) } : {}),
      ...(dto.action !== undefined ? { action: dto.action } : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      updatedBy: ctx.memberId,
      updatedAt: new Date(this.nowFn()).toISOString(),
    };
    this.policies.set(ctx.tenantId, next);
    return next;
  }

  async searchTenantSessions(
    ctx: AiStorageRequestContext,
    query: SessionAuditQueryDto,
  ): Promise<{ items: AiSessionSummary[]; total: number }> {
    const page = Math.max(1, query.page || 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize || 20));
    const kw = query.keyword?.trim().toLowerCase();
    const fromTs = query.fromDate ? new Date(query.fromDate).getTime() : undefined;
    const toTs = query.toDate ? new Date(query.toDate).getTime() : undefined;

    const filtered = Array.from(this.sessions.values())
      .filter((s) => s.tenantId === ctx.tenantId)
      .filter((s) => (!query.memberId ? true : s.userId === query.memberId))
      .filter((s) => (!query.status ? true : s.status === query.status))
      .filter((s) =>
        query.isArchived === undefined ? true : Boolean(s.isArchived) === query.isArchived,
      )
      .filter((s) => (!kw ? true : (s.title || '').toLowerCase().includes(kw)))
      .filter((s) => {
        const ts = new Date(s.updatedAt).getTime();
        if (fromTs !== undefined && !Number.isNaN(fromTs) && ts < fromTs) return false;
        if (toTs !== undefined && !Number.isNaN(toTs) && ts > toTs) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
    };
  }

  async transferMemberSessions(
    ctx: AiStorageRequestContext,
    dto: TransferMemberSessionsDto,
  ): Promise<TransferMemberSessionsResult> {
    if (!dto.fromMemberId) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '移交会话必须指定源成员 ID (fromMemberId)',
      );
    }
    const archiveOnly = Boolean(dto.archiveOnly);
    if (!archiveOnly && !dto.toMemberId) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '非封存模式下必须指定交接人 ID (toMemberId)',
      );
    }

    let affectedCount = 0;
    for (const s of this.sessions.values()) {
      if (s.tenantId !== ctx.tenantId || s.userId !== dto.fromMemberId || s.status === 'deleted') {
        continue;
      }
      if (archiveOnly) {
        s.isArchived = true;
        s.status = 'archived';
      } else if (dto.toMemberId) {
        s.userId = dto.toMemberId;
      }
      s.updater = ctx.memberId;
      affectedCount += 1;
    }

    return {
      fromMemberId: dto.fromMemberId,
      toMemberId: dto.toMemberId,
      archiveOnly,
      affectedCount,
    };
  }

  async runRetentionSweep(ctx?: AiStorageRequestContext): Promise<RetentionCleanupSummary> {
    const tenantIds = new Set<string>();
    if (ctx?.tenantId) {
      tenantIds.add(ctx.tenantId);
    } else {
      for (const t of this.policies.keys()) tenantIds.add(t);
      for (const s of this.sessions.values()) tenantIds.add(s.tenantId);
    }

    let archivedCount = 0;
    let purgedCount = 0;
    const nowMs = this.nowFn();

    for (const tenantId of tenantIds) {
      const policy = await this.getPolicy({ tenantId, memberId: 'system' });
      if (!policy.enabled) continue;
      const cutoffMs = nowMs - policy.retentionDays * 24 * 60 * 60 * 1000;

      for (const [id, s] of Array.from(this.sessions.entries())) {
        if (s.tenantId !== tenantId) continue;
        const updatedMs = new Date(s.updatedAt).getTime();
        if (Number.isNaN(updatedMs) || updatedMs >= cutoffMs) continue;

        if (policy.action === 'purge') {
          this.sessions.delete(id);
          purgedCount += 1;
        } else if (!s.isArchived && s.status !== 'deleted') {
          s.isArchived = true;
          s.status = 'archived';
          archivedCount += 1;
        }
      }
    }

    return {
      tenantsScanned: tenantIds.size,
      archivedCount,
      purgedCount,
    };
  }
}

export function validateRetentionDto(dto: UpsertSessionRetentionPolicyDto): void {
  if (dto.retentionDays !== undefined) {
    if (
      typeof dto.retentionDays !== 'number' ||
      !Number.isFinite(dto.retentionDays) ||
      dto.retentionDays < 1 ||
      dto.retentionDays > 3650
    ) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        'retentionDays 必须为 1 到 3650 之间的正整数',
      );
    }
  }
  if (dto.action !== undefined && dto.action !== 'archive' && dto.action !== 'purge') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      'action 必须为 archive 或 purge',
    );
  }
}

/**
 * M25 租户级会话合规留存、审计检索与离职移交服务 (REQ-02-15)
 */
@Injectable()
export class SessionRetentionService {
  private readonly fallbackProvider = new InMemorySessionRetentionProvider();

  constructor(
    @Optional()
    @Inject(AI_SESSION_RETENTION_PROVIDER_TOKEN)
    private readonly retentionProvider?: AiSessionRetentionProvider,
  ) {}

  private get provider(): AiSessionRetentionProvider {
    return this.retentionProvider || this.fallbackProvider;
  }

  public getPolicy(ctx: AiStorageRequestContext): Promise<AiSessionRetentionPolicy> {
    return this.provider.getPolicy(ctx);
  }

  public upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertSessionRetentionPolicyDto,
  ): Promise<AiSessionRetentionPolicy> {
    validateRetentionDto(dto);
    return this.provider.upsertPolicy(ctx, dto);
  }

  public searchTenantSessions(
    ctx: AiStorageRequestContext,
    query: SessionAuditQueryDto,
  ): Promise<{ items: AiSessionSummary[]; total: number }> {
    return this.provider.searchTenantSessions(ctx, query);
  }

  public transferMemberSessions(
    ctx: AiStorageRequestContext,
    dto: TransferMemberSessionsDto,
  ): Promise<TransferMemberSessionsResult> {
    return this.provider.transferMemberSessions(ctx, dto);
  }

  public runRetentionSweep(ctx?: AiStorageRequestContext): Promise<RetentionCleanupSummary> {
    return this.provider.runRetentionSweep(ctx);
  }
}
