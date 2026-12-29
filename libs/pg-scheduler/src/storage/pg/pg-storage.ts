// ─────────────────────────────────────────────────────────────────────────────
// storage/pg/pg-storage.ts — JobStorage 的唯一 PG 实现（drizzle 无关，仅依赖 pg）
// ─────────────────────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryConfig, QueryResultRow } from 'pg';
import type {
  Job,
  CreateJobInput,
  TerminalReason,
  StateHistoryEntry,
  NodeInfo,
  NodeRow,
  DeadletterRow,
  RunningJob,
  AttentionSummary,
  TimerInfo,
  JobLifecycleListener,
  FailureDetails,
  JobStateTransitionParticipant,
  ReprocessDeadletterOptions,
  DeadletterFilter,
  DeadletterPageResult,
  DeadletterSignatureSummary,
  ResetExpiredOptions,
  ResetExpiredResult,
  JobPageFilter,
  JobPageResult,
  JobsSummaryResult,
} from '../../types.ts';
import { CancelledJobReprocessError } from '../../core/errors.ts';
import type {
  JobStorage,
  AcquireOptions,
  EnqueueResult,
  JobFilter,
  CancelOutcome,
} from '../storage.ts';
import { DEFAULT_TABLE_PREFIX, assertTablePrefix, defaultJobNotifyChannel } from './schema-sql.ts';

const DEFAULT_MAX_RETRIES = 3;
const CONFIG_KEY_CATEGORIES = 'enabled_job_categories';

const TRUNCATED_PLACEHOLDER_REGEX = /(\.\.\.\[Truncated.*\]|\[Truncated:.*\]|\.\.\.\[Truncated\])/i;

