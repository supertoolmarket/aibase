// ─────────────────────────────────────────────────────────────────────────────
// index.ts — @supertoolmarket/pg-scheduler 公开出口
// ─────────────────────────────────────────────────────────────────────────────

// 门面
export { Scheduler } from './scheduler.ts';
export type { SchedulerDeps } from './scheduler.ts';

// handler 契约 + 注册表
export { HandlerRegistry } from './handlers/registry.ts';
export type { JobHandlerRegistry } from './types.ts';

// 配置
export { resolveConfig, backoffDelaySeconds } from './config.ts';
export type { SchedulerConfig, ResolvedConfig } from './config.ts';

// 时钟
export { SystemClock, ManualClock } from './core/clock.ts';
export type { Clock } from './core/clock.ts';

// 错误
export {
  JobAbortedError,
  RetryExhaustedError,
  CancelledJobReprocessError,
  JobLockLostError,
  isAbortError,
} from './core/errors.ts';
export { normalizeErrorSignature, extractSafeFailureDetails, sanitizeErrorText } from './core/failure-details.ts';

// repeat 工具
export { computeNextRepeat, computeNextJobRun, parseDurationMs, previewNextRuns } from './core/repeat.ts';
export type { NextRepeat } from './core/repeat.ts';

// 任务定义层（v0.04）：装配层声明的周期任务清单，框架无关数据访问
export { PgTaskDefStore } from './task-def/task-def-store.ts';
export type {
  TaskDefinition,
  TaskDefaults,
  TaskSettingsPatch,
  TaskRunResult,
  TaskSource,
} from './task-def/task-def-store.ts';

// 执行器与观测钩子
export { Executor } from './core/executor.ts';
export { AbortRegistry } from './core/abort-registry.ts';
export type { JobExecutionObserver } from './core/executor.ts';

// 存储 SPI + 实现
export type {
  JobStorage,
  AcquireOptions,
  EnqueueResult,
  JobFilter,
  CancelOutcome,
} from './storage/storage.ts';
export { MemoryStorage } from './storage/memory/memory-storage.ts';
export { PgStorage } from './storage/pg/pg-storage.ts';
export type { PgStorageOptions } from './storage/pg/pg-storage.ts';
export { createSchemaIfNeeded, verifySchemaVersion, SCHEMA_VERSION } from './storage/pg/install.ts';
export type { InstallOptions } from './storage/pg/install.ts';
export {
  schemaSql,
  assertTablePrefix,
  defaultJobNotifyChannel,
  DEFAULT_TABLE_PREFIX,
  PG_MAX_IDENTIFIER_LENGTH,
} from './storage/pg/schema-sql.ts';

// 信号监听（LISTEN/NOTIFY）
export { SignalListener } from './storage/pg/signal-listener.ts';
export type { SignalSource } from './storage/pg/signal-listener.ts';

// 能力探测（R19）
export { probeCapabilities } from './capabilities.ts';
export type { Capabilities } from './capabilities.ts';

// 公开类型
export type {
  Job,
  JobStatus,
  TerminalReason,
  MutexMode,
  CreateJobInput,
  JobExecutionContext,
  JobExecutionResult,
  IJobHandler,
  JobLifecycleListener,
  StateHistoryEntry,
  NodeInfo,
  NodeRow,
  DeadletterRow,
  SchedulerMonitor,
  RunningJob,
  AttentionSummary,
  TimerInfo,
  FailureDetails,
  TransactionalContext,
  JobTransitionEvent,
  JobStateTransition,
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
} from './types.ts';

