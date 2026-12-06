import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Clock,
  Globe,
  Laptop,
  LogOut,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  UserX,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  computeStatus,
  listMySessions,
  listSessions,
  revokeMySession,
  revokeSession,
  type SessionListItem,
  type SessionStatus,
} from '../../../api/session.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { useRealtimeTopic } from '../../../realtime/use-realtime-topic.js';
import { useLocalName } from '../../../lib/local-name.js';
import { spaNavigate } from '../../../router/spaNavigate.js';
import { ForbiddenView } from '../../views/ForbiddenView.js';
import { ModalAlert } from '../../../components/common/ModalAlert.js';
import { Card, CardContent } from '../../../components/ui/card.js';
import { Badge } from '../../../components/ui/badge.js';
import { Button } from '../../../components/ui/button.js';
import { Input } from '../../../components/ui/input.js';
import { Label } from '../../../components/ui/label.js';
import { Textarea } from '../../../components/ui/textarea.js';
import { Skeleton } from '../../../components/ui/skeleton.js';
import { Tabs, TabsList, TabsTrigger } from '../../../components/ui/tabs.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog.js';

export function parseUserAgent(ua: string | null): { browser: string; os: string } {
  if (!ua) return { browser: '未知客户端', os: '—' };

  let browser = '浏览器';
  if (ua.includes('Edg/')) browser = 'Edge';
  else if (ua.includes('Chrome/') && !ua.includes('Chromium')) browser = 'Chrome';
  else if (ua.includes('Firefox/')) browser = 'Firefox';
  else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';
  else if (ua.includes('curl')) browser = 'cURL';
  else if (ua.includes('Postman')) browser = 'Postman';

  let os = '未知系统';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac OS X') || ua.includes('Macintosh')) os = 'macOS';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
  else if (ua.includes('Linux')) os = 'Linux';

  return { browser, os };
}

export function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '—';
  if (diff < 30_000) return '刚刚';
  if (diff < 60 * 60_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 24 * 60 * 60_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return new Date(iso).toLocaleString();
}

const STATUS_STYLE: Record<
  SessionStatus,
  { labelKey: string; defaultLabel: string; className: string }
