import { isTenantMaintenanceControl, isTenantMaintenanceOperation } from './sudo-tenant-scope.js';
import { Injectable, CanActivate, ExecutionContext, Inject, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AUDIT_SINK_SPI, BusinessException, type AuditSinkSPI } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { tenants } from '../database/schema.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';
import {
  REQUIRE_PERMISSIONS_KEY,
  type RequirePermissionsMetadata,
} from './require-permissions.decorator.js';
import { ComplianceService } from './compliance.service.js';
import { SYSTEM_TENANT_SLUG } from './platform-settings.util.js';
import { SudoService } from './sudo.service.js';
import type { RequestContext } from './types.js';

const AI_PERMISSIONS_KEY = 'ai:required_permissions';

const SUDO_BYPASS_PREFIXES = [
  '/api/auth/',
  '/api/compliance/status',
  '/api/platform-settings',
  '/api/task-center',
  '/api/sessions/mine',
  '/api/message/unread-count',
  '/api/message/my',
  '/api/invitations/pending',
  '/api/realtime/',
  '/api/platform/',
  '/api/dict/platform',
  '/api/bpmn/application-drafts',
  '/api/ai-agent/chat',
  '/api/ai-agent/tasks',
  '/api/ai-agent/sessions',
];

const SUDO_BYPASS_GET_PREFIXES = [
  '/api/bpmn/badges',
  '/api/bpmn/my-badges',
  '/api/bpmn/timeline',
  '/api/bpmn/my-todo',
  '/api/bpmn/my-applications',
  '/api/bpmn/my-done',
  '/api/bpmn/cc/mine',
  '/api/bpmn/defs/launchable',
  '/api/bpmn/ops/delegation/my-rules',
  '/api/bpmn/proc-categories',
  '/api/dict/types/active',
  '/api/dict/consume',
];

function matchPathPrefixes(pathOnly: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) =>
      pathOnly === prefix ||
      (prefix.endsWith('/') ? pathOnly.startsWith(prefix) : pathOnly.startsWith(`${prefix}/`)),
  );
}

function isPlatformTenantsRoute(pathOnly: string, method: string): boolean {
  if (pathOnly === '/api/tenants') return true;
  if (!pathOnly.startsWith('/api/tenants/')) return false;
  if (pathOnly.startsWith('/api/tenants/current/')) return false;
  if (pathOnly === '/api/tenants/current') return method === 'GET';
  return true;
}

