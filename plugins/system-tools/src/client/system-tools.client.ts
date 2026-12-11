import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { TaskCenterPage } from './TaskCenterPage.js';
import { ModuleGraphPage } from './ModuleGraphPage.js';

export * from './TaskCenterPage.js';
export * from './ModuleGraphPage.js';

export const systemToolsDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'platform:task-center',
      label: '任务中心',
      i18nKey: 'ui:menu.task-center',
      path: '/platform/task-center',
      icon: 'AlarmClock',
      parentCode: 'sys-config',
      order: 240,
      requiresPermission: ['op:task-center:view'],
      instanceOperatorOnly: true,
    },
    {
      code: 'system:module-graph',
      label: '模块依赖',
      i18nKey: 'ui:menu.module-graph',
      path: '/system/module-graph',
      icon: 'Network',
      parentCode: 'sys-config',
      order: 250,
      requiresPermission: ['menu:module-graph'],
      instanceOperatorOnly: true,
    },
  ],
  routes: [
    {
      path: '/platform/task-center',
      component: TaskCenterPage,
      requiresPermission: ['op:task-center:view'],
      instanceOperatorOnly: true,
    },
    {
      path: '/system/module-graph',
      component: ModuleGraphPage,
      requiresPermission: ['menu:module-graph'],
      instanceOperatorOnly: true,
    },
  ],
};

export const systemToolsFrontendPlugin: AdminFrontendPlugin = {
  name: 'system-tools',
  displayName: '系统工具与任务中心插件',
  version: '0.1.0',
  kind: 'fullstack',
  extension: systemToolsDashboardExtension,
};
