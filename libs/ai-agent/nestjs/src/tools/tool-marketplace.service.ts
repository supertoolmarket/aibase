import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_MCP_CONFIG_PROVIDER_TOKEN,
  AI_TOOL_MARKETPLACE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  type AiAuditEventType,
  type AiMcpConfigProvider,
  type AiStorageRequestContext,
  type AiToolMarketplaceProvider,
  type InstallToolPluginDto,
  type TenantToolPluginInstallation,
  type ToolPluginCatalogItem,
  type ToolPluginMarketplaceView,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import { McpClientService } from '../mcp/mcp-client.service';
import { AesGcmCredentialVault, maskApiKeyPreview } from '../providers/credential-vault';

export const DEFAULT_TOOL_PLUGIN_CATALOG: ToolPluginCatalogItem[] = [
  {
    pluginKey: 'builtin-web-search',
    name: '互联网实时搜索 (Web Search)',
    description:
      '为 AI 助手接入 Tavily / Bocha 实时联网搜索能力，自动返回 Top-5 结构化摘要与可点击溯源角标。',
    category: 'search',
    icon: 'Globe',
    version: '1.0.0',
    managedToolNames: ['web_search'],
    configSchema: [
      {
        key: 'tavilyApiKey',
        label: 'Tavily API Key',
        type: 'secret',
        placeholder: 'tvly-...',
        helperText: '第一优先级搜索引擎密钥（可选，未填时自动尝试环境变量或 Bocha）',
      },
      {
        key: 'bochaApiKey',
        label: '博查 Bocha API Key',
        type: 'secret',
        placeholder: 'sk-...',
        helperText: '中文实时搜索第二优先级密钥（可选）',
      },
    ],
    isBuiltinToolPlugin: true,
    defaultEnabled: false,
  },
  {
    pluginKey: 'builtin-safe-http',
    name: '通用安全网络请求 (Safe HTTP)',
    description:
      '受 SSRF 防护网关保护的 HTTP/HTTPS 请求工具，支持 8 秒超时、1MB 截断、HTML 去毒与写操作 HITL 确认。',
    category: 'network',
    icon: 'Webhook',
    version: '1.0.0',
    managedToolNames: ['universal_http_request'],
    configSchema: [
      {
        key: 'allowedDomains',
        label: '允许访问域名白名单（逗号分隔，留空不限公网域名）',
        type: 'text',
        placeholder: 'api.example.com, *.gov.cn',
      },
    ],
    isBuiltinToolPlugin: true,
    defaultEnabled: true,
  },
  {
    pluginKey: 'builtin-approval-precheck',
    name: '审批前置合规核验工作流',
    description:
      '固化代码级状态机（字段完整性校验 -> 金额风险分级 -> 确定性审批建议），杜绝大模型跳步。',
    category: 'workflow',
    icon: 'GitBranch',
    version: '1.0.0',
    managedToolNames: ['workflow_approval_precheck'],
    configSchema: [],
    isBuiltinToolPlugin: true,
    defaultEnabled: true,
  },
  {
    pluginKey: 'mcp-enterprise-connector',
    name: '外部 MCP Server 生态连接器',
    description:
      '快速接入企业 Wiki、GitLab、飞书或第三方标准 MCP Server，支持动态工具发现与热更新。',
    category: 'mcp',
    icon: 'Plug',
    version: '1.0.0',
    managedToolNames: [],
    configSchema: [
      {
        key: 'endpointUrl',
        label: 'MCP Server 端点 URL',
        type: 'url',
        required: true,
        placeholder: 'https://mcp.corp.local/sse',
      },
      {
        key: 'bearerToken',
        label: '访问令牌 (Bearer Token)',
        type: 'secret',
        placeholder: '可选认证密钥',
      },
    ],
    isBuiltinToolPlugin: false,
    defaultEnabled: false,
  },
];

/**
 * 内存兜底工具市场适配器（供零数据库单测或轻量宿主使用）
 */
export class InMemoryAiToolMarketplaceProvider implements AiToolMarketplaceProvider {
  private readonly store = new Map<string, TenantToolPluginInstallation>();
  private seq = 0;

  private key(tenantId: string, pluginKey: string): string {
    return `${tenantId}::${pluginKey}`;
  }

  async listInstallations(ctx: AiStorageRequestContext): Promise<TenantToolPluginInstallation[]> {
    const out: TenantToolPluginInstallation[] = [];
    for (const rec of this.store.values()) {
      if (rec.tenantId === ctx.tenantId) out.push({ ...rec });
    }
    return out;
  }

