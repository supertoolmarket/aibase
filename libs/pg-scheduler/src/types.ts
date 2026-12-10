// ─────────────────────────────────────────────────────────────────────────────
// types.ts — pg-scheduler 公开类型（对外只暴露门面 + handler 契约 + SPI 数据）
// ─────────────────────────────────────────────────────────────────────────────

/** Job 活动状态：READY 可取件、LOCKED 已被某实例取走执行中。 */
export type JobStatus = 'READY' | 'LOCKED';

/** 终态原因：RETRY_EXHAUSTED 重试耗尽、CANCELLED 被取消（两者都进死信表，见 C6）。 */
export type TerminalReason = 'RETRY_EXHAUSTED' | 'CANCELLED';

/** 任务级互斥语义（R9/D8）：coalesce 合并成一次执行；skip 后到者直接丢弃。 */
export type MutexMode = 'coalesce' | 'skip';

/** 活动 job 的运行时视图（storage 返回）。 */
export interface Job {
  id: string;
  status: JobStatus;
  handlerType: string;
  handlerCfg: Record<string, unknown>;
  retries: number;
  priority: number;
  exclusiveKey: string | null;
  /** 定时标记：true=timer（dueTime 非空，到期可取）；false=立即 job（dueTime 恒 null）。 */
  isTimer: boolean;
  /** 到期时间（仅 isTimer=true 有意义）：到期后取件执行（timer/退避合并进 job 表）。 */
  dueTime: Date | null;
  /** ISO 8601 重复表达式；null=一次性。 */
  repeat: string | null;
  /** 重复截止时间。 */
  endDate: Date | null;
  /** 软挂起：true 时取件跳过（宿主挂起流程翻译成挂起 job）。 */
  suspended: boolean;
  lockOwner: string | null;
  /** 本次取锁生成的版本号 token：心跳按它判归属（同节点二次取锁也不可误续租，对齐 Hangfire FetchedAt）。 */
  lockToken: string | null;
  lockUntil: Date | null;
  lockedAt: Date | null;
  heartbeatAt: Date | null;
  cancelRequested: boolean;
  cancelReason: string | null;
  category: string | null;
  /** 所属应用模块（宿主接入时声明，如引擎=bpmn、admin 平台任务=admin），同域区分第一维度。 */
  appModule: string | null;
  tenantId: string | null;
  dedupeKey: string | null;
  /** 等待原因：SCHEDULE 定时等待 / RETRY_BACKOFF 失败退避重试 / null 就绪或执行中 */
  waitingReason?: 'SCHEDULE' | 'RETRY_BACKOFF' | null;
  /** 本轮原计划触发时间 */
  scheduledTime?: Date | null;
  /** 作业业务版本号，原子递增 CAS 保护 */
  revision?: number;
  createdAt: Date;
  /** 宿主语义透传：是否为独占作业（引擎 is_exclusive，观测/串行判断用）。 */
  isExclusive?: boolean;
}

/**
 * 作业生命周期回调（通用扩展点，v0.03）：pg-scheduler 只通知 job 身份/终局变化，
 * 不感知回调方维护的任何业务映射。回调在 storage 终局事务内触发；
 * 实现方应自行吞错（异常不得阻断作业终局落库）。
 */
export interface JobLifecycleListener {
  /** 一次性 job 执行成功被删除（终局）。repeat 重排走 onJobRescheduled，不触发本回调。 */
  onJobCompleted?(jobId: string): void;
  /** repeat job 重排换了新 job id（旧 id 已不存在）。 */
  onJobRescheduled?(oldJobId: string, newJobId: string): void;
  /** 执行失败且仍有重试次数：已退避重排（对齐 Flowable JOB_RETRIES_DECREMENTED 观测点）。 */
  onJobFailed?(jobId: string, retriesLeft: number, errorMessage: string): void;
  /** 重试耗尽 → 移入死信（对齐 Flowable JOB_MOVED_TO_DEADLETTER 观测点）。 */
  onJobDeadlettered?(jobId: string, reason: string, errorMessage?: string): void;
  /** 运行中被取消/中止 → 移入死信（cancelReason 记录原因）。 */
  onJobCanceled?(jobId: string, reason: string): void;
  /** 判定失效（如版本过期/执行分支已结束）被清理。 */
  onJobInvalidated?(jobId: string, reason?: string | null): void;
}

