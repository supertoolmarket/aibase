import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiGet } from '@supertoolmarket/admin-ui';
import { BpmnEmbed } from '@supertoolmarket/admin-plugin-bpmn/client';
import {
  AlertCircle,
  Clock,
  FileText,
  GitBranch,
  History,
  Loader2,
  X,
} from 'lucide-react';
import {
  LEAVE_TYPE_META,
  STATUS_META,
  pickLocalizedText,
  type LeaveDocumentResponse,
  type LeaveRecordItem,
  type LeaveUiLang,
} from './types.js';

type DrawerTab = 'form' | 'timeline' | 'diagram';

const COPY: Record<
  LeaveUiLang,
  {
    originalFormTab: string;
    timelineTab: string;
    diagramTab: string;
    loading: string;
    loadFailed: string;
    noForm: string;
    noTimeline: string;
    noDiagram: string;
    daysUnit: string;
    dateRange: string;
    reason: string;
    applicant: string;
    dept: string;
    close: string;
    readOnlyHint: string;
  }
> = {
  zh: {
    originalFormTab: '原申请单据',
    timelineTab: '审批轨迹',
    diagramTab: '流程图',
    loading: '正在加载原始单据与审批记录...',
    loadFailed: '加载原始单据失败',
    noForm: '当前记录未关联表单快照，以下为台账摘要信息。',
    noTimeline: '暂无审批轨迹记录',
    noDiagram: '未找到对应的 BPMN 流程图',
    daysUnit: '天',
    dateRange: '请假时间',
    reason: '请假事由',
    applicant: '申请人',
    dept: '所属部门',
    close: '关闭',
    readOnlyHint: '由 <stm-bpmn-form> Web Component 只读回放',
  },
  en: {
    originalFormTab: 'Original Form',
    timelineTab: 'Approval Timeline',
    diagramTab: 'Workflow Diagram',
    loading: 'Loading original leave form and approval history...',
    loadFailed: 'Failed to load original leave document',
    noForm: 'No form snapshot is linked to this record. Showing ledger summary below.',
    noTimeline: 'No approval timeline entries yet.',
    noDiagram: 'No BPMN workflow diagram found.',
    daysUnit: 'd',
    dateRange: 'Date Range',
    reason: 'Reason',
    applicant: 'Applicant',
    dept: 'Department',
    close: 'Close',
    readOnlyHint: 'Read-only replay via <stm-bpmn-form> Web Component',
  },
  ja: {
    originalFormTab: '元の申請書',
    timelineTab: '承認履歴',
    diagramTab: 'フロー図',
    loading: '元の申請書と承認履歴を読み込んでいます...',
    loadFailed: '元の申請書の読み込みに失敗しました',
    noForm: 'フォームスナップショットが見つからないため、台帳概要を表示します。',
    noTimeline: '承認履歴はまだありません。',
    noDiagram: '対応する BPMN フロー図が見つかりません。',
    daysUnit: '日',
    dateRange: '期間',
    reason: '理由',
    applicant: '申請者',
    dept: '所属部門',
    close: '閉じる',
    readOnlyHint: '<stm-bpmn-form> Web Component による閲覧専用再生',
  },
};

function formatDateTime(raw?: string | null, lang: LeaveUiLang = 'zh'): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  const locale = lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : 'zh-CN';
  return d.toLocaleString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export interface LeaveDocumentDrawerProps {
  record: LeaveRecordItem | null;
  lang: LeaveUiLang;
  onClose: () => void;
}

