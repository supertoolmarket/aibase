import type { NavMenuItem } from './filterMenuByPermissions.js';

export const STANDARD_SECTION_PRESETS: NavMenuItem[] = [
  {
    code: 'workspace',
    label: '工作空间',
    path: '',
    i18nKey: 'ui:sidebar.workspace',
    order: 10,
  },
  {
    code: 'business',
    label: '业务应用',
    path: '',
    i18nKey: 'ui:sidebar.business',
    order: 15,
  },
  {
    code: 'bpm',
    label: '流程中台',
    path: '',
    i18nKey: 'ui:sidebar.bpmn',
    order: 20,
  },
  {
    code: 'system',
    label: '系统管理',
    path: '',
    icon: 'Settings',
    i18nKey: 'ui:sidebar.system',
    order: 30,
  },
  {
    code: 'platform',
    label: '平台运营',
    path: '',
    icon: 'ShieldCheck',
    i18nKey: 'ui:menu.platform',
    order: 40,
    platformOnly: true,
    collapsible: true,
  },
  {
    code: 'org',
    label: '组织管理',
    path: '',
    icon: 'Building2',
    i18nKey: 'ui:sidebar.org',
    parentCode: 'system',
    order: 10,
  },
  {
    code: 'sys-security',
    label: '安全权限',
    path: '',
    icon: 'ShieldCheck',
    i18nKey: 'ui:sidebar.sysSecurity',
    parentCode: 'system',
    order: 20,
  },
  {
    code: 'sys-config',
    label: '系统配置',
    path: '',
    icon: 'Sliders',
    i18nKey: 'ui:sidebar.sysConfig',
    parentCode: 'system',
    order: 30,
  },
];

export const DEFAULT_CORE_NAV_ITEMS: NavMenuItem[] = [
  {
    code: 'workbench',
    label: '工作台',
    path: '/',
    icon: 'LayoutDashboard',
    i18nKey: 'ui:menu.workbench',
    parentCode: 'workspace',
    order: 10,
  },
  {
    code: 'system',
    label: '系统管理',
    path: '',
    icon: 'Settings',
    i18nKey: 'ui:sidebar.system',
    order: 30,
    children: [
      {
        code: 'system_members',
        label: '成员管理',
        path: '/system/members',
        icon: 'Users',
        i18nKey: 'ui:menu.member-mgmt',
        parentCode: 'org',
        order: 10,
        requiresPermission: ['sys:user:list', 'sys:member:list'],
      },
      {
        code: 'system_roles',
        label: '角色权限',
        path: '/system/roles',
        icon: 'ShieldCheck',
        i18nKey: 'ui:menu.role-mgmt',
        parentCode: 'sys-security',
        order: 10,
        requiresPermission: ['sys:role:list'],
      },
      {
        code: 'system_sessions',
        label: '会话管理',
        path: '/system/sessions',
        icon: 'Radio',
        i18nKey: 'ui:menu.session-mgmt',
        parentCode: 'sys-security',
        order: 20,
        requiresPermission: ['op:session:view', 'sys:tenant:manage'],
      },
      {
        code: 'system_accounts',
        label: '账号管理',
        path: '/system/accounts',
        icon: 'UserCog',
        i18nKey: 'ui:menu.platform-accounts',
        parentCode: 'sys-security',
        order: 25,
        instanceOperatorOnly: true,
        singleTenantOnly: true,
      },
      {
        code: 'system_settings',
        label: '租户设置',
        path: '/system/settings',
        icon: 'Sliders',
        i18nKey: 'ui:menu.tenant-settings',
        parentCode: 'sys-config',
        order: 10,
        requiresPermission: ['sys:tenant:manage', 'sys:config:manage'],
      },
      {
        code: 'system_menu_layout',
        label: '菜单管理',
        path: '/system/menu-layout',
        icon: 'ListTree',
        i18nKey: 'ui:menu.menu-layout',
        parentCode: 'sys-config',
        order: 20,
        requiresPermission: ['menu:menu-layout'],
      },
      {
        code: 'system_platform_settings',
        label: '系统设置',
        path: '/system/settings/system',
        icon: 'Wrench',
        i18nKey: 'ui:menu.system-settings',
        parentCode: 'sys-config',
        order: 30,
        requiresPermission: ['sys:tenant:manage', 'sys:config:manage', 'menu:system-settings'],
      },
    ],
  },
  {
    code: 'platform',
    label: '平台运营',
    path: '',
    icon: 'ShieldCheck',
    i18nKey: 'ui:menu.platform',
    order: 40,
    platformOnly: true,
    children: [
      {
        code: 'platform_mgmt',
        label: '平台管理',
        path: '',
        icon: 'ShieldCheck',
        i18nKey: 'ui:menu.platform-mgmt',
        order: 200,
        platformOnly: true,
        collapsible: true,
        children: [
          {
            code: 'platform_tenants',
            label: '租户管理',
            path: '/platform/tenants',
            icon: 'Building2',
            i18nKey: 'ui:menu.tenant-mgmt',
            order: 210,
            platformOnly: true,
          },
          {
            code: 'platform_accounts',
            label: '账号管理',
            path: '/platform/accounts',
            icon: 'UserCog',
            i18nKey: 'ui:menu.platform-accounts',
            order: 220,
            platformOnly: true,
          },
          {
            code: 'platform_settings',
            label: '平台设置',
            path: '/platform/settings',
            icon: 'SlidersHorizontal',
            i18nKey: 'ui:menu.platform-settings',
            order: 230,
            platformOnly: true,
          },
        ],
      },
    ],
  },
];

