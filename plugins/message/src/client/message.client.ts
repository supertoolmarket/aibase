import React from 'react';
import type { AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { HeaderNotificationBell } from './HeaderNotificationBell.js';
import { MessageCenterPage } from './MessageCenterPage.js';

export const messageDashboardExtension = {
  routes: [
    {
      path: '/system/messages',
      component: MessageCenterPage as any,
    },
    {
      path: '/message/center',
      component: MessageCenterPage as any,
    },
  ],
  menus: [
    {
      id: 'system:message',
      code: 'system:message',
      label: '消息中心',
      path: '/system/messages',
      icon: 'Bell',
    },
  ],
  navItems: [
    {
      code: 'system:message',
      label: '消息中心',
      i18nKey: 'ui:menu.message-center',
      path: '/system/messages',
      icon: 'Bell',
      parentCode: 'workspace',
      order: 15,
    },
  ],
  headerItems: [
    {
      id: 'message-notification-bell',
      component: HeaderNotificationBell as any,
      order: 20,
    },
  ],
};

export const messageFrontendPlugin: AdminFrontendPlugin = {
  name: 'message',
  displayName: '消息通知中心',
  version: '0.1.0',
  kind: 'fullstack',
  extension: messageDashboardExtension,
};

export const extension = messageDashboardExtension;
export default messageFrontendPlugin;
