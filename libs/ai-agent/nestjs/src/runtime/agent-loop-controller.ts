import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  isToolOutputDenied,
  stableJsonSerialize,
  type AgentExitReason,
  type AgentLoopDecision,
  type AgentLoopOptions,
  type AgentStepResult,
  type AgentToolCallRecord,
  type TokenBudgetPolicy,
  type TokenReservation,
} from '@supertoolmarket/ai-agent-core';

/**
 * 在途 Token 预算与硬上限追踪器
 */
export class TokenBudgetTracker {
  private settledConsumedTokens = 0;
  private hasUnknownStep = false;
  private readonly activeReservations = new Map<string, TokenReservation>();
  private readonly settledRequests = new Set<string>();

  constructor(
    private readonly maxTotalTokens?: number,
    private readonly budgetPolicy: TokenBudgetPolicy = 'fail_closed',
  ) {}

  /**
   * 在发起模型请求或 M07 修复请求前预占 Token 额度
   */
  reserve(
    requestId: string,
    estimatedInputTokens: number,
    requestedMaxOutput?: number,
    modelCapMaxOutput: number = 4096,
  ): {
    allowed: boolean;
    effectiveMaxOutputTokens?: number;
    exitReason?: AgentExitReason;
  } {
    if (!this.maxTotalTokens || this.maxTotalTokens <= 0) {
      return {
        allowed: true,
        effectiveMaxOutputTokens: requestedMaxOutput ?? modelCapMaxOutput,
      };
    }

    if (this.hasUnknownStep) {
      if (this.budgetPolicy === 'fail_closed') {
        return {
          allowed: false,
          exitReason: 'token_budget_exceeded',
        };
      }
    }

    let totalReserved = 0;
    for (const res of this.activeReservations.values()) {
      totalReserved += res.estimatedInputTokens + res.reservedOutputTokens;
    }

    const available = this.maxTotalTokens - this.settledConsumedTokens - totalReserved;

    if (available <= estimatedInputTokens) {
      return {
        allowed: false,
        exitReason: 'token_budget_exceeded',
      };
    }

    const availableForOutput = available - estimatedInputTokens;
    const desiredOutput = requestedMaxOutput ?? modelCapMaxOutput;
    const effectiveMaxOutputTokens = Math.min(
      modelCapMaxOutput,
      desiredOutput,
      availableForOutput,
    );

    this.activeReservations.set(requestId, {
      estimatedInputTokens,
      reservedOutputTokens: effectiveMaxOutputTokens,
      createdAt: Date.now(),
    });

    return {
      allowed: true,
      effectiveMaxOutputTokens,
    };
  }

  /**
   * 模型步结束或抛错后幂等结算 Token 额度
   */
  settle(
    requestId: string,
    actualUsage?: {
      totalTokens?: number;
      promptTokens?: number;
      completionTokens?: number;
    },
    markUnknown?: boolean,
  ): void {
    if (this.settledRequests.has(requestId)) {
      return;
    }
    this.settledRequests.add(requestId);

    const reservation = this.activeReservations.get(requestId);
    this.activeReservations.delete(requestId);

    if (markUnknown || (!actualUsage && !reservation)) {
      this.hasUnknownStep = true;
      if (this.budgetPolicy === 'estimate_fallback' && reservation) {
        this.settledConsumedTokens +=
          reservation.estimatedInputTokens + reservation.reservedOutputTokens;
      }
      return;
    }

    if (
      actualUsage &&
      (actualUsage.totalTokens !== undefined ||
        actualUsage.promptTokens !== undefined)
    ) {
      const used =
        actualUsage.totalTokens ??
        ((actualUsage.promptTokens ?? 0) + (actualUsage.completionTokens ?? 0));
      this.settledConsumedTokens += used;
    } else {
      this.hasUnknownStep = true;
      if (this.budgetPolicy === 'estimate_fallback' && reservation) {
        this.settledConsumedTokens +=
          reservation.estimatedInputTokens + reservation.reservedOutputTokens;
      }
    }
  }

  getSettledConsumedTokens(): number {
    return this.settledConsumedTokens;
  }

  getHasUnknownStep(): boolean {
    return this.hasUnknownStep;
  }

  getActiveReservationsCount(): number {
    return this.activeReservations.size;
  }

  getRemainingTokens(): number {
    if (!this.maxTotalTokens || this.maxTotalTokens <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    let totalReserved = 0;
    for (const res of this.activeReservations.values()) {
      totalReserved += res.estimatedInputTokens + res.reservedOutputTokens;
    }
    return Math.max(0, this.maxTotalTokens - this.settledConsumedTokens - totalReserved);
  }
}

/**
 * 工具推演循环单会话状态
 */
export class AgentLoopSession {
  public readonly budgetTracker: TokenBudgetTracker;
  public completedSteps = 0;
  public circuitBreakerTripped = false;
  private readonly consecutiveFailingSignatures = new Map<string, number>();
  private lastCallSignature = '';
  private consecutiveIdenticalCallsCount = 0;
  private sawHitlDenied = false;

