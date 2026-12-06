/**
 * src/index.ts — 系统数据字典全栈插件入口
 * 统一导出 backendPlugin 与 frontendPlugin
 */

import type { AdminBackendPlugin, AdminFrontendPlugin } from '@stm/admin-common';
import { DictModule } from './server/dict.module.js';
import { DICT_SCHEMA_SQL, DICT_FUNCTION_GRANTS, getDictPostInstallSql } from './server/dict.schema.js';
import { dictDashboardExtension, dictFrontendPlugin } from './client/dict.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const dictBackendPlugin: AdminBackendPlugin = {
  name: 'dict',
  displayName: '数据字典插件',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [DictModule],
  schemaSql: DICT_SCHEMA_SQL,
  functionGrants: DICT_FUNCTION_GRANTS,
  postInstallSql: (roles: { runtimeRole: string; schedulerRole?: string; ownerRole?: string }) =>
    getDictPostInstallSql(roles.runtimeRole),
  targetSchema: 'public',
  permissions: [
    {
      module: 'dict',
      moduleName: '数据字典',
      permissions: [
        { code: 'dict:type:view', name: '查看数据字典类型' },
        { code: 'dict:type:manage', name: '维护数据字典类型' },
        { code: 'dict:item:view', name: '查看数据字典条目' },
        { code: 'dict:item:manage', name: '维护数据字典条目' },
        { code: 'dict:platform:manage', name: '维护平台全局字典模板' },
      ],
    },
  ],
};

// 导出标准规范契约命名，满足宿主 resolvePluginsFromConfig 统一包名解析
export const backendPlugin: AdminBackendPlugin = dictBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = dictFrontendPlugin;

export { dictFrontendPlugin, dictDashboardExtension };
export default backendPlugin;
