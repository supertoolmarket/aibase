import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { BusinessException } from '@stm/admin-common';
import type { RequestContext } from './types.js';

/**
 * 平台运营严格守卫：仅 `isPlatformOperator = true` 放行。
 * 用于高危操作（平台运营管理 / 全局账号治理 / Sudo 提权），防止平台租户普通成员自我提权。
 */
@Injectable()
export class PlatformOperatorGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ user?: RequestContext }>();
    if (!req.user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可执行此高危操作', 403);
    }
    if (req.user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后再操作', 403);
    }
    return true;
  }
}
