// ─────────────────────────────────────────────────────────────────────────────
// core/errors.ts — pg-scheduler 内核错误类型（框架无关）
// ─────────────────────────────────────────────────────────────────────────────

/** 协作式中断：handler 被 abort 时抛出（R14/R15，走取消语义、不重试）。 */
export class JobAbortedError extends Error {
  constructor(message = 'Job aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

/** 重试耗尽（内部标记，用于终态分流）。 */
export class RetryExhaustedError extends Error {
  constructor(message = 'Retry exhausted') {
    super(message);
    this.name = 'RetryExhaustedError';
  }
}

/** 对已取消（CANCELLED 终态）的 job 调重入时抛出（R13-U04）。 */
export class CancelledJobReprocessError extends Error {
  constructor(jobId: string) {
    super(`Cancelled job ${jobId} cannot be reprocessed`);
    this.name = 'CancelledJobReprocessError';
  }
}

/** 持锁失效：终局持锁更新失败（租约过期或被其他 Worker 抢占接管）时抛出，触发外层业务事务整体回滚。 */
export class JobLockLostError extends Error {
  constructor(jobId: string, action = 'complete') {
    super(`Job ${jobId} lock lost during ${action}: state migration failed or lease expired`);
    this.name = 'JobLockLostError';
  }
}

/** 判断是否为中断错误（AbortController 原生 abort 或 JobAbortedError 都命中）。 */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}
