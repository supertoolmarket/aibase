import React from 'react';
import { RefreshCw } from 'lucide-react';
import { spaNavigate } from '../router/spaNavigate.js';
import { SidebarProvider } from '../components/ui/sidebar.js';
import { SidebarNav } from '../components/sidebar/SidebarNav.js';
import { Header } from './Header.js';
import { LayoutProvidersWrapper } from './ProviderPipeline.js';
import { RouterOutlet, type StaticRouteConfig } from '../router/routes.js';
import { TenantSwitchErrorView } from '../pages/views/TenantSwitchErrorView.js';
import { ForbiddenView } from '../pages/views/ForbiddenView.js';
import type { TenantBrief, AccountBrief, MemberBrief, RoleBrief } from '../stores/auth.store.js';
import type { NavMenuItem } from '../components/sidebar/filterMenuByPermissions.js';
import type { AdminCustomProvider } from '@stm/admin-common';
import { useExtensionSidePanels } from '../framework/extensions/ExtensionContext.js';
import { SlotErrorBoundary } from '../framework/slots/SlotErrorBoundary.js';

export interface AppShellProps {
  currentPath?: string;
  onNavigate?: (path: string) => void;
  customNavItems?: NavMenuItem[];
  customRoutes?: StaticRouteConfig[];
  customProviders?: AdminCustomProvider[];
  tenants?: TenantBrief[];
  currentTenant?: { id: string; name: string; slug?: string; logo?: string | null; brandTitle?: string | null; region?: string } | null;
  isSwitchingTenant?: boolean;
  switchingTenantId?: string | null;
  tenantSwitchError?: string | null;
  upgradeRequired?: boolean;
  onSwitchTenant?: (tenantId: string) => void | Promise<void>;
  onRetrySwitchTenant?: () => void | Promise<void>;
  onReselectTenant?: () => void;
  account?: AccountBrief | null;
  member?: MemberBrief | null;
  roles?: RoleBrief[];
  permissions?: string[];
  onLogout?: () => void;
  notification?: string | null;
  children?: React.ReactNode;
}

