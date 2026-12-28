import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { spaNavigate, useTranslation } from '@supertoolmarket/admin-ui';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Code2,
  ExternalLink,
  Eye,
  GitBranch,
  LayoutTemplate,
  Loader2,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import BpmnEmbed from '../BpmnEmbed.js';
import {
  compileProcessBlueprint,
  type BlueprintApprover,
  type BlueprintField,
  type BlueprintI18nMap,
  type ProcessDesignBlueprint,
} from '../../shared/process-blueprint-compiler.js';

type CardLang = 'zh' | 'en' | 'ja';
type ModalTab = 'workflow' | 'form' | 'settings';

function normalizeCardLang(raw?: string | null): CardLang {
  const lower = (raw || 'zh').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

function pickI18n(
  map: BlueprintI18nMap | undefined,
  fallback: string,
  lang: CardLang,
): string {
  if (map && typeof map === 'object') {
    const val =
      lang === 'en'
        ? map.en_us ?? map.en ?? map.zh_cn ?? map.zh ?? map.ja_jp ?? map.ja
        : lang === 'ja'
          ? map.ja_jp ?? map.ja ?? map.en_us ?? map.en ?? map.zh_cn ?? map.zh
          : map.zh_cn ?? map.zh ?? map.en_us ?? map.en ?? map.ja_jp ?? map.ja;
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return fallback;
}

const COPY: Record<
  CardLang,
  {
    draftBadge: string;
    publishBadge: string;
    startNode: string;
    endNode: string;
    skipBranch: string;
    fieldsTitle: string;
    moreFields: (n: number) => string;
    previewBtn: string;
    showRawJson: string;
    hideRawJson: string;
    openDesignerBtn: string;
    openLaunchBtn: string;
    modalTabWorkflow: string;
    modalTabForm: string;
    modalTabSettings: string;
    modalSubtitle: string;
    closeBtn: string;
    stepDetailTitle: string;
    stepIdLabel: string;
    approverLabel: string;
    conditionLabel: string;
    policyLabel: string;
    allowReject: string;
    noReject: string;
    allowTransfer: string;
    noTransfer: string;
    editableFieldsLabel: string;
    noneLabel: string;
    nameLabel: string;
    modeLabel: string;
    modeDraftDesc: string;
    modePublishDesc: string;
    allowWithdrawLabel: string;
    withdrawMinutesLabel: string;
    matrixTitle: string;
    fieldColumn: string;
    permRequired: string;
    permEditable: string;
    permReadonly: string;
    permHidden: string;
    cancel: string;
    saveChanges: string;
    saveAndCreate: string;
    saveAndPublish: string;
    close: string;
    saveFailed: string;
    defaultCurrentUser: string;
    defaultCurrentDept: string;
    multipleTag: string;
    startHiddenTag: string;
    fieldTypes: Record<string, string>;
    approverLabels: {
      starter: string;
      deptHeadPrimary: string;
      deptHeadAll: string;
      users: (list: string) => string;
      role: (name: string) => string;
      group: (name: string) => string;
      formField: (key: string) => string;
    };
  }
> = {
  zh: {
    draftBadge: '存为草稿',
    publishBadge: '直接发布',
    startNode: '发起',
    endNode: '办结',
    skipBranch: '不满足跳过',
    fieldsTitle: '发起表单字段',
    moreFields: (n) => `还有 ${n} 项字段，点击预览查看全部`,
    previewBtn: '完整预览与调整',
    showRawJson: '查看原始 JSON',
    hideRawJson: '收起原始 JSON',
    openDesignerBtn: '在流程管理中打开',
    openLaunchBtn: '前往发起申请',
    modalTabWorkflow: '流程图预览',
    modalTabForm: '发起表单预览',
    modalTabSettings: '设置与权限矩阵',
    modalSubtitle: '预览审批链路、实时交互表单与节点字段权限，确认后正式落库',
    closeBtn: '关闭',
    stepDetailTitle: '节点配置详情',
    stepIdLabel: '节点 ID',
    approverLabel: '审批人规则',
    conditionLabel: '分支条件',
    policyLabel: '操作权限',
    allowReject: '允许驳回',
    noReject: '禁止驳回',
    allowTransfer: '允许转办',
    noTransfer: '禁止转办',
    editableFieldsLabel: '本节点可编辑/必填',
    noneLabel: '全部只读',
    nameLabel: '流程名称',
    modeLabel: '落库方式',
    modeDraftDesc: '先保存为草稿，可在画布微调后再发布',
    modePublishDesc: '立即部署上线并在「发起申请」页可见',
    allowWithdrawLabel: '允许发起人撤回',
    withdrawMinutesLabel: '撤回时限（分钟）',
    matrixTitle: '节点 × 字段权限矩阵',
    fieldColumn: '字段',
    permRequired: '必填',
    permEditable: '可编辑',
    permReadonly: '只读',
    permHidden: '隐藏',
    cancel: '取消',
    saveChanges: '保存修改',
    saveAndCreate: '保存并确认创建',
    saveAndPublish: '保存并立即发布',
    close: '关闭',
    saveFailed: '保存失败，请检查配置后重试',
    defaultCurrentUser: '默认本人',
    defaultCurrentDept: '默认本部门',
    multipleTag: '多选',
    startHiddenTag: '审批填',
    fieldTypes: {
      userSelect: '选人',
      deptSelect: '选部门',
      filepicker: '文件',
      textfield: '文本',
      textarea: '多行',
      number: '数字',
      select: '下拉',
      date: '日期',
      checkbox: '勾选',
      text: '说明',
    },
    approverLabels: {
      starter: '发起人本人',
      deptHeadPrimary: '主部门负责人',
      deptHeadAll: '所属部门负责人',
      users: (list) => `指定成员：${list}`,
      role: (name) => `角色：${name}`,
      group: (name) => `用户组：${name}`,
      formField: (key) => `表单选人：${key}`,
    },
  },
  en: {
    draftBadge: 'Save Draft',
    publishBadge: 'Publish Now',
    startNode: 'Start',
    endNode: 'End',
    skipBranch: 'Skip otherwise',
    fieldsTitle: 'Form Fields',
    moreFields: (n) => `${n} more field${n === 1 ? '' : 's'} — open preview to view all`,
    previewBtn: 'Preview & Adjust',
    showRawJson: 'View raw JSON',
    hideRawJson: 'Hide raw JSON',
    openDesignerBtn: 'Open in Process Designer',
    openLaunchBtn: 'Go to Launch',
    modalTabWorkflow: 'Workflow',
    modalTabForm: 'Form Preview',
    modalTabSettings: 'Settings & Permissions',
    modalSubtitle: 'Preview the approval flow, live interactive form, and field permission matrix before saving',
    closeBtn: 'Close',
    stepDetailTitle: 'Selected Step Details',
    stepIdLabel: 'Step ID',
    approverLabel: 'Approver Rule',
    conditionLabel: 'Condition',
    policyLabel: 'Actions',
    allowReject: 'Can reject',
    noReject: 'No reject',
    allowTransfer: 'Can transfer',
    noTransfer: 'No transfer',
    editableFieldsLabel: 'Editable / Required here',
    noneLabel: 'All readonly',
    nameLabel: 'Workflow Name',
    modeLabel: 'Save Mode',
    modeDraftDesc: 'Save as draft to fine-tune in the canvas first',
    modePublishDesc: 'Deploy immediately and expose on Launch page',
    allowWithdrawLabel: 'Allow initiator withdrawal',
    withdrawMinutesLabel: 'Withdrawal window (min)',
    matrixTitle: 'Node × Field Permission Matrix',
    fieldColumn: 'Field',
    permRequired: 'Required',
    permEditable: 'Editable',
    permReadonly: 'Readonly',
    permHidden: 'Hidden',
    cancel: 'Cancel',
    saveChanges: 'Save changes',
    saveAndCreate: 'Save & Create',
    saveAndPublish: 'Save & Publish',
    close: 'Close',
    saveFailed: 'Failed to save configuration. Please try again.',
    defaultCurrentUser: 'Current user',
    defaultCurrentDept: 'Current dept',
    multipleTag: 'Multi',
    startHiddenTag: 'Approver',
    fieldTypes: {
      userSelect: 'User',
      deptSelect: 'Dept',
      filepicker: 'File',
      textfield: 'Text',
      textarea: 'Textarea',
      number: 'Number',
      select: 'Select',
      date: 'Date',
      checkbox: 'Check',
      text: 'Banner',
    },
    approverLabels: {
      starter: 'Initiator',
      deptHeadPrimary: 'Primary Dept Head',
      deptHeadAll: 'Dept Head(s)',
      users: (list) => `Users: ${list}`,
      role: (name) => `Role: ${name}`,
      group: (name) => `Group: ${name}`,
      formField: (key) => `Form field: ${key}`,
    },
  },
  ja: {
    draftBadge: '下書き保存',
    publishBadge: '即時公開',
    startNode: '開始',
    endNode: '完了',
    skipBranch: '条件外はスキップ',
    fieldsTitle: 'フォーム項目',
    moreFields: (n) => `他に ${n} 項目あります（プレビューで全件確認）`,
    previewBtn: 'プレビューと調整',
    showRawJson: '元の JSON を表示',
    hideRawJson: 'JSON を閉じる',
    openDesignerBtn: 'プロセス管理で開く',
    openLaunchBtn: '申請開始へ',
    modalTabWorkflow: 'フロー図',
    modalTabForm: 'フォームプレビュー',
    modalTabSettings: '設定・権限マトリクス',
    modalSubtitle: '承認ルート・入力フォーム・項目権限を事前確認して保存します',
    closeBtn: '閉じる',
    stepDetailTitle: 'ステップ詳細',
    stepIdLabel: 'ステップ ID',
    approverLabel: '承認者ルール',
    conditionLabel: '分岐条件',
    policyLabel: '操作権限',
    allowReject: '差戻可',
    noReject: '差戻不可',
    allowTransfer: '委譲可',
    noTransfer: '委譲不可',
    editableFieldsLabel: '編集・必須項目',
    noneLabel: 'すべて読取専用',
    nameLabel: 'フロー名',
    modeLabel: '保存方式',
    modeDraftDesc: '下書き保存してデザイナーで微調整してから公開',
    modePublishDesc: '即時デプロイし「申請開始」ページへ公開',
    allowWithdrawLabel: '申請者の取下げを許可',
    withdrawMinutesLabel: '取下げ期限（分）',
    matrixTitle: 'ノード × 項目権限マトリクス',
    fieldColumn: '項目',
    permRequired: '必須',
    permEditable: '編集可',
    permReadonly: '読取専用',
    permHidden: '非表示',
    cancel: 'キャンセル',
    saveChanges: '変更を保存',
    saveAndCreate: '保存して作成',
    saveAndPublish: '保存して公開',
    close: '閉じる',
    saveFailed: '保存に失敗しました。内容を確認してください。',
    defaultCurrentUser: '本人自動',
    defaultCurrentDept: '自部門自動',
    multipleTag: '複数可',
    startHiddenTag: '承認時入力',
    fieldTypes: {
      userSelect: 'ユーザー',
      deptSelect: '部門',
      filepicker: 'ファイル',
      textfield: 'テキスト',
      textarea: '複数行',
      number: '数値',
      select: '選択',
      date: '日付',
      checkbox: 'チェック',
      text: '説明',
    },
    approverLabels: {
      starter: '申請者本人',
      deptHeadPrimary: '主部門長',
      deptHeadAll: '所属部門長',
      users: (list) => `指定メンバー: ${list}`,
      role: (name) => `ロール: ${name}`,
      group: (name) => `グループ: ${name}`,
      formField: (key) => `フォーム項目: ${key}`,
    },
  },
};

function formatApprover(approver: BlueprintApprover | undefined, lang: CardLang): string {
  const labels = COPY[lang].approverLabels;
  if (!approver) return '—';
  switch (approver.type) {
    case 'starter':
      return labels.starter;
    case 'dept_head':
      return approver.scope === 'all' ? labels.deptHeadAll : labels.deptHeadPrimary;
    case 'users':
      return labels.users((approver.namesOrIds ?? []).join(', '));
    case 'role':
      return labels.role(approver.roleNameOrId);
    case 'group':
      return labels.group(approver.groupNameOrId);
    case 'form_user_field':
      return labels.formField(approver.fieldKey);
  }
}

export interface BpmnDesignProcessToolCardProps {
  toolName: string;
  toolCallId?: string;
  locale?: string;
  status: string;
  args?: Record<string, unknown>;
  result?: unknown;
  isWaitingApproval: boolean;
  isTicketExpired: boolean;
  isSubmitting: boolean;
  showRawArgs: boolean;
  onToggleRawArgs: () => void;
  onApplyModifiedArgs: (
    nextArgs: Record<string, unknown>,
    options?: { approve?: boolean },
  ) => Promise<void>;
  onApprove?: (finalArgs?: Record<string, unknown>) => void | Promise<void>;
}

/**
 * Pluggable L1 semantic summary card + L3 wide portal preview modal for `bpmn_design_process`.
 * Uses the shared deterministic compiler to render live workflow preview, FormJS preview,
 * and node/field permission matrix without a backend roundtrip.
 */
export function BpmnDesignProcessToolCard({
  locale,
  status,
  args,
  result,
  isWaitingApproval,
  isTicketExpired,
  isSubmitting,
  showRawArgs,
  onToggleRawArgs,
  onApplyModifiedArgs,
  onApprove,
}: BpmnDesignProcessToolCardProps) {
  const { i18n } = useTranslation();
  const lang = normalizeCardLang(locale || i18n?.language);
  const copy = COPY[lang];

  const blueprint = useMemo<ProcessDesignBlueprint | null>(() => {
    if (!args || typeof args !== 'object') return null;
    if (!Array.isArray(args.fields) || !Array.isArray(args.steps)) return null;
    return args as unknown as ProcessDesignBlueprint;
  }, [args]);

  const compiled = useMemo(() => {
    if (!blueprint) return null;
    try {
      return compileProcessBlueprint(blueprint);
    } catch {
      return null;
    }
  }, [blueprint]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ModalTab>('workflow');
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [draftName, setDraftName] = useState('');
  const [draftMode, setDraftMode] = useState<'draft' | 'publish'>('draft');
  const [draftAllowWithdraw, setDraftAllowWithdraw] = useState(false);
  const [draftWithdrawMinutes, setDraftWithdrawMinutes] = useState(10);
  const [modalError, setModalError] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState<'save' | 'approve' | null>(null);

  const canEdit = isWaitingApproval && !isTicketExpired;
  const isCompleted = status === 'completed' || status === 'success';
  const resultObj = result && typeof result === 'object' ? (result as Record<string, any>) : null;

  const openModal = useCallback(() => {
    if (!blueprint || !compiled) return;
    setDraftName(blueprint.name || compiled.name);
    setDraftMode(blueprint.mode === 'publish' ? 'publish' : 'draft');
    setDraftAllowWithdraw(Boolean(blueprint.policy?.allowStarterWithdraw));
    setDraftWithdrawMinutes(Number(blueprint.policy?.withdrawTimeLimitMinutes) || 10);
    setSelectedStepId(compiled.normalizedSteps[0]?.id || '');
    setActiveTab('workflow');
    setModalError(null);
    setIsModalOpen(true);
  }, [blueprint, compiled]);

  const closeModal = useCallback(() => {
    if (savingMode) return;
    setIsModalOpen(false);
    setModalError(null);
  }, [savingMode]);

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

  const handleSubmitModal = useCallback(
    async (action: 'save' | 'approve') => {
      if (!blueprint) return;
      setModalError(null);
      const nextArgs: Record<string, unknown> = {
        ...args,
        name: draftName.trim() || blueprint.name,
        mode: draftMode,
        policy: {
          ...(blueprint.policy ?? {}),
          allowStarterWithdraw: draftAllowWithdraw,
          withdrawTimeLimitMinutes: Math.max(1, Math.min(1440, Math.round(draftWithdrawMinutes) || 10)),
        },
      };
      setSavingMode(action);
      try {
        await onApplyModifiedArgs(nextArgs, { approve: action === 'approve' });
        setIsModalOpen(false);
      } catch (err: any) {
        setModalError(err?.message || copy.saveFailed);
      } finally {
        setSavingMode(null);
      }
    },
    [
      args,
      blueprint,
      copy.saveFailed,
      draftAllowWithdraw,
      draftMode,
      draftName,
      draftWithdrawMinutes,
      onApplyModifiedArgs,
    ],
  );

  if (!blueprint || !compiled) {
    return null;
  }

  const displayName = pickI18n(blueprint.i18nName, blueprint.name || blueprint.code, lang);
  const dataFields = blueprint.fields.filter((f) => f.type !== 'text');
  const visibleFields = dataFields.slice(0, 6);
  const hiddenFieldsCount = Math.max(0, dataFields.length - visibleFields.length);
  const activeStep =
    compiled.normalizedSteps.find((s) => s.id === selectedStepId) ?? compiled.normalizedSteps[0];

  const renderFieldTags = (field: BlueprintField) => {
    const tags: string[] = [copy.fieldTypes[field.type] || field.type];
    if (field.type === 'userSelect' && field.defaultToCurrentUser) tags.push(copy.defaultCurrentUser);
    if (field.type === 'deptSelect' && field.defaultToCurrentDept) tags.push(copy.defaultCurrentDept);
    if (field.multiple) tags.push(copy.multipleTag);
    if (field.startHidden) tags.push(copy.startHiddenTag);
    return tags;
  };

  const permBadgeClass = (perm: string) => {
    switch (perm) {
      case 'required':
        return 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20';
      case 'editable':
        return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20';
      case 'hidden':
        return 'bg-muted/60 text-muted-foreground/60 border-border/50';
      default:
        return 'bg-muted/35 text-muted-foreground border-border/50';
    }
  };

  const permLabel = (perm: string) => {
    switch (perm) {
      case 'required':
        return copy.permRequired;
      case 'editable':
        return copy.permEditable;
      case 'hidden':
        return copy.permHidden;
      default:
        return copy.permReadonly;
    }
  };

  const effectiveMode = blueprint.mode === 'publish' ? 'publish' : 'draft';

  return (
    <div className="space-y-2" data-testid="bpmn-design-process-card">
      {/* L1 Semantic Summary Card */}
      <div className="rounded-lg border border-border/60 dark:border-neutral-800 bg-background/70 dark:bg-neutral-950/45 px-3 py-2.5 space-y-2.5 overflow-hidden">
        {/* Title + code + mode pill */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-medium text-foreground truncate">{displayName}</div>
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span className="font-mono px-1.5 py-0.5 rounded bg-muted/60 dark:bg-neutral-800/70 truncate">
                {compiled.code}
              </span>
              {blueprint.groupName && <span className="truncate">{blueprint.groupName}</span>}
            </div>
          </div>
          <span
            className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${
              effectiveMode === 'publish'
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
                : 'bg-muted/70 text-muted-foreground border-border/70'
            }`}
          >
            {effectiveMode === 'publish' ? copy.publishBadge : copy.draftBadge}
          </span>
        </div>

        {/* Mini workflow pipeline */}
        <div className="flex flex-wrap items-center gap-1 pt-1.5 border-t border-border/40 dark:border-neutral-800/70 text-[10px]">
          <span className="px-1.5 py-0.5 rounded-full bg-muted/70 text-muted-foreground font-medium">
            {copy.startNode}
          </span>
          {compiled.normalizedSteps.map((step) => (
            <React.Fragment key={step.id}>
              <ArrowRight className="w-3 h-3 text-muted-foreground/50 shrink-0" />
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border/60 dark:border-neutral-700 bg-card dark:bg-neutral-900 text-foreground/90 max-w-full">
                {step.condition && (
                  <span className="font-mono text-[9px] text-amber-700 dark:text-amber-300 bg-amber-500/10 px-1 rounded">
                    ?
                  </span>
                )}
                <span className="truncate font-medium">{step.name}</span>
              </span>
            </React.Fragment>
          ))}
          <ArrowRight className="w-3 h-3 text-muted-foreground/50 shrink-0" />
          <span className="px-1.5 py-0.5 rounded-full bg-muted/70 text-muted-foreground font-medium">
            {copy.endNode}
          </span>
        </div>

        {/* Form fields pills */}
        <div className="space-y-1 pt-1.5 border-t border-border/40 dark:border-neutral-800/70">
          <div className="text-[10px] text-muted-foreground">{copy.fieldsTitle}</div>
          <div className="flex flex-wrap gap-1.5">
            {visibleFields.map((field) => (
              <span
                key={field.key}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border/55 dark:border-neutral-800 bg-muted/30 dark:bg-neutral-900/60 text-[10px] text-foreground/85"
              >
                <span>
                  {pickI18n(field.labelI18n, field.label, lang)}
                  {field.required && <span className="text-rose-500 ml-0.5">*</span>}
                </span>
                <span className="text-[9px] text-muted-foreground/80 font-mono">
                  {renderFieldTags(field).join('·')}
                </span>
              </span>
            ))}
          </div>
          {hiddenFieldsCount > 0 && (
            <div className="text-[10px] text-muted-foreground">{copy.moreFields(hiddenFieldsCount)}</div>
          )}
        </div>

        {/* Action row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/40 dark:border-neutral-800/70">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="bpmn-design-open-preview-btn"
              onClick={openModal}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border/70 dark:border-neutral-700 bg-background hover:bg-muted/70 dark:bg-neutral-900 dark:hover:bg-neutral-800 text-[11px] font-medium text-foreground transition-colors cursor-pointer"
            >
              <Eye className="w-3 h-3" />
              <span>{copy.previewBtn}</span>
            </button>
            {isCompleted && resultObj?.success && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    spaNavigate(
                      resultObj.designerPath || `/bpm/models?code=${encodeURIComponent(compiled.code)}`,
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-primary/10 text-primary hover:bg-primary/15 text-[11px] font-medium transition-colors cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{copy.openDesignerBtn}</span>
                </button>
                {resultObj.mode === 'publish' && (
                  <button
                    type="button"
                    onClick={() => spaNavigate(resultObj.launchPath || '/bpm/launch')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{copy.openLaunchBtn}</span>
                  </button>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            data-testid="bpmn-design-toggle-raw-btn"
            onClick={onToggleRawArgs}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 dark:hover:bg-neutral-800/60 transition-colors cursor-pointer"
          >
            <Code2 className="w-3 h-3" />
            <span>{showRawArgs ? copy.hideRawJson : copy.showRawJson}</span>
          </button>
        </div>
      </div>

      {/* L3 Wide Portal Preview Modal */}
      {isModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4 stm-agent-root"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeModal();
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={displayName}
              className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-xl border border-border dark:border-neutral-800 bg-background dark:bg-neutral-950 text-foreground shadow-2xl overflow-hidden"
            >
              {/* Modal header */}
              <div className="px-5 pt-3.5 pb-0 border-b border-border/70 dark:border-neutral-800 shrink-0 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-foreground truncate">{displayName}</h2>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted/60 text-muted-foreground">
                        {compiled.code}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                      {copy.modalSubtitle}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={copy.closeBtn}
                    disabled={Boolean(savingMode)}
                    onClick={closeModal}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/70 dark:hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* 3 tabs */}
                <div className="flex items-center gap-1 -mb-px">
                  {(
                    [
                      { id: 'workflow', label: copy.modalTabWorkflow, icon: GitBranch },
                      { id: 'form', label: copy.modalTabForm, icon: LayoutTemplate },
                      { id: 'settings', label: copy.modalTabSettings, icon: Settings2 },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => {
                    const active = activeTab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        data-testid={`bpmn-design-tab-${id}`}
                        onClick={() => setActiveTab(id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                          active
                            ? 'border-primary text-foreground'
                            : 'border-transparent text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Modal body */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {modalError && (
                  <div
                    role="alert"
                    data-testid="bpmn-design-modal-error"
                    className="flex items-start gap-2 rounded-lg border border-red-200/90 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                    <span className="break-words">{modalError}</span>
                  </div>
                )}

                {activeTab === 'workflow' && (
                  <div className="space-y-4">
                    {/* Interactive visual workflow canvas */}
                    <div className="rounded-xl border border-border/70 dark:border-neutral-800 bg-muted/20 dark:bg-neutral-900/40 p-6 overflow-x-auto">
                      <div className="inline-flex items-center gap-3 min-w-max mx-auto">
                        {/* Start */}
                        <div className="flex flex-col items-center gap-1">
                          <div className="w-10 h-10 rounded-full border-2 border-emerald-500 bg-emerald-500/10 flex items-center justify-center text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            {copy.startNode}
                          </div>
                        </div>

                        {compiled.normalizedSteps.map((step) => {
                          const isSelected = activeStep?.id === step.id;
                          return (
                            <React.Fragment key={step.id}>
                              <ArrowRight className="w-4 h-4 text-muted-foreground/60 shrink-0" />
                              <div className="flex flex-col items-center gap-1.5">
                                {step.condition && (
                                  <div className="px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-[10px] font-mono text-amber-800 dark:text-amber-300 max-w-[180px] truncate">
                                    {step.conditionLabel || step.condition}
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setSelectedStepId(step.id)}
                                  className={`w-44 rounded-lg border px-3 py-2.5 text-left transition-all cursor-pointer ${
                                    isSelected
                                      ? 'border-primary ring-2 ring-primary/15 bg-card dark:bg-neutral-900 shadow-sm'
                                      : 'border-border dark:border-neutral-700 bg-card/80 dark:bg-neutral-900/70 hover:border-primary/50'
                                  }`}
                                >
                                  <div className="text-xs font-semibold text-foreground truncate">
                                    {step.name}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                                    {formatApprover(step.approver, lang)}
                                  </div>
                                </button>
                                {step.condition && (
                                  <div className="text-[10px] text-muted-foreground/75">
                                    ↳ {copy.skipBranch}
                                  </div>
                                )}
                              </div>
                            </React.Fragment>
                          );
                        })}

                        <ArrowRight className="w-4 h-4 text-muted-foreground/60 shrink-0" />
                        <div className="w-10 h-10 rounded-full border-4 border-neutral-500/60 bg-muted flex items-center justify-center text-[11px] font-medium text-muted-foreground">
                          {copy.endNode}
                        </div>
                      </div>
                    </div>

                    {/* Selected step detail panel */}
                    {activeStep && (
                      <div className="rounded-lg border border-border/70 dark:border-neutral-800 bg-card dark:bg-neutral-900/60 p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5 text-primary" />
                            {copy.stepDetailTitle}: {activeStep.name}
                          </span>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {copy.stepIdLabel}: {activeStep.id}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div>
                            <div className="text-[11px] text-muted-foreground">{copy.approverLabel}</div>
                            <div className="font-medium text-foreground mt-0.5">
                              {formatApprover(activeStep.approver, lang)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">{copy.policyLabel}</div>
                            <div className="flex flex-wrap gap-1.5 mt-0.5">
                              <span className="px-1.5 py-0.5 rounded text-[10px] border border-border/60 bg-muted/40">
                                {activeStep.allowReject ? copy.allowReject : copy.noReject}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] border border-border/60 bg-muted/40">
                                {activeStep.allowTransfer ? copy.allowTransfer : copy.noTransfer}
                              </span>
                            </div>
                          </div>
                          {activeStep.condition && (
                            <div className="sm:col-span-2">
                              <div className="text-[11px] text-muted-foreground">{copy.conditionLabel}</div>
                              <code className="inline-block mt-0.5 px-2 py-0.5 rounded bg-amber-500/10 text-amber-800 dark:text-amber-300 text-[11px]">
                                ${`{${activeStep.condition}}`}
                              </code>
                            </div>
                          )}
                          <div className="sm:col-span-2">
                            <div className="text-[11px] text-muted-foreground">
                              {copy.editableFieldsLabel}
                            </div>
                            <div className="flex flex-wrap gap-1.5 mt-1">
                              {[
                                ...(activeStep.requiredFields ?? []).map((k) => ({ key: k, kind: 'required' })),
                                ...(activeStep.editableFields ?? []).map((k) => ({ key: k, kind: 'editable' })),
                              ].length > 0 ? (
                                [
                                  ...(activeStep.requiredFields ?? []).map((k) => ({ key: k, kind: 'required' })),
                                  ...(activeStep.editableFields ?? []).map((k) => ({ key: k, kind: 'editable' })),
                                ].map((item) => (
                                  <span
                                    key={`${item.kind}-${item.key}`}
                                    className={`px-1.5 py-0.5 rounded text-[10px] border ${permBadgeClass(item.kind)}`}
                                  >
                                    {item.key} · {permLabel(item.kind)}
                                  </span>
                                ))
                              ) : (
                                <span className="text-[11px] text-muted-foreground">{copy.noneLabel}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'form' && (
                  <div className="rounded-lg border border-border/70 dark:border-neutral-800 p-4 bg-muted/10 dark:bg-neutral-900/30 min-h-[260px]">
                    <BpmnEmbed
                      tag="stm-bpmn-form"
                      lang={lang}
                      attributes={{
                        schema: JSON.stringify(compiled.formSchema),
                        data: '{}',
                        usage: 'apply',
                      }}
                    />
                  </div>
                )}

                {activeTab === 'settings' && (
                  <div className="space-y-5">
                    {/* Editable basic settings when waiting approval */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">{copy.nameLabel}</span>
                        <input
                          type="text"
                          disabled={!canEdit}
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          className="w-full rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-3 py-1.5 text-xs text-foreground disabled:opacity-60"
                        />
                      </label>

                      <div className="space-y-1">
                        <div className="text-xs font-medium text-muted-foreground">{copy.modeLabel}</div>
                        <div className="grid grid-cols-2 gap-2">
                          {(['draft', 'publish'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              disabled={!canEdit}
                              onClick={() => setDraftMode(m)}
                              className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                                draftMode === m
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border dark:border-neutral-700 text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {draftMode === m && <Check className="w-3 h-3" />}
                              <span>{m === 'publish' ? copy.publishBadge : copy.draftBadge}</span>
                            </button>
                          ))}
                        </div>
                        <p className="text-[10px] text-muted-foreground">
                          {draftMode === 'publish' ? copy.modePublishDesc : copy.modeDraftDesc}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2 sm:col-span-2">
                        <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!canEdit}
                            checked={draftAllowWithdraw}
                            onChange={(e) => setDraftAllowWithdraw(e.target.checked)}
                          />
                          <span>{copy.allowWithdrawLabel}</span>
                        </label>
                        {draftAllowWithdraw && (
                          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                            <span>{copy.withdrawMinutesLabel}</span>
                            <input
                              type="number"
                              min={1}
                              max={1440}
                              disabled={!canEdit}
                              value={draftWithdrawMinutes}
                              onChange={(e) => setDraftWithdrawMinutes(Number(e.target.value) || 10)}
                              className="w-20 rounded border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 px-2 py-1 text-xs text-foreground"
                            />
                          </label>
                        )}
                      </div>
                    </div>

                    {/* Node x Field permission matrix */}
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-foreground">{copy.matrixTitle}</div>
                      <div className="overflow-x-auto rounded-lg border border-border/70 dark:border-neutral-800">
                        <table className="w-full text-[11px] border-collapse">
                          <thead>
                            <tr className="bg-muted/40 dark:bg-neutral-900/70 border-b border-border/60">
                              <th className="text-left px-3 py-2 font-medium text-muted-foreground whitespace-nowrap">
                                {copy.fieldColumn}
                              </th>
                              <th className="text-center px-2.5 py-2 font-medium text-muted-foreground whitespace-nowrap">
                                {copy.startNode}
                              </th>
                              {compiled.normalizedSteps.map((step) => (
                                <th
                                  key={step.id}
                                  className="text-center px-2.5 py-2 font-medium text-muted-foreground whitespace-nowrap"
                                >
                                  {step.name}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {dataFields.map((field) => (
                              <tr
                                key={field.key}
                                className="border-b border-border/40 dark:border-neutral-800/70 last:border-b-0"
                              >
                                <td className="px-3 py-2 font-medium text-foreground whitespace-nowrap">
                                  {pickI18n(field.labelI18n, field.label, lang)}
                                  <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                                    {field.key}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2 text-center">
                                  <span
                                    className={`inline-block px-1.5 py-0.5 rounded border text-[10px] ${permBadgeClass(
                                      compiled.permissions.start?.[field.key] || 'readonly',
                                    )}`}
                                  >
                                    {permLabel(compiled.permissions.start?.[field.key] || 'readonly')}
                                  </span>
                                </td>
                                {compiled.normalizedSteps.map((step) => {
                                  const p = compiled.permissions[step.id]?.[field.key] || 'readonly';
                                  return (
                                    <td key={step.id} className="px-2.5 py-2 text-center">
                                      <span
                                        className={`inline-block px-1.5 py-0.5 rounded border text-[10px] ${permBadgeClass(p)}`}
                                      >
                                        {permLabel(p)}
                                      </span>
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Modal footer */}
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border/70 dark:border-neutral-800 bg-muted/20 dark:bg-neutral-900/40 shrink-0">
                {canEdit ? (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(savingMode)}
                      onClick={closeModal}
                      className="px-3 py-1.5 rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 hover:bg-muted/70 text-xs font-medium text-foreground/85 cursor-pointer disabled:opacity-50"
                    >
                      {copy.cancel}
                    </button>
                    <button
                      type="button"
                      data-testid="bpmn-design-modal-save-btn"
                      disabled={Boolean(savingMode) || isSubmitting}
                      onClick={() => void handleSubmitModal('save')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 hover:bg-muted/70 text-xs font-medium text-foreground cursor-pointer disabled:opacity-50"
                    >
                      {savingMode === 'save' && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{copy.saveChanges}</span>
                    </button>
                    {onApprove && (
                      <button
                        type="button"
                        data-testid="bpmn-design-modal-approve-btn"
                        disabled={Boolean(savingMode) || isSubmitting}
                        onClick={() => void handleSubmitModal('approve')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {savingMode === 'approve' && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>{draftMode === 'publish' ? copy.saveAndPublish : copy.saveAndCreate}</span>
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={closeModal}
                    className="px-3 py-1.5 rounded-md border border-border dark:border-neutral-700 bg-background dark:bg-neutral-900 hover:bg-muted/70 text-xs font-medium text-foreground cursor-pointer"
                  >
                    {copy.close}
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
