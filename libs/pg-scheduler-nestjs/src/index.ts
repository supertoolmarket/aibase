// @supertoolmarket/pg-scheduler-nestjs — @supertoolmarket/pg-scheduler 的 NestJS 装配层
//（pg-scheduler 核心零框架依赖；本包封装 @PlatformJob/seed/调度/REST 编程入口）

// 装配模块 + 服务
export { PgSchedulerNestModule } from './pg-scheduler-nest.module';
export { PgSchedulerNestService, taskJobId } from './pg-scheduler-nest.service';

// 模块选项与 token
export {
  PG_SCHEDULER_NEST_OPTIONS,
  DEFAULT_TABLE_PREFIX,
  DEFAULT_CATEGORY,
  type PgSchedulerNestModuleOptions,
  type PgSchedulerNestModuleAsyncOptions,
  type PgDbConnection,
} from './options';

// @PlatformJob 装饰器
export { PlatformJob, getPlatformJobMeta, PLATFORM_JOB_META } from './decorators/platform-job.decorator';
export type { PlatformJobMeta } from './decorators/platform-job.decorator';

// 频率解析（cron + ISO R，供页面预览/校验）
export { platformComputeRepeat, isValidRepeat, previewRuns } from './repeat';

// 公共调度运行时（v0.30 批次 B 解耦）
export { SchedulerRuntimeModule } from './scheduler-runtime.module';
export { SchedulerRuntimeService } from './scheduler-runtime.service';
export {
  SCHEDULER_RUNTIME_OPTIONS,
  type SchedulerRuntimeOptions,
  type SchedulerRuntimeAsyncOptions,
} from './scheduler-runtime.options';

