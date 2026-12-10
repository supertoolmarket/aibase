import { describe, it, expect, beforeEach } from 'vitest';
import {
  ExecutionMode,
  type AiPersistedMessage,
  type AiSessionSummary,
  type AiStorageProvider,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';
import {
  InMemorySessionForkProvider,
  SessionForkService,
} from '../../src/session/session-fork.service';
import {
  InMemorySessionRetentionProvider,
  SessionRetentionService,
} from '../../src/session/session-retention.service';
import { filterWriteToolsForRegenerate } from '../../src/controllers/ai-agent-gateway.controller';

function createInMemoryStorage(): AiStorageProvider {
  const sessions = new Map<string, AiSessionSummary>();
  const messagesBySession = new Map<string, AiPersistedMessage[]>();
  let counter = 1;

  return {
    async createSession(ctx, input) {
      const id = `aisess_${counter++}`;
      const now = new Date().toISOString();
      const s: AiSessionSummary = {
        id,
        tenantId: ctx.tenantId,
        userId: ctx.memberId,
        title: input.title || '新对话',
        model: input.model ?? null,
        systemPrompt: input.systemPrompt ?? null,
        pinned: Boolean(input.pinned),
        status: 'active',
        isArchived: Boolean(input.isArchived),
        lastSeq: 0,
        metadata: input.metadata || {},
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(id, s);
      messagesBySession.set(id, []);
      return s;
    },
    async listSessions(ctx) {
      const items = Array.from(sessions.values()).filter((s) => s.tenantId === ctx.tenantId);
      return { items, total: items.length };
    },
    async getSession(ctx, sessionId) {
      const s = sessions.get(sessionId);
      return s && s.tenantId === ctx.tenantId ? s : null;
    },
    async updateSession(_ctx, sessionId, patch) {
      const s = sessions.get(sessionId);
      if (s) Object.assign(s, patch);
    },
    async deleteSession(_ctx, sessionId) {
      sessions.delete(sessionId);
      messagesBySession.delete(sessionId);
    },
    async upsertMessages(_ctx, sessionId, msgs) {
      const prev = messagesBySession.get(sessionId) || [];
      const map = new Map(prev.map((m) => [m.id, m]));
      for (const m of msgs) map.set(m.id, m);
      messagesBySession.set(
        sessionId,
        Array.from(map.values()).sort((a, b) => a.seq - b.seq),
      );
      return { success: true, affectedRows: msgs.length };
    },
    async listMessages(_ctx, sessionId) {
      return { messages: messagesBySession.get(sessionId) || [] };
    },
  };
}

describe('M25 SessionForkService, SessionRetentionService & Regenerate 防重锁', () => {
  const ctx: AiStorageRequestContext = { tenantId: 't-m25', memberId: 'u-alice' };
  let storage: AiStorageProvider;
  let forkProvider: InMemorySessionForkProvider;
  let forkService: SessionForkService;
  let retentionProvider: InMemorySessionRetentionProvider;
  let retentionService: SessionRetentionService;

  beforeEach(() => {
    storage = createInMemoryStorage();
    forkProvider = new InMemorySessionForkProvider(storage);
    forkService = new SessionForkService(forkProvider, storage);
    retentionProvider = new InMemorySessionRetentionProvider();
    retentionService = new SessionRetentionService(retentionProvider);
  });

  it('1. 6 轮会话在第 3 轮节点分叉，新分支仅保留前 3 轮且与原会话完全隔离，支持多级闭包查询', async () => {
    const rootSession = await storage.createSession(ctx, { title: '季度采购审批分析' });
    const sixRounds: AiPersistedMessage[] = Array.from({ length: 6 }, (_, i) => ({
      id: `msg_${i + 1}`,
      sessionId: rootSession.id,
      tenantId: ctx.tenantId,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `第 ${i + 1} 条消息`,
      parts: [{ type: 'text', text: `第 ${i + 1} 条消息` }],
      stepIndex: 0,
      seq: i + 1,
      version: 1,
    }));
    await storage.upsertMessages(ctx, rootSession.id, sixRounds);

    // 在第 3 条消息节点分叉
    const fork1 = await forkService.forkSession(ctx, rootSession.id, {
      messageId: 'msg_3',
      title: '假设驳回方案分支',
    });
    expect(fork1.clonedMessageCount).toBe(3);
    expect(fork1.newSession.forkedFromId).toBe(rootSession.id);
    expect(fork1.newSession.forkedFromMessageId).toBe('msg_3');

    // 在新分支追加提问，验证原会话 6 条消息完全不受影响
    const branch1MsgsBefore = (await storage.listMessages(ctx, fork1.newSession.id)).messages;
    expect(branch1MsgsBefore).toHaveLength(3);
    await storage.upsertMessages(ctx, fork1.newSession.id, [
      {
        id: 'msg_branch_extra',
        sessionId: fork1.newSession.id,
        tenantId: ctx.tenantId,
        role: 'user',
        content: '新分支独立追问',
        parts: [],
        stepIndex: 0,
        seq: 4,
        version: 1,
      },
    ]);

    const rootMsgsAfter = (await storage.listMessages(ctx, rootSession.id)).messages;
    expect(rootMsgsAfter).toHaveLength(6);
    expect(rootMsgsAfter[5].content).toBe('第 6 条消息');

    // 再从 branch1 二级分叉，验证闭包表 O(1) 返回整棵树 3 个节点与深度 0/1/2
    const fork2 = await forkService.forkSession(ctx, fork1.newSession.id, {
      messageId: branch1MsgsBefore[1].id,
      title: '二级子分支',
    });
    const tree = await forkService.listBranches(ctx, fork2.newSession.id);
    expect(tree).toHaveLength(3);
    expect(tree.map((n) => n.depth)).toEqual([0, 1, 2]);
  });

  it('2. 租户留存策略应按 archive/purge 自动清理超期会话，并支持全员审计检索与离职移交', async () => {
    const now = new Date('2026-11-22T00:00:00.000Z').getTime();
    retentionProvider.setClock(() => now);

    const oldDate = new Date(now - 200 * 24 * 60 * 60 * 1000).toISOString();
    const recentDate = new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString();

    retentionProvider.seedSession({
      id: 's_old',
      tenantId: ctx.tenantId,
      userId: 'u-bob',
      title: '200天前的旧审批会话',
      pinned: false,
      status: 'active',
      isArchived: false,
      lastSeq: 2,
      createdAt: oldDate,
      updatedAt: oldDate,
    });
    retentionProvider.seedSession({
      id: 's_recent',
      tenantId: ctx.tenantId,
      userId: 'u-bob',
      title: '近期合同审查会话',
      pinned: false,
      status: 'active',
      isArchived: false,
      lastSeq: 4,
      createdAt: recentDate,
      updatedAt: recentDate,
    });

    // 全员审计检索
    const auditRes = await retentionService.searchTenantSessions(ctx, {
      memberId: 'u-bob',
      keyword: '合同',
    });
    expect(auditRes.total).toBe(1);
    expect(auditRes.items[0].id).toBe('s_recent');

    // 配置 90 天留存自动归档并执行清扫
    await retentionService.upsertPolicy(ctx, { retentionDays: 90, action: 'archive', enabled: true });
    const sweep1 = await retentionService.runRetentionSweep(ctx);
    expect(sweep1.archivedCount).toBe(1);
    expect(retentionProvider.getSeededSession('s_old')?.isArchived).toBe(true);
    expect(retentionProvider.getSeededSession('s_recent')?.isArchived).toBe(false);

    // 离职员工 u-bob 会话一键移交给 u-charlie
    const transfer = await retentionService.transferMemberSessions(ctx, {
      fromMemberId: 'u-bob',
      toMemberId: 'u-charlie',
    });
    expect(transfer.affectedCount).toBe(2);
    expect(retentionProvider.getSeededSession('s_recent')?.userId).toBe('u-charlie');

    // 切换为 purge 物理销毁并再次清扫
    await retentionService.upsertPolicy(ctx, { retentionDays: 90, action: 'purge', enabled: true });
    const sweep2 = await retentionService.runRetentionSweep(ctx);
    expect(sweep2.purgedCount).toBe(1);
    expect(retentionProvider.getSeededSession('s_old')).toBeUndefined();
  });

  it('3. Regenerate 写操作防重过滤器应彻底剔除写工具，仅保留只读自主查询工具', () => {
    const allTools = {
      todo_query: { executionMode: ExecutionMode.AUTONOMOUS },
      approval_auto_write: {
        executionMode: ExecutionMode.AUTONOMOUS,
        writeProtocol: 'idempotent_key',
      },
      approval_transfer: { executionMode: ExecutionMode.HITL_CONFIRM },
      approval_force_terminate: { executionMode: ExecutionMode.HUMAN_ONLY },
      unknown_mutation: {},
    };
    const safeTools = filterWriteToolsForRegenerate(allTools);
    expect(Object.keys(safeTools)).toEqual(['todo_query']);
  });
});