function resolveBpmnRequiredPermissions(
  method: string,
  path: string,
): RequirePermissionsMetadata | null {
  const isBpmnScope =
    path.startsWith('/api/bpmn') ||
    path.startsWith('/bpmn') ||
    path.startsWith('/api/dmn') ||
    path.startsWith('/dmn') ||
    path.startsWith('/api/admin') ||
    path.startsWith('/admin');
  if (!isBpmnScope) return null;

  if (
    path.includes('/badges') ||
    path.includes('/my-badges') ||
    path.includes('/my-todo') ||
    path.includes('/my-applications') ||
    path.includes('/my-done') ||
    path.includes('/cc/mine') ||
    (path.includes('/cc/') && path.endsWith('/read')) ||
    path.includes('/defs/launchable') ||
    path.includes('/ops/delegation/my-rules') ||
    path.includes('/application-drafts') ||
    path.endsWith('/detail') ||
    path.includes('/timeline')
  ) {
    return null;
  }

  if (
    (path.includes('/ops') && !path.includes('/ops/delegation/my-rules')) ||
    path.includes('/deadletters') ||
    path.includes('/orphan-tasks') ||
    (path.includes('/process-instances') &&
      (path.includes('/terminate') || path.includes('/suspend') || path.includes('/activate') || method === 'DELETE'))
  ) {
    return { permissions: ['bpmn:process:monitor'], mode: 'any' };
  }
  if (
    path.includes('/integrated/publish') ||
    ((path.startsWith('/dmn/') || path.startsWith('/api/dmn/')) && path.includes('/deployments') && method !== 'GET') ||
    (!(path.startsWith('/dmn/') || path.startsWith('/api/dmn/')) && path.includes('/deployments')) ||
    (path.includes('/defs') && path.includes('/publish'))
  ) {
    return { permissions: ['bpmn:deploy:write'], mode: 'any' };
  }
  if (
    path.includes('/complete-with-attachments') ||
    (path.includes('/tasks') &&
      (path.includes('/act') ||
        path.includes('/complete') ||
        path.includes('/claim') ||
        path.includes('/unclaim') ||
        path.includes('/delegate') ||
        path.includes('/resolve') ||
        path.includes('/transfer') ||
        path.includes('/rollback') ||
        path.includes('/recall') ||
        path.includes('/turn')))
  ) {
    return { permissions: ['bpmn:task:handle'], mode: 'any' };
  }
  if (
    (path.includes('/defs') && path.includes('/launch')) ||
    path.includes('/start-with-attachments') ||
    path.includes('/resubmit') ||
    (path.includes('/process-instances') &&
      method === 'POST' &&
      !path.includes('/query') &&
      !path.includes('/list') &&
      !path.includes('/terminate') &&
      !path.includes('/suspend') &&
      !path.includes('/activate') &&
      !path.includes('/withdraw'))
  ) {
    return { permissions: ['bpmn:task:apply'], mode: 'any' };
  }
  if (
    path.includes('/models') ||
    path.includes('/integrated') ||
    path.startsWith('/dmn/') ||
    path.startsWith('/api/dmn/') ||
    path.includes('/process-definitions') ||
    path.includes('/defs') ||
    (path.includes('/proc-categories') && method !== 'GET')
  ) {
    return { permissions: ['bpmn:model:manage', 'bpmn:deploy:write'], mode: 'any' };
  }
  if (path.includes('/tasks/todo') || path.includes('/bpm/todo')) {
    return { permissions: ['bpmn:task:todo'], mode: 'any' };
  }
  if (path.includes('/tasks/done') || path.includes('/bpm/done')) {
    return { permissions: ['bpmn:task:done'], mode: 'any' };
  }
  if (path.includes('/history')) {
    return { permissions: ['bpmn:task:done', 'bpmn:process:monitor'], mode: 'any' };
  }
  if (path.includes('/process-instances') && !path.includes('/withdraw')) {
    return { permissions: ['bpmn:process:monitor'], mode: 'any' };
  }
  if (
    path.includes('/tasks') &&
    !path.includes('/context') &&
    !path.includes('/return-nodes') &&
    !path.includes('/removable-tasks') &&
    !path.includes('/recall-availability')
  ) {
    return { permissions: ['bpmn:task:handle', 'bpmn:process:monitor'], mode: 'any' };
  }
  if (path.startsWith('/api/admin/') || path.startsWith('/admin/')) {
    return { permissions: ['bpmn:jobs:manage', 'bpmn:process:monitor'], mode: 'any' };
  }
  return null;
}

