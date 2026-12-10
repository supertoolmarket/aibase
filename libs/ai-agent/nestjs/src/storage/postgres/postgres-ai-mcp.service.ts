import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  BusinessException,
  ErrorCode,
  type AiMcpConfigProvider,
  type AiStorageRequestContext,
  type McpAuthType,
  type McpConnectionState,
  type McpServerConfig,
  type McpTransportType,
  type UpsertMcpServerDto,
} from '@supertoolmarket/ai-agent-core';
import { AesGcmCredentialVault } from '../../providers/credential-vault';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import {
  aiAgentDrizzleSchema,
  aiMcpServers,
  type AiAgentDrizzleDb,
} from './ai-agent.schema';

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(String(val)).toISOString();
}

function mapMcpServerRow(row: typeof aiMcpServers.$inferSelect): McpServerConfig {
  return {
    id: row.id,
    tenantId: row.tenantId,
    serverKey: row.serverKey,
    displayName: row.displayName,
    transportType: (row.transportType as McpTransportType) || 'streamable_http',
    endpointUrl: row.endpointUrl ?? null,
    command: row.command ?? null,
    args: Array.isArray(row.argsJson) ? row.argsJson : [],
    headers: (row.headersJson as Record<string, string>) || {},
    authType: (row.authType as McpAuthType) || 'none',
    authMasked: row.authMasked ?? null,
    trustedDomains: Array.isArray(row.trustedDomains) ? row.trustedDomains : [],
    timeoutMs: Number(row.timeoutMs) || 15000,
    enabled: Boolean(row.enabled),
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

@Injectable()
export class PostgresAiMcpConfigAdapter implements AiMcpConfigProvider {
  private readonly vault: AesGcmCredentialVault;

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(AesGcmCredentialVault)
    vault?: AesGcmCredentialVault,
  ) {
    this.vault = vault || new AesGcmCredentialVault();
  }

  private async withTenantDb<T>(
    ctx: AiStorageRequestContext,
    fn: (txDb: AiAgentDrizzleDb) => Promise<T>,
  ): Promise<T> {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is not available in AiStorageModule',
      );
    }
    return runWithTenantExecutor(this.tenantContextService, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const txDb = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      return fn(txDb);
    });
  }

  async listServers(
    ctx: AiStorageRequestContext,
    options?: { enabledOnly?: boolean },
  ): Promise<McpServerConfig[]> {
    return this.withTenantDb(ctx, async (txDb) => {
      const conditions = [eq(aiMcpServers.tenantId, ctx.tenantId)];
      if (options?.enabledOnly) {
        conditions.push(eq(aiMcpServers.enabled, true));
      }

      const rows = await txDb
        .select()
        .from(aiMcpServers)
        .where(and(...conditions))
        .orderBy(asc(aiMcpServers.serverKey));

      return rows.map(mapMcpServerRow);
    });
  }

  async getServerByKey(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<McpServerConfig | null> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [row] = await txDb
        .select()
        .from(aiMcpServers)
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        )
        .limit(1);

      return row ? mapMcpServerRow(row) : null;
    });
  }

  async upsertServer(
    ctx: AiStorageRequestContext,
    dto: UpsertMcpServerDto,
  ): Promise<McpServerConfig> {
    const serverKey = dto.serverKey?.trim();
    if (!serverKey || !/^[a-zA-Z0-9_-]{1,64}$/.test(serverKey)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        'serverKey 仅允许字母、数字、下划线或短横线，长度 1~64',
      );
    }

    return this.withTenantDb(ctx, async (txDb) => {
      const [existing] = await txDb
        .select()
        .from(aiMcpServers)
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        )
        .limit(1);

      const encrypted = dto.authToken ? this.vault.encrypt(dto.authToken) : null;
      const authCiphertext = encrypted
        ? encrypted.ciphertext
        : existing?.authCiphertext ?? null;
      const authMasked = encrypted
        ? encrypted.masked
        : existing?.authMasked ?? null;

      if (existing) {
        const [updated] = await txDb
          .update(aiMcpServers)
          .set({
            displayName: dto.displayName || existing.displayName,
            transportType: dto.transportType || existing.transportType,
            endpointUrl: dto.endpointUrl !== undefined ? dto.endpointUrl : existing.endpointUrl,
            command: dto.command !== undefined ? dto.command : existing.command,
            argsJson: dto.args ?? existing.argsJson,
            headersJson: dto.headers ?? existing.headersJson,
            authType: dto.authType ?? existing.authType,
            authCiphertext,
            authMasked,
            trustedDomains: dto.trustedDomains ?? existing.trustedDomains,
            timeoutMs: dto.timeoutMs ?? existing.timeoutMs,
            enabled: dto.enabled !== undefined ? dto.enabled : existing.enabled,
            updatedBy: ctx.memberId,
            updatedAt: new Date().toISOString(),
          })
          .where(
            and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
          )
          .returning();
        return mapMcpServerRow(updated);
      }

      const [inserted] = await txDb
        .insert(aiMcpServers)
        .values({
          id: `aimcp_${randomUUID()}`,
          tenantId: ctx.tenantId,
          serverKey,
          displayName: dto.displayName || serverKey,
          transportType: dto.transportType || 'streamable_http',
          endpointUrl: dto.endpointUrl ?? null,
          command: dto.command ?? null,
          argsJson: dto.args ?? [],
          headersJson: dto.headers ?? {},
          authType: dto.authType ?? 'none',
          authCiphertext,
          authMasked,
          trustedDomains: dto.trustedDomains ?? [],
          timeoutMs: dto.timeoutMs ?? 15000,
          enabled: dto.enabled ?? true,
          createdBy: ctx.memberId,
          updatedBy: ctx.memberId,
        })
        .returning();

      return mapMcpServerRow(inserted);
    });
  }

  async deleteServer(ctx: AiStorageRequestContext, serverKey: string): Promise<void> {
    await this.withTenantDb(ctx, async (txDb) => {
      await txDb
        .delete(aiMcpServers)
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        );
    });
  }

  async getDecryptedAuthToken(
    ctx: AiStorageRequestContext,
    serverKey: string,
  ): Promise<string | null> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [row] = await txDb
        .select({ authCiphertext: aiMcpServers.authCiphertext })
        .from(aiMcpServers)
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        )
        .limit(1);

      if (!row?.authCiphertext) return null;
      return this.vault.decrypt(row.authCiphertext);
    });
  }

  async updateAuthToken(
    ctx: AiStorageRequestContext,
    serverKey: string,
    newToken: string,
    status?: McpConnectionState,
  ): Promise<void> {
    await this.withTenantDb(ctx, async (txDb) => {
      const { ciphertext, masked } = this.vault.encrypt(newToken);
      await txDb
        .update(aiMcpServers)
        .set({
          authCiphertext: ciphertext,
          authMasked: masked,
          ...(status ? { lastStatus: status, lastError: null } : {}),
          updatedBy: ctx.memberId,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        );
    });
  }

  async updateServerStatus(
    ctx: AiStorageRequestContext,
    serverKey: string,
    status: McpConnectionState,
    lastError?: string | null,
  ): Promise<void> {
    await this.withTenantDb(ctx, async (txDb) => {
      await txDb
        .update(aiMcpServers)
        .set({
          lastStatus: status,
          lastError: lastError ?? null,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(eq(aiMcpServers.tenantId, ctx.tenantId), eq(aiMcpServers.serverKey, serverKey)),
        );
    });
  }
}
