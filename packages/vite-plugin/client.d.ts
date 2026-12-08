declare module 'virtual:admin-extensions' {
  import type { AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common';

  export const extensions: AdminDashboardExtensionConfig[];

  export const pluginNames: string[];

  export default extensions;
}
