// ─────────────────────────────────────────────────────────────────────────────
// core/timer-loop.ts — timer 退化（job/timer 合并后）
//
// 合并模型下 timer 不再独立成表：定时 job 直接留在 pgsch_job（due_time 未来），
// 到期由取件条件 `due_time <= now` 直接满足，无需「扫描→晋升」。
// 本类退化为「触发一轮取件排空」，让到期的定时 job 被 acquire 循环拾取执行。
// repeat 重排在执行成功后由 Executor 原地 UPDATE due_time（不删插）。
// ─────────────────────────────────────────────────────────────────────────────
import type { AcquireLoop } from './acquire-loop.ts';

export class TimerLoop {
  private readonly acquireLoop: AcquireLoop;

  constructor(acquireLoop: AcquireLoop) {
    this.acquireLoop = acquireLoop;
  }

  /** 触发一轮排空，让到期定时 job 被取件执行；返回 0（合并后无「晋升」概念）。 */
  async tick(): Promise<number> {
    this.acquireLoop.trigger();
    await this.acquireLoop.whenIdle();
    return 0;
  }
}
