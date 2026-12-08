
import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { DictManagePage } from './DictManagePage.js';
import { DictSelect } from './components/DictSelect.js';
import { DictBadge } from './components/DictBadge.js';
import { useDict } from './hooks/useDict.js';

export * from './DictManagePage.js';
export * from './components/DictSelect.js';
export * from './components/DictBadge.js';
export * from './hooks/useDict.js';

export const dictDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'system:dict',
      label: '字典管理',
      i18nKey: 'ui:menu.dict-mgmt',
      path: '/system/dict',
      icon: 'BookOpen',
      parentCode: 'sys-config',
      order: 30,
      requiresPermission: ['dict:type:view'],
    },
  ],
  routes: [
    {
      path: '/system/dict',
      component: DictManagePage,
      requiresPermission: ['dict:type:view'],
    },
  ],
};

export const dictFrontendPlugin: AdminFrontendPlugin = {
  name: 'dict',
  displayName: '数据字典插件',
  version: '0.1.0',
  kind: 'fullstack',
  extension: dictDashboardExtension,
};
