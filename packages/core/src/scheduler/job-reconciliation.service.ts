import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import pg from 'pg';
import { BusinessException, type AdminBackendPlugin } from '@stm/admin-common';
import {
  schemaSql,
  createSchemaIfNeeded,
  verifySchemaVersion,
  Scheduler,
  HandlerRegistry,
  PgTaskDefStore,
} from '@stm/pg-scheduler';
import { getPlatformJobMeta, platformComputeRepeat } from '@stm/pg-scheduler-nestjs';
export const SCHEDULER_RESTRICTED_POOL = Symbol('SCHEDULER_RESTRICTED_POOL');
export const IS_INTERNAL_SCHEDULER_POOL = Symbol('IS_INTERNAL_SCHEDULER_POOL');
import { resolveRestrictedPoolConfig } from '../database/db-pool-config.js';
import { PluginExtensionService } from '../database/plugin-extension.service.js';

export const ADMIN_SCHEDULER_TABLE_PREFIX = 'admin_sch_';

export const AUTHORITATIVE_SCHEDULER_TABLES = [
  'admin_sch_job',
  'admin_sch_deadletter_job',
  'admin_sch_state_history',
  'admin_sch_node',
  'admin_sch_config',
  'admin_sch_task_def',
  'admin_sch_schema',
];

export interface TaskDefRow {
  code: string;
  name?: string;
  cron_or_repeat?: string;
  app_module?: string;
  category?: string | null;
  priority?: number | null;
  enabled: boolean;
  handler_type: string;
  handler_cfg?: Record<string, any>;
  next_run_at?: string | null;
}

