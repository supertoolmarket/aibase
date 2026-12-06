import { AdminPluginJobDeclaration, AdminPluginMetadata } from './metadata.js';

export type AdminPluginFactory<
  TOptions = any,
  TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration,
> = (options?: TOptions) => AdminPluginMetadata<TJob>;

export function defineAdminPlugin<
  TOptions = any,
  TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration,
>(
  pluginOrFactory: AdminPluginMetadata<TJob> | AdminPluginFactory<TOptions, TJob>,
  options?: TOptions,
): AdminPluginMetadata<TJob> {
  if (typeof pluginOrFactory === 'function') {
    return pluginOrFactory(options);
  }
  return pluginOrFactory;
}

