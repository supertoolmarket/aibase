import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminCustomProvider, AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common';
import { RefreshCw, Building2, DatabaseZap, RotateCw } from 'lucide-react';
import { Toaster } from 'sonner';
import { spaNavigate } from './router/spaNavigate.js';
import { getAdminLogicalPath, isSafeAdminRoute } from './router/basePath.js';
import { LoginPage, type LoginPageProps } from './pages/login/LoginPage.js';
import { RegisterPage, type RegisterPageProps } from './pages/register/RegisterPage.js';
import { SetupPage } from './pages/setup/SetupPage.js';
import { TenantSudoDialog } from './pages/security/TenantSudoDialog.js';
import { CredentialUpgradeDialog } from './pages/login/CredentialUpgradeDialog.js';
import { apiGet, clearAccessToken } from './http/client.js';
import { useAuthStore, bindExtensionRegistry } from './stores/auth.store.js';
import { realtimeClient } from './realtime/realtime-client.js';
import { AppShell } from './layout/AppShell.js';
import { ProviderPipeline } from './layout/ProviderPipeline.js';
import {
  ExtensionRegistry,
  defaultExtensionRegistry,
} from './framework/extensions/ExtensionRegistry.js';
import { ExtensionProvider } from './framework/extensions/ExtensionContext.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from './components/ui/dialog.js';
import { Badge } from './components/ui/badge.js';
import { Button } from './components/ui/button.js';
import { TooltipProvider } from './components/ui/tooltip.js';

export interface AdminAppProps {
  customProviders?: AdminCustomProvider[];
  registry?: ExtensionRegistry;
  customExtensions?: AdminDashboardExtensionConfig[];
  /** Optional custom login page component replacing the built-in LoginPage. */
  LoginComponent?: React.ComponentType<LoginPageProps>;
  /** Optional custom registration page component replacing the built-in RegisterPage. */
  RegisterComponent?: React.ComponentType<RegisterPageProps>;
}

const EMPTY_PROVIDERS: AdminCustomProvider[] = [];
const EMPTY_EXTENSIONS: AdminDashboardExtensionConfig[] = [];

