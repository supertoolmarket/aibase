/**
 * dict.module.ts — 系统数据字典 NestJS 模块
 * 注册 DictController、DictPlatformController 与 DictService
 */

import { Module, DynamicModule, Global } from '@nestjs/common';
import pg from 'pg';
import { resolveRestrictedPoolConfig } from '@stm/admin-core';
import { DictController } from './dict.controller.js';
import { DictPlatformController } from './dict-platform.controller.js';
import { DictService } from './dict.service.js';

export interface DictModuleOptions {
  pool?: pg.Pool;
}

export function createDefaultDictDatabasePool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('app', { max: 10 }));
}

@Global()
@Module({
  controllers: [DictController, DictPlatformController],
  providers: [
    {
      provide: 'DATABASE_POOL',
      useFactory: () => createDefaultDictDatabasePool(),
    },
    DictService,
  ],
  exports: [DictService],
})
export class DictModule {
  static register(options: DictModuleOptions = {}): DynamicModule {
    const providers = [];

    if (options.pool) {
      providers.push({
        provide: 'DATABASE_POOL',
        useValue: options.pool,
      });
    } else {
      providers.push({
        provide: 'DATABASE_POOL',
        useFactory: () => createDefaultDictDatabasePool(),
      });
    }

    providers.push(DictService);

    return {
      module: DictModule,
      controllers: [DictController, DictPlatformController],
      providers,
      exports: [DictService],
    };
  }
}
