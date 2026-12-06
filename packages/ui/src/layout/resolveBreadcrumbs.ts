import type { NavMenuItem } from '../components/sidebar/filterMenuByPermissions.js';
import { DEFAULT_CORE_NAV_ITEMS } from '../components/sidebar/defaultNav.js';

export interface BreadcrumbSubItem {
  code: string;
  label: string;
  path: string;
  i18nKey?: string;
  labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
  groupCode?: string;
  groupLabel?: string;
  groupI18nKey?: string;
  groupLabelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
}

export interface BreadcrumbNode {
  label: string;
  path?: string;
  isLink: boolean;
  isGroup?: boolean;
  isCurrent?: boolean;
  i18nKey?: string;
  labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
  /** 下拉快捷切换子页面集合：父分组节点列出所有有权限的下级页面；末级节点列出同级页面 */
  dropdownItems?: BreadcrumbSubItem[];
}

const STANDALONE_ROUTE_BREADCRUMBS: Record<string, BreadcrumbNode[]> = {
  '/security': [
    {
      label: '个人安全与权限中心',
      path: '/security',
      isLink: false,
      isCurrent: true,
      i18nKey: 'ui:security.title',
    },
  ],
};

function findNodeByCodeOrLabel(nodes: NavMenuItem[], target: NavMenuItem): NavMenuItem | null {
  for (const node of nodes) {
    if (target.code && node.code === target.code) {
      return node;
    }
    if (!target.code && node.label === target.label && node.path === target.path) {
      return node;
    }
    if (node.children && node.children.length > 0) {
      const found = findNodeByCodeOrLabel(node.children, target);
      if (found) return found;
    }
  }
  return null;
}

function collectLeafDescendants(
  rootNode: NavMenuItem,
  directGroup?: NavMenuItem,
): BreadcrumbSubItem[] {
  const result: BreadcrumbSubItem[] = [];
  const children = rootNode.children || [];
  for (const child of children) {
    if (child.children && child.children.length > 0) {
      result.push(...collectLeafDescendants(child, child));
    } else if (child.path) {
      result.push({
        code: child.code,
        label: child.label,
        path: child.path,
        i18nKey: child.i18nKey,
        labelI18n: child.labelI18n,
        ...(directGroup
          ? {
              groupCode: directGroup.code,
              groupLabel: directGroup.label,
              groupI18nKey: directGroup.i18nKey,
              groupLabelI18n: directGroup.labelI18n,
            }
          : {}),
      });
    }
  }
  return result;
}

/**
 * 根据当前路由路径与导航菜单树解析动态面包屑节点链
 * 规则：
 * 1. 工作台（首节点）如果有后续路径，则为超链接；如果是当前页则为纯文本；
 * 2. 纯层级无独立页面的父分组节点（如系统管理），严格作为纯文本/非链接节点（isGroup: true, isLink: false），并附带可访问的下级页面下拉列表；
 * 3. 目标激活叶子节点作为当前项展示（isCurrent: true, isLink: false），若存在多个同级页面则附带同级快速切换列表；
 * 4. 独立注册但不在侧边栏菜单内的核心页（如 /security）直接命中独立面包屑映射。
 */
export function resolveBreadcrumbs(
  currentPath: string,
  navItems: NavMenuItem[] = DEFAULT_CORE_NAV_ITEMS,
  authorizedNavItems?: NavMenuItem[],
): BreadcrumbNode[] {
  const cleanPath = (currentPath || '/').split('?')[0] || '/';
  const workbenchNode: BreadcrumbNode = {
    label: '工作台',
    path: '/',
    isLink: cleanPath !== '/',
    isCurrent: cleanPath === '/',
    i18nKey: 'ui:menu.workbench',
  };

  if (cleanPath === '/') {
    return [workbenchNode];
  }

  // 递归寻找当前路由节点及其父节点
  function findPathTrail(
    nodes: NavMenuItem[],
    targetPath: string,
    trail: NavMenuItem[] = [],
  ): NavMenuItem[] | null {
    for (const node of nodes) {
      const nextTrail = [...trail, node];
      if (node.path === targetPath) {
        return nextTrail;
      }
      if (node.children && node.children.length > 0) {
        const found = findPathTrail(node.children, targetPath, nextTrail);
        if (found) return found;
      }
    }
    return null;
  }

  const trail = findPathTrail(navItems, cleanPath);

  if (!trail) {
    const standaloneTrail = STANDALONE_ROUTE_BREADCRUMBS[cleanPath];
    if (standaloneTrail) {
      return [workbenchNode, ...standaloneTrail];
    }

    // 404 或未知路由
    return [
      workbenchNode,
      {
        label: '页面未找到 (404)',
        isLink: false,
        isCurrent: true,
        i18nKey: 'ui:notFoundWithCode',
      },
    ];
  }

  const result: BreadcrumbNode[] = [workbenchNode];

  for (let i = 0; i < trail.length; i++) {
    const item = trail[i];
    const isLast = i === trail.length - 1;
    const hasPath = !!item.path && item.path !== '';
    const isGroup = !hasPath;

    let dropdownItems: BreadcrumbSubItem[] | undefined;

    if (isGroup) {
      const sourceNode = authorizedNavItems
        ? findNodeByCodeOrLabel(authorizedNavItems, item)
        : item;
      const leaves = sourceNode ? collectLeafDescendants(sourceNode) : [];
      if (leaves.length > 0) {
        dropdownItems = leaves;
      }
    } else if (isLast && i > 0) {
      const parentRaw = trail[i - 1];
      const sourceParent = authorizedNavItems
        ? findNodeByCodeOrLabel(authorizedNavItems, parentRaw)
        : parentRaw;
      const siblings = (sourceParent?.children || [])
        .filter((c) => !!c.path && (!c.children || c.children.length === 0))
        .map<BreadcrumbSubItem>((c) => ({
          code: c.code,
          label: c.label,
          path: c.path,
          i18nKey: c.i18nKey,
          labelI18n: c.labelI18n,
        }));
      if (siblings.length > 1) {
        dropdownItems = siblings;
      }
    }

    result.push({
      label: item.label,
      path: item.path,
      isLink: hasPath && !isLast,
      isGroup,
      isCurrent: isLast,
      i18nKey: item.i18nKey,
      labelI18n: item.labelI18n,
      ...(dropdownItems ? { dropdownItems } : {}),
    });
  }

  return result;
}
