import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Users,
  Search,
  Trash2,
  RotateCcw,
  ShieldCheck,
  ShieldAlert,
  Shield,
  Building2,
  Mail,
  Phone,
  User,
  RefreshCw,
  X,
  AlertTriangle,
  KeyRound,
  Pencil,
  MoreHorizontal,
} from 'lucide-react';
import { apiGet, apiDelete, apiPatch, apiPost } from '../../http/client.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { Label } from '../../components/ui/label.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu.js';
import { ResetPasswordResultDialog } from '../../components/common/ResetPasswordResultDialog.js';
import { Button } from '../../components/ui/button.js';
import { Badge } from '../../components/ui/badge.js';
import { Input } from '../../components/ui/input.js';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card.js';
import { Avatar, AvatarFallback, AvatarImage } from '../../components/ui/avatar.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import { ModalAlert } from '../../components/common/ModalAlert.js';

export interface AccountTenantInfo {
  id: string;
  name: string;
  isSystem: boolean;
}

export interface ManagedAccountRow {
  id: string;
  displayName: string | null;
  avatar: string | null;
  primaryIdentifier: string | null;
  identityType: string | null;
  phone?: string | null;
  email?: string | null;
  username?: string | null;
  status: string;
  isPlatformOperator: boolean;
  mfaEnabled: boolean;
  createdAt: string;
  updatedAt?: string;
  deletedAt: string | null;
  tenants?: AccountTenantInfo[];
}

