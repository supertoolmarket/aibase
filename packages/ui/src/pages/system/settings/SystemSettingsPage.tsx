import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  KeyRound,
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

/**
 * 系统设置：
 * - 当前租户安全合规等级（Basic / Standard / Strict）
 * - 单租户模式下：平台登录方式下发开关、单租户升级多租户向导
 */
export function SystemSettingsPage() {
  const { t } = useTranslation();
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const isSingle = deploymentMode === 'singleTenant';

  // ── 登录方式 ──
  const [loginMethods, setLoginMethods] = useState<LoginMethods>({
    phone: true,
    email: true,
    username: false,
  });
  const [allowRegister, setAllowRegister] = useState<boolean>(false);
  const [loginMethodsLoading, setLoginMethodsLoading] = useState(true);
  const loginSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // ── 升级多租户 ──
  const [operatorIdentifier, setOperatorIdentifier] = useState('');
  const [operatorPassword, setOperatorPassword] = useState('');
  const [operatorPassword2, setOperatorPassword2] = useState('');
  const [operatorDisplayName, setOperatorDisplayName] = useState('');
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [upgradeResult, setUpgradeResult] = useState<UpgradeResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function loadLoginMethods() {
    try {
      const r = await apiGet<{ loginMethods: LoginMethods; allowRegister?: boolean }>('/platform-settings');
      if (r?.loginMethods) setLoginMethods(r.loginMethods);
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
    if (operatorPassword.length < 8) {
      const msg = t('ui:systemSettings.passwordTooShort');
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
        operatorIdentifier: operatorIdentifier.trim(),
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
      {isSingle && (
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

      {/* 升级多租户（单租户模式可见；升级成功后保留结果卡片展示） */}
      {(isSingle || upgradeResult) && (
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

            {isSingle && (
              <form onSubmit={doUpgrade} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-identifier">
                    {t('ui:systemSettings.operatorLabel')}
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input
                    id="op-identifier"
                    value={operatorIdentifier}
                    onChange={(e) => setOperatorIdentifier(e.target.value)}
                    placeholder={t('ui:systemSettings.operatorPlaceholder')}
                    autoComplete="off"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-name">{t('ui:systemSettings.displayNameLabel')}</Label>
                  <Input
                    id="op-name"
                    value={operatorDisplayName}
                    onChange={(e) => setOperatorDisplayName(e.target.value)}
                    placeholder={t('ui:systemSettings.displayNamePlaceholder')}
                    autoComplete="off"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-password">
                    {t('ui:systemSettings.passwordLabel')}
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input
                    id="op-password"
                    type="password"
                    value={operatorPassword}
                    onChange={(e) => setOperatorPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-password2">
                    {t('ui:systemSettings.passwordConfirm')}
                    <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  <Input
                    id="op-password2"
                    type="password"
                    value={operatorPassword2}
                    onChange={(e) => setOperatorPassword2(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    required
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center gap-3">
                <Button type="submit" variant="outline" disabled={upgrading}>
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
