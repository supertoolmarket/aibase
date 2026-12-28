import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, type ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

export const ProcessDesignContextInputSchema = z.object({
  includeMembers: z
    .boolean()
    .optional()
    .describe('Whether to include active tenant members in the directory snapshot (default true).'),
});

export const ProcessDesignContextOutputSchema = z.object({
  categories: z.array(z.object({ code: z.string(), name: z.string() })),
  existingProcesses: z.array(z.object({ code: z.string(), name: z.string() })),
  directory: z.object({
    roles: z.array(z.object({ id: z.string(), code: z.string().optional(), name: z.string() })),
    groups: z.array(z.object({ id: z.string(), code: z.string().optional(), name: z.string() })),
    departments: z.array(z.object({ id: z.string(), name: z.string() })),
    members: z.array(z.object({ id: z.string(), name: z.string(), username: z.string().optional() })),
  }),
  supportedComponents: z.array(z.any()),
  supportedApproverTypes: z.array(z.any()),
});

export type ProcessDesignContextInput = z.infer<typeof ProcessDesignContextInputSchema>;

@Injectable()
export class ProcessDesignContextToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ProcessDesignContextInput, Record<string, unknown>> {
    return defineServerTool<ProcessDesignContextInput, Record<string, unknown>>({
      name: 'bpmn_get_design_context',
      label: '查询流程设计上下文',
      description:
        'Read tenant workflow design context before calling bpmn_design_process: process categories, existing process codes, roles, user groups, departments, members, and supported custom form component capabilities (userSelect, deptSelect, filepicker, etc.).',
      requiredOpCode: BPMN_PERMISSIONS.MODEL_MANAGE,
      parameters: ProcessDesignContextInputSchema,
      outputSchema: ProcessDesignContextOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeGetDesignContext(args, ctx);
      },
    });
  }
}
