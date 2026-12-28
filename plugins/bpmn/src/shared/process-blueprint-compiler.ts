/**
 * Shared pure blueprint contract and deterministic compiler for AI-designed BPMN workflows.
 * Used on both server (persistence into IntegratedDraftService / IntegratedPublishService)
 * and client (zero-roundtrip live workflow & FormJS preview inside HITL confirmation cards).
 */

export type BlueprintI18nMap = Partial<
  Record<'zh_cn' | 'en_us' | 'ja_jp' | 'zh' | 'en' | 'ja', string>
>;

export interface BlueprintFieldOption {
  value: string;
  label: string;
  labelI18n?: BlueprintI18nMap;
}

export type BlueprintFieldType =
  | 'textfield'
  | 'textarea'
  | 'number'
  | 'select'
  | 'date'
  | 'checkbox'
  | 'userSelect'
  | 'deptSelect'
  | 'filepicker'
  | 'text';

export interface BlueprintField {
  key: string;
  label: string;
  labelI18n?: BlueprintI18nMap;
  type: BlueprintFieldType;
  description?: string;
  descriptionI18n?: BlueprintI18nMap;
  required?: boolean;
  defaultValue?: string | number | boolean;
  multiple?: boolean;
  defaultToCurrentUser?: boolean;
  defaultToCurrentDept?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  accept?: string;
  options?: BlueprintFieldOption[];
  startHidden?: boolean;
  fullWidth?: boolean;
}

export type BlueprintApprover =
  | { type: 'starter' }
  | { type: 'dept_head'; scope?: 'primary' | 'all' }
  | { type: 'users'; namesOrIds: string[] }
  | { type: 'role'; roleNameOrId: string }
  | { type: 'group'; groupNameOrId: string }
  | { type: 'form_user_field'; fieldKey: string };

export interface BlueprintStep {
  id: string;
  name: string;
  approver: BlueprintApprover;
  condition?: string;
  conditionLabel?: string;
  allowReject?: boolean;
  rejectType?: string;
  rejectTargets?: string[];
  allowTransfer?: boolean;
  editableFields?: string[];
  requiredFields?: string[];
  hiddenFields?: string[];
}

export interface ProcessDesignPolicy {
  allowStarterWithdraw?: boolean;
  withdrawTimeLimitMinutes?: number;
  dedupeApprover?: boolean;
  visibleInLaunch?: boolean;
}

export interface ProcessDesignBlueprint {
  mode?: 'draft' | 'publish';
  code: string;
  name: string;
  i18nName?: BlueprintI18nMap;
  description?: string;
  i18nDescription?: BlueprintI18nMap;
  groupCode?: string;
  groupName?: string;
  introText?: string;
  introTextI18n?: BlueprintI18nMap;
  fields: BlueprintField[];
  steps: BlueprintStep[];
  policy?: ProcessDesignPolicy;
}

export interface ResolvedStepIdentity {
  userIds?: string[];
  roleId?: string;
  groupId?: string;
  displayLabel?: string;
}

export type ResolvedStepIdentities = Record<string, ResolvedStepIdentity>;

export interface NormalizedBlueprintStep extends BlueprintStep {
  id: string;
  allowReject: boolean;
  allowTransfer: boolean;
  rejectType?: string;
  rejectTargets?: string[];
}

export interface CompiledProcessBlueprint {
  mode: 'draft' | 'publish';
  code: string;
  name: string;
  formCode: string;
  formKey: string;
  formSchema: {
    type: 'default';
    id: string;
    schemaVersion: 18;
    components: Array<Record<string, unknown>>;
  };
  permissions: Record<string, Record<string, string>>;
  bpmnXml: string;
  normalizedSteps: NormalizedBlueprintStep[];
  i18nName: Record<string, string> | null;
  i18nDescription: Record<string, string> | null;
  publishDto: {
    code: string;
    name: string;
    i18nName: Record<string, string> | null;
    groupCode?: string;
    groupName?: string;
    description?: string;
    i18nDescription: Record<string, string> | null;
    integrationType: 'studio';
    visibleInLaunch: boolean;
    forms: Array<{
      code: string;
      name: string;
      formKey: string;
      type: 'default';
      schema: Record<string, unknown>;
      permissions: Record<string, Record<string, string>>;
      isMain: true;
    }>;
    bpmnXml: string;
    advanced: {
      allowStarterWithdraw: boolean;
      withdrawTimeLimitMinutes: number;
      dedupeApprover: boolean;
    };
  };
}

