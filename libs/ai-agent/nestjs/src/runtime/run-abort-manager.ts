import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { BusinessException, ErrorCode, type AgentExitReason } from '@supertoolmarket/ai-agent-core';

interface StepAbortContextEntry {
  dispose: () => void;
}

interface RunAbortRecord {
  taskId: string;
  tenantId?: string;
  userId?: string;
  threadId?: string;
  threadScopeKey?: string;
  abortController: AbortController;
  abortReason?: AgentExitReason;
  startTime: number;
  segmentStartTime: number;
  totalTimeoutMs: number;
  remainingTimeoutMs: number;
  isPaused: boolean;
  globalTimer?: NodeJS.Timeout;
  onTimeout?: (taskId: string) => Promise<void> | void;
  stepContexts: Set<StepAbortContextEntry>;
}

export interface StartRunOptions {
  taskId: string;
  tenantId?: string;
  userId?: string;
  threadId?: string;
  threadScopeKey?: string;
  abortController?: AbortController;
  totalTimeoutMs?: number;
  onTimeout?: (taskId: string) => Promise<void> | void;
  supersedePreviousRun?: boolean;
}

export interface StepAbortContext {
  stepSignal: AbortSignal;
  dispose: () => void;
}

@Injectable()
export class RunAbortManager implements OnModuleDestroy {
  private readonly runs = new Map<string, RunAbortRecord>();
  private readonly threadActiveRuns = new Map<string, string>();

  /**
   * 启动并托管指定任务的唯一运行时中断控制器与生命周期
   */
  startRun(options: StartRunOptions): {
    abortSignal: AbortSignal;
    abortController: AbortController;
  } {
    const threadScopeKey =
      options.threadScopeKey ??
      (options.tenantId && options.userId && options.threadId
        ? `${options.tenantId}::${options.userId}::${options.threadId}`
        : undefined);

    // 抢占已有会话任务 (仅当显式启用了会话抢占且存在前序活跃任务)
    if (threadScopeKey && options.supersedePreviousRun !== false) {
      const existingTaskId = this.threadActiveRuns.get(threadScopeKey);
      if (existingTaskId && existingTaskId !== options.taskId) {
        this.abortTask(
          existingTaskId,
          'user_abort',
          new BusinessException(
            ErrorCode.AI_TASK_TIMEOUT,
            'Superseded by new run in same thread session',
            { superseded: true, newTaskId: options.taskId },
          ),
        );
      }
      this.threadActiveRuns.set(threadScopeKey, options.taskId);
    }

    const abortController = options.abortController ?? new AbortController();
    const totalTimeoutMs = options.totalTimeoutMs ?? 30_000;

    const now = Date.now();
    const record: RunAbortRecord = {
      taskId: options.taskId,
      tenantId: options.tenantId,
      userId: options.userId,
      threadId: options.threadId,
      threadScopeKey,
      abortController,
      startTime: now,
      segmentStartTime: now,
      totalTimeoutMs,
      remainingTimeoutMs: totalTimeoutMs,
      isPaused: false,
      onTimeout: options.onTimeout,
      stepContexts: new Set(),
    };

    if (totalTimeoutMs > 0) {
      this.scheduleGlobalTimer(record, totalTimeoutMs);
    }

    this.runs.set(options.taskId, record);

    return {
      abortSignal: abortController.signal,
      abortController,
    };
  }

  private scheduleGlobalTimer(record: RunAbortRecord, timeoutMs: number): void {
    if (record.globalTimer) {
      clearTimeout(record.globalTimer);
      record.globalTimer = undefined;
    }
    if (timeoutMs <= 0) {
      return;
    }
    record.globalTimer = setTimeout(async () => {
      // 关键防护：若任务当前处于人机挂起暂停态、已被取消或已结束，绝不触发超时回调
      if (record.isPaused || record.abortReason === 'user_abort' || record.abortController.signal.aborted) {
        return;
      }
      record.remainingTimeoutMs = 0;
      record.abortReason = 'timeout_exceeded';
      const timeoutErr = new BusinessException(
        ErrorCode.AI_TASK_TIMEOUT,
        'Task total execution timed out',
        { totalTimeout: true, taskId: record.taskId },
      );
      record.abortController.abort(timeoutErr);

      if (record.onTimeout) {
        try {
          await record.onTimeout(record.taskId);
        } catch {
          // 忽略超时回调中的内部异常，避免未捕获 Promise rejection
        }
      }
    }, timeoutMs);
  }

  /**
   * 进入人工审批 (WAITING_APPROVAL) 或等待客户端输入 (WAITING_INPUT) 挂起态时暂停全局超时倒计时，
   * 避免用户阅读卡片、刷新票据或修改参数期间触发 10014 任务超时。
   */
  pauseTimeout(taskId: string): void {
    const record = this.runs.get(taskId);
    if (!record || record.isPaused || record.abortReason || record.abortController.signal.aborted) {
      return;
    }
    if (record.globalTimer) {
      clearTimeout(record.globalTimer);
      record.globalTimer = undefined;
    }
    if (record.totalTimeoutMs > 0) {
      const elapsed = Math.max(0, Date.now() - record.segmentStartTime);
      record.remainingTimeoutMs = Math.max(0, record.remainingTimeoutMs - elapsed);
    }
    record.isPaused = true;
  }

