import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiGet, spaNavigate, useTranslation } from '@supertoolmarket/admin-ui';
import { AlertCircle, ExternalLink, FileEdit, Loader2, Code2, X } from 'lucide-react';
import BpmnEmbed from '../BpmnEmbed.js';
import {
  resolveAdminCustomFormEntry,
  type FormVariable,
} from '../custom-forms/bpmn-custom-forms.js';

type CardLang = 'zh' | 'en' | 'ja';

function normalizeCardLang(raw?: string | null): CardLang {
  const lower = (raw || 'zh').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

interface StartFormContextPayload {
  formKey?: string | null;
  procDefId?: string | null;
  schema?: Record<string, unknown> | null;
  data?: Record<string, unknown> | null;
  variables?: FormVariable[];
}

interface LaunchableDefPayload {
  id?: string;
  name?: string;
  nameI18n?: Record<string, string> | null;
  i18nName?: Record<string, string> | null;
  procDefId?: string;
  procDefKey?: string;
  code?: string;
  key?: string;
  formKey?: string | null;
}

interface ProcessFormMeta {
  processName?: string;
  processNameI18n?: Record<string, string> | null;
  procDefId?: string;
  formKey?: string | null;
  startCtx: StartFormContextPayload | null;
  fetchedAt: number;
}

interface FieldDescriptor {
  key: string;
  label: string;
  type?: string;
  required?: boolean;
  options: Record<string, string>;
}

/** Minimal local copy of ToolCardCustomBodyProps to avoid a hard runtime dependency on ai-agent-ui. */
export interface BpmnStartProcessToolCardProps {
  toolName: string;
  toolCallId?: string;
  locale?: string;
  status: string;
  args?: Record<string, unknown>;
  result?: unknown;
  isWaitingApproval: boolean;
  isTicketExpired: boolean;
  isSubmitting: boolean;
  proposalVersion?: number;
  showRawArgs: boolean;
  onToggleRawArgs: () => void;
  onApplyModifiedArgs: (
    nextArgs: Record<string, unknown>,
    options?: { approve?: boolean },
  ) => Promise<void>;
  onApprove?: (finalArgs?: Record<string, unknown>) => void | Promise<void>;
  onReject?: (reason?: string) => void | Promise<void>;
}

const META_CACHE_TTL_MS = 60_000;
const metaCache = new Map<string, ProcessFormMeta>();
const CJK_RE = /[\u4e00-\u9fff]/;

const DEMO_PROCESS_NAMES: Record<string, Record<CardLang, string>> = {
  leave_multi_form_demo: {
    zh: '员工请假',
    en: 'Employee Leave',
    ja: '従業員休暇申請',
  },
  expense_reimbursement_approval: {
    zh: '企业差旅及费用报销审批',
    en: 'Travel & Expense Reimbursement',
    ja: '出張・経費精算承認',
  },
};

const BPMN_CARD_COPY: Record<
  CardLang,
  {
    defaultProcessTitle: string;
    processPrefix: string;
    noPreviewFields: string;
    moreFieldsHint: (count: number) => string;
    openFullForm: string;
    showRawJson: string;
    hideRawJson: string;
    modalAriaPrefix: string;
    modalSubtitle: string;
    closeForm: string;
    titleLabel: string;
    titlePlaceholderPrefix: string;
    selectPlaceholder: string;
    goToLaunchPage: string;
    cancel: string;
    saveChanges: string;
    saveAndStart: string;
    saveFailed: string;
    yes: string;
    no: string;
    daysUnit: (n: number) => string;
    minutesUnit: (n: number) => string;
  }
> = {
  zh: {
    defaultProcessTitle: '流程申请',
    processPrefix: '流程：',
    noPreviewFields: '暂无可预览的业务字段',
    moreFieldsHint: (count) => `还有 ${count} 项字段，可在完整表单中查看与编辑`,
    openFullForm: '在完整表单中编辑',
    showRawJson: '查看原始 JSON',
    hideRawJson: '收起原始 JSON',
    modalAriaPrefix: '编辑流程申请 - ',
    modalSubtitle: '修改表单内容后可保存更新，或直接保存并确认发起',
    closeForm: '关闭表单',
    titleLabel: '申请标题',
    titlePlaceholderPrefix: '例如：',
    selectPlaceholder: '请选择',
    goToLaunchPage: '前往「发起申请」页面查看完整表单',
    cancel: '取消',
    saveChanges: '保存修改',
    saveAndStart: '保存并确认发起',
    saveFailed: '保存失败，请检查表单内容后重试',
    yes: '是',
    no: '否',
    daysUnit: (n) => `${n} 天`,
    minutesUnit: (n) => `${n} 分钟`,
  },
  en: {
    defaultProcessTitle: 'Process Request',
    processPrefix: 'Process: ',
    noPreviewFields: 'No business fields to preview',
    moreFieldsHint: (count) => `${count} more field${count === 1 ? '' : 's'} available in the full form`,
    openFullForm: 'Edit in full form',
    showRawJson: 'View raw JSON',
    hideRawJson: 'Hide raw JSON',
    modalAriaPrefix: 'Edit process request - ',
    modalSubtitle: 'Update the form fields, or save and start the request immediately',
    closeForm: 'Close form',
    titleLabel: 'Request Title',
    titlePlaceholderPrefix: 'e.g. ',
    selectPlaceholder: 'Select an option',
    goToLaunchPage: 'Open the full Launch page',
    cancel: 'Cancel',
    saveChanges: 'Save changes',
    saveAndStart: 'Save & Start',
    saveFailed: 'Failed to save. Please check the form fields and try again.',
    yes: 'Yes',
    no: 'No',
    daysUnit: (n) => `${n} day${n === 1 ? '' : 's'}`,
    minutesUnit: (n) => `${n} min`,
  },
  ja: {
    defaultProcessTitle: 'プロセス申請',
    processPrefix: 'プロセス：',
    noPreviewFields: 'プレビュー可能な項目がありません',
    moreFieldsHint: (count) => `他に ${count} 項目あります（完全フォームで確認・編集可能）`,
    openFullForm: '完全フォームで編集',
    showRawJson: '元の JSON を表示',
    hideRawJson: 'JSON を閉じる',
    modalAriaPrefix: 'プロセス申請を編集 - ',
    modalSubtitle: 'フォーム内容を更新して保存するか、そのまま申請を開始できます',
    closeForm: 'フォームを閉じる',
    titleLabel: '申請タイトル',
    titlePlaceholderPrefix: '例：',
    selectPlaceholder: '選択してください',
    goToLaunchPage: '「申請開始」ページで完全フォームを開く',
    cancel: 'キャンセル',
    saveChanges: '変更を保存',
    saveAndStart: '保存して開始',
    saveFailed: '保存に失敗しました。入力内容をご確認のうえ再試行してください。',
    yes: 'はい',
    no: 'いいえ',
    daysUnit: (n) => `${n} 日`,
    minutesUnit: (n) => `${n} 分`,
  },
};

const FALLBACK_FIELD_LABELS: Record<string, Record<CardLang, string>> = {
  leaveType: { zh: '请假类型', en: 'Leave Type', ja: '休暇種別' },
  startDate: { zh: '开始日期', en: 'Start Date', ja: '開始日' },
  endDate: { zh: '结束日期', en: 'End Date', ja: '終了日' },
  requestedDays: { zh: '申请天数', en: 'Requested Days', ja: '申請日数' },
  leaveDays: { zh: '核准天数', en: 'Approved Days', ja: '承認日数' },
  days: { zh: '请假天数', en: 'Leave Days', ja: '休暇日数' },
  reason: { zh: '事由说明', en: 'Reason', ja: '理由' },
  handoverUserId: { zh: '工作交接人', en: 'Handover To', ja: '引継担当者' },
  contactPhone: { zh: '联系电话', en: 'Emergency Phone', ja: '緊急連絡先' },
  targetTenantId: { zh: '目标租户', en: 'Target Tenant', ja: '対象テナント' },
  requestedMinutes: { zh: '申请时长（分钟）', en: 'Duration (min)', ja: '申請時間（分）' },
  hrRemark: { zh: '人事备注', en: 'HR Remark', ja: '人事備考' },
  managerRemark: { zh: '经理说明', en: 'Manager Remark', ja: 'マネージャー備考' },
  amount: { zh: '金额', en: 'Amount', ja: '金額' },
  title: { zh: '申请标题', en: 'Request Title', ja: '申請タイトル' },
};

const FALLBACK_ENUM_LABELS: Record<string, Record<string, Record<CardLang, string>>> = {
  leaveType: {
    annual: { zh: '年假', en: 'Annual Leave', ja: '年次有給休暇' },
    sick: { zh: '病假', en: 'Sick Leave', ja: '病気休暇' },
    personal: { zh: '事假', en: 'Personal Leave', ja: '私用休暇' },
    marriage: { zh: '婚假', en: 'Marriage Leave', ja: '結婚休暇' },
    maternity: { zh: '产假', en: 'Maternity Leave', ja: '産前産後休暇' },
    paternity: { zh: '陪产假', en: 'Paternity Leave', ja: '育児休暇' },
    bereavement: { zh: '丧假', en: 'Bereavement Leave', ja: '慶弔休暇' },
    comp: { zh: '调休', en: 'Comp Time', ja: '代休' },
    other: { zh: '其他', en: 'Other', ja: 'その他' },
  },
};

const OPAQUE_ID_KEYS = new Set(['applicantId', 'applicantDeptId', 'initiatorId', 'initiatorDeptId']);
const SYSTEM_RUNTIME_CONTEXT_KEYS = new Set([
  'starter',
  'starterId',
  'starterName',
  'initiator',
  'initiatorId',
  'initiatorDeptId',
  'starterGroups',
  'starterGroup',
  'currentUser',
  'currentUserId',
  'currentUserName',
  'currentUserGroups',
  'currentUserGroup',
  'tenantId',
  'date',
  'currentDate',
  'currentTime',
  'year',
  'month',
  'day',
  'now',
]);
const OPAQUE_ID_VALUE_RE =
  /^(?:un|dept|usr|org|mem|tnt|acct|grp)_[A-Za-z0-9_-]{6,}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stripSystemContextVars(
  vars: Record<string, unknown>,
  declaredKeys: Set<string>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (SYSTEM_RUNTIME_CONTEXT_KEYS.has(key) && !declaredKeys.has(key)) {
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

function unwrapEnvelope<T>(raw: unknown): T {
  let cur: unknown = raw;
  for (let i = 0; i < 3; i++) {
    if (cur && typeof cur === 'object' && 'code' in cur && 'data' in cur) {
      cur = (cur as { data: unknown }).data;
    } else {
      break;
    }
  }
  return cur as T;
}

function resolveLocalizedLabel(
  label: FormVariable['label'] | Record<string, string> | null | undefined,
  lang: CardLang,
): string | undefined {
  if (!label) return undefined;
  if (typeof label === 'string') return label.trim() || undefined;
  if (typeof label === 'object') {
    const candidate =
      lang === 'en'
        ? label.en_us || label.en || label.zh_cn || label.zh || label.ja_jp || label.ja
        : lang === 'ja'
          ? label.ja_jp || label.ja || label.en_us || label.en || label.zh_cn || label.zh
          : label.zh_cn || label.zh || label.en_us || label.en || label.ja_jp || label.ja;
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
  }
  return undefined;
}

function extractFormJsFields(schema: Record<string, unknown> | null | undefined): FieldDescriptor[] {
  if (!schema || !Array.isArray(schema.components)) return [];
  const fields: FieldDescriptor[] = [];

  const visit = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const comp = node as Record<string, unknown>;
      if (Array.isArray(comp.components)) {
        visit(comp.components);
      }
      if (typeof comp.key === 'string' && comp.key.trim()) {
        const options: Record<string, string> = {};
        if (Array.isArray(comp.values)) {
          for (const opt of comp.values) {
            if (opt && typeof opt === 'object') {
              const value = (opt as Record<string, unknown>).value;
              const label = (opt as Record<string, unknown>).label;
              if (value !== undefined && typeof label === 'string' && label.trim()) {
                options[String(value)] = label.trim();
              }
            }
          }
        }
        const validate = comp.validate as Record<string, unknown> | undefined;
        fields.push({
          key: comp.key.trim(),
          label: typeof comp.label === 'string' && comp.label.trim() ? comp.label.trim() : comp.key.trim(),
          type: typeof comp.type === 'string' ? comp.type : undefined,
          required: Boolean(validate?.required),
          options,
        });
      }
    }
  };

  visit(schema.components);
  return fields;
}

function buildFieldDescriptorMap(
  meta: ProcessFormMeta | null,
  lang: CardLang,
): Map<string, FieldDescriptor> {
  const map = new Map<string, FieldDescriptor>();

  // Lowest priority: built-in localized fallback dictionary.
  for (const [key, labels] of Object.entries(FALLBACK_FIELD_LABELS)) {
    const enumSource = FALLBACK_ENUM_LABELS[key] ?? {};
    const options: Record<string, string> = {};
    for (const [enumVal, enumLabels] of Object.entries(enumSource)) {
      options[enumVal] = enumLabels[lang] || enumLabels.zh;
    }
    map.set(key, {
      key,
      label: labels[lang] || labels.zh,
      options,
    });
  }

  // Next: custom React form metadata.
  const customEntry = resolveAdminCustomFormEntry(meta?.formKey);
  if (customEntry?.variables) {
    for (const v of customEntry.variables) {
      const existing = map.get(v.key);
      map.set(v.key, {
        key: v.key,
        label: resolveLocalizedLabel(v.label, lang) || existing?.label || v.key,
        type: v.type || existing?.type,
        required: v.required ?? existing?.required,
        options: existing?.options ?? {},
      });
    }
  }

  // Next: backend start-context variables.
  if (Array.isArray(meta?.startCtx?.variables)) {
    for (const v of meta.startCtx.variables) {
      const existing = map.get(v.key);
      const candidate = resolveLocalizedLabel(v.label, lang);
      const useExistingFallback =
        lang !== 'zh' &&
        candidate &&
        CJK_RE.test(candidate) &&
        existing?.label &&
        !CJK_RE.test(existing.label);
      map.set(v.key, {
        key: v.key,
        label: useExistingFallback ? existing!.label : candidate || existing?.label || v.key,
        type: v.type || existing?.type,
        required: v.required ?? existing?.required,
        options: existing?.options ?? {},
      });
    }
  }

  // Highest priority: form-js schema components (exact labels and enum option lists).
  for (const field of extractFormJsFields(meta?.startCtx?.schema)) {
    const existing = map.get(field.key);
    const useExistingFallback =
      lang !== 'zh' &&
      field.label &&
      CJK_RE.test(field.label) &&
      existing?.label &&
      !CJK_RE.test(existing.label);
    map.set(field.key, {
      key: field.key,
      label: useExistingFallback ? existing!.label : field.label || existing?.label || field.key,
      type: field.type || existing?.type,
      required: field.required ?? existing?.required,
      options: { ...(existing?.options ?? {}), ...field.options },
    });
  }

  return map;
}

function formatSummaryValue(
  key: string,
  value: unknown,
  descriptor: FieldDescriptor | undefined,
  lang: CardLang,
): string {
  const copy = BPMN_CARD_COPY[lang];
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? copy.yes : copy.no;
  if (typeof value === 'number') {
    if (key.toLowerCase().includes('days')) return copy.daysUnit(value);
    if (key === 'requestedMinutes') return copy.minutesUnit(value);
    return String(value);
  }
  if (typeof value === 'string') {
    const mapped = descriptor?.options[value] ?? FALLBACK_ENUM_LABELS[key]?.[value]?.[lang];
    if (mapped) return mapped;
    return value;
  }
  return JSON.stringify(value);
}

function isOpaqueInternalField(
  key: string,
  value: unknown,
  declaredKeys: Set<string>,
): boolean {
  if (OPAQUE_ID_KEYS.has(key)) return true;
  if (SYSTEM_RUNTIME_CONTEXT_KEYS.has(key) && !declaredKeys.has(key)) return true;
  if (typeof value === 'string' && OPAQUE_ID_VALUE_RE.test(value.trim())) return true;
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && OPAQUE_ID_VALUE_RE.test(item.trim()))
  ) {
    return true;
  }
  return false;
}

