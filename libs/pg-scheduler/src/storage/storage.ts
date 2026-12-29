// ─────────────────────────────────────────────────────────────────────────────
// storage/storage.ts — JobStorage SPI（可测试注入 / 引擎换实现；默认唯一实现 = PG）
//
// SPI 贴 PG 能力设计（SKIP LOCKED / advisory lock / LISTEN-NOTIFY），不抽象成通用 KV。
// ─────────────────────────────────────────────────────────────────────────────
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
} from '../types.ts';
import type { PoolClient, QueryResultRow } from 'pg';

/** 取件参数。 */
export interface AcquireOptions {
  limit: number;
  lockOwner: string;
  lockDurationMs: number;
  now: Date;
  /** 若非空：仅这些 category 的 job 可被取（R11）；null/空 = 不过滤。 */
  onlyCategories?: string[] | null;
}

/** 入队结果：created=真正入库；coalesced/skipped=被任务级互斥去重（R9）。 */
export interface EnqueueResult {
  job: Job;
  outcome: 'created' | 'coalesced' | 'skipped';
}

/**
 * 通用作业过滤器（v0.03：仅通用调度维度；业务归属映射由宿主自行维护后翻译成 ids）。
 * 各条件为「与」关系，数组内为「或」（ANY）。
 */
export interface JobFilter {
  ids?: string[];
  excludeIds?: string[];
  handlerTypes?: string[];
  /** 仅匹配这些租户的 job（NULL 租户不匹配）；undefined=不限。租户隔离查询用。 */
  tenantIds?: string[];
  /** true=仅定时(due_time IS NOT NULL)；false=仅立即(due_time IS NULL)；undefined=不限。 */
  timerOnly?: boolean;
}

/** 取消归宿：READY 已移入终态；LOCKED 交执行器兜底；NONE 无此 job。 */
export type CancelOutcome = 'READY' | 'LOCKED' | 'NONE';

export interface JobStorage {
  /** NOTIFY 广播频道（若适用）。 */
  readonly channel?: string;
  /** 调度表名前缀（若适用）。 */
  readonly tablePrefix?: string;

  // ── 入队 ──────────────────────────────────────────────────────────
  /** 创建 job（dueTime 有值=定时/退避，null=立即）。 */
  createJob(input: CreateJobInput): Promise<EnqueueResult>;
  /** 在宿主提供的底层连接（事务）内入队：与宿主业务写原子提交（引擎接入关键）。 */
  enqueueInTx(client: PoolClient, input: CreateJobInput): Promise<EnqueueResult>;

  // ── 取件 / 执行终局 ────────────────────────────────────────────────
  /** FOR UPDATE SKIP LOCKED 批量取锁（R4/R10）；只取 due_time<=now 且未挂起。 */
  acquireJobs(opts: AcquireOptions): Promise<Job[]>;
  /** 手动按 id 原子取锁（R18；与轮询共用取锁原语，不双执行）。支持原子校验 expectedExecutionToken 与权威租户 tenantId。 */
  acquireJobById(
    id: string,
    lockOwner: string,
    lockDurationMs: number,
    now: Date,
    expectedExecutionToken?: string,
    tenantId?: string,
  ): Promise<Job | null>;
  getActiveClient?(): PoolClient | undefined;
  queryDirect?<T extends QueryResultRow = any>(sql: string, params?: unknown[], client?: PoolClient): Promise<{ rows: T[] }>;
  getJob(id: string): Promise<Job | null>;
  /**
   * 执行成功：一次性 job 删除；repeat job 重排 due_time 到下次（终态守卫，R12-U03）。
   * nextDue!=null → 重排；null → 删除。
   * 可选传入 lockToken 校验防过期覆盖。
   */
  completeJob(
    id: string,
    nextDue?: Date | null,
    nextRepeat?: string | null,
    opts?: { lockToken?: string | null; outcome?: 'COMPLETED' | 'INVALIDATED'; reason?: string | null },
    client?: PoolClient,
  ): Promise<boolean>;
  /**
   * 执行期心跳续租 lock_until + heartbeat_at（R12）。
   * lockToken 不符（锁已被别的 fetch 抢走）或 job 已被取消/删除 → 返回 false（防幽灵心跳续租）。
   */
  heartbeatJob(id: string, lockUntil: Date, lockToken: string, now?: Date): Promise<boolean>;
  /** 失败退避：原地 UPDATE due_time 延后重试（R6；合并后不移表）。可选校验 lockToken。 */
  moveToTimer(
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
  ): Promise<boolean>;
  /** 移入死信终态（R6 耗尽 / R13 取消，C6；v0.43 增强：结构化失败与完整调度属性）。 */
  moveToDeadletter(
    jobId: string,
    reason: TerminalReason,
    opts?: {
      errorMsg?: string;
      cancelReason?: string;
      failureDetails?: FailureDetails;
      lockToken?: string | null;
    },
    client?: PoolClient,
  ): Promise<boolean>;
  /** 释放超时锁：lock_until < now 且未取消的 LOCKED → READY，返回释放数（R12-U02）。 */
  resetExpired(now: Date): Promise<number>;
  /** 锁治理安全释放租约（v0.43 增强）：精准校验候选 ID、租户与 lockToken，事务内二次核对。可选传入 client 以同事务提交。 */
  safeReleaseExpiredLocks(opts: ResetExpiredOptions, now: Date, client?: PoolClient): Promise<ResetExpiredResult>;
  /**
   * 优雅停机：释放节点持有的锁（lockOwner=null 释放全部；可选 tenantId 过滤：不传=全部；''=无租户；'x'=指定），返回释放数。
   */
  unacquire(lockOwner: string | null, opts?: { tenantId?: string | null }): Promise<number>;
  /** 模拟节点崩溃：把一个 LOCKED job 的 lock_until 置为过去（供测试/演练）。 */
  simulateCrash(jobId: string, now: Date): Promise<void>;
  /** 延后作业（挂起延后，保留重试次数并置 suspended=true）：LOCKED → READY，清锁。 */
  deferJob(
    jobId: string,
    opts?: {
      lockToken?: string | null;
      reason?: string | null;
      retries?: number;
      suspended?: boolean;
      handlerCfg?: Record<string, unknown>;
    },
    client?: PoolClient,
  ): Promise<boolean>;

