import { SetMetadata, applyDecorators, createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AiPermissionCode, AiSecurityContext } from '@supertoolmarket/ai-agent-core';

export const AI_PERMISSIONS_KEY = 'ai:required_permissions';
export const AI_BYPASS_TRANSFORM_KEY = 'ai:bypass_transform';
export const AI_SECURITY_CONTEXT_REQUEST_KEY = '__aiSecurityContext';

export const AiRequirePermissions = (
  ...permissions: Array<AiPermissionCode | AiPermissionCode[]>
): MethodDecorator & ClassDecorator =>
  SetMetadata(AI_PERMISSIONS_KEY, permissions.flat());

export const AiBypassTransform = (): MethodDecorator & ClassDecorator =>
  applyDecorators(
    SetMetadata(AI_BYPASS_TRANSFORM_KEY, true),
    SetMetadata('admin2:bypass_transform', true),
  );

export const AiCurrentContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AiSecurityContext | undefined => {
    const request = ctx.switchToHttp().getRequest<Record<string, unknown>>();
    return request?.[AI_SECURITY_CONTEXT_REQUEST_KEY] as AiSecurityContext | undefined;
  },
);
