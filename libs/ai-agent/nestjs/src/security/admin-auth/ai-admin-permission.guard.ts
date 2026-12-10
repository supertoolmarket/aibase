import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AI_SECURITY_CONTEXT_RESOLVER,
  BusinessException,
  ErrorCode,
  type AiPermissionCode,
  type AiSecurityContext,
  type AiSecurityContextResolver,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_PERMISSIONS_KEY,
  AI_SECURITY_CONTEXT_REQUEST_KEY,
} from './ai-permissions.decorator';

@Injectable()
export class AiAdminPermissionGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(Reflector)
    private readonly reflector: Reflector = new Reflector(),
    @Optional()
    @Inject(AI_SECURITY_CONTEXT_RESOLVER)
    private readonly resolver?: AiSecurityContextResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Record<string, unknown>>();
    let secCtx = request?.[AI_SECURITY_CONTEXT_REQUEST_KEY] as AiSecurityContext | undefined;

    if (!secCtx && this.resolver) {
      secCtx = (await this.resolver(request)) ?? undefined;
    }

    if (!secCtx) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        'Missing AI security context',
      );
    }

    if (request) {
      request[AI_SECURITY_CONTEXT_REQUEST_KEY] = secCtx;
    }

    const required = this.reflector.getAllAndOverride<AiPermissionCode[]>(
      AI_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!required || required.length === 0) {
      return true;
    }

    if (secCtx.isSuperAdmin || secCtx.isPlatformOperator || secCtx.permissions.includes('*')) {
      return true;
    }

    const allowed = required.some((perm) => secCtx!.permissions.includes(perm));
    if (!allowed) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Missing required permission: ${required.join(' or ')}`,
      );
    }

    return true;
  }
}
