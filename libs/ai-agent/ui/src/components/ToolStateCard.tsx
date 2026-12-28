import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ErrorCode,
  TaskStatus,
  type HitlTicketRefreshResponse,
} from '@supertoolmarket/ai-agent-core';
import {
  Server,
  Monitor,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { useAgentTheme, type AgentThemeColorMode } from './AgentThemeContext';
import {
  useToolCardRenderer,
  type ToolCardBodyRenderer,
} from './ToolCardRendererContext';
import { extractErrorMessage } from '../utils/error';

type ToolCardLang = 'zh' | 'en' | 'ja';

function normalizeCardLang(locale?: string): ToolCardLang {
  if (!locale) return 'zh';
  const lower = locale.toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

function humanizeToolName(toolName: string): string {
  return toolName
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

interface KnownToolMeta {
  label: string;
  enLabel?: string;
  jaLabel?: string;
  confirmLabel?: Record<ToolCardLang, string>;
  executor?: 'server' | 'client';
}

/**
 * Built-in tool display dictionary supporting zh / en / ja labels and custom confirm verbs.
 */
export const KNOWN_TOOL_LABELS: Record<string, KnownToolMeta> = {
  // Server tools
  load_capability_module: {
    label: '按需装载业务能力模块',
    enLabel: 'Load Capability Module',
    jaLabel: '機能モジュールを読み込む',
    executor: 'server',
  },
  bpmn_start_process: {
    label: '发起审批流程',
    enLabel: 'Start Approval Process',
    jaLabel: '承認プロセスを開始',
    confirmLabel: {
      zh: '确认发起',
      en: 'Confirm & Start',
      ja: '確認して開始',
    },
    executor: 'server',
  },
  bpmn_list_launchable_processes: {
    label: '查询可发起流程列表',
    enLabel: 'List Launchable Processes',
    jaLabel: '開始可能なプロセス一覧',
    executor: 'server',
  },
  bpmn_get_process_start_form: {
    label: '获取流程发起表单结构',
    enLabel: 'Get Start Form Schema',
    jaLabel: '開始フォーム構造を取得',
    executor: 'server',
  },
  bpmn_get_design_context: {
    label: '查询流程设计上下文',
    enLabel: 'Load Workflow Design Context',
    jaLabel: 'フロー設計コンテキストを取得',
    executor: 'server',
  },
  bpmn_design_process: {
    label: '配置审批流程',
    enLabel: 'Configure Approval Workflow',
    jaLabel: '承認フローを設定',
    confirmLabel: {
      zh: '确认创建',
      en: 'Confirm & Create',
      ja: '確認して作成',
    },
    executor: 'server',
  },
  todo_overview: {
    label: '待办全貌统计',
    enLabel: 'Todo Overview',
    jaLabel: 'タスク概要',
    executor: 'server',
  },
  todo_query: {
    label: '查询待办列表',
    enLabel: 'Query Todo Tasks',
    jaLabel: 'タスク一覧を検索',
    executor: 'server',
  },
  approval_detail: {
    label: '单据详情检索',
    enLabel: 'Approval Detail',
    jaLabel: '承認詳細',
    executor: 'server',
  },
  approval_action: {
    label: '审批业务流转',
    enLabel: 'Approval Action',
    jaLabel: '承認アクション',
    executor: 'server',
  },
  approval_transfer_task: {
    label: '转办审批任务',
    enLabel: 'Transfer Approval Task',
    jaLabel: '承認タスクを委譲',
    executor: 'server',
  },
  approval_force_terminate: {
    label: '强制终止流程（人工专属）',
    enLabel: 'Force Terminate Process (Human Only)',
    jaLabel: 'プロセス強制終了（手動のみ）',
    executor: 'server',
  },
  bpm_batch_assign: {
    label: '批量任务分配',
    enLabel: 'Batch Assign Tasks',
    jaLabel: 'タスク一括割当',
    executor: 'server',
  },
  query_db: {
    label: '业务数据查询',
    enLabel: 'Query Data',
    jaLabel: 'データ照会',
    executor: 'server',
  },
  delete_user: {
    label: '删除用户数据',
    enLabel: 'Delete User',
    jaLabel: 'ユーザー削除',
    executor: 'server',
  },
  // Client tools
  ui_switch_tab: {
    label: '切换标签页',
    enLabel: 'Switch Tab',
    jaLabel: 'タブを切替',
    executor: 'client',
  },
  ui_filter_todo: {
    label: '筛选待办列表',
    enLabel: 'Filter Todo List',
    jaLabel: 'タスク一覧を絞込',
    executor: 'client',
  },
  ui_open_approval_detail: {
    label: '打开审批抽屉',
    enLabel: 'Open Approval Detail',
    jaLabel: '承認詳細を開く',
    executor: 'client',
  },
  ui_highlight_element: {
    label: '高亮界面元素',
    enLabel: 'Highlight Element',
    jaLabel: '要素をハイライト',
    executor: 'client',
  },
};

const TOOL_CARD_COPY: Record<
  ToolCardLang,
  {
    clientTag: string;
    serverTag: string;
    running: string;
    completed: string;
    failed: string;
    waiting: string;
    expired: string;
    cancelled: string;
    argsLabel: string;
    resultLabel: string;
    copy: string;
    copied: string;
    copyArgsTitle: string;
    copyResultTitle: string;
    copyError: string;
    retry: string;
    expandAll: string;
    collapseHeight: string;
    editArgs: string;
    collapseEditArgs: string;
    formMode: string;
    jsonMode: string;
    resetArgs: string;
    expiredTitle: string;
    expiredBody: string;
    regenerateBtn: string;
    refreshTicket: string;
    cancelBtn: string;
    confirmBtn: string;
    deniedReasonPrefix: string;
    humanOnlyTitle: string;
    actionFailed: string;
    jsonObjectError: string;
    jsonInvalidError: string;
  }
> = {
  zh: {
    clientTag: '前端动作',
    serverTag: '后端服务',
    running: '执行中',
    completed: '执行完成',
    failed: '执行失败',
    waiting: '待确认',
    expired: '已过期',
    cancelled: '已取消',
    argsLabel: '调用入参',
    resultLabel: '执行结果',
    copy: '复制',
    copied: '已复制',
    copyArgsTitle: '复制入参',
    copyResultTitle: '复制结果',
    copyError: '复制错误',
    retry: '重试',
    expandAll: '展开全部',
    collapseHeight: '收起高度',
    editArgs: '修改参数',
    collapseEditArgs: '收起参数编辑',
    formMode: '表单模式',
    jsonMode: 'JSON 模式',
    resetArgs: '重置原参数',
    expiredTitle: '确认已过期',
    expiredBody: '该确认表单已超过有效时间，系统未执行任何操作。如需继续，请点击下方按钮让 AI 重新生成。',
    regenerateBtn: '重新生成确认表单',
    refreshTicket: '刷新票据',
    cancelBtn: '取消',
    confirmBtn: '确认执行',
    deniedReasonPrefix: '取消原因：',
    humanOnlyTitle: '仅限人工操作（安全策略已物理剥离 AI 执行权）',
    actionFailed: '操作失败，请重试',
    jsonObjectError: '参数 JSON 必须为键值对对象',
    jsonInvalidError: 'JSON 格式不正确',
  },
  en: {
    clientTag: 'Client',
    serverTag: 'Server',
    running: 'Running',
    completed: 'Completed',
    failed: 'Failed',
    waiting: 'Needs confirmation',
    expired: 'Expired',
    cancelled: 'Cancelled',
    argsLabel: 'Parameters',
    resultLabel: 'Result',
    copy: 'Copy',
    copied: 'Copied',
    copyArgsTitle: 'Copy parameters',
    copyResultTitle: 'Copy result',
    copyError: 'Copy error',
    retry: 'Retry',
    expandAll: 'Expand',
    collapseHeight: 'Collapse',
    editArgs: 'Edit parameters',
    collapseEditArgs: 'Hide editor',
    formMode: 'Form mode',
    jsonMode: 'JSON mode',
    resetArgs: 'Reset',
    expiredTitle: 'Confirmation expired',
    expiredBody: 'This confirmation timed out and no action was taken. Click below to have AI generate a fresh confirmation.',
    regenerateBtn: 'Regenerate confirmation',
    refreshTicket: 'Refresh ticket',
    cancelBtn: 'Cancel',
    confirmBtn: 'Confirm',
    deniedReasonPrefix: 'Reason: ',
    humanOnlyTitle: 'Human-only action (AI execution blocked by security policy)',
    actionFailed: 'Action failed. Please try again.',
    jsonObjectError: 'Parameters JSON must be an object',
    jsonInvalidError: 'Invalid JSON',
  },
  ja: {
    clientTag: 'クライアント',
    serverTag: 'サーバー',
    running: '実行中',
    completed: '完了',
    failed: '失敗',
    waiting: '確認待ち',
    expired: '期限切れ',
    cancelled: 'キャンセル済み',
    argsLabel: 'パラメータ',
    resultLabel: '実行結果',
    copy: 'コピー',
    copied: 'コピー済み',
    copyArgsTitle: 'パラメータをコピー',
    copyResultTitle: '結果をコピー',
    copyError: 'エラーをコピー',
    retry: '再試行',
    expandAll: 'すべて表示',
    collapseHeight: '折りたたむ',
    editArgs: 'パラメータを編集',
    collapseEditArgs: '編集を閉じる',
    formMode: 'フォーム形式',
    jsonMode: 'JSON 形式',
    resetArgs: '元に戻す',
    expiredTitle: '確認の有効期限が切れました',
    expiredBody: 'この確認フォームは有効期限切れとなり、操作は実行されていません。続行するには下のボタンから再生成してください。',
    regenerateBtn: '確認フォームを再生成',
    refreshTicket: 'チケットを更新',
    cancelBtn: 'キャンセル',
    confirmBtn: '確認して実行',
    deniedReasonPrefix: '理由：',
    humanOnlyTitle: '手動操作のみ（セキュリティポリシーにより AI 実行は禁止）',
    actionFailed: '操作に失敗しました。もう一度お試しください。',
    jsonObjectError: 'パラメータ JSON はオブジェクト形式である必要があります',
    jsonInvalidError: 'JSON の形式が正しくありません',
  },
};

const CJK_RE = /[\u4e00-\u9fff]/;

export interface ToolStateCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Tool identifier */
  toolName: string;
  /** M13: Unique tool call ID */
  toolCallId?: string;
  /** Executor side: 'server' | 'client' (inferred from toolName if omitted) */
  executor?: 'server' | 'client';
  /** M13: Tool execution mode */
  executionMode?: string;
  /** Optional human-readable tool label */
  toolLabel?: string;
  /** Current UI locale (zh-CN / en-US / ja-JP) */
  locale?: string;
  /** Optional override for the HITL primary confirmation button verb */
  confirmLabel?: string;
  /** Execution status */
  status: TaskStatus | 'calling' | 'executing' | 'success' | 'error';
  /** Tool call arguments */
  args?: Record<string, unknown> | string;
  /** Execution result */
  result?: unknown;
  /** Error message */
  errorMessage?: string;
  /** M13: Single-use HITL action ticket */
  actionTicket?: string;
  /** M13: Ticket expiry timestamp (ms) */
  ticketExpiresAt?: number;
  /** M13: Proposal version number */
  proposalVersion?: number;
  /** HITL confirm callback (receives edited args when available) */
  onApprove?: (finalArgs?: Record<string, unknown>) => void | Promise<void>;
  /** HITL cancel callback */
  onReject?: (reason?: string) => void | Promise<void>;
  /** M13: Refresh or re-bind ticket after parameter modification */
  onRefreshTicket?: (modifiedArgs?: Record<string, unknown>) => Promise<HitlTicketRefreshResponse | void>;
  /** Optional callback to ask the model to regenerate an expired HITL confirmation card */
  onRegenerate?: () => void | Promise<void>;
  /** Disable the regenerate button while a response is already streaming */
  regenerateDisabled?: boolean;
  /** Optional retry handler rendered on failed tool cards */
  onRetry?: () => void;
  /** Optional custom body renderer overriding the default raw JSON args view */
  customBodyRenderer?: ToolCardBodyRenderer;
  /** Compact spacing for steps nested inside a folded timeline */
  compact?: boolean;
  /** Custom className */
  className?: string;
  /** Theme color mode */
  themeColor?: AgentThemeColorMode;
  /** Default expanded state; waiting approval and errors always expand */
  defaultExpanded?: boolean;
}

function tryParseObjectArgs(args?: Record<string, unknown> | string): Record<string, unknown> | undefined {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    return args;
  }
  if (typeof args === 'string' && args.trim()) {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Tool invocation state card component.
 * Uses a quiet Codex-inspired collapsible layout with streamlined HITL confirmation
 * controls, pluggable custom domain body renderers, and zh/en/ja localization.
 */
export function ToolStateCard({
  toolName,
  toolCallId,
  executor,
  executionMode,
  toolLabel,
  locale,
  confirmLabel,
  status,
  args,
  result,
  errorMessage,
  actionTicket,
  ticketExpiresAt,
  proposalVersion,
  onApprove,
  onReject,
  onRefreshTicket,
  onRegenerate,
  regenerateDisabled = false,
  onRetry,
  customBodyRenderer,
  compact = false,
  className = '',
  themeColor,
  defaultExpanded = true,
  ...rest
}: ToolStateCardProps) {
  const lang = normalizeCardLang(locale);
  const copy = TOOL_CARD_COPY[lang];
  const contextTheme = useAgentTheme();
  const effectiveThemeColor = themeColor ?? contextTheme.themeColor;
  const dataThemeAttr = effectiveThemeColor === 'full' ? 'full' : undefined;
  const contextCustomBodyRenderer = useToolCardRenderer(toolName);
  const CustomBodyRenderer = customBodyRenderer ?? contextCustomBodyRenderer;

  const isWaitingApproval = status === TaskStatus.WAITING_APPROVAL;
  const isRunning = status === TaskStatus.RUNNING || status === 'calling' || status === 'executing';
  const isSuccess = status === TaskStatus.COMPLETED || status === 'success';
  const isError = status === TaskStatus.FAILED || status === 'error';
  const isRejected = status === TaskStatus.REJECTED;

  const parsedObjectArgs = useMemo(() => tryParseObjectArgs(args), [args]);

  const [isEditingArgs, setIsEditingArgs] = useState(false);
  const [isJsonEditMode, setIsJsonEditMode] = useState(false);
  const [showRawArgs, setShowRawArgs] = useState(false);
  const [draftArgs, setDraftArgs] = useState<Record<string, unknown>>(() => parsedObjectArgs ?? {});
  const [rawJsonText, setRawJsonText] = useState(() =>
    parsedObjectArgs ? JSON.stringify(parsedObjectArgs, null, 2) : '',
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setDraftArgs(parsedObjectArgs ?? {});
    setRawJsonText(parsedObjectArgs ? JSON.stringify(parsedObjectArgs, null, 2) : '');
  }, [parsedObjectArgs, proposalVersion]);

  const known = KNOWN_TOOL_LABELS[toolName];
  const effectiveExecutor: 'server' | 'client' =
    executor ||
    (known?.executor ??
      (toolName.startsWith('ui_') || toolName.startsWith('client_') ? 'client' : 'server'));

  const displayName =
    lang === 'zh'
      ? toolLabel || known?.label || toolName
      : lang === 'en'
        ? known?.enLabel ||
          (toolLabel && !CJK_RE.test(toolLabel) ? toolLabel : humanizeToolName(toolName))
        : known?.jaLabel ||
          known?.enLabel ||
          (toolLabel && !CJK_RE.test(toolLabel) ? toolLabel : humanizeToolName(toolName));

  const effectiveConfirmLabel = confirmLabel || known?.confirmLabel?.[lang] || copy.confirmBtn;

  const initialExpanded = isWaitingApproval || isError ? true : defaultExpanded;

  const [isExpanded, setIsExpanded] = useState<boolean>(initialExpanded);
  const [copiedArgs, setCopiedArgs] = useState(false);
  const [copiedResult, setCopiedResult] = useState(false);
  const [copiedError, setCopiedError] = useState(false);
  const [isFullResultView, setIsFullResultView] = useState(false);

  useEffect(() => {
    if (isWaitingApproval || isError) {
      setIsExpanded(true);
    } else if (defaultExpanded !== undefined) {
      setIsExpanded(defaultExpanded);
    }
  }, [defaultExpanded, isWaitingApproval, isError]);

  const hasArgs = Boolean(
    args && (typeof args === 'string' ? args.trim().length > 0 : Object.keys(args).length > 0),
  );

  const isHumanOnlyResult = Boolean(
    result &&
      typeof result === 'object' &&
      ((result as any).errorCode === ErrorCode.AI_HUMAN_ONLY_ACTION ||
        Boolean((result as any).manualActionGuide)),
  );
  const manualActionGuide =
    result && typeof result === 'object'
      ? ((result as any).manualActionGuide as string | undefined)
      : undefined;
  const deniedReason =
    isRejected && result && typeof result === 'object'
      ? ((result as any).reason as string | undefined)
      : undefined;
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [serverInvalidated, setServerInvalidated] = useState<boolean>(false);

  // Reset server invalidation whenever a fresh ticket or proposalVersion arrives
  useEffect(() => {
    setServerInvalidated(false);
    setNowMs(Date.now());
  }, [actionTicket, ticketExpiresAt, proposalVersion]);

  // Automatically flip the card to expired as soon as ticketExpiresAt passes
  useEffect(() => {
    if (!isWaitingApproval || ticketExpiresAt === undefined) return;
    const remaining = ticketExpiresAt - Date.now();
    if (remaining <= 0) {
      setNowMs(Date.now());
      return;
    }
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, remaining + 50);
    return () => clearTimeout(timer);
  }, [isWaitingApproval, ticketExpiresAt]);

  const isTicketExpired = Boolean(
    isWaitingApproval &&
      (serverInvalidated || (ticketExpiresAt !== undefined && ticketExpiresAt <= nowMs)),
  );

  // Clear stale edit state and inline errors as soon as the proposal expires
  useEffect(() => {
    if (isTicketExpired) {
      setIsEditingArgs(false);
      setActionError(null);
    }
  }, [isTicketExpired]);

  const hasDetails = Boolean(
    hasArgs || result !== undefined || errorMessage || isWaitingApproval || isRejected,
  );

  const runAction = useCallback(
    async (fn: () => void | Promise<unknown>) => {
      setActionError(null);
      try {
        const res = fn();
        if (res && typeof (res as Promise<unknown>).then === 'function') {
          setIsSubmitting(true);
          try {
            await res;
          } finally {
            setIsSubmitting(false);
          }
        }
      } catch (err: any) {
        const msg = extractErrorMessage(err, copy.actionFailed);
        if (isWaitingApproval && /task\s+\S+\s+not\s+found|票据已过期|ticket\s+expired/i.test(msg)) {
          setServerInvalidated(true);
          setActionError(null);
          return;
        }
        setActionError(msg);
      }
    },
    [copy.actionFailed, isWaitingApproval],
  );

  const handleToggleEditArgs = useCallback(() => {
    setActionError(null);
    setIsEditingArgs((prev) => {
      const next = !prev;
      if (next) {
        setRawJsonText(JSON.stringify(draftArgs, null, 2));
      }
      return next;
    });
  }, [draftArgs]);

  const handleResetDraftArgs = useCallback(() => {
    setActionError(null);
    const reset = parsedObjectArgs!;
    setDraftArgs(reset);
    setRawJsonText(JSON.stringify(reset, null, 2));
  }, [parsedObjectArgs]);

  const resolveEffectiveDraftArgs = useCallback((): Record<string, unknown> | undefined => {
    if (isEditingArgs && isJsonEditMode) {
      const parsed = JSON.parse(rawJsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(copy.jsonObjectError);
      }
      setDraftArgs(parsed as Record<string, unknown>);
      return parsed as Record<string, unknown>;
    }
    if (isEditingArgs) return draftArgs;
    if (CustomBodyRenderer && Object.keys(draftArgs).length > 0) return draftArgs;
    return parsedObjectArgs;
  }, [
    CustomBodyRenderer,
    copy.jsonObjectError,
    draftArgs,
    isEditingArgs,
    isJsonEditMode,
    parsedObjectArgs,
    rawJsonText,
  ]);

  const handleApplyModifiedArgs = useCallback(
    async (nextArgs: Record<string, unknown>, options?: { approve?: boolean }) => {
      setActionError(null);
      setDraftArgs(nextArgs);
      setRawJsonText(JSON.stringify(nextArgs, null, 2));
      setIsSubmitting(true);
      try {
        if (options?.approve && onApprove) {
          await onApprove(nextArgs);
        } else if (onRefreshTicket) {
          await onRefreshTicket(nextArgs);
        }
      } catch (err: any) {
        const msg = extractErrorMessage(err, copy.actionFailed);
        if (isWaitingApproval && /task\s+\S+\s+not\s+found|票据已过期|ticket\s+expired/i.test(msg)) {
          setServerInvalidated(true);
          setActionError(null);
        }
        throw err;
      } finally {
        setIsSubmitting(false);
      }
    },
    [copy.actionFailed, isWaitingApproval, onApprove, onRefreshTicket],
  );

  const hasCustomBody = Boolean(
    CustomBodyRenderer && (parsedObjectArgs || Object.keys(draftArgs).length > 0),
  );

  const handleCopyArgs = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const text = typeof args === 'string' ? args : JSON.stringify(args, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          setCopiedArgs(true);
          setTimeout(() => setCopiedArgs(false), 2000);
        });
      }
    },
    [args],
  );

  const handleCopyResult = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          setCopiedResult(true);
          setTimeout(() => setCopiedResult(false), 2000);
        });
      }
    },
    [result],
  );

  const handleCopyError = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!errorMessage) return;
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        navigator.clipboard.writeText(errorMessage).then(() => {
          setCopiedError(true);
          setTimeout(() => setCopiedError(false), 2000);
        });
      }
    },
    [errorMessage],
  );

  const isTicketLikeError = Boolean(
    actionError && /票据|ticket|过期|expired/i.test(actionError),
  );

  const containerClass = isWaitingApproval
    ? isTicketExpired
      ? 'rounded-xl border border-border/60 dark:border-neutral-800 bg-muted/20 dark:bg-neutral-900/45'
      : 'rounded-xl border border-border/80 dark:border-neutral-700/75 bg-card dark:bg-neutral-900/75 shadow-xs'
    : isError
      ? 'rounded-xl border border-red-200/90 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/25'
      : 'rounded-md border border-transparent bg-transparent';

  const headerClass = isWaitingApproval
    ? 'px-3 py-2 rounded-t-xl hover:bg-muted/30 dark:hover:bg-neutral-800/40'
    : isError
      ? 'px-3 py-2 rounded-t-xl hover:bg-red-50/70 dark:hover:bg-red-950/40'
      : compact
        ? 'px-1 py-0.5 rounded-md hover:bg-muted/40 dark:hover:bg-neutral-800/50 text-muted-foreground/75 hover:text-foreground'
        : 'px-1.5 py-1 rounded-md hover:bg-muted/40 dark:hover:bg-neutral-800/50 text-muted-foreground/75 hover:text-foreground';

  const detailsClass = isWaitingApproval || isError
    ? 'px-3 pb-3 pt-2 space-y-2 border-t border-border/40 dark:border-neutral-800/80'
    : 'ml-2 pl-3 pb-1.5 pt-1 space-y-2 border-l border-border/50 dark:border-neutral-800';

  const showRawEditControls = Boolean(parsedObjectArgs && (!hasCustomBody || showRawArgs));

  return (
    <div
      data-theme-color={dataThemeAttr}
      className={`${containerClass} text-card-foreground text-xs stm-agent-root transition-colors ${className}`}
      data-testid="tool-state-card"
      {...rest}
    >
      {/* Header row with quiet Codex-style hierarchy */}
      <div
        className={`flex items-center justify-between text-xs select-none transition-colors ${headerClass} ${
          hasDetails ? 'cursor-pointer' : ''
        }`}
        onClick={() => {
          if (hasDetails) setIsExpanded((prev) => !prev);
        }}
        role={hasDetails ? 'button' : undefined}
        tabIndex={hasDetails ? 0 : undefined}
        onKeyDown={(e) => {
          if (hasDetails && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setIsExpanded((prev) => !prev);
          }
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {hasDetails && (
            isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground/55 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/55 shrink-0" />
            )
          )}

          {/* Monochrome subtle executor tag */}
          {effectiveExecutor === 'client' ? (
            <span
              data-testid="tool-executor-client"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-normal bg-muted/45 dark:bg-neutral-800/65 text-muted-foreground/65 shrink-0"
            >
              <Monitor className="w-2.5 h-2.5 shrink-0 opacity-75" />
              {copy.clientTag}
            </span>
          ) : (
            <span
              data-testid="tool-executor-server"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-normal bg-muted/45 dark:bg-neutral-800/65 text-muted-foreground/65 shrink-0"
            >
              <Server className="w-2.5 h-2.5 shrink-0 opacity-75" />
              {copy.serverTag}
            </span>
          )}

          {/* Friendly display label */}
          <span
            className={`shrink-0 whitespace-nowrap ${
              isWaitingApproval
                ? isTicketExpired
                  ? 'font-medium text-foreground/75'
                  : 'font-medium text-foreground'
                : isError
                  ? 'font-medium text-red-700 dark:text-red-300'
                  : isRunning
                    ? 'font-normal text-foreground/85'
                    : 'font-normal text-foreground/75'
            }`}
          >
            {displayName}
          </span>

          {/* Technical tool name */}
          {displayName !== toolName && (
            <span className="font-mono text-[11px] text-muted-foreground/45 min-w-0 truncate">
              (<span>{toolName}</span>)
            </span>
          )}
        </div>

        {/* Status indicator */}
        <div className="flex items-center gap-1 shrink-0 ml-1.5">
          {isRunning && (
            <span className="flex items-center gap-1 text-muted-foreground/80 text-[11px] font-normal">
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              {copy.running}
            </span>
          )}
          {isSuccess && (
            <span className="flex items-center gap-1 text-muted-foreground/55 text-[11px] font-normal">
              <CheckCircle2 className="w-3 h-3 text-muted-foreground/50 shrink-0" />
              {copy.completed}
            </span>
          )}
          {isError && (
            <span className="flex items-center gap-1 text-red-600 dark:text-red-400 text-[11px] font-medium">
              <XCircle className="w-3.5 h-3.5 shrink-0" />
              {copy.failed}
            </span>
          )}
          {isWaitingApproval &&
            (isTicketExpired ? (
              <span
                data-testid="hitl-expired-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted/70 dark:bg-neutral-800/80 text-muted-foreground border border-border/60 dark:border-neutral-700/70 text-[11px] font-normal"
              >
                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                {copy.expired}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 text-[11px] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
                {copy.waiting}
              </span>
            ))}
          {isRejected && (
            <span className="text-muted-foreground/60 text-[11px] font-normal">
              {copy.cancelled}
            </span>
          )}
        </div>
      </div>

      {isExpanded && (
        <div className={detailsClass}>
          {/* Custom domain body renderer (L1 semantic summary / L3 business modal) */}
          {CustomBodyRenderer && hasCustomBody && (
            <CustomBodyRenderer
              toolName={toolName}
              toolCallId={toolCallId}
              locale={locale}
              status={status}
              args={Object.keys(draftArgs).length > 0 ? draftArgs : parsedObjectArgs}
              result={result}
              isWaitingApproval={isWaitingApproval}
              isTicketExpired={isTicketExpired}
              isSubmitting={isSubmitting}
              proposalVersion={proposalVersion}
              showRawArgs={showRawArgs}
              onToggleRawArgs={() => setShowRawArgs((prev) => !prev)}
              onApplyModifiedArgs={handleApplyModifiedArgs}
              onApprove={onApprove}
              onReject={onReject}
            />
          )}

          {/* Raw arguments view (default L0 or toggled on) */}
          {hasArgs && (!hasCustomBody || showRawArgs) && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground/80 font-medium">
                <span>{copy.argsLabel}</span>
                <button
                  type="button"
                  onClick={handleCopyArgs}
                  className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60 dark:hover:bg-neutral-800/70"
                  title={copy.copyArgsTitle}
                >
                  {copiedArgs ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">{copy.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{copy.copy}</span>
                    </>
                  )}
                </button>
              </div>
              <div className="rounded-lg border border-border/50 dark:border-neutral-800 bg-muted/35 dark:bg-neutral-950/60 overflow-hidden">
                <pre className="p-2.5 font-mono text-[11px] leading-relaxed overflow-x-auto overflow-y-auto max-h-28 select-text text-foreground/80 whitespace-pre">
                  {typeof args === 'string' ? args : JSON.stringify(args, null, 2)}
                </pre>
              </div>
            </div>
          )}

          {/* Isolated failure alert with copy and retry recovery */}
          {errorMessage && (
            <div
              role="alert"
              data-testid="tool-error-alert"
              className="p-2.5 rounded-lg bg-red-50/80 dark:bg-red-950/45 text-red-700 dark:text-red-300 text-[11px] border border-red-200/80 dark:border-red-900/60 space-y-2"
            >
              <div className="flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
                <span className="leading-relaxed break-words select-text">{errorMessage}</span>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1 border-t border-red-200/60 dark:border-red-900/40">
                <button
                  type="button"
                  onClick={handleCopyError}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-red-700/80 dark:text-red-300/80 hover:text-red-900 dark:hover:text-red-100 hover:bg-red-100/70 dark:hover:bg-red-900/40 transition-colors cursor-pointer"
                >
                  {copiedError ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>{copy.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{copy.copyError}</span>
                    </>
                  )}
                </button>
                {onRetry && (
                  <button
                    type="button"
                    data-testid="tool-retry-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRetry();
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-300/80 dark:border-red-800/80 bg-background/90 dark:bg-neutral-900/80 text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/50 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{copy.retry}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Human-only policy alert */}
          {isHumanOnlyResult && manualActionGuide && (
            <div
              data-testid="human-only-guide-alert"
              className="p-2.5 rounded-lg bg-amber-50/75 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-[11px] flex items-start gap-1.5 border border-amber-200/80 dark:border-amber-800/60 font-medium"
            >
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-0.5">
                <div className="font-semibold">{copy.humanOnlyTitle}</div>
                <div className="font-normal opacity-90">{manualActionGuide}</div>
              </div>
            </div>
          )}

          {/* Optional cancelled reason returned from backend */}
          {isRejected && deniedReason && (
            <div className="p-2 rounded-lg bg-muted/40 dark:bg-neutral-800/50 text-muted-foreground text-[11px] flex items-start gap-1.5 border border-border/50 dark:border-neutral-800">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                {copy.deniedReasonPrefix}
                {deniedReason}
              </span>
            </div>
          )}

          {/* Execution result */}
          {result !== undefined && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground/80 font-medium">
                <span>{copy.resultLabel}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsFullResultView((prev) => !prev);
                    }}
                    className="text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60 dark:hover:bg-neutral-800/70"
                  >
                    {isFullResultView ? copy.collapseHeight : copy.expandAll}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyResult}
                    className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none px-1.5 py-0.5 rounded hover:bg-muted/60 dark:hover:bg-neutral-800/70"
                    title={copy.copyResultTitle}
                  >
                    {copiedResult ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">{copy.copied}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>{copy.copy}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
              <div className="rounded-lg border border-border/50 dark:border-neutral-800 bg-muted/35 dark:bg-neutral-950/60 overflow-hidden">
                <pre
                  className={`p-2.5 font-mono text-[11px] leading-relaxed overflow-x-auto overflow-y-auto select-text text-foreground/85 whitespace-pre transition-all duration-200 ${
                    isFullResultView ? 'max-h-none' : 'max-h-96'
                  }`}
                >
                  {typeof result === 'string' ? result : JSON.stringify(result, null, 2)}
                </pre>
              </div>
            </div>
          )}

          {/* Streamlined HITL confirmation area */}
          {isWaitingApproval && (
            <div className="space-y-2 pt-2 border-t border-border/30" data-tool-call-id={toolCallId}>
              {isTicketExpired ? (
                <div
                  role="status"
                  data-testid="hitl-expired-notice"
                  className="rounded-lg border border-border/60 dark:border-neutral-800 bg-background/80 dark:bg-neutral-950/50 px-3 py-2.5 text-[11px] space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <Clock className="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="space-y-1 min-w-0">
                      <div className="font-medium text-foreground/85">{copy.expiredTitle}</div>
                      <p className="text-muted-foreground leading-relaxed">{copy.expiredBody}</p>
                    </div>
                  </div>
                  {onRegenerate && (
                    <div className="flex items-center justify-end pt-1 border-t border-border/40 dark:border-neutral-800/80">
                      <button
                        type="button"
                        data-testid="hitl-regenerate-btn"
                        disabled={isSubmitting || regenerateDisabled}
                        onClick={() => runAction(() => onRegenerate())}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isSubmitting ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        <span>{copy.regenerateBtn}</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Inline raw parameter editor (only shown when toggled on in L0/raw mode) */}
                  {isEditingArgs && (
                    <div className="rounded border border-border/50 bg-background/80 p-2 space-y-2">
                      {isJsonEditMode ? (
                        <textarea
                          data-testid="hitl-edit-args-json"
                          value={rawJsonText}
                          onChange={(e) => setRawJsonText(e.target.value)}
                          rows={4}
                          className="w-full rounded border border-border/60 bg-background p-1.5 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                        />
                      ) : (
                        <div className="space-y-1.5">
                          {Object.entries(draftArgs).map(([fieldKey, fieldValue]) => {
                            if (typeof fieldValue === 'boolean') {
                              return (
                                <label
                                  key={fieldKey}
                                  className="flex items-center justify-between gap-2 text-[11px]"
                                >
                                  <span className="font-mono text-muted-foreground">{fieldKey}</span>
                                  <input
                                    type="checkbox"
                                    checked={fieldValue}
                                    onChange={(e) =>
                                      setDraftArgs((prev) => ({
                                        ...prev,
                                        [fieldKey]: e.target.checked,
                                      }))
                                    }
                                  />
                                </label>
                              );
                            }
                            if (typeof fieldValue === 'string' || typeof fieldValue === 'number') {
                              return (
                                <label key={fieldKey} className="block space-y-0.5 text-[11px]">
                                  <span className="font-mono text-muted-foreground">{fieldKey}</span>
                                  <input
                                    type={typeof fieldValue === 'number' ? 'number' : 'text'}
                                    data-testid={`hitl-arg-input-${fieldKey}`}
                                    value={String(fieldValue)}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const nextVal =
                                        typeof fieldValue === 'number' ? Number(raw) : raw;
                                      setDraftArgs((prev) => ({
                                        ...prev,
                                        [fieldKey]: nextVal,
                                      }));
                                    }}
                                    className="w-full rounded border border-border/60 bg-background px-2 py-1 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                  />
                                </label>
                              );
                            }
                            return (
                              <div key={fieldKey} className="text-[11px] text-muted-foreground">
                                <span className="font-mono">{fieldKey}</span>: {JSON.stringify(fieldValue)}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline error alert inside HITL decision card with contextual ticket refresh */}
                  {actionError && (
                    <div
                      role="alert"
                      data-testid="hitl-card-error-alert"
                      className="p-2.5 rounded-lg bg-red-50/75 dark:bg-red-950/35 text-red-700 dark:text-red-300 text-[11px] flex items-center justify-between gap-2 border border-red-200/90 dark:border-red-900/60 font-medium"
                    >
                      <div className="flex items-start gap-1.5 min-w-0">
                        <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
                        <span className="break-words">{actionError}</span>
                      </div>
                      {isTicketLikeError && onRefreshTicket && (
                        <button
                          type="button"
                          data-testid="hitl-refresh-ticket-btn"
                          disabled={isSubmitting}
                          onClick={() =>
                            runAction(async () => {
                              const finalArgs = resolveEffectiveDraftArgs();
                              await onRefreshTicket(finalArgs);
                            })
                          }
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-300/80 dark:border-red-800/80 bg-background/90 dark:bg-neutral-900/80 text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/50 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>{copy.refreshTicket}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Clean single-row confirmation footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {showRawEditControls && (
                        <>
                          <button
                            type="button"
                            data-testid="hitl-edit-args-btn"
                            disabled={isSubmitting}
                            onClick={handleToggleEditArgs}
                            className="text-[11px] px-1.5 py-0.5 rounded border border-border/60 hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isEditingArgs ? copy.collapseEditArgs : copy.editArgs}
                          </button>
                          {isEditingArgs && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setActionError(null);
                                  if (!isJsonEditMode) {
                                    setRawJsonText(JSON.stringify(draftArgs, null, 2));
                                    setIsJsonEditMode(true);
                                  } else {
                                    try {
                                      const parsed = JSON.parse(rawJsonText);
                                      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                                        setDraftArgs(parsed as Record<string, unknown>);
                                        setIsJsonEditMode(false);
                                      } else {
                                        setActionError(copy.jsonObjectError);
                                      }
                                    } catch (err: any) {
                                      setActionError(extractErrorMessage(err, copy.jsonInvalidError));
                                    }
                                  }
                                }}
                                className="text-[11px] underline text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                {isJsonEditMode ? copy.formMode : copy.jsonMode}
                              </button>
                              <button
                                type="button"
                                onClick={handleResetDraftArgs}
                                className="text-[11px] underline text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                {copy.resetArgs}
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 ml-auto">
                      {onReject && (
                        <button
                          type="button"
                          role="button"
                          data-testid="hitl-reject-btn"
                          disabled={isSubmitting}
                          onClick={() => runAction(() => onReject(undefined))}
                          className="px-2.5 py-1 rounded-md border border-border/70 dark:border-neutral-700 bg-background hover:bg-muted/70 dark:bg-neutral-900 dark:hover:bg-neutral-800 text-foreground/85 font-medium text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {copy.cancelBtn}
                        </button>
                      )}
                      {onApprove && (
                        <button
                          type="button"
                          role="button"
                          data-testid="hitl-approve-btn"
                          disabled={isSubmitting}
                          onClick={() =>
                            runAction(() => {
                              const finalArgs = resolveEffectiveDraftArgs();
                              return onApprove(finalArgs);
                            })
                          }
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 font-medium text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isSubmitting && <Loader2 className="w-3 h-3 animate-spin" />}
                          {effectiveConfirmLabel}
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
