import React, { useCallback, useEffect, useState } from 'react';
import {
  AI_PERMISSIONS,
  type AiAuditRecord,
  type AiAuditRetentionRule,
  type AiAuditVerifyResult,
} from '@supertoolmarket/ai-agent-core';
import {
  CheckCircle2,
  Download,
  Eye,
  FileCheck,
  OctagonAlert,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
} from '../context/AiAdminContext';
import { useAiAdminApi, type AiAuditEpochItem } from '../api';
import { extractErrorMessage } from '../../utils/error';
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useAdminToast,
} from '../primitives/AdminPrimitives';

const OUTCOME_BADGE: Record<string, 'default' | 'destructive' | 'secondary' | 'outline'> = {
  SUCCESS: 'secondary',
  FAILED: 'destructive',
  BLOCKED: 'destructive',
  CANCELLED: 'outline',
  PENDING: 'default',
};

const COPY = {
  zh: {
    localeTag: 'zh-CN',
    eventTypes: {
      chat_turn_completed: '对话轮次完成',
      tool_call_executed: '工具调用成功',
      tool_call_failed: '工具调用失败',
      hitl_requested: '发起人工审批',
      hitl_approved: '人工审批通过',
      hitl_rejected: '人工审批拒绝',
      human_only_blocked: '人工排他拦截',
      task_failed_blocked: '失败熔断转接管',
      task_cancelled: '任务已取消',
      intervention_resolved: '接管工单已解决',
      intervention_dismissed: '接管工单已忽略',
      retention_rule_updated: '审计保留策略变更',
      pii_masked: '出境 PII 脱敏',
      prompt_injection_blocked: '提示词注入拦截',
      policy_rule_blocked: '安全策略硬拒绝',
      ssrf_blocked: '出网 SSRF 拦截',
      provider_config_saved: '模型供应商配置变更',
      provider_config_deleted: '模型供应商配置删除',
      tool_plugin_installed: '工具市场插件安装',
      tool_plugin_toggled: '工具市场插件启停',
      tool_plugin_uninstalled: '工具市场插件卸载',
      budget_warning_triggered: '月度预算软告警',
      budget_cap_blocked: '月度预算硬熔断',
    } as Record<string, string>,
    loadError: '加载 AI 审计日志失败',
    verifySuccess: '审计哈希链校验完整：共 {count} 条日志无篡改',
    verifyBrokenToast: '警告：检测到审计哈希链在第 {seq} 条处断裂',
    verifyError: '哈希链校验请求失败',
    rolloverSuccess: '已完成审计纪元归档结转并开启新纪元',
    rolloverError: '归档结转失败',
    exportSuccess: '审计报表已开始下载 ({fmt})',
    exportError: '导出失败',
    retentionMinError: '合规底线要求审计保留天数必须为大于等于 7 的整数',
    retentionSaved: 'AI 审计保留策略已更新为 {days} 天',
    retentionSaveError: '保留策略保存失败',
    pageTitle: 'AI 全链路 SOC2 防篡改审计日志',
    pageDesc: '所有工具调用、人工审批决定、高危阻断与失败接管均受只追加链式哈希保护。',
    currentRetention: ' 当前保留策略：{days} 天',
    epochCount: ' · 共 {count} 个审计纪元',
    verifying: '校验中...',
    verifyChain: '校验哈希链',
    rolloverEpoch: '归档结转纪元',
    exportCsv: '导出 CSV',
    exportJson: '导出 JSON',
    retentionPolicy: '保留策略',
    verifyIntactTitle: '哈希链自检通过 · Epoch {epochId}',
    verifyBrokenTitle: '安全告警：哈希链完整校验失败 · Epoch {epochId}',
    verifyIntactDesc:
      '已逐条重算校验 {count} 条审计记录，所有前驱与条目摘要均严格匹配，无篡改痕迹。',
    verifyBrokenDesc:
      '断裂位置：Seq #{seq} (ID: {logId})。预期哈希：{expected}，实际库内值：{actual}',
    eventTypeFilterLabel: '事件类型筛选',
    allEventTypes: '全部事件类型',
    outcomePlaceholder: '结果 (SUCCESS/FAILED/BLOCKED)',
    toolNamePlaceholder: '工具名称',
    taskRunIdPlaceholder: '任务 ID (aitask_...)',
    resetFilters: '重置筛选',
    query: '查询',
    colTimeEpoch: '时间 / 纪元序号',
    colEventType: '事件类型',
    colToolMode: '工具 / 模式',
    colOutcome: '结果状态',
    colTaskActor: '任务 / 操作人',
    colHashDigest: '链式摘要',
    colDetail: '详情',
    loadingLogs: '正在查询审计日志...',
    emptyLogs: '暂无符合条件的 AI 审计记录',
    memberPrefix: '成员：',
    detailBtn: '详情',
    paginationSummary: '共 {total} 条审计日志 · 第 {page} / {totalPages} 页',
    prevPage: '上一页',
    nextPage: '下一页',
    detailTitle: '审计日志取证详情 · {id}',
    tabOverview: '概览链路',
    tabSnapshots: '脱敏输入/输出',
    tabHash: '防篡改哈希',
    labelEventType: '事件类型：',
    labelOutcome: '结果状态：',
    labelTraceId: 'Trace ID：',
    labelDuration: '耗时 (ms)：',
    labelActor: '操作成员：',
    labelToolName: '工具名称：',
    labelErrorMessage: '异常信息：',
    inputSnapshotTitle: '入参快照（已脱敏且上限 32KB）',
    outputSnapshotTitle: '出参快照（已脱敏且上限 32KB）',
    labelEpochSeq: 'Epoch / Seq：',
    labelPrevHash: '前驱哈希 (prev_hash)：',
    labelEntryHash: '本条哈希 (entry_hash)：',
    retentionDialogTitle: '配置 AI 审计合规保留策略',
    retentionDaysLabel: '日志保留天数（合规底线 >= 7 天）',
    archiveBeforeDropLabel: '清理超期纪元前优先确认已归档结转',
    cancel: '取消',
    saving: '保存中...',
    savePolicy: '保存策略',
    forbiddenTitle: '无权访问 AI 合规审计日志',
  },
  en: {
    localeTag: 'en-US',
    eventTypes: {
      chat_turn_completed: 'Chat Turn Completed',
      tool_call_executed: 'Tool Call Executed',
      tool_call_failed: 'Tool Call Failed',
      hitl_requested: 'HITL Approval Requested',
      hitl_approved: 'HITL Approved',
      hitl_rejected: 'HITL Rejected',
      human_only_blocked: 'Human-Only Blocked',
      task_failed_blocked: 'Task Failed & Escalated',
      task_cancelled: 'Task Cancelled',
      intervention_resolved: 'Intervention Resolved',
      intervention_dismissed: 'Intervention Dismissed',
      retention_rule_updated: 'Retention Policy Updated',
      pii_masked: 'Outbound PII Masked',
      prompt_injection_blocked: 'Prompt Injection Blocked',
      policy_rule_blocked: 'Security Policy Blocked',
      ssrf_blocked: 'Outbound SSRF Blocked',
      provider_config_saved: 'Provider Config Saved',
      provider_config_deleted: 'Provider Config Deleted',
      tool_plugin_installed: 'Tool Plugin Installed',
      tool_plugin_toggled: 'Tool Plugin Toggled',
      tool_plugin_uninstalled: 'Tool Plugin Uninstalled',
      budget_warning_triggered: 'Monthly Budget Warning',
      budget_cap_blocked: 'Monthly Budget Cap Blocked',
    } as Record<string, string>,
    loadError: 'Failed to load AI audit logs',
    verifySuccess: 'Audit hash chain intact: {count} log(s) verified without tampering',
    verifyBrokenToast: 'Warning: Audit hash chain broken at Seq #{seq}',
    verifyError: 'Hash chain verification request failed',
    rolloverSuccess: 'Audit epoch archived and rolled over to a new epoch',
    rolloverError: 'Epoch rollover failed',
    exportSuccess: 'Audit report download started ({fmt})',
    exportError: 'Export failed',
    retentionMinError:
      'Compliance requires audit retention days to be an integer greater than or equal to 7',
    retentionSaved: 'AI audit retention policy updated to {days} days',
    retentionSaveError: 'Failed to save retention policy',
    pageTitle: 'AI End-to-End SOC2 Tamper-Evident Audit Logs',
    pageDesc:
      'All tool calls, human approval decisions, high-risk blocks, and failure escalations are protected by an append-only hash chain.',
    currentRetention: ' Retention policy: {days} days',
    epochCount: ' · {count} audit epoch(s)',
    verifying: 'Verifying...',
    verifyChain: 'Verify Hash Chain',
    rolloverEpoch: 'Rollover Epoch',
    exportCsv: 'Export CSV',
    exportJson: 'Export JSON',
    retentionPolicy: 'Retention Policy',
    verifyIntactTitle: 'Hash Chain Verified · Epoch {epochId}',
    verifyBrokenTitle: 'Security Alert: Hash Chain Verification Failed · Epoch {epochId}',
    verifyIntactDesc:
      'Recomputed and verified {count} audit record(s); all previous and entry digests match strictly with no signs of tampering.',
    verifyBrokenDesc:
      'Broken at Seq #{seq} (ID: {logId}). Expected hash: {expected}, actual stored hash: {actual}',
    eventTypeFilterLabel: 'Filter by event type',
    allEventTypes: 'All Event Types',
    outcomePlaceholder: 'Outcome (SUCCESS/FAILED/BLOCKED)',
    toolNamePlaceholder: 'Tool Name',
    taskRunIdPlaceholder: 'Task ID (aitask_...)',
    resetFilters: 'Reset',
    query: 'Search',
    colTimeEpoch: 'Time / Epoch Seq',
    colEventType: 'Event Type',
    colToolMode: 'Tool / Mode',
    colOutcome: 'Outcome',
    colTaskActor: 'Task / Actor',
    colHashDigest: 'Chain Digest',
    colDetail: 'Detail',
    loadingLogs: 'Loading audit logs...',
    emptyLogs: 'No matching AI audit records found',
    memberPrefix: 'Actor: ',
    detailBtn: 'Details',
    paginationSummary: '{total} audit log(s) · Page {page} of {totalPages}',
    prevPage: 'Previous',
    nextPage: 'Next',
    detailTitle: 'Audit Log Forensic Details · {id}',
    tabOverview: 'Overview',
    tabSnapshots: 'Sanitized I/O',
    tabHash: 'Tamper-Evident Hash',
    labelEventType: 'Event Type:',
    labelOutcome: 'Outcome:',
    labelTraceId: 'Trace ID:',
    labelDuration: 'Duration (ms):',
    labelActor: 'Actor:',
    labelToolName: 'Tool Name:',
    labelErrorMessage: 'Error Message:',
    inputSnapshotTitle: 'Input Snapshot (Sanitized, max 32KB)',
    outputSnapshotTitle: 'Output Snapshot (Sanitized, max 32KB)',
    labelEpochSeq: 'Epoch / Seq:',
    labelPrevHash: 'Previous Hash (prev_hash):',
    labelEntryHash: 'Entry Hash (entry_hash):',
    retentionDialogTitle: 'Configure AI Audit Retention Policy',
    retentionDaysLabel: 'Retention Days (Minimum 7 days)',
    archiveBeforeDropLabel: 'Confirm archived rollover before purging expired epochs',
    cancel: 'Cancel',
    saving: 'Saving...',
    savePolicy: 'Save Policy',
    forbiddenTitle: 'No Permission to Access AI Compliance Audit Logs',
  },
  ja: {
    localeTag: 'ja-JP',
    eventTypes: {
      chat_turn_completed: 'チャットターン完了',
      tool_call_executed: 'ツール呼び出し成功',
      tool_call_failed: 'ツール呼び出し失敗',
      hitl_requested: '人の承認を要求',
      hitl_approved: '人の承認が可決',
      hitl_rejected: '人の承認が却下',
      human_only_blocked: '人間専用ブロック',
      task_failed_blocked: '失敗遮断・引き継ぎ',
      task_cancelled: 'タスクキャンセル済み',
      intervention_resolved: '介入チケット解決済み',
      intervention_dismissed: '介入チケット却下済み',
      retention_rule_updated: '監査保持ポリシー更新',
      pii_masked: '外部送信 PII マスク',
      prompt_injection_blocked: 'プロンプトインジェクション遮断',
      policy_rule_blocked: 'セキュリティポリシー拒否',
      ssrf_blocked: '外部 SSRF 遮断',
      provider_config_saved: 'モデルプロバイダー設定保存',
      provider_config_deleted: 'モデルプロバイダー設定削除',
      tool_plugin_installed: 'ツールプラグイン導入',
      tool_plugin_toggled: 'ツールプラグイン切替',
      tool_plugin_uninstalled: 'ツールプラグイン削除',
      budget_warning_triggered: '月間予算警告',
      budget_cap_blocked: '月間予算上限遮断',
    } as Record<string, string>,
    loadError: 'AI 監査ログの読み込みに失敗しました',
    verifySuccess: '監査ハッシュチェーンは完全です：計 {count} 件のログに改ざんはありません',
    verifyBrokenToast: '警告：監査ハッシュチェーンが Seq #{seq} で破損しています',
    verifyError: 'ハッシュチェーン検証リクエストに失敗しました',
    rolloverSuccess: '監査エポックのアーカイブ繰越を完了し、新しいエポックを開始しました',
    rolloverError: 'アーカイブ繰越に失敗しました',
    exportSuccess: '監査レポートのダウンロードを開始しました ({fmt})',
    exportError: 'エクスポートに失敗しました',
    retentionMinError: 'コンプライアンス要件により、監査保持日数は 7 以上の整数である必要があります',
    retentionSaved: 'AI 監査保持ポリシーを {days} 日に更新しました',
    retentionSaveError: '保持ポリシーの保存に失敗しました',
    pageTitle: 'AI エンドツーエンド SOC2 改ざん防止監査ログ',
    pageDesc:
      'すべてのツール呼び出し、人の承認判断、高リスク遮断、失敗引き継ぎは追記専用ハッシュチェーンで保護されています。',
    currentRetention: ' 現在の保持ポリシー：{days} 日',
    epochCount: ' · 計 {count} 個の監査エポック',
    verifying: '検証中...',
    verifyChain: 'ハッシュチェーン検証',
    rolloverEpoch: 'エポック繰越',
    exportCsv: 'CSV エクスポート',
    exportJson: 'JSON エクスポート',
    retentionPolicy: '保持ポリシー',
    verifyIntactTitle: 'ハッシュチェーン自己検証合格 · Epoch {epochId}',
    verifyBrokenTitle: 'セキュリティ警告：ハッシュチェーン検証失敗 · Epoch {epochId}',
    verifyIntactDesc:
      '{count} 件の監査レコードを再計算・検証し、すべての前駆ハッシュとエントリダイジェストが厳密に一致しました。',
    verifyBrokenDesc:
      '破損箇所：Seq #{seq} (ID: {logId})。期待ハッシュ：{expected}、DB 内の実測値：{actual}',
    eventTypeFilterLabel: 'イベント種別で絞り込み',
    allEventTypes: 'すべてのイベント種別',
    outcomePlaceholder: '結果 (SUCCESS/FAILED/BLOCKED)',
    toolNamePlaceholder: 'ツール名',
    taskRunIdPlaceholder: 'タスク ID (aitask_...)',
    resetFilters: 'リセット',
    query: '検索',
    colTimeEpoch: '日時 / エポック番号',
    colEventType: 'イベント種別',
    colToolMode: 'ツール / モード',
    colOutcome: '結果ステータス',
    colTaskActor: 'タスク / 実行者',
    colHashDigest: 'チェーンダイジェスト',
    colDetail: '詳細',
    loadingLogs: '監査ログを検索中...',
    emptyLogs: '条件に一致する AI 監査レコードがありません',
    memberPrefix: 'メンバー：',
    detailBtn: '詳細',
    paginationSummary: '計 {total} 件 · {page} / {totalPages} ページ',
    prevPage: '前へ',
    nextPage: '次へ',
    detailTitle: '監査ログフォレンジック詳細 · {id}',
    tabOverview: '概要トレース',
    tabSnapshots: 'マスク済み入出力',
    tabHash: '改ざん防止ハッシュ',
    labelEventType: 'イベント種別：',
    labelOutcome: '結果ステータス：',
    labelTraceId: 'Trace ID：',
    labelDuration: '所要時間 (ms)：',
    labelActor: '操作メンバー：',
    labelToolName: 'ツール名：',
    labelErrorMessage: 'エラー情報：',
    inputSnapshotTitle: '入力スナップショット（マスク済み・上限 32KB）',
    outputSnapshotTitle: '出力スナップショット（マスク済み・上限 32KB）',
    labelEpochSeq: 'Epoch / Seq：',
    labelPrevHash: '前駆ハッシュ (prev_hash)：',
    labelEntryHash: 'エントリハッシュ (entry_hash)：',
    retentionDialogTitle: 'AI 監査コンプライアンス保持ポリシー設定',
    retentionDaysLabel: 'ログ保持日数（コンプライアンス下限 >= 7 日）',
    archiveBeforeDropLabel: '期限切れエポックを削除する前にアーカイブ繰越を確認する',
    cancel: 'キャンセル',
    saving: '保存中...',
    savePolicy: 'ポリシーを保存',
    forbiddenTitle: 'AI コンプライアンス監査ログへのアクセス権限がありません',
  },
};

