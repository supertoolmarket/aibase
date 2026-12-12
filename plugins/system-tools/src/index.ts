
import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { SystemToolsModule } from './server/system-tools.module.js';
import { BACKUP_SCHEMA_SQL } from './server/backup.schema.js';
import { InstanceBackupJobHandler } from './server/backup.job.js';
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
  schemaSql: BACKUP_SCHEMA_SQL,
  schedulerTables: ['admin_sys_backup_configs', 'admin_sys_backup_records'],
  tablePrivileges: {
    admin_sys_backup_configs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    admin_sys_backup_records: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  jobs: [InstanceBackupJobHandler],
  permissions: [
    {
      module: 'system:tools',
      moduleName: '系统工具与平台运维',
      permissions: [
        { code: 'op:task-center:view', name: '查看平台任务中心' },
        { code: 'op:task-center:manage', name: '管理平台任务中心' },
        { code: 'menu:module-graph', name: '查看系统模块依赖拓扑' },
        { code: 'op:backup:view', name: '查看实例数据库备份' },
        { code: 'op:backup:manage', name: '管理实例数据库备份与凭据' },
      ],
    },
  ],
};

export const backendPlugin: AdminBackendPlugin = systemToolsBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = systemToolsFrontendPlugin;

export { systemToolsFrontendPlugin, systemToolsDashboardExtension };
export default backendPlugin;
