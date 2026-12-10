import { DynamicModule, Module, Provider, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { PgSchedulerNestService } from './pg-scheduler-nest.service';
import {
  PG_SCHEDULER_NEST_OPTIONS,
  type PgSchedulerNestModuleAsyncOptions,
  type PgSchedulerNestModuleOptions,
} from './options';

/**
 * @supertoolmarket/pg-scheduler 的 NestJS 装配模块。
 *
 * 用法（同步 / 异步选项）：
 *   PgSchedulerNestModule.forRoot({ tablePrefix: 'platsch_' })                     // 连接走 DATABASE_URL
 *   PgSchedulerNestModule.forRootAsync({
 *     inject: [ConfigService], useFactory: (cfg) => ({ databaseUrl: cfg.get('DATABASE_URL') }),
 *   })
 *
 * 宿主在**自己的 controller** 上挂鉴权（Guard/权限点），本模块不内置任何鉴权；
 * @PlatformJob 装饰器标注宿主内任意 provider，模块启动时全应用 Discovery 扫描并 seed/调度。
 */
@Module({})
export class PgSchedulerNestModule {
  static forRoot(options: PgSchedulerNestModuleOptions = {}): DynamicModule {
    return this.build({ provide: PG_SCHEDULER_NEST_OPTIONS, useValue: options });
  }

  static forRootAsync(options: PgSchedulerNestModuleAsyncOptions): DynamicModule {
    return this.build({
      provide: PG_SCHEDULER_NEST_OPTIONS,
      useFactory: options.useFactory,
      inject: options.inject,
    });
  }

  private static build(optionsProvider: Provider): DynamicModule {
    const imports: Type[] = [DiscoveryModule];
    return {
      module: PgSchedulerNestModule,
      imports,
      providers: [optionsProvider, PgSchedulerNestService],
      exports: [PgSchedulerNestService],
    };
  }
}