export const SUPPORTED_DESIGN_COMPONENTS = [
  {
    type: 'userSelect',
    label: 'Member Picker (Custom)',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'multiple', 'defaultToCurrentUser', 'startHidden'],
    notes: 'Set defaultToCurrentUser=true to auto-fill ${currentUser} on launch.',
  },
  {
    type: 'deptSelect',
    label: 'Department Picker (Custom)',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'multiple', 'defaultToCurrentDept', 'startHidden'],
    notes: 'Set defaultToCurrentDept=true to auto-fill ${currentDept} on launch.',
  },
  {
    type: 'filepicker',
    label: 'File Attachment Picker (Custom)',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'multiple', 'accept', 'startHidden'],
    notes: 'Renders full-width modern file uploader.',
  },
  {
    type: 'textfield',
    label: 'Single-line Text',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'defaultValue', 'startHidden', 'fullWidth'],
  },
  {
    type: 'textarea',
    label: 'Multi-line Textarea',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'minLength', 'defaultValue', 'startHidden'],
  },
  {
    type: 'number',
    label: 'Number Input',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'min', 'max', 'defaultValue', 'startHidden'],
  },
  {
    type: 'select',
    label: 'Dropdown Select',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'defaultValue', 'options', 'startHidden'],
    notes: 'Provide options: [{ value, label, labelI18n }].',
  },
  {
    type: 'date',
    label: 'Date Picker',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'defaultValue', 'startHidden'],
  },
  {
    type: 'checkbox',
    label: 'Checkbox',
    configurableProps: ['key', 'label', 'labelI18n', 'description', 'required', 'defaultValue', 'startHidden'],
  },
  {
    type: 'text',
    label: 'Static Markdown Banner',
    configurableProps: ['key', 'label', 'labelI18n'],
  },
] as const;

export const SUPPORTED_APPROVER_TYPES = [
  { type: 'starter', description: 'Process initiator themselves (admin.starter).' },
  { type: 'dept_head', props: ['scope?: "primary" | "all"'], description: 'Department head(s) of the initiator (admin.starterDeptHeads).' },
  { type: 'users', props: ['namesOrIds: string[]'], description: 'Explicit member names or IDs resolved into admin.users.' },
  { type: 'role', props: ['roleNameOrId: string'], description: 'Tenant role name or ID resolved into admin.role.' },
  { type: 'group', props: ['groupNameOrId: string'], description: 'User group name or ID resolved into admin.group.' },
  { type: 'form_user_field', props: ['fieldKey: string'], description: 'Dynamic approver taken from a userSelect field in the launch form.' },
] as const;

const BPM6_NS = 'http://gocats.io/schema/bpm6';
const DEFAULT_WITHDRAW_LIMIT_MINUTES = 10;

function escAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXmlJsonAttr(obj: Record<string, unknown>): string {
  return escAttr(JSON.stringify(obj));
}

export function sanitizeXmlId(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '');
  if (!cleaned) return fallback;
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

export function toFeishuI18n(map?: BlueprintI18nMap | null): Record<string, string> | null {
  if (!map || typeof map !== 'object') return null;
  const zh = (map.zh_cn ?? map.zh)?.trim();
  const en = (map.en_us ?? map.en)?.trim();
  const ja = (map.ja_jp ?? map.ja)?.trim();
  const out: Record<string, string> = {};
  if (zh) out.zh_cn = zh;
  if (en) out.en_us = en;
  if (ja) out.ja_jp = ja;
  return Object.keys(out).length > 0 ? out : null;
}

