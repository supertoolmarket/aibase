// ─────────────────────────────────────────────────────────────────────────────
// core/executor.ts — handler 分发 + AbortSignal 注入 + 取消/失败分流 + 心跳续租
// ─────────────────────────────────────────────────────────────────────────────
import type { Job, JobLifecycleListener, FailureDetails } from '../types.ts';
import type { JobHandlerRegistry } from '../types.ts';
import type { JobStorage } from '../storage/storage.ts';
import type { AbortRegistry } from './abort-registry.ts';
import type { Clock } from './clock.ts';
import type { ResolvedConfig } from '../config.ts';
import { backoffDelaySeconds } from '../config.ts';
import { computeNextRepeat, computeNextJobRun, parseDurationMs, parseIsoRepeat, type NextRepeat } from './repeat.ts';
import { isAbortError, JobLockLostError } from './errors.ts';
import { extractSafeFailureDetails } from './failure-details.ts';
import type { HeartbeatProcess } from './heartbeat-process.ts';

/** 用于退避延迟计算的默认最大重试次数（与 createJob 默认 retries 一致）。 */
const DEFAULT_MAX_RETRIES = 3;

/** Execution observation hooks injected by the host runtime. */
export interface JobExecutionObserver {
  /** 包裹一次执行（宿主负责 start/stop 与 scope 记录）。 */
  observe(job: Job, execute: () => Promise<void>): Promise<void>;
  /** 记录执行失败信息（不通过 throw 传播，宿主补记）。 */
  recordError(jobId: string, message: string, job?: Job): Promise<void> | void;
  /** 记录作业成功完成或重排终局（透传执行器最终确定的下次时间与结果）。 */
  onJobCompleted?(job: Job, outcome: 'COMPLETED' | 'INVALIDATED', nextRunAt: Date | null): Promise<void> | void;
  /** 记录作业延后执行。 */
  onJobDeferred?(job: Job, reason: string): Promise<void> | void;
}

export class Executor {
  private readonly registry: JobHandlerRegistry;
  private readonly storage: JobStorage;
  private readonly abortRegistry: AbortRegistry;
  private readonly clock: Clock;
  private readonly cfg: ResolvedConfig;
  private readonly observers: JobExecutionObserver[] = [];
  private readonly computeRepeat: (repeat: string, base: Date) => NextRepeat | null;
  private readonly heartbeat: HeartbeatProcess | null;

  constructor(
    registry: JobHandlerRegistry,
    storage: JobStorage,
    abortRegistry: AbortRegistry,
    clock: Clock,
    cfg: ResolvedConfig,
    observer?: JobExecutionObserver | null,
    heartbeat?: HeartbeatProcess | null,
    computeRepeat?: (repeat: string, base: Date) => NextRepeat | null,
  ) {
    this.registry = registry;
    this.storage = storage;
    this.abortRegistry = abortRegistry;
    this.clock = clock;
    this.cfg = cfg;
    if (observer) this.observers.push(observer);
    this.heartbeat = heartbeat ?? null;
    this.computeRepeat = computeRepeat ?? computeNextRepeat;
  }

  /** 注册执行观测钩子（支持多 observer 组合与动态注销）。 */
  addObserver(observer: JobExecutionObserver): () => void {
    this.observers.push(observer);
    return () => {
      const idx = this.observers.indexOf(observer);
      if (idx !== -1) this.observers.splice(idx, 1);
    };
  }

