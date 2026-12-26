export const PLUGIN_AI_CONTRIBUTOR_SPI = Symbol.for(
  '@supertoolmarket/admin:PLUGIN_AI_CONTRIBUTOR_SPI',
);

export interface PluginAiPromptContribution {
  key: string;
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
  tools?: unknown[];
  skills?: unknown[];
  promptFragments?: PluginAiPromptContribution[];
  marketplaceGroups?: PluginAiMarketplaceGroup[];
}

export interface PluginAiContributorSPI {
  readonly key: string;
  getAiContribution(): Promise<PluginAiContribution> | PluginAiContribution;
}
