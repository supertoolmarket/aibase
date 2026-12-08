import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { PermissionGuard, REQUIRE_PERMISSIONS_KEY } from '@supertoolmarket/admin-core';

@Injectable()
export class ModuleGraphPermissionGuard implements CanActivate {
  constructor(private readonly permissionGuard: PermissionGuard) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    if (!Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, handler)) {
      Reflect.defineMetadata(
        REQUIRE_PERMISSIONS_KEY,
        { permissions: ['menu:module-graph'], mode: 'any' },
        handler,
      );
    }
    return this.permissionGuard.canActivate(context);
  }
}
