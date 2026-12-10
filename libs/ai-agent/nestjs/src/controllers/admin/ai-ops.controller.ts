import {
  Body,
  Controller,
  Get,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import {
  AI_FEEDBACK_PROVIDER_TOKEN,
  AI_OPS_TRACE_PROVIDER_TOKEN,
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiFeedbackProvider,
  type AiFeedbackRating,
  type AiOpsDashboardSummary,
  type AiOpsTraceProvider,
  type AiStorageRequestContext,
  type SubmitAiMessageFeedbackDto,
  type UpsertTenantQuotaDto,
} from '@supertoolmarket/ai-agent-core';
import { BudgetEnforcerService } from '../../quota/budget-enforcer.service';
import { OtelTracingService } from '../../telemetry/otel-tracing';
import { TenantQuotaService } from '../../quota/rate-limiter.guard';

@Controller('ai-agent/ops')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiOpsController {
  constructor(
    @Optional()
    @Inject(BudgetEnforcerService)
    private readonly budgetEnforcer?: BudgetEnforcerService,
    @Optional()
    @Inject(TenantQuotaService)
    private readonly quotaService?: TenantQuotaService,
    @Optional()
    @Inject(OtelTracingService)
    private readonly otelTracing?: OtelTracingService,
    @Optional()
    @Inject(AI_OPS_TRACE_PROVIDER_TOKEN)
    private readonly traceProvider?: AiOpsTraceProvider,
    @Optional()
    @Inject(AI_FEEDBACK_PROVIDER_TOKEN)
    private readonly feedbackProvider?: AiFeedbackProvider,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get('summary')
  @AiRequirePermissions(['ai:ops:view', 'ai:audit:view', 'ai:quota:manage'])
  async getSummary(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('days') daysStr?: string,
  ): Promise<AiOpsDashboardSummary> {
    const ctx = this.buildContext(user);
    const days = Math.max(1, Math.min(365, parseInt(daysStr || '30', 10) || 30));

    return this.runMapped(async () => {
      const [budget, traceMetrics, feedback] = await Promise.all([
        this.budgetEnforcer
          ? this.budgetEnforcer.evaluateBudget(ctx)
          : Promise.resolve({
              allowed: true,
              status: 'ok' as const,
              monthlyBudgetCny: null,
              monthlySpentCny: 0,
              usageRatio: 0,
              warnRatio: 0.8,
              hardCapEnabled: true,
            }),
        this.traceProvider
          ? this.traceProvider.getMetricsSummary(ctx, days)
          : this.otelTracing
            ? this.otelTracing.getMetricsSummary(ctx, days)
            : Promise.resolve({
                latency: {
                  sampleCount: 0,
                  avgTtftMs: 0,
                  p50TtftMs: 0,
                  p95TtftMs: 0,
                  avgTotalDurationMs: 0,
                  errorRate: 0,
                },
                modelBreakdown: [],
              }),
        this.feedbackProvider
          ? this.feedbackProvider.getFeedbackSummary(ctx, days)
          : Promise.resolve({
              totalCount: 0,
              upCount: 0,
              downCount: 0,
              positiveRate: 0,
              topReasons: [],
            }),
      ]);

      return {
        budget,
        latency: traceMetrics.latency,
        feedback,
        modelBreakdown: traceMetrics.modelBreakdown,
      };
    });
  }

  @Get('traces')
  @AiRequirePermissions(['ai:ops:view', 'ai:audit:view', 'ai:quota:manage'])
  async listTraces(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('status') status?: 'ok' | 'error' | 'blocked',
    @Query('modelId') modelId?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const ctx = this.buildContext(user);
    const limit = Math.max(1, Math.min(100, parseInt(limitStr || '30', 10) || 30));
    const offset = Math.max(0, parseInt(offsetStr || '0', 10) || 0);
    return this.runMapped(async () => {
      const items = this.traceProvider
        ? await this.traceProvider.listTraces(ctx, { status, modelId, limit, offset })
        : this.otelTracing
          ? await this.otelTracing.listTraces(ctx, { status, modelId, limit, offset })
          : [];
      return { items };
    });
  }

  @Get('traces/:traceId')
  @AiRequirePermissions(['ai:ops:view', 'ai:audit:view', 'ai:quota:manage'])
  async getTraceDetail(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('traceId') traceId: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const trace = this.traceProvider
        ? await this.traceProvider.getTraceById(ctx, traceId)
        : this.otelTracing
          ? await this.otelTracing.getTraceById(ctx, traceId)
          : null;
      if (!trace) {
        throwMappedAdminError('NOT_FOUND', `Trace "${traceId}" 不存在`);
      }
      return trace;
    });
  }

  @Put('budget')
  @AiRequirePermissions('ai:quota:manage')
  async updateBudget(
    @AiCurrentContext() user: AiSecurityContext,
    @Body()
    body: {
      monthlyBudgetCny?: number | null;
      budgetWarnRatio?: number;
      budgetHardCapEnabled?: boolean;
    },
  ) {
    const ctx = this.buildContext(user);
    if (!this.quotaService) {
      throwMappedAdminError('SERVICE_UNAVAILABLE', 'TenantQuotaService 未就绪');
    }
    const dto: UpsertTenantQuotaDto = {
      ...(body.monthlyBudgetCny !== undefined ? { monthlyBudgetCny: body.monthlyBudgetCny } : {}),
      ...(body.budgetWarnRatio !== undefined ? { budgetWarnRatio: body.budgetWarnRatio } : {}),
      ...(body.budgetHardCapEnabled !== undefined
        ? { budgetHardCapEnabled: body.budgetHardCapEnabled }
        : {}),
    };
    return this.runMapped(async () => {
      const quota = await this.quotaService!.upsertQuota(ctx, dto);
      const budget = this.budgetEnforcer
        ? await this.budgetEnforcer.evaluateBudget(ctx)
        : undefined;
      return { quota, budget };
    });
  }

  @Post('feedback')
  @AiRequirePermissions('ai:assistant:use')
  async submitFeedback(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: SubmitAiMessageFeedbackDto,
  ) {
    const ctx = this.buildContext(user);
    if (!body?.messageId || (body?.rating !== 'up' && body?.rating !== 'down')) {
      throwMappedAdminError('BAD_REQUEST', 'messageId 与有效 rating (up/down) 不能为空');
    }
    if (!this.feedbackProvider) {
      throwMappedAdminError('SERVICE_UNAVAILABLE', 'AiFeedbackProvider 未就绪');
    }
    return this.runMapped(() => this.feedbackProvider!.upsertFeedback(ctx, body));
  }

  @Get('feedback')
  @AiRequirePermissions(['ai:ops:view', 'ai:audit:view', 'ai:quota:manage'])
  async listFeedback(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('rating') rating?: AiFeedbackRating,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const ctx = this.buildContext(user);
    const limit = Math.max(1, Math.min(100, parseInt(limitStr || '50', 10) || 50));
    const offset = Math.max(0, parseInt(offsetStr || '0', 10) || 0);
    return this.runMapped(async () => {
      const items = this.feedbackProvider
        ? await this.feedbackProvider.listFeedback(ctx, { rating, limit, offset })
        : [];
      return { items };
    });
  }
}
