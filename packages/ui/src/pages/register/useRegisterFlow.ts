import { useState, useEffect, useCallback } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/auth.store.js';
import { spaNavigate } from '../../router/spaNavigate.js';

export interface UseRegisterFlowOptions {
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

/**
 * Headless state machine for self-service registration and post-signup tenant selection.
 */
export function useRegisterFlow({ onSuccess }: UseRegisterFlowOptions = {}) {
  const { t } = useTranslation();
  const allowRegister = useAuthStore((s) => s.allowRegister);
  const platformBranding = useAuthStore((s) => s.platformBranding);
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

  const submitRegister = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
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
    },
    [confirmPassword, displayName, identifier, logout, onSuccess, password, register, selectTenant, t],
  );

  const goToLogin = useCallback(() => {
    spaNavigate('/login');
  }, []);

  return {
    allowRegister,
    platformBranding,
    identifier,
    setIdentifier,
    displayName,
    setDisplayName,
    password,
    setPassword,
    confirmPassword,
    setConfirmPassword,
    showPassword,
    setShowPassword,
    showConfirmPassword,
    setShowConfirmPassword,
    loading,
    errorMsg,
    setErrorMsg,
    submitRegister,
    goToLogin,
  };
}

export type UseRegisterFlowResult = ReturnType<typeof useRegisterFlow>;
