import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { AuditLogPage } from './AuditLogPage.js';
import { AuditSummaryCard } from './AuditSummaryCard.js';

export * from './AuditLogPage.js';
export * from './AuditSummaryCard.js';

export const auditDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'system:audit',
      label: '审计日志',
      i18nKey: 'ui:menu.audit-log',
      path: '/audit',
      icon: 'ShieldCheck',
      parentCode: 'sys-security',
      order: 30,
      requiresPermission: ['audit:log:view'],
    },
  ],
  routes: [
    {
      path: '/audit',
      component: AuditLogPage,
      requiresPermission: ['audit:log:view'],
    },
  ],
  pageBlocks: [
    {
      pageId: 'workbench',
      blockId: 'audit-summary-card',
      component: AuditSummaryCard,
      order: 'after',
    },
  ],
};

export const auditFrontendPlugin: AdminFrontendPlugin = {
  name: 'audit',
  displayName: '合规审计日志插件',
  version: '0.1.0',
  kind: 'fullstack',
  extension: auditDashboardExtension,
};
