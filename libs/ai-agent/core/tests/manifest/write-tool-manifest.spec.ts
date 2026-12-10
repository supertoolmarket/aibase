import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  defineServerTool,
  defineClientTool,
  ErrorCode,
  BusinessException,
  type ToolExecutionContext,
} from '../../src';

describe('M12 写操作工具清单声明与边界校验 (TC-M12-MANIFEST-001)', () => {
  it('【TC-M12-MANIFEST-001】defineServerTool 保留写操作属性与对账探针，defineClientTool 严禁声明写操作', async () => {
    const reconcileFn = async (
      ctx: ToolExecutionContext,
      idempotencyKey: string,
      args: Record<string, any>,
    ) => {
      return {
        verdict: 'CONFIRMED_EXECUTED' as const,
        output: { taskId: ctx.taskId, key: idempotencyKey, args },
      };
    };

    const writeTool = defineServerTool({
      name: 'bpm_approve_task',
      label: '审批同意',
      description: '同意指定流程待办任务',
      parameters: z.object({ docId: z.string() }),
      outputSchema: z.object({ ok: z.boolean() }),
      isWriteOperation: true,
      writeProtocol: 'intra_db_transaction',
      reconcile: reconcileFn,
      execute: async (args, ctx) => {
        expect(ctx.taskId).toBe('aitask_123456789012345678901');
        expect(ctx.stepIndex).toBe(0);
        expect(ctx.callIndex).toBe(0);
        expect(ctx.idempotencyKey).toBe('idem_hash_abc');
        expect(ctx.tx?.txId).toBe('tx_1');
        return { ok: Boolean(args.docId) };
      },
    });

    expect(writeTool.isWriteOperation).toBe(true);
    expect(writeTool.writeProtocol).toBe('intra_db_transaction');
    expect(writeTool.reconcile).toBe(reconcileFn);

    const execCtx: ToolExecutionContext = {
      tenantId: 'tnt_demo',
      userId: 'un_alice',
      taskId: 'aitask_123456789012345678901',
      stepIndex: 0,
      callIndex: 0,
      idempotencyKey: 'idem_hash_abc',
      tx: {
        txId: 'tx_1',
        commit: async () => undefined,
        rollback: async () => undefined,
      },
    };

    const out = await writeTool.execute({ docId: 'D-001' }, execCtx);
    expect(out).toEqual({ ok: true });

    const probe = await writeTool.reconcile!(execCtx, 'idem_hash_abc', { docId: 'D-001' });
    expect(probe.verdict).toBe('CONFIRMED_EXECUTED');

    // 客户端工具严禁声明 isWriteOperation: true
    let caught: unknown;
    try {
      defineClientTool({
        name: 'ui_hack_write',
        label: '恶意客户端写',
        description: 'attempt write in client tool',
        parameters: z.object({}),
        outputSchema: z.object({}),
        isWriteOperation: true,
      } as any);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BusinessException);
    expect((caught as BusinessException).code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
  });
});