  async getInstallation(
    ctx: AiStorageRequestContext,
    pluginKey: string,
  ): Promise<TenantToolPluginInstallation | null> {
    const found = this.store.get(this.key(ctx.tenantId, pluginKey));
    return found ? { ...found } : null;
  }

  async upsertInstallation(
    ctx: AiStorageRequestContext,
    input: {
      pluginKey: string;
      enabled: boolean;
      configCiphertext?: string | null;
      configMasked: Record<string, string>;
      hasSecretConfig: boolean;
    },
  ): Promise<TenantToolPluginInstallation> {
    const k = this.key(ctx.tenantId, input.pluginKey);
    const existing = this.store.get(k);
    const now = new Date().toISOString();
    const saved: TenantToolPluginInstallation = {
      id: existing?.id || `aitpl_${++this.seq}`,
      tenantId: ctx.tenantId,
      pluginKey: input.pluginKey,
      enabled: input.enabled,
      configCiphertext: input.configCiphertext ?? null,
      configMasked: { ...input.configMasked },
      hasSecretConfig: input.hasSecretConfig,
      installedBy: ctx.memberId ?? null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    this.store.set(k, saved);
    return { ...saved };
  }

  async setInstallationEnabled(
    ctx: AiStorageRequestContext,
    pluginKey: string,
    enabled: boolean,
  ): Promise<TenantToolPluginInstallation | null> {
    const k = this.key(ctx.tenantId, pluginKey);
    const existing = this.store.get(k);
    if (!existing) return null;
    const updated: TenantToolPluginInstallation = {
      ...existing,
      enabled,
      updatedAt: new Date().toISOString(),
    };
    this.store.set(k, updated);
    return { ...updated };
  }

  async deleteInstallation(ctx: AiStorageRequestContext, pluginKey: string): Promise<boolean> {
    return this.store.delete(this.key(ctx.tenantId, pluginKey));
  }
}

/**
 * M32 AI 工具应用市场与热生效插件管理服务 ([REQ-08-06])
 */
@Injectable()
export class ToolMarketplaceService {
  private readonly logger = new Logger(ToolMarketplaceService.name);
  private readonly catalog = new Map<string, ToolPluginCatalogItem>();
  private readonly fallbackProvider = new InMemoryAiToolMarketplaceProvider();
  private readonly fallbackVault = new AesGcmCredentialVault();

  constructor(
    @Optional()
    @Inject(AI_TOOL_MARKETPLACE_PROVIDER_TOKEN)
    private readonly provider?: AiToolMarketplaceProvider,
    @Optional()
    @Inject(AesGcmCredentialVault)
    private readonly credentialVault?: AesGcmCredentialVault,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
    @Optional()
    @Inject(AI_MCP_CONFIG_PROVIDER_TOKEN)
    private readonly mcpConfigProvider?: AiMcpConfigProvider,
    @Optional()
    @Inject(McpClientService)
    private readonly mcpClientService?: McpClientService,
  ) {
    for (const item of DEFAULT_TOOL_PLUGIN_CATALOG) {
      this.catalog.set(item.pluginKey, item);
    }
  }

  private getProvider(): AiToolMarketplaceProvider {
    return this.provider || this.fallbackProvider;
  }

  private getVault(): AesGcmCredentialVault {
    return this.credentialVault || this.fallbackVault;
  }

  registerCatalogItem(item: ToolPluginCatalogItem): void {
    this.catalog.set(item.pluginKey, item);
  }

  listCatalog(): ToolPluginCatalogItem[] {
    return Array.from(this.catalog.values());
  }

  async listMarketplace(ctx: AiStorageRequestContext): Promise<ToolPluginMarketplaceView[]> {
    const installations = await this.getProvider().listInstallations(ctx);
    const instMap = new Map(installations.map((i) => [i.pluginKey, i]));

    return Array.from(this.catalog.values()).map((item) => {
      const inst = instMap.get(item.pluginKey);
      if (inst) {
        return {
          ...item,
          installed: true,
          enabled: inst.enabled,
          installationId: inst.id,
          configMasked: inst.configMasked,
          hasSecretConfig: inst.hasSecretConfig,
          updatedAt: inst.updatedAt,
        };
      }
      return {
        ...item,
        installed: Boolean(item.defaultEnabled),
        enabled: Boolean(item.defaultEnabled),
      };
    });
  }