@Injectable()
export class JobReconciliationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JobReconciliationService.name);
  private readonly pool: pg.Pool;
  private readonly moduleRef?: ModuleRef;
  private readonly scheduler?: Scheduler;
  private readonly registry?: HandlerRegistry;
  private readonly pluginExtensionService?: PluginExtensionService;
  private readonly isInternalPool: boolean;

  constructor(
    @Optional() @Inject(SCHEDULER_RESTRICTED_POOL) pool?: pg.Pool,
    @Optional() moduleRef?: ModuleRef,
    @Optional() scheduler?: Scheduler,
    @Optional() registry?: HandlerRegistry,
    @Optional() pluginExtensionService?: PluginExtensionService,
    @Optional() @Inject(IS_INTERNAL_SCHEDULER_POOL) isInternalPool?: boolean,
  ) {
    this.pool =
      pool ||
      new pg.Pool(resolveRestrictedPoolConfig('app'));
    this.moduleRef = moduleRef;
    this.scheduler = scheduler;
    this.registry = registry;
    this.pluginExtensionService = pluginExtensionService;
    this.isInternalPool = isInternalPool !== undefined ? isInternalPool : !pool;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env['JEST_WORKER_ID']) return;

    // 1. 只读版本门控校验：强阻断检查，版本不匹配严禁运行
    await verifySchemaVersion(this.pool, {
      tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
    });

    // 2. 作业发现与真实元数据注册（基于 @PlatformJob 与 PluginExtensionService）
    const taskDefStore = new PgTaskDefStore(this.pool, { tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX });
    const activePlugins: AdminBackendPlugin[] = this.pluginExtensionService?.getPlugins() || [];
    const activePluginNames: string[] = activePlugins.map((p) => p.name);
    const activeHandlerCodes: string[] = [];

    for (const plugin of activePlugins) {
      if (plugin.jobs && Array.isArray(plugin.jobs)) {
        for (const jobToken of plugin.jobs) {
          const meta = getPlatformJobMeta(jobToken);
          const jobCode =
            meta?.code ||
            (typeof jobToken === 'function' ? jobToken.name : (jobToken?.code || jobToken?.type));

          let jobInstance: any;
          if (this.moduleRef) {
            try {
              jobInstance = this.moduleRef.get(jobToken, { strict: false });
            } catch {
              // ignore
            }
          }
          if (!jobInstance && typeof jobToken === 'function') {
            try {
              jobInstance = new (jobToken as any)();
            } catch {
              // ignore
            }
          }

          if (jobInstance && typeof jobInstance.execute === 'function') {
            const handler = {
              type: jobCode,
              execute: (ctx: any) => jobInstance.execute(ctx),
              afterExecute: jobInstance.afterExecute ? (ctx: any) => jobInstance.afterExecute(ctx) : undefined,
            };
            if (this.registry) {
              this.registry.register(handler, { allowOverride: true });
            }
            activeHandlerCodes.push(jobCode);

            // 任务定义初次幂等 seed，绝不覆盖管理员已在线修改的频率或启停状态
            if (meta?.cronOrRepeat) {
              await taskDefStore.ensureDefault({
                code: jobCode,
                cronOrRepeat: meta.cronOrRepeat,
                remark: meta.remark ?? null,
                category: meta.category ?? 'platform-maintenance',
                appModule: plugin.name,
                priority: meta.priority ?? 2,
                handlerType: jobCode,
                source: 'decorator',
              });
            }
          }
        }
      }
    }

    // 3. 启动对账屏障（对账失败抛出异常直接阻断启动，绝不吞没错误）
    const res = await this.reconcileDisabledPlugins(activePluginNames, activeHandlerCodes);
    this.logger.log(
      `[JobReconciliationService] 启动对账屏障完成: 停用任务 ${res.disabledTasks.length} 个, 恢复任务 ${res.restoredTasks.length} 个, 清理作业 ${res.purgedJobsCount} 个`,
    );

    // 4. 屏障前置条件全部通过后，调度器作为唯一启动责任方启动后台轮询 Worker
    if (this.scheduler) {
      await this.scheduler.start();
      this.logger.log(`[JobReconciliationService] 调度运行时 Worker 成功启动 (前缀: ${ADMIN_SCHEDULER_TABLE_PREFIX})`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.scheduler) {
      try {
        await this.scheduler.stop();
      } catch {}
    }
    if (this.isInternalPool) {
      try {
        await this.pool.end();
      } catch {}
    }
  }

  /**
   * 权威 7 表清单
   */
  public getAuthoritativeTables(): string[] {
    return [...AUTHORITATIVE_SCHEDULER_TABLES];
  }

  /**
   * 判定任务是否处于有效可调度状态
   * 铁律：enabled && !handler_cfg.plugin_missing && registry.has(code)
   */
  public isEffectiveRunnable(taskDef: TaskDefRow, registeredHandlers: Set<string>): boolean {
    const isMissing = Boolean(taskDef.handler_cfg?.plugin_missing);
    const hasHandler = registeredHandlers.has(taskDef.handler_type || taskDef.code);
    return Boolean(taskDef.enabled && !isMissing && hasHandler);
  }

  /**
   * 启动时对账屏障：在调度器 Worker 线程启动前执行
   * 1. 扫描所有 task_def；
   * 2. 若对应插件已停用或 handler 不在 registry 中：
   *    - 标记 handler_cfg.plugin_missing = true，清空 next_run_at；
   *    - 保留原有 enabled 与 cron_or_repeat 配置，绝不覆写管理员意图；
   *    - 彻底清除属于该任务的所有未执行作业（timer 周期作业、立即补跑作业、退避重试作业）；
   * 3. 若插件已重新启用：
   *    - 清除 plugin_missing 标记；
   *    - 若原本 enabled = true，重新计算排程并恢复；若原本 enabled = false，保持禁用绝不意外自启。
   */
  public async reconcileDisabledPlugins(
    activePluginNames: string[],
    activeHandlerTypes: string[],
  ): Promise<{ disabledTasks: string[]; restoredTasks: string[]; purgedJobsCount: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 检查 admin_sch_task_def 是否存在
      const tableCheck = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_name = 'admin_sch_task_def' LIMIT 1`,
      );
      if (!tableCheck.rowCount || tableCheck.rowCount === 0) {
        await client.query('COMMIT');
        return { disabledTasks: [], restoredTasks: [], purgedJobsCount: 0 };
      }

      const { rows: taskDefs } = await client.query<TaskDefRow>(
        `SELECT code, app_module, category, priority, enabled, handler_type, handler_cfg, cron_or_repeat, next_run_at FROM admin_sch_task_def`,
      );

      const activePluginsSet = new Set(activePluginNames);
      const activeHandlersSet = new Set(activeHandlerTypes);

      const disabledTasks: string[] = [];
      const restoredTasks: string[] = [];
      let totalPurgedJobs = 0;

      for (const task of taskDefs) {
        const res = await this.reconcileTaskRecord(client, task, activePluginsSet, activeHandlersSet);
        if (res.disabled) disabledTasks.push(task.code);
        if (res.restored) restoredTasks.push(task.code);
        totalPurgedJobs += res.purgedJobs;
      }

      await client.query('COMMIT');
      return { disabledTasks, restoredTasks, purgedJobsCount: totalPurgedJobs };
    } catch (err) {
      await client.query('ROLLBACK');
      this.logger.error('[JobReconciliationService] Reconciliation error:', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 单任务在线对账（频率调整、启停切换或恢复默认时触发）
   * 严格复用微内核的持锁、退避与插件缺失处理规则，保证单责任方对账
   */
  public async reconcileSingleTask(taskCode: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<TaskDefRow>(
        `SELECT code, app_module, category, priority, enabled, handler_type, handler_cfg, cron_or_repeat, next_run_at
         FROM admin_sch_task_def
         WHERE code = $1
         FOR UPDATE`,
        [taskCode],
      );
      if (rows.length === 0) {
        await client.query('COMMIT');
        return;
      }
      const activePlugins: AdminBackendPlugin[] = this.pluginExtensionService?.getPlugins() || [];
      const activePluginNames = new Set(activePlugins.map((p) => p.name));
      const activeHandlers = new Set<string>(
        this.registry && typeof (this.registry as any).types === 'function'
          ? (this.registry as any).types()
          : [],
      );
      await this.reconcileTaskRecord(client, rows[0], activePluginNames, activeHandlers);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 核心任务对账实体处理（启动与在线变更完全统一复用）
   */
  private async reconcileTaskRecord(
    client: pg.PoolClient,
    task: TaskDefRow,
    activePluginsSet: Set<string>,
    activeHandlersSet: Set<string>,
  ): Promise<{ disabled: boolean; restored: boolean; purgedJobs: number }> {
    const handlerKey = task.handler_type || task.code;
    const isPluginActive = task.app_module ? activePluginsSet.has(task.app_module) : true;
    const isHandlerActive = activeHandlersSet.has(handlerKey);

    if (!isPluginActive || !isHandlerActive) {
      // 标记插件缺失，停用排程
      await client.query(
        `UPDATE admin_sch_task_def
         SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) || '{"plugin_missing": true}'::jsonb,
             next_run_at = NULL
         WHERE code = $1`,
        [task.code],
      );

      // 清除非 LOCKED 状态作业（保留正处于 LOCKED 状态的作业待其自然完成，杜绝破坏并发执行）
      const delRes = await client.query(
        `DELETE FROM admin_sch_job WHERE handler_type = $1 AND status != 'LOCKED'`,
        [handlerKey],
      );
      const purgedJobs = delRes.rowCount || 0;

      // 对已停用插件遗留的持锁作业，设置取消与禁止重排标记，堵死过期复活路
      await client.query(
        `UPDATE admin_sch_job
         SET cancel_requested = true,
             cancel_reason = 'PLUGIN_DISABLED_OR_HANDLER_MISSING',
             repeat = NULL
         WHERE handler_type = $1 AND status = 'LOCKED'`,
        [handlerKey],
      );
      return { disabled: true, restored: false, purgedJobs };
    } else {
      // 插件有效
      const wasMissing = Boolean(task.handler_cfg?.plugin_missing);

      if (task.enabled && task.cron_or_repeat) {
        const nextRepeat = platformComputeRepeat(task.cron_or_repeat, new Date());
        const defaultJobId = `taskdef:${task.code}`;

        if (!nextRepeat || !nextRepeat.time) {
          this.logger.warn(
            `[JobReconciliationService] 任务 ${task.code} 频率表达式 "${task.cron_or_repeat}" 非法，无法计算下次触发时间，暂停该任务并安全清退待执行周期作业`,
          );
          // 清空定义表下次执行时间
          await client.query(
            `UPDATE admin_sch_task_def
             SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) - 'plugin_missing',
                 next_run_at = NULL
             WHERE code = $1`,
            [task.code],
          );
          // 安全清退已有待执行周期作业（排除持锁作业，杜绝启动后 Worker 领件执行非法频率遗留作业）
          const delRes = await client.query(
            `DELETE FROM admin_sch_job
             WHERE handler_type = $1
               AND is_timer = true
               AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
               AND status != 'LOCKED'`,
            [handlerKey, task.code, defaultJobId],
          );
          // 若存在持锁作业，打上取消标记并清空 repeat，禁止重排复活
          await client.query(
            `UPDATE admin_sch_job
             SET cancel_requested = true,
                 cancel_reason = 'INVALID_REPEAT_EXPRESSION',
                 repeat = NULL
             WHERE handler_type = $1
               AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
               AND status = 'LOCKED'`,
            [handlerKey, task.code, defaultJobId],
          );
          return { disabled: false, restored: wasMissing, purgedJobs: delRes.rowCount || 0 };
        }
        const nextRunIso = nextRepeat.time.toISOString();

        await client.query(
          `UPDATE admin_sch_task_def
           SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) - 'plugin_missing',
               next_run_at = $1
           WHERE code = $2`,
          [nextRunIso, task.code],
        );

        // 调度实体装配：按稳定的任务归属 (handler_cfg->>'__taskCode' 或固定 ID taskdef:${task.code}) 识别现存周期链
        // 1. 彻底清理属于该任务的历史已取消 (cancel_requested = true) 作业，严禁作为有效周期链复用
        await client.query(
          `DELETE FROM admin_sch_job
           WHERE handler_type = $1
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND cancel_requested = true`,
          [handlerKey, task.code, defaultJobId],
        );

        // 2. 查询现存未取消的周期链作业
        const { rows: existingJobs } = await client.query(
          `SELECT id, status, waiting_reason, retries, lock_until, due_time, repeat
           FROM admin_sch_job
           WHERE handler_type = $1
             AND is_timer = true
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND cancel_requested = false
           ORDER BY
             CASE
               WHEN status = 'LOCKED' AND lock_until > now() THEN 1
               WHEN waiting_reason = 'RETRY_BACKOFF' THEN 2
               WHEN status = 'READY' THEN 3
               ELSE 4
             END,
             created_at DESC
           FOR UPDATE`,
          [handlerKey, task.code, defaultJobId],
        );

        let purged = 0;
        if (existingJobs.length > 0) {
          // 选取现存周期链中最高优先级的活跃作业（优先未过期 LOCKED > RETRY_BACKOFF > READY）
          const activeJob = existingJobs[0];
          const isLocked =
            activeJob.status === 'LOCKED' &&
            activeJob.lock_until &&
            new Date(activeJob.lock_until) > new Date();
          const isBackoff = activeJob.waiting_reason === 'RETRY_BACKOFF';

          if (isLocked || isBackoff) {
            // 持锁运行中（其他节点或换 ID 后的执行链）或失败退避重试中：
            // 严格保留其执行状态、status、due_time 与 retries 重试预算，禁止另建固定 ID 导致双链！
            await client.query(
              `UPDATE admin_sch_job
               SET repeat = $1,
                   priority = $2,
                   category = $3,
                   cancel_requested = false,
                   cancel_reason = NULL,
                   handler_cfg = coalesce(handler_cfg, '{}'::jsonb) || $4::jsonb
               WHERE id = $5`,
              [
                task.cron_or_repeat,
                task.priority ?? 2,
                task.category ?? null,
                JSON.stringify({ __taskCode: task.code, __cronOrRepeat: task.cron_or_repeat }),
                activeJob.id,
              ],
            );
          } else {
            // 现存周期作业（包含锁已过期的作业）：原地恢复为干净可领取的 READY 状态，清理锁与取消标记
            await client.query(
              `UPDATE admin_sch_job
               SET repeat = $1,
                   due_time = $2,
                   handler_type = $3,
                   handler_cfg = $4,
                   status = 'READY',
                   is_timer = true,
                   cancel_requested = false,
                   cancel_reason = NULL,
                   lock_owner = NULL,
                   lock_token = NULL,
                   lock_until = NULL,
                   locked_at = NULL,
                   heartbeat_at = NULL,
                   priority = $5,
                   category = $6,
                   app_module = $7
               WHERE id = $8`,
              [
                task.cron_or_repeat,
                nextRunIso,
                handlerKey,
                JSON.stringify({ __taskCode: task.code, __cronOrRepeat: task.cron_or_repeat }),
                task.priority ?? 2,
                task.category ?? null,
                task.app_module || null,
                activeJob.id,
              ],
            );
          }

          // 清理属于该任务但多余的孤儿 timer（排除 activeJob，且严格排除持锁或退避作业）
          if (existingJobs.length > 1) {
            const delRes = await client.query(
              `DELETE FROM admin_sch_job
               WHERE handler_type = $1
                 AND is_timer = true
                 AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
                 AND id != $4
                 AND status != 'LOCKED'
                 AND coalesce(waiting_reason, '') != 'RETRY_BACKOFF'`,
              [handlerKey, task.code, defaultJobId, activeJob.id],
            );
            purged = delRes.rowCount!;
          }
        } else {
          // 现存周期链严格不存在任何作业：使用确定性固定 ID 初始化首条周期作业
          await client.query(
            `INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, category, app_module, cancel_requested)
             VALUES ($1, $2, $3, 'READY', true, $4, $5, $6, $7, $8, false)
             ON CONFLICT (id) DO UPDATE SET
               repeat = EXCLUDED.repeat,
               priority = EXCLUDED.priority,
               category = EXCLUDED.category,
               app_module = EXCLUDED.app_module,
               cancel_requested = false,
               cancel_reason = NULL,
               due_time = CASE
                 WHEN (admin_sch_job.status = 'LOCKED' AND admin_sch_job.lock_until > now()) OR admin_sch_job.waiting_reason = 'RETRY_BACKOFF' THEN admin_sch_job.due_time
                 ELSE EXCLUDED.due_time
               END,
               status = CASE
                 WHEN admin_sch_job.status = 'LOCKED' AND admin_sch_job.lock_until > now() THEN admin_sch_job.status
                 ELSE 'READY'
               END`,
            [
              defaultJobId,
              handlerKey,
              JSON.stringify({ __taskCode: task.code, __cronOrRepeat: task.cron_or_repeat }),
              nextRunIso,
              task.cron_or_repeat,
              task.priority ?? 2,
              task.category ?? null,
              task.app_module || null,
            ],
          );
        }
        return { disabled: false, restored: wasMissing, purgedJobs: purged };
      } else {
        // 若原本已被禁用，清理属于该任务的非锁定定时作业，严格保持管理员禁用意图
        const delRes = await client.query(
          `DELETE FROM admin_sch_job
           WHERE handler_type = $1
             AND is_timer = true
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND status != 'LOCKED'`,
          [handlerKey, task.code, `taskdef:${task.code}`],
        );
        // 对遗留的持锁作业打上取消标记并清空 repeat，堵死过期复活路
        await client.query(
          `UPDATE admin_sch_job
           SET cancel_requested = true,
               cancel_reason = 'TASK_DISABLED_BY_ADMIN',
               repeat = NULL
           WHERE handler_type = $1
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND status = 'LOCKED'`,
          [handlerKey, task.code, `taskdef:${task.code}`],
        );
        await client.query(
          `UPDATE admin_sch_task_def
           SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) - 'plugin_missing',
               next_run_at = NULL
           WHERE code = $1`,
          [task.code],
        );
        return { disabled: false, restored: wasMissing, purgedJobs: delRes.rowCount || 0 };
      }
    }
  }

  /**
   * 手动立即补跑守护
   */
  public async runNow(
    code: string,
    activePluginNames: string[],
    registeredHandlers: Set<string>,
  ): Promise<{ jobId: string }> {
    const { rows } = await this.pool.query<TaskDefRow>(
      `SELECT code, app_module, enabled, handler_type, handler_cfg, next_run_at FROM admin_sch_task_def WHERE code = $1`,
      [code],
    );

    if (rows.length === 0) {
      throw new BusinessException('TASK_NOT_FOUND', `调度任务未定义: ${code}`, 404);
    }

    const task = rows[0];
    const isPluginActive = task.app_module ? activePluginNames.includes(task.app_module) : true;

    if (!isPluginActive || !this.isEffectiveRunnable(task, registeredHandlers)) {
      throw new BusinessException('PLUGIN_DISABLED_OR_HANDLER_MISSING', `插件已停用或作业处理器未注册: ${code}`, 400);
    }

    // 写入立即作业
    const jobId = `runNow_${code}_${Date.now()}`;
    await this.pool.query(
      `INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, priority)
       VALUES ($1, $2, 'READY', false, now(), 0)`,
      [jobId, task.handler_type || task.code],
    );

    return { jobId };
  }

  /**
   * 部署权威 7 表结构（复用 @stm/pg-scheduler 生产权威 DDL 与版本号初始化）并向受限运行账号精确赋权
   */
  public static async installAuthoritativeSchema(
    clientOrPool: pg.PoolClient | pg.Pool,
    options: { runtimeRole?: string } = {},
  ): Promise<void> {
    const runtimeRole = options.runtimeRole || process.env.DB_APP_USER || process.env.DB_RUNTIME_USER || 'admin2_app_user';

    // 1. 调用 pg-scheduler 官方安装器完成 7 表结构与版本号写入
    await createSchemaIfNeeded(clientOrPool, {
      tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
    });

    // 2. 授权受限运行账号（SELECT, INSERT, UPDATE, DELETE）
    for (const table of AUTHORITATIVE_SCHEDULER_TABLES) {
      await clientOrPool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "${table}" TO "${runtimeRole}";`,
      );
    }

    // 3. 授权调度序列（如有）
    const seqs = await clientOrPool.query(
      `SELECT sequence_name FROM information_schema.sequences WHERE sequence_name LIKE '${ADMIN_SCHEDULER_TABLE_PREFIX}%'`,
    );
    for (const row of seqs.rows) {
      await clientOrPool.query(
        `GRANT USAGE, SELECT ON SEQUENCE "${row.sequence_name}" TO "${runtimeRole}";`,
      );
    }
  }
}
