import { Module, DynamicModule, Global, type OnModuleInit, type OnModuleDestroy, type OnApplicationShutdown, Optional, Inject } from '@nestjs/common';
import pg from 'pg';
import {
  KernelSpiRegistry,
  PluginExtensionService,
  resolveRestrictedPoolConfig,
} from '@supertoolmarket/admin-core';
import { StorageService } from './storage.service.js';
import { StorageController } from './storage.controller.js';
import { PgStorageAdapter } from './pg-storage.provider.js';
import { S3StorageAdapter } from './s3-storage.provider.js';
import {
  STORAGE_DATABASE_POOL,
  STORAGE_ADAPTER,
  getStorageDriver,
} from './storage.constants.js';
import { STORAGE_SCHEMA_SQL } from './storage.schema.js';

export { STORAGE_DATABASE_POOL, STORAGE_ADAPTER } from './storage.constants.js';

export const IS_INTERNAL_STORAGE_POOL = 'IS_INTERNAL_STORAGE_POOL';

export interface StorageModuleOptions {
  pool?: pg.Pool;
  driver?: 'pg' | 's3';
}

export function createDefaultStorageDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('app', { max: 10 }));
}

@Global()
@Module({
  imports: [],
  controllers: [StorageController],
  providers: [
    {
      provide: IS_INTERNAL_STORAGE_POOL,
      useValue: true,
    },
    {
      provide: STORAGE_DATABASE_POOL,
      useFactory: () => createDefaultStorageDatabasePool(),
    },
    {
      provide: STORAGE_ADAPTER,
      useFactory: () => {
        const driver = getStorageDriver();
        if (driver === 's3') {
          return new S3StorageAdapter();
        }
        return new PgStorageAdapter();
      },
    },
    StorageService,
  ],
  exports: [
    STORAGE_DATABASE_POOL,
    STORAGE_ADAPTER,
    StorageService,
  ],
})
export class StorageModule implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  constructor(
    private readonly storageService: StorageService,
    @Optional() @Inject(STORAGE_DATABASE_POOL) private readonly pool?: pg.Pool,
    @Optional() @Inject(IS_INTERNAL_STORAGE_POOL) private readonly isInternalPool?: boolean,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() private readonly extensionService?: PluginExtensionService,
  ) {}

  static register(options: StorageModuleOptions = {}): DynamicModule {
    const providers: any[] = [];

    if (options.pool) {
      providers.push(
        {
          provide: IS_INTERNAL_STORAGE_POOL,
          useValue: false,
        },
        {
          provide: STORAGE_DATABASE_POOL,
          useValue: options.pool,
        },
      );
    } else {
      providers.push(
        {
          provide: IS_INTERNAL_STORAGE_POOL,
          useValue: true,
        },
        {
          provide: STORAGE_DATABASE_POOL,
          useFactory: () => createDefaultStorageDatabasePool(),
        },
      );
    }

    if (options.driver) {
      providers.push({
        provide: STORAGE_ADAPTER,
        useFactory: () => {
          return options.driver === 's3' ? new S3StorageAdapter() : new PgStorageAdapter();
        },
      });
    } else {
      providers.push({
        provide: STORAGE_ADAPTER,
        useFactory: () => {
          const driver = getStorageDriver();
          return driver === 's3' ? new S3StorageAdapter() : new PgStorageAdapter();
        },
      });
    }

    providers.push(StorageService);

    return {
      module: StorageModule,
      imports: [],
      controllers: [StorageController],
      providers,
      exports: [STORAGE_DATABASE_POOL, STORAGE_ADAPTER, StorageService],
    };
  }

  onModuleInit() {
    this.spiRegistry?.registerStorageProvider(this.storageService);

    this.extensionService?.registerPlugin({
      name: 'storage',
      displayName: '存储管理',
      version: '0.1.0',
      kind: 'fullstack',
      modules: [StorageModule],
      schemaSql: STORAGE_SCHEMA_SQL,
      targetSchema: 'public',
      permissions: [
        {
          module: 'storage',
          moduleName: '存储管理',
          permissions: [
            { code: 'storage:object:view', name: '查看存储对象' },
            { code: 'storage:object:manage', name: '管理存储对象' },
          ],
        },
      ],
    });
  }

  async onModuleDestroy() {
    this.spiRegistry?.unregisterStorageProvider(this.storageService);
    this.extensionService?.unregisterPlugin('storage');
    await this.cleanupResources();
  }

  async onApplicationShutdown() {
    await this.cleanupResources();
  }

  private async cleanupResources() {
    if (this.isInternalPool && this.pool) {
      await this.pool.end().catch(() => {});
    }
  }
}
