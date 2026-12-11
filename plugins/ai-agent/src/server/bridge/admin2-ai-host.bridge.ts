import {
  type CanActivate,
  type ExecutionContext,
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  Optional,
} from '@nestjs/common';
import {
  AI_EXTERNAL_AUDIT_SINK_TOKEN,
  AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN,
  createAiSecurityContext,
  type AiExternalAuditSink,
  type AiExternalNotificationChannel,
  type AiSecurityContext,
  type AiSecurityContextResolver,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiPgSafeClient,
  type AiTenantDatabaseExecutor,
} from '@supertoolmarket/ai-agent-nestjs';
import {
  AUDIT_SINK_SPI,
  BusinessException as AdminBusinessException,
  NoopAuditSink,
  isNoopSpi,
  MESSAGE_CHANNEL_SPI,
  type AuditSinkSPI,
  type MessageChannelSPI,
} from '@supertoolmarket/admin-common';
import {
  KernelSpiRegistry,
  PermissionService,
  TenantContextService,
  type RequestContext,
} from '@supertoolmarket/admin-core';

@Injectable()
export class Admin2AiTenantDbExecutor implements AiTenantDatabaseExecutor {
  constructor(
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContextService?: TenantContextService,
  ) {}

  async withTenantContext<T>(
    ctx: AiSecurityContext,
    fn: (client: AiPgSafeClient) => Promise<T>,
  ): Promise<T> {
    if (!this.tenantContextService) {
      throw new Error('TenantContextService is not available in Admin2AiTenantDbExecutor');
    }
    return this.tenantContextService.withPluginSecurityContext(ctx.tenantId, fn as any);
  }
}

@Injectable()
export class Admin2AuditSinkBridge implements AiExternalAuditSink {
  private readonly logger = new Logger(Admin2AuditSinkBridge.name);

  constructor(
    @Optional()
    @Inject(AUDIT_SINK_SPI)
    private readonly auditSinkSpi?: AuditSinkSPI,
  ) {}

  async record(entry: {
    tenantId: string;
    actorId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    outcome: 'success' | 'failure' | 'denied';
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.auditSinkSpi || this.auditSinkSpi instanceof NoopAuditSink || isNoopSpi(this.auditSinkSpi)) {
      return;
    }
    try {
      await this.auditSinkSpi.logOperation({
        action: entry.action,
        targetType: entry.resourceType,
        targetId: entry.resourceId,
        details: entry.detail,
        status: entry.outcome === 'success' ? 'SUCCESS' : 'FAILURE',
        errorMessage:
          typeof entry.detail?.errorMessage === 'string' ? entry.detail.errorMessage : undefined,
        ctx: {
          tenantId: entry.tenantId,
          actorId: entry.actorId,
          actorAccount:
            typeof entry.detail?.actorAccount === 'string'
              ? entry.detail.actorAccount
              : undefined,
          clientIp:
            typeof entry.detail?.clientIp === 'string' ? entry.detail.clientIp : undefined,
          userAgent:
            typeof entry.detail?.userAgent === 'string' ? entry.detail.userAgent : undefined,
        },
      });
    } catch (err: any) {
      this.logger.warn(`[Admin2AuditSinkBridge] dual-write failed: ${err?.message || err}`);
    }
  }
}

@Injectable()
export class Admin2NotificationChannelBridge implements AiExternalNotificationChannel {
  private readonly logger = new Logger(Admin2NotificationChannelBridge.name);

  constructor(
    @Optional()
    @Inject(KernelSpiRegistry)
    private readonly kernelSpiRegistry?: KernelSpiRegistry,
    @Optional()
    @Inject(MESSAGE_CHANNEL_SPI)
    private readonly messageChannelSpi?: MessageChannelSPI,
  ) {}

