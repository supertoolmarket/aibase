declare module 'virtual:admin-extensions' {
  import type { AdminDashboardExtensionConfig } from '@stm/admin-common';

  /**
   * 依据宿主 admin.config.ts 启用的前端插件列表动态合流生成的前端扩展集合
   */
  export const extensions: AdminDashboardExtensionConfig[];

  /**
   * 当前已启用的插件唯一标识/包名列表
   */
  export const pluginNames: string[];

  export default extensions;
}
