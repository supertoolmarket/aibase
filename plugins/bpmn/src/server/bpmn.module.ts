import { Module, DynamicModule, Injectable, type OnModuleInit, type OnModuleDestroy, type Provider, Inject, Optional } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { BpmnEngineModule } from '@supertoolmarket/bpmn-engine-nestjs';
import {
  BpmnJobHandlerRegistrar,
  JobSchedulerService,
  EngineJobGateway,
  DatabaseService,
  ApprovalService,
  assertBpmnWritable,
  type ApproverResolver,
} from '@supertoolmarket/bpmn-engine';
import {
  KernelSpiRegistry,
  TenantContextService,
  getCurrentSecurityContext,
  assertM13DbConfig,
  resolveRestrictedDbPassword,
} from '@supertoolmarket/admin-core';
import { ApproverResolverService } from './approver-resolver.service.js';
import { AssignmentProviderService } from './assignment-provider.service.js';
import { AdminCcResolverService } from './admin-cc-resolver.service.js';
import { ApprovalNotifierService } from './approval-notifier.service.js';
import { EngineEventBridgeService } from './engine-event-bridge.service.js';
import { BpmnSampleSeederService } from './bpmn-sample-seeder.service.js';
import { BadgesController } from './badges.controller.js';
import { WcAssetsController } from './wc-assets.controller.js';
import { FormAttachmentService } from './form-attachment.service.js';
import { BpmnAuthGuard } from './guards/bpmn-auth.guard.js';
import {
  ApprovalCancellableQueryFacade,
  ApprovalDetailToolProvider,
  ApprovalForceTerminateToolProvider,
  ApprovalTransferTaskToolProvider,
  BpmnAiContributorService,
  ProcessDesignContextToolProvider,
  ProcessDesignToolProvider,
  ProcessListLaunchableToolProvider,
  ProcessStartFormToolProvider,
  ProcessStartToolProvider,
  TodoOverviewToolProvider,
  TodoQueryToolProvider,
} from './ai/index.js';
import {
  currentEngineRequestContext,
  currentEngineTenantId,
  currentEngineUser,
  EngineTenantContextInterceptor,
  runInEngineTenant,
  runInSystemEngineTenant,
} from './engine-tenant-context.js';

import pg, { type PoolClient } from 'pg';
import { PgStorage, defaultJobNotifyChannel } from '@supertoolmarket/pg-scheduler';

export const BPMN_SCHEDULER_PREFIX = 'bpmn_sch_';
export const PLATFORM_SCHEDULER_PREFIX = 'admin_sch_';

export function assertSchedulerPrefixIsolation(prefix: string): void {
  if (prefix === PLATFORM_SCHEDULER_PREFIX) {
    throw new Error(
      `[AdminBpmnModule] 调度表前缀与平台调度域冲突！BPMN 调度域表前缀 (${prefix}) 与平台任务调度域表前缀 (${PLATFORM_SCHEDULER_PREFIX}) 必须硬隔离。`,
    );
  }
}

export interface AdminBpmnModuleOptions {
  db?: {
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
  };
  schedulerDb?: {
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
  };
  schedulerPool?: pg.Pool;
  pgTablePrefix?: string;
  autoCreateSchema?: boolean;
  enableScheduler?: boolean;
}

@Injectable()
export class BpmnResolverRegistry {
  approverResolver?: ApproverResolverService;
  assignmentProvider?: AssignmentProviderService;
  adminCcResolver?: AdminCcResolverService;
  approvalNotifier?: ApprovalNotifierService;
  spiRegistry?: KernelSpiRegistry;

  constructor(@Optional() spiRegistry?: KernelSpiRegistry) {
    this.spiRegistry = spiRegistry;
  }