export function formatDate(isoStr?: string | null) {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const YYYY = d.getFullYear();
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const DD = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${YYYY}-${MM}-${DD} ${hh}:${mm}:${ss}`;
}

export function PlatformAccountsPage() {
  const { t } = useTranslation();
  const isSingleTenant = useAuthStore((s) => s.deploymentMode) === 'singleTenant';
  const currentAccountId = useAuthStore((s) => s.account?.id);
  const [allAccounts, setAllAccounts] = useState<ManagedAccountRow[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'deleted'>('all');
  const [operatorOnly, setOperatorOnly] = useState(false);

  type ConfirmState =
    | { kind: 'soft'; row: ManagedAccountRow }
    | { kind: 'purge'; row: ManagedAccountRow; warnTenants?: string }
    | { kind: 'resetMfa'; row: ManagedAccountRow };
  const [confirmAction, setConfirmAction] = useState<ConfirmState | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<ManagedAccountRow | null>(null);
  const [identTarget, setIdentTarget] = useState<ManagedAccountRow | null>(null);
  const [identDisplayName, setIdentDisplayName] = useState('');
  const [identUsername, setIdentUsername] = useState('');
  const [identPhone, setIdentPhone] = useState('');
  const [identEmail, setIdentEmail] = useState('');
  const [identError, setIdentError] = useState<string | null>(null);
  const [identSaving, setIdentSaving] = useState(false);

  const openIdentEdit = (row: ManagedAccountRow) => {
    setIdentError(null);
    setIdentDisplayName(row.displayName || '');
    setIdentUsername(row.username || (row.identityType === 'username' ? row.primaryIdentifier || '' : ''));
    setIdentPhone(row.phone || (row.identityType === 'phone' ? row.primaryIdentifier || '' : ''));
    setIdentEmail(row.email || (row.identityType === 'email' ? row.primaryIdentifier || '' : ''));
    setIdentTarget(row);
  };

  async function saveAccountIdentifiers(e: React.FormEvent) {
    e.preventDefault();
    if (!identTarget) return;
    setIdentError(null);
    setIdentSaving(true);
    try {
      await apiPatch(`/platform-settings/accounts/${identTarget.id}`, {
        displayName: identDisplayName.trim(),
        username: identUsername.trim(),
        phone: identPhone.trim(),
        email: identEmail.trim(),
      });
      toast.success(t('ui:platform.accountSaved', '账号信息已更新'));
      setIdentTarget(null);
      await loadAllAccounts();
    } catch (err: any) {
      setIdentError(err?.message || t('ui:platform.accountSaveFailed', '更新账号信息失败'));
    } finally {
      setIdentSaving(false);
    }
  }

  const openSoftDelete = (r: ManagedAccountRow) => {
    setDialogError(null);
    setConfirmAction({ kind: 'soft', row: r });
  };
  const openPurge = (r: ManagedAccountRow) => {
    setDialogError(null);
    setConfirmAction({ kind: 'purge', row: r });
  };
  const openResetMfa = (r: ManagedAccountRow) => {
    setDialogError(null);
    setConfirmAction({ kind: 'resetMfa', row: r });
  };

  async function execResetMfa() {
    if (!confirmAction) return;
    const row = confirmAction.row;
    setBusy(true);
    setDialogError(null);
    try {
      await apiPost(`/platform-settings/accounts/${row.id}/reset-mfa`, {});
      toast.success(t('ui:platform.accountMfaResetSuccess', '已解绑该账号的两步验证'));
      setConfirmAction(null);
      await loadAllAccounts();
    } catch (e: any) {
      setDialogError(e?.message || t('ui:platform.accountMfaResetFailed', '解绑两步验证失败'));
    } finally {
      setBusy(false);
    }
  }

  const loadAllAccounts = useCallback(async () => {
    setAccountsLoading(true);
    try {
      const r = await apiGet<ManagedAccountRow[]>('/platform-settings/accounts?includeDeleted=true');
      setAllAccounts(Array.isArray(r) ? r : []);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAccountsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllAccounts();
  }, [loadAllAccounts]);

  useEffect(() => {
    if (!confirmAction && !resetTarget && !identTarget && typeof document !== 'undefined') {
      if (document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = '';
      }
    }
    return () => {
      if (typeof document !== 'undefined' && document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = '';
      }
    };
  }, [confirmAction, resetTarget, identTarget]);

  async function execSoftDelete() {
    const row = confirmAction!.row;
    setBusy(true);
    setDialogError(null);
    try {
      await apiDelete(`/platform-settings/accounts/${row.id}`);
      toast.success(t('ui:platform.accountDeleted', '账号已软删除并吊销所有会话'));
      setConfirmAction(null);
      await loadAllAccounts();
    } catch (e) {
      setDialogError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function execPurge() {
    const action = confirmAction as { kind: 'purge'; row: ManagedAccountRow; warnTenants?: string };
    const row = action.row;
    setBusy(true);
    setDialogError(null);
    try {
      await apiDelete(
        `/platform-settings/accounts/${row.id}/purge${action.warnTenants ? '?confirm=true' : ''}`,
      );
      toast.success(t('ui:platform.accountPurged', '账号已永久物理清除'));
      setConfirmAction(null);
      await loadAllAccounts();
    } catch (e) {
      const err = e as {
        status?: number;
        response?: { status?: number; data?: { extra?: { warnings?: Array<{ tenantName?: string; nickname?: string | null }> } } };
        extra?: { warnings?: Array<{ tenantName?: string; nickname?: string | null }> };
        message?: string;
      };
      const status = err.status;
      const warnings = err.extra?.warnings;
      if (status === 409 && warnings?.length && !action.warnTenants) {
        const tenants = warnings
          .map((w) => (w.nickname ? `${w.tenantName}（${w.nickname}）` : w.tenantName))
          .join('、');
        setConfirmAction({ kind: 'purge', row, warnTenants: tenants });
      } else {
        setDialogError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function restoreAccount(id: string) {
    try {
      await apiPost(`/platform-settings/accounts/${id}/restore`);
      toast.success(t('ui:platform.accountRestored', '账号已恢复'));
      await loadAllAccounts();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const stats = useMemo(() => {
    const total = allAccounts.length;
    const active = allAccounts.filter((a) => !a.deletedAt).length;
    const deleted = allAccounts.filter((a) => a.deletedAt).length;
    const operators = allAccounts.filter((a) => a.isPlatformOperator).length;
    return { total, active, deleted, operators };
  }, [allAccounts]);

  const filteredAccounts = useMemo(() => {
    return allAccounts.filter((a) => {
      if (statusFilter === 'active' && a.deletedAt) return false;
      if (statusFilter === 'deleted' && !a.deletedAt) return false;
      if (operatorOnly && !a.isPlatformOperator) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const matchName = (a.displayName ?? '').toLowerCase().includes(q);
        const matchId = a.id.toLowerCase().includes(q);
        const matchIdent = (a.primaryIdentifier ?? '').toLowerCase().includes(q);
        const matchTenants = (a.tenants ?? []).some((ti) => ti.name.toLowerCase().includes(q));
        if (!matchName && !matchId && !matchIdent && !matchTenants) return false;
      }
      return true;
    });
  }, [allAccounts, statusFilter, operatorOnly, search]);

  return (
    <div className="flex flex-1 flex-col gap-5 p-4 md:p-6 overflow-auto max-w-7xl mx-auto w-full" data-testid="platform-accounts-page">
      {/* 统计卡片：单租户展示 3 项，多租户展示 4 项 */}
      <div className={`grid grid-cols-1 ${isSingleTenant ? 'sm:grid-cols-3' : 'sm:grid-cols-4'} gap-3`}>
        <Card
          className={`cursor-pointer transition-all border ${
            statusFilter === 'all' && !operatorOnly ? 'ring-2 ring-primary/40 shadow-xs' : 'opacity-85 hover:opacity-100'
          }`}
          onClick={() => {
            setStatusFilter('all');
            setOperatorOnly(false);
          }}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">{t('ui:platform.allAccounts', '全部账号')}</p>
              <p className="text-2xl font-bold font-mono tracking-tight mt-1">{stats.total}</p>
            </div>
            <div className="size-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
              <Users className="size-5" />
            </div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-all border ${
            statusFilter === 'active' && !operatorOnly ? 'ring-2 ring-emerald-500/50 shadow-xs' : 'opacity-85 hover:opacity-100'
          }`}
          onClick={() => {
            setStatusFilter('active');
            setOperatorOnly(false);
          }}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">{t('ui:platform.statusActive', '正常启用')}</p>
              <p className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 tracking-tight mt-1">
                {stats.active}
              </p>
            </div>
            <div className="size-9 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600">
              <ShieldCheck className="size-5" />
            </div>
          </CardContent>
        </Card>

        <Card
          className={`cursor-pointer transition-all border ${
            statusFilter === 'deleted' ? 'ring-2 ring-destructive/50 shadow-xs' : 'opacity-85 hover:opacity-100'
          }`}
          onClick={() => {
            setStatusFilter('deleted');
            setOperatorOnly(false);
          }}
        >
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">{t('ui:platform.accountDeletedBadge', '已软删')}</p>
              <p className="text-2xl font-bold font-mono text-destructive tracking-tight mt-1">
                {stats.deleted}
              </p>
            </div>
            <div className="size-9 rounded-lg bg-destructive/10 flex items-center justify-center text-destructive">
              <Trash2 className="size-5" />
            </div>
          </CardContent>
        </Card>

        {!isSingleTenant && (
          <Card
            className={`cursor-pointer transition-all border ${
              operatorOnly ? 'ring-2 ring-indigo-500/50 shadow-xs' : 'opacity-85 hover:opacity-100'
            }`}
            onClick={() => setOperatorOnly((prev) => !prev)}
          >
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-muted-foreground">{t('ui:platform.operatorBadge', '平台运营')}</p>
                <p className="text-2xl font-bold font-mono text-indigo-600 dark:text-indigo-400 tracking-tight mt-1">
                  {stats.operators}
                </p>
              </div>
              <div className="size-9 rounded-lg bg-indigo-500/10 flex items-center justify-center text-indigo-600">
                <Shield className="size-5" />
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* 主表格卡片 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Users className="size-4 text-primary" />
                {isSingleTenant
                  ? t('ui:platform.singleTenantAccountMgmtTitle', '账号管理')
                  : t('ui:platform.accountMgmtTitle', '全局账号治理')}
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground mt-0.5">
                {isSingleTenant
                  ? t('ui:platform.singleTenantAccountMgmtDesc', '管理账号登录标识（手机号/邮箱）、重置密码、软删除（可恢复）与彻底注销')
                  : t('ui:platform.accountMgmtDesc', '跨租户检索平台自然人账号，支持软删除（即时吊销会话）、恢复与彻底物理清除')}
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs self-end sm:self-auto"
              onClick={() => void loadAllAccounts()}
              disabled={accountsLoading}
            >
              <RefreshCw className={`size-3.5 ${accountsLoading ? 'animate-spin' : ''}`} />
              <span>{t('common:refresh', '刷新')}</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 pt-4 space-y-4">
          <div className="flex flex-col sm:flex-row gap-2.5 justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                  placeholder={t('ui:platform.searchAccountsPlaceholder', '搜索姓名、手机号/邮箱、租户名...')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8 pr-7 text-sm h-9"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-4" />
                  </button>
                )}
              </div>

              <select
                className="rounded-md border border-input bg-background px-3 py-1.5 text-sm h-9 shadow-xs"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'deleted')}
              >
                <option value="all">{t('ui:platform.allStatus', '全部状态')}</option>
                <option value="active">{t('ui:platform.statusActive', '正常')}</option>
                <option value="deleted">{t('ui:platform.statusDeleted', '已软删')}</option>
              </select>

              {!isSingleTenant && (
                <Button
                  variant={operatorOnly ? 'secondary' : 'outline'}
                  size="sm"
                  className={`h-9 text-xs gap-1.5 ${
                    operatorOnly ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium' : ''
                  }`}
                  onClick={() => setOperatorOnly(!operatorOnly)}
                >
                  <Shield className="size-3.5" />
                  {t('ui:platform.onlyOperators', '仅看平台运营')}
                </Button>
              )}
            </div>
            <div className="text-xs text-muted-foreground self-center">
              {t('ui:platform.totalAccounts', {
                count: filteredAccounts.length,
                defaultValue: `共 ${filteredAccounts.length} 个账号`,
              })}
            </div>
          </div>

          {accountsLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : filteredAccounts.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              {t('common:empty', '暂无匹配账号')}
            </div>
          ) : (
            <div className="rounded-lg border overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('ui:platform.accountCol.account', '账号')}</TableHead>
                    <TableHead>{t('ui:platform.accountCol.identifier', '主登录标识')}</TableHead>
                    {!isSingleTenant && <TableHead>{t('ui:platform.accountCol.tenants', '归属租户')}</TableHead>}
                    <TableHead>{t('ui:platform.accountCol.mfa', '两步验证')}</TableHead>
                    <TableHead>{t('ui:platform.accountCol.status', '状态')}</TableHead>
                    <TableHead>{t('ui:platform.accountCol.createdAt', '创建时间')}</TableHead>
                    <TableHead className="text-right">{t('ui:platform.accountCol.action', '操作')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAccounts.map((r) => {
                    const fallback = (r.displayName?.trim() || r.primaryIdentifier || r.id).slice(0, 1).toUpperCase();
                    const isPhone = r.identityType === 'phone' || /^\+?\d{8,15}$/.test(r.primaryIdentifier ?? '');
                    const isEmail = r.identityType === 'email' || (r.primaryIdentifier ?? '').includes('@');
                    return (
                      <TableRow key={r.id} data-testid={`account-row-${r.id}`}>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <Avatar className="size-8 border shrink-0">
                              {r.avatar && <AvatarImage src={r.avatar} alt={r.displayName ?? r.id} />}
                              <AvatarFallback className="text-xs bg-primary/10 text-primary font-medium">
                                {fallback}
                              </AvatarFallback>
                            </Avatar>
                            <div className="flex flex-col min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-medium text-sm truncate">
                                  {r.displayName || t('ui:platform.unnamed', '未命名')}
                                </span>
                                {r.isPlatformOperator && (
                                  <Badge
                                    variant="secondary"
                                    className="text-[10px] px-1.5 py-0 h-4 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20"
                                  >
                                    <Shield className="size-2.5 mr-0.5" />
                                    {t('ui:platform.operatorBadge', '运营')}
                                  </Badge>
                                )}
                              </div>
                              <span className="text-[11px] font-mono text-muted-foreground truncate">{r.id}</span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {!r.primaryIdentifier ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : (
                            <div className="flex items-center gap-1.5 text-xs font-mono">
                              {isPhone ? (
                                <Phone className="size-3.5 text-primary/70 shrink-0" />
                              ) : isEmail ? (
                                <Mail className="size-3.5 text-primary/70 shrink-0" />
                              ) : (
                                <User className="size-3.5 text-primary/70 shrink-0" />
                              )}
                              <span>{r.primaryIdentifier}</span>
                            </div>
                          )}
                        </TableCell>
                        {!isSingleTenant && (
                          <TableCell>
                            {!r.tenants?.length ? (
                              <span className="text-xs text-muted-foreground">{t('ui:platform.noTenants', '无')}</span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {r.tenants.map((tItem) => (
                                  <Badge
                                    key={tItem.id}
                                    variant="outline"
                                    className={`text-xs px-1.5 py-0 h-5 ${
                                      tItem.isSystem
                                        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30'
                                        : 'bg-muted/50'
                                    }`}
                                  >
                                    <Building2 className="size-3 mr-1 opacity-60" />
                                    {tItem.name}
                                  </Badge>
                                ))}
                              </div>
                            )}
                          </TableCell>
                        )}
                        <TableCell>
                          {r.mfaEnabled ? (
                            <Badge
                              variant="outline"
                              className="text-xs font-normal border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 gap-1"
                            >
                              <ShieldCheck className="size-3" />
                              {t('ui:platform.mfaEnabled', '已开启')}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-xs font-normal text-muted-foreground gap-1">
                              <ShieldAlert className="size-3 opacity-60" />
                              {t('ui:platform.mfaDisabled', '未开启')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          {r.deletedAt ? (
                            <Badge variant="destructive" className="text-xs font-normal">
                              {t('ui:platform.accountDeletedBadge', '已软删')}
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-xs font-normal border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            >
                              {t('ui:platform.statusActive', '正常')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground font-mono whitespace-nowrap">
                          {formatDate(r.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                            {!r.deletedAt ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-xs text-primary hover:text-primary"
                                  onClick={() => openIdentEdit(r)}
                                >
                                  <Pencil className="size-3.5 mr-1" />
                                  {t('common:edit', '编辑')}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={r.id === currentAccountId}
                                  className="h-8 px-2 text-xs"
                                  onClick={() => setResetTarget(r)}
                                >
                                  <KeyRound className="size-3.5 mr-1" />
                                  {t('ui:membersMgmt.actionResetPassword', '重置密码')}
                                </Button>
                              </>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-xs text-emerald-600 hover:text-emerald-700"
                                onClick={() => void restoreAccount(r.id)}
                              >
                                <RotateCcw className="size-3.5 mr-1" />
                                {t('ui:platform.accountRestore', '恢复')}
                              </Button>
                            )}
                            <DropdownMenu modal={false}>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={r.id === currentAccountId}
                                  className="h-8 w-8 p-0"
                                >
                                  <MoreHorizontal className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {!r.deletedAt && (
                                  <>
                                    {r.mfaEnabled && (
                                      <DropdownMenuItem onSelect={() => window.setTimeout(() => openResetMfa(r), 0)}>
                                        <ShieldAlert className="size-3.5 mr-1.5" />
                                        {t('ui:platform.accountResetMfa', '解绑两步验证')}
                                      </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem onSelect={() => window.setTimeout(() => openSoftDelete(r), 0)}>
                                      {t('ui:platform.accountDelete', '软删')}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                <DropdownMenuItem
                                  className="text-destructive focus:text-destructive"
                                  onSelect={() => window.setTimeout(() => openPurge(r), 0)}
                                >
                                  <Trash2 className="size-3.5 mr-1.5" />
                                  {t('ui:platform.accountPurge', '彻底清除')}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 软删 / 物理清除 确认弹窗 */}
      <Dialog
        open={!!confirmAction}
        onOpenChange={(o) => {
          if (!busy && !o) {
            setConfirmAction(null);
            setDialogError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirmAction?.kind === 'soft'
                ? t('ui:platform.accountDelete', '软删除账号')
                : confirmAction?.kind === 'resetMfa'
                  ? t('ui:platform.accountResetMfaTitle', '应急解绑两步验证')
                  : t('ui:platform.accountPurge', '永久物理清除账号')}
            </DialogTitle>
          </DialogHeader>
          <ModalAlert message={dialogError} onClose={() => setDialogError(null)} />
          <div className="space-y-3 py-2">
            {confirmAction?.kind === 'soft' && (
              <p className="text-sm text-muted-foreground">
                {t('ui:platform.accountDeleteConfirm', '软删除后该账号将被禁止登录并立即吊销全部在线会话，后续可在列表恢复。')}
              </p>
            )}
            {confirmAction?.kind === 'resetMfa' && (
              <p className="text-sm text-muted-foreground">
                {t('ui:platform.accountResetMfaConfirm', {
                  name:
                    confirmAction.row.displayName ||
                    confirmAction.row.primaryIdentifier ||
                    confirmAction.row.id,
                  defaultValue: '确定关闭并解绑该账号的两步验证（MFA）吗？解绑后本人需在安全中心重新绑定。',
                })}
              </p>
            )}
            {confirmAction?.kind === 'purge' && (
              <>
                {confirmAction.warnTenants && (
                  <Alert variant="destructive">
                    <AlertTriangle className="size-4" />
                    <AlertDescription className="text-xs leading-relaxed">
                      {t('ui:platform.accountPurgeActiveWarning', {
                        tenants: confirmAction.warnTenants,
                        defaultValue: `该账号在以下租户仍是活跃成员：${confirmAction.warnTenants}。继续将永久清除其全部身份与成员关联且不可恢复！`,
                      })}
                    </AlertDescription>
                  </Alert>
                )}
                <p className="text-sm text-muted-foreground">
                  {t('ui:platform.accountPurgeConfirm', {
                    name:
                      confirmAction.row.displayName ||
                      confirmAction.row.primaryIdentifier ||
                      confirmAction.row.id,
                    defaultValue: `确定即刻删除账号「{{name}}」？此操作永久删除账号及其在所有租户的成员身份，不可恢复！`,
                  })}
                </p>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmAction(null)} disabled={busy}>
              {t('common:cancel', '取消')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void (confirmAction?.kind === 'soft'
                  ? execSoftDelete()
                  : confirmAction?.kind === 'resetMfa'
                    ? execResetMfa()
                    : execPurge())
              }
            >
              {confirmAction?.kind === 'purge' && confirmAction.warnTenants
                ? t('ui:platform.confirmForcePurge', '确认强制清除')
                : t('common:confirm', '确认')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ResetPasswordResultDialog
        open={Boolean(resetTarget)}
        onOpenChange={(open) => {
          if (!open) setResetTarget(null);
        }}
        targetLabel={resetTarget?.displayName || resetTarget?.primaryIdentifier || resetTarget?.id || ''}
        onConfirm={() =>
          apiPost<{ temporaryPassword: string }>(
            `/platform-settings/accounts/${resetTarget!.id}/reset-password`,
            {},
          )
        }
      />

      <Dialog
        open={Boolean(identTarget)}
        onOpenChange={(o) => {
          if (!identSaving && !o) {
            setIdentTarget(null);
            setIdentError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:platform.editAccountTitle', '编辑账号信息')}</DialogTitle>
          </DialogHeader>
          <ModalAlert message={identError} onClose={() => setIdentError(null)} />
          <form onSubmit={saveAccountIdentifiers} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="acct-display-name">{t('ui:platform.fieldDisplayName', '显示姓名')}</Label>
              <Input
                id="acct-display-name"
                value={identDisplayName}
                onChange={(e) => setIdentDisplayName(e.target.value)}
                placeholder={t('ui:membersMgmt.placeholderName', '如：张三')}
                required
                disabled={identSaving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acct-username">{t('ui:membersMgmt.fieldUsername', '用户名')}</Label>
              <Input
                id="acct-username"
                value={identUsername}
                onChange={(e) => setIdentUsername(e.target.value)}
                placeholder="zhangsan"
                disabled={identSaving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acct-phone">{t('ui:membersMgmt.fieldPhone', '手机号')}</Label>
              <Input
                id="acct-phone"
                value={identPhone}
                onChange={(e) => setIdentPhone(e.target.value)}
                placeholder="13800000001"
                disabled={identSaving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acct-email">{t('ui:membersMgmt.fieldEmail', '邮箱')}</Label>
              <Input
                id="acct-email"
                type="email"
                value={identEmail}
                onChange={(e) => setIdentEmail(e.target.value)}
                placeholder="user@company.com"
                disabled={identSaving}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIdentTarget(null)} disabled={identSaving}>
                {t('common:cancel', '取消')}
              </Button>
              <Button type="submit" disabled={identSaving}>
                {t('common:save', '保存')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default PlatformAccountsPage;
