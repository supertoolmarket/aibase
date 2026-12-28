import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  ExecutionMode,
  defineServerTool,
  type ServerToolManifest,
} from '@supertoolmarket/ai-agent-core';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';

const I18nMapSchema = z
  .object({
    zh_cn: z.string().optional(),
    en_us: z.string().optional(),
    ja_jp: z.string().optional(),
    zh: z.string().optional(),
    en: z.string().optional(),
    ja: z.string().optional(),
  })
  .optional();

const FieldOptionSchema = z.object({
  value: z.string().min(1).describe('Stable option value stored in workflow variables'),
  label: z.string().min(1).describe('Default display label'),
  labelI18n: I18nMapSchema.describe('Optional localized labels ({ zh, en, ja } or { zh_cn, en_us, ja_jp })'),
});

const BlueprintFieldSchema = z.object({
  key: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
    .describe('Unique variable key (camelCase recommended)'),
  label: z.string().min(1).describe('Default human-readable field label'),
  labelI18n: I18nMapSchema.describe('Localized field labels ({ zh, en, ja })'),
  type: z
    .enum([
      'textfield',
      'textarea',
      'number',
      'select',
      'date',
      'checkbox',
      'userSelect',
      'deptSelect',
      'filepicker',
      'text',
    ])
    .describe('Form component type. Use userSelect/deptSelect for org pickers and filepicker for attachments.'),
  description: z.string().optional().describe('Optional helper or placeholder text'),
  descriptionI18n: I18nMapSchema,
  required: z.boolean().optional().describe('Whether required during launch (or start node)'),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  multiple: z.boolean().optional().describe('Allow multiple selection for userSelect / deptSelect / filepicker'),
  defaultToCurrentUser: z
    .boolean()
    .optional()
    .describe('For userSelect only: auto-fill ${currentUser} on launch'),
  defaultToCurrentDept: z
    .boolean()
    .optional()
    .describe('For deptSelect only: auto-fill ${currentDept} on launch'),
  min: z.number().optional().describe('Minimum numeric value for number fields'),
  max: z.number().optional().describe('Maximum numeric value for number fields'),
  minLength: z.number().optional().describe('Minimum length for textfield / textarea'),
  accept: z.string().optional().describe('Accepted MIME types / extensions for filepicker'),
  options: z.array(FieldOptionSchema).optional().describe('Dropdown options required for select fields'),
  startHidden: z
    .boolean()
    .optional()
    .describe('If true, hide on the start form and expose only on approval steps via editableFields/requiredFields'),
  fullWidth: z.boolean().optional().describe('Force full-row layout instead of 2-column pairing'),
});

const ApproverSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('starter') }),
  z.object({
    type: z.literal('dept_head'),
    scope: z.enum(['primary', 'all']).optional().describe('primary (default) or all departments'),
  }),
  z.object({
    type: z.literal('users'),
    namesOrIds: z
      .array(z.string().min(1))
      .min(1)
      .describe('Prefer exact member IDs from bpmn_get_design_context directory.members (fallback: names/usernames)'),
  }),
  z.object({
    type: z.literal('role'),
    roleNameOrId: z
      .string()
      .min(1)
      .describe('Prefer exact role id from bpmn_get_design_context directory.roles (fallback: role code or name)'),
  }),
  z.object({
    type: z.literal('group'),
    groupNameOrId: z
      .string()
      .min(1)
      .describe('Prefer exact user group id from bpmn_get_design_context directory.groups (fallback: group code or name)'),
  }),
  z.object({
    type: z.literal('form_user_field'),
    fieldKey: z.string().min(1).describe('Key of a userSelect field in the launch form'),
  }),
]);

