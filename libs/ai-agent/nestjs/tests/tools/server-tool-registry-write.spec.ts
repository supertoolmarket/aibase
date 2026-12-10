import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  defineServerTool,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import {
  ServerToolRegistry,
  TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
} from '../../src/tools/server-tool.registry';
import { IdempotencyService } from '../../src/task/idempotency.service';

describe('M12 ServerToolRegistry 写工具注册强校验与全入口拦截 (TC-M12-TOOL-001 ~ 002)', () => {
  let registry: ServerToolRegistry;
  let mockIdempotencyService: { executeWithIdempotencyLedger: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockIdempotencyService = {
      executeWithIdempotencyLedger: vi.fn(async (_ctx, _taskId, _step, _call, _manifest, _args, executor) => {
        return executor('idem_key_mock', {
          txId: 'tx_mock_1',
          commit: vi.fn(),
          rollback: vi.fn(),
        });
      }),
    };
    registry = new ServerToolRegistry(mockIdempotencyService as unknown as IdempotencyService);
  });

  describe('【TC-M12-TOOL-001】ServerToolRegistry.registerTool 写工具注册期 Fail-Fast 强校验', () => {
    it('缺失 writeProtocol、非法 writeProtocol 或缺失 reconcile 探针均同步阻断注册', () => {
      // 场景 A: isWriteOperation: true 但未声明 writeProtocol
      expect(() =>
        registry.registerTool(
          defineServerTool({
            name: 'write_no_proto',
            label: '缺协议写工具',
            description: 'missing protocol',
            parameters: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            isWriteOperation: true,
            reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
            execute: async () => ({ ok: true }),
          }),
        ),
      ).toThrowError(BusinessException);
      expect(registry.getTool('write_no_proto')).toBeUndefined();

      // 场景 B: writeProtocol 为非法枚举值
      let caughtB: any;
      try {
        registry.registerTool(
          defineServerTool({
            name: 'write_bad_proto',
            label: '非法协议写工具',
            description: 'bad protocol',
            parameters: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            isWriteOperation: true,
            writeProtocol: 'invalid_proto' as any,
            reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
            execute: async () => ({ ok: true }),
          }),
        );
      } catch (e) {
        caughtB = e;
      }
      expect(caughtB).toBeInstanceOf(BusinessException);
      expect(caughtB.code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
      expect(registry.getTool('write_bad_proto')).toBeUndefined();

      // 场景 C: 缺失 reconcile 探针函数
      let caughtC: any;
      try {
        registry.registerTool(
          defineServerTool({
            name: 'write_no_reconcile',
            label: '缺探针写工具',
            description: 'missing reconcile',
            parameters: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            isWriteOperation: true,
            writeProtocol: 'external_idempotent_fencing',
            execute: async () => ({ ok: true }),
          }),
        );
      } catch (e) {
        caughtC = e;
      }
      expect(caughtC).toBeInstanceOf(BusinessException);
      expect(caughtC.code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
      expect(registry.getTool('write_no_reconcile')).toBeUndefined();

      // 场景 D: 只读工具无需 writeProtocol 与 reconcile
      registry.registerTool(
        defineServerTool({
          name: 'read_only_tool',
          label: '只读查询',
          description: 'read only',
          parameters: z.object({ q: z.string() }),
          outputSchema: z.object({ total: z.number() }),
          isWriteOperation: false,
          execute: async () => ({ total: 5 }),
        }),
      );
      expect(registry.getTool('read_only_tool')).toBeDefined();

      // 场景 E: 完整合法写工具成功注册
      registry.registerTool(
        defineServerTool({
          name: 'valid_write_tool',
          label: '合法写工具',
          description: 'valid write',
          parameters: z.object({ docId: z.string() }),
          outputSchema: z.object({ approved: z.boolean() }),
          isWriteOperation: true,
          writeProtocol: 'intra_db_transaction',
          reconcile: async () => ({ verdict: 'CONFIRMED_EXECUTED', output: { approved: true } }),
          execute: async () => ({ approved: true }),
        }),
      );
      expect(registry.getTool('valid_write_tool')).toBeDefined();
    });
  });

  describe('【TC-M12-TOOL-002】写工具三条运行入口统一接入 IdempotencyService 与 Zod 归一化后键计算', () => {
    it('三条入口均经 IdempotencyService 包装且收到完整幂等键与 tx，只读工具不触发', async () => {
      const executeSpy = vi.fn(async (args: any, ctx: ToolExecutionContext) => ({
        orderId: args.orderId,
        amount: args.amount,
        priority: args.priority,
        idempotencyKey: ctx.idempotencyKey,
        txId: ctx.tx?.txId,
      }));

      registry.registerTool(
        defineServerTool({
          name: 'bpm_approve_task',
          label: '审批通过',
          description: '审批通过单据',
          parameters: z.object({
            orderId: z.string(),
            amount: z.coerce.number(),
            priority: z.string().default('normal'),
          }),
          outputSchema: z.object({
            orderId: z.string(),
            amount: z.number(),
            priority: z.string(),
            idempotencyKey: z.string().optional(),
            txId: z.string().optional(),
          }) as z.ZodType<any>,
          isWriteOperation: true,
          writeProtocol: 'intra_db_transaction',
          reconcile: async () => ({ verdict: 'CONFIRMED_NOT_EXECUTED' }),
          execute: executeSpy,
        }),
      );

      registry.registerTool(
        defineServerTool({
          name: 'bpm_query_task',
          label: '查询任务',
          description: '只读查询',
          parameters: z.object({ id: z.string() }),
          outputSchema: z.object({ id: z.string() }),
          execute: async (args) => ({ id: args.id }),
        }),
      );

      const baseCtx: ToolExecutionContext = {
        tenantId: 'tnt_demo',
        userId: 'un_alice',
        taskId: 'aitask_123456789012345678901',
        stepIndex: 0,
      };

      // 入口 1: toAiSdkTools
      const aiTools = registry.toAiSdkTools(baseCtx);
      const res1 = await aiTools.bpm_approve_task.execute({
        orderId: 'ORD-1',
        amount: 100,
        priority: 'normal',
      });
      expect(res1.idempotencyKey).toBe('idem_key_mock');
      expect(res1.txId).toBe('tx_mock_1');

      // 入口 2: executePreValidatedTool
      const res2 = await registry.executePreValidatedTool(
        'bpm_approve_task',
        { orderId: 'ORD-1', amount: 100, priority: 'normal' },
        { ...baseCtx, callIndex: 1 },
        TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
      );
      expect(res2.idempotencyKey).toBe('idem_key_mock');
      expect(res2.txId).toBe('tx_mock_1');

      // 入口 3: executeTool 两次形态不同但经 Zod parseAsync 归一化等价的入参
      await registry.executeTool(
        'bpm_approve_task',
        { orderId: 'ORD-1', amount: '100', extraNoise: true },
        baseCtx,
      );
      await registry.executeTool(
        'bpm_approve_task',
        { amount: 100, orderId: 'ORD-1' },
        baseCtx,
      );

      expect(mockIdempotencyService.executeWithIdempotencyLedger).toHaveBeenCalledTimes(4);
      const callArgs3 = mockIdempotencyService.executeWithIdempotencyLedger.mock.calls[2][5];
      const callArgs4 = mockIdempotencyService.executeWithIdempotencyLedger.mock.calls[3][5];
      expect(callArgs3).toEqual({ orderId: 'ORD-1', amount: 100, priority: 'normal' });
      expect(callArgs4).toEqual({ orderId: 'ORD-1', amount: 100, priority: 'normal' });

      // 只读工具不触发 IdempotencyService
      const readRes = await registry.executeTool('bpm_query_task', { id: 'T-1' }, baseCtx);
      expect(readRes).toEqual({ id: 'T-1' });
      expect(mockIdempotencyService.executeWithIdempotencyLedger).toHaveBeenCalledTimes(4);
    });
  });
});
