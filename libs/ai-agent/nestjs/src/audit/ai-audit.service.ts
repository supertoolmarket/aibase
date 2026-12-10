import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_AUDIT_PROVIDER_TOKEN,
  newAiAuditId,
  type AiAuditAppendInput,
  type AiAuditProvider,
  type AiAuditRecord,
  type AiStorageRequestContext,
  type StorageTransactionContext,
} from '@supertoolmarket/ai-agent-core';
import { sanitizeAiAuditSnapshot } from './ai-audit-sanitizer';

/**
 * AI 全链路合规审计服务
 * 负责在写入底层账本前对入参/出参执行敏感键脱敏、轻量 PII 掩码及 32KB 安全截断，
 * 并在提供者存在时追加到 SOC2 不可篡改审计链。
 */
@Injectable()
export class AiAuditService {
  private readonly logger = new Logger(AiAuditService.name);

  constructor(
    @Optional()
    @Inject(AI_AUDIT_PROVIDER_TOKEN)
    private readonly auditProvider?: AiAuditProvider,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.auditProvider);
  }

  /**
   * 预处理并写入审计日志（若处于调用方外部事务 tx 中，失败将向上抛出以便回滚）。
   */
  async record(
    ctx: AiStorageRequestContext,
    input: AiAuditAppendInput,
    tx?: StorageTransactionContext,
  ): Promise<AiAuditRecord | null> {
    if (!this.auditProvider) {
      return null;
    }
    const normalized: AiAuditAppendInput = {
      ...input,
      id: input.id || newAiAuditId(),
      tenantId: input.tenantId || ctx.tenantId,
      actorMemberId: input.actorMemberId ?? ctx.memberId,
      actorAccountId: input.actorAccountId ?? ctx.accountId,
      inputSnapshot: sanitizeAiAuditSnapshot(input.inputSnapshot),
      outputSnapshot: sanitizeAiAuditSnapshot(input.outputSnapshot),
      createdAt: input.createdAt || new Date().toISOString(),
    };
    return this.auditProvider.appendAuditLog(ctx, normalized, tx);
  }

  /**
   * 非事务路径的最佳努力审计记录：绝不因审计写入故障拖垮正常只读对话或取消收尾。
   */
  async recordBestEffort(
    ctx: AiStorageRequestContext,
    input: AiAuditAppendInput,
  ): Promise<AiAuditRecord | null> {
    if (!this.auditProvider) {
      return null;
    }
    try {
      return await this.record(ctx, input);
    } catch (err: any) {
      this.logger.warn(
        `[AiAuditService] Failed to append audit event (${input.eventType}, task=${input.taskRunId || 'n/a'}): ${err?.message || err}`,
      );
      return null;
    }
  }
}
