import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import {
  AuthPortalShell,
  AUTH_LABEL_CLASS,
  AUTH_INPUT_CLASS,
  AUTH_PASSWORD_INPUT_CLASS,
  AUTH_SUBMIT_BTN_CLASS,
} from '../login/AuthPortalShell.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { spaNavigate } from '../../router/spaNavigate.js';

export interface RegisterPageProps {
  onSuccess?: () => void | Promise<void>;
}

export function validateRegisterPassword(password: string): string | null {
  if (!password || password.length < 8) {
    return '密码长度至少为 8 位';
  }
  if (!/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
    return '密码需同时包含字母和数字';
  }
  return null;
}

export const RegisterPage: React.FC<RegisterPageProps> = ({ onSuccess }) => {
  const { t } = useTranslation();
  const allowRegister = useAuthStore((s) => s.allowRegister);
  const refreshPlatformSettings = useAuthStore((s) => s.refreshPlatformSettings);
  const register = useAuthStore((s) => s.register);
  const selectTenant = useAuthStore((s) => s.selectTenant);
  const logout = useAuthStore((s) => s.logout);

  useEffect(() => {
    void refreshPlatformSettings();
  }, [refreshPlatformSettings]);

  const [identifier, setIdentifier] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!password || password.length < 8) {
      setErrorMsg(t('ui:register.toast.passwordTooShort', '密码长度至少为 8 位'));
      return;
    }
    if (!/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
      setErrorMsg(t('ui:register.toast.passwordComplexity', '密码需同时包含字母和数字'));
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg(t('ui:register.toast.passwordMismatch', '两次输入的密码不一致'));
      return;
    }

    setLoading(true);
    try {
      const tenants = await register(identifier.trim(), password, displayName.trim() || undefined);
      toast.success(t('ui:register.toast.success', '注册成功'));
      if (tenants.length === 1) {
        await selectTenant(tenants[0].tenantId);
        if (onSuccess) {
          await onSuccess();
        } else {
          spaNavigate('/');
        }
      } else {
        await logout();
        spaNavigate('/login?noTenant=1');
      }
    } catch (err: any) {
      setErrorMsg(err?.message);
    } finally {
      setLoading(false);
    }
  };

  if (!allowRegister) {
    return (
      <AuthPortalShell
        dataTestId="register-page"
        title={t('ui:register.disabledTitle', '未开放自助注册')}
        subtitle={t('ui:register.desc', '手机号或邮箱，全局唯一')}
      >
        <div className="space-y-5" data-testid="register-disabled-panel">
          <div className="flex items-start gap-3 rounded-xl border border-zinc-200 dark:border-white/15 bg-zinc-50/90 dark:bg-white/[0.04] p-4">
            <Lock className="size-4 text-zinc-700 dark:text-zinc-200 shrink-0 mt-0.5" />
            <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {t('ui:register.disabledDesc', '当前系统由管理员统一分配账号，暂未开放外部自助注册，请联系管理员添加。')}
            </p>
          </div>
          <Button
            type="button"
            className={AUTH_SUBMIT_BTN_CLASS}
            onClick={() => spaNavigate('/login')}
            data-testid="register-to-login-btn"
          >
            <span>{t('ui:register.backToLogin', '返回登录')}</span>
            <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-0.5" />
          </Button>
        </div>
      </AuthPortalShell>
    );
  }

  return (
    <AuthPortalShell
      dataTestId="register-page"
      title={t('ui:register.title', '注册账号')}
      subtitle={t('ui:register.desc', '手机号或邮箱，全局唯一')}
      footerSwitchPrompt={
        <>
          {t('ui:register.hasAccount', '已有账号？')}
          <button
            type="button"
            onClick={() => spaNavigate('/login')}
            className="ml-1.5 font-medium text-zinc-950 dark:text-white underline underline-offset-4 hover:opacity-75 cursor-pointer"
            data-testid="register-to-login-btn"
          >
            {t('ui:register.toLogin', '去登录')}
          </button>
        </>
      }
    >
      {errorMsg && (
        <Alert variant="destructive" className="mb-4 py-2.5" data-testid="register-error-alert">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="text-xs ml-2 font-medium leading-relaxed">{errorMsg}</AlertDescription>
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="space-y-1.5">
          <Label htmlFor="reg-identifier" className={AUTH_LABEL_CLASS}>
            {t('ui:register.identifier', '手机号 / 邮箱')}
          </Label>
          <Input
            id="reg-identifier"
            placeholder={t('ui:register.identifierPlaceholder', '请输入手机号或邮箱')}
            autoComplete="username"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={loading}
            className={AUTH_INPUT_CLASS}
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="reg-displayName" className={AUTH_LABEL_CLASS}>
            {t('ui:register.nickname', '昵称（可选）')}
          </Label>
          <Input
            id="reg-displayName"
            placeholder={t('ui:register.nicknamePlaceholder', '如：张三')}
            autoComplete="name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            disabled={loading}
            className={AUTH_INPUT_CLASS}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="reg-password" className={AUTH_LABEL_CLASS}>
            {t('ui:register.password', '密码（≥8 位）')}
          </Label>
          <div className="relative">
            <Input
              id="reg-password"
              type={showPassword ? 'text' : 'password'}
              placeholder={t('ui:register.passwordPlaceholder', '至少 8 位，需包含字母与数字')}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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

        <div className="space-y-1.5">
          <Label htmlFor="reg-confirm" className={AUTH_LABEL_CLASS}>
            {t('ui:register.confirmPassword', '确认密码')}
          </Label>
          <div className="relative">
            <Input
              id="reg-confirm"
              type={showConfirmPassword ? 'text' : 'password'}
              placeholder={t('ui:register.confirmPasswordPlaceholder', '请再次输入密码')}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              disabled={loading}
              className={AUTH_PASSWORD_INPUT_CLASS}
              required
            />
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setShowConfirmPassword((v) => !v)}
              aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              {showConfirmPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <Button type="submit" className={AUTH_SUBMIT_BTN_CLASS} disabled={loading} data-testid="register-submit-btn">
          <span>{loading ? t('ui:register.btnRegistering', '注册中…') : t('ui:register.btnRegister', '注册')}</span>
          {!loading && <ArrowRight className="ml-1.5 size-4 transition-transform group-hover:translate-x-0.5" />}
        </Button>
      </form>
    </AuthPortalShell>
  );
};
