import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { randomUUID } from 'crypto';
import { AuditService } from './audit.service.js';

export function extractTargetId(body: any, params: any, result: any): string | null {
  if (params?.id) return String(params.id);
  if (body?.id) return String(body.id);
  if (result?.id) return String(result.id);
  if (result?.data?.id) return String(result.data.id);
  return null;
}

export function methodToAction(method: string, path: string): string {
  const cleanPath = path.split('?')[0] || '';
  if (cleanPath.includes('/auth/switch-tenant')) return 'auth:switch-tenant';
  if (cleanPath.includes('/auth/sudo/activate')) return 'auth:sudo-activate';
  if (cleanPath.includes('/auth/sudo/deactivate')) return 'auth:sudo-deactivate';
  if (cleanPath.includes('/auth/login')) return 'auth:login';
  if (cleanPath.includes('/auth/logout')) return 'auth:logout';
  if (cleanPath.includes('/dmn/deployments')) {
    return method.toUpperCase() === 'POST' ? 'dmn:deploy' : `dmn:${method.toLowerCase()}`;
  }

  const parts = cleanPath.split('/').filter(Boolean);
  let resource = parts[1] || parts[0] || 'resource';
  if (resource.endsWith('s') && !resource.endsWith('ss') && resource !== 'status') {
    resource = resource.slice(0, -1);
  }
  switch (method.toUpperCase()) {
    case 'POST':
      return `${resource}:create`;
    case 'PUT':
    case 'PATCH':
      return `${resource}:update`;
    case 'DELETE':
      return `${resource}:delete`;
    default:
      return `${resource}:${method.toLowerCase()}`;
  }
}

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  constructor(private readonly auditService: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const http = context.switchToHttp();
    const req = http.getRequest<any>();
    if (!req) return next.handle();

    const method = req.method?.toUpperCase();
    // 仅拦截可能产生数据变更的写方法 (POST, PUT, PATCH, DELETE)
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return next.handle();
    }

    const path = req.path || req.url || '';
    // 豁免无状态只读探测与系统探活端点 (如 /api/health, /metrics, 表单即时查重 /check-phone 等)
    if (
      path.includes('/health') ||
      path.includes('/metrics') ||
      path.includes('/check-phone') ||
      path.includes('/check-') ||
      path.includes('/realtime/sse-token')
    ) {
      return next.handle();
    }

    // 内部审计事件 ID (服务端内生，杜绝外部追踪头篡改)
    if (!req.__auditEventId) {
      req.__auditEventId = `evt_${randomUUID().replace(/-/g, '')}`;
    }
    const eventId = req.__auditEventId;
    const action = methodToAction(method, path);

    // 租户归属只接受经过身份认证的受信上下文；无受信租户归入平台作用域 __PLATFORM__
    const verifiedTenant = req.user?.tenantId || req.user?.currentTenantId || null;
    const tenantId = verifiedTenant || '__PLATFORM__';
    const untrustedHeaderTenant = req.headers?.['x-tenant-id'] || null;

    return next.handle().pipe(
      tap((data) => {
        if (req.__auditDispatched) return;
        req.__auditDispatched = true;

        void this.auditService.record({
          tenantId,
          eventId,
          actorAccountId: req.user?.accountId || null,
          actorMemberId: req.user?.membershipId || null,
          action,
          auditType: 'business',
          targetTable: path.split('/')[2] || null,
          targetId: extractTargetId(req.body, req.params, data),
          actorIp: req.ip || req.socket?.remoteAddress || null,
          actorUserAgent: req.headers?.['user-agent'] || null,
          sessionId: req.user?.sessionId || null,
          requestId: req.headers?.['x-request-id'] || null,
          detail: {
            method,
            path,
            body: req.body,
            query: req.query,
            untrusted_client_tenant_id: untrustedHeaderTenant,
          },
          result: 'success',
        });
      }),
      catchError((err) => {
        if (!req.__auditDispatched) {
          req.__auditDispatched = true;
          void this.auditService.record({
            tenantId,
            eventId,
            actorAccountId: req.user?.accountId || null,
            actorMemberId: req.user?.membershipId || null,
            action,
            auditType: 'business',
            targetTable: path.split('/')[2] || null,
            targetId: extractTargetId(req.body, req.params, null),
            actorIp: req.ip || req.socket?.remoteAddress || null,
            actorUserAgent: req.headers?.['user-agent'] || null,
            sessionId: req.user?.sessionId || null,
            requestId: req.headers?.['x-request-id'] || null,
            detail: {
              method,
              path,
              body: req.body,
              query: req.query,
              untrusted_client_tenant_id: untrustedHeaderTenant,
            },
            result: 'failure',
            errorMessage: err?.message || 'Business operation failed',
          });
        }
        throw err;
      }),
    );
  }
}
