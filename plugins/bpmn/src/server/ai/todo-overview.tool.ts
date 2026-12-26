import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const TodoOverviewInputSchema = z.object({
  lang: z.string().optional().describe('多语言偏好（如 zh-CN, en-US）'),
});

export const TodoOverviewOutputSchema = z.object({
  total: z.number().describe('待办总条数'),
  metrics: z
    .object({
      total: z.number().describe('待办总数'),
      tasks: z.number().describe('待审批任务数'),
      resubmit: z.number().describe('退回待修改数'),
    })
    .describe('待办类型度量指标'),
  categories: z
    .array(
      z.object({
        key: z.string().describe('分类标识，可作为 todo_query 的 category 入参进行精确过滤'),
        name: z.string().describe('分类显示名称'),
        count: z.number().describe('该分类下的待办数量'),
      }),
    )
    .describe('业务分类汇总列表'),
  summaryText: z.string().describe('待办全局文字综述摘要'),
});

export type TodoOverviewInput = z.infer<typeof TodoOverviewInputSchema>;
export type TodoOverviewOutput = z.infer<typeof TodoOverviewOutputSchema>;

@Injectable()
export class TodoOverviewToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<TodoOverviewInput, TodoOverviewOutput> {
    return defineServerTool<TodoOverviewInput, TodoOverviewOutput>({
      name: 'todo_overview',
      label: '查看待办全貌与分类统计',
      description:
        '获取当前登录人待办的全局宏观概览（包括待办总数、待审批任务数、退回待修改数、各业务分类数量分布及文字综述），Token消耗极少。当用户询问“我有哪些待办”、“待办多不多”、“有哪些急需处理的待办”时建议优先调用本工具',
      requiredOpCode: BPMN_PERMISSIONS.TASK_TODO,
      parameters: TodoOverviewInputSchema,
      outputSchema: TodoOverviewOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeTodoOverview(args, ctx);
      },
    });
  }
}
