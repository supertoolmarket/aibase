import React from 'react';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.js';
import { CredentialUpgradeDialog } from './CredentialUpgradeDialog.js';
import {
  AuthPortalShell,
  AUTH_LABEL_CLASS,
  AUTH_INPUT_CLASS,
  AUTH_PASSWORD_INPUT_CLASS,
  AUTH_SUBMIT_BTN_CLASS,
} from './AuthPortalShell.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { useLoginFlow } from './useLoginFlow.js';

export interface LoginPageProps {
  onSuccess?: () => void;
  logoText?: string;
  systemTitle?: string;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const { t } = useTranslation();
  const flow = useLoginFlow({ onSuccess });

  const dialogs = (
    <>
      <Dialog open={flow.isNeedReset} onOpenChange={() => {}}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('ui:login.resetPassword.title', { defaultValue: '重置初始密码' })}</DialogTitle>
          </DialogHeader>
          {flow.resetError && (
            <Alert variant="destructive" className="py-2.5">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {flow.resetError}
              </AlertDescription>
            </Alert>
          )}
          <form onSubmit={flow.submitPasswordReset} className="space-y-4">
            <div className="space-y-1.5">
              <Label>{t('ui:login.resetPassword.newPassword', { defaultValue: '新密码' })}</Label>
              <Input
                type="password"
                value={flow.newPwd}
                onChange={(e) => flow.setNewPwd(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('ui:login.resetPassword.confirmPassword', { defaultValue: '确认新密码' })}</Label>
              <Input
                type="password"
                value={flow.newPwd2}
                onChange={(e) => flow.setNewPwd2(e.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={flow.resetting}>
                {flow.resetting
                  ? t('ui:login.resetPassword.btnModifying', { defaultValue: '正在修改…' })
                  : t('ui:login.resetPassword.btnConfirm', { defaultValue: '确定修改' })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={flow.showTenantSelect} onOpenChange={() => {}}>
        <DialogContent className="sm:max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('ui:login.selectTenant.title', { defaultValue: '选择进入的企业租户' })}</DialogTitle>
            <DialogDescription>
              {t('ui:login.selectTenant.desc', { defaultValue: '您的账号归属于多个租户，请选择您当前要访问的工作空间：' })}
            </DialogDescription>
          </DialogHeader>
          {flow.tenantSelectError && (
            <Alert variant="destructive" className="py-2.5 mb-2">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {flow.tenantSelectError}
              </AlertDescription>
            </Alert>
          )}
          {flow.pendingInvitations.length > 0 && (
            <div className="mb-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                <Mail className="h-3.5 w-3.5" />
                <span>收到企业加入邀请 ({flow.pendingInvitations.length})</span>
              </div>
              <div className="space-y-1.5">
                {flow.pendingInvitations.map((inv) => (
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
                      disabled={flow.acceptingInvId === inv.id}
                      onClick={() => void flow.acceptInvitation(inv)}
                    >
                      {flow.acceptingInvId === inv.id ? '加入中...' : '接受邀请'}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2 py-2 max-h-[60vh] overflow-y-auto">
            {flow.tenantsToDisplay.map((tenant) => (
              <button
                key={tenant.tenantId}
                type="button"
                disabled={flow.selectingTenant}
                onClick={() => void flow.selectTenant(tenant.tenantId)}
                className="w-full flex items-center justify-between p-3 rounded-lg border hover:border-primary hover:bg-muted/50 transition-all text-left group"
              >
                <div>
                  <div className="font-medium text-sm text-foreground group-hover:text-primary transition-colors">
                    {tenant.name}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    ID: {tenant.tenantId} {tenant.region ? `• ${tenant.region}` : ''}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={flow.mfaOpen} onOpenChange={flow.cancelMfa}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('ui:login.mfa.title', { defaultValue: '两步安全验证 (TOTP)' })}</DialogTitle>
          </DialogHeader>
          {flow.mfaError && (
            <Alert variant="destructive" className="py-2.5">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="text-xs ml-2 font-medium">
                {flow.mfaError}
              </AlertDescription>
            </Alert>
          )}
          <form onSubmit={flow.submitMfa} className="space-y-4">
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
                value={flow.mfaCode}
                onChange={(e) => flow.setMfaCode(e.target.value.replace(/\D/g, ''))}
                placeholder={t('ui:login.mfa.codePlaceholder', { defaultValue: '000000' })}
                autoFocus
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={flow.cancelMfa}>
                {t('common:cancel', { defaultValue: '取消' })}
              </Button>
              <Button type="submit" disabled={flow.verifying}>
                {flow.verifying
                  ? t('ui:login.mfa.btnVerifying', { defaultValue: '正在验证…' })
                  : t('ui:login.mfa.btnVerify', { defaultValue: '确认' })}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={flow.noTenantOpen} onOpenChange={(open) => { if (!open) flow.dismissNoTenant(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="space-y-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-muted/60 text-foreground">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <DialogTitle>
                {flow.fromRegisterNoTenant
                  ? t('ui:login.noTenantDialog.registeredTitle', { defaultValue: '账号注册成功' })
                  : t('ui:login.noTenantDialog.title', { defaultValue: '暂未加入企业空间' })}
              </DialogTitle>
              <DialogDescription className="text-sm text-foreground/90 leading-relaxed">
                {t('ui:login.noTenantDialog.desc', { defaultValue: '你还未加入任何租户，请联系管理员添加为成员' })}
              </DialogDescription>
            </div>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={flow.dismissNoTenant}>
              {t('ui:login.noTenantDialog.confirm', { defaultValue: '我知道了' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CredentialUpgradeDialog
        open={flow.upgradeRequired}
        tenantId={flow.upgradeTargetTenantId}
        onCancel={() => {
          useAuthStore.getState().cancelCredentialUpgrade();
        }}
        onSuccess={async () => {
          if (flow.upgradeTargetTenantId) {
            await flow.onCredentialUpgraded(flow.upgradeTargetTenantId);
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
        flow.allowRegister ? (
          <>
            {t('ui:login.noAccount', '还没有账号？')}
            <button
              type="button"
              onClick={flow.goToRegister}
              className="ml-1.5 font-medium text-zinc-950 dark:text-white underline underline-offset-4 hover:opacity-75 cursor-pointer"
              data-testid="login-to-register-btn"
            >
              {t('ui:login.toRegister', '立即注册')}
            </button>
          </>
        ) : undefined
      }
    >
      {flow.errorMessage && (
        <Alert variant="destructive" className="mb-4 py-2.5">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="text-xs ml-2 font-medium leading-relaxed">
            {flow.errorMessage}
          </AlertDescription>
        </Alert>
      )}

      <form onSubmit={flow.submitLogin} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="identifier" className={AUTH_LABEL_CLASS}>
            {flow.identifierLabel}
          </Label>
          <Input
            id="identifier"
            name="identifier"
            value={flow.identifier}
            onChange={(e) => flow.setIdentifier(e.target.value)}
            placeholder={flow.identifierPlaceholder}
            autoComplete="username"
            disabled={flow.loading}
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
              type={flow.showPassword ? 'text' : 'password'}
              value={flow.password}
              onChange={(e) => flow.setPassword(e.target.value)}
              placeholder={t('ui:login.passwordPlaceholder')}
              autoComplete="current-password"
              disabled={flow.loading}
              className={AUTH_PASSWORD_INPUT_CLASS}
              required
            />
            <button
              type="button"
              tabIndex={-1}
              onClick={() => flow.setShowPassword((v) => !v)}
              aria-label={flow.showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              {flow.showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <Button type="submit" className={AUTH_SUBMIT_BTN_CLASS} disabled={flow.loading}>
          <span>{flow.loading ? t('ui:login.btnLoggingIn') : t('ui:login.btnLogin')}</span>
          {!flow.loading && <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-0.5" />}
        </Button>
      </form>
    </AuthPortalShell>
  );
}
export default LoginPage;
