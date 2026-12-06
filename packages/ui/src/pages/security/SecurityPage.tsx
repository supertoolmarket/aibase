import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FolderTree,
  KeyRound,
  Layers,
  Lock,
  Radio,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiGet, apiPost } from '../../http/client.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../components/ui/tooltip.js';
import { ModalAlert } from '../../components/common/ModalAlert.js';
import { permLabel, permModuleLabel } from '../../lib/permission-labels.js';
import { useLocalName } from '../../lib/local-name.js';
import { spaNavigate } from '../../router/spaNavigate.js';

interface PermPoint {
  id: string;
  code: string;
  type: 'menu' | 'operation' | 'field';
  label: string;
  module: string;
  moduleName: string;
  fieldMode: string | null;
}

interface MfaStatus {
  enabled: boolean;
}

interface ComplianceStatus {
  tier: string;
  singleOperatorWarning?: boolean;
}

interface SudoStatus {
  active: boolean;
  expiresAt?: string | null;
  remainingSeconds?: number;
  tenantId?: string | null;
  pending?: { requestId: string; submittedAt: string } | null;
  approvalRequired?: boolean;
}

interface SudoPendingRequest {
  id: string;
  accountId: string;
  targetTenantId: string;
  targetTenantName?: string;
  approvalInstId?: string | null;
  reason: string;
  status: string;
  createdAt: string;
  isSelf: boolean;
}

export function formatSudoCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface MfaSetupData {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
}

interface ModuleGroup {
  module: string;
  moduleName: string;
  menus: PermPoint[];
  operations: PermPoint[];
  fields: PermPoint[];
  totalCount: number;
}

