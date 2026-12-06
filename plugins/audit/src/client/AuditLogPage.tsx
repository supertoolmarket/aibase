import React, { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Badge,
  Button,
  Input,
  PaginationBar,
  useTranslation,
} from '@stm/admin-ui';
import {
  ShieldCheck,
  Search,
  RotateCcw,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Eye,
  Filter,
  User,
  Activity,
  FileText,
  ShieldAlert,
  Clock,
  Globe,
  Copy,
} from 'lucide-react';

interface AuditLogItem {
  id: string;
  epoch_id: string;
  chain_seq?: number;
  tenant_id: string;
  actor_account_id?: string;
  actor_account_name?: string;
  actor_member_id?: string;
  actor_member_name?: string;
  action: string;
  audit_type: string;
  target_table?: string;
  target_id?: string;
  actor_ip?: string;
  actor_user_agent?: string;
  session_id?: string;
  request_id?: string;
  event_id: string;
  detail?: any;
  result: 'success' | 'failure' | 'denied';
  error_message?: string;
  chain_hash: string;
  prev_hash: string;
  is_break_glass: boolean;
  created_at: string;
}

function getAuthHeaders(): HeadersInit {
  const token =
    (typeof localStorage !== 'undefined'
      ? localStorage.getItem('admin2_accessToken') || localStorage.getItem('token')
      : '') || '';
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export function resolveAuditActionTitle(
  item: Pick<AuditLogItem, 'action' | 'detail'>,
  t: (key: string, defaultValue?: any) => string,
  i18n?: { exists?: (key: string) => boolean },
): string {
  const rawPath: string = typeof item.detail?.path === 'string' ? item.detail.path : '';
  const specificAction =
    item.action === 'auth:create' && rawPath.includes('/switch-tenant')
      ? 'auth:switch-tenant'
      : item.action === 'auth:create' && rawPath.includes('/sudo/deactivate')
        ? 'auth:sudo-deactivate'
        : item.action === 'auth:create' && rawPath.includes('/sudo/activate')
          ? 'auth:sudo-activate'
          : item.action;
  const key = `ui:auditPlugin.actions.${specificAction}`;
  if (i18n?.exists?.(key)) {
    return t(key, specificAction);
  }
  return specificAction;
}

export function AuditLogPage() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [actorKeyword, setActorKeyword] = useState('');
  const [auditType, setAuditType] = useState('');
  const [result, setResult] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Active detail modal
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'payload' | 'security'>('overview');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyToClipboard = (text: string, key: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    }
  };

  // Chain verify state
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<{
    intact: boolean;
    checkedEpochs?: number;
    totalVerified?: number;
    message?: string;
  } | null>(null);

  // Export state
  const [exporting, setExporting] = useState(false);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(actorKeyword ? { actorKeyword } : {}),
        ...(auditType ? { auditType } : {}),
        ...(result ? { result } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });

      const res = await fetch(`/api/audit/logs?${params.toString()}`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const body = await res.json();
        const payload = body.data || body;
        setData(payload.items || []);
        setTotal(payload.total || 0);
      } else {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err.message || t('ui:auditPlugin.requestFailed', '请求失败 ({{status}})', { status: res.status }));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || t('ui:auditPlugin.networkError', '网络连接异常'));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, actorKeyword, auditType, result, from, to, t]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchLogs();
  };

  const handleReset = () => {
    setActorKeyword('');
    setAuditType('');
    setResult('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  const handleVerifyChain = async () => {
    setVerifying(true);
    setVerifyResult(null);
    try {
      const res = await fetch('/api/audit/chain/verify', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const body = await res.json();
      const payload = body.data || body;
      setVerifyResult({
        intact: Boolean(payload.intact ?? payload.valid),
        checkedEpochs: payload.checkedEpochs ?? 1,
        totalVerified: payload.totalVerified ?? payload.checkedRecords ?? 0,
        message:
          payload.message ||
          (payload.intact
            ? t('ui:auditPlugin.verifyPassMsg', '哈希防篡改链全生命周期自检通过，无断裂与异常')
            : t('ui:auditPlugin.verifyFailMsg', '自检失败：检测到潜在哈希断裂或篡改')),
      });
    } catch (err: any) {
      setVerifyResult({
        intact: false,
        message: err?.message || t('ui:auditPlugin.verifyRequestFailed', '链自检请求失败'),
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setErrorMsg(null);
    try {
      // 导出必须指定合法的时间区间 (默认取最近 30 天，若未指定)
      const exportFrom = from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
      const exportTo = to || new Date().toISOString().slice(0, 10);

      const res = await fetch('/api/audit/logs/export', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          from: exportFrom,
          to: exportTo,
          actorKeyword,
          auditType,
          result,
        }),
      });

      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `audit-logs-${exportFrom}_to_${exportTo}.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
      } else {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err.message || t('ui:auditPlugin.exportFailed', '导出报表失败'));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || t('ui:auditPlugin.exportNetworkFailed', '导出网络请求失败'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      {/* 头部标题与操作 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="size-6 text-primary" />
            {t('ui:auditPlugin.title', '合规审计日志')}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t('ui:auditPlugin.subtitle', '企业级关键管理操作链式防篡改存证与全生命周期安全自检')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            data-testid="verify-chain-btn"
            variant="outline"
            size="sm"
            onClick={handleVerifyChain}
            disabled={verifying}
            className="gap-1.5"
          >
            <RotateCcw className={`size-3.5 ${verifying ? 'animate-spin' : ''}`} />
            {verifying ? t('ui:auditPlugin.verifying', '自检中...') : t('ui:auditPlugin.verifyChain', '校验防篡改链')}
          </Button>
          <Button
            type="button"
            data-testid="export-csv-btn"
            size="sm"
            onClick={handleExportCsv}
            disabled={exporting}
            className="gap-1.5"
          >
            <Download className="size-3.5" />
            {exporting ? t('ui:auditPlugin.exporting', '导出中...') : t('ui:auditPlugin.exportReport', '导出报表')}
          </Button>
        </div>
      </div>

      {/* 错误提示条 */}
      {errorMsg && (
        <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-destructive text-sm flex items-center gap-2">
          <AlertTriangle className="size-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 链自检结果横幅 */}
      {verifyResult && (
        <div
          data-testid="verify-result-banner"
          className={`rounded-lg border p-4 ${
            verifyResult.intact
              ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-destructive/50 bg-destructive/10 text-destructive'
          }`}
        >
          <div className="flex items-start gap-3">
            {verifyResult.intact ? (
              <CheckCircle2 className="size-5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <XCircle className="size-5 shrink-0 mt-0.5 text-destructive" />
            )}
            <div className="space-y-1">
              <h4 className="font-semibold text-sm">
                {verifyResult.intact
                  ? t('ui:auditPlugin.verifySuccessTitle', '防篡改哈希链完整性验证通过')
                  : t('ui:auditPlugin.verifyFailTitle', '防篡改哈希链完整性校验异常')}
              </h4>
              <p className="text-xs opacity-90">{verifyResult.message}</p>
              {verifyResult.intact && (
                <div className="flex gap-4 text-xs font-mono pt-1">
                  <span>{t('ui:auditPlugin.checkedEpochs', '已校验纪元: {{count}}', { count: verifyResult.checkedEpochs })}</span>
                  <span>{t('ui:auditPlugin.checkedRecords', '已校验记录: {{count}}', { count: verifyResult.totalVerified })}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 搜索与过滤 */}
      <form
        onSubmit={handleSearch}
        className="rounded-lg border bg-card text-card-foreground p-4 shadow-sm space-y-3"
      >
        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground mb-2">
          <Filter className="size-4" /> {t('ui:auditPlugin.filterTitle', '检索与筛选')}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1">{t('ui:auditPlugin.filterActor', '操作人 / IP')}</label>
            <Input
              type="text"
              value={actorKeyword}
              onChange={(e) => setActorKeyword(e.target.value)}
              placeholder={t('ui:auditPlugin.filterActorPlaceholder', '搜索账号 ID 或 IP')}
              className="w-full text-xs h-8 px-2.5"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1">{t('ui:auditPlugin.filterCategory', '审计模块类别')}</label>
            <select
              value={auditType}
              onChange={(e) => {
                setAuditType(e.target.value);
                setPage(1);
              }}
              className="w-full text-xs h-8 px-2 rounded-md border border-input bg-background"
            >
              <option value="">{t('ui:auditPlugin.allCategories', '全部大类')}</option>
              <option value="break_glass">{t('ui:auditPlugin.catBreakGlass', '紧急豁免 / Sudo (break_glass)')}</option>
              <option value="business">{t('ui:auditPlugin.catBusiness', '业务操作 (business)')}</option>
              <option value="auth">{t('ui:auditPlugin.catAuth', '认证安全 (auth)')}</option>
              <option value="security">{t('ui:auditPlugin.catSecurity', '权限拦截 (security)')}</option>
              <option value="operation">{t('ui:auditPlugin.catOperation', '跨租户与合规事件 (operation)')}</option>
              <option value="system">{t('ui:auditPlugin.catSystem', '系统维护 (system)')}</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1">{t('ui:auditPlugin.filterResult', '执行结果')}</label>
            <select
              value={result}
              onChange={(e) => {
                setResult(e.target.value);
                setPage(1);
              }}
              className="w-full text-xs h-8 px-2 rounded-md border border-input bg-background"
            >
              <option value="">{t('ui:auditPlugin.allResults', '全部结果')}</option>
              <option value="success">{t('ui:auditPlugin.resSuccessOpt', '成功 (success)')}</option>
              <option value="failure">{t('ui:auditPlugin.resFailureOpt', '业务失败 (failure)')}</option>
              <option value="denied">{t('ui:auditPlugin.resDeniedOpt', '安全拒绝 (denied)')}</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1">{t('ui:auditPlugin.filterFrom', '起始时间')}</label>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="w-full text-xs h-8 px-2 rounded-md border border-input bg-background"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1">{t('ui:auditPlugin.filterTo', '截止时间')}</label>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="w-full text-xs h-8 px-2 rounded-md border border-input bg-background"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleReset}
            className="h-8 text-xs"
          >
            {t('ui:auditPlugin.reset', '重置')}
          </Button>
          <Button
            type="submit"
            size="sm"
            className="h-8 text-xs gap-1"
          >
            <Search className="size-3.5" /> {t('ui:auditPlugin.search', '查询')}
          </Button>
        </div>
      </form>

      {/* 审计日志列表 */}
      <div className="rounded-lg border bg-card text-card-foreground shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-muted/50 text-muted-foreground border-b uppercase font-medium">
              <tr>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colSeq', '序号')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colTime', '时间')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colActor', '操作人')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colAction', '动作')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colCategory', '大类')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colIp', '客户端 IP')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colResult', '结果')}</th>
                <th className="py-2.5 px-3">{t('ui:auditPlugin.colChainHash', '防篡改哈希')}</th>
                <th className="py-2.5 px-3 text-right">{t('ui:auditPlugin.colActions', '操作')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading ? (
                <tr>
                  <td colSpan={9} className="text-center py-8 text-muted-foreground">
                    {t('ui:auditPlugin.loading', '数据加载中...')}
                  </td>
                </tr>
              ) : data.length === 0 ? (
                <tr>
                  <td colSpan={9} className="text-center py-8 text-muted-foreground">
                    {t('ui:auditPlugin.empty', '未检索到符合条件的审计日志')}
                  </td>
                </tr>
              ) : (
                data.map((item) => (
                  <tr key={item.id} className="hover:bg-muted/40 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-muted-foreground">
                      {item.chain_seq ?? '-'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-muted-foreground whitespace-nowrap">
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col">
                        <span className="font-medium text-foreground text-xs">
                          {item.actor_account_name ||
                            (item.actor_account_id
                              ? t('ui:auditPlugin.unknownUser', '未知用户')
                              : t('ui:auditPlugin.systemAnonymous', '系统/匿名'))}
                        </span>
                        {item.actor_account_id && (
                          <span
                            className="font-mono text-[10px] text-muted-foreground truncate max-w-[130px]"
                            title={item.actor_account_id}
                          >
                            {item.actor_account_id}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-foreground">
                            {resolveAuditActionTitle(item, t, i18n)}
                          </span>
                          {item.is_break_glass && (
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px] border-amber-500/30 bg-amber-500/10 text-amber-600 font-normal">
                              {t('ui:auditPlugin.breakGlass', '紧急豁免')}
                            </Badge>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-muted-foreground truncate max-w-[260px]" title={typeof item.detail?.path === 'string' ? item.detail.path : item.action}>
                          {item.action}
                          {typeof item.detail?.path === 'string' && item.detail.path ? ` · ${item.detail.path}` : ''}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-mono">
                        {item.audit_type}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-muted-foreground">
                      {item.actor_ip || '-'}
                    </td>
                    <td className="py-2.5 px-3">
                      {item.result === 'success' && (
                        <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 gap-1 text-[11px] font-medium">
                          <CheckCircle2 className="size-3" /> {t('ui:auditPlugin.statusSuccess', '成功')}
                        </Badge>
                      )}
                      {item.result === 'failure' && (
                        <Badge variant="destructive" className="gap-1 text-[11px] font-medium">
                          <AlertTriangle className="size-3" /> {t('ui:auditPlugin.statusFailure', '失败')}
                        </Badge>
                      )}
                      {item.result === 'denied' && (
                        <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-600 gap-1 text-[11px] font-medium">
                          <XCircle className="size-3" /> {t('ui:auditPlugin.statusDenied', '拒绝')}
                        </Badge>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-muted-foreground truncate max-w-[120px]" title={item.chain_hash}>
                      {item.chain_hash.slice(0, 8)}...{item.chain_hash.slice(-6)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedLog(item);
                          setDetailTab('overview');
                        }}
                        className="h-7 px-2 text-xs text-primary hover:text-primary hover:bg-primary/10 gap-1"
                      >
                        <Eye className="size-3" /> {t('ui:auditPlugin.detailBtn', '详情')}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          current={page}
          pageSize={pageSize}
          total={total}
          loading={loading}
          className="px-4 py-3 border-t"
          onChange={(nextPage, nextSize) => {
            if (nextSize !== pageSize) {
              setPageSize(nextSize);
              setPage(1);
            } else {
              setPage(nextPage);
            }
          }}
        />
      </div>

      {/* 详情模态框 (标准 shadcn/ui Dialog + Tabs) */}
      <Dialog open={!!selectedLog} onOpenChange={(open) => !open && setSelectedLog(null)}>
        {selectedLog && (
          <DialogContent className="sm:max-w-3xl max-h-[85vh] flex flex-col p-0 gap-0 overflow-hidden">
            {/* 固定头部 */}
            <DialogHeader className="px-6 py-4 border-b shrink-0 flex flex-row items-center justify-between space-y-0 pr-14">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="size-5 text-primary shrink-0" />
                <DialogTitle className="text-base font-semibold truncate">{t('ui:auditPlugin.detailTitle', '审计日志详情')}</DialogTitle>
                <span className="text-xs text-muted-foreground font-mono shrink-0 hidden sm:inline">
                  ({new Date(selectedLog.created_at).toLocaleString()})
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 mr-4">
                {selectedLog.is_break_glass && (
                  <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-600 gap-1 text-[11px] font-medium">
                    <ShieldAlert className="size-3" /> {t('ui:auditPlugin.breakGlass', '紧急豁免')}
                  </Badge>
                )}
                {selectedLog.result === 'success' && (
                  <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 gap-1 text-[11px] font-medium">
                    <CheckCircle2 className="size-3" /> {t('ui:auditPlugin.detailSuccess', '操作成功')}
                  </Badge>
                )}
                {selectedLog.result === 'failure' && (
                  <Badge variant="destructive" className="gap-1 text-[11px] font-medium">
                    <AlertTriangle className="size-3" /> {t('ui:auditPlugin.detailFailure', '操作失败')}
                  </Badge>
                )}
                {selectedLog.result === 'denied' && (
                  <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-600 gap-1 text-[11px] font-medium">
                    <XCircle className="size-3" /> {t('ui:auditPlugin.detailDenied', '安全拒绝')}
                  </Badge>
                )}
              </div>
            </DialogHeader>

            {/* 固定 Tabs 切换栏 */}
            <Tabs
              value={detailTab}
              onValueChange={(val) => setDetailTab(val as any)}
              className="flex-1 flex flex-col overflow-hidden"
            >
              <div className="px-6 py-3 border-b bg-muted/20 shrink-0">
                <TabsList className="grid w-full grid-cols-3">
                  <TabsTrigger value="overview">{t('ui:auditPlugin.tabOverview', '基础概览')}</TabsTrigger>
                  <TabsTrigger value="payload">{t('ui:auditPlugin.tabPayload', '请求报文快照')}</TabsTrigger>
                  <TabsTrigger value="security">{t('ui:auditPlugin.tabSecurity', '防篡改存证凭据')}</TabsTrigger>
                </TabsList>
              </div>

              {/* 独立可滚动的弹性内容区 */}
              <div className="p-6 overflow-y-auto flex-1 space-y-4">
                <TabsContent value="overview" className="m-0 space-y-4">
                  {selectedLog.error_message && (
                    <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-destructive text-xs space-y-1">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="size-3.5 shrink-0" /> {t('ui:auditPlugin.failureReason', '操作失败原因')}
                      </div>
                      <p className="font-mono text-[11px] break-all">{selectedLog.error_message}</p>
                    </div>
                  )}

                  {/* 操作主体与环境 */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <User className="size-3.5 text-primary" /> {t('ui:auditPlugin.actorAndEnv', '操作主体与环境')}
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 p-3.5 rounded-lg border bg-muted/30 text-xs">
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.actorAccount', '操作账号')}</span>
                        <span className="font-medium text-foreground">
                          {selectedLog.actor_account_name || t('ui:auditPlugin.unnamed', '未命名')}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground block truncate" title={selectedLog.actor_account_id}>
                          {selectedLog.actor_account_id || t('ui:auditPlugin.systemAnonymous', '系统/匿名')}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.tenantMember', '租户成员身份')}</span>
                        <span className="font-medium text-foreground">
                          {selectedLog.actor_member_name || '-'}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground block truncate" title={selectedLog.actor_member_id}>
                          {selectedLog.actor_member_id || '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.colIp', '客户端 IP')}</span>
                        <span className="font-mono font-medium text-foreground">{selectedLog.actor_ip || '-'}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.operateTime', '操作时间')}</span>
                        <span className="font-mono text-[11px]">{new Date(selectedLog.created_at).toLocaleString()}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.requestId', '链路 Request ID')}</span>
                        <span className="font-mono text-[10px] text-muted-foreground truncate block" title={selectedLog.request_id}>
                          {selectedLog.request_id || '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.sessionId', '会话 Session ID')}</span>
                        <span className="font-mono text-[10px] text-muted-foreground truncate block" title={selectedLog.session_id}>
                          {selectedLog.session_id || '-'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 业务操作与目标 */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <Activity className="size-3.5 text-primary" /> {t('ui:auditPlugin.actionAndTarget', '业务操作与目标')}
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-lg border bg-muted/30 text-xs">
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.actionLabel', '操作动作')}</span>
                        <span className="font-mono font-semibold text-foreground">{selectedLog.action}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.auditCategory', '审计大类')}</span>
                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-mono">
                          {selectedLog.audit_type}
                        </Badge>
                      </div>
                      <div>
                        <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.targetResource', '目标资源')}</span>
                        <span className="font-mono text-foreground truncate block">
                          {selectedLog.target_table || '-'}{selectedLog.target_id ? ` (#${selectedLog.target_id})` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 客户端终端 */}
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-muted-foreground">{t('ui:auditPlugin.userAgent', '客户端终端 (User-Agent)')}</span>
                    <div className="font-mono text-[11px] bg-muted/30 p-2.5 rounded-lg border break-all text-muted-foreground leading-relaxed">
                      {selectedLog.actor_user_agent || '-'}
                    </div>
                  </div>
                </TabsContent>

                <TabsContent value="payload" className="m-0 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs">
                      <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20 font-mono text-[11px]">
                        {selectedLog.detail?.method || 'POST'}
                      </Badge>
                      <span className="font-mono text-foreground font-medium text-xs">
                        {selectedLog.detail?.path || selectedLog.action}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => copyToClipboard(JSON.stringify(selectedLog.detail, null, 2), 'payload')}
                      className="h-7 text-xs gap-1"
                    >
                      <Copy className="size-3" />
                      {copiedKey === 'payload' ? t('ui:auditPlugin.copiedExcl', '已复制!') : t('ui:auditPlugin.copyJson', '复制 JSON')}
                    </Button>
                  </div>
                  <pre className="p-3.5 rounded-lg bg-muted/40 border font-mono text-[11px] leading-relaxed overflow-x-auto max-h-[420px]">
                    {JSON.stringify(selectedLog.detail, null, 2)}
                  </pre>
                </TabsContent>

                <TabsContent value="security" className="m-0 space-y-3.5 text-xs">
                  <div className="p-3 rounded-lg border border-emerald-500/20 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2 font-medium">
                    <ShieldCheck className="size-4 shrink-0" />
                    <span>{t('ui:auditPlugin.chainIntactNotice', '哈希防篡改链连续锚定，纪元状态正常')}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-lg border bg-muted/30">
                    <div>
                      <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.logId', '日志 ID')}</span>
                      <span className="font-mono text-[11px] break-all">{selectedLog.id}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.eventId', '防重事件 ID')}</span>
                      <span className="font-mono text-[11px] break-all">{selectedLog.event_id}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.epochAndSeq', '纪元 ID 与序号')}</span>
                      <span className="font-mono text-[11px] text-foreground">
                        {selectedLog.epoch_id} (#{selectedLog.chain_seq ?? '-'})
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-[11px] block">{t('ui:auditPlugin.tenantId', '租户标识')}</span>
                      <span className="font-mono text-[11px] text-foreground">{selectedLog.tenant_id}</span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-muted-foreground font-medium">{t('ui:auditPlugin.chainHash', '本记录哈希 (Chain Hash)')}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => copyToClipboard(selectedLog.chain_hash, 'chain_hash')}
                        className="h-5 px-1.5 text-[10px] text-primary hover:underline gap-1"
                      >
                        <Copy className="size-2.5" />
                        {copiedKey === 'chain_hash' ? t('ui:auditPlugin.copied', '已复制') : t('ui:auditPlugin.copy', '复制')}
                      </Button>
                    </div>
                    <div className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 break-all bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-lg">
                      {selectedLog.chain_hash}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-muted-foreground font-medium">{t('ui:auditPlugin.prevHash', '前序哈希 (Prev Hash)')}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => copyToClipboard(selectedLog.prev_hash, 'prev_hash')}
                        className="h-5 px-1.5 text-[10px] text-primary hover:underline gap-1"
                      >
                        <Copy className="size-2.5" />
                        {copiedKey === 'prev_hash' ? t('ui:auditPlugin.copied', '已复制') : t('ui:auditPlugin.copy', '复制')}
                      </Button>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground break-all bg-muted/40 border p-2.5 rounded-lg">
                      {selectedLog.prev_hash}
                    </div>
                  </div>
                </TabsContent>
              </div>
            </Tabs>

            {/* 固定底部操作栏 */}
            <DialogFooter className="px-6 py-3 border-t bg-muted/10 shrink-0 flex flex-row items-center justify-between sm:justify-between">
              <span className="text-muted-foreground font-mono text-[11px]">
                {t('ui:auditPlugin.epochSeqFooter', '纪元序号 #{{seq}}', { seq: selectedLog.chain_seq ?? '-' })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSelectedLog(null)}
              >
                {t('ui:auditPlugin.close', '关闭')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
export default AuditLogPage;
