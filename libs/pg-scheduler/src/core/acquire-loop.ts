// ─────────────────────────────────────────────────────────────────────────────
// core/acquire-loop.ts — Drain 取件循环：防重入 + 批量 SKIP LOCKED（R4/R8/R10）
//
// 单实例同一时刻只一个取件循环（draining 标志）；排空期间收到的多次 trigger
// 合并成一次「再排空」（pending 标志）→ 消除 @Cron 重叠 & NOTIFY 风暴放大。
// ─────────────────────────────────────────────────────────────────────────────
import type { JobStorage } from '../storage/storage.ts';
import type { Executor } from './executor.ts';
import type { Clock } from './clock.ts';
import type { ResolvedConfig } from '../config.ts';

export class AcquireLoop {
  private readonly storage: JobStorage;
  private readonly executor: Executor;
  private readonly clock: Clock;
  private readonly cfg: ResolvedConfig;
  private readonly getCategories: () => Promise<string[]>;

  private draining = false;
  private pending = false;
  private idle: Promise<void> = Promise.resolve();
  private resolveIdle: (() => void) | null = null;

  /** 观测：曾同时活跃的排空循环峰值（单测断言恒为 1，R8）。 */
  maxConcurrentDrains = 0;
  private activeDrains = 0;

  constructor(
    storage: JobStorage,
    executor: Executor,
    clock: Clock,
    cfg: ResolvedConfig,
    getCategories: () => Promise<string[]>,
  ) {
    this.storage = storage;
    this.executor = executor;
    this.clock = clock;
    this.cfg = cfg;
    this.getCategories = getCategories;
  }

  /** 触发一轮排空；若已在排空则记 pending 合并，不并发第二个循环。 */
  trigger(): void {
    if (this.draining) {
      this.pending = true;
      return;
    }
    this.draining = true;
    this.idle = new Promise((resolve) => {
      this.resolveIdle = resolve;
    });
    void this.drain();
  }

  /** 等待当前排空结束（测试用）。 */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  private async drain(): Promise<void> {
    this.activeDrains++;
    if (this.activeDrains > this.maxConcurrentDrains) this.maxConcurrentDrains = this.activeDrains;
    try {
      do {
        this.pending = false;
        await this.drainOnce();
      } while (this.pending);
    } finally {
      this.activeDrains--;
      this.draining = false;
      const resolve = this.resolveIdle;
      this.resolveIdle = null;
      if (resolve) resolve();
    }
  }

  private async drainOnce(): Promise<void> {
    for (;;) {
      const cats = await this.getCategories();
      const jobs = await this.storage.acquireJobs({
        limit: this.cfg.batchSize,
        lockOwner: this.cfg.nodeId,
        lockDurationMs: this.cfg.lockDurationMs,
        now: this.clock.now(),
        onlyCategories: cats.length > 0 ? cats : null,
      });
      if (jobs.length === 0) break;
      await Promise.all(jobs.map((j) => this.executor.execute(j)));
    }
  }
}
