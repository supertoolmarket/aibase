import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { BusinessException, canOperateInstance } from '@supertoolmarket/admin-common';
import { AuthService } from './auth.service.js';
import type { RequestContext } from './types.js';

/** Use only for explicitly instance-wide maintenance, never to replace platform-only guards wholesale. */
@Injectable()
export class InstanceOperatorGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest<{user?: RequestContext}>().user;
    if (!user?.accountId || user.tokenType !== 'access' || !user.tenantId || !user.membershipId || user.passwordResetRequired) throw new BusinessException('FORBIDDEN', '仅实例运维管理员可执行此操作', 403);
    const scope = await this.auth.getInstanceMaintenanceScope(user.tenantId);
    if (!scope || !canOperateInstance({
      deploymentMode: scope.deploymentMode,
      hasTenantContext: Boolean(user.tenantId && user.membershipId),
      isSystemTenant: scope.isSystemTenant,
      isPlatformOperator: user.isPlatformOperator,
      isTenantSuperAdmin: user.tenantIsSuperAdmin,
      passwordResetRequired: user.passwordResetRequired,
    })) throw new BusinessException('FORBIDDEN', '仅实例运维管理员可执行此操作', 403);
    return true;
  }
}
