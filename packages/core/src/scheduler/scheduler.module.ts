import { Module, DynamicModule, Global } from '@nestjs/common';
import pg from 'pg';
import {
  JobReconciliationService,
  ADMIN_SCHEDULER_TABLE_PREFIX,
  SCHEDULER_RESTRICTED_POOL,
  IS_INTERNAL_SCHEDULER_POOL,
} from './job-reconciliation.service.js';
import { SchedulerRuntimeModule, PgSchedulerNestService } from '@supertoolmarket/pg-scheduler-nestjs';
import { Scheduler, HandlerRegistry, PgTaskDefStore } from '@supertoolmarket/pg-scheduler';
import { resolveRestrictedPoolConfig } from '../database/db-pool-config.js';
import { PluginExtensionService } from '../database/plugin-extension.service.js';

export { SCHEDULER_RESTRICTED_POOL, IS_INTERNAL_SCHEDULER_POOL };

export interface PlatformSchedulerModuleOptions {
  pluginExtensionService?: PluginExtensionService;
  schedulerPool?: pg.Pool;
}

@Global()
@Module({})
export class PlatformSchedulerModule {
  public static forRoot(options: PlatformSchedulerModuleOptions = {}): DynamicModule {
    const isInternalPool = !options.schedulerPool;
    const restrictedPool =
      options.schedulerPool ||
      new pg.Pool(resolveRestrictedPoolConfig('app'));
    if (isInternalPool) {
      restrictedPool.on('error', (err) => {
        console.error('[PlatformSchedulerModule] Idle scheduler pool client error:', err?.message || err);
      });
    }

    const extService = options.pluginExtensionService || new PluginExtensionService();

    return {
      module: PlatformSchedulerModule,
      imports: [
        SchedulerRuntimeModule.forRootAsync({
          useFactory: () => ({
            tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
            autoCreateSchema: false,
            enableScheduler: false, // 禁用自动轮询，由 JobReconciliationService 在自愈屏障后唯一启动
            pool: restrictedPool,
          }),
        }),
      ],
      providers: [
        {
          provide: SCHEDULER_RESTRICTED_POOL,
          useValue: restrictedPool,
        },
        {
          provide: IS_INTERNAL_SCHEDULER_POOL,
          useValue: isInternalPool,
        },
        {
          provide: PluginExtensionService,
          useValue: extService,
        },
        JobReconciliationService,
        {
          provide: PgSchedulerNestService,
          inject: [Scheduler, HandlerRegistry, SCHEDULER_RESTRICTED_POOL, JobReconciliationService],
          useFactory: (
            scheduler: Scheduler,
            registry: HandlerRegistry,
            pool: pg.Pool,
            jobReconciliationService: JobReconciliationService,
          ) => {
            const store = new PgTaskDefStore(pool, { tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX });
            const service = new PgSchedulerNestService({ getProviders: () => [] } as any, {
              tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
              external: {
                scheduler,
                registry,
                store,
                skipReconciliation: true,
                reconcileDef: async (def) => {
                  await jobReconciliationService.reconcileSingleTask(def.code);
                },
              },
            });
            (service as any).store = store;
            (service as any).registry = registry;
            (service as any).scheduler = scheduler;
            (service as any).externalMode = true;
            return service;
          },
        },
      ],
      exports: [JobReconciliationService, SchedulerRuntimeModule, PgSchedulerNestService],
    };
  }
}