  registerApproverResolver(resolver: ApproverResolverService) {
    this.approverResolver = resolver;
  }
  registerAssignmentProvider(provider: AssignmentProviderService) {
    this.assignmentProvider = provider;
  }
  registerAdminCcResolver(resolver: AdminCcResolverService) {
    this.adminCcResolver = resolver;
  }
  registerApprovalNotifier(notifier: ApprovalNotifierService) {
    this.approvalNotifier = notifier;
  }
}

@Module({
  providers: [
    BpmnResolverRegistry,
    {
      provide: 'BpmnResolverRegistry',
      useExisting: BpmnResolverRegistry,
    },
    ApproverResolverService,
    AssignmentProviderService,
    AdminCcResolverService,
    BpmnAuthGuard,
  ],
  exports: [
    BpmnResolverRegistry,
    'BpmnResolverRegistry',
    ApproverResolverService,
    AssignmentProviderService,
    AdminCcResolverService,
    BpmnAuthGuard,
  ],
})
export class BpmnResolversModule implements OnModuleInit {
  constructor(
    private readonly registry: BpmnResolverRegistry,
    private readonly approverResolver: ApproverResolverService,
    private readonly assignmentProvider: AssignmentProviderService,
    private readonly adminCcResolver: AdminCcResolverService,
  ) {}

  onModuleInit() {
    this.registry.registerApproverResolver(this.approverResolver);
    this.registry.registerAssignmentProvider(this.assignmentProvider);
    this.registry.registerAdminCcResolver(this.adminCcResolver);
  }
}

const BPMN_INTERNAL_CONFIG = Symbol('BPMN_INTERNAL_CONFIG');
const BPMN_PRIVATE_RUNTIME = Symbol('BPMN_PRIVATE_RUNTIME');

interface BpmnInternalConfig {
  options?: AdminBpmnModuleOptions;
}

class BpmnPrivateRuntime {
  #schedulerPool: pg.Pool | null = null;
  #ownsSchedulerPool = false;
  #storage: PgStorage | null = null;
  #tablePrefix: string;
  #options?: AdminBpmnModuleOptions;

  constructor(options?: AdminBpmnModuleOptions) {
    this.#options = options;
    this.#tablePrefix = options?.pgTablePrefix || process.env.BPMN_SCHEDULER_TABLE_PREFIX || BPMN_SCHEDULER_PREFIX;
    assertSchedulerPrefixIsolation(this.#tablePrefix);
    Object.seal(this);
  }

  get tablePrefix(): string {
    return this.#tablePrefix;
  }

  get options(): AdminBpmnModuleOptions | undefined {
    return this.#options;
  }

  #getStorage(): PgStorage | null {
    if (this.#storage) return this.#storage;

    if (this.#options?.schedulerPool) {
      this.#schedulerPool = this.#options.schedulerPool;
      this.#ownsSchedulerPool = false;
    } else {
      if (this.#options?.enableScheduler === false) {
        return null;
      }
      const rawHost = this.#options?.schedulerDb?.host || this.#options?.db?.host || process.env.DB_HOST || '127.0.0.1';
      const rawPort = this.#options?.schedulerDb?.port || this.#options?.db?.port || process.env.DB_PORT;
      const rawUser = this.#options?.schedulerDb?.user || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
      const password = resolveRestrictedDbPassword('scheduler', this.#options?.schedulerDb?.password);
      const rawDatabase = this.#options?.schedulerDb?.database || this.#options?.db?.database || process.env.DB_NAME;

      if (!this.#options?.schedulerDb?.user && this.#options?.db?.user && rawUser === this.#options.db.user && rawUser !== 'admin2_scheduler_worker') {
        throw new Error('[AdminBpmnModule] 调度连接池严禁使用业务账号，必须使用具备跨租户队列维护权限的独立调度角色');
      }

      const validatedSch = assertM13DbConfig({
        host: rawHost,
        port: rawPort,
        database: rawDatabase,
        user: rawUser,
        purpose: 'scheduler',
      });

      this.#schedulerPool = new pg.Pool({
        host: validatedSch.host,
        port: validatedSch.port,
        user: validatedSch.user,
        password,
        database: validatedSch.database,
        max: 10,
      });
      this.#ownsSchedulerPool = true;
    }

    this.#storage = new PgStorage(this.#schedulerPool, {
      channel: defaultJobNotifyChannel(this.#tablePrefix),
      tablePrefix: this.#tablePrefix,
    });
    return this.#storage;
  }

  bindToGateway(gateway: EngineJobGateway): void {
    const storage = this.#getStorage();
    if (storage) {
      gateway.bindStorageFacility(storage);
    }
  }

  runWithClient<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
    const storage = this.#getStorage();
    if (!storage) return fn();
    return storage.runWithClient(client, fn);
  }

  async destroy(): Promise<void> {
    if (this.#ownsSchedulerPool && this.#schedulerPool) {
      try {
        await this.#schedulerPool.end();
      } catch {}
      this.#schedulerPool = null;
      this.#storage = null;
    }
  }
}

