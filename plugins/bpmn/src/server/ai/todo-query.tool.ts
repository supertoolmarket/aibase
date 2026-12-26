import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const TodoQueryInputSchema = z.object({
  page: z.number().int().min(1).default(1).describe('页码，从 1 开始'),
  pageSize: z.number().int().min(1).max(50).default(10).describe('每页条数，最大 50 条'),
  keyword: z.string().optional().describe('工单标题或单号模糊匹配关键词'),
  category: z
    .string()
    .optional()
    .describe('业务分类过滤（如财务、人事、权限、采购等分类标识，可通过 todo_overview 的 categories[].key 获取）'),
  todoKind: z
    .enum(['task', 'resubmit'])
    .optional()
    .describe('待办类型过滤：task=仅查待审批任务，resubmit=仅查退回待修改申请'),
  compact: z
    .boolean()
    .default(false)
    .describe('是否启用紧凑模式：为 true 时仅返回关键核心字段，单页容纳更多条数以节省上下文 Token'),
  lang: z.string().optional().describe('多语言偏好'),
});

export const TodoQueryOutputSchema = z.object({
  total: z.number().describe('总记录数'),
  page: z.number().describe('当前页码'),
  pageSize: z.number().describe('每页条数'),
  metrics: z
    .object({
      total: z.number(),
      tasks: z.number(),
      resubmit: z.number(),
    })
    .optional()
    .describe('度量指标汇总'),
  categories: z
    .array(
      z.object({
        key: z.string(),
        name: z.string(),
        count: z.number(),
      }),
    )
    .optional()
    .describe('业务分类统计分布'),
  items: z.array(
    z.object({
      todoKind: z
        .enum(['task', 'resubmit'])
        .describe('待办类型：task=待审批任务，resubmit=退回待修改申请（无 taskId，请传 processInstanceId）'),
      taskId: z
        .string()
        .optional()
        .describe('任务唯一标识（仅 todoKind=task 时提供；resubmit 申请请使用 processInstanceId）'),
      taskName: z.string().optional().describe('当前审批节点名称（紧凑模式 compact=true 时缺省）'),
      processInstanceId: z.string().describe('流程实例 ID'),
      processTitle: z.string().describe('审批工单标题'),
      starterName: z.string().describe('发起人姓名'),
      category: z.string().optional().describe('业务分类名称/标识'),
      createTime: z.string().optional().describe('工单创建时间 (ISO 格式，紧凑模式 compact=true 时缺省)'),
      priority: z.string().optional().describe('优先级（紧凑模式 compact=true 时缺省）'),
    }),
  ),
});

export type TodoQueryInput = z.infer<typeof TodoQueryInputSchema>;
export type TodoQueryOutput = z.infer<typeof TodoQueryOutputSchema>;

@Injectable()
export class TodoQueryToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<TodoQueryInput, TodoQueryOutput> {
    return defineServerTool<TodoQueryInput, TodoQueryOutput>({
      name: 'todo_query',
      label: '查询待办审批任务',
      description:
        '查询当前登录员工在工作流引擎中的待办审批任务列表，支持分页、关键词检索、业务分类过滤(category)以及退回待修改过滤(todoKind)',
      requiredOpCode: BPMN_PERMISSIONS.TASK_TODO,
      parameters: TodoQueryInputSchema,
      outputSchema: TodoQueryOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeMyTodo(args, ctx);
      },
    });
  }
}