const FIELD_MODE_CONFIG: Record<string, { labelKey: string; defaultLabel: string; className: string }> = {
  editable: {
    labelKey: 'ui:security.fieldModeEditable',
    defaultLabel: '可编辑',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  readonly: {
    labelKey: 'ui:security.fieldModeReadonly',
    defaultLabel: '只读',
    className: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
  },
  masked: {
    labelKey: 'ui:security.fieldModeMasked',
    defaultLabel: '脱敏',
    className: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  },
  hidden: {
    labelKey: 'ui:security.fieldModeHidden',
    defaultLabel: '隐藏',
    className: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
  },
};

export const SecurityPage: React.FC = () => {
  const { t } = useTranslation();
  const ln = useLocalName();
  const { account, member, currentTenant, roles, isPlatformOperator } = useAuthStore();

  const initialTab = useMemo(() => {
    return new URLSearchParams(window.location.search).get('tab') === 'permissions'
      ? 'permissions'
      : 'overview';
  }, []);

  const [activeTab, setActiveTab] = useState<'overview' | 'permissions'>(initialTab);
  const [mfaStatus, setMfaStatus] = useState<MfaStatus | null>(null);
  const [complianceStatus, setComplianceStatus] = useState<ComplianceStatus | null>(null);
  const [sudoAvailable, setSudoAvailable] = useState(false);
  const [sudoStatus, setSudoStatus] = useState<SudoStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const [perms, setPerms] = useState<PermPoint[]>([]);
  const [permsLoading, setPermsLoading] = useState(true);

  // MFA 绑定弹窗状态
  const [setupData, setSetupData] = useState<MfaSetupData | null>(null);
  const [showSetupDialog, setShowSetupDialog] = useState(false);
  const [enableCode, setEnableCode] = useState('');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // MFA 解绑弹窗状态
  const [showDisableDialog, setShowDisableDialog] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [disableError, setDisableError] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);

  // Sudo 提权与互审状态
  const [showSudoDialog, setShowSudoDialog] = useState(false);
  const [sudoReason, setSudoReason] = useState('');
  const [sudoError, setSudoError] = useState<string | null>(null);
  const [sudoSubmitting, setSudoSubmitting] = useState(false);
  const [sudoCountdown, setSudoCountdown] = useState<number | null>(null);
  const [pendingRequests, setPendingRequests] = useState<SudoPendingRequest[]>([]);
  const [rejectTarget, setRejectTarget] = useState<SudoPendingRequest | null>(null);
  const [rejectComment, setRejectComment] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);

  // 权限树筛选与折叠状态
  const [searchKeyword, setSearchKeyword] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'menu' | 'operation' | 'field'>('all');
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const isAdmin = useMemo(
    () =>
      isPlatformOperator ||
      roles.some((r) => r.code === 'superadmin' || r.code === 'platform_operator' || r.isSuperAdmin),
    [isPlatformOperator, roles],
  );
  const isBusinessTenant = Boolean(
    currentTenant?.id &&
      currentTenant.slug !== 'platform' &&
      (currentTenant as any).isSystem !== true,
  );
  const isNativeScopedPlatformOp = Boolean(
    isPlatformOperator && isBusinessTenant && sudoAvailable && !sudoStatus?.active,
  );

  const getModuleLabel = useCallback(
    (module: string, fallbackName: string) => {
      const key = permModuleLabel(module);
      return key ? t(key, { defaultValue: fallbackName }) : fallbackName;
    },
    [t],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setPermsLoading(true);
    try {
      const [mfaRes, compRes, sudoRes, reqsRes, permRes] = await Promise.all([
        apiGet<MfaStatus>('/auth/mfa/status').catch(() => ({ enabled: false })),
        apiGet<ComplianceStatus>('/compliance/status').catch(() => null),
        apiGet<SudoStatus>('/auth/sudo/status').catch(() => null),
        isPlatformOperator
          ? apiGet<SudoPendingRequest[]>('/auth/sudo/requests').catch(() => [])
          : Promise.resolve([]),
        apiGet<PermPoint[]>('/auth/my-permissions').catch(() => []),
      ]);
      setMfaStatus(mfaRes);
      setComplianceStatus(compRes);
      if (sudoRes) {
        setSudoAvailable(true);
        setSudoStatus(sudoRes);
        setSudoCountdown(
          sudoRes.active && typeof sudoRes.remainingSeconds === 'number'
            ? sudoRes.remainingSeconds
            : null,
        );
      } else {
        setSudoAvailable(false);
        setSudoStatus(null);
        setSudoCountdown(null);
      }
      setPendingRequests(Array.isArray(reqsRes) ? reqsRes : []);
      setPerms(Array.isArray(permRes) ? permRes : []);
    } finally {
      setLoading(false);
      setPermsLoading(false);
    }
  }, [isPlatformOperator]);

  useEffect(() => {
    void loadData();
    const onSudoChanged = () => void loadData();
    window.addEventListener('admin:sudo-changed', onSudoChanged);
    return () => window.removeEventListener('admin:sudo-changed', onSudoChanged);
  }, [loadData, currentTenant?.id]);

  useEffect(() => {
    if (!sudoStatus?.active) return;
    const timer = setInterval(() => {
      setSudoCountdown((prev) => {
        if (prev! <= 1) {
          void loadData();
          return 0;
        }
        return prev! - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [sudoStatus?.active, loadData]);

  // ── MFA 操作 ──
  const handleStartSetup = async () => {
    setSettingUp(true);
    setSetupError(null);
    try {
      const res = await apiPost<MfaSetupData>('/auth/mfa/setup');
      setSetupData(res);
      setEnableCode('');
      setShowSetupDialog(true);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      toast.error(msg);
    } finally {
      setSettingUp(false);
    }
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (enableCode.trim().length !== 6) {
      setSetupError(t('ui:security.enter6Digits', '请输入 6 位动态验证码'));
      return;
    }
    setEnabling(true);
    setSetupError(null);
    try {
      await apiPost('/auth/mfa/enable', { code: enableCode.trim() });
      toast.success(t('ui:security.mfaEnabledToast', '已开启双因素认证'));
      setShowSetupDialog(false);
      setSetupData(null);
      setEnableCode('');
      await loadData();
    } catch (err: unknown) {
      setSetupError((err as Error).message);
    } finally {
      setEnabling(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disableCode.trim().length !== 6) {
      setDisableError(t('ui:security.enter6Digits', '请输入 6 位动态验证码'));
      return;
    }
    setDisabling(true);
    setDisableError(null);
    try {
      await apiPost('/auth/mfa/disable', { code: disableCode.trim() });
      toast.success(t('ui:security.mfaDisabledToast', '已关闭双因素认证'));
      setShowDisableDialog(false);
      setDisableCode('');
      await loadData();
    } catch (err: unknown) {
      setDisableError((err as Error).message);
    } finally {
      setDisabling(false);
    }
  };

  // ── Sudo 操作 ──
  const notifySudoChanged = () => {
    window.dispatchEvent(new CustomEvent('admin:sudo-changed'));
  };

  const handleActivateSudo = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = sudoReason.trim();
    if (trimmed.length < 8) {
      setSudoError(t('ui:security.sudoReasonMinLen', '提权原因至少需要 8 个字符'));
      return;
    }
    setSudoSubmitting(true);
    setSudoError(null);
    try {
      const res = await apiPost<{ pending: boolean; requestId?: string }>('/auth/sudo/activate', {
        reason: trimmed,
      });
      if (res?.pending) {
        toast.info(t('ui:security.sudoPendingSubmitted', '已提交跨租户提权审批申请，等待其他平台运营审批'));
      } else {
        toast.success(t('ui:security.sudoElevatedToast', '已进入 Sudo 提权模式'));
      }
      setShowSudoDialog(false);
      setSudoReason('');
      notifySudoChanged();
      await loadData();
    } catch (err: unknown) {
      setSudoError((err as Error).message);
    } finally {
      setSudoSubmitting(false);
    }
  };

  const handleDeactivateSudo = async () => {
    try {
      await apiPost('/auth/sudo/deactivate');
      toast.info(t('ui:security.sudoDroppedToast', '已提前退出 Sudo 提权模式'));
      notifySudoChanged();
      await loadData();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    }
  };

  const handleDecideRequest = async (reqItem: SudoPendingRequest, approved: boolean, comment?: string) => {
    setDecidingId(reqItem.id);
    setRejectError(null);
    try {
      await apiPost(`/auth/sudo/requests/${reqItem.id}/decide`, {
        approved,
        comment: comment?.trim() || undefined,
      });
      toast.success(
        approved
          ? t('ui:security.sudoApproveSuccess', '已批准该跨租户提权申请')
          : t('ui:security.sudoRejectSuccess', '已驳回该跨租户提权申请'),
      );
      setRejectTarget(null);
      setRejectComment('');
      notifySudoChanged();
      await loadData();
    } catch (err: unknown) {
      const msg = (err as Error).message;
      if (!approved && rejectTarget) {
        setRejectError(msg);
      } else {
        toast.error(msg);
      }
    } finally {
      setDecidingId(null);
    }
  };

  const handleCopyText = (value: string, key: string) => {
    navigator.clipboard.writeText(value);
    if (key === 'secret') {
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 1800);
    } else {
      setCopiedCode(key);
      setTimeout(() => setCopiedCode(null), 1500);
    }
    toast.success(t('ui:common.copied', '已复制到剪贴板'));
  };

  // ── 权限统计与模块分组 ──
  const permStats = useMemo(() => {
    const menus = perms.filter((p) => p.type === 'menu').length;
    const ops = perms.filter((p) => p.type === 'operation').length;
    const fields = perms.filter((p) => p.type === 'field').length;
    return { total: perms.length, menus, ops, fields };
  }, [perms]);

  const filteredModules = useMemo<ModuleGroup[]>(() => {
    const kw = searchKeyword.trim().toLowerCase();
    const map = new Map<string, ModuleGroup>();

    for (const p of perms) {
      if (typeFilter !== 'all' && p.type !== typeFilter) continue;

      const modKey = p.module || 'general';
      const modTitle = getModuleLabel(modKey, p.moduleName || modKey);
      const permTitle = t(permLabel(p.code), { defaultValue: p.label });

      if (kw) {
        const hay = `${p.code} ${p.label} ${permTitle} ${modKey} ${modTitle}`.toLowerCase();
        if (!hay.includes(kw)) continue;
      }

      if (!map.has(modKey)) {
        map.set(modKey, {
          module: modKey,
          moduleName: modTitle,
          menus: [],
          operations: [],
          fields: [],
          totalCount: 0,
        });
      }
      const grp = map.get(modKey)!;
      if (p.type === 'menu') grp.menus.push(p);
      else if (p.type === 'operation') grp.operations.push(p);
      else grp.fields.push(p);
      grp.totalCount += 1;
    }

    return Array.from(map.values());
  }, [perms, searchKeyword, typeFilter, getModuleLabel, t]);

  const toggleModuleCollapse = (mod: string) => {
    setCollapsedModules((prev) => {
      const next = new Set(prev);
      if (next.has(mod)) next.delete(mod);
      else next.add(mod);
      return next;
    });
  };

  const expandAllModules = () => setCollapsedModules(new Set());
  const collapseAllModules = () => {
    setCollapsedModules(new Set(filteredModules.map((g) => g.module)));
  };

  const memberDisplayName = member
    ? ln(member) || member.name || member.nickname || account?.displayName || '—'
    : account?.displayName || '—';

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-6 max-w-6xl mx-auto p-6" data-testid="security-page">
        {/* 页头 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <ShieldCheck className="w-5 h-5" />
              </div>
              {t('ui:security.title', '个人安全与权限中心')}
            </h1>
            <p className="text-sm text-muted-foreground mt-1.5">
              {t(
                'ui:security.subtitle',
                '管理双因素认证（MFA）、在线会话安全，并实时审计当前租户下获得的权限清单',
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => spaNavigate('/system/sessions')}
              data-testid="security-goto-sessions"
            >
              <Radio className="w-4 h-4 mr-1.5" />
              {t('ui:security.viewSessions', '在线会话治理')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
              {t('ui:common.refresh', '刷新')}
            </Button>
          </div>
        </div>

        {/* 唯一平台运营官合规提醒 */}
        {complianceStatus?.singleOperatorWarning && (
          <Alert variant="warning">
            <ShieldAlert className="h-4 w-4" />
            <AlertTitle>{t('ui:security.complianceWarningTitle', '安全基线提示')}</AlertTitle>
            <AlertDescription>
              {t(
                'ui:security.singleOperatorWarningDesc',
                '当前仅 1 名平台运营官，建议至少配置 2 名平台运营官以满足双人互审与职责分离要求。',
              )}
            </AlertDescription>
          </Alert>
        )}

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as 'overview' | 'permissions')}
          className="space-y-4"
        >
          <TabsList className="grid w-full sm:w-auto sm:inline-grid grid-cols-2">
            <TabsTrigger value="overview" className="gap-1.5" data-testid="security-tab-overview">
              <Shield className="w-4 h-4" />
              {t('ui:security.tabOverview', '账号安全与认证')}
            </TabsTrigger>
            <TabsTrigger value="permissions" className="gap-1.5" data-testid="security-tab-permissions">
              <FolderTree className="w-4 h-4" />
              {t('ui:security.tabPermissions', '我的权限树')}
              {!permsLoading && (
                <Badge variant="secondary" className="ml-1 text-[10px] px-1.5 py-0 h-4">
                  {permStats.total}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: 安全概览 */}
          <TabsContent value="overview" className="space-y-5 mt-0">
            {/* 身份摘要横幅 */}
            <Card className="bg-gradient-to-br from-card to-muted/20 border-border/80">
              <CardContent className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="h-11 w-11 rounded-full bg-primary/10 text-primary flex items-center justify-center font-semibold text-base shrink-0">
                    {memberDisplayName.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-base truncate">{memberDisplayName}</span>
                      {member?.username && (
                        <span className="text-xs text-muted-foreground font-mono">
                          @{member.username}
                        </span>
                      )}
                      {isPlatformOperator && (
                        <Badge className="text-[10px] bg-violet-600 hover:bg-violet-600 text-white">
                          {t('ui:security.platformOperatorBadge', '平台运营官')}
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap text-xs text-muted-foreground">
                      <span>{t('ui:security.currentTenantLabel', '当前租户')}:</span>
                      <Badge variant="outline" className="text-[11px] font-normal">
                        {currentTenant ? ln(currentTenant) : '—'}
                      </Badge>
                      {roles.length > 0 && (
                        <>
                          <span className="mx-1">·</span>
                          <span>{t('ui:security.rolesLabel', '角色')}:</span>
                          {roles.map((r) => (
                            <Badge key={r.id} variant="secondary" className="text-[11px] font-normal">
                              {ln(r) || r.name}
                            </Badge>
                          ))}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveTab('permissions')}
                  >
                    <FolderTree className="w-3.5 h-3.5 mr-1.5" />
                    {t('ui:security.inspectMyPerms', '查看权限树')} ({permStats.total})
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* 双因素认证（MFA） */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-5 h-5 text-primary" />
                    <CardTitle className="text-base">
                      {t('ui:security.mfaTitle', '双因素认证 (TOTP / Authenticator)')}
                    </CardTitle>
                  </div>
                  {loading ? (
                    <Skeleton className="h-5 w-16" />
                  ) : mfaStatus?.enabled ? (
                    <Badge
                      className="bg-emerald-600 hover:bg-emerald-600 text-white"
                      data-testid="mfa-status-enabled"
                    >
                      {t('ui:security.mfaEnabled', '已开启')}
                    </Badge>
                  ) : (
                    <Badge variant="secondary" data-testid="mfa-status-disabled">
                      {t('ui:security.mfaDisabled', '未开启')}
                    </Badge>
                  )}
                </div>
                <CardDescription>
                  {t(
                    'ui:security.mfaDesc',
                    '绑定 Google Authenticator、1Password 或微软验证器，登录时需额外输入 6 位动态验证码以保护账号安全。',
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex items-center justify-between gap-4 border-t pt-4">
                <div className="text-sm text-muted-foreground">
                  {mfaStatus?.enabled
                    ? t('ui:security.mfaActiveHint', '当前账号已受双因素动态口令保护。')
                    : t('ui:security.mfaInactiveHint', '建议所有管理员与运营人员开启双因素认证。')}
                </div>
                {!loading &&
                  (mfaStatus?.enabled ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDisableCode('');
                        setDisableError(null);
                        setShowDisableDialog(true);
                      }}
                      data-testid="mfa-disable-btn"
                    >
                      <ShieldOff className="w-4 h-4 mr-1.5" />
                      {t('ui:security.disableMfaBtn', '关闭 MFA')}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => void handleStartSetup()}
                      disabled={settingUp}
                      data-testid="mfa-enable-btn"
                    >
                      <ShieldCheck className="w-4 h-4 mr-1.5" />
                      {settingUp
                        ? t('ui:common.loading', '加载中...')
                        : t('ui:security.enableMfaBtn', '开启 MFA')}
                    </Button>
                  ))}
              </CardContent>
            </Card>

            {/* Sudo 提权保护（仅后端 M4-04 就绪且为平台运营官时展示） */}
            {isPlatformOperator && sudoAvailable && (
              <Card data-testid="sudo-card">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-5 h-5 text-amber-600" />
                      <CardTitle className="text-base">
                        {t('ui:security.sudoTitle', '跨租户 Sudo 临时提权')}
                      </CardTitle>
                    </div>
                    {sudoStatus?.active ? (
                      <Badge className="bg-amber-600 hover:bg-amber-600 text-white font-mono">
                        <Clock className="w-3 h-3 mr-1" />
                        {sudoCountdown !== null ? formatSudoCountdown(sudoCountdown) : t('ui:security.sudoActive', '提权中')}
                      </Badge>
                    ) : sudoStatus?.pending ? (
                      <Badge variant="secondary" className="bg-blue-500/15 text-blue-700 dark:text-blue-300">
                        {t('ui:security.sudoPendingBadge', '审批中')}
                      </Badge>
                    ) : (
                      <Badge variant="outline">{t('ui:security.sudoInactive', '未激活')}</Badge>
                    )}
                  </div>
                  <CardDescription>
                    {t(
                      'ui:security.sudoCardDesc',
                      '临时提升特权以进行跨租户合规排障，受租户隔离与不可篡改 Break-Glass 永久审计约束。',
                    )}
                  </CardDescription>
                </CardHeader>
                <CardContent className="border-t pt-4 space-y-4">
                  {sudoStatus?.active ? (
                    <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 font-semibold text-sm">
                            <KeyRound className="size-4 text-amber-600 dark:text-amber-400" />
                            <span>
                              {t('ui:security.sudoActive', '提权生效中')} ·{' '}
                              {currentTenant ? ln(currentTenant) : t('ui:common.tenant', '当前租户')}
                            </span>
                            {sudoCountdown !== null && (
                              <Badge variant="outline" className="font-mono text-xs border-amber-600/40">
                                {formatSudoCountdown(sudoCountdown)}
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {sudoStatus.expiresAt
                              ? `${t('ui:security.sudoExpiresAt', '有效期至')}: ${new Date(sudoStatus.expiresAt).toLocaleString()} `
                              : ''}
                            {t('ui:security.sudoTenantRestricted', '（已限定作用于当前租户，所有查看与操作均记入不可篡改审计日志）')}
                          </p>
                        </div>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => void handleDeactivateSudo()}
                          data-testid="sudo-deactivate-btn"
                        >
                          {t('ui:security.dropSudo', '立即退出')}
                        </Button>
                      </div>
                    </Alert>
                  ) : sudoStatus?.pending ? (
                    <Alert className="border-blue-500/40 bg-blue-500/10 text-blue-900 dark:text-blue-200">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 font-semibold text-sm">
                            <Clock className="size-4 text-blue-600 dark:text-blue-400" />
                            <span>{t('ui:security.sudoPendingTitle', '提权申请审批中')}</span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            申请单 {sudoStatus.pending.requestId} · 提交于{' '}
                            {new Date(sudoStatus.pending.submittedAt).toLocaleString()}；需另一名平台运营审批通过后自动生效。
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void loadData()}
                          data-testid="sudo-refresh-btn"
                        >
                          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                          {t('ui:common.refresh', '刷新状态')}
                        </Button>
                      </div>
                    </Alert>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-xs text-muted-foreground">
                          {sudoStatus?.approvalRequired
                            ? t(
                                'ui:security.sudoApprovalNotice',
                                '已开启「Sudo 提权需审批」，跨租户提权需经另一名平台运营双人互审通过后生效。',
                              )
                            : t('ui:security.sudoStandby', '当前处于常规态，跨租户访问业务租户需先激活 Sudo 提权。')}
                        </div>
                        {sudoStatus?.approvalRequired && (
                          <div className="text-[11px] text-amber-600 dark:text-amber-400">
                            遵循 SOC 2 职责分离（SoD 双人互审原则），申请人本人无法自审。
                          </div>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        data-testid="sudo-open-dialog-btn"
                        onClick={() => {
                          setSudoReason('');
                          setSudoError(null);
                          setShowSudoDialog(true);
                        }}
                      >
                        {sudoStatus?.approvalRequired
                          ? t('ui:security.requestSudoApproval', '申请 Sudo 提权 (需审批)')
                          : t('ui:security.enterSudo', '申请 Sudo 提权')}
                      </Button>
                    </div>
                  )}

                  {/* 待我审批的跨租户提权申请（双人互审面板） */}
                  {pendingRequests.length > 0 && (
                    <div className="pt-3 border-t space-y-2.5" data-testid="sudo-pending-requests-panel">
                      <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                        <UserCheck className="w-4 h-4 text-primary" />
                        <span>{t('ui:security.pendingSudoRequests', '待审批的跨租户提权申请')}</span>
                        <Badge variant="secondary" className="text-[10px]">
                          {pendingRequests.length}
                        </Badge>
                      </div>
                      <div className="space-y-2">
                        {pendingRequests.map((reqItem) => (
                          <div
                            key={reqItem.id}
                            data-testid={`sudo-request-row-${reqItem.id}`}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3 text-xs"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono font-semibold text-foreground">{reqItem.id}</span>
                                <Badge variant="outline" className="text-[10px]">
                                  目标租户：{reqItem.targetTenantName || reqItem.targetTenantId}
                                </Badge>
                                <span className="text-muted-foreground">
                                  申请人：{reqItem.accountId}
                                </span>
                              </div>
                              <div className="text-muted-foreground break-all">
                                原因：{reqItem.reason}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                提交时间：{new Date(reqItem.createdAt).toLocaleString()}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {reqItem.isSelf ? (
                                <Button size="sm" variant="outline" disabled className="text-xs h-7">
                                  需由另一名平台运营审批
                                </Button>
                              ) : reqItem.approvalInstId ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => spaNavigate('/bpm/todo')}
                                  data-testid={`sudo-goto-bpm-btn-${reqItem.id}`}
                                  className="text-xs h-7"
                                >
                                  前往审批中心处理
                                </Button>
                              ) : (
                                <>
                                  <Button
                                    size="sm"
                                    disabled={decidingId === reqItem.id}
                                    onClick={() => void handleDecideRequest(reqItem, true)}
                                    data-testid={`sudo-approve-btn-${reqItem.id}`}
                                    className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white"
                                  >
                                    批准提权
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="destructive"
                                    disabled={decidingId === reqItem.id}
                                    onClick={() => {
                                      setRejectTarget(reqItem);
                                      setRejectComment('');
                                      setRejectError(null);
                                    }}
                                    data-testid={`sudo-reject-btn-${reqItem.id}`}
                                    className="text-xs h-7"
                                  >
                                    驳回
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* Tab 2: 我的权限树 */}
          <TabsContent value="permissions" className="space-y-5 mt-0">
            {/* 超级管理员 / 平台运营官 / 原生隔离视角提示条 */}
            {isNativeScopedPlatformOp ? (
              <Alert className="border-sky-200 bg-sky-50/70 text-sky-900 dark:border-sky-800/70 dark:bg-sky-950/30 dark:text-sky-200">
                <ShieldCheck className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                <AlertTitle className="text-sm font-semibold">
                  {t('ui:security.nativeScopedTitle', '当前租户原生权限视角（未开启 Sudo 提权）')}
                </AlertTitle>
                <AlertDescription className="text-xs mt-0.5">
                  {t('ui:security.nativeScopedDesc', {
                    tenantName: currentTenant?.name || '当前租户',
                    defaultValue: `跨租户安全隔离生效中：下方仅展示您在「${currentTenant?.name || '当前租户'}」当前租户内通过原生角色实际持有的权限。如需临时排查或全量运维该租户，请先在「账号安全与认证」页签申请 Sudo 提权。`,
                  })}
                </AlertDescription>
              </Alert>
            ) : isPlatformOperator && isBusinessTenant && sudoStatus?.active ? (
              <Alert className="border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200">
                <Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle className="text-sm font-semibold">
                  {t('ui:security.sudoScopedTitle', 'Sudo 跨租户提权生效中（全量权限视角）')}
                </AlertTitle>
                <AlertDescription className="text-xs mt-0.5">
                  {t('ui:security.sudoScopedDesc', {
                    tenantName: currentTenant?.name || '当前租户',
                    defaultValue: `您当前已通过 Sudo 提权临时解锁「${currentTenant?.name || '当前租户'}」全量注册权限点，所有查看与操作均记入不可抵赖审计日志。`,
                  })}
                </AlertDescription>
              </Alert>
            ) : isAdmin && (
              <Alert className="border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200">
                <Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle className="text-sm font-semibold">
                  {t('ui:security.adminBypassTitle', '管理员全量权限视角')}
                </AlertTitle>
                <AlertDescription className="text-xs mt-0.5">
                  {isPlatformOperator
                    ? t(
                        'ui:security.platformOpPermNote',
                        '您当前拥有平台运营官身份，默认具备全平台与租户内所有注册权限点，可在下方按模块快速检索确认。',
                      )
                    : t(
                        'ui:security.superadminPermNote',
                        '您当前拥有系统超级管理员角色，默认具备当前租户内全量注册权限。',
                      )}
                </AlertDescription>
              </Alert>
            )}

            {/* KPI 汇总卡片 */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <div className="text-xs text-muted-foreground">
                      {t('ui:security.statTotalPerms', '已授权权限总数')}
                    </div>
                    <div className="text-2xl font-bold mt-1" data-testid="perm-stat-total">
                      {permsLoading ? '—' : permStats.total}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-primary/10 text-primary">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <div className="text-xs text-muted-foreground">
                      {t('ui:security.statMenuPerms', '可用页面入口')}
                    </div>
                    <div className="text-2xl font-bold mt-1" data-testid="perm-stat-menus">
                      {permsLoading ? '—' : permStats.menus}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
                    <Layers className="w-4 h-4" />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <div className="text-xs text-muted-foreground">
                      {t('ui:security.statOpPerms', '操作按钮权限')}
                    </div>
                    <div className="text-2xl font-bold mt-1" data-testid="perm-stat-ops">
                      {permsLoading ? '—' : permStats.ops}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Wrench className="w-4 h-4" />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4 flex items-center justify-between">
                  <div>
                    <div className="text-xs text-muted-foreground">
                      {t('ui:security.statFieldPerms', '字段控制规则')}
                    </div>
                    <div className="text-2xl font-bold mt-1" data-testid="perm-stat-fields">
                      {permsLoading ? '—' : permStats.fields}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-violet-500/10 text-violet-600 dark:text-violet-400">
                    <Eye className="w-4 h-4" />
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* 检索与过滤工具栏 */}
            <Card>
              <CardContent className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={searchKeyword}
                    onChange={(e) => setSearchKeyword(e.target.value)}
                    placeholder={t(
                      'ui:security.searchPermPlaceholder',
                      '搜索权限名称、权限标识（如 op:session:kick）或模块...',
                    )}
                    className="pl-9 pr-8 h-9"
                    data-testid="perm-search-input"
                  />
                  {searchKeyword && (
                    <button
                      type="button"
                      onClick={() => setSearchKeyword('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      aria-label={t('ui:common.clear', '清空')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      ['all', t('ui:common.all', '全部')],
                      ['menu', t('ui:security.typeMenu', '菜单')],
                      ['operation', t('ui:security.typeOperation', '操作')],
                      ['field', t('ui:security.typeField', '字段')],
                    ] as const
                  ).map(([val, label]) => (
                    <Button
                      key={val}
                      size="sm"
                      variant={typeFilter === val ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-xs"
                      onClick={() => setTypeFilter(val)}
                    >
                      {label}
                    </Button>
                  ))}

                  <div className="h-4 w-px bg-border mx-1 hidden sm:block" />

                  <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={expandAllModules}>
                    {t('ui:security.expandAll', '全部展开')}
                  </Button>
                  <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={collapseAllModules}>
                    {t('ui:security.collapseAll', '全部收起')}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* 按模块分组的权限列表 */}
            {permsLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
            ) : filteredModules.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-sm text-muted-foreground">
                  {searchKeyword || typeFilter !== 'all'
                    ? t('ui:security.noMatchingPerms', '未检索到符合条件的权限点')
                    : isNativeScopedPlatformOp
                      ? t('ui:security.noNativePermsInTenant', '当前租户下尚未分配任何原生权限点（未开启 Sudo 提权）')
                      : t('ui:security.noPermsAssigned', '当前租户下尚未分配任何权限点')}
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {filteredModules.map((group) => {
                  const isCollapsed = collapsedModules.has(group.module);
                  return (
                    <Card key={group.module} className="overflow-hidden">
                      <button
                        type="button"
                        onClick={() => toggleModuleCollapse(group.module)}
                        className="w-full px-4 py-3 flex items-center justify-between bg-muted/30 hover:bg-muted/50 transition-colors text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isCollapsed ? (
                            <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
                          )}
                          <span className="font-semibold text-sm">{group.moduleName}</span>
                          <span className="text-[11px] font-mono text-muted-foreground">
                            ({group.module})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {group.menus.length > 0 && (
                            <Badge variant="outline" className="text-[10px] font-normal">
                              {t('ui:security.typeMenu', '菜单')} {group.menus.length}
                            </Badge>
                          )}
                          {group.operations.length > 0 && (
                            <Badge variant="secondary" className="text-[10px] font-normal">
                              {t('ui:security.typeOperation', '操作')} {group.operations.length}
                            </Badge>
                          )}
                          {group.fields.length > 0 && (
                            <Badge variant="outline" className="text-[10px] font-normal">
                              {t('ui:security.typeField', '字段')} {group.fields.length}
                            </Badge>
                          )}
                        </div>
                      </button>

                      {!isCollapsed && (
                        <CardContent className="p-4 space-y-4 border-t">
                          {/* 菜单权限 */}
                          {group.menus.length > 0 && (
                            <div className="space-y-2">
                              <div className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5 text-sky-600" />
                                {t('ui:security.menuEntries', '页面与菜单入口')}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {group.menus.map((item) => {
                                  const displayTitle = t(permLabel(item.code), {
                                    defaultValue: item.label,
                                  });
                                  return (
                                    <Tooltip key={item.id}>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyText(item.code, item.code)}
                                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-sky-200 bg-sky-50/70 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200 text-xs hover:bg-sky-100/80 dark:hover:bg-sky-900/50 transition-colors"
                                        >
                                          <CheckCircle2 className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                                          <span>{displayTitle}</span>
                                          <span className="text-[10px] font-mono opacity-75">
                                            {item.code}
                                          </span>
                                          {copiedCode === item.code ? (
                                            <Check className="w-3 h-3 text-emerald-600" />
                                          ) : null}
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="top" className="text-xs">
                                        {t('ui:security.clickToCopyCode', '点击复制权限码')}: {item.code}
                                      </TooltipContent>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* 操作权限 */}
                          {group.operations.length > 0 && (
                            <div className="space-y-2">
                              <div className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                                <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                                {t('ui:security.operationPoints', '功能与按钮操作')}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {group.operations.map((item) => {
                                  const displayTitle = t(permLabel(item.code), {
                                    defaultValue: item.label,
                                  });
                                  return (
                                    <Tooltip key={item.id}>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyText(item.code, item.code)}
                                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 text-xs hover:bg-emerald-100/80 dark:hover:bg-emerald-900/50 transition-colors"
                                        >
                                          <span className="font-medium">{displayTitle}</span>
                                          <span className="text-[10px] font-mono opacity-75">
                                            {item.code}
                                          </span>
                                          {copiedCode === item.code ? (
                                            <Check className="w-3 h-3 text-emerald-600" />
                                          ) : null}
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="top" className="text-xs">
                                        {t('ui:security.clickToCopyCode', '点击复制权限码')}: {item.code}
                                      </TooltipContent>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* 字段权限 */}
                          {group.fields.length > 0 && (
                            <div className="space-y-2">
                              <div className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                                <EyeOff className="w-3.5 h-3.5 text-violet-600" />
                                {t('ui:security.fieldRules', '字段级数据可见性')}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {group.fields.map((item) => {
                                  const displayTitle = t(permLabel(item.code), {
                                    defaultValue: item.label,
                                  });
                                  const modeCfg =
                                    item.fieldMode && FIELD_MODE_CONFIG[item.fieldMode];
                                  return (
                                    <Tooltip key={item.id}>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyText(item.code, item.code)}
                                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-muted/40 text-foreground text-xs hover:bg-muted transition-colors"
                                        >
                                          <span>{displayTitle}</span>
                                          {modeCfg && (
                                            <span
                                              className={`px-1.5 py-0 rounded text-[10px] border ${modeCfg.className}`}
                                            >
                                              {t(modeCfg.labelKey, modeCfg.defaultLabel)}
                                            </span>
                                          )}
                                          <span className="text-[10px] font-mono text-muted-foreground">
                                            {item.code}
                                          </span>
                                          {copiedCode === item.code ? (
                                            <Check className="w-3 h-3 text-emerald-600" />
                                          ) : null}
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="top" className="text-xs">
                                        {t('ui:security.clickToCopyCode', '点击复制权限码')}: {item.code}
                                      </TooltipContent>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </CardContent>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>
        </Tabs>

        {/* 开启 MFA Dialog */}
        <Dialog open={showSetupDialog} onOpenChange={setShowSetupDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('ui:security.setupMfaDialogTitle', '开启双因素认证')}</DialogTitle>
              <DialogDescription>
                {t(
                  'ui:security.setupMfaDialogDesc',
                  '使用身份验证器扫描下方二维码（或手动输入密钥），再填写生成的 6 位动态验证码完成绑定。',
                )}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleEnable} className="space-y-4">
              <ModalAlert message={setupError} onClose={() => setSetupError(null)} />

              {setupData && (
                <div className="space-y-3">
                  <div className="flex justify-center p-3 rounded-lg border bg-white">
                    <img
                      src={setupData.qrDataUrl}
                      alt="MFA QR Code"
                      className="w-40 h-40 object-contain"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      {t('ui:security.manualSecretLabel', '手动绑定密钥 (Secret)')}
                    </Label>
                    <div className="flex items-center gap-2">
                      <Input
                        readOnly
                        value={setupData.secret}
                        className="font-mono text-xs h-8 bg-muted/50"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0"
                        onClick={() => handleCopyText(setupData.secret, 'secret')}
                      >
                        {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="mfa-enable-code">
                  {t('ui:security.totpCodeLabel', '6 位动态验证码')}
                </Label>
                <Input
                  id="mfa-enable-code"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={enableCode}
                  onChange={(e) => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="font-mono tracking-widest text-center text-base"
                  autoFocus
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowSetupDialog(false)}
                  disabled={enabling}
                >
                  {t('ui:common.cancel', '取消')}
                </Button>
                <Button type="submit" disabled={enabling}>
                  {enabling
                    ? t('ui:security.verifying', '验证中...')
                    : t('ui:security.confirmEnable', '确认开启')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* 关闭 MFA Dialog */}
        <Dialog open={showDisableDialog} onOpenChange={setShowDisableDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('ui:security.disableMfaDialogTitle', '关闭双因素认证')}</DialogTitle>
              <DialogDescription>
                {t(
                  'ui:security.disableMfaDialogDesc',
                  '关闭后账号将仅凭密码登录，安全防护等级会下降。请输入当前验证器中的 6 位动态验证码确认操作。',
                )}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleDisable} className="space-y-4">
              <ModalAlert message={disableError} onClose={() => setDisableError(null)} />

              <div className="space-y-1.5">
                <Label htmlFor="mfa-disable-code">
                  {t('ui:security.totpCodeLabel', '6 位动态验证码')}
                </Label>
                <Input
                  id="mfa-disable-code"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="font-mono tracking-widest text-center text-base"
                  autoFocus
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowDisableDialog(false)}
                  disabled={disabling}
                >
                  {t('ui:common.cancel', '取消')}
                </Button>
                <Button type="submit" variant="destructive" disabled={disabling}>
                  {disabling
                    ? t('ui:security.verifying', '处理中...')
                    : t('ui:security.confirmDisable', '确认关闭')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Sudo 提权申请 Dialog */}
        <Dialog open={showSudoDialog} onOpenChange={setShowSudoDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {sudoStatus?.approvalRequired
                  ? t('ui:security.requestSudoDialogTitle', '提交跨租户 Sudo 提权申请')
                  : t('ui:security.sudoDialogTitle', '申请 Sudo 临时提权')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'ui:security.sudoReasonDialogDesc',
                  '请填写本次跨租户提权的明确原因（至少 8 个字符），所有查看与操作均将记入不可篡改 Break-Glass 审计日志。',
                )}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleActivateSudo} className="space-y-4">
              <ModalAlert message={sudoError} onClose={() => setSudoError(null)} />

              <div className="space-y-1.5">
                <Label htmlFor="sudo-reason">{t('ui:security.sudoReasonLabel', '提权原因（必填，至少 8 字）')}</Label>
                <Input
                  id="sudo-reason"
                  placeholder="例如：协助 demo 租户排查审批流配置异常问题"
                  value={sudoReason}
                  onChange={(e) => setSudoReason(e.target.value)}
                  maxLength={500}
                  autoFocus
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowSudoDialog(false)}
                  disabled={sudoSubmitting}
                >
                  {t('ui:common.cancel', '取消')}
                </Button>
                <Button type="submit" disabled={sudoSubmitting}>
                  {sudoSubmitting
                    ? t('ui:common.submitting', '提交中...')
                    : sudoStatus?.approvalRequired
                      ? t('ui:security.submitSudoApproval', '提交审批申请')
                      : t('ui:security.confirmSudo', '确认提权')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Sudo 互审驳回 Dialog */}
        <Dialog open={Boolean(rejectTarget)} onOpenChange={(open) => !open && setRejectTarget(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('ui:security.rejectSudoDialogTitle', '驳回跨租户提权申请')}</DialogTitle>
              <DialogDescription>
                申请单 {rejectTarget?.id} · 目标租户：{rejectTarget?.targetTenantName || rejectTarget?.targetTenantId}
              </DialogDescription>
            </DialogHeader>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleDecideRequest(rejectTarget!, false, rejectComment);
              }}
              className="space-y-4"
            >
              <ModalAlert message={rejectError} onClose={() => setRejectError(null)} />

              <div className="space-y-1.5">
                <Label htmlFor="sudo-reject-comment">{t('ui:security.rejectCommentLabel', '驳回说明（可选）')}</Label>
                <Input
                  id="sudo-reject-comment"
                  placeholder="填写驳回原因..."
                  value={rejectComment}
                  onChange={(e) => setRejectComment(e.target.value)}
                  maxLength={500}
                  autoFocus
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRejectTarget(null)}
                  disabled={Boolean(decidingId)}
                >
                  {t('ui:common.cancel', '取消')}
                </Button>
                <Button type="submit" variant="destructive" disabled={Boolean(decidingId)}>
                  {decidingId ? '处理中...' : '确认驳回'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
};
