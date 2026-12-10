import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, ilike, inArray, lte, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  BusinessException,
  DEFAULT_SESSION_RETENTION_POLICY,
  ErrorCode,
  newAiSessionId,
  type AiSessionForkProvider,
  type AiSessionRetentionAction,
  type AiSessionRetentionPolicy,
  type AiSessionRetentionProvider,
  type AiSessionShareProvider,
  type AiSessionShareRecord,
  type AiSessionSummary,
  type AiStorageRequestContext,
  type ForkSessionDto,
  type ForkSessionResult,
  type RetentionCleanupSummary,
  type SessionAuditQueryDto,
  type SessionBranchNode,
  type TransferMemberSessionsDto,
  type TransferMemberSessionsResult,
  type UpsertSessionRetentionPolicyDto,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import {
  aiAgentDrizzleSchema,
  aiMessages,
  aiSessionClosure,
  aiSessionRetentionPolicies,
  aiSessionShares,
  aiSessions,
  type AiAgentDrizzleDb,
} from './ai-agent.schema';

function mapSessionRow(row: any): AiSessionSummary {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    title: row.title,
    model: row.model ?? null,
    systemPrompt: row.systemPrompt ?? null,
    pinned: Boolean(row.pinned),
    status: row.status,
    isArchived: Boolean(row.isArchived),
    forkedFromId: row.forkedFromId ?? null,
    forkedFromMessageId: row.forkedFromMessageId ?? null,
    lastSeq: Number(row.lastSeq || 0),
    metadata: (row.metadata as Record<string, unknown>) || {},
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    creator: row.creator ?? null,
    updater: row.updater ?? null,
  };
}

function mapShareRow(target: any): AiSessionShareRecord {
  return {
    id: target.id,
    tenantId: target.tenantId,
    sessionId: target.sessionId,
    shareToken: target.shareToken,
    title: target.title,
    watermarkText: target.watermarkText,
    signatureHash: target.signatureHash,
    sanitizedMessages: target.sanitizedSnapshot as any[],
    createdBy: target.createdBy,
    expiresAt: target.expiresAt ? String(target.expiresAt) : null,
    revokedAt: target.revokedAt ? String(target.revokedAt) : null,
    viewCount: Number(target.viewCount || 0),
    createdAt: String(target.createdAt),
  };
}