  /**
   * 任务结束挂起恢复主动执行时重启全局超时倒计时（可按需保障恢复段最低可执行预算）。
   */
  resumeTimeout(taskId: string, minBudgetMs?: number): void {
    const record = this.runs.get(taskId);
    if (!record || record.abortReason || record.abortController.signal.aborted) {
      return;
    }
    if (!record.isPaused && record.globalTimer) {
      return;
    }
    record.isPaused = false;
    record.segmentStartTime = Date.now();
    if (record.totalTimeoutMs > 0) {
      if (typeof minBudgetMs === 'number' && minBudgetMs > record.remainingTimeoutMs) {
        record.remainingTimeoutMs = minBudgetMs;
      }
      if (record.remainingTimeoutMs > 0) {
        this.scheduleGlobalTimer(record, record.remainingTimeoutMs);
      }
    }
  }

  /**
   * 获取指定会话线程当前活跃的任务 ID（若存在）
   */
  getActiveRunForThread(tenantId: string, userId: string, threadId: string): string | undefined {
    return this.threadActiveRuns.get(`${tenantId}::${userId}::${threadId}`);
  }

  /**
   * 中止指定任务
   */
  abortTask(
    taskId: string,
    reason: AgentExitReason = 'user_abort',
    cause?: unknown,
  ): boolean {
    const record = this.runs.get(taskId);
    if (!record) {
      return false;
    }

    if (record.abortController.signal.aborted) {
      return false;
    }

    if (!record.abortReason) {
      record.abortReason = reason;
    }

    record.abortController.abort(
      cause ??
        new BusinessException(ErrorCode.AI_TASK_TIMEOUT, 'Task aborted', {
          taskId,
          reason,
        }),
    );

    return true;
  }

  /**
   * 为单步执行创建受全局硬截止期动态收窄的级联超时信号上下文
   */
  createStepAbortContext(taskId: string, stepTimeoutMs = 10_000): StepAbortContext {
    const record = this.runs.get(taskId);

    if (!record) {
      // 容错降级：若任务未在 RunAbortManager 注册，返回独立单步控制器
      const standaloneController = new AbortController();
      let timer: NodeJS.Timeout | null = setTimeout(() => {
        standaloneController.abort(
          new BusinessException(
            ErrorCode.AI_TASK_TIMEOUT,
            'Step execution timed out',
            { stepTimeout: true, taskId },
          ),
        );
      }, stepTimeoutMs);

      return {
        stepSignal: standaloneController.signal,
        dispose: () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
        },
      };
    }

    const activeElapsed = record.isPaused ? 0 : Math.max(0, Date.now() - record.segmentStartTime);
    const remainingGlobalMs =
      record.totalTimeoutMs > 0
        ? Math.max(0, record.remainingTimeoutMs - activeElapsed)
        : stepTimeoutMs;
    const effectiveStepTimeoutMs = Math.min(stepTimeoutMs, remainingGlobalMs);

    const stepAbortController = new AbortController();

    const onParentAbort = () => {
      if (!stepAbortController.signal.aborted) {
        stepAbortController.abort(record.abortController.signal.reason);
      }
    };

    if (record.abortController.signal.aborted) {
      stepAbortController.abort(record.abortController.signal.reason);
    } else {
      record.abortController.signal.addEventListener('abort', onParentAbort, {
        once: true,
      });
    }

    let stepTimer: NodeJS.Timeout | null = null;
    if (effectiveStepTimeoutMs > 0) {
      stepTimer = setTimeout(() => {
        record.abortReason = 'timeout_exceeded';
        const stepErr = new BusinessException(
          ErrorCode.AI_TASK_TIMEOUT,
          'Step execution timed out',
          { stepTimeout: true, taskId },
        );
        stepAbortController.abort(stepErr);
      }, effectiveStepTimeoutMs);
    } else {
      // 全局时间已耗尽，立即中断
      record.abortReason = 'timeout_exceeded';
      stepAbortController.abort(
        new BusinessException(
          ErrorCode.AI_TASK_TIMEOUT,
          'Task execution time exhausted before step initiation',
          { totalTimeout: true, taskId },
        ),
      );
    }

    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (stepTimer) {
        clearTimeout(stepTimer);
        stepTimer = null;
      }
      record.abortController.signal.removeEventListener('abort', onParentAbort);
      record.stepContexts.delete(contextEntry);
    };

    const contextEntry: StepAbortContextEntry = { dispose };
    record.stepContexts.add(contextEntry);

    return {
      stepSignal: stepAbortController.signal,
      dispose,
    };
  }

  /**
   * 获取任务的实际退出归因（若存在）
   */
  getAbortReason(taskId: string): AgentExitReason | undefined {
    return this.runs.get(taskId)?.abortReason;
  }

  /**
   * 获取任务的运行时中断信号
   */
  getSignal(taskId: string): AbortSignal | undefined {
    return this.runs.get(taskId)?.abortController.signal;
  }

  /**
   * 彻底清理任务所有定时器、单步上下文与索引
   */
  dispose(taskId: string): void {
    const record = this.runs.get(taskId);
    if (!record) return;

    if (record.globalTimer) {
      clearTimeout(record.globalTimer);
      record.globalTimer = undefined;
    }

    for (const ctx of record.stepContexts) {
      try {
        ctx.dispose();
      } catch {
        // ignore dispose error
      }
    }
    record.stepContexts.clear();

    if (
      record.threadScopeKey &&
      this.threadActiveRuns.get(record.threadScopeKey) === taskId
    ) {
      this.threadActiveRuns.delete(record.threadScopeKey);
    }

    this.runs.delete(taskId);
  }

  /**
   * 模块销毁时清理所有句柄
   */
  onModuleDestroy(): void {
    for (const taskId of Array.from(this.runs.keys())) {
      this.dispose(taskId);
    }
  }
}
