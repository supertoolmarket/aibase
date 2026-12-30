import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, ExecutionMode, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ProcessStartInputSchema = z.object({
  processKeyOrId: z.string().min(1).describe('Launchable process definition key or ID'),
  title: z.string().optional().describe('Optional custom application title'),
  businessKey: z.string().optional().describe('Optional external business reference key'),
  variables: z
    .record(z.string(), z.any())
    .default({})
    .describe('Start form variable key-value map; userSelect fields accept member ID or unique display name/username'),
});

export const ProcessStartOutputSchema = z.object({
  success: z.boolean().describe('Whether process launch succeeded'),
  processInstanceId: z.string().describe('Created process instance ID'),
  processDefinitionId: z.string().describe('Process definition ID'),
  processDefinitionKey: z.string().describe('Process definition key'),
  processName: z.string().describe('Process definition name'),
  title: z.string().describe('Launched application title'),
  businessStatus: z.string().describe('Initial business status'),
  submittedVariables: z.record(z.string(), z.any()).describe('Final merged variables submitted to engine'),
  idempotencyKey: z.string().optional().describe('Ledger idempotency key'),
});

export type ProcessStartInput = z.infer<typeof ProcessStartInputSchema>;
export type ProcessStartOutput = z.infer<typeof ProcessStartOutputSchema>;

@Injectable()
export class ProcessStartToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ProcessStartInput, ProcessStartOutput> {
    return defineServerTool<ProcessStartInput, ProcessStartOutput>({
      name: 'bpmn_start_process',
      label: '发起审批流程',
      description:
        '【高敏业务写操作 - 需人工二次确认】在收齐流程发起表单全部必填字段后，发起一条真实 BPMN 审批流程实例。调用本工具会暂停任务并弹出确认卡片，由真人在前端核对参数并批准后执行，严禁在用户批准前声称已发起成功。',
      requiredOpCode: BPMN_PERMISSIONS.TASK_APPLY,
      executionMode: ExecutionMode.HITL_CONFIRM,
      isWriteOperation: true,
      writeProtocol: 'external_idempotent_fencing',
      parameters: ProcessStartInputSchema,
      outputSchema: ProcessStartOutputSchema,
      reconcile: async (ctx, idempotencyKey, args) => {
        return this.queryFacade.reconcileStartProcess(ctx, idempotencyKey, args);
      },
      execute: async (args, ctx) => {
        return this.queryFacade.safeStartProcess(args, ctx);
      },
    });
  }
}
