import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  defineServerTool,
  defineClientTool,
  isServerTool,
  isClientTool,
} from '../../src/manifest/tool-manifest.builder';
import { ExecutionMode } from '../../src/enums/execution-mode';
import { ErrorCode } from '../../src/enums/error-code';
import { BusinessException } from '../../src/exceptions/business-exception';

describe('ToolManifest Builder Validation (UT-M06-CORE-02)', () => {
  it('defineServerTool 传入合法双 ZodSchema 应成功构建且默认赋予 AUTONOMOUS 模式', () => {
    const tool = defineServerTool({
      name: 'todo_query',
      label: '查询待办任务',
      description: '查询当前用户在工作流引擎的待办审批列表',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({ page: z.number().default(1) }),
      outputSchema: z.object({ total: z.number(), items: z.array(z.any()) }),
      execute: async () => ({ total: 0, items: [] }),
    });

    expect(tool.target).toBe('server');
    expect(tool.executionMode).toBe(ExecutionMode.AUTONOMOUS);
    expect(isServerTool(tool)).toBe(true);
    expect(isClientTool(tool)).toBe(false);
  });

  it('defineClientTool 传入合法契约应成功构建且默认 AUTONOMOUS，支持显式 ExecutionMode 覆盖', () => {
    const defaultClientTool = defineClientTool({
      name: 'client_table_default',
      label: '默认表格工具',
      description: '验证默认执行模式',
      parameters: z.object({ keyword: z.string() }),
      outputSchema: z.object({ filtered: z.boolean() }),
    });
    expect(defaultClientTool.executionMode).toBe(ExecutionMode.AUTONOMOUS);

    const tool = defineClientTool({
      name: 'client_table_filter',
      label: '表格过滤',
      description: '在前端筛选列表',
      executionMode: ExecutionMode.HITL_CONFIRM,
      parameters: z.object({ keyword: z.string() }),
      outputSchema: z.object({ filtered: z.boolean() }),
      execute: async () => ({ filtered: true }),
    });

    expect(tool.target).toBe('client');
    expect(tool.executionMode).toBe(ExecutionMode.HITL_CONFIRM);
    expect(isClientTool(tool)).toBe(true);
    expect(isServerTool(tool)).toBe(false);
  });

  it('省略或传入非 Zod Schema 对象时，构建器应同步抛出结构化契约错误', () => {
    // 1. 缺少 outputSchema
    expect(() =>
      defineServerTool({
        name: 'broken_tool_1',
        label: '缺少输出契约',
        description: '缺少 outputSchema',
        parameters: z.object({ id: z.string() }),
        outputSchema: undefined as unknown as z.ZodTypeAny,
        execute: async () => ({}),
      }),
    ).toThrow(BusinessException);

    // 2. parameters 为普通对象而非 Zod Schema
    try {
      defineServerTool({
        name: 'broken_tool_2',
        label: '非Zod输入',
        description: 'parameters 为普通对象',
        parameters: { type: 'object' } as unknown as z.ZodTypeAny,
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      });
      expect.unreachable('Should have thrown for non-Zod parameters');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
    }

    // 3. outputSchema 为普通对象而非 Zod Schema
    try {
      defineClientTool({
        name: 'broken_client_1',
        label: '非Zod输出',
        description: 'outputSchema 为普通对象',
        parameters: z.object({ q: z.string() }),
        outputSchema: { ok: true } as unknown as z.ZodTypeAny,
      });
      expect.unreachable('Should have thrown for non-Zod outputSchema');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
    }
  });

  it('拦截非法工具名、空标签/描述、非法执行模式及缺失 execute 函数', () => {
    expect(() =>
      defineServerTool({
        name: 'invalid tool name!',
        label: '非法名',
        description: 'desc',
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: async () => ({}),
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'no_label_tool',
        label: '   ',
        description: 'desc',
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: async () => ({}),
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'no_desc_tool',
        label: '标签',
        description: '',
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: async () => ({}),
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineServerTool({
        name: 'no_exec_tool',
        label: '标签',
        description: 'desc',
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: undefined as any,
      }),
    ).toThrow(BusinessException);

    expect(() =>
      defineClientTool({
        name: 'bad_mode_tool',
        label: '标签',
        description: 'desc',
        executionMode: 'magic_mode' as ExecutionMode,
        parameters: z.object({}),
        outputSchema: z.object({}),
      }),
    ).toThrow(BusinessException);

    // 非对象入参
    expect(() => defineServerTool(null as any)).toThrow(BusinessException);

    // 客户端工具提供非函数的 execute
    expect(() =>
      defineClientTool({
        name: 'bad_client_exec',
        label: '标签',
        description: 'desc',
        parameters: z.object({}),
        outputSchema: z.object({}),
        execute: 'not_a_function' as any,
      }),
    ).toThrow(BusinessException);
  });

  it('兼容跨包多实例鸭子类型 ZodSchema 并在类型守卫中严格判定空值', () => {
    const duckSchema = { _def: { typeName: 'ZodObject' }, safeParse: () => ({ success: true }) };
    const tool = defineServerTool({
      name: 'duck_zod_tool',
      label: '多实例 Zod 工具',
      description: '验证鸭子类型 Zod Schema 兼容性',
      parameters: duckSchema as any,
      outputSchema: duckSchema as any,
      execute: async () => ({}),
    });

    expect(tool.name).toBe('duck_zod_tool');
    expect(isServerTool(null as any)).toBe(false);
    expect(isClientTool(null as any)).toBe(false);
  });

  it('支持显式声明合法 wireSchema（Zod 或 JSON Schema 对象）并拦截非法 wireSchema', () => {
    const withWire = defineServerTool({
      name: 'wire_pre_tool',
      label: '带 wireSchema 工具',
      description: '支持 defineServerTool 直接声明 wireSchema',
      parameters: z.preprocess((v) => v, z.object({ q: z.string() })),
      wireSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });
    expect(withWire.wireSchema).toEqual({
      type: 'object',
      properties: { q: { type: 'string' } },
      required: ['q'],
    });

    expect(() =>
      defineServerTool({
        name: 'bad_wire_tool',
        label: '非法 wireSchema',
        description: '非法字符串 wireSchema',
        parameters: z.object({ q: z.string() }),
        wireSchema: 'invalid' as any,
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
    ).toThrow(BusinessException);
  });
});
