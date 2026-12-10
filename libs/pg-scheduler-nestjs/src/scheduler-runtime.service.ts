import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Pool } from 'pg';
import {
  Scheduler,
  PgStorage,
  HandlerRegistry,
  DEFAULT_TABLE_PREFIX as SCHEDULER_DEFAULT_TABLE_PREFIX,
  assertTablePrefix,
  defaultJobNotifyChannel,
  createSchemaIfNeeded,
  type JobHandlerRegistry,
  type JobLifecycleListener,
  type SignalSource,
} from '@supertoolmarket/pg-scheduler';
import {
  SCHEDULER_RUNTIME_OPTIONS,
  type SchedulerRuntimeOptions,
} from './scheduler-runtime.options';
import { platformComputeRepeat } from './repeat';

/**
 * SchedulerRuntimeService — 公共调度运行时服务（v0.30 批次 B / 稽查整改）
 *
 * 核心职责：
 * 1. 拥有并管理公共 PgStorage、HandlerRegistry 和 Scheduler 实例的生命周期；
 * 2. 构造阶段完成资源初始化，避免 Nest 依赖注入 compile 阶段 getter 抛错；
 * 3. 严格使用标准前缀 'pgsch_'（与 pg-scheduler 核心对齐）；
 * 4. 多路广播生命周期监听，严格隔离同步与异步异常（解决 unhandledRejection）；
 * 5. 模块初始化自动检查/创建调度表（支持平台冷启动与无 BPMN 独立启动）；
 * 6. 支持全配置场景的 SignalSource（LISTEN/NOTIFY 监听长连接）。
 */