async function fetchProcessFormMeta(processKeyOrId: string): Promise<ProcessFormMeta | null> {
  const cached = metaCache.get(processKeyOrId);
  if (cached && Date.now() - cached.fetchedAt < META_CACHE_TTL_MS) {
    return cached;
  }

  const defRaw = await apiGet<unknown>(`/bpmn/defs/launchable/${encodeURIComponent(processKeyOrId)}`);
  const def = unwrapEnvelope<LaunchableDefPayload | null>(defRaw);
  if (!def) return null;

  const procDefId = def.procDefId || def.id;
  let startCtx: StartFormContextPayload | null = null;
  if (procDefId) {
    try {
      const ctxRaw = await apiGet<unknown>(
        `/form/start-context/${encodeURIComponent(procDefId)}`,
        { usage: 'apply' },
      );
      startCtx = unwrapEnvelope<StartFormContextPayload | null>(ctxRaw) ?? null;
    } catch {
      startCtx = null;
    }
  }

  const meta: ProcessFormMeta = {
    processName: def.name || def.procDefKey || def.code || processKeyOrId,
    processNameI18n: def.nameI18n ?? def.i18nName ?? null,
    procDefId,
    formKey: startCtx?.formKey ?? def.formKey ?? null,
    startCtx,
    fetchedAt: Date.now(),
  };
  metaCache.set(processKeyOrId, meta);
  return meta;
}