> = {
  online: {
    labelKey: 'ui:sessions.statusOnline',
    defaultLabel: '在线',
    className:
      'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  idle: {
    labelKey: 'ui:sessions.statusIdle',
    defaultLabel: '空闲',
    className:
      'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  },
  expired: {
    labelKey: 'ui:sessions.statusExpired',
    defaultLabel: '已过期',
    className: 'border-border bg-muted text-muted-foreground',
  },
  revoked: {
    labelKey: 'ui:sessions.statusRevoked',
    defaultLabel: '已吊销',
    className:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  },
};

export const SessionsPage: React.FC = () => {
  const { t } = useTranslation();
  const ln = useLocalName();
  const { hasPermission, isPlatformOperator, currentTenant } = useAuthStore();

  const canViewAll =
    isPlatformOperator ||
    hasPermission('op:session:view') ||
    hasPermission('sys:tenant:manage');
  const canKick =
    isPlatformOperator ||
    hasPermission('op:session:kick') ||
    hasPermission('sys:tenant:manage');

  const [viewMode, setViewMode] = useState<'all' | 'mine'>(canViewAll ? 'all' : 'mine');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'active'>('active');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [items, setItems] = useState<SessionListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  // 强制踢下线弹窗状态
  const [kickTarget, setKickTarget] = useState<SessionListItem | null>(null);
  const [kickReason, setKickReason] = useState('');
  const [kickError, setKickError] = useState<string | null>(null);
  const [kicking, setKicking] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedKeyword(keyword.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    if (!canViewAll && viewMode === 'all') {
      setViewMode('mine');
    }
  }, [canViewAll, viewMode]);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setForbidden(false);
    try {
      if (viewMode === 'mine' || !canViewAll) {
        const res = await listMySessions();
        const kw = debouncedKeyword.toLowerCase();
        const filtered = (res.items || []).filter((s) => {
          if (kw) {
            const hay = `${s.ip ?? ''} ${s.userAgent ?? ''} ${s.tenantName ?? ''}`.toLowerCase();
            if (!hay.includes(kw)) return false;
          }
          if (statusFilter === 'online') return computeStatus(s) === 'online';
          if (statusFilter === 'active') {
            const st = computeStatus(s);
            return st === 'online' || st === 'idle';
          }
          return true;
        });
        setItems(filtered);
        setTotal(filtered.length);
      } else {
        const res = await listSessions({
          page,
          pageSize,
          keyword: debouncedKeyword || undefined,
          status: statusFilter,
        });
        setItems(res.items || []);
        setTotal(res.total || 0);
      }
    } catch (err: unknown) {
      const status =
        (err as { response?: { status?: number }; status?: number })?.response?.status ??
        (err as { status?: number })?.status;
      if (status === 403) {
        setForbidden(true);
      } else {
        toast.error((err as Error).message);
      }
    } finally {
      setLoading(false);
    }
  }, [viewMode, canViewAll, page, pageSize, debouncedKeyword, statusFilter, t]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions, currentTenant?.id]);

  // 实时监听会话踢出事件自动刷新
  useRealtimeTopic('session.kicked', () => {
    void loadSessions();
  });

  const stats = useMemo(() => {
    let online = 0;
    let idle = 0;
    let revoked = 0;
    for (const s of items) {
      const st = computeStatus(s);
      if (st === 'online') online += 1;
      else if (st === 'idle') idle += 1;
      else if (st === 'revoked') revoked += 1;
    }
    return { online, idle, revoked };
  }, [items]);

  const handleOpenKick = (session: SessionListItem) => {
    setKickTarget(session);
    setKickReason('');
    setKickError(null);
  };

  const handleConfirmKick = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = kickTarget!;
    setKicking(true);
    setKickError(null);
    try {
      const action = viewMode === 'mine' || !canKick ? revokeMySession : revokeSession;
      await action(target.id, kickReason.trim() || undefined);
      toast.success(t('ui:sessions.kickSuccess', '已吊销该会话并强制下线'));
      setKickTarget(null);
      setKickReason('');
      await loadSessions();
    } catch (err: unknown) {
      setKickError((err as Error).message);
    } finally {
      setKicking(false);
    }
  };

  if (forbidden) {
    return (
      <ForbiddenView
        onBackToWorkbench={() => spaNavigate('/')}
        requiredPermissions={['op:session:view']}
      />
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-6 max-w-6xl mx-auto p-6" data-testid="sessions-page">
      {/* 页头 */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Radio className="w-5 h-5" />
            </div>
            {t('ui:sessions.title', '在线会话治理中心')}
          </h1>
          <p className="text-sm text-muted-foreground mt-1.5">
            {t(
              'ui:sessions.subtitle',
              '实时观测账号登录会话与客户端指纹，支持管理员或本人远程吊销并强制下线',
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {canViewAll && (
            <Tabs
              value={viewMode}
              onValueChange={(v) => {
                setViewMode(v as 'all' | 'mine');
                setPage(1);
              }}
            >
              <TabsList className="h-9">
                <TabsTrigger value="all" className="text-xs px-3" data-testid="sessions-tab-all">
                  {t('ui:sessions.tabAll', '租户会话')}
                </TabsTrigger>
                <TabsTrigger value="mine" className="text-xs px-3" data-testid="sessions-tab-mine">
                  {t('ui:sessions.tabMine', '我的设备')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadSessions()}
            disabled={loading}
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            {t('ui:common.refresh', '刷新')}
          </Button>
        </div>
      </div>

      {/* 状态汇总卡片 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs text-muted-foreground">
                {t('ui:sessions.statTotal', '匹配会话数')}
              </div>
              <div className="text-2xl font-bold mt-1" data-testid="sessions-stat-total">
                {loading ? '—' : total}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-primary/10 text-primary">
              <Activity className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs text-muted-foreground">
                {t('ui:sessions.statOnline', '当前在线 (≤5m)')}
              </div>
              <div className="text-2xl font-bold mt-1 text-emerald-600 dark:text-emerald-400">
                {loading ? '—' : stats.online}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Radio className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs text-muted-foreground">
                {t('ui:sessions.statIdle', '空闲挂起')}
              </div>
              <div className="text-2xl font-bold mt-1 text-amber-600 dark:text-amber-400">
                {loading ? '—' : stats.idle}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Clock className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <div className="text-xs text-muted-foreground">
                {t('ui:sessions.statRevoked', '本页已吊销')}
              </div>
              <div className="text-2xl font-bold mt-1 text-rose-600 dark:text-rose-400">
                {loading ? '—' : stats.revoked}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <UserX className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 检索与状态筛选栏 */}
      <Card>
        <CardContent className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={
                viewMode === 'mine'
                  ? t('ui:sessions.searchMinePlaceholder', '按 IP、客户端或租户筛选...')
                  : t('ui:sessions.searchPlaceholder', '搜索账号名称、IP 地址或设备指纹...')
              }
              className="pl-9 pr-8 h-9"
              data-testid="sessions-search-input"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label={t('ui:common.clear', '清空')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v as 'all' | 'online' | 'active');
                setPage(1);
              }}
            >
              <SelectTrigger className="w-40 h-9 text-xs" data-testid="sessions-status-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">{t('ui:sessions.filterActive', '仅活跃会话')}</SelectItem>
                <SelectItem value="online">{t('ui:sessions.filterOnline', '仅在线 (≤5m)')}</SelectItem>
                <SelectItem value="all">{t('ui:sessions.filterAll', '全部记录')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* 会话表格 */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-4 space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : items.length === 0 ? (
            <div className="py-14 text-center text-sm text-muted-foreground">
              {t('ui:sessions.empty', '暂无匹配的会话记录')}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('ui:sessions.colAccount', '账号 / 身份')}</TableHead>
                  <TableHead>{t('ui:sessions.colTenant', '所属租户')}</TableHead>
                  <TableHead>{t('ui:sessions.colClient', '客户端与 IP')}</TableHead>
                  <TableHead>{t('ui:sessions.colStatus', '状态')}</TableHead>
                  <TableHead>{t('ui:sessions.colLastActive', '最近活跃')}</TableHead>
                  <TableHead className="text-right">{t('ui:sessions.colActions', '操作')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const status = computeStatus(item);
                  const style = STATUS_STYLE[status];
                  const { browser, os } = parseUserAgent(item.userAgent);
                  const accountDisplay =
                    ln({
                      name: item.accountName ?? '',
                      i18n_name: item.accountI18nName ?? undefined,
                    }) ||
                    item.accountName ||
                    (item.accountId ? item.accountId.slice(0, 8) : '—');
                  const tenantDisplay = item.tenantName
                    ? ln({
                        name: item.tenantName,
                        i18n_name: item.tenantI18nName ?? undefined,
                      })
                    : '—';
                  const canRevokeItem =
                    status !== 'revoked' &&
                    status !== 'expired' &&
                    !item.isMine &&
                    (canKick || viewMode === 'mine');

                  return (
                    <TableRow key={item.id} data-testid={`session-row-${item.id}`}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">{accountDisplay}</span>
                          {item.isMine && (
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                              {t('ui:sessions.currentSession', '当前会话')}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          ID: {item.id.slice(0, 8)}...
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-xs">{tenantDisplay}</span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 text-xs">
                          <Laptop className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                          <span>
                            {browser} · {os}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono mt-0.5">
                          <Globe className="w-3 h-3 shrink-0" />
                          <span>{item.ip || '未知 IP'}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-1">
                          <Badge variant="outline" className={`text-[11px] ${style.className}`}>
                            {t(style.labelKey, style.defaultLabel)}
                          </Badge>
                          {item.revokeReason && (
                            <div
                              className="text-[11px] text-rose-600 dark:text-rose-400 max-w-[180px] truncate"
                              title={item.revokeReason}
                            >
                              {item.revokeReason}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs">{formatRelativeTime(item.lastActiveAt)}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {t('ui:sessions.createdPrefix', '登录于')}{' '}
                          {new Date(item.createdAt).toLocaleString()}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        {canRevokeItem ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-900 dark:hover:bg-rose-950/60"
                            onClick={() => handleOpenKick(item)}
                            data-testid={`kick-session-btn-${item.id}`}
                          >
                            <LogOut className="w-3.5 h-3.5 mr-1" />
                            {t('ui:sessions.kickBtn', '强踢下线')}
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>

        {/* 分页 */}
        {viewMode === 'all' && total > pageSize && (
          <div className="flex items-center justify-between px-4 py-3 border-t text-xs text-muted-foreground">
            <div>
              {t('ui:sessions.paginationSummary', '共 {{total}} 条会话，第 {{page}} / {{pages}} 页', {
                total,
                page,
                pages: totalPages,
              })}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-7 p-0"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-7 p-0"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* 强制踢下线确认弹窗 */}
      <Dialog open={!!kickTarget} onOpenChange={() => setKickTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="w-5 h-5" />
              {t('ui:sessions.kickDialogTitle', '确认强制下线该会话')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'ui:sessions.kickDialogDesc',
                '吊销后该客户端持有的 Access Token 与 Refresh Token 将立即失效，并通过实时通道强制退出登录。',
              )}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmKick} className="space-y-4">
            <ModalAlert message={kickError} onClose={() => setKickError(null)} />

            {kickTarget && (
              <div className="rounded-lg border bg-muted/40 p-3 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t('ui:sessions.colAccount', '账号')}:</span>
                  <span className="font-medium">{kickTarget.accountName || kickTarget.accountId}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">IP:</span>
                  <span className="font-mono">{kickTarget.ip || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{t('ui:sessions.colClient', '终端')}:</span>
                  <span>
                    {parseUserAgent(kickTarget.userAgent).browser} ·{' '}
                    {parseUserAgent(kickTarget.userAgent).os}
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="kick-reason">
                {t('ui:sessions.kickReasonLabel', '吊销原因（可选）')}
              </Label>
              <Textarea
                id="kick-reason"
                value={kickReason}
                onChange={(e) => setKickReason(e.target.value)}
                placeholder={t('ui:sessions.kickReasonPlaceholder', '例如：检测到异常异地登录 / 离职回收权限')}
                rows={3}
                maxLength={200}
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setKickTarget(null)}
                disabled={kicking}
              >
                {t('ui:common.cancel', '取消')}
              </Button>
              <Button type="submit" variant="destructive" disabled={kicking} data-testid="confirm-kick-btn">
                {kicking
                  ? t('ui:sessions.kicking', '正在踢出...')
                  : t('ui:sessions.confirmKickBtn', '确认强踢下线')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