const BlueprintStepSchema = z.object({
  id: z.string().min(1).describe('Stable step ID (ASCII letters/numbers/_/-)'),
  name: z.string().min(1).describe('Approval step display name'),
  approver: ApproverSchema,
  condition: z
    .string()
    .optional()
    .describe('Optional condition expression without ${}, e.g. "amount > 5000". Generates exclusive gateway + default skip flow.'),
  conditionLabel: z.string().optional().describe('Human-readable label for the conditional branch'),
  allowReject: z.boolean().optional().describe('Allow rejecting this task (default true)'),
  rejectType: z
    .string()
    .optional()
    .describe('Comma-separated reject targets, e.g. "initiator,node,terminate" or "initiator,terminate"'),
  rejectTargets: z.array(z.string()).optional().describe('Upstream step IDs allowed when rejectType includes node'),
  allowTransfer: z.boolean().optional().describe('Allow transferring this task (default true)'),
  editableFields: z.array(z.string()).optional().describe('Field keys editable on this step (others default to readonly)'),
  requiredFields: z.array(z.string()).optional().describe('Field keys required on this step'),
  hiddenFields: z.array(z.string()).optional().describe('Field keys hidden on this step'),
});

export const ProcessDesignInputSchema = z.object({
  mode: z
    .enum(['draft', 'publish'])
    .default('draft')
    .describe('Save as draft (default, safest) or publish immediately to the Launch page'),
  code: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]{1,63}$/)
    .describe('Unique English process key / code (e.g. purchase_request)'),
  name: z.string().min(1).describe('Default display name of the workflow'),
  i18nName: I18nMapSchema.describe('Localized workflow names ({ zh_cn, en_us, ja_jp })'),
  description: z.string().optional().describe('Short description shown in the Launch center'),
  i18nDescription: I18nMapSchema,
  groupCode: z.string().optional().describe('Process category code from bpmn_get_design_context'),
  groupName: z.string().optional().describe('Process category display name'),
  introText: z.string().optional().describe('Optional markdown header banner inside the launch form'),
  introTextI18n: I18nMapSchema,
  fields: z.array(BlueprintFieldSchema).min(1).describe('Launch and approval form fields'),
  steps: z.array(BlueprintStepSchema).min(1).describe('Ordered approval steps'),
  policy: z
    .object({
      allowStarterWithdraw: z.boolean().optional(),
      withdrawTimeLimitMinutes: z.number().int().positive().max(1440).optional(),
      dedupeApprover: z.boolean().optional(),
      visibleInLaunch: z.boolean().optional(),
    })
    .optional(),
});

export const ProcessDesignOutputSchema = z.object({
  success: z.boolean(),
  mode: z.enum(['draft', 'publish']),
  code: z.string(),
  name: z.string(),
  formKey: z.string(),
  stepCount: z.number(),
  fieldCount: z.number(),
  designerPath: z.string(),
  launchPath: z.string().optional(),
  version: z.number().optional(),
});

export type ProcessDesignInput = z.infer<typeof ProcessDesignInputSchema>;

@Injectable()
export class ProcessDesignToolProvider {
  constructor(
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
  ) {}

  getManifest(): ServerToolManifest<ProcessDesignInput, Record<string, unknown>> {
    return defineServerTool<ProcessDesignInput, Record<string, unknown>>({
      name: 'bpmn_design_process',
      label: '配置审批流程',
      description:
        'Compile a structured workflow blueprint (custom FormJS fields like userSelect/deptSelect/filepicker, field permissions matrix, approval steps with org rules or conditional branches, and DI diagram) and persist it as a draft or published approval workflow after human confirmation.',
      requiredOpCode: BPMN_PERMISSIONS.MODEL_MANAGE,
      executionMode: ExecutionMode.HITL_CONFIRM,
      parameters: ProcessDesignInputSchema,
      outputSchema: ProcessDesignOutputSchema,
      execute: async (args, ctx) => {
        return this.queryFacade.safeDesignProcess(args, ctx);
      },
      validateBeforeHitl: async (args, ctx) => {
        const res = await this.queryFacade.safeValidateDesignProcess(args, ctx);
        return {
          valid: res.valid,
          summary: res.summary,
          issues: res.issues,
        };
      },
    });
  }
}