  async send(message: {
    tenantId: string;
    recipientIds: string[];
    title: string;
    body: string;
    category: string;
    link?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    let channel: MessageChannelSPI | undefined;
    try {
      channel = this.kernelSpiRegistry?.getMessageChannel?.();
    } catch {
      channel = undefined;
    }
    channel = channel || this.messageChannelSpi;
    if (!channel) {
      return;
    }
    try {
      const meta = message.metadata ?? {};
      await channel.sendMessage({
        tenantId: message.tenantId,
        channel: 'in_app',
        templateCode:
          typeof meta.templateCode === 'string'
            ? meta.templateCode
            : 'AI_TASK_INTERVENTION_URGENT',
        subject: message.title,
        content: message.body,
        variables: meta as Record<string, any>,
        recipients: message.recipientIds.map((id) => ({ userId: id })),
        meta: {
          ...meta,
          category: 'todo',
          type: message.category,
          link: message.link,
        },
      });
    } catch (err: any) {
      this.logger.warn(
        `[Admin2NotificationChannelBridge] dispatch failed: ${err?.message || err}`,
      );
    }
  }
}

@Injectable()
export class Admin2AiTenantContextGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<any>();
    const user = req?.user as RequestContext | undefined;

    if (!user || !user.accountId) {
      throw new AdminBusinessException('UNAUTHORIZED', '未认证的访问请求', 401);
    }

    if (user.tokenType === 'account' || !user.tenantId) {
      throw new AdminBusinessException(
        'AUTH_TENANT_NOT_SELECTED',
        '当前认证主体未选择工作租户，禁止访问 AI 网关',
        403,
      );
    }

    if (req.headers?.['x-tenant-id'] && req.headers['x-tenant-id'] !== user.tenantId) {
      req.headers['x-tenant-id'] = user.tenantId;
    }

    return true;
  }
}

export function createAdmin2AiSecurityResolver(
  permissionService?: PermissionService,
): AiSecurityContextResolver {
  return async (request: unknown) => {
    const req = request as { user?: RequestContext } | undefined;
    const user = req?.user;
    if (!user?.tenantId || !(user.membershipId || user.accountId)) {
      return null;
    }

    let permissions = Array.isArray(user.permissions) ? [...user.permissions] : [];
    let resolvedRoles: any[] = Array.isArray(user.roles) ? [...user.roles] : [];
    let isSuperAdmin = !user.platformMaintenance && Boolean(user.isPlatformOperator || user.isSuperAdmin);

    if (
      permissions.length === 0 &&
      permissionService &&
      user.membershipId &&
      user.tenantId
    ) {
      try {
        const resolved = await permissionService.getMemberPermissions(
          user.membershipId,
          user.tenantId,
        );
        permissions = Array.isArray(resolved?.permissions) ? [...resolved.permissions] : [];
        if (Array.isArray(resolved?.roles)) {
          resolvedRoles = [...resolved.roles];
        }
        if (resolved?.isSuperAdmin) {
          isSuperAdmin = true;
        }
      } catch {
        permissions = [];
      }
    }

    if (isSuperAdmin && !permissions.includes('*')) {
      permissions.push('*');
    }

    const roleCodes = resolvedRoles
      .map((r: any) => (typeof r === 'string' ? r : r?.code || r?.name || ''))
      .filter(Boolean);

    return createAiSecurityContext({
      tenantId: user.tenantId,
      userId: user.membershipId || user.accountId!,
      userName: (user as any).displayName,
      roles: roleCodes,
      permissions,
      isSuperAdmin,
      isPlatformOperator: !user.platformMaintenance && Boolean(user.isPlatformOperator),
      metadata: {
        accountId: user.accountId,
        membershipId: user.membershipId,
      },
    });
  };
}

@Global()
@Module({
  providers: [
    Admin2AiTenantDbExecutor,
    {
      provide: AI_TENANT_DB_EXECUTOR_TOKEN,
      useExisting: Admin2AiTenantDbExecutor,
    },
    Admin2AuditSinkBridge,
    {
      provide: AI_EXTERNAL_AUDIT_SINK_TOKEN,
      useExisting: Admin2AuditSinkBridge,
    },
    Admin2NotificationChannelBridge,
    {
      provide: AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN,
      useExisting: Admin2NotificationChannelBridge,
    },
    Admin2AiTenantContextGuard,
  ],
  exports: [
    AI_TENANT_DB_EXECUTOR_TOKEN,
    AI_EXTERNAL_AUDIT_SINK_TOKEN,
    AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN,
    Admin2AiTenantDbExecutor,
    Admin2AuditSinkBridge,
    Admin2NotificationChannelBridge,
    Admin2AiTenantContextGuard,
  ],
})
export class Admin2AiHostBridgeModule {}
