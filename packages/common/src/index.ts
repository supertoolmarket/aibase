/**
 * @stm/admin-common
 * Admin 2.0 统一微内核核心契约包（零 Peer 依赖设计）：
 * 提供业务异常体系、防腐 SPI 接口、权限与菜单清单（Manifest）、发件箱事件、动态自定义字段模型。
 *
 * 注：依赖 NestJS / pg-scheduler 的插件组装契约请通过子路径 `@stm/admin-common/plugin` 导入，
 * 以确保根入口保持绝对纯净与零 peer 依赖。
 */

export * from './exceptions/index.js';
export * from './http/index.js';
export * from './spi/index.js';
export * from './manifest/index.js';
export * from './events/index.js';
export * from './custom-fields/index.js';
export * from './dashboard/index.js';
export * from './compliance/index.js';
export * from './utils/sql.js';
export {
  defineAdminConfig,
  type AdminConfig,
  type AdminBaseConfig,
  type AdminDbConfig,
  type AdminAuthConfig,
  type TenantComplianceConfig,
  type TenantComplianceReader,
  type AdminOutboxConfig,
  type PluginAdminConfig,
  sanitizeAdminConfigForPlugins,
} from './plugin/config.js';
export {
  defineAdminPlugin,
  type AdminPluginFactory,
} from './plugin/define-plugin.js';
export {
  type AdminPluginMetadata,
  type AdminPluginJobDeclaration,
  type AdminPluginJobHandler,
  type AdminPluginJobExecutionContext,
  type AdminPluginJobExecutionResult,
  type PluginClassType,
  type PluginDynamicModule,
  type PluginForwardReference,
  type PluginModuleEntry,
  type AdminBackendPlugin,
  type AdminFrontendPlugin,
  type PluginExtensionStore,
  type ExtensionSaveContext,
  type ExtensionLoadContext,
  type AdminPluginDependencies,
  type PluginPermissionDeclaration,
  type PluginPermissionModuleDeclaration,
} from './plugin/metadata.js';
