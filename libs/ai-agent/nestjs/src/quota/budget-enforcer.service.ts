import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  type AiStorageRequestContext,
  type BudgetCheckResult,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import { TenantQuotaService } from './rate-limiter.guard';

/**
 * M33 月度账单与预算硬熔断服务 ([REQ-09-08])
 * - < 80%：正常放行 (ok)
 * - 80% ~ 99.99%：软告警 (warning)，同自然月按租户去重写入 budget_warning_triggered 审计
 * - >= 100% 且启用硬熔断：物理阻断 (exceeded)，抛出 AI_QUOTA_EXCEEDED 并写入 budget_cap_blocked 审计
 */
@Injectable()
export class BudgetEnforcerService {
  private readonly logger = new Logger(BudgetEnforcerService.name);
  private readonly monthlyWarnedKeys = new Set<string>();

  constructor(
    @Optional()
    @Inject(TenantQuotaService)
    private readonly quotaService?: TenantQuotaService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  async evaluateBudget(ctx: AiStorageRequestContext): Promise<BudgetCheckResult> {
    if (!this.quotaService || !ctx?.tenantId) {
      return {
        allowed: true,
        status: 'ok',
        monthlyBudgetCny: null,
        monthlySpentCny: 0,
        usageRatio: 0,
        warnRatio: 0.8,
        hardCapEnabled: true,
      };
    }

    const snapshot = await this.quotaService.getUsageSnapshot(ctx);
    const monthlyBudgetCny =
      typeof snapshot.quota.monthlyBudgetCny === 'number' && snapshot.quota.monthlyBudgetCny > 0
        ? snapshot.quota.monthlyBudgetCny
        : null;
    const monthlySpentCny = Number((snapshot.estimatedMonthlyCostCny || 0).toFixed(4));
    const warnRatio =
      typeof snapshot.quota.budgetWarnRatio === 'number' &&
      snapshot.quota.budgetWarnRatio > 0 &&
      snapshot.quota.budgetWarnRatio < 1
        ? snapshot.quota.budgetWarnRatio
        : 0.8;
    const hardCapEnabled = snapshot.quota.budgetHardCapEnabled !== false;

    if (monthlyBudgetCny === null) {
      return {
        allowed: true,
        status: 'ok',
        monthlyBudgetCny: null,
        monthlySpentCny,
        usageRatio: 0,
        warnRatio,
        hardCapEnabled,
      };
    }

    const usageRatio = Number((monthlySpentCny / monthlyBudgetCny).toFixed(4));

    if (usageRatio >= 1 && hardCapEnabled) {
      return {
        allowed: false,
        status: 'exceeded',
        monthlyBudgetCny,
        monthlySpentCny,
        usageRatio,
        warnRatio,
        hardCapEnabled,
        message: `当前租户本月 AI 预算已用尽（已消耗 ¥${monthlySpentCny.toFixed(2)} / 上限 ¥${monthlyBudgetCny.toFixed(2)}），已触发硬熔断，请联系管理员调整月度预算。`,
      };
    }

    if (usageRatio >= warnRatio) {
      return {
        allowed: true,
        status: 'warning',
        monthlyBudgetCny,
        monthlySpentCny,
        usageRatio,
        warnRatio,
        hardCapEnabled,
        message: `月度 AI 预算预警：当前已消耗 ${(usageRatio * 100).toFixed(1)}%（¥${monthlySpentCny.toFixed(2)} / ¥${monthlyBudgetCny.toFixed(2)}）。`,
      };
    }

    return {
      allowed: true,
      status: 'ok',
      monthlyBudgetCny,
      monthlySpentCny,
      usageRatio,
      warnRatio,
      hardCapEnabled,
    };
  }

  async enforceBudget(ctx: AiStorageRequestContext): Promise<BudgetCheckResult> {
    const result = await this.evaluateBudget(ctx);

    if (result.status === 'warning' && ctx?.tenantId) {
      const monthKey = new Date().toISOString().slice(0, 7);
      const dedupeKey = `${ctx.tenantId}:${monthKey}`;
      if (!this.monthlyWarnedKeys.has(dedupeKey)) {
        this.monthlyWarnedKeys.add(dedupeKey);
        void this.auditService
          ?.recordBestEffort(ctx, {
            tenantId: ctx.tenantId,
            traceId: `budget_warn_${Date.now()}`,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            eventType: 'budget_warning_triggered',
            outcome: 'SUCCESS',
            outputSnapshot: { ...result },
          })
          .catch((e: any) => this.logger.debug(`Budget warning audit skipped: ${e?.message || e}`));
      }
    }

    if (result.status === 'exceeded') {
      if (ctx?.tenantId) {
        void this.auditService
          ?.recordBestEffort(ctx, {
            tenantId: ctx.tenantId,
            traceId: `budget_cap_${Date.now()}`,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            eventType: 'budget_cap_blocked',
            outcome: 'BLOCKED',
            errorCode: ErrorCode.AI_QUOTA_EXCEEDED,
            errorMessage: result.message,
            outputSnapshot: { ...result },
          })
          .catch((e: any) => this.logger.debug(`Budget cap audit skipped: ${e?.message || e}`));
      }
      throw new BusinessException(
        ErrorCode.AI_QUOTA_EXCEEDED,
        result.message || '月度 AI 预算已达上限，触发硬熔断',
        { budget: result },
      );
    }

    return result;
  }
}