function createEngineAsyncOptions(configModule: DynamicModule) {
  return BpmnEngineModule.forRootAsync({
    imports: [BpmnResolversModule, configModule],
    authGuard: BpmnAuthGuard,
    globalExceptionFilter: false,
    inject: [
      BpmnResolverRegistry,
      BPMN_INTERNAL_CONFIG,
      BPMN_PRIVATE_RUNTIME,
    ],
    useFactory: (
      registry: BpmnResolverRegistry,
      internalConfig: BpmnInternalConfig,
      runtime: BpmnPrivateRuntime,
    ) => {
      const opts = internalConfig?.options;
      const prefix = runtime?.tablePrefix || opts?.pgTablePrefix || BPMN_SCHEDULER_PREFIX;

      const validatedDb = assertM13DbConfig({
        host: opts?.db?.host || process.env.DB_HOST || '127.0.0.1',
        port: opts?.db?.port || process.env.DB_PORT,
        user: opts?.db?.user || process.env.DB_RLS_USER || process.env.DB_APP_USER || 'admin2_app_user',
        database: opts?.db?.database || process.env.DB_NAME,
        purpose: 'runtime',
      });
      const envSchedulerDisabled =
        process.env.BPMN_ENABLE_SCHEDULER === 'false' || process.env.BPMN_READONLY_MODE === 'true';
      const resolvedEnableScheduler =
        opts?.enableScheduler ?? (envSchedulerDisabled ? false : process.env.NODE_ENV !== 'test');

      return {
        db: {
          host: validatedDb.host,
          port: validatedDb.port,
          user: validatedDb.user,
          password: resolveRestrictedDbPassword('app', opts?.db?.password),
          database: validatedDb.database,
        },
        autoCreateSchema: opts?.autoCreateSchema ?? false,
        authGuard: BpmnAuthGuard,
        pgTablePrefix: prefix,
        enableScheduler: resolvedEnableScheduler,
        globalExceptionFilter: false,
        rls: { enabled: true },
        enforceCandidateStarter: true,
        telemetry:
          process.env.STM_LICENSE_KEY?.trim() && process.env.STM_TELEMETRY_SECRET?.trim()
            ? {
                licenseKey: process.env.STM_LICENSE_KEY.trim(),
                telemetrySecret: process.env.STM_TELEMETRY_SECRET.trim(),
                gatewayUrl: (process.env.STM_GATEWAY_URL || 'https://supertoolmarket.com').trim(),
              }
            : undefined,
        tenantContextProvider: () => currentEngineTenantId(),
        userContextProvider: () => currentEngineUser(),
        memberGroupIdsProvider: (memberId, tenantId) =>
          registry.approverResolver?.resolveMemberGroupIds(memberId, tenantId) ?? Promise.resolve([]),
        identityProvider: {
          resolveNames: (entries) =>
            (registry.approverResolver?.resolveNames(entries) as any) ?? Promise.resolve([]),
        },
        onApprovalTerminal: (info) => {
          void registry.approvalNotifier?.handleTerminal(info);
        },
        variableSchemaProvider: {
          getSchemas: () =>
            registry.approverResolver?.getVariableSchemas() ?? Promise.resolve([]),
        },
        variableContextProvider: (ctx) =>
          registry.approverResolver?.getVariableContext(ctx) ?? Promise.resolve({}),
        storageProvider: {
          upload: async (file, ctx) => {
            const spi = registry.spiRegistry;
            if (!spi?.hasStorageProvider()) {
              throw new Error('[AdminBpmnModule] StorageProviderSPI 未就绪');
            }
            const tenantId = ctx?.tenantId || currentEngineTenantId() || '';
            const userId = ctx?.userId || currentEngineUser()?.userId;
            const purpose = ctx?.purpose || (ctx?.bucket === 'ops-auth' ? 'OFFLINE_AUTH' : 'GENERAL');
            const mappedBucket = ctx?.bucket === 'ops-auth' ? 'attachment' : (ctx?.bucket || 'attachment');
            const saved = await spi.getStorageProvider().upload(
              {
                buffer: file.buffer,
                originalname: file.originalname,
                mimetype: file.mimetype,
              },
              {
                tenantId,
                userId,
                bucket: mappedBucket,
                meta: {
                  purpose,
                  ...(ctx?.bucket ? { originalBucket: ctx.bucket } : {}),
                },
              },
            );
            return {
              id: saved.id,
              filename: saved.filename,
              contentType: saved.contentType || file.mimetype,
              size: saved.size,
            };
          },
          download: async (id, ctx) => {
            const spi = registry.spiRegistry;
            if (!spi?.hasStorageProvider()) {
              throw new Error('[AdminBpmnModule] StorageProviderSPI 未就绪');
            }
            const tenantId = ctx?.tenantId || currentEngineTenantId() || '';
            return spi.getStorageProvider().download(id, { tenantId });
          },
          getMetadata: async (id, ctx) => {
            const spi = registry.spiRegistry;
            if (!spi?.hasStorageProvider()) return null;
            const tenantId = ctx?.tenantId || currentEngineTenantId() || '';
            const row = await spi.getStorageProvider().getMetadata(id, { tenantId });
            if (!row) return null;
            const meta = (row.meta as Record<string, unknown> | undefined) ?? {};
            return {
              id: row.id,
              filename: row.filename,
              contentType: row.contentType || 'application/octet-stream',
              size: row.size,
              tenantId: row.tenantId,
              userId: row.creator,
              purpose: (meta.purpose as string | undefined) ?? undefined,
              bound: Boolean(meta.bound),
              createdAt: row.createdAt,
            };
          },
          verifyCredential: async (id, ctx) => {
            const spi = registry.spiRegistry;
            if (!spi?.hasStorageProvider()) {
              throw new Error('[AdminBpmnModule] StorageProviderSPI 未就绪');
            }
            const tenantId = ctx?.tenantId || currentEngineTenantId() || '';
            const res = await spi.getStorageProvider().verifyCredential(id, {
              tenantId,
              userId: ctx?.userId,
              purpose: ctx?.purpose,
              batchId: ctx?.batchId,
              requestId: ctx?.requestId,
            });
            if (!res.valid) {
              return { valid: false, reason: res.reason };
            }
            const allowedTypes = ctx?.allowedTypes || [
              'application/pdf',
              'image/png',
              'image/jpeg',
              'image/jpg',
              'image/webp',
            ];
            if (
              res.record?.contentType &&
              !allowedTypes.some((t) => res.record!.contentType!.toLowerCase().includes(t))
            ) {
              return {
                valid: false,
                reason: `不支持的凭据格式 '${res.record.contentType}'，仅支持文档或图片`,
              };
            }
            return {
              valid: true,
              metadata: res.record
                ? {
                    id: res.record.id,
                    filename: res.record.filename,
                    contentType: res.record.contentType || 'application/octet-stream',
                    size: res.record.size,
                    tenantId: res.record.tenantId,
                    userId: res.record.creator,
                    purpose: (res.record.meta?.purpose as string | undefined) ?? undefined,
                    createdAt: res.record.createdAt,
                  }
                : undefined,
            };
          },
          bindCredential: async (id, ctx, tx) => {
            const spi = registry.spiRegistry;
            if (!spi?.hasStorageProvider()) {
              throw new Error('[AdminBpmnModule] StorageProviderSPI 未就绪');
            }
            const tenantId = ctx?.tenantId || currentEngineTenantId() || '';
            await spi.getStorageProvider().bindAttachments(
              [id],
              {
                targetType: ctx?.targetType || (ctx?.batchId ? 'BATCH' : 'REQUEST'),
                targetId: ctx?.targetId || ctx?.batchId || ctx?.requestId || id,
              },
              { tenantId, tx },
            );
          },
        },
        jobAuthorizer: (permission) => {
          const reqCtx = currentEngineRequestContext();
          if (!reqCtx) return false;
          if (reqCtx.isPlatformOperator) return true;
          const perms = reqCtx.permissions ?? [];
          if (permission === 'system_manage') {
            return perms.includes('bpmn:jobs:system-manage');
          }
          if (reqCtx.isSuperAdmin || perms.includes('*') || perms.includes('bpmn:process:monitor')) {
            return true;
          }
          return permission === 'manage'
            ? perms.includes('bpmn:jobs:manage')
            : perms.includes('bpmn:jobs:view');
        },
        opsAuthorizer: (capability, ctx) => {
          const cap = capability as string;
          const reqCtx = currentEngineRequestContext();
          if (cap === 'scope.system' || cap === 'job.system-manage') {
            return Boolean(ctx?.isPlatformAdmin || reqCtx?.isPlatformOperator);
          }
          if (cap === 'delegation.self') {
            return Boolean((reqCtx?.membershipId || reqCtx?.userId) && (reqCtx?.tenantId || ctx?.tenantId));
          }
          if (ctx?.isPlatformAdmin || reqCtx?.isPlatformOperator || reqCtx?.isSuperAdmin) {
            return true;
          }
          const perms = reqCtx?.permissions ?? [];
          return perms.includes('*') || perms.includes('bpmn:process:monitor');
        },
        opsPolicy: {
          allowVariablePatch: true,
          requireReasonLength: 5,
          requireAuthTicketForBatch: false,
          getAllowedHandlerCfgKeys: (handlerType: string): string[] => {
            const NATIVE_CONTINUATION_HANDLERS = new Set([
              'bpmn-async-continue',
              'bpmn-async-before',
              'bpmn-async-after',
              'bpmn-timer-boundary',
              'bpmn-timer-start',
              'bpmn-timer-start-instance',
              'bpmn-event-subprocess-timer',
              'bpmn-event-gateway-timer',
              'bpmn-listener-execution',
              'bpmn-message-async',
              'bpmn-signal-async',
            ]);
            if (NATIVE_CONTINUATION_HANDLERS.has(handlerType)) {
              return [];
            }
            if (handlerType === 'http-task' || handlerType === 'rest-task' || handlerType === 'webhook') {
              return ['url', 'endpoint', 'method', 'headers', 'params', 'payload', 'body', 'timeout', 'retryCount'];
            }
            if (handlerType === 'mail-task' || handlerType === 'email-task') {
              return ['to', 'subject', 'body', 'templateId', 'timeout', 'retryCount'];
            }
            return [];
          },
          maskSensitiveData: (data: Record<string, unknown>) => {
            const SENSITIVE_REGEX = /password|secret|token|key|credential|authorization|apikey/i;
            const maskRecursive = (val: unknown, depth = 0): unknown => {
              if (depth > 5) return '[Truncated: Depth]';
              if (val === null || val === undefined || typeof val !== 'object') return val;
              if (Array.isArray(val)) return val.map((item) => maskRecursive(item, depth + 1));
              const res: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
                res[k] = SENSITIVE_REGEX.test(k) ? '******' : maskRecursive(v, depth + 1);
              }
              return res;
            };
            return maskRecursive(data) as Record<string, unknown>;
          },
        },
      approverResolver: {
        resolveRoleMembers: (ref, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveRoleMembers(ref, tid);
        },
        resolveDeptMembers: (dids, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveDeptMembers(dids, tid);
        },
        isMemberInDept: (uid, dids, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.isMemberInDept?.(uid, dids, tid) ?? Promise.resolve(false);
        },
        resolveUserNames: (uids) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveUserNames?.(uids) ?? Promise.resolve({});
        },
        resolveUserProfiles: (uids) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveUserProfiles?.(uids) ?? Promise.resolve({});
        },
        validateUser: (uid, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.validateUser?.(uid, tid) ?? Promise.resolve(true);
        },
        resolveDirectManager: (uid, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveDirectManager?.(uid, tid) ?? Promise.resolve(null);
        },
        resolveGroupMembers: (gid, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveGroupMembers?.(gid, tid) ?? Promise.resolve([]);
        },
        resolveUserIdsByKeyword: (kw, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveUserIdsByKeyword?.(kw, tid) ?? Promise.resolve([]);
        },
        resolveUserId: (id, tid) => {
          const resolver = registry.approverResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] ApproverResolver 未就绪 (Fail-Closed)');
          return resolver.resolveUserId?.(id, tid) ?? Promise.resolve(null);
        },
      },
      hostRuleResolver: {
        validateRule: (r, ctx) => {
          const provider = registry.assignmentProvider;
          if (!provider) throw new Error('[AdminBpmnModule] AssignmentProviderService 未就绪 (Fail-Closed)');
          return provider.validateRule?.(r, ctx) ?? Promise.resolve();
        },
        resolveRule: (r, ctx) => {
          const provider = registry.assignmentProvider;
          if (!provider) throw new Error('[AdminBpmnModule] AssignmentProviderService 未就绪 (Fail-Closed)');
          return provider.resolveRule(r, ctx);
        },
      },
      ccResolver: {
        validateRule: (r, ctx) => {
          const resolver = registry.adminCcResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] AdminCcResolverService 未就绪 (Fail-Closed)');
          return resolver.validateRule?.(r, ctx) ?? Promise.resolve();
        },
        resolveCcRecipients: (r, ctx) => {
          const resolver = registry.adminCcResolver;
          if (!resolver) throw new Error('[AdminBpmnModule] AdminCcResolverService 未就绪 (Fail-Closed)');
          return resolver.resolveCcRecipients?.(r, ctx) ?? Promise.resolve([]);
        },
      },
    };
  },
});
}

