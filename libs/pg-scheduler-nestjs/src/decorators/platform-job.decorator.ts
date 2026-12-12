import 'reflect-metadata';

/**
 * @PlatformJob 元数据键。标注在 IJobHandler 实现类上，声明一个可在线管理的平台周期任务。
 * 装配层（PgSchedulerNestService）用 DiscoveryService 扫描全部 provider，读取本元数据后
 * 幂等 seed 进任务定义表（pg-scheduler task_def），并注册对应 handler。
 */
export const PLATFORM_JOB_META = 'gocats:platform-job-meta';

export interface PlatformJobMeta {
  /** 任务唯一标识（定义表主键 + handler 类型键）。 */
  code: string;
  /** 默认执行频率：cron 表达式或 ISO 8601 重复（R/PT5M…）。首次 seed 的默认值，之后以定义表为准。 */
  cronOrRepeat: string;
  /** 备注（任务中心页面展示）。 */
  remark?: string;
  /** 分类命名空间（默认 platform-maintenance，可经模块选项 defaultCategory 覆盖）。 */
  category?: string;
  /** 取件优先级（越小越先，默认 2）。 */
  priority?: number;
  /** 首次 seed 时的默认启停状态（默认 true；设为 false 可让任务初次默认停用）。 */
  enabled?: boolean;
}

/** 声明一个平台周期任务：标注在 `implements IJobHandler` 的服务类上。 */
export function PlatformJob(meta: PlatformJobMeta): ClassDecorator {
  return (target) => {
    Reflect.defineMetadata(PLATFORM_JOB_META, meta, target);
  };
}

/** 从类（或实例的 constructor）读取 @PlatformJob 元数据。 */
export function getPlatformJobMeta(target: unknown): PlatformJobMeta | undefined {
  if (!target) return undefined;
  const t = typeof target === 'function' ? target : (target as { constructor?: unknown }).constructor;
  if (!t) return undefined;
  return Reflect.getMetadata(PLATFORM_JOB_META, t as object) as PlatformJobMeta | undefined;
}
