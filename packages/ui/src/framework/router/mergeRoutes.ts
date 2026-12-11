import type { StaticRouteConfig } from '../../router/routes.js';
import type { AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common';

export interface MergeRoutesResult {
  mergedRoutes: StaticRouteConfig[];
  conflicts: string[];
}

export function normalizeRoutePath(rawPath: string): string {
  if (!rawPath) return '/';
  let path = rawPath.trim();
  if (!path.startsWith('/')) {
    path = '/' + path;
  }
  while (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path.toLowerCase();
}

export function arePermissionsEqual(a: string[], b: string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

export function mergeRoutes(
  coreStaticRoutes: StaticRouteConfig[] = [],
  extensionRoutes: StaticRouteConfig[] = [],
  navItems: NonNullable<AdminDashboardExtensionConfig['navItems']> = [],
): MergeRoutesResult {
  const conflicts: string[] = [];

  const corePathSet = new Set<string>();
  const normalizedCoreMap = new Map<string, StaticRouteConfig>();

  for (const route of coreStaticRoutes) {
    const normPath = normalizeRoutePath(route.path);
    corePathSet.add(normPath);
    normalizedCoreMap.set(normPath, {
      ...route,
      path: normPath,
    });
  }

  const menuPermissionsByPath = new Map<string, string[][]>();
  for (const item of navItems) {
    if (item.path) {
      const normPath = normalizeRoutePath(item.path);
      const perms = item.requiresPermission || [];
      if (!menuPermissionsByPath.has(normPath)) {
        menuPermissionsByPath.set(normPath, []);
      }
      menuPermissionsByPath.get(normPath)!.push(perms);
    }
  }

  const pluginRouteMap = new Map<string, StaticRouteConfig>();

  for (const extRoute of extensionRoutes) {
    const normPath = normalizeRoutePath(extRoute.path);

    if (corePathSet.has(normPath)) {
      const msg = `[mergeRoutes] Security Violation: Plugin route cannot overwrite core route "${normPath}".`;
      console.warn(msg);
      conflicts.push(msg);
      continue;
    }

    if (pluginRouteMap.has(normPath)) {
      const msg = `[mergeRoutes] Duplicate Route Conflict: Path "${normPath}" already registered. Subsequent registration ignored.`;
      console.warn(msg);
      conflicts.push(msg);
      continue;
    }

    let finalPermissions: string[] | undefined = undefined;
    let isDisabled = false;
    let disabledReason: string | undefined = undefined;

    if (extRoute.requiresPermission !== undefined) {
      finalPermissions = extRoute.requiresPermission;
    } else {
      const pointingMenus = menuPermissionsByPath.get(normPath) || [];

      if (pointingMenus.length === 0) {
        isDisabled = true;
        disabledReason = 'zero_menus';
      } else {
        const firstMenuPerms = Array.from(pointingMenus[0]);
        let isConsistent = true;

        for (let i = 1; i < pointingMenus.length; i++) {
          const currentMenuPerms = Array.from(pointingMenus[i]);
          if (!arePermissionsEqual(firstMenuPerms, currentMenuPerms)) {
            isConsistent = false;
            break;
          }
        }

        if (isConsistent) {
          finalPermissions = firstMenuPerms;
        } else {
          const msg = `[mergeRoutes] Permission Conflict: Multiple menus for route "${normPath}" have conflicting permissions. Route locked.`;
          console.warn(msg);
          conflicts.push(msg);
          isDisabled = true;
          disabledReason = 'conflict';
        }
      }
    }

    pluginRouteMap.set(normPath, {
      path: normPath,
      exact: extRoute.exact,
      requiresPermission: finalPermissions,
      platformOnly: extRoute.platformOnly,
      instanceOperatorOnly: extRoute.instanceOperatorOnly,
      disabled: isDisabled || extRoute.disabled,
      disabledReason: disabledReason || extRoute.disabledReason,
      component: extRoute.component,
    });
  }

  const mergedRoutes: StaticRouteConfig[] = [
    ...Array.from(normalizedCoreMap.values()),
    ...Array.from(pluginRouteMap.values()),
  ];

  return {
    mergedRoutes,
    conflicts,
  };
}