function flattenNavTree(nodes: NavMenuItem[], parentCode?: string): NavMenuItem[] {
  const result: NavMenuItem[] = [];
  for (const n of nodes) {
    const effectiveParentCode = n.parentCode ?? parentCode;
    result.push({ ...n, parentCode: effectiveParentCode });
    if (n.children && n.children.length > 0) {
      result.push(...flattenNavTree(n.children, n.code));
    }
  }
  return result;
}

export function buildMergedNavTree(
  coreItems: NavMenuItem[] = DEFAULT_CORE_NAV_ITEMS,
  customItems: NavMenuItem[] = [],
): NavMenuItem[] {
  const allCoreNodes = flattenNavTree([...STANDARD_SECTION_PRESETS, ...coreItems]);
  const nodeMap = new Map<string, NavMenuItem>();

  for (const node of allCoreNodes) {
    if (node?.code) {
      nodeMap.set(node.code, { ...node, children: undefined });
    }
  }

  const wb = nodeMap.get('workbench');
  if (wb && !wb.parentCode) {
    nodeMap.set('workbench', { ...wb, parentCode: 'workspace' });
  }
  const sysMembers = nodeMap.get('system_members');
  if (sysMembers && (!sysMembers.parentCode || sysMembers.parentCode === 'system')) {
    nodeMap.set('system_members', { ...sysMembers, parentCode: 'org', order: 10 });
  }
  const sysRoles = nodeMap.get('system_roles');
  if (sysRoles && (!sysRoles.parentCode || sysRoles.parentCode === 'system')) {
    nodeMap.set('system_roles', { ...sysRoles, parentCode: 'sys-security', order: 10 });
  }
  const sysSessions = nodeMap.get('system_sessions');
  if (sysSessions && (!sysSessions.parentCode || sysSessions.parentCode === 'system')) {
    nodeMap.set('system_sessions', { ...sysSessions, parentCode: 'sys-security', order: 20 });
  }
  const sysSettings = nodeMap.get('system_settings');
  if (sysSettings && (!sysSettings.parentCode || sysSettings.parentCode === 'system')) {
    nodeMap.set('system_settings', { ...sysSettings, parentCode: 'sys-config', order: 10 });
  }
  const sysMenuLayout = nodeMap.get('system_menu_layout');
  if (sysMenuLayout && (!sysMenuLayout.parentCode || sysMenuLayout.parentCode === 'system')) {
    nodeMap.set('system_menu_layout', { ...sysMenuLayout, parentCode: 'sys-config', order: 20 });
  }
  const sysPlatformSettings = nodeMap.get('system_platform_settings');
  if (sysPlatformSettings && (!sysPlatformSettings.parentCode || sysPlatformSettings.parentCode === 'system')) {
    nodeMap.set('system_platform_settings', { ...sysPlatformSettings, parentCode: 'sys-config', order: 30 });
  }
  const approvalCenter = nodeMap.get('approval-center');
  if (approvalCenter) {
    nodeMap.set('approval-center', { ...approvalCenter, parentCode: 'workspace', order: 20 });
  }

  for (const custom of customItems) {
    if (custom?.code) {
      const prev = nodeMap.get(custom.code);
      nodeMap.set(custom.code, {
        ...prev,
        ...custom,
        children: undefined, // 剥离旧 children，统一重新关联
      });
    }
  }

  const rootItems: NavMenuItem[] = [];
  const parentChildrenMap = new Map<string, NavMenuItem[]>();

  for (const node of nodeMap.values()) {
    if (node.parentCode && nodeMap.has(node.parentCode)) {
      const list = parentChildrenMap.get(node.parentCode) || [];
      list.push(node);
      parentChildrenMap.set(node.parentCode, list);
    } else {
      rootItems.push(node);
    }
  }

  function attachChildrenAndSort(nodes: NavMenuItem[]): NavMenuItem[] {
    nodes.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const n of nodes) {
      const children = parentChildrenMap.get(n.code);
      if (children && children.length > 0) {
        n.children = attachChildrenAndSort(children);
      }
    }
    return nodes;
  }

  return attachChildrenAndSort(rootItems);
}
