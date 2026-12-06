import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Building2, Plus, ChevronsUpDown, RefreshCw, ShieldCheck, Search, X } from 'lucide-react';
import { apiGet, apiPost, apiPatch, apiPut } from '../../http/client.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Badge } from '../../components/ui/badge.js';
import { Checkbox } from '../../components/ui/checkbox.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover.js';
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
  DialogDescription,
  DialogFooter,
} from '../../components/ui/dialog.js';
import {
  MultiLangInput,
  EMPTY_MULTI_LANG_VALUE,
  toI18nName,
  fromI18nName,
  type MultiLangValue,
} from '../../components/common/MultiLangInput.js';
import { ModalAlert } from '../../components/common/ModalAlert.js';
import { useLocalName } from '../../lib/local-name.js';
import { ComplianceEditor, type ComplianceView } from '../../components/compliance/ComplianceEditor.js';

interface AccountRow {
  id: string;
  displayName: string | null;
  identifier?: string | null;
  primaryIdentifier?: string | null;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
}

interface AdminInfo {
  accountId: string;
  id?: string;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
  displayName: string | null;
  identifier: string | null;
}

interface TenantRow {
  id: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  slug: string;
  region: string;
  isSystem: boolean;
  status: string;
  logo?: string | null;
  admins: AdminInfo[];
}

