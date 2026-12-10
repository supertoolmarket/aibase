import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import {
  AI_QUOTA_PROVIDER_TOKEN,
  BusinessException,
  DEFAULT_TENANT_QUOTA_LIMITS,
  ErrorCode,
  type AiQuotaProvider,
  type AiStorageRequestContext,
  type AiTenantQuotaConfig,
  type AiTenantUsageSnapshot,
  type AiUsageLedgerEntry,
  type QuotaCheckResult,
  type UpsertTenantQuotaDto,
} from '@supertoolmarket/ai-agent-core';

interface SlidingWindowEntry {
  timestamp: number;
  tokens: number;
}

/**
 * 内存兜底配额存储实现（无外部数据库时自动启用，保障独立单测与轻量宿主可用）
 */
@Injectable()
export class InMemoryAiQuotaProvider implements AiQuotaProvider {
  private readonly configs = new Map<string, AiTenantQuotaConfig>();
  private readonly ledgers: AiUsageLedgerEntry[] = [];

  async getQuotaConfig(ctx: AiStorageRequestContext): Promise<AiTenantQuotaConfig> {
    const existing = this.configs.get(ctx.tenantId);
    if (existing) return existing;
    return {
      tenantId: ctx.tenantId,
      ...DEFAULT_TENANT_QUOTA_LIMITS,
    };
  }

  async upsertQuotaConfig(
    ctx: AiStorageRequestContext,
    dto: UpsertTenantQuotaDto,
  ): Promise<AiTenantQuotaConfig> {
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
    const prev = await this.getQuotaConfig(ctx);
    const next: AiTenantQuotaConfig = {
      ...prev,
      ...(dto.rpmLimit !== undefined ? { rpmLimit: dto.rpmLimit } : {}),
      ...(dto.tpmLimit !== undefined ? { tpmLimit: dto.tpmLimit } : {}),
      ...(dto.dailyTokenLimit !== undefined ? { dailyTokenLimit: dto.dailyTokenLimit } : {}),
      ...(dto.monthlyTokenLimit !== undefined
        ? { monthlyTokenLimit: dto.monthlyTokenLimit }
        : {}),
      ...(dto.monthlyBudgetCny !== undefined
        ? { monthlyBudgetCny: dto.monthlyBudgetCny }
        : {}),
      ...(dto.budgetWarnRatio !== undefined
        ? { budgetWarnRatio: dto.budgetWarnRatio }
        : {}),
      ...(dto.budgetHardCapEnabled !== undefined
        ? { budgetHardCapEnabled: dto.budgetHardCapEnabled }
        : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      updatedBy: ctx.memberId,
      updatedAt: new Date().toISOString(),
    };
    this.configs.set(ctx.tenantId, next);
    return next;
  }

  async getPeriodUsage(ctx: AiStorageRequestContext): Promise<AiTenantUsageSnapshot> {
    const quota = await this.getQuotaConfig(ctx);
    const tenantEntries = this.ledgers.filter((e) => e.tenantId === ctx.tenantId);
    let totalTokens = 0;
    let cacheHits = 0;
    let totalCost = 0;
    let totalSaved = 0;
    for (const e of tenantEntries) {
      totalTokens += e.usage.totalTokens || 0;
      cacheHits += e.usage.promptCacheHitTokens || 0;
      totalCost += e.usage.estimatedCostCny || 0;
      totalSaved += e.usage.cacheSavedCny || 0;
    }
    return {
      tenantId: ctx.tenantId,
      dailyTokensUsed: totalTokens,
      monthlyTokensUsed: totalTokens,
      dailyRequests: tenantEntries.length,
      monthlyRequests: tenantEntries.length,
      dailyCacheHitTokens: cacheHits,
      monthlyCacheHitTokens: cacheHits,
      estimatedMonthlyCostCny: Number(totalCost.toFixed(6)),
      cacheSavedMonthlyCny: Number(totalSaved.toFixed(6)),
      quota,
    };
  }

  async recordUsageLedger(
    _ctx: AiStorageRequestContext,
    entry: AiUsageLedgerEntry,
  ): Promise<void> {
    this.ledgers.push(entry);
  }
}

/**
 * 租户配额管理与 60s 滑动窗口 TPM/RPM 限流服务 (M23 REQ-09-07)
 */
@Injectable()
export class TenantQuotaService {
  private readonly windows = new Map<string, SlidingWindowEntry[]>();
  private readonly fallbackProvider = new InMemoryAiQuotaProvider();
  private nowFn: () => number = () => Date.now();

  constructor(
    @Optional()
    @Inject(AI_QUOTA_PROVIDER_TOKEN)
    private readonly quotaProvider?: AiQuotaProvider,
  ) {}

  public setClock(nowFn: () => number): void {
    this.nowFn = nowFn;
  }

  public resetWindow(tenantId?: string): void {
    if (tenantId) {
      this.windows.delete(tenantId);
    } else {
      this.windows.clear();
    }
  }

  private get provider(): AiQuotaProvider {
    return this.quotaProvider || this.fallbackProvider;
  }

