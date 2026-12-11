import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Inject,
  Optional,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { finalize, tap } from 'rxjs/operators';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AUDIT_SINK_SPI, NoopAuditSink, type AuditSinkSPI } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { sysErrorLog } from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { runWithSecurityContext } from '../database/internal-security-context.js';
import type { RequestContext } from './types.js';

const SUDO_NOISE_PATHS = new Set([
  '/api/auth/sudo/status',
  '/api/auth/me',
  '/api/message/unread-count',
  '/api/messages/unread-count',
  '/api/bpmn/badges',
  '/api/realtime/sse-token',
  '/api/health',
]);

export function shouldSkipSudoBreakGlassTrail(method: string, rawUrl: string): boolean {
  const pathOnly = (rawUrl || '').split('?')[0] || '';
  if (SUDO_NOISE_PATHS.has(pathOnly)) {
    return true;
  }
  if (method.toUpperCase() === 'GET' && (pathOnly === '/api/audit/logs' || pathOnly === '/api/audit/summary')) {
    return true;
  }
  return false;
}

function extractTargetType(rawUrl: string): string {
  const pathOnly = (rawUrl || '').split('?')[0] || '';
  const cleaned = pathOnly.replace(/^\/api\/?/, '');
  const seg = cleaned.split('/').filter(Boolean)[0];
  return seg || 'tenant';
}

@Injectable()
export class SecurityContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SecurityContextInterceptor.name);

  constructor(
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const user = req?.user as RequestContext | undefined;
    const sudoSession = req?.sudoSession as
      | { id: string; reason: string; tenantId?: string | null }
      | undefined;

    if (user && user.accountId) {
      const rawUrl: string = req?.originalUrl || req?.url || '';
      const method: string = req?.method || 'GET';
      const skipBreakGlassTrail = shouldSkipSudoBreakGlassTrail(method, rawUrl);

      return new Observable((subscriber) => {
        runWithSecurityContext(
          {
            accountId: user.accountId,
            tenantId: user.tenantId,
            membershipId: user.membershipId,
            platformMaintenance: user.platformMaintenance,
            sessionId: user.sessionId,
            isPlatformOperator: user.isPlatformOperator,
            tokenType: user.tokenType,
            credentialVersion: user.credentialVersion,
            ...(sudoSession
              ? {
                  isBreakGlass: true,
                  breakGlassId: sudoSession.id,
                  breakGlassReason: sudoSession.reason,
                }
              : {}),
          },
          () => {
            let failed = false;
            let errorMessage: string | undefined;
            const stream$ =
              user.platformMaintenance && !sudoSession && !skipBreakGlassTrail
                ? next.handle().pipe(
                    tap({error: () => { failed = true; }}),
                    finalize(() => {
                      if (req.__platformMaintenanceTrailDispatched) return;
                      req.__platformMaintenanceTrailDispatched = true;
                      void this.recordMaintenanceTrail(user, method, rawUrl, failed ? 'FAILURE' : 'SUCCESS');
                    }),
                  )
                : sudoSession && !skipBreakGlassTrail
                ? next.handle().pipe(
                    tap({
                      error: (err: any) => {
                        failed = true;
                        errorMessage = err?.message || String(err);
                      },
                    }),
                    finalize(() => {
                      if (req) {
                        if (req.__sudoTrailDispatched) return;
                        req.__sudoTrailDispatched = true;
                      }
                      void this.recordBreakGlassTrail(
                        req,
                        user,
                        sudoSession,
                        method,
                        rawUrl,
                        failed ? 'FAILURE' : 'SUCCESS',
                        errorMessage,
                      );
                    }),
                  )
                : next.handle();
            stream$.subscribe(subscriber);
          },
        );
      });
    }

    return next.handle();
  }

  private async recordMaintenanceTrail(user: RequestContext, method: string, rawUrl: string, status: 'SUCCESS' | 'FAILURE') {
    const path = rawUrl.split('?')[0];
    try {
      if (this.auditSink && !(this.auditSink instanceof NoopAuditSink)) {
        await this.auditSink.logOperation({
          action: 'PLATFORM_MAINTENANCE_ACCESS', targetType: 'tenant', targetId: user.tenantId,
          status, details: { method, path, sessionId: user.sessionId },
          ctx: { tenantId: user.tenantId, actorAccount: user.accountId, actorId: user.accountId },
        });
        return;
      }
    } catch (err) {
      this.logger.warn('平台运维审计写入失败，转入内核日志');
    }
    if (this.db) {
      try {
        await this.db.insert(sysErrorLog).values({
          id: generateId(ID_PREFIXES.sysErrorLog), errorType: 'PLATFORM_MAINTENANCE_ACCESS',
          tenantId: user.tenantId ?? null, message: method + ' ' + path,
          detail: { actorAccountId: user.accountId, sessionId: user.sessionId, status },
        });
      } catch {
        this.logger.error('平台运维审计兜底日志写入失败');
      }
    }
  }

  private async recordBreakGlassTrail(
    req: any,
    user: RequestContext,
    sudoSession: { id: string; reason: string },
    method: string,
    rawUrl: string,
    status: 'SUCCESS' | 'FAILURE',
    errorMessage?: string,
  ): Promise<void> {
    const action = method.toUpperCase() === 'GET' ? 'SUDO_CROSS_TENANT_READ' : 'SUDO_CROSS_TENANT_WRITE';
    const targetType = extractTargetType(rawUrl);
    const details = {
      method,
      path: rawUrl,
      sudoSessionId: sudoSession.id,
      sessionId: user.sessionId,
      reason: sudoSession.reason,
      ...(errorMessage ? { errorMessage } : {}),
    };

    if (this.auditSink && !(this.auditSink instanceof NoopAuditSink)) {
      try {
        await this.auditSink.logOperation({
          action,
          targetType,
          targetId: user.tenantId ?? undefined,
          details,
          status,
          errorMessage,
          isBreakGlass: true,
          breakGlassId: sudoSession.id,
          breakGlassReason: sudoSession.reason,
          ctx: {
            tenantId: user.tenantId ?? undefined,
            actorId: user.accountId,
            actorAccount: user.accountId,
            actorMemberId: user.membershipId,
            clientIp: req?.ip,
            userAgent: req?.headers?.['user-agent'],
            isBreakGlass: true,
            breakGlassId: sudoSession.id,
            breakGlassReason: sudoSession.reason,
          },
        });
        return;
      } catch (err) {
        this.logger.warn(`Break-Glass 审计写入失败，转入兜底日志: ${(err as Error).message}`);
      }
    }

    if (this.db) {
      try {
        await this.db.insert(sysErrorLog).values({
          id: generateId(ID_PREFIXES.sysErrorLog),
          errorType: 'BREAK_GLASS_AUDIT_FALLBACK',
          tenantId: user.tenantId ?? null,
          message: `${action}: ${user.accountId} -> ${rawUrl}`,
          detail: {
            actorAccountId: user.accountId,
            ...details,
          },
        });
      } catch (err) {
        this.logger.error(`Break-Glass 兜底日志写入失败: ${(err as Error).message}`);
      }
    }
  }
}
