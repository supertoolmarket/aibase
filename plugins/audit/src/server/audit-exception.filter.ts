import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { AuditService } from './audit.service.js';

@Catch(HttpException)
@Injectable()
export class AuditExceptionFilter implements ExceptionFilter {
  constructor(private readonly auditService: AuditService) {}

  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<any>();
    const res = ctx.getResponse<Response>();
    const status = exception.getStatus();

    // 捕获 401 (未认证) 与 403 (权限拒绝)
    if (status === HttpStatus.UNAUTHORIZED || status === HttpStatus.FORBIDDEN) {
      if (req && !req.__auditDispatched) {
        if (!req.__auditEventId) {
          req.__auditEventId = `evt_${randomUUID().replace(/-/g, '')}`;
        }
        req.__auditDispatched = true;

        // 租户归属只接受经过身份认证的受信上下文；匿名请求进入平台作用域 __PLATFORM__
        const verifiedTenant = req.user?.tenantId || req.user?.currentTenantId || null;
        const tenantId = verifiedTenant || '__PLATFORM__';
        const untrustedHeaderTenant = req.headers?.['x-tenant-id'] || null;

        void this.auditService.record({
          tenantId,
          eventId: req.__auditEventId,
          actorAccountId: req.user?.accountId || null,
          actorMemberId: req.user?.membershipId || null,
          action: `${status === 401 ? 'auth:unauthorized' : 'auth:forbidden'}`,
          auditType: 'security',
          targetTable: null,
          targetId: null,
          actorIp: req.ip || req.socket?.remoteAddress || null,
          actorUserAgent: req.headers?.['user-agent'] || null,
          sessionId: req.user?.sessionId || null,
          requestId: req.headers?.['x-request-id'] || null,
          detail: {
            method: req.method,
            url: req.originalUrl || req.url,
            status,
            untrusted_client_tenant_id: untrustedHeaderTenant,
          },
          result: 'denied',
          errorMessage: exception.message,
        });
      }
    }

    // 保持原生异常响应不变，完全不篡改状态码与响应体
    const errRes = exception.getResponse();
    if (typeof errRes === 'object') {
      res.status(status).json(errRes);
    } else {
      res.status(status).json({
        statusCode: status,
        message: exception.message,
      });
    }
  }
}