export function toFormJsI18n(map?: BlueprintI18nMap | null): Record<string, string> | null {
  if (!map || typeof map !== 'object') return null;
  const zh = (map.zh ?? map.zh_cn)?.trim();
  const en = (map.en ?? map.en_us)?.trim();
  const ja = (map.ja ?? map.ja_jp)?.trim();
  const out: Record<string, string> = {};
  if (zh) out.zh = zh;
  if (en) out.en = en;
  if (ja) out.ja = ja;
  return Object.keys(out).length > 0 ? out : null;
}

function isFullWidthField(field: BlueprintField): boolean {
  return (
    Boolean(field.fullWidth) ||
    field.type === 'text' ||
    field.type === 'textarea' ||
    field.type === 'filepicker'
  );
}

export function compileFormSchema(
  blueprint: ProcessDesignBlueprint,
  formCode: string,
): CompiledProcessBlueprint['formSchema'] {
  const components: Array<Record<string, unknown>> = [];
  let rowIndex = 0;

  if (blueprint.introText?.trim()) {
    rowIndex += 1;
    const textI18n = toFormJsI18n(blueprint.introTextI18n);
    components.push({
      type: 'text',
      id: `Field_intro_${formCode}`,
      text: blueprint.introText.trim(),
      ...(textI18n ? { textI18n } : {}),
      layout: { row: `Row_${rowIndex}` },
    });
  }

  let pendingCompact: BlueprintField[] = [];
  const flushCompactPair = () => {
    if (pendingCompact.length === 0) return;
    rowIndex += 1;
    const rowId = `Row_${rowIndex}`;
    const columns = pendingCompact.length === 2 ? 8 : 16;
    for (const field of pendingCompact) {
      components.push(buildFormComponent(field, rowId, columns));
    }
    pendingCompact = [];
  };

  for (const field of blueprint.fields) {
    if (isFullWidthField(field)) {
      flushCompactPair();
      rowIndex += 1;
      components.push(buildFormComponent(field, `Row_${rowIndex}`, 16));
    } else {
      pendingCompact.push(field);
      if (pendingCompact.length === 2) {
        flushCompactPair();
      }
    }
  }
  flushCompactPair();

  return {
    type: 'default',
    id: formCode,
    schemaVersion: 18,
    components,
  };
}

function buildFormComponent(
  field: BlueprintField,
  rowId: string,
  columns: number,
): Record<string, unknown> {
  const safeKey = sanitizeXmlId(field.key, 'field');
  const id = `Field_${safeKey}`;

  if (field.type === 'text') {
    const textI18n = toFormJsI18n(field.labelI18n);
    return {
      type: 'text',
      id,
      text: field.label,
      ...(textI18n ? { textI18n } : {}),
      layout: { row: rowId },
    };
  }

  const labelI18n = toFormJsI18n(field.labelI18n);
  const descriptionI18n = toFormJsI18n(field.descriptionI18n);
  const validate: Record<string, unknown> = {};
  if (field.required) validate.required = true;
  if (field.type === 'number') {
    if (typeof field.min === 'number') validate.min = field.min;
    if (typeof field.max === 'number') validate.max = field.max;
  }
  if ((field.type === 'textfield' || field.type === 'textarea') && typeof field.minLength === 'number') {
    validate.minLength = field.minLength;
  }

  const comp: Record<string, unknown> = {
    type: field.type === 'date' ? 'datetime' : field.type,
    id,
    key: field.key,
    label: field.label,
    ...(labelI18n ? { labelI18n } : {}),
    ...(field.description ? { description: field.description } : {}),
    ...(descriptionI18n ? { descriptionI18n } : {}),
    layout: { row: rowId, ...(columns < 16 ? { columns } : {}) },
  };

  if (field.type === 'date') {
    comp.subtype = 'date';
  }
  if (field.type === 'userSelect') {
    if (field.multiple) comp.multiple = true;
    if (field.defaultToCurrentUser) {
      comp.defaultValue = '${currentUser}';
    } else if (field.defaultValue !== undefined) {
      comp.defaultValue = field.defaultValue;
    }
  } else if (field.type === 'deptSelect') {
    if (field.multiple) comp.multiple = true;
    if (field.defaultToCurrentDept) {
      comp.defaultValue = '${currentDept}';
    } else if (field.defaultValue !== undefined) {
      comp.defaultValue = field.defaultValue;
    }
  } else if (field.type === 'filepicker') {
    if (field.multiple !== undefined) comp.multiple = field.multiple;
    if (field.accept) comp.accept = field.accept;
  } else if (field.type === 'select') {
    comp.values = (field.options ?? []).map((opt) => {
      const optI18n = toFormJsI18n(opt.labelI18n);
      return {
        label: opt.label,
        value: opt.value,
        ...(optI18n ? { labelI18n: optI18n } : {}),
      };
    });
    if (field.defaultValue !== undefined) {
      comp.defaultValue = field.defaultValue;
    }
  } else if (field.defaultValue !== undefined) {
    comp.defaultValue = field.defaultValue;
  }

  if (Object.keys(validate).length > 0) {
    comp.validate = validate;
  }

  return comp;
}

