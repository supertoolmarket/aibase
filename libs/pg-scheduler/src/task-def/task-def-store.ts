// ─────────────────────────────────────────────────────────────────────────────
// task-def/task-def-store.ts — 任务定义表（<prefix>task_def）的框架无关数据访问层
//
// v0.04：装配层声明的周期任务清单。运行参数（频率/启停）在线可调，装饰器默认值
// 只作首次 seed，之后以本表为准（支持「恢复默认」）。核心提供本 store，宿主
// （NestJS/Express/纯 Node）经它读写，避免宿主直接 SQL 读写调度域私有表。
// ─────────────────────────────────────────────────────────────────────────────
import type { Pool, QueryConfig } from 'pg';
import { DEFAULT_TABLE_PREFIX, assertTablePrefix } from '../storage/pg/schema-sql.ts';

/** 任务来源：装饰器声明 / BPMN 流程定义产生（只读）/ 手动录入。 */
export type TaskSource = 'decorator' | 'bpmn' | 'manual';

/** 任务定义（装饰器/编程 API 声明的默认值 + 表内可调值）。 */
export interface TaskDefinition {
  code: string;
  cronOrRepeat: string;
  enabled: boolean;
  remark: string | null;
  category: string | null;
  appModule: string | null;
  priority: number;
  handlerType: string;
  handlerCfg: Record<string, unknown> | null;
  source: TaskSource;
  defaultCron: string | null;
  lastRunAt: Date | null;
  lastResult: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
  nextRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 首次 seed 用的默认声明（装饰器/编程 API 提供）。 */
export interface TaskDefaults {
  code: string;
  cronOrRepeat: string;
  remark?: string | null;
  category?: string | null;
  appModule?: string | null;
  priority?: number;
  handlerType: string;
  handlerCfg?: Record<string, unknown> | null;
  source?: TaskSource;
  enabled?: boolean;
}

/** 在线可调设置（PATCH definitions/:code）。 */
export interface TaskSettingsPatch {
  cronOrRepeat?: string;
  enabled?: boolean;
  remark?: string | null;
  priority?: number;
}

/** 一次执行的结果记录。 */
export interface TaskRunResult {
  result: 'success' | 'failed' | 'deferred' | 'invalidated';
  error?: string | null;
  durationMs?: number | null;
  nextRunAt?: Date | null;
  /** 期望匹配的任务频率（CAS 防护）：若实库中的 cron_or_repeat 已被管理员在线变更，则保留对账更新的新时间，不以旧时间覆盖 */
  expectedCronOrRepeat?: string | null;
}

function tsql(prefix: string, text: string): string {
  return prefix === DEFAULT_TABLE_PREFIX ? text : text.replaceAll('pgsch_', prefix);
}

interface TaskDefRow {
  code: string;
  cron_or_repeat: string;
  enabled: boolean;
  remark: string | null;
  category: string | null;
  app_module: string | null;
  priority: number;
  handler_type: string;
  handler_cfg: Record<string, unknown> | null;
  source: TaskSource;
  default_cron: string | null;
  last_run_at: Date | null;
  last_result: string | null;
  last_error: string | null;
  last_duration_ms: number | null;
  next_run_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapRow(r: TaskDefRow): TaskDefinition {
  return {
    code: r.code,
    cronOrRepeat: r.cron_or_repeat,
    enabled: r.enabled,
    remark: r.remark,
    category: r.category,
    appModule: r.app_module,
    priority: r.priority,
    handlerType: r.handler_type,
    handlerCfg: r.handler_cfg,
    source: r.source,
    defaultCron: r.default_cron,
    lastRunAt: r.last_run_at,
    lastResult: r.last_result,
    lastError: r.last_error,
    lastDurationMs: r.last_duration_ms,
    nextRunAt: r.next_run_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * 任务定义表数据访问（框架无关）。构造传入宿主的 pg Pool + 表前缀。
 * SQL 中的默认前缀 `pgsch_` 执行前替换为实际前缀（表名无法参数化，白名单校验防注入）。
 */
export class PgTaskDefStore {
  private readonly prefix: string;
  private readonly pool: Pool;

  constructor(pool: Pool, opts: { tablePrefix?: string } = {}) {
    this.pool = pool;
    this.prefix = assertTablePrefix(opts.tablePrefix ?? DEFAULT_TABLE_PREFIX);
  }

  private q(text: string, values?: unknown[]): QueryConfig {
    return { text: tsql(this.prefix, text), values };
  }

  /**
   * 首次 seed：code 不存在才插入（幂等）。默认值只作首次出现的默认；
   * 已存在时只回填 handler_type/default_cron（供「恢复默认」），不覆盖用户已改的 cron/enabled。
   */
  async ensureDefault(def: TaskDefaults): Promise<void> {
    await this.pool.query(
      this.q(
        `INSERT INTO pgsch_task_def
           (code, cron_or_repeat, enabled, remark, category, app_module, priority, handler_type, handler_cfg, source, default_cron)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $2)
         ON CONFLICT (code) DO UPDATE SET
           handler_type = EXCLUDED.handler_type,
           handler_cfg  = COALESCE(EXCLUDED.handler_cfg, pgsch_task_def.handler_cfg),
           default_cron = EXCLUDED.default_cron,
           remark       = COALESCE(pgsch_task_def.remark, EXCLUDED.remark),
           category     = COALESCE(pgsch_task_def.category, EXCLUDED.category),
           app_module   = COALESCE(pgsch_task_def.app_module, EXCLUDED.app_module),
           updated_at   = now()`,
        [
          def.code,
          def.cronOrRepeat,
          def.enabled ?? true,
          def.remark ?? null,
          def.category ?? null,
          def.appModule ?? null,
          def.priority ?? 0,
          def.handlerType,
          def.handlerCfg ?? null,
          def.source ?? 'decorator',
        ],
      ),
    );
  }

  async list(): Promise<TaskDefinition[]> {
    const { rows } = await this.pool.query<TaskDefRow>(
      this.q(`SELECT * FROM pgsch_task_def ORDER BY category NULLS FIRST, code`),
    );
    return rows.map(mapRow);
  }

  async get(code: string): Promise<TaskDefinition | null> {
    const { rows } = await this.pool.query<TaskDefRow>(
      this.q(`SELECT * FROM pgsch_task_def WHERE code = $1`, [code]),
    );
    return rows.length ? mapRow(rows[0]!) : null;
  }

  /** 在线调整频率/启停/备注/优先级。返回更新后的定义（不存在返回 null）。 */
  async updateSettings(code: string, patch: TaskSettingsPatch): Promise<TaskDefinition | null> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    let i = 1;
    if (patch.cronOrRepeat !== undefined) { sets.push(`cron_or_repeat = $${i++}`); vals.push(patch.cronOrRepeat); }
    if (patch.enabled !== undefined) { sets.push(`enabled = $${i++}`); vals.push(patch.enabled); }
    if (patch.remark !== undefined) { sets.push(`remark = $${i++}`); vals.push(patch.remark); }
    if (patch.priority !== undefined) { sets.push(`priority = $${i++}`); vals.push(patch.priority); }
    if (sets.length === 0) return this.get(code);
    sets.push(`updated_at = now()`);
    vals.push(code);
    const { rows } = await this.pool.query<TaskDefRow>(
      this.q(`UPDATE pgsch_task_def SET ${sets.join(', ')} WHERE code = $${i} RETURNING *`, vals),
    );
    return rows.length ? mapRow(rows[0]!) : null;
  }

  /** 恢复默认频率（default_cron → cron_or_repeat）。 */
  async resetToDefault(code: string): Promise<TaskDefinition | null> {
    const { rows } = await this.pool.query<TaskDefRow>(
      this.q(
        `UPDATE pgsch_task_def
            SET cron_or_repeat = COALESCE(default_cron, cron_or_repeat), updated_at = now()
          WHERE code = $1 RETURNING *`,
        [code],
      ),
    );
    return rows.length ? mapRow(rows[0]!) : null;
  }

  /** 记录一次执行结果（handler 包装层调用）。若任务已被停用(NOT enabled)或显式传入 null，原子保证 next_run_at 置为 NULL；支持 expectedCronOrRepeat CAS 防护在线修改覆盖。 */
  async recordRun(code: string, r: TaskRunResult): Promise<void> {
    await this.pool.query(
      this.q(
        `UPDATE pgsch_task_def
            SET last_run_at = now(),
                last_result = $2,
                last_error = $3,
                last_duration_ms = $4,
                next_run_at = CASE 
                  WHEN NOT enabled THEN NULL
                  WHEN $7::text IS NOT NULL AND cron_or_repeat IS DISTINCT FROM $7::text THEN next_run_at
                  WHEN $6::boolean THEN $5::timestamptz 
                  ELSE next_run_at 
                END,
                updated_at = now()
          WHERE code = $1`,
        [code, r.result, r.error ?? null, r.durationMs ?? null, r.nextRunAt ?? null, r.nextRunAt !== undefined, r.expectedCronOrRepeat ?? null],
      ),
    );
  }

  /** 更新下次预计执行时间（reconcile 后写回）。 */
  async setNextRunAt(code: string, nextRunAt: Date | null): Promise<void> {
    await this.pool.query(
      this.q(`UPDATE pgsch_task_def SET next_run_at = $2, updated_at = now() WHERE code = $1`, [code, nextRunAt]),
    );
  }

  /** 删除任务定义（宿主注销任务时）。 */
  async remove(code: string): Promise<void> {
    await this.pool.query(this.q(`DELETE FROM pgsch_task_def WHERE code = $1`, [code]));
  }
}
