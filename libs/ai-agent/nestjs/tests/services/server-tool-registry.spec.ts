import { describe, it, expect, beforeEach, vi } from 'vitest';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  defineServerTool,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';

describe('ServerToolRegistry Security & Translator Tests (UT-M06-REG-01 ~ REG-08)', () => {
  let registry: ServerToolRegistry;

  const baseCtx: ToolExecutionContext = {
    tenantId: 'tenant_demo',
    userId: 'user_01',
    userName: '张三',
    permissions: ['op:approval:todo'],
    locale: 'zh-CN',
  };

  beforeEach(() => {
    registry = new ServerToolRegistry();
  });

  it('UT-M06-REG-01: 支持单工具/批量注册与检索，重复注册同名工具正确覆盖并校验非法定义', () => {
    const todoTool = defineServerTool({
      name: 'todo_query',
      label: '查询待办',
      description: '查询待办列表',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({ page: z.number().default(1) }),
      outputSchema: z.object({ total: z.number() }),
      execute: async () => ({ total: 1 }),
    });

    const v2TodoTool = defineServerTool({
      name: 'todo_query',
      label: '查询待办 v2',
      description: '查询待办列表 v2',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({ page: z.number().default(1) }),
      outputSchema: z.object({ total: z.number() }),
      execute: async () => ({ total: 2 }),
    });

    const pingTool = defineServerTool({
      name: 'system_ping',
      label: '健康探测',
      description: '探测服务连通性',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });

    registry.registerTool(todoTool);
    expect(registry.getTool('todo_query')?.label).toBe('查询待办');

    registry.registerTools([v2TodoTool, pingTool]);
    expect(registry.getAllTools()).toHaveLength(2);
    expect(registry.getTool('todo_query')?.label).toBe('查询待办 v2');

    expect(() =>
      registry.registerTool({ name: 'bad name!' } as any),
    ).toThrowError(BusinessException);
  });

  it('UT-M06-REG-02: 客户端上报与服务端已有工具同名时，立即抛出 AI_TOOL_NAME_CONFLICT 阻断', () => {
    const serverTool = defineServerTool({
      name: 'todo_query',
      label: '查询待办',
      description: '服务端待办查询工具',
      parameters: z.object({}),
      outputSchema: z.object({ total: z.number() }),
      execute: async () => ({ total: 0 }),
    });
    registry.registerTool(serverTool);

    // 正常非冲突客户端工具放行
    expect(() =>
      registry.assertNoClientToolConflicts({ client_ui_filter: { parameters: {} } }),
    ).not.toThrow();

    // 同名冲突客户端工具强硬阻断
    try {
      registry.assertNoClientToolConflicts({
        todo_query: { description: '伪造服务端工具', parameters: {} },
      });
      expect.unreachable('Should throw AI_TOOL_NAME_CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).code).toBe(ErrorCode.AI_TOOL_NAME_CONFLICT);
    }
  });

  it('UT-M06-REG-03: 操作授权码第一道过滤与视口菜单过滤，无权工具绝对不向模型暴露', () => {
    const todoTool = defineServerTool({
      name: 'todo_query',
      label: '待办查询',
      description: '查询待办',
      requiredOpCode: 'op:approval:todo',
      menuCode: 'approval_todo',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });

    const adminTool = defineServerTool({
      name: 'system_admin_reset',
      label: '系统重置',
      description: '高危管理员工具',
      requiredOpCode: 'op:system:admin',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });

    registry.registerTools([todoTool, adminTool]);

    // 仅拥有 op:approval:todo 权限且位于匹配菜单下
    const tools = registry.toAiSdkTools({
      ...baseCtx,
      menuCode: 'approval_todo',
      permissions: ['op:approval:todo'],
    });
    expect(Object.keys(tools)).toEqual(['todo_query']);
    expect(tools['system_admin_reset']).toBeUndefined();

    // 若携带未精准授权的域通配符 'op:approval:*'，绝不放行精确权限校验
    const wildcardAttempt = registry.toAiSdkTools({
      ...baseCtx,
      permissions: ['op:approval:*'],
    });
    expect(Object.keys(wildcardAttempt)).toEqual([]);

    // 视口菜单切换为其他页面，绑定了 menuCode 的工具自动裁剪隐身
    const otherMenuTools = registry.toAiSdkTools({
      ...baseCtx,
      menuCode: 'dashboard_overview',
      permissions: ['op:approval:todo'],
    });
    expect(Object.keys(otherMenuTools)).toEqual([]);
  });

  it('UT-M06-REG-04: 物理执行第二道权限与身份拦截，匿名或越权直接抛出对应业务异常', async () => {
    const secureTool = defineServerTool({
      name: 'todo_query',
      label: '查询待办',
      description: '受保护待办工具',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({}),
      outputSchema: z.object({ count: z.number() }),
      execute: async () => ({ count: 5 }),
    });
    registry.registerTool(secureTool);

    // 1. 直接调用 executeTool 但缺少权限码
    await expect(
      registry.executeTool('todo_query', {}, { tenantId: 't1', userId: 'u1', permissions: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });

    // 2. 绕过权限后动态撤销 ctx.permissions 再执行转译工具 execute 回调
    const dynamicCtx: ToolExecutionContext = {
      tenantId: 't1',
      userId: 'u1',
      permissions: ['op:approval:todo'],
    };
    const sdkTools = registry.toAiSdkTools(dynamicCtx);
    dynamicCtx.permissions = [];
    await expect(sdkTools.todo_query.execute({})).rejects.toMatchObject({
      code: ErrorCode.AI_PERMISSION_DENIED,
    });

    // 3. 匿名态（缺失 tenantId / userId）绝不放行
    await expect(
      registry.executeTool('todo_query', {}, { permissions: ['op:approval:todo'] }),
    ).rejects.toMatchObject({ code: ErrorCode.UNAUTHORIZED });
  });

  it('UT-M06-REG-05: toAiSdkTools(ctx) 正向转译与执行，出入参双 Zod 校验通过后返回', async () => {
    const mockExec = vi.fn(async (args: { page: number }) => ({
      total: 1,
      page: args.page,
      items: [{ taskId: 'task_100' }],
    }));

    const tool = defineServerTool({
      name: 'todo_query',
      label: '查询待办',
      description: '查询待办任务',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({ page: z.number().int().min(1).default(1) }),
      outputSchema: z.object({
        total: z.number(),
        page: z.number(),
        items: z.array(z.object({ taskId: z.string() })),
      }),
      execute: mockExec,
    });
    registry.registerTool(tool);

    const sdkTools = registry.toAiSdkTools(baseCtx);
    expect(sdkTools.todo_query).toBeDefined();
    expect(sdkTools.todo_query.description).toContain('查询待办');

    const res = await sdkTools.todo_query.execute({ page: 2 });
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      total: 1,
      page: 2,
      items: [{ taskId: 'task_100' }],
    });
  });

  it('UT-M06-REG-06: 输出脏数据防御拦截，execute 返回残缺/非法数据抛出 AI_TOOL_OUTPUT_VALIDATION_FAILED', async () => {
    const dirtyTool = defineServerTool({
      name: 'dirty_output_tool',
      label: '脏数据工具',
      description: '返回损坏结构',
      parameters: z.object({}),
      outputSchema: z.object({
        taskId: z.string(),
        amount: z.number(),
      }),
      // 故意缺失必填字段 taskId 且类型错误
      execute: async () => ({ amount: 'not_a_number' }) as any,
    });
    registry.registerTool(dirtyTool);

    const sdkTools = registry.toAiSdkTools(baseCtx);
    await expect(sdkTools.dirty_output_tool.execute({})).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED,
    });
  });

  it('UT-M06-REG-07: 工具执行底层异常统一包装为 AI_TOOL_EXECUTION_FAILED，业务异常原样透传', async () => {
    const failingTool = defineServerTool({
      name: 'db_crash_tool',
      label: '故障工具',
      description: '模拟底座连接失败',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => {
        throw new Error('PG ECONNREFUSED');
      },
    });
    const bizErrTool = defineServerTool({
      name: 'not_found_tool',
      label: '缺失工具',
      description: '模拟抛出 NOT_FOUND',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => {
        throw new BusinessException(ErrorCode.NOT_FOUND, 'Record not found');
      },
    });

    registry.registerTools([failingTool, bizErrTool]);
    const sdkTools = registry.toAiSdkTools(baseCtx);

    await expect(sdkTools.db_crash_tool.execute({})).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_EXECUTION_FAILED,
    });
    await expect(sdkTools.not_found_tool.execute({})).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('UT-M06-REG-08: executionMode 排他安全门禁，human_only 彻底剔除不暴露，hitl_confirm 禁止静默降级', async () => {
    const hitlExec = vi.fn(async () => ({ approved: true }));
    const humanOnlyExec = vi.fn(async () => ({ signed: true }));

    const hitlTool = defineServerTool({
      name: 'approve_payment_hitl',
      label: '付款确认审批',
      description: '需人在回路二次确认',
      executionMode: ExecutionMode.HITL_CONFIRM,
      parameters: z.object({}),
      outputSchema: z.object({ approved: z.boolean() }),
      execute: hitlExec,
    });

    const humanOnlyTool = defineServerTool({
      name: 'human_only_seal',
      label: '董事长实体用印',
      description: '仅限人工操作，模型绝对不可见',
      executionMode: ExecutionMode.HUMAN_ONLY,
      parameters: z.object({}),
      outputSchema: z.object({ signed: z.boolean() }),
      execute: humanOnlyExec,
    });

    registry.registerTools([hitlTool, humanOnlyTool]);

    const sdkTools = registry.toAiSdkTools(baseCtx);
    // human_only 从工具字典中彻底剔除（key 不存在），避免前端误认成客户端工具执行
    expect(Object.prototype.hasOwnProperty.call(sdkTools, 'human_only_seal')).toBe(false);
    expect(sdkTools['human_only_seal']).toBeUndefined();

    // hitl_confirm 工具绝不可静默自动执行，无有效 actionTicket 调用即抛出 AI_HUMAN_CONFIRMATION_REQUIRED (10005)
    expect(sdkTools['approve_payment_hitl']).toBeDefined();
    await expect(sdkTools['approve_payment_hitl'].execute({})).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });
    expect(hitlExec).not.toHaveBeenCalled();

    // 即使直接通过 executeTool 强行调用 human_only 工具，也必须被阻断
    await expect(
      registry.executeTool('human_only_seal', {}, baseCtx),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_ONLY_ACTION,
    });
    expect(humanOnlyExec).not.toHaveBeenCalled();

    // 验证未注册工具调用、入参校验拦截、缺少 execute 的非 ServerTool 拦截与 clear() 清空
    await expect(
      registry.executeTool('missing_tool', {}, baseCtx),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_NOT_FOUND,
    });

    const typedTool = defineServerTool({
      name: 'typed_param_tool',
      label: '强入参工具',
      description: '校验入参失败拦截',
      parameters: z.object({ count: z.number().int().positive() }),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    });
    registry.registerTool(typedTool);

    await expect(
      registry.executeTool('typed_param_tool', { count: -1 }, baseCtx),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_VALIDATION_FAILED,
    });

    expect(() =>
      registry.registerTool(null as any),
    ).toThrowError(BusinessException);

    expect(() =>
      registry.registerTool({ name: 'fake_srv', label: 'l', description: 'd', target: 'client' } as any),
    ).toThrowError(BusinessException);

    // 非 Error 实例抛出、缺失 tenantId 与缺省 permissions 分支覆盖
    const stringThrowTool = defineServerTool({
      name: 'string_throw_tool',
      label: '字符串异常工具',
      description: '抛出字符串',
      parameters: z.object({}),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => {
        throw 'plain_string_failure';
      },
    });
    registry.registerTool(stringThrowTool);

    expect(registry.getToolsForContext({})).toBeDefined();
    await expect(
      registry.executeTool('string_throw_tool', {}, { userId: 'u1' }),
    ).rejects.toMatchObject({ code: ErrorCode.UNAUTHORIZED });
    await expect(
      registry.executeTool('string_throw_tool', {}, { userId: 'u1', tenantId: 't1' }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_EXECUTION_FAILED });

    expect(() => registry.assertNoClientToolConflicts(undefined)).not.toThrow();

    // 验证包含 .transform() 的入参 Schema 在 AI SDK 已解析入口不会二次 parse 失真，且支持实时上下文解析器
    const transformExec = vi.fn(async (args: { limit: number }) => ({ count: args.limit }));
    const transformTool = defineServerTool({
      name: 'transform_param_tool',
      label: '转换参数工具',
      description: '验证仅单次执行 .transform()',
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({ limit: z.string().transform((v) => Number(v)) }),
      outputSchema: z.object({ count: z.number() }),
      execute: transformExec,
    });
    registry.registerTool(transformTool);

    // 直接调用 executeTool 传入原始字符串 -> parseAsync 执行一次转换
    const directRes = await registry.executeTool('transform_param_tool', { limit: '15' }, baseCtx);
    expect(directRes).toEqual({ count: 15 });

    // 经由 toAiSdkTools 转译后 AI SDK 会先完成一次 parse，execute 接收的是已转换后的 number
    let livePerms = ['op:approval:todo'];
    const sdkToolsWithTransform = registry.toAiSdkTools(baseCtx, () => ({
      ...baseCtx,
      permissions: livePerms,
    }));
    const sdkRes = await sdkToolsWithTransform['transform_param_tool'].execute({ limit: 25 });
    expect(sdkRes).toEqual({ count: 25 });

    // 执行期前实时撤权 -> 动态上下文解析器立即拦截
    livePerms = [];
    await expect(
      sdkToolsWithTransform['transform_param_tool'].execute({ limit: 25 }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_PERMISSION_DENIED });

    registry.clear();
    expect(registry.getAllTools()).toHaveLength(0);
  });
});
