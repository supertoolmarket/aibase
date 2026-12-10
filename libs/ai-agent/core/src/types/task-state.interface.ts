import { TaskStatus } from '../enums/task-status';
import type { ExecutionMode } from '../enums/execution-mode';

/** 两态取消阶段 */
export type CancelStage = 'pre_execution' | 'in_execution';

/** 写入协议 */
export type WriteOperationProtocol = 'intra_db_transaction' | 'external_idempotent_fencing';

/** 步骤账本执行状态 */
export type StepLedgerStatus =
  | 'pending_call'
  | 'call_completed'
  | 'call_failed'
  | 'cancelled'
  | 'reconcile_required'
  | 'compensated'
  | 'compensation_failed';

/** 对账探针四态判决 */
export type ReconcileVerdict =
  | 'CONFIRMED_EXECUTED'
  | 'CONFIRMED_NOT_EXECUTED'
  | 'EXECUTING'
  | 'UNKNOWN';

/** 步骤恢复快照 */
export interface TaskCheckpoint {
  stepIndex: number;
  callIndex?: number;
  toolName?: string;
  toolCallId?: string;
  args?: Record<string, any>;
  result?: any;
  status: 'success' | 'failed' | 'waiting';
  tokenUsage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  timestamp: number;
}

/** 完整崩溃恢复现场上下文 */
export interface TaskRecoveryContext {
  lastAssistantMessageId: string;
  model: string;
  streamEpoch: number;
  pendingTools?: Array<{
    toolCallId: string;
    toolName: string;
    args: Record<string, any>;
    idempotencyKey?: string;
    writeProtocol?: WriteOperationProtocol;
    executionMode?: ExecutionMode;
    requiresApproval?: boolean;
    actionTicket?: string;
    ticketNonce?: string;
    ticketExpiresAt?: number;
    proposalVersion?: number;
    argsHash?: string;
    toolLabel?: string;
  }>;
  messages?: Array<Record<string, any>>;
  systemPrompt?: string;
  locale?: string;
  customContext?: Record<string, any>;
}

/** 任务运行实体摘要 */
export interface AiTaskRunSummary {
  id: string;
  tenantId: string;
  userId: string;
  sessionId: string;
  prompt: string;
  status: TaskStatus;
  streamEpoch: number;
  currentStep: number;
  maxSteps: number;
  checkpoints: TaskCheckpoint[];
  recoveryContext?: TaskRecoveryContext;
  cancelRequested: boolean;
  cancelReason?: string;
  cancelStage?: CancelStage;
  errorCode?: number;
  errorMessage?: string;
  metadata?: Record<string, any>;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

/** 步骤账本记录 */
export interface AiStepLedgerRecord {
  id: string;
  taskRunId: string;
  tenantId: string;
  stepIndex: number;
  callIndex: number;
  toolName: string;
  idempotencyKey: string;
  writeProtocol: WriteOperationProtocol;
  isWriteOperation: boolean;
  callStatus: StepLedgerStatus;
  ownerNodeId?: string;
  fencingToken: number;
  leaseExpiresAt?: string;
  inputArgs: Record<string, any>;
  outputResult?: any;
  errorInfo?: any;
  startedAt: string;
  completedAt?: string;
}

/** 已确认生效的写操作摘要 */
export interface ConfirmedWriteOperation {
  toolName: string;
  stepIndex: number;
  result: any;
}

/** 取消任务响应载荷 */
export interface CancelTaskResponseData {
  taskId: string;
  cancelStage: CancelStage;
  confirmedOperations?: ConfirmedWriteOperation[];
  reconcileRequired?: boolean;
}

/** M13: 防伪动作票据单次消费生命周期状态 */
export type ActionTicketStatus = 'PENDING' | 'CONSUMED' | 'SUPERSEDED' | 'REVOKED';

/** M13: HMAC-SHA256 签名动作票据载荷 (七元组强绑定) */
export interface ActionTicketPayload {
  /** 票据协议版本 */
  v: 1;
  /** 128-bit 密码学随机单次 Nonce (32位 hex) */
  nonce: string;
  /** 绑定的租户 ID */
  tenantId: string;
  /** 绑定的成员/用户 ID */
  memberId: string;
  /** 绑定的 AI 任务运行 ID */
  taskId: string;
  /** 绑定的工具调用 ID */
  toolCallId: string;
  /** 绑定的服务端工具名称 */
  toolName: string;
  /** 规范化参数 SHA-256 摘要：sha256(stableJsonSerialize(args)) */
  argsHash: string;
  /** 提案版本号（初始为 1，每次微调参数或刷新票据递增） */
  proposalVersion: number;
  /** 签发时间戳 (epoch ms) */
  issuedAt: number;
  /** 过期时间戳 (epoch ms，默认 issuedAt + 300_000 即 5 分钟 TTL) */
  expiresAt: number;
}

/** M13: 人工拒绝 HITL 工具时的标准结果载荷 */
export interface ToolOutputDeniedPayload {
  type: 'tool-output-denied';
  status: 'denied';
  approved: false;
  toolCallId: string;
  toolName: string;
  reason: string;
  timestamp: string;
}

/** M13: 判断任意工具结果是否为人工拒绝载荷 (tool-output-denied) */
export function isToolOutputDenied(value: unknown): value is ToolOutputDeniedPayload {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    obj.type === 'tool-output-denied' ||
    obj.status === 'denied' ||
    obj.status === 'rejected'
  );
}

/** M13: HITL 参数微调 / 过期换票请求载荷 */
export interface HitlTicketRefreshRequest {
  taskId?: string;
  toolCallId: string;
  args?: Record<string, any>;
}

/** M13: HITL 参数微调 / 过期换票响应载荷 */
export interface HitlTicketRefreshResponse {
  taskId: string;
  toolCallId: string;
  actionTicket: string;
  ticketExpiresAt: number;
  proposalVersion: number;
  args: Record<string, any>;
}

/** M13: HITL 人工决策提交请求载荷 */
export interface HitlDecisionRequest {
  taskId?: string;
  toolCallId: string;
  decision: 'approve' | 'reject';
  actionTicket?: string;
  args?: Record<string, any>;
  reason?: string;
}

/** M13: HITL 人工决策提交响应载荷 */
export interface HitlDecisionResponse {
  taskId: string;
  toolCallId: string;
  decision: 'approve' | 'reject';
  status: TaskStatus;
  joined?: boolean;
  result: any;
}
