import {
  DEFAULT_TABLE_PREFIX as SCHEDULER_DEFAULT_TABLE_PREFIX,
  type Scheduler,
  type PgTaskDefStore,
  type JobHandlerRegistry,
  type SchedulerConfig,
} from '@supertoolmarket/pg-scheduler';

/** 注入 token：模块选项。 */
export const PG_SCHEDULER_NEST_OPTIONS = Symbol('PG_SCHEDULER_NEST_OPTIONS');

/** 默认调度域表前缀（默认 'pgsch_'，业务调用方明确提供独立前缀如 'admin_sch_' / 'bpmn_sch_'）。 */
export const DEFAULT_TABLE_PREFIX = SCHEDULER_DEFAULT_TABLE_PREFIX;
/** 默认任务分类命名空间。 */
export const DEFAULT_CATEGORY = 'platform-maintenance';
/** 默认所属应用模块（同域区分第一维度：引擎=bpmn，admin 平台任务=admin）。 */
export const DEFAULT_APP_MODULE = 'admin';

/** PostgreSQL 连接字段（与 pg-scheduler PgStorage/PgTaskDefStore 同一连接源）。 */
export interface PgDbConnection {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl?: boolean | any;
  schema?: string;
}

/**
 * 方式甲（外部复用）：复用宿主已有的 Scheduler / handler 注册表 / 任务定义 store
 * —— 平台任务与宿主任务**同一调度域、同一 Scheduler 实例**（单调度），不新建表、不另起轮询。
 * scheduler 允许传惰性工厂（宿主的 Scheduler 可能在宿主模块 onModuleInit 之后才装配完成）。
 */
export interface PgSchedulerNestExternal {
  scheduler: Scheduler | (() => Scheduler);
  registry: JobHandlerRegistry;
  store: PgTaskDefStore;
  skipReconciliation?: boolean;
  reconcileDef?: (def: import('@supertoolmarket/pg-scheduler').TaskDefinition) => Promise<void>;
}

export interface PgSchedulerNestModuleOptions {
  /** PostgreSQL 连接串；缺省回退 process.env.DATABASE_URL。 */
  databaseUrl?: string;
  /** 或直接给连接字段（优先级高于 databaseUrl）。 */
  db?: PgDbConnection;
  /** 调度域表前缀（默认 'platsch_'）。外部复用模式下无实际用途（store 由宿主提供）。 */
  tablePrefix?: string;
  /** 覆盖调度内核配置（channel 默认 `${prefix}job`，其余用引擎同款默认）。 */
  config?: SchedulerConfig;
  /** 是否跳过 DDL 建表（受限 Worker 账号无 CREATE 权限时设为 true，表结构由安装流程提前部署）。 */
  skipSchemaCreation?: boolean;
  /** @PlatformJob 默认分类（默认 'platform-maintenance'）。 */
  defaultCategory?: string;
  /** @PlatformJob 所属应用模块（默认 'admin'）；seed/reconcile/补跑时写入 job 与 task_def 的 app_module。 */
  appModule?: string;
  /**
   * 外部复用（方式甲）：提供则不自建 Pool/Scheduler/表，
   * 平台任务经宿主已有 Scheduler 在同一调度域调度（单实例约定）。
   */
  external?: PgSchedulerNestExternal;
}

export interface PgSchedulerNestModuleAsyncOptions {
  imports?: any[];
  inject?: any[];
  useFactory: (...args: any[]) => PgSchedulerNestModuleOptions | Promise<PgSchedulerNestModuleOptions>;
}