export function AppShell({
  currentPath = '/',
  onNavigate,
  customNavItems = [],
  customRoutes = [],
  customProviders = [],
  tenants = [],
  currentTenant,
  isSwitchingTenant = false,
  switchingTenantId,
  tenantSwitchError,
  upgradeRequired = false,
  onSwitchTenant,
  onRetrySwitchTenant,
  onReselectTenant,
  account,
  member,
  roles = [],
  permissions = [],
  onLogout,
  notification,
  children,
}: AppShellProps) {
  const sidePanels = useExtensionSidePanels('right');
  const [sudoRequiredMsg, setSudoRequiredMsg] = React.useState<string | null>(null);
  const isSystemTenant = Boolean(
    currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
  );
  const isSystemTenantRef = React.useRef(isSystemTenant);
  isSystemTenantRef.current = isSystemTenant;

  const isScopeBlocked = Boolean(
    isSwitchingTenant || switchingTenantId || upgradeRequired || tenantSwitchError,
  );
  const isScopeBlockedRef = React.useRef(isScopeBlocked);
  isScopeBlockedRef.current = isScopeBlocked;

  React.useEffect(() => {
    setSudoRequiredMsg(null);
  }, [currentPath, currentTenant?.id]);

  React.useEffect(() => {
    const onSudoRequired = (ev: Event) => {
      if (isSystemTenantRef.current || isScopeBlockedRef.current) {
        setSudoRequiredMsg(null);
        return;
      }
      const msg = (ev as CustomEvent<{ message?: string }>).detail?.message;
      setSudoRequiredMsg(
        msg || '跨租户安全隔离：查看或操作该租户数据前，请先在「安全中心」申请 Sudo 临时提权并获批',
      );
    };
    const onSudoChanged = () => setSudoRequiredMsg(null);
    window.addEventListener('admin:sudo-required', onSudoRequired);
    window.addEventListener('admin:sudo-changed', onSudoChanged);
    return () => {
      window.removeEventListener('admin:sudo-required', onSudoRequired);
      window.removeEventListener('admin:sudo-changed', onSudoChanged);
    };
  }, []);
  const visibleRightSidePanels = React.useMemo(() => {
    if (isScopeBlocked) return [];
    return sidePanels.filter((panel) => {
      if (!panel.requiresPermission || panel.requiresPermission.length === 0) return true;
      if (!permissions) return false;
      if (permissions.includes('*')) return true;
      return panel.requiresPermission.every((p: string) => permissions.includes(p));
    });
  }, [sidePanels, isScopeBlocked, permissions]);

  return (
    <SidebarProvider>
      <div
        data-slot="app-shell"
        data-testid="app-shell-root"
        className="flex h-screen w-full overflow-hidden bg-background"
      >
        {/* 左侧可折叠全站侧边栏（含顶部租户切换、三层折叠导航与底部个人档案，对齐 Admin 1.0） */}
        <SidebarNav
          currentPath={currentPath}
          onNavigate={onNavigate}
          permissions={permissions}
          customNavItems={customNavItems}
          tenants={tenants}
          currentTenant={currentTenant}
          isSwitchingTenant={isSwitchingTenant}
          switchingTenantId={switchingTenantId}
          tenantSwitchError={tenantSwitchError}
          onSwitchTenant={onSwitchTenant}
          account={account}
          member={member}
          roles={roles}
          onLogout={onLogout}
        />

        {/* 右侧主布局视口 */}
        <div className="relative flex flex-1 flex-col min-w-0 h-full overflow-hidden">
          {/* 吸顶顶栏 */}
          <Header
            currentPath={currentPath}
            onNavigate={onNavigate}
            customNavItems={customNavItems}
            tenants={tenants}
            currentTenant={currentTenant}
            isSwitchingTenant={isSwitchingTenant}
            switchingTenantId={switchingTenantId}
            tenantSwitchError={tenantSwitchError}
            onSwitchTenant={onSwitchTenant}
            account={account}
            member={member}
            roles={roles}
            permissions={permissions}
            onLogout={onLogout}
          />

          {/* 主工作区滚动视口 */}
          <main className="flex-1 flex flex-col min-h-0 overflow-y-auto bg-muted/20 relative">
            {isSwitchingTenant ? (
              // 租户切换在途加载视口：停止挂载旧租户业务组件与布局 Provider，物理阻断旧上下文
              <div
                data-testid="tenant-switching-backdrop"
                className="flex flex-1 h-full min-h-[400px] items-center justify-center p-6 select-none"
              >
                <div className="flex flex-col items-center gap-3 p-6 rounded-xl bg-card border border-border shadow-lg">
                  <RefreshCw className="size-8 animate-spin text-primary" />
                  <span className="text-sm font-medium text-foreground">
                    正在切换租户工作空间...
                  </span>
                  <span className="text-xs text-muted-foreground">
                    安全重置组织边界与行级权限上下文
                  </span>
                </div>
              </div>
            ) : upgradeRequired ? (
              // 凭据升级待处理视口：停止挂载旧租户业务组件与布局 Provider，物理阻断副作用
              <div
                data-testid="upgrade-pending-backdrop"
                className="flex flex-1 h-full min-h-[400px] items-center justify-center p-6 select-none"
              >
                <div className="flex flex-col items-center gap-3 p-6 rounded-xl bg-card border border-border shadow-lg">
                  <RefreshCw className="size-8 animate-spin text-primary" />
                  <span className="text-sm font-medium text-foreground">
                    等待完成安全凭据升级...
                  </span>
                  <span className="text-xs text-muted-foreground">
                    目标租户要求更高安全合规策略，请在弹窗中完成升级或取消
                  </span>
                </div>
              </div>
            ) : tenantSwitchError ? (
              // 租户切换失败专属展示态
              <TenantSwitchErrorView
                errorMessage={tenantSwitchError}
                targetTenantId={switchingTenantId}
                onRetry={onRetrySwitchTenant}
                onReselectTenant={onReselectTenant}
                isRetrying={isSwitchingTenant}
              />
            ) : sudoRequiredMsg && !isSystemTenant && currentPath !== '/security' ? (
              // 集中式 Sudo 提权拦截页（与 403 ForbiddenView 风格完全一致，无需逐页单独判断）
              <ForbiddenView
                sudoRequired
                onGoToSecurity={() => (onNavigate ? onNavigate('/security') : spaNavigate('/security'))}
                onBackToWorkbench={() => (onNavigate ? onNavigate('/') : spaNavigate('/'))}
              />
            ) : (
              // 布局级 Provider 管道（基于租户唯一 ID 绑定 Key，确保切租户彻底重建）
              <LayoutProvidersWrapper
                providers={customProviders}
                tenantKey={currentTenant?.id}
              >
                {children ?? (
                  <RouterOutlet
                    currentPath={currentPath}
                    permissions={permissions}
                    onNavigate={onNavigate}
                    customRoutes={customRoutes}
                    navItems={customNavItems}
                    workbenchProps={{
                      account,
                      currentTenant,
                      member,
                      roles,
                      permissions,
                      notification,
                    }}
                  />
                )}
              </LayoutProvidersWrapper>
            )}
          </main>
        </div>

        {/* 右侧通用停靠面板插槽（切租户/凭据升级/异常态自动卸载，防止跨租户泄露） */}
        {!isScopeBlocked &&
          visibleRightSidePanels.map((panel) => {
            const Comp = panel.component;
            const panelKey = `${currentTenant?.id || 'none'}-${panel.id}`;
            return (
              <SlotErrorBoundary key={panelKey} slotId={`side-panel:${panel.id}`}>
                <Comp
                  tenantId={currentTenant?.id || null}
                  account={account}
                  member={member}
                />
              </SlotErrorBoundary>
            );
          })}
      </div>
    </SidebarProvider>
  );
}
