import React, { useCallback, useEffect, useState } from 'react';
import { AI_PERMISSIONS, type InterventionTicketRecord } from '@supertoolmarket/ai-agent-core';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  OctagonAlert,
  RefreshCw,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
  type AdminLocaleKey,
} from '../context/AiAdminContext';
import { useAiAdminApi } from '../api';
import {
  AdminToastRegion,
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  useAdminToast,
} from '../primitives/AdminPrimitives';
import { extractErrorMessage } from '../../utils/error';

const HOST_NAVIGATE_EVENT = 'admin:navigate';

const STATUS_VARIANT_MAP: Record<
  string,
  'destructive' | 'secondary' | 'default' | 'outline'
> = {
  PENDING: 'destructive',
  IN_PROGRESS: 'default',
  RESOLVED: 'secondary',
  DISMISSED: 'outline',
};

const COPY: Record<
  AdminLocaleKey,
  {
    statusLabels: Record<string, string>;
    loadFailed: string;
    loadFailedTitle: string;
    resolveNoteRequired: string;
    dismissNoteRequired: string;
    resolveSuccess: string;
    dismissSuccess: string;
    submitFailed: string;
    pageTitle: string;
    pageDesc: string;
    filterAll: string;
    refreshBtn: string;
    colTicketTaskId: string;
    colFailedStepTool: string;
    colCompletedSteps: string;
    colErrorReason: string;
    colStatus: string;
    colCreatedAt: string;
    colActions: string;
    loadingRows: string;
    emptyRows: string;
    stepIndexLabel: string;
    completedOpsBadge: string;
    detailBtn: string;
    resolveBtn: string;
    dismissBtn: string;
    paginationSummary: string;
    prevPage: string;
    nextPage: string;
    drawerTitle: string;
    drawerDesc: string;
    unnamedTool: string;
    blockedStepTitle: string;
    taskRunIdLabel: string;
    memberLabel: string;
    ticketStatusLabel: string;
    createdAtLabel: string;
    resolutionRecordTitle: string;
    handledAtLabel: string;
    timelineTitle: string;
    timelineStepTitle: string;
    argsPrefix: string;
    outputPrefix: string;
    emptyTimeline: string;
    drawerDismissBtn: string;
    drawerResolveBtn: string;
    dialogResolveTitle: string;
    dialogDismissTitle: string;
    dialogResolveLabel: string;
    dialogDismissLabel: string;
    dialogResolvePlaceholder: string;
    dialogDismissPlaceholder: string;
    cancelBtn: string;
    submittingBtn: string;
    confirmSubmitBtn: string;
    forbiddenTitle: string;
  }