  public async getUsageSnapshot(ctx: AiStorageRequestContext): Promise<AiTenantUsageSnapshot> {
    return this.provider.getPeriodUsage(ctx);
  }

  public async upsertQuota(
    ctx: AiStorageRequestContext,
    dto: UpsertTenantQuotaDto,
  ): Promise<AiTenantQuotaConfig> {
    return this.provider.upsertQuotaConfig(ctx, dto);
  }

  private pruneWindow(tenantId: string, now: number): SlidingWindowEntry[] {
    const cutoff = now - 60_000;
    const list = this.windows.get(tenantId) || [];
    const pruned = list.filter((item) => item.timestamp > cutoff);
    this.windows.set(tenantId, pruned);
    return pruned;
  }

  public async checkAndReserve(
    ctx: AiStorageRequestContext,
    estimatedTokens: number = 1000,
  ): Promise<QuotaCheckResult> {
    const snapshot = await this.provider.getPeriodUsage(ctx);
    const quota = snapshot.quota;

    if (!quota.enabled) {
      return { allowed: true };
    }

    // 1. 日/月周期配额硬阻断（不可重试）
    if (quota.dailyTokenLimit > 0 && snapshot.dailyTokensUsed >= quota.dailyTokenLimit) {
      return {
        allowed: false,
        reason: 'daily_quota_exceeded',
        message: `当前租户今日 AI Token 配额已耗尽 (${snapshot.dailyTokensUsed}/${quota.dailyTokenLimit})，请联系管理员调整配额或明日再试。`,
      };
    }

    if (quota.monthlyTokenLimit > 0 && snapshot.monthlyTokensUsed >= quota.monthlyTokenLimit) {
      return {
        allowed: false,
        reason: 'monthly_quota_exceeded',
        message: `当前租户本月 AI Token 配额已耗尽 (${snapshot.monthlyTokensUsed}/${quota.monthlyTokenLimit})，请联系管理员扩容。`,
      };
    }

    // 2. 60s 滑动窗口瞬时速率限制 (RPM & TPM)
    const now = this.nowFn();
    const entries = this.pruneWindow(ctx.tenantId, now);

    if (quota.rpmLimit > 0 && entries.length >= quota.rpmLimit) {
      const oldestTs = entries[0]?.timestamp ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + 60_000 - now) / 1000));
      return {
        allowed: false,
        reason: 'rpm_exceeded',
        retryAfterSeconds,
        message: `请求过于频繁，已触发租户每分钟请求上限 (${quota.rpmLimit} RPM)，请在 ${retryAfterSeconds} 秒后重试。`,
      };
    }

    const windowTokens = entries.reduce((sum, e) => sum + e.tokens, 0);
    const safeEst = Math.max(0, Math.round(estimatedTokens));
    if (quota.tpmLimit > 0 && windowTokens + safeEst > quota.tpmLimit) {
      const oldestTs = entries[0]?.timestamp ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + 60_000 - now) / 1000));
      return {
        allowed: false,
        reason: 'tpm_exceeded',
        retryAfterSeconds,
        message: `当前分钟 Token 吞吐量已达租户上限 (${quota.tpmLimit} TPM)，请在 ${retryAfterSeconds} 秒后重试。`,
      };
    }

    // 预占本次滑动窗口名额
    entries.push({ timestamp: now, tokens: safeEst });
    this.windows.set(ctx.tenantId, entries);
    return { allowed: true };
  }

  public async settleUsage(
    ctx: AiStorageRequestContext,
    entry: AiUsageLedgerEntry,
    reservedTokens: number = 0,
  ): Promise<void> {
    const now = this.nowFn();
    const list = this.pruneWindow(ctx.tenantId, now);
    const actualTokens = entry.usage.totalTokens || 0;
    const diff = actualTokens - Math.max(0, reservedTokens);
    if (diff !== 0 && list.length > 0) {
      const last = list[list.length - 1];
      last.tokens = Math.max(0, last.tokens + diff);
    }

    await this.provider.recordUsageLedger(ctx, entry);
  }
}

/**
 * NestJS 请求级 TPM / RPM 速率与配额守卫 (M23 REQ-09-07)
 */
@Injectable()
export class AiRateLimiterGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(TenantQuotaService)
    private readonly quotaService?: TenantQuotaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.quotaService) return true;
    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();

    const tenantId = req?.user?.tenantId || req?.body?.tenantId;
    const memberId = req?.user?.membershipId || req?.user?.id || 'anonymous';
    if (!tenantId) return true;

    const check = await this.quotaService.checkAndReserve(
      { tenantId, memberId, accountId: req?.user?.accountId },
      500,
    );

    if (!check.allowed) {
      if (check.retryAfterSeconds && res?.setHeader) {
        res.setHeader('Retry-After', String(check.retryAfterSeconds));
      }
      const isQuotaHardLimit =
        check.reason === 'daily_quota_exceeded' || check.reason === 'monthly_quota_exceeded';
      throw new BusinessException(
        isQuotaHardLimit ? ErrorCode.AI_QUOTA_EXCEEDED : ErrorCode.AI_RATE_LIMITED,
        check.message || '请求触发租户配额或频率限制',
      );
    }

    return true;
  }
}
