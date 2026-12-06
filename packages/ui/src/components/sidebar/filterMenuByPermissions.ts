import type { TenantMenuLayoutSnapshot } from '../../stores/auth.store.js';

/**
 * 菜单项定义契约
 */
export interface NavMenuItem {
  code: string;
  label: string;
  path: string;
  icon?: string;
  parentCode?: string;
  order?: number;
  requiresPermission?: string[];
  i18nKey?: string;
  labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
  defaultCollapsed?: boolean;
  collapsible?: boolean;
  badge?: string;
  /** 仅平台运营官（多租户模式下）可见 */
  platformOnly?: boolean;
  children?: NavMenuItem[];
}

export interface MenuFilterOptions {
  isPlatformOperator?: boolean;
  deploymentMode?: 'singleTenant' | 'multiTenant';
  isSystemTenant?: boolean;
}

export const PROTECTED_MENU_CODES = new Set(['system', 'system_menu_layout']);

/**
 * 判断单个菜单项是否满足权限要求
 */
export function isMenuItemAllowed(
  item: NavMenuItem,
  permissions: string[] | Set<string>,
): boolean {
  if (!item.requiresPermission || item.requiresPermission.length === 0) {
    return true; // 未声明权限要求的菜单全员公开
  }

  const permSet = permissions instanceof Set ? permissions : new Set(permissions);
  if (permSet.has('*')) {
    return true; // 超级管理员持有通配符
  }

  return item.requiresPermission.some((code) => permSet.has(code));
}

function cloneNavTree(items: NavMenuItem[]): NavMenuItem[] {
  return items.map((item) => ({
    ...item,
    children: item.children ? cloneNavTree(item.children) : undefined,
  }));
}

/**
 * 将租户菜单布局覆盖快照融合到动态插件菜单树中：
 * - 支持重排 sortOrder、跨父容器移动 parentCode、禁用节点及其后代级联剔除；
 * - 受保护菜单（system, system_menu_layout）永不隐藏；
 * - 已裁剪插件的历史覆盖行自动忽略不报错，新增插件菜单按默认 order 自动补位。
 */
