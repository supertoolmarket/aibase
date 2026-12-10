/**
 * 三维 Token 计量快照契约
 * 对齐 [REQ-10-03] Token 计量快照规范
 */
export interface TokenUsageSnapshot {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costInUsd?: number;
  costInCny?: number;
}

