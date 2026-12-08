import {
  Module,
  DynamicModule,
  Global,
  type OnModuleInit,
  type OnModuleDestroy,
  type OnApplicationShutdown,
  Optional,
  Inject,
} from '@nestjs/common';
import pg from 'pg';
import { PluginExtensionService, resolveRestrictedPoolConfig } from '@supertoolmarket/admin-core';
import { ApiKeyService } from './api-key.service.js';
import { ApiKeyController } from './api-key.controller.js';
import { OpenOAuthController } from './open-oauth.controller.js';
import { ApiKeyRateLimiterService } from './api-key-rate-limiter.service.js';
import { ApiTokenAuthGuard } from './api-key-auth.guard.js';
import { ApiKeyCleanupJobHandler } from './api-key-cleanup.job.js';
import {
  API_KEY_DATABASE_POOL,
  API_KEY_SCHEDULER_DATABASE_POOL,
  API_KEY_CLEANUP_JOB_CODE,
} from './api-key.constants.js';
import { API_KEY_SCHEMA_SQL } from './api-key.schema.js';

export {
  API_KEY_DATABASE_POOL,
  API_KEY_SCHEDULER_DATABASE_POOL,
  API_KEY_CLEANUP_JOB_CODE,
} from './api-key.constants.js';

export const IS_INTERNAL_API_KEY_POOL = 'IS_INTERNAL_API_KEY_POOL';
export const IS_INTERNAL_API_KEY_SCHEDULER_POOL = 'IS_INTERNAL_API_KEY_SCHEDULER_POOL';

export function createDefaultApiKeyDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('app', { max: 10 }));
}

export function createDefaultApiKeySchedulerDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('scheduler', { max: 5 }));
}

export interface ApiKeyModuleOptions {
  pool?: pg.Pool;
  schedulerPool?: pg.Pool;
}

@Global()
@Module({
  imports: [],
  controllers: [ApiKeyController, OpenOAuthController],
  providers: [
    {
      provide: IS_INTERNAL_API_KEY_POOL,
      useValue: true,
    },
    {
      provide: IS_INTERNAL_API_KEY_SCHEDULER_POOL,
      useValue: true,
    },
    {
      provide: API_KEY_DATABASE_POOL,
      useFactory: () => createDefaultApiKeyDatabasePool(),
    },
    {
      provide: API_KEY_SCHEDULER_DATABASE_POOL,
      useFactory: () => createDefaultApiKeySchedulerDatabasePool(),
    },
    ApiKeyService,
    ApiKeyRateLimiterService,
    ApiTokenAuthGuard,
    ApiKeyCleanupJobHandler,
  ],
  exports: [
    API_KEY_DATABASE_POOL,
    API_KEY_SCHEDULER_DATABASE_POOL,
    ApiKeyService,
    ApiKeyRateLimiterService,
    ApiTokenAuthGuard,
    ApiKeyCleanupJobHandler,
  ],
})
export class ApiKeyModule implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  constructor(
    @Optional() @Inject(API_KEY_DATABASE_POOL) private readonly pool?: pg.Pool,
    @Optional() @Inject(API_KEY_SCHEDULER_DATABASE_POOL) private readonly schedulerPool?: pg.Pool,
    @Optional() @Inject(IS_INTERNAL_API_KEY_POOL) private readonly isInternalPool?: boolean,
    @Optional() @Inject(IS_INTERNAL_API_KEY_SCHEDULER_POOL) private readonly isInternalSchedulerPool?: boolean,
    @Optional() private readonly extensionService?: PluginExtensionService,
  ) {}

  static register(options: ApiKeyModuleOptions = {}): DynamicModule {
    const providers: any[] = [];

    if (options.pool) {
      providers.push(
        { provide: IS_INTERNAL_API_KEY_POOL, useValue: false },
        { provide: API_KEY_DATABASE_POOL, useValue: options.pool },
      );
    } else {
      providers.push(
        { provide: IS_INTERNAL_API_KEY_POOL, useValue: true },
        {
          provide: API_KEY_DATABASE_POOL,
          useFactory: () => createDefaultApiKeyDatabasePool(),
        },
      );
    }

    if (options.schedulerPool) {
      providers.push(
        { provide: IS_INTERNAL_API_KEY_SCHEDULER_POOL, useValue: false },
        { provide: API_KEY_SCHEDULER_DATABASE_POOL, useValue: options.schedulerPool },
      );
    } else {
      providers.push(
        { provide: IS_INTERNAL_API_KEY_SCHEDULER_POOL, useValue: true },
        {
          provide: API_KEY_SCHEDULER_DATABASE_POOL,
          useFactory: () => createDefaultApiKeySchedulerDatabasePool(),
        },
      );
    }

    providers.push(ApiKeyService, ApiKeyRateLimiterService, ApiTokenAuthGuard, ApiKeyCleanupJobHandler);

    return {
      module: ApiKeyModule,
      imports: [],
      controllers: [ApiKeyController, OpenOAuthController],
      providers,
      exports: [
        API_KEY_DATABASE_POOL,
        API_KEY_SCHEDULER_DATABASE_POOL,
        ApiKeyService,
        ApiKeyRateLimiterService,
        ApiTokenAuthGuard,
        ApiKeyCleanupJobHandler,
      ],
    };
  }

  onModuleInit() {
    this.extensionService?.registerPlugin({
      name: 'api-key',
      displayName: '开放应用与 API 密钥',
      version: '0.1.0',
      kind: 'fullstack',
      modules: [ApiKeyModule],
      schemaSql: API_KEY_SCHEMA_SQL,
      targetSchema: 'public',
      jobs: [ApiKeyCleanupJobHandler],
      permissions: [
        {
          module: 'api-key',
          moduleName: '开放应用与密钥',
          permissions: [
            { code: 'api-key:app:view', name: '查看开放应用' },
            { code: 'api-key:app:manage', name: '管理开放应用' },
            { code: 'api-key:key:view', name: '查看凭证密钥' },
            { code: 'api-key:key:create', name: '增发凭证密钥' },
            { code: 'api-key:key:revoke', name: '吊销凭证密钥' },
          ],
        },
      ],
    });
  }

  async onModuleDestroy() {
    this.extensionService?.unregisterPlugin('api-key');
    await this.cleanupResources();
  }

  async onApplicationShutdown() {
    await this.cleanupResources();
  }

  private async cleanupResources() {
    try {
      if (this.isInternalPool && this.pool) {
        await this.pool.end();
      }
      if (this.isInternalSchedulerPool && this.schedulerPool) {
        await this.schedulerPool.end();
      }
    } catch {
      // 容错安全清理
    }
  }
}