export function applyTenantMenuLayout(
  items: NavMenuItem[],
  layout?: TenantMenuLayoutSnapshot | null,
): NavMenuItem[] {
  const overrides = layout?.overrides || [];
  const disabledCodes = layout?.disabledCodes || [];
  if (!layout || (!overrides.length && !disabledCodes.length)) {
    return items;
  }

  const overrideMap = new Map(
    overrides.map((o) => [o.menuCode, o]),
  );
  const disabledSet = new Set<string>(
    disabledCodes.filter((c) => !PROTECTED_MENU_CODES.has(c)),
  );
  for (const o of overrides) {
    if (o.disabled && !PROTECTED_MENU_CODES.has(o.menuCode)) {
      disabledSet.add(o.menuCode);
    }
  }

  // 1. 扁平收集所有节点，记录默认 parentCode
  const nodeMap = new Map<string, NavMenuItem>();
  const defaultOrder: string[] = [];

  function collect(list: NavMenuItem[], parentCode?: string) {
    for (const node of list) {
      const cloned: NavMenuItem = {
        ...node,
        parentCode: node.parentCode ?? parentCode,
        children: undefined,
      };
      nodeMap.set(cloned.code, cloned);
      defaultOrder.push(cloned.code);
      if (node.children && node.children.length > 0) {
        collect(node.children, node.code);
      }
    }
  }
  collect(cloneNavTree(items));

  // 2. 应用覆盖属性（order / parentCode）
  for (const code of defaultOrder) {
    const node = nodeMap.get(code)!;
    const ov = overrideMap.get(code);
    if (ov) {
      node.order = ov.sortOrder;
      node.parentCode = ov.parentCode ?? undefined;
    }
  }

  // 3. 级联剔除 disabled 节点及后代（防环保护）
  function isDisabledCascade(code: string): boolean {
    if (disabledSet.has(code)) return true;
    let cur = nodeMap.get(code)?.parentCode;
    let guard = 0;
    while (cur && guard++ < 32) {
      if (disabledSet.has(cur)) return true;
      cur = nodeMap.get(cur)?.parentCode;
    }
    return false;
  }

  // 4. 重建树结构
  const roots: NavMenuItem[] = [];
  for (const code of defaultOrder) {
    if (isDisabledCascade(code)) continue;
    const node = nodeMap.get(code)!;
    const pCode = node.parentCode;
    if (pCode && nodeMap.has(pCode) && !isDisabledCascade(pCode)) {
      const parent = nodeMap.get(pCode)!;
      if (!parent.children) parent.children = [];
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function sortTree(list: NavMenuItem[]): NavMenuItem[] {
    return list
      .map((n) => ({
        ...n,
        children: n.children && n.children.length > 0 ? sortTree(n.children) : undefined,
      }))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  return sortTree(roots);
}

/**
 * 收集当前租户被隐藏/禁用的菜单路由路径集合（含父容器级联禁用），供 RouteGuard 强拦截。
 */
export function collectDisabledMenuPaths(
  items: NavMenuItem[],
  layout?: TenantMenuLayoutSnapshot | null,
): Set<string> {
  const disabledPaths = new Set<string>();
  const overrides = layout?.overrides || [];
  const disabledCodes = layout?.disabledCodes || [];
  if (!layout || (!overrides.length && !disabledCodes.length)) {
    return disabledPaths;
  }

  const overrideParent = new Map<string, string | null>();
  const disabledSet = new Set<string>(
    disabledCodes.filter((c) => !PROTECTED_MENU_CODES.has(c)),
  );
  for (const o of overrides) {
    overrideParent.set(o.menuCode, o.parentCode ?? null);
    if (o.disabled && !PROTECTED_MENU_CODES.has(o.menuCode)) {
      disabledSet.add(o.menuCode);
    }
  }

  if (disabledSet.size === 0) return disabledPaths;

  const nodeParent = new Map<string, string | null>();
  const allNodes: NavMenuItem[] = [];
  function walk(list: NavMenuItem[], pCode: string | null) {
    for (const n of list) {
      const effectiveParent = overrideParent.has(n.code)
        ? overrideParent.get(n.code)!
        : (n.parentCode ?? pCode);
      nodeParent.set(n.code, effectiveParent);
      allNodes.push(n);
      if (n.children && n.children.length > 0) {
        walk(n.children, n.code);
      }
    }
  }
  walk(items, null);

  for (const n of allNodes) {
    if (!n.path) continue;
    let cur: string | null | undefined = n.code;
    let guard = 0;
    while (cur && guard++ < 32) {
      if (disabledSet.has(cur)) {
        const norm = n.path.startsWith('/') ? n.path : `/${n.path}`;
        disabledPaths.add(norm);
        break;
      }
      cur = nodeParent.get(cur) ?? null;
    }
  }

  return disabledPaths;
}

/**
 * 递归/层级权限过滤解析器：
 * 1. 过滤未授权的叶子菜单；
 * 2. 若父级分组/容器下的所有子菜单均被排除，则父级分组整组自动隐藏，杜绝残留空分组。
 */
export function filterMenuByPermissions(
  items: NavMenuItem[],
  permissions: string[] | Set<string>,
  options: MenuFilterOptions = {},
): NavMenuItem[] {
  const permSet = permissions instanceof Set ? permissions : new Set(permissions);
  const canSeePlatform =
    options.isPlatformOperator === true &&
    options.deploymentMode !== 'singleTenant' &&
    options.isSystemTenant !== false;

  function filterTree(nodeList: NavMenuItem[]): NavMenuItem[] {
    const result: NavMenuItem[] = [];

    for (const node of nodeList) {
      if (node.platformOnly && !canSeePlatform) {
        continue;
      }
      if (node.children && node.children.length > 0) {
        // 递归过滤子项
        const filteredChildren = filterTree(node.children);
        if (filteredChildren.length > 0) {
          result.push({
            ...node,
            children: filteredChildren,
          });
        }
        // 如果 filteredChildren 为空，则整组剔除，不加入 result
      } else {
        // 叶子节点：若无导航路径（骨架容器/目录空壳）则不应作为叶子渲染
        if (!node.path) {
          continue;
        }
        if (isMenuItemAllowed(node, permSet)) {
          result.push({ ...node });
        }
      }
    }

    return result.sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  return filterTree(items);
}
