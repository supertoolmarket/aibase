export const PLUGIN_AI_CONTRIBUTOR_SPI = Symbol.for(
  '@supertoolmarket/admin:PLUGIN_AI_CONTRIBUTOR_SPI',
);

export type CapabilityLoadMode = 'deferred' | 'eager';

export interface PluginAiCapabilityModule {
  key: string;
  name: string;
  summary: string;
  keywords?: string[];
  category?: string;
  loadMode?: CapabilityLoadMode;
}

export interface PluginAiPromptContribution {
  key: string;
  moduleKey?: string;
  requiredPermissions?: string[];
  content: string;
}

export interface PluginAiMarketplaceGroup {
  pluginKey: string;
  name: string;
  description: string;
  category: string;
  icon?: string;
  version?: string;
  managedToolNames: string[];
  defaultEnabled?: boolean;
}

export interface PluginAiContribution {
  module?: PluginAiCapabilityModule;
  tools?: unknown[];
  skills?: unknown[];
  promptFragments?: PluginAiPromptContribution[];
  marketplaceGroups?: PluginAiMarketplaceGroup[];
}

export interface PluginAiContributorSPI {
  readonly key: string;
  getAiContribution(): Promise<PluginAiContribution> | PluginAiContribution;
}
