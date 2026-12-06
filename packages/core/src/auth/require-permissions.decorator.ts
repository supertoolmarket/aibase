import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSIONS_KEY = 'admin2:require_permissions';

export interface RequirePermissionsOptions {
  mode?: 'any' | 'all';
}

export interface RequirePermissionsMetadata {
  permissions: string[];
  mode: 'any' | 'all';
}

export const RequirePermissions = (
  permissions: string | string[],
  options?: RequirePermissionsOptions,
) => {
  const permArray = Array.isArray(permissions) ? permissions : [permissions];
  const metadata: RequirePermissionsMetadata = {
    permissions: permArray,
    mode: options?.mode || 'any',
  };
  return SetMetadata(REQUIRE_PERMISSIONS_KEY, metadata);
};
