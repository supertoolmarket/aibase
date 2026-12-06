declare module 'virtual:admin-extensions' {
  import type { AdminDashboardExtensionConfig } from '@stm/admin-common';

  export const extensions: AdminDashboardExtensionConfig[];

  export const pluginNames: string[];

  export default extensions;
}
