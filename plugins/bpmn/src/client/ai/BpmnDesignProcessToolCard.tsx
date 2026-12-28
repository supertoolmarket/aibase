import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ORG_IDENTITY_PICKER_CAPABILITY } from '@supertoolmarket/admin-common';
import {
  apiGet,
  spaNavigate,
  useExtensionCapability,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  Code2,
  ExternalLink,
  GitBranch,
  LayoutTemplate,
  PencilRuler,
  X,
} from 'lucide-react';
import BpmnEmbed from '../BpmnEmbed.js';
import {
  compileProcessBlueprint,
  type BlueprintI18nMap,
  type ProcessDesignBlueprint,
  type ResolvedStepIdentities,
} from '../../shared/process-blueprint-compiler.js';

type CardLang = 'zh' | 'en' | 'ja';
type CardPreviewTab = 'diagram' | 'form';

function extractList(raw: unknown): Array<Record<string, any>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, any>>;
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, any>;
  for (const key of ['items', 'records', 'rows', 'list', 'data']) {
    if (Array.isArray(obj[key])) return obj[key];
  }
  if (obj.data && typeof obj.data === 'object') {
    for (const key of ['items', 'records', 'rows', 'list']) {
      if (Array.isArray(obj.data[key])) return obj.data[key];
    }
  }
  return [];
}

function matchDirectoryId(
  rows: Array<Record<string, any>>,
  keyword: string,
): string | undefined {
  const trimmed = String(keyword || '').trim();
  if (!trimmed || rows.length === 0) return undefined;
  const exactId = rows.find((r) => String(r.id ?? '') === trimmed);
  if (exactId?.id != null) return String(exactId.id);

  const lower = trimmed.toLowerCase();
  const collectStrings = (row: Record<string, any>): string[] => {
    const out: string[] = [];
    for (const field of ['code', 'username', 'name', 'displayName', 'label']) {
      if (typeof row[field] === 'string' && row[field].trim()) {
        out.push(row[field].trim().toLowerCase());
      }
    }
    const i18n = row.i18nName ?? row.i18n_name;
    if (i18n && typeof i18n === 'object') {
      for (const val of Object.values(i18n)) {
        if (typeof val === 'string' && val.trim()) {
          out.push(val.trim().toLowerCase());
        }
      }
    }
    return out;
  };

  const exactMatch = rows.find((r) => collectStrings(r).includes(lower));
  if (exactMatch?.id != null) return String(exactMatch.id);

  const partialMatch = rows.find((r) => collectStrings(r).some((s) => s.includes(lower)));
  return partialMatch?.id != null ? String(partialMatch.id) : undefined;
}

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
    tabDiagram: string;
    tabForm: string;
    openStudioBtn: string;
    showRawJson: string;
    hideRawJson: string;
    openDesignerBtn: string;
    openLaunchBtn: string;
    studioModalTitlePrefix: string;
    closeBtn: string;
    metaSummary: (steps: number, fields: number) => string;
  }
> = {
  zh: {
    draftBadge: '存为草稿',
    publishBadge: '直接发布',
    tabDiagram: 'BPMN 流程图',
    tabForm: '表单样式',
    openStudioBtn: '在流程设计器中打开',
    showRawJson: '查看原始 JSON',
    hideRawJson: '收起原始 JSON',
    openDesignerBtn: '前往流程管理',
    openLaunchBtn: '前往发起申请',
    studioModalTitlePrefix: '流程编排工作台 · ',
    closeBtn: '关闭',
    metaSummary: (steps, fields) => `${steps} 个审批节点 · ${fields} 个表单字段`,
  },
  en: {
    draftBadge: 'Save Draft',
    publishBadge: 'Publish Now',
    tabDiagram: 'BPMN Diagram',
    tabForm: 'Form Preview',
    openStudioBtn: 'Open in Workflow Studio',
    showRawJson: 'View raw JSON',
    hideRawJson: 'Hide raw JSON',
    openDesignerBtn: 'Open Process Manager',
    openLaunchBtn: 'Go to Launch',
    studioModalTitlePrefix: 'Workflow Studio · ',
    closeBtn: 'Close',
    metaSummary: (steps, fields) => `${steps} approval steps · ${fields} fields`,
  },
  ja: {
    draftBadge: '下書き保存',
    publishBadge: '即時公開',
    tabDiagram: 'BPMN フロー図',
    tabForm: 'フォームプレビュー',
    openStudioBtn: 'ワークフローデザイナーで開く',
    showRawJson: '元の JSON を表示',
    hideRawJson: 'JSON を閉じる',
    openDesignerBtn: 'プロセス管理へ',
    openLaunchBtn: '申請開始へ',
    studioModalTitlePrefix: 'ワークフロー編排スタジオ · ',
    closeBtn: '閉じる',
    metaSummary: (steps, fields) => `${steps} 承認ステップ · ${fields} 項目`,
  },
};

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
 * Pluggable preview card for `bpmn_design_process`.
 * - L1 (in chat card): embeds the real `<stm-bpmn-viewer>` BPMN diagram and `<stm-bpmn-form>` FormJS preview.
 * - L3 (modal): mounts the real `<stm-bpmn-integrated-studio>` workbench — zero duplicated designer UI.
 */