@Injectable()
export class PostgresAiSessionGovernanceAdapter
  implements AiSessionForkProvider, AiSessionShareProvider, AiSessionRetentionProvider
{
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private async withTenantClient<T>(
    ctx: AiStorageRequestContext,
    fn: (safeClient: any, txDb: AiAgentDrizzleDb) => Promise<T>,
  ): Promise<T> {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is not available in AiStorageModule',
      );
    }
    return runWithTenantExecutor(
      this.tenantContextService,
      resolveCurrentSecurityContext({
        tenantId: ctx.tenantId,
        userId: ctx.memberId || ctx.accountId || 'system',
        metadata: { accountId: ctx.accountId || ctx.memberId || 'system' },
        isPlatformOperator: Boolean(ctx.isPlatformOperator),
      }),
      async (safeClient) => {
      const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      return fn(safeClient, txDb);
    });
  }

  private async withTenantDb<T>(
    ctx: AiStorageRequestContext,
    fn: (txDb: AiAgentDrizzleDb) => Promise<T>,
  ): Promise<T> {
    return this.withTenantClient(ctx, (_client, txDb) => fn(txDb));
  }

  private async assertSessionOwnership(
    txDb: AiAgentDrizzleDb,
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<void> {
    const [source] = await txDb
      .select({ id: aiSessions.id, userId: aiSessions.userId, status: aiSessions.status })
      .from(aiSessions)
      .where(and(eq(aiSessions.tenantId, ctx.tenantId), eq(aiSessions.id, sessionId)))
      .limit(1);

    if (!source || source.status === 'deleted') {
      throw new BusinessException(ErrorCode.NOT_FOUND, `会话 ${sessionId} 不存在`);
    }
    if (!ctx.isPlatformOperator && source.userId !== ctx.memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        '无权访问其他成员的会话数据',
      );
    }
  }

  // ==================== REQ-02-13: 会话分叉与闭包表 ====================

  async forkSession(
    ctx: AiStorageRequestContext,
    sessionId: string,
    dto: ForkSessionDto,
  ): Promise<ForkSessionResult> {
    if (!dto?.messageId) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '分叉会话必须指定目标消息 messageId',
      );
    }

    return this.withTenantDb(ctx, async (txDb) => {
      const [source] = await txDb
        .select()
        .from(aiSessions)
        .where(and(eq(aiSessions.tenantId, ctx.tenantId), eq(aiSessions.id, sessionId)))
        .limit(1);

      if (!source || source.status === 'deleted') {
        throw new BusinessException(ErrorCode.NOT_FOUND, `源会话 ${sessionId} 不存在`);
      }
      if (!ctx.isPlatformOperator && source.userId !== ctx.memberId) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          '无权分叉其他成员的会话',
        );
      }

      const [targetMsg] = await txDb
        .select()
        .from(aiMessages)
        .where(
          and(
            eq(aiMessages.tenantId, ctx.tenantId),
            eq(aiMessages.sessionId, sessionId),
            eq(aiMessages.id, dto.messageId),
          ),
        )
        .limit(1);

      if (!targetMsg) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `源会话 ${sessionId} 中未找到消息 ${dto.messageId}`,
        );
      }

      const sourceMsgs = await txDb
        .select()
        .from(aiMessages)
        .where(
          and(
            eq(aiMessages.tenantId, ctx.tenantId),
            eq(aiMessages.sessionId, sessionId),
            lte(aiMessages.seq, targetMsg.seq),
          ),
        )
        .orderBy(asc(aiMessages.seq));

      const newSessionId = newAiSessionId();
      const nowIso = new Date().toISOString();
      const title = (dto.title || `${source.title} (分支)`).trim().slice(0, 200);

      const [createdSession] = await txDb
        .insert(aiSessions)
        .values({
          id: newSessionId,
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          accountId: source.accountId,
          title,
          model: source.model,
          systemPrompt: source.systemPrompt,
          pinned: false,
          status: 'active',
          isArchived: false,
          forkedFromId: sessionId,
          forkedFromMessageId: dto.messageId,
          lastSeq: sourceMsgs.length,
          metadata: {
            ...(source.metadata as Record<string, unknown>),
            forkedFromId: sessionId,
            forkedFromMessageId: dto.messageId,
          },
          skillOverrides: source.skillOverrides as Record<string, boolean>,
          createdAt: nowIso,
          updatedAt: nowIso,
          creator: ctx.memberId,
          updater: ctx.memberId,
        })
        .returning();

      if (sourceMsgs.length > 0) {
        await txDb.insert(aiMessages).values(
          sourceMsgs.map((m, idx) => ({
            id: `aimsg_${randomUUID()}`,
            sessionId: newSessionId,
            tenantId: ctx.tenantId,
            role: m.role,
            content: m.content,
            parts: m.parts,
            stepIndex: m.stepIndex,
            seq: idx + 1,
            version: 1,
            modelUsage: m.modelUsage,
            finishReason: m.finishReason,
            exitReason: m.exitReason,
            isError: m.isError,
            createdAt: m.createdAt,
            completedAt: m.completedAt,
          })),
        );
      }

      // 确保源会话自反闭包存在，再写入新分支自身与所有祖先闭包行
      await txDb
        .insert(aiSessionClosure)
        .values([
          { tenantId: ctx.tenantId, ancestorId: sessionId, descendantId: sessionId, depth: 0 },
          {
            tenantId: ctx.tenantId,
            ancestorId: newSessionId,
            descendantId: newSessionId,
            depth: 0,
          },
        ])
        .onConflictDoNothing();

      const parentAncestors = await txDb
        .select()
        .from(aiSessionClosure)
        .where(
          and(
            eq(aiSessionClosure.tenantId, ctx.tenantId),
            eq(aiSessionClosure.descendantId, sessionId),
          ),
        );

      if (parentAncestors.length > 0) {
        await txDb
          .insert(aiSessionClosure)
          .values(
            parentAncestors.map((anc) => ({
              tenantId: ctx.tenantId,
              ancestorId: anc.ancestorId,
              descendantId: newSessionId,
              depth: anc.depth + 1,
            })),
          )
          .onConflictDoNothing();
      }

      return {
        sourceSessionId: sessionId,
        sourceMessageId: dto.messageId,
        newSession: mapSessionRow(createdSession),
        clonedMessageCount: sourceMsgs.length,
      };
    });
  }

  async listBranches(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SessionBranchNode[]> {
    return this.withTenantDb(ctx, async (txDb) => {
      await this.assertSessionOwnership(txDb, ctx, sessionId);
      const ancestors = await txDb
        .select()
        .from(aiSessionClosure)
        .where(
          and(
            eq(aiSessionClosure.tenantId, ctx.tenantId),
            eq(aiSessionClosure.descendantId, sessionId),
          ),
        )
        .orderBy(desc(aiSessionClosure.depth))
        .limit(1);

      const rootId = ancestors[0]?.ancestorId || sessionId;

      const treeRows = await txDb
        .select()
        .from(aiSessionClosure)
        .where(
          and(
            eq(aiSessionClosure.tenantId, ctx.tenantId),
            eq(aiSessionClosure.ancestorId, rootId),
          ),
        )
        .orderBy(asc(aiSessionClosure.depth));

      const ids = treeRows.length > 0 ? treeRows.map((r) => r.descendantId) : [sessionId];
      const sessions = await txDb
        .select()
        .from(aiSessions)
        .where(and(eq(aiSessions.tenantId, ctx.tenantId), inArray(aiSessions.id, ids)));
      const sessionMap = new Map(sessions.map((s) => [s.id, s]));

      if (treeRows.length === 0) {
        const self = sessionMap.get(sessionId)!;
        return [
          {
            sessionId: self.id,
            title: self.title,
            forkedFromId: self.forkedFromId ?? null,
            forkedFromMessageId: self.forkedFromMessageId ?? null,
            depth: 0,
            createdAt: String(self.createdAt),
          },
        ];
      }

      const result: SessionBranchNode[] = [];
      for (const row of treeRows) {
        const s = sessionMap.get(row.descendantId)!;
        if (s.status === 'deleted') continue;
        result.push({
          sessionId: s.id,
          title: s.title,
          forkedFromId: s.forkedFromId ?? null,
          forkedFromMessageId: s.forkedFromMessageId ?? null,
          depth: row.depth,
          createdAt: String(s.createdAt),
        });
      }
      return result;
    });
  }

  // ==================== REQ-02-14: 团队只读脱敏分享 ====================

  async createShare(
    ctx: AiStorageRequestContext,
    input: {
      sessionId: string;
      title: string;
      watermarkText: string;
      signatureHash: string;
      sanitizedMessages: AiSessionShareRecord['sanitizedMessages'];
      expiresAt?: string | null;
    },
  ): Promise<AiSessionShareRecord> {
    return this.withTenantDb(ctx, async (txDb) => {
      const id = `aishr_${randomUUID()}`;
      const shareToken = randomBytes(24).toString('base64url');
      const [row] = await txDb
        .insert(aiSessionShares)
        .values({
          id,
          tenantId: ctx.tenantId,
          sessionId: input.sessionId,
          shareToken,
          title: input.title.slice(0, 200),
          watermarkText: input.watermarkText.slice(0, 255),
          signatureHash: input.signatureHash,
          sanitizedSnapshot: input.sanitizedMessages,
          createdBy: ctx.memberId,
          expiresAt: input.expiresAt ?? null,
        })
        .returning();

      return {
        id: row.id,
        tenantId: row.tenantId,
        sessionId: row.sessionId,
        shareToken: row.shareToken,
        title: row.title,
        watermarkText: row.watermarkText,
        signatureHash: row.signatureHash,
        sanitizedMessages: input.sanitizedMessages,
        createdBy: row.createdBy,
        expiresAt: row.expiresAt ? String(row.expiresAt) : null,
        revokedAt: null,
        viewCount: 0,
        createdAt: String(row.createdAt),
      };
    });
  }

  async getShareByToken(
    ctx: AiStorageRequestContext,
    token: string,
  ): Promise<AiSessionShareRecord | null> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [row] = await txDb
        .select()
        .from(aiSessionShares)
        .where(
          and(
            eq(aiSessionShares.tenantId, ctx.tenantId),
            eq(aiSessionShares.shareToken, token),
          ),
        )
        .limit(1);

      if (!row || row.revokedAt) return null;
      if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
        return null;
      }

      const [updated] = await txDb
        .update(aiSessionShares)
        .set({ viewCount: sql`${aiSessionShares.viewCount} + 1` })
        .where(eq(aiSessionShares.id, row.id))
        .returning();

      return mapShareRow(updated);
    });
  }

  async listSharesBySession(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<AiSessionShareRecord[]> {
    return this.withTenantDb(ctx, async (txDb) => {
      await this.assertSessionOwnership(txDb, ctx, sessionId);
      const rows = await txDb
        .select()
        .from(aiSessionShares)
        .where(
          and(
            eq(aiSessionShares.tenantId, ctx.tenantId),
            eq(aiSessionShares.sessionId, sessionId),
          ),
        )
        .orderBy(desc(aiSessionShares.createdAt));

      return rows.map(mapShareRow);
    });
  }

  async revokeShare(ctx: AiStorageRequestContext, shareId: string): Promise<boolean> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [existing] = await txDb
        .select()
        .from(aiSessionShares)
        .where(and(eq(aiSessionShares.tenantId, ctx.tenantId), eq(aiSessionShares.id, shareId)))
        .limit(1);

      if (!existing) return false;
      if (!ctx.isPlatformOperator && existing.createdBy !== ctx.memberId) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          '仅分享创建人或管理员可撤销该链接',
        );
      }

      await txDb
        .update(aiSessionShares)
        .set({ revokedAt: new Date().toISOString() })
        .where(eq(aiSessionShares.id, shareId));
      return true;
    });
  }

  // ==================== REQ-02-15: 留存策略、审计检索与离职移交 ====================

  async getPolicy(ctx: AiStorageRequestContext): Promise<AiSessionRetentionPolicy> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [row] = await txDb
        .select()
        .from(aiSessionRetentionPolicies)
        .where(eq(aiSessionRetentionPolicies.tenantId, ctx.tenantId))
        .limit(1);

      if (!row) {
        return {
          tenantId: ctx.tenantId,
          ...DEFAULT_SESSION_RETENTION_POLICY,
        };
      }
      return {
        tenantId: row.tenantId,
        retentionDays: Number(row.retentionDays),
        action: row.action as AiSessionRetentionAction,
        enabled: Boolean(row.enabled),
        updatedBy: row.updatedBy ?? null,
        updatedAt: String(row.updatedAt),
      };
    });
  }

  async upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertSessionRetentionPolicyDto,
  ): Promise<AiSessionRetentionPolicy> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [prev] = await txDb
        .select()
        .from(aiSessionRetentionPolicies)
        .where(eq(aiSessionRetentionPolicies.tenantId, ctx.tenantId))
        .limit(1);

      const retentionDays = Math.round(
        dto.retentionDays ?? prev?.retentionDays ?? DEFAULT_SESSION_RETENTION_POLICY.retentionDays,
      );
      const action: AiSessionRetentionAction =
        dto.action ?? (prev?.action as AiSessionRetentionAction) ?? DEFAULT_SESSION_RETENTION_POLICY.action;
      const enabled = dto.enabled ?? prev?.enabled ?? DEFAULT_SESSION_RETENTION_POLICY.enabled;
      const nowIso = new Date().toISOString();

      const [saved] = await txDb
        .insert(aiSessionRetentionPolicies)
        .values({
          tenantId: ctx.tenantId,
          retentionDays,
          action,
          enabled,
          updatedBy: ctx.memberId ?? null,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: aiSessionRetentionPolicies.tenantId,
          set: {
            retentionDays,
            action,
            enabled,
            updatedBy: ctx.memberId ?? null,
            updatedAt: nowIso,
          },
        })
        .returning();

      return {
        tenantId: saved.tenantId,
        retentionDays: Number(saved.retentionDays),
        action: saved.action as AiSessionRetentionAction,
        enabled: Boolean(saved.enabled),
        updatedBy: saved.updatedBy ?? null,
        updatedAt: String(saved.updatedAt),
      };
    });
  }

  async searchTenantSessions(
    ctx: AiStorageRequestContext,
    query: SessionAuditQueryDto,
  ): Promise<{ items: AiSessionSummary[]; total: number }> {
    const page = Math.max(1, query.page || 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize || 20));

    return this.withTenantClient(ctx, async (safeClient) => {
      const res = await safeClient.query(
        `SELECT fn_admin_ai_session_governance_search(
          $1::text, $2::text, $3::text, $4::text, $5::boolean,
          $6::timestamptz, $7::timestamptz, $8::int, $9::int
        ) AS res`,
        [
          ctx.tenantId,
          query.memberId || null,
          query.keyword?.trim() || null,
          query.status || null,
          query.isArchived !== undefined ? query.isArchived : null,
          query.fromDate || null,
          query.toDate || null,
          pageSize,
          (page - 1) * pageSize,
        ],
      );
      const payload = res.rows?.[0]?.res || { items: [], total: 0 };
      const items = Array.isArray(payload.items) ? payload.items.map(mapSessionRow) : [];
      return {
        items,
        total: Number(payload.total || 0),
      };
    });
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

    return this.withTenantClient(ctx, async (safeClient) => {
      try {
        const res = await safeClient.query(
          `SELECT fn_admin_ai_session_governance_transfer(
            $1::text, $2::text, $3::text, $4::text, $5::boolean, $6::text
          ) AS affected`,
          [
            ctx.tenantId,
            dto.fromMemberId,
            dto.toMemberId || null,
            dto.toAccountId || null,
            archiveOnly,
            ctx.memberId,
          ],
        );
        return {
          fromMemberId: dto.fromMemberId,
          toMemberId: dto.toMemberId,
          archiveOnly,
          affectedCount: Number(res.rows?.[0]?.affected || 0),
        };
      } catch (err: any) {
        if (String(err?.message || '').includes('TARGET_ACCOUNT_NOT_FOUND')) {
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            err.message,
          );
        }
        throw err;
      }
    });
  }

  async runRetentionSweep(ctx?: AiStorageRequestContext): Promise<RetentionCleanupSummary> {
    if (!ctx?.tenantId) {
      return { tenantsScanned: 0, archivedCount: 0, purgedCount: 0 };
    }
    return this.withTenantClient(ctx, async (safeClient) => {
      const res = await safeClient.query(
        `SELECT fn_admin_ai_session_retention_sweep($1::text) AS res`,
        [ctx.tenantId],
      );
      const payload = res.rows?.[0]?.res || {};
      return {
        tenantsScanned: Number(payload.tenantsScanned ?? 1),
        archivedCount: Number(payload.archivedCount ?? 0),
        purgedCount: Number(payload.purgedCount ?? 0),
      };
    });
  }
}
