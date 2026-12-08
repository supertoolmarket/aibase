import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { StorageModule } from './server/storage.module.js';
import { STORAGE_SCHEMA_SQL } from './server/storage.schema.js';
import { storageFrontendPlugin, storageDashboardExtension } from './client/storage.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const storageBackendPlugin: AdminBackendPlugin = {
  name: 'storage',
  displayName: '存储管理',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [StorageModule],
  schemaSql: STORAGE_SCHEMA_SQL,
  targetSchema: 'public',
  permissions: [
    {
      module: 'storage',
      moduleName: '存储管理',
      permissions: [
        { code: 'storage:object:view', name: '查看存储对象' },
        { code: 'storage:object:manage', name: '管理存储对象' },
      ],
    },
  ],
};

export { storageFrontendPlugin, storageDashboardExtension };
export const backendPlugin: AdminBackendPlugin = storageBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = storageFrontendPlugin;
export default backendPlugin;
