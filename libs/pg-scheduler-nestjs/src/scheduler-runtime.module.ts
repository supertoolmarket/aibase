import { DynamicModule, Global, Module, Provider } from '@nestjs/common';
import { Scheduler, HandlerRegistry, PgStorage } from '@supertoolmarket/pg-scheduler';
import { SchedulerRuntimeService } from './scheduler-runtime.service';
import {
  SCHEDULER_RUNTIME_OPTIONS,
  type SchedulerRuntimeAsyncOptions,
  type SchedulerRuntimeOptions,
} from './scheduler-runtime.options';

const runtimeExportProviders: Provider[] = [
  SchedulerRuntimeService,
  {
    provide: Scheduler,
    useFactory: (s: SchedulerRuntimeService) => s.scheduler,
    inject: [SchedulerRuntimeService],
  },
  {
    provide: 'SCHEDULER_RUNTIME_SCHEDULER',
    useExisting: Scheduler,
  },
  {
    provide: HandlerRegistry,
    useFactory: (s: SchedulerRuntimeService) => s.registry,
    inject: [SchedulerRuntimeService],
  },
  {
    provide: 'SCHEDULER_RUNTIME_REGISTRY',
    useExisting: HandlerRegistry,
  },
  {
    provide: PgStorage,
    useFactory: (s: SchedulerRuntimeService) => s.storage,
    inject: [SchedulerRuntimeService],
  },
  {
    provide: 'SCHEDULER_RUNTIME_STORAGE',
    useExisting: PgStorage,
  },
  {
    provide: 'SCHEDULER_RUNTIME_SUBSCRIBER',
    useExisting: SchedulerRuntimeService,
  },
];

/**
 * SchedulerRuntimeModule — 公共调度运行时装配模块（v0.30 批次 B）
 *
 * 全局模块，负责公共调度内核（Scheduler, Storage, Registry）的统一初始化与生命周期托管。
 * 导出公共 SchedulerRuntimeService 以及标准 pg-scheduler 核心依赖 (Scheduler, HandlerRegistry, PgStorage)。
 */
@Global()
@Module({})
export class SchedulerRuntimeModule {
  static forRoot(options: SchedulerRuntimeOptions = {}): DynamicModule {
    return {
      module: SchedulerRuntimeModule,
      providers: [
        {
          provide: SCHEDULER_RUNTIME_OPTIONS,
          useValue: options,
        },
        ...runtimeExportProviders,
      ],
      exports: [
        SchedulerRuntimeService,
        Scheduler,
        HandlerRegistry,
        PgStorage,
        'SCHEDULER_RUNTIME_SCHEDULER',
        'SCHEDULER_RUNTIME_REGISTRY',
        'SCHEDULER_RUNTIME_STORAGE',
        'SCHEDULER_RUNTIME_SUBSCRIBER',
      ],
    };
  }

  static forRootAsync(options: SchedulerRuntimeAsyncOptions): DynamicModule {
    return {
      module: SchedulerRuntimeModule,
      imports: options.imports ?? [],
      providers: [
        {
          provide: SCHEDULER_RUNTIME_OPTIONS,
          useFactory: options.useFactory,
          inject: options.inject ?? [],
        },
        ...runtimeExportProviders,
      ],
      exports: [
        SchedulerRuntimeService,
        Scheduler,
        HandlerRegistry,
        PgStorage,
        'SCHEDULER_RUNTIME_SCHEDULER',
        'SCHEDULER_RUNTIME_REGISTRY',
        'SCHEDULER_RUNTIME_STORAGE',
        'SCHEDULER_RUNTIME_SUBSCRIBER',
      ],
    };
  }
}

