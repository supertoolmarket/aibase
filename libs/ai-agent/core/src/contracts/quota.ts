import type { AiStorageRequestContext } from './storage';

/**
 * 租户配额与用量流水存储适配器注入令牌 (SPI)
 */
export const AI_QUOTA_PROVIDER_TOKEN = Symbol('AI_QUOTA_PROVIDER_TOKEN');

/**
 * 三维 Token 计量与成本核算明细 (M23 REQ-09-03)
 */
export interface AiTokenUsageBreakdown {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptCacheHitTokens: number;
  promptCacheMissTokens: number;
  cacheHitRate: number;
  estimatedCostCny: number;
  cacheSavedCny: number;
  ttftMs?: number;
  durationMs?: number;
}

/**
 * 租户配额与速率限制配置 (M23 REQ-09-07)
 */
export interface AiTenantQuotaConfig {
  tenantId: string;
  rpmLimit: number;
  tpmLimit: number;
  dailyTokenLimit: number;
  monthlyTokenLimit: number;
  monthlyBudgetCny?: number | null;
  budgetWarnRatio?: number;
  budgetHardCapEnabled?: boolean;
  enabled: boolean;
  updatedBy?: string | null;
  updatedAt?: string;
}

/**
 * 默认租户配额水位
 */
export const DEFAULT_TENANT_QUOTA_LIMITS = {
  rpmLimit: 60,
  tpmLimit: 200_000,
  dailyTokenLimit: 2_000_000,
  monthlyTokenLimit: 50_000_000,
  monthlyBudgetCny: null as number | null,
  budgetWarnRatio: 0.8,
  budgetHardCapEnabled: true,
  enabled: true,
} as const;

/**
 * 更新租户配额配置 DTO
 */
export interface UpsertTenantQuotaDto {
  rpmLimit?: number;
  tpmLimit?: number;
  dailyTokenLimit?: number;
  monthlyTokenLimit?: number;
  monthlyBudgetCny?: number | null;
  budgetWarnRatio?: number;
  budgetHardCapEnabled?: boolean;
  enabled?: boolean;
}

/**
 * 租户周期用量汇总快照
 */
export interface AiTenantUsageSnapshot {
  tenantId: string;
  dailyTokensUsed: number;
  monthlyTokensUsed: number;
  dailyRequests: number;
  monthlyRequests: number;
  dailyCacheHitTokens: number;
  monthlyCacheHitTokens: number;
  estimatedMonthlyCostCny: number;
  cacheSavedMonthlyCny?: number;
  quota: AiTenantQuotaConfig;
}

/**
 * 配额与限流门禁检查结果
 */
export interface QuotaCheckResult {
  allowed: boolean;
  reason?:
    | 'rpm_exceeded'
    | 'tpm_exceeded'
    | 'daily_quota_exceeded'
    | 'monthly_quota_exceeded';
  retryAfterSeconds?: number;
  message?: string;
}

/**
 * 用量流水入账记录
 */
export interface AiUsageLedgerEntry {
  tenantId: string;
  memberId: string;
  sessionId?: string;
  taskId?: string;
  modelId: string;
  usage: AiTokenUsageBreakdown;
}

/**
 * 开发者就地调试器全链路探针快照 (M23 REQ-09-10)
 */
export interface AiDebugProbeSnapshot {
  taskId: string;
  modelId: string;
  providerId?: string;
  ttftMs?: number;
  durationMs?: number;
  systemPrompt: string;
  viewport?: Record<string, any>;
  businessContext?: Record<string, any>;
  activatedSkills?: Array<{ id: string; name?: string; source?: string }>;
  kbCitations?: Array<{ documentId?: string; title?: string; score?: number; snippet?: string }>;
  compressionStats?: {
    compressed?: boolean;
    originalCount?: number;
    finalCount?: number;
    estimatedSavedTokens?: number;
  };
  usage?: AiTokenUsageBreakdown;
  rawChunkCount?: number;
  createdAt: string;
}

/**
 * 租户配额与三维 Token 流水持久化 SPI
 */
export interface AiQuotaProvider {
  getQuotaConfig(ctx: AiStorageRequestContext): Promise<AiTenantQuotaConfig>;
  upsertQuotaConfig(
    ctx: AiStorageRequestContext,
    dto: UpsertTenantQuotaDto,
  ): Promise<AiTenantQuotaConfig>;
  getPeriodUsage(ctx: AiStorageRequestContext): Promise<AiTenantUsageSnapshot>;
  recordUsageLedger(
    ctx: AiStorageRequestContext,
    entry: AiUsageLedgerEntry,
  ): Promise<void>;
}
