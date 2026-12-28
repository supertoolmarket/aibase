import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import type {
  ServerToolManifest,
  SkillManifest,
  ToolPluginCategory,
} from '@supertoolmarket/ai-agent-core';
import {
  ServerToolRegistry,
  SkillRegistryService,
  ToolMarketplaceService,
} from '@supertoolmarket/ai-agent-nestjs';

@Injectable()
export class PluginAiContributorBridgeService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PluginAiContributorBridgeService.name);
  private readonly bridgedContributorKeys: string[] = [];
  private readonly registeredModuleKeys: string[] = [];
  private readonly registeredToolNames: string[] = [];
  private readonly registeredPromptKeys: string[] = [];

  constructor(
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry: ServerToolRegistry,
    @Optional()
    @Inject(KernelSpiRegistry)
    private readonly spiRegistry?: KernelSpiRegistry,
    @Optional()
    @Inject(SkillRegistryService)
    private readonly skillRegistry?: SkillRegistryService,
    @Optional()
    @Inject(ToolMarketplaceService)
    private readonly toolMarketplace?: ToolMarketplaceService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const contributors = this.spiRegistry?.getAiContributors() ?? [];
    if (contributors.length === 0) {
      return;
    }

    const pendingSkills: SkillManifest[] = [];

    for (const contributor of contributors) {
      try {
        const contribution = await contributor.getAiContribution();
        if (!contribution) continue;

        const hasTools = Array.isArray(contribution.tools) && contribution.tools.length > 0;
        const hasPrompts =
          Array.isArray(contribution.promptFragments) && contribution.promptFragments.length > 0;

        let moduleKey: string | undefined;
        if (contribution.module || hasTools || hasPrompts) {
          const fallbackGroup = contribution.marketplaceGroups?.[0];
          const resolvedKey = contribution.module?.key?.trim() || contributor.key;
          moduleKey = resolvedKey;
          const moduleMeta = {
            key: resolvedKey,
            name: contribution.module?.name || fallbackGroup?.name || contributor.key,
            summary:
              contribution.module?.summary || fallbackGroup?.description || '',
            keywords: contribution.module?.keywords,
            category: contribution.module?.category || fallbackGroup?.category,
            loadMode: contribution.module?.loadMode ?? 'deferred',
          };
          this.serverToolRegistry.registerModule(moduleMeta);
          if (!this.registeredModuleKeys.includes(resolvedKey)) {
            this.registeredModuleKeys.push(resolvedKey);
          }
        }

        if (hasTools) {
          for (const rawTool of contribution.tools!) {
            const tool = rawTool as ServerToolManifest<any, any>;
            if (!tool || typeof tool.name !== 'string') continue;
            this.serverToolRegistry.registerTool(tool, moduleKey ? { moduleKey } : undefined);
            if (!this.registeredToolNames.includes(tool.name)) {
              this.registeredToolNames.push(tool.name);
            }
          }
        }

        if (hasPrompts) {
          for (const fragment of contribution.promptFragments!) {
            if (!fragment?.key || !fragment?.content) continue;
            this.serverToolRegistry.registerPromptFragment({
              ...fragment,
              moduleKey: fragment.moduleKey ?? moduleKey,
            });
            if (!this.registeredPromptKeys.includes(fragment.key)) {
              this.registeredPromptKeys.push(fragment.key);
            }
          }
        }

        if (
          this.toolMarketplace &&
          Array.isArray(contribution.marketplaceGroups) &&
          contribution.marketplaceGroups.length > 0
        ) {
          for (const group of contribution.marketplaceGroups) {
            if (!group?.pluginKey) continue;
            this.toolMarketplace.registerCatalogItem({
              pluginKey: group.pluginKey,
              name: group.name,
              description: group.description,
              category: group.category as ToolPluginCategory,
              icon: group.icon || 'Blocks',
              version: group.version || '1.0.0',
              managedToolNames: Array.isArray(group.managedToolNames)
                ? group.managedToolNames
                : [],
              configSchema: [],
              isBuiltinToolPlugin: true,
              defaultEnabled: group.defaultEnabled ?? true,
            });
          }
        }

        if (Array.isArray(contribution.skills) && contribution.skills.length > 0) {
          for (const rawSkill of contribution.skills) {
            if (rawSkill && typeof rawSkill === 'object') {
              pendingSkills.push(rawSkill as SkillManifest);
            }
          }
        }

        if (!this.bridgedContributorKeys.includes(contributor.key)) {
          this.bridgedContributorKeys.push(contributor.key);
        }
        this.logger.log(
          `Bridged AI contribution from plugin "${contributor.key}": ${
            contribution.tools?.length ?? 0
          } tools, ${contribution.promptFragments?.length ?? 0} prompt fragments, ${
            contribution.skills?.length ?? 0
          } skills`,
        );
      } catch (err: any) {
        this.logger.warn(
          `Failed to bridge AI contribution from plugin "${contributor.key}": ${
            err?.message || err
          }`,
        );
      }
    }

    // Register skills after all contributors' tools are present so requiredTools checks succeed
    if (this.skillRegistry && pendingSkills.length > 0) {
      const availableTools = new Set(
        this.serverToolRegistry.getAllTools().map((t) => t.name),
      );
      for (const skill of pendingSkills) {
        const required = Array.isArray(skill.requiredTools) ? skill.requiredTools : [];
        const missing = required.filter((name) => !availableTools.has(name));
        if (missing.length > 0) {
          this.logger.warn(
            `Skip registering skill "${skill.id}" because required tools are missing: ${missing.join(
              ', ',
            )}`,
          );
          continue;
        }
        this.skillRegistry.registerSkill(skill);
      }
    }
  }

  onModuleDestroy(): void {
    for (const toolName of this.registeredToolNames) {
      this.serverToolRegistry.unregisterTool(toolName);
    }
    this.registeredToolNames.length = 0;

    for (const promptKey of this.registeredPromptKeys) {
      this.serverToolRegistry.unregisterPromptFragment(promptKey);
    }
    this.registeredPromptKeys.length = 0;

    for (const modKey of this.registeredModuleKeys) {
      this.serverToolRegistry.unregisterModule(modKey);
    }
    this.registeredModuleKeys.length = 0;

    this.bridgedContributorKeys.length = 0;
  }

  getBridgedContributorKeys(): string[] {
    return [...this.bridgedContributorKeys];
  }
}
