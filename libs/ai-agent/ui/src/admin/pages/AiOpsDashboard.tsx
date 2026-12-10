import React, { useCallback, useEffect, useState } from 'react';
import {
  AI_PERMISSIONS,
  type AiFeedbackRating,
  type AiMessageFeedbackRecord,
  type AiOpsDashboardSummary,
  type AiTraceRecord,
} from '@supertoolmarket/ai-agent-core';
import {
  Activity,
  Clock,
  DollarSign,
  OctagonAlert,
  RefreshCw,
  Settings,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
} from '../context/AiAdminContext';
import { useAiAdminApi } from '../api';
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
  useAdminToast,
} from '../primitives/AdminPrimitives';

const COPY = {
  zh: {
    errLoadFailed: '加载 AiOps 运维大盘数据失败',
    errBudgetAmount: '月度预算金额必须为大于 0 的数字（留空表示不限制）',
    errWarnRatio: '软告警阈值比例必须介于 0 和 1 之间（如 0.8）',
    toastBudgetUpdated: '月度预算与熔断策略已更新',
    errBudgetSave: '保存预算配置失败',
    pageTitle: 'AiOps 运维监控、链路追踪与预算熔断大盘',
    pageDesc: '实时观测首字延迟 (TTFT P50/P95)、W3C Span 瀑布流、月度费用预算硬熔断及用户点赞/点踩反馈闭环。',
    configBudgetBtn: '配置预算熔断',
    refresh: '刷新',
    cardBudgetTitle: '月度费用预算水位',
    unlimited: '不限',
    cardTtftTitle: '首字延迟 (TTFT P50 / P95)',
    avgTotalDuration: '平均端到端耗时：{ms}ms',
    cardSampleTitle: '近 30 天采样请求 & 错误率',
    errorRate: '异常/熔断率：{pct}%',
    cardFeedbackTitle: '用户正负反馈好评率',
    feedbackCounts: '赞 {up} / 踩 {down}（共 {total} 条）',
    sectionModelBreakdown: '按模型维度消耗与 TTFT 延迟明细',
    thModelId: '模型 ID',
    thRequests: '采样请求数',
    thTotalTokens: '总 Token',
    thAvgTtft: '平均 TTFT',
    thEstimatedCost: '预估费用 (CNY)',
    emptyModels: '暂无模型采样数据',
    sectionTraces: '分布式链路追踪 (Traces · 点击查看 Span 瀑布流)',
    thTraceId: 'Trace ID',
    thModel: '模型',
    thStatus: '状态',
    thTtft: 'TTFT',
    thTotalDuration: '总耗时',
    thSampleReason: '采样原因',
    thAction: '操作',
    emptyTraces: '暂无链路采样记录',
    waterfallBtn: '瀑布流 ({count})',
    sectionFeedback: '用户反馈语料明细',
    filterAll: '全部',
    filterUp: '点赞',
    filterDown: '点踩',
    emptyFeedbacks: '暂无反馈记录',
    formatComment: '「{comment}」',
    budgetModalTitle: '配置租户月度 AI 预算与硬熔断',
    budgetValidationTitle: '配置校验失败',
    labelBudgetCny: '月度费用上限（人民币元，留空不限制）',
    placeholderBudgetCny: '例如：500',
    labelWarnRatio: '软告警阈值比例（0 ~ 1）',
    labelHardCap: '达到 100% 预算时物理硬熔断（阻断新对话请求）',
    cancel: '取消',
    savingBudget: '保存中...',
    savePolicy: '保存策略',
    traceModalTitle: 'Span 瀑布流：{traceId}（总耗时 {totalMs}ms）',
    forbiddenTitle: '无权访问 AiOps 运维监控大盘',
  },
  en: {
    errLoadFailed: 'Failed to load AiOps dashboard data',
    errBudgetAmount: 'Monthly budget must be a number greater than 0 (leave blank for unlimited)',
    errWarnRatio: 'Soft warning threshold ratio must be between 0 and 1 (e.g. 0.8)',
    toastBudgetUpdated: 'Monthly budget and circuit-breaker policy updated',
    errBudgetSave: 'Failed to save budget configuration',
    pageTitle: 'AiOps Monitoring, Tracing & Budget Circuit-Breaker Dashboard',
    pageDesc: 'Real-time observability for TTFT (P50/P95), W3C Span waterfalls, monthly budget hard caps, and user feedback loops.',
    configBudgetBtn: 'Configure Budget',
    refresh: 'Refresh',
    cardBudgetTitle: 'Monthly Budget Usage',
    unlimited: 'Unlimited',
    cardTtftTitle: 'Time to First Token (TTFT P50 / P95)',
    avgTotalDuration: 'Avg end-to-end latency: {ms}ms',
    cardSampleTitle: '30-Day Sampled Requests & Error Rate',
    errorRate: 'Error / Breaker rate: {pct}%',
    cardFeedbackTitle: 'User Positive Feedback Rate',
    feedbackCounts: 'Up {up} / Down {down} ({total} total)',
    sectionModelBreakdown: 'Usage & TTFT Latency Breakdown by Model',
    thModelId: 'Model ID',
    thRequests: 'Sampled Requests',
    thTotalTokens: 'Total Tokens',
    thAvgTtft: 'Avg TTFT',
    thEstimatedCost: 'Est. Cost (CNY)',
    emptyModels: 'No model sampling data available',
    sectionTraces: 'Distributed Tracing (Traces · Click to view Span waterfall)',
    thTraceId: 'Trace ID',
    thModel: 'Model',
    thStatus: 'Status',
    thTtft: 'TTFT',
    thTotalDuration: 'Total Duration',
    thSampleReason: 'Sample Reason',
    thAction: 'Action',
    emptyTraces: 'No trace records available',
    waterfallBtn: 'Waterfall ({count})',
    sectionFeedback: 'User Feedback Details',
    filterAll: 'All',
    filterUp: 'Thumbs Up',
    filterDown: 'Thumbs Down',
    emptyFeedbacks: 'No feedback records',
    formatComment: '"{comment}"',
    budgetModalTitle: 'Configure Tenant Monthly AI Budget & Hard Cap',
    budgetValidationTitle: 'Validation Failed',
    labelBudgetCny: 'Monthly Spend Cap (CNY, leave blank for unlimited)',
    placeholderBudgetCny: 'e.g. 500',
    labelWarnRatio: 'Soft Warning Threshold Ratio (0 ~ 1)',
    labelHardCap: 'Enforce physical hard cap at 100% budget (blocks new chat requests)',
    cancel: 'Cancel',
    savingBudget: 'Saving...',
    savePolicy: 'Save Policy',
    traceModalTitle: 'Span Waterfall: {traceId} (Total {totalMs}ms)',
    forbiddenTitle: 'No permission to access the AiOps dashboard',
  },
  ja: {
    errLoadFailed: 'AiOps 運用ダッシュボードデータの読み込みに失敗しました',
    errBudgetAmount: '月間予算額は 0 より大きい数値で指定してください（空欄で無制限）',
    errWarnRatio: 'ソフト警告しきい値比率は 0 から 1 の間で指定してください（例: 0.8）',
    toastBudgetUpdated: '月間予算とサーキットブレーカーポリシーを更新しました',
    errBudgetSave: '予算設定の保存に失敗しました',
    pageTitle: 'AiOps 運用監視・分散トレース・予算遮断ダッシュボード',
    pageDesc: 'TTFT (P50/P95)、W3C Span ウォーターフォール、月間予算ハードキャップ、ユーザーフィードバックループをリアルタイムに観測します。',
    configBudgetBtn: '予算遮断を設定',
    refresh: '更新',
    cardBudgetTitle: '月間コスト予算消化状況',
    unlimited: '無制限',
    cardTtftTitle: '初回トークン遅延 (TTFT P50 / P95)',
    avgTotalDuration: '平均エンドツーエンド時間：{ms}ms',
    cardSampleTitle: '直近 30 日間のサンプリング数 & エラー率',
    errorRate: 'エラー / 遮断率：{pct}%',
    cardFeedbackTitle: 'ユーザー高評価率',
    feedbackCounts: '高評価 {up} / 低評価 {down}（計 {total} 件）',
    sectionModelBreakdown: 'モデル別消費量と TTFT 遅延内訳',
    thModelId: 'モデル ID',
    thRequests: 'サンプリング数',
    thTotalTokens: '合計トークン',
    thAvgTtft: '平均 TTFT',
    thEstimatedCost: '推定コスト (CNY)',
    emptyModels: 'モデルサンプリングデータがありません',
    sectionTraces: '分散トレーシング (Traces · クリックして Span ウォーターフォールを表示)',
    thTraceId: 'Trace ID',
    thModel: 'モデル',
    thStatus: 'ステータス',
    thTtft: 'TTFT',
    thTotalDuration: '総所要時間',
    thSampleReason: 'サンプリング理由',
    thAction: '操作',
    emptyTraces: 'トレース記録がありません',
    waterfallBtn: 'ウォーターフォール ({count})',
    sectionFeedback: 'ユーザーフィードバック詳細',
    filterAll: 'すべて',
    filterUp: '高評価',
    filterDown: '低評価',
    emptyFeedbacks: 'フィードバック記録がありません',
    formatComment: '「{comment}」',
    budgetModalTitle: 'テナント月間 AI 予算とハードキャップ設定',
    budgetValidationTitle: '設定の検証に失敗しました',
    labelBudgetCny: '月間費用上限（人民元、空欄で無制限）',
    placeholderBudgetCny: '例：500',
    labelWarnRatio: 'ソフト警告しきい値比率（0 ~ 1）',
    labelHardCap: '予算 100% 到達時に物理ハード遮断を実施（新規チャットをブロック）',
    cancel: 'キャンセル',
    savingBudget: '保存中...',
    savePolicy: 'ポリシーを保存',
    traceModalTitle: 'Span ウォーターフォール：{traceId}（合計 {totalMs}ms）',
    forbiddenTitle: 'AiOps 運用監視ダッシュボードへのアクセス権限がありません',
  },
} as const;

function AiOpsDashboardInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canManageQuota = hasPermission(AI_PERMISSIONS.QUOTA_MANAGE);

  const [summary, setSummary] = useState<AiOpsDashboardSummary | null>(null);
  const [traces, setTraces] = useState<AiTraceRecord[]>([]);
  const [feedbacks, setFeedbacks] = useState<AiMessageFeedbackRecord[]>([]);
  const [feedbackFilter, setFeedbackFilter] = useState<'all' | AiFeedbackRating>('all');
  const [loading, setLoading] = useState(false);

  const [budgetOpen, setBudgetOpen] = useState(false);
  const [budgetCnyInput, setBudgetCnyInput] = useState('');
  const [warnRatioInput, setWarnRatioInput] = useState('0.8');
  const [hardCapEnabled, setHardCapEnabled] = useState(true);
  const [savingBudget, setSavingBudget] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);

  const [selectedTrace, setSelectedTrace] = useState<AiTraceRecord | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, traceRes, fbRes] = await Promise.all([
        api.getAiOpsSummary(30),
        api.listAiOpsTraces({ limit: 30 }),
        api.listAiOpsFeedback({
          rating: feedbackFilter === 'all' ? undefined : feedbackFilter,
          limit: 50,
        }),
      ]);
      setSummary(sumRes);
      setTraces(traceRes.items);
      setFeedbacks(fbRes.items);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errLoadFailed));
    } finally {
      setLoading(false);
    }
  }, [api, feedbackFilter, c.errLoadFailed]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openBudgetModal = () => {
    setBudgetError(null);
    setBudgetCnyInput(
      summary?.budget?.monthlyBudgetCny !== null && summary?.budget?.monthlyBudgetCny !== undefined
        ? String(summary.budget.monthlyBudgetCny)
        : '',
    );
    setWarnRatioInput(String(summary?.budget?.warnRatio ?? 0.8));
    setHardCapEnabled(summary?.budget?.hardCapEnabled ?? true);
    setBudgetOpen(true);
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    setBudgetError(null);

    const parsedBudget = budgetCnyInput.trim() ? Number(budgetCnyInput.trim()) : null;
    if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget <= 0)) {
      setBudgetError(c.errBudgetAmount);
      return;
    }
    const parsedRatio = Number(warnRatioInput);
    if (!Number.isFinite(parsedRatio) || parsedRatio <= 0 || parsedRatio >= 1) {
      setBudgetError(c.errWarnRatio);
      return;
    }

    setSavingBudget(true);
    try {
      await api.updateAiOpsBudget({
        monthlyBudgetCny: parsedBudget,
        budgetWarnRatio: parsedRatio,
        budgetHardCapEnabled: hardCapEnabled,
      });
      toast.success(c.toastBudgetUpdated);
      setBudgetOpen(false);
      await loadAll();
    } catch (err: any) {
      setBudgetError(err?.message || c.errBudgetSave);
    } finally {
      setSavingBudget(false);
    }
  };

  const budget = summary?.budget;
  const latency = summary?.latency;
  const fb = summary?.feedback;
  const budgetPct = Math.min(100, Math.round((budget?.usageRatio || 0) * 100));

  return (
    <div className="stm-agent-root space-y-6 p-6" data-testid="ai-ops-dashboard">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Activity className="h-5 w-5 text-primary" />
            {c.pageTitle}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {c.pageDesc}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canManageQuota && (
            <Button
              variant="outline"
              size="sm"
              data-testid="ops-config-budget-btn"
              onClick={openBudgetModal}
            >
              <Settings className="mr-1.5 h-4 w-4" />
              {c.configBudgetBtn}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {c.refresh}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{c.cardBudgetTitle}</span>
            <DollarSign className="h-4 w-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold">
            ¥{(budget?.monthlySpentCny ?? 0).toFixed(2)}
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              / {budget?.monthlyBudgetCny ? `¥${budget.monthlyBudgetCny.toFixed(2)}` : c.unlimited}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full transition-all ${
                budget?.status === 'exceeded'
                  ? 'bg-destructive'
                  : budget?.status === 'warning'
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${budget?.monthlyBudgetCny ? budgetPct : 0}%` }}
            />
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{c.cardTtftTitle}</span>
            <Clock className="h-4 w-4 text-blue-500" />
          </div>
          <div className="text-2xl font-bold">
            {latency?.p50TtftMs ?? 0}ms
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              P95: {latency?.p95TtftMs ?? 0}ms
            </span>
          </div>
          <div className="text-xs text-muted-foreground">
            {fmtCopy(c.avgTotalDuration, { ms: latency?.avgTotalDurationMs ?? 0 })}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{c.cardSampleTitle}</span>
            <Activity className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="text-2xl font-bold">{latency?.sampleCount ?? 0}</div>
          <div className="text-xs text-muted-foreground">
            {fmtCopy(c.errorRate, { pct: ((latency?.errorRate ?? 0) * 100).toFixed(1) })}
          </div>
        </Card>

        <Card className="p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{c.cardFeedbackTitle}</span>
            <ThumbsUp className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold">
            {((fb?.positiveRate ?? 0) * 100).toFixed(1)}%
          </div>
          <div className="text-xs text-muted-foreground">
            {fmtCopy(c.feedbackCounts, {
              up: fb?.upCount ?? 0,
              down: fb?.downCount ?? 0,
              total: fb?.totalCount ?? 0,
            })}
          </div>
        </Card>
      </div>

      <Card className="p-4 space-y-3">
        <h2 className="text-sm font-medium">{c.sectionModelBreakdown}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-2 pr-4">{c.thModelId}</th>
                <th className="py-2 pr-4">{c.thRequests}</th>
                <th className="py-2 pr-4">{c.thTotalTokens}</th>
                <th className="py-2 pr-4">{c.thAvgTtft}</th>
                <th className="py-2">{c.thEstimatedCost}</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.modelBreakdown || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-muted-foreground">
                    {c.emptyModels}
                  </td>
                </tr>
              ) : (
                summary?.modelBreakdown.map((m) => (
                  <tr key={m.modelId} className="border-b last:border-0">
                    <td className="py-2 pr-4 font-mono">{m.modelId}</td>
                    <td className="py-2 pr-4">{m.requests}</td>
                    <td className="py-2 pr-4">{m.totalTokens.toLocaleString()}</td>
                    <td className="py-2 pr-4">{m.avgTtftMs}ms</td>
                    <td className="py-2">¥{m.estimatedCostCny.toFixed(4)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-4 space-y-3">
        <h2 className="text-sm font-medium">{c.sectionTraces}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">{c.thTraceId}</th>
                <th className="py-2 pr-3">{c.thModel}</th>
                <th className="py-2 pr-3">{c.thStatus}</th>
                <th className="py-2 pr-3">{c.thTtft}</th>
                <th className="py-2 pr-3">{c.thTotalDuration}</th>
                <th className="py-2 pr-3">{c.thSampleReason}</th>
                <th className="py-2">{c.thAction}</th>
              </tr>
            </thead>
            <tbody>
              {traces.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-muted-foreground">
                    {c.emptyTraces}
                  </td>
                </tr>
              ) : (
                traces.map((tr) => (
                  <tr key={tr.id} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-mono">{tr.traceId.slice(0, 14)}...</td>
                    <td className="py-2 pr-3 font-mono">{tr.modelId || '-'}</td>
                    <td className="py-2 pr-3">
                      <Badge variant={tr.status === 'ok' ? 'secondary' : 'destructive'}>
                        {tr.status}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3">{tr.ttftMs ?? '-'}ms</td>
                    <td className="py-2 pr-3">{tr.totalDurationMs}ms</td>
                    <td className="py-2 pr-3">{tr.sampledReason}</td>
                    <td className="py-2">
                      <Button size="sm" variant="outline" onClick={() => setSelectedTrace(tr)}>
                        {fmtCopy(c.waterfallBtn, { count: tr.spans?.length || 0 })}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">{c.sectionFeedback}</h2>
          <div className="flex gap-1.5">
            {(['all', 'up', 'down'] as const).map((tab) => (
              <Button
                key={tab}
                size="sm"
                variant={feedbackFilter === tab ? 'default' : 'outline'}
                onClick={() => setFeedbackFilter(tab)}
              >
                {tab === 'all' ? c.filterAll : tab === 'up' ? c.filterUp : c.filterDown}
              </Button>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          {feedbacks.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">{c.emptyFeedbacks}</div>
          ) : (
            feedbacks.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5 text-xs"
              >
                <div className="flex items-center gap-2">
                  {item.rating === 'up' ? (
                    <ThumbsUp className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <ThumbsDown className="h-4 w-4 text-rose-600" />
                  )}
                  <span className="font-mono text-muted-foreground">{item.messageId}</span>
                  {(item.reasonTags || []).map((tag) => (
                    <Badge key={tag} variant="outline">
                      {tag}
                    </Badge>
                  ))}
                  {item.comment && (
                    <span className="text-foreground">
                      {fmtCopy(c.formatComment, { comment: item.comment })}
                    </span>
                  )}
                </div>
                <span className="text-muted-foreground">
                  {new Date(item.updatedAt).toLocaleString()}
                </span>
              </div>
            ))
          )}
        </div>
      </Card>

      <Dialog open={budgetOpen} onOpenChange={setBudgetOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{c.budgetModalTitle}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveBudget} className="space-y-4">
            {budgetError && (
              <Alert variant="destructive">
                <OctagonAlert className="h-4 w-4 shrink-0" />
                <div>
                  <AlertTitle>{c.budgetValidationTitle}</AlertTitle>
                  <AlertDescription>{budgetError}</AlertDescription>
                </div>
              </Alert>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="ops-budget-cny">{c.labelBudgetCny}</Label>
              <Input
                id="ops-budget-cny"
                value={budgetCnyInput}
                onChange={(e) => setBudgetCnyInput(e.target.value)}
                placeholder={c.placeholderBudgetCny}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ops-warn-ratio">{c.labelWarnRatio}</Label>
              <Input
                id="ops-warn-ratio"
                value={warnRatioInput}
                onChange={(e) => setWarnRatioInput(e.target.value)}
                placeholder="0.8"
              />
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={hardCapEnabled}
                onChange={(e) => setHardCapEnabled(e.target.checked)}
              />
              <span>{c.labelHardCap}</span>
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBudgetOpen(false)}>
                {c.cancel}
              </Button>
              <Button type="submit" disabled={savingBudget}>
                {savingBudget ? c.savingBudget : c.savePolicy}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(selectedTrace)}
        onOpenChange={(open) => !open && setSelectedTrace(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {fmtCopy(c.traceModalTitle, {
                traceId: selectedTrace?.traceId ?? '',
                totalMs: selectedTrace?.totalDurationMs ?? 0,
              })}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2.5">
            {(selectedTrace?.spans || []).map((sp) => {
              const total = Math.max(1, selectedTrace?.totalDurationMs || 1);
              const leftPct = Math.min(95, Math.round((sp.startOffsetMs / total) * 100));
              const widthPct = Math.max(
                4,
                Math.min(100 - leftPct, Math.round((sp.durationMs / total) * 100)),
              );
              return (
                <div key={sp.spanId} className="space-y-1 rounded border p-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-medium">{sp.name}</span>
                    <span className="text-muted-foreground">
                      +{sp.startOffsetMs}ms · {sp.durationMs}ms · {sp.status}
                    </span>
                  </div>
                  <div className="relative h-2.5 w-full rounded bg-muted">
                    <div
                      className={`absolute top-0 h-full rounded ${
                        sp.status === 'ok' ? 'bg-primary' : 'bg-destructive'
                      }`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiOpsDashboard() {
  const lang = useAdminLocale();
  const c = COPY[lang];

  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.QUOTA_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.QUOTA_MANAGE]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiOpsDashboardInner />
    </AiPermissionGate>
  );
}
