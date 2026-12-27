import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { generateText } from 'ai';
import {
  BusinessException,
  ErrorCode,
  VENDOR_PRESETS,
  type AiProviderConfigResolver,
  type AiStorageRequestContext,
  type ModelCapabilityMetadata,
  type ModelProviderSummary,
  type ResolvedTenantProviderConfig,
} from '@supertoolmarket/ai-agent-core';
import { AesGcmCredentialVault } from '../../providers/credential-vault';
import { ModelCapabilityRegistryService } from '../../services/model-capability-registry.service';
import { ModelProviderFactory } from '../../factories/model-provider.factory';
import { ProviderCacheManager } from '../../providers/provider-cache.manager';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
  createInlineTxContext,
} from './tenant-db-executor';
import { PostgresAiAuditAdapter } from './postgres-ai-audit.service';

export interface SaveModelProviderInput {
  providerId: string;
  displayName: string;
  vendorPreset?: string;
  driverType: 'deepseek' | 'openai';
  baseUrl?: string | null;
  apiKey?: string;
  defaultModelId: string;
  models?: Partial<ModelCapabilityMetadata>[];
  headers?: Record<string, string>;
  organization?: string | null;
  timeoutMs?: number;
  isDefault?: boolean;
  enabled?: boolean;
}

function toIsoString(val?: Date | string | null): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function toOptionalIsoString(val?: Date | string | null): string | null {
  return val ? new Date(val).toISOString() : null;
}

function normalizeBaseUrl(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const clean = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `供应商 Base URL 格式非法: ${clean}`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `供应商 Base URL 仅支持 http/https 协议: ${parsed.protocol}`,
    );
  }
  return clean;
}

function normalizeProviderModels(
  providerId: string,
  driverType: 'deepseek' | 'openai',
  defaultModelId: string,
  rawModels?: Partial<ModelCapabilityMetadata>[],
): ModelCapabilityMetadata[] {
  const list = Array.isArray(rawModels) && rawModels.length > 0
    ? rawModels
    : [{ modelId: defaultModelId, displayName: defaultModelId }];

  const seen = new Set<string>();
  const normalized: ModelCapabilityMetadata[] = [];

  for (const item of list) {
    const modelId = String(item?.modelId || '').trim();
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    normalized.push({
      modelId,
      providerId,
      provider: driverType,
      displayName: String(item?.displayName || modelId).trim(),
      supportsVision: Boolean(item?.supportsVision),
      supportsToolCalling: item?.supportsToolCalling !== false,
      supportsStructuredOutput: item?.supportsStructuredOutput !== false,
      isReasoningModel: Boolean(item?.isReasoningModel || modelId.includes('reasoner')),
      maxContextTokens: Number(item?.maxContextTokens || 64_000),
      maxOutputTokens: Number(item?.maxOutputTokens || 4_096),
      upstreamModelId: item?.upstreamModelId,
    });
  }

  if (!seen.has(defaultModelId)) {
    normalized.unshift({
      modelId: defaultModelId,
      providerId,
      provider: driverType,
      displayName: defaultModelId,
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: defaultModelId.includes('reasoner'),
      maxContextTokens: 64_000,
      maxOutputTokens: 4_096,
    });
  }

  return normalized;
}

