/**
 * Three-dimensional token usage snapshot contract
 * Aligned with [REQ-10-03] token metering snapshot specification
 */
export interface TokenUsageSnapshot {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costInUsd?: number;
  costInCny?: number;
}

