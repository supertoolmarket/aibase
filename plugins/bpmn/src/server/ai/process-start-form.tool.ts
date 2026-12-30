import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ProcessStartFormInputSchema = z.object({
  processKeyOrId: z.string().min(1).describe('Launchable process definition key or ID'),
});

export const StartFormFieldOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
});

export const StartFormFieldSchema = z.object({
  key: z.string().describe('Form variable key'),
  label: z.string().describe('Human-readable field label'),
  type: z.string().describe('Field type (e.g., string, number, select, userSelect, deptSelect, textarea)'),
  required: z.boolean().describe('Whether the field is required on launch'),
  readOnly: z.boolean().describe('Whether the field is read-only'),
  description: z.string().optional().describe('Field helper description'),
  options: z.array(StartFormFieldOptionSchema).optional().describe('Allowed enum options for select fields'),
  defaultValue: z.any().optional().describe('Resolved default or auto-filled value'),
});

export const ProcessStartFormOutputSchema = z.object({
  procDefId: z.string().describe('Resolved process definition ID'),
  processKey: z.string().describe('Process definition key'),
  processName: z.string().describe('Process display name'),
  description: z.string().optional().describe('Process description'),
  formKey: z.string().nullable().describe('Start formKey'),
  currentDate: z.string().describe('Current server date (YYYY-MM-DD) for relative date calculation'),
  starterProfile: z.object({
    memberId: z.string().optional(),
    name: z.string().optional(),
    primaryDeptId: z.string().optional(),
    primaryDeptName: z.string().optional(),
    directManagerId: z.string().optional(),
  }),
  fields: z.array(StartFormFieldSchema).describe('Start form fields schema'),
  autoFilledDefaults: z.record(z.string(), z.any()).describe('Default values auto-filled by the server on launch'),
});

export type ProcessStartFormInput = z.infer<typeof ProcessStartFormInputSchema>;
export type ProcessStartFormOutput = z.infer<typeof ProcessStartFormOutputSchema>;

@Injectable()
export class ProcessStartFormToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ProcessStartFormInput, ProcessStartFormOutput> {
    return defineServerTool<ProcessStartFormInput, ProcessStartFormOutput>({
      name: 'bpmn_get_process_start_form',
      label: '获取流程发起表单结构',
      description:
        '【数据读取】读取指定可发起流程的启动表单字段、必填约束、下拉选项、当前日期以及服务端可自动填充的默认值（如申请人、部门、直属主管）。发起前必须先调用本工具，仅向用户追问缺失的必填业务字段，不要让用户手填自动填充的系统 ID。',
      requiredOpCode: BPMN_PERMISSIONS.TASK_APPLY,
      parameters: ProcessStartFormInputSchema,
      outputSchema: ProcessStartFormOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeGetProcessStartForm(args, ctx);
      },
    });
  }
}