  constructor(public readonly options: AgentLoopOptions = {}) {
    this.budgetTracker = new TokenBudgetTracker(
      options.maxTotalTokens,
      options.unknownUsageBudgetPolicy ?? 'fail_closed',
    );
  }

  /**
   * 记录工具调用并检测连续同参调用
   */
  recordCallSignature(signature: string): { tripsIdenticalBreaker: boolean } {
    if (this.lastCallSignature === signature) {
      this.consecutiveIdenticalCallsCount++;
    } else {
      this.lastCallSignature = signature;
      this.consecutiveIdenticalCallsCount = 1;
    }

    const maxIdentical = this.options.maxConsecutiveIdenticalCalls ?? 5;
    if (this.consecutiveIdenticalCallsCount >= maxIdentical) {
      this.circuitBreakerTripped = true;
      return { tripsIdenticalBreaker: true };
    }
    return { tripsIdenticalBreaker: false };
  }

  /**
   * 记录工具执行结果并检测连续失败熔断
   */
  recordToolResult(
    signature: string,
    isError: boolean,
    retryable?: boolean,
  ): { tripsFailingBreaker: boolean } {
    if (isError) {
      const currentFailures = (this.consecutiveFailingSignatures.get(signature) ?? 0) + 1;
      this.consecutiveFailingSignatures.set(signature, currentFailures);

      const maxFailing = this.options.maxConsecutiveFailingCalls ?? 3;
      if (currentFailures >= maxFailing || retryable === false) {
        this.circuitBreakerTripped = true;
        return { tripsFailingBreaker: true };
      }
    } else {
      this.consecutiveFailingSignatures.delete(signature);
    }
    return { tripsFailingBreaker: false };
  }

  setSawHitlDenied(saw: boolean): void {
    this.sawHitlDenied = saw;
  }

  getSawHitlDenied(): boolean {
    return this.sawHitlDenied;
  }
}

@Injectable()
export class AgentLoopController {
  /**
   * 计算工具调用参数的规范化 MD5 签名
   */
  computeToolCallSignature(toolName: string, args: unknown): string {
    let parsedArgs = args;
    if (typeof args === 'string') {
      try {
        parsedArgs = JSON.parse(args);
      } catch {
        parsedArgs = args;
      }
    }
    const serialized = stableJsonSerialize(parsedArgs);
    return crypto.createHash('md5').update(`${toolName}:${serialized}`).digest('hex');
  }

  /**
   * 判定工具返回值是否属于执行错误 (排除 HITL 人工拒绝状态)
   */
  isToolResultError(result: unknown): {
    isError: boolean;
    errorCode?: number;
    message?: string;
  } {
    if (!result || typeof result !== 'object') {
      return { isError: false };
    }

    const obj = result as Record<string, unknown>;

    // 显式排除 HITL 人工拒绝状态 (tool-output-denied / denied / rejected 属于合法观察态，非物理执行错误)
    if (isToolOutputDenied(obj)) {
      return { isError: false };
    }

    if (obj.isError === true || obj.status === 'error') {
      return {
        isError: true,
        errorCode: typeof obj.errorCode === 'number' ? obj.errorCode : undefined,
        message:
          typeof obj.message === 'string'
            ? obj.message
            : typeof obj.errorMessage === 'string'
              ? obj.errorMessage
              : undefined,
      };
    }

    return { isError: false };
  }

  /**
   * 判定工具结果是否为 HITL 人工明确拒绝
   */
  isHitlDeniedResult(result: unknown): boolean {
    return isToolOutputDenied(result);
  }

  /**
   * 创建新的推演循环会话
   */
  createSession(options: AgentLoopOptions = {}): AgentLoopSession {
    return new AgentLoopSession(options);
  }

  /**
   * 步骤准入检查（在发起模型调用前执行）
   */
  inspectNextStep(context: {
    completedSteps: number;
    options: AgentLoopOptions;
    session?: AgentLoopSession;
  }): AgentLoopDecision {
    const { completedSteps, options, session } = context;
    const maxSteps = Math.min(20, Math.max(1, options.maxSteps ?? 5));

    // 1. 独立于 Force Settle 的硬步数准入门禁 (Hard Step Gate)
    if (completedSteps >= maxSteps) {
      return {
        allowed: false,
        exitReason: 'max_steps_exceeded',
        action: 'terminate',
      };
    }

    // 2. 检查熔断状态
    if (session?.circuitBreakerTripped) {
      return {
        allowed: false,
        exitReason: 'circuit_breaker_loop',
        action: 'terminate',
      };
    }

    // 3. N-1 Force Settle 决策
    const enableForceSettle = options.enableForceSettle ?? true;
    if (enableForceSettle && maxSteps >= 2 && completedSteps === maxSteps - 1) {
      return {
        allowed: true,
        action: 'force_settle',
        forceSettle: true,
        toolChoice: 'none',
        keepToolSchemasForToolChoiceNone: true,
        blockToolExecution: true,
        injectedPrompt:
          'This is the final step. Synthesize your final response now without making further tool calls.',
      };
    }

    return {
      allowed: true,
      action: 'continue',
    };
  }

