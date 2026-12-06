import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  ChevronRight,
  Mail,
} from 'lucide-react';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '../../components/ui/dialog.js';
import { CredentialUpgradeDialog } from './CredentialUpgradeDialog.js';
import {
  AuthPortalShell,
  AUTH_LABEL_CLASS,
  AUTH_INPUT_CLASS,
  AUTH_PASSWORD_INPUT_CLASS,
  AUTH_SUBMIT_BTN_CLASS,
} from './AuthPortalShell.js';
import { apiGet, apiPut } from '../../http/client.js';
import { useAuthStore } from '../../stores/auth.store.js';
import type { TenantBrief } from '../../stores/auth.store.js';
import { spaNavigate } from '../../router/spaNavigate.js';

export interface LoginPageProps {
  onSuccess?: () => void;
  logoText?: string;
  systemTitle?: string;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const { t } = useTranslation();

  const loginMethods = useAuthStore((s) => s.loginMethods);
  const allowRegister = useAuthStore((s) => s.allowRegister);
  const refreshPlatformSettings = useAuthStore((s) => s.refreshPlatformSettings);
  const login = useAuthStore((s) => s.login);
  const verifyLoginMfa = useAuthStore((s) => s.verifyLoginMfa);
  const selectTenant = useAuthStore((s) => s.selectTenant);
  const changePassword = useAuthStore((s) => s.changePassword);
  const storePasswordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const authStage = useAuthStore((s) => s.authStage);
  const sessionId = useAuthStore((s) => s.sessionId);
  const account = useAuthStore((s) => s.account);
  const logout = useAuthStore((s) => s.logout);
  const storeTenants = useAuthStore((s) => s.tenants) || [];
  const currentTenant = useAuthStore((s) => s.currentTenant);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [localNeedReset, setLocalNeedReset] = useState(false);
  const isNeedReset = localNeedReset || storePasswordResetRequired || authStage === 'need_password_reset';

