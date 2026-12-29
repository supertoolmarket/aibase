// ─────────────────────────────────────────────────────────────────────────────
// pg-scheduler-nest.service.ts — @supertoolmarket/pg-scheduler 的 NestJS 装配服务
//
// 消费 pg-scheduler 公开 API（Scheduler / PgStorage / PgTaskDefStore / createSchemaIfNeeded），
// 默认用独立表前缀 `platsch_` 与引擎 `pgsch_` 调度域物理隔离（N1 表前缀能力，同库共存）。
// 职责：
//   · 扫描全应用 @PlatformJob provider（DiscoveryService）→ 幂等 seed 任务定义表 + 注册 handler
//   · 按定义表调度周期任务（每个 def 一个固定 id 的 timer job），频率/启停在线可调、reconcile 生效
//   · 包装 handler 记录上次执行时间/结果/错误/下次执行时间（task_def）
//   · 提供列表/详情/改设置/恢复默认/补跑/监控 的编程入口（供宿主 controller）
// 多实例互斥与幂等由 pg-scheduler 机制（SKIP LOCKED 取件）保证，无需各任务自抢 advisory lock。
// 本服务不内置鉴权——宿主在自己的 controller 上挂 Guard/权限点。
// ─────────────────────────────────────────────────────────────────────────────
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Pool } from 'pg';
import {
  Scheduler,
  PgStorage,
  PgTaskDefStore,
  HandlerRegistry,
  assertTablePrefix,
  defaultJobNotifyChannel,
  createSchemaIfNeeded,
  verifySchemaVersion,
  computeNextJobRun,
  type IJobHandler,
  type JobHandlerRegistry,
  type TaskDefinition,
  type TaskSettingsPatch,
  type SchedulerMonitor,
  type JobExecutionObserver,
  type Job,
} from '@supertoolmarket/pg-scheduler';
import { getPlatformJobMeta, type PlatformJobMeta } from './decorators/platform-job.decorator';
import { platformComputeRepeat, isValidRepeat, previewRuns } from './repeat';
import {
  PG_SCHEDULER_NEST_OPTIONS,
  DEFAULT_TABLE_PREFIX,
  DEFAULT_CATEGORY,
  DEFAULT_APP_MODULE,
  type PgSchedulerNestModuleOptions,
} from './options';

/** 定时任务在 platsch_job 中的固定 id（每个定义一个）。 */
export function taskJobId(code: string): string {
  return `taskdef:${code}`;
}

function parseConn(databaseUrl: string): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  const u = new URL(databaseUrl);
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  };
}

function resolveConnection(options: PgSchedulerNestModuleOptions): {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl?: boolean | any;
  schema?: string;
} {
  if (options.db) {
    // 严格遵循 Worker 连接同款解析规则：优先使用显式提供值，缺省字段回退至标准 PG 环境变量，绝不静默回退超管角色
    return {
      host: options.db.host ?? process.env['PGHOST'],
      port: options.db.port ?? (process.env['PGPORT'] ? Number(process.env['PGPORT']) : undefined),
      user: options.db.user ?? process.env['PGUSER'],
      password: options.db.password ?? process.env['PGPASSWORD'],
      database: options.db.database ?? process.env['PGDATABASE'],
      ssl: options.db.ssl,
      schema: options.db.schema,
    };
  }
  const url = options.databaseUrl ?? process.env['DATABASE_URL'];
  if (!url) {
    throw new Error(
      '[pg-scheduler-nestjs] 缺少数据库连接：请在模块选项传 databaseUrl/db，或设 process.env.DATABASE_URL',
    );
  }
  return parseConn(url);
}