/** 创建 job 的入参（timer/退避合并：dueTime 有值即定时，null=立即）。 */
export interface CreateJobInput {
  id?: string;
  handlerType: string;
  handlerCfg?: Record<string, unknown>;
  retries?: number;
  /** 取件优先级（越小越先）；引擎边界=0/ESP=1/其他=2。默认 0。 */
  priority?: number;
  /** 互斥串行键（R9/引擎独占）：同 key 同时只一个处于 LOCKED。 */
  exclusiveKey?: string | null;
  /** 到期时间：省略/null=立即可取；非 null=定时到期后才可取。 */
  dueTime?: Date | null;
  /** ISO 8601 重复表达式；null=一次性。 */
  repeat?: string | null;
  /** 重复截止时间。 */
  endDate?: Date | null;
  /** 软挂起标记（默认 false）。 */
  suspended?: boolean;
  category?: string | null;
  /** 所属应用模块；缺省时取 Scheduler 配置的默认 appModule（同域区分第一维度）。 */
  appModule?: string | null;
  tenantId?: string | null;
  /** 任务级互斥键（R9）：同 key 且设置了 mutex 时按 mutex 语义去重。 */
  dedupeKey?: string | null;
  mutex?: MutexMode;
  waitingReason?: 'SCHEDULE' | 'RETRY_BACKOFF' | null;
  scheduledTime?: Date | null;
  revision?: number;
}

/** handler 执行上下文（R14：signal 贯穿协作式中断）。业务归属信息一律由宿主放进 handlerCfg（不透明 jsonb）。 */
export interface JobExecutionContext {
  jobId: string;
  handlerCfg: Record<string, unknown>;
  tenantId: string | null;
  /** 协作式中断信号；handler 在检查点调用 signal.throwIfAborted() 主动退出（D5 默认可选 + 执行器兜底）。 */
  signal: AbortSignal;
  /** 执行器透传的当前底层 Job 实体（供包装层获取 scheduledTime/dueTime 对齐周期相位） */
  job?: Readonly<Job>;
}

/** 作业执行结果（v0.43 语义增强）：支持透传失效 (INVALIDATED)、正常完成 (COMPLETED) 与挂起延后 (DEFERRED) */
export interface JobExecutionResult {
  outcome?: 'COMPLETED' | 'INVALIDATED' | 'DEFERRED';
  reason?: string;
  /** 为成功执行结果增加“停止后续重复”标记（中断型 ESP 或执行后作用域已结束等场景，调度器按正常成功完成当前 Job，但不再重排） */
  stopRepeating?: boolean;
  /** 延后执行时更新作业配置（用于断点游标/续接参数持久化落库） */
  handlerCfg?: Record<string, unknown>;
}

/** handler 契约：各宿主注册实现，按 type 分发。 */
export interface IJobHandler {
  readonly type: string;
  execute(ctx: JobExecutionContext): Promise<void | JobExecutionResult>;
  /** 可选：execute 成功后回调（对齐 Flowable NonTransactionalJobHandler.afterExecute）。 */
  afterExecute?(ctx: JobExecutionContext): Promise<void>;
}

/** handler 注册表接口（宿主可注入自己的实现）。 */
export interface JobHandlerRegistry {
  register(handler: IJobHandler, options?: { allowOverride?: boolean }): void;
  resolve(type: string): IJobHandler | undefined;
  has(type: string): boolean;
  types?(): string[];
}

/** 状态迁移轨迹行（R16）。 */
export interface StateHistoryEntry {
  jobId: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  createdAt: Date;
}

/** 节点心跳/对账行（R17）。 */
export interface NodeInfo {
  nodeId: string;
  pid: number;
  host: string;
  config?: Record<string, unknown> | null;
}

export interface NodeRow extends NodeInfo {
  heartbeatAt: Date;
  createdAt: Date;
}

