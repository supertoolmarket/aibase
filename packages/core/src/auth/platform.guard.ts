import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { tenants } from '../database/schema.js';
import { SYSTEM_TENANT_SLUG } from './platform-settings.util.js';
import type { RequestContext } from './types.js';

/**
 * 平台访问守卫（宽松）：平台运营（isPlatformOperator）**或**系统租户成员放行。
 * 具体操作权限由 PermissionGuard + @RequirePermissions 权限点控制。
 * ⚠️ 高危操作（平台运营管理 / 全局账号治理 / Sudo）必须改用 PlatformOperatorGuard 严格守卫。
 */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ user?: RequestContext }>();
    const user = req.user;
    if (!user?.accountId) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可访问平台管理接口', 403);
    }
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后再操作', 403);
    }
    // 平台运营：直接放行
    if (user.isPlatformOperator) return true;

    if (!user.tenantId) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可访问平台管理接口', 403);
    }

    // 系统租户普通成员：放行（具体权限点由 PermissionGuard 判定）
    const [sys] = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(or(eq(tenants.slug, SYSTEM_TENANT_SLUG), eq(tenants.isSystem, true)))
      .limit(1);
    if (sys && user.tenantId === sys.id) return true;

    throw new BusinessException('FORBIDDEN', '仅平台运营可访问平台管理接口', 403);
  }
}
