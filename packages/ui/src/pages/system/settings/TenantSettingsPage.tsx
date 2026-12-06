import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Building2,
  Users,
  Shield,
  ShieldCheck,
  UserCheck,
  Globe,
  Copy,
  Check,
  Edit3,
  ExternalLink,
  Layers,
  Cpu,
  Database,
  Sparkles,
  RefreshCw,
  Loader2,
  ArrowRight,
  Server,
  Lock,
  Clock,
  Fingerprint,
  AlertCircle,
  Info,
  Upload,
  Trash2,
} from 'lucide-react';
import { apiGet, apiPatch, apiPut } from '../../../http/client.js';
import { spaNavigate } from '../../../router/spaNavigate.js';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../../../components/ui/card.js';
import { Badge } from '../../../components/ui/badge.js';
import { Button } from '../../../components/ui/button.js';
import { Input } from '../../../components/ui/input.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../components/ui/tabs.js';
import { Skeleton } from '../../../components/ui/skeleton.js';
import { Alert, AlertDescription } from '../../../components/ui/alert.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog.js';
import { Label } from '../../../components/ui/label.js';
import { ComplianceEditor, type ComplianceView } from '../../../components/compliance/ComplianceEditor.js';
import {
  MultiLangInput,
  type MultiLangValue,
  toI18nName,
  fromI18nName,
} from '../../../components/common/MultiLangInput.js';
import { ModalAlert } from '../../../components/common/ModalAlert.js';
import { useLocalName } from '../../../lib/local-name.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { cn } from '../../../lib/utils.js';

interface AdminInfo {
  accountId: string;
  id: string;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
  displayName: string | null;
  identifier: string | null;
}

interface TenantDetail {
  id: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  slug: string;
  region: string;
  status: string;
  logo?: string | null;
  isSystem?: boolean;
  createdAt?: string;
  updatedAt?: string;
  admins?: AdminInfo[];
  stats?: {
    memberCount: number;
    deptCount: number;
    roleCount: number;
  };
}

export interface TenantSettingsData {
  id: string;
  name: string;
  slug: string;
  logo?: string;
  brandTitle?: string | null;
  region: string;
  securityPolicy: {
    policyVersion: number;
    passwordMinLength: number;
    passwordRequireComplexity: boolean;
    sessionIdleTimeoutMinutes: number;
  };
}

