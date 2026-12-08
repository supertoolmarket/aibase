import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';
import type { RequestContext } from './types.js';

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
