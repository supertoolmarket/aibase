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
  if (disabled) {
    return (
      <ForbiddenView
        onBackToWorkbench={onBackToWorkbench}
        disabledReason={disabledReason}
        requiredPermissions={requiresPermission}
      />
    );
  }

  if (platformOnly && !isPlatformOperator) {
    return (
      <ForbiddenView
        onBackToWorkbench={onBackToWorkbench}
        requiredPermissions={['platform:operator']}
      />
    );
  }

  if (!requiresPermission || requiresPermission.length === 0) {
    return <>{children}</>;
  }

  if (permissions.includes('*')) {
    return <>{children}</>;
  }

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
