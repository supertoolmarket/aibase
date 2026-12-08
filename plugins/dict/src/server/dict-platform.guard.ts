
import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';

@Injectable()
export class PlatformOperatorGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req?.user;

    if (!user || !user.accountId) {
      throw new BusinessException('UNAUTHORIZED', '请求未携带有效身份认证凭据', 401);
    }

    if (!Boolean(user.isPlatformOperator || user.isSuperAdmin)) {
      throw new BusinessException('FORBIDDEN', '权限不足：仅限平台运营超管访问平台字典接口', 403);
    }

    return true;
  }
}
