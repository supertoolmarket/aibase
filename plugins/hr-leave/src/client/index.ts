import type {
  AdminDashboardExtensionConfig,
  AdminFrontendPlugin,
} from '@supertoolmarket/admin-common';
import { HR_LEAVE_PERMISSIONS } from '../permissions.js';
import { LeaveLedgerPage } from './LeaveLedgerPage.js';

export const hrLeaveDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'biz-hr',
      label: '人事考勤',
      labelI18n: { zh: '人事考勤', en: 'HR & Attendance', ja: '人事・勤怠' },
      path: '',
      icon: 'CalendarCheck',
      parentCode: 'business',
      order: 10,
    },
    {
      code: 'hr:leave-ledger',
      label: '请假台账',
      labelI18n: { zh: '请假台账', en: 'Leave Ledger', ja: '休暇台帳' },
      path: '/hr/leave-ledger',
      icon: 'CalendarDays',
      parentCode: 'biz-hr',
      requiresPermission: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW],
      order: 10,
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
