import type { AiStorageRequestContext } from './storage';

/**
 * Tenant quota and usage ledger storage adapter injection token (SPI)
 */
export const AI_QUOTA_PROVIDER_TOKEN = Symbol('AI_QUOTA_PROVIDER_TOKEN');

/**
 * Three-dimensional token metering and cost accounting details (M23 REQ-09-03)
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
 * Tenant quota and rate-limit configuration (M23 REQ-09-07)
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
 * Default tenant quota thresholds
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
 * Update tenant quota configuration DTO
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
 * Tenant period usage summary snapshot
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
 * Quota and rate-limit admission check result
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
 * Usage ledger entry record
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
 * Developer in-place debugger end-to-end probe snapshot (M23 REQ-09-10)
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
 * Tenant quota and three-dimensional token ledger persistence SPI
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