@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly systemTenantCache = new Map<string, boolean>();

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly compliance?: ComplianceService,
    @Optional() private readonly sudo?: SudoService,
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
  ) {}

  private matchesPermissions(
    userPerms: string[],
    meta: RequirePermissionsMetadata,
  ): boolean {
    if (userPerms.includes('*')) {
      return true;
    }
    const mode = meta.mode || 'any';
    return mode === 'all'
      ? meta.permissions.every((code) => userPerms.includes(code))
      : meta.permissions.some((code) => userPerms.includes(code));
  }

  private resolveEffectiveRequiredPermissions(
    context: ExecutionContext,
    rawUrl: string,
    method: string,
  ): RequirePermissionsMetadata | null {
    const meta = this.reflector.getAllAndOverride<RequirePermissionsMetadata>(
      REQUIRE_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (meta && meta.permissions && meta.permissions.length > 0) {
      return meta;
    }

    const aiPerms = this.reflector.getAllAndOverride<string[] | undefined>(
      AI_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (Array.isArray(aiPerms) && aiPerms.length > 0) {
      return { permissions: aiPerms, mode: 'any' };
    }

    const pathOnly = rawUrl.split('?')[0] || '';
    return resolveBpmnRequiredPermissions(method, pathOnly);
  }

  private isWhitelistedPath(rawUrl: string, method = 'GET'): boolean {
    const pathOnly = rawUrl.split('?')[0] || '';
    const upperMethod = method.toUpperCase();
    if (isPlatformTenantsRoute(pathOnly, upperMethod)) {
      return true;
    }
    if (matchPathPrefixes(pathOnly, SUDO_BYPASS_PREFIXES)) {
      return true;
    }
    if (upperMethod === 'POST' && /^\/api\/bpmn\/cc\/[^/]+\/read$/.test(pathOnly)) {
      return true;
    }
    if (upperMethod === 'GET' && /^\/api\/bpmn\/process-instances\/[^/]+\/detail$/.test(pathOnly)) {
      return true;
    }
    return upperMethod === 'GET' && matchPathPrefixes(pathOnly, SUDO_BYPASS_GET_PREFIXES);
  }

  private async isSystemTenant(tenantId: string): Promise<boolean> {
    if (this.systemTenantCache.has(tenantId)) {
      return this.systemTenantCache.get(tenantId)!;
    }
    try {
      if (this.db) {
        const [row] = await this.db
          .select({ isSystem: tenants.isSystem, slug: tenants.slug })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1);
        const isSystem = Boolean(row?.isSystem || row?.slug === SYSTEM_TENANT_SLUG);
        if (row) {
          this.systemTenantCache.set(tenantId, isSystem);
        }
        return isSystem;
      }
      if (this.sudo && typeof (this.sudo as any).isSystemTenant === 'function') {
        const isSystem = await (this.sudo as any).isSystemTenant(tenantId);
        this.systemTenantCache.set(tenantId, Boolean(isSystem));
        return Boolean(isSystem);
      }
      return false;
    } catch {
      return false;
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const user = req?.user as RequestContext | undefined;
    const rawUrl: string = req?.originalUrl || req?.url || '';
    const method: string = (req?.method || 'GET').toUpperCase();

    const meta = this.reflector.getAllAndOverride<RequirePermissionsMetadata>(
      REQUIRE_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const effectiveMeta = this.resolveEffectiveRequiredPermissions(context, rawUrl, method);

    if (user?.platformMaintenance) {
      const path = rawUrl.split('?')[0].replace(/^\/api(?=\/)/, '');
      if (!user.isPlatformOperator || user.membershipId || !user.tenantId || user.passwordResetRequired) {
        throw new BusinessException('FORBIDDEN','无效平台运维身份',403);
      }
      if (isTenantMaintenanceControl(path,method)) return true;
      const grant = await this.sudo?.getActiveSession(user.accountId,user.tenantId);
      if (!grant) throw new BusinessException('SUDO_REQUIRED','跨租户授权已失效，请重新申请', {httpStatus:403,subCode:'PERM_SUDO_REQUIRED'});
      if (!isTenantMaintenanceOperation(path,method,effectiveMeta)) {
        throw new BusinessException('FORBIDDEN','当前平台运维身份不具备该操作权限',403);
      }
      req.sudoSession = grant;
      return true;
    }

    if (user?.isPlatformOperator && user?.tenantId) {
      if (!this.isWhitelistedPath(rawUrl, method)) {
        const isSys = await this.isSystemTenant(user.tenantId);
        if (!isSys && (this.compliance?.getConfig().superAdmin.elevationRequired ?? Boolean(user.platformMaintenance))) {
          const hasNativeAccess = effectiveMeta
            ? Boolean(user.tenantIsSuperAdmin) ||
              this.matchesPermissions(user.tenantPermissions || [], effectiveMeta)
            : Boolean(user.tenantIsSuperAdmin);

          if (!hasNativeAccess) {
            const activeSession = this.sudo
              ? await this.sudo.getActiveSession(user.accountId, user.tenantId)
              : null;
            if (!activeSession) {
              if (this.auditSink) {
                try {
                  await this.auditSink.logOperation({
                    action: 'CROSS_TENANT_ACCESS_BLOCKED',
                    targetType: 'tenant',
                    targetId: user.tenantId,
                    status: 'FAILURE',
                    errorMessage: '未完成 Sudo 提权拦截跨租户访问',
                    details: { method: req?.method, path: rawUrl },
                    ctx: {
                      tenantId: user.tenantId,
                      actorId: user.accountId,
                      actorAccount: user.accountId,
                      actorMemberId: user.membershipId,
                      clientIp: req?.ip,
                    },
                  });
                } catch {}
              }
              throw new BusinessException(
                'SUDO_REQUIRED',
                '跨租户安全隔离：查看或操作该租户数据前，请先在「安全中心」申请 Sudo 临时提权并获批',
                { httpStatus: 403, subCode: 'PERM_SUDO_REQUIRED' },
              );
            }
            req.sudoSession = activeSession;
          }
        }
      }
    }

    if (!meta || !meta.permissions || meta.permissions.length === 0) {
      return true;
    }

    if (!user || !user.accountId) {
      throw new BusinessException('UNAUTHORIZED', '请求未携带有效身份认证凭据', 401);
    }

    if (!user.tenantId) {
      throw new BusinessException('FORBIDDEN', '未选择租户上下文，无法执行租户业务操作', 403);
    }

    if (user.isPlatformOperator || user.isSuperAdmin || user.permissions?.includes('*')) {
      return true;
    }

    const userPerms = user.permissions || [];
    if (!this.matchesPermissions(userPerms, meta)) {
      throw new BusinessException(
        'FORBIDDEN',
        `操作权限不足，需要权限: [${meta.permissions.join(', ')}]`,
        403,
      );
    }

    return true;
  }
}
