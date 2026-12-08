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
import { KernelSpiRegistry, PluginExtensionService, resolveRestrictedPoolConfig } from '@supertoolmarket/admin-core';
import { MESSAGE_CHANNEL_SPI } from '@supertoolmarket/admin-common';
import { MessageService } from './message.service.js';
import { MessagePublisherService, MESSAGE_DATABASE_POOL } from './message-publisher.service.js';
import { MessageChannelAdapter } from './message-channel.adapter.js';
import { MessageArchiveService } from './message-archive.service.js';
import {
  MessageArchiveJobHandler,
  MESSAGE_SCHEDULER_DATABASE_POOL,
  MESSAGE_ARCHIVE_JOB_CODE,
} from './message-archive.job.js';
import { MessageController } from './message.controller.js';
import { MESSAGE_SCHEMA_SQL } from './message.schema.js';

export { MESSAGE_DATABASE_POOL } from './message-publisher.service.js';
export { MESSAGE_SCHEDULER_DATABASE_POOL, MESSAGE_ARCHIVE_JOB_CODE } from './message-archive.job.js';

export const IS_INTERNAL_MESSAGE_POOL = 'IS_INTERNAL_MESSAGE_POOL';
export const IS_INTERNAL_MESSAGE_SCHEDULER_POOL = 'IS_INTERNAL_MESSAGE_SCHEDULER_POOL';

export interface MessageModuleOptions {
  pool?: pg.Pool;
  schedulerPool?: pg.Pool;
}

export function createDefaultMessageDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('app', { max: 10 }));
}

export function createDefaultMessageSchedulerDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('scheduler', { max: 5 }));
}

@Global()
@Module({
  imports: [],
  controllers: [MessageController],
  providers: [
    {
      provide: IS_INTERNAL_MESSAGE_POOL,
      useValue: true,
    },
    {
      provide: IS_INTERNAL_MESSAGE_SCHEDULER_POOL,
      useValue: true,
    },
    {
      provide: MESSAGE_DATABASE_POOL,
      useFactory: () => createDefaultMessageDatabasePool(),
    },
    {
      provide: MESSAGE_SCHEDULER_DATABASE_POOL,
      useFactory: () => createDefaultMessageSchedulerDatabasePool(),
    },
    MessageService,
    MessagePublisherService,
    MessageChannelAdapter,
    {
      provide: MESSAGE_CHANNEL_SPI,
      useExisting: MessageChannelAdapter,
    },
    MessageArchiveService,
    MessageArchiveJobHandler,
  ],
  exports: [
    MESSAGE_DATABASE_POOL,
    MESSAGE_SCHEDULER_DATABASE_POOL,
    MessageService,
    MessagePublisherService,
    MessageChannelAdapter,
    MESSAGE_CHANNEL_SPI,
    MessageArchiveService,
    MessageArchiveJobHandler,
  ],
})
export class MessageModule implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  constructor(
    private readonly messageChannelAdapter: MessageChannelAdapter,
    @Optional() @Inject(MESSAGE_DATABASE_POOL) private readonly pool?: pg.Pool,
    @Optional() @Inject(MESSAGE_SCHEDULER_DATABASE_POOL) private readonly schedulerPool?: pg.Pool,
    @Optional() @Inject(IS_INTERNAL_MESSAGE_POOL) private readonly isInternalPool?: boolean,
    @Optional() @Inject(IS_INTERNAL_MESSAGE_SCHEDULER_POOL) private readonly isInternalSchedulerPool?: boolean,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() private readonly extensionService?: PluginExtensionService,
  ) {}

  static register(options: MessageModuleOptions = {}): DynamicModule {
    const providers: any[] = [];

    if (options.pool) {
      providers.push(
        { provide: IS_INTERNAL_MESSAGE_POOL, useValue: false },
        { provide: MESSAGE_DATABASE_POOL, useValue: options.pool },
      );
    } else {
      providers.push(
        { provide: IS_INTERNAL_MESSAGE_POOL, useValue: true },
        {
          provide: MESSAGE_DATABASE_POOL,
          useFactory: () => createDefaultMessageDatabasePool(),
        },
      );
    }

    if (options.schedulerPool) {
      providers.push(
        { provide: IS_INTERNAL_MESSAGE_SCHEDULER_POOL, useValue: false },
        { provide: MESSAGE_SCHEDULER_DATABASE_POOL, useValue: options.schedulerPool },
      );
    } else {
      providers.push(
        { provide: IS_INTERNAL_MESSAGE_SCHEDULER_POOL, useValue: true },
        {
          provide: MESSAGE_SCHEDULER_DATABASE_POOL,
          useFactory: () => createDefaultMessageSchedulerDatabasePool(),
        },
      );
    }

    providers.push(
      MessageService,
      MessagePublisherService,
      MessageChannelAdapter,
      {
        provide: MESSAGE_CHANNEL_SPI,
        useExisting: MessageChannelAdapter,
      },
      MessageArchiveService,
      MessageArchiveJobHandler,
    );

    return {
      module: MessageModule,
      imports: [],
      controllers: [MessageController],
      providers,
      exports: [
        MESSAGE_DATABASE_POOL,
        MESSAGE_SCHEDULER_DATABASE_POOL,
        MessageService,
        MessagePublisherService,
        MessageChannelAdapter,
        MESSAGE_CHANNEL_SPI,
        MessageArchiveService,
        MessageArchiveJobHandler,
      ],
    };
  }

  onModuleInit() {
    this.spiRegistry?.registerMessageChannel(this.messageChannelAdapter);
    this.extensionService?.registerPlugin({
      name: 'message',
      displayName: '消息通知中心',
      version: '0.1.0',
      kind: 'fullstack',
      modules: [MessageModule],
      schemaSql: MESSAGE_SCHEMA_SQL,
      targetSchema: 'public',
      jobs: [MessageArchiveJobHandler],
      permissions: [
        {
          module: 'message',
          moduleName: '消息通知中心',
          permissions: [
            { code: 'message:message:view', name: '查看个人通知' },
            { code: 'message:message:send', name: '发送系统消息' },
            { code: 'message:message:manage', name: '管理消息与配置' },
          ],
        },
      ],
    });
  }

  async onModuleDestroy() {
    this.spiRegistry?.unregisterMessageChannel(this.messageChannelAdapter);
    this.extensionService?.unregisterPlugin('message');
    await this.cleanupResources();
  }

  async onApplicationShutdown() {
    await this.cleanupResources();
  }

  private async cleanupResources() {
    if (this.isInternalPool && this.pool) {
      await this.pool.end().catch(() => {});
    }
    if (this.isInternalSchedulerPool && this.schedulerPool) {
      await this.schedulerPool.end().catch(() => {});
    }
  }
}
