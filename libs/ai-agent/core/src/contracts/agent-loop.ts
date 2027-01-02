/**
 * Agent exit reason enum (11 valid reasons)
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
 * Tool call record contract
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
 * Single-step execution result contract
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
 * Structured custom stop-condition predicate
 */
export type StopCondition = (context: {
  step: number;
  stepResult: AgentStepResult;
  history: AgentStepResult[];
}) => boolean | Promise<boolean>;

/**
 * Budget policy when token usage is unknown
 */
export type TokenBudgetPolicy = 'fail_closed' | 'estimate_fallback';

/**
 * Agent loop configuration options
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
 * Per-step loop admission decision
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
 * In-flight token reservation record
 */
export interface TokenReservation {
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  createdAt: number;
}
