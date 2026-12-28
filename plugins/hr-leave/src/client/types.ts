export type LeaveUiLang = 'zh' | 'en' | 'ja';

export type LeaveApprovalStatus =
  | 'RUNNING'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN'
  | 'TERMINATED';

export type LeaveTypeCode = 'annual' | 'comp' | 'personal' | 'sick' | 'other';

export interface LeaveRecordItem {
  id: string;
  tenantId: string;
  recordNo: string;
  procInstId: string | null;
  procDefKey: string;
  applicantId: string;
  applicantName: string;
  applicantI18nName: Record<string, string> | null;
  deptId: string | null;
  deptName: string;
  deptI18nName: Record<string, string> | null;
  leaveType: LeaveTypeCode;
  startDate: string | null;
  endDate: string | null;
  days: number;
  reason: string;
  approvalStatus: LeaveApprovalStatus;
  currentNode: string | null;
  submittedAt: string;
  completedAt: string | null;
}

export interface LeaveStats {
  totalCount: number;
  runningCount: number;
  approvedCount: number;
  rejectedCount: number;
  approvedDays: number;
  totalDays: number;
}

export interface LeaveListResponse {
  items: LeaveRecordItem[];
  total: number;
  page: number;
  pageSize: number;
  stats: LeaveStats;
}

export interface LeaveDocumentResponse {
  record: LeaveRecordItem;
  formContext: {
    formKey?: string;
    schema?: Record<string, unknown>;
    data?: Record<string, unknown>;
    procDefId?: string;
  } | null;
  detail: {
    instance?: Record<string, unknown>;
    comments?: Array<{
      id?: string;
      nodeName?: string;
      approverName?: string;
      userName?: string;
      action?: string;
      comment?: string;
      message?: string;
      createdAt?: string;
    }>;
  } | null;
  bpmnXml: string | null;
}

export function normalizeUiLang(raw?: string | null): LeaveUiLang {
  const lower = (raw || 'zh').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

export function pickLocalizedText(
  i18nMap: Record<string, string> | null | undefined,
  fallback: string,
  lang: LeaveUiLang,
): string {
  if (!i18nMap) return fallback;
  const value =
    lang === 'en'
      ? i18nMap.en_us ?? i18nMap.en ?? i18nMap.default ?? i18nMap.zh_cn ?? i18nMap.ja_jp
      : lang === 'ja'
        ? i18nMap.ja_jp ?? i18nMap.ja ?? i18nMap.en_us ?? i18nMap.default ?? i18nMap.zh_cn
        : i18nMap.zh_cn ?? i18nMap.zh ?? i18nMap.default ?? i18nMap.en_us ?? i18nMap.ja_jp;
  return value || fallback;
}

export const LEAVE_TYPE_META: Record<
  LeaveTypeCode,
  { labels: Record<LeaveUiLang, string>; className: string }
> = {
  annual: {
    labels: { zh: '年假', en: 'Annual', ja: '年休' },
    className:
      'bg-sky-500/10 text-sky-700 border-sky-500/20 dark:text-sky-300',
  },
  comp: {
    labels: { zh: '调休', en: 'Comp Time', ja: '代休' },
    className:
      'bg-indigo-500/10 text-indigo-700 border-indigo-500/20 dark:text-indigo-300',
  },
  personal: {
    labels: { zh: '事假', en: 'Personal', ja: '私用' },
    className:
      'bg-slate-500/10 text-slate-700 border-slate-500/20 dark:text-slate-300',
  },
  sick: {
    labels: { zh: '病假', en: 'Sick', ja: '病休' },
    className:
      'bg-rose-500/10 text-rose-700 border-rose-500/20 dark:text-rose-300',
  },
  other: {
    labels: { zh: '其他', en: 'Other', ja: 'その他' },
    className:
      'bg-zinc-500/10 text-zinc-700 border-zinc-500/20 dark:text-zinc-300',
  },
};

export const STATUS_META: Record<
  LeaveApprovalStatus,
  { labels: Record<LeaveUiLang, string>; className: string }
> = {
  RUNNING: {
    labels: { zh: '审批中', en: 'Pending', ja: '承認待ち' },
    className:
      'bg-amber-500/10 text-amber-700 border-amber-500/25 dark:text-amber-300',
  },
  APPROVED: {
    labels: { zh: '已通过', en: 'Approved', ja: '承認済み' },
    className:
      'bg-emerald-500/10 text-emerald-700 border-emerald-500/25 dark:text-emerald-300',
  },
  REJECTED: {
    labels: { zh: '已驳回', en: 'Rejected', ja: '却下' },
    className:
      'bg-rose-500/10 text-rose-700 border-rose-500/25 dark:text-rose-300',
  },
  WITHDRAWN: {
    labels: { zh: '已撤回', en: 'Withdrawn', ja: '取下げ' },
    className:
      'bg-slate-500/10 text-slate-700 border-slate-500/25 dark:text-slate-300',
  },
  TERMINATED: {
    labels: { zh: '已终止', en: 'Terminated', ja: '中止' },
    className:
      'bg-rose-500/10 text-rose-700 border-rose-500/25 dark:text-rose-300',
  },
};
