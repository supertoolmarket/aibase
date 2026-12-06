import type { StaticRouteConfig } from '../../router/routes.js';
import type { AdminDashboardExtensionConfig } from '@stm/admin-common';

export interface MergeRoutesResult {
  mergedRoutes: StaticRouteConfig[];
  conflicts: string[];
}

/**
 * 路径规范化：小写化、去除末尾多余斜杠（保持单根斜杠 /）
 */
export function normalizeRoutePath(rawPath: string): string {
  if (!rawPath) return '/';
  let path = rawPath.trim();
  if (!path.startsWith('/')) {
    path = '/' + path;
  }
  // 移除多余尾部斜杠，但保留根路径 '/'
  while (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path.toLowerCase();
}

/**
 * 比较两个权限码数组是否集合等价（严格基于 Set 去重后的大小与成员双向比对）
 */
export function arePermissionsEqual(a: string[], b: string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

/**
 * 动态路由与核心静态路由合流解析器
 * 核心铁律：
 * 1. 核心静态路由（CORE_STATIC_ROUTES）绝对不可被插件路由覆盖或篡改；
 * 2. 插件间路径冲突：同路径先注册者生效，后续重复注册被安全忽略并记录警告；
 * 3. 路由显式声明具有绝对权威（显式定义 requiresPermission: ['code'] 或显式全员公开 []）；
 * 4. 路由未显式声明权限时：
 *    - 关联单一或一致菜单：安全继承菜单声明的权限；
 *    - 关联多个菜单但权限不一致：直接将路由锁死为 403 禁用（disabled: true），拒绝模糊放行；
 *    - 依赖继承但失去所有关联菜单（菜单清零/切租户）：严禁退化为公开项，自动锁死为 403 禁用（disabled: true）。
 */
export function mergeRoutes(
  coreStaticRoutes: StaticRouteConfig[] = [],
  extensionRoutes: StaticRouteConfig[] = [],
  navItems: NonNullable<AdminDashboardExtensionConfig['navItems']> = [],
): MergeRoutesResult {
  const conflicts: string[] = [];

  // 1. 规范化核心静态路由并建立防篡改集合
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

  // 2. 建立菜单路径 -> 权限码集合的多维索引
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

  // 3. 逐个合并插件动态路由
  const pluginRouteMap = new Map<string, StaticRouteConfig>();

  for (const extRoute of extensionRoutes) {
    const normPath = normalizeRoutePath(extRoute.path);

    // 核心路由防篡改铁律
    if (corePathSet.has(normPath)) {
      const msg = `[mergeRoutes] Security Violation: Plugin route cannot overwrite core route "${normPath}".`;
      console.warn(msg);
      conflicts.push(msg);
      continue;
    }

    // 重复插件路径决胜：先注册项生效
    if (pluginRouteMap.has(normPath)) {
      const msg = `[mergeRoutes] Duplicate Route Conflict: Path "${normPath}" already registered. Subsequent registration ignored.`;
      console.warn(msg);
      conflicts.push(msg);
      continue;
    }

    // 计算权威权限策略与禁用状态（独立布尔状态，严禁使用伪权限码字符串，彻底杜绝超管通配符越权）
    let finalPermissions: string[] | undefined = undefined;
    let isDisabled = false;
    let disabledReason: string | undefined = undefined;

    if (extRoute.requiresPermission !== undefined) {
      // 场景 A & B：路由自身显式声明（显式权限或显式空数组全员公开）
      finalPermissions = extRoute.requiresPermission;
    } else {
      // 场景 C & D：路由未显式声明，需考量关联菜单
      const pointingMenus = menuPermissionsByPath.get(normPath) || [];

      if (pointingMenus.length === 0) {
        // 清零阻断铁律：依赖继承但当前无任何关联菜单，严禁退化为公开，锁定为 403 禁用
        isDisabled = true;
        disabledReason = 'zero_menus';
      } else {
        // 检查所有指向菜单的权限是否一致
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
          // 菜单权限一致，安全继承
          finalPermissions = firstMenuPerms;
        } else {
          // 菜单权限冲突，拒绝模糊放行，锁定为冲突禁用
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
