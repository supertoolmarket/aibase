/**
 * Agent 退出原因枚举（11 种合法枚举）
 */
export type AgentExitReason =
  | 'natural_finish'
  | 'user_abort'
  | 'force_settle_success'
  | 'hitl_denied'
  | 'terminal_tool_called'
  | 'circuit_breaker_loop'
  | 'timeout_exceeded'
  | 'token_budget_exceeded'
  | 'max_steps_exceeded'
  | 'quota_depleted'
  | 'error';

/**
 * 工具调用记录契约
 */
export interface AgentToolCallRecord {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown> | unknown;
  result?: unknown;
  isError?: boolean;
  errorCode?: number;
  errorMessage?: string;
  retryable?: boolean;
  signature?: string;
  executor?: 'server' | 'client';
  terminal?: boolean;
  succeeded?: boolean;
  durationMs?: number;
}

/**
 * 单步执行结果契约
 */
export interface AgentStepResult {
  step: number;
  finishReason?: string;
  text?: string;
  reasoning?: string;
  toolCalls?: Array<{
    toolCallId: string;
    toolName: string;
    args: unknown;
  }>;
  toolResults?: AgentToolCallRecord[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  error?: unknown;
}

/**
 * 结构化自定义停机条件谓词
 */
export type StopCondition = (context: {
  step: number;
  stepResult: AgentStepResult;
  history: AgentStepResult[];
}) => boolean | Promise<boolean>;

/**
 * 未知用量预算策略
 */
export type TokenBudgetPolicy = 'fail_closed' | 'estimate_fallback';

/**
 * Agent 循环配置选项
 */
export interface AgentLoopOptions {
  maxSteps?: number;
  totalTimeoutMs?: number;
  stepTimeoutMs?: number;
  toolTimeoutMs?: number;
  maxTotalTokens?: number;
  unknownUsageBudgetPolicy?: TokenBudgetPolicy;
  maxToolConcurrency?: number;
  maxConsecutiveFailingCalls?: number;
  maxConsecutiveIdenticalCalls?: number;
  terminalToolNames?: string[];
  enableForceSettle?: boolean;
  softToolErrors?: boolean;
  onSafetyStop?: 'graceful_message' | 'throw';
  stopWhen?: StopCondition[];
  threadId?: string;
  supersedePreviousRun?: boolean;
}

/**
 * 单步循环准入决策
 */
export interface AgentLoopDecision {
  allowed: boolean;
  exitReason?: AgentExitReason;
  action?: 'continue' | 'force_settle' | 'terminate';
  forceSettle?: boolean;
  keepToolSchemasForToolChoiceNone?: boolean;
  blockToolExecution?: boolean;
  toolChoice?: 'none' | 'auto' | 'required';
  injectedPrompt?: string;
  effectiveMaxTokens?: number;
}

/**
 * 在途 Token 预占记录
 */
export interface TokenReservation {
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  createdAt: number;
}
