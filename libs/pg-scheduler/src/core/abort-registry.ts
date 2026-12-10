// ─────────────────────────────────────────────────────────────────────────────
// core/abort-registry.ts — 进程内 AbortController 表（R14 协作式中断本机路由）
// ─────────────────────────────────────────────────────────────────────────────
import { JobAbortedError } from './errors.ts';

export class AbortRegistry {
  private readonly map = new Map<string, AbortController>();

  /** 一次执行开始时登记，返回该执行的 AbortController。 */
  register(jobId: string): AbortController {
    const controller = new AbortController();
    this.map.set(jobId, controller);
    return controller;
  }

  /** 中断本机正在跑的 job；命中返回 true，未命中（非本机/已结束）返回 false。 */
  abort(jobId: string, reason: string): boolean {
    const controller = this.map.get(jobId);
    if (!controller) return false;
    controller.abort(new JobAbortedError(reason));
    return true;
  }

  has(jobId: string): boolean {
    return this.map.has(jobId);
  }

  /** 执行结束时注销。 */
  unregister(jobId: string): void {
    this.map.delete(jobId);
  }
}
