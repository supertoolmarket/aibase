export * from './HeaderNotificationBell.js';
export * from './MessageCenterPage.js';
export * from './message.client.js';
export * from './messageEvents.js';

import { messageFrontendPlugin, messageDashboardExtension } from './message.client.js';
export { messageDashboardExtension as extension };
export default messageFrontendPlugin;
