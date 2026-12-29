// ─────────────────────────────────────────────────────────────────────────────
// scheduler.ts — 门面：装配所有部件，宿主唯一入口
//
// 「谁执行」交给 DB（SKIP LOCKED）；「何时醒」交给 signal-listener（NOTIFY）+ timer-loop；
// 内核不感知 BPMN/handler 语义。
// ─────────────────────────────────────────────────────────────────────────────
import { hostname } from 'node:os';
import type { PoolClient } from 'pg';
import type { JobStorage, EnqueueResult, JobFilter } from './storage/storage.ts';
import type { CreateJobInput, Job, SchedulerMonitor, ReprocessDeadletterOptions, JobPageFilter, JobPageResult, JobsSummaryResult } from './types.ts';
import type { SchedulerConfig, ResolvedConfig } from './config.ts';
import { resolveConfig } from './config.ts';
import type { Clock } from './core/clock.ts';
import { SystemClock } from './core/clock.ts';
import { HandlerRegistry } from './handlers/registry.ts';
import type { JobHandlerRegistry } from './types.ts';
import { AbortRegistry } from './core/abort-registry.ts';
import { Executor } from './core/executor.ts';
import type { JobExecutionObserver } from './core/executor.ts';
import { HeartbeatProcess } from './core/heartbeat-process.ts';
import { AcquireLoop } from './core/acquire-loop.ts';
import { TimerLoop } from './core/timer-loop.ts';
import { SignalListener } from './storage/pg/signal-listener.ts';
import type { SignalSource } from './storage/pg/signal-listener.ts';
import type { NextRepeat } from './core/repeat.ts';

export interface SchedulerDeps {
  storage: JobStorage;
  registry?: JobHandlerRegistry;
  clock?: Clock;
  config?: SchedulerConfig;
  /** 提供则启用 LISTEN/NOTIFY 唤醒（PG 连接源）；缺省则仅靠兜底轮询 + 本机 trigger。 */
  signalSource?: SignalSource;
  /** Execution observation hooks injected by the host runtime. */
  observer?: JobExecutionObserver | null;
  /** timer repeat 重算函数（宿主注入以支持 cron 等扩展；默认 ISO R 重复）。 */
  computeRepeat?: (repeat: string, base: Date) => NextRepeat | null;
}

const ABORT_PREFIX = 'abort:';

export class Scheduler {
  readonly handlers: JobHandlerRegistry;
  readonly #storage: JobStorage;
  readonly #clock: Clock;
  readonly #cfg: ResolvedConfig;
  readonly #abortRegistry: AbortRegistry;
  readonly #heartbeat: HeartbeatProcess;
  readonly #executor: Executor;
  readonly #acquireLoop: AcquireLoop;
  readonly #timerLoop: TimerLoop;
  readonly #listener: SignalListener | null;

