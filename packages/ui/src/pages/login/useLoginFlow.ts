import { useState, useEffect, useCallback } from 'react';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { apiGet, apiPut } from '../../http/client.js';
import { useAuthStore } from '../../stores/auth.store.js';
import type { TenantBrief } from '../../stores/auth.store.js';
import { spaNavigate } from '../../router/spaNavigate.js';

export type LoginFlowStep =
  | 'credentials'
  | 'mfa'
  | 'password_reset'
  | 'select_tenant'
  | 'no_tenant';

export interface UseLoginFlowOptions {
  onSuccess?: () => void;
}

export interface PendingInvitationItem {
  id: string;
  tenantId: string;
  tenantName?: string;
  expiresAt: string;
}

/**
 * Headless state machine for AIBase login, MFA, forced password reset,
 * multi-tenant selection, and pending invitation acceptance.
 */
export function useLoginFlow({ onSuccess }: UseLoginFlowOptions = {}) {
  const { t } = useTranslation();

  const loginMethods = useAuthStore((s) => s.loginMethods);
  const allowRegister = useAuthStore((s) => s.allowRegister);
  const platformBranding = useAuthStore((s) => s.platformBranding);
  const refreshPlatformSettings = useAuthStore((s) => s.refreshPlatformSettings);
  const login = useAuthStore((s) => s.login);
  const verifyLoginMfa = useAuthStore((s) => s.verifyLoginMfa);
  const selectTenantAction = useAuthStore((s) => s.selectTenant);
  const changePassword = useAuthStore((s) => s.changePassword);
  const storePasswordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const authStage = useAuthStore((s) => s.authStage);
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
  const isNeedReset =
    localNeedReset || storePasswordResetRequired || authStage === 'need_password_reset';

  const [newPwd, setNewPwd] = useState('');
  const [newPwd2, setNewPwd2] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const [mfaToken, setMfaToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  const [availableTenants, setAvailableTenants] = useState<TenantBrief[]>([]);
  const [pendingInvitations, setPendingInvitations] = useState<PendingInvitationItem[]>([]);
  const [acceptingInvId, setAcceptingInvId] = useState<string | null>(null);
  const [selectingTenant, setSelectingTenant] = useState(false);
  const [tenantSelectError, setTenantSelectError] = useState<string | null>(null);
  const [noTenantOpen, setNoTenantOpen] = useState(false);
  const [fromRegisterNoTenant, setFromRegisterNoTenant] = useState(false);

  const upgradeRequired = useAuthStore((s) => s.upgradeRequired);
  const upgradeTargetTenantId = useAuthStore((s) => s.upgradeTargetTenantId);
  const setUpgradeRequired = useAuthStore((s) => s.setUpgradeRequired);

  const fetchInvitations = useCallback(async () => {
    try {
      const invs = await apiGet<PendingInvitationItem[]>('/invitations/pending');
      if (Array.isArray(invs)) {
        setPendingInvitations(invs);
      }
    } catch {
      // Ignored
    }
  }, []);

  const showTenantSelect =
    availableTenants.length > 1 ||
    pendingInvitations.length > 0 ||
    (authStage === 'select_tenant' && storeTenants.length > 1 && !currentTenant);

  const tenantsToDisplay =
    Array.isArray(availableTenants) && availableTenants.length > 0
      ? availableTenants
      : Array.isArray(storeTenants)
        ? storeTenants
        : [];

  useEffect(() => {
    if (showTenantSelect) {
      void fetchInvitations();
    }
  }, [showTenantSelect, fetchInvitations]);

  const resolveErrorMessage = useCallback(
    (err: any): string => {
      const rawCode = (err?.code || err?.errorCode || err?.subCode || '').toString();
      const normalized = rawCode
        ? `errors:error.${rawCode.toLowerCase().replace(/^error\./, '')}`
        : undefined;
      const i18nKey = err?.i18nKey || normalized;
      const translated = i18nKey ? t(i18nKey, { defaultValue: '' }) : '';
      return (
        translated ||
        err?.message ||
        t('errors:error.auth_credentials_invalid', { defaultValue: '账号或密码错误' })
      );
    },
    [t],
  );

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

  const proceed = useCallback(
    async (ts: TenantBrief[]) => {
      let invs: PendingInvitationItem[] = [];
      try {
        invs = await apiGet<PendingInvitationItem[]>('/invitations/pending');
        if (Array.isArray(invs)) {
          setPendingInvitations(invs);
        }
      } catch {
        // Ignored
      }

      if ((!ts || ts.length === 0) && invs.length === 0) {
        setErrorMessage(null);
        setFromRegisterNoTenant(false);
        setNoTenantOpen(true);
        await logout();
        return;
      }
      if (ts && ts.length === 1 && invs.length === 0) {
        await selectTenantAction(ts[0].tenantId);
        onSuccess?.();
        return;
      }
      setAvailableTenants(ts);
    },
    [logout, onSuccess, selectTenantAction],
  );

  const submitLogin = useCallback(
    async (e?: React.FormEvent<HTMLFormElement>) => {
      e?.preventDefault();
      setErrorMessage(null);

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
    },
    [identifier, login, password, proceed, resolveErrorMessage, t],
  );

  const submitMfa = useCallback(
    async (e?: React.FormEvent<HTMLFormElement>) => {
      e?.preventDefault();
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
    },
    [mfaCode, mfaToken, proceed, resolveErrorMessage, t, verifyLoginMfa],
  );

  const cancelMfa = useCallback(() => {
    setMfaToken('');
    setMfaError(null);
  }, []);

  const submitPasswordReset = useCallback(
    async (e?: React.FormEvent<HTMLFormElement>) => {
      e?.preventDefault();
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
    },
    [changePassword, newPwd, newPwd2, proceed, resolveErrorMessage, t],
  );

  const selectTenant = useCallback(
    async (tenantId: string) => {
      setSelectingTenant(true);
      setTenantSelectError(null);
      try {
        await selectTenantAction(tenantId);
        setAvailableTenants([]);
        onSuccess?.();
      } catch (err: any) {
        setTenantSelectError(resolveErrorMessage(err));
      } finally {
        setSelectingTenant(false);
      }
    },
    [onSuccess, resolveErrorMessage, selectTenantAction],
  );

  const acceptInvitation = useCallback(
    async (inv: PendingInvitationItem) => {
      setAcceptingInvId(inv.id);
      setTenantSelectError(null);
      try {
        await apiPut(`/tenants/${inv.tenantId}/invitations/${inv.id}/accept`);
        const updatedTenants = await useAuthStore.getState().fetchTenants();
        await fetchInvitations();
        setAvailableTenants(updatedTenants);
        if (updatedTenants.some((item) => item.tenantId === inv.tenantId)) {
          await selectTenantAction(inv.tenantId);
          setAvailableTenants([]);
          onSuccess?.();
        }
      } catch (err: any) {
        setTenantSelectError(resolveErrorMessage(err));
      } finally {
        setAcceptingInvId(null);
      }
    },
    [fetchInvitations, onSuccess, resolveErrorMessage, selectTenantAction],
  );

  const goToRegister = useCallback(() => {
    spaNavigate('/register');
  }, []);

  const dismissNoTenant = useCallback(() => {
    setNoTenantOpen(false);
    setFromRegisterNoTenant(false);
  }, []);

  const onCredentialUpgraded = useCallback(
    async (targetTenantId: string) => {
      setUpgradeRequired(false, null);
      try {
        await selectTenantAction(targetTenantId);
        setAvailableTenants([]);
        onSuccess?.();
      } catch (err: any) {
        setTenantSelectError(resolveErrorMessage(err));
      }
    },
    [onSuccess, resolveErrorMessage, selectTenantAction, setUpgradeRequired],
  );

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
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`,
      );
    }
  }, []);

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
        const invs = await apiGet<PendingInvitationItem[]>('/invitations/pending');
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
  }, [
    authStage,
    account,
    isNeedReset,
    storeTenants.length,
    currentTenant,
    pendingInvitations.length,
    logout,
  ]);

  const step: LoginFlowStep = isNeedReset
    ? 'password_reset'
    : mfaToken
      ? 'mfa'
      : showTenantSelect
        ? 'select_tenant'
        : noTenantOpen
          ? 'no_tenant'
          : 'credentials';

  return {
    step,
    loginMethods,
    allowRegister,
    platformBranding,
    identifierLabel,
    identifierPlaceholder,
    identifier,
    setIdentifier,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    loading,
    errorMessage,
    setErrorMessage,
    isNeedReset,
    newPwd,
    setNewPwd,
    newPwd2,
    setNewPwd2,
    resetting,
    resetError,
    mfaOpen: Boolean(mfaToken),
    mfaCode,
    setMfaCode,
    verifying,
    mfaError,
    showTenantSelect,
    tenantsToDisplay,
    pendingInvitations,
    acceptingInvId,
    selectingTenant,
    tenantSelectError,
    noTenantOpen,
    fromRegisterNoTenant,
    upgradeRequired,
    upgradeTargetTenantId,
    setUpgradeRequired,
    submitLogin,
    submitMfa,
    cancelMfa,
    submitPasswordReset,
    selectTenant,
    acceptInvitation,
    goToRegister,
    dismissNoTenant,
    onCredentialUpgraded,
    logout,
    resolveErrorMessage,
  };
}

export type UseLoginFlowResult = ReturnType<typeof useLoginFlow>;