@Injectable()
export class SchedulerRuntimeService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SchedulerRuntimeService.name);
  private pool: Pool;
  private isExternalPool = false;
  private storageRef: PgStorage;
  private registryRef: JobHandlerRegistry;
  private schedulerRef: Scheduler;
  private readonly lifecycleListeners = new Set<JobLifecycleListener>();

  readonly tablePrefix: string;
  readonly channel: string;

  constructor(
    @Inject(SCHEDULER_RUNTIME_OPTIONS)
    private readonly options: SchedulerRuntimeOptions,
  ) {
    // 1. 标准默认前缀与频道（集中校验与解析，单真源）
    const prefix = assertTablePrefix(this.options.tablePrefix ?? SCHEDULER_DEFAULT_TABLE_PREFIX);
    this.tablePrefix = prefix;
    this.channel = this.options.channel ?? defaultJobNotifyChannel(prefix);

    // 2. 确定 HandlerRegistry 实例（构造期确定且不再替换）
    this.registryRef = this.options.registry ?? new HandlerRegistry();

    // 3. 连接池解析与初始化
    if (this.options.pool) {
      this.pool = this.options.pool;
      this.isExternalPool = true;
    } else if (this.options.db) {
      this.pool = new Pool(this.options.db);
      this.isExternalPool = false;
    } else if (this.options.databaseUrl) {
      this.pool = new Pool({ connectionString: this.options.databaseUrl });
      this.isExternalPool = false;
    } else if (process.env.DATABASE_URL) {
      this.pool = new Pool({ connectionString: process.env.DATABASE_URL });
      this.isExternalPool = false;
    } else {
      throw new Error('SchedulerRuntimeService: 必须提供 pool、db、databaseUrl 或环境变量 DATABASE_URL');
    }

    // 4. 立即创建 PgStorage 并挂接生命周期广播器
    this.storageRef = new PgStorage(this.pool, {
      tablePrefix: this.tablePrefix,
      channel: this.channel,
    });

    // 挂接多路广播生命周期监听器（严格隔离同步异常与异步 rejection，解决 A09 / E09）
    const safeDispatch = (fn?: () => Promise<void> | void) => {
      if (!fn) return;
      try {
        const res = fn();
        if (res && typeof (res as any).then === 'function') {
          (res as Promise<unknown>).catch((err) => {
            this.logger.warn(`Lifecycle listener async rejection: ${String(err)}`);
          });
        }
      } catch (err) {
        this.logger.warn(`Lifecycle listener sync error: ${String(err)}`);
      }
    };

    this.storageRef.setLifecycleListener({
      onJobCompleted: (jobId) => {
        for (const l of this.lifecycleListeners) {
          safeDispatch(() => l.onJobCompleted?.(jobId));
        }
      },
      onJobRescheduled: (oldId, newId) => {
        for (const l of this.lifecycleListeners) {
          safeDispatch(() => l.onJobRescheduled?.(oldId, newId));
        }
      },
      onJobFailed: (jobId, retriesLeft, errorMsg) => {
        for (const l of this.lifecycleListeners) {
          safeDispatch(() => l.onJobFailed?.(jobId, retriesLeft, errorMsg));
        }
      },
      onJobDeadlettered: (jobId, reason, errorMsg) => {
        for (const l of this.lifecycleListeners) {
          safeDispatch(() => l.onJobDeadlettered?.(jobId, reason, errorMsg));
        }
      },
      onJobCanceled: (jobId, reason) => {
        for (const l of this.lifecycleListeners) {
          safeDispatch(() => l.onJobCanceled?.(jobId, reason));
        }
      },
    });

    // 5. 解析 SignalSource（解决 A02 / E02）
    let signalSource: SignalSource | undefined = this.options.signalSource;
    if (!signalSource) {
      if (this.options.db) {
        signalSource = { ...this.options.db, application_name: 'pg-scheduler-runtime' };
      } else if (this.options.databaseUrl) {
        signalSource = this.options.databaseUrl;
      } else if (this.options.pool && (this.options.pool as any).options) {
        const poolOpts = (this.options.pool as any).options;
        if (poolOpts.connectionString) {
          signalSource = poolOpts.connectionString;
        } else if (poolOpts.host || poolOpts.database || poolOpts.user) {
          signalSource = {
            host: poolOpts.host,
            port: poolOpts.port,
            user: poolOpts.user,
            password: poolOpts.password,
            database: poolOpts.database,
            ssl: poolOpts.ssl,
            application_name: 'pg-scheduler-runtime',
          };
        }
      } else if (process.env.DATABASE_URL) {
        signalSource = process.env.DATABASE_URL;
      }
    }

    const computeRepeat = this.options.computeRepeat ?? platformComputeRepeat;
    const clock = this.options.clock ?? { now: () => new Date() };

    // 6. 构造期立即装配 Scheduler（解决 A01 / E01 编译期空引用）
    this.schedulerRef = new Scheduler({
      storage: this.storageRef,
      registry: this.registryRef,
      computeRepeat,
      clock,
      observer: this.options.observer,
      signalSource,
      config: {
        channel: this.channel,
        heartbeatMs: 0,
        lockDurationMs: 5 * 60 * 1000,
        bootstrapPollMs: 30_000,
        timerPollMs: 10_000,
        nodeHeartbeatMs: 60_000,
        backoffBaseSeconds: 10,
        appModule: this.options.appModule ?? 'admin',
        ...this.options.config,
      },
    });
  }

  get storage(): PgStorage {
    return this.storageRef;
  }

  get registry(): JobHandlerRegistry {
    return this.registryRef;
  }

  get scheduler(): Scheduler {
    return this.schedulerRef;
  }

  /**
   * 注册调度生命周期监听器（支持多个消费者同时监听，广播分发，错误隔离）
   */
  addLifecycleListener(listener: JobLifecycleListener): () => void {
    this.lifecycleListeners.add(listener);
    return () => this.removeLifecycleListener(listener);
  }

  /**
   * 注销调度生命周期监听器
   */
  removeLifecycleListener(listener: JobLifecycleListener): void {
    this.lifecycleListeners.delete(listener);
  }

  async onModuleInit(): Promise<void> {
    // 7. 自动创建或验证数据表 schema（解决 A03 / E02 冷启动建表）
    if (this.options.autoCreateSchema !== false) {
      if (typeof (this.pool as any).connect === 'function') {
        await createSchemaIfNeeded(this.pool, { tablePrefix: this.tablePrefix });
      } else if (typeof this.pool.query === 'function') {
        await this.pool.query('SELECT 1');
      }
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.options.enableScheduler === false) return;
    if (process.env['JEST_WORKER_ID']) return;

    if (this.schedulerRef) {
      await this.schedulerRef.start();
      this.logger.log(`公共调度运行时已启动（SchedulerRuntimeService，前缀 ${this.tablePrefix}，频道 ${this.channel}）`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.lifecycleListeners.clear();
    if (this.storageRef) {
      this.storageRef.setLifecycleListener(null);
    }
    if (this.schedulerRef) {
      await this.schedulerRef.stop().catch(() => undefined);
    }
    if (this.pool && !this.isExternalPool) {
      await this.pool.end().catch(() => undefined);
    }
  }
}

