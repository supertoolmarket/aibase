import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { defineServerTool, defineClientTool } from '../../src/manifest/tool-manifest.builder';
import { BusinessException } from '../../src/exceptions/business-exception';
import { ErrorCode } from '../../src/enums/error-code';

describe('tool-manifest-loop (TM-01)', () => {
  it('TM-01: defineServerTool 与 defineClientTool 循环控制字段校验与合法值保留', () => {
    const serverTool = defineServerTool({
      name: 'approve_task',
      label: '审批任务',
      description: '审批当前指定流程任务',
      parameters: z.object({ taskId: z.string() }),
      outputSchema: z.object({ success: z.boolean() }),
      terminal: true,
      executionTimeoutMs: 5000,
      execute: async () => ({ success: true }),
    });

    expect(serverTool.terminal).toBe(true);
    expect(serverTool.executionTimeoutMs).toBe(5000);

    const clientTool = defineClientTool({
      name: 'open_modal',
      label: '打开弹窗',
      description: '在前端展示确认弹窗',
      parameters: z.object({ modalId: z.string() }),
      outputSchema: z.void(),
      terminal: false,
      executionTimeoutMs: 10000,
    });

    expect(clientTool.terminal).toBe(false);
    expect(clientTool.executionTimeoutMs).toBe(10000);
  });

  it('TM-01-edge: 非布尔 terminal 或非正数/无限大 executionTimeoutMs 抛出异常', () => {
    expect(() =>
      defineServerTool({
        name: 'bad_terminal',
        label: '非法终端',
        description: '测试非法 terminal',
        parameters: z.object({}),
        outputSchema: z.void(),
        terminal: 'true' as any,
        execute: async () => {},
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'bad_timeout_negative',
        label: '负数超时',
        description: '测试负数超时',
        parameters: z.object({}),
        outputSchema: z.void(),
        executionTimeoutMs: -100,
        execute: async () => {},
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'bad_timeout_zero',
        label: '零超时',
        description: '测试零超时',
        parameters: z.object({}),
        outputSchema: z.void(),
        executionTimeoutMs: 0,
        execute: async () => {},
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'bad_timeout_infinity',
        label: '无穷超时',
        description: '测试无穷超时',
        parameters: z.object({}),
        outputSchema: z.void(),
        executionTimeoutMs: Infinity,
        execute: async () => {},
      }),
    ).toThrow(BusinessException);
  });
});
