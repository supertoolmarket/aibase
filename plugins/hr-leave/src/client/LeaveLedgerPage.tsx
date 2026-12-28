import React, { useCallback, useEffect, useState } from 'react';
import {
  apiGet,
  apiPost,
  spaNavigate,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  AlertCircle,
  CalendarCheck,
  FileText,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { LeaveDocumentDrawer } from './LeaveDocumentDrawer.js';
import {
  LEAVE_TYPE_META,
  STATUS_META,
  normalizeUiLang,
  pickLocalizedText,
  type LeaveListResponse,
  type LeaveRecordItem,
  type LeaveStats,
  type LeaveUiLang,
} from './types.js';

const COPY: Record<
  LeaveUiLang,
  {
    title: string;
    subtitle: string;
    syncBtn: string;
    newBtn: string;
    statTotal: string;
    statRunning: string;
    statApproved: string;
    statApprovedDays: string;
    searchPlaceholder: string;
    allTypes: string;
    allStatuses: string;
    clearBtn: string;
    colRecordNo: string;
    colApplicant: string;
    colType: string;
    colDates: string;
    colDays: string;
    colStatus: string;
    colSubmitted: string;
    colAction: string;
    viewForm: string;
    empty: string;
    loadFailed: string;
    daysUnit: string;
    totalSummary: (total: number) => string;
  }
> = {
  zh: {
    title: '请假台账',
    subtitle: '自动同步 BPMN 员工请假流程，支持按条件筛选并通过 Web Component 回放原始申请单据。',
    syncBtn: '同步流程数据',
    newBtn: '发起请假',
    statTotal: '总申请数',
    statRunning: '审批中',
    statApproved: '已通过',
    statApprovedDays: '已批假天数',
    searchPlaceholder: '搜索单号、姓名、部门或事由...',
    allTypes: '全部假种',
    allStatuses: '全部状态',
    clearBtn: '重置',
    colRecordNo: '单号',
    colApplicant: '申请人 / 部门',
    colType: '假种',
    colDates: '起止日期',
    colDays: '天数',
    colStatus: '审批状态',
    colSubmitted: '提交时间',
    colAction: '操作',
    viewForm: '查看原单据',
    empty: '暂无请假台账记录，可点击「发起请假」或通过 AI 助手提交请假申请。',
    loadFailed: '加载请假台账失败',
    daysUnit: '天',
    totalSummary: (total) => `共 ${total} 条记录`,
  },
  en: {
    title: 'Leave Ledger',
    subtitle: 'Automatically synced from BPMN leave workflows. Click any row to replay the original form via Web Component.',
    syncBtn: 'Sync Workflows',
    newBtn: 'New Leave',
    statTotal: 'Total Requests',
    statRunning: 'Pending',
    statApproved: 'Approved',
    statApprovedDays: 'Approved Days',
    searchPlaceholder: 'Search record no., name, dept, or reason...',
    allTypes: 'All Leave Types',
    allStatuses: 'All Statuses',
    clearBtn: 'Reset',
    colRecordNo: 'Record No.',
    colApplicant: 'Applicant / Dept',
    colType: 'Type',
    colDates: 'Dates',
    colDays: 'Days',
    colStatus: 'Status',
    colSubmitted: 'Submitted',
    colAction: 'Action',
    viewForm: 'Original Form',
    empty: 'No leave records yet. Launch a leave request or ask the AI assistant to submit one.',
    loadFailed: 'Failed to load leave ledger',
    daysUnit: 'd',
    totalSummary: (total) => `${total} records`,
  },
  ja: {
    title: '休暇台帳',
    subtitle: 'BPMN 休暇ワークフローから自動同期。各行をクリックすると Web Component で元の申請書を表示できます。',
    syncBtn: 'フロー同期',
    newBtn: '休暇申請',
    statTotal: '総申請数',
    statRunning: '承認待ち',
    statApproved: '承認済み',
    statApprovedDays: '承認日数',
    searchPlaceholder: '番号・氏名・部門・理由で検索...',
    allTypes: 'すべての種別',
    allStatuses: 'すべての状態',
    clearBtn: 'リセット',
    colRecordNo: '台帳番号',
    colApplicant: '申請者 / 部門',
    colType: '種別',
    colDates: '期間',
    colDays: '日数',
    colStatus: 'ステータス',
    colSubmitted: '申請日時',
    colAction: '操作',
    viewForm: '元の申請書',
    empty: '休暇台帳データがありません。「休暇申請」または AI アシスタントから申請できます。',
    loadFailed: '休暇台帳の読み込みに失敗しました',
    daysUnit: '日',
    totalSummary: (total) => `全 ${total} 件`,
  },
};

const EMPTY_STATS: LeaveStats = {
  totalCount: 0,
  runningCount: 0,
  approvedCount: 0,
  rejectedCount: 0,
  approvedDays: 0,
  totalDays: 0,
};

function formatDateTime(raw?: string | null, lang: LeaveUiLang = 'zh'): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  const locale = lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : 'zh-CN';
  return d.toLocaleString(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function LeaveLedgerPage() {
  const { i18n } = useTranslation();
  const lang = normalizeUiLang(i18n?.language);
  const copy = COPY[lang];

  const [items, setItems] = useState<LeaveRecordItem[]>([]);
  const [stats, setStats] = useState<LeaveStats>(EMPTY_STATS);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [keyword, setKeyword] = useState('');
  const [leaveType, setLeaveType] = useState('');
  const [status, setStatus] = useState('');
  const [selectedRecord, setSelectedRecord] = useState<LeaveRecordItem | null>(null);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: '1', pageSize: '50' });
      if (keyword.trim()) qs.set('keyword', keyword.trim());
      if (leaveType) qs.set('leaveType', leaveType);
      if (status) qs.set('status', status);
      const raw = await apiGet<LeaveListResponse>(`/hr-leave/records?${qs.toString()}`);
      const payload = ((raw as any)?.data ?? raw) as LeaveListResponse;
      setItems(Array.isArray(payload?.items) ? payload.items : []);
      setStats(payload?.stats || EMPTY_STATS);
      setTotal(Number(payload?.total || 0));
    } catch (err) {
      setError((err as Error)?.message || copy.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [keyword, leaveType, status, copy.loadFailed]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadRecords();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadRecords]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      await apiPost('/hr-leave/sync', {});
      await loadRecords();
    } catch (err) {
      setError((err as Error)?.message || copy.loadFailed);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-[1400px] flex-col gap-5 p-6" data-testid="hr-leave-ledger-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CalendarCheck className="size-5 text-primary" />
            <h1 className="text-xl font-semibold tracking-tight">{copy.title}</h1>
          </div>
          <p className="text-xs text-muted-foreground">{copy.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {copy.syncBtn}
          </button>
          <button
            type="button"
            onClick={() => spaNavigate('/bpm/launch')}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            <Plus className="size-3.5" />
            {copy.newBtn}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: copy.statTotal, value: stats.totalCount },
          { label: copy.statRunning, value: stats.runningCount, accent: 'text-amber-600 dark:text-amber-400' },
          { label: copy.statApproved, value: stats.approvedCount, accent: 'text-emerald-600 dark:text-emerald-400' },
          { label: copy.statApprovedDays, value: `${stats.approvedDays} ${copy.daysUnit}` },
        ].map((card) => (
          <div key={card.label} className="rounded-lg border border-border bg-card px-4 py-3">
            <div className="text-[11px] text-muted-foreground">{card.label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${card.accent || 'text-foreground'}`}>
              {card.value}
            </div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={copy.searchPlaceholder}
            className="w-full rounded-md border border-input bg-background py-1.5 pl-8 pr-3 text-xs outline-none focus:ring-2 focus:ring-ring/30"
          />
        </div>
        <select
          value={leaveType}
          onChange={(e) => setLeaveType(e.target.value)}
          className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring/30"
        >
          <option value="">{copy.allTypes}</option>
          {Object.entries(LEAVE_TYPE_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.labels[lang]}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring/30"
        >
          <option value="">{copy.allStatuses}</option>
          {Object.entries(STATUS_META).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.labels[lang]}
            </option>
          ))}
        </select>
        {(keyword || leaveType || status) && (
          <button
            type="button"
            onClick={() => {
              setKeyword('');
              setLeaveType('');
              setStatus('');
            }}
            className="cursor-pointer rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {copy.clearBtn}
          </button>
        )}
        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {copy.totalSummary(total)}
        </span>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[820px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">{copy.colRecordNo}</th>
              <th className="px-4 py-2.5 font-medium">{copy.colApplicant}</th>
              <th className="px-4 py-2.5 font-medium">{copy.colType}</th>
              <th className="px-4 py-2.5 font-medium">{copy.colDates}</th>
              <th className="px-4 py-2.5 font-medium text-right">{copy.colDays}</th>
              <th className="px-4 py-2.5 font-medium">{copy.colStatus}</th>
              <th className="px-4 py-2.5 font-medium">{copy.colSubmitted}</th>
              <th className="px-4 py-2.5 font-medium text-right">{copy.colAction}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-muted-foreground">
                  <RefreshCw className="mx-auto mb-2 size-4 animate-spin" />
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-muted-foreground">
                  {copy.empty}
                </td>
              </tr>
            ) : (
              items.map((row) => {
                const applicant = pickLocalizedText(row.applicantI18nName, row.applicantName, lang);
                const dept = pickLocalizedText(row.deptI18nName, row.deptName, lang);
                const typeMeta = LEAVE_TYPE_META[row.leaveType] || LEAVE_TYPE_META.other;
                const statusMeta = STATUS_META[row.approvalStatus] || STATUS_META.RUNNING;
                return (
                  <tr
                    key={row.id}
                    onClick={() => setSelectedRecord(row)}
                    className="cursor-pointer transition-colors hover:bg-muted/45"
                  >
                    <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                      {row.recordNo}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground">{applicant}</div>
                      {dept && <div className="text-[11px] text-muted-foreground">{dept}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${typeMeta.className}`}>
                        {typeMeta.labels[lang]}
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">
                      {row.startDate || '—'} ~ {row.endDate || '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">
                      {row.days} {copy.daysUnit}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.className}`}>
                        {statusMeta.labels[lang]}
                      </span>
                      {row.approvalStatus === 'RUNNING' && row.currentNode && (
                        <div className="mt-0.5 text-[10px] text-muted-foreground">{row.currentNode}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">
                      {formatDateTime(row.submittedAt, lang)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedRecord(row);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
                      >
                        <FileText className="size-3" />
                        {copy.viewForm}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <LeaveDocumentDrawer
        record={selectedRecord}
        lang={lang}
        onClose={() => setSelectedRecord(null)}
      />
    </div>
  );
}
