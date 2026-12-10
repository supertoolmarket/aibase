import { describe, it, expect, vi } from 'vitest';
import type { AiAuditProvider, AiAuditRecord } from '@supertoolmarket/ai-agent-core';
import {
  MAX_AI_AUDIT_SNAPSHOT_BYTES,
  sanitizeAiAuditSnapshot,
} from '../../src/audit/ai-audit-sanitizer';
import { AiAuditService } from '../../src/audit/ai-audit.service';

describe('M14 AiAuditService & 审计脱敏器单测', () => {
  const ctx = { tenantId: 'tnt_demo', memberId: 'un_alice', accountId: 'acc_1' };

  it('1. 敏感键递归脱敏与轻量 PII 掩码，保留业务 Prefixed Base62 ID', () => {
    const input: any = {
      taskId: 'aitask_123456789012345678901',
      apiKey: 'sk-live-secret-key',
      nested: {
        password: 'MyPassword!123',
        actionTicket: 'signed.jwt.ticket',
        phone: '13812345678',
        email: 'alice@example.com',
      },
    };
    input.selfRef = input;

    const sanitized: any = sanitizeAiAuditSnapshot(input);
    expect(sanitized.taskId).toBe('aitask_123456789012345678901');
    expect(sanitized.apiKey).toBe('***');
    expect(sanitized.nested.password).toBe('***');
    expect(sanitized.nested.actionTicket).toBe('***');
    expect(sanitized.nested.phone).toBe('138****5678');
    expect(sanitized.nested.email).toBe('al***@example.com');
    expect(sanitized.selfRef).toBe('[Circular]');
  });

  it('2. 超过 32KB 的大载荷必须安全截断并附带 originalSizeBytes', () => {
    const huge = {
      payload: 'x'.repeat(MAX_AI_AUDIT_SNAPSHOT_BYTES + 4096),
    };
    const truncated: any = sanitizeAiAuditSnapshot(huge);
    expect(truncated._truncated).toBe(true);
    expect(truncated.originalSizeBytes).toBeGreaterThan(MAX_AI_AUDIT_SNAPSHOT_BYTES);
    expect(typeof truncated.preview).toBe('string');
  });

  it('3. AiAuditService 委托写入并生成 aiaud_ 前缀 ID；best-effort 模式容忍写入异常', async () => {
    const appendAuditLog = vi.fn(async (_c, rec): Promise<AiAuditRecord> => ({
      ...rec,
      epochId: 'ep_1',
      seqInEpoch: 1,
      prevHash: '0'.repeat(64),
      entryHash: 'a'.repeat(64),
      createdAt: rec.createdAt!,
    }));
    const provider: AiAuditProvider = { appendAuditLog };
    const service = new AiAuditService(provider);

    const saved = await service.record(ctx, {
      tenantId: ctx.tenantId,
      traceId: 'trace_1',
      eventType: 'tool_call_executed',
      toolName: 'query_bpm',
      inputSnapshot: { token: 'secret_val', days: 2 },
      outputSnapshot: { ok: true },
      outcome: 'SUCCESS',
    });

    expect(saved?.id.startsWith('aiaud_')).toBe(true);
    expect(appendAuditLog.mock.calls[0][1].inputSnapshot.token).toBe('***');

    const failingService = new AiAuditService({
      appendAuditLog: async () => {
        throw new Error('Audit DB unavailable');
      },
    });
    await expect(
      failingService.recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: 'trace_2',
        eventType: 'chat_turn_completed',
        outcome: 'SUCCESS',
      }),
    ).resolves.toBeNull();
  });
});