@Module({
  imports: [BpmnResolversModule],
  controllers: [BadgesController, WcAssetsController],
  providers: [
    FormAttachmentService,
    ApprovalNotifierService,
    EngineEventBridgeService,
    BpmnSampleSeederService,
    {
      provide: APP_INTERCEPTOR,
      useClass: EngineTenantContextInterceptor,
    },
  ],
  exports: [
    BpmnResolversModule,
    FormAttachmentService,
    ApprovalNotifierService,
    EngineEventBridgeService,
    BpmnSampleSeederService,
  ],
})
export class AdminBpmnModule implements OnModuleInit, OnModuleDestroy {
  private readonly spiRegistryRef?: KernelSpiRegistry;
  private readonly registeredSudoApprovalProvider?: {
    launchSudoApproval: (input: {
      platformTenantId: string;
      applicantUserId: string;
      businessKey: string;
      title: string;
      reason: string;
      targetTenantId: string;
      requestedMinutes?: number | null;
    }) => Promise<{ approvalInstId: string | null }>;
  };

  constructor(
    @Optional() @Inject(BPMN_PRIVATE_RUNTIME)
    private readonly runtime?: BpmnPrivateRuntime,
    @Optional() @Inject(EngineJobGateway)
    private readonly jobGateway?: EngineJobGateway,
    @Optional() @Inject(BpmnJobHandlerRegistrar)
    private readonly jobRegistrar?: BpmnJobHandlerRegistrar,
    @Optional() @Inject(JobSchedulerService)
    private readonly jobScheduler?: JobSchedulerService,
    @Optional() @Inject(TenantContextService)
    private readonly tenantContextService?: TenantContextService,
    @Optional() @Inject(DatabaseService)
    private readonly dbService?: DatabaseService,
    @Optional() @Inject(BPMN_INTERNAL_CONFIG)
    private readonly internalConfig?: BpmnInternalConfig,
    @Optional() registry?: BpmnResolverRegistry,
    @Optional() approvalNotifier?: ApprovalNotifierService,
    @Optional() spiRegistry?: KernelSpiRegistry,
    @Optional() approvalService?: ApprovalService,
  ) {
    if (this.runtime && this.jobGateway) {
      this.runtime.bindToGateway(this.jobGateway);
    }
    if (registry && approvalNotifier) {
      registry.registerApprovalNotifier(approvalNotifier);
    }
    if (registry && spiRegistry && !registry.spiRegistry) {
      registry.spiRegistry = spiRegistry;
    }
    if (spiRegistry && approvalService) {
      this.spiRegistryRef = spiRegistry;
      const provider = {
        launchSudoApproval: async (input: {
          platformTenantId: string;
          applicantUserId: string;
          businessKey: string;
          title: string;
          reason: string;
          targetTenantId: string;
          requestedMinutes?: number | null;
        }) => {
          assertBpmnWritable('launchSudoApproval');
          const invokeLaunch = () =>
            approvalService.launchSystem('approval_sudo', {
              businessKey: input.businessKey,
              name: input.title,
              variables: {
                reason: input.reason,
                targetTenantId: input.targetTenantId,
                requestedMinutes: input.requestedMinutes,
              },
            });

          const pi = await runInSystemEngineTenant(
            {
              tenantId: input.platformTenantId,
              userId: input.applicantUserId,
              membershipId: input.applicantUserId,
              isPlatformOperator: true,
            },
            async () => {
              if (this.tenantContextService && this.dbService) {
                return this.tenantContextService.withPluginSecurityContext(
                  input.platformTenantId,
                  (safeClient) => this.dbService!.runWithExternalTransaction(safeClient, invokeLaunch),
                );
              }
              return invokeLaunch();
            },
          );
          return { approvalInstId: pi?.id ?? null };
        },
      };
      this.registeredSudoApprovalProvider = provider;
      spiRegistry.registerSudoApprovalProvider(provider);
    }
  }

