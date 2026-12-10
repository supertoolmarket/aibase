import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  type AgentToolCallRecord,
} from '@supertoolmarket/ai-agent-core';
import { RunAbortManager } from './run-abort-manager';
import { AgentLoopController } from './agent-loop-controller';
import { createAbortError, isAbortLikeError } from '../utils/abort-helpers';

/**
 * 物理受限并发信号量
 */
export class AsyncSemaphore {
  private activeCount = 0;
  private readonly waiters: Array<{
    resolve: (release: () => void) => void;
  }> = [];

  constructor(public readonly maxConcurrency: number) {
    if (maxConcurrency <= 0) {
      throw new Error('maxConcurrency must be positive');
    }
  }

  async acquire(abortSignal?: AbortSignal): Promise<() => void> {
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal.reason);
    }

    if (this.activeCount < this.maxConcurrency) {
      this.activeCount++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    }

    return new Promise<() => void>((resolve, reject) => {
      let settled = false;
      const waiter = {
        resolve: (releaseFn: () => void) => {
          if (settled) return;
          settled = true;
          if (abortSignal) {
            abortSignal.removeEventListener('abort', onAbort);
          }
          resolve(releaseFn);
        },
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(createAbortError(abortSignal?.reason));
      };

      if (abortSignal) {
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }

      this.waiters.push(waiter);
    });
  }

  private release(): void {
    if (this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      let released = false;
      const releaseFn = () => {
        if (released) return;
        released = true;
        this.release();
      };
      next.resolve(releaseFn);
    } else {
      this.activeCount--;
    }
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  getWaitingCount(): number {
    return this.waiters.length;
  }
}

/**
 * 判断是否为安全门禁或任务级中断异常（严禁被 softToolErrors 吞并）
 */
export function isSecurityOrHardGateException(
  err: unknown,
  taskAbortSignal?: AbortSignal,
): boolean {
  if (!err || typeof err !== 'object') return false;
  if ((err as any).hardGate === true || (err as any)?.details?.hardGate === true) {
    return true;
  }

  // 任务全局已取消
  if (taskAbortSignal?.aborted) {
    return true;
  }

  // 单工具级超时属于软错误可观测范围，但任务级超时与外部 Abort 绝不吞并
  const isToolTimeout =
    (err as any)?.toolTimeout === true || (err as any)?.details?.toolTimeout === true;
  if (isToolTimeout) {
    return false;
  }

  if (isAbortLikeError(err)) {
    return true;
  }

  const code = (err as any).code;
  if (
    code === ErrorCode.UNAUTHORIZED ||
    code === ErrorCode.AI_PERMISSION_DENIED ||
    code === ErrorCode.AI_HUMAN_ONLY_ACTION ||
    code === ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED ||
    code === ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED ||
    code === ErrorCode.AI_TOOL_VALIDATION_FAILED ||
    code === ErrorCode.AI_TASK_TIMEOUT
  ) {
    return true;
  }
  return false;
}

export interface ExecuteToolWithGuardOptions {
  toolName: string;
  toolCallId: string;
  args: unknown;
  tool: { execute: (args: unknown, ctx?: unknown) => Promise<unknown> };
  context?: unknown;
  abortSignal?: AbortSignal;
  toolTimeoutMs?: number;
  semaphore?: AsyncSemaphore;
  forceSettle?: boolean;
  softToolErrors?: boolean;
  terminal?: boolean;
}

export interface WrapToolsOptions {
  taskId: string;
  abortSignal?: AbortSignal;
  semaphore?: AsyncSemaphore;
  forceSettle?: boolean;
  softToolErrors?: boolean;
  getLoopContext?: () => {
    forceSettle?: boolean;
    softToolErrors?: boolean;
    abortSignal?: AbortSignal;
  };
}

@Injectable()
export class AgentRunner {
  private readonly runAbortManager: RunAbortManager;
  private readonly loopController: AgentLoopController;

  constructor(
    @Optional()
    @Inject(RunAbortManager)
    runAbortManager?: RunAbortManager,
    @Optional()
    @Inject(AgentLoopController)
    loopController?: AgentLoopController,
  ) {
    this.runAbortManager = runAbortManager || new RunAbortManager();
    this.loopController = loopController || new AgentLoopController();
  }

  createSemaphore(maxConcurrency = 4): AsyncSemaphore {
    return new AsyncSemaphore(maxConcurrency);
  }

