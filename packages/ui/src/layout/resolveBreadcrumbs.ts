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
