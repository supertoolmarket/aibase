import React from 'react';
import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { ApiKeyManagePage } from './ApiKeyManagePage.js';

export const apiKeyDashboardExtension = {
  routes: [
    {
      path: '/system/api-keys',
      component: ApiKeyManagePage as any,
      permission: 'api-key:app:view',
      requiresPermission: ['api-key:app:view'],
    },
    {
      path: '/api-key/apps',
      component: ApiKeyManagePage as any,
      permission: 'api-key:app:view',
      requiresPermission: ['api-key:app:view'],
    },
  ],
  menus: [
    {
      id: 'system:api-key',
      code: 'system:api-key',
      label: '开放应用与密钥',
      path: '/system/api-keys',
      icon: 'KeyRound',
      permission: 'api-key:app:view',
    },
  ],
  navItems: [
    {
      code: 'system:api-key',
      label: 'API 密钥',
      i18nKey: 'ui:menu.api-key-mgmt',
      path: '/system/api-keys',
      icon: 'KeyRound',
      parentCode: 'sys-config',
      order: 50,
      requiresPermission: ['api-key:app:view'],
    },
  ],
};

export const apiKeyFrontendPlugin: AdminFrontendPlugin = {
  name: 'api-key',
  displayName: '开放应用与 API 密钥',
  version: '0.1.0',
  kind: 'fullstack',
  extension: apiKeyDashboardExtension,
};
