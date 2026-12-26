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
import { BusinessException, type AdminBackendPlugin } from '@supertoolmarket/admin-common';
import {
  schemaSql,
  createSchemaIfNeeded,
  verifySchemaVersion,
  Scheduler,
  HandlerRegistry,
  PgTaskDefStore,
} from '@supertoolmarket/pg-scheduler';
import { getPlatformJobMeta, platformComputeRepeat } from '@supertoolmarket/pg-scheduler-nestjs';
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
    if (!pool) {
      this.pool.on('error', (err) => {
        console.error('[JobReconciliationService] Idle scheduler pool client error:', err?.message || err);
      });
    }
    this.moduleRef = moduleRef;
    this.scheduler = scheduler;
    this.registry = registry;
    this.pluginExtensionService = pluginExtensionService;
    this.isInternalPool = isInternalPool !== undefined ? isInternalPool : !pool;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env['JEST_WORKER_ID']) return;

    await verifySchemaVersion(this.pool, {
      tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
    });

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

            if (meta?.cronOrRepeat) {
              await taskDefStore.ensureDefault({
                code: jobCode,
                cronOrRepeat: meta.cronOrRepeat,
                enabled: meta.enabled,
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

    const res = await this.reconcileDisabledPlugins(activePluginNames, activeHandlerCodes);
    this.logger.log(
      `[JobReconciliationService] 启动对账屏障完成: 停用任务 ${res.disabledTasks.length} 个, 恢复任务 ${res.restoredTasks.length} 个, 清理作业 ${res.purgedJobsCount} 个`,
    );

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

  public getAuthoritativeTables(): string[] {
    return [...AUTHORITATIVE_SCHEDULER_TABLES];
  }

  public isEffectiveRunnable(taskDef: TaskDefRow, registeredHandlers: Set<string>): boolean {
    const isMissing = Boolean(taskDef.handler_cfg?.plugin_missing);
    const hasHandler = registeredHandlers.has(taskDef.handler_type || taskDef.code);
    return Boolean(taskDef.enabled && !isMissing && hasHandler);
  }

  public async reconcileDisabledPlugins(
    activePluginNames: string[],
    activeHandlerTypes: string[],
  ): Promise<{ disabledTasks: string[]; restoredTasks: string[]; purgedJobsCount: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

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
      await client.query(
        `UPDATE admin_sch_task_def
         SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) || '{"plugin_missing": true}'::jsonb,
             next_run_at = NULL
         WHERE code = $1`,
        [task.code],
      );

      const delRes = await client.query(
        `DELETE FROM admin_sch_job WHERE handler_type = $1 AND status != 'LOCKED'`,
        [handlerKey],
      );
      const purgedJobs = delRes.rowCount || 0;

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
      const wasMissing = Boolean(task.handler_cfg?.plugin_missing);

      if (task.enabled && task.cron_or_repeat) {
        const nextRepeat = platformComputeRepeat(task.cron_or_repeat, new Date());
        const defaultJobId = `taskdef:${task.code}`;

        if (!nextRepeat || !nextRepeat.time) {
          this.logger.warn(
            `[JobReconciliationService] 任务 ${task.code} 频率表达式 "${task.cron_or_repeat}" 非法，无法计算下次触发时间，暂停该任务并安全清退待执行周期作业`,
          );
          await client.query(
            `UPDATE admin_sch_task_def
             SET handler_cfg = coalesce(handler_cfg, '{}'::jsonb) - 'plugin_missing',
                 next_run_at = NULL
             WHERE code = $1`,
            [task.code],
          );
          const delRes = await client.query(
            `DELETE FROM admin_sch_job
             WHERE handler_type = $1
               AND is_timer = true
               AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
               AND status != 'LOCKED'`,
            [handlerKey, task.code, defaultJobId],
          );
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

        await client.query(
          `DELETE FROM admin_sch_job
           WHERE handler_type = $1
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND cancel_requested = true`,
          [handlerKey, task.code, defaultJobId],
        );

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
          const activeJob = existingJobs[0];
          const isLocked =
            activeJob.status === 'LOCKED' &&
            activeJob.lock_until &&
            new Date(activeJob.lock_until) > new Date();
          const isBackoff = activeJob.waiting_reason === 'RETRY_BACKOFF';

          if (isLocked || isBackoff) {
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
        const delRes = await client.query(
          `DELETE FROM admin_sch_job
           WHERE handler_type = $1
             AND is_timer = true
             AND (handler_cfg->>'__taskCode' = $2 OR id = $3)
             AND status != 'LOCKED'`,
          [handlerKey, task.code, `taskdef:${task.code}`],
        );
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

    const jobId = `runNow_${code}_${Date.now()}`;
    await this.pool.query(
      `INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, priority)
       VALUES ($1, $2, 'READY', false, now(), 0)`,
      [jobId, task.handler_type || task.code],
    );

    return { jobId };
  }

  public static async installAuthoritativeSchema(
    clientOrPool: pg.PoolClient | pg.Pool,
    options: { runtimeRole?: string } = {},
  ): Promise<void> {
    const runtimeRole = options.runtimeRole || process.env.DB_APP_USER || process.env.DB_RUNTIME_USER || 'admin2_app_user';

    await createSchemaIfNeeded(clientOrPool, {
      tablePrefix: ADMIN_SCHEDULER_TABLE_PREFIX,
    });

    for (const table of AUTHORITATIVE_SCHEDULER_TABLES) {
      await clientOrPool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "${table}" TO "${runtimeRole}";`,
      );
    }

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
