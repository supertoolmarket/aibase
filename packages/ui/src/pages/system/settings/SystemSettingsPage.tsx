import { canOperateInstance, validateLoginIdentifier } from '@supertoolmarket/admin-common';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  KeyRound,
  Eye,
  EyeOff,
  Rocket,
  ShieldCheck,
  CheckCircle2,
  Loader2,
  Sparkles,
  AlertTriangle,
  AlertCircle,
} from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../../../http/client.js';
import { Button } from '../../../components/ui/button.js';
import { Input } from '../../../components/ui/input.js';
import { Label } from '../../../components/ui/label.js';
import { Switch } from '../../../components/ui/switch.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card.js';
import { Alert, AlertDescription, AlertTitle } from '../../../components/ui/alert.js';
import { Skeleton } from '../../../components/ui/skeleton.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog.js';
import { ComplianceEditor, type ComplianceView } from '../../../components/compliance/ComplianceEditor.js';
import { useAuthStore } from '../../../stores/auth.store.js';

interface LoginMethods {
  phone: boolean;
  email: boolean;
  username: boolean;
}

interface UpgradeResult {
  upgraded: boolean;
  restartRequired: boolean;
  operatorIdentifier: string;
  operatorAccountId: string;
}

export function SystemSettingsPage() {
  const { t } = useTranslation();
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const isSingle = deploymentMode === 'singleTenant';
  const currentTenant = useAuthStore(s => s.currentTenant);
  const tenantIsSuperAdmin = useAuthStore(s => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore(s => s.passwordResetRequired);
  const canManageInstance = isSingle && canOperateInstance({
    deploymentMode, hasTenantContext: Boolean(currentTenant),
    isSystemTenant: Boolean(currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem)),
    isTenantSuperAdmin: tenantIsSuperAdmin, passwordResetRequired,
  });
  const [downloadLimit, setDownloadLimit] = useState(30);
  const [savingLimit, setSavingLimit] = useState(false);

  const [loginMethods, setLoginMethods] = useState<LoginMethods>({
    phone: true,
    email: true,
    username: false,
  });
  const [allowRegister, setAllowRegister] = useState<boolean>(false);
  const [loginMethodsLoading, setLoginMethodsLoading] = useState(true);
  const loginSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [operatorIdentifier, setOperatorIdentifier] = useState('');
  const [operatorPassword, setOperatorPassword] = useState('');
  const [operatorPassword2, setOperatorPassword2] = useState('');
  const [showOperatorPassword, setShowOperatorPassword] = useState(false);
  const [showOperatorPassword2, setShowOperatorPassword2] = useState(false);
  const [operatorDisplayName, setOperatorDisplayName] = useState('');
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [upgradeResult, setUpgradeResult] = useState<UpgradeResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function loadLoginMethods() {
    try {
      const r = await apiGet<{ loginMethods: LoginMethods; allowRegister?: boolean; storageSecurity?: { downloadRateLimit: number } }>('/platform-settings');
      if (r?.loginMethods) setLoginMethods(r.loginMethods);
      if (r?.storageSecurity) setDownloadLimit(r.storageSecurity.downloadRateLimit);
      if (typeof r?.allowRegister === 'boolean') setAllowRegister(r.allowRegister);
    } catch {
      /* ignore */
    } finally {
      setLoginMethodsLoading(false);
    }
  }

  function toggleLoginMethod(key: keyof LoginMethods) {
    setLoginMethods((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (loginSaveTimer.current) clearTimeout(loginSaveTimer.current);
      loginSaveTimer.current = setTimeout(() => {
        apiPut('/platform-settings', { loginMethods: next })
          .then(() => {
            toast.success(t('common:success.updated'));
            void useAuthStore.getState().reloadContext();
          })
          .catch((e) => toast.error((e as Error).message));
      }, 300);
      return next;
    });
  }

  function toggleAllowRegister(next: boolean) {
    setAllowRegister(next);
    apiPut('/platform-settings', { allowRegister: next })
      .then(() => {
        toast.success(t('common:success.updated'));
        void useAuthStore.getState().reloadContext();
      })
      .catch((e) => {
        setAllowRegister(!next);
        toast.error((e as Error).message);
      });
  }

  function doUpgrade(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setUpgradeError(null);
    if (!operatorIdentifier.trim()) {
      const msg = t('ui:systemSettings.operatorRequired');
      setUpgradeError(msg);
      toast.error(msg);
      return;
    }
    const parsed = validateLoginIdentifier(operatorIdentifier, loginMethods);
    if (!parsed.ok) {
      setUpgradeError(parsed.message);
      toast.error(parsed.message);
      return;
    }
    if (operatorPassword.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(operatorPassword)) {
      const msg = t('ui:setup.errAdminPwdPolicy');
      setUpgradeError(msg);
      toast.error(msg);
      return;
    }
    if (operatorPassword !== operatorPassword2) {
      const msg = t('ui:systemSettings.passwordMismatch');
      setUpgradeError(msg);
      toast.error(msg);
      return;
    }
    setConfirmOpen(true);
  }

  async function runUpgrade() {
    setUpgrading(true);
    setUpgradeError(null);
    try {
      const r = await apiPost<UpgradeResult>('/platform-settings/upgrade', {
        operatorIdentifier,
        operatorPassword,
        operatorDisplayName: operatorDisplayName.trim() || undefined,
      });
      setUpgradeResult(r);
      setConfirmOpen(false);
      await useAuthStore.getState().reloadContext();
      toast.success(t('ui:systemSettings.upgradeDone'));
    } catch (err) {
      const msg = (err as Error).message;
      setUpgradeError(msg);
      toast.error(msg);
    } finally {
      setUpgrading(false);
    }
  }

  useEffect(() => {
    void loadLoginMethods();
    return () => {
      if (loginSaveTimer.current) clearTimeout(loginSaveTimer.current);
    };
  }, []);

  const activeLoginMethodsCount = Object.values(loginMethods).filter(Boolean).length;
  const operatorMethodsLabel = [loginMethods.phone && t('ui:login.phone'), loginMethods.email && t('ui:login.email'), loginMethods.username && t('ui:login.username')].filter(Boolean).join(' / ');
  const operatorExamples = [loginMethods.phone && '13800000000', loginMethods.email && 'admin@example.com', loginMethods.username && 'admin2'].filter(Boolean).join(' / ');

  return (
    <div className="flex flex-1 flex-col gap-6 p-6 md:p-8 overflow-y-auto max-w-7xl mx-auto w-full">
      {/* 安全合规等级 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            {t('ui:systemSettings.complianceTitle')}
          </CardTitle>
          <CardDescription className="text-xs">
            {t('ui:systemSettings.complianceDesc')}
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

      {/* 登录方式 */}
      {canManageInstance && (
        <Card className="rounded-xl border bg-card shadow-xs">
          <CardHeader className="pb-3 border-b">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              {t('ui:systemSettings.loginMethodsTitle')}
            </CardTitle>
            <CardDescription className="text-xs">
              {t('ui:systemSettings.loginMethodsDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6 pt-5 space-y-4">
            {loginMethodsLoading ? (
              <Skeleton className="h-24 w-full rounded-lg" />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {[
                  { key: 'phone' as const, label: t('ui:platform.loginPhone') },
                  { key: 'email' as const, label: t('ui:platform.loginEmail') },
                  { key: 'username' as const, label: t('ui:platform.loginUsername') },
                ].map(({ key, label }) => {
                  const isChecked = loginMethods[key];
                  const isOnlyOneActive = activeLoginMethodsCount === 1 && isChecked;
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between rounded-lg border p-3.5 bg-card hover:bg-muted/15 transition-colors"
                    >
                      <Label
                        htmlFor={`sys-login-${key}`}
                        className="text-sm font-medium cursor-pointer"
                      >
                        {label}
                      </Label>
                      <Switch
                        id={`sys-login-${key}`}
                        checked={isChecked}
                        onCheckedChange={() => toggleLoginMethod(key)}
                        disabled={isOnlyOneActive}
                      />
                    </div>
                  );
                })}
              </div>
            )}
            {!loginMethodsLoading && (
              <div className="flex items-center justify-between rounded-lg border p-3.5 bg-card hover:bg-muted/15 transition-colors">
                <div className="space-y-0.5 pr-4">
                  <Label htmlFor="sys-allow-register" className="text-sm font-medium cursor-pointer">
                    {t('ui:platform.allowRegisterLabel', '开放自助注册')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'ui:platform.allowRegisterDesc',
                      '关闭后登录页隐藏注册入口并禁用自主注册（OA/内部系统推荐保持关闭，由管理员统一开号）',
                    )}
                  </p>
                </div>
                <Switch
                  id="sys-allow-register"
                  checked={allowRegister}
                  onCheckedChange={toggleAllowRegister}
                />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {canManageInstance && (
        <>
          <Card className="rounded-xl border bg-card shadow-xs">
            <CardHeader><CardTitle className="text-sm">存储安全与防泄密</CardTitle><CardDescription>全实例单用户下载次数限制，0 表示不限流。</CardDescription></CardHeader>
            <CardContent className="flex items-end gap-3">
              <div className="space-y-2"><Label htmlFor="instance-download-limit">下载频次上限（次/分钟）</Label><Input id="instance-download-limit" type="number" min={0} max={10000} value={downloadLimit} onChange={e => setDownloadLimit(Number(e.target.value))}/></div>
              <Button disabled={savingLimit || loginMethodsLoading || !Number.isInteger(downloadLimit) || downloadLimit < 0 || downloadLimit > 10000} onClick={async () => {setSavingLimit(true);try {await apiPut('/platform-settings/storage-security', {downloadRateLimit: downloadLimit});toast.success('已保存');}catch(e){toast.error((e as Error).message);}finally{setSavingLimit(false);}}}>保存</Button>
            </CardContent>
          </Card>
        </>
      )}

      {/* 升级多租户（单租户模式可见；升级成功后保留结果卡片展示） */}
      {(canManageInstance || upgradeResult) && (
        <Card className="rounded-xl border bg-card shadow-xs">
          <CardHeader className="pb-3 border-b">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Rocket className="size-4 text-primary" />
              {t('ui:systemSettings.upgradeTitle')}
            </CardTitle>
            <CardDescription className="text-xs">
              {t('ui:systemSettings.upgradeDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6 pt-5 space-y-6">
            {isSingle && upgradeError && !confirmOpen && (
              <Alert variant="destructive" className="py-2.5 text-xs">
                <AlertCircle className="size-4" />
                <AlertDescription>{upgradeError}</AlertDescription>
              </Alert>
            )}

            {canManageInstance && (
              <form onSubmit={doUpgrade} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-identifier">
                    {t('ui:systemSettings.operatorLabel')} ({operatorMethodsLabel})
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input
                    id="op-identifier"
                    name="upgrade-login-identifier"
                    value={operatorIdentifier}
                    onChange={(e) => setOperatorIdentifier(e.target.value)}
                    placeholder={operatorExamples}
                    maxLength={254}
                    autoComplete="section-upgrade username"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-name">{t('ui:systemSettings.displayNameLabel')}</Label>
                  <Input
                    id="op-name"
                    name="upgrade-display-full-name"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    value={operatorDisplayName}
                    onChange={(e) => setOperatorDisplayName(e.target.value)}
                    placeholder={t('ui:systemSettings.displayNamePlaceholder')}
                    autoComplete="section-upgrade name"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-password">
                    {t('ui:systemSettings.passwordLabel')}
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <div className="relative">
                  <Input
                    id="op-password"
                    type={showOperatorPassword ? 'text' : 'password'}
                    name="upgrade-new-password"
                    className="pr-10"
                    value={operatorPassword}
                    onChange={(e) => setOperatorPassword(e.target.value)}
                    autoComplete="section-upgrade new-password"
                    placeholder="••••••••"
                    required
                  />
                    <button type="button" aria-label={showOperatorPassword ? t('ui:systemSettings.hidePassword', '隐藏密码') : t('ui:systemSettings.showPassword', '显示密码')} aria-pressed={showOperatorPassword} aria-controls="op-password" onClick={() => setShowOperatorPassword(v => !v)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors">
                      {showOperatorPassword ? <EyeOff className="size-4"/> : <Eye className="size-4"/>}
                    </button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-password2">
                    {t('ui:systemSettings.passwordConfirm')}
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <div className="relative">
                  <Input
                    id="op-password2"
                    type={showOperatorPassword2 ? 'text' : 'password'}
                    name="upgrade-confirm-new-password"
                    className="pr-10"
                    value={operatorPassword2}
                    onChange={(e) => setOperatorPassword2(e.target.value)}
                    autoComplete="section-upgrade new-password"
                    placeholder="••••••••"
                    required
                  />
                    <button type="button" aria-label={showOperatorPassword2 ? t('ui:systemSettings.hidePassword', '隐藏密码') : t('ui:systemSettings.showPassword', '显示密码')} aria-pressed={showOperatorPassword2} aria-controls="op-password2" onClick={() => setShowOperatorPassword2(v => !v)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors">
                      {showOperatorPassword2 ? <EyeOff className="size-4"/> : <Eye className="size-4"/>}
                    </button>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex items-center gap-3">
                <Button type="submit" variant="outline" disabled={upgrading || loginMethodsLoading}>
                  {upgrading ? (
                    <>
                      <Loader2 className="mr-1.5 size-4 animate-spin" />
                      {t('ui:systemSettings.upgrading')}
                    </>
                  ) : (
                    <>
                      <Sparkles className="mr-1.5 size-4" />
                      {t('ui:systemSettings.upgradeBtn')}
                    </>
                  )}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t('ui:systemSettings.upgradeConfirmEntryHint')}
                </span>
              </div>
              </form>
            )}

            {upgradeResult && (
              <Alert className="border-emerald-500/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                <AlertTitle className="text-sm font-semibold">
                  {t('ui:systemSettings.upgradeDone')}
                </AlertTitle>
                <AlertDescription className="text-xs space-y-2 mt-2 leading-relaxed">
                  <div className="rounded-md bg-background/60 p-2.5 font-mono text-xs border border-border/50">
                    {t('ui:systemSettings.upgradeOperatorCreated', {
                      identifier: upgradeResult.operatorIdentifier,
                    })}
                  </div>
                  <p className="font-medium">{t('ui:systemSettings.upgradeEffectiveHint')}</p>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      {/* 升级前差异确认弹窗（遵循系统铁律 4：弹窗内嵌 Alert 报错） */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!upgrading) {
            setConfirmOpen(open);
            setUpgradeError(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="size-4 text-amber-500" />
              {t('ui:systemSettings.upgradeConfirmTitle')}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {t('ui:systemSettings.upgradeConfirmIntro')}
            </DialogDescription>
          </DialogHeader>

          {upgradeError && (
            <Alert variant="destructive" className="py-2.5 text-xs">
              <AlertCircle className="size-4" />
              <AlertDescription>{upgradeError}</AlertDescription>
            </Alert>
          )}

          <ul className="space-y-2 text-xs leading-relaxed text-muted-foreground list-disc pl-5">
            <li>{t('ui:systemSettings.upgradeConfirmItemMode')}</li>
            <li>
              {t('ui:systemSettings.upgradeConfirmItemOperator', {
                identifier: operatorIdentifier.trim() || '—',
              })}
            </li>
            <li>{t('ui:systemSettings.upgradeConfirmItemMenus')}</li>
            <li>{t('ui:systemSettings.upgradeConfirmItemRelogin')}</li>
            <li>{t('ui:systemSettings.upgradeConfirmItemIrreversible')}</li>
          </ul>

          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
            {t('ui:systemSettings.upgradeConfirmHint')}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={upgrading}>
              {t('ui:systemSettings.upgradeConfirmCancel')}
            </Button>
            <Button onClick={() => void runUpgrade()} disabled={upgrading}>
              {upgrading ? (
                <>
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                  {t('ui:systemSettings.upgrading')}
                </>
              ) : (
                <>
                  <Rocket className="mr-1.5 size-4" />
                  {t('ui:systemSettings.upgradeConfirmOk')}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
export default SystemSettingsPage;