function mapProviderSummaryRow(row: any): ModelProviderSummary {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    providerId: row.provider_id,
    displayName: row.display_name,
    vendorPreset: row.vendor_preset,
    driverType: row.driver_type as 'deepseek' | 'openai',
    baseUrl: row.base_url ?? null,
    apiKeyMasked: row.api_key_masked,
    keyVersion: row.key_version,
    defaultModelId: row.default_model_id,
    models: Array.isArray(row.models) ? row.models : [],
    headers: row.headers && typeof row.headers === 'object' ? row.headers : {},
    organization: row.organization ?? null,
    timeoutMs: Number(row.timeout_ms ?? 60000),
    isDefault: Boolean(row.is_default),
    enabled: Boolean(row.enabled),
    lastTestStatus: row.last_test_status ?? null,
    lastTestMessage: row.last_test_message ?? null,
    lastTestedAt: toOptionalIsoString(row.last_tested_at),
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

@Injectable()
export class PostgresAiProviderConfigService implements AiProviderConfigResolver {
  private readonly logger = new Logger(PostgresAiProviderConfigService.name);
  private readonly vault: AesGcmCredentialVault;

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(AesGcmCredentialVault)
    vault?: AesGcmCredentialVault,
    @Optional()
    @Inject(ProviderCacheManager)
    private readonly cacheManager?: ProviderCacheManager,
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    private readonly capabilityRegistry?: ModelCapabilityRegistryService,
    @Optional()
    @Inject(PostgresAiAuditAdapter)
    private readonly aiAuditAdapter?: PostgresAiAuditAdapter,
  ) {
    this.vault = vault || new AesGcmCredentialVault();
  }

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI provider config storage',
      );
    }
    return this.tenantContextService;
  }

  private syncCapabilities(summary: ModelProviderSummary): void {
    if (!this.capabilityRegistry || !summary.enabled) return;
    for (const model of summary.models || []) {
      this.capabilityRegistry.registerModel({
        ...model,
        providerId: summary.providerId,
        provider: summary.driverType,
      });
    }
  }

  private invalidateAndSync(tenantId: string, providerId?: string, summary?: ModelProviderSummary): void {
    this.cacheManager?.invalidateProvider(tenantId, providerId);
    if (summary) {
      this.syncCapabilities(summary);
    }
  }

  async listProviders(ctx: AiStorageRequestContext): Promise<{
    items: ModelProviderSummary[];
    presets: typeof VENDOR_PRESETS;
    cacheStats: ReturnType<ProviderCacheManager['getStats']> | null;
  }> {
    const tcs = this.ensureTenantContext();
    const items = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT id, tenant_id, provider_id, display_name, vendor_preset, driver_type,
                base_url, api_key_masked, key_version, default_model_id, models, headers,
                organization, timeout_ms, is_default, enabled, last_test_status,
                last_test_message, last_tested_at, created_by, updated_by, created_at, updated_at
         FROM admin_ai_model_providers
         WHERE tenant_id = $1
         ORDER BY is_default DESC, enabled DESC, updated_at DESC`,
        [ctx.tenantId],
      );
      return (res.rows || []).map(mapProviderSummaryRow);
    });

    return {
      items,
      presets: VENDOR_PRESETS,
      cacheStats: this.cacheManager?.getStats() ?? null,
    };
  }

  async createProvider(
    ctx: AiStorageRequestContext,
    input: SaveModelProviderInput,
  ): Promise<ModelProviderSummary> {
    const providerId = String(input.providerId || '').trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(providerId)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        'providerId 必须为 2~64 位字母、数字、点、下划线或连字符',
      );
    }
    const displayName = String(input.displayName || '').trim();
    if (!displayName) {
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '请填写供应商显示名称');
    }
    const defaultModelId = String(input.defaultModelId || '').trim();
    if (!defaultModelId) {
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '请填写默认模型 ID');
    }
    if (!input.apiKey || !input.apiKey.trim()) {
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '新增供应商时必须提供 API Key');
    }
    const driverType = input.driverType === 'openai' ? 'openai' : 'deepseek';
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const timeoutMs = Math.min(600_000, Math.max(1000, Number(input.timeoutMs || 60_000)));
    const encrypted = this.vault.encrypt(input.apiKey);
    const models = normalizeProviderModels(providerId, driverType, defaultModelId, input.models);
    const enabled = input.enabled !== false;
    const isDefault = Boolean(input.isDefault) && enabled;
    const id = `aiprv_${randomUUID().replace(/-/g, '')}`;

    const tcs = this.ensureTenantContext();
    const saved = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      if (isDefault) {
        await safeClient.query(
          `UPDATE admin_ai_model_providers SET is_default = false, updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND is_default = true`,
          [ctx.tenantId],
        );
      }

      const res = await safeClient.query(
        `INSERT INTO admin_ai_model_providers (
          id, tenant_id, provider_id, display_name, vendor_preset, driver_type,
          base_url, api_key_ciphertext, api_key_masked, key_version, default_model_id,
          models, headers, organization, timeout_ms, is_default, enabled,
          created_by, updated_by, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11,
          $12::jsonb, $13::jsonb, $14, $15, $16, $17,
          $18, $18, clock_timestamp(), clock_timestamp()
        )
        RETURNING id, tenant_id, provider_id, display_name, vendor_preset, driver_type,
                  base_url, api_key_masked, key_version, default_model_id, models, headers,
                  organization, timeout_ms, is_default, enabled, last_test_status,
                  last_test_message, last_tested_at, created_by, updated_by, created_at, updated_at`,
        [
          id,
          ctx.tenantId,
          providerId,
          displayName,
          input.vendorPreset || driverType,
          driverType,
          baseUrl,
          encrypted.ciphertext,
          encrypted.masked,
          encrypted.keyVersion,
          defaultModelId,
          JSON.stringify(models),
          JSON.stringify(input.headers || {}),
          input.organization?.trim() || null,
          timeoutMs,
          isDefault,
          enabled,
          ctx.memberId,
        ],
      );

      const summary = mapProviderSummaryRow(res.rows[0]);
      await this.aiAuditAdapter?.appendAuditLog(
        ctx,
        {
          tenantId: ctx.tenantId,
          traceId: `prv_create_${summary.id}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'provider_config_saved',
          inputSnapshot: {
            providerId: summary.providerId,
            driverType: summary.driverType,
            baseUrl: summary.baseUrl,
            apiKeyMasked: summary.apiKeyMasked,
            isDefault: summary.isDefault,
            enabled: summary.enabled,
          },
          outputSnapshot: { id: summary.id },
          outcome: 'SUCCESS',
        },
        createInlineTxContext(safeClient, 'inline_provider_create'),
      );
      return summary;
    });

    this.invalidateAndSync(ctx.tenantId, saved.providerId, saved);
    return saved;
  }

  async updateProvider(
    ctx: AiStorageRequestContext,
    id: string,
    input: Partial<SaveModelProviderInput>,
  ): Promise<ModelProviderSummary> {
    const tcs = this.ensureTenantContext();
    const saved = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const existingRes = await safeClient.query(
        `SELECT * FROM admin_ai_model_providers WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, id],
      );
      const current = existingRes.rows?.[0];
      if (!current) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `模型供应商配置 ${id} 不存在`);
      }

      const driverType: 'deepseek' | 'openai' =
        input.driverType === 'openai' || input.driverType === 'deepseek'
          ? input.driverType
          : current.driver_type;
      const displayName =
        input.displayName !== undefined ? String(input.displayName).trim() : current.display_name;
      if (!displayName) {
        throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '供应商名称不能为空');
      }
      const defaultModelId =
        input.defaultModelId !== undefined
          ? String(input.defaultModelId).trim()
          : current.default_model_id;
      if (!defaultModelId) {
        throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '默认模型 ID 不能为空');
      }
      const baseUrl =
        input.baseUrl !== undefined ? normalizeBaseUrl(input.baseUrl) : current.base_url;
      const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(current.enabled);
      const isDefault =
        input.isDefault !== undefined ? Boolean(input.isDefault) && enabled : Boolean(current.is_default) && enabled;
      const timeoutMs =
        input.timeoutMs !== undefined
          ? Math.min(600_000, Math.max(1000, Number(input.timeoutMs)))
          : Number(current.timeout_ms);

      const encrypted =
        input.apiKey && input.apiKey.trim() ? this.vault.encrypt(input.apiKey) : null;
      const models = normalizeProviderModels(
        current.provider_id,
        driverType,
        defaultModelId,
        input.models ?? current.models,
      );

      if (isDefault) {
        await safeClient.query(
          `UPDATE admin_ai_model_providers SET is_default = false, updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND is_default = true AND id <> $2`,
          [ctx.tenantId, id],
        );
      }

      const updRes = await safeClient.query(
        `UPDATE admin_ai_model_providers
         SET display_name = $3,
             vendor_preset = $4,
             driver_type = $5,
             base_url = $6,
             api_key_ciphertext = COALESCE($7, api_key_ciphertext),
             api_key_masked = COALESCE($8, api_key_masked),
             key_version = COALESCE($9, key_version),
             default_model_id = $10,
             models = $11::jsonb,
             headers = $12::jsonb,
             organization = $13,
             timeout_ms = $14,
             is_default = $15,
             enabled = $16,
             updated_by = $17,
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, provider_id, display_name, vendor_preset, driver_type,
                   base_url, api_key_masked, key_version, default_model_id, models, headers,
                   organization, timeout_ms, is_default, enabled, last_test_status,
                   last_test_message, last_tested_at, created_by, updated_by, created_at, updated_at`,
        [
          ctx.tenantId,
          id,
          displayName,
          input.vendorPreset !== undefined ? input.vendorPreset : current.vendor_preset,
          driverType,
          baseUrl,
          encrypted ? encrypted.ciphertext : null,
          encrypted ? encrypted.masked : null,
          encrypted ? encrypted.keyVersion : null,
          defaultModelId,
          JSON.stringify(models),
          JSON.stringify(input.headers !== undefined ? input.headers : current.headers || {}),
          input.organization !== undefined ? input.organization?.trim() || null : current.organization,
          timeoutMs,
          isDefault,
          enabled,
          ctx.memberId,
        ],
      );

      const summary = mapProviderSummaryRow(updRes.rows[0]);
      await this.aiAuditAdapter?.appendAuditLog(
        ctx,
        {
          tenantId: ctx.tenantId,
          traceId: `prv_update_${summary.id}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'provider_config_saved',
          inputSnapshot: {
            providerId: summary.providerId,
            keyRotated: Boolean(encrypted),
            apiKeyMasked: summary.apiKeyMasked,
            isDefault: summary.isDefault,
            enabled: summary.enabled,
          },
          outputSnapshot: { id: summary.id },
          outcome: 'SUCCESS',
        },
        createInlineTxContext(safeClient, 'inline_provider_update'),
      );
      return summary;
    });

    this.invalidateAndSync(ctx.tenantId, saved.providerId, saved);
    return saved;
  }

  async setDefaultProvider(ctx: AiStorageRequestContext, id: string): Promise<ModelProviderSummary> {
    const tcs = this.ensureTenantContext();
    const saved = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const checkRes = await safeClient.query(
        `SELECT id, provider_id, enabled FROM admin_ai_model_providers WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, id],
      );
      const target = checkRes.rows?.[0];
      if (!target) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `模型供应商配置 ${id} 不存在`);
      }
      if (!target.enabled) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          '仅允许将已启用的供应商设为默认供应商',
        );
      }

      await safeClient.query(
        `UPDATE admin_ai_model_providers SET is_default = false, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND is_default = true AND id <> $2`,
        [ctx.tenantId, id],
      );
      const updRes = await safeClient.query(
        `UPDATE admin_ai_model_providers
         SET is_default = true, updated_by = $3, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, provider_id, display_name, vendor_preset, driver_type,
                   base_url, api_key_masked, key_version, default_model_id, models, headers,
                   organization, timeout_ms, is_default, enabled, last_test_status,
                   last_test_message, last_tested_at, created_by, updated_by, created_at, updated_at`,
        [ctx.tenantId, id, ctx.memberId],
      );
      const summary = mapProviderSummaryRow(updRes.rows[0]);
      await this.aiAuditAdapter?.appendAuditLog(
        ctx,
        {
          tenantId: ctx.tenantId,
          traceId: `prv_default_${summary.id}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'provider_config_saved',
          inputSnapshot: {
            providerId: summary.providerId,
            action: 'set_default',
            isDefault: true,
          },
          outputSnapshot: { id: summary.id },
          outcome: 'SUCCESS',
        },
        createInlineTxContext(safeClient, 'inline_provider_default'),
      );
      return summary;
    });

    this.invalidateAndSync(ctx.tenantId, undefined, saved);
    return saved;
  }

  async deleteProvider(ctx: AiStorageRequestContext, id: string): Promise<{ deleted: boolean; id: string }> {
    const tcs = this.ensureTenantContext();
    const removed = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const delRes = await safeClient.query(
        `DELETE FROM admin_ai_model_providers
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, provider_id`,
        [ctx.tenantId, id],
      );
      const row = delRes.rows?.[0];
      if (!row) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `模型供应商配置 ${id} 不存在`);
      }

      await this.aiAuditAdapter?.appendAuditLog(
        ctx,
        {
          tenantId: ctx.tenantId,
          traceId: `prv_delete_${id}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'provider_config_deleted',
          inputSnapshot: { id, providerId: row.provider_id },
          outcome: 'SUCCESS',
        },
        createInlineTxContext(safeClient, 'inline_provider_delete'),
      );
      return row;
    });

    this.invalidateAndSync(ctx.tenantId, removed.provider_id);
    return { deleted: true, id: removed.id };
  }

  async testProviderConnection(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<{ ok: boolean; status: 'SUCCESS' | 'FAILED'; message: string; latencyMs: number }> {
    const tcs = this.ensureTenantContext();
    const row = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_model_providers WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [ctx.tenantId, id],
      );
      if (!res.rows?.[0]) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `模型供应商配置 ${id} 不存在`);
      }
      return res.rows[0];
    });

    const startedAt = Date.now();
    let status: 'SUCCESS' | 'FAILED' = 'FAILED';
    let message = '';

    try {
      const apiKey = this.vault.decrypt(row.api_key_ciphertext);
      const normalizedModels = normalizeProviderModels(
        row.provider_id,
        row.driver_type,
        row.default_model_id,
        row.models,
      );
      if (this.capabilityRegistry) {
        for (const modelMeta of normalizedModels) {
          this.capabilityRegistry.registerModel(modelMeta);
        }
      }
      const factory = new ModelProviderFactory(undefined, this.capabilityRegistry, this.cacheManager);
      const model = factory.getModel(row.default_model_id, {
        tenantId: ctx.tenantId,
        providerId: row.provider_id,
        provider: row.driver_type,
        apiKey,
        baseURL: row.base_url || undefined,
        headers: row.headers || undefined,
        organization: row.organization || undefined,
        timeoutMs: Math.min(15_000, Number(row.timeout_ms || 15_000)),
      });

      await generateText({
        model,
        prompt: 'Reply with OK',
        maxOutputTokens: 8,
      });

      status = 'SUCCESS';
      message = `连接成功：模型 ${row.default_model_id} 响应正常`;
    } catch (err: any) {
      status = 'FAILED';
      message = err?.message || '连接探测失败，请检查 Base URL、模型名称与 API Key';
    }

    const latencyMs = Date.now() - startedAt;
    await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      await safeClient.query(
        `UPDATE admin_ai_model_providers
         SET last_test_status = $3,
             last_test_message = $4,
             last_tested_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id, status, message],
      );
    });

    return { ok: status === 'SUCCESS', status, message, latencyMs };
  }

  /**
   * 供 ModelProviderFactory 在每轮对话实时解析当前租户的模型供应商与解密凭据
   */
  async resolveProviderForChat(params: {
    tenantId?: string;
    providerId?: string;
    modelId?: string;
  }): Promise<ResolvedTenantProviderConfig | null> {
    if (!params.tenantId || !this.tenantContextService) {
      return null;
    }

    try {
      const rows = await runWithTenantExecutor(this.tenantContextService, resolveCurrentSecurityContext({ tenantId: params.tenantId }),
        async (safeClient) => {
          const res = await safeClient.query(
            `SELECT provider_id, display_name, vendor_preset, driver_type, base_url,
                    api_key_ciphertext, default_model_id, models, headers, organization,
                    timeout_ms, is_default, enabled, updated_at
             FROM admin_ai_model_providers
             WHERE tenant_id = $1
             ORDER BY is_default DESC, enabled DESC, updated_at DESC`,
            [params.tenantId],
          );
          return res.rows || [];
        },
      );

      if (!rows.length) {
        return null;
      }

      let matched: any;
      if (params.providerId) {
        matched = rows.find((r: any) => r.provider_id === params.providerId);
        if (!matched) {
          return null;
        }
        if (!matched.enabled) {
          return {
            tenantId: params.tenantId,
            providerId: matched.provider_id,
            provider: matched.driver_type,
            vendorPreset: matched.vendor_preset,
            displayName: matched.display_name,
            apiKey: '',
            enabled: false,
          };
        }
      } else if (params.modelId) {
        const enabledRows = rows.filter((r: any) => r.enabled);
        matched =
          enabledRows.find(
            (r: any) =>
              r.default_model_id === params.modelId ||
              (Array.isArray(r.models) && r.models.some((m: any) => m?.modelId === params.modelId)),
          ) || enabledRows.find((r: any) => r.is_default) || enabledRows[0];
      } else {
        const enabledRows = rows.filter((r: any) => r.enabled);
        matched = enabledRows.find((r: any) => r.is_default) || enabledRows[0];
      }

      if (!matched) {
        return null;
      }

      const apiKey = this.vault.decrypt(matched.api_key_ciphertext);
      return {
        tenantId: params.tenantId,
        providerId: matched.provider_id,
        provider: matched.driver_type,
        vendorPreset: matched.vendor_preset,
        displayName: matched.display_name,
        baseURL: matched.base_url || undefined,
        apiKey,
        defaultModelId: matched.default_model_id,
        models: Array.isArray(matched.models) ? matched.models : [],
        headers: matched.headers && typeof matched.headers === 'object' ? matched.headers : undefined,
        organization: matched.organization || undefined,
        timeoutMs: Number(matched.timeout_ms || 60_000),
        isDefault: Boolean(matched.is_default),
        enabled: Boolean(matched.enabled),
        updatedAt: toIsoString(matched.updated_at),
      };
    } catch (err: any) {
      if (err instanceof BusinessException) throw err;
      this.logger.warn(
        `[PostgresAiProviderConfigService] Failed to resolve provider for tenant ${params.tenantId}: ${err?.message || err}`,
      );
      return null;
    }
  }
}
