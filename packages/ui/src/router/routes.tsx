import { canOperateInstance } from '@supertoolmarket/admin-common';
import React, { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { RouteGuard } from './RouteGuard.js';
import { RouteErrorBoundary } from '../framework/router/RouteErrorBoundary.js';
import {
  mergeRoutes,
  normalizeRoutePath,
} from '../framework/router/mergeRoutes.js';
import { WorkbenchView, type WorkbenchViewProps } from '../pages/views/WorkbenchView.js';
import { PlaceholderView } from '../pages/views/PlaceholderView.js';
import { NotFoundView } from '../pages/views/NotFoundView.js';
import { MembersListPage } from '../pages/system/members/MembersListPage.js';
import { RolesListPage } from '../pages/system/roles/RolesListPage.js';
import { TenantSettingsPage } from '../pages/system/settings/TenantSettingsPage.js';
import { SystemSettingsPage } from '../pages/system/settings/SystemSettingsPage.js';
import { SecurityPage } from '../pages/security/SecurityPage.js';
import { SessionsPage } from '../pages/system/sessions/SessionsPage.js';
import { MenuLayoutPage } from '../pages/system/menu-layout/MenuLayoutPage.js';
import { DEFAULT_CORE_NAV_ITEMS, buildMergedNavTree } from '../components/sidebar/defaultNav.js';
import { collectDisabledMenuPaths } from '../components/sidebar/filterMenuByPermissions.js';
import { PlatformTenantsPage } from '../pages/platform/PlatformTenantsPage.js';
import { PlatformAccountsPage } from '../pages/platform/PlatformAccountsPage.js';
import { PlatformSettingsPage } from '../pages/platform/PlatformSettingsPage.js';
import { useAuthStore } from '../stores/auth.store.js';
import type { DashboardComponent, AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common';

export interface StaticRouteConfig {
  path: string;
  exact?: boolean;
  requiresPermission?: string[];
  platformOnly?: boolean;
  instanceOperatorOnly?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  component: DashboardComponent<any>;
}

export const CORE_STATIC_ROUTES: StaticRouteConfig[] = [
  {
    path: '/',
    exact: true,
    component: (props: WorkbenchViewProps) => <WorkbenchView {...props} />,
  },
  {
    path: '/system/members',
    requiresPermission: ['sys:user:list', 'sys:member:list'],
    component: () => <MembersListPage />,
  },
  {
    path: '/system/roles',
    requiresPermission: ['sys:role:list'],
    component: () => <RolesListPage />,
  },
  {
    path: '/system/settings',
    requiresPermission: ['sys:tenant:manage', 'sys:config:manage'],
    component: () => <TenantSettingsPage />,
  },
  {
    path: '/system/settings/system',
    requiresPermission: ['sys:tenant:manage', 'sys:config:manage', 'menu:system-settings'],
    component: () => <SystemSettingsPage />,
  },
  {
    path: '/system/sessions',
    component: () => <SessionsPage />,
  },
  {
    path: '/system/menu-layout',
    requiresPermission: ['menu:menu-layout'],
    component: () => <MenuLayoutPage />,
  },
  {
    path: '/security',
    component: () => <SecurityPage />,
  },
  {
    path: '/system/accounts',
    instanceOperatorOnly: true,
    component: () => <PlatformAccountsPage />,
  },
  {
    path: '/platform/tenants',
    platformOnly: true,
    component: () => <PlatformTenantsPage />,
  },
  {
    path: '/platform/accounts',
    platformOnly: true,
    component: () => <PlatformAccountsPage />,
  },
  {
    path: '/platform/settings',
    platformOnly: true,
    component: () => <PlatformSettingsPage />,
  },
];

export interface RouterOutletProps {
  currentPath: string;
  permissions?: string[];
  onNavigate?: (path: string) => void;
  customRoutes?: StaticRouteConfig[];
  navItems?: NonNullable<AdminDashboardExtensionConfig['navItems']>;
  workbenchProps?: WorkbenchViewProps;
}

export function RouterOutlet({
  currentPath,
  permissions = [],
  onNavigate,
  customRoutes = [],
  navItems = [],
  workbenchProps,
}: RouterOutletProps) {
  const { t } = useTranslation();
  const normCurrentPath = React.useMemo(() => normalizeRoutePath(currentPath), [currentPath]);

  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const tenantIsSuperAdmin = useAuthStore((s) => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const isSystemTenant = Boolean(
    currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
  );

  const { mergedRoutes } = React.useMemo(() => {
    return mergeRoutes(CORE_STATIC_ROUTES, customRoutes, navItems);
  }, [customRoutes, navItems]);

  const menuLayout = useAuthStore((s) => s.menuLayout);

  const disabledMenuPaths = React.useMemo(() => {
    const mergedTree = buildMergedNavTree(DEFAULT_CORE_NAV_ITEMS, navItems as any);
    return collectDisabledMenuPaths(mergedTree, menuLayout);
  }, [navItems, menuLayout]);

  const matchedRoute = mergedRoutes.find((r) => normalizeRoutePath(r.path) === normCurrentPath);

  if (!matchedRoute) {
    if (normCurrentPath === '/login') {
      return <WorkbenchView {...workbenchProps} />;
    }
    return <NotFoundView path={currentPath} onBackToWorkbench={() => onNavigate?.('/')} />;
  }

  const isLayoutDisabled =
    normCurrentPath !== '/system/menu-layout' && disabledMenuPaths.has(normCurrentPath);
  const ViewComp = matchedRoute.component;

  return (
    <RouteGuard
      requiresPermission={matchedRoute.requiresPermission}
      permissions={permissions}
      platformOnly={matchedRoute.platformOnly}
      instanceOperatorOnly={matchedRoute.instanceOperatorOnly}
      isInstanceOperator={canOperateInstance({ deploymentMode, isSystemTenant, isPlatformOperator, hasTenantContext: Boolean(currentTenant), isTenantSuperAdmin: tenantIsSuperAdmin, passwordResetRequired })}
      isPlatformOperator={isPlatformOperator && deploymentMode !== 'singleTenant' && isSystemTenant}
      disabled={matchedRoute.disabled || isLayoutDisabled}
      disabledReason={
        isLayoutDisabled
          ? '该功能模块已被租户管理员隐藏停用'
          : matchedRoute.disabledReason
      }
      onBackToWorkbench={() => onNavigate?.('/')}
    >
      <RouteErrorBoundary
        key={matchedRoute.path}
        routePath={matchedRoute.path}
        onBackToWorkbench={() => onNavigate?.('/')}
      >
        <Suspense
          fallback={<div role="status" className="p-6 text-sm text-muted-foreground">{t('common:loading')}</div>}
        >
          <ViewComp {...(matchedRoute.path === '/' ? workbenchProps : {})} />
        </Suspense>
      </RouteErrorBoundary>
    </RouteGuard>
  );
}