  async execute(job: Job): Promise<void> {
    const handler = this.registry.resolve(job.handlerType);
    if (!handler) {
      const errorMsg = `No handler registered for type: ${job.handlerType}`;
      const failureDetails: FailureDetails = {
        code: 'NO_HANDLER',
        message: errorMsg,
        errorSignature: `${job.handlerType}::NO_HANDLER`,
      };
      await this.storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', {
        errorMsg,
        failureDetails,
        lockToken: job.lockToken,
      });
      this.lifecycle()?.onJobDeadlettered?.(job.id, 'RETRY_EXHAUSTED', errorMsg);
      return;
    }

    const controller = this.abortRegistry.register(job.id);
    this.heartbeat?.track(job, controller);

    // 在调用 handler 前，提取不可变的调度保护与安全元数据快照（包括执行令牌，防止处理器篡改逃逸）
    const protectedKeys = ['__taskCode', '__cronOrRepeat', '__manual', '__executionToken'];
    const immutableSnapshot: Record<string, unknown> = {};
    if (job.handlerCfg) {
      for (const k of protectedKeys) {
        if (k in job.handlerCfg) {
          immutableSnapshot[k] = job.handlerCfg[k];
        }
      }
    }

    // 构造独立的只读作业快照与隔离的 handlerCfg，深拷贝 Date 实例，杜绝处理器通过 ctx.job 原地修改时间与调度元数据
    const cloneDate = (d?: Date | null): Date | null => (d ? new Date(d.getTime()) : null);
    const isolatedHandlerCfg = job.handlerCfg ? { ...job.handlerCfg } : {};
    const isolatedJobSnapshot: Readonly<Job> = Object.freeze({
      ...job,
      dueTime: cloneDate(job.dueTime),
      endDate: cloneDate(job.endDate),
      lockUntil: cloneDate(job.lockUntil),
      lockedAt: cloneDate(job.lockedAt),
      heartbeatAt: cloneDate(job.heartbeatAt),
      scheduledTime: cloneDate(job.scheduledTime),
      createdAt: cloneDate(job.createdAt) ?? new Date(),
      handlerCfg: Object.freeze({ ...isolatedHandlerCfg }),
    });

    const runExecution = async (): Promise<void> => {
      const ctx = {
        jobId: job.id,
        // 传给上下文的 handlerCfg 进行浅拷贝隔离，隔离处理器原地修改
        handlerCfg: isolatedHandlerCfg,
        tenantId: job.tenantId,
        signal: controller.signal,
        job: isolatedJobSnapshot,
      };
      const execResult = await handler.execute(ctx);
      // 执行器兜底（D5）：handler 从不查 signal 但已被 abort → 按取消处理。
      if (controller.signal.aborted) {
        throw new Error('Job execution aborted by signal');
      }
      // 失效判定（v0.43）：handler 返回 INVALIDATED 时透传至调度完成链路
      if (execResult && typeof execResult === 'object' && execResult.outcome === 'INVALIDATED') {
        await this.completeOrReschedule(job, { outcome: 'INVALIDATED', reason: execResult.reason });
        return;
      }
      // 延后判定：handler 返回 DEFERRED 时走不扣重试次数的延后路径，保留作业与数据库当前挂起状态
      if (execResult && typeof execResult === 'object' && execResult.outcome === 'DEFERRED') {
        // 业务配置替换语义与调度元数据防篡改保护：
        // 1) 仅精准剔除受保护的调度核心保留字段与安全标记（包括 __executionToken、__taskCode、__cronOrRepeat、__manual）
        const sanitizedBusinessCfg: Record<string, unknown> = {};
        if (execResult.handlerCfg) {
          for (const [k, v] of Object.entries(execResult.handlerCfg)) {
            if (!protectedKeys.includes(k)) {
              sanitizedBusinessCfg[k] = v;
            }
          }
        }
        // 2) 业务返回配置展开在先，强制以执行前不可变快照覆盖恢复所有调度与安全元数据（确保 __executionToken 绝不被覆盖或清空）
        const mergedHandlerCfg = execResult.handlerCfg
          ? {
              ...sanitizedBusinessCfg,
              ...immutableSnapshot,
            }
          : job.handlerCfg;

        const ok = await this.storage.deferJob(job.id, {
          lockToken: job.lockToken,
          reason: execResult.reason ?? 'suspended',
          retries: job.retries,
          handlerCfg: mergedHandlerCfg,
        });

        // 持锁延后更新失败视为失去执行权，抛出专用异常触发外层业务事务整体回滚
        if (!ok) {
          throw new JobLockLostError(job.id, 'defer');
        }

        // 只有持锁成功更新数据库状态后，才发布延后观测通知；且逐个隔离捕获异常，防止反向污染为执行失败
        for (const obs of this.observers) {
          try {
            await obs.onJobDeferred?.(job, execResult.reason ?? 'suspended');
          } catch (observerErr) {
            // 观测器通知异常严禁影响已持久化的作业延后终局
          }
        }
        return;
      }
      // Post-success callback executed outside the transaction.
      if (handler.afterExecute) await handler.afterExecute(ctx);
      const stopRepeating = Boolean(
        execResult &&
          typeof execResult === 'object' &&
          'stopRepeating' in execResult &&
          execResult.stopRepeating,
      );
      await this.completeOrReschedule(job, { stopRepeating });
    };

    try {
      if (this.observers.length > 0) {
        const chain = this.observers.reduceRight<() => Promise<void>>(
          (next, obs) => () => obs.observe(job, next),
          runExecution,
        );
        await chain();
      } else {
        await runExecution();
      }
    } catch (err) {
      if (err instanceof JobLockLostError) {
        // 作业执行期间已失去持锁权（租约过期或已被其他节点接管抢占）。
        // 错误已在外层 observer/事务冒泡触发整体回滚，此处严禁再去二次调用 handleFailure 篡改状态，避免覆盖新领用者。
        return;
      }
      if (isAbortError(err) || controller.signal.aborted) {
        if (this.observers.length > 0) {
          const cancelChain = this.observers.reduceRight<() => Promise<void>>(
            (next, obs) => () => obs.observe(job, next),
            () => this.finalizeCancel(job, controller),
          );
          await cancelChain();
        } else {
          await this.finalizeCancel(job, controller);
        }
      } else {
        if (this.observers.length > 0) {
          const failChain = this.observers.reduceRight<() => Promise<void>>(
            (next, obs) => () => obs.observe(job, next),
            () => this.handleFailure(job, err),
          );
          await failChain();
        } else {
          await this.handleFailure(job, err);
        }
      }
    } finally {
      this.heartbeat?.untrack(job.id);
      this.abortRegistry.unregister(job.id);
    }
  }

  /** 成功完成：一次性 job 删除；repeat job 原地重排 due_time 到下次（不删插）。校验 lockToken */
  private async completeOrReschedule(
    job: Job,
    opts?: { outcome?: 'COMPLETED' | 'INVALIDATED'; reason?: string | null; stopRepeating?: boolean },
  ): Promise<void> {
    let nextTime: Date | null = null;
    let ok = false;
    if (opts?.outcome !== 'INVALIDATED' && !opts?.stopRepeating && job.repeat) {
      const now = this.clock.now();
      const base = job.scheduledTime ?? job.dueTime ?? now;
      const next = computeNextJobRun(job.repeat, base, now, job.endDate, this.computeRepeat);

      if (next) {
        nextTime = next.time;
        ok = await this.storage.completeJob(job.id, next.time, next.nextRepeat, {
          lockToken: job.lockToken,
          outcome: opts?.outcome,
          reason: opts?.reason,
        });
      } else {
        ok = await this.storage.completeJob(job.id, null, null, {
          lockToken: job.lockToken,
          outcome: opts?.outcome,
          reason: opts?.reason,
        });
      }
    } else {
      ok = await this.storage.completeJob(job.id, null, null, {
        lockToken: job.lockToken,
        outcome: opts?.outcome,
        reason: opts?.reason,
      });
    }

    // 持锁完成/重排失败视为执行期间失去执行权（租约过期或被其他节点接管抢占），
    // 必须抛出专用异常触发外层受控业务事务整体回滚，杜绝业务已提交而作业被重复领取的幽灵执行
    if (!ok) {
      throw new JobLockLostError(
        job.id,
        opts?.outcome === 'INVALIDATED' ? 'invalidate' : 'complete/reschedule',
      );
    }

    // 只有持锁落库成功后才发布终局通知；且逐个隔离捕获，异常严禁反向污染为作业执行失败
    for (const obs of this.observers) {
      if (obs.onJobCompleted) {
        try {
          await obs.onJobCompleted(job, opts?.outcome ?? 'COMPLETED', nextTime);
        } catch (observerErr) {
          // 观测器通知异常严禁影响已持久化的作业完成终局
        }
      }
    }
  }

  private async finalizeCancel(job: Job, controller: AbortController): Promise<void> {
    const reason = this.abortReason(controller) ?? job.cancelReason ?? 'cancelled';
    await this.storage.moveToDeadletter(job.id, 'CANCELLED', {
      cancelReason: reason,
      lockToken: job.lockToken,
    });
    this.lifecycle()?.onJobCanceled?.(job.id, reason);
  }

  private abortReason(controller: AbortController): string | null {
    const r = controller.signal.reason;
    if (r instanceof Error) return r.message;
    if (typeof r === 'string') return r;
    return null;
  }

  private isImmediateBlockingFailure(err: unknown, details: ReturnType<typeof extractSafeFailureDetails>): boolean {
    const anyErr = err as Record<string, unknown> | null;
    const causeErr = (anyErr?.cause && typeof anyErr.cause === 'object') ? (anyErr.cause as Record<string, unknown>) : null;
    const code = details.code ?? (anyErr?.errorCode as string | undefined) ?? (anyErr?.code as string | undefined) ?? (causeErr?.errorCode as string | undefined) ?? (causeErr?.code as string | undefined);
    if (code === 'BPMN_ORG_RESOLVER_UNAVAILABLE') {
      return true;
    }
    if (anyErr?.nonRetryable === true || causeErr?.nonRetryable === true) {
      return true;
    }
    return false;
  }

  private async handleFailure(job: Job, err: unknown): Promise<void> {
    const details = extractSafeFailureDetails(job.handlerType, err);
    const immediateBlocking = this.isImmediateBlockingFailure(err, details);
    const newRetries = immediateBlocking ? 0 : job.retries - 1;
    let ok = false;
    if (immediateBlocking || newRetries <= 0) {
      ok = await this.storage.moveToDeadletter(job.id, 'RETRY_EXHAUSTED', {
        errorMsg: details.message,
        failureDetails: details,
        lockToken: job.lockToken,
      });
      if (ok) {
        this.lifecycle()?.onJobDeadlettered?.(job.id, 'RETRY_EXHAUSTED', details.message);
      }
    } else {
      const failureIndex = Math.max(0, DEFAULT_MAX_RETRIES - job.retries);
      const delaySeconds = backoffDelaySeconds(failureIndex, this.cfg.backoffBaseSeconds);
      const dueTime = new Date(this.clock.now().getTime() + delaySeconds * 1000);
      ok = await this.storage.moveToTimer(job.id, dueTime, newRetries, {
        lockToken: job.lockToken,
        errorMsg: details.message,
        failureDetails: details,
        executionToken: (job.handlerCfg as Record<string, unknown>)?.__executionToken as string | undefined,
      });
      if (ok) {
        this.lifecycle()?.onJobFailed?.(job.id, newRetries, details.message);
      }
    }

    // 只有持锁落库成功（未被其它 Worker 接管）后，才向 Observer 发布失败通知
    if (ok) {
      for (const obs of this.observers) {
        try {
          await obs.recordError(job.id, details.message, job);
        } catch (observerErr) {
          // 观测器异常吞错隔离
        }
      }
    }
  }

  /** 生命周期回调（可选；由 storage 注入的实现提供，未设置时全部跳过） */
  private lifecycle(): JobLifecycleListener | null {
    return this.storage.getLifecycleListener?.() ?? null;
  }
}