  const [newPwd, setNewPwd] = useState('');
  const [newPwd2, setNewPwd2] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const [mfaToken, setMfaToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  const [availableTenants, setAvailableTenants] = useState<TenantBrief[]>([]);
  const [pendingInvitations, setPendingInvitations] = useState<any[]>([]);
  const [acceptingInvId, setAcceptingInvId] = useState<string | null>(null);
  const [selectingTenant, setSelectingTenant] = useState(false);
  const [tenantSelectError, setTenantSelectError] = useState<string | null>(null);
  const [noTenantOpen, setNoTenantOpen] = useState(false);
  const [fromRegisterNoTenant, setFromRegisterNoTenant] = useState(false);

  const upgradeRequired = useAuthStore((s) => s.upgradeRequired);
  const upgradeTargetTenantId = useAuthStore((s) => s.upgradeTargetTenantId);
  const setUpgradeRequired = useAuthStore((s) => s.setUpgradeRequired);

  const fetchInvitations = async () => {
    try {
      const invs = await apiGet<any[]>('/invitations/pending');
      if (Array.isArray(invs)) {
        setPendingInvitations(invs);
      }
    } catch {
      // Ignored
    }
  };

  const showTenantSelect =
    availableTenants.length > 1 ||
    pendingInvitations.length > 0 ||
    (authStage === 'select_tenant' && storeTenants.length > 1 && !currentTenant);
  const tenantsToDisplay = Array.isArray(availableTenants) && availableTenants.length > 0
    ? availableTenants
    : (Array.isArray(storeTenants) ? storeTenants : []);

  useEffect(() => {
    if (showTenantSelect) {
      fetchInvitations();
    }
  }, [showTenantSelect]);

  function resolveErrorMessage(err: any): string {
    const rawCode = (err?.code || err?.errorCode || err?.subCode || '').toString();
    const normalized = rawCode ? `errors:error.${rawCode.toLowerCase().replace(/^error\./, '')}` : undefined;
    const i18nKey = err?.i18nKey || normalized;
    const translated = i18nKey ? t(i18nKey, { defaultValue: '' }) : '';
    return (
      translated ||
      err?.message ||
      t('errors:error.auth_credentials_invalid', { defaultValue: '账号或密码错误' })
    );
  }

  // 动态标签 / 占位符 (对齐原版)
  const labelParts = [
    loginMethods.phone ? t('ui:login.phone') : '',
    loginMethods.email ? t('ui:login.email') : '',
    loginMethods.username ? t('ui:login.username') : '',
  ].filter(Boolean);
  const identifierLabel = labelParts.join(' / ') || t('ui:login.identifierFallback');

  const placeholderParts = [
    loginMethods.phone ? t('ui:login.phonePlaceholder') : '',
    loginMethods.email ? t('ui:login.emailPlaceholder') : '',
    loginMethods.username ? t('ui:login.usernamePlaceholder') : '',
  ].filter(Boolean);
  const identifierPlaceholder = placeholderParts.join(` ${t('ui:login.or')} `);

  function validateIdentifier(_v: string): boolean {
    return true;
  }

  async function proceed(ts: TenantBrief[]) {
    let invs: any[] = [];
    try {
      invs = await apiGet<any[]>('/invitations/pending');
      if (Array.isArray(invs)) {
        setPendingInvitations(invs);
      }
    } catch {}

    if ((!ts || ts.length === 0) && invs.length === 0) {
      setErrorMessage(null);
      setFromRegisterNoTenant(false);
      setNoTenantOpen(true);
      await logout();
      return;
    }
    if (ts && ts.length === 1 && invs.length === 0) {
      await selectTenant(ts[0].tenantId);
      onSuccess?.();
      return;
    }
    setAvailableTenants(ts);
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErrorMessage(null);

    if (!validateIdentifier(identifier)) return;
    if (!identifier.trim()) {
      setErrorMessage(t('ui:login.toast.identifierRequired'));
      return;
    }
    if (!password) {
      setErrorMessage(t('ui:login.toast.passwordRequired', { defaultValue: '请输入密码' }));
      return;
    }

    setLoading(true);
    try {
      const r = await login(identifier.trim(), password);
      if (r.mfaRequired) {
        setMfaToken(r.mfaToken);
        setMfaCode('');
        return;
      }
      if (r.needReset) {
        setLocalNeedReset(true);
      } else {
        await proceed(r.tenants);
      }
    } catch (err: any) {
      setErrorMessage(resolveErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  async function doMfa(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMfaError(null);
    if (mfaCode.trim().length < 6) {
      setMfaError(t('ui:login.toast.mfaCodeRequired'));
      return;
    }
    setVerifying(true);
    let verifyResult: any = null;
    try {
      verifyResult = await verifyLoginMfa(mfaToken, mfaCode.trim());
      setMfaToken('');
      setMfaError(null);
    } catch (err: any) {
      setMfaError(resolveErrorMessage(err));
      return;
    } finally {
      setVerifying(false);
    }

    if (verifyResult?.needReset) {
      setLocalNeedReset(true);
    } else if (verifyResult?.tenants) {
      try {
        await proceed(verifyResult.tenants);
      } catch (err: any) {
        setErrorMessage(resolveErrorMessage(err));
      }
    }
  }

  async function doReset(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setResetError(null);
    if (newPwd.length < 8) {
      setResetError(t('ui:login.toast.passwordTooShort', { defaultValue: '密码长度至少为 8 位' }));
      return;
    }
    if (newPwd !== newPwd2) {
      setResetError(t('ui:login.toast.passwordMismatch', { defaultValue: '两次输入的密码不一致' }));
      return;
    }
    setResetting(true);
    try {
      await changePassword(newPwd);
      setLocalNeedReset(false);
      setResetError(null);
    } catch (err: any) {
      setResetError(resolveErrorMessage(err));
      return;
    } finally {
      setResetting(false);
    }

    try {
      await proceed(useAuthStore.getState().tenants);
    } catch (err: any) {
      setErrorMessage(resolveErrorMessage(err));
    }
  }

  useEffect(() => {
    void refreshPlatformSettings();
  }, [refreshPlatformSettings]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('noTenant') === '1') {
      setFromRegisterNoTenant(true);
      setNoTenantOpen(true);
      params.delete('noTenant');
      const nextSearch = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
    }
  }, []);

  // 若本地仍缓存着历史 0 租户会话，则确认无待接邀请后弹出提示并自动清空本地登录缓存，方便用户重新登录
  useEffect(() => {
    const isStaleNoTenantSession =
      authStage === 'select_tenant' &&
      Boolean(account) &&
      !isNeedReset &&
      storeTenants.length === 0 &&
      !currentTenant &&
      pendingInvitations.length === 0;
    if (!isStaleNoTenantSession) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const invs = await apiGet<any[]>('/invitations/pending');
        if (!cancelled && Array.isArray(invs) && invs.length > 0) {
          setPendingInvitations(invs);
          return;
        }
      } catch {
        // Ignored
      }
      if (!cancelled) {
        setNoTenantOpen(true);
        await logout();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authStage, account, isNeedReset, storeTenants.length, currentTenant, pendingInvitations.length, logout]);

  const dialogs = (
    <>
      {/* 密码强制修改弹窗 */}
      <Dialog open={isNeedReset} onOpenChange={() => {}}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('ui:login.resetPassword.title', { defaultValue: '重置初始密码' })}</DialogTitle>
          </DialogHeader>
          {resetError && (
            <Alert variant="destructive" className="py-2.5">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {resetError}
              </AlertDescription>
            </Alert>
          )}
          <form onSubmit={doReset} className="space-y-4">
            <div className="space-y-1.5">
              <Label>{t('ui:login.resetPassword.newPassword', { defaultValue: '新密码' })}</Label>
              <Input
                type="password"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:login.resetPassword.confirmPassword', { defaultValue: '确认新密码' })}</Label>
              <Input
                type="password"
                value={newPwd2}
                onChange={(e) => setNewPwd2(e.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={resetting}>
                {resetting
                  ? t('ui:login.resetPassword.btnModifying', { defaultValue: '正在修改…' })
                  : t('ui:login.resetPassword.btnConfirm', { defaultValue: '确定修改' })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 多租户选择弹窗 */}
      <Dialog open={showTenantSelect} onOpenChange={() => {}}>
        <DialogContent className="sm:max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('ui:login.selectTenant.title', { defaultValue: '选择进入的企业租户' })}</DialogTitle>
            <DialogDescription>
              {t('ui:login.selectTenant.desc', { defaultValue: '您的账号归属于多个租户，请选择您当前要访问的工作空间：' })}
            </DialogDescription>
          </DialogHeader>
          {tenantSelectError && (
            <Alert variant="destructive" className="py-2.5 mb-2">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {tenantSelectError}
              </AlertDescription>
            </Alert>
          )}
          {/* 待确认企业邀请列表 */}
          {pendingInvitations.length > 0 && (
            <div className="mb-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                <Mail className="h-3.5 w-3.5" />
                <span>收到企业加入邀请 ({pendingInvitations.length})</span>
              </div>
              <div className="space-y-1.5">
                {pendingInvitations.map((inv) => (
                  <div
                    key={inv.id}
                    className="flex items-center justify-between p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 text-xs"
                  >
                    <div>
                      <div className="font-medium text-foreground">{inv.tenantName || inv.tenantId}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        邀请加入企业空间 · 有效期至 {new Date(inv.expiresAt).toLocaleDateString()}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="default"
                      className="h-7 text-xs px-2.5"
                      disabled={acceptingInvId === inv.id}
                      onClick={async () => {
                        setAcceptingInvId(inv.id);
                        setTenantSelectError(null);
                        try {
                          await apiPut(`/tenants/${inv.tenantId}/invitations/${inv.id}/accept`);
                          const updatedTenants = await useAuthStore.getState().fetchTenants();
                          await fetchInvitations();
                          setAvailableTenants(updatedTenants);
                          if (updatedTenants.some((t) => t.tenantId === inv.tenantId)) {
                            await selectTenant(inv.tenantId);
                            setAvailableTenants([]);
                            onSuccess?.();
                          }
                        } catch (err: any) {
                          setTenantSelectError(resolveErrorMessage(err));
                        } finally {
                          setAcceptingInvId(null);
                        }
                      }}
                    >
                      {acceptingInvId === inv.id ? '加入中...' : '接受邀请'}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2 py-2 max-h-[60vh] overflow-y-auto">
            {tenantsToDisplay.map((t) => (
              <button
                key={t.tenantId}
                type="button"
                disabled={selectingTenant}
                onClick={async () => {
                  setSelectingTenant(true);
                  setTenantSelectError(null);
                  try {
                    await selectTenant(t.tenantId);
                    setAvailableTenants([]);
                    onSuccess?.();
                  } catch (err: any) {
                    setTenantSelectError(resolveErrorMessage(err));
                  } finally {
                    setSelectingTenant(false);
                  }
                }}
                className="w-full flex items-center justify-between p-3 rounded-lg border hover:border-primary hover:bg-muted/50 transition-all text-left group"
              >
                <div>
                  <div className="font-medium text-sm text-foreground group-hover:text-primary transition-colors">
                    {t.name}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    ID: {t.tenantId} {t.region ? `• ${t.region}` : ''}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* MFA 动态二次校验弹窗 */}
      <Dialog open={!!mfaToken} onOpenChange={() => { setMfaToken(''); setMfaError(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('ui:login.mfa.title', { defaultValue: '两步安全验证 (TOTP)' })}</DialogTitle>
          </DialogHeader>
          {mfaError && (
            <Alert variant="destructive" className="py-2.5">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {mfaError}
              </AlertDescription>
            </Alert>
          )}
          <form onSubmit={doMfa} className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('ui:login.mfa.desc', { defaultValue: '请输入身份验证器中的 6 位动态验证码：' })}
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="mfa-code">{t('ui:login.mfa.codeLabel', { defaultValue: '安全验证码' })}</Label>
              <Input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                placeholder={t('ui:login.mfa.codePlaceholder', { defaultValue: '000000' })}
                autoFocus
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMfaToken('')}>
                {t('common:cancel', { defaultValue: '取消' })}
              </Button>
              <Button type="submit" disabled={verifying}>
                {verifying
                  ? t('ui:login.mfa.btnVerifying', { defaultValue: '正在验证…' })
                  : t('ui:login.mfa.btnVerify', { defaultValue: '确认' })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 暂无可用租户友好引导弹窗（非红色报错，提示后清空缓存让用户重新登录） */}
      <Dialog open={noTenantOpen} onOpenChange={setNoTenantOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-muted/60 text-foreground">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <DialogTitle>
                {fromRegisterNoTenant
                  ? t('ui:login.noTenantDialog.registeredTitle', { defaultValue: '账号注册成功' })
                  : t('ui:login.noTenantDialog.title', { defaultValue: '暂未加入企业空间' })}
              </DialogTitle>
              <DialogDescription className="text-sm text-foreground/90 leading-relaxed">
                {t('ui:login.noTenantDialog.desc', { defaultValue: '你还未加入任何租户，请联系管理员添加为成员' })}
              </DialogDescription>
            </div>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={() => setNoTenantOpen(false)}>
              {t('ui:login.noTenantDialog.confirm', { defaultValue: '我知道了' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 租户准入安全合规升级弹窗 */}
      <CredentialUpgradeDialog
        open={upgradeRequired}
        tenantId={upgradeTargetTenantId}
        onCancel={() => {
          useAuthStore.getState().cancelCredentialUpgrade();
        }}
        onSuccess={async () => {
          if (upgradeTargetTenantId) {
            await selectTenant(upgradeTargetTenantId);
            setAvailableTenants([]);
            onSuccess?.();
          }
        }}
      />
    </>
  );

  return (
    <AuthPortalShell
      title={t('ui:login.title')}
      subtitle={t('ui:login.desc')}
      dialogs={dialogs}
      footerSwitchPrompt={
        allowRegister ? (
          <>
            {t('ui:login.noAccount', '还没有账号？')}
            <button
              type="button"
              onClick={() => spaNavigate('/register')}
              className="ml-1.5 font-medium text-zinc-950 dark:text-white underline underline-offset-4 hover:opacity-75 cursor-pointer"
              data-testid="login-to-register-btn"
            >
              {t('ui:login.toRegister', '立即注册')}
            </button>
          </>
        ) : undefined
      }
    >
      {/* 表单内聚 Alert 报错 (铁律 4: 报错在卡片内展示) */}
      {errorMessage && (
        <Alert variant="destructive" className="mb-4 py-2.5">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="text-xs ml-2 font-medium leading-relaxed">
            {errorMessage}
          </AlertDescription>
        </Alert>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="identifier" className={AUTH_LABEL_CLASS}>
            {identifierLabel}
          </Label>
          <Input
            id="identifier"
            name="identifier"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={identifierPlaceholder}
            autoComplete="username"
            disabled={loading}
            className={AUTH_INPUT_CLASS}
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password" className={AUTH_LABEL_CLASS}>
            {t('ui:login.password')}
          </Label>
          <div className="relative">
            <Input
              id="password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('ui:login.passwordPlaceholder')}
              autoComplete="current-password"
              disabled={loading}
              className={AUTH_PASSWORD_INPUT_CLASS}
              required
            />
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <Button type="submit" className={AUTH_SUBMIT_BTN_CLASS} disabled={loading}>
          <span>{loading ? t('ui:login.btnLoggingIn') : t('ui:login.btnLogin')}</span>
          {!loading && <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-0.5" />}
        </Button>
      </form>
    </AuthPortalShell>
  );
}
export default LoginPage;
