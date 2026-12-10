import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { definePageAction } from '../../src/manifest/page-action.interface';
import {
  isPageActionAvailable,
  serializeActiveToolsSnapshot,
  serializePageActionParameters,
  serializePageActionsToTools,
} from '../../src/manifest/page-action-serializer';

describe('PageActionManifest Contract & definePageAction', () => {
  it('正确构建合法的 PageActionManifest', async () => {
    const action = definePageAction({
      name: 'ui_filter_todo',
      label: '筛选待办列表',
      description: '当用户要求筛选特定分类时调用',
      parameters: z.object({
        category: z.string().optional(),
      }),
      execute: async ({ category }) => ({
        success: true,
        message: `筛选为: ${category || '全部'}`,
        viewportDataSummary: { totalRendered: 5, firstItemId: 'inst-001' },
      }),
      visualFeedback: {
        highlightSelector: '.todo-table',
        toastMessage: '已完成筛选',
      },
    });

    expect(action.name).toBe('ui_filter_todo');
    expect(action.label).toBe('筛选待办列表');
    const result = await action.execute({ category: 'finance' });
    expect(result.success).toBe(true);
    expect(result.viewportDataSummary?.firstItemId).toBe('inst-001');
  });

  it('校验非法名称报错', () => {
    expect(() =>
      definePageAction({
        name: 'invalid name with space',
        label: '非法名称',
        description: '测试',
        parameters: z.object({}),
        execute: () => ({ success: true }),
      }),
    ).toThrow(/invalid/i);

    expect(() =>
      definePageAction({
        name: '',
        label: '空名称',
        description: '测试',
        parameters: z.object({}),
        execute: () => ({ success: true }),
      }),
    ).toThrow(/invalid/i);
  });

  it('校验缺少必要字段报错', () => {
    expect(() =>
      definePageAction({
        name: 'ui_action_1',
        label: '',
        description: '测试',
        parameters: z.object({}),
        execute: () => ({ success: true }),
      }),
    ).toThrow(/non-empty label/);

    expect(() =>
      definePageAction({
        name: 'ui_action_1',
        label: 'Label',
        description: '',
        parameters: z.object({}),
        execute: () => ({ success: true }),
      }),
    ).toThrow(/non-empty description/);

    expect(() =>
      definePageAction({
        name: 'ui_action_1',
        label: 'Label',
        description: 'Desc',
        parameters: null as any,
        execute: () => ({ success: true }),
      }),
    ).toThrow(/valid Zod parameters/);

    expect(() =>
      definePageAction({
        name: 'ui_action_1',
        label: 'Label',
        description: 'Desc',
        parameters: z.object({}),
        execute: null as any,
      }),
    ).toThrow(/provide an execute function/);
  });

  it('支持结构化错误契约以对齐后端 AgentToolCallRecord', async () => {
    const errorAction = definePageAction({
      name: 'ui_unmounted_action',
      label: '已卸载动作',
      description: '测试卸载错误',
      parameters: z.object({}),
      execute: () => ({
        success: false,
        error: 'PAGE_ACTION_UNMOUNTED',
        isError: true,
        errorCode: 4001,
        errorMessage: '目标视口动作已卸载',
        retryable: false,
      }),
    });

    const result = await errorAction.execute({});
    expect(result.success).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.errorCode).toBe(4001);
    expect(result.retryable).toBe(false);
  });

  describe('isPageActionAvailable 动静态可用性判定', () => {
    it('空入参返回 false', () => {
      expect(isPageActionAvailable(null)).toBe(false);
      expect(isPageActionAvailable(undefined)).toBe(false);
    });

    it('未设置 available 属性时默认为 true', () => {
      expect(isPageActionAvailable({ name: 'action' } as any)).toBe(true);
    });

    it('显式 boolean 值准确判定', () => {
      expect(isPageActionAvailable({ name: 'action', available: true } as any)).toBe(true);
      expect(isPageActionAvailable({ name: 'action', available: false } as any)).toBe(false);
    });

    it('动态函数返回值判定及异常兜底', () => {
      expect(isPageActionAvailable({ name: 'action', available: () => true } as any)).toBe(true);
      expect(isPageActionAvailable({ name: 'action', available: () => false } as any)).toBe(false);
      expect(
        isPageActionAvailable({
          name: 'action',
          available: () => {
            throw new Error('error in available');
          },
        } as any)
      ).toBe(false);
    });
  });

  describe('serializeActiveToolsSnapshot 纯 JSON 工具快照序列化', () => {
    it('非数组入参返回空数组', () => {
      expect(serializeActiveToolsSnapshot(undefined)).toEqual([]);
      expect(serializeActiveToolsSnapshot(null as any)).toEqual([]);
    });

    it('自动物理剔除不可用动作并序列化有效动作', () => {
      const actions = [
        null as any,
        { name: '' } as any,
        definePageAction({
          name: 'ui_active_1',
          label: '激活动作1',
          description: '描述1',
          parameters: z.object({ id: z.string() }),
          available: true,
          execute: () => ({ success: true }),
        }),
        {
          name: 'ui_active_2',
          label: '激活动作2',
          description: '',
          parameters: { type: 'object', properties: {} },
          available: () => true,
          execute: () => ({ success: true }),
        } as any,
        {
          name: 'ui_active_3',
          label: '',
          description: '',
          parameters: { type: 'object', properties: {} },
          available: () => true,
          execute: () => ({ success: true }),
        } as any,
        definePageAction({
          name: 'ui_inactive_1',
          label: '未激活动作',
          description: '不可见',
          parameters: z.object({}),
          available: false,
          execute: () => ({ success: true }),
        }),
        definePageAction({
          name: 'ui_inactive_2',
          label: '异常动作',
          description: '抛出异常',
          parameters: z.object({}),
          available: () => {
            throw new Error('eval error');
          },
          execute: () => ({ success: true }),
        }),
      ];

      const snapshot = serializeActiveToolsSnapshot(actions);
      expect(snapshot).toHaveLength(3);
      expect(snapshot[0].name).toBe('ui_active_1');
      expect(snapshot[0].description).toBe('描述1');
      expect(snapshot[0].parameters.type).toBe('object');
      expect(snapshot[1].name).toBe('ui_active_2');
      expect(snapshot[1].description).toBe('激活动作2');
      expect(snapshot[2].name).toBe('ui_active_3');
      expect(snapshot[2].description).toBe('ui_active_3');
    });
  });

  describe('serializePageActionsToTools & serializePageActionParameters', () => {
    it('正确将 Zod Schema 序列化为规范 JSON Schema', () => {
      const zodSchema = z.object({
        category: z.string().describe('业务分类'),
        count: z.number().optional(),
      });
      const jsonSchema = serializePageActionParameters(zodSchema);
      expect(jsonSchema.type).toBe('object');
      expect(jsonSchema.properties.category.type).toBe('string');
      expect(jsonSchema.properties.category.description).toBe('业务分类');
      expect(jsonSchema.$schema).toBeUndefined();
    });

    it('对纯 JSON Schema 对象直接透传', () => {
      const rawSchema = { type: 'object', properties: { id: { type: 'string' } } };
      const res = serializePageActionParameters(rawSchema);
      expect(res).toBe(rawSchema);
    });

    it('将 PageActionManifest 数组转换为 tools 结构并合并已有 tools（物理剔除不可用）', () => {
      const actions = [
        definePageAction({
          name: 'ui_filter_todo',
          label: '筛选待办',
          description: '筛选待办表格',
          parameters: z.object({ category: z.string() }),
          available: true,
          execute: () => ({ success: true }),
        }),
        definePageAction({
          name: 'ui_resubmit_batch',
          label: '批量重提',
          description: '批量重提驳回工单',
          parameters: z.object({}),
          available: false,
          execute: () => ({ success: true }),
        }),
      ];

      const merged = serializePageActionsToTools(
        actions,
        { existing_tool: { description: '已有工具', parameters: { type: 'object' } } },
        { extra_tool: { description: '额外工具', parameters: { type: 'object' } } }
      );

      expect(merged).toBeDefined();
      expect(merged?.existing_tool).toBeDefined();
      expect(merged?.extra_tool).toBeDefined();
      expect(merged?.ui_filter_todo).toBeDefined();
      expect(merged?.ui_filter_todo.description).toBe('筛选待办表格');
      expect(merged?.ui_filter_todo.parameters.type).toBe('object');
      expect(merged?.ui_resubmit_batch).toBeUndefined();
    });

    it('空入参安全兜底', () => {
      expect(serializePageActionParameters(undefined)).toEqual({ type: 'object', properties: {} });
      expect(serializePageActionsToTools(undefined, undefined)).toBeUndefined();
      expect(serializePageActionsToTools([], {})).toBeUndefined();
      expect(
        serializePageActionsToTools([null as any, { name: '' } as any, { name: 'valid' } as any])
      ).toBeDefined();
    });
  });
});