export function BpmnDesignProcessToolCard({
  locale,
  status,
  args,
  result,
  isSubmitting,
  showRawArgs,
  onToggleRawArgs,
}: BpmnDesignProcessToolCardProps) {
  const { i18n } = useTranslation();
  const lang = normalizeCardLang(locale || i18n?.language);
  const copy = COPY[lang];
  const orgPicker = useExtensionCapability<any>(ORG_IDENTITY_PICKER_CAPABILITY);

  const blueprint = useMemo<ProcessDesignBlueprint | null>(() => {
    if (!args || typeof args !== 'object') return null;
    if (!Array.isArray(args.fields) || !Array.isArray(args.steps)) return null;
    return args as unknown as ProcessDesignBlueprint;
  }, [args]);

  const [resolvedIdentities, setResolvedIdentities] = useState<ResolvedStepIdentities>({});

  useEffect(() => {
    if (!blueprint) {
      setResolvedIdentities({});
      return;
    }
    const needGroups = blueprint.steps.some((s) => s.approver?.type === 'group');
    const needRoles = blueprint.steps.some((s) => s.approver?.type === 'role');
    const needUsers = blueprint.steps.some((s) => s.approver?.type === 'users');
    if (!needGroups && !needRoles && !needUsers) {
      setResolvedIdentities({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const [groupsRaw, rolesRaw, membersRaw] = await Promise.all([
        needGroups ? apiGet<unknown>('/org/groups?pageSize=100').catch(() => []) : Promise.resolve([]),
        needRoles ? apiGet<unknown>('/roles?pageSize=100').catch(() => []) : Promise.resolve([]),
        needUsers ? apiGet<unknown>('/members?pageSize=100').catch(() => []) : Promise.resolve([]),
      ]);
      if (cancelled) return;

      const groups = extractList(groupsRaw);
      const roles = extractList(rolesRaw);
      const members = extractList(membersRaw);
      const next: ResolvedStepIdentities = {};

      for (const step of blueprint.steps) {
        if (step.approver?.type === 'group') {
          const groupId = matchDirectoryId(groups, step.approver.groupNameOrId);
          if (groupId) next[step.id] = { groupId };
        } else if (step.approver?.type === 'role') {
          const roleId = matchDirectoryId(roles, step.approver.roleNameOrId);
          if (roleId) next[step.id] = { roleId };
        } else if (step.approver?.type === 'users') {
          const userIds = step.approver.namesOrIds.map(
            (nameOrId) => matchDirectoryId(members, nameOrId) || nameOrId,
          );
          if (userIds.length > 0) next[step.id] = { userIds };
        }
      }
      setResolvedIdentities(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [blueprint]);

  const compiled = useMemo(() => {
    if (!blueprint) return null;
    try {
      return compileProcessBlueprint(blueprint, resolvedIdentities);
    } catch {
      return null;
    }
  }, [blueprint, resolvedIdentities]);

  const [previewTab, setPreviewTab] = useState<CardPreviewTab>('diagram');
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioInitialTab, setStudioInitialTab] = useState<'process' | 'form'>('process');
  const [studioInitialDraftJson, setStudioInitialDraftJson] = useState<string>('');
  const [savedCodeOverride, setSavedCodeOverride] = useState<string | null>(null);

  const isCompleted = status === 'completed' || status === 'success';
  const resultObj = result && typeof result === 'object' ? (result as Record<string, any>) : null;
  const persistedCode =
    savedCodeOverride || (isCompleted && resultObj?.success && resultObj?.code ? String(resultObj.code) : null);

  const openStudio = useCallback(() => {
    if (!compiled) return;
    setStudioInitialTab(previewTab === 'form' ? 'form' : 'process');
    setStudioInitialDraftJson(JSON.stringify(compiled.publishDto));
    setStudioOpen(true);
  }, [compiled, previewTab]);

  const closeStudio = useCallback(() => {
    setStudioOpen(false);
  }, []);

  useEffect(() => {
    if (!studioOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeStudio();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [studioOpen, closeStudio]);

  const diagramAttrs = useMemo(
    () => (compiled ? { xml: compiled.bpmnXml } : undefined),
    [compiled],
  );

  const formSchemaJson = useMemo(
    () => (compiled ? JSON.stringify(compiled.formSchema) : ''),
    [compiled],
  );
  const formAttrs = useMemo(
    () => ({ schema: formSchemaJson, data: '{}', usage: 'apply' }),
    [formSchemaJson],
  );

  const studioAttrs = useMemo<Record<string, string | undefined>>(() => {
    if (persistedCode) {
      return {
        code: persistedCode,
        'initial-tab': studioInitialTab,
      };
    }
    return {
      'initial-draft': studioInitialDraftJson,
      'initial-tab': studioInitialTab,
    };
  }, [persistedCode, studioInitialDraftJson, studioInitialTab]);

  const studioProps = useMemo(() => {
    if (!orgPicker) return undefined;
    return {
      starterPicker: orgPicker.starterPicker,
      approverPicker: orgPicker.approverPicker,
      reassignPicker: orgPicker.reassignPicker,
      assignmentUIExtensions: orgPicker.assignmentUIExtensions,
      ccEditor: orgPicker.ccEditor,
    };
  }, [orgPicker]);

  const studioEvents = useMemo(
    () => ({
      exit: () => closeStudio(),
      'code-change': (event: Event) => {
        const detail = (event as CustomEvent<{ code?: string }>).detail;
        if (detail?.code) {
          setSavedCodeOverride(detail.code);
        }
      },
    }),
    [closeStudio],
  );

  if (!blueprint || !compiled) {
    return null;
  }

  const displayName = pickI18n(blueprint.i18nName, blueprint.name || blueprint.code, lang);
  const effectiveMode = blueprint.mode === 'publish' ? 'publish' : 'draft';
  const dataFieldCount = blueprint.fields.filter((f) => f.type !== 'text').length;

  return (
    <div className="space-y-2" data-testid="bpmn-design-process-card">
      <div className="rounded-lg border border-border/60 dark:border-neutral-800 bg-background/70 dark:bg-neutral-950/45 overflow-hidden">
        {/* Card header */}
        <div className="flex items-start justify-between gap-2 px-3 pt-2.5 pb-2">
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-medium text-foreground truncate">{displayName}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
              <span className="font-mono px-1.5 py-0.5 rounded bg-muted/60 dark:bg-neutral-800/70 truncate">
                {compiled.code}
              </span>
              {blueprint.groupName && <span className="truncate">{blueprint.groupName}</span>}
              <span className="text-muted-foreground/75">
                {copy.metaSummary(compiled.normalizedSteps.length, dataFieldCount)}
              </span>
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

        {/* Live embedded preview switcher: real BPMN diagram + real FormJS form */}
        <div className="flex items-center gap-1 px-3 border-t border-b border-border/40 dark:border-neutral-800/70 bg-muted/20 dark:bg-neutral-900/40">
          {(
            [
              { id: 'diagram', label: copy.tabDiagram, icon: GitBranch },
              { id: 'form', label: copy.tabForm, icon: LayoutTemplate },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = previewTab === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`bpmn-design-card-tab-${id}`}
                onClick={() => setPreviewTab(id)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Embedded real preview canvas */}
        <div className="p-2.5 bg-background/80 dark:bg-neutral-950/60">
          {previewTab === 'diagram' ? (
            <div
              data-testid="bpmn-design-live-diagram"
              className="rounded-md border border-border/60 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-hidden"
              style={{ height: 220 }}
            >
              <BpmnEmbed
                tag="stm-bpmn-viewer"
                lang={lang}
                attributes={diagramAttrs}
                style={{ width: '100%', height: '100%' }}
              />
            </div>
          ) : (
            <div
              data-testid="bpmn-design-live-form"
              className="rounded-md border border-border/60 dark:border-neutral-800 bg-card dark:bg-neutral-900 p-2.5 max-h-[300px] overflow-y-auto"
            >
              <BpmnEmbed
                tag="stm-bpmn-form"
                lang={lang}
                attributes={formAttrs}
                style={{ width: '100%', minHeight: 160 }}
              />
            </div>
          )}
        </div>

        {/* Action row */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-border/40 dark:border-neutral-800/70">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="bpmn-design-open-preview-btn"
              disabled={isSubmitting}
              onClick={openStudio}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border/70 dark:border-neutral-700 bg-background hover:bg-muted/70 dark:bg-neutral-900 dark:hover:bg-neutral-800 text-[11px] font-medium text-foreground transition-colors cursor-pointer disabled:opacity-50"
            >
              <PencilRuler className="w-3 h-3" />
              <span>{copy.openStudioBtn}</span>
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

      {/* L3 Modal: Real IntegratedStudioPage (<stm-bpmn-integrated-studio>) */}
      {studioOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/55 backdrop-blur-[1px] p-3 md:p-5 stm-agent-root"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeStudio();
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${copy.studioModalTitlePrefix}${displayName}`}
              className="w-[96vw] max-w-[1480px] h-[90vh] flex flex-col rounded-xl border border-border dark:border-neutral-800 bg-background dark:bg-neutral-950 text-foreground shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border/70 dark:border-neutral-800 shrink-0 bg-muted/25 dark:bg-neutral-900/50">
                <div className="flex items-center gap-2 min-w-0">
                  <PencilRuler className="w-4 h-4 text-primary shrink-0" />
                  <span className="text-xs font-semibold text-foreground truncate">
                    {copy.studioModalTitlePrefix}
                    {displayName}
                  </span>
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted/70 text-muted-foreground shrink-0">
                    {persistedCode || compiled.code}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={copy.closeBtn}
                  onClick={closeStudio}
                  className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/70 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <BpmnEmbed
                  tag="stm-bpmn-integrated-studio"
                  lang={lang}
                  attributes={studioAttrs}
                  properties={studioProps}
                  events={studioEvents}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