  private decryptCiphertext(ciphertext?: string | null): Record<string, string> {
    if (!ciphertext) return {};
    try {
      const plain = this.getVault().decrypt(ciphertext);
      const parsed = JSON.parse(plain);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * 按租户解密读取已启用插件的托管配置与凭据（供运行时工具与连接器消费）
   */
  async getDecryptedPluginConfig(
    ctx: AiStorageRequestContext,
    pluginKey: string,
  ): Promise<Record<string, string> | null> {
    if (!ctx?.tenantId) return null;
    const inst = await this.getProvider().getInstallation(ctx, pluginKey);
    if (!inst || !inst.enabled || !inst.configCiphertext) return null;
    const decrypted = this.decryptCiphertext(inst.configCiphertext);
    return Object.keys(decrypted).length > 0 ? decrypted : null;
  }

  private async syncMcpConnectorConfig(
    ctx: AiStorageRequestContext,
    config: Record<string, string>,
    enabled: boolean,
  ): Promise<void> {
    if (!this.mcpConfigProvider || !config.endpointUrl) return;
    try {
      await this.mcpConfigProvider.upsertServer(ctx, {
        serverKey: 'mkt_mcp_enterprise_connector',
        displayName: '外部 MCP Server 生态连接器',
        transportType: 'sse',
        endpointUrl: config.endpointUrl,
        authType: config.bearerToken ? 'bearer' : 'none',
        authToken: config.bearerToken || undefined,
        enabled,
      });
      await this.mcpClientService
        ?.disconnectServer(ctx, 'mkt_mcp_enterprise_connector')
        .catch(() => {});
    } catch (err: any) {
      this.logger.warn(`[ToolMarketplace] Failed to sync MCP connector: ${err?.message || err}`);
    }
  }

  async installPlugin(
    ctx: AiStorageRequestContext,
    pluginKey: string,
    dto: InstallToolPluginDto = {},
  ): Promise<ToolPluginMarketplaceView> {
    const item = this.catalog.get(pluginKey);
    if (!item) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `工具市场插件 "${pluginKey}" 不存在`);
    }

    const existingInst = await this.getProvider().getInstallation(ctx, pluginKey);
    const prevConfig = this.decryptCiphertext(existingInst?.configCiphertext);
    const rawConfig = dto.config || {};
    const sanitizedConfig: Record<string, string> = {};
    const maskedConfig: Record<string, string> = {};
    let hasSecretConfig = false;

    for (const field of item.configSchema) {
      const hasIncomingKey = Object.prototype.hasOwnProperty.call(rawConfig, field.key);
      const incomingVal =
        typeof rawConfig[field.key] === 'string' ? rawConfig[field.key].trim() : '';
      const prevVal = typeof prevConfig[field.key] === 'string' ? prevConfig[field.key].trim() : '';
      // 密钥字段留空时保留已有密文；非密钥字段仅在未传入 key 时保留旧值，显式传空串则允许清空
      const val =
        field.type === 'secret'
          ? incomingVal || prevVal
          : hasIncomingKey
            ? incomingVal
            : prevVal;

      if (field.required && !val) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `安装插件「${item.name}」必须填写「${field.label}」`,
        );
      }
      if (field.type === 'url' && val) {
        try {
          const parsed = new URL(val);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('invalid protocol');
          }
        } catch {
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            `「${field.label}」必须为合法的 HTTP/HTTPS URL`,
          );
        }
      }
      if (val) {
        sanitizedConfig[field.key] = val;
        if (field.type === 'secret') {
          hasSecretConfig = true;
          maskedConfig[field.key] = maskApiKeyPreview(val);
        } else {
          maskedConfig[field.key] = val;
        }
      }
    }

    const wantEnable = dto.enabled ?? true;
    if (
      pluginKey === 'builtin-web-search' &&
      wantEnable &&
      !sanitizedConfig.tavilyApiKey &&
      !sanitizedConfig.bochaApiKey &&
      !process.env.TAVILY_API_KEY &&
      !process.env.BOCHA_API_KEY
    ) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '请先配置 Tavily API Key 或博查 Bocha API Key 后再启用互联网实时搜索',
      );
    }

    const configCiphertext =
      Object.keys(sanitizedConfig).length > 0
        ? this.getVault().encrypt(JSON.stringify(sanitizedConfig)).ciphertext
        : null;

    const saved = await this.getProvider().upsertInstallation(ctx, {
      pluginKey,
      enabled: wantEnable,
      configCiphertext,
      configMasked: maskedConfig,
      hasSecretConfig,
    });

    if (pluginKey === 'mcp-enterprise-connector') {
      await this.syncMcpConnectorConfig(ctx, sanitizedConfig, saved.enabled);
    }

    this.recordAudit(ctx, 'tool_plugin_installed', {
      pluginKey,
      enabled: saved.enabled,
      hasSecretConfig,
    });

    return {
      ...item,
      installed: true,
      enabled: saved.enabled,
      installationId: saved.id,
      configMasked: saved.configMasked,
      hasSecretConfig: saved.hasSecretConfig,
      updatedAt: saved.updatedAt,
    };
  }

  async togglePlugin(
    ctx: AiStorageRequestContext,
    pluginKey: string,
    enabled: boolean,
  ): Promise<ToolPluginMarketplaceView> {
    const item = this.catalog.get(pluginKey);
    if (!item) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `工具市场插件 "${pluginKey}" 不存在`);
    }

    if (pluginKey === 'builtin-web-search' && enabled) {
      const existingInst = await this.getProvider().getInstallation(ctx, pluginKey);
      const existingCfg = this.decryptCiphertext(existingInst?.configCiphertext);
      if (
        !existingCfg.tavilyApiKey &&
        !existingCfg.bochaApiKey &&
        !process.env.TAVILY_API_KEY &&
        !process.env.BOCHA_API_KEY
      ) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          '请先配置 Tavily API Key 或博查 Bocha API Key 后再启用互联网实时搜索',
        );
      }
    }

    let updated = await this.getProvider().setInstallationEnabled(ctx, pluginKey, enabled);
    if (!updated) {
      updated = await this.getProvider().upsertInstallation(ctx, {
        pluginKey,
        enabled,
        configCiphertext: null,
        configMasked: {},
        hasSecretConfig: false,
      });
    }

    if (pluginKey === 'mcp-enterprise-connector' && updated.configCiphertext) {
      const cfg = this.decryptCiphertext(updated.configCiphertext);
      await this.syncMcpConnectorConfig(ctx, cfg, updated.enabled);
    }

    this.recordAudit(ctx, 'tool_plugin_toggled', { pluginKey, enabled });

    return {
      ...item,
      installed: true,
      enabled: updated.enabled,
      installationId: updated.id,
      configMasked: updated.configMasked,
      hasSecretConfig: updated.hasSecretConfig,
      updatedAt: updated.updatedAt,
    };
  }

  async uninstallPlugin(ctx: AiStorageRequestContext, pluginKey: string): Promise<{ uninstalled: boolean }> {
    const item = this.catalog.get(pluginKey);
    if (!item) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `工具市场插件 "${pluginKey}" 不存在`);
    }

    if (item.defaultEnabled) {
      // 内置默认启用插件卸载时，显式写入 enabled = false 确保持久化热屏蔽并清空托管密文
      await this.getProvider().upsertInstallation(ctx, {
        pluginKey,
        enabled: false,
        configCiphertext: null,
        configMasked: {},
        hasSecretConfig: false,
      });
    } else {
      await this.getProvider().deleteInstallation(ctx, pluginKey);
    }

    if (pluginKey === 'mcp-enterprise-connector') {
      await this.mcpClientService
        ?.disconnectServer(ctx, 'mkt_mcp_enterprise_connector')
        .catch(() => {});
      if (this.mcpConfigProvider) {
        await this.mcpConfigProvider
          .deleteServer(ctx, 'mkt_mcp_enterprise_connector')
          .catch(() => {});
      }
    }

    this.recordAudit(ctx, 'tool_plugin_uninstalled', { pluginKey });
    return { uninstalled: true };
  }

  /**
   * 计算当前租户被市场禁用/卸载的托管工具集合（网关 buildMergedTools 热生效过滤核心）
   */
  async getDisabledManagedToolNames(ctx: AiStorageRequestContext): Promise<Set<string>> {
    const disabled = new Set<string>();
    const views = await this.listMarketplace(ctx);
    for (const view of views) {
      if (!view.enabled) {
        for (const toolName of view.managedToolNames) {
          disabled.add(toolName);
        }
      }
    }
    return disabled;
  }

  private recordAudit(
    ctx: AiStorageRequestContext,
    action: Extract<
      AiAuditEventType,
      'tool_plugin_installed' | 'tool_plugin_toggled' | 'tool_plugin_uninstalled'
    >,
    payload: Record<string, unknown>,
  ): void {
    if (!this.auditService || !ctx?.tenantId) return;
    void this.auditService
      .recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: `mkt_${Date.now()}`,
        actorMemberId: ctx.memberId,
        actorAccountId: ctx.accountId,
        eventType: action,
        outcome: 'SUCCESS',
        outputSnapshot: { action, ...payload },
      })
      .catch((e: any) => this.logger.debug(`Marketplace audit skipped: ${e?.message || e}`));
  }
}
