import { describe, it, expect } from 'vitest';
import {
  STORAGE_PROVIDER_TOKEN,
  type AiStorageProvider,
  type AiPersistedMessage,
  type AiSessionSummary,
  type AiStorageRequestContext,
  type AiUpsertMessagesResult,
} from '../../src';

describe('storage-contracts.spec.ts', () => {
  it('【TC-CORE-001】STORAGE_PROVIDER_TOKEN 为全局独立 Symbol', () => {
    expect(typeof STORAGE_PROVIDER_TOKEN).toBe('symbol');
    expect(STORAGE_PROVIDER_TOKEN.description).toBe('STORAGE_PROVIDER_TOKEN');
  });

  it('【TC-CORE-001】AiPersistedMessage 与 AiSessionSummary 契约结构完整性校验', () => {
    const session: AiSessionSummary = {
      id: 'aisess_123456789012345678901',
      tenantId: 'tnt_demo',
      userId: 'un_alice',
      title: '差旅报销审批对话',
      model: 'deepseek-chat',
      systemPrompt: null,
      pinned: true,
      status: 'active',
      lastSeq: 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    expect(session.id.startsWith('aisess_')).toBe(true);
    expect(session.pinned).toBe(true);

    const message: AiPersistedMessage = {
      id: 'aimsg_123456789012345678901',
      sessionId: session.id,
      tenantId: session.tenantId,
      role: 'assistant',
      content: '您的待办单据如下',
      parts: [
        { type: 'reasoning', text: '正在检索用户待办审批...', details: [{ type: 'signature', signature: 'sig_abc' }] },
        { type: 'text', text: '您的待办单据如下' },
        {
          type: 'tool-invocation',
          toolInvocation: {
            state: 'result',
            toolCallId: 'call_1',
            toolName: 'approval_todo_query',
            args: { status: 'PENDING' },
            result: { count: 3 },
          },
        },
      ],
      stepIndex: 1,
      seq: 2,
      version: 1,
      modelUsage: { promptTokens: 120, completionTokens: 80, totalTokens: 200 },
      finishReason: 'stop',
      exitReason: 'natural_finish',
      isError: false,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };

    expect(message.id.startsWith('aimsg_')).toBe(true);
    expect(message.parts.length).toBe(3);
    expect(message.seq).toBe(2);
    expect(message.version).toBe(1);
    expect(message.exitReason).toBe('natural_finish');
  });

  it('【TC-CORE-001】模拟 AiStorageProvider 实现能满足所有契约签名', async () => {
    const mockProvider: AiStorageProvider = {
      async createSession(ctx, input) {
        return {
          id: 'aisess_test',
          tenantId: ctx.tenantId,
          userId: ctx.memberId,
          title: input.title ?? '新对话',
          pinned: input.pinned ?? false,
          status: 'active',
          lastSeq: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      },
      async listSessions() {
        return { items: [], total: 0 };
      },
      async getSession() {
        return null;
      },
      async updateSession() {},
      async deleteSession() {},
      async upsertMessages(): Promise<AiUpsertMessagesResult> {
        return { success: true, affectedRows: 1 };
      },
      async listMessages() {
        return { messages: [] };
      },
    };

    const ctx: AiStorageRequestContext = {
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      isPlatformOperator: false,
    };

    const res = await mockProvider.createSession(ctx, { title: '测试会话' });
    expect(res.id).toBe('aisess_test');
    expect(res.title).toBe('测试会话');

    const upsertRes = await mockProvider.upsertMessages(ctx, res.id, []);
    expect(upsertRes.success).toBe(true);
    expect(upsertRes.affectedRows).toBe(1);
  });
});