@Injectable()
export class PgSchedulerNestService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PgSchedulerNestService.name);
  private readonly discovery: DiscoveryService;
  private readonly options: PgSchedulerNestModuleOptions;

  private pool: Pool | null = null;
  private scheduler: Scheduler | null = null;
  private store: PgTaskDefStore | null = null;
  /** 独立模式自建；外部复用模式（方式甲）替换为宿主同域注册表。 */
  private registry: JobHandlerRegistry = new HandlerRegistry();
  /** 外部复用模式：不自建调度（宿主负责启停）。 */
  private externalMode = false;
  /** code → 声明元数据（seed 后的默认口径）。 */
  private readonly declared = new Map<string, PlatformJobMeta>();
  private removeObserver: (() => void) | null = null;
  private readonly executionStarts = new Map<string, number>();
  /** 任务执行前捕获的不可变元数据快照（任务标识、是否手动补跑、原计划频率规则），彻底杜绝处理器原地修改干扰 */
  private readonly jobMetaSnapshots = new Map<
    string,
    { taskCode: string; isManual: boolean; scheduledRepeat?: string }
  >();

  /** 实际表前缀（模块选项覆盖默认 platsch_）。 */
  readonly tablePrefix: string;
  private readonly defaultCategory: string;
  private readonly appModule: string;

  constructor(
    discovery: DiscoveryService,
    @Inject(PG_SCHEDULER_NEST_OPTIONS) options: PgSchedulerNestModuleOptions,
  ) {
    this.discovery = discovery;
    this.options = options;
    this.tablePrefix = assertTablePrefix(options.tablePrefix ?? DEFAULT_TABLE_PREFIX);
    this.defaultCategory = options.defaultCategory ?? DEFAULT_CATEGORY;
    this.appModule = options.appModule ?? DEFAULT_APP_MODULE;
  }

  private requireStore(): PgTaskDefStore {
    if (!this.store) throw new Error('PgSchedulerNestService 未初始化');
    return this.store;
  }
  private requireScheduler(): Scheduler {
    if (!this.scheduler) throw new Error('PgSchedulerNestService 未初始化');
    return this.scheduler;
  }

  /**
   * 外部复用（方式甲）：在宿主调度 start 之前把平台 handler 注册进宿主同域 registry + seed 定义。
   * 引擎 Scheduler 的 start 已延至 onApplicationBootstrap（JobSchedulerService 同改），
   * 故本 onModuleInit（拓扑早于引擎 JobModule? 依依赖被拉实例化，register 只依赖 registry/store，均可用）
   * 完成后引擎才排空，避免遗留到期平台 timer 以「未注册 handler」执行进死信。
   */
  async onModuleInit(): Promise<void> {
    if (!this.options.external) return;
    const ext = this.options.external;
    this.externalMode = true;
    this.store = ext.store;
    this.registry = ext.registry;
    await this.discoverAndSeed();
  }

  async onApplicationBootstrap(): Promise<void> {
    // ── 方式甲（外部复用）：平台任务并入宿主同一调度域，单 Scheduler 实例 ──
    if (this.options.external) {
      const ext = this.options.external;
      // 宿主 Scheduler 此时已装配（引擎 onModuleInit），reconcile 前取值
      this.scheduler = typeof ext.scheduler === 'function' ? ext.scheduler() : ext.scheduler;
      this.removeObserver = this.requireScheduler().addObserver(this.createJobObserver());
      // 仅在未配置 skipReconciliation 时对账周期任务（宿主由唯一责任方如 JobReconciliationService 负责启动对账）
      if (!ext.skipReconciliation) {
        await this.reconcileAll();
      }
      this.logger.log(
        `平台任务调度已接入（复用宿主 Scheduler，单调度域，${this.declared.size} 个任务）`,
      );
      return;
    }

    const conn = resolveConnection(this.options);

    this.pool = new Pool({ ...conn });
    if (conn.schema) {
      const safeSchema = conn.schema.replace(/"/g, '""');
      if (this.options.skipSchemaCreation) {
        // 受限账号只读校验模式：目标 Schema 必须已由特权账号预先创建且当前账号具备 USAGE 权限
        const checkClient = await this.pool.connect();
        try {
          const schemaRes = await checkClient.query(
            'SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1',
            [conn.schema]
          );
          if (schemaRes.rows.length === 0) {
            throw new Error(`[pg-scheduler] 目标 Schema "${conn.schema}" 不存在或无访问权限`);
          }
          const privRes = await checkClient.query(
            'SELECT has_schema_privilege(current_user, $1, \'USAGE\') AS has_usage',
            [conn.schema]
          );
          if (!privRes.rows[0]?.has_usage) {
            throw new Error(`[pg-scheduler] 当前账号对目标 Schema "${conn.schema}" 无 USAGE 权限`);
          }
        } finally {
          checkClient.release();
        }
      } else {
        // 自动安装模式：具备建表特权，先确保目标 Schema 存在
        await this.pool.query(`CREATE SCHEMA IF NOT EXISTS "${safeSchema}"`);
      }

      this.pool.on('connect', (client) => {
        // 严格仅设置 "${safeSchema}"，绝不拼接 public，防止降级到 public 混用作业域；设置失败主动报错
        client.query(`SET search_path TO "${safeSchema}"`).catch((err) => {
          this.logger.error(`设置新连接 search_path 失败: ${err.message}`);
          client.emit('error', err);
        });
      });
      // 切换主 search_path（仅当前 schema，不带 public）
      await this.pool.query(`SET search_path TO "${safeSchema}"`);
    }

    if (!this.options.skipSchemaCreation) {
      await createSchemaIfNeeded(this.pool, { tablePrefix: this.tablePrefix, schema: conn.schema });
    } else {
      // 严格以只读方式校验调度版本表与定义表是否存在且版本匹配，避免受限账号运行期崩溃
      await verifySchemaVersion(this.pool, { tablePrefix: this.tablePrefix, schema: conn.schema });
    }
    this.store = new PgTaskDefStore(this.pool, { tablePrefix: this.tablePrefix });

    // 1) 扫描 @PlatformJob provider → 注册 handler + seed 定义
    await this.discoverAndSeed();

    // 2) 装配调度器（独立前缀 + cron/ISO computeRepeat）
    const channel = defaultJobNotifyChannel(this.tablePrefix);
    const storage = new PgStorage(this.pool, { tablePrefix: this.tablePrefix, channel });
    this.scheduler = new Scheduler({
      storage,
      registry: this.registry,
      computeRepeat: platformComputeRepeat,
      signalSource: { ...conn, application_name: `stm-${this.tablePrefix.replace(/_$/, '')}-sched` },
      config: {
        channel,
        heartbeatMs: 0,
        lockDurationMs: 5 * 60 * 1000,
        bootstrapPollMs: 30_000,
        timerPollMs: 10_000,
        nodeHeartbeatMs: 60_000,
        backoffBaseSeconds: 10,
        ...this.options.config,
      },
    });

    this.removeObserver = this.requireScheduler().addObserver(this.createJobObserver());

    // 3) 按定义表对账周期任务（删旧建新，幂等）
    await this.reconcileAll();

    // 测试进程不启后台轮询（与引擎一致）
    if (process.env['JEST_WORKER_ID']) return;

    await this.scheduler.start();
    this.logger.log(
      `平台任务调度已启动（pg-scheduler，前缀 ${this.tablePrefix}，${this.declared.size} 个任务）`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.removeObserver) {
      this.removeObserver();
      this.removeObserver = null;
    }
    // 外部复用模式：Scheduler/连接池归宿主，装配器只清自建引用
    if (this.externalMode) {
      this.scheduler = null;
      this.store = null;
      return;
    }
    if (this.scheduler) {
      await this.scheduler.stop().catch(() => undefined);
      this.scheduler = null;
    }
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
      this.pool = null;
    }
  }

  // ── 发现 + seed ────────────────────────────────────────────────────
  private async discoverAndSeed(): Promise<void> {
    const store = this.requireStore();
    const wrappers = this.discovery.getProviders();
    for (const w of wrappers) {
      const instance = w.instance as (IJobHandler & Record<string, unknown>) | undefined;
      if (!instance || typeof instance !== 'object') continue;
      const meta = (w.metatype ? getPlatformJobMeta(w.metatype) : undefined) ?? getPlatformJobMeta(instance.constructor);
      if (!meta) continue;
      if (typeof instance.execute !== 'function') {
        this.logger.warn(`@PlatformJob ${meta.code} 所在类未实现 IJobHandler.execute，跳过`);
        continue;
      }
      if (this.declared.has(meta.code)) {
        this.logger.warn(`@PlatformJob code 重复：${meta.code}，跳过后者`);
        continue;
      }
      this.declared.set(meta.code, meta);
      this.registry.register(this.wrapHandler(meta, instance));
      await store.ensureDefault({
        code: meta.code,
        cronOrRepeat: meta.cronOrRepeat,
        enabled: meta.enabled,
        remark: meta.remark ?? null,
        category: meta.category ?? this.defaultCategory,
        appModule: this.appModule,
        priority: meta.priority ?? 2,
        handlerType: meta.code,
        source: 'decorator',
      });
    }
  }

  /** 包装 handler：保留类型映射与透传 execute / afterExecute 回调，调度状态与耗时统一由执行器 Observer 写回。 */
  private wrapHandler(meta: PlatformJobMeta, inst: IJobHandler): IJobHandler {
    return {
      type: meta.code,
      execute: (ctx) => inst.execute(ctx),
      afterExecute: inst.afterExecute ? (ctx) => inst.afterExecute!(ctx) : undefined,
    };
  }

  /** 创建平台任务专用执行观测器：由 pg-scheduler 执行器作为单真源统一回调，写回运行结果与权威下次执行时间。 */
  private createJobObserver(): JobExecutionObserver {
    const store = this.requireStore();

    return {
      observe: async (job: Job, execute: () => Promise<void>) => {
        const taskCode = (job.handlerCfg as any)?.__taskCode ?? (this.declared.has(job.handlerType) ? job.handlerType : null);
        if (!taskCode) {
          // 非平台任务，直接透传执行
          await execute();
          return;
        }
        this.executionStarts.set(job.id, Date.now());
        // 在执行前提取调度元数据快照，防止处理器在 execute/afterExecute 内部篡改
        this.jobMetaSnapshots.set(job.id, {
          taskCode,
          isManual: Boolean((job.handlerCfg as any)?.__manual),
          scheduledRepeat: (job.handlerCfg as any)?.__cronOrRepeat as string | undefined,
        });
        try {
          await execute();
        } finally {
          this.executionStarts.delete(job.id);
          this.jobMetaSnapshots.delete(job.id);
        }
      },

      recordError: async (jobId: string, message: string, job?: Job) => {
        if (!job) return;
        const meta = this.jobMetaSnapshots.get(jobId);
        const taskCode = meta?.taskCode ?? (job.handlerCfg as any)?.__taskCode ?? (this.declared.has(job.handlerType) ? job.handlerType : null);
        if (!taskCode) return;
        const started = this.executionStarts.get(jobId) ?? Date.now();
        const durationMs = Date.now() - started;

        await store
          .recordRun(taskCode, {
            result: 'failed',
            error: message,
            durationMs,
            nextRunAt: undefined, // 失败不改变原有下次执行时间
          })
          .catch((err) => {
            this.logger.warn(`记录任务 ${taskCode} 失败状态失败: ${(err as Error).message}`);
          });
      },

      onJobCompleted: async (job: Job, outcome: 'COMPLETED' | 'INVALIDATED', nextRunAt: Date | null) => {
        const meta = this.jobMetaSnapshots.get(job.id);
        const taskCode = meta?.taskCode ?? (job.handlerCfg as any)?.__taskCode ?? (this.declared.has(job.handlerType) ? job.handlerType : null);
        if (!taskCode) return;
        const started = this.executionStarts.get(job.id) ?? Date.now();
        const durationMs = Date.now() - started;
        const isManual = meta ? meta.isManual : Boolean((job.handlerCfg as any)?.__manual);
        const scheduledRepeat = meta ? meta.scheduledRepeat : ((job.handlerCfg as any)?.__cronOrRepeat as string | undefined);

        await store
          .recordRun(taskCode, {
            result: outcome === 'INVALIDATED' ? 'invalidated' : 'success',
            durationMs,
            nextRunAt: isManual ? undefined : nextRunAt,
            expectedCronOrRepeat: isManual ? undefined : scheduledRepeat,
          })
          .catch((err) => {
            this.logger.warn(`记录任务 ${taskCode} 运行结果失败: ${(err as Error).message}`);
          });
      },

      onJobDeferred: async (job: Job, reason: string) => {
        const meta = this.jobMetaSnapshots.get(job.id);
        const taskCode = meta?.taskCode ?? (job.handlerCfg as any)?.__taskCode ?? (this.declared.has(job.handlerType) ? job.handlerType : null);
        if (!taskCode) return;
        const started = this.executionStarts.get(job.id) ?? Date.now();
        const durationMs = Date.now() - started;
        const isManual = meta ? meta.isManual : Boolean((job.handlerCfg as any)?.__manual);
        const scheduledRepeat = meta ? meta.scheduledRepeat : ((job.handlerCfg as any)?.__cronOrRepeat as string | undefined);

        await store
          .recordRun(taskCode, {
            result: 'deferred',
            durationMs,
            nextRunAt: isManual ? undefined : null, // 手动补跑传入 undefined 保留周期计划；周期任务传入 null 原子清空
            expectedCronOrRepeat: isManual ? undefined : scheduledRepeat, // CAS 防护：若运行期间管理员在线改了频率，严禁旧延后清空新对账时间
          })
          .catch((err) => {
            this.logger.warn(`记录任务 ${taskCode} 延后状态失败: ${(err as Error).message}`);
          });
      },
    };
  }

  // ── 对账周期任务 ───────────────────────────────────────────────────
  private async reconcileAll(): Promise<void> {
    const defs = await this.requireStore().list();
    for (const def of defs) {
      await this.reconcileDef(def).catch((err) =>
        this.logger.warn(`对账任务 ${def.code} 失败：${(err as Error).message}`),
      );
    }
  }

  /**
   * 删除该定义现存的周期 timer job，若启用则按当前频率重新排程。
   * Do not delete only fixed id `taskdef:<code>`: repeating jobs rotate to a new id each cycle,
   *    见 pg-scheduler storage.completeJob），固定 id 只活到首次执行；历次执行留下的 UUID job
   *    只按 id 删将永不回收 → 每次重启 reconcile 净增一条，pgsch_job 无限堆积（平台任务重复执行）。
   * 这里按 handlerType + timerOnly 全量清理该定义归属的周期 timer（补跑的立即 job 是
   * is_timer=false 不受影响；def.handlerType 唯一映射本定义，不会误删其它任务）。
   */
  private async reconcileDef(def: TaskDefinition): Promise<void> {
    if (this.options.external?.reconcileDef) {
      await this.options.external.reconcileDef(def);
      return;
    }
    const sched = this.requireScheduler();
    const store = this.requireStore();
    await sched.deleteJobs({ handlerTypes: [def.handlerType], timerOnly: true });
    if (!def.enabled) {
      await store.setNextRunAt(def.code, null);
      return;
    }
    const jobId = taskJobId(def.code); // 重建用固定 id（下次 reconcile 先删净再建，保证全库仅 1 条）
    const next = platformComputeRepeat(def.cronOrRepeat, new Date());
    if (!next) {
      this.logger.warn(`任务 ${def.code} 频率无法解析：${def.cronOrRepeat}`);
      await store.setNextRunAt(def.code, null);
      return;
    }
    await sched.schedule({
      id: jobId,
      handlerType: def.handlerType,
      handlerCfg: { __taskCode: def.code, __cronOrRepeat: def.cronOrRepeat },
      dueTime: next.time,
      repeat: def.cronOrRepeat,
      priority: def.priority,
      category: def.category,
      appModule: this.appModule,
    });
    await store.setNextRunAt(def.code, next.time);
  }

  // ── 宿主 controller 编程入口 ───────────────────────────────────────
  /** 任务定义列表（含上次结果/下次执行/来源）+ 下次预览。 */
  async listDefinitions(): Promise<Array<TaskDefinition & { nextRuns: string[]; registered: boolean }>> {
    const defs = await this.requireStore().list();
    return defs.map((d) => ({
      ...d,
      registered: this.registry.has(d.handlerType),
      nextRuns: d.enabled ? previewRuns(d.cronOrRepeat, new Date(), 3).map((x) => x.toISOString()) : [],
    }));
  }

  async getDefinition(code: string): Promise<(TaskDefinition & { nextRuns: string[] }) | null> {
    const def = await this.requireStore().get(code);
    if (!def) return null;
    return {
      ...def,
      nextRuns: def.enabled ? previewRuns(def.cronOrRepeat, new Date(), 5).map((x) => x.toISOString()) : [],
    };
  }

  /** 在线调整频率/启停/备注/优先级 → 更新定义表并即时对账（不发版）。 */
  async updateDefinition(code: string, patch: TaskSettingsPatch): Promise<TaskDefinition | null> {
    if (patch.cronOrRepeat !== undefined && !isValidRepeat(patch.cronOrRepeat)) {
      throw new Error(`频率表达式无法解析：${patch.cronOrRepeat}`);
    }
    const updated = await this.requireStore().updateSettings(code, patch);
    if (updated) await this.reconcileDef(updated);
    return updated;
  }

  /** 恢复装饰器默认频率。 */
  async resetDefinition(code: string): Promise<TaskDefinition | null> {
    const updated = await this.requireStore().resetToDefault(code);
    if (updated) await this.reconcileDef(updated);
    return updated;
  }

  /** 立即补跑一次（一次性 job，不影响周期排程）。 */
  async runNow(code: string): Promise<{ jobId: string }> {
    const def = await this.requireStore().get(code);
    if (!def) throw new Error(`任务不存在：${code}`);
    if (!this.registry.has(def.handlerType)) throw new Error(`任务未注册 handler：${code}`);
    const res = await this.requireScheduler().enqueue({
      handlerType: def.handlerType,
      handlerCfg: { __taskCode: code, __manual: true },
      priority: def.priority,
      category: def.category,
      appModule: this.appModule,
    });
    return { jobId: res.job.id };
  }

  /** 已注册的 handler 类型清单。 */
  handlerTypes(): string[] {
    if (this.registry && typeof (this.registry as any).types === 'function') {
      return (this.registry as any).types();
    }
    return [...this.declared.keys()];
  }

  /** 调度域监控面（运行中/死信/节点）。 */
  monitor(): SchedulerMonitor {
    return this.requireScheduler().monitor();
  }

  /** 死信重入（补跑）。 */
  async reprocessDeadletter(id: string): Promise<void> {
    await this.requireScheduler().reprocessDeadletter(id);
  }
}