  private async wrapJobExecution<T>(
    jobParams: {
      jobId: string;
      lockToken: string;
      lockOwner?: string;
      tenantId: string;
      tablePrefix: string;
    },
    next: () => Promise<T>,
    mode: 'user-or-system' | 'system-only',
  ): Promise<T> {
    const runner = async (safeClient: any) => {
      return runInEngineTenant(jobParams.tenantId, async () => {
        const runWithStorage = async () => {
          if (this.runtime) {
            return this.runtime.runWithClient(safeClient, next);
          }
          if (this.jobGateway) {
            return this.jobGateway.runWithStorageClient(safeClient, next);
          }
          return next();
        };

        if (this.dbService) {
          return this.dbService.runWithExternalTransaction(safeClient, runWithStorage);
        }
        return runWithStorage();
      });
    };

    if (mode === 'user-or-system') {
      const sec = getCurrentSecurityContext();
      if (sec && sec.accountId) {
        return this.tenantContextService!.runJobInUserContext(jobParams, runner);
      }
    }
    return this.tenantContextService!.runJobInSystemContext(jobParams, runner);
  }

  onModuleInit() {
    const tablePrefix = this.runtime?.tablePrefix || this.internalConfig?.options?.pgTablePrefix || BPMN_SCHEDULER_PREFIX;

    if (this.jobScheduler && this.tenantContextService) {
      this.jobScheduler.addObserver({
        observe: async (job, next) => {
          if (job.tenantId && job.lockToken) {
            return this.wrapJobExecution(
              {
                jobId: job.id,
                lockToken: job.lockToken,
                lockOwner: job.lockOwner || undefined,
                tenantId: job.tenantId,
                tablePrefix,
              },
              next,
              'user-or-system',
            );
          }
          return next();
        },
        recordError: () => {},
      });
    }

    if (this.jobRegistrar && this.tenantContextService) {
      this.jobRegistrar.setScopeWrapper(async (ctx, next) => {
        if (this.tenantContextService?.hasActiveTransaction()) {
          return next();
        }

        if (ctx.tenantId && ctx.job?.lockToken) {
          return this.wrapJobExecution(
            {
              jobId: ctx.jobId,
              lockToken: ctx.job.lockToken,
              lockOwner: ctx.job.lockOwner || undefined,
              tenantId: ctx.tenantId,
              tablePrefix,
            },
            next,
            'system-only',
          );
        }
        return next();
      });
    }
  }