function deepMerge<T extends Record<string, any>>(target: T, patch: Record<string, any>): T {
  const result: any = { ...target };
  for (const [key, val] of Object.entries(patch)) {
    if (val === null || val === undefined) {
      delete result[key];
    } else if (typeof val === 'string' && TRUNCATED_PLACEHOLDER_REGEX.test(val)) {
      throw new Error(`Cannot merge truncated summary placeholder for key '${key}'`);
    } else if (
      Array.isArray(val) &&
      val.some((item) => typeof item === 'string' && TRUNCATED_PLACEHOLDER_REGEX.test(item))
    ) {
      throw new Error(`Cannot merge array containing truncated summary placeholder for key '${key}'`);
    } else if (
      typeof val === 'object' &&
      !Array.isArray(val) &&
      typeof result[key] === 'object' &&
      result[key] !== null &&
      !Array.isArray(result[key])
    ) {
      result[key] = deepMerge(result[key], val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

// ── 表名前缀（Quartz 风格：独立制品同库共存多个调度域）──────────────────────
// 本文件全部 SQL 文本中的 `pgsch_` 在真正执行前统一替换为实际前缀：
// - 内部连接：构造时用 wrapPoolSql 包装（query / connect 两条路径）
// - 外部传入连接（enqueueInTx / deleteJobs 等）：入口处用 wrapClientSql 包装
// 默认前缀（'pgsch_'）时零替换零行为变化；前缀已经标识符白名单校验（assertTablePrefix）。
// ⚠️ 包装对象只透传 pg-scheduler 内部用到的 query / release（pool 另有 connect），
//    池的 end/on 等生命周期仍由宿主自持原始 Pool，本包不触碰。

/** SQL 文本中默认表名 `pgsch_` → 实际前缀（表名无法参数化，只能拼接文本）。 */
function tsql(prefix: string, text: string): string {
  return prefix === DEFAULT_TABLE_PREFIX ? text : text.replaceAll('pgsch_', prefix);
}

/** query 入参可能是字符串或 QueryConfig {text,values}，统一只重写 text。 */
function rewriteQuery(prefix: string, input: string | QueryConfig): string | QueryConfig {
  if (typeof input === 'string') return tsql(prefix, input);
  if (typeof input.text === 'string') return { ...input, text: tsql(prefix, input.text) };
  return input;
}

/** 外部传入连接的 SQL 前缀适配（只透传 query / release，见文件头说明）。 */
function wrapClientSql(c: PoolClient, prefix: string): PoolClient {
  if (prefix === DEFAULT_TABLE_PREFIX) return c;
  return {
    query: ((input: string | QueryConfig, params?: unknown[]) =>
      c.query(rewriteQuery(prefix, input), params)) as PoolClient['query'],
    release: () => c.release(),
  } as unknown as PoolClient;
}

/** 内部连接池的 SQL 前缀适配（query / connect 两条路径）。 */
function wrapPoolSql(pool: Pool, prefix: string): Pool {
  if (prefix === DEFAULT_TABLE_PREFIX) return pool;
  return {
    query: ((input: string | QueryConfig, params?: unknown[]) =>
      pool.query(rewriteQuery(prefix, input), params)) as Pool['query'],
    connect: () => pool.connect().then((c) => wrapClientSql(c, prefix)),
  } as unknown as Pool;
}

/** FNV-1a 32-bit → 有符号 int32（任务级互斥 advisory lock key，R9）。 */
function hashKey(key: string): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return h | 0;
}

interface JobDbRow {
  id: string;
  status: string;
  handler_type: string;
  handler_cfg: Record<string, unknown> | null;
  retries: number;
  priority: number;
  exclusive_key: string | null;
  is_timer: boolean;
  due_time: Date | null;
  repeat: string | null;
  end_date: Date | null;
  suspended: boolean;
  lock_owner: string | null;
  lock_token: string | null;
  lock_until: Date | null;
  locked_at: Date | null;
  heartbeat_at: Date | null;
  cancel_requested: boolean;
  cancel_reason: string | null;
  category: string | null;
  app_module: string | null;
  tenant_id: string | null;
  dedupe_key: string | null;
  waiting_reason?: string | null;
  scheduled_time?: Date | null;
  revision?: number;
  created_at: Date;
}

function rowToJob(r: JobDbRow): Job {
  return {
    id: r.id,
    status: r.status === 'LOCKED' ? 'LOCKED' : 'READY',
    handlerType: r.handler_type,
    handlerCfg: r.handler_cfg ?? {},
    retries: r.retries,
    priority: r.priority ?? 0,
    exclusiveKey: r.exclusive_key,
    isTimer: r.is_timer ?? false,
    dueTime: r.due_time,
    repeat: r.repeat,
    endDate: r.end_date,
    suspended: r.suspended ?? false,
    lockOwner: r.lock_owner,
    lockToken: r.lock_token,
    lockUntil: r.lock_until,
    lockedAt: r.locked_at,
    heartbeatAt: r.heartbeat_at,
    cancelRequested: r.cancel_requested,
    cancelReason: r.cancel_reason,
    category: r.category,
    appModule: r.app_module,
    tenantId: r.tenant_id,
    dedupeKey: r.dedupe_key,
    waitingReason: (r.waiting_reason as any) ?? null,
    scheduledTime: r.scheduled_time ?? null,
    revision: r.revision ?? 1,
    createdAt: r.created_at,
  };
}

interface DeadletterDbRow {
  id: string;
  handler_type: string;
  handler_cfg: Record<string, unknown> | null;
  terminal_reason: TerminalReason;
  cancel_reason: string | null;
  error_msg: string | null;
  retries: number;
  category: string | null;
  app_module: string | null;
  tenant_id: string | null;
  dedupe_key: string | null;
  priority?: number;
  exclusive_key?: string | null;
  repeat?: string | null;
  end_date?: Date | null;
  suspended?: boolean;
  is_exclusive?: boolean;
  original_created_at?: Date | null;
  initial_retries?: number;
  error_code?: string | null;
  error_stack?: string | null;
  error_signature?: string | null;
  error_details?: Record<string, unknown> | null;
  created_at: Date;
}

function rowToDeadletter(r: DeadletterDbRow): DeadletterRow {
  return {
    id: r.id,
    handlerType: r.handler_type,
    handlerCfg: r.handler_cfg ?? {},
    terminalReason: r.terminal_reason,
    cancelReason: r.cancel_reason,
    errorMsg: r.error_msg,
    retries: r.retries ?? 0,
    category: r.category,
    appModule: r.app_module,
    tenantId: r.tenant_id,
    dedupeKey: r.dedupe_key,
    priority: r.priority ?? 0,
    exclusiveKey: r.exclusive_key ?? null,
    repeat: r.repeat ?? null,
    endDate: r.end_date ?? null,
    suspended: r.suspended ?? false,
    isExclusive: r.is_exclusive ?? false,
    originalCreatedAt: r.original_created_at ?? null,
    initialRetries: r.initial_retries ?? 3,
    errorCode: r.error_code ?? null,
    errorStack: r.error_stack ?? null,
    errorSignature: r.error_signature ?? null,
    errorDetails: r.error_details ?? null,
    createdAt: r.created_at,
  };
}

export interface PgStorageOptions {
  /** NOTIFY 广播频道。默认随表前缀派生（<prefix>job），多域共存互不误唤醒；可显式覆盖。 */
  channel?: string;
  /** 表名前缀（Quartz 风格，独立制品同库共存多个调度域），默认 'pgsch_'。 */
  tablePrefix?: string;
}

export class PgStorage implements JobStorage {
  #pool: Pool;
  readonly channel: string;
  readonly tablePrefix: string;
  private listener: JobLifecycleListener | null = null;
  private participant: JobStateTransitionParticipant | null = null;
  private readonly txAls = new AsyncLocalStorage<PoolClient>();

  constructor(pool: Pool, opts: PgStorageOptions = {}) {
    const prefix = assertTablePrefix(opts.tablePrefix ?? DEFAULT_TABLE_PREFIX);
    this.tablePrefix = prefix;
    this.#pool = wrapPoolSql(pool, prefix);
    this.channel = opts.channel ?? defaultJobNotifyChannel(prefix);
    Object.seal(this);
  }

  /**
   * 将外部已开启并完成安全认证的数据库连接绑定至当前异步上下文（ALS），
   * 调度器后续在当前调用链内执行的全部事务操作（如 completeJob / state transition）均复用该客户端，
   * 保证业务推进、状态迁移与审计轨迹在同一物理连接与事务内原子执行。
   */
  runWithClient<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
    return this.txAls.run(client, fn);
  }

  getActiveClient(): PoolClient | undefined {
    return this.txAls.getStore();
  }

  async queryDirect<T extends QueryResultRow = any>(sql: string, params?: unknown[], client?: PoolClient): Promise<{ rows: T[] }> {
    const activeClient = client ?? this.txAls.getStore();
    const runner = activeClient ? wrapClientSql(activeClient, this.tablePrefix) : this.#pool;
    return runner.query<T>(sql, params as any[]);
  }

  setLifecycleListener(listener: JobLifecycleListener | null): void {
    this.listener = listener;
  }

  getLifecycleListener(): JobLifecycleListener | null {
    return this.listener;
  }

  setTransitionParticipant(participant: JobStateTransitionParticipant | null): void {
    this.participant = participant;
  }

  getTransitionParticipant(): JobStateTransitionParticipant | null {
    return this.participant;
  }

  async #tx<T>(fn: (c: PoolClient) => Promise<T>, outerClient?: PoolClient): Promise<T> {
    const activeClient = outerClient ?? this.txAls.getStore();
    if (activeClient) {
      return fn(wrapClientSql(activeClient, this.tablePrefix));
    }
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async #history(
    c: PoolClient | Pool,
    jobId: string,
    from: string | null,
    to: string,
    reason: string | null,
  ): Promise<void> {
    await c.query(
      'INSERT INTO pgsch_state_history (job_id, from_status, to_status, reason) VALUES ($1,$2,$3,$4)',
      [jobId, from, to, reason],
    );
  }

  async createJob(input: CreateJobInput): Promise<EnqueueResult> {
    return this.#tx((c) => this.#createJobOn(c, input));
  }

  /** 在外部事务（宣主提供的 PoolClient）内入队：与宣主自己的写原子提交（引擎接入关键）。 */
  async enqueueInTx(client: PoolClient, input: CreateJobInput): Promise<EnqueueResult> {
    return this.#createJobOn(wrapClientSql(client, this.tablePrefix), input);
  }

  async #createJobOn(c: PoolClient, input: CreateJobInput): Promise<EnqueueResult> {
    const id = input.id ?? randomUUID();
    if (input.dedupeKey && input.mutex) {
      await c.query('SELECT pg_advisory_xact_lock($1)', [hashKey(`${this.tablePrefix}:${input.dedupeKey}`)]);
      const { rows } = await c.query(
        `SELECT id FROM pgsch_job WHERE dedupe_key=$1 AND cancel_requested=false LIMIT 1`,
        [input.dedupeKey],
      );
      if (rows.length > 0) {
        const existing = await this.#getJobWith(c, rows[0].id);
        return {
          job: existing ?? this.#stubJob(input, id),
          outcome: input.mutex === 'coalesce' ? 'coalesced' : 'skipped',
        };
      }
    }
    const dueTime = input.dueTime ?? null;
    const isTimer = dueTime !== null;
    if ((input as any).isTimer !== undefined && Boolean((input as any).isTimer) !== isTimer) {
      throw new Error('Contradictory job timer configuration: isTimer does not match dueTime presence');
    }
    const waitingReason = input.waitingReason !== undefined ? input.waitingReason : (isTimer ? 'SCHEDULE' : null);
    const scheduledTime = input.scheduledTime !== undefined ? input.scheduledTime : dueTime;
    const revision = input.revision ?? 1;

    const { rows } = await c.query<JobDbRow>(
      `INSERT INTO pgsch_job
         (id, status, handler_type, handler_cfg, retries, priority, exclusive_key,
          is_timer, due_time, repeat, end_date, suspended, category, app_module, tenant_id, dedupe_key,
          waiting_reason, scheduled_time, revision)
       VALUES ($1,'READY',$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [
        id,
        input.handlerType,
        JSON.stringify(input.handlerCfg ?? {}),
        input.retries ?? 3,
        input.priority ?? 0,
        input.exclusiveKey ?? null,
        isTimer,
        dueTime,
        input.repeat ?? null,
        input.endDate ?? null,
        input.suspended ?? false,
        input.category ?? null,
        input.appModule ?? null,
        input.tenantId ?? null,
        input.dedupeKey ?? null,
        waitingReason,
        scheduledTime,
        revision,
      ],
    );
    await this.#history(c, id, null, 'READY', dueTime ? 'schedule' : 'enqueue');
    // 立即可取才唤醒取件循环；定时 job 到期由取件条件满足（timer-loop 兜底触发）。
    if (!dueTime) await c.query('SELECT pg_notify($1,$2)', [this.channel, '']);
    return { job: rowToJob(rows[0]), outcome: 'created' };
  }

  #stubJob(input: CreateJobInput, id: string): Job {
    const dueTime = input.dueTime ?? null;
    const isTimer = dueTime !== null;
    return {
      id,
      status: 'READY',
      handlerType: input.handlerType,
      handlerCfg: input.handlerCfg ?? {},
      retries: input.retries ?? 3,
      priority: input.priority ?? 0,
      exclusiveKey: input.exclusiveKey ?? null,
      isTimer,
      dueTime,
      repeat: input.repeat ?? null,
      endDate: input.endDate ?? null,
      suspended: input.suspended ?? false,
      lockOwner: null,
      lockToken: null,
      lockUntil: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: false,
      cancelReason: null,
      category: input.category ?? null,
      appModule: input.appModule ?? null,
      tenantId: input.tenantId ?? null,
      dedupeKey: input.dedupeKey ?? null,
      waitingReason: input.waitingReason !== undefined ? input.waitingReason : (isTimer ? 'SCHEDULE' : null),
      scheduledTime: input.scheduledTime !== undefined ? input.scheduledTime : dueTime,
      revision: input.revision ?? 1,
      createdAt: new Date(),
    };
  }

  async acquireJobs(opts: AcquireOptions): Promise<Job[]> {
    const lockUntil = new Date(opts.now.getTime() + opts.lockDurationMs);
    // category 过滤有值才拼入，避免 NULL 数组参数与 OR 判断。
    const cats = opts.onlyCategories && opts.onlyCategories.length > 0 ? opts.onlyCategories : null;
    const catCond = cats ? 'AND category = ANY($2::text[])' : '';
    return this.#tx(async (c) => {
      // ① 被占用的互斥键（执行中且锁未过期）：同键本批只取 1 个。
      const { rows: blockedRows } = await c.query<{ exclusive_key: string }>(
        `SELECT DISTINCT exclusive_key FROM pgsch_job
          WHERE status='LOCKED' AND exclusive_key IS NOT NULL AND lock_until > $1`,
        [opts.now],
      );
      const takenKeys = new Set(blockedRows.map((r) => r.exclusive_key));

      // ② 候选：READY 必 lock_until IS NULL（所有复位路径均清空），无需重复判；
      //    is_timer 区分「立即 job（false）」与「timer 到期（true 且 due_time<=now）」。
      const { rows: candidates } = await c.query<JobDbRow>(
        `SELECT * FROM pgsch_job
          WHERE status='READY' AND cancel_requested=false AND suspended=false
            AND (is_timer=false OR due_time <= $1)
            ${catCond}
          ORDER BY priority, created_at
          LIMIT $${cats ? 3 : 2}
          FOR UPDATE SKIP LOCKED`,
        cats ? [opts.now, cats, opts.limit * 2] : [opts.now, opts.limit * 2],
      );
      if (candidates.length === 0) return [];

      // ③ 互斥串行：同键按 priority 取第一个，已被占用的键跳过。
      const selected: JobDbRow[] = [];
      for (const j of candidates) {
        if (selected.length >= opts.limit) break;
        if (j.exclusive_key) {
          if (takenKeys.has(j.exclusive_key)) continue;
          takenKeys.add(j.exclusive_key);
        }
        selected.push(j);
      }
      if (selected.length === 0) return [];

      // ④ 落锁 + 状态轨迹（各一条批量 unnest，无逐行循环）。
      const ids = selected.map((r) => r.id);
      const tokens = selected.map(() => randomUUID());
      await c.query(
        `UPDATE pgsch_job AS j
            SET status='LOCKED', lock_owner=$2, lock_token=u.token, lock_until=$3, locked_at=$4, heartbeat_at=$4
          FROM unnest($1::text[], $5::text[]) AS u(id, token)
          WHERE j.id = u.id`,
        [ids, opts.lockOwner, lockUntil, opts.now, tokens],
      );
      await c.query(
        `INSERT INTO pgsch_state_history (job_id, from_status, to_status, reason)
         SELECT unnest($1::text[]), 'READY', 'LOCKED', 'acquire'`,
        [ids],
      );
      return selected.map((r, i) =>
        rowToJob({ ...r, status: 'LOCKED', lock_owner: opts.lockOwner, lock_token: tokens[i], lock_until: lockUntil, locked_at: opts.now, heartbeat_at: opts.now }),
      );
    });
  }

  async acquireJobById(
    id: string,
    lockOwner: string,
    lockDurationMs: number,
    now: Date,
    expectedExecutionToken?: string,
    tenantId?: string,
  ): Promise<Job | null> {
    const lockUntil = new Date(now.getTime() + lockDurationMs);
    return this.#tx(async (c) => {
      const conds: string[] = [
        'id=$1',
        "status='READY'",
        'cancel_requested=false',
        'suspended=false',
        '(is_timer=false OR due_time <= $2)',
      ];
      const params: any[] = [id, now];
      let pIdx = 3;
      if (expectedExecutionToken) {
        conds.push(`handler_cfg->>'__executionToken' = $${pIdx++}`);
        params.push(expectedExecutionToken);
      }
      if (tenantId !== undefined) {
        conds.push(`tenant_id = $${pIdx++}`);
        params.push(tenantId);
      }
      const sql = `SELECT * FROM pgsch_job WHERE ${conds.join(' AND ')} FOR UPDATE SKIP LOCKED`;
      const { rows } = await c.query<JobDbRow>(sql, params);
      if (rows.length === 0) return null;
      const token = randomUUID();
      await c.query(
        `UPDATE pgsch_job SET status='LOCKED', lock_owner=$2, lock_token=$3, lock_until=$4, locked_at=$5, heartbeat_at=$5 WHERE id=$1`,
        [id, lockOwner, token, lockUntil, now],
      );
      await this.#history(c, id, 'READY', 'LOCKED', 'manual-acquire');
      return rowToJob({ ...rows[0], status: 'LOCKED', lock_owner: lockOwner, lock_token: token, lock_until: lockUntil, locked_at: now, heartbeat_at: now });
    });
  }

  async #getJobWith(c: PoolClient, id: string): Promise<Job | null> {
    const { rows } = await c.query<JobDbRow>('SELECT * FROM pgsch_job WHERE id=$1', [id]);
    return rows.length > 0 ? rowToJob(rows[0]) : null;
  }

  async getJob(id: string, client?: PoolClient): Promise<Job | null> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const { rows } = await runner.query<JobDbRow>('SELECT * FROM pgsch_job WHERE id=$1', [id]);
    return rows.length > 0 ? rowToJob(rows[0]) : null;
  }

  async completeJob(
    id: string,
    nextDue?: Date | null,
    nextRepeat?: string | null,
    opts?: { lockToken?: string | null; outcome?: 'COMPLETED' | 'INVALIDATED'; reason?: string | null },
    client?: PoolClient,
  ): Promise<boolean> {
    let ok = false;
    // 终局通知在事务提交后触发（listener 用池连接读可见状态），且吞错不阻断作业终局。
    const pending: Array<() => void> = [];
    await this.#tx(async (c) => {
      const tokenClause = opts?.lockToken ? " AND status='LOCKED' AND lock_token=$5" : '';
      if (nextDue) {
        // Repeat job: update due_time in place and rotate to a fresh job id each cycle.
        const newId = randomUUID();
        const params: unknown[] = [id, nextDue, nextRepeat ?? null, newId];
        if (opts?.lockToken) params.push(opts.lockToken);
        const { rows } = await c.query<JobDbRow>(
          `UPDATE pgsch_job
              SET id=$4, status='READY', is_timer=true, due_time=$2, repeat=$3,
                  waiting_reason='SCHEDULE', scheduled_time=$2, revision=revision+1,
                  lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL
            WHERE id=$1${tokenClause}
            RETURNING *`,
          params,
        );
        if (rows.length > 0) {
          ok = true;
          const newJob = rowToJob(rows[0]);
          await this.#history(c, id, 'LOCKED', 'DONE', `repeat-reschedule newJobId=${newId}`);
          await this.#history(c, newId, 'LOCKED', 'READY', `repeat-reschedule prevJobId=${id}`);
          if (this.participant) {
            await this.participant.onStateTransition(
              {
                jobId: id,
                fromStatus: 'LOCKED',
                toStatus: 'READY',
                event: 'RESCHEDULED',
                job: newJob,
                lockToken: opts?.lockToken,
                reason: 'repeat-reschedule',
              },
              { client: c, query: (sql, p) => c.query(sql, p) },
            );
          }
          pending.push(() => this.listener?.onJobRescheduled?.(id, newId));
        }
        return;
      }
      const delClause = opts?.lockToken ? " AND status='LOCKED' AND lock_token=$2" : '';
      const delParams = opts?.lockToken ? [id, opts.lockToken] : [id];
      const { rows } = await c.query<JobDbRow>(`DELETE FROM pgsch_job WHERE id=$1${delClause} RETURNING *`, delParams);
      if (rows.length > 0) {
        ok = true;
        const src = rows[0];
        const isInvalidated = opts?.outcome === 'INVALIDATED';
        await this.#history(c, id, 'LOCKED', 'DONE', isInvalidated ? 'invalidated' : 'complete');
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: 'LOCKED',
              toStatus: 'DONE',
              event: isInvalidated ? 'INVALIDATED' : 'COMPLETED',
              job: rowToJob(src),
              lockToken: opts?.lockToken,
              reason: opts?.reason ?? (isInvalidated ? 'invalidated' : 'complete'),
            },
            { client: c, query: (sql, p) => c.query(sql, p) },
          );
        }
        if (isInvalidated) {
          pending.push(() => this.listener?.onJobInvalidated?.(id, opts?.reason ?? 'invalidated'));
        } else {
          pending.push(() => this.listener?.onJobCompleted?.(id));
        }
      }
    }, client);
    for (const fn of pending) {
      try {
        fn();
      } catch (err) {
        // 宿主回调失败不阻断：映射可补偿重建，作业终局已落库。
        console.error('[pg-scheduler] lifecycle listener failed:', err);
      }
    }
    return ok;
  }

  async heartbeatJob(id: string, lockUntil: Date, lockToken: string, now: Date = new Date()): Promise<boolean> {
    const { rowCount } = await this.#pool.query(
      `UPDATE pgsch_job SET lock_until=$2, heartbeat_at=$3 WHERE id=$1 AND lock_token=$4 AND cancel_requested=false`,
      [id, lockUntil, now, lockToken],
    );
    return !!rowCount && rowCount > 0;
  }

  async moveToTimer(
    jobId: string,
    dueTime: Date,
    retries: number,
    opts?: {
      lockToken?: string | null;
      onlyIfUnlocked?: boolean;
      handlerCfgPatch?: Record<string, unknown>;
      errorMsg?: string | null;
      failureDetails?: FailureDetails | null;
      executionToken?: string;
    },
    client?: PoolClient,
  ): Promise<boolean> {
    let updated = false;
    const fn = async (c: PoolClient) => {
      let cond = '';
      const params: any[] = [jobId, dueTime, retries];
      if (opts?.lockToken) {
        cond = " AND status='LOCKED' AND lock_token=$4";
        params.push(opts.lockToken);
      } else if (opts?.onlyIfUnlocked) {
        cond = " AND status != 'LOCKED'";
      }
      const patch: Record<string, unknown> = { ...(opts?.handlerCfgPatch ?? {}) };
      const safeMsg = opts?.failureDetails?.message ?? opts?.errorMsg ?? null;
      if (safeMsg) {
        patch.__lastFailure = {
          message: safeMsg,
          code: opts?.failureDetails?.code ?? null,
          executionToken: opts?.executionToken ?? (opts?.handlerCfgPatch as any)?.__executionToken ?? null,
          failedAt: new Date().toISOString(),
        };
      }
      let cfgSet = '';
      if (Object.keys(patch).length > 0) {
        params.push(JSON.stringify(patch));
        cfgSet = `, handler_cfg = coalesce(handler_cfg, '{}'::jsonb) || $${params.length}::jsonb`;
      }
      // 合并后退避不移表：原地 UPDATE due_time + 回 READY，清锁（R6）。
      const { rows } = await c.query<JobDbRow>(
        `UPDATE pgsch_job
            SET status='READY', is_timer=true, due_time=$2, retries=$3,
                waiting_reason='RETRY_BACKOFF', revision=revision+1,
                lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL${cfgSet}
          WHERE id=$1${cond}
          RETURNING *`,
        params,
      );
      if (rows.length > 0) {
        updated = true;
        const updatedJob = rowToJob(rows[0]);
        await this.#history(c, jobId, 'LOCKED', 'READY', `backoff retries=${retries}`);
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId,
              fromStatus: 'LOCKED',
              toStatus: 'READY',
              event: 'RETRY_DECREMENTED',
              job: updatedJob,
              lockToken: opts?.lockToken ?? undefined,
              reason: `backoff retries=${retries}`,
              failureDetails: opts?.failureDetails ?? (opts?.errorMsg ? { message: opts.errorMsg } : null),
            },
            { client: c, query: (sql, p) => c.query(sql, p) },
          );
        }
      }
    };

    await this.#tx(fn, client);
    return updated;
  }

  async moveToDeadletter(
    jobId: string,
    reason: TerminalReason,
    opts?: {
      errorMsg?: string;
      cancelReason?: string;
      failureDetails?: FailureDetails;
      lockToken?: string | null;
    },
    client?: PoolClient,
  ): Promise<boolean> {
    let ok = false;
    const fn = async (c: PoolClient) => {
      const tokenClause = opts?.lockToken ? " AND status='LOCKED' AND lock_token=$2" : '';
      const params = opts?.lockToken ? [jobId, opts.lockToken] : [jobId];
      const fromJob = await c.query<JobDbRow>(`DELETE FROM pgsch_job WHERE id=$1${tokenClause} RETURNING *`, params);
      const src: JobDbRow | null = fromJob.rows[0] ?? null;
      if (!src) return;
      ok = true;
      const fromStatus = src.status === 'LOCKED' ? 'LOCKED' : 'READY';

      const errorMsg = opts?.failureDetails?.message ?? opts?.errorMsg ?? null;
      const errorCode = opts?.failureDetails?.code ?? null;
      const errorStack = opts?.failureDetails?.stack ?? null;
      const errorSignature = opts?.failureDetails?.errorSignature ?? null;
      const errorDetails = opts?.failureDetails?.metadata ?? null;

      await c.query(
        `INSERT INTO pgsch_deadletter_job
           (id, handler_type, handler_cfg, terminal_reason, cancel_reason, error_msg, retries,
            category, app_module, tenant_id, dedupe_key, priority, exclusive_key, repeat,
            end_date, suspended, is_exclusive, original_created_at, initial_retries,
            error_code, error_stack, error_signature, error_details, created_at)
         VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           terminal_reason = EXCLUDED.terminal_reason,
           error_msg = EXCLUDED.error_msg,
           error_code = EXCLUDED.error_code,
           error_stack = EXCLUDED.error_stack,
           error_signature = EXCLUDED.error_signature,
           created_at = now()`,
        [
          src.id,
          src.handler_type,
          JSON.stringify(src.handler_cfg ?? {}),
          reason,
          opts?.cancelReason ?? null,
          errorMsg,
          src.retries,
          src.category,
          src.app_module,
          src.tenant_id,
          src.dedupe_key,
          src.priority ?? 0,
          src.exclusive_key ?? null,
          src.repeat ?? null,
          src.end_date ?? null,
          src.suspended ?? false,
          false,
          src.created_at,
          DEFAULT_MAX_RETRIES,
          errorCode,
          errorStack,
          errorSignature,
          errorDetails ? JSON.stringify(errorDetails) : null,
        ],
      );
      await this.#history(c, jobId, fromStatus, reason, opts?.cancelReason ?? errorMsg);

      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId,
            fromStatus,
            toStatus: reason,
            event: reason === 'CANCELLED' ? 'CANCELED' : 'DEADLETTERED',
            job: rowToJob(src),
            lockToken: opts?.lockToken,
            reason: opts?.cancelReason ?? errorMsg,
            failureDetails: opts?.failureDetails ?? (errorMsg ? { message: errorMsg } : null),
          },
          { client: c, query: (sql, p) => c.query(sql, p) },
        );
      }
    };
    if (client) {
      await fn(wrapClientSql(client, this.tablePrefix));
    } else {
      await this.#tx(fn);
    }
    return ok;
  }

  async resetExpired(now: Date): Promise<number> {
    return this.#tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `UPDATE pgsch_job
            SET status='READY', lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL
          WHERE status='LOCKED' AND cancel_requested=false AND lock_until < $1
          RETURNING id`,
        [now],
      );
      if (rows.length > 0) {
        await c.query(
          `INSERT INTO pgsch_state_history (job_id, from_status, to_status, reason)
           SELECT unnest($1::text[]), 'LOCKED', 'READY', 'reset-expired'`,
          [rows.map((r) => r.id)],
        );
      }
      return rows.length;
    });
  }

  async deferJob(
    jobId: string,
    opts?: {
      lockToken?: string | null;
      reason?: string | null;
      retries?: number;
      suspended?: boolean;
      handlerCfg?: Record<string, unknown>;
    },
    client?: PoolClient,
  ): Promise<boolean> {
    let updated = false;
    const fn = async (c: PoolClient) => {
      let cond = '';
      const params: any[] = [jobId];
      if (opts?.lockToken) {
        cond = " AND status='LOCKED' AND lock_token=$2";
        params.push(opts.lockToken);
      }
      const setSuspended =
        opts?.suspended !== undefined ? `, suspended=${opts.suspended ? 'true' : 'false'}` : '';
      const retriesClause = opts?.retries !== undefined ? `, retries=${Number(opts.retries)}` : '';
      let setHandlerCfg = '';
      if (opts?.handlerCfg) {
        params.push(JSON.stringify(opts.handlerCfg));
        setHandlerCfg = `, handler_cfg=$${params.length}::jsonb`;
      }
      const { rowCount } = await c.query(
        `UPDATE pgsch_job
            SET status='READY',
                lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL${setSuspended}${retriesClause}${setHandlerCfg}
          WHERE id=$1${cond}`,
        params,
      );
      if (rowCount && rowCount > 0) {
        updated = true;
        await this.#history(c, jobId, 'LOCKED', 'READY', opts?.reason ?? 'deferred');
      }
    };
    if (client) {
      await fn(wrapClientSql(client, this.tablePrefix));
    } else {
      await this.#tx(fn);
    }
    return updated;
  }

  // ── 通用批量原语（宿主级联清理/挂起；filter 只含通用调度维度，业务维度由宿主翻译成 ids）──
  #buildFilter(filter: JobFilter, start: number): { clause: string; params: unknown[] } {
    const conds: string[] = [];
    const params: unknown[] = [];
    let i = start;
    if (filter.ids !== undefined) {
      // 显式空集 = 不匹配任何行（恒假）；非空 = id = ANY(...)
      if (filter.ids.length === 0) {
        conds.push('false');
      } else {
        conds.push(`id = ANY($${i++})`);
        params.push(filter.ids);
      }
    }
    if (filter.handlerTypes !== undefined) {
      if (filter.handlerTypes.length === 0) {
        conds.push('false');
      } else {
        conds.push(`handler_type = ANY($${i++})`);
        params.push(filter.handlerTypes);
      }
    }
    if (filter.tenantIds !== undefined) {
      if (filter.tenantIds.length === 0) {
        conds.push('false');
      } else {
        conds.push(`tenant_id = ANY($${i++})`);
        params.push(filter.tenantIds);
      }
    }
    if (filter.excludeIds !== undefined && filter.excludeIds.length > 0) {
      conds.push(`id != ALL($${i++}::text[])`);
      params.push(filter.excludeIds);
    }
    if (filter.timerOnly === true) conds.push('is_timer=true');
    else if (filter.timerOnly === false) conds.push('is_timer=false');
    // 空过滤器防误伤全表：无任何条件时返回恒假谓词。
    const clause = conds.length > 0 ? conds.join(' AND ') : 'false';
    return { clause, params };
  }

  #runner(client?: PoolClient): Pool | PoolClient {
    return client ?? this.#pool;
  }

  async deleteJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    const { clause, params } = this.#buildFilter(filter, 1);
    const { rowCount } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query(
      `DELETE FROM pgsch_job WHERE ${clause}`,
      params,
    );
    return rowCount ?? 0;
  }

  async suspendJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    const { clause, params } = this.#buildFilter(filter, 1);
    const { rowCount } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query(
      `UPDATE pgsch_job SET suspended=true WHERE ${clause}`,
      params,
    );
    return rowCount ?? 0;
  }

  async resumeJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    const { clause, params } = this.#buildFilter(filter, 1);
    const { rowCount } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query(
      `UPDATE pgsch_job SET suspended=false WHERE ${clause}`,
      params,
    );
    return rowCount ?? 0;
  }

  async queryJobs(filter: JobFilter, client?: PoolClient): Promise<Job[]> {
    const { clause, params } = this.#buildFilter(filter, 1);
    const { rows } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query<JobDbRow>(
      `SELECT * FROM pgsch_job WHERE ${clause} ORDER BY created_at`,
      params,
    );
    return rows.map(rowToJob);
  }

  async listJobs(client?: PoolClient): Promise<Job[]> {
    const { rows } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query<JobDbRow>(
      'SELECT * FROM pgsch_job ORDER BY created_at',
    );
    return rows.map(rowToJob);
  }

  /** 按过滤器删除死信行（宿主级联清理终态表）。filter 忽略 timerOnly（死信表无定时语义）。 */
  async deleteDeadletter(filter: JobFilter, client?: PoolClient): Promise<number> {
    const conds: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (filter.ids && filter.ids.length > 0) { conds.push(`id = ANY($${i++})`); params.push(filter.ids); }
    const clause = conds.length > 0 ? conds.join(' AND ') : 'false';
    const { rowCount } = await this.#runner(client ? wrapClientSql(client, this.tablePrefix) : client).query(`DELETE FROM pgsch_deadletter_job WHERE ${clause}`, params);
    return rowCount ?? 0;
  }

  async markCancelRequested(id: string, reason: string): Promise<void> {
    await this.#pool.query('UPDATE pgsch_job SET cancel_requested=true, cancel_reason=$2 WHERE id=$1', [id, reason]);
  }

  async finalizeCancellation(id: string, reason: string): Promise<CancelOutcome> {
    const job = await this.#pool.query<{ status: string }>('SELECT status FROM pgsch_job WHERE id=$1', [id]);
    if (job.rows.length > 0) {
      if (job.rows[0].status === 'LOCKED') return 'LOCKED';
      await this.moveToDeadletter(id, 'CANCELLED', { cancelReason: reason });
      return 'READY';
    }
    return 'NONE';
  }

  async rescheduleTimer(id: string, dueTime: Date): Promise<void> {
    await this.#pool.query('UPDATE pgsch_job SET due_time=$2 WHERE id=$1', [id, dueTime]);
  }

  async rescheduleWithNewId(
    id: string,
    opts: { dueTime: Date; repeat?: string | null; endDate?: Date | null },
    client?: PoolClient,
  ): Promise<string> {
    return await this.#tx(async (c) => {
      const newId = randomUUID();
      const { rows } = await c.query<JobDbRow>(
        `UPDATE pgsch_job
            SET id=$5, due_time=$2, repeat=$3, end_date=$4
          WHERE id=$1
        RETURNING *`,
        [id, opts.dueTime, opts.repeat ?? null, opts.endDate ?? null, newId],
      );
      if (rows.length > 0) {
        const job = rowToJob(rows[0]);
        await this.#history(c, newId, null, 'READY', 'reschedule');
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: job.status,
              toStatus: 'READY',
              event: 'RESCHEDULED',
              job: { ...job, id: newId },
              reason: 'manual-reschedule',
            },
            { client: c, query: (sql, p) => c.query(sql, p) },
          );
        }
        try {
          this.listener?.onJobRescheduled?.(id, newId);
        } catch (err) {
          console.error('[pg-scheduler] lifecycle listener failed:', err);
        }
        return newId;
      }
      return id;
    }, client);
  }

  async discardDeadletter(id: string, client?: PoolClient): Promise<boolean> {
    return await this.#tx(async (c) => {
      const { rows } = await c.query<DeadletterDbRow>('DELETE FROM pgsch_deadletter_job WHERE id=$1 RETURNING *', [id]);
      if (rows.length === 0) return false;
      const dl = rows[0];
      await this.#history(c, id, dl.terminal_reason, 'DISCARDED', 'discard-deadletter');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId: id,
            fromStatus: dl.terminal_reason,
            toStatus: 'DISCARDED',
            event: 'DISCARDED',
            job: rowToDeadletter(dl),
            reason: 'discard-deadletter',
          },
          { client: c, query: (sql, p) => c.query(sql, p) },
        );
      }
      return true;
    }, client);
  }

  async reprocessDeadletter(
    id: string,
    options?: ReprocessDeadletterOptions,
    client?: PoolClient,
  ): Promise<void> {
    await this.reprocessDeadletterBatch([id], options, client);
  }

  async reprocessDeadletterBatch(
    ids: string[],
    options?: ReprocessDeadletterOptions,
    client?: PoolClient,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const opts: ReprocessDeadletterOptions = options ?? {};
    const retries = opts.retries ?? 3;
    if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 1 || retries > 50) {
      throw new Error(`Invalid retries '${retries}': must be an integer between 1 and 50`);
    }
    if (opts.dueTime !== undefined && opts.dueTime !== null) {
      if (!(opts.dueTime instanceof Date) || isNaN(opts.dueTime.getTime())) {
        throw new Error('Invalid dueTime: must be a valid Date object');
      }
    }
    const dueTime = opts.dueTime ?? null;
    const isTimer = dueTime !== null;

    return await this.#tx(async (c) => {
      const { rows } = await c.query<DeadletterDbRow>(
        'SELECT * FROM pgsch_deadletter_job WHERE id = ANY($1::text[]) FOR UPDATE',
        [ids],
      );
      if (rows.length !== ids.length) {
        const found = new Set(rows.map((r) => r.id));
        const missing = ids.filter((id) => !found.has(id));
        if (ids.length === 1) {
          throw new Error(`Deadletter job ${ids[0]} not found`);
        }
        throw new Error(`部分死信作业不存在: ${missing.slice(0, 5).join(', ')}`);
      }
      const cancelled = rows.filter((r) => r.terminal_reason === 'CANCELLED');
      if (cancelled.length > 0) {
        throw new CancelledJobReprocessError(cancelled.map((r) => r.id).join(', '));
      }
      if (opts.tenantId !== undefined) {
        const wrongTenant = rows.filter((r) => (r.tenant_id ?? '') !== (opts.tenantId ?? ''));
        if (wrongTenant.length > 0) {
          throw new Error(`存在非当前租户的死信作业: ${wrongTenant.map((r) => r.id).join(', ')}`);
        }
      }
      await c.query('DELETE FROM pgsch_deadletter_job WHERE id = ANY($1::text[])', [ids]);
      for (const dl of rows) {
        let cfg = dl.handler_cfg ?? {};
        if (opts.handlerCfgPatch && typeof opts.handlerCfgPatch === 'object') {
          cfg = deepMerge(cfg, opts.handlerCfgPatch);
        }

        await c.query(
          `INSERT INTO pgsch_job
             (id, status, handler_type, handler_cfg, retries, priority, exclusive_key,
              is_timer, due_time, repeat, end_date, suspended, category, app_module,
              tenant_id, dedupe_key, created_at)
           VALUES ($1,'READY',$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            dl.id,
            dl.handler_type,
            JSON.stringify(cfg),
            retries,
            dl.priority ?? 0,
            dl.exclusive_key ?? null,
            isTimer,
            dueTime,
            dl.repeat ?? null,
            dl.end_date ?? null,
            dl.suspended ?? false,
            dl.category,
            dl.app_module,
            dl.tenant_id,
            dl.dedupe_key,
            dl.original_created_at ?? dl.created_at ?? new Date(),
          ],
        );
        const reprocessReason = opts.executionToken
          ? `reprocess-deadletter:${opts.executionToken}`
          : 'reprocess-deadletter';
        await this.#history(c, dl.id, dl.terminal_reason, 'READY', reprocessReason);

        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: dl.id,
              fromStatus: dl.terminal_reason,
              toStatus: 'READY',
              event: 'REPROCESSED',
              job: rowToDeadletter(dl),
              reason: reprocessReason,
            },
            { client: c, query: (sql, p) => c.query(sql, p) },
          );
        }
      }
      await c.query('SELECT pg_notify($1,$2)', [this.channel, '']);
      return rows.length;
    }, client);
  }

  async safeReleaseExpiredLocks(opts: ResetExpiredOptions, now: Date, client?: PoolClient): Promise<ResetExpiredResult> {
    const result: ResetExpiredResult = {
      releasedIds: [],
      notExpiredIds: [],
      tokenMismatchIds: [],
      notFoundIds: [],
      releasedJobs: [],
    };
    let candidateIds = opts.candidateIds;

    await this.#tx(async (c) => {
      const tCond =
        opts.tenantId !== undefined
          ? opts.tenantId
            ? 'AND tenant_id = $2'
            : "AND (tenant_id IS NULL OR tenant_id = '')"
          : '';

      if (!candidateIds || candidateIds.length === 0) {
        const queryParams: unknown[] = [now];
        if (opts.tenantId) queryParams.push(opts.tenantId);
        const { rows: expiredRows } = await c.query<{ id: string }>(
          `SELECT id FROM pgsch_job WHERE status = 'LOCKED' AND lock_until < $1 ${tCond}`,
          queryParams,
        );
        candidateIds = expiredRows.map((r) => r.id);
      }
      if (candidateIds.length === 0) return;

      const params: unknown[] = [candidateIds];
      if (opts.tenantId) params.push(opts.tenantId);

      const { rows } = await c.query<JobDbRow>(
        `SELECT * FROM pgsch_job WHERE id = ANY($1::text[]) ${tCond} FOR UPDATE`,
        params,
      );
      const foundMap = new Map(rows.map((r) => [r.id, r]));

      for (const id of candidateIds) {
        const job = foundMap.get(id);
        if (!job) {
          result.notFoundIds.push(id);
          continue;
        }
        if (job.status !== 'LOCKED') {
          result.notExpiredIds.push(id);
          continue;
        }
        if (job.lock_until && job.lock_until.getTime() >= now.getTime()) {
          result.notExpiredIds.push(id);
          continue;
        }
        if (opts.expectedTokens && opts.expectedTokens[id]) {
          if (job.lock_token !== opts.expectedTokens[id]) {
            result.tokenMismatchIds.push(id);
            continue;
          }
        }
        if (opts.leaseSnapshots && opts.leaseSnapshots[id]) {
          const snap = opts.leaseSnapshots[id];
          if (snap.lockUntil && job.lock_until && job.lock_until.getTime() > new Date(snap.lockUntil).getTime()) {
            result.leaseChangedIds = result.leaseChangedIds ?? [];
            result.leaseChangedIds.push(id);
            continue;
          }
          if (snap.heartbeatAt && job.heartbeat_at && job.heartbeat_at.getTime() > new Date(snap.heartbeatAt).getTime()) {
            result.leaseChangedIds = result.leaseChangedIds ?? [];
            result.leaseChangedIds.push(id);
            continue;
          }
        }

        await c.query(
          `UPDATE pgsch_job
              SET status='READY', revision=revision+1, lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL
            WHERE id=$1`,
          [id],
        );
        await this.#history(c, id, 'LOCKED', 'READY', 'safe-release-expired-lock');
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: 'LOCKED',
              toStatus: 'READY',
              event: 'RESET_EXPIRED',
              job: rowToJob(job),
              lockToken: job.lock_token,
              reason: 'safe-release-expired-lock',
            },
            { client: c, query: (sql, p) => c.query(sql, p) },
          );
        }
        result.releasedIds.push(id);
        result.releasedJobs?.push({ id, tenantId: job.tenant_id ?? null });
      }
    }, client);

    return result;
  }

  async getEnabledCategories(): Promise<string[]> {
    const { rows } = await this.#pool.query<{ value: string[] }>(
      'SELECT value FROM pgsch_config WHERE key=$1',
      [CONFIG_KEY_CATEGORIES],
    );
    if (rows.length === 0) return [];
    const v = rows[0].value;
    return Array.isArray(v) ? v : [];
  }

  async setEnabledCategories(cats: string[]): Promise<void> {
    await this.#pool.query(
      `INSERT INTO pgsch_config (key, value, updated_at) VALUES ($1,$2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
      [CONFIG_KEY_CATEGORIES, JSON.stringify(cats)],
    );
  }

  async appendStateHistory(
    jobId: string,
    from: string | null,
    to: string,
    reason?: string | null,
  ): Promise<void> {
    await this.#history(this.#pool, jobId, from, to, reason ?? null);
  }

  async getStateHistory(jobId: string): Promise<StateHistoryEntry[]> {
    const { rows } = await this.#pool.query(
      'SELECT job_id, from_status, to_status, reason, created_at FROM pgsch_state_history WHERE job_id=$1 ORDER BY id',
      [jobId],
    );
    return rows.map((r) => ({
      jobId: r.job_id,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  async heartbeatNode(node: NodeInfo): Promise<void> {
    await this.#pool.query(
      `INSERT INTO pgsch_node (node_id, pid, host, heartbeat_at, config) VALUES ($1,$2,$3, now(), $4::jsonb)
       ON CONFLICT (node_id) DO UPDATE SET pid=EXCLUDED.pid, host=EXCLUDED.host, heartbeat_at=now(), config=COALESCE(EXCLUDED.config, pgsch_node.config)`,
      [node.nodeId, node.pid, node.host, node.config ? JSON.stringify(node.config) : null],
    );
  }

  async removeNode(nodeId: string): Promise<void> {
    await this.#pool.query('DELETE FROM pgsch_node WHERE node_id=$1', [nodeId]);
  }

  async listNodes(): Promise<NodeRow[]> {
    const { rows } = await this.#pool.query(
      'SELECT node_id, pid, host, heartbeat_at, config, created_at FROM pgsch_node ORDER BY created_at',
    );
    return rows.map((r: any) => ({
      nodeId: r.node_id,
      pid: r.pid,
      host: r.host,
      heartbeatAt: r.heartbeat_at,
      config: r.config ?? null,
      createdAt: r.created_at,
    }));
  }

  async pruneStaleNodes(now: Date, maxAgeMs: number): Promise<number> {
    const cutoff = new Date(now.getTime() - maxAgeMs);
    const { rowCount } = await this.#pool.query(
      'DELETE FROM pgsch_node WHERE heartbeat_at < $1',
      [cutoff],
    );
    return rowCount ?? 0;
  }

  async notify(channel: string, payload: string): Promise<void> {
    await this.#pool.query('SELECT pg_notify($1,$2)', [channel, payload]);
  }

  async listReadyJobs(): Promise<Job[]> {
    const { rows } = await this.#pool.query<JobDbRow>("SELECT * FROM pgsch_job WHERE status='READY' ORDER BY created_at");
    return rows.map(rowToJob);
  }

  async listLockedJobs(): Promise<Array<{ id: string; lockOwner: string | null; lockUntil: Date | null }>> {
    const { rows } = await this.#pool.query<{ id: string; lock_owner: string | null; lock_until: Date | null }>(
      "SELECT id, lock_owner, lock_until FROM pgsch_job WHERE status='LOCKED' ORDER BY created_at",
    );
    return rows.map((r) => ({ id: r.id, lockOwner: r.lock_owner, lockUntil: r.lock_until }));
  }

  async listDeadletter(): Promise<DeadletterRow[]> {
    return this.queryDeadletter();
  }

  async queryDeadletter(ids?: string[], tenantIds?: string[]): Promise<DeadletterRow[]> {
    const idCond = ids && ids.length > 0 ? 'AND id = ANY($1::text[])' : '';
    const tCond = tenantIds && tenantIds.length > 0 ? `AND tenant_id = ANY($${ids && ids.length > 0 ? 2 : 1}::text[])` : '';
    const params: unknown[] = [];
    if (ids && ids.length > 0) params.push(ids);
    if (tenantIds && tenantIds.length > 0) params.push(tenantIds);
    const { rows } = await this.#pool.query<DeadletterDbRow>(
      `SELECT * FROM pgsch_deadletter_job WHERE true ${idCond} ${tCond} ORDER BY created_at`,
      params,
    );
    return rows.map(rowToDeadletter);
  }

  async getDeadletter(id: string, client?: PoolClient): Promise<DeadletterRow | null> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const { rows } = await runner.query<DeadletterDbRow>(
      'SELECT * FROM pgsch_deadletter_job WHERE id=$1',
      [id],
    );
    return rows.length > 0 ? rowToDeadletter(rows[0]) : null;
  }

  async queryDeadletterPage(filter: DeadletterFilter, client?: PoolClient): Promise<DeadletterPageResult> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const conds: string[] = ['true'];
    const params: unknown[] = [];
    let i = 1;

    if (filter.ids && filter.ids.length > 0) {
      conds.push(`id = ANY($${i++}::text[])`);
      params.push(filter.ids);
    }
    if (filter.tenantIds && filter.tenantIds.length > 0) {
      conds.push(`tenant_id = ANY($${i++}::text[])`);
      params.push(filter.tenantIds);
    }
    if (filter.appModule) {
      conds.push(`app_module = $${i++}`);
      params.push(filter.appModule);
    }
    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      conds.push(`handler_type = ANY($${i++}::text[])`);
      params.push(filter.handlerTypes);
    }
    if (filter.terminalReason) {
      conds.push(`terminal_reason = $${i++}`);
      params.push(filter.terminalReason);
    }
    if (filter.errorSignature) {
      conds.push(`error_signature = $${i++}`);
      params.push(filter.errorSignature);
    }
    if (filter.searchKeyword) {
      conds.push(`(id ILIKE $${i} OR error_msg ILIKE $${i} OR error_signature ILIKE $${i})`);
      params.push(`%${filter.searchKeyword}%`);
      i++;
    }
    if (filter.fromDate) {
      conds.push(`created_at >= $${i++}`);
      params.push(filter.fromDate);
    }
    if (filter.toDate) {
      conds.push(`created_at <= $${i++}`);
      params.push(filter.toDate);
    }

    const whereClause = conds.join(' AND ');
    const countRes = await runner.query<{ count: string }>(
      `SELECT count(*)::text as count FROM pgsch_deadletter_job WHERE ${whereClause}`,
      params,
    );
    const total = Number.parseInt(countRes.rows[0]?.count ?? '0', 10);

    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 200);
    const offset = Math.max(filter.offset ?? 0, 0);
    const orderCol = filter.orderBy === 'id' ? 'id' : 'created_at';
    const orderDir = filter.orderDirection === 'ASC' ? 'ASC' : 'DESC';

    const dataParams = [...params, limit, offset];
    const { rows } = await runner.query<DeadletterDbRow>(
      `SELECT * FROM pgsch_deadletter_job WHERE ${whereClause} ORDER BY ${orderCol} ${orderDir} LIMIT $${i++} OFFSET $${i++}`,
      dataParams,
    );

    return {
      items: rows.map(rowToDeadletter),
      total,
    };
  }

  async aggregateDeadletterSignatures(
    filter: DeadletterFilter,
    client?: PoolClient,
  ): Promise<DeadletterSignatureSummary[]> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const conds: string[] = ["terminal_reason = 'RETRY_EXHAUSTED'"];
    const params: unknown[] = [];
    let i = 1;

    if (filter.tenantIds && filter.tenantIds.length > 0) {
      conds.push(`tenant_id = ANY($${i++}::text[])`);
      params.push(filter.tenantIds);
    }
    if (filter.appModule) {
      conds.push(`app_module = $${i++}`);
      params.push(filter.appModule);
    }
    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      conds.push(`handler_type = ANY($${i++}::text[])`);
      params.push(filter.handlerTypes);
    }
    if (filter.fromDate) {
      conds.push(`created_at >= $${i++}`);
      params.push(filter.fromDate);
    }
    if (filter.toDate) {
      conds.push(`created_at <= $${i++}`);
      params.push(filter.toDate);
    }

    const whereClause = conds.join(' AND ');
    const { rows } = await runner.query<{
      error_signature: string | null;
      handler_type: string;
      sample_error_msg: string | null;
      count: string;
      first_occurred_at: Date;
      last_occurred_at: Date;
      tenants: string[] | null;
    }>(
      `SELECT coalesce(error_signature, 'UNKNOWN_ERROR') as error_signature,
              handler_type,
              (array_agg(error_msg))[1] as sample_error_msg,
              count(*)::text as count,
              min(created_at) as first_occurred_at,
              max(created_at) as last_occurred_at,
              array_agg(DISTINCT tenant_id) FILTER (WHERE tenant_id IS NOT NULL AND tenant_id <> '') as tenants
         FROM pgsch_deadletter_job
        WHERE ${whereClause}
        GROUP BY coalesce(error_signature, 'UNKNOWN_ERROR'), handler_type
        ORDER BY count(*) DESC`,
      params,
    );

    return rows.map((r) => ({
      errorSignature: r.error_signature ?? 'UNKNOWN_ERROR',
      handlerType: r.handler_type,
      sampleErrorMessage: r.sample_error_msg ?? '',
      count: Number.parseInt(r.count, 10),
      firstOccurredAt: r.first_occurred_at,
      lastOccurredAt: r.last_occurred_at,
      affectedTenants: r.tenants ?? [],
    }));
  }

  async lockJobOrDeadletter(
    id: string,
    client?: PoolClient,
  ): Promise<{
    id: string;
    kind: 'job' | 'deadletter';
    tenantId?: string | null;
    terminalReason?: string | null;
    handlerType?: string;
    handlerCfg?: Record<string, unknown>;
    status?: 'LOCKED' | 'READY';
    lockUntil?: Date | null;
    lockOwner?: string | null;
    retries?: number;
    dueTime?: Date | null;
    isTimer?: boolean;
    suspended?: boolean;
    endDate?: Date | null;
    repeat?: string | null;
    scheduledTime?: Date | null;
    revision?: number;
  } | null> {
    return await this.#tx(async (c) => {
      // 优先加锁死信表
      const dlRes = await c.query<DeadletterDbRow>(
        'SELECT * FROM pgsch_deadletter_job WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (dlRes.rows.length > 0) {
        const row = dlRes.rows[0];
        return {
          id: row.id,
          kind: 'deadletter',
          tenantId: row.tenant_id,
          terminalReason: row.terminal_reason,
          handlerType: row.handler_type,
          handlerCfg: row.handler_cfg ?? {},
          status: 'READY',
          lockUntil: null,
          lockOwner: null,
          retries: row.retries,
          dueTime: null,
          isTimer: false,
          suspended: false,
          endDate: row.end_date,
          repeat: row.repeat,
          scheduledTime: null,
          revision: 1,
        };
      }
      // 其次加锁活动 Job 表
      const jobRes = await c.query<JobDbRow>(
        'SELECT * FROM pgsch_job WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (jobRes.rows.length > 0) {
        const row = jobRes.rows[0];
        return {
          id: row.id,
          kind: 'job',
          tenantId: row.tenant_id,
          terminalReason: null,
          handlerType: row.handler_type,
          handlerCfg: row.handler_cfg ?? {},
          status: row.status === 'LOCKED' ? 'LOCKED' : 'READY',
          lockUntil: row.lock_until,
          lockOwner: row.lock_owner,
          retries: row.retries,
          dueTime: row.due_time,
          isTimer: row.is_timer,
          suspended: row.suspended,
          endDate: row.end_date,
          repeat: row.repeat,
          scheduledTime: row.scheduled_time,
          revision: row.revision,
        };
      }
      return null;
    }, client);
  }

  async countByStatus(): Promise<{ ready: number; locked: number; timer: number; deadletter: number }> {
    const { rows } = await this.#pool.query<{
      ready: string;
      locked: string;
      timer: string;
      deadletter: string;
    }>(
      `SELECT
         (SELECT count(*) FROM pgsch_job WHERE status='READY' AND is_timer=false) AS ready,
         (SELECT count(*) FROM pgsch_job WHERE status='LOCKED')                   AS locked,
         (SELECT count(*) FROM pgsch_job WHERE status='READY' AND is_timer=true)  AS timer,
         (SELECT count(*) FROM pgsch_deadletter_job)                              AS deadletter`,
    );
    const r = rows[0];
    return {
      ready: Number(r.ready),
      locked: Number(r.locked),
      timer: Number(r.timer),
      deadletter: Number(r.deadletter),
    };
  }

  // ── 管理 API（unacquire / simulate-crash，R18 引擎对齐）────────────────
  async unacquire(lockOwner: string | null, opts?: { tenantId?: string | null }): Promise<number> {
    return this.#tx(async (c) => {
      const tenantCond = opts && opts.tenantId !== undefined ? 'AND tenant_id = $2' : '';
      const { rows } = await c.query<{ id: string }>(
        `UPDATE pgsch_job
            SET status='READY', lock_owner=NULL, lock_token=NULL, lock_until=NULL, locked_at=NULL, heartbeat_at=NULL
          WHERE status='LOCKED' AND cancel_requested=false AND ($1::text IS NULL OR lock_owner=$1) ${tenantCond}
          RETURNING id`,
        opts && opts.tenantId !== undefined ? [lockOwner, opts.tenantId] : [lockOwner],
      );
      if (rows.length > 0) {
        await c.query(
          `INSERT INTO pgsch_state_history (job_id, from_status, to_status, reason)
           SELECT unnest($1::text[]), 'LOCKED', 'READY', 'unacquire'`,
          [rows.map((r) => r.id)],
        );
      }
      return rows.length;
    });
  }

  async simulateCrash(jobId: string, now: Date): Promise<void> {
    // 把 job 置为带过期锁的 LOCKED（READY 也置，模拟节点持锁后崩溃，供 resetExpired 回收）。
    await this.#pool.query(
      `UPDATE pgsch_job
          SET status='LOCKED', lock_owner=COALESCE(lock_owner,'simulated-crash-node'),
              lock_until=$2, heartbeat_at=$2, locked_at=COALESCE(locked_at,$2)
        WHERE id=$1`,
      [jobId, new Date(now.getTime() - 1)],
    );
  }

  // ── UI 数据面（08）─────────────────────────────────────────────────
  async listRunningJobs(): Promise<RunningJob[]> {
    const { rows } = await this.#pool.query<JobDbRow>(
      "SELECT * FROM pgsch_job WHERE status='LOCKED' ORDER BY locked_at NULLS LAST",
    );
    return rows.map((r) => ({
      id: r.id,
      handlerType: r.handler_type,
      lockOwner: r.lock_owner,
      lockedAt: r.locked_at,
      heartbeatAt: r.heartbeat_at,
      lockUntil: r.lock_until,
      category: r.category,
      lockToken: null,
      tenantId: r.tenant_id,
      retries: r.retries,
      appModule: r.app_module,
    }));
  }

  async suspectedDeadJobs(now: Date = new Date(), thresholdMs: number = 60_000, tenantId?: string): Promise<RunningJob[]> {
    const safeNow = now instanceof Date ? now : new Date();
    const safeThreshold = typeof thresholdMs === 'number' ? thresholdMs : 60_000;
    const cutoff = new Date(safeNow.getTime() - safeThreshold);
    const tenantCond = tenantId !== undefined ? 'AND tenant_id = $2' : '';
    const params: unknown[] = [cutoff];
    if (tenantId !== undefined) params.push(tenantId);
    const { rows } = await this.#pool.query<JobDbRow>(
      `SELECT * FROM pgsch_job
        WHERE status='LOCKED' AND heartbeat_at IS NOT NULL AND heartbeat_at < $1 ${tenantCond}
        ORDER BY heartbeat_at`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      handlerType: r.handler_type,
      lockOwner: r.lock_owner,
      lockedAt: r.locked_at,
      heartbeatAt: r.heartbeat_at,
      lockUntil: r.lock_until,
      category: r.category,
      lockToken: null,
      tenantId: r.tenant_id,
      retries: r.retries,
      appModule: r.app_module,
    }));
  }

  async attentionSummary(now: Date, thresholdMs: number, tenantId?: string): Promise<AttentionSummary> {
    const cutoff = new Date(now.getTime() - thresholdMs);
    const dlTenantCond = tenantId !== undefined ? 'WHERE tenant_id = $2' : '';
    const jobTenantCond = tenantId !== undefined ? 'AND tenant_id = $2' : '';
    const params: unknown[] = [cutoff];
    if (tenantId !== undefined) params.push(tenantId);
    const { rows } = await this.#pool.query<{ deadletter: string; suspected: string; retrying: string }>(
      `SELECT
         (SELECT count(*) FROM pgsch_deadletter_job ${dlTenantCond})                                   AS deadletter,
         (SELECT count(*) FROM pgsch_job
            WHERE status='LOCKED' AND heartbeat_at IS NOT NULL AND heartbeat_at < $1 ${jobTenantCond})  AS suspected,
         (SELECT count(*) FROM pgsch_job WHERE status='READY' AND due_time IS NOT NULL ${jobTenantCond}) AS retrying`,
      params,
    );
    const r = rows[0];
    return {
      deadletter: Number(r.deadletter),
      suspectedDead: Number(r.suspected),
      retrying: Number(r.retrying),
    };
  }

  async listTimers(): Promise<TimerInfo[]> {
    const { rows } = await this.#pool.query(
      `SELECT id, due_time, repeat, end_date, handler_type, cancel_requested
         FROM pgsch_job WHERE status='READY' AND is_timer=true ORDER BY due_time`,
    );
    return rows.map((r) => ({
      id: r.id,
      dueTime: r.due_time,
      repeat: r.repeat,
      endDate: r.end_date,
      handlerType: r.handler_type,
      cancelRequested: r.cancel_requested,
    }));
  }

  // ── v0.43 运维与调度干预原语 ─────────────────────────────────────────
  async requestImmediateExecution(
    jobId: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; now?: Date },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.#tx(async (c) => {
      const { rows } = await c.query<JobDbRow>(
        'SELECT * FROM pgsch_job WHERE id = $1 FOR UPDATE',
        [jobId],
      );
      if (rows.length === 0) {
        return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      }
      const current = rows[0];
      if (opts?.tenantId !== undefined && current.tenant_id !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (current.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (current.status === 'LOCKED') {
        return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      }
      if (current.suspended) {
        return { outcome: 'REJECTED', reason: 'JOB_SUSPENDED' };
      }
      if (current.cancel_requested) {
        return { outcome: 'REJECTED', reason: 'JOB_CANCELLED' };
      }
      const now = opts?.now ?? new Date();
      const updateRes = await c.query<JobDbRow>(
        `UPDATE pgsch_job
            SET status='READY', due_time=$2, waiting_reason=NULL, revision=revision+1
          WHERE id=$1
          RETURNING *`,
        [jobId, now],
      );
      const updatedJob = rowToJob(updateRes.rows[0]);
      await this.#history(c, jobId, current.status, 'READY', 'immediate-execution');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId,
            fromStatus: current.status,
            toStatus: 'READY',
            event: 'REPROCESSED',
            job: updatedJob,
            reason: 'immediate-execution',
          },
          { client: c, query: (sql, p) => c.query(sql, p) },
        );
      }
      await c.query('SELECT pg_notify($1,$2)', [this.channel, '']);
      return { outcome: 'ACCEPTED', job: updatedJob };
    }, client);
  }

  async rescheduleTimerV2(
    jobId: string,
    dueTime: Date,
    opts?: { expectedRevision?: number; tenantId?: string | null; now?: Date },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.#tx(async (c) => {
      const { rows } = await c.query<JobDbRow>(
        'SELECT * FROM pgsch_job WHERE id = $1 FOR UPDATE',
        [jobId],
      );
      if (rows.length === 0) {
        return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      }
      const current = rows[0];
      if (opts?.tenantId !== undefined && current.tenant_id !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (current.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (current.status === 'LOCKED') {
        return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      }
      if (current.is_timer !== true) {
        return { outcome: 'REJECTED', reason: 'NOT_A_TIMER' };
      }
      if (current.suspended) {
        return { outcome: 'REJECTED', reason: 'JOB_SUSPENDED' };
      }
      const now = opts?.now ?? new Date();
      if (dueTime.getTime() <= now.getTime()) {
        return { outcome: 'REJECTED', reason: 'PAST_DUE_TIME' };
      }
      if (current.end_date && dueTime.getTime() >= current.end_date.getTime()) {
        return { outcome: 'REJECTED', reason: 'EXCEEDS_END_DATE' };
      }
      const updateRes = await c.query<JobDbRow>(
        `UPDATE pgsch_job
            SET due_time=$2, revision=revision+1
          WHERE id=$1
          RETURNING *`,
        [jobId, dueTime],
      );
      const updatedJob = rowToJob(updateRes.rows[0]);
      await this.#history(c, jobId, current.status, current.status, `reschedule-timer due=${dueTime.toISOString()}`);
      return { outcome: 'ACCEPTED', job: updatedJob };
    }, client);
  }

  async cancelJobV2(
    jobId: string,
    reason: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; mustBeTimer?: boolean },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.#tx(async (c) => {
      const { rows } = await c.query<JobDbRow>(
        'SELECT * FROM pgsch_job WHERE id = $1 FOR UPDATE',
        [jobId],
      );
      if (rows.length === 0) {
        return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      }
      const current = rows[0];
      if (opts?.tenantId !== undefined && current.tenant_id !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (current.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (current.status === 'LOCKED') {
        return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      }
      if (opts?.mustBeTimer && current.is_timer !== true) {
        return { outcome: 'REJECTED', reason: 'NOT_A_TIMER' };
      }
      await this.moveToDeadletter(
        jobId,
        'CANCELLED',
        { cancelReason: reason },
        c,
      );
      return { outcome: 'ACCEPTED' };
    }, client);
  }

  async queryJobsPage(filter: JobPageFilter, client?: PoolClient): Promise<JobPageResult> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const conds: string[] = ['true'];
    const params: unknown[] = [];
    let i = 1;

    if (filter.ids && filter.ids.length > 0) {
      conds.push(`id = ANY($${i++}::text[])`);
      params.push(filter.ids);
    }

    if (filter.scopeMode === 'tenant') {
      if (filter.tenantId !== undefined) {
        conds.push(`tenant_id = $${i++}`);
        params.push(filter.tenantId ?? '');
      }
    } else if (filter.scopeMode === 'system') {
      conds.push("(tenant_id IS NULL OR tenant_id = '')");
    }

    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      conds.push(`handler_type = ANY($${i++}::text[])`);
      params.push(filter.handlerTypes);
    }

    if (filter.status) {
      conds.push(`status = $${i++}`);
      params.push(filter.status);
    }

    if (filter.suspended !== undefined) {
      conds.push(`suspended = $${i++}`);
      params.push(filter.suspended);
    }

    if (filter.readyOnly) {
      const now = filter.now ?? new Date();
      conds.push(`status = 'READY' AND suspended = false AND (due_time IS NULL OR due_time <= $${i++})`);
      params.push(now);
    }

    if (filter.isTimer !== undefined) {
      conds.push(`is_timer = $${i++}`);
      params.push(filter.isTimer);
    }

    if (filter.waitingReason !== undefined) {
      if (filter.waitingReason === null) {
        conds.push('waiting_reason IS NULL');
      } else {
        conds.push(`waiting_reason = $${i++}`);
        params.push(filter.waitingReason);
      }
    }

    if (filter.overdueOnly) {
      const now = filter.now ?? new Date();
      conds.push(`status = 'READY' AND suspended = false AND due_time IS NOT NULL AND due_time < $${i++}`);
      params.push(now);
    }

    if (filter.exclusiveOnly) {
      conds.push('exclusive_key IS NOT NULL');
    }

    if (filter.dueBefore) {
      conds.push(`due_time IS NOT NULL AND due_time <= $${i++}`);
      params.push(filter.dueBefore);
    }

    if (filter.dueAfter) {
      conds.push(`due_time IS NOT NULL AND due_time >= $${i++}`);
      params.push(filter.dueAfter);
    }

    if (filter.diagnosticType) {
      const now = filter.now ?? new Date();
      const overdueCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.overdueMs ?? 60_000));
      const longRunCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.longRunMs ?? 300_000));
      const heartbeatCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.heartbeatTimeoutMs ?? 90_000));
      const exclusiveWaitCond = `(status = 'READY' AND suspended = false AND exclusive_key IS NOT NULL AND EXISTS (SELECT 1 FROM pgsch_job ex_l WHERE ex_l.status = 'LOCKED' AND ex_l.exclusive_key = pgsch_job.exclusive_key))`;

      const diag = String(filter.diagnosticType).toUpperCase();
      if (diag === 'OVERDUE') {
        conds.push(`(status = 'READY' AND suspended = false AND due_time IS NOT NULL AND due_time <= $${i++})`);
        params.push(overdueCutoff);
      } else if (diag === 'LONG_RUNNING') {
        conds.push(`(status = 'LOCKED' AND locked_at IS NOT NULL AND locked_at <= $${i++})`);
        params.push(longRunCutoff);
      } else if (diag === 'HEARTBEAT_TIMEOUT') {
        conds.push(`(status = 'LOCKED' AND (heartbeat_at IS NULL OR heartbeat_at <= $${i++}))`);
        params.push(heartbeatCutoff);
      } else if (diag === 'EXCLUSIVE_WAIT') {
        conds.push(exclusiveWaitCond);
      } else if (diag === 'ALL') {
        const c1 = `(status = 'READY' AND suspended = false AND due_time IS NOT NULL AND due_time <= $${i++})`;
        params.push(overdueCutoff);
        const c2 = `(status = 'LOCKED' AND locked_at IS NOT NULL AND locked_at <= $${i++})`;
        params.push(longRunCutoff);
        const c3 = `(status = 'LOCKED' AND (heartbeat_at IS NULL OR heartbeat_at <= $${i++}))`;
        params.push(heartbeatCutoff);
        conds.push(`(${c1} OR ${c2} OR ${c3} OR ${exclusiveWaitCond})`);
      }
    }

    if (filter.searchKeyword) {
      conds.push(`(id ILIKE $${i} OR handler_type ILIKE $${i} OR exclusive_key ILIKE $${i})`);
      params.push(`%${filter.searchKeyword}%`);
      i++;
    }

    const whereClause = conds.join(' AND ');

    const countRes = await runner.query<{ total: string }>(
      `SELECT count(*) as total FROM pgsch_job WHERE ${whereClause}`,
      params,
    );
    const total = parseInt(countRes.rows[0]?.total ?? '0', 10);

    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);

    let orderField = 'created_at';
    if (filter.orderBy === 'dueTime') orderField = 'due_time';
    else if (filter.orderBy === 'priority') orderField = 'priority';
    else if (filter.orderBy === 'id') orderField = 'id';

    const orderDir = filter.orderDirection === 'ASC' ? 'ASC' : 'DESC';
    const pageParams = [...params, limit, offset];

    const dataRes = await runner.query<JobDbRow>(
      `SELECT * FROM pgsch_job
        WHERE ${whereClause}
        ORDER BY ${orderField} ${orderDir} NULLS LAST, id ASC
        LIMIT $${i++} OFFSET $${i++}`,
      pageParams,
    );

    return {
      items: dataRes.rows.map(rowToJob),
      total,
    };
  }

  async getJobsSummary(
    scope: { tenantId?: string | null; scopeMode?: 'tenant' | 'system' | 'all'; now?: Date; scheduledDelayThresholdMs?: number; longRunThresholdMs?: number; heartbeatTimeoutMs?: number },
    client?: PoolClient,
  ): Promise<JobsSummaryResult> {
    const runner = client ? wrapClientSql(client, this.tablePrefix) : this.#pool;
    const asOf = scope.now ?? new Date();
    const scheduledDelayCutoff = new Date(asOf.getTime() - (scope.scheduledDelayThresholdMs ?? 60000));
    const longRunCutoff = new Date(asOf.getTime() - (scope.longRunThresholdMs ?? 300000));
    const heartbeatCutoff = new Date(asOf.getTime() - (scope.heartbeatTimeoutMs ?? 60000));

    let tenantCond = '';
    const params: unknown[] = [asOf, scheduledDelayCutoff, longRunCutoff, heartbeatCutoff];
    if (scope.scopeMode === 'tenant') {
      params.push(scope.tenantId ?? '');
      tenantCond = 'AND tenant_id = $5';
    } else if (scope.scopeMode === 'system') {
      tenantCond = "AND (tenant_id IS NULL OR tenant_id = '')";
    }

    const { rows } = await runner.query<{
      ready: string;
      locked: string;
      timer_waiting: string;
      retry_waiting: string;
      overdue: string;
      attention: string;
      oldest_waiting_ms: string | null;
    }>(
      `SELECT
         COUNT(*) FILTER (
           WHERE status = 'READY' AND suspended = false AND cancel_requested = false
             AND (due_time IS NULL OR due_time <= $1)
         ) AS ready,
         COUNT(*) FILTER (
           WHERE status = 'LOCKED'
         ) AS locked,
         COUNT(*) FILTER (
           WHERE status = 'READY' AND suspended = false AND is_timer = true AND due_time > $1
             AND (waiting_reason IS NULL OR waiting_reason = 'SCHEDULE')
         ) AS timer_waiting,
         COUNT(*) FILTER (
           WHERE status = 'READY' AND suspended = false AND waiting_reason = 'RETRY_BACKOFF' AND due_time > $1
         ) AS retry_waiting,
         COUNT(*) FILTER (
           WHERE status = 'READY' AND suspended = false AND due_time IS NOT NULL AND due_time < $1
         ) AS overdue,
         COUNT(*) FILTER (
           WHERE (status = 'READY' AND suspended = false AND due_time IS NOT NULL AND due_time < $2)
              OR (status = 'LOCKED' AND locked_at IS NOT NULL AND locked_at < $3)
              OR (status = 'LOCKED' AND heartbeat_at IS NOT NULL AND heartbeat_at < $4)
              OR (status = 'LOCKED' AND lock_until IS NOT NULL AND lock_until < $1)
         ) AS attention,
         MAX(
           CASE
             WHEN status = 'READY' AND suspended = false AND cancel_requested = false
                  AND (due_time IS NULL OR due_time <= $1)
             THEN EXTRACT(EPOCH FROM ($1 - COALESCE(due_time, created_at))) * 1000
             ELSE NULL
           END
         ) AS oldest_waiting_ms
       FROM pgsch_job
       WHERE true ${tenantCond}`,
      params,
    );

    const r = rows[0];
    return {
      ready: parseInt(r?.ready ?? '0', 10),
      locked: parseInt(r?.locked ?? '0', 10),
      timerWaiting: parseInt(r?.timer_waiting ?? '0', 10),
      retryWaiting: parseInt(r?.retry_waiting ?? '0', 10),
      overdue: parseInt(r?.overdue ?? '0', 10),
      attention: parseInt(r?.attention ?? '0', 10),
      oldestWaitingMs: r?.oldest_waiting_ms ? Math.max(0, Math.round(parseFloat(r.oldest_waiting_ms))) : null,
      asOf,
    };
  }
}
