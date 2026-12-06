import React, { useState, useEffect, useMemo } from 'react';
import type { AdminCustomProvider, AdminDashboardExtensionConfig } from '@stm/admin-common';
import { RefreshCw, Building2 } from 'lucide-react';
import { Toaster } from 'sonner';
import { spaNavigate } from './router/spaNavigate.js';
import { LoginPage } from './pages/login/LoginPage.js';
import { RegisterPage } from './pages/register/RegisterPage.js';
import { SetupPage } from './pages/setup/SetupPage.js';
import { CredentialUpgradeDialog } from './pages/login/CredentialUpgradeDialog.js';
import { apiGet } from './http/client.js';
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
import { TooltipProvider } from './components/ui/tooltip.js';

export interface AdminAppProps {
  customProviders?: AdminCustomProvider[];
  registry?: ExtensionRegistry;
  customExtensions?: AdminDashboardExtensionConfig[];
}

const EMPTY_PROVIDERS: AdminCustomProvider[] = [];
const EMPTY_EXTENSIONS: AdminDashboardExtensionConfig[] = [];

export function AdminApp({
  customProviders = EMPTY_PROVIDERS,
  registry,
  customExtensions = EMPTY_EXTENSIONS,
}: AdminAppProps) {
  const account = useAuthStore((s) => s.account);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const member = useAuthStore((s) => s.member);
  const roles = useAuthStore((s) => s.roles);
  const permissions = useAuthStore((s) => s.permissions);
  const tenants = useAuthStore((s) => s.tenants);
  const ready = useAuthStore((s) => s.ready);
  const authStage = useAuthStore((s) => s.authStage);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const platformBranding = useAuthStore((s) => s.platformBranding);

  // M2-03 扩展中心与作用域同步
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

  // M2-02 租户切换状态机字段
  const isSwitchingTenant = useAuthStore((s) => s.isSwitchingTenant);
  const tenantSwitchError = useAuthStore((s) => s.tenantSwitchError);
  const targetTenantId = useAuthStore((s) => s.targetTenantId);
  const showSelectTenantDialog = useAuthStore((s) => s.showSelectTenantDialog);
  const sessionId = useAuthStore((s) => s.sessionId);
  const upgradeRequired = useAuthStore((s) => s.upgradeRequired);
  const upgradeTargetTenantId = useAuthStore((s) => s.upgradeTargetTenantId);
  const setUpgradeRequired = useAuthStore((s) => s.setUpgradeRequired);

  // 渲染期同步对齐注册中心作用域：
  // 切换在途或未认证时租户必须为 null，彻底防止切换在途消费旧租户残留资源与在途写入
  const effectiveSessionId = account ? (sessionId || account.id) : null;
  const effectiveTenantId = isSwitchingTenant || authStage !== 'authenticated' ? null : (currentTenant?.id || null);

  // 渲染期判定当前注册中心是否与当前期望作用域一致
  // 若处于在途切换或未认证，或者作用域尚未对齐，动态资源直接返回空，避免首屏残留旧租户脏数据
  const isScopeAligned =
    activeRegistry.getScopeState().sessionId === effectiveSessionId &&
    activeRegistry.getScopeState().tenantId === effectiveTenantId;

  useEffect(() => {
    if (!isScopeAligned) {
      activeRegistry.setScope(effectiveSessionId, effectiveTenantId);
    }
  }, [effectiveSessionId, effectiveTenantId, activeRegistry, isScopeAligned]);

  // Actions
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const logout = useAuthStore((s) => s.logout);
  const switchTenant = useAuthStore((s) => s.switchTenant);
  const retrySwitchTenant = useAuthStore((s) => s.retrySwitchTenant);
  const selectTenant = useAuthStore((s) => s.selectTenant);
  const setShowSelectTenantDialog = useAuthStore((s) => s.setShowSelectTenantDialog);

  const [notification, setNotification] = useState<string | null>(null);
  const [setupStatus, setSetupStatus] = useState<{ checked: boolean; completed: boolean }>(() => ({
    checked: Boolean(account),
    completed: true,
  }));

  useEffect(() => {
    if (account) {
      setSetupStatus({ checked: true, completed: true });
      return;
    }
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 12; attempt++) {
        if (cancelled) return;
        try {
          const res = await apiGet<{ setupCompleted?: boolean }>('/setup/status');
          if (!cancelled) {
            setSetupStatus({ checked: true, completed: res?.setupCompleted !== false });
          }
          return;
        } catch {
          if (attempt < 11) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      }
      if (!cancelled) {
        setSetupStatus({ checked: true, completed: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account]);

  // 挂载全平台多路复用实时长连接
  useEffect(() => {
    if (effectiveTenantId && effectiveSessionId) {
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
  }, [effectiveTenantId, effectiveSessionId, logout]);

  // 路由状态
  const [currentPath, setCurrentPath] = useState<string>(() => {
    return window.location.pathname;
  });

  useEffect(() => {
    if (!ready) {
      bootstrap();
    }
  }, [ready, bootstrap]);

  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(window.location.pathname);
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
    setCurrentPath(path);
  };

  const getSafeRedirectTarget = (): string => {
    const urlParams = new URLSearchParams(window.location.search);
    const redirect = urlParams.get('redirect');
    if (redirect && redirect.startsWith('/') && !redirect.startsWith('/login')) {
      return redirect;
    }
    return '/';
  };

  const handleLoginSuccess = async () => {
    await bootstrap();
    const target = getSafeRedirectTarget();
    spaNavigate(target, { replace: true, emitPopstate: false });
    setCurrentPath(target);
  };

  const handleLogout = async () => {
    await logout();
    spaNavigate('/login', { replace: true, emitPopstate: false });
    setCurrentPath('/login');
  };

  // 当已认证用户停留在或意外访问 /login（如历史记录、直接键入或登录后残留），平滑自动重定向至工作台或目标页，杜绝出现 404
  useEffect(() => {
    if (ready && authStage === 'authenticated' && account) {
      const norm = currentPath.toLowerCase();
      if (norm === '/login' || norm.startsWith('/login?') || norm.startsWith('/login/')) {
        const target = getSafeRedirectTarget();
        window.history.replaceState({}, '', target);
        setCurrentPath(target);
      }
    }
  }, [ready, authStage, account, currentPath]);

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

  // 聚合动态扩展的菜单、路由与上下文提供者（未对齐或在途期间一律为 []，杜绝首屏消费旧租户资源）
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
    if (!setupStatus.checked) return;
    const norm = currentPath.toLowerCase();
    if (!setupStatus.completed && norm !== '/setup') {
      window.history.replaceState({}, '', '/setup');
      setCurrentPath('/setup');
    } else if (setupStatus.completed && norm === '/setup') {
      window.history.replaceState({}, '', '/login');
      setCurrentPath('/login');
    }
  }, [setupStatus.checked, setupStatus.completed, currentPath]);

  // 动态同步浏览器标签页标题（优先租户自定义品牌标题，回退登录前品牌配置，再回退默认 智搭 AIBase）
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const brandName = currentTenant?.brandTitle || platformBranding?.brandTitle || '智搭 AIBase';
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
  }, [setupStatus.completed, shouldRenderLoginPage, currentTenant?.brandTitle, currentTenant?.name, platformBranding?.brandTitle]);

  let content: React.ReactNode;

  if (!setupStatus.checked || !ready) {
    content = (
      <div
        data-slot="boot-loading"
        className="flex h-screen w-screen items-center justify-center bg-background"
      >
        <RefreshCw className="size-8 animate-spin text-primary" />
      </div>
    );
  } else if (!setupStatus.completed) {
    content = (
      <SetupPage
        onCompleted={async () => {
          setSetupStatus({ checked: true, completed: true });
          window.history.replaceState({}, '', '/login');
          setCurrentPath('/login');
          await bootstrap();
        }}
      />
    );
  } else if (shouldRenderLoginPage) {
    const norm = currentPath.toLowerCase();
    content =
      norm === '/register' || norm.startsWith('/register?') ? (
        <RegisterPage onSuccess={handleLoginSuccess} />
      ) : (
        <LoginPage onSuccess={handleLoginSuccess} />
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

  // 应用根级 Provider 管道包裹全站所有状态机与视图，外层注入扩展上下文
  return (
    <ExtensionProvider registry={activeRegistry} scopeAligned={isScopeAligned}>
      <ProviderPipeline location="app" providers={allCustomProviders}>
        <TooltipProvider delayDuration={100}>
          {content}
          <Toaster richColors position="top-right" />
        </TooltipProvider>
      </ProviderPipeline>
    </ExtensionProvider>
  );
}

export default AdminApp;
