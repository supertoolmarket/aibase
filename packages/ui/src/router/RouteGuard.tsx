import React from 'react';
import { ForbiddenView } from '../pages/views/ForbiddenView.js';

export interface RouteGuardProps {
  requiresPermission?: string[];
  permissions?: string[];
  platformOnly?: boolean;
  instanceOperatorOnly?: boolean;
  isInstanceOperator?: boolean;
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
  instanceOperatorOnly,
  isInstanceOperator,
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

  if (instanceOperatorOnly && !isInstanceOperator) {
    return <ForbiddenView onBackToWorkbench={onBackToWorkbench} requiredPermissions={['instance:operator']} />;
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
