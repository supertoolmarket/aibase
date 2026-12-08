import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { MessageModule } from './server/message.module.js';
import { MESSAGE_SCHEMA_SQL, MESSAGE_FUNCTION_GRANTS } from './server/message.schema.js';
import { MessageArchiveJobHandler } from './server/message-archive.job.js';
import { messageFrontendPlugin, messageDashboardExtension } from './client/message.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const messageBackendPlugin: AdminBackendPlugin = {
  name: 'message',
  displayName: '消息通知中心',
  version: '0.1.0',
  kind: 'fullstack',
  dependencies: {
    optional: ['org'],
  },
  modules: [MessageModule],
  schemaSql: MESSAGE_SCHEMA_SQL,
  functionGrants: MESSAGE_FUNCTION_GRANTS,
  targetSchema: 'public',
  jobs: [MessageArchiveJobHandler],
  permissions: [
    {
      module: 'message',
      moduleName: '消息通知中心',
      permissions: [
        { code: 'message:message:view', name: '查看个人通知' },
        { code: 'message:message:send', name: '发送系统消息' },
        { code: 'message:message:manage', name: '管理消息与配置' },
      ],
    },
  ],
};

export { messageFrontendPlugin, messageDashboardExtension };
export const backendPlugin: AdminBackendPlugin = messageBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = messageFrontendPlugin;
export default backendPlugin;
