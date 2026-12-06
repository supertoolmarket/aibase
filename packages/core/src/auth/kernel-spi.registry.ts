import { Injectable } from '@nestjs/common';
import type {
  StorageProviderSPI,
  OrgContextSPI,
  MessageChannelSPI,
  SudoApprovalProviderSPI,
  SudoApprovalTerminalHandler,
} from '@stm/admin-common';
import { NoopStorageProvider, NoopOrgMembershipProvider, NoopMessageChannel, isNoopSpi } from '@stm/admin-common';

/** 组织角色解析器微内核 SPI 契约（独立负责 RBAC 正向权限继承） */
export interface OrgRoleResolverSPI {
  /**
   * 解析指定成员在指定租户下的额外角色 ID 列表（包含用户组与部门祖先路径继承）
   */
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

  /**
   * 显式区分未装配（返回 undefined）与已装配但查询返回空结果 []。
   * 若仅注册了 NoopOrgMembershipProvider，同样视为未装配。
   */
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

  clearRegistry(): void {
    this.#orgRoleResolver = undefined;
    this.#orgContext = undefined;
    this.#storageProvider = new NoopStorageProvider();
    this.#messageChannel = undefined;
    this.#sudoApprovalProvider = undefined;
    this.#sudoApprovalTerminalHandler = undefined;
  }
}

export const defaultKernelSpiRegistry = new KernelSpiRegistry();