export function AdminApp({
  customProviders = EMPTY_PROVIDERS,
  registry,
  customExtensions = EMPTY_EXTENSIONS,
  LoginComponent,
  RegisterComponent,
}: AdminAppProps) {
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const member = useAuthStore((s) => s.member);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const sudoActive = useAuthStore(s => s.sudoActive);
  const sudoExpiresAt = useAuthStore(s => s.sudoExpiresAt);
  const maintenanceContext = Boolean(currentTenant && currentTenant.slug !== 'platform' && !currentTenant.isSystem && isPlatformOperator && !member);
  useEffect(() => {
    if (!maintenanceContext) return;
    let running = false;
    const lock = () => {
      const state=useAuthStore.getState();
      if(state.currentTenant?.id===currentTenant?.id && state.isPlatformOperator && !state.member) {
        useAuthStore.setState({sudoActive:false,sudoExpiresAt:null,permissions:[],roles:[],fieldModes:{}});
      }
    };
    const reconcile = async () => {
      if(running) return;
      running=true;
      const before=useAuthStore.getState();
      if(before.sudoExpiresAt && Date.parse(before.sudoExpiresAt)<=Date.now()) lock();
      try { await useAuthStore.getState().refreshPermissions(); } finally {running=false;}
      const state = useAuthStore.getState();
      if (state.currentTenant?.id !== currentTenant?.id || state.sudoActive) return;
      const platform = state.tenants.find(t=>t.slug==='platform');
      if(platform && !state.isSwitchingTenant) {
        try { await state.switchTenant(platform.tenantId); spaNavigate('/'); } catch {}
      }
    };
    const expiry = sudoExpiresAt ? Date.parse(sudoExpiresAt) : 0;
    const timeout = setTimeout(()=>void reconcile(), sudoActive && expiry ? Math.max(0,Math.min(expiry-Date.now(),2147483647)) : 0);
    const interval = setInterval(()=>void reconcile(),15000);
    const onChange = ()=>void reconcile();
    window.addEventListener('admin:sudo-changed',onChange);
    const onRequired=()=>{lock();void reconcile();};
    window.addEventListener('admin:sudo-required',onRequired);
    window.addEventListener('focus',onChange);
    return ()=>{clearTimeout(timeout);clearInterval(interval);window.removeEventListener('admin:sudo-changed',onChange);window.removeEventListener('admin:sudo-required',onRequired);window.removeEventListener('focus',onChange);};
  },[maintenanceContext,currentTenant?.id,sudoActive,sudoExpiresAt]);

  const roles = useAuthStore((s) => s.roles);
  const permissions = useAuthStore((s) => s.permissions);
  const tenants = useAuthStore((s) => s.tenants);
  const ready = useAuthStore((s) => s.ready);
  const authStage = useAuthStore((s) => s.authStage);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const platformBranding = useAuthStore((s) => s.platformBranding);

  const activeRegistry = useMemo(() => {
    const reg = registry || defaultExtensionRegistry;
    bindExtensionRegistry(reg);
    return reg;
  }, [registry]);
  const [, setRegistryTick] = useState(0);

  useEffect(() => {
    activeRegistry.setStaticExtensions(customExtensions);
  }, [customExtensions, activeRegistry]);

  useEffect(() => {
    return activeRegistry.subscribe(() => {
      setRegistryTick((t) => t + 1);
    });
  }, [activeRegistry]);

  const isSwitchingTenant = useAuthStore((s) => s.isSwitchingTenant);
  const tenantSwitchError = useAuthStore((s) => s.tenantSwitchError);
  const targetTenantId = useAuthStore((s) => s.targetTenantId);
  const showSelectTenantDialog = useAuthStore((s) => s.showSelectTenantDialog);
  const sessionId = useAuthStore((s) => s.sessionId);
  const upgradeRequired = useAuthStore((s) => s.upgradeRequired);
  const upgradeTargetTenantId = useAuthStore((s) => s.upgradeTargetTenantId);
  const setUpgradeRequired = useAuthStore((s) => s.setUpgradeRequired);

  const effectiveSessionId = account ? (sessionId || account.id) : null;
  const effectiveTenantId = isSwitchingTenant || authStage !== 'authenticated' ? null : (currentTenant?.id || null);
  const memberlessMaintenance = Boolean(effectiveTenantId && isPlatformOperator && !member);

  const isScopeAligned =
    activeRegistry.getScopeState().sessionId === effectiveSessionId &&
    activeRegistry.getScopeState().tenantId === effectiveTenantId;

  useEffect(() => {
    if (!isScopeAligned) {
      activeRegistry.setScope(effectiveSessionId, effectiveTenantId);
    }
  }, [effectiveSessionId, effectiveTenantId, activeRegistry, isScopeAligned]);

  // Refresh mode when returning to an existing session in another tab/window.
  // API authorization always uses the authoritative stored mode, even before UI refresh.
  useEffect(() => {
    if (authStage !== 'authenticated') return;
    const refresh = () => { void useAuthStore.getState().refreshPlatformSettings(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [authStage]);

  // Actions
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const logout = useAuthStore((s) => s.logout);
  const switchTenant = useAuthStore((s) => s.switchTenant);
  const retrySwitchTenant = useAuthStore((s) => s.retrySwitchTenant);
  const selectTenant = useAuthStore((s) => s.selectTenant);
  const setShowSelectTenantDialog = useAuthStore((s) => s.setShowSelectTenantDialog);

  const [notification, setNotification] = useState<string | null>(null);
  const ResolvedLoginComponent = useMemo(() => {
    if (LoginComponent) return LoginComponent;
    for (let i = customExtensions.length - 1; i >= 0; i -= 1) {
      if (customExtensions[i]?.authPages?.LoginComponent) {
        return customExtensions[i].authPages!.LoginComponent as React.ComponentType<LoginPageProps>;
      }
    }
    return LoginPage;
  }, [LoginComponent, customExtensions]);

  const ResolvedRegisterComponent = useMemo(() => {
    if (RegisterComponent) return RegisterComponent;
    for (let i = customExtensions.length - 1; i >= 0; i -= 1) {
      if (customExtensions[i]?.authPages?.RegisterComponent) {
        return customExtensions[i].authPages!.RegisterComponent as React.ComponentType<RegisterPageProps>;
      }
    }
    return RegisterPage;
  }, [RegisterComponent, customExtensions]);

  const [setupStatus, setSetupStatus] = useState<{
    checked: boolean;
    completed: boolean;
    unavailable: boolean;
    errorCode?: string;
    errorMessage?: string;
  }>(() => ({
    checked: Boolean(account),
    completed: true,
    unavailable: false,
  }));
  const [setupRetryNonce, setSetupRetryNonce] = useState(0);

  useEffect(() => {
    if (account) {
      setSetupStatus({ checked: true, completed: true, unavailable: false });
      return;
    }
    let cancelled = false;
    let sleepTimer: ReturnType<typeof setTimeout> | null = null;

    const isExplicitServiceOutage = (err: unknown): boolean => {
      if (!err || typeof err !== 'object') return false;
      const e = err as { code?: string; errorCode?: string; status?: number };
      return (
        e.code === 'DB_UNAVAILABLE' ||
        e.errorCode === 'DB_UNAVAILABLE' ||
        e.code === 'SERVICE_UNAVAILABLE' ||
        e.errorCode === 'SERVICE_UNAVAILABLE' ||
        e.status === 503
      );
    };

    (async () => {
      let lastErr: { code?: string; errorCode?: string; status?: number; message?: string } | null = null;
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (cancelled) return;
        try {
          const res = await apiGet<{ setupCompleted?: boolean }>('/setup/status');
          const completed = res?.setupCompleted !== false;
          if (!completed) {
            // Clear stale tokens from any prior environment so setup mode never triggers /auth/* calls
            clearAccessToken();
          }
          if (!cancelled) {
            setSetupStatus({ checked: true, completed, unavailable: false });
          }
          return;
        } catch (err: any) {
          lastErr = err ?? null;
          // Explicit 503 / DB_UNAVAILABLE means the backend is already responding; do not retry blindly or enter setup.
          if (isExplicitServiceOutage(err) || attempt === maxAttempts - 1) {
            break;
          }
          await new Promise<void>((resolve) => {
            sleepTimer = setTimeout(resolve, 600);
          });
        }
      }
      if (!cancelled) {
        const errorCode =
          lastErr?.code ||
          lastErr?.errorCode ||
          (lastErr?.status ? `HTTP_${lastErr.status}` : 'NETWORK_UNAVAILABLE');
        setSetupStatus({
          checked: true,
          completed: true,
          unavailable: true,
          errorCode,
          errorMessage: lastErr?.message,
        });
      }
    })();
    return () => {
      cancelled = true;
      if (sleepTimer) {
        clearTimeout(sleepTimer);
      }
    };
  }, [account, setupRetryNonce]);

  useEffect(() => {
    if (effectiveTenantId && effectiveSessionId && !memberlessMaintenance) {
      realtimeClient.start();

      const unsubKick = realtimeClient.subscribe('session.kicked', () => {
        setNotification('当前账号已在其他终端登录或会话已被管理员下线');
        logout();
      });

      return () => {
        unsubKick();
        realtimeClient.stop();
      };
    } else {
      realtimeClient.stop();
    }
  }, [effectiveTenantId, effectiveSessionId, logout, memberlessMaintenance]);

  const [currentPath, setCurrentPath] = useState<string>(() => {
    return getAdminLogicalPath();
  });

  useEffect(() => {
    if (setupStatus.checked && setupStatus.completed && !setupStatus.unavailable && !ready) {
      bootstrap();
    }
  }, [setupStatus.checked, setupStatus.completed, setupStatus.unavailable, ready, bootstrap]);

  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(getAdminLogicalPath());
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('admin:navigate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('admin:navigate', onPopState);
    };
  }, []);

  const handleNavigate = (path: string) => {
    spaNavigate(path, { emitPopstate: false });
    setCurrentPath(getAdminLogicalPath());
  };

  const getSafeRedirectTarget = (): string => {
    const urlParams = new URLSearchParams(window.location.search);
    const redirect = urlParams.get('redirect');
    if (redirect && isSafeAdminRoute(redirect) && !/^\/(?:login|register|setup)(?:[/?#]|$)/i.test(redirect)) {
      return redirect;
    }
    return '/';
  };

  const handleLoginSuccess = async () => {
    await bootstrap();
    const target = getSafeRedirectTarget();
    spaNavigate(target, { replace: true, emitPopstate: false });
    setCurrentPath(getAdminLogicalPath());
  };

  const handleLogout = async () => {
    await logout();
    spaNavigate('/login', { replace: true, emitPopstate: false });
    setCurrentPath('/login');
  };

  useEffect(() => {
    if (ready && authStage === 'authenticated' && account) {
      const norm = currentPath.toLowerCase();
      if (norm === '/login' || norm.startsWith('/login?') || norm.startsWith('/login/')) {
        const target = getSafeRedirectTarget();
        spaNavigate(target, { replace: true, emitPopstate: false });
        setCurrentPath(getAdminLogicalPath());
      }
    }
  }, [ready, authStage, account, currentPath]);

  // Preserve a protected deep link across the login screen, in logical route space.
  useEffect(() => {
    if (!setupStatus.checked || !setupStatus.completed || setupStatus.unavailable ||
        !ready || account || authStage !== 'unauthenticated') return;
    if (currentPath === '/' || /^\/(?:login|register|setup)(?:\/|$)/i.test(currentPath)) return;
    const destination = currentPath + window.location.search + window.location.hash;
    if (!isSafeAdminRoute(destination)) return;
    spaNavigate('/login?redirect=' + encodeURIComponent(destination), { replace: true, emitPopstate: false });
    setCurrentPath('/login');
  }, [setupStatus.checked, setupStatus.completed, setupStatus.unavailable, ready, account, authStage, currentPath]);

  const handleSwitchTenant = async (tenantId: string) => {
    setNotification(null);
    try {
      await switchTenant(tenantId);
      const newTenant = useAuthStore.getState().currentTenant;
      setNotification(`已成功切换到企业租户: ${newTenant?.name ?? tenantId}`);
    } catch {
      // 错误由 AuthStore 状态机接管并驱动失败视图
    }
  };

  const handleSelectTenantFromDialog = async (tenantId: string) => {
    setShowSelectTenantDialog(false);
    await handleSwitchTenant(tenantId);
  };

  const handleRetrySwitchTenant = async () => {
    try {
      await retrySwitchTenant();
    } catch {
      // 错误由 AuthStore 状态机接管并驱动失败视图
    }
  };

  const shouldRenderLoginPage =
    !account ||
    passwordResetRequired ||
    authStage === 'unauthenticated' ||
    (authStage === 'select_tenant' && !isSwitchingTenant && !tenantSwitchError && !upgradeRequired);

  const dynamicNavItems = useMemo(
    () => (isScopeAligned ? activeRegistry.getNavItems() : []),
    [activeRegistry, isScopeAligned, activeRegistry.getAllExtensions()],
  );
  const dynamicRoutes = useMemo(
    () => (isScopeAligned ? activeRegistry.getRoutes() : []),
    [activeRegistry, isScopeAligned, activeRegistry.getAllExtensions()],
  );
  const staticAppProviders = useMemo(
    () =>
      customExtensions
        .flatMap((ext: any) => ext.customProviders || ext.providers || [])
        .filter((p: AdminCustomProvider) => (p.location || 'app') === 'app'),
    [customExtensions],
  );
  const dynamicProviders = useMemo(
    () => (isScopeAligned ? activeRegistry.getCustomProviders() : []),
    [activeRegistry, isScopeAligned, activeRegistry.getAllExtensions()],
  );
  const allCustomProviders = useMemo(() => {
    const merged: AdminCustomProvider[] = [...customProviders, ...staticAppProviders];
    const seenIds = new Set(merged.map((p) => p.id).filter(Boolean));
    for (const p of dynamicProviders) {
      if (p.id && seenIds.has(p.id)) continue;
      if (merged.includes(p)) continue;
      merged.push(p);
    }
    return merged;
  }, [customProviders, staticAppProviders, dynamicProviders]);

  useEffect(() => {
    if (!setupStatus.checked || setupStatus.unavailable) return;
    const norm = currentPath.toLowerCase();
    if (!setupStatus.completed && norm !== '/setup') {
      spaNavigate('/setup', { replace: true, emitPopstate: false });
      setCurrentPath('/setup');
    } else if (setupStatus.completed && norm === '/setup') {
      spaNavigate('/login', { replace: true, emitPopstate: false });
      setCurrentPath('/login');
    }
  }, [setupStatus.checked, setupStatus.unavailable, setupStatus.completed, currentPath]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const brandName = currentTenant?.brandTitle || platformBranding?.brandTitle || '智搭 AIBase';
    if (setupStatus.unavailable) {
      document.title = `${t('ui:serviceUnavailable.title')} - ${brandName}`;
      return;
    }
    if (!setupStatus.completed) {
      document.title = `首次安装向导 - ${brandName}`;
      return;
    }
    if (shouldRenderLoginPage) {
      document.title = `登录 - ${brandName}`;
      return;
    }
    const tenantSuffix = currentTenant?.name && !currentTenant?.brandTitle ? ` · ${currentTenant.name}` : '';
    document.title = `${brandName}${tenantSuffix}`;
  }, [setupStatus.unavailable, setupStatus.completed, shouldRenderLoginPage, currentTenant?.brandTitle, currentTenant?.name, platformBranding?.brandTitle, t]);

  let content: React.ReactNode;

  if (!setupStatus.checked || (setupStatus.completed && !setupStatus.unavailable && !ready)) {
    content = (
      <div
        data-slot="boot-loading"
        className="flex h-screen w-screen items-center justify-center bg-background"
      >
        <RefreshCw className="size-8 animate-spin text-primary" />
      </div>
    );
  } else if (setupStatus.unavailable) {
    content = (
      <div
        data-slot="service-unavailable"
        className="flex min-h-screen w-screen items-center justify-center bg-background px-4 py-12"
      >
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-sm">
          <div className="mb-4 flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-destructive/20 bg-destructive/10 text-destructive">
              <DatabaseZap className="size-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-foreground">
                {t('ui:serviceUnavailable.title')}
              </h1>
              {setupStatus.errorCode && (
                <p className="font-mono text-xs text-muted-foreground">
                  {t('ui:serviceUnavailable.dbCodeLabel')}: {setupStatus.errorCode}
                </p>
              )}
            </div>
          </div>
          <p className="mb-4 text-sm leading-relaxed text-muted-foreground">
            {t('ui:serviceUnavailable.description')}
          </p>
          <ul className="mb-4 space-y-1.5 rounded-lg bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground">
            <li>• {t('ui:serviceUnavailable.hintNetwork')}</li>
            <li>• {t('ui:serviceUnavailable.hintDatabase')}</li>
          </ul>
          {setupStatus.errorMessage && (
            <div className="mb-5 rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground break-words">
              {setupStatus.errorMessage}
            </div>
          )}
          <Button
            type="button"
            data-testid="retry-connection-btn"
            className="w-full"
            onClick={() => {
              setSetupStatus({ checked: false, completed: true, unavailable: false });
              setSetupRetryNonce((n) => n + 1);
            }}
          >
            <RotateCw className="mr-2 size-4" />
            {t('ui:serviceUnavailable.retry')}
          </Button>
        </div>
      </div>
    );
  } else if (!setupStatus.completed) {
    content = (
      <SetupPage
        onCompleted={async () => {
          clearAccessToken();
          setSetupStatus({ checked: true, completed: true, unavailable: false });
          spaNavigate('/login', { replace: true, emitPopstate: false });
          setCurrentPath('/login');
          await bootstrap();
        }}
      />
    );
  } else if (shouldRenderLoginPage) {
    const norm = currentPath.toLowerCase();
    content =
      norm === '/register' || norm.startsWith('/register?') ? (
        <ResolvedRegisterComponent onSuccess={handleLoginSuccess} />
      ) : (
        <ResolvedLoginComponent onSuccess={handleLoginSuccess} />
      );
  } else {
    content = (
      <>
        <AppShell
          currentPath={currentPath}
          onNavigate={handleNavigate}
          customProviders={allCustomProviders}
          customNavItems={dynamicNavItems}
          customRoutes={dynamicRoutes}
          tenants={tenants}
          currentTenant={currentTenant}
          isSwitchingTenant={isSwitchingTenant}
          switchingTenantId={targetTenantId}
          tenantSwitchError={tenantSwitchError}
          upgradeRequired={upgradeRequired}
          maintenanceLocked={maintenanceContext && !sudoActive}
          onSwitchTenant={handleSwitchTenant}
          onRetrySwitchTenant={handleRetrySwitchTenant}
          onReselectTenant={() => setShowSelectTenantDialog(true)}
          account={account}
          member={member}
          roles={roles}
          permissions={permissions}
          onLogout={handleLogout}
          notification={notification}
        />

        {/* 重新选择企业租户弹窗 */}
        <Dialog open={showSelectTenantDialog} onOpenChange={setShowSelectTenantDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>选择企业工作空间</DialogTitle>
              <DialogDescription>
                请选择您要进入的企业租户，系统将切换组织数据边界
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-2 max-h-72 overflow-y-auto">
              {tenants.map((t) => {
                const isCurrent = currentTenant?.id === t.tenantId;
                return (
                  <button
                    key={t.tenantId}
                    type="button"
                    data-testid={`dialog-tenant-item-${t.tenantId}`}
                    onClick={() => handleSelectTenantFromDialog(t.tenantId)}
                    className={`w-full flex items-center justify-between p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      isCurrent
                        ? 'border-primary bg-primary/5 text-primary'
                        : 'border-border hover:bg-accent text-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <Building2 className="size-5 text-muted-foreground shrink-0" />
                      <div>
                        <div className="text-sm font-semibold">{t.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {t.slug} · {t.region || 'cn-east'}
                        </div>
                      </div>
                    </div>
                    {isCurrent && (
                      <Badge variant="default" className="text-xs">
                        当前
                      </Badge>
                    )}
                  </button>
                );
              })}
            </div>
          </DialogContent>
        </Dialog>

        {/* 凭据升级合规弹窗 */}
        <CredentialUpgradeDialog
          open={upgradeRequired}
          tenantId={upgradeTargetTenantId}
          onCancel={() => {
            useAuthStore.getState().cancelCredentialUpgrade();
          }}
          onSuccess={async () => {
            await switchTenant(upgradeTargetTenantId ?? '');
          }}
        />
      </>
    );
  }

  return (
    <ExtensionProvider registry={activeRegistry} scopeAligned={isScopeAligned}>
      <ProviderPipeline location="app" providers={allCustomProviders}>
        <TooltipProvider delayDuration={100}>
          {content}
          <TenantSudoDialog/>
          <Toaster richColors position="top-right" />
        </TooltipProvider>
      </ProviderPipeline>
    </ExtensionProvider>
  );
}

export default AdminApp;
