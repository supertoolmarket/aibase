import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ProcessListLaunchableInputSchema = z.object({
  groupCode: z.string().optional().describe('Optional process category group code'),
  keyword: z.string().optional().describe('Optional keyword to filter by name, key, description, or category'),
});

export const ProcessLaunchableItemSchema = z.object({
  id: z.string().describe('Process definition ID'),
  key: z.string().describe('Process definition key'),
  name: z.string().describe('Process display name'),
  groupCode: z.string().optional().describe('Category group code'),
  groupName: z.string().optional().describe('Category display name'),
  description: z.string().optional().describe('Process description'),
  startFormKey: z.string().optional().describe('Start node formKey'),
  version: z.number().optional().describe('Default version number'),
});

export const ProcessListLaunchableOutputSchema = z.object({
  total: z.number().describe('Total matched launchable processes'),
  items: z.array(ProcessLaunchableItemSchema).describe('Launchable process list'),
});

export type ProcessListLaunchableInput = z.infer<typeof ProcessListLaunchableInputSchema>;
export type ProcessListLaunchableOutput = z.infer<typeof ProcessListLaunchableOutputSchema>;

@Injectable()
export class ProcessListLaunchableToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ProcessListLaunchableInput, ProcessListLaunchableOutput> {
    return defineServerTool<ProcessListLaunchableInput, ProcessListLaunchableOutput>({
      name: 'bpmn_list_launchable_processes',
      label: '查询可发起流程列表',
      description:
        '【数据读取】查询当前登录用户在当前租户下有权发起的审批流程模板列表。当用户想发起申请/请假/报销但尚未确定流程 key 时，先调用本工具匹配流程模板，再调用 bpmn_get_process_start_form 获取表单字段。',
      requiredOpCode: BPMN_PERMISSIONS.TASK_APPLY,
      parameters: ProcessListLaunchableInputSchema,
      outputSchema: ProcessListLaunchableOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeListLaunchableProcesses(args, ctx);
      },
    });
  }
}
