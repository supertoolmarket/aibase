import { Injectable, Logger } from '@nestjs/common';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  type AuditLogContext,
} from '@supertoolmarket/admin-common';
import { AuditService } from './audit.service.js';

@Injectable()
export class AuditSinkAdapter implements AuditSinkSPI {
  private readonly logger = new Logger(AuditSinkAdapter.name);

  constructor(private readonly auditService: AuditService) {}

  async logOperation(entry: {
    action: string;
    targetType: string;
    targetId?: string;
    details?: Record<string, any>;
    status: 'SUCCESS' | 'FAILURE';
    errorMessage?: string;
    isBreakGlass?: boolean;
    breakGlassId?: string;
    breakGlassReason?: string;
    ctx: AuditLogContext;
  }): Promise<void> {
    try {
      const tenantId = entry.ctx?.tenantId || '__PLATFORM__';
      const eventId = `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const isBreakGlass = Boolean(entry.isBreakGlass ?? entry.ctx?.isBreakGlass);
      const result = await this.auditService.record({
        tenantId,
        eventId,
        actorAccountId: entry.ctx?.actorAccount || entry.ctx?.actorId || null,
        actorMemberId: entry.ctx?.actorMemberId || null,
        action: entry.action,
        auditType: isBreakGlass ? 'break_glass' : 'operation',
        targetTable: entry.targetType,
        targetId: entry.targetId || null,
        actorIp: entry.ctx?.clientIp || null,
        actorUserAgent: entry.ctx?.userAgent || null,
        requestId: entry.ctx?.requestId || null,
        detail: entry.details || null,
        result: entry.status === 'SUCCESS' ? 'success' : 'failure',
        errorMessage: entry.errorMessage || null,
        isBreakGlass,
      });
      if ((isBreakGlass || entry.action.startsWith('SUDO_') || entry.action === 'CROSS_TENANT_ACCESS_BLOCKED') && result == null) {
        throw new Error('Sudo 审计未持久化');
      }
    } catch (err: any) {
      this.logger.warn(`[AuditSinkAdapter] 写入操作审计日志失败: ${err?.message}`);
      if (entry.isBreakGlass || entry.ctx?.isBreakGlass || entry.action.startsWith('SUDO_') || entry.action === 'CROSS_TENANT_ACCESS_BLOCKED') throw err;
    }
  }

  async logLogin(entry: {
    eventType: 'LOGIN_SUCCESS' | 'LOGIN_FAILURE' | 'LOGOUT' | 'KICK_OUT';
    account: string;
    reason?: string;
    ctx: AuditLogContext;
  }): Promise<void> {
    try {
      const tenantId = entry.ctx?.tenantId || '__PLATFORM__';
      const eventId = `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await this.auditService.record({
        tenantId,
        eventId,
        actorAccountId: entry.ctx?.actorAccount || entry.ctx?.actorId || null,
        action: entry.eventType,
        auditType: 'auth',
        actorIp: entry.ctx?.clientIp || null,
        actorUserAgent: entry.ctx?.userAgent || null,
        requestId: entry.ctx?.requestId || null,
        detail: { account: entry.account, reason: entry.reason },
        result: entry.eventType === 'LOGIN_FAILURE' ? 'failure' : 'success',
        errorMessage: entry.reason || null,
      });
    } catch (err: any) {
      this.logger.warn(`[AuditSinkAdapter] 写入登录审计日志失败: ${err?.message}`);
    }
  }
}