export function normalizeBlueprintSteps(steps: BlueprintStep[]): NormalizedBlueprintStep[] {
  const seenIds = new Set<string>();
  const upstreamIds: string[] = [];

  return steps.map((step, index) => {
    let baseId = sanitizeXmlId(step.id || `step_${index + 1}`, `step_${index + 1}`);
    if (baseId === 'start' || baseId === 'end' || seenIds.has(baseId)) {
      baseId = `${baseId}_${index + 1}`;
    }
    seenIds.add(baseId);

    const allowReject = step.allowReject !== false;
    const allowTransfer = step.allowTransfer !== false;

    let rejectType = step.rejectType?.trim();
    let rejectTargets = Array.isArray(step.rejectTargets)
      ? step.rejectTargets.map((t) => t.trim()).filter(Boolean)
      : undefined;

    if (allowReject) {
      if (!rejectType) {
        if (upstreamIds.length > 0) {
          rejectType = 'initiator,node,terminate';
          rejectTargets = [...upstreamIds];
        } else {
          rejectType = 'initiator,terminate';
          rejectTargets = undefined;
        }
      } else if (rejectType.includes('node')) {
        const validTargets = (rejectTargets ?? []).filter((t) => upstreamIds.includes(t));
        if (validTargets.length > 0) {
          rejectTargets = validTargets;
        } else if (upstreamIds.length > 0) {
          rejectTargets = [...upstreamIds];
        } else {
          // Avoid invalid node reject configuration on the very first approval step
          rejectType = rejectType
            .split(',')
            .map((p) => p.trim())
            .filter((p) => p && p !== 'node')
            .join(',') || 'initiator,terminate';
          rejectTargets = undefined;
        }
      }
    }

    upstreamIds.push(baseId);

    return {
      ...step,
      id: baseId,
      allowReject,
      allowTransfer,
      rejectType: allowReject ? rejectType : undefined,
      rejectTargets: allowReject ? rejectTargets : undefined,
    };
  });
}

export function compileFieldPermissions(
  blueprint: ProcessDesignBlueprint,
  normalizedSteps: NormalizedBlueprintStep[],
): Record<string, Record<string, string>> {
  const dataFields = blueprint.fields.filter((f) => f.type !== 'text');
  const startPerms: Record<string, string> = {};
  for (const field of dataFields) {
    if (field.startHidden) {
      startPerms[field.key] = 'hidden';
    } else if (field.required) {
      startPerms[field.key] = 'required';
    } else {
      startPerms[field.key] = 'editable';
    }
  }

  const permissions: Record<string, Record<string, string>> = {
    start: startPerms,
  };

  for (const step of normalizedSteps) {
    const editableSet = new Set(step.editableFields ?? []);
    const requiredSet = new Set(step.requiredFields ?? []);
    const hiddenSet = new Set(step.hiddenFields ?? []);
    const nodePerms: Record<string, string> = {};

    for (const field of dataFields) {
      if (hiddenSet.has(field.key)) {
        nodePerms[field.key] = 'hidden';
      } else if (requiredSet.has(field.key)) {
        nodePerms[field.key] = 'required';
      } else if (editableSet.has(field.key)) {
        nodePerms[field.key] = 'editable';
      } else if (field.startHidden) {
        nodePerms[field.key] = 'hidden';
      } else {
        nodePerms[field.key] = 'readonly';
      }
    }

    permissions[step.id] = nodePerms;
  }

  return permissions;
}

