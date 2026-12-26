import { Injectable } from '@nestjs/common';
import type {
  StorageProviderSPI,
  OrgContextSPI,
  MessageChannelSPI,
  SudoApprovalProviderSPI,
  SudoApprovalTerminalHandler,
  PluginSampleSeederSPI,
  PluginAiContributorSPI,
} from '@supertoolmarket/admin-common';
import { NoopStorageProvider, NoopOrgMembershipProvider, NoopMessageChannel, isNoopSpi } from '@supertoolmarket/admin-common';

export interface OrgRoleResolverSPI {
  resolveAdditionalRoleIds(memberId: string, tenantId: string): Promise<string[]>;
}

export const ORG_ROLE_RESOLVER_SPI = 'ORG_ROLE_RESOLVER_SPI';

@Injectable()
export class KernelSpiRegistry {
  #orgRoleResolver?: OrgRoleResolverSPI;
  #orgContext?: OrgContextSPI;
  #storageProvider: StorageProviderSPI = new NoopStorageProvider();
  #messageChannel?: MessageChannelSPI;
  #sudoApprovalProvider?: SudoApprovalProviderSPI;
  #sudoApprovalTerminalHandler?: SudoApprovalTerminalHandler;
  #sampleSeeders: PluginSampleSeederSPI[] = [];
  #aiContributors: PluginAiContributorSPI[] = [];

  registerOrgRoleResolver(resolver: OrgRoleResolverSPI): void {
    this.#orgRoleResolver = resolver;
  }

  getOrgRoleResolver(): OrgRoleResolverSPI | undefined {
    return this.#orgRoleResolver;
  }

  unregisterOrgRoleResolver(resolver?: OrgRoleResolverSPI): void {
    if (resolver !== undefined && this.#orgRoleResolver !== resolver) {
      return;
    }
    this.#orgRoleResolver = undefined;
  }

  registerOrgContext(provider: OrgContextSPI): void {
    this.#orgContext = provider;
  }

  getOrgContext(): OrgContextSPI | undefined {
    if (!this.#orgContext || isNoopSpi(this.#orgContext) || this.#orgContext instanceof NoopOrgMembershipProvider) {
      return undefined;
    }
    return this.#orgContext;
  }

  hasOrgContext(): boolean {
    return this.getOrgContext() !== undefined;
  }

  unregisterOrgContext(provider?: OrgContextSPI): void {
    if (provider !== undefined && this.#orgContext !== provider) {
      return;
    }
    this.#orgContext = undefined;
  }

  registerStorageProvider(provider: StorageProviderSPI): void {
    this.#storageProvider = provider;
  }

  getStorageProvider(): StorageProviderSPI {
    return this.#storageProvider;
  }

  hasStorageProvider(): boolean {
    return !isNoopSpi(this.#storageProvider) && !(this.#storageProvider instanceof NoopStorageProvider);
  }

  unregisterStorageProvider(provider?: StorageProviderSPI): void {
    if (provider !== undefined && this.#storageProvider !== provider) {
      return;
    }
    this.#storageProvider = new NoopStorageProvider();
  }

  registerMessageChannel(provider: MessageChannelSPI): void {
    this.#messageChannel = provider;
  }

  getMessageChannel(): MessageChannelSPI | undefined {
    if (!this.#messageChannel || isNoopSpi(this.#messageChannel) || this.#messageChannel instanceof NoopMessageChannel) {
      return undefined;
    }
    return this.#messageChannel;
  }

  hasMessageChannel(): boolean {
    return this.getMessageChannel() !== undefined;
  }

  unregisterMessageChannel(provider?: MessageChannelSPI): void {
    if (provider !== undefined && this.#messageChannel !== provider) {
      return;
    }
    this.#messageChannel = undefined;
  }

  registerSudoApprovalProvider(provider: SudoApprovalProviderSPI): void {
    this.#sudoApprovalProvider = provider;
  }

  getSudoApprovalProvider(): SudoApprovalProviderSPI | undefined {
    return this.#sudoApprovalProvider;
  }

  unregisterSudoApprovalProvider(provider?: SudoApprovalProviderSPI): void {
    if (provider !== undefined && this.#sudoApprovalProvider !== provider) {
      return;
    }
    this.#sudoApprovalProvider = undefined;
  }

  registerSudoApprovalTerminalHandler(handler: SudoApprovalTerminalHandler): void {
    this.#sudoApprovalTerminalHandler = handler;
  }

  getSudoApprovalTerminalHandler(): SudoApprovalTerminalHandler | undefined {
    return this.#sudoApprovalTerminalHandler;
  }

  registerSampleSeeder(seeder: PluginSampleSeederSPI): void {
    const idx = this.#sampleSeeders.findIndex((item) => item.key === seeder.key);
    if (idx !== -1) {
      this.#sampleSeeders[idx] = seeder;
    } else {
      this.#sampleSeeders.push(seeder);
    }
  }

  getSampleSeeders(): PluginSampleSeederSPI[] {
    return [...this.#sampleSeeders];
  }

  unregisterSampleSeeder(seederOrKey?: PluginSampleSeederSPI | string): void {
    if (!seederOrKey) {
      this.#sampleSeeders = [];
      return;
    }
    const key = typeof seederOrKey === 'string' ? seederOrKey : seederOrKey.key;
    this.#sampleSeeders = this.#sampleSeeders.filter((item) => item.key !== key);
  }

  registerAiContributor(contributor: PluginAiContributorSPI): void {
    const idx = this.#aiContributors.findIndex((item) => item.key === contributor.key);
    if (idx !== -1) {
      this.#aiContributors[idx] = contributor;
    } else {
      this.#aiContributors.push(contributor);
    }
  }

  getAiContributors(): PluginAiContributorSPI[] {
    return [...this.#aiContributors];
  }

  unregisterAiContributor(contributorOrKey?: PluginAiContributorSPI | string): void {
    if (!contributorOrKey) {
      this.#aiContributors = [];
      return;
    }
    const key = typeof contributorOrKey === 'string' ? contributorOrKey : contributorOrKey.key;
    this.#aiContributors = this.#aiContributors.filter((item) => item.key !== key);
  }

  clearRegistry(): void {
    this.#orgRoleResolver = undefined;
    this.#orgContext = undefined;
    this.#storageProvider = new NoopStorageProvider();
    this.#messageChannel = undefined;
    this.#sudoApprovalProvider = undefined;
    this.#sudoApprovalTerminalHandler = undefined;
    this.#sampleSeeders = [];
    this.#aiContributors = [];
  }
}

export const defaultKernelSpiRegistry = new KernelSpiRegistry();