/**
 * Pluggable L1 semantic summary card + L3 wide portal modal for `bpmn_start_process`.
 * Supports custom React forms, form-js WebComponents, structured fallback editing,
 * and zh / en / ja localization.
 */
export function BpmnStartProcessToolCard({
  locale,
  args,
  isWaitingApproval,
  isTicketExpired,
  isSubmitting,
  showRawArgs,
  onToggleRawArgs,
  onApplyModifiedArgs,
  onApprove,
}: BpmnStartProcessToolCardProps) {
  const { i18n } = useTranslation();
  const lang = normalizeCardLang(locale || i18n?.language);
  const copy = BPMN_CARD_COPY[lang];

  const processKeyOrId = typeof args?.processKeyOrId === 'string' ? args.processKeyOrId.trim() : '';
  const initialTitle = typeof args?.title === 'string' ? args.title : '';
  const businessKey = typeof args?.businessKey === 'string' ? args.businessKey : undefined;
  const rawVariables =
    args?.variables && typeof args.variables === 'object' && !Array.isArray(args.variables)
      ? (args.variables as Record<string, unknown>)
      : {};

  const [meta, setMeta] = useState<ProcessFormMeta | null>(() =>
    processKeyOrId ? metaCache.get(processKeyOrId) ?? null : null,
  );
  const [metaLoading, setMetaLoading] = useState(false);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalTitle, setModalTitle] = useState(initialTitle);
  const [modalFormData, setModalFormData] = useState<Record<string, unknown>>({});
  const [modalInitialJson, setModalInitialJson] = useState('{}');
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalSavingMode, setModalSavingMode] = useState<'save' | 'approve' | null>(null);
  const modalFormDataRef = useRef<Record<string, unknown>>({});

  useEffect(() => {
    if (!processKeyOrId) {
      setMeta(null);
      return;
    }
    const cached = metaCache.get(processKeyOrId);
    if (cached && Date.now() - cached.fetchedAt < META_CACHE_TTL_MS) {
      setMeta(cached);
      return;
    }
    let alive = true;
    setMetaLoading(true);
    fetchProcessFormMeta(processKeyOrId)
      .then((loaded) => {
        if (alive && loaded) setMeta(loaded);
      })
      .catch(() => {
        // Silently degrade to built-in friendly labels and structured fallback form.
      })
      .finally(() => {
        if (alive) setMetaLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [processKeyOrId]);

  const fieldMap = useMemo(() => buildFieldDescriptorMap(meta, lang), [lang, meta]);
  const customFormEntry = useMemo(
    () => resolveAdminCustomFormEntry(meta?.formKey),
    [meta?.formKey],
  );
  const hasFormJsSchema = Boolean(
    !customFormEntry &&
      meta?.startCtx?.schema &&
      typeof meta.startCtx.schema === 'object' &&
      Array.isArray((meta.startCtx.schema as Record<string, unknown>).components),
  );

  const { declaredFieldOrder, declaredFormKeys } = useMemo(() => {
    const order: string[] = [];
    const seen = new Set<string>();
    const addKey = (key?: string) => {
      if (!key || seen.has(key)) return;
      seen.add(key);
      order.push(key);
    };

    for (const v of customFormEntry?.variables ?? []) addKey(v.key);
    for (const f of extractFormJsFields(meta?.startCtx?.schema)) addKey(f.key);
    for (const v of meta?.startCtx?.variables ?? []) addKey(v.key);

    return { declaredFieldOrder: order, declaredFormKeys: seen };
  }, [customFormEntry?.variables, meta?.startCtx?.schema, meta?.startCtx?.variables]);

  const summaryEntries = useMemo(() => {
    const entries: Array<{ key: string; label: string; displayValue: string }> = [];
    const requestedDays = rawVariables.requestedDays;
    const visited = new Set<string>();

    const pushEntry = (key: string, value: unknown) => {
      if (visited.has(key)) return;
      visited.add(key);
      if (value === undefined || value === null || value === '') return;
      if (isOpaqueInternalField(key, value, declaredFormKeys)) return;
      // Omit duplicate leaveDays when it mirrors requestedDays.
      if (key === 'leaveDays' && requestedDays !== undefined && Number(value) === Number(requestedDays)) {
        return;
      }
      const descriptor = fieldMap.get(key);
      entries.push({
        key,
        label: descriptor?.label || key,
        displayValue: formatSummaryValue(key, value, descriptor, lang),
      });
    };

    // Prioritize declared form fields so business keys always appear before extra keys.
    for (const key of declaredFieldOrder) {
      if (Object.prototype.hasOwnProperty.call(rawVariables, key)) {
        pushEntry(key, rawVariables[key]);
      }
    }
    for (const [key, value] of Object.entries(rawVariables)) {
      pushEntry(key, value);
    }
    return entries;
  }, [declaredFieldOrder, declaredFormKeys, fieldMap, lang, rawVariables]);

  const MAX_SUMMARY_FIELDS = 6;
  const visibleEntries = summaryEntries.slice(0, MAX_SUMMARY_FIELDS);
  const hiddenCount = Math.max(0, summaryEntries.length - MAX_SUMMARY_FIELDS);

  const openModal = useCallback(() => {
    const seeded: Record<string, unknown> = {};
    // Only seed declared non-system fields from startCtx.data to avoid leaking engine runtime vars.
    const ctxData = meta?.startCtx?.data;
    if (ctxData && typeof ctxData === 'object') {
      for (const [key, value] of Object.entries(ctxData)) {
        if (declaredFormKeys.has(key) && !SYSTEM_RUNTIME_CONTEXT_KEYS.has(key)) {
          seeded[key] = value;
        }
      }
    }
    Object.assign(seeded, stripSystemContextVars(rawVariables, declaredFormKeys));

    setModalTitle(initialTitle);
    setModalFormData(seeded);
    modalFormDataRef.current = seeded;
    setModalInitialJson(JSON.stringify(seeded));
    setModalError(null);
    setIsModalOpen(true);
  }, [declaredFormKeys, initialTitle, meta?.startCtx?.data, rawVariables]);

  const closeModal = useCallback(() => {
    if (modalSavingMode) return;
    setIsModalOpen(false);
    setModalError(null);
  }, [modalSavingMode]);

  useEffect(() => {
    if (!isModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, closeModal]);

  const handleFormJsChange = useCallback((event: Event) => {
    const customEvent = event as CustomEvent<{ data?: Record<string, unknown> }>;
    const next = customEvent.detail?.data;
    if (next && typeof next === 'object') {
      const merged = { ...modalFormDataRef.current, ...next };
      modalFormDataRef.current = merged;
      setModalFormData(merged);
    }
  }, []);

  const handleSubmitModal = useCallback(
    async (mode: 'save' | 'approve') => {
      setModalError(null);
      let nextVars: Record<string, unknown> = { ...modalFormDataRef.current };

      if (customFormEntry?.validate) {
        const errors = customFormEntry.validate(nextVars);
        if (errors.length > 0) {
          setModalError(errors.join('; '));
          return;
        }
      }
      if (customFormEntry?.normalizeSubmitData) {
        nextVars = customFormEntry.normalizeSubmitData(nextVars);
      }

      nextVars = stripSystemContextVars(nextVars, declaredFormKeys);
      if (declaredFormKeys.size > 0) {
        const sanitized: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(nextVars)) {
          if (
            declaredFormKeys.has(key) ||
            (Object.prototype.hasOwnProperty.call(rawVariables, key) &&
              !SYSTEM_RUNTIME_CONTEXT_KEYS.has(key))
          ) {
            sanitized[key] = value;
          }
        }
        nextVars = sanitized;
      }

      const nextArgs: Record<string, unknown> = {
        ...args,
        processKeyOrId,
        ...(modalTitle.trim() ? { title: modalTitle.trim() } : {}),
        ...(businessKey ? { businessKey } : {}),
        variables: nextVars,
      };

      setModalSavingMode(mode);
      try {
        await onApplyModifiedArgs(nextArgs, { approve: mode === 'approve' });
        setIsModalOpen(false);
      } catch (err: any) {
        setModalError(err?.message || copy.saveFailed);
      } finally {
        setModalSavingMode(null);
      }
    },
    [
      args,
      businessKey,
      copy.saveFailed,
      customFormEntry,
      declaredFormKeys,
      modalTitle,
      onApplyModifiedArgs,
      processKeyOrId,
      rawVariables,
    ],
  );

  const fallbackFields = useMemo(() => {
    const keys = new Set<string>(Object.keys(modalFormData));
    for (const v of meta?.startCtx?.variables ?? []) keys.add(v.key);
    for (const f of extractFormJsFields(meta?.startCtx?.schema)) keys.add(f.key);
    return Array.from(keys).filter((k) => !OPAQUE_ID_KEYS.has(k));
  }, [meta?.startCtx?.schema, meta?.startCtx?.variables, modalFormData]);

  const canEditInModal = isWaitingApproval && !isTicketExpired;
  const localizedMetaName = resolveLocalizedLabel(meta?.processNameI18n, lang);
  const demoFallbackName = DEMO_PROCESS_NAMES[processKeyOrId]?.[lang];
  const displayProcessName =
    lang !== 'zh'
      ? (localizedMetaName && !CJK_RE.test(localizedMetaName) ? localizedMetaName : undefined) ||
        demoFallbackName ||
        (meta?.processName && !CJK_RE.test(meta.processName) ? meta.processName : undefined) ||
        processKeyOrId ||
        copy.defaultProcessTitle
      : localizedMetaName || meta?.processName || demoFallbackName || processKeyOrId || copy.defaultProcessTitle;

  return (
    <div className="space-y-2" data-testid="bpmn-start-process-card">
      {/* L1 Semantic Summary Card */}
      <div className="rounded-lg border border-border/60 dark:border-neutral-800 bg-background/70 dark:bg-neutral-950/45 px-3 py-2.5 space-y-2 overflow-hidden">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground truncate">
              <span className="truncate">{initialTitle || displayProcessName}</span>
              {metaLoading && (
                <Loader2 className="w-3 h-3 animate-spin text-muted-foreground shrink-0" />
              )}
            </div>
            {initialTitle && (
              <div className="text-[11px] text-muted-foreground truncate">
                {copy.processPrefix}
                {displayProcessName}
              </div>
            )}
          </div>
          {processKeyOrId && (
            <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted/60 dark:bg-neutral-800/70 text-muted-foreground">
              {processKeyOrId}
            </span>
          )}
        </div>

        {visibleEntries.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 pt-1.5 border-t border-border/40 dark:border-neutral-800/70">
            {visibleEntries.map((item) => (
              <div
                key={item.key}
                className="flex items-baseline gap-1.5 min-w-0 overflow-hidden text-[11px]"
              >
                <span className="text-muted-foreground shrink-0">{item.label}</span>
                <span
                  className="text-foreground/90 font-medium truncate"
                  title={item.displayValue}
                >
                  {item.displayValue}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground pt-1 border-t border-border/40 dark:border-neutral-800/70">
            {copy.noPreviewFields}
          </div>
        )}

        {hiddenCount > 0 && (
          <div className="text-[10px] text-muted-foreground">
            {copy.moreFieldsHint(hiddenCount)}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/40 dark:border-neutral-800/70">
          <div className="flex items-center gap-2">
            {canEditInModal && (
              <button
                type="button"
                data-testid="bpmn-hitl-open-form-btn"
                disabled={isSubmitting}
                onClick={openModal}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border/70 dark:border-neutral-700 bg-background hover:bg-muted/70 dark:bg-neutral-900 dark:hover:bg-neutral-800 text-[11px] font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50"
              >
                <FileEdit className="w-3 h-3" />
                <span>{copy.openFullForm}</span>
              </button>
            )}
          </div>
          <button
            type="button"
            data-testid="bpmn-hitl-toggle-raw-btn"
            onClick={onToggleRawArgs}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 dark:hover:bg-neutral-800/60 transition-colors cursor-pointer"
          >
            <Code2 className="w-3 h-3" />
            <span>{showRawArgs ? copy.hideRawJson : copy.showRawJson}</span>
          </button>
        </div>
      </div>

      {/* L3 Wide Business Form Modal */}
      {isModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4 stm-agent-root"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                closeModal();
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${copy.modalAriaPrefix}${displayProcessName}`}
              className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-xl border border-border dark:border-neutral-800 bg-background dark:bg-neutral-950 text-foreground shadow-2xl overflow-hidden"
            >
              {/* Modal header */}
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-border/70 dark:border-neutral-800 shrink-0">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-foreground truncate">
                    {displayProcessName}
                  </h2>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {copy.modalSubtitle}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={copy.closeForm}
                  disabled={Boolean(modalSavingMode)}
                  onClick={closeModal}
                  className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/70 dark:hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal body */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {modalError && (
                  <div
                    role="alert"
                    data-testid="bpmn-hitl-form-error"
                    className="flex items-start gap-2 rounded-lg border border-red-200/90 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                    <span className="break-words">{modalError}</span>
                  </div>
                )}

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">{copy.titleLabel}</span>
                  <input
                    type="text"
                    value={modalTitle}
                    onChange={(e) => setModalTitle(e.target.value)}
                    placeholder={`${copy.titlePlaceholderPrefix}${displayProcessName}`}
                    className="w-full rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                </label>

                <div className="rounded-lg border border-border/60 dark:border-neutral-800 p-4 bg-muted/15 dark:bg-neutral-900/30">
                  {customFormEntry ? (
                    <customFormEntry.Component
                      context={{ usage: 'apply', data: modalFormData }}
                      value={modalFormData}
                      readonly={false}
                      onChange={(nextVal) => {
                        const merged = { ...modalFormDataRef.current, ...nextVal };
                        modalFormDataRef.current = merged;
                        setModalFormData(merged);
                      }}
                    />
                  ) : hasFormJsSchema && meta?.startCtx?.schema ? (
                    <BpmnEmbed
                      tag="stm-bpmn-form"
                      lang={lang}
                      attributes={{
                        schema: JSON.stringify(meta.startCtx.schema),
                        data: modalInitialJson,
                        usage: 'apply',
                      }}
                      events={{
                        'stm-form-change': handleFormJsChange,
                      }}
                    />
                  ) : (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {fallbackFields.map((key) => {
                          const descriptor = fieldMap.get(key);
                          const value = modalFormData[key];
                          const label = descriptor?.label || key;
                          const options = descriptor?.options ? Object.entries(descriptor.options) : [];
                          const updateField = (nextVal: unknown) => {
                            const merged = { ...modalFormDataRef.current, [key]: nextVal };
                            modalFormDataRef.current = merged;
                            setModalFormData(merged);
                          };

                          return (
                            <label key={key} className="block space-y-1">
                              <span className="text-xs font-medium text-muted-foreground">
                                {label}
                                {descriptor?.required && (
                                  <span className="text-red-500 ml-0.5">*</span>
                                )}
                              </span>
                              {options.length > 0 ? (
                                <select
                                  value={value == null ? '' : String(value)}
                                  onChange={(e) => updateField(e.target.value)}
                                  className="w-full rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                                >
                                  <option value="">{copy.selectPlaceholder}</option>
                                  {options.map(([optVal, optLabel]) => (
                                    <option key={optVal} value={optVal}>
                                      {optLabel}
                                    </option>
                                  ))}
                                </select>
                              ) : typeof value === 'boolean' ? (
                                <div className="flex items-center h-8">
                                  <input
                                    type="checkbox"
                                    checked={value}
                                    onChange={(e) => updateField(e.target.checked)}
                                  />
                                </div>
                              ) : key === 'reason' || (typeof value === 'string' && value.length > 60) ? (
                                <textarea
                                  rows={3}
                                  value={value == null ? '' : String(value)}
                                  onChange={(e) => updateField(e.target.value)}
                                  className="w-full rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                                />
                              ) : (
                                <input
                                  type={
                                    typeof value === 'number' || descriptor?.type === 'number'
                                      ? 'number'
                                      : key.toLowerCase().includes('date')
                                        ? 'date'
                                        : 'text'
                                  }
                                  value={value == null ? '' : String(value)}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const isNumeric =
                                      typeof value === 'number' || descriptor?.type === 'number';
                                    updateField(isNumeric && raw !== '' ? Number(raw) : raw);
                                  }}
                                  className="w-full rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                                />
                              )}
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            closeModal();
                            spaNavigate('/bpm/launch');
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground underline cursor-pointer"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>{copy.goToLaunchPage}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Modal footer */}
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border/70 dark:border-neutral-800 bg-muted/20 dark:bg-neutral-900/40 shrink-0">
                <button
                  type="button"
                  disabled={Boolean(modalSavingMode)}
                  onClick={closeModal}
                  className="px-3 py-1.5 rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 hover:bg-muted/70 dark:hover:bg-neutral-800 text-xs font-medium text-foreground/85 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {copy.cancel}
                </button>
                <button
                  type="button"
                  data-testid="bpmn-hitl-form-save-btn"
                  disabled={Boolean(modalSavingMode) || isSubmitting}
                  onClick={() => void handleSubmitModal('save')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 hover:bg-muted/70 dark:hover:bg-neutral-800 text-xs font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50"
                >
                  {modalSavingMode === 'save' && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>{copy.saveChanges}</span>
                </button>
                {onApprove && (
                  <button
                    type="button"
                    data-testid="bpmn-hitl-form-approve-btn"
                    disabled={Boolean(modalSavingMode) || isSubmitting}
                    onClick={() => void handleSubmitModal('approve')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {modalSavingMode === 'approve' && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{copy.saveAndStart}</span>
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