export function TenantSettingsPage() {
  const { t } = useTranslation();
  const localName = useLocalName();
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const permissions = useAuthStore((s) => s.permissions);
  const roles = useAuthStore((s) => s.roles);
  const isSuperAdmin = roles.some((r) => r.isSuperAdmin || r.code === 'admin');
  const hasWritePermission =
    isSuperAdmin || permissions.includes('*') || permissions.includes('sys:tenant:manage');
  const isSingle = deploymentMode === 'singleTenant';

  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 编辑弹窗
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState<MultiLangValue>({ default: '', zh: '', en: '', ja: '' });
  const [editBrandTitle, setEditBrandTitle] = useState('');
  const [editLogo, setEditLogo] = useState('');
  const [currentBrandTitle, setCurrentBrandTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // 密码复杂度与会话策略基线（兼容 /tenants/current/settings）
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policySaved, setPolicySaved] = useState(false);
  const [policyValues, setPolicyValues] = useState({
    passwordMinLength: 8,
    passwordRequireComplexity: true,
    sessionIdleTimeoutMinutes: 30,
    policyVersion: 1,
  });

  async function loadTenant(silent = false) {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const data = await apiGet<TenantDetail>('/tenants/current');
      setTenant(data);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  async function loadSecurityPolicy() {
    setPolicyLoading(true);
    try {
      const res = await apiGet<TenantSettingsData>('/tenants/current/settings');
      if (res?.brandTitle !== undefined) {
        setCurrentBrandTitle(res.brandTitle || '');
      }
      if (res?.securityPolicy) {
        setPolicyValues({
          passwordMinLength: res.securityPolicy.passwordMinLength ?? 8,
          passwordRequireComplexity: res.securityPolicy.passwordRequireComplexity ?? true,
          sessionIdleTimeoutMinutes: res.securityPolicy.sessionIdleTimeoutMinutes ?? 30,
          policyVersion: res.securityPolicy.policyVersion ?? 1,
        });
      }
    } catch {
      // ignore if user doesn't have settings perm
    } finally {
      setPolicyLoading(false);
    }
  }

  useEffect(() => {
    void loadTenant();
    void loadSecurityPolicy();
  }, []);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasWritePermission) return;
    setPolicyError(null);
    setPolicySaved(false);
    setPolicySaving(true);
    try {
      const updated = await apiPut<TenantSettingsData>('/tenants/current/settings', {
        securityPolicy: {
          passwordMinLength: Number(policyValues.passwordMinLength),
          passwordRequireComplexity: policyValues.passwordRequireComplexity,
          sessionIdleTimeoutMinutes: Number(policyValues.sessionIdleTimeoutMinutes),
        },
      });
      if (updated?.securityPolicy) {
        setPolicyValues({
          passwordMinLength: updated.securityPolicy.passwordMinLength ?? 8,
          passwordRequireComplexity: updated.securityPolicy.passwordRequireComplexity ?? true,
          sessionIdleTimeoutMinutes: updated.securityPolicy.sessionIdleTimeoutMinutes ?? 30,
          policyVersion: updated.securityPolicy.policyVersion ?? policyValues.policyVersion,
        });
      }
      setPolicySaved(true);
      setTimeout(() => setPolicySaved(false), 3000);
    } catch (err: any) {
      setPolicyError(err?.message);
    } finally {
      setPolicySaving(false);
    }
  };

  const copyToClipboard = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(t('ui:settings.copied'));
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      toast.error('Copy failed');
    }
  };

  const handleOpenEdit = () => {
    const current = tenant!;
    setEditError(null);
    setEditName(fromI18nName(current.i18n_name, current.name));
    setEditBrandTitle(currentBrandTitle);
    setEditLogo(current.logo || '');
    setEditOpen(true);
  };

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditError(null);

    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
    if (!allowed.includes(file.type)) {
      setEditError('仅支持 PNG、JPG、WebP 或 SVG 格式的图片');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setEditError('Logo 图片大小不能超过 2MB');
      return;
    }

    try {
      if (file.type === 'image/svg+xml') {
        if (file.size > 64 * 1024) {
          setEditError('SVG Logo 大小不能超过 64KB');
          return;
        }
        const reader = new FileReader();
        const dataUrl = await new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        setEditLogo(dataUrl);
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('图片解析失败'));
          el.src = objectUrl;
        });
        const maxDim = 128;
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('浏览器不支持画布压缩');
        ctx.drawImage(img, 0, 0, w, h);
        setEditLogo(canvas.toDataURL('image/png'));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (err: any) {
      setEditError(err?.message || 'Logo 上传处理失败');
    }
  };

  const handleSaveEdit = async () => {
    if (!editName.default.trim()) {
      setEditError(t('ui:settings.nameRequired'));
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const payload = {
        name: editName.default.trim(),
        i18n_name: toI18nName(editName),
        logo: editLogo.trim(),
      };
      await apiPatch('/tenants/current', payload);
      if (hasWritePermission) {
        const updatedSettings = await apiPut<TenantSettingsData>('/tenants/current/settings', {
          brandTitle: editBrandTitle.trim(),
          logo: editLogo.trim(),
        });
        setCurrentBrandTitle(updatedSettings?.brandTitle || '');
      }
      toast.success(t('ui:settings.saved'));
      setEditOpen(false);
      await loadTenant(true);
      await useAuthStore.getState().reloadContext();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (loading && !tenant) {
    return (
      <div className="h-full overflow-y-auto p-6 md:p-8">
        <div className="max-w-7xl mx-auto w-full space-y-6">
          <Skeleton className="h-8 w-48 rounded-lg" />
          <Skeleton className="h-36 w-full rounded-xl" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (!tenant) {
    return (
      <div className="flex flex-1 items-center justify-center p-12 text-muted-foreground">
        {t('ui:settings.loadFailed')}
      </div>
    );
  }

  const primaryName = localName(tenant);
  const initials = (tenant.slug || tenant.name || 'T').slice(0, 2).toUpperCase();
  const isTenantActive = tenant.status === 'active';

  return (
    <div className="h-full overflow-y-auto p-6 md:p-8">
      <div className="max-w-7xl mx-auto w-full space-y-6">
        {/* 顶部标题区 */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="relative flex size-2.5">
                <span className="absolute inline-flex h-full w-full rounded-full opacity-75 bg-emerald-400" />
                <span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" />
              </span>
              <h1 className="text-xl font-bold tracking-tight text-foreground">
                {t('ui:settings.title')}
              </h1>
              <Badge variant="outline" className="text-xs font-normal text-muted-foreground border-border/60">
                {isSingle ? t('ui:settings.singleTenantMode') : t('ui:settings.multiTenantMode')}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('ui:settings.desc')}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs rounded-lg gap-1.5"
              onClick={() => void loadTenant(true)}
              disabled={refreshing}
            >
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              {refreshing ? t('common:loading') : t('common:refresh')}
            </Button>

            {hasWritePermission && (
              <Button
                size="sm"
                className="h-8 text-xs rounded-lg gap-1.5 shadow-xs"
                onClick={handleOpenEdit}
              >
                <Edit3 className="size-3.5" />
                {t('ui:settings.editTenant')}
              </Button>
            )}
          </div>
        </div>

        {/* 租户档案 Hero 名片 */}
        <Card className="rounded-xl border border-border/80 bg-card p-6 shadow-xs relative">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              {tenant.logo ? (
                <img
                  src={tenant.logo}
                  alt={primaryName}
                  className="size-16 rounded-xl object-cover border border-border shadow-xs shrink-0"
                />
              ) : (
                <div className="size-16 rounded-xl bg-gradient-to-br from-primary/15 via-primary/5 to-transparent border border-primary/20 flex items-center justify-center font-bold text-2xl text-primary shadow-xs shrink-0">
                  {initials}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-bold tracking-tight text-foreground">
                    {primaryName}
                  </h2>
                  {tenant.isSystem && (
                    <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-400 text-xs gap-1">
                      <Sparkles className="size-3" />
                      {t('ui:settings.systemTenant')}
                    </Badge>
                  )}
                  <Badge
                    className={cn(
                      'font-normal text-xs gap-1.5 border',
                      isTenantActive
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-700/60'
                        : 'bg-muted text-muted-foreground border-border',
                    )}
                  >
                    <span className={cn('size-1.5 rounded-full', isTenantActive ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground')} />
                    {isTenantActive ? t('ui:settings.statusActive') : t('ui:settings.statusDisabled')}
                  </Badge>
                  <Badge variant="outline" className="font-normal text-xs text-muted-foreground gap-1 border-border/70">
                    <Globe className="size-3 text-muted-foreground/80" />
                    {tenant.region === 'cn' ? t('ui:settings.regionCn') : t('ui:settings.regionIntl')}
                  </Badge>
                </div>

                {tenant.i18n_name && Object.keys(tenant.i18n_name).length > 0 && (
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    {Object.entries(tenant.i18n_name).map(([k, val]) => (
                      <span key={k} className="inline-flex items-center gap-1">
                        <span className="uppercase text-[10px] font-semibold text-muted-foreground/60">{k}:</span>
                        <span>{val}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 快捷标识芯片 */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 rounded-lg bg-muted/40 border border-border/60 px-3 py-1.5">
                <Fingerprint className="size-3.5 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">{t('ui:settings.tenantId')}:</span>
                <code className="font-mono text-xs font-semibold text-foreground">{tenant.id}</code>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => void copyToClipboard(tenant.id, 'id')}
                  title={t('ui:settings.copied')}
                >
                  {copiedKey === 'id' ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                </Button>
              </div>

              <div className="flex items-center gap-2 rounded-lg bg-muted/40 border border-border/60 px-3 py-1.5">
                <span className="text-xs text-muted-foreground">{t('ui:settings.slug')}:</span>
                <code className="font-mono text-xs font-semibold text-foreground">{tenant.slug}</code>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => void copyToClipboard(tenant.slug, 'slug')}
                  title={t('ui:settings.copied')}
                >
                  {copiedKey === 'slug' ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* 4 维关键指标卡片 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="rounded-xl border border-border/80 bg-card p-4 shadow-xs hover:border-primary/40 transition-colors group">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('ui:settings.metricMembers')}</span>
              <div className="flex size-7 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
                <Users className="size-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold tracking-tight text-foreground">
                {tenant.stats?.memberCount ?? 1}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t('ui:settings.metricMembersHint')}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border/40">
              <button
                type="button"
                onClick={() => spaNavigate('/system/members')}
                className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
              >
                <span>{t('ui:settings.viewMembers')}</span>
                <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>
          </Card>

          <Card className="rounded-xl border border-border/80 bg-card p-4 shadow-xs hover:border-primary/40 transition-colors group">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('ui:settings.metricDepts')}</span>
              <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <Building2 className="size-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold tracking-tight text-foreground">
                {tenant.stats?.deptCount ?? 0}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t('ui:settings.metricDeptsHint')}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border/40">
              <button
                type="button"
                onClick={() => spaNavigate('/org/departments')}
                className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
              >
                <span>{t('ui:settings.viewDepts')}</span>
                <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>
          </Card>

          <Card className="rounded-xl border border-border/80 bg-card p-4 shadow-xs hover:border-primary/40 transition-colors group">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('ui:settings.metricRoles')}</span>
              <div className="flex size-7 items-center justify-center rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400">
                <Shield className="size-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold tracking-tight text-foreground">
                {tenant.stats?.roleCount ?? 1}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t('ui:settings.metricRolesHint')}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border/40">
              <button
                type="button"
                onClick={() => spaNavigate('/system/roles')}
                className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
              >
                <span>{t('ui:settings.viewRoles')}</span>
                <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>
          </Card>

          <Card className="rounded-xl border border-border/80 bg-card p-4 shadow-xs hover:border-primary/40 transition-colors group">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('ui:settings.metricAdmins')}</span>
              <div className="flex size-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                <UserCheck className="size-4" />
              </div>
            </div>
            <div className="mt-3">
              <div className="text-2xl font-bold tracking-tight text-foreground">
                {tenant.admins?.length ?? 1}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground truncate">
                {tenant.admins?.[0]
                  ? (localName(tenant.admins[0]) || tenant.admins[0].displayName || tenant.admins[0].identifier || 'Admin')
                  : 'Admin'}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border/40">
              <span className="text-xs text-muted-foreground/80 flex items-center gap-1">
                <ShieldCheck className="size-3 text-amber-500" />
                <span>{t('ui:settings.metricAdminsHint')}</span>
              </span>
            </div>
          </Card>
        </div>

        {/* 结构化 Tabs 详情面板 */}
        <Tabs defaultValue="overview" className="w-full space-y-4">
          <TabsList className="bg-muted/50 p-1 rounded-lg">
            <TabsTrigger value="overview" className="rounded-md text-xs">
              {t('ui:settings.tabOverview')}
            </TabsTrigger>
            <TabsTrigger value="compliance" className="rounded-md text-xs">
              {t('ui:settings.tabCompliance')}
            </TabsTrigger>
            <TabsTrigger value="env" className="rounded-md text-xs">
              {t('ui:settings.tabEnv')}
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: 组织概况与基础档案 */}
          <TabsContent value="overview" className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Card className="lg:col-span-2 rounded-xl border border-border/80 bg-card shadow-xs">
                <CardHeader className="pb-3 border-b border-border/40">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Building2 className="size-4 text-primary" />
                    {t('ui:settings.basicInfo')}
                  </CardTitle>
                  <CardDescription className="text-xs">
                    {t('ui:settings.basicProfileDesc')}
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="divide-y divide-border/30 text-xs">
                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.tenantName')}</span>
                      <span className="font-semibold text-foreground text-sm">{primaryName}</span>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.slug')}</span>
                      <span className="font-mono font-medium text-foreground">{tenant.slug}</span>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.tenantId')}</span>
                      <span className="font-mono text-muted-foreground">{tenant.id}</span>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.region')}</span>
                      <span className="font-medium text-foreground">
                        {tenant.region === 'cn' ? t('ui:settings.regionCn') : t('ui:settings.regionIntl')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.status')}</span>
                      <Badge
                        className={cn(
                          'font-normal text-xs border',
                          isTenantActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-400'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {isTenantActive ? t('ui:settings.statusActive') : t('ui:settings.statusDisabled')}
                      </Badge>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.createdAt')}</span>
                      <span className="text-muted-foreground">
                        {tenant.createdAt ? new Date(tenant.createdAt).toLocaleString() : '—'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between px-6 py-3.5 hover:bg-muted/20 transition-colors">
                      <span className="text-muted-foreground font-medium">{t('ui:settings.updatedAt')}</span>
                      <span className="text-muted-foreground">
                        {tenant.updatedAt ? new Date(tenant.updatedAt).toLocaleString() : '—'}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-6">
                <Card className="rounded-xl border border-border/80 bg-card shadow-xs">
                  <CardHeader className="pb-3 border-b border-border/40">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <UserCheck className="size-4 text-amber-500" />
                      {t('ui:settings.adminsTitle')}
                    </CardTitle>
                    <CardDescription className="text-xs">
                      {t('ui:settings.adminsDesc')}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-4 space-y-3">
                    {tenant.admins && tenant.admins.length > 0 ? (
                      tenant.admins.map((admin) => {
                        const adminName =
                          localName(admin) ||
                          admin.displayName ||
                          admin.name ||
                          admin.identifier ||
                          'Admin';
                        return (
                          <div
                            key={admin.id || admin.accountId || admin.identifier}
                            className="flex items-center justify-between p-2.5 rounded-lg border border-border/50 bg-muted/20 hover:bg-muted/40 transition-colors"
                          >
                            <div className="flex items-center gap-3">
                              <div className="size-8 rounded-full bg-primary/10 text-primary font-semibold text-xs flex items-center justify-center">
                                {adminName.slice(0, 2).toUpperCase()}
                              </div>
                              <div>
                                <div className="text-xs font-semibold text-foreground">
                                  {adminName}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  {admin.identifier || '—'}
                                </div>
                              </div>
                            </div>
                            <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-300 dark:border-amber-800">
                              {t('ui:settings.metricAdmins')}
                            </Badge>
                          </div>
                        );
                      })
                    ) : (
                      <div className="text-xs text-muted-foreground text-center py-4">
                        {t('ui:settings.noAdmins')}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className="rounded-xl border border-border/80 bg-card shadow-xs">
                  <CardHeader className="pb-3 border-b border-border/40">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <ExternalLink className="size-4 text-primary" />
                      {t('ui:settings.quickLinks')}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 space-y-2">
                    <Button
                      variant="ghost"
                      className="w-full justify-between h-9 text-xs rounded-lg hover:bg-muted font-normal"
                      onClick={() => spaNavigate('/system/settings/system')}
                    >
                      <span>{t('ui:menu.system-settings')}</span>
                      <ArrowRight className="size-3.5 text-muted-foreground" />
                    </Button>
                    <Button
                      variant="ghost"
                      className="w-full justify-between h-9 text-xs rounded-lg hover:bg-muted font-normal"
                      onClick={() => spaNavigate('/system/roles')}
                    >
                      <span>{t('ui:settings.viewRoles')}</span>
                      <ArrowRight className="size-3.5 text-muted-foreground" />
                    </Button>
                    <Button
                      variant="ghost"
                      className="w-full justify-between h-9 text-xs rounded-lg hover:bg-muted font-normal"
                      onClick={() => spaNavigate('/system/members')}
                    >
                      <span>{t('ui:settings.viewMembers')}</span>
                      <ArrowRight className="size-3.5 text-muted-foreground" />
                    </Button>
                  </CardContent>
                </Card>
              </div>
            </div>
          </TabsContent>

          {/* Tab 2: 安全合规策略 + 密码复杂度基线 */}
          <TabsContent value="compliance" className="space-y-4">
            <Card className="rounded-xl border border-border/80 bg-card shadow-xs">
              <CardHeader className="pb-3 border-b border-border/40">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <ShieldCheck className="size-4 text-primary" />
                  {t('ui:settings.tabCompliance')}
                </CardTitle>
                <CardDescription className="text-xs">
                  {t('ui:settings.complianceDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="p-6 pt-5">
                <ComplianceEditor
                  load={() => apiGet<ComplianceView>('/tenants/current/compliance')}
                  save={(payload) => apiPut('/tenants/current/compliance', payload)}
                  hidePlatformOnly
                />
              </CardContent>
            </Card>

            {/* 密码复杂度与安全基线卡片（保留 Admin 2 既有双版本密码策略控制） */}
            <form onSubmit={handleSavePolicy}>
              <Card className="rounded-xl border border-border/80 bg-card shadow-xs">
                <CardHeader className="pb-3 border-b border-border/40">
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle className="text-sm font-semibold flex items-center gap-2">
                        <Lock className="size-4 text-primary" />
                        <span>密码基线与强制版本控制</span>
                      </CardTitle>
                      <CardDescription className="text-xs mt-1">
                        控制密码最小长度、复杂度规则；调整密码基线将自动递增策略版本号。
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className="text-xs font-mono">
                      策略版本: v{policyValues.policyVersion}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="p-6 pt-5 space-y-4">
                  {!hasWritePermission && (
                    <div className="flex items-center gap-2 p-3 text-xs rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                      <Info className="h-4 w-4 shrink-0" />
                      <span>当前账号仅持有查看权限，密码基线设置处于只读状态。</span>
                    </div>
                  )}

                  <ModalAlert message={policyError} onClose={() => setPolicyError(null)} />

                  {policySaved && (
                    <div className="flex items-center gap-2 p-3 text-xs rounded-lg border border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400">
                      <Check className="h-4 w-4 shrink-0" />
                      <span>密码与安全基线策略已保存并即时生效。</span>
                    </div>
                  )}

                  {policyLoading ? (
                    <Skeleton className="h-24 w-full rounded-lg" />
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="passwordMinLength" className="flex items-center gap-1.5 text-xs">
                            <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>密码最小长度 (基线下限 8 位) *</span>
                          </Label>
                          <Input
                            id="passwordMinLength"
                            type="number"
                            min={8}
                            max={32}
                            value={policyValues.passwordMinLength}
                            onChange={(e) => {
                              setPolicyError(null);
                              setPolicyValues((prev) => ({
                                ...prev,
                                passwordMinLength: parseInt(e.target.value, 10) || 8,
                              }));
                            }}
                            disabled={!hasWritePermission || policySaving}
                            required
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="idleTimeout" className="flex items-center gap-1.5 text-xs">
                            <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>空闲超时兜底 (当合规策略未覆盖时)</span>
                          </Label>
                          <select
                            id="idleTimeout"
                            value={policyValues.sessionIdleTimeoutMinutes}
                            onChange={(e) => {
                              setPolicyError(null);
                              setPolicyValues((prev) => ({
                                ...prev,
                                sessionIdleTimeoutMinutes: parseInt(e.target.value, 10),
                              }));
                            }}
                            disabled={!hasWritePermission || policySaving}
                            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <option value={15}>15 分钟 (高安全金融级)</option>
                            <option value={30}>30 分钟 (平台推荐标准)</option>
                            <option value={120}>2 小时 (宽松开发环境)</option>
                            <option value={0}>永不空闲超时 (仅受 7 天物理绝对过期约束)</option>
                          </select>
                        </div>
                      </div>

                      <div className="pt-1">
                        <label className="flex items-center gap-2 cursor-pointer text-sm">
                          <input
                            type="checkbox"
                            checked={policyValues.passwordRequireComplexity}
                            onChange={(e) => {
                              setPolicyError(null);
                              setPolicyValues((prev) => ({
                                ...prev,
                                passwordRequireComplexity: e.target.checked,
                              }));
                            }}
                            disabled={!hasWritePermission || policySaving}
                            className="rounded border-input text-primary focus:ring-primary h-4 w-4"
                          />
                          <span className="font-medium text-foreground">强制要求密码包含字母与数字混合复杂度</span>
                        </label>
                        <p className="text-xs text-muted-foreground ml-6 mt-0.5">
                          勾选后，员工修改密码或入职时必须提供符合复杂度规则的密码。
                        </p>
                      </div>
                    </>
                  )}
                </CardContent>
                {hasWritePermission && (
                  <CardFooter className="flex justify-end pt-2 pb-4 border-t border-border/40">
                    <Button type="submit" size="sm" disabled={policySaving || policyLoading}>
                      {policySaving ? (
                        <>
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          正在保存...
                        </>
                      ) : (
                        '保存密码基线'
                      )}
                    </Button>
                  </CardFooter>
                )}
              </Card>
            </form>
          </TabsContent>

          {/* Tab 3: 运行环境与技术架构 */}
          <TabsContent value="env" className="space-y-4">
            <Card className="rounded-xl border border-border/80 bg-card shadow-xs">
              <CardHeader className="pb-3 border-b border-border/40">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Server className="size-4 text-primary" />
                  {t('ui:settings.tabEnv')}
                </CardTitle>
                <CardDescription className="text-xs">
                  {t('ui:settings.runtimeDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="divide-y divide-border/30 text-xs">
                  <div className="flex items-center justify-between px-6 py-4 hover:bg-muted/20 transition-colors">
                    <div className="flex items-center gap-3">
                      <Layers className="size-4 text-muted-foreground" />
                      <div>
                        <div className="font-semibold text-foreground">{t('ui:settings.envArchitecture')}</div>
                        <div className="text-[11px] text-muted-foreground">{t('ui:settings.envArchitectureSub')}</div>
                      </div>
                    </div>
                    <Badge variant="secondary" className="font-normal text-xs">
                      {isSingle ? t('ui:settings.singleTenantMode') : t('ui:settings.multiTenantMode')}
                    </Badge>
                  </div>

                  <div className="flex items-center justify-between px-6 py-4 hover:bg-muted/20 transition-colors">
                    <div className="flex items-center gap-3">
                      <Lock className="size-4 text-muted-foreground" />
                      <div>
                        <div className="font-semibold text-foreground">{t('ui:settings.envIsolation')}</div>
                        <div className="text-[11px] text-muted-foreground">{t('ui:settings.envRlsSub')}</div>
                      </div>
                    </div>
                    <span className="font-mono text-muted-foreground">{t('ui:settings.envRls')}</span>
                  </div>

                  <div className="flex items-center justify-between px-6 py-4 hover:bg-muted/20 transition-colors">
                    <div className="flex items-center gap-3">
                      <Cpu className="size-4 text-muted-foreground" />
                      <div>
                        <div className="font-semibold text-foreground">{t('ui:settings.envEngine')}</div>
                        <div className="text-[11px] text-muted-foreground">{t('ui:settings.envEngineSub')}</div>
                      </div>
                    </div>
                    <span className="font-mono text-muted-foreground">@stm/bpmn-engine-nest</span>
                  </div>

                  <div className="flex items-center justify-between px-6 py-4 hover:bg-muted/20 transition-colors">
                    <div className="flex items-center gap-3">
                      <Clock className="size-4 text-muted-foreground" />
                      <div>
                        <div className="font-semibold text-foreground">{t('ui:settings.envScheduler')}</div>
                        <div className="text-[11px] text-muted-foreground">{t('ui:settings.envSchedulerSub')}</div>
                      </div>
                    </div>
                    <span className="font-mono text-muted-foreground">@stm/pg-scheduler</span>
                  </div>

                  <div className="flex items-center justify-between px-6 py-4 hover:bg-muted/20 transition-colors">
                    <div className="flex items-center gap-3">
                      <Database className="size-4 text-muted-foreground" />
                      <div>
                        <div className="font-semibold text-foreground">{t('ui:settings.envStorage')}</div>
                        <div className="text-[11px] text-muted-foreground">{t('ui:settings.envStorageSub')}</div>
                      </div>
                    </div>
                    <span className="font-mono text-muted-foreground">S3-Compatible Object Store</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* 编辑租户信息弹窗 */}
        <Dialog
          open={editOpen}
          onOpenChange={(o) => {
            if (!saving) {
              setEditOpen(o);
              setEditError(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base flex items-center gap-2">
                <Edit3 className="size-4 text-primary" />
                {t('ui:settings.editTenant')}
              </DialogTitle>
              <DialogDescription className="text-xs">
                {t('ui:settings.editDesc')}
              </DialogDescription>
            </DialogHeader>

            {editError && (
              <Alert variant="destructive" className="py-2.5 text-xs">
                <AlertCircle className="size-4" />
                <AlertDescription>{editError}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="tenant-name" className="text-xs">
                  {t('ui:settings.tenantName')}
                  <span className="text-destructive ml-0.5">*</span>
                </Label>
                <MultiLangInput
                  value={editName}
                  onChange={setEditName}
                  placeholder={t('ui:settings.editNamePlaceholder')}
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">{t('ui:settings.slug')}</Label>
                <div className="px-3 py-2 rounded-md bg-muted/50 border border-border/60 text-xs font-mono text-muted-foreground">
                  {tenant.slug}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t('ui:settings.slugImmutableHint')}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="tenant-brand-title" className="text-xs">工作台品牌标题（侧边栏与浏览器标签）</Label>
                <Input
                  id="tenant-brand-title"
                  value={editBrandTitle}
                  onChange={(e) => setEditBrandTitle(e.target.value)}
                  placeholder="留空则默认显示 智搭 AIBase"
                  maxLength={80}
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">企业 Logo</Label>
                <div className="flex items-center gap-3">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted/40 overflow-hidden">
                    {editLogo ? (
                      <img src={editLogo} alt="Logo 预览" className="size-full object-cover" />
                    ) : (
                      <Building2 className="size-5 text-muted-foreground" />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium shadow-xs hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors">
                      <Upload className="size-3.5" />
                      <span>{editLogo ? '更换图片' : '上传 Logo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        className="hidden"
                        onChange={(e) => void handleLogoFileChange(e)}
                      />
                    </label>
                    {editLogo && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => setEditLogo('')}
                      >
                        <Trash2 className="size-3.5 mr-1" />
                        恢复默认
                      </Button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  支持 PNG、JPG、WebP、SVG（自动压缩为轻量内联图标，无需额外认证即可随工作台加载）。
                </p>
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditOpen(false)}
                disabled={saving}
              >
                {t('common:cancel')}
              </Button>
              <Button
                size="sm"
                onClick={() => void handleSaveEdit()}
                disabled={saving}
              >
                {saving ? (
                  <>
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    {t('common:loading')}
                  </>
                ) : (
                  t('ui:settings.save')
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
export default TenantSettingsPage;
