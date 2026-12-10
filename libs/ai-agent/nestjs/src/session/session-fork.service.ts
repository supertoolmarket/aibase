import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_SESSION_FORK_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  STORAGE_PROVIDER_TOKEN,
  newAiSessionId,
  type AiPersistedMessage,
  type AiSessionForkProvider,
  type AiSessionSummary,
  type AiStorageProvider,
  type AiStorageRequestContext,
  type ForkSessionDto,
  type ForkSessionResult,
  type SessionBranchNode,
} from '@supertoolmarket/ai-agent-core';

interface ClosureRow {
  tenantId: string;
  ancestorId: string;
  descendantId: string;
  depth: number;
}

/**
 * 内存兜底会话分叉与闭包表适配器（支持无外部数据库单测与轻量宿主）
 */
@Injectable()
export class InMemorySessionForkProvider implements AiSessionForkProvider {
  private readonly closures: ClosureRow[] = [];
  private readonly sessionsMeta = new Map<string, AiSessionSummary>();

  constructor(
    @Optional()
    @Inject(STORAGE_PROVIDER_TOKEN)
    private readonly storage?: AiStorageProvider,
  ) {}

  private ensureSelfClosure(tenantId: string, sessionId: string) {
    const exists = this.closures.some(
      (c) => c.tenantId === tenantId && c.ancestorId === sessionId && c.descendantId === sessionId,
    );
    if (!exists) {
      this.closures.push({
        tenantId,
        ancestorId: sessionId,
        descendantId: sessionId,
        depth: 0,
      });
    }
  }

  public registerSession(session: AiSessionSummary) {
    this.sessionsMeta.set(session.id, session);
    this.ensureSelfClosure(session.tenantId, session.id);
  }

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

    if (!this.storage) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiStorageProvider is not available for InMemorySessionForkProvider',
      );
    }

    const sourceSession = await this.storage.getSession(ctx, sessionId);
    if (!sourceSession) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `源会话 ${sessionId} 不存在`);
    }

    const { messages } = await this.storage.listMessages(ctx, sessionId);
    const targetIdx = messages.findIndex((m) => m.id === dto.messageId);
    if (targetIdx < 0) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `源会话 ${sessionId} 中未找到消息 ${dto.messageId}`,
      );
    }

    const targetSeq = messages[targetIdx].seq;
    const toClone = messages
      .filter((m) => m.seq <= targetSeq)
      .sort((a, b) => a.seq - b.seq);

    const baseTitle = (dto.title || `${sourceSession.title || '新对话'} (分支)`).trim().slice(0, 200);
    const newSession = await this.storage.createSession(ctx, {
      title: baseTitle,
      model: sourceSession.model ?? undefined,
      systemPrompt: sourceSession.systemPrompt ?? undefined,
      metadata: {
        ...(sourceSession.metadata || {}),
        forkedFromId: sessionId,
        forkedFromMessageId: dto.messageId,
      },
    });
    newSession.forkedFromId = sessionId;
    newSession.forkedFromMessageId = dto.messageId;

    const clonedMessages: AiPersistedMessage[] = toClone.map((m, idx) => ({
      ...m,
      id: `aimsg_fork_${newAiSessionId().slice(0, 12)}_${idx + 1}`,
      sessionId: newSession.id,
      tenantId: ctx.tenantId,
      seq: idx + 1,
      version: 1,
    }));

    if (clonedMessages.length > 0) {
      await this.storage.upsertMessages(ctx, newSession.id, clonedMessages);
    }

    this.sessionsMeta.set(sourceSession.id, sourceSession);
    this.sessionsMeta.set(newSession.id, newSession);
    this.ensureSelfClosure(ctx.tenantId, sessionId);
    this.ensureSelfClosure(ctx.tenantId, newSession.id);

    const parentAncestors = this.closures.filter(
      (c) => c.tenantId === ctx.tenantId && c.descendantId === sessionId,
    );
    for (const anc of parentAncestors) {
      this.closures.push({
        tenantId: ctx.tenantId,
        ancestorId: anc.ancestorId,
        descendantId: newSession.id,
        depth: anc.depth + 1,
      });
    }

    return {
      sourceSessionId: sessionId,
      sourceMessageId: dto.messageId,
      newSession,
      clonedMessageCount: clonedMessages.length,
    };
  }

  async listBranches(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SessionBranchNode[]> {
    this.ensureSelfClosure(ctx.tenantId, sessionId);

    // 找到整棵树的根节点（depth 最大的 ancestor）
    const ancestors = this.closures
      .filter((c) => c.tenantId === ctx.tenantId && c.descendantId === sessionId)
      .sort((a, b) => b.depth - a.depth);
    const rootId = ancestors[0].ancestorId;

    const treeRows = this.closures
      .filter((c) => c.tenantId === ctx.tenantId && c.ancestorId === rootId)
      .sort((a, b) => a.depth - b.depth);

    const nodes: SessionBranchNode[] = [];
    for (const row of treeRows) {
      let meta = this.sessionsMeta.get(row.descendantId);
      if (!meta && this.storage) {
        meta = (await this.storage.getSession(ctx, row.descendantId)) ?? undefined;
        if (meta) this.sessionsMeta.set(meta.id, meta);
      }
      nodes.push({
        sessionId: row.descendantId,
        title: meta?.title || row.descendantId,
        forkedFromId: meta?.forkedFromId ?? (meta?.metadata?.forkedFromId as string | undefined) ?? null,
        forkedFromMessageId:
          meta?.forkedFromMessageId ??
          (meta?.metadata?.forkedFromMessageId as string | undefined) ??
          null,
        depth: row.depth,
        createdAt: meta?.createdAt || new Date().toISOString(),
      });
    }
    return nodes;
  }
}

/**
 * M25 会话分叉与分支树查询服务 (REQ-02-13)
 */
@Injectable()
export class SessionForkService {
  private readonly fallbackProvider: InMemorySessionForkProvider;

  constructor(
    @Optional()
    @Inject(AI_SESSION_FORK_PROVIDER_TOKEN)
    private readonly forkProvider?: AiSessionForkProvider,
    @Optional()
    @Inject(STORAGE_PROVIDER_TOKEN)
    storage?: AiStorageProvider,
  ) {
    this.fallbackProvider = new InMemorySessionForkProvider(storage);
  }

  private get provider(): AiSessionForkProvider {
    return this.forkProvider || this.fallbackProvider;
  }

  public async forkSession(
    ctx: AiStorageRequestContext,
    sessionId: string,
    dto: ForkSessionDto,
  ): Promise<ForkSessionResult> {
    return this.provider.forkSession(ctx, sessionId, dto);
  }

  public async listBranches(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SessionBranchNode[]> {
    return this.provider.listBranches(ctx, sessionId);
  }
}