export function LeaveDocumentDrawer({ record, lang, onClose }: LeaveDocumentDrawerProps) {
  const copy = COPY[lang];
  const [activeTab, setActiveTab] = useState<DrawerTab>('form');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<LeaveDocumentResponse | null>(null);

  useEffect(() => {
    if (!record) {
      setDoc(null);
      setError(null);
      setActiveTab('form');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setDoc(null);
    setActiveTab('form');

    void apiGet<LeaveDocumentResponse>(`/hr-leave/records/${encodeURIComponent(record.id)}/document`)
      .then((res) => {
        if (cancelled) return;
        const payload = (res as any)?.data ?? res;
        setDoc(payload);
      })
      .catch((err) => {
        if (cancelled) return;
        setError((err as Error)?.message || copy.loadFailed);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [record, copy.loadFailed]);

  useEffect(() => {
    if (!record) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [record, onClose]);

  const formAttrs = useMemo(() => {
    if (!doc?.formContext?.schema) return undefined;
    return {
      schema: JSON.stringify(doc.formContext.schema),
      data: JSON.stringify(doc.formContext.data ?? {}),
      usage: 'view',
    };
  }, [doc?.formContext]);

  const diagramAttrs = useMemo(() => {
    if (!doc?.bpmnXml) return undefined;
    return { xml: doc.bpmnXml };
  }, [doc?.bpmnXml]);

  if (!record || typeof document === 'undefined') {
    return null;
  }

  const applicantDisplay = pickLocalizedText(record.applicantI18nName, record.applicantName, lang);
  const deptDisplay = pickLocalizedText(record.deptI18nName, record.deptName, lang);
  const statusMeta = STATUS_META[record.approvalStatus] || STATUS_META.RUNNING;
  const typeMeta = LEAVE_TYPE_META[record.leaveType] || LEAVE_TYPE_META.other;
  const comments = Array.isArray(doc?.detail?.comments) ? doc!.detail!.comments! : [];

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`${record.recordNo} - ${applicantDisplay}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-3xl flex-col bg-background text-foreground shadow-2xl border-l border-border">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{record.recordNo}</span>
              <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${typeMeta.className}`}>
                {typeMeta.labels[lang]}
              </span>
              <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.className}`}>
                {statusMeta.labels[lang]}
              </span>
            </div>
            <h2 className="truncate text-base font-semibold">
              {applicantDisplay}
              {deptDisplay ? ` · ${deptDisplay}` : ''}
              <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">
                {record.days} {copy.daysUnit}
              </span>
            </h2>
            <p className="text-[11px] text-muted-foreground">{copy.readOnlyHint}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.close}
            className="cursor-pointer rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-border px-5 pt-2">
          {[
            { id: 'form' as const, label: copy.originalFormTab, icon: FileText },
            { id: 'timeline' as const, label: `${copy.timelineTab}${comments.length ? ` (${comments.length})` : ''}`, icon: History },
            { id: 'diagram' as const, label: copy.diagramTab, icon: GitBranch },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="size-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              <span>{copy.loading}</span>
            </div>
          ) : activeTab === 'form' ? (
            formAttrs ? (
              <div className="rounded-lg border border-border/70 bg-card p-3">
                <BpmnEmbed
                  tag="stm-bpmn-form"
                  attributes={formAttrs}
                  style={{ height: 'auto', minHeight: 320, overflow: 'visible' }}
                />
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-xs text-muted-foreground">{copy.noForm}</p>
                <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-card p-4 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">{copy.applicant}</dt>
                    <dd className="mt-1 font-medium">{applicantDisplay}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{copy.dept}</dt>
                    <dd className="mt-1 font-medium">{deptDisplay || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{copy.dateRange}</dt>
                    <dd className="mt-1 font-medium tabular-nums">
                      {record.startDate || '—'} ~ {record.endDate || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{copy.reason}</dt>
                    <dd className="mt-1 font-medium">{record.reason || '—'}</dd>
                  </div>
                </dl>
              </div>
            )
          ) : activeTab === 'timeline' ? (
            comments.length === 0 ? (
              <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
                {copy.noTimeline}
              </div>
            ) : (
              <ol className="relative space-y-4 border-l border-border pl-5">
                {comments.map((item, idx) => (
                  <li key={item.id || idx} className="relative">
                    <span className="absolute -left-[25px] top-1 flex size-2.5 rounded-full border-2 border-background bg-primary" />
                    <div className="rounded-lg border border-border/70 bg-card p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="font-medium">
                          {item.nodeName || 'Approval'}
                          {(item.approverName || item.userName) && (
                            <span className="ml-2 font-normal text-muted-foreground">
                              {item.approverName || item.userName}
                            </span>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                          <Clock className="size-3" />
                          {formatDateTime(item.createdAt, lang)}
                        </span>
                      </div>
                      {item.action && (
                        <div className="mt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {item.action}
                        </div>
                      )}
                      {(item.comment || item.message) && (
                        <p className="mt-1.5 text-xs text-foreground/90">
                          {item.comment || item.message}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )
          ) : diagramAttrs ? (
            <div className="h-[440px] w-full overflow-hidden rounded-lg border border-border/70 bg-card">
              <BpmnEmbed tag="stm-bpmn-viewer" attributes={diagramAttrs} style={{ height: '440px' }} />
            </div>
          ) : (
            <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
              {copy.noDiagram}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