function formatDateTime(val?: string | null, localeTag = 'zh-CN'): string {
  if (!val) return '-';
  const d = new Date(val);
  return isNaN(d.getTime()) ? String(val) : d.toLocaleString(localeTag);
}

function AiAuditLogViewerInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canExport = hasPermission(AI_PERMISSIONS.AUDIT_EXPORT);
  const canManage = hasPermission(AI_PERMISSIONS.AUDIT_MANAGE);

  const [items, setItems] = useState<AiAuditRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [eventType, setEventType] = useState('');
  const [outcome, setOutcome] = useState('');
  const [toolName, setToolName] = useState('');
  const [taskRunId, setTaskRunId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);

  const [epochs, setEpochs] = useState<AiAuditEpochItem[]>([]);
  const [verifyResult, setVerifyResult] = useState<AiAuditVerifyResult | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [retentionRule, setRetentionRule] = useState<AiAuditRetentionRule | null>(null);
  const [retentionOpen, setRetentionOpen] = useState(false);
  const [retentionDaysInput, setRetentionDaysInput] = useState('180');
  const [archiveBeforeDropInput, setArchiveBeforeDropInput] = useState(true);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [retentionError, setRetentionError] = useState<string | null>(null);

  const [selectedLog, setSelectedLog] = useState<AiAuditRecord | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [logsRes, epochList, rule] = await Promise.all([
        api.listAiAuditLogs({
          eventType: eventType || undefined,
          outcome: outcome || undefined,
          toolName: toolName || undefined,
          taskRunId: taskRunId || undefined,
          page,
          pageSize,
        }),
        api.listAiAuditEpochs().catch(() => []),
        api.getAiAuditRetentionRule().catch(() => null),
      ]);
      setItems(logsRes.items);
      setTotal(Number(logsRes.total));
      setEpochs(epochList);
      if (rule) {
        setRetentionRule(rule);
        setRetentionDaysInput(String(rule.retentionDays));
        setArchiveBeforeDropInput(Boolean(rule.archiveBeforeDrop));
      }
    } catch (err: any) {
      setErrorMsg(extractErrorMessage(err, c.loadError));
    } finally {
      setLoading(false);
    }
  }, [api, eventType, outcome, toolName, taskRunId, page, pageSize, c.loadError]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const handleVerifyChain = async () => {
    setVerifying(true);
    try {
      const res = await api.verifyAiAuditChain();
      setVerifyResult(res);
      if (res.intact) {
        toast.success(fmtCopy(c.verifySuccess, { count: res.verifiedCount }));
      } else {
        toast.error(fmtCopy(c.verifyBrokenToast, { seq: res.brokenAtSeq ?? '' }));
      }
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.verifyError));
    } finally {
      setVerifying(false);
    }
  };

  const handleRolloverEpoch = async () => {
    try {
      await api.rolloverAiAuditEpoch('admin_manual_rollover');
      toast.success(c.rolloverSuccess);
      await fetchData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.rolloverError));
    }
  };

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      await api.downloadAiAuditExport(
        {
          eventType: eventType || undefined,
          outcome: outcome || undefined,
          toolName: toolName || undefined,
          taskRunId: taskRunId || undefined,
        },
        format,
      );
      toast.success(fmtCopy(c.exportSuccess, { fmt: format.toUpperCase() }));
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.exportError));
    }
  };

  const handleSaveRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedDays = Number(retentionDaysInput);
    if (!Number.isInteger(parsedDays) || parsedDays < 7) {
      setRetentionError(c.retentionMinError);
      return;
    }

    setRetentionSaving(true);
    setRetentionError(null);
    try {
      const saved = await api.updateAiAuditRetentionRule({
        retentionDays: parsedDays,
        archiveBeforeDrop: archiveBeforeDropInput,
      });
      setRetentionRule(saved);
      setRetentionOpen(false);
      toast.success(fmtCopy(c.retentionSaved, { days: saved.retentionDays }));
      await fetchData();
    } catch (err: any) {
      setRetentionError(extractErrorMessage(err, c.retentionSaveError));
    } finally {
      setRetentionSaving(false);
    }
  };

  const openDetail = async (item: AiAuditRecord) => {
    setSelectedLog(item);
    try {
      const fresh = await api.getAiAuditLogDetail(item.id);
      setSelectedLog(fresh);
    } catch {}
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="stm-agent-root p-6 space-y-5" data-testid="ai-audit-log-page">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
            <FileCheck className="w-5 h-5 text-primary" />
            <span>{c.pageTitle}</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {c.pageDesc}
            {retentionRule ? fmtCopy(c.currentRetention, { days: retentionRule.retentionDays }) : ''}
            {epochs.length > 0 ? fmtCopy(c.epochCount, { count: epochs.length }) : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleVerifyChain()}
            disabled={verifying}
          >
            <ShieldCheck className="w-4 h-4 mr-1" />
            {verifying ? c.verifying : c.verifyChain}
          </Button>
          {canManage && (
            <Button variant="outline" size="sm" onClick={() => void handleRolloverEpoch()}>
              <RotateCcw className="w-4 h-4 mr-1" />
              {c.rolloverEpoch}
            </Button>
          )}
          {canExport && (
            <>
              <Button variant="outline" size="sm" onClick={() => void handleExport('csv')}>
                <Download className="w-4 h-4 mr-1" />
                {c.exportCsv}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void handleExport('json')}>
                <Download className="w-4 h-4 mr-1" />
                {c.exportJson}
              </Button>
            </>
          )}
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRetentionError(null);
                setRetentionOpen(true);
              }}
            >
              <Settings className="w-4 h-4 mr-1" />
              {c.retentionPolicy}
            </Button>
          )}
        </div>
      </div>

      {verifyResult && (
        <Alert variant={verifyResult.intact ? 'default' : 'destructive'}>
          {verifyResult.intact ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0" />
          )}
          <div>
            <AlertTitle>
              {verifyResult.intact
                ? fmtCopy(c.verifyIntactTitle, { epochId: verifyResult.epochId })
                : fmtCopy(c.verifyBrokenTitle, { epochId: verifyResult.epochId })}
            </AlertTitle>
            <AlertDescription className="text-xs mt-1">
              {verifyResult.intact
                ? fmtCopy(c.verifyIntactDesc, { count: verifyResult.verifiedCount })
                : fmtCopy(c.verifyBrokenDesc, {
                    seq: verifyResult.brokenAtSeq ?? '',
                    logId: verifyResult.brokenLogId ?? '',
                    expected: verifyResult.expectedHash ?? '',
                    actual: verifyResult.actualHash ?? '',
                  })}
            </AlertDescription>
          </div>
        </Alert>
      )}

      {errorMsg && (
        <Alert variant="destructive">
          <OctagonAlert className="w-4 h-4 shrink-0" />
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      )}

      <Card className="p-4">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <select
            aria-label={c.eventTypeFilterLabel}
            className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{c.allEventTypes}</option>
            {Object.entries(c.eventTypes).map(([code, label]) => (
              <option key={code} value={code}>
                {label} ({code})
              </option>
            ))}
          </select>
          <Input
            placeholder={c.outcomePlaceholder}
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value);
              setPage(1);
            }}
          />
          <Input
            placeholder={c.toolNamePlaceholder}
            value={toolName}
            onChange={(e) => {
              setToolName(e.target.value);
              setPage(1);
            }}
          />
          <Input
            placeholder={c.taskRunIdPlaceholder}
            value={taskRunId}
            onChange={(e) => {
              setTaskRunId(e.target.value);
              setPage(1);
            }}
          />
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                setEventType('');
                setOutcome('');
                setToolName('');
                setTaskRunId('');
                setPage(1);
              }}
            >
              {c.resetFilters}
            </Button>
            <Button size="sm" onClick={() => void fetchData()} disabled={loading}>
              {c.query}
            </Button>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-3 px-4 font-medium">{c.colTimeEpoch}</th>
                <th className="py-3 px-4 font-medium">{c.colEventType}</th>
                <th className="py-3 px-4 font-medium">{c.colToolMode}</th>
                <th className="py-3 px-4 font-medium">{c.colOutcome}</th>
                <th className="py-3 px-4 font-medium">{c.colTaskActor}</th>
                <th className="py-3 px-4 font-medium">{c.colHashDigest}</th>
                <th className="py-3 px-4 font-medium text-right">{c.colDetail}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-muted-foreground">
                    {loading ? c.loadingLogs : c.emptyLogs}
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4 align-top">
                      <div className="text-xs">{formatDateTime(item.createdAt, c.localeTag)}</div>
                      <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                        #{item.seqInEpoch} · {item.epochId?.slice(0, 14) || '-'}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="text-xs font-medium">
                        {c.eventTypes[item.eventType] || item.eventType}
                      </div>
                      {c.eventTypes[item.eventType] && (
                        <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                          {item.eventType}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="font-mono text-xs">{item.toolName || '-'}</div>
                      {item.executionMode && (
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {item.executionMode}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 align-top">
                      <Badge variant={OUTCOME_BADGE[item.outcome] || 'outline'}>
                        {item.outcome}
                      </Badge>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="font-mono text-[11px]">{item.taskRunId || item.traceId}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {c.memberPrefix}
                        {item.actorMemberName || item.actorAccountName || item.actorMemberId || '-'}
                        {item.actorMemberName && item.actorMemberId ? (
                          <span className="font-mono opacity-75 ml-1">({item.actorMemberId})</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top font-mono text-[11px] text-muted-foreground">
                      {item.entryHash ? `${item.entryHash.slice(0, 14)}...` : '-'}
                    </td>
                    <td className="py-3 px-4 align-top text-right">
                      <Button variant="ghost" size="sm" onClick={() => void openDetail(item)}>
                        <Eye className="w-3.5 h-3.5 mr-1" />
                        {c.detailBtn}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t text-xs text-muted-foreground">
          <span>{fmtCopy(c.paginationSummary, { total, page, totalPages })}</span>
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

      <Dialog open={Boolean(selectedLog)} onOpenChange={(open) => !open && setSelectedLog(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">
              {fmtCopy(c.detailTitle, { id: selectedLog?.id ?? '' })}
            </DialogTitle>
          </DialogHeader>
          {selectedLog && (
            <Tabs defaultValue="overview" className="text-xs">
              <TabsList>
                <TabsTrigger value="overview">{c.tabOverview}</TabsTrigger>
                <TabsTrigger value="snapshots">{c.tabSnapshots}</TabsTrigger>
                <TabsTrigger value="hash">{c.tabHash}</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="space-y-2 pt-3">
                <div className="grid grid-cols-2 gap-3 rounded-md border p-3">
                  <div>
                    <span className="text-muted-foreground">{c.labelEventType}</span>
                    <div className="font-mono font-medium mt-0.5">{selectedLog.eventType}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelOutcome}</span>
                    <div className="mt-0.5">{selectedLog.outcome}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelTraceId}</span>
                    <div className="font-mono mt-0.5">{selectedLog.traceId}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelDuration}</span>
                    <div className="mt-0.5">{selectedLog.durationMs ?? '-'}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelActor}</span>
                    <div className="mt-0.5">
                      {selectedLog.actorMemberName || selectedLog.actorAccountName ? (
                        <>
                          <span className="font-medium">
                            {selectedLog.actorMemberName || selectedLog.actorAccountName}
                          </span>
                          {selectedLog.actorMemberId && (
                            <span className="font-mono text-muted-foreground ml-1.5">
                              ({selectedLog.actorMemberId})
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="font-mono">{selectedLog.actorMemberId || '-'}</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelToolName}</span>
                    <div className="font-mono mt-0.5">{selectedLog.toolName || '-'}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelErrorMessage}</span>
                    <div className="text-destructive mt-0.5">{selectedLog.errorMessage || '-'}</div>
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="snapshots" className="space-y-3 pt-3">
                <div>
                  <div className="font-medium mb-1">{c.inputSnapshotTitle}</div>
                  <pre className="rounded-md border bg-muted p-3 max-h-48 overflow-auto font-mono text-[11px]">
                    {JSON.stringify(selectedLog.inputSnapshot ?? null, null, 2)}
                  </pre>
                </div>
                <div>
                  <div className="font-medium mb-1">{c.outputSnapshotTitle}</div>
                  <pre className="rounded-md border bg-muted p-3 max-h-48 overflow-auto font-mono text-[11px]">
                    {JSON.stringify(selectedLog.outputSnapshot ?? null, null, 2)}
                  </pre>
                </div>
              </TabsContent>
              <TabsContent value="hash" className="space-y-2 pt-3 font-mono text-[11px]">
                <div className="rounded-md border p-3 space-y-2">
                  <div>
                    <span className="text-muted-foreground">{c.labelEpochSeq}</span>
                    <div>
                      {selectedLog.epochId} / #{selectedLog.seqInEpoch}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelPrevHash}</span>
                    <div className="break-all">{selectedLog.prevHash}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{c.labelEntryHash}</span>
                    <div className="break-all text-primary">{selectedLog.entryHash}</div>
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={retentionOpen}
        onOpenChange={(open) => {
          setRetentionOpen(open);
          if (!open) setRetentionError(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{c.retentionDialogTitle}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveRetention} className="space-y-4">
            {retentionError && (
              <Alert variant="destructive" data-testid="retention-dialog-error">
                <OctagonAlert className="w-4 h-4 shrink-0" />
                <AlertDescription>{retentionError}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="ai-audit-retention-days">{c.retentionDaysLabel}</Label>
              <Input
                id="ai-audit-retention-days"
                type="number"
                value={retentionDaysInput}
                onChange={(e) => setRetentionDaysInput(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={archiveBeforeDropInput}
                onChange={(e) => setArchiveBeforeDropInput(e.target.checked)}
              />
              <span>{c.archiveBeforeDropLabel}</span>
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRetentionOpen(false)}>
                {c.cancel}
              </Button>
              <Button type="submit" disabled={retentionSaving}>
                {retentionSaving ? c.saving : c.savePolicy}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiAuditLogViewer() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.AUDIT_VIEW, AI_PERMISSIONS.AUDIT_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[AI_PERMISSIONS.AUDIT_VIEW, AI_PERMISSIONS.AUDIT_MANAGE]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiAuditLogViewerInner />
    </AiPermissionGate>
  );
}
