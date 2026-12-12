import React from 'react';
import {
  ORG_IDENTITY_PICKER_CAPABILITY,
  type AdminDashboardExtensionConfig,
  type AdminFrontendPlugin,
} from '@supertoolmarket/admin-common';
import { DeptManagePage } from './DeptManagePage.js';
import { UserGroupManagePage } from './UserGroupManagePage.js';
import { MemberAffiliationField } from './components/MemberAffiliationField.js';
import { MemberDeptColumn, MemberDeptHeader } from './components/MemberDeptColumn.js';
import { MemberAffiliationDetailBlock } from './components/MemberAffiliationDetailBlock.js';
import { createOrgIdentityPickerCapability } from './org-identity-picker.js';

export const orgDashboardExtension: AdminDashboardExtensionConfig = {
  capabilities: [
    {
      id: ORG_IDENTITY_PICKER_CAPABILITY,
      create: (ctx) => createOrgIdentityPickerCapability(ctx),
      dispose: (inst) => inst.dispose(),
    },
  ],
  routes: [
    {
      path: '/org/departments',
      component: DeptManagePage as any,
      requiresPermission: ['org:department:view'],
    },
    {
      path: '/org/groups',
      component: UserGroupManagePage as any,
      requiresPermission: ['org:group:view'],
    },
  ],
  navItems: [
    {
      code: 'system:org:departments',
      label: '部门管理',
      i18nKey: 'ui:menu.dept-mgmt',
      path: '/org/departments',
      icon: 'Building2',
      parentCode: 'org',
      order: 20,
      requiresPermission: ['org:department:view'],
    },
    {
      code: 'system:org:groups',
      label: '用户组',
      i18nKey: 'ui:menu.user-group-mgmt',
      path: '/org/groups',
      icon: 'Users',
      parentCode: 'org',
      order: 30,
      requiresPermission: ['org:group:view'],
    },
  ],
  formFields: [
    {
      entityType: 'member',
      name: 'org_affiliations',
      label: '所属部门与兼岗',
      component: MemberAffiliationField as any,
    },
  ],
  pageBlocks: [
    {
      pageId: 'member-detail',
      blockId: 'org_member_affiliations',
      component: MemberAffiliationDetailBlock as any,
    },
  ],
  dataTables: [
    {
      pageId: 'system-members',
      columns: [
        {
          id: 'org_dept',
          header: MemberDeptHeader as any,
          width: 140,
          component: MemberDeptColumn as any,
        },
      ],
    },
  ],
};

export const orgFrontendPlugin: AdminFrontendPlugin = {
  name: 'org',
  displayName: '组织架构与部门人员',
  version: '0.1.0',
  kind: 'fullstack',
  extension: orgDashboardExtension,
};
