import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  BusinessException,
  DEFAULT_TENANT_QUOTA_LIMITS,
  ErrorCode,
  type AiQuotaProvider,
  type AiStorageRequestContext,
  type AiTenantQuotaConfig,
  type AiTenantUsageSnapshot,
  type AiUsageLedgerEntry,
  type UpsertTenantQuotaDto,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';
import {
  aiAgentDrizzleSchema,
  aiTenantQuotas,
  aiUsageLedger,
  type AiAgentDrizzleDb,
} from './ai-agent.schema';

@Injectable()
export class PostgresAiQuotaAdapter implements AiQuotaProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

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

  async getQuotaConfig(ctx: AiStorageRequestContext): Promise<AiTenantQuotaConfig> {
    return this.withTenantDb(ctx, async (txDb) => {
      const [row] = await txDb
        .select()
        .from(aiTenantQuotas)
        .where(eq(aiTenantQuotas.tenantId, ctx.tenantId))
        .limit(1);

      if (!row) {
        return {
          tenantId: ctx.tenantId,
          ...DEFAULT_TENANT_QUOTA_LIMITS,
        };
      }

      return {
        tenantId: row.tenantId,
        rpmLimit: Number(row.rpmLimit),
        tpmLimit: Number(row.tpmLimit),
        dailyTokenLimit: Number(row.dailyTokenLimit),
        monthlyTokenLimit: Number(row.monthlyTokenLimit),
        monthlyBudgetCny:
          row.monthlyBudgetCny !== null && row.monthlyBudgetCny !== undefined
            ? Number(row.monthlyBudgetCny)
            : null,
        budgetWarnRatio: Number(row.budgetWarnRatio),
        budgetHardCapEnabled: Boolean(row.budgetHardCapEnabled),
        enabled: Boolean(row.enabled),
        updatedBy: row.updatedBy ?? null,
        updatedAt: String(row.updatedAt),
      };
    });
  }

  async upsertQuotaConfig(
    ctx: AiStorageRequestContext,
    dto: UpsertTenantQuotaDto,
  ): Promise<AiTenantQuotaConfig> {
    const validatePositiveInt = (val: unknown, name: string) => {
      if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val) || val < 1)) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `${name} 必须为大于 0 的正整数`,
        );
      }
    };
    validatePositiveInt(dto.rpmLimit, 'rpmLimit');
    validatePositiveInt(dto.tpmLimit, 'tpmLimit');
    validatePositiveInt(dto.dailyTokenLimit, 'dailyTokenLimit');
    validatePositiveInt(dto.monthlyTokenLimit, 'monthlyTokenLimit');
    if (
      dto.monthlyBudgetCny !== undefined &&
      dto.monthlyBudgetCny !== null &&
      (typeof dto.monthlyBudgetCny !== 'number' ||
        !Number.isFinite(dto.monthlyBudgetCny) ||
        dto.monthlyBudgetCny <= 0)
    ) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        'monthlyBudgetCny 必须为大于 0 的有限数字',
      );
    }
    if (
      dto.budgetWarnRatio !== undefined &&
      (typeof dto.budgetWarnRatio !== 'number' ||
        !Number.isFinite(dto.budgetWarnRatio) ||
        dto.budgetWarnRatio <= 0 ||
        dto.budgetWarnRatio >= 1)
    ) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        'budgetWarnRatio 必须为介于 0 和 1 之间的有限数字',
      );
    }

    return this.withTenantDb(ctx, async (txDb) => {
      const prev = await (async () => {
        const [r] = await txDb
          .select()
          .from(aiTenantQuotas)
          .where(eq(aiTenantQuotas.tenantId, ctx.tenantId))
          .limit(1);
        return r;
      })();

      const rpmLimit = Math.round(dto.rpmLimit ?? prev?.rpmLimit ?? DEFAULT_TENANT_QUOTA_LIMITS.rpmLimit);
      const tpmLimit = Math.round(dto.tpmLimit ?? prev?.tpmLimit ?? DEFAULT_TENANT_QUOTA_LIMITS.tpmLimit);
      const dailyTokenLimit = Math.round(
        dto.dailyTokenLimit ?? prev?.dailyTokenLimit ?? DEFAULT_TENANT_QUOTA_LIMITS.dailyTokenLimit,
      );
      const monthlyTokenLimit = Math.round(
        dto.monthlyTokenLimit ??
          prev?.monthlyTokenLimit ??
          DEFAULT_TENANT_QUOTA_LIMITS.monthlyTokenLimit,
      );
      const monthlyBudgetCny =
        dto.monthlyBudgetCny !== undefined
          ? dto.monthlyBudgetCny
          : prev?.monthlyBudgetCny !== undefined && prev?.monthlyBudgetCny !== null
            ? Number(prev.monthlyBudgetCny)
            : null;
      const budgetWarnRatio =
        dto.budgetWarnRatio !== undefined
          ? dto.budgetWarnRatio
          : prev?.budgetWarnRatio !== undefined && prev?.budgetWarnRatio !== null
            ? Number(prev.budgetWarnRatio)
            : DEFAULT_TENANT_QUOTA_LIMITS.budgetWarnRatio;
      const budgetHardCapEnabled =
        dto.budgetHardCapEnabled ??
        prev?.budgetHardCapEnabled ??
        DEFAULT_TENANT_QUOTA_LIMITS.budgetHardCapEnabled;
      const enabled = dto.enabled ?? prev?.enabled ?? DEFAULT_TENANT_QUOTA_LIMITS.enabled;

      const [saved] = await txDb
        .insert(aiTenantQuotas)
        .values({
          tenantId: ctx.tenantId,
          rpmLimit,
          tpmLimit,
          dailyTokenLimit,
          monthlyTokenLimit,
          monthlyBudgetCny,
          budgetWarnRatio,
          budgetHardCapEnabled,
          enabled,
          updatedBy: ctx.memberId ?? null,
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: aiTenantQuotas.tenantId,
          set: {
            rpmLimit,
            tpmLimit,
            dailyTokenLimit,
            monthlyTokenLimit,
            monthlyBudgetCny,
            budgetWarnRatio,
            budgetHardCapEnabled,
            enabled,
            updatedBy: ctx.memberId ?? null,
            updatedAt: new Date().toISOString(),
          },
        })
        .returning();

      return {
        tenantId: saved.tenantId,
        rpmLimit: Number(saved.rpmLimit),
        tpmLimit: Number(saved.tpmLimit),
        dailyTokenLimit: Number(saved.dailyTokenLimit),
        monthlyTokenLimit: Number(saved.monthlyTokenLimit),
        monthlyBudgetCny:
          saved.monthlyBudgetCny !== null && saved.monthlyBudgetCny !== undefined
            ? Number(saved.monthlyBudgetCny)
            : null,
        budgetWarnRatio: Number(saved.budgetWarnRatio),
        budgetHardCapEnabled: Boolean(saved.budgetHardCapEnabled),
        enabled: Boolean(saved.enabled),
        updatedBy: saved.updatedBy ?? null,
        updatedAt: String(saved.updatedAt),
      };
    });
  }

  async getPeriodUsage(ctx: AiStorageRequestContext): Promise<AiTenantUsageSnapshot> {
    const quota = await this.getQuotaConfig(ctx);

    return this.withTenantDb(ctx, async (txDb) => {
      const now = new Date();
      const dayStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      ).toISOString();
      const monthStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
      ).toISOString();

      const [dailyRow] = await txDb
        .select({
          tokens: sql<number>`COALESCE(SUM(${aiUsageLedger.totalTokens}), 0)::bigint`,
          cacheHits: sql<number>`COALESCE(SUM(${aiUsageLedger.cacheHitTokens}), 0)::bigint`,
          requests: sql<number>`COUNT(*)::int`,
        })
        .from(aiUsageLedger)
        .where(and(eq(aiUsageLedger.tenantId, ctx.tenantId), gte(aiUsageLedger.createdAt, dayStart)));

      const [monthlyRow] = await txDb
        .select({
          tokens: sql<number>`COALESCE(SUM(${aiUsageLedger.totalTokens}), 0)::bigint`,
          cacheHits: sql<number>`COALESCE(SUM(${aiUsageLedger.cacheHitTokens}), 0)::bigint`,
          requests: sql<number>`COUNT(*)::int`,
          costCny: sql<number>`COALESCE(SUM(${aiUsageLedger.estimatedCostCny}), 0)::float8`,
          savedCny: sql<number>`COALESCE(SUM(${aiUsageLedger.cacheSavedCny}), 0)::float8`,
        })
        .from(aiUsageLedger)
        .where(
          and(eq(aiUsageLedger.tenantId, ctx.tenantId), gte(aiUsageLedger.createdAt, monthStart)),
        );

      return {
        tenantId: ctx.tenantId,
        dailyTokensUsed: Number(dailyRow?.tokens ?? 0),
        monthlyTokensUsed: Number(monthlyRow?.tokens ?? 0),
        dailyRequests: Number(dailyRow?.requests ?? 0),
        monthlyRequests: Number(monthlyRow?.requests ?? 0),
        dailyCacheHitTokens: Number(dailyRow?.cacheHits ?? 0),
        monthlyCacheHitTokens: Number(monthlyRow?.cacheHits ?? 0),
        estimatedMonthlyCostCny: Number(Number(monthlyRow?.costCny ?? 0).toFixed(6)),
        cacheSavedMonthlyCny: Number(Number(monthlyRow?.savedCny ?? 0).toFixed(6)),
        quota,
      };
    });
  }

  async recordUsageLedger(
    ctx: AiStorageRequestContext,
    entry: AiUsageLedgerEntry,
  ): Promise<void> {
    await this.withTenantDb(ctx, async (txDb) => {
      await txDb.insert(aiUsageLedger).values({
        id: `aiuse_${randomUUID()}`,
        tenantId: ctx.tenantId,
        memberId: entry.memberId || ctx.memberId,
        sessionId: entry.sessionId ?? null,
        taskId: entry.taskId ?? null,
        modelId: entry.modelId || 'default',
        promptTokens: Math.round(entry.usage.promptTokens || 0),
        completionTokens: Math.round(entry.usage.completionTokens || 0),
        totalTokens: Math.round(entry.usage.totalTokens || 0),
        cacheHitTokens: Math.round(entry.usage.promptCacheHitTokens || 0),
        cacheMissTokens: Math.round(entry.usage.promptCacheMissTokens || 0),
        estimatedCostCny: String(entry.usage.estimatedCostCny ?? 0),
        cacheSavedCny: String(entry.usage.cacheSavedCny ?? 0),
        ttftMs: entry.usage.ttftMs !== undefined ? Math.round(entry.usage.ttftMs) : null,
        durationMs: entry.usage.durationMs !== undefined ? Math.round(entry.usage.durationMs) : null,
      });
    });
  }
}