export function AccountMultiSelect({
  accounts,
  value,
  onChange,
}: {
  accounts: AccountRow[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const localName = useLocalName();
  const [open, setOpen] = useState(false);
  const [kw, setKw] = useState('');

  const selected = accounts.filter((a) => value.includes(a.id));
  const filtered = useMemo(() => {
    const q = kw.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter((a) => {
      const ident = a.identifier ?? a.primaryIdentifier ?? '';
      return (
        (a.displayName ?? '').toLowerCase().includes(q) ||
        ident.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q)
      );
    });
  }, [accounts, kw]);

  const label =
    selected.length === 0
      ? t('ui:platform.selectAdmin', '选择租户管理员')
      : t('ui:platform.nSelected', { n: selected.length, defaultValue: `已选 ${selected.length} 人` });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="w-full justify-between font-normal">
          <span className={selected.length === 0 ? 'text-muted-foreground' : ''}>{label}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0" align="start">
        <div className="p-2 border-b">
          <Input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder={t('ui:platform.searchAccountsPlaceholder', '搜索账号名称或标识...')}
            className="h-8 text-xs"
          />
        </div>
        <div className="max-h-60 overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 && (
            <p className="text-sm text-muted-foreground p-2">{t('ui:platform.noAccounts', '暂无可选账号')}</p>
          )}
          {filtered.map((a) => {
            const checked = value.includes(a.id);
            const ident = a.identifier ?? a.primaryIdentifier ?? null;
            return (
              <label
                key={a.id}
                className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent cursor-pointer text-sm"
              >
                <Checkbox
                  checked={checked}
                  onCheckedChange={(c) => {
                    if (c) onChange([...value, a.id]);
                    else onChange(value.filter((id) => id !== a.id));
                  }}
                />
                <span className="truncate">{localName(a) || a.displayName || t('ui:platform.unnamed', '未命名')}</span>
                {ident && <span className="text-xs text-muted-foreground font-mono ml-auto shrink-0">{ident}</span>}
              </label>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function PlatformTenantsPage() {
  const { t } = useTranslation();
  const localName = useLocalName();
  const [rows, setRows] = useState<TenantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [keyword, setKeyword] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [nameI18n, setNameI18n] = useState<MultiLangValue>(EMPTY_MULTI_LANG_VALUE);
  const [slug, setSlug] = useState('');
  const [region, setRegion] = useState('cn');
  const [adminIds, setAdminIds] = useState<string[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editId, setEditId] = useState('');
  const [editNameI18n, setEditNameI18n] = useState<MultiLangValue>(EMPTY_MULTI_LANG_VALUE);
  const [editSlug, setEditSlug] = useState('');
  const [editStatus, setEditStatus] = useState<'active' | 'disabled'>('active');
  const [editAdminIds, setEditAdminIds] = useState<string[]>([]);
  const [editLogo, setEditLogo] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  const [complianceTenant, setComplianceTenant] = useState<TenantRow | null>(null);

  async function load() {
    setLoading(true);
    try {
      const [tenantRows, accountRows] = await Promise.all([
        apiGet<TenantRow[]>('/tenants'),
        apiGet<AccountRow[]>('/tenants/accounts').catch(() => []),
      ]);
      setRows(Array.isArray(tenantRows) ? tenantRows : []);
      setAccounts(Array.isArray(accountRows) ? accountRows : []);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const filteredRows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.slug.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q),
    );
  }, [rows, keyword]);

  function openCreate() {
    setNameI18n(EMPTY_MULTI_LANG_VALUE);
    setSlug('');
    setRegion('cn');
    setAdminIds([]);
    setCreateError(null);
    setCreateOpen(true);
  }

  async function handleCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setCreateError(null);
    if (!nameI18n.default.trim()) {
      setCreateError(t('ui:platform.tenantNameRequired', '请填写租户名称'));
      return;
    }
    if (!slug.trim() || !/^[a-z0-9-]+$/.test(slug.trim())) {
      setCreateError(t('ui:platform.slugInvalid', 'slug 仅允许小写字母、数字和连字符'));
      return;
    }
    setSaving(true);
    try {
      await apiPost('/tenants', {
        name: nameI18n.default.trim(),
        i18n_name: toI18nName(nameI18n),
        slug: slug.trim(),
        region,
        adminAccountIds: adminIds.length ? adminIds : undefined,
      });
      toast.success(t('ui:platform.tenantCreated', '租户已创建'));
      setCreateOpen(false);
      await load();
    } catch (err) {
      setCreateError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function openEdit(tenant: TenantRow) {
    setEditId(tenant.id);
    setEditNameI18n(fromI18nName(tenant.i18n_name, tenant.name));
    setEditSlug(tenant.slug);
    setEditStatus(tenant.status === 'disabled' ? 'disabled' : 'active');
    setEditAdminIds(tenant.admins?.map((a) => a.accountId) ?? []);
    setEditLogo(tenant.logo ?? '');
    setEditError(null);
    setEditOpen(true);
  }

  async function handleSaveEdit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setEditError(null);
    if (!editNameI18n.default.trim()) {
      setEditError(t('ui:platform.tenantNameRequired', '请填写租户名称'));
      return;
    }
    setSaving(true);
    try {
      await apiPatch(`/tenants/${editId}`, {
        name: editNameI18n.default.trim(),
        i18n_name: toI18nName(editNameI18n),
        status: editStatus,
        logo: editLogo.trim(),
        adminAccountIds: editAdminIds,
      });
      toast.success(t('common:success.updated', '已保存'));
      setEditOpen(false);
      await load();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col gap-5 p-4 md:p-6 overflow-auto max-w-7xl mx-auto w-full" data-testid="platform-tenants-page">
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Building2 className="size-4 text-primary" />
                {t('ui:menu.tenant-mgmt', '租户管理')}
                <Badge variant="secondary" className="text-xs font-mono">
                  {rows.length}
                </Badge>
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                {t('ui:platform.tenantMgmtDesc', '创建与维护平台业务租户、分配租户管理员并独立配置安全合规策略')}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" className="h-8 gap-1 text-xs" onClick={() => void load()} disabled={loading}>
                <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
                {t('common:refresh', '刷新')}
              </Button>
              <Button size="sm" className="h-8 text-xs" onClick={openCreate} data-testid="platform-create-tenant-btn">
                <Plus className="mr-1 size-3.5" />
                {t('ui:platform.createTenant', '新建租户')}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 pt-4 space-y-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('ui:platform.searchTenantsPlaceholder', '搜索租户名称、slug 或 ID...')}
              className="pl-8 pr-7 h-9 text-sm"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            )}
          </div>

          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              {t('common:empty', '暂无数据')}
            </div>
          ) : (
            <div className="rounded-lg border overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('ui:platform.col.name', '租户名称')}</TableHead>
                    <TableHead>Slug</TableHead>
                    <TableHead>{t('ui:platform.col.region', '区域')}</TableHead>
                    <TableHead>{t('ui:platform.col.status', '状态')}</TableHead>
                    <TableHead>{t('ui:platform.col.admin', '租户管理员')}</TableHead>
                    <TableHead>{t('ui:platform.col.type', '类型')}</TableHead>
                    <TableHead className="text-right">{t('ui:platform.col.action', '操作')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredRows.map((r) => (
                    <TableRow key={r.id} data-testid={`tenant-row-${r.slug}`}>
                      <TableCell className="font-medium">{localName(r)}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">{r.slug}</TableCell>
                      <TableCell className="text-xs">{r.region}</TableCell>
                      <TableCell>
                        {r.status === 'active' ? (
                          <Badge
                            variant="outline"
                            className="text-xs font-normal border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          >
                            {t('ui:platform.statusActive', '启用')}
                          </Badge>
                        ) : (
                          <Badge variant="destructive" className="text-xs font-normal">
                            {t('ui:settings.statusDisabled', '已停用')}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        {!r.admins?.length ? (
                          <span className="text-muted-foreground text-xs">{t('ui:platform.notSet', '未设置')}</span>
                        ) : (
                          <div className="space-y-0.5">
                            {r.admins.map((a) => (
                              <div key={a.accountId} className="text-xs">
                                <span className="font-medium">{localName(a) || a.displayName || t('ui:platform.unnamed', '未命名')}</span>
                                {a.identifier && (
                                  <span className="ml-1.5 text-muted-foreground font-mono">{a.identifier}</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {r.isSystem ? (
                          <Badge variant="secondary" className="text-xs">{t('ui:platform.system', '系统')}</Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">{t('ui:platform.normal', '业务')}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={() => openEdit(r)}
                            disabled={r.isSystem}
                          >
                            {t('ui:platform.edit', '编辑')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs gap-1"
                            onClick={() => setComplianceTenant(r)}
                          >
                            <ShieldCheck className="size-3.5 text-primary" />
                            {t('ui:platform.security', '安全合规')}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 租户合规配置弹窗 */}
      <Dialog
        open={!!complianceTenant}
        onOpenChange={(open) => !open && setComplianceTenant(null)}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t('ui:platform.complianceTitle', '租户安全合规策略')} ·{' '}
              {complianceTenant ? localName(complianceTenant) : ''}
            </DialogTitle>
            <DialogDescription>{t('ui:platform.complianceDesc', '为此租户单独配置安全合规等级与会话/MFA 策略')}</DialogDescription>
          </DialogHeader>
          {complianceTenant && (
            <ComplianceEditor
              key={complianceTenant.id}
              hidePlatformOnly
              load={() => apiGet<ComplianceView>(`/tenants/${complianceTenant.id}/compliance`)}
              save={(payload) => apiPut(`/tenants/${complianceTenant.id}/compliance`, payload)}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* 创建租户弹窗 */}
      <Dialog open={createOpen} onOpenChange={(o) => { if (!saving) setCreateOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:platform.createTitle', '新建业务租户')}</DialogTitle>
            <DialogDescription>{t('ui:platform.createDesc', '创建独立数据隔离的业务租户并指定初始管理员')}</DialogDescription>
          </DialogHeader>
          <ModalAlert message={createError} onClose={() => setCreateError(null)} />
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-1.5">
              <Label>{t('ui:platform.tenantName', '租户名称')}</Label>
              <MultiLangInput
                value={nameI18n}
                onChange={setNameI18n}
                placeholder={t('ui:platform.tenantNamePlaceholder', '输入租户名称')}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Slug</Label>
                <Input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder={t('ui:platform.slugPlaceholder', '如 acme-corp')}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('ui:platform.col.region', '区域')}</Label>
                <select
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                >
                  <option value="cn">中国大陆 (cn)</option>
                  <option value="intl">国际区域 (intl)</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:platform.initialAdmin', '初始管理员')}</Label>
              <AccountMultiSelect accounts={accounts} value={adminIds} onChange={setAdminIds} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} disabled={saving}>
                {t('common:cancel', '取消')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('ui:platform.createConfirm', '确认创建')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 编辑租户弹窗 */}
      <Dialog open={editOpen} onOpenChange={(o) => { if (!saving) setEditOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:platform.editTitle', '编辑租户')}</DialogTitle>
          </DialogHeader>
          <ModalAlert message={editError} onClose={() => setEditError(null)} />
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div className="space-y-1.5">
              <Label>{t('ui:platform.tenantName', '租户名称')}</Label>
              <MultiLangInput
                value={editNameI18n}
                onChange={setEditNameI18n}
                placeholder={t('ui:platform.tenantNamePlaceholder', '输入租户名称')}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Slug</Label>
              <Input value={editSlug} disabled className="bg-muted font-mono text-xs" />
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:platform.logo', 'Logo URL')}</Label>
              <Input
                value={editLogo}
                onChange={(e) => setEditLogo(e.target.value)}
                placeholder="https://... 或 stor_..."
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:platform.col.status', '状态')}</Label>
              <select
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as 'active' | 'disabled')}
              >
                <option value="active">{t('ui:platform.statusActive', '启用')}</option>
                <option value="disabled">{t('ui:settings.statusDisabled', '停用')}</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:platform.initialAdmin', '租户管理员')}</Label>
              <AccountMultiSelect
                accounts={accounts}
                value={editAdminIds}
                onChange={setEditAdminIds}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditOpen(false)} disabled={saving}>
                {t('common:cancel', '取消')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('common:save', '保存')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default PlatformTenantsPage;