  async onModuleDestroy() {
    if (this.spiRegistryRef && this.registeredSudoApprovalProvider) {
      this.spiRegistryRef.unregisterSudoApprovalProvider(this.registeredSudoApprovalProvider);
    }
    if (this.runtime) {
      await this.runtime.destroy();
    }
  }

  static register(options?: AdminBpmnModuleOptions): DynamicModule {
    const rawOptions = options;
    const safeOptions = options ? { ...options } : undefined;
    if (safeOptions && 'schedulerPool' in safeOptions) {
      delete (safeOptions as any).schedulerPool;
    }

    const configModule: DynamicModule = {
      module: class BpmnInternalConfigModule {},
      providers: [
        {
          provide: BPMN_INTERNAL_CONFIG,
          useValue: { options: safeOptions },
        },
        {
          provide: BPMN_PRIVATE_RUNTIME,
          useFactory: (internalConfig?: BpmnInternalConfig) => {
            return new BpmnPrivateRuntime(rawOptions ?? internalConfig?.options);
          },
          inject: [{ token: BPMN_INTERNAL_CONFIG, optional: true }],
        },
      ],
      exports: [BPMN_INTERNAL_CONFIG, BPMN_PRIVATE_RUNTIME],
    };

    return {
      module: AdminBpmnModule,
      imports: [
        BpmnResolversModule,
        configModule,
        createEngineAsyncOptions(configModule),
      ],
      controllers: [BadgesController, WcAssetsController],
      providers: [
        FormAttachmentService,
        ApprovalNotifierService,
        EngineEventBridgeService,
        BpmnSampleSeederService,
        ApprovalCancellableQueryFacade,
        TodoOverviewToolProvider,
        TodoQueryToolProvider,
        ApprovalDetailToolProvider,
        ApprovalTransferTaskToolProvider,
        ApprovalForceTerminateToolProvider,
        ProcessListLaunchableToolProvider,
        ProcessStartFormToolProvider,
        ProcessStartToolProvider,
        ProcessDesignContextToolProvider,
        ProcessDesignToolProvider,
        BpmnAiContributorService,
        {
          provide: APP_INTERCEPTOR,
          useClass: EngineTenantContextInterceptor,
        },
      ],
      exports: [
        BpmnResolversModule,
        FormAttachmentService,
        ApprovalNotifierService,
        EngineEventBridgeService,
        BpmnSampleSeederService,
        ApprovalCancellableQueryFacade,
        BpmnAiContributorService,
      ],
    };
  }

  static forRoot(options?: AdminBpmnModuleOptions): DynamicModule {
    return this.register(options);
  }
}