  /**
   * 别名，对齐规范名 prepareExecutionStep
   */
  prepareExecutionStep(context: {
    completedSteps: number;
    options: AgentLoopOptions;
    session?: AgentLoopSession;
  }): AgentLoopDecision {
    return this.inspectNextStep(context);
  }

  /**
   * 单步完成后求值退出决策（五层安全退出防御体系）
   */
  async evaluateStepOutcome(context: {
    step: number;
    completedSteps: number;
    stepResult: AgentStepResult;
    options: AgentLoopOptions;
    session?: AgentLoopSession;
    history?: AgentStepResult[];
  }): Promise<AgentLoopDecision> {
    const { step, completedSteps, stepResult, options, session, history = [] } = context;

    // 自定义停机条件检测
    if (options.stopWhen && options.stopWhen.length > 0) {
      for (const cond of options.stopWhen) {
        try {
          const shouldStop = await cond({
            step,
            stepResult,
            history,
          });
          if (shouldStop) {
            return {
              allowed: false,
              exitReason: 'natural_finish',
              action: 'terminate',
            };
          }
        } catch {
          // ignore error in stop condition
        }
      }
    }

    const toolResults = stepResult.toolResults ?? [];
    const terminalToolNames = new Set(options.terminalToolNames ?? []);

    // 遍历工具执行结果进行状态统计
    let sawSuccessfulTerminal = false;
    let sawHitlDenied = false;

    for (const tr of toolResults) {
      const isTerminal = tr.terminal === true || terminalToolNames.has(tr.toolName);
      const errInfo = this.isToolResultError(tr.result);
      const isErr = tr.isError === true || errInfo.isError;
      const isDenied = this.isHitlDeniedResult(tr.result);

      if (isDenied) {
        sawHitlDenied = true;
        session?.setSawHitlDenied(true);
      }

      const succeeded = !isErr && !isDenied;
      tr.succeeded = succeeded;

      if (isTerminal && succeeded) {
        sawSuccessfulTerminal = true;
      }

      // 统计连续失败熔断
      if (session) {
        const sig = tr.signature ?? this.computeToolCallSignature(tr.toolName, tr.args);
        const breaker = session.recordToolResult(sig, isErr, tr.retryable);
        if (breaker.tripsFailingBreaker) {
          return {
            allowed: false,
            exitReason: 'circuit_breaker_loop',
            action: 'terminate',
          };
        }
      }
    }

    // Layer 2: 成功终结型工具判定 (不误判)
    if (sawSuccessfulTerminal) {
      return {
        allowed: false,
        exitReason: 'terminal_tool_called',
        action: 'terminate',
      };
    }

    // Layer 2: HITL 人工拒绝观察态
    if (sawHitlDenied) {
      return {
        allowed: false,
        exitReason: 'hitl_denied',
        action: 'terminate',
      };
    }

    // 检查是否有新发起的工具调用
    const hasToolCalls = (stepResult.toolCalls && stepResult.toolCalls.length > 0) || false;

    // 若无工具调用且自然结束 (finishReason === 'stop')
    if (!hasToolCalls && stepResult.finishReason === 'stop') {
      const isForceSettleStep =
        (options.enableForceSettle ?? true) &&
        (options.maxSteps ?? 5) >= 2 &&
        completedSteps >= (options.maxSteps ?? 5);

      return {
        allowed: false,
        exitReason: isForceSettleStep ? 'force_settle_success' : 'natural_finish',
        action: 'terminate',
      };
    }

    // 检查下一步准入
    return this.inspectNextStep({
      completedSteps,
      options,
      session,
    });
  }

  /**
   * 严格核验证验与分流
   */
  validateCompletionEvidence(
    exitReason: AgentExitReason,
    stepResult: AgentStepResult,
    extra?: { sawHitlDenied?: boolean },
  ): { isValid: boolean; normalizedExitReason: AgentExitReason } {
    if (exitReason === 'natural_finish' || exitReason === 'force_settle_success') {
      const isValid =
        stepResult.finishReason === 'stop' &&
        (!stepResult.toolCalls || stepResult.toolCalls.length === 0) &&
        !stepResult.error;
      return {
        isValid,
        normalizedExitReason: isValid ? exitReason : 'max_steps_exceeded',
      };
    }

    if (exitReason === 'terminal_tool_called') {
      const toolResults = stepResult.toolResults ?? [];
      const hasSuccessfulTerminal = toolResults.some(
        (tr) => tr.terminal === true && tr.succeeded === true && !tr.isError,
      );
      return {
        isValid: hasSuccessfulTerminal,
        normalizedExitReason: hasSuccessfulTerminal ? exitReason : 'error',
      };
    }

    if (exitReason === 'hitl_denied') {
      const isValid = extra?.sawHitlDenied === true;
      return {
        isValid,
        normalizedExitReason: isValid ? exitReason : 'error',
      };
    }

    return {
      isValid: true,
      normalizedExitReason: exitReason,
    };
  }
}
