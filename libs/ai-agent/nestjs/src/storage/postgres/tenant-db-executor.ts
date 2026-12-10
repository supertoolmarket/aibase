import { Injectable, Inject, Optional } from '@nestjs/common';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { AiSecurityContext, StorageTransactionContext } from '@supertoolmarket/ai-agent-core';
import { createAiSecurityContext } from '@supertoolmarket/ai-agent-core';

export const AI_PG_POOL_TOKEN = Symbol('AI_PG_POOL_TOKEN');
export const AI_TENANT_DB_EXECUTOR_TOKEN = Symbol('AI_TENANT_DB_EXECUTOR_TOKEN');

export interface AiPgSafeClient {
  query<R extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export interface AiTenantDatabaseExecutor {
  withTenantContext<T>(
    ctx: AiSecurityContext,
    fn: (client: AiPgSafeClient) => Promise<T>,
  ): Promise<T>;
}

/**
 * 默认 PostgreSQL 租户上下文执行器（使用标准 pg.Pool + RLS 会话变量）
 */
@Injectable()
export class PostgresTenantDbExecutor implements AiTenantDatabaseExecutor {
  constructor(
    @Optional()
    @Inject(AI_PG_POOL_TOKEN)
    private readonly pool?: Pool,
  ) {}

  async withTenantContext<T>(
    ctx: AiSecurityContext,
    fn: (client: AiPgSafeClient) => Promise<T>,
  ): Promise<T> {
    if (!this.pool) {
      throw new Error('AI_PG_POOL_TOKEN is not configured for PostgresTenantDbExecutor');
    }

    const client: PoolClient = await this.pool.connect();
    try {
      const accountId =
        typeof ctx.metadata?.accountId === 'string' && ctx.metadata.accountId
          ? ctx.metadata.accountId
          : ctx.userId;
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [ctx.tenantId]);
      await client.query(`SELECT set_config('app.current_account_id', $1, true)`, [accountId]);
      await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [ctx.userId]);
      await client.query(`SELECT set_config('app.bypass_rls', $1, true)`, [
        ctx.bypassRls ? 'true' : 'false',
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      client.release();
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      throw err;
    }
  }
}

/**
 * 统一执行租户级 DB 操作。
 * 兼容标准 AiTenantDatabaseExecutor.withTenantContext 以及旧宿主提供的 withPluginSecurityContext(tenantId, fn)。
 */
export async function runWithTenantExecutor<T>(
  executor: AiTenantDatabaseExecutor | Record<string, any> | undefined,
  ctx: AiSecurityContext,
  fn: (client: AiPgSafeClient) => Promise<T>,
): Promise<T> {
  if (!executor) {
    throw new Error('AI tenant database executor is not configured');
  }
  if (typeof (executor as any).withPluginSecurityContext === 'function') {
    return (executor as any).withPluginSecurityContext(ctx.tenantId, fn);
  }
  if (typeof (executor as AiTenantDatabaseExecutor).withTenantContext === 'function') {
    return (executor as AiTenantDatabaseExecutor).withTenantContext(ctx, fn);
  }
  throw new Error('Unsupported tenant database executor implementation');
}

export function resolveCurrentSecurityContext(
  explicit?: AiSecurityContext | {
    tenantId?: string;
    userId?: string;
    isSuperAdmin?: boolean;
    isPlatformOperator?: boolean;
    permissions?: string[];
    roles?: string[];
    metadata?: Record<string, unknown>;
  },
  fallbackTenantId = 'default',
  fallbackUserId = 'system',
): AiSecurityContext {
  if (explicit && 'tenantId' in explicit && explicit.tenantId) {
    return createAiSecurityContext({
      tenantId: explicit.tenantId,
      userId: explicit.userId ?? fallbackUserId,
      roles: explicit.roles,
      permissions: explicit.permissions,
      isSuperAdmin: explicit.isSuperAdmin,
      isPlatformOperator: explicit.isPlatformOperator,
      bypassRls: (explicit as AiSecurityContext).bypassRls,
      metadata: (explicit as any).metadata,
    });
  }
  return createAiSecurityContext({
    tenantId: fallbackTenantId,
    userId: fallbackUserId,
    roles: [],
    permissions: [],
    isSuperAdmin: false,
    isPlatformOperator: false,
  });
}

export function createInlineTxContext(client: any, txId = 'inline_tx'): StorageTransactionContext {
  return {
    txId,
    commit: async () => {},
    rollback: async () => {},
    rawConnection: { client },
  };
}