  #started = false;
  #bootstrapTimer: ReturnType<typeof setInterval> | null = null;
  #timerTimer: ReturnType<typeof setInterval> | null = null;
  #nodeTimer: ReturnType<typeof setInterval> | null = null;
  #resetTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: SchedulerDeps) {
    this.#storage = deps.storage;
    this.#clock = deps.clock ?? new SystemClock();
    this.#cfg = resolveConfig(deps.config, deps.storage.channel);
    if (this.#storage.channel && this.#cfg.channel !== this.#storage.channel) {
      throw new Error(
        `Scheduler 与 Storage 的通知频道不一致: scheduler=${this.#cfg.channel}, storage=${this.#storage.channel}`,
      );
    }
    this.handlers = deps.registry ?? new HandlerRegistry();
    this.#abortRegistry = new AbortRegistry();
    this.#heartbeat = new HeartbeatProcess(this.#storage, this.#clock, this.#cfg);
    this.#executor = new Executor(this.handlers, this.#storage, this.#abortRegistry, this.#clock, this.#cfg, deps.observer ?? null, this.#heartbeat, deps.computeRepeat);
    this.#acquireLoop = new AcquireLoop(this.#storage, this.#executor, this.#clock, this.#cfg, () =>
      this.#storage.getEnabledCategories(),
    );
    this.#timerLoop = new TimerLoop(this.#acquireLoop);
    this.#listener = deps.signalSource ? new SignalListener(deps.signalSource, this.#cfg.channel) : null;
    Object.seal(this);
  }

  /** 本实例节点标识。 */
  get nodeId(): string {
    return this.#cfg.nodeId;
  }

  /**
   * 注册执行观测钩子（宿主注入，支持多个 observer 链式组合）。
   */
  addObserver(observer: JobExecutionObserver): () => void {
    return this.#executor.addObserver(observer);
  }

  private getNodeConfig(): Record<string, unknown> {
    return {
      batchSize: this.#cfg.batchSize,
      bootstrapPollMs: this.#cfg.bootstrapPollMs,
      lockDurationMs: this.#cfg.lockDurationMs,
      nodeHeartbeatMs: this.#cfg.nodeHeartbeatMs,
      timerPollMs: this.#cfg.timerPollMs,
      resetPollMs: this.#cfg.resetPollMs,
      heartbeatMs: this.#cfg.heartbeatMs,
      channel: this.#cfg.channel,
    };
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;

    await this.#storage.heartbeatNode({
      nodeId: this.#cfg.nodeId,
      pid: process.pid,
      host: hostname(),
      config: this.getNodeConfig(),
    });
    // 启动即清理一次失活节点（对账，R17）。
    await this.pruneStaleNodes();

    if (this.#listener) {
      this.#listener.onSignal((payload) => {
        if (payload.startsWith(ABORT_PREFIX)) {
          this.#abortRegistry.abort(payload.slice(ABORT_PREFIX.length), 'remote cancel');
        } else {
          this.#acquireLoop.trigger();
        }
      });
      await this.#listener.start();
    }

    this.#bootstrapTimer = this.interval(() => this.#acquireLoop.trigger(), this.#cfg.bootstrapPollMs);
    this.#timerTimer = this.interval(() => void this.runTimerTick().then(() => this.#acquireLoop.trigger()), this.#cfg.timerPollMs);
    this.#nodeTimer = this.interval(
      () => void this.nodeHeartbeatAndPrune(),
      this.#cfg.nodeHeartbeatMs,
    );
    // 超时锁回收（R12）：周期把 lock_until 已过期的 LOCKED job 回 READY，让其它节点可接管崩溃节点的执行。
    this.#resetTimer = this.interval(
      () => void this.resetExpired(),
      this.#cfg.resetPollMs,
    );
    // 节点内中心化心跳：统一给本节点 in-flight job 续租（heartbeatMs<=0 时 no-op）。
    this.#heartbeat.start();

    // 启动即排空一轮（补偿 down 期间累积）。
    this.#acquireLoop.trigger();
  }

  /** 心跳 + 顺带清理失活节点（多实例各做一次，DELETE 幂等安全）。 */
  private async nodeHeartbeatAndPrune(): Promise<void> {
    await this.#storage.heartbeatNode({
      nodeId: this.#cfg.nodeId,
      pid: process.pid,
      host: hostname(),
      config: this.getNodeConfig(),
    });
    await this.pruneStaleNodes();
  }

  /** 删除心跳超过 3×心跳周期未更新的节点（防误删：正常节点每周期一跳）。 */
  private async pruneStaleNodes(): Promise<void> {
    try {
      const maxAge = Math.max(this.#cfg.nodeHeartbeatMs, 5000) * 3;
      await this.#storage.pruneStaleNodes(this.#clock.now(), maxAge);
    } catch {
      /* prune 失败不影响心跳/调度主链路 */
    }
  }

  private interval(fn: () => void, ms: number): ReturnType<typeof setInterval> {
    const t = setInterval(fn, ms);
    if (typeof t.unref === 'function') t.unref();
    return t;
  }

  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    if (this.#bootstrapTimer) clearInterval(this.#bootstrapTimer);
    if (this.#timerTimer) clearInterval(this.#timerTimer);
    if (this.#nodeTimer) clearInterval(this.#nodeTimer);
    if (this.#resetTimer) clearInterval(this.#resetTimer);
    this.#heartbeat.stop();
    this.#bootstrapTimer = null;
    this.#timerTimer = null;
    this.#nodeTimer = null;
    this.#resetTimer = null;
    if (this.#listener) await this.#listener.stop();
    await this.#storage.removeNode(this.#cfg.nodeId).catch(() => undefined);
  }

  // ── 入队 ──────────────────────────────────────────────────────────
  async enqueue(input: CreateJobInput): Promise<EnqueueResult> {
    const resolved = { ...input, appModule: input.appModule ?? this.#cfg.appModule };
    const result = await this.#storage.createJob(resolved);
    // 立即可取才唤醒；定时 job 到期由 timer-loop 兜底触发取件。
    if (result.outcome === 'created' && !input.dueTime) this.#acquireLoop.trigger();
    return result;
  }

  /** 创建定时 job（dueTime 到期后才可取）。合并模型下即 enqueue + dueTime。 */
  async schedule(input: CreateJobInput & { dueTime: Date }): Promise<Job> {
    const resolved = { ...input, appModule: input.appModule ?? this.#cfg.appModule };
    const result = await this.#storage.createJob(resolved);
    return result.job;
  }

  /** 在宿主底层连接（事务）内入队：与宿主业务写原子。 */
  async enqueueInTx(client: PoolClient, input: CreateJobInput): Promise<EnqueueResult> {
    const resolved = { ...input, appModule: input.appModule ?? this.#cfg.appModule };
    return this.#storage.enqueueInTx(client, resolved);
  }

  // ── 通用批量原语（宿主级联清理/挂起）────────────────────────────────
  async deleteJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    return this.#storage.deleteJobs(filter, client);
  }

  async suspendJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    return this.#storage.suspendJobs(filter, client);
  }

  async resumeJobs(filter: JobFilter, client?: PoolClient): Promise<number> {
    const n = await this.#storage.resumeJobs(filter, client);
    this.#acquireLoop.trigger();
    return n;
  }

  async queryJobs(filter: JobFilter, client?: PoolClient): Promise<Job[]> {
    const jobs = await this.#storage.queryJobs(filter, client);
    return (jobs ?? []).map((j) => ({ ...j, lockToken: null }));
  }

  // ── 取消（R13/R14）────────────────────────────────────────────────
  async abort(jobId: string, reason: string): Promise<void> {
    await this.#storage.markCancelRequested(jobId, reason);
    const abortedLocally = this.#abortRegistry.abort(jobId, reason);
    await this.#storage.notify(this.#cfg.channel, `${ABORT_PREFIX}${jobId}`);
    if (!abortedLocally) await this.#storage.finalizeCancellation(jobId, reason);
  }

  // ── 管理 API（R18）─────────────────────────────────────────────────
  /** 手动执行一个已取锁的 job（引擎测试/管理用，绕过取件）。 */
  async execute(job: Job): Promise<void> {
    await this.#executor.execute(job);
  }

  /** 手动取锁执行一个 READY job（与轮询共用取锁原语，不双执行）。支持原子校验 expectedExecutionToken 与权威租户 tenantId。 */
  async executeJob(jobId: string, options?: { expectedExecutionToken?: string; tenantId?: string }): Promise<void> {
    const now = this.#clock.now();
    const job = await this.#storage.acquireJobById(
      jobId,
      this.#cfg.nodeId,
      this.#cfg.lockDurationMs,
      now,
      options?.expectedExecutionToken,
      options?.tenantId,
    );
    if (!job) {
      const existing = await this.#storage.getJob(jobId);
      if (!existing) {
        throw new Error(`Job ${jobId} not found`);
      }
      if (options?.tenantId !== undefined && existing.tenantId !== options.tenantId) {
        throw new Error(
          `[Security] 租户越权执行作业被拒绝: 目标作业归属租户 "${existing.tenantId}" 与当前租户 "${options.tenantId}" 不匹配`,
        );
      }
      if (options?.expectedExecutionToken && existing.handlerCfg?.['__executionToken'] !== options.expectedExecutionToken) {
        const err: any = new Error(
          `Job ${jobId} execution token mismatch (expected: ${options.expectedExecutionToken}, actual: ${existing.handlerCfg?.['__executionToken']})`,
        );
        err.code = 'EXECUTION_TOKEN_MISMATCH';
        err.expectedExecutionToken = options.expectedExecutionToken;
        err.actualExecutionToken = existing.handlerCfg?.['__executionToken'];
        throw err;
      }
      if (existing.isTimer && existing.dueTime && existing.dueTime.getTime() > now.getTime()) {
        const err: any = new Error(`Job ${jobId} is not due yet (due at ${existing.dueTime.toISOString()})`);
        err.code = 'JOB_NOT_DUE';
        err.dueTime = existing.dueTime;
        throw err;
      }
      if (existing.status === 'LOCKED') {
        const err: any = new Error(`Job ${jobId} is already locked by ${existing.lockOwner ?? 'another worker'}`);
        err.code = 'JOB_ALREADY_LOCKED';
        err.lockOwner = existing.lockOwner;
        throw err;
      }
      throw new Error(`Job ${jobId} not ready (status: ${existing.status})`);
    }
    await this.#executor.execute(job);
  }

  /** 手动触发一轮排空并等待其结束。 */
  async triggerAcquire(): Promise<void> {
    this.#acquireLoop.trigger();
    await this.#acquireLoop.whenIdle();
  }

  /** 单轮取件 + 执行（对齐引擎 AcquireJobsCmd），返回本轮取件数。 */
  async acquireAndExecute(): Promise<number> {
    const cats = await this.#storage.getEnabledCategories();
    const jobs = await this.#storage.acquireJobs({
      limit: this.#cfg.batchSize,
      lockOwner: this.#cfg.nodeId,
      lockDurationMs: this.#cfg.lockDurationMs,
      now: this.#clock.now(),
      onlyCategories: cats.length > 0 ? cats : null,
    });
    await Promise.all(jobs.map((j) => this.#executor.execute(j)));
    return jobs.length;
  }

  async resetExpired(): Promise<number> {
    return this.#storage.resetExpired(this.#clock.now());
  }

  /** 优雅停机：释放本节点持有的全部锁（引擎 unacquire）。 */
  async unacquire(): Promise<number> {
    return this.#storage.unacquire(this.#cfg.nodeId);
  }

  /** 模拟节点崩溃（供测试/演练）。 */
  async simulateCrash(jobId: string): Promise<void> {
    return this.#storage.simulateCrash(jobId, this.#clock.now());
  }

  async rescheduleTimer(id: string, dueTime: Date): Promise<void> {
    await this.#storage.rescheduleTimer(id, dueTime);
  }

  /** 换身份重排（管理 API：rescheduleTimerJob 生成新 job id）。 */
  async rescheduleWithNewId(
    id: string,
    opts: { dueTime: Date; repeat?: string | null; endDate?: Date | null },
  ): Promise<string> {
    return this.#storage.rescheduleWithNewId(id, opts);
  }

  async reprocessDeadletter(id: string, options?: ReprocessDeadletterOptions): Promise<void> {
    await this.#storage.reprocessDeadletter(id, options);
  }

  /** 死信「标记已处理」：删除不重入（场景3）。 */
  async discardDeadletter(id: string): Promise<boolean> {
    return this.#storage.discardDeadletter(id);
  }

  /** 立即重试：跳过退避等待，把退避中的 timer 重排到当前时刻（UI「立即重试」）。 */
  async retryNow(timerId: string): Promise<void> {
    await this.#storage.rescheduleTimer(timerId, this.#clock.now());
  }

  /** 手动扫描一轮到期 timer，返回晋升数量（不自动执行；测试/管理用）。 */
  async runTimerTick(): Promise<number> {
    return this.#timerLoop.tick();
  }

  /** 外部唤醒取件循环（例如在外部事务提交后显式调用）。 */
  wakeWorker(): void {
    this.#acquireLoop?.trigger();
  }

  /** 请求立即执行（用于等待/定时/退避作业提前取件）。若成功且未传入外部事务连接，则唤醒取件循环。 */
  async requestImmediateExecution(
    jobId: string,
    opts?: { expectedRevision?: number; tenantId?: string | null },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    const res = await this.#storage.requestImmediateExecution(jobId, { ...opts, now: this.#clock.now() }, client);
    if (res.outcome === 'ACCEPTED' && !client) {
      this.#acquireLoop.trigger();
    }
    return res;
  }

  /** 修改定时触发时间 (带版本乐观锁校验)。 */
  async rescheduleTimerV2(
    jobId: string,
    dueTime: Date,
    opts?: { expectedRevision?: number; tenantId?: string | null },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.#storage.rescheduleTimerV2(jobId, dueTime, opts, client);
  }

  /** 取消作业/定时器 (带版本乐观锁校验并转入死信)。 */
  async cancelJobV2(
    jobId: string,
    reason: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; mustBeTimer?: boolean },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.#storage.cancelJobV2(jobId, reason, opts, client);
  }

  /** 作业分页查询 (统一脱敏 lockToken 凭据)。 */
  async queryJobsPage(filter: JobPageFilter): Promise<JobPageResult> {
    const page = await this.#storage.queryJobsPage(filter);
    return {
      ...page,
      items: (page?.items ?? []).map((j) => ({ ...j, lockToken: null })),
    };
  }

  /** 作业 7 维状态概览汇总。 */
  async getJobsSummary(opts?: {
    tenantId?: string | null;
    scopeMode?: 'tenant' | 'system' | 'all';
    now?: Date;
    scheduledDelayThresholdMs?: number;
    longRunThresholdMs?: number;
    heartbeatTimeoutMs?: number;
  }): Promise<JobsSummaryResult> {
    return this.#storage.getJobsSummary(opts);
  }

  // ── 监控（R17/R18）─────────────────────────────────────────────────
  monitor(): SchedulerMonitor {
    const storage = this.#storage;
    return Object.freeze({
      nodes: () => storage.listNodes(),
      readyCount: async () => (await storage.countByStatus()).ready,
      lockedJobs: async () => (await storage.listLockedJobs()).map((r: any) => ({ ...r, lockToken: null })),
      deadletter: () => storage.listDeadletter(),
      runningJobs: async () => (await storage.listRunningJobs()).map((r: any) => ({ ...r, lockToken: null })),
      suspectedDead: async (now: Date, thresholdMs: number) =>
        (await storage.suspectedDeadJobs(now, thresholdMs)).map((r: any) => ({ ...r, lockToken: null })),
      attentionSummary: (now: Date, thresholdMs: number) => storage.attentionSummary(now, thresholdMs),
      timers: () => storage.listTimers(),
      timeline: (jobId: string) => storage.getStateHistory(jobId),
    });
  }
}
