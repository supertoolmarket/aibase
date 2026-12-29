import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, asc, desc, eq, ilike, ne, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import {
  BusinessException as AiBusinessException,
  ErrorCode as AiErrorCode,
  TaskStatus,
  newAiMessageId,
  newAiSessionId,
  type AiPersistedMessage,
  type AiSessionSummary,
  type AiStorageProvider,
  type AiStorageRequestContext,
  type AiUpsertMessagesResult,
  type CreateSessionDto,
  type ListSessionsDto,
  type UpdateSessionDto,
} from '@supertoolmarket/ai-agent-core';
import {
  aiAgentDrizzleSchema,
  aiMessages,
  aiSessions,
  aiTaskRuns,
  type AiAgentDrizzleDb,
} from './ai-agent.schema';

export function isTrueTerminal(row: any): boolean {
  if (!row?.completedAt || !row?.exitReason) {
    return false;
  }
  const parts = Array.isArray(row.parts) ? row.parts : [];
  const hasPendingTool = parts.some(
    (p: any) => p?.type === 'tool-invocation' && p?.toolInvocation?.state === 'call',
  );
  return !hasPendingTool;
}

export function mergeReasoningDetails(latestDetails: any[], incomingDetails: any[]): any[] {
  if (!Array.isArray(latestDetails) || latestDetails.length === 0) {
    return Array.isArray(incomingDetails) ? incomingDetails : [];
  }
  if (!Array.isArray(incomingDetails) || incomingDetails.length === 0) {
    return latestDetails;
  }
  const maxLen = Math.max(latestDetails.length, incomingDetails.length);
  const result: any[] = [];
  for (let i = 0; i < maxLen; i++) {
    const ld = latestDetails[i];
    const id = incomingDetails[i];
    if (ld && id) {
      const longerText =
        typeof ld.text === 'string' && typeof id.text === 'string' && ld.text.length > id.text.length
          ? ld.text
          : (id.text ?? ld.text);
      const signature = ld.signature || id.signature;
      const data = id.data !== undefined ? id.data : ld.data;
      result.push({
        ...ld,
        ...id,
        ...(longerText !== undefined ? { text: longerText } : {}),
        ...(signature ? { signature } : {}),
        ...(data !== undefined ? { data } : {}),
      });
    } else if (ld) {
      result.push(ld);
    } else {
      result.push(id);
    }
  }
  return result;
}

export function mergeParts(latestParts: any[], incomingParts: any[]): any[] {
  if (!Array.isArray(latestParts)) return Array.isArray(incomingParts) ? incomingParts : [];
  if (!Array.isArray(incomingParts)) return latestParts;

  const existingToolResults = new Map<string, any>();
  for (const p of latestParts) {
    if (p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId) {
      if (p.toolInvocation.state === 'result') {
        existingToolResults.set(p.toolInvocation.toolCallId, p.toolInvocation);
      }
    }
  }

  const list: any[] = incomingParts.map((p, idx) => {
    if (p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId) {
      const existingResolved = existingToolResults.get(p.toolInvocation.toolCallId);
      if (existingResolved && p.toolInvocation.state === 'call') {
        return {
          ...p,
          toolInvocation: {
            ...p.toolInvocation,
            state: 'result',
            result: existingResolved.result,
          },
        };
      }
    } else if (p?.type === 'text') {
      const latestMatching = latestParts[idx];
      if (latestMatching?.type === 'text') {
        const longerText =
          typeof latestMatching.text === 'string' &&
          typeof p.text === 'string' &&
          latestMatching.text.length > p.text.length
            ? latestMatching.text
            : (p.text ?? latestMatching.text);
        const signature = latestMatching.signature || p.signature;
        return { ...p, ...latestMatching, text: longerText, ...(signature ? { signature } : {}) };
      }
    } else if (p?.type === 'reasoning') {
      const latestMatching = latestParts[idx];
      if (latestMatching?.type === 'reasoning') {
        const longerReasoning =
          typeof latestMatching.reasoning === 'string' &&
          typeof p.reasoning === 'string' &&
          latestMatching.reasoning.length > p.reasoning.length
            ? latestMatching.reasoning
            : (p.reasoning ?? latestMatching.reasoning);
        const signature = latestMatching.signature || p.signature;
        const details = mergeReasoningDetails(latestMatching.details, p.details);
        return {
          ...p,
          ...latestMatching,
          reasoning: longerReasoning,
          ...(signature ? { signature } : {}),
          ...(details && details.length > 0 ? { details } : {}),
        };
      }
    }
    return { ...p };
  });

  if (latestParts.length > incomingParts.length) {
    for (let i = incomingParts.length; i < latestParts.length; i++) {
      const lp = latestParts[i];
      if (lp?.type === 'tool-invocation' && lp.toolInvocation?.toolCallId) {
        const found = list.some(
          (rp) =>
            rp?.type === 'tool-invocation' &&
            rp.toolInvocation?.toolCallId === lp.toolInvocation.toolCallId,
        );
        if (!found) {
          list.push({ ...lp });
        }
      } else {
        list.push({ ...lp });
      }
    }
  }

  for (const lp of latestParts) {
    if (lp?.type === 'tool-invocation' && lp.toolInvocation?.toolCallId) {
      const found = list.some(
        (rp) =>
          rp?.type === 'tool-invocation' &&
          rp.toolInvocation?.toolCallId === lp.toolInvocation.toolCallId,
      );
      if (!found) {
        list.push({ ...lp });
      }
    }
  }

  return list;
}

function toDateIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapSessionSummary(row: typeof aiSessions.$inferSelect): AiSessionSummary {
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
    lastSeq: Number(row.lastSeq) || 0,
    metadata: (row.metadata as Record<string, any>) || {},
    createdAt: toDateIso(row.createdAt),
    updatedAt: toDateIso(row.updatedAt),
    creator: row.creator ?? null,
    updater: row.updater ?? null,
  };
}

@Injectable()
export class PostgresAiStorageService implements AiStorageProvider {
  private readonly logger = new Logger(PostgresAiStorageService.name);

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private resolveAccountId(ctx: AiStorageRequestContext): string {
    const accountId = ctx.accountId;
    if (!accountId) {
      throw new AiBusinessException(
        AiErrorCode.UNAUTHORIZED,
        'Security context accountId is required for AI storage access',
      );
    }
    return accountId;
  }

  private async withTenantDb<T>(
    ctx: AiStorageRequestContext,
    fn: (txDb: AiAgentDrizzleDb, accountId: string) => Promise<T>,
  ): Promise<T> {
    if (!this.tenantContextService) {
      throw new AiBusinessException(
        AiErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is not available in AiStorageModule',
      );
    }
    const accountId = this.resolveAccountId(ctx);
    return runWithTenantExecutor(
      this.tenantContextService,
      resolveCurrentSecurityContext({ tenantId: ctx.tenantId, userId: accountId }),
      async (safeClient) => {
      const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      return fn(txDb, accountId);
    });
  }

