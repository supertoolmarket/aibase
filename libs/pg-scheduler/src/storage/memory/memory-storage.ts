// ─────────────────────────────────────────────────────────────────────────────
// storage/memory/memory-storage.ts — 进程内 JobStorage 实现（单测用，无 DB）
//
// 语义与 PG 实现对齐（单进程 JS 天然串行，无需锁）；仅供内核单测注入。
// job/timer 合并：定时用 dueTime 表达（null=立即），无独立 timer 容器。
// ─────────────────────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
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

interface JobRow extends Job {}

interface DLRow extends DeadletterRow {}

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

export class MemoryStorage implements JobStorage {
  private readonly jobs = new Map<string, JobRow>();
  private readonly deadletters = new Map<string, DLRow>();
  private readonly history: StateHistoryEntry[] = [];
  private readonly nodes = new Map<string, NodeRow>();
  private enabledCategories: string[] = [];
  private listener: JobLifecycleListener | null = null;
  private participant: JobStateTransitionParticipant | null = null;
  private txMutex: Promise<void> = Promise.resolve();
  private readonly txScope = new AsyncLocalStorage<boolean>();

  /**
   * [P2] 内存存储原子变更与回滚机制：
   * 串行化并在执行前快照作业、死信与历史状态；若参与者抛出异常，完整原子回滚
   */
  private async withAtomicRollback<T>(fn: () => Promise<T>): Promise<T> {
    if (this.txScope.getStore()) {
      return await fn();
    }

    const prevLock = this.txMutex;
    let releaseLock: () => void;
    this.txMutex = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await prevLock;

    const jobsSnapshot = new Map(
      Array.from(this.jobs.entries()).map(([k, v]) => [k, { ...v }]),
    );
    const deadlettersSnapshot = new Map(
      Array.from(this.deadletters.entries()).map(([k, v]) => [k, { ...v }]),
    );
    const historySnapshot = [...this.history];

    try {
      return await this.txScope.run(true, () => fn());
    } catch (err) {
      this.jobs.clear();
      for (const [k, v] of jobsSnapshot.entries()) {
        this.jobs.set(k, v);
      }
      this.deadletters.clear();
      for (const [k, v] of deadlettersSnapshot.entries()) {
        this.deadletters.set(k, v);
      }
      this.history.length = 0;
      this.history.push(...historySnapshot);
      throw err;
    } finally {
      releaseLock!();
    }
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

  private clone(j: JobRow): Job {
    return { ...j };
  }

  private newJob(input: CreateJobInput): JobRow {
    return {
      id: input.id ?? randomUUID(),
      status: 'READY',
      handlerType: input.handlerType,
      handlerCfg: input.handlerCfg ?? {},
      retries: input.retries ?? 3,
      priority: input.priority ?? 0,
      exclusiveKey: input.exclusiveKey ?? null,
      isTimer: (input.dueTime ?? null) !== null,
      dueTime: input.dueTime ?? null,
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
      createdAt: new Date(),
    };
  }

  private activeDedupeExists(key: string): boolean {
    for (const j of this.jobs.values()) {
      if (j.dedupeKey === key && !j.cancelRequested) return true;
    }
    return false;
  }

  async createJob(input: CreateJobInput): Promise<EnqueueResult> {
    const dueTime = input.dueTime ?? null;
    const isTimer = dueTime !== null;
    if ((input as any).isTimer !== undefined && Boolean((input as any).isTimer) !== isTimer) {
      throw new Error('Contradictory job timer configuration: isTimer does not match dueTime presence');
    }
    return this.withAtomicRollback(async () => {
      const key = input.dedupeKey ?? null;
      if (key && input.mutex && this.activeDedupeExists(key)) {
        const existing = [...this.jobs.values()].find((j) => j.dedupeKey === key && !j.cancelRequested);
        const outcome = input.mutex === 'coalesce' ? 'coalesced' : 'skipped';
        return { job: existing ? this.clone(existing) : this.newJob(input), outcome };
      }
      const job = this.newJob(input);
      this.jobs.set(job.id, job);
      await this.appendStateHistory(job.id, null, 'READY', input.dueTime ? 'schedule' : 'enqueue');
      return { job: this.clone(job), outcome: 'created' };
    });
  }

  async enqueueInTx(_client: PoolClient, input: CreateJobInput): Promise<EnqueueResult> {
    return this.createJob(input);
  }

  async acquireJobs(opts: AcquireOptions): Promise<Job[]> {
    return this.withAtomicRollback(async () => {
      const cats = opts.onlyCategories && opts.onlyCategories.length > 0 ? new Set(opts.onlyCategories) : null;
      const takenKeys = new Set<string>();
      for (const j of this.jobs.values()) {
        if (j.status === 'LOCKED' && j.exclusiveKey && j.lockUntil && j.lockUntil.getTime() > opts.now.getTime()) {
          takenKeys.add(j.exclusiveKey);
        }
      }
      const candidates = [...this.jobs.values()]
        .filter((j) => {
          if (j.status !== 'READY' || j.cancelRequested || j.suspended) return false;
          if (j.isTimer && j.dueTime && j.dueTime.getTime() > opts.now.getTime()) return false;
          if (cats && !(j.category && cats.has(j.category))) return false;
          return true;
        })
        .sort((a, b) => a.priority - b.priority);
      const out: Job[] = [];
      for (const j of candidates) {
        if (out.length >= opts.limit) break;
        if (j.exclusiveKey) {
          if (takenKeys.has(j.exclusiveKey)) continue;
          takenKeys.add(j.exclusiveKey);
        }
        j.status = 'LOCKED';
        j.lockOwner = opts.lockOwner;
        j.lockToken = randomUUID();
        j.lockUntil = new Date(opts.now.getTime() + opts.lockDurationMs);
        j.lockedAt = new Date(opts.now);
        j.heartbeatAt = new Date(opts.now);
        await this.appendStateHistory(j.id, 'READY', 'LOCKED', 'acquire');
        out.push(this.clone(j));
      }
      return out;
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
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (!j || j.status !== 'READY' || j.cancelRequested || j.suspended) return null;
      if (j.isTimer && j.dueTime && j.dueTime.getTime() > now.getTime()) return null;
      if (expectedExecutionToken && j.handlerCfg?.['__executionToken'] !== expectedExecutionToken) return null;
      if (tenantId !== undefined && j.tenantId !== tenantId) return null;
      j.status = 'LOCKED';
      j.lockOwner = lockOwner;
      j.lockToken = randomUUID();
      j.lockUntil = new Date(now.getTime() + lockDurationMs);
      j.lockedAt = new Date(now);
      j.heartbeatAt = new Date(now);
      await this.appendStateHistory(j.id, 'READY', 'LOCKED', 'manual-acquire');
      return this.clone(j);
    });
  }

  async getJob(id: string, _client?: unknown): Promise<Job | null> {
    const j = this.jobs.get(id);
    return j ? this.clone(j) : null;
  }

  async completeJob(
    id: string,
    nextDue?: Date | null,
    nextRepeat?: string | null,
    opts?: { lockToken?: string | null; outcome?: 'COMPLETED' | 'INVALIDATED'; reason?: string | null },
    _client?: unknown,
  ): Promise<boolean> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (!j) return false;
      if (opts?.lockToken && (j.status !== 'LOCKED' || j.lockToken !== opts.lockToken)) return false;

      if (nextDue) {
        // Repeat job: reschedule and rotate to a fresh job identity each cycle.
        const newId = randomUUID();
        this.jobs.delete(id);
        j.id = newId;
        j.status = 'READY';
        j.isTimer = true;
        j.dueTime = nextDue;
        j.repeat = nextRepeat ?? null;
        j.lockOwner = null;
        j.lockToken = null;
        j.lockUntil = null;
        j.lockedAt = null;
        j.heartbeatAt = null;
        this.jobs.set(newId, j);
        await this.appendStateHistory(id, 'LOCKED', 'DONE', `repeat-reschedule newJobId=${newId}`);
        await this.appendStateHistory(newId, 'LOCKED', 'READY', `repeat-reschedule prevJobId=${id}`);
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: 'LOCKED',
              toStatus: 'READY',
              event: 'RESCHEDULED',
              job: { id: newId },
              lockToken: opts?.lockToken,
              reason: 'repeat-reschedule',
            },
            {},
          );
        }
        this.safeNotify(() => this.listener?.onJobRescheduled?.(id, newId));
        return true;
      }
      const completedJobSnapshot = this.clone(j);
      this.jobs.delete(id);
      const isInvalidated = opts?.outcome === 'INVALIDATED';
      await this.appendStateHistory(id, 'LOCKED', 'DONE', isInvalidated ? 'invalidated' : 'complete');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId: id,
            fromStatus: 'LOCKED',
            toStatus: 'DONE',
            event: isInvalidated ? 'INVALIDATED' : 'COMPLETED',
            job: completedJobSnapshot,
            lockToken: opts?.lockToken,
            reason: opts?.reason ?? (isInvalidated ? 'invalidated' : 'complete'),
          },
          {},
        );
      }
      if (isInvalidated) {
        this.safeNotify(() => this.listener?.onJobInvalidated?.(id, opts?.reason ?? 'invalidated'));
      } else {
        this.safeNotify(() => this.listener?.onJobCompleted?.(id));
      }
      return true;
    });
  }

  private safeNotify(notify: () => void): void {
    try {
      notify();
    } catch (err) {
      console.error('[pg-scheduler] lifecycle listener failed:', err);
    }
  }

  async heartbeatJob(id: string, lockUntil: Date, lockToken: string, now: Date = new Date()): Promise<boolean> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (!j || j.cancelRequested || j.lockToken !== lockToken) return false;
      j.lockUntil = lockUntil;
      j.heartbeatAt = new Date(now);
      return true;
    });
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
    _client?: unknown,
  ): Promise<boolean> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(jobId);
      if (!j) return false;
      if (opts?.onlyIfUnlocked && j.status === 'LOCKED') return false;
      if (opts?.lockToken && (j.status !== 'LOCKED' || j.lockToken !== opts.lockToken)) return false;

      if (opts?.handlerCfgPatch && typeof opts.handlerCfgPatch === 'object') {
        j.handlerCfg = { ...(j.handlerCfg ?? {}), ...opts.handlerCfgPatch };
      }

      const safeMsg = opts?.failureDetails?.message ?? opts?.errorMsg ?? null;
      if (safeMsg) {
        j.handlerCfg = {
          ...(j.handlerCfg ?? {}),
          __lastFailure: {
            message: safeMsg,
            code: opts?.failureDetails?.code ?? null,
            executionToken: opts?.executionToken ?? (opts?.handlerCfgPatch as any)?.__executionToken ?? (j.handlerCfg as any)?.__executionToken ?? null,
            failedAt: new Date().toISOString(),
          },
        };
      }

      const fromStatus = j.status;
      j.status = 'READY';
      j.isTimer = true;
      j.dueTime = dueTime;
      j.retries = retries;
      j.lockOwner = null;
      j.lockToken = null;
      j.lockUntil = null;
      j.lockedAt = null;
      j.heartbeatAt = null;
      await this.appendStateHistory(jobId, fromStatus, 'READY', `backoff retries=${retries}`);
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId,
            fromStatus,
            toStatus: 'READY',
            event: 'RETRY_DECREMENTED',
            job: { id: jobId, retries, dueTime, handlerCfg: j.handlerCfg },
            lockToken: opts?.lockToken ?? undefined,
            reason: `backoff retries=${retries}`,
            failureDetails: opts?.failureDetails ?? (opts?.errorMsg ? { message: opts.errorMsg } : null),
          },
          {},
        );
      }
      return true;
    });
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
    return this.withAtomicRollback(async () => {
      const src = this.jobs.get(jobId);
      if (!src) return false;
      if (opts?.lockToken && (src.status !== 'LOCKED' || src.lockToken !== opts.lockToken)) return false;

      const fromStatus = src.status === 'LOCKED' ? 'LOCKED' : 'READY';
      const errorMsg = opts?.failureDetails?.message ?? opts?.errorMsg ?? null;
      this.jobs.delete(jobId);
      const dlRow: DLRow = {
        id: jobId,
        handlerType: src.handlerType,
        handlerCfg: src.handlerCfg,
        terminalReason: reason,
        cancelReason: opts?.cancelReason ?? null,
        errorMsg,
        retries: src.retries,
        category: src.category,
        appModule: src.appModule,
        tenantId: src.tenantId,
        dedupeKey: src.dedupeKey ?? null,
        priority: src.priority ?? 0,
        exclusiveKey: src.exclusiveKey ?? null,
        repeat: src.repeat ?? null,
        endDate: src.endDate ?? null,
        suspended: src.suspended ?? false,
        isExclusive: src.isExclusive ?? false,
        originalCreatedAt: src.createdAt,
        initialRetries: 3,
        errorCode: opts?.failureDetails?.code ?? null,
        errorStack: opts?.failureDetails?.stack ?? null,
        errorSignature: opts?.failureDetails?.errorSignature ?? null,
        errorDetails: opts?.failureDetails?.metadata ?? null,
        createdAt: new Date(),
      };
      this.deadletters.set(jobId, dlRow);
      await this.appendStateHistory(jobId, fromStatus, reason, opts?.cancelReason ?? errorMsg);

      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId,
            fromStatus,
            toStatus: reason,
            event: reason === 'CANCELLED' ? 'CANCELED' : 'DEADLETTERED',
            job: { ...src },
            lockToken: opts?.lockToken,
            reason: opts?.cancelReason ?? errorMsg,
            failureDetails: opts?.failureDetails ?? (errorMsg ? { message: errorMsg } : null),
          },
          {},
        );
      }
      return true;
    });
  }

  async resetExpired(now: Date): Promise<number> {
    let n = 0;
    for (const j of this.jobs.values()) {
      if (j.status !== 'LOCKED') continue;
      if (j.cancelRequested) continue;
      if (j.lockUntil && j.lockUntil.getTime() < now.getTime()) {
        j.status = 'READY';
        j.lockOwner = null;
        j.lockToken = null;
        j.lockUntil = null;
        j.lockedAt = null;
        j.heartbeatAt = null;
        n++;
        await this.appendStateHistory(j.id, 'LOCKED', 'READY', 'reset-expired');
      }
    }
    return n;
  }

  async unacquire(lockOwner: string | null, opts?: { tenantId?: string | null }): Promise<number> {
    let n = 0;
    for (const j of this.jobs.values()) {
      if (j.status === 'LOCKED' && !j.cancelRequested && (lockOwner === null || j.lockOwner === lockOwner)) {
        if (opts && opts.tenantId !== undefined && j.tenantId !== opts.tenantId) continue;
        j.status = 'READY';
        j.lockOwner = null;
        j.lockToken = null;
        j.lockUntil = null;
        j.lockedAt = null;
        j.heartbeatAt = null;
        n++;
        await this.appendStateHistory(j.id, 'LOCKED', 'READY', 'unacquire');
      }
    }
    return n;
  }

  async simulateCrash(jobId: string, now: Date): Promise<void> {
    const j = this.jobs.get(jobId);
    if (j) {
      j.status = 'LOCKED';
      j.lockOwner = j.lockOwner ?? 'simulated-crash-node';
      j.lockUntil = new Date(now.getTime() - 1);
      j.heartbeatAt = new Date(now.getTime() - 1);
    }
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
  ): Promise<boolean> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(jobId);
      if (!j) return false;
      if (opts?.lockToken && (j.status !== 'LOCKED' || j.lockToken !== opts.lockToken)) return false;
      j.status = 'READY';
      j.lockOwner = null;
      j.lockToken = null;
      j.lockUntil = null;
      j.lockedAt = null;
      j.heartbeatAt = null;
      if (opts?.suspended !== undefined) j.suspended = opts.suspended;
      if (opts?.retries !== undefined) j.retries = opts.retries;
      if (opts?.handlerCfg) j.handlerCfg = opts.handlerCfg;
      await this.appendStateHistory(jobId, 'LOCKED', 'READY', opts?.reason ?? 'deferred');
      return true;
    });
  }

  // ── 通用批量原语 ────────────────────────────────────────────────────
  private matches(j: JobRow, f: JobFilter): boolean {
    let any = false;
    if (f.ids) { any = true; if (!f.ids.includes(j.id)) return false; }
    if (f.excludeIds && f.excludeIds.length > 0) {
      if (f.excludeIds.includes(j.id)) return false;
    }
    if (f.handlerTypes) { any = true; if (!f.handlerTypes.includes(j.handlerType)) return false; }
    if (f.tenantIds) { any = true; if (j.tenantId === null || !f.tenantIds.includes(j.tenantId)) return false; }
    if (f.timerOnly === true) { any = true; if (!j.isTimer) return false; }
    else if (f.timerOnly === false) { any = true; if (j.isTimer) return false; }
    return any; // 空过滤器防误伤全表
  }

  async deleteJobs(filter: JobFilter): Promise<number> {
    return this.withAtomicRollback(async () => {
      let n = 0;
      for (const j of [...this.jobs.values()]) {
        if (this.matches(j, filter)) { this.jobs.delete(j.id); n++; }
      }
      return n;
    });
  }

  async suspendJobs(filter: JobFilter): Promise<number> {
    return this.withAtomicRollback(async () => {
      let n = 0;
      for (const j of this.jobs.values()) {
        if (this.matches(j, filter)) { j.suspended = true; n++; }
      }
      return n;
    });
  }

  async resumeJobs(filter: JobFilter): Promise<number> {
    return this.withAtomicRollback(async () => {
      let n = 0;
      for (const j of this.jobs.values()) {
        if (this.matches(j, filter)) { j.suspended = false; n++; }
      }
      return n;
    });
  }

  async queryJobs(filter: JobFilter): Promise<Job[]> {
    return [...this.jobs.values()].filter((j) => this.matches(j, filter)).map((j) => this.clone(j));
  }

  async listJobs(): Promise<Job[]> {
    return [...this.jobs.values()].map((j) => this.clone(j));
  }

  async deleteDeadletter(filter: JobFilter): Promise<number> {
    return this.withAtomicRollback(async () => {
      let n = 0;
      if (filter.ids && filter.ids.length > 0) {
        for (const id of filter.ids) {
          if (this.deadletters.delete(id)) n++;
        }
      }
      return n;
    });
  }

  async markCancelRequested(id: string, reason: string): Promise<void> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (j) {
        j.cancelRequested = true;
        j.cancelReason = reason;
      }
    });
  }

  async finalizeCancellation(id: string, reason: string): Promise<CancelOutcome> {
    const j = this.jobs.get(id);
    if (j) {
      if (j.status === 'LOCKED') return 'LOCKED';
      await this.moveToDeadletter(id, 'CANCELLED', { cancelReason: reason });
      return 'READY';
    }
    return 'NONE';
  }

  async rescheduleTimer(id: string, dueTime: Date): Promise<void> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (j) j.dueTime = dueTime;
    });
  }

  async rescheduleWithNewId(
    id: string,
    opts: { dueTime: Date; repeat?: string | null; endDate?: Date | null },
    _client?: PoolClient,
  ): Promise<string> {
    return this.withAtomicRollback(async () => {
      const j = this.jobs.get(id);
      if (!j) return id;
      const newId = randomUUID();
      this.jobs.delete(id);
      j.id = newId;
      j.dueTime = opts.dueTime;
      j.repeat = opts.repeat ?? null;
      j.endDate = opts.endDate ?? null;
      this.jobs.set(newId, j);
      await this.appendStateHistory(newId, null, 'READY', 'reschedule');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId: id,
            fromStatus: 'READY',
            toStatus: 'READY',
            event: 'RESCHEDULED',
            job: { ...j, id: newId },
            reason: 'manual-reschedule',
          },
          { client: undefined, query: async () => ({ rows: [] }) },
        );
      }
      this.safeNotify(() => this.listener?.onJobRescheduled?.(id, newId));
      return newId;
    });
  }

  async discardDeadletter(id: string, client?: PoolClient): Promise<boolean> {
    return this.withAtomicRollback(async () => {
      const dl = this.deadletters.get(id);
      if (!dl) return false;
      this.deadletters.delete(id);
      await this.appendStateHistory(id, dl.terminalReason, 'DISCARDED', 'discard-deadletter');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId: id,
            fromStatus: dl.terminalReason,
            toStatus: 'DISCARDED',
            event: 'DISCARDED',
            job: { ...dl },
            reason: 'discard-deadletter',
          },
          {},
        );
      }
      return true;
    });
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
    return this.withAtomicRollback(async () => {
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

      for (const id of ids) {
        const dl = this.deadletters.get(id);
        if (!dl) throw new Error(`Deadletter job ${id} not found`);
        if (dl.terminalReason === 'CANCELLED') throw new CancelledJobReprocessError(id);
        if (opts.tenantId !== undefined && (dl.tenantId ?? '') !== (opts.tenantId ?? '')) {
          throw new Error(`存在非当前租户的死信作业: ${id}`);
        }
      }

      for (const id of ids) {
        const dl = this.deadletters.get(id)!;
        this.deadletters.delete(id);
        let cfg = dl.handlerCfg ?? {};
        if (opts.handlerCfgPatch && typeof opts.handlerCfgPatch === 'object') {
          cfg = deepMerge(cfg, opts.handlerCfgPatch);
        }

        this.jobs.set(id, {
          id,
          status: 'READY',
          handlerType: dl.handlerType,
          handlerCfg: cfg,
          retries,
          priority: dl.priority ?? 0,
          exclusiveKey: dl.exclusiveKey ?? null,
          isTimer,
          dueTime,
          repeat: dl.repeat ?? null,
          endDate: dl.endDate ?? null,
          suspended: dl.suspended ?? false,
          lockOwner: null,
          lockToken: null,
          lockUntil: null,
          lockedAt: null,
          heartbeatAt: null,
          cancelRequested: false,
          cancelReason: null,
          category: dl.category,
          appModule: dl.appModule,
          tenantId: dl.tenantId,
          dedupeKey: dl.dedupeKey,
          createdAt: dl.originalCreatedAt ?? dl.createdAt ?? new Date(),
        });
        const reprocessReason = options?.executionToken
          ? `reprocess-deadletter:${options.executionToken}`
          : 'reprocess-deadletter';
        await this.appendStateHistory(id, dl.terminalReason, 'READY', reprocessReason);
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: dl.terminalReason,
              toStatus: 'READY',
              event: 'REPROCESSED',
              job: { ...dl },
              reason: reprocessReason,
            },
            {},
          );
        }
      }
      return ids.length;
    });
  }

  async safeReleaseExpiredLocks(opts: ResetExpiredOptions, now: Date, client?: PoolClient): Promise<ResetExpiredResult> {
    return this.withAtomicRollback(async () => {
      const result: ResetExpiredResult = {
        releasedIds: [],
        notExpiredIds: [],
        tokenMismatchIds: [],
        notFoundIds: [],
        releasedJobs: [],
      };
      let candidateIds = opts.candidateIds;
      if (!candidateIds || candidateIds.length === 0) {
        candidateIds = [];
        for (const [id, j] of this.jobs.entries()) {
          if (opts.tenantId !== undefined && j.tenantId !== opts.tenantId) continue;
          if (j.status === 'LOCKED' && j.lockUntil && j.lockUntil.getTime() < now.getTime()) {
            candidateIds.push(id);
          }
        }
      }
      for (const id of candidateIds) {
        const j = this.jobs.get(id);
        if (!j) {
          result.notFoundIds.push(id);
          continue;
        }
        if (opts.tenantId !== undefined && j.tenantId !== opts.tenantId) {
          result.notFoundIds.push(id);
          continue;
        }
        if (j.status !== 'LOCKED') {
          result.notExpiredIds.push(id);
          continue;
        }
        if (j.lockUntil && j.lockUntil.getTime() >= now.getTime()) {
          result.notExpiredIds.push(id);
          continue;
        }
        if (opts.expectedTokens && opts.expectedTokens[id] && j.lockToken !== opts.expectedTokens[id]) {
          result.tokenMismatchIds.push(id);
          continue;
        }
        if (opts.leaseSnapshots && opts.leaseSnapshots[id]) {
          const snap = opts.leaseSnapshots[id];
          if (snap.lockUntil && j.lockUntil && j.lockUntil.getTime() > new Date(snap.lockUntil).getTime()) {
            result.leaseChangedIds = result.leaseChangedIds ?? [];
            result.leaseChangedIds.push(id);
            continue;
          }
          if (snap.heartbeatAt && j.heartbeatAt && j.heartbeatAt.getTime() > new Date(snap.heartbeatAt).getTime()) {
            result.leaseChangedIds = result.leaseChangedIds ?? [];
            result.leaseChangedIds.push(id);
            continue;
          }
        }
        j.status = 'READY';
        j.revision = (j.revision ?? 1) + 1;
        j.lockOwner = null;
        j.lockToken = null;
        j.lockUntil = null;
        j.lockedAt = null;
        j.heartbeatAt = null;
        await this.appendStateHistory(id, 'LOCKED', 'READY', 'safe-release-expired-lock');
        if (this.participant) {
          await this.participant.onStateTransition(
            {
              jobId: id,
              fromStatus: 'LOCKED',
              toStatus: 'READY',
              event: 'RESET_EXPIRED',
              job: { ...j },
              lockToken: j.lockToken,
              reason: 'safe-release-expired-lock',
            },
            {},
          );
        }
        result.releasedIds.push(id);
        result.releasedJobs?.push({ id, tenantId: j.tenantId ?? null });
      }
      return result;
    });
  }

  async getDeadletter(id: string, client?: PoolClient): Promise<DeadletterRow | null> {
    const dl = this.deadletters.get(id);
    return dl ? { ...dl } : null;
  }

  async queryDeadletterPage(filter: DeadletterFilter, client?: PoolClient): Promise<DeadletterPageResult> {
    let list = Array.from(this.deadletters.values());
    if (filter.ids && filter.ids.length > 0) {
      const idSet = new Set(filter.ids);
      list = list.filter((dl) => idSet.has(dl.id));
    }
    if (filter.tenantIds && filter.tenantIds.length > 0) {
      const tSet = new Set(filter.tenantIds);
      list = list.filter((dl) => dl.tenantId && tSet.has(dl.tenantId));
    }
    if (filter.appModule) {
      list = list.filter((dl) => dl.appModule === filter.appModule);
    }
    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      const hSet = new Set(filter.handlerTypes);
      list = list.filter((dl) => hSet.has(dl.handlerType));
    }
    if (filter.terminalReason) {
      list = list.filter((dl) => dl.terminalReason === filter.terminalReason);
    }
    if (filter.errorSignature) {
      list = list.filter((dl) => dl.errorSignature === filter.errorSignature);
    }
    if (filter.searchKeyword) {
      const kw = filter.searchKeyword.toLowerCase();
      list = list.filter(
        (dl) =>
          dl.id.toLowerCase().includes(kw) ||
          (dl.errorMsg && dl.errorMsg.toLowerCase().includes(kw)) ||
          (dl.errorSignature && dl.errorSignature.toLowerCase().includes(kw)),
      );
    }
    if (filter.fromDate) {
      list = list.filter((dl) => dl.createdAt.getTime() >= filter.fromDate!.getTime());
    }
    if (filter.toDate) {
      list = list.filter((dl) => dl.createdAt.getTime() <= filter.toDate!.getTime());
    }

    const total = list.length;
    list.sort((a, b) => {
      const dir = filter.orderDirection === 'ASC' ? 1 : -1;
      return (a.createdAt.getTime() - b.createdAt.getTime()) * dir;
    });

    const offset = Math.max(filter.offset ?? 0, 0);
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 200);
    const items = list.slice(offset, offset + limit).map((d) => ({ ...d }));

    return { items, total };
  }

  async aggregateDeadletterSignatures(
    filter: DeadletterFilter,
    client?: PoolClient,
  ): Promise<DeadletterSignatureSummary[]> {
    let list = Array.from(this.deadletters.values()).filter(
      (dl) => dl.terminalReason === 'RETRY_EXHAUSTED',
    );
    if (filter.tenantIds && filter.tenantIds.length > 0) {
      const tSet = new Set(filter.tenantIds);
      list = list.filter((dl) => dl.tenantId && tSet.has(dl.tenantId));
    }
    if (filter.appModule) {
      list = list.filter((dl) => dl.appModule === filter.appModule);
    }
    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      const hSet = new Set(filter.handlerTypes);
      list = list.filter((dl) => hSet.has(dl.handlerType));
    }

    const groups = new Map<string, { summary: DeadletterSignatureSummary; tenants: Set<string> }>();
    for (const dl of list) {
      const sig = dl.errorSignature ?? 'UNKNOWN_ERROR';
      const key = `${sig}::${dl.handlerType}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          summary: {
            errorSignature: sig,
            handlerType: dl.handlerType,
            sampleErrorMessage: dl.errorMsg ?? '',
            count: 0,
            firstOccurredAt: dl.createdAt,
            lastOccurredAt: dl.createdAt,
            affectedTenants: [],
          },
          tenants: new Set(),
        };
        groups.set(key, g);
      }
      g.summary.count++;
      if (dl.createdAt.getTime() < g.summary.firstOccurredAt.getTime()) {
        g.summary.firstOccurredAt = dl.createdAt;
      }
      if (dl.createdAt.getTime() > g.summary.lastOccurredAt.getTime()) {
        g.summary.lastOccurredAt = dl.createdAt;
      }
      if (dl.tenantId) g.tenants.add(dl.tenantId);
    }

    return Array.from(groups.values()).map(({ summary, tenants }) => ({
      ...summary,
      affectedTenants: Array.from(tenants),
    }));
  }

  async getEnabledCategories(): Promise<string[]> {
    return [...this.enabledCategories];
  }

  async setEnabledCategories(cats: string[]): Promise<void> {
    this.enabledCategories = [...cats];
  }

  async appendStateHistory(
    jobId: string,
    from: string | null,
    to: string,
    reason?: string | null,
  ): Promise<void> {
    this.history.push({ jobId, fromStatus: from, toStatus: to, reason: reason ?? null, createdAt: new Date() });
  }

  async getStateHistory(jobId: string): Promise<StateHistoryEntry[]> {
    return this.history.filter((h) => h.jobId === jobId).map((h) => ({ ...h }));
  }

  async heartbeatNode(node: NodeInfo): Promise<void> {
    const existing = this.nodes.get(node.nodeId);
    const now = new Date();
    this.nodes.set(node.nodeId, {
      ...node,
      heartbeatAt: now,
      createdAt: existing?.createdAt ?? now,
    });
  }

  async removeNode(nodeId: string): Promise<void> {
    this.nodes.delete(nodeId);
  }

  async listNodes(): Promise<NodeRow[]> {
    return [...this.nodes.values()].map((n) => ({ ...n }));
  }

  async pruneStaleNodes(now: Date, maxAgeMs: number): Promise<number> {
    const cutoff = now.getTime() - maxAgeMs;
    let n = 0;
    for (const node of [...this.nodes.values()]) {
      if (node.heartbeatAt.getTime() < cutoff) {
        this.nodes.delete(node.nodeId);
        n++;
      }
    }
    return n;
  }

  async notify(): Promise<void> {
    // 内存实现无跨进程通知；drain 由测试直接驱动。
  }

  async listReadyJobs(): Promise<Job[]> {
    return [...this.jobs.values()].filter((j) => j.status === 'READY').map((j) => this.clone(j));
  }

  async listLockedJobs(): Promise<Array<{ id: string; lockOwner: string | null; lockUntil: Date | null }>> {
    return [...this.jobs.values()]
      .filter((j) => j.status === 'LOCKED')
      .map((j) => ({ id: j.id, lockOwner: j.lockOwner, lockUntil: j.lockUntil }));
  }

  async listDeadletter(): Promise<DeadletterRow[]> {
    return this.queryDeadletter();
  }

  async queryDeadletter(ids?: string[], tenantIds?: string[]): Promise<DeadletterRow[]> {
    const tSet = tenantIds && tenantIds.length > 0 ? new Set(tenantIds) : null;
    return [...this.deadletters.values()]
      .filter((d) => !ids || ids.length === 0 || ids.includes(d.id))
      .filter((d) => !tSet || (d.tenantId !== null && tSet.has(d.tenantId)))
      .map((d) => ({ ...d, handlerCfg: { ...d.handlerCfg } }));
  }

  private isScheduled(j: JobRow): boolean {
    return j.status === 'READY' && j.isTimer;
  }

  async countByStatus(): Promise<{ ready: number; locked: number; timer: number; deadletter: number }> {
    let ready = 0;
    let locked = 0;
    let timer = 0;
    for (const j of this.jobs.values()) {
      if (j.status === 'LOCKED') locked++;
      else if (this.isScheduled(j)) timer++;
      else if (j.status === 'READY') ready++;
    }
    return { ready, locked, timer, deadletter: this.deadletters.size };
  }

  async lockJobOrDeadletter(
    id: string,
    _client?: unknown,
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
    const dl = this.deadletters.get(id);
    if (dl) {
      return {
        id: dl.id,
        kind: 'deadletter',
        tenantId: dl.tenantId ?? null,
        terminalReason: dl.terminalReason,
        handlerType: dl.handlerType,
        handlerCfg: (dl.handlerCfg as Record<string, unknown>) ?? {},
        status: 'READY',
        lockUntil: null,
        lockOwner: null,
        retries: dl.retries,
        dueTime: null,
        isTimer: false,
        suspended: false,
        endDate: dl.endDate,
        repeat: dl.repeat,
        scheduledTime: null,
        revision: 1,
      };
    }
    const job = this.jobs.get(id);
    if (job) {
      return {
        id: job.id,
        kind: 'job',
        tenantId: job.tenantId ?? null,
        terminalReason: null,
        handlerType: job.handlerType,
        handlerCfg: (job.handlerCfg as Record<string, unknown>) ?? {},
        status: job.status === 'LOCKED' ? 'LOCKED' : 'READY',
        lockUntil: job.lockUntil,
        lockOwner: job.lockOwner,
        retries: job.retries,
        dueTime: job.dueTime,
        isTimer: job.isTimer,
        suspended: Boolean(job.suspended),
        endDate: job.endDate,
        repeat: job.repeat,
        scheduledTime: job.scheduledTime,
        revision: job.revision,
      };
    }
    return null;
  }

  async listRunningJobs(): Promise<RunningJob[]> {
    return [...this.jobs.values()]
      .filter((j) => j.status === 'LOCKED')
      .map((j) => ({
        id: j.id,
        handlerType: j.handlerType,
        lockOwner: j.lockOwner,
        lockedAt: j.lockedAt,
        heartbeatAt: j.heartbeatAt,
        lockUntil: j.lockUntil,
        category: j.category,
        lockToken: j.lockToken,
        tenantId: j.tenantId,
        retries: j.retries,
        appModule: j.appModule,
      }));
  }

  async suspectedDeadJobs(now: Date, thresholdMs: number, tenantId?: string): Promise<RunningJob[]> {
    const cutoff = now.getTime() - thresholdMs;
    return (await this.listRunningJobs()).filter(
      (j) =>
        j.heartbeatAt !== null &&
        j.heartbeatAt.getTime() < cutoff &&
        (tenantId === undefined || j.tenantId === tenantId),
    );
  }

  async attentionSummary(now: Date, thresholdMs: number, tenantId?: string): Promise<AttentionSummary> {
    let retrying = 0;
    for (const j of this.jobs.values()) {
      if (this.isScheduled(j) && (tenantId === undefined || j.tenantId === tenantId)) {
        retrying++;
      }
    }
    let deadletterCount = 0;
    for (const dl of this.deadletters.values()) {
      if (tenantId === undefined || dl.tenantId === tenantId) {
        deadletterCount++;
      }
    }
    return {
      deadletter: deadletterCount,
      suspectedDead: (await this.suspectedDeadJobs(now, thresholdMs, tenantId)).length,
      retrying,
    };
  }

  async listTimers(): Promise<TimerInfo[]> {
    return [...this.jobs.values()]
      .filter((j) => this.isScheduled(j))
      .sort((a, b) => a.dueTime!.getTime() - b.dueTime!.getTime())
      .map((t) => ({
        id: t.id,
        dueTime: t.dueTime!,
        repeat: t.repeat,
        endDate: t.endDate,
        handlerType: t.handlerType,
        cancelRequested: t.cancelRequested,
      }));
  }

  // ── v0.43 运维与调度干预原语 ─────────────────────────────────────────
  async requestImmediateExecution(
    jobId: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; now?: Date },
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.withAtomicRollback(async () => {
      const job = this.jobs.get(jobId);
      if (!job) return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      if (opts?.tenantId !== undefined && job.tenantId !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (job.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (job.status === 'LOCKED') return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      if (job.suspended) return { outcome: 'REJECTED', reason: 'JOB_SUSPENDED' };
      if (job.cancelRequested) return { outcome: 'REJECTED', reason: 'JOB_CANCELLED' };

      const fromStatus = job.status;
      job.status = 'READY';
      job.dueTime = opts?.now ?? new Date();
      job.waitingReason = null;
      job.revision = (job.revision ?? 1) + 1;

      await this.appendStateHistory(jobId, fromStatus, 'READY', 'immediate-execution');
      if (this.participant) {
        await this.participant.onStateTransition(
          {
            jobId,
            fromStatus,
            toStatus: 'READY',
            event: 'REPROCESSED',
            job: { ...job },
            reason: 'immediate-execution',
          },
          {},
        );
      }
      return { outcome: 'ACCEPTED', job: { ...job } };
    });
  }

  async rescheduleTimerV2(
    jobId: string,
    dueTime: Date,
    opts?: { expectedRevision?: number; tenantId?: string | null },
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.withAtomicRollback(async () => {
      const job = this.jobs.get(jobId);
      if (!job) return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      if (opts?.tenantId !== undefined && job.tenantId !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (job.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (job.status === 'LOCKED') return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      if (job.isTimer !== true) return { outcome: 'REJECTED', reason: 'NOT_A_TIMER' };
      if (job.suspended) return { outcome: 'REJECTED', reason: 'JOB_SUSPENDED' };
      if (job.endDate && dueTime.getTime() >= job.endDate.getTime()) {
        return { outcome: 'REJECTED', reason: 'EXCEEDS_END_DATE' };
      }

      job.dueTime = dueTime;
      job.revision = (job.revision ?? 1) + 1;
      await this.appendStateHistory(jobId, job.status, job.status, `reschedule-timer due=${dueTime.toISOString()}`);
      return { outcome: 'ACCEPTED', job: { ...job } };
    });
  }

  async cancelJobV2(
    jobId: string,
    reason: string,
    opts?: { expectedRevision?: number; tenantId?: string | null; mustBeTimer?: boolean },
  ): Promise<{ outcome: 'ACCEPTED' | 'REJECTED'; reason?: string; job?: Job }> {
    return this.withAtomicRollback(async () => {
      const job = this.jobs.get(jobId);
      if (!job) return { outcome: 'REJECTED', reason: 'JOB_NOT_FOUND' };
      if (opts?.tenantId !== undefined && job.tenantId !== opts.tenantId) {
        return { outcome: 'REJECTED', reason: 'TENANT_MISMATCH' };
      }
      if (opts?.expectedRevision !== undefined && (job.revision ?? 1) !== opts.expectedRevision) {
        return { outcome: 'REJECTED', reason: 'REVISION_MISMATCH' };
      }
      if (job.status === 'LOCKED') return { outcome: 'REJECTED', reason: 'JOB_ALREADY_LOCKED' };
      if (opts?.mustBeTimer && !job.isTimer) return { outcome: 'REJECTED', reason: 'NOT_A_TIMER' };

      await this.moveToDeadletter(jobId, 'CANCELLED', { cancelReason: reason });
      return { outcome: 'ACCEPTED' };
    });
  }

  async queryJobsPage(filter: JobPageFilter): Promise<JobPageResult> {
    const now = filter.now ?? new Date();
    let items = [...this.jobs.values()];

    if (filter.ids && filter.ids.length > 0) {
      const set = new Set(filter.ids);
      items = items.filter((j) => set.has(j.id));
    }

    if (filter.scopeMode === 'tenant') {
      if (filter.tenantId !== undefined) {
        items = items.filter((j) => j.tenantId === filter.tenantId);
      }
    } else if (filter.scopeMode === 'system') {
      items = items.filter((j) => !j.tenantId);
    }

    if (filter.handlerTypes && filter.handlerTypes.length > 0) {
      const set = new Set(filter.handlerTypes);
      items = items.filter((j) => set.has(j.handlerType));
    }

    if (filter.status) {
      items = items.filter((j) => j.status === filter.status);
    }

    if (filter.suspended !== undefined) {
      items = items.filter((j) => Boolean(j.suspended) === filter.suspended);
    }

    if (filter.readyOnly) {
      items = items.filter(
        (j) => j.status === 'READY' && !j.suspended && (!j.dueTime || j.dueTime.getTime() <= now.getTime()),
      );
    }

    if (filter.isTimer !== undefined) {
      items = items.filter((j) => j.isTimer === filter.isTimer);
    }

    if (filter.waitingReason !== undefined) {
      items = items.filter((j) => (j.waitingReason ?? null) === filter.waitingReason);
    }

    if (filter.overdueOnly) {
      items = items.filter(
        (j) => j.status === 'READY' && !j.suspended && j.dueTime !== null && j.dueTime.getTime() < now.getTime(),
      );
    }

    if (filter.exclusiveOnly) {
      items = items.filter((j) => !!j.exclusiveKey);
    }

    if (filter.dueBefore) {
      items = items.filter((j) => j.dueTime !== null && j.dueTime.getTime() <= filter.dueBefore!.getTime());
    }

    if (filter.dueAfter) {
      items = items.filter((j) => j.dueTime !== null && j.dueTime.getTime() >= filter.dueAfter!.getTime());
    }

    if (filter.diagnosticType) {
      const overdueCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.overdueMs ?? 60_000));
      const longRunCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.longRunMs ?? 300_000));
      const heartbeatCutoff = new Date(now.getTime() - (filter.diagnosticThresholds?.heartbeatTimeoutMs ?? 90_000));
      const lockedExKeys = new Set(
        Array.from(this.jobs.values())
          .filter((j) => j.status === 'LOCKED' && j.exclusiveKey)
          .map((j) => j.exclusiveKey!),
      );

      const diag = String(filter.diagnosticType).toUpperCase();
      items = items.filter((j) => {
        const isOverdue = j.status === 'READY' && !j.suspended && j.dueTime !== null && j.dueTime.getTime() <= overdueCutoff.getTime();
        const isLongRunning = j.status === 'LOCKED' && j.lockedAt !== null && j.lockedAt.getTime() <= longRunCutoff.getTime();
        const isHeartbeat = j.status === 'LOCKED' && (!j.heartbeatAt || j.heartbeatAt.getTime() <= heartbeatCutoff.getTime());
        const isExclusive = j.status === 'READY' && !j.suspended && !!j.exclusiveKey && lockedExKeys.has(j.exclusiveKey);

        if (diag === 'OVERDUE') return isOverdue;
        if (diag === 'LONG_RUNNING') return isLongRunning;
        if (diag === 'HEARTBEAT_TIMEOUT') return isHeartbeat;
        if (diag === 'EXCLUSIVE_WAIT') return isExclusive;
        return isOverdue || isLongRunning || isHeartbeat || isExclusive;
      });
    }

    if (filter.searchKeyword) {
      const kw = filter.searchKeyword.toLowerCase();
      items = items.filter(
        (j) =>
          j.id.toLowerCase().includes(kw) ||
          j.handlerType.toLowerCase().includes(kw) ||
          (j.exclusiveKey && j.exclusiveKey.toLowerCase().includes(kw)),
      );
    }

    const total = items.length;

    let orderField = filter.orderBy ?? 'createdAt';
    const isAsc = filter.orderDirection === 'ASC';

    items.sort((a, b) => {
      let va: any = (a as any)[orderField];
      let vb: any = (b as any)[orderField];
      if (va instanceof Date) va = va.getTime();
      if (vb instanceof Date) vb = vb.getTime();
      if (va === vb) return a.id.localeCompare(b.id);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return isAsc ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1);
    });

    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);

    return {
      items: items.slice(offset, offset + limit),
      total,
    };
  }

  async getJobsSummary(scope: {
    tenantId?: string | null;
    scopeMode?: 'tenant' | 'system' | 'all';
    now?: Date;
    scheduledDelayThresholdMs?: number;
    longRunThresholdMs?: number;
    heartbeatTimeoutMs?: number;
  }): Promise<JobsSummaryResult> {
    const asOf = scope.now ?? new Date();
    const scheduledDelayCutoff = asOf.getTime() - (scope.scheduledDelayThresholdMs ?? 60000);
    const longRunCutoff = asOf.getTime() - (scope.longRunThresholdMs ?? 300000);
    const heartbeatCutoff = asOf.getTime() - (scope.heartbeatTimeoutMs ?? 60000);

    let candidates = [...this.jobs.values()];
    if (scope.scopeMode === 'tenant') {
      candidates = candidates.filter((j) => (j.tenantId ?? '') === (scope.tenantId ?? ''));
    } else if (scope.scopeMode === 'system') {
      candidates = candidates.filter((j) => !j.tenantId);
    }

    let ready = 0;
    let locked = 0;
    let timerWaiting = 0;
    let retryWaiting = 0;
    let overdue = 0;
    let attention = 0;
    let oldestWaitingMs: number | null = null;

    for (const j of candidates) {
      const isReadyCandidate =
        j.status === 'READY' &&
        !j.suspended &&
        !j.cancelRequested &&
        (j.dueTime === null || j.dueTime.getTime() <= asOf.getTime());

      if (isReadyCandidate) {
        ready++;
        const eligibleSince = j.dueTime ?? j.createdAt;
        const waitMs = Math.max(0, asOf.getTime() - eligibleSince.getTime());
        if (oldestWaitingMs === null || waitMs > oldestWaitingMs) {
          oldestWaitingMs = waitMs;
        }
      }

      if (j.status === 'LOCKED') {
        locked++;
      }

      if (
        j.status === 'READY' &&
        !j.suspended &&
        j.isTimer &&
        j.dueTime &&
        j.dueTime.getTime() > asOf.getTime() &&
        (!j.waitingReason || j.waitingReason === 'SCHEDULE')
      ) {
        timerWaiting++;
      }

      if (
        j.status === 'READY' &&
        !j.suspended &&
        j.waitingReason === 'RETRY_BACKOFF' &&
        j.dueTime &&
        j.dueTime.getTime() > asOf.getTime()
      ) {
        retryWaiting++;
      }

      if (j.status === 'READY' && !j.suspended && j.dueTime && j.dueTime.getTime() < asOf.getTime()) {
        overdue++;
      }

      const isScheduledDelay =
        j.status === 'READY' && !j.suspended && j.dueTime !== null && j.dueTime.getTime() < scheduledDelayCutoff;
      const isLongRun =
        j.status === 'LOCKED' && j.lockedAt !== null && j.lockedAt.getTime() < longRunCutoff;
      const isHeartbeatDead =
        j.status === 'LOCKED' && j.heartbeatAt !== null && j.heartbeatAt.getTime() < heartbeatCutoff;
      const isLockExpired =
        j.status === 'LOCKED' && j.lockUntil !== null && j.lockUntil.getTime() < asOf.getTime();

      if (isScheduledDelay || isLongRun || isHeartbeatDead || isLockExpired) {
        attention++;
      }
    }

    return {
      ready,
      locked,
      timerWaiting,
      retryWaiting,
      overdue,
      attention,
      oldestWaitingMs,
      asOf,
    };
  }
}
