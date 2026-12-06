import {
  Module,
  Global,
  DynamicModule,
  Inject,
  Optional,
  OnModuleInit,
  OnApplicationShutdown,
  HttpStatus,
  HttpException,
  ArgumentsHost,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import pg from 'pg';
import { randomUUID } from 'crypto';
import { isBusinessException, AUDIT_SINK_SPI } from '@stm/admin-common';
import { ExceptionListenerRegistry, resolveRestrictedDbPassword, resolveRestrictedPoolConfig } from '@stm/admin-core';
import { AuditController } from './audit.controller.js';
import {
  AuditService,
  AUDIT_DATABASE_POOL,
  AUDIT_SCHEDULER_DATABASE_POOL,
} from './audit.service.js';
import { AuditRetentionJobHandler } from './audit.job.js';
import { AuditLogInterceptor } from './audit.interceptor.js';
import { AuditExceptionFilter } from './audit-exception.filter.js';
import { AuditSinkAdapter } from './audit-sink.adapter.js';

export interface AuditModuleOptions {
  pool?: pg.Pool;
  schedulerPool?: pg.Pool;
}

export async function createAuditDatabasePool(): Promise<pg.Pool> {
  const appUser = process.env.DB_APP_USER || 'admin2_app_user';
  const schedulerUser = process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
  if (appUser === schedulerUser) {
    throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接角色 (${appUser}) 与调度连接角色 (${schedulerUser}) 禁止相同`);
  }

  const pool = new pg.Pool(resolveRestrictedPoolConfig('app', { user: appUser }));
  const client = await pool.connect();
  try {
    const res = await client.query(`
      SELECT r.rolname, r.rolsuper, r.rolbypassrls,
             EXISTS (
               SELECT 1 FROM pg_roles m 
               WHERE (m.rolsuper = true OR m.rolbypassrls = true)
                 AND pg_has_role(r.oid, m.oid, 'MEMBER')
                 AND m.oid <> r.oid
             ) as has_privileged_membership
      FROM pg_roles r 
      WHERE r.rolname = current_user
    `);
    const row = res.rows[0];
    if (!row) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接用户未在 pg_roles 中找到记录`);
    }
    if (row.rolsuper || row.rolbypassrls || row.has_privileged_membership) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接角色 (${row.rolname}) 具备特权属性 (rolsuper/rolbypassrls/membership)，必须使用受限普通角色`);
    }
    if (row.rolname !== appUser && row.rolname !== 'app_runtime_user') {
      throw new Error(`AUDIT_RUNTIME_ROLE_MISMATCH: 业务连接角色 (${row.rolname}) 与预期 (${appUser}) 不一致`);
    }

    // 校验业务角色严禁直接或间接继承调度角色，且严禁具备清理函数执行权
    const inheritCheck = await client.query(`
      SELECT 
        EXISTS (
          SELECT 1 FROM pg_roles s
          WHERE s.rolname = $1 AND pg_has_role(current_user, s.oid, 'MEMBER')
        ) as has_sched_membership,
        has_function_privilege(current_user, 'fn_admin_audit_cleanup_epoch(varchar)', 'EXECUTE') as has_cleanup_priv
    `, [schedulerUser]);
    if (inheritCheck.rows[0]?.has_sched_membership) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接角色 (${row.rolname}) 不得直接或间接继承调度角色 (${schedulerUser})`);
    }
    if (inheritCheck.rows[0]?.has_cleanup_priv) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接角色 (${row.rolname}) 具备清理函数执行权，违反最小权限安全隔离原则`);
    }
  } finally {
    client.release();
  }
  return pool;
}

export async function createAuditSchedulerDatabasePool(): Promise<pg.Pool> {
  const appUser = process.env.DB_APP_USER || 'admin2_app_user';
  const schedulerUser = process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
  if (appUser === schedulerUser) {
    throw new Error(`AUDIT_SECURITY_VIOLATION: 业务连接角色 (${appUser}) 与调度连接角色 (${schedulerUser}) 禁止相同`);
  }

  const schedulerPw = resolveRestrictedDbPassword('scheduler');
  const pool = new pg.Pool(resolveRestrictedPoolConfig('scheduler', { user: schedulerUser, password: schedulerPw }));
  const client = await pool.connect();
  try {
    const res = await client.query(`
      SELECT r.rolname, r.rolsuper, r.rolbypassrls,
             EXISTS (
               SELECT 1 FROM pg_roles m 
               WHERE (m.rolsuper = true OR m.rolbypassrls = true)
                 AND pg_has_role(r.oid, m.oid, 'MEMBER')
                 AND m.oid <> r.oid
             ) as has_privileged_membership
      FROM pg_roles r 
      WHERE r.rolname = current_user
    `);
    const row = res.rows[0];
    if (!row) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 调度连接用户未在 pg_roles 中找到记录`);
    }
    if (row.rolsuper || row.rolbypassrls || row.has_privileged_membership) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 调度连接角色 (${row.rolname}) 具备特权属性 (rolsuper/rolbypassrls/membership)，必须使用非特权调度专用角色`);
    }
    if (row.rolname !== schedulerUser) {
      throw new Error(`AUDIT_SCHEDULER_ROLE_MISMATCH: 调度连接角色 (${row.rolname}) 与预期 (${schedulerUser}) 不一致`);
    }

    // 校验调度角色严禁继承业务角色
    const reverseCheck = await client.query(`
      SELECT 
        EXISTS (
          SELECT 1 FROM pg_roles a
          WHERE a.rolname = $1 AND pg_has_role(current_user, a.oid, 'MEMBER')
        ) as has_app_membership
    `, [appUser]);
    if (reverseCheck.rows[0]?.has_app_membership) {
      throw new Error(`AUDIT_SECURITY_VIOLATION: 调度连接角色 (${row.rolname}) 不得直接或间接继承业务角色 (${appUser})`);
    }
  } finally {
    client.release();
  }
  return pool;
}

@Global()
@Module({
  controllers: [AuditController],
  providers: [
    {
      provide: AUDIT_DATABASE_POOL,
      useFactory: createAuditDatabasePool,
    },
    {
      provide: AUDIT_SCHEDULER_DATABASE_POOL,
      useFactory: createAuditSchedulerDatabasePool,
    },
    AuditService,
    AuditSinkAdapter,
    {
      provide: AUDIT_SINK_SPI,
      useClass: AuditSinkAdapter,
    },
    AuditRetentionJobHandler,
    AuditLogInterceptor,
    AuditExceptionFilter,
    // 注册全局业务写操作请求拦截器
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
  ],
  exports: [
    AuditService,
    AuditSinkAdapter,
    AUDIT_SINK_SPI,
    AuditRetentionJobHandler,
    AuditLogInterceptor,
    AuditExceptionFilter,
    AUDIT_DATABASE_POOL,
    AUDIT_SCHEDULER_DATABASE_POOL,
  ],
})
export class AuditModule implements OnModuleInit, OnApplicationShutdown {
  private unregisterExceptionListener?: () => void;

  constructor(
    private readonly auditService: AuditService,
    @Inject(AUDIT_DATABASE_POOL) private readonly pool: pg.Pool,
    @Optional() @Inject(AUDIT_SCHEDULER_DATABASE_POOL) private readonly schedulerPool?: pg.Pool,
    @Optional() private readonly listenerRegistry?: ExceptionListenerRegistry,
  ) {}

  onModuleInit() {
    // 接入当前应用实例的异常监听注册表，保持单一响应出口同时捕获 401/403 安全事件，杜绝跨应用实例静态污染
    if (this.listenerRegistry) {
      this.unregisterExceptionListener = this.listenerRegistry.register(
        (exception: unknown, host: ArgumentsHost) => {
        const ctx = host.switchToHttp();
        const req = ctx.getRequest<any>();
        if (!req || req.__auditDispatched) return;

        let status = HttpStatus.INTERNAL_SERVER_ERROR;
        if (exception instanceof HttpException) {
          status = exception.getStatus();
        } else if (isBusinessException(exception)) {
          status = (exception as any).getHttpStatus();
        }

        if (status === HttpStatus.UNAUTHORIZED || status === HttpStatus.FORBIDDEN) {
          if (!req.__auditEventId) {
            req.__auditEventId = `evt_${randomUUID().replace(/-/g, '')}`;
          }
          req.__auditDispatched = true;

          const verifiedTenant = req.user?.tenantId || req.user?.currentTenantId || null;
          const tenantId = verifiedTenant || '__PLATFORM__';
          const untrustedHeaderTenant = req.headers?.['x-tenant-id'] || null;

          void this.auditService.record({
            tenantId,
            eventId: req.__auditEventId,
            actorAccountId: req.user?.accountId || null,
            actorMemberId: req.user?.membershipId || null,
            action: status === 401 ? 'auth:unauthorized' : 'auth:forbidden',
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
            errorMessage: (exception as Error)?.message || 'Access Denied',
          });
        }
      });
    }
  }

  async onApplicationShutdown(signal?: string) {
    if (this.unregisterExceptionListener) {
      this.unregisterExceptionListener();
    }
    try {
      if (this.schedulerPool && typeof this.schedulerPool.end === 'function') {
        await this.schedulerPool.end();
      }
      if (this.pool && typeof this.pool.end === 'function') {
        await this.pool.end();
      }
    } catch {}
  }

  public static forRoot(options: AuditModuleOptions = {}): DynamicModule {
    const customProviders: any[] = [];
    if (options.pool) {
      customProviders.push({
        provide: AUDIT_DATABASE_POOL,
        useValue: options.pool,
      });
    }
    if (options.schedulerPool) {
      customProviders.push({
        provide: AUDIT_SCHEDULER_DATABASE_POOL,
        useValue: options.schedulerPool,
      });
    }

    return {
      module: AuditModule,
      providers: customProviders,
    };
  }
}