  // ── 通用批量原语（宿主级联清理/挂起，可选传入底层连接以同事务）──────────
  /** 按过滤器删除 job，返回删除数（宿主级联清理；filter 为不透明列谓词）。 */
  deleteJobs(filter: JobFilter, client?: PoolClient): Promise<number>;
  /** 按过滤器软挂起 job（suspended=true），返回影响数。 */
  suspendJobs(filter: JobFilter, client?: PoolClient): Promise<number>;
  /** 按过滤器解挂 job（suspended=false），返回影响数。 */
  resumeJobs(filter: JobFilter, client?: PoolClient): Promise<number>;
  /** 按过滤器查询 job（宿主读；返回运行时视图）。 */
  queryJobs(filter: JobFilter, client?: PoolClient): Promise<Job[]>;
  /** 单条读取作业（活动队列）。 */
  getJob(id: string, client?: PoolClient): Promise<Job | null>;
  /** 全量列出全部 job（管理面/无过滤查询用；空 filter 在 queryJobs 为恒假防误删）。 */
  listJobs(client?: PoolClient): Promise<Job[]>;
  /**
   * 查询死信完整行（v0.03）：ids 为空=全量；用于宿主管理面与归属关联展示。
   */
  queryDeadletter(ids?: string[], tenantIds?: string[]): Promise<DeadletterRow[]>;
  /** 单条读取死信（v0.43）。 */
  getDeadletter(id: string, client?: PoolClient): Promise<DeadletterRow | null>;
  /** 服务端死信分页查询（v0.43，数据库内过滤/分页）。 */
  queryDeadletterPage(filter: DeadletterFilter, client?: PoolClient): Promise<DeadletterPageResult>;
  /** 错误签名聚合（v0.43，数据库内 GROUP BY 聚合）。 */
  aggregateDeadletterSignatures(
    filter: DeadletterFilter,
    client?: PoolClient,
  ): Promise<DeadletterSignatureSummary[]>;
  /**
   * 支持当前事务的加锁读取活动 Job 或死信记录（统一覆盖，支持动态表前缀）。
   */
  lockJobOrDeadletter(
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
  } | null>;

  /** 注册/注销作业生命周期回调（v0.03：repeat 换 id 与一次性完成删除的通知）。 */
  setLifecycleListener(listener: JobLifecycleListener | null): void;
  /** 读取当前生命周期回调（执行器需要它上报失败/重试/死信；实现可选） */
  getLifecycleListener?(): JobLifecycleListener | null;

  /** 注册/注销事务内状态迁移参与者（v0.43 核心扩展点）。 */
  setTransitionParticipant(participant: JobStateTransitionParticipant | null): void;
  /** 获取当前事务内状态迁移参与者。 */
  getTransitionParticipant?(): JobStateTransitionParticipant | null;

  // ── 取消（R13）─────────────────────────────────────────────────────
  markCancelRequested(id: string, reason: string): Promise<void>;
  /** 堵复活收口：READY 直接移入 CANCELLED 终态；LOCKED 留给执行器。 */
  finalizeCancellation(id: string, reason: string): Promise<CancelOutcome>;