> = {
  zh: {
    statusLabels: {
      PENDING: '待接管',
      IN_PROGRESS: '处理中',
      RESOLVED: '已手工完成',
      DISMISSED: '已忽略',
    },
    loadFailed: '加载人工接管工单列表失败',
    loadFailedTitle: '工单列表加载失败',
    resolveNoteRequired: '请填写人工收尾结果说明',
    dismissNoteRequired: '请填写忽略或关闭工单原因',
    resolveSuccess: '工单已标记为手工完成',
    dismissSuccess: '工单已忽略归档',
    submitFailed: '提交处置结果失败，请稍后重试',
    pageTitle: 'AI 多步任务人工接管工单',
    pageDesc: '查看被熔断的多步 AI 工作流，核对已落地生效的前置写操作并人工完成收尾处置。',
    filterAll: '全部',
    refreshBtn: '刷新',
    colTicketTaskId: '工单编号 / 任务 ID',
    colFailedStepTool: '失败步骤 / 工具',
    colCompletedSteps: '已生效前置步数',
    colErrorReason: '失败原因',
    colStatus: '状态',
    colCreatedAt: '创建时间',
    colActions: '操作',
    loadingRows: '正在加载工单数据...',
    emptyRows: '当前筛选条件下暂无待接管工单',
    stepIndexLabel: '第 {step} 步',
    completedOpsBadge: '{count} 个已提交操作',
    detailBtn: '详细',
    resolveBtn: '解决',
    dismissBtn: '忽略',
    paginationSummary: '共 {total} 条工单 · 第 {page} / {totalPages} 页',
    prevPage: '上一页',
    nextPage: '下一页',
    drawerTitle: '人工接管现场快照 · {id}',
    drawerDesc: '已阻断后续步骤以防止二次错单。请按时间线核实以下已完成写步骤后手工处置。',
    unnamedTool: '未命名工具',
    blockedStepTitle: '第 {step} 步阻断（{toolName}）',
    taskRunIdLabel: '任务运行 ID：',
    memberLabel: '发起人成员：',
    ticketStatusLabel: '工单状态：',
    createdAtLabel: '创建时间：',
    resolutionRecordTitle: '人工处置记录（处置人：{handler}）',
    handledAtLabel: '完成时间：',
    timelineTitle: '前序已生效写步骤时间线 ({count})',
    timelineStepTitle: '步骤 #{stepIndex} · {toolName}',
    argsPrefix: '入参：',
    outputPrefix: '出参：',
    emptyTimeline: '暂无前序已生效写操作记录。',
    drawerDismissBtn: '忽略工单',
    drawerResolveBtn: '标记为已手工完成',
    dialogResolveTitle: '确认标记工单为已手工解决',
    dialogDismissTitle: '确认忽略并关闭接管工单',
    dialogResolveLabel: '手工处置完成说明 *',
    dialogDismissLabel: '忽略或无需介入原因 *',
    dialogResolvePlaceholder: '例如：已在审批中心手工补发流程并核验业务单据状态一致',
    dialogDismissPlaceholder: '例如：确认前序单据已回滚作废，无需人工后续处理',
    cancelBtn: '取消',
    submittingBtn: '提交中...',
    confirmSubmitBtn: '确认提交',
    forbiddenTitle: '无权访问 AI 人工接管工单',
  },
  en: {
    statusLabels: {
      PENDING: 'Pending',
      IN_PROGRESS: 'In Progress',
      RESOLVED: 'Resolved',
      DISMISSED: 'Dismissed',
    },
    loadFailed: 'Failed to load intervention tickets',
    loadFailedTitle: 'Failed to Load Tickets',
    resolveNoteRequired: 'Please enter a manual resolution note',
    dismissNoteRequired: 'Please enter a reason for dismissing the ticket',
    resolveSuccess: 'Ticket marked as manually resolved',
    dismissSuccess: 'Ticket dismissed and archived',
    submitFailed: 'Failed to submit disposition, please try again',
    pageTitle: 'AI Multi-Step Intervention Tickets',
    pageDesc:
      'Review circuit-broken multi-step AI workflows, verify committed prior write operations, and complete manual follow-up.',
    filterAll: 'All',
    refreshBtn: 'Refresh',
    colTicketTaskId: 'Ticket / Task ID',
    colFailedStepTool: 'Failed Step / Tool',
    colCompletedSteps: 'Committed Prior Steps',
    colErrorReason: 'Failure Reason',
    colStatus: 'Status',
    colCreatedAt: 'Created At',
    colActions: 'Actions',
    loadingRows: 'Loading tickets...',
    emptyRows: 'No intervention tickets found for the current filter',
    stepIndexLabel: 'Step {step}',
    completedOpsBadge: '{count} committed ops',
    detailBtn: 'Details',
    resolveBtn: 'Resolve',
    dismissBtn: 'Dismiss',
    paginationSummary: '{total} tickets · Page {page} / {totalPages}',
    prevPage: 'Previous',
    nextPage: 'Next',
    drawerTitle: 'Intervention Snapshot · {id}',
    drawerDesc:
      'Subsequent steps have been blocked to prevent duplicate errors. Review the committed write steps below before taking manual action.',
    unnamedTool: 'Unnamed Tool',
    blockedStepTitle: 'Blocked at Step {step} ({toolName})',
    taskRunIdLabel: 'Task Run ID:',
    memberLabel: 'Initiated By:',
    ticketStatusLabel: 'Ticket Status:',
    createdAtLabel: 'Created At:',
    resolutionRecordTitle: 'Manual Resolution (Handler: {handler})',
    handledAtLabel: 'Handled At:',
    timelineTitle: 'Committed Write Steps Timeline ({count})',
    timelineStepTitle: 'Step #{stepIndex} · {toolName}',
    argsPrefix: 'Args: ',
    outputPrefix: 'Output: ',
    emptyTimeline: 'No committed prior write operations recorded.',
    drawerDismissBtn: 'Dismiss Ticket',
    drawerResolveBtn: 'Mark as Resolved',
    dialogResolveTitle: 'Confirm Manual Resolution',
    dialogDismissTitle: 'Confirm Dismiss & Close Ticket',
    dialogResolveLabel: 'Resolution Note *',
    dialogDismissLabel: 'Dismissal Reason *',
    dialogResolvePlaceholder:
      'e.g., Manually resubmitted workflow in approval center and verified business record state',
    dialogDismissPlaceholder:
      'e.g., Confirmed prior records were rolled back; no manual follow-up needed',
    cancelBtn: 'Cancel',
    submittingBtn: 'Submitting...',
    confirmSubmitBtn: 'Confirm',
    forbiddenTitle: 'Access Denied to AI Intervention Tickets',
  },
  ja: {
    statusLabels: {
      PENDING: '対応待ち',
      IN_PROGRESS: '対応中',
      RESOLVED: '手動解決済み',
      DISMISSED: '却下済み',
    },
    loadFailed: '手動介入チケット一覧の読み込みに失敗しました',
    loadFailedTitle: 'チケット一覧の読み込みに失敗しました',
    resolveNoteRequired: '手動対応結果の説明を入力してください',
    dismissNoteRequired: '却下・クローズの理由を入力してください',
    resolveSuccess: 'チケットを手動解決済みとしてマークしました',
    dismissSuccess: 'チケットを却下してアーカイブしました',
    submitFailed: '対応結果の送信に失敗しました。しばらくしてから再試行してください',
    pageTitle: 'AI マルチステップ手動介入チケット',
    pageDesc:
      'サーキットブレーカーで停止したマルチステップ AI ワークフローを確認し、確定済みの先行書き込み操作を照合して手動で完了処理を行います。',
    filterAll: 'すべて',
    refreshBtn: '更新',
    colTicketTaskId: 'チケット番号 / タスク ID',
    colFailedStepTool: '失敗ステップ / ツール',
    colCompletedSteps: '確定済み先行ステップ数',
    colErrorReason: '失敗理由',
    colStatus: 'ステータス',
    colCreatedAt: '作成日時',
    colActions: '操作',
    loadingRows: 'チケットデータを読み込み中...',
    emptyRows: '現在のフィルター条件に一致する介入チケットはありません',
    stepIndexLabel: 'ステップ {step}',
    completedOpsBadge: '{count} 件の確定済み操作',
    detailBtn: '詳細',
    resolveBtn: '解決',
    dismissBtn: '却下',
    paginationSummary: '全 {total} 件 · {page} / {totalPages} ページ',
    prevPage: '前へ',
    nextPage: '次へ',
    drawerTitle: '手動介入スナップショット · {id}',
    drawerDesc:
      '重複エラーを防ぐため後続ステップをブロックしました。以下の完了済み書き込みステップを時系列で確認し、手動で対応してください。',
    unnamedTool: '名称未設定ツール',
    blockedStepTitle: 'ステップ {step} でブロック（{toolName}）',
    taskRunIdLabel: 'タスク実行 ID：',
    memberLabel: '起票メンバー：',
    ticketStatusLabel: 'ステータス：',
    createdAtLabel: '作成日時：',
    resolutionRecordTitle: '手動対応記録（担当者：{handler}）',
    handledAtLabel: '完了日時：',
    timelineTitle: '確定済み先行書き込みステップのタイムライン ({count})',
    timelineStepTitle: 'ステップ #{stepIndex} · {toolName}',
    argsPrefix: '入力：',
    outputPrefix: '出力：',
    emptyTimeline: '確定済みの先行書き込み操作記録はありません。',
    drawerDismissBtn: 'チケットを却下',
    drawerResolveBtn: '手動解決済みとしてマーク',
    dialogResolveTitle: '手動解決済みとしてマークの確認',
    dialogDismissTitle: 'チケット却下・クローズの確認',
    dialogResolveLabel: '手動対応完了メモ *',
    dialogDismissLabel: '却下・介入不要の理由 *',
    dialogResolvePlaceholder:
      '例：承認センターで手動再起票し、業務伝票のステータス整合性を確認済み',
    dialogDismissPlaceholder:
      '例：先行伝票がロールバック済みであることを確認、手動の後続対応は不要',
    cancelBtn: 'キャンセル',
    submittingBtn: '送信中...',
    confirmSubmitBtn: '確定して送信',
    forbiddenTitle: 'AI 手動介入チケットへのアクセス権限がありません',
  },
};

