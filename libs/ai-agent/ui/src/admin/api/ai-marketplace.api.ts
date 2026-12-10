import type {
  AiAdminHttpClient,
  InstallToolPluginDto,
  ToolPluginMarketplaceView,
} from '@supertoolmarket/ai-agent-core';

export function createAiMarketplaceApi(http: AiAdminHttpClient) {
  return {
    listMarketplacePlugins: (): Promise<{ plugins: ToolPluginMarketplaceView[] }> =>
      http.get<{ plugins: ToolPluginMarketplaceView[] }>('/ai-agent/marketplace'),
    installMarketplacePlugin: (
      pluginKey: string,
      dto: InstallToolPluginDto,
    ): Promise<ToolPluginMarketplaceView> =>
      http.post<ToolPluginMarketplaceView>(
        `/ai-agent/marketplace/${encodeURIComponent(pluginKey)}/install`,
        dto,
      ),
    toggleMarketplacePlugin: (
      pluginKey: string,
      enabled: boolean,
    ): Promise<ToolPluginMarketplaceView> =>
      http.patch<ToolPluginMarketplaceView>(
        `/ai-agent/marketplace/${encodeURIComponent(pluginKey)}/toggle`,
        { enabled },
      ),
    uninstallMarketplacePlugin: (pluginKey: string): Promise<{ uninstalled: boolean }> =>
      http.delete<{ uninstalled: boolean }>(
        `/ai-agent/marketplace/${encodeURIComponent(pluginKey)}`,
      ),
  };
}
