import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { tenants } from '../database/schema.js';
import { SYSTEM_TENANT_SLUG } from './platform-settings.util.js';
import type { RequestContext } from './types.js';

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
    if (user.platformMaintenance) throw new BusinessException('FORBIDDEN','企业运维会话不能执行平台治理操作',403);
    if (user.isPlatformOperator) return true;

    if (!user.tenantId) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可访问平台管理接口', 403);
    }

    const [sys] = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(or(eq(tenants.slug, SYSTEM_TENANT_SLUG), eq(tenants.isSystem, true)))
      .limit(1);
    if (sys && user.tenantId === sys.id) return true;

    throw new BusinessException('FORBIDDEN', '仅平台运营可访问平台管理接口', 403);
  }
}
