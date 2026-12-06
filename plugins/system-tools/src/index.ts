/**
 * src/index.ts — 系统工具与平台任务中心全栈插件入口
 * 统一导出 backendPlugin 与 frontendPlugin
 */

import type { AdminBackendPlugin, AdminFrontendPlugin } from '@stm/admin-common';
import { SystemToolsModule } from './server/system-tools.module.js';
import {
  systemToolsDashboardExtension,
  systemToolsFrontendPlugin,
} from './client/system-tools.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const systemToolsBackendPlugin: AdminBackendPlugin = {
  name: 'system-tools',
  displayName: '系统工具与任务中心插件',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [SystemToolsModule],
  permissions: [
    {
      module: 'system:tools',
      moduleName: '系统工具与平台运维',
      permissions: [
        { code: 'op:task-center:view', name: '查看平台任务中心' },
        { code: 'op:task-center:manage', name: '管理平台任务中心' },
        { code: 'menu:module-graph', name: '查看系统模块依赖拓扑' },
      ],
    },
  ],
};

// 导出标准规范契约命名，满足宿主 resolvePluginsFromConfig 统一包名解析
export const backendPlugin: AdminBackendPlugin = systemToolsBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = systemToolsFrontendPlugin;

export { systemToolsFrontendPlugin, systemToolsDashboardExtension };
export default backendPlugin;
