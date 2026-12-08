import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { ApiKeyModule } from './server/api-key.module.js';
import { API_KEY_SCHEMA_SQL, API_KEY_FUNCTION_GRANTS } from './server/api-key.schema.js';
import { ApiKeyCleanupJobHandler } from './server/api-key-cleanup.job.js';
import { apiKeyFrontendPlugin, apiKeyDashboardExtension } from './client/api-key.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const apiKeyBackendPlugin: AdminBackendPlugin = {
  name: 'api-key',
  displayName: '开放应用与 API 密钥',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [ApiKeyModule],
  schemaSql: API_KEY_SCHEMA_SQL,
  functionGrants: API_KEY_FUNCTION_GRANTS,
  targetSchema: 'public',
  jobs: [ApiKeyCleanupJobHandler],
  permissions: [
    {
      module: 'api-key',
      moduleName: '开放应用与密钥',
      permissions: [
        { code: 'api-key:app:view', name: '查看开放应用' },
        { code: 'api-key:app:manage', name: '管理开放应用' },
        { code: 'api-key:key:view', name: '查看凭证密钥' },
        { code: 'api-key:key:create', name: '增发凭证密钥' },
        { code: 'api-key:key:revoke', name: '吊销凭证密钥' },
      ],
    },
  ],
};

export { apiKeyFrontendPlugin, apiKeyDashboardExtension };
export const backendPlugin: AdminBackendPlugin = apiKeyBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = apiKeyFrontendPlugin;
export default backendPlugin;