  /**
   * 将业务工具集统一接入受保护的执行管道（受控信号量并发限制、单工具超时、软错误收敛及 Force Settle 物理阻断）
   */
  wrapTools(
    tools: Record<string, any>,
    options: WrapToolsOptions,
  ): Record<string, any> {
    const wrapped: Record<string, any> = {};
    for (const [name, toolDef] of Object.entries(tools)) {
      if (!toolDef) {
        wrapped[name] = toolDef;
        continue;
      }
      if (toolDef.executionMode === ExecutionMode.HITL_CONFIRM) {
        // M13: 流式推演阶段剥离 HITL_CONFIRM 工具的自动 execute 回调，使其停顿产出 tool-call 并挂起等待人工确认
        const { execute: _omitExecute, ...deferredHitlTool } = toolDef;
        wrapped[name] = {
          ...deferredHitlTool,
          executor: toolDef.executor ?? 'server',
          executionMode: ExecutionMode.HITL_CONFIRM,
        };
        continue;
      }
      if (typeof toolDef.execute !== 'function') {
        wrapped[name] = toolDef;
        continue;
      }
      wrapped[name] = {
        ...toolDef,
        execute: async (args: any, execContext?: any) => {
          const dynamicContext = options.getLoopContext ? options.getLoopContext() : {};
          const effectiveAbortSignal =
            execContext?.abortSignal ?? dynamicContext.abortSignal ?? options.abortSignal;
          const forceSettle = dynamicContext.forceSettle ?? options.forceSettle;
          const softToolErrors = dynamicContext.softToolErrors ?? options.softToolErrors ?? true;
          const toolCallId =
            execContext?.toolCallId || `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

          const record = await this.executeToolWithGuard({
            toolName: name,
            toolCallId,
            args,
            tool: toolDef,
            context: execContext,
            abortSignal: effectiveAbortSignal,
            toolTimeoutMs: toolDef.executionTimeoutMs ?? 10_000,
            semaphore: options.semaphore,
            forceSettle,
            softToolErrors,
            terminal: Boolean(toolDef.terminal),
          });

          return record.result;
        },
      };
    }
    return wrapped;
  }

  /**
   * 带物理信号量控制、硬门禁与软错误收敛的受保护工具执行包装
   */
  async executeToolWithGuard(
    params: ExecuteToolWithGuardOptions,
  ): Promise<AgentToolCallRecord> {
    if (params.abortSignal?.aborted) {
      throw createAbortError(params.abortSignal.reason);
    }

    // Force Settle 硬禁调桩：物理阻断违规工具调用
    if (params.forceSettle) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Tool execution is blocked during Force Settle step',
        { hardGate: true, toolName: params.toolName },
      );
    }

    const releaseSemaphore = params.semaphore
      ? await params.semaphore.acquire(params.abortSignal)
      : () => {};

    // 获得许可后再次检查父信号，防止排队等待期间被取消
    if (params.abortSignal?.aborted) {
      releaseSemaphore();
      throw createAbortError(params.abortSignal.reason);
    }

    const toolTimeoutMs = params.toolTimeoutMs ?? 10_000;
    const toolAbortController = new AbortController();

    const onParentAbort = () => {
      if (!toolAbortController.signal.aborted) {
        toolAbortController.abort(params.abortSignal?.reason);
      }
    };

    if (params.abortSignal) {
      params.abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    let timer: NodeJS.Timeout | null = null;
    const startTime = Date.now();
    let rawExecPromise: Promise<unknown> | null = null;

    try {
      rawExecPromise = params.tool.execute(params.args, {
        ...(params.context as object),
        abortSignal: toolAbortController.signal,
      });

      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new BusinessException(
            ErrorCode.AI_TASK_TIMEOUT,
            `Tool ${params.toolName} execution timed out after ${toolTimeoutMs}ms`,
            { toolTimeout: true },
          );
          toolAbortController.abort(timeoutErr);
          reject(timeoutErr);
        }, toolTimeoutMs);
      });

      const result = await Promise.race([rawExecPromise, timeoutPromise]);
      const durationMs = Date.now() - startTime;

      const isErr =
        this.loopController.isToolResultError(result).isError ||
        (result as any)?.isError === true;
      const isDenied = this.loopController.isHitlDeniedResult(result);

      return {
        toolCallId: params.toolCallId,
        toolName: params.toolName,
        args: params.args,
        result,
        terminal: params.terminal,
        succeeded: !isErr && !isDenied,
        isError: isErr,
        durationMs,
      };
    } catch (err: any) {
      // 绝对不吞并安全门禁与任务级中断
      if (
        isSecurityOrHardGateException(err, params.abortSignal) ||
        params.softToolErrors === false
      ) {
        throw err;
      }

      const durationMs = Date.now() - startTime;
      const softError = {
        isError: true,
        status: 'error',
        errorCode: err?.code ?? ErrorCode.AI_TOOL_EXECUTION_FAILED,
        errorMessage: err?.message || String(err),
        message: err?.message || String(err),
        retryable: true,
      };

      return {
        toolCallId: params.toolCallId,
        toolName: params.toolName,
        args: params.args,
        result: softError,
        terminal: params.terminal,
        isError: true,
        errorCode: softError.errorCode,
        errorMessage: softError.errorMessage,
        retryable: true,
        succeeded: false,
        durationMs,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (params.abortSignal) {
        params.abortSignal.removeEventListener('abort', onParentAbort);
      }

      // 核心铁律：许可 release 严格挂载在 rawExecPromise.finally()
      if (rawExecPromise) {
        rawExecPromise
          .finally(() => {
            releaseSemaphore();
          })
          .catch(() => {});
      } else {
        releaseSemaphore();
      }
    }
  }
}
