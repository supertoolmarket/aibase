import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  type AiStorageRequestContext,
  type AiToolMarketplaceProvider,
  type TenantToolPluginInstallation,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapInstallationRow(row: any): TenantToolPluginInstallation {
  const masked =
    typeof row.config_masked === 'string'
      ? JSON.parse(row.config_masked)
      : row.config_masked || {};
  return {
    id: row.id,
    tenantId: row.tenant_id,
    pluginKey: row.plugin_key,
    enabled: Boolean(row.enabled),
    configCiphertext: row.config_ciphertext ?? null,
    configMasked: masked,
    hasSecretConfig: Boolean(row.has_secret_config),
    installedBy: row.installed_by ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

@Injectable()
export class PostgresAiToolMarketplaceAdapter implements AiToolMarketplaceProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.AI_SANDBOX_UNAVAILABLE,
        'AiTenantDatabaseExecutor 未就绪，无法访问工具市场持久化表',
      );
    }
    return this.tenantContextService;
  }

  async listInstallations(ctx: AiStorageRequestContext): Promise<TenantToolPluginInstallation[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_tool_plugins WHERE tenant_id = $1 ORDER BY updated_at DESC`,
        [ctx.tenantId],
      );
      return (res.rows || []).map(mapInstallationRow);
    });
  }

  async getInstallation(
    ctx: AiStorageRequestContext,
    pluginKey: string,
  ): Promise<TenantToolPluginInstallation | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_tool_plugins WHERE tenant_id = $1 AND plugin_key = $2 LIMIT 1`,
        [ctx.tenantId, pluginKey],
      );
      return res.rows[0] ? mapInstallationRow(res.rows[0]) : null;
    });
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
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const id = `aitpl_${randomUUID()}`;
      const res = await safeClient.query(
        `INSERT INTO admin_ai_tool_plugins (
           id, tenant_id, plugin_key, enabled, config_ciphertext,
           config_masked, has_secret_config, installed_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, clock_timestamp(), clock_timestamp())
         ON CONFLICT (tenant_id, plugin_key)
         DO UPDATE SET
           enabled = EXCLUDED.enabled,
           config_ciphertext = EXCLUDED.config_ciphertext,
           config_masked = EXCLUDED.config_masked,
           has_secret_config = EXCLUDED.has_secret_config,
           installed_by = EXCLUDED.installed_by,
           updated_at = clock_timestamp()
         RETURNING *`,
        [
          id,
          ctx.tenantId,
          input.pluginKey,
          input.enabled,
          input.configCiphertext ?? null,
          JSON.stringify(input.configMasked || {}),
          input.hasSecretConfig,
          ctx.memberId ?? null,
        ],
      );
      return mapInstallationRow(res.rows[0]);
    });
  }

  async setInstallationEnabled(
    ctx: AiStorageRequestContext,
    pluginKey: string,
    enabled: boolean,
  ): Promise<TenantToolPluginInstallation | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `UPDATE admin_ai_tool_plugins
         SET enabled = $3, installed_by = $4, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND plugin_key = $2
         RETURNING *`,
        [ctx.tenantId, pluginKey, enabled, ctx.memberId ?? null],
      );
      return res.rows[0] ? mapInstallationRow(res.rows[0]) : null;
    });
  }

  async deleteInstallation(ctx: AiStorageRequestContext, pluginKey: string): Promise<boolean> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `DELETE FROM admin_ai_tool_plugins WHERE tenant_id = $1 AND plugin_key = $2`,
        [ctx.tenantId, pluginKey],
      );
      return (res.rowCount || 0) > 0;
    });
  }
}
