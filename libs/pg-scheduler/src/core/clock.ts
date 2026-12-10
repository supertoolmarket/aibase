// ─────────────────────────────────────────────────────────────────────────────
// core/clock.ts — 时钟抽象（统一判到期/锁；单测可注入可拨假时钟）
// ─────────────────────────────────────────────────────────────────────────────

export interface Clock {
  now(): Date;
}

/** 生产时钟：系统时间。 */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

/** 单测可拨时钟：手动 set/advance，避免真实等待退避/锁窗口。 */
export class ManualClock implements Clock {
  private t: number;
  constructor(start: Date = new Date()) {
    this.t = start.getTime();
  }
  now(): Date {
    return new Date(this.t);
  }
  set(d: Date): void {
    this.t = d.getTime();
  }
  advance(ms: number): void {
    this.t += ms;
  }
}
