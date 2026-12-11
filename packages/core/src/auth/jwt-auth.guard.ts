import { ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { enterSecurityContext } from '../database/internal-security-context.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';
import type { RequestContext } from './types.js';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(@Optional() private readonly reflector?: Reflector) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector) {
      const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (isPublic) {
        return true;
      }
    }

    const valid = (await super.canActivate(context)) as boolean;
    if (!valid) return false;

    const req = context.switchToHttp().getRequest();
    const user = req.user as RequestContext | undefined;
    if (user && user.accountId) {
      enterSecurityContext({
        accountId: user.accountId,
        tenantId: user.tenantId,
        isPlatformOperator: user.isPlatformOperator,
        tokenType: user.tokenType,
        sessionId: user.sessionId,
        membershipId: user.membershipId,
            platformMaintenance: user.platformMaintenance,
        credentialVersion: user.credentialVersion,
      });
    }
    return true;
  }
}
