import React from 'react';
import { ForbiddenView } from '../pages/views/ForbiddenView.js';

export interface RouteGuardProps {
  requiresPermission?: string[];
  permissions?: string[];
  platformOnly?: boolean;
  isPlatformOperator?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onBackToWorkbench?: () => void;
  children: React.ReactNode;
}

export function RouteGuard({
  requiresPermission,
  permissions = [],
  platformOnly,
  isPlatformOperator = false,
  disabled,
  disabledReason,
  onBackToWorkbench,
  children,
}: RouteGuardProps) {
  // 1. 禁用状态前置铁律：因关联菜单清零或多菜单冲突而锁死的路由，绝不允许放行（包括超级管理员 * 通配符）
  if (disabled) {
    return (
      <ForbiddenView
        onBackToWorkbench={onBackToWorkbench}
        disabledReason={disabledReason}
        requiredPermissions={requiresPermission}
      />
    );
  }

  // 1.5 平台运营官专属路由强拦截（业务租户超管即使持 * 通配符也不得越权访问）
  if (platformOnly && !isPlatformOperator) {
    return (
      <ForbiddenView
        onBackToWorkbench={onBackToWorkbench}
        requiredPermissions={['platform:operator']}
      />
    );
  }

  // 2. 未设置权限要求的路由全员公开
  if (!requiresPermission || requiresPermission.length === 0) {
    return <>{children}</>;
  }

  // 3. 超级管理员通配符
  if (permissions.includes('*')) {
    return <>{children}</>;
  }

  // 4. 判定是否满足任一要求权限
  const hasAuth = requiresPermission.some((code) => permissions.includes(code));

  if (!hasAuth) {
    return (
      <ForbiddenView
        onBackToWorkbench={onBackToWorkbench}
        requiredPermissions={requiresPermission}
      />
    );
  }

  return <>{children}</>;
}