  async createSession(
    ctx: AiStorageRequestContext,
    input: CreateSessionDto,
  ): Promise<AiSessionSummary> {
    const sessionId = newAiSessionId();

    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const [created] = await txDb
        .insert(aiSessions)
        .values({
          id: sessionId,
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          accountId,
          title: input.title || '新对话',
          model: input.model || null,
          systemPrompt: input.systemPrompt || null,
          pinned: input.pinned ?? false,
          status: 'active',
          isArchived: input.isArchived ?? false,
          lastSeq: 0,
          metadata: input.metadata || {},
          creator: ctx.memberId,
          updater: ctx.memberId,
        })
        .returning();

      return mapSessionSummary(created);
    });
  }

  async ensureSessionExists(
    ctx: AiStorageRequestContext,
    sessionId: string,
    defaults?: CreateSessionDto,
  ): Promise<AiSessionSummary> {
    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const [existing] = await txDb
        .select()
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.tenantId, ctx.tenantId),
            eq(aiSessions.userId, ctx.memberId),
            eq(aiSessions.accountId, accountId),
          ),
        )
        .limit(1);

      if (existing) {
        return mapSessionSummary(existing);
      }

      const [inserted] = await txDb
        .insert(aiSessions)
        .values({
          id: sessionId,
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          accountId,
          title: defaults?.title || '新对话',
          model: defaults?.model || null,
          systemPrompt: defaults?.systemPrompt || null,
          pinned: defaults?.pinned ?? false,
          status: 'active',
          isArchived: defaults?.isArchived ?? false,
          lastSeq: 0,
          metadata: defaults?.metadata || {},
          creator: ctx.memberId,
          updater: ctx.memberId,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted) {
        return mapSessionSummary(inserted);
      }

      const [reloaded] = await txDb
        .select()
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.tenantId, ctx.tenantId),
            eq(aiSessions.userId, ctx.memberId),
            eq(aiSessions.accountId, accountId),
          ),
        )
        .limit(1);

      if (!reloaded) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          '目标会话归属校验失败，禁止跨租户或跨成员挂接',
        );
      }
      return mapSessionSummary(reloaded);
    });
  }

  async listSessions(
    ctx: AiStorageRequestContext,
    query?: ListSessionsDto,
  ): Promise<{ items: AiSessionSummary[]; total: number }> {
    const page = Math.max(1, query?.page || 1);
    const pageSize = Math.max(1, Math.min(100, query?.pageSize || 20));
    const offset = (page - 1) * pageSize;

    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const conditions = [
        eq(aiSessions.tenantId, ctx.tenantId),
        eq(aiSessions.userId, ctx.memberId),
        eq(aiSessions.accountId, accountId),
      ];

      if (query?.status) {
        conditions.push(eq(aiSessions.status, query.status));
      } else {
        conditions.push(ne(aiSessions.status, 'deleted'));
      }

      if (query?.isArchived !== undefined) {
        conditions.push(eq(aiSessions.isArchived, query.isArchived));
      }
      if (query?.keyword && query.keyword.trim().length > 0) {
        conditions.push(ilike(aiSessions.title, `%${query.keyword.trim()}%`));
      }

      const whereClause = and(...conditions);

      const rows = await txDb
        .select()
        .from(aiSessions)
        .where(whereClause)
        .orderBy(desc(aiSessions.pinned), desc(aiSessions.updatedAt))
        .limit(pageSize)
        .offset(offset);

      const [countResult] = await txDb
        .select({ count: sql<number>`count(*)::int` })
        .from(aiSessions)
        .where(whereClause);

      return {
        items: rows.map(mapSessionSummary),
        total: countResult?.count || 0,
      };
    });
  }

  async getSession(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<AiSessionSummary | null> {
    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const [session] = await txDb
        .select()
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.tenantId, ctx.tenantId),
            eq(aiSessions.userId, ctx.memberId),
            eq(aiSessions.accountId, accountId),
          ),
        )
        .limit(1);

      return session ? mapSessionSummary(session) : null;
    });
  }

  async updateSession(
    ctx: AiStorageRequestContext,
    sessionId: string,
    patch: UpdateSessionDto,
  ): Promise<void> {
    await this.withTenantDb(ctx, async (txDb, accountId) => {
      const conditions = [
        eq(aiSessions.id, sessionId),
        eq(aiSessions.tenantId, ctx.tenantId),
        eq(aiSessions.userId, ctx.memberId),
        eq(aiSessions.accountId, accountId),
      ];

      const [existing] = await txDb
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(and(...conditions))
        .limit(1);

      if (!existing) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `会话 ${sessionId} 不存在`);
      }

      const updates: Record<string, any> = {
        updatedAt: new Date().toISOString(),
        updater: ctx.memberId,
      };

      if (patch.title !== undefined) updates.title = patch.title;
      if (patch.pinned !== undefined) updates.pinned = patch.pinned;
      if (patch.isArchived !== undefined) {
        updates.isArchived = patch.isArchived;
        if (patch.status === undefined) {
          updates.status = patch.isArchived ? 'archived' : 'active';
        }
      }
      if (patch.status !== undefined) {
        updates.status = patch.status;
        if (patch.isArchived === undefined) {
          if (patch.status === 'archived') {
            updates.isArchived = true;
          } else if (patch.status === 'active') {
            updates.isArchived = false;
          }
        }
      }
      if (patch.model !== undefined) updates.model = patch.model;
      if (patch.systemPrompt !== undefined) updates.systemPrompt = patch.systemPrompt;
      if (patch.metadata !== undefined) updates.metadata = patch.metadata;

      await txDb.update(aiSessions).set(updates).where(and(...conditions));
    });
  }

  async clearSessions(ctx: AiStorageRequestContext): Promise<{ count: number }> {
    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const conditions = [
        eq(aiSessions.tenantId, ctx.tenantId),
        eq(aiSessions.userId, ctx.memberId),
        eq(aiSessions.accountId, accountId),
        ne(aiSessions.status, 'deleted'),
        eq(aiSessions.isArchived, false),
      ];

      const updated = await txDb
        .update(aiSessions)
        .set({
          status: 'deleted',
          updatedAt: new Date().toISOString(),
          updater: ctx.memberId,
        })
        .where(and(...conditions))
        .returning({ id: aiSessions.id });

      return { count: updated.length };
    });
  }

  async deleteSession(ctx: AiStorageRequestContext, sessionId: string): Promise<void> {
    await this.withTenantDb(ctx, async (txDb, accountId) => {
      const conditions = [
        eq(aiSessions.id, sessionId),
        eq(aiSessions.tenantId, ctx.tenantId),
        eq(aiSessions.userId, ctx.memberId),
        eq(aiSessions.accountId, accountId),
      ];

      const [existing] = await txDb
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(and(...conditions))
        .limit(1);

      if (!existing) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `会话 ${sessionId} 不存在`);
      }

      const linkedTasks = await txDb
        .select({ id: aiTaskRuns.id, status: aiTaskRuns.status })
        .from(aiTaskRuns)
        .where(
          and(
            eq(aiTaskRuns.sessionId, sessionId),
            eq(aiTaskRuns.tenantId, ctx.tenantId),
            eq(aiTaskRuns.userId, ctx.memberId),
            eq(aiTaskRuns.accountId, accountId),
          ),
        );

      const hasActiveTask = linkedTasks.some(
        (t) =>
          t.status === TaskStatus.RUNNING ||
          t.status === TaskStatus.WAITING_INPUT ||
          t.status === TaskStatus.WAITING_APPROVAL,
      );
      if (hasActiveTask) {
        throw new AiBusinessException(
          AiErrorCode.AI_CONCURRENT_CONFLICT,
          '会话存在运行中或挂起任务，禁止删除',
        );
      }

      if (linkedTasks.length > 0) {
        await txDb
          .update(aiSessions)
          .set({
            status: 'deleted',
            updatedAt: new Date().toISOString(),
            updater: ctx.memberId,
          })
          .where(and(...conditions));
        return;
      }

      await txDb.delete(aiSessions).where(and(...conditions));
    });
  }

  async upsertMessages(
    ctx: AiStorageRequestContext,
    sessionId: string,
    messages: AiPersistedMessage[],
  ): Promise<AiUpsertMessagesResult> {
    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const [session] = await txDb
        .select()
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.tenantId, ctx.tenantId),
            eq(aiSessions.userId, ctx.memberId),
            eq(aiSessions.accountId, accountId),
          ),
        )
        .limit(1);

      if (!session) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `会话 ${sessionId} 不存在`);
      }

      let affectedRows = 0;
      let conflictInfo: AiUpsertMessagesResult['conflict'] | undefined;

      for (const msg of messages) {
        const msgId = msg.id || newAiMessageId();

        let [existing] = await txDb
          .select()
          .from(aiMessages)
          .where(
            and(
              eq(aiMessages.id, msgId),
              eq(aiMessages.sessionId, sessionId),
              eq(aiMessages.tenantId, ctx.tenantId),
            ),
          )
          .limit(1);

        if (!existing) {
          let assignedSeq = msg.seq;
          if (!assignedSeq || assignedSeq <= 0) {
            const [updatedSess] = await txDb
              .update(aiSessions)
              .set({
                lastSeq: sql`${aiSessions.lastSeq} + 1`,
                updatedAt: new Date().toISOString(),
                updater: ctx.memberId,
              })
              .where(and(eq(aiSessions.id, sessionId), eq(aiSessions.tenantId, ctx.tenantId)))
              .returning({ lastSeq: aiSessions.lastSeq });
            assignedSeq = updatedSess.lastSeq;
          }

          const version = msg.version || 1;
          const inserted = await txDb
            .insert(aiMessages)
            .values({
              id: msgId,
              sessionId,
              tenantId: ctx.tenantId,
              role: msg.role,
              content: msg.content || '',
              parts: msg.parts || [],
              stepIndex: msg.stepIndex || 0,
              seq: assignedSeq,
              version,
              modelUsage: msg.modelUsage || null,
              finishReason: msg.finishReason || null,
              exitReason: msg.exitReason || null,
              isError: Boolean(msg.isError),
              completedAt: msg.completedAt ? new Date(msg.completedAt).toISOString() : null,
            })
            .onConflictDoNothing()
            .returning({ id: aiMessages.id });

          if (inserted.length > 0) {
            affectedRows++;

            if (session.title === '新对话' && msg.role === 'user' && msg.content) {
              let extracted = msg.content.trim().replace(/^请(帮我|协助我|问下|问一下)?/, '').trim();
              if (!extracted) extracted = msg.content.trim();
              const cleanTitle = extracted.slice(0, 30);
              if (cleanTitle) {
                await txDb
                  .update(aiSessions)
                  .set({
                    title: cleanTitle,
                    updatedAt: new Date().toISOString(),
                    updater: ctx.memberId,
                  })
                  .where(and(eq(aiSessions.id, sessionId), eq(aiSessions.tenantId, ctx.tenantId)));
                session.title = cleanTitle;
              }
            }
            continue;
          }

          const [conflictExisting] = await txDb
            .select()
            .from(aiMessages)
            .where(
              and(
                eq(aiMessages.id, msgId),
                eq(aiMessages.sessionId, sessionId),
                eq(aiMessages.tenantId, ctx.tenantId),
              ),
            )
            .limit(1);

          existing = conflictExisting;
        }

        if (existing) {
          if (isTrueTerminal(existing)) {
            if (!msg.completedAt || !msg.exitReason) {
              conflictInfo = {
                id: existing.id,
                currentVersion: existing.version,
                isTerminal: true,
              };
              continue;
            }
          }

          const mergedParts = mergeParts(existing.parts, msg.parts);
          const resolvedContent =
            existing.content &&
            typeof existing.content === 'string' &&
            (!msg.content || existing.content.length > msg.content.length)
              ? existing.content
              : (msg.content || existing.content || '');

          const targetVersion = msg.version || existing.version;

          const updateResult = await txDb
            .update(aiMessages)
            .set({
              content: resolvedContent,
              parts: mergedParts,
              stepIndex: Math.max(existing.stepIndex, msg.stepIndex || 0),
              version: sql`${aiMessages.version} + 1`,
              modelUsage: msg.modelUsage || existing.modelUsage,
              finishReason: msg.finishReason || existing.finishReason,
              exitReason: msg.exitReason || existing.exitReason,
              isError: Boolean(msg.isError ?? existing.isError),
              completedAt: msg.completedAt
                ? new Date(msg.completedAt).toISOString()
                : (existing.completedAt as string | null),
            })
            .where(
              and(
                eq(aiMessages.id, msgId),
                eq(aiMessages.sessionId, sessionId),
                eq(aiMessages.tenantId, ctx.tenantId),
                eq(aiMessages.version, targetVersion),
              ),
            )
            .returning({ id: aiMessages.id, version: aiMessages.version });

          if (updateResult.length > 0) {
            affectedRows += updateResult.length;
          } else {
            const [latest] = await txDb
              .select()
              .from(aiMessages)
              .where(
                and(
                  eq(aiMessages.id, msgId),
                  eq(aiMessages.sessionId, sessionId),
                  eq(aiMessages.tenantId, ctx.tenantId),
                ),
              )
              .limit(1);

            if (latest && !isTrueTerminal(latest)) {
              const retryMergedParts = mergeParts(latest.parts, msg.parts);
              const retryResolvedContent =
                latest.content &&
                typeof latest.content === 'string' &&
                (!msg.content || latest.content.length > msg.content.length)
                  ? latest.content
                  : (msg.content || latest.content || '');
              const retryResult = await txDb
                .update(aiMessages)
                .set({
                  content: retryResolvedContent,
                  parts: retryMergedParts,
                  stepIndex: Math.max(latest.stepIndex, msg.stepIndex || 0),
                  version: sql`${aiMessages.version} + 1`,
                  modelUsage: msg.modelUsage || latest.modelUsage,
                  finishReason: msg.finishReason || latest.finishReason,
                  exitReason: msg.exitReason || latest.exitReason,
                  isError: Boolean(msg.isError ?? latest.isError),
                  completedAt: msg.completedAt
                    ? new Date(msg.completedAt).toISOString()
                    : (latest.completedAt as string | null),
                })
                .where(
                  and(
                    eq(aiMessages.id, msgId),
                    eq(aiMessages.sessionId, sessionId),
                    eq(aiMessages.tenantId, ctx.tenantId),
                    eq(aiMessages.version, latest.version),
                  ),
                )
                .returning({ id: aiMessages.id, version: aiMessages.version });

              if (retryResult.length > 0) {
                affectedRows += retryResult.length;
              } else {
                conflictInfo = {
                  id: msgId,
                  currentVersion: latest.version,
                  isTerminal: isTrueTerminal(latest),
                };
              }
            } else {
              conflictInfo = {
                id: msgId,
                currentVersion: latest ? latest.version : existing.version,
                isTerminal: true,
              };
            }
          }
        }
      }

      return {
        success: !conflictInfo || affectedRows > 0,
        affectedRows,
        conflict: conflictInfo,
      };
    });
  }

  async listMessages(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<{ messages: AiPersistedMessage[]; activeTask?: any }> {
    return this.withTenantDb(ctx, async (txDb, accountId) => {
      const [sess] = await txDb
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(
          and(
            eq(aiSessions.id, sessionId),
            eq(aiSessions.tenantId, ctx.tenantId),
            eq(aiSessions.userId, ctx.memberId),
            eq(aiSessions.accountId, accountId),
          ),
        )
        .limit(1);

      if (!sess) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `会话 ${sessionId} 不存在`);
      }

      const rows = await txDb
        .select()
        .from(aiMessages)
        .where(and(eq(aiMessages.sessionId, sessionId), eq(aiMessages.tenantId, ctx.tenantId)))
        .orderBy(asc(aiMessages.seq));

      const messages: AiPersistedMessage[] = rows.map((r) => ({
        id: r.id,
        sessionId: r.sessionId,
        tenantId: r.tenantId,
        role: r.role as AiPersistedMessage['role'],
        content: r.content,
        parts: (r.parts as any[]) || [],
        stepIndex: r.stepIndex,
        seq: r.seq,
        version: r.version,
        modelUsage: r.modelUsage as any,
        finishReason: r.finishReason,
        exitReason: r.exitReason,
        isError: r.isError,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
        completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
      }));

      return {
        messages,
        activeTask: undefined,
      };
    });
  }
}
