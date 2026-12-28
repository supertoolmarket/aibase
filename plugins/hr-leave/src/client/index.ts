import type {
  AdminDashboardExtensionConfig,
  AdminFrontendPlugin,
} from '@supertoolmarket/admin-common';
import { HR_LEAVE_PERMISSIONS } from '../permissions.js';
import { LeaveLedgerPage } from './LeaveLedgerPage.js';

export const hrLeaveDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'hr:leave-ledger',
      label: '请假台账',
      labelI18n: { zh: '请假台账', en: 'Leave Ledger', ja: '休暇台帳' },
      path: '/hr/leave-ledger',
      icon: 'CalendarCheck',
      parentCode: 'workspace',
      requiresPermission: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW],
      order: 35,
    },
  ],
  routes: [
    {
      path: '/hr/leave-ledger',
      component: LeaveLedgerPage,
      requiresPermission: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW],
    },
  ],
};

export const hrLeaveFrontendPlugin: AdminFrontendPlugin = {
  name: 'hr-leave',
  displayName: 'HR Leave Ledger',
  version: '0.8.1',
  kind: 'fullstack',
  extension: hrLeaveDashboardExtension,
};

export default hrLeaveFrontendPlugin;
