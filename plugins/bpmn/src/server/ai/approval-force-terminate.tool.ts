import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  BusinessException,
  defineServerTool,
  ErrorCode,
  ExecutionMode,
  type ServerToolManifest,
} from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';

export const ApprovalForceTerminateInputSchema = z.object({
  processInstanceId: z.string().min(1).describe('需要强制终止的流程实例 ID'),
  reason: z.string().min(1).describe('强制终止操作原因'),
});

export const ApprovalForceTerminateOutputSchema = z.object({
  blocked: z.boolean(),
});

export type ApprovalForceTerminateInput = z.infer<typeof ApprovalForceTerminateInputSchema>;
export type ApprovalForceTerminateOutput = z.infer<typeof ApprovalForceTerminateOutputSchema>;

@Injectable()
export class ApprovalForceTerminateToolProvider {
  getManifest(): ServerToolManifest<
    ApprovalForceTerminateInput,
    ApprovalForceTerminateOutput
  > {
    return defineServerTool<ApprovalForceTerminateInput, ApprovalForceTerminateOutput>({
      name: 'approval_force_terminate',
      label: '强制终止流程（仅限人工）',
      description:
        '【仅限人工操作】强制终止正在运行中的流程实例。该工具仅供系统注册表登记并裁剪隔离，严禁 AI 调用。',
      requiredOpCode: BPMN_PERMISSIONS.PROCESS_MONITOR,
      executionMode: ExecutionMode.HUMAN_ONLY,
      parameters: ApprovalForceTerminateInputSchema,
      outputSchema: ApprovalForceTerminateOutputSchema,
      execute: async () => {
        throw new BusinessException(
          ErrorCode.AI_HUMAN_ONLY_ACTION,
          '强制终止流程属于仅限人工操作的高危治理动作，请前往【流程运维监控 (/bpmn/monitor)】人工完成操作。',
        );
      },
    });
  }
}