  // ── 管理 API（R18）─────────────────────────────────────────────────
  /** 重排定时 job 的 due_time（R18 原地改，不换 id）。 */
  rescheduleTimer(id: string, dueTime: Date): Promise<void>;
  /**
   * 换身份重排：换新 id 并更新 due_time（可选 repeat/endDate），返回新 id
   * (Rotates to a new job identity on reschedule and emits onJobRescheduled.)
   */
  rescheduleWithNewId(
    id: string,
    opts: { dueTime: Date; repeat?: string | null; endDate?: Date | null },
    client?: PoolClient,
  ): Promise<string>;
  /** 死信重入；对 CANCELLED 终态抛 CancelledJobReprocessError（R13-U04）。 */
  reprocessDeadletter(
    id: string,
    options?: ReprocessDeadletterOptions,
    client?: PoolClient,
  ): Promise<void>;
  /** 批量死信重入（同一事务内原子执行，若任一为 CANCELLED 或不存在则整批回滚）。 */
  reprocessDeadletterBatch(
    ids: string[],
    options?: ReprocessDeadletterOptions,
    client?: PoolClient,
  ): Promise<number>;
  /** 死信「标记已处理」：直接删除死信行不重入（场景3），返回是否存在。 */
  discardDeadletter(id: string, client?: PoolClient): Promise<boolean>;

  // ── 配置落 DB（R11）───────────────────────────────────────────────
  getEnabledCategories(): Promise<string[]>;
  setEnabledCategories(cats: string[]): Promise<void>;

  // ── 观测（R16/R17）─────────────────────────────────────────────────
  appendStateHistory(jobId: string, from: string | null, to: string, reason?: string | null): Promise<void>;
  getStateHistory(jobId: string): Promise<StateHistoryEntry[]>;
  heartbeatNode(node: NodeInfo): Promise<void>;
  removeNode(nodeId: string): Promise<void>;
  listNodes(): Promise<NodeRow[]>;
  /** 删除心跳过老的失活节点行（R17 对账）：heartbeat_at < now-maxAgeMs；返回删除数。 */
  pruneStaleNodes(now: Date, maxAgeMs: number): Promise<number>;

  // ── 通知（R5/C5）───────────────────────────────────────────────────
  /** 与写同事务外的独立通知触发（入队路径内部已在同事务 notify）。 */
  notify(channel: string, payload: string): Promise<void>;

  // ── 监控快照 ───────────────────────────────────────────────────────
  listReadyJobs(): Promise<Job[]>;
  listLockedJobs(): Promise<Array<{ id: string; lockOwner: string | null; lockUntil: Date | null }>>;
  listDeadletter(): Promise<DeadletterRow[]>;
  countByStatus(): Promise<{ ready: number; locked: number; timer: number; deadletter: number }>;
  // ── UI 数据面（08）───────────────────────────────────────────────────
  /** 运行中作业（locked_at/heartbeat_at/lock_until 供 UI 算已运行时长/心跳/锁到期）。 */
  listRunningJobs(): Promise<RunningJob[]>;
  /** 疑似僵死：LOCKED 且 heartbeat_at < now - thresholdMs。可选 tenantId 过滤。 */
  suspectedDeadJobs(now: Date, thresholdMs: number, tenantId?: string): Promise<RunningJob[]>;
  /** 「需要我处理」聚合：死信/疑似僵死/重试中。可选 tenantId 过滤。 */
  attentionSummary(now: Date, thresholdMs: number, tenantId?: string): Promise<AttentionSummary>;
  /** 待触发 timer 列表（due_time 未来的 job）。 */
  listTimers(): Promise<TimerInfo[]>;

  // ── v0.43 运维与调度干预原语 ─────────────────────────────────────────
  /** 请求立即执行作业：将 READY 或退避中的作业置为当前可执行，支持版本 CAS 校验 */
  requestImmediateExecution(
    jobId: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; now?: Date },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }>;

  /** 仅调整本次计划触发时间：不覆盖原计划锚点 scheduledTime，支持版本 CAS 校验 */
  rescheduleTimerV2(
    jobId: string,
    dueTime: Date,
    opts?: { expectedRevision?: number; tenantId?: string | null },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }>;

  /** 取消作业：支持 expectedRevision CAS 校验并移入 CANCELLED 终态 */
  cancelJobV2(
    jobId: string,
    reason: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; mustBeTimer?: boolean },
    client?: PoolClient,
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }>;

  /** 服务端作业通用分页查询（数据库内条件过滤与分页） */
  queryJobsPage(filter: JobPageFilter, client?: PoolClient): Promise<JobPageResult>;

  /** 调度 7 维指标计算（服务端一次性聚合） */
  getJobsSummary(
    scope?: { tenantId?: string | null; scopeMode?: 'tenant' | 'system' | 'all'; now?: Date; scheduledDelayThresholdMs?: number; longRunThresholdMs?: number; heartbeatTimeoutMs?: number },
    client?: PoolClient,
  ): Promise<JobsSummaryResult>;
}
