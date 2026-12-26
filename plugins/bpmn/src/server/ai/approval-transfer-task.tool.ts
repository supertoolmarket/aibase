import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, ExecutionMode, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ApprovalTransferTaskInputSchema = z.object({
  taskId: z.string().min(1).describe('待办审批任务 ID'),
  targetUserId: z.string().min(1).describe('转办接收人成员 ID (membershipId / userId)'),
  reason: z.string().optional().describe('转办说明备注'),
});

export const ApprovalTransferTaskOutputSchema = z.object({
  success: z.boolean().describe('是否转办成功'),
  taskId: z.string().describe('待办审批任务 ID'),
  targetUserId: z.string().describe('转办接收人成员 ID'),
  reason: z.string().optional().describe('转办说明备注'),
  idempotencyKey: z.string().optional().describe('账本幂等键'),
});

export type ApprovalTransferTaskInput = z.infer<typeof ApprovalTransferTaskInputSchema>;
export type ApprovalTransferTaskOutput = z.infer<typeof ApprovalTransferTaskOutputSchema>;

@Injectable()
export class ApprovalTransferTaskToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ApprovalTransferTaskInput, ApprovalTransferTaskOutput> {
    return defineServerTool<ApprovalTransferTaskInput, ApprovalTransferTaskOutput>({
      name: 'approval_transfer_task',
      label: '转办审批任务',
      description:
        '【高敏业务写操作 - 需人工二次确认】将指定待办审批任务转办给另一位审批成员。调用本工具会暂停任务并弹出确认卡片，由真人在前端核对参数并批准后执行，严禁擅自臆造结果。',
      requiredOpCode: BPMN_PERMISSIONS.TASK_HANDLE,
      executionMode: ExecutionMode.HITL_CONFIRM,
      isWriteOperation: true,
      writeProtocol: 'external_idempotent_fencing',
      parameters: ApprovalTransferTaskInputSchema,
      outputSchema: ApprovalTransferTaskOutputSchema,
      reconcile: async (ctx, idempotencyKey, args) => {
        return this.queryFacade.reconcileTransferTask(ctx, idempotencyKey, args);
      },
      execute: async (args, ctx) => {
        return this.queryFacade.safeTransferTask(args, ctx);
      },
    });
  }
}
