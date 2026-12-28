import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { HR_LEAVE_PERMISSIONS } from './permissions.js';
import { HrLeaveModule } from './server/hr-leave.module.js';
import { HR_LEAVE_SCHEMA_SQL } from './server/hr-leave.schema.js';
import { hrLeaveDashboardExtension, hrLeaveFrontendPlugin } from './client/index.js';

export * from './permissions.js';
export * from './server/index.js';
export * from './client/index.js';

export const hrLeaveBackendPlugin: AdminBackendPlugin = {
  name: 'hr-leave',
  displayName: 'HR Leave Ledger',
  version: '0.8.1',
  kind: 'fullstack',
  dependencies: {
    optional: ['bpmn', 'org', 'ai-agent'],
  },
  modules: [HrLeaveModule],
  schemaSql: HR_LEAVE_SCHEMA_SQL,
  targetSchema: 'public',
  postInstallSql: ({ runtimeRole }) =>
    `GRANT SELECT, INSERT, UPDATE, DELETE ON "hr_leave_records" TO "${runtimeRole}";`,
  permissions: [
    {
      module: 'hr-leave',
      moduleName: 'HR Leave Ledger',
      permissions: [
        { code: HR_LEAVE_PERMISSIONS.LEDGER_VIEW, name: 'View Leave Ledger' },
        { code: HR_LEAVE_PERMISSIONS.LEDGER_VIEW_ALL, name: 'View All Employees Leave Ledger' },
        { code: HR_LEAVE_PERMISSIONS.LEDGER_SYNC, name: 'Sync Leave Ledger From BPMN' },
      ],
    },
  ],
};

export { hrLeaveFrontendPlugin, hrLeaveDashboardExtension };
export const backendPlugin: AdminBackendPlugin = hrLeaveBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = hrLeaveFrontendPlugin;
export default backendPlugin;
