import type { Pool } from 'pg';
import type {
  JobExecutionObserver,
  JobHandlerRegistry,
  SchedulerConfig,
  NextRepeat,
} from '@supertoolmarket/pg-scheduler';
import type { PgDbConnection } from './options.js';

export const SCHEDULER_RUNTIME_OPTIONS = Symbol('SCHEDULER_RUNTIME_OPTIONS');

export interface SchedulerRuntimeOptions {
  /** 外部传入共享数据库连接池（推荐方式：单连接池复用） */
  pool?: Pool;
  /** 或直接指定连接参数自建连接池 */
  db?: PgDbConnection;
  /** 或指定连接串 */
  databaseUrl?: string;
  /** 调度数据表前缀（默认 'pgsch_'） */
  tablePrefix?: string;
  /** PostgreSQL LISTEN-NOTIFY 频道名（默认 `${tablePrefix}job`） */
  channel?: string;
  /** 是否启用后台自动调度轮询（默认 true；非 JEST 环境自动启动） */
  enableScheduler?: boolean;
  /** 调度器内核参数覆盖 */
  config?: SchedulerConfig;
  /** 所属应用模块名（默认 'admin'） */
  appModule?: string;
  /** 外部传入的公共 HandlerRegistry（可选，默认自建实例） */
  registry?: JobHandlerRegistry;
  /** 自定义作业执行观察者（可选） */
  observer?: JobExecutionObserver;
  /** 自定义时钟源（默认当前时间） */
  clock?: { now: () => Date };
  /** 自定义周期计算器（默认内置支持 ISO 与 Cron） */
  computeRepeat?: (repeat: string, base: Date) => NextRepeat | null;
  /** 显式提供 NOTIFY 监听连接来源（可选；不传时自动从 db/databaseUrl/pool 派生） */
  signalSource?: import('@supertoolmarket/pg-scheduler').SignalSource;
  /** 是否在模块初始化时自动创建或验证数据表 schema（默认 true） */
  autoCreateSchema?: boolean;
}


export interface SchedulerRuntimeAsyncOptions {
  imports?: any[];
  inject?: any[];
  useFactory: (
    ...args: any[]
  ) => SchedulerRuntimeOptions | Promise<SchedulerRuntimeOptions>;
}