interface DiagramShape {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DiagramEdge {
  id: string;
  waypoints: Array<{ x: number; y: number }>;
}

function normalizeConditionExpression(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('${') && trimmed.endsWith('}')) {
    return trimmed;
  }
  return `\${${trimmed}}`;
}

function buildStepAssignmentXml(
  step: NormalizedBlueprintStep,
  resolved?: ResolvedStepIdentity,
): { assigneeAttr: string; assignmentXml: string } {
  const ruleId = `rule_${step.id}`;
  switch (step.approver.type) {
    case 'starter':
      return {
        assigneeAttr: '',
        assignmentXml: `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union"><bpm6:rules ruleId="${escAttr(ruleId)}" source="admin.starter" sourceVersion="1" /></bpm6:assignment>`,
      };
    case 'dept_head': {
      const scope = step.approver.scope === 'primary' ? 'primary' : 'all';
      return {
        assigneeAttr: '',
        assignmentXml: `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union"><bpm6:rules ruleId="${escAttr(ruleId)}" source="admin.starterDeptHeads" sourceVersion="1" config="${escapeXmlJsonAttr({ scope })}" /></bpm6:assignment>`,
      };
    }
    case 'users': {
      const userIds = resolved?.userIds?.length ? resolved.userIds : step.approver.namesOrIds;
      return {
        assigneeAttr: '',
        assignmentXml: `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union"><bpm6:rules ruleId="${escAttr(ruleId)}" source="admin.users" sourceVersion="1" config="${escapeXmlJsonAttr({ userIds })}" /></bpm6:assignment>`,
      };
    }
    case 'role': {
      const roleId = resolved?.roleId || step.approver.roleNameOrId;
      return {
        assigneeAttr: '',
        assignmentXml: `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union"><bpm6:rules ruleId="${escAttr(ruleId)}" source="admin.role" sourceVersion="1" config="${escapeXmlJsonAttr({ roleId })}" /></bpm6:assignment>`,
      };
    }
    case 'group': {
      const groupId = resolved?.groupId || step.approver.groupNameOrId;
      return {
        assigneeAttr: '',
        assignmentXml: `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union"><bpm6:rules ruleId="${escAttr(ruleId)}" source="admin.group" sourceVersion="1" config="${escapeXmlJsonAttr({ groupId })}" /></bpm6:assignment>`,
      };
    }
    case 'form_user_field':
      return {
        assigneeAttr: ` flowable:assignee="\${${escAttr(step.approver.fieldKey)}}"`,
        assignmentXml: '',
      };
  }
}

