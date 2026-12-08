import React from 'react';
import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { StorageManagePage } from './StorageManagePage.js';
import { StoragePickerModal } from './components/StoragePickerModal.js';

export const storageDashboardExtension = {
  routes: [
    {
      path: '/system/storage',
      component: StorageManagePage as any,
      permission: 'storage:object:view',
      requiresPermission: ['storage:object:view'],
    },
    {
      path: '/storage/objects',
      component: StorageManagePage as any,
      permission: 'storage:object:view',
      requiresPermission: ['storage:object:view'],
    },
  ],
  menus: [
    {
      id: 'system:storage',
      code: 'system:storage',
      label: '存储管理',
      path: '/system/storage',
      icon: 'HardDrive',
      permission: 'storage:object:view',
    },
  ],
  navItems: [
    {
      code: 'system:storage',
      label: '存储管理',
      i18nKey: 'ui:menu.storage-mgmt',
      path: '/system/storage',
      icon: 'HardDrive',
      parentCode: 'sys-config',
      order: 40,
      requiresPermission: ['storage:object:view'],
    },
  ],
  components: [
    {
      id: 'storage:picker',
      component: StoragePickerModal as any,
    },
  ],
};

export const storageFrontendPlugin: AdminFrontendPlugin = {
  name: 'storage',
  displayName: '存储管理',
  version: '0.1.0',
  kind: 'fullstack',
  extension: storageDashboardExtension,
};
