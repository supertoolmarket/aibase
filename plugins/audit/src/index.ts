import type { AdminBackendPlugin, AdminFrontendPlugin } from '@stm/admin-common';
import { AuditModule } from './server/audit.module.js';
import { AuditRetentionJobHandler } from './server/audit.job.js';
import {
  AUDIT_SCHEMA_SQL,
  AUDIT_TABLE_PRIVILEGES,
  AUDIT_FUNCTION_GRANTS,
  AUDIT_POST_INSTALL_SQL,
  getAuditPostInstallSql,
} from './server/audit.schema.js';
import { auditDashboardExtension, auditFrontendPlugin } from './client/audit.client.js';

export * from './server/index.js';
export * from './client/index.js';

export const auditBackendPlugin: AdminBackendPlugin = {
  name: 'audit',
  displayName: '合规审计日志插件',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [AuditModule],
  jobs: [AuditRetentionJobHandler],
  schemaSql: AUDIT_SCHEMA_SQL,
  tablePrivileges: AUDIT_TABLE_PRIVILEGES,
  functionGrants: AUDIT_FUNCTION_GRANTS,
  postInstallSql: (roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) => getAuditPostInstallSql(roles),
  targetSchema: 'public',
  permissions: [
    {
      module: 'audit',
      moduleName: '合规审计',
      permissions: [
        { code: 'audit:log:view', name: '查看合规审计日志' },
        { code: 'audit:log:export', name: '导出审计报表' },
        { code: 'audit:retention:manage', name: '配置审计日志保留策略' },
      ],
    },
  ],
};

// 导出标准规范契约命名，满足宿主 resolvePluginsFromConfig 统一包名解析
export const backendPlugin: AdminBackendPlugin = auditBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = auditFrontendPlugin;

export { auditFrontendPlugin, auditDashboardExtension };
export default backendPlugin;