export function compileBpmnXmlWithDi(
  blueprint: ProcessDesignBlueprint,
  formKey: string,
  normalizedSteps: NormalizedBlueprintStep[],
  resolvedIdentities?: ResolvedStepIdentities,
): string {
  const procId = sanitizeXmlId(blueprint.code, 'ai_workflow');
  const i18nName = toFeishuI18n(blueprint.i18nName);
  const i18nDesc = toFeishuI18n(blueprint.i18nDescription);

  const elements: string[] = [];
  const flows: string[] = [];
  const shapes: DiagramShape[] = [];
  const edges: DiagramEdge[] = [];

  const processExtAttrs: string[] = [];
  if (i18nName?.zh_cn) processExtAttrs.push(`nameZh="${escAttr(i18nName.zh_cn)}"`);
  if (i18nName?.en_us) processExtAttrs.push(`nameEn="${escAttr(i18nName.en_us)}"`);
  if (i18nName?.ja_jp) processExtAttrs.push(`nameJa="${escAttr(i18nName.ja_jp)}"`);
  if (i18nDesc?.zh_cn) processExtAttrs.push(`docZh="${escAttr(i18nDesc.zh_cn)}"`);
  if (i18nDesc?.en_us) processExtAttrs.push(`docEn="${escAttr(i18nDesc.en_us)}"`);
  if (i18nDesc?.ja_jp) processExtAttrs.push(`docJa="${escAttr(i18nDesc.ja_jp)}"`);

  const processHeader: string[] = [];
  if (blueprint.description?.trim()) {
    processHeader.push(`<bpmn:documentation>${escAttr(blueprint.description.trim())}</bpmn:documentation>`);
  }
  if (processExtAttrs.length > 0) {
    processHeader.push(
      `<bpmn:extensionElements><bpm6:i18n ${processExtAttrs.join(' ')} /></bpmn:extensionElements>`,
    );
  }

  const CENTER_Y = 180;
  const GAP_X = 72;
  const BYPASS_Y = 286;
  let cursorX = 120;

  // Start event
  elements.push(
    `<bpmn:startEvent id="start" name="Start" flowable:initiator="starter" flowable:formKey="${escAttr(formKey)}" />`,
  );
  const startShape: DiagramShape = { id: 'start', x: cursorX, y: CENTER_Y - 18, width: 36, height: 36 };
  shapes.push(startShape);
  let prevId = 'start';
  let prevRight = { x: startShape.x + startShape.width, y: CENTER_Y };
  cursorX = startShape.x + startShape.width + GAP_X;

  for (const step of normalizedSteps) {
    const hasCondition = Boolean(step.condition?.trim());
    const { assigneeAttr, assignmentXml } = buildStepAssignmentXml(
      step,
      resolvedIdentities?.[step.id],
    );
    const approvalAttrs = step.allowReject
      ? `allowReject="true" rejectType="${escAttr(step.rejectType || 'initiator,terminate')}"${
          step.rejectTargets?.length ? ` rejectTargets="${escAttr(step.rejectTargets.join(','))}"` : ''
        } allowTransfer="${step.allowTransfer}"`
      : `allowReject="false" allowTransfer="${step.allowTransfer}"`;

    const extParts = [`<bpm6:approval ${approvalAttrs} />`];
    if (assignmentXml) extParts.push(assignmentXml);

    const userTaskXml = `<bpmn:userTask id="${escAttr(step.id)}" name="${escAttr(step.name)}"${assigneeAttr} flowable:formKey="${escAttr(formKey)}">
      <bpmn:extensionElements>${extParts.join('')}</bpmn:extensionElements>
    </bpmn:userTask>`;

    if (!hasCondition) {
      elements.push(userTaskXml);
      const taskShape: DiagramShape = {
        id: step.id,
        x: cursorX,
        y: CENTER_Y - 40,
        width: 120,
        height: 80,
      };
      shapes.push(taskShape);

      const flowId = `flow_${prevId}_${step.id}`;
      flows.push(
        `<bpmn:sequenceFlow id="${escAttr(flowId)}" sourceRef="${escAttr(prevId)}" targetRef="${escAttr(step.id)}" />`,
      );
      edges.push({
        id: flowId,
        waypoints: [prevRight, { x: taskShape.x, y: CENTER_Y }],
      });

      prevId = step.id;
      prevRight = { x: taskShape.x + taskShape.width, y: CENTER_Y };
      cursorX = taskShape.x + taskShape.width + GAP_X;
    } else {
      const splitId = `gw_split_${step.id}`;
      const mergeId = `gw_merge_${step.id}`;
      const skipFlowId = `flow_skip_${step.id}`;
      const enterFlowId = `flow_cond_${step.id}`;
      const afterFlowId = `flow_after_${step.id}`;
      const toSplitFlowId = `flow_${prevId}_${splitId}`;

      const splitShape: DiagramShape = { id: splitId, x: cursorX, y: CENTER_Y - 25, width: 50, height: 50 };
      shapes.push(splitShape);
      cursorX = splitShape.x + splitShape.width + GAP_X;

      const taskShape: DiagramShape = { id: step.id, x: cursorX, y: CENTER_Y - 40, width: 120, height: 80 };
      shapes.push(taskShape);
      cursorX = taskShape.x + taskShape.width + GAP_X;

      const mergeShape: DiagramShape = { id: mergeId, x: cursorX, y: CENTER_Y - 25, width: 50, height: 50 };
      shapes.push(mergeShape);

      elements.push(
        `<bpmn:exclusiveGateway id="${escAttr(splitId)}" name="${escAttr(step.conditionLabel || step.condition)}" default="${escAttr(skipFlowId)}" />`,
      );
      elements.push(userTaskXml);
      elements.push(`<bpmn:exclusiveGateway id="${escAttr(mergeId)}" />`);

      flows.push(
        `<bpmn:sequenceFlow id="${escAttr(toSplitFlowId)}" sourceRef="${escAttr(prevId)}" targetRef="${escAttr(splitId)}" />`,
      );
      edges.push({
        id: toSplitFlowId,
        waypoints: [prevRight, { x: splitShape.x, y: CENTER_Y }],
      });

      const expr = normalizeConditionExpression(step.condition!);
      const flowNameAttr = step.conditionLabel ? ` name="${escAttr(step.conditionLabel)}"` : '';
      flows.push(
        `<bpmn:sequenceFlow id="${escAttr(enterFlowId)}"${flowNameAttr} sourceRef="${escAttr(splitId)}" targetRef="${escAttr(step.id)}"><bpmn:conditionExpression xsi:type="bpmn:tFormalExpression"><![CDATA[${expr}]]></bpmn:conditionExpression></bpmn:sequenceFlow>`,
      );
      edges.push({
        id: enterFlowId,
        waypoints: [
          { x: splitShape.x + splitShape.width, y: CENTER_Y },
          { x: taskShape.x, y: CENTER_Y },
        ],
      });

      flows.push(
        `<bpmn:sequenceFlow id="${escAttr(afterFlowId)}" sourceRef="${escAttr(step.id)}" targetRef="${escAttr(mergeId)}" />`,
      );
      edges.push({
        id: afterFlowId,
        waypoints: [
          { x: taskShape.x + taskShape.width, y: CENTER_Y },
          { x: mergeShape.x, y: CENTER_Y },
        ],
      });

      flows.push(
        `<bpmn:sequenceFlow id="${escAttr(skipFlowId)}" name="Skip" sourceRef="${escAttr(splitId)}" targetRef="${escAttr(mergeId)}" />`,
      );
      edges.push({
        id: skipFlowId,
        waypoints: [
          { x: splitShape.x + splitShape.width / 2, y: splitShape.y + splitShape.height },
          { x: splitShape.x + splitShape.width / 2, y: BYPASS_Y },
          { x: mergeShape.x + mergeShape.width / 2, y: BYPASS_Y },
          { x: mergeShape.x + mergeShape.width / 2, y: mergeShape.y + mergeShape.height },
        ],
      });

      prevId = mergeId;
      prevRight = { x: mergeShape.x + mergeShape.width, y: CENTER_Y };
      cursorX = mergeShape.x + mergeShape.width + GAP_X;
    }
  }

  // End event
  elements.push(`<bpmn:endEvent id="end" name="End" />`);
  const endShape: DiagramShape = { id: 'end', x: cursorX, y: CENTER_Y - 18, width: 36, height: 36 };
  shapes.push(endShape);
  const endFlowId = `flow_${prevId}_end`;
  flows.push(
    `<bpmn:sequenceFlow id="${escAttr(endFlowId)}" sourceRef="${escAttr(prevId)}" targetRef="end" />`,
  );
  edges.push({
    id: endFlowId,
    waypoints: [prevRight, { x: endShape.x, y: CENTER_Y }],
  });

  const diShapes = shapes
    .map(
      (s) =>
        `      <bpmndi:BPMNShape id="${escAttr(s.id)}_di" bpmnElement="${escAttr(s.id)}">
        <dc:Bounds x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" />
      </bpmndi:BPMNShape>`,
    )
    .join('\n');

  const diEdges = edges
    .map((e) => {
      const pts = e.waypoints
        .map((pt) => `        <di:waypoint x="${pt.x}" y="${pt.y}" />`)
        .join('\n');
      return `      <bpmndi:BPMNEdge id="${escAttr(e.id)}_di" bpmnElement="${escAttr(e.id)}">
${pts}
      </bpmndi:BPMNEdge>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  xmlns:flowable="http://flowable.org/bpmn"
  xmlns:bpm6="${BPM6_NS}"
  id="Definitions_${escAttr(procId)}"
  targetNamespace="stm-ai-designed">
  <bpmn:process id="${escAttr(procId)}" name="${escAttr(blueprint.name || procId)}" isExecutable="true">
    ${processHeader.join('\n    ')}
    ${elements.join('\n    ')}
    ${flows.join('\n    ')}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_${escAttr(procId)}">
    <bpmndi:BPMNPlane id="BPMNPlane_${escAttr(procId)}" bpmnElement="${escAttr(procId)}">
${diShapes}
${diEdges}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

export function compileProcessBlueprint(
  blueprint: ProcessDesignBlueprint,
  resolvedIdentities?: ResolvedStepIdentities,
): CompiledProcessBlueprint {
  const mode: 'draft' | 'publish' = blueprint.mode === 'publish' ? 'publish' : 'draft';
  const code = sanitizeXmlId(blueprint.code, 'ai_workflow');
  const name = blueprint.name?.trim() || code;
  const formCode = `${code}_form`;
  const formKey = `form:${formCode}`;
  const i18nName = toFeishuI18n(blueprint.i18nName);
  const i18nDescription = toFeishuI18n(blueprint.i18nDescription);
  const normalizedSteps = normalizeBlueprintSteps(blueprint.steps ?? []);
  const formSchema = compileFormSchema(blueprint, formCode);
  const permissions = compileFieldPermissions(blueprint, normalizedSteps);
  const bpmnXml = compileBpmnXmlWithDi(blueprint, formKey, normalizedSteps, resolvedIdentities);

  const allowStarterWithdraw = blueprint.policy?.allowStarterWithdraw === true;
  const rawLimit = Number(blueprint.policy?.withdrawTimeLimitMinutes);
  const withdrawTimeLimitMinutes =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.round(rawLimit) : DEFAULT_WITHDRAW_LIMIT_MINUTES;
  const visibleInLaunch = blueprint.policy?.visibleInLaunch !== false;
  const dedupeApprover = blueprint.policy?.dedupeApprover !== false;

  return {
    mode,
    code,
    name,
    formCode,
    formKey,
    formSchema,
    permissions,
    bpmnXml,
    normalizedSteps,
    i18nName,
    i18nDescription,
    publishDto: {
      code,
      name,
      i18nName,
      ...(blueprint.groupCode?.trim() ? { groupCode: blueprint.groupCode.trim() } : {}),
      ...(blueprint.groupName?.trim() ? { groupName: blueprint.groupName.trim() } : {}),
      ...(blueprint.description?.trim() ? { description: blueprint.description.trim() } : {}),
      i18nDescription,
      integrationType: 'studio',
      visibleInLaunch,
      forms: [
        {
          code: formCode,
          name: `${name} Form`,
          formKey,
          type: 'default',
          schema: formSchema,
          permissions,
          isMain: true,
        },
      ],
      bpmnXml,
      advanced: {
        allowStarterWithdraw,
        withdrawTimeLimitMinutes,
        dedupeApprover,
      },
    },
  };
}