function formatDateTime(val?: string | null, lang: AdminLocaleKey = 'zh'): string {
  if (!val) return '-';
  const d = new Date(val);
  const localeStr = lang === 'en' ? 'en-US' : lang === 'ja' ? 'ja-JP' : 'zh-CN';
  return isNaN(d.getTime()) ? String(val) : d.toLocaleString(localeStr);
}

function AiInterventionManagerInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canManagePermission = hasPermission(AI_PERMISSIONS.INTERVENTION_MANAGE);

  const [items, setItems] = useState<InterventionTicketRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedTicket, setSelectedTicket] = useState<InterventionTicketRecord | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [actionMode, setActionMode] = useState<'resolve' | 'dismiss' | null>(null);
  const [actionTicket, setActionTicket] = useState<InterventionTicketRecord | null>(null);
  const [dispositionNote, setDispositionNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const fetchTickets = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const res = await api.listAiInterventionTickets({
        status: statusFilter || undefined,
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(Number(res.total));
    } catch (err: any) {
      setListError(extractErrorMessage(err, c.loadFailed));
    } finally {
      setLoading(false);
    }
  }, [api, statusFilter, page, pageSize, c.loadFailed]);

  useEffect(() => {
    void fetchTickets();
  }, [fetchTickets]);

  useEffect(() => {
    const loadFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const targetId = params.get('id');
      if (!targetId) return;
      void api
        .getAiInterventionTicket(targetId)
        .then((ticket) => {
          setSelectedTicket(ticket);
          setDrawerOpen(true);
        })
        .catch(() => {});
    };

    loadFromLocation();
    window.addEventListener('popstate', loadFromLocation);
    window.addEventListener(HOST_NAVIGATE_EVENT, loadFromLocation);
    return () => {
      window.removeEventListener('popstate', loadFromLocation);
      window.removeEventListener(HOST_NAVIGATE_EVENT, loadFromLocation);
    };
  }, [api]);

  const openDetail = async (ticket: InterventionTicketRecord) => {
    setSelectedTicket(ticket);
    setDrawerOpen(true);
    const fresh = await api.getAiInterventionTicket(ticket.id).catch(() => ticket);
    setSelectedTicket(fresh);
  };

  const openActionDialog = (mode: 'resolve' | 'dismiss', ticket: InterventionTicketRecord) => {
    setActionMode(mode);
    setActionTicket(ticket);
    setDispositionNote('');
    setDialogError(null);
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispositionNote.trim()) {
      setDialogError(
        actionMode === 'resolve' ? c.resolveNoteRequired : c.dismissNoteRequired,
      );
      return;
    }

    setSubmitting(true);
    setDialogError(null);
    try {
      const updated =
        actionMode === 'resolve'
          ? await api.resolveAiInterventionTicket(actionTicket!.id, dispositionNote.trim())
          : await api.dismissAiInterventionTicket(actionTicket!.id, dispositionNote.trim());
      toast.success(actionMode === 'resolve' ? c.resolveSuccess : c.dismissSuccess);
      setActionMode(null);
      setActionTicket(null);
      if (selectedTicket?.id === updated.id) {
        setSelectedTicket(updated);
      }
      await fetchTickets();
    } catch (err: any) {
      setDialogError(extractErrorMessage(err, c.submitFailed));
    } finally {
      setSubmitting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="stm-agent-root p-6 space-y-5" data-testid="ai-intervention-page">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-destructive" />
            <span>{c.pageTitle}</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {c.pageDesc}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {(['', 'PENDING', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'] as const).map((status) => (
            <Button
              key={status || 'ALL'}
              variant={statusFilter === status ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setStatusFilter(status);
                setPage(1);
              }}
            >
              {status ? c.statusLabels[status] || status : c.filterAll}
            </Button>
          ))}
          <Button variant="outline" size="sm" onClick={() => void fetchTickets()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1 ${loading ? 'animate-spin' : ''}`} />
            {c.refreshBtn}
          </Button>
        </div>
      </div>

      {listError && (
        <Alert variant="destructive">
          <OctagonAlert className="w-4 h-4 shrink-0" />
          <div>
            <AlertTitle>{c.loadFailedTitle}</AlertTitle>
            <AlertDescription>{listError}</AlertDescription>
          </div>
        </Alert>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-3 px-4 font-medium">{c.colTicketTaskId}</th>
                <th className="py-3 px-4 font-medium">{c.colFailedStepTool}</th>
                <th className="py-3 px-4 font-medium">{c.colCompletedSteps}</th>
                <th className="py-3 px-4 font-medium">{c.colErrorReason}</th>
                <th className="py-3 px-4 font-medium">{c.colStatus}</th>
                <th className="py-3 px-4 font-medium">{c.colCreatedAt}</th>
                <th className="py-3 px-4 font-medium text-right">{c.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-muted-foreground">
                    {loading ? c.loadingRows : c.emptyRows}
                  </td>
                </tr>
              ) : (
                items.map((ticket) => {
                  const statusMeta = {
                    label: c.statusLabels[ticket.status] || ticket.status,
                    variant: STATUS_VARIANT_MAP[ticket.status] || ('outline' as const),
                  };
                  const canAction =
                    canManagePermission &&
                    (ticket.status === 'PENDING' || ticket.status === 'IN_PROGRESS');
                  return (
                    <tr key={ticket.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 px-4 align-top">
                        <div className="font-mono text-xs font-medium">{ticket.id}</div>
                        <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                          {ticket.taskRunId}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top">
                        <div className="font-medium">
                          {fmtCopy(c.stepIndexLabel, { step: ticket.failedStepIndex })}
                        </div>
                        <div className="font-mono text-xs text-muted-foreground mt-0.5">
                          {ticket.failedToolName || '-'}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top">
                        <Badge variant="outline">
                          {fmtCopy(c.completedOpsBadge, { count: ticket.completedStepsCount })}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 align-top max-w-xs">
                        <div className="line-clamp-2 text-xs text-destructive">
                          {ticket.errorCode ? `[${ticket.errorCode}] ` : ''}
                          {ticket.errorMessage}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-top">
                        <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                      </td>
                      <td className="py-3 px-4 align-top text-xs text-muted-foreground">
                        {formatDateTime(ticket.createdAt, lang)}
                      </td>
                      <td className="py-3 px-4 align-top text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void openDetail(ticket)}
                          >
                            <Eye className="w-3.5 h-3.5 mr-1" />
                            {c.detailBtn}
                          </Button>
                          {canAction && (
                            <>
                              <Button
                                size="sm"
                                onClick={() => openActionDialog('resolve', ticket)}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                                {c.resolveBtn}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openActionDialog('dismiss', ticket)}
                              >
                                <XCircle className="w-3.5 h-3.5 mr-1" />
                                {c.dismissBtn}
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t text-xs text-muted-foreground">
          <span>
            {fmtCopy(c.paginationSummary, { total, page, totalPages })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              {c.prevPage}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              {c.nextPage}
            </Button>
          </div>
        </div>
      </Card>

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent className="sm:max-w-xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-primary" />
              <span>{fmtCopy(c.drawerTitle, { id: selectedTicket?.id ?? '' })}</span>
            </SheetTitle>
            <SheetDescription>
              {c.drawerDesc}
            </SheetDescription>
          </SheetHeader>

          {selectedTicket && (
            <div className="mt-5 space-y-5 text-xs">
              <Alert variant="destructive">
                <OctagonAlert className="w-4 h-4 shrink-0" />
                <div>
                  <AlertTitle>
                    {fmtCopy(c.blockedStepTitle, {
                      step: selectedTicket.failedStepIndex,
                      toolName: selectedTicket.failedToolName || c.unnamedTool,
                    })}
                  </AlertTitle>
                  <AlertDescription className="mt-1 break-all">
                    {selectedTicket.errorCode ? `[${selectedTicket.errorCode}] ` : ''}
                    {selectedTicket.errorMessage}
                  </AlertDescription>
                </div>
              </Alert>

              <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 bg-muted/20">
                <div>
                  <span className="text-muted-foreground">{c.taskRunIdLabel}</span>
                  <div className="font-mono mt-0.5">{selectedTicket.taskRunId}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">{c.memberLabel}</span>
                  <div className="mt-0.5">
                    {selectedTicket.memberName ? (
                      <>
                        <span className="font-medium">{selectedTicket.memberName}</span>
                        <span className="font-mono text-[11px] text-muted-foreground ml-1.5">
                          ({selectedTicket.memberId})
                        </span>
                      </>
                    ) : (
                      <span className="font-mono">{selectedTicket.memberId}</span>
                    )}
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">{c.ticketStatusLabel}</span>
                  <div className="mt-0.5">
                    <Badge variant={STATUS_VARIANT_MAP[selectedTicket.status] || 'outline'}>
                      {c.statusLabels[selectedTicket.status] || selectedTicket.status}
                    </Badge>
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">{c.createdAtLabel}</span>
                  <div className="mt-0.5">{formatDateTime(selectedTicket.createdAt, lang)}</div>
                </div>
              </div>

              {selectedTicket.resolutionNote && (
                <div className="rounded-lg border p-3 space-y-1 bg-muted/30">
                  <div className="font-medium flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>
                      {fmtCopy(c.resolutionRecordTitle, {
                        handler:
                          selectedTicket.handlerMemberName || selectedTicket.handlerMemberId || '-',
                      })}
                    </span>
                  </div>
                  <p className="text-muted-foreground">{selectedTicket.resolutionNote}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {c.handledAtLabel}{formatDateTime(selectedTicket.handledAt, lang)}
                  </p>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold mb-2 flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-primary" />
                  <span>
                    {fmtCopy(c.timelineTitle, { count: selectedTicket.completedStepsCount })}
                  </span>
                </h3>
                {selectedTicket.completedStepsSummary?.length ? (
                  <ol className="space-y-2.5 border-l-2 border-primary/30 pl-4 ml-1.5">
                    {selectedTicket.completedStepsSummary.map((step, idx) => (
                      <li key={step.ledgerId || idx} className="rounded-md border p-2.5 bg-card">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold">
                            {fmtCopy(c.timelineStepTitle, {
                              stepIndex: step.stepIndex,
                              toolName: step.toolName,
                            })}
                          </span>
                          <Badge variant="outline">{step.callStatus}</Badge>
                        </div>
                        {step.args && (
                          <pre className="mt-1.5 rounded bg-muted p-2 text-[11px] overflow-x-auto">
                            {c.argsPrefix}{JSON.stringify(step.args, null, 2)}
                          </pre>
                        )}
                        {step.outputResult !== undefined && (
                          <pre className="mt-1 rounded bg-muted/70 p-2 text-[11px] overflow-x-auto">
                            {c.outputPrefix}{JSON.stringify(step.outputResult, null, 2)}
                          </pre>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted-foreground">{c.emptyTimeline}</p>
                )}
              </div>

              {canManagePermission &&
                (selectedTicket.status === 'PENDING' || selectedTicket.status === 'IN_PROGRESS') && (
                  <div className="flex items-center justify-end gap-2 pt-3 border-t">
                    <Button
                      variant="outline"
                      onClick={() => openActionDialog('dismiss', selectedTicket)}
                    >
                      {c.drawerDismissBtn}
                    </Button>
                    <Button onClick={() => openActionDialog('resolve', selectedTicket)}>
                      {c.drawerResolveBtn}
                    </Button>
                  </div>
                )}
            </div>
          )}
        </SheetContent>
      </Sheet>

      <Dialog
        open={Boolean(actionMode && actionTicket)}
        onOpenChange={(open) => {
          if (!open) {
            setActionMode(null);
            setActionTicket(null);
            setDialogError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {actionMode === 'resolve' ? c.dialogResolveTitle : c.dialogDismissTitle}
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleConfirmAction} className="space-y-4">
            {dialogError && (
              <Alert variant="destructive" data-testid="intervention-dialog-error">
                <OctagonAlert className="w-4 h-4 shrink-0" />
                <AlertDescription>{dialogError}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <Label htmlFor="intervention-note">
                {actionMode === 'resolve' ? c.dialogResolveLabel : c.dialogDismissLabel}
              </Label>
              <Input
                id="intervention-note"
                value={dispositionNote}
                onChange={(e) => setDispositionNote(e.target.value)}
                placeholder={
                  actionMode === 'resolve'
                    ? c.dialogResolvePlaceholder
                    : c.dialogDismissPlaceholder
                }
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setActionMode(null);
                  setActionTicket(null);
                }}
              >
                {c.cancelBtn}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? c.submittingBtn : c.confirmSubmitBtn}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiInterventionManager() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.INTERVENTION_VIEW, AI_PERMISSIONS.INTERVENTION_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[
            AI_PERMISSIONS.INTERVENTION_VIEW,
            AI_PERMISSIONS.INTERVENTION_MANAGE,
          ]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiInterventionManagerInner />
    </AiPermissionGate>
  );
}