/** 结构化失败信息（v0.43 运维增强）：支持状态码、消息、堆栈、归一化签名与脱敏诊断元数据。 */
export interface FailureDetails {
  code?: string | null;
  message: string;
  stack?: string | null;
  errorSignature?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** 事务内执行上下文抽象：PG 实现传 PoolClient，内存实现传等价上下文。 */
export interface TransactionalContext {
  /** 底层客户端实例（PG 驱动为 PoolClient） */
  readonly client?: unknown;
  /** 通用查询方法（PG 下直连 client.query） */
  query?<R = any>(sql: string, params?: any[]): Promise<{ rows: R[]; rowCount: number | null } | any>;
}

/** 作业状态迁移事件分类。 */
export type JobTransitionEvent =
  | 'COMPLETED'
  | 'INVALIDATED'
  | 'RESCHEDULED'
  | 'RETRY_DECREMENTED'
  | 'DEADLETTERED'
  | 'CANCELED'
  | 'DISCARDED'
  | 'REPROCESSED'
  | 'RESET_EXPIRED';

/** 作业状态迁移描述对象（提供给事务内参与者）。 */
export interface JobStateTransition {
  jobId: string;
  fromStatus: string | null;
  toStatus: string;
  event: JobTransitionEvent;
  job: Partial<Job> | Job | DeadletterRow;
  lockToken?: string | null;
  reason?: string | null;
  failureDetails?: FailureDetails | null;
}

/**
 * 事务内作业状态迁移参与者（v0.43 核心扩展点）：
 * 在调度库变更作业状态的同一数据库事务中同步 await 调用；
 * 抛出异常将导致状态迁移整个事务回滚，确保调度与业务故障/审计数据绝对一致。
 */
export interface JobStateTransitionParticipant {
  onStateTransition(transition: JobStateTransition, tx: TransactionalContext): Promise<void>;
}

/** 死死行（终态存储，完整行；v0.43 增强：保留完整调度语义与结构化失败信息）。 */
export interface DeadletterRow {
  id: string;
  handlerType: string;
  handlerCfg: Record<string, unknown>;
  terminalReason: TerminalReason;
  cancelReason: string | null;
  errorMsg: string | null;
  retries: number;
  category: string | null;
  appModule: string | null;
  tenantId: string | null;
  dedupeKey: string | null;
  createdAt: Date;
  // v0.43 调度属性恢复与失败详情
  priority?: number;
  exclusiveKey?: string | null;
  repeat?: string | null;
  endDate?: Date | null;
  suspended?: boolean;
  isExclusive?: boolean;
  originalCreatedAt?: Date | null;
  initialRetries?: number;
  errorCode?: string | null;
  errorStack?: string | null;
  errorSignature?: string | null;
  errorDetails?: Record<string, unknown> | null;
}

/** 死信重投配置选项。 */
export interface ReprocessDeadletterOptions {
  /** 目标租户校验（多租户隔离复核，非空时要求严格匹配） */
  tenantId?: string | null;
  /** 本轮重试预算（默认 3） */
  retries?: number;
  /** 显式执行排期（可延期投递，null=立即） */
  dueTime?: Date | null;
  /** 经白名单校验的 handlerCfg 修补字段（只合并业务安全参数，不覆盖内部执行 ID） */
  handlerCfgPatch?: Record<string, unknown>;
  /** 本轮重投执行标识或幂等请求 ID（用于追踪状态轨迹并杜绝跨轮次污染） */
  executionToken?: string;
}

/** 服务端死信过滤条件。 */
export interface DeadletterFilter {
  ids?: string[];
  tenantIds?: string[];
  appModule?: string;
  handlerTypes?: string[];
  terminalReason?: TerminalReason;
  errorSignature?: string;
  searchKeyword?: string;
  fromDate?: Date;
  toDate?: Date;
  limit?: number;
  offset?: number;
  orderBy?: 'createdAt' | 'id';
  orderDirection?: 'ASC' | 'DESC';
}

/** 服务端死信分页返回结构。 */
export interface DeadletterPageResult {
  items: DeadletterRow[];
  total: number;
}

/** 错误签名聚合摘要。 */
export interface DeadletterSignatureSummary {
  errorSignature: string;
  handlerType: string;
  sampleErrorMessage: string;
  count: number;
  firstOccurredAt: Date;
  lastOccurredAt: Date;
  affectedTenants: string[];
}

/** 锁治理安全回收参数。 */
export interface ResetExpiredOptions {
  candidateIds?: string[];
  tenantId?: string | null;
  expectedTokens?: Record<string, string>;
  /** 租约快照（lockUntil / heartbeatAt），防同 token 续租后仍被旧预览误释放 */
  leaseSnapshots?: Record<string, { lockUntil?: Date | null; heartbeatAt?: Date | null }>;
}

/** 锁治理回收结果。 */
export interface ResetExpiredResult {
  releasedIds: string[];
  notExpiredIds: string[];
  tokenMismatchIds: string[];
  leaseChangedIds?: string[];
  notFoundIds: string[];
  releasedJobs?: { id: string; tenantId: string | null }[];
}

/** 调度作业分页查询条件（底座级）。 */
export interface JobPageFilter {
  ids?: string[];
  tenantId?: string | null;
  /** 运维范围：tenant 当前租户 / system 无租户系统维护 / all 全局 */
  scopeMode?: 'tenant' | 'system' | 'all';
  handlerTypes?: string[];
  status?: JobStatus | string;
  isTimer?: boolean;
  waitingReason?: 'SCHEDULE' | 'RETRY_BACKOFF' | null;
  suspended?: boolean;
  readyOnly?: boolean;
  overdueOnly?: boolean;
  exclusiveOnly?: boolean;
  dueBefore?: Date;
  dueAfter?: Date;
  diagnosticType?: 'OVERDUE' | 'LONG_RUNNING' | 'HEARTBEAT_TIMEOUT' | 'EXCLUSIVE_WAIT' | 'ALL';
  diagnosticThresholds?: {
    overdueMs?: number;
    longRunMs?: number;
    heartbeatTimeoutMs?: number;
  };
  searchKeyword?: string;
  now?: Date;
  limit?: number;
  offset?: number;
  orderBy?: 'createdAt' | 'dueTime' | 'priority' | 'id';
  orderDirection?: 'ASC' | 'DESC';
}

/** 调度作业分页查询结果。 */
export interface JobPageResult {
  items: Job[];
  total: number;
}

/** 调度大盘 7 维精准统计结果。 */
export interface JobsSummaryResult {
  ready: number;
  locked: number;
  timerWaiting: number;
  retryWaiting: number;
  overdue: number;
  attention: number;
  oldestWaitingMs: number | null;
  asOf: Date;
}

/** 监控快照（R17/R18 对账）。 */
export interface SchedulerMonitor {
  nodes(): Promise<NodeRow[]>;
  readyCount(): Promise<number>;
  lockedJobs(): Promise<Array<{ id: string; lockOwner: string | null; lockUntil: Date | null }>>;
  deadletter(): Promise<DeadletterRow[]>;
  /** 运行中作业（UI 展示已运行时长/心跳/锁到期，痛点 1）。 */
  runningJobs(): Promise<RunningJob[]>;
  /** 疑似僵死：LOCKED 且心跳超阈未更新（R12/R17）。 */
  suspectedDead(now: Date, thresholdMs: number): Promise<RunningJob[]>;
  /** 「需要我处理」聚合（死信/疑似僵死/重试中，误区 1）。 */
  attentionSummary(now: Date, thresholdMs: number): Promise<AttentionSummary>;
  /** 待触发 timer 列表（UI cron 预览）。 */
  timers(): Promise<TimerInfo[]>;
  /** 一次执行的状态生命线（R16，UI 时间线）。 */
  timeline(jobId: string): Promise<StateHistoryEntry[]>;
}

/** 运行中作业快照（UI 运行态三时间 + 节点对账）。 */
export interface RunningJob {
  id: string;
  handlerType: string;
  lockOwner: string | null;
  lockedAt: Date | null;
  heartbeatAt: Date | null;
  lockUntil: Date | null;
  category: string | null;
  lockToken?: string | null;
  tenantId?: string | null;
  retries?: number;
  appModule?: string | null;
}

/** 「需要我处理」聚合计数。 */
export interface AttentionSummary {
  deadletter: number;
  suspectedDead: number;
  retrying: number;
}

/** 待触发 timer 信息（UI 预览）。 */
export interface TimerInfo {
  id: string;
  dueTime: Date;
  repeat: string | null;
  endDate: Date | null;
  handlerType: string;
  cancelRequested: boolean;
}
