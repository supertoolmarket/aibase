// ─────────────────────────────────────────────────────────────────────────────
// core/heartbeat-process.ts — 节点内中心化心跳：一个循环统一给本节点所有 in-flight job 续租
//
// 替代「每 job 一个 setInterval」：每个 Scheduler 实例一个定时器，每 tick 遍历本节点
// 正在执行（tracked）的 job，按「距上次心跳 >= heartbeatMs」判断是否续租。
// 正确性与 DB 写次数与分散 timer 完全等价，只省 timer 数量（高并发长任务才有意义）。
// In-process centralized heartbeat runner using a concurrent job registry.
// ─────────────────────────────────────────────────────────────────────────────
import type { Job } from '../types.ts';
import type { JobStorage } from '../storage/storage.ts';
import type { Clock } from './clock.ts';
import type { ResolvedConfig } from '../config.ts';
import { JobAbortedError } from './errors.ts';

interface Tracked {
  lockToken: string;
  lastHeartbeatAt: number;
  controller: AbortController;
}

export class HeartbeatProcess {
  private readonly tracked = new Map<string, Tracked>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Scan interval = heartbeatMs/5 to renew leases ahead of expiry and absorb tick jitter. */
  private readonly tickMs: number;
  private readonly storage: JobStorage;
  private readonly clock: Clock;
  private readonly cfg: ResolvedConfig;

  constructor(
    storage: JobStorage,
    clock: Clock,
    cfg: ResolvedConfig,
  ) {
    this.storage = storage;
    this.clock = clock;
    this.cfg = cfg;
    this.tickMs = Math.max(100, Math.floor(this.cfg.heartbeatMs / 5));
  }

  /** 是否启用（heartbeatMs<=0 关闭，零开销）。 */
  get enabled(): boolean {
    return this.cfg.heartbeatMs > 0;
  }

  /** 测试/观测：当前登记的 in-flight job 数。 */
  get trackedCount(): number {
    return this.tracked.size;
  }

  /** 测试/观测：定时器是否在跑。 */
  get running(): boolean {
    return this.timer !== null;
  }

  /** 执行开始时登记。 */
  track(job: Job, controller: AbortController): void {
    if (!this.enabled || !job.lockToken) return;
    this.tracked.set(job.id, {
      lockToken: job.lockToken,
      lastHeartbeatAt: this.clock.now().getTime(),
      controller,
    });
  }

  /** 执行结束时注销。 */
  untrack(jobId: string): void {
    this.tracked.delete(jobId);
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.tracked.clear();
  }

  /** 单轮扫描（定时器调用；测试可手动触发）。 */
  async tick(): Promise<void> {
    if (!this.enabled || this.tracked.size === 0) return;
    const now = this.clock.now();
    const nowMs = now.getTime();
    const due: Array<[string, Tracked]> = [];
    for (const [jobId, t] of this.tracked) {
      if (nowMs - t.lastHeartbeatAt >= this.cfg.heartbeatMs) due.push([jobId, t]);
    }
    await Promise.all(
      due.map(async ([jobId, t]) => {
        try {
          const lockUntil = new Date(nowMs + this.cfg.lockDurationMs);
          const alive = await this.storage.heartbeatJob(jobId, lockUntil, t.lockToken, now);
          if (!alive) {
            // job 被取消/删除/锁被别的 fetch 抢走（lockToken 不符）→ 中断本机执行（R13/R14 + 幽灵心跳防护）。
            if (!t.controller.signal.aborted) t.controller.abort(new JobAbortedError('lock lost or job cancelled'));
            this.tracked.delete(jobId);
          } else {
            t.lastHeartbeatAt = nowMs;
          }
        } catch {
          // 单条心跳失败不阻断其它 job 续租；下轮重试。
        }
      }),
    );
  }
}
