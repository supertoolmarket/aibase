import { Module } from '@nestjs/common';
import { ModuleGraphModule } from '@supertoolmarket/nest-module-graph';
import { JwtAuthGuard, InstanceOperatorGuard } from '@supertoolmarket/admin-core';
import { TaskCenterController } from './task-center.controller.js';
import { ModuleGraphPermissionGuard } from './module-graph-permission.guard.js';

const ENGINE_MODULE_NAMES = new Set([
  'BpmnEngineModule',
  'BpmEngineModule',
  'BpmnModule',
  'DmnModule',
  'FormModule',
  'ApprovalModule',
  'JobModule',
  'PersistenceModule',
  'AdminModule',
  'PgSchedulerNestModule',
  'JobSchedulerModule',
  'PlatformSchedulerModule',
]);

const CORE_MODULE_NAMES = new Set([
  'AuthModule',
  'DatabaseModule',
  'RealtimeModule',
  'KernelModule',
  'HealthModule',
  'AuditSinkModule',
]);

@Module({
  imports: [
    ModuleGraphModule.forRoot({
      enableUi: false,
      path: 'system-tools/module-graph',
      guards: [JwtAuthGuard, InstanceOperatorGuard, ModuleGraphPermissionGuard],
      permissions: ['menu:module-graph'],
      scopeClassifier: (ctx) => {
        for (const p of ctx.filePaths) {
          if (p.includes('bpmn-engine-nest') || p.includes('pg-scheduler')) return 'engine';
          if (
            p.includes('aibase/packages/core') ||
            p.includes('aibase/packages/common') ||
            p.includes('packages/core') ||
            p.includes('packages/common')
          )
            return 'core';
          if (p.includes('aibase/plugins/') || p.includes('plugins/')) return 'plugin';
          if (p.includes('aibase/packages/app') || p.includes('packages/app')) return 'app';
        }
        if (ENGINE_MODULE_NAMES.has(ctx.moduleName)) return 'engine';
        if (CORE_MODULE_NAMES.has(ctx.moduleName)) return 'core';
        return undefined;
      },
    }),
  ],
  controllers: [TaskCenterController],
  providers: [ModuleGraphPermissionGuard],
  exports: [],
})
export class SystemToolsModule {}
