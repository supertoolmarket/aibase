import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ApprovalDetailInputSchema = z
  .object({
    processInstanceId: z.string().min(1).optional().describe('流程实例 ID（与 taskId 二选一）'),
    taskId: z.string().min(1).optional().describe('审批任务 ID（与 processInstanceId 二选一）'),
  })
  .refine(
    (data) => Boolean((data.processInstanceId && !data.taskId) || (!data.processInstanceId && data.taskId)),
    { message: '必须且只能提供 processInstanceId 或 taskId 其中之一，严禁双 ID 错位' },
  );

export const ApprovalDetailOutputSchema = z.object({
  processInstanceId: z.string().describe('流程实例 ID'),
  processDefinitionKey: z.string().optional().describe('流程定义 Key'),
  title: z.string().describe('申请单标题'),
  starter: z.object({
    userId: z.string().describe('发起人 ID'),
    userName: z.string().optional().describe('发起人姓名'),
  }),
  status: z.string().describe('流程当前状态（如 RUNNING, APPROVED）'),
  formData: z.record(z.string(), z.any()).describe('当前申请单业务表单键值对'),
  timeline: z
    .array(
      z.object({
        activityName: z.string().describe('节点名称'),
        assigneeName: z.string().describe('处理人姓名'),
        action: z.string().describe('审批动作'),
        comment: z.string().optional().describe('审批意见'),
        finishTime: z.string().optional().describe('完成时间'),
      }),
    )
    .describe('历史审批轨迹'),
});

export type ApprovalDetailInput = z.infer<typeof ApprovalDetailInputSchema>;
export type ApprovalDetailOutput = z.infer<typeof ApprovalDetailOutputSchema>;

@Injectable()
export class ApprovalDetailToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ApprovalDetailInput, ApprovalDetailOutput> {
    return defineServerTool<ApprovalDetailInput, ApprovalDetailOutput>({
      name: 'approval_detail',
      label: '查询审批工单详情',
      description:
        '【数据读取】读取指定待办任务或流程实例的业务表单键值对与历史流转记录并在对话中结构化回答。当用户在聊天中询问、查询单据详情、表单字段或流转历史时优先调用。注意：若用户要求在前端界面弹出或打开工单办理抽屉，请调用 ui_open_approval_detail 客户端视口动作，不得调用本工具替代。',
      requiredOpCode: BPMN_PERMISSIONS.TASK_TODO,
      parameters: ApprovalDetailInputSchema,
      outputSchema: ApprovalDetailOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeApplicationDetail(args, ctx);
      },
    });
  }
}
