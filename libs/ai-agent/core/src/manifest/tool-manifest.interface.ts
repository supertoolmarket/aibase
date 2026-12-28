import { z } from 'zod';
import { ExecutionMode } from '../enums/execution-mode';
import type { ReconcileVerdict, WriteOperationProtocol } from '../types/task-state.interface';
import type { StorageTransactionContext } from '../contracts/task-storage';
import type { ToolCompensateHandler } from '../contracts/saga';

/** 工具物理执行端归属 */
export type ToolTarget = 'server' | 'client';

/** 工具线协议输入契约（parameters 含 z.preprocess() 时必填；支持纯 Zod Schema 或 JSON Schema 对象） */
export type ToolWireSchema = z.ZodTypeAny | Record<string, any>;

/**
 * 工具物理执行与可见性判定的可信上下文
 */
export interface ToolExecutionContext {
  /** 当前租户唯一标识（服务端工具执行必填） */
  tenantId?: string;
  /** 当前操作人用户 ID（服务端工具执行必填） */
  userId?: string;
  /** 当前操作人真实姓名 */
  userName?: string;
  /** 当前会话 ID */
  sessionId?: string;
  /** 当前任务运行 ID */
  taskId?: string;
  /** 当前工具调用唯一标识 */
  toolCallId?: string;
  /** 当前推演步骤序号 */
  stepIndex?: number;
  /** 当前步骤内工具调用子序号 */
  callIndex?: number;
  /** 由 IdempotencyService 注入的确定性业务幂等键 */
  idempotencyKey?: string;
  /** 当 writeProtocol === 'intra_db_transaction' 时由 IdempotencyService 注入的同库事务句柄 */
  tx?: StorageTransactionContext;
  /** 当前用户已持有的 CASL 操作权限点编码集合（如 ["op:approval:todo", "op:approval:my"]） */
  permissions?: string[];
  /** 审批与高敏动作授权凭据 */
  actionTicket?: string;
  /** 当前所处页面/菜单路由代码 */
  menuCode?: string;
  /** 用户当前语言环境偏好 */
  locale?: string;
  /** 任务中断取消信号 */
  abortSignal?: AbortSignal;
  /** 扩展透传上下文 */
  extra?: Record<string, any>;
}

/**
 * 基础工具元数据清单
 */
export interface BaseToolManifest<TParams = any, TResult = any> {
  /** 工具唯一英文标识符（必须符合 /^[a-zA-Z0-9_-]{1,64}$/） */
  name: string;
  /** 人类可读名称（如“查询待办审批任务”） */
  label: string;
  /** 描述大模型理解的工具功能用途、使用场景与约束 */
  description: string;
  /** 执行归属：server（Node.js 服务端安全执行） | client（浏览器前端执行） */
  target: ToolTarget;
  /** 输入参数 Zod 校验 Schema（强制必填，杜绝弱校验；兼容带 .default() / .transform() 的 Schema） */
  parameters: z.ZodType<TParams, z.ZodTypeDef, any>;
  /** 可选线协议输入契约（当 parameters 包含 z.preprocess() 时必填；支持纯 Zod Schema 或 JSON Schema 对象） */
  wireSchema?: ToolWireSchema;
  /** 输出结果 Zod 校验 Schema（强制必填，无返回值显式声明 z.void() 或 z.object({})） */
  outputSchema: z.ZodType<TResult, z.ZodTypeDef, any>;
  /** 绑定的菜单路由代码（用于根据用户视口自动裁剪挂载工具集） */
  menuCode?: string;
  /** 绑定的 CASL 操作权限点（如 "op:approval:todo"） */
  requiredOpCode?: string;
  /** 执行模式：autonomous (自主执行) | hitl_confirm (人工二次确认) | human_only (仅人工执行) */
  executionMode?: ExecutionMode;
  /** 风控触发时是否降级为人工代办工单 */
  escalateToHuman?: boolean;
  /** 是否为终结型工具（成功执行后立即终止推演循环） */
  terminal?: boolean;
  /** 单工具执行物理超时限制（毫秒，默认 10_000ms） */
  executionTimeoutMs?: number;
  /** 是否产生底层数据副作用的写操作 */
  isWriteOperation?: boolean;
  /** 写入协议：intra_db_transaction | external_idempotent_fencing */
  writeProtocol?: WriteOperationProtocol;
  /** 回执对账探针：服务崩溃、取消或超时时核验真实业务生效事实 */
  reconcile?: (
    ctx: ToolExecutionContext,
    idempotencyKey: string,
    args: Record<string, any>,
  ) => Promise<{
    verdict: ReconcileVerdict;
    output?: any;
    error?: any;
  }>;
  /** M27 Sagas 声明式逆向补偿钩子 */
  compensate?: ToolCompensateHandler;
  /** M27 单步补偿超时限制（毫秒，默认 10_000ms） */
  compensationTimeoutMs?: number;
  /** M27 单步补偿最大瞬态重试次数（默认 2 次） */
  compensationMaxRetries?: number;
}

/**
 * Structured issue returned by validateBeforeHitl so the model can self-heal
 * before a HITL confirmation card pauses execution for user review.
 */
export interface HitlPreflightIssue {
  /** Stable machine-readable issue code (e.g. ROLE_NOT_FOUND, UNKNOWN_CONDITION_FIELD) */
  code: string;
  /** Optional field or step path identifying where the issue occurred */
  path?: string;
  /** Human- and model-readable explanation of what is invalid */
  message: string;
  /** Actionable instruction telling the model how to fix the issue */
  suggestion?: string;
  /** Candidate valid values from current tenant/schema to guide repair */
  allowedValues?: Array<string | Record<string, unknown>>;
}

/**
 * Result returned by ServerToolManifest.validateBeforeHitl.
 */
export interface HitlPreflightResult {
  valid: boolean;
  summary?: string;
  issues?: HitlPreflightIssue[];
}

/**
 * 服务端工具契约（强制提供 execute 方法）
 */
export interface ServerToolManifest<TParams = any, TResult = any>
  extends BaseToolManifest<TParams, TResult> {
  target: 'server';
  /** 服务端核心业务执行器 */
  execute: (args: TParams, ctx: ToolExecutionContext) => Promise<TResult>;
  /**
   * Optional pre-flight validator invoked before pausing for HITL confirmation.
   * When returning `{ valid: false, issues }`, the gateway skips emitting the
   * approval card and feeds the structured issues back to the model so it can
   * repair its arguments automatically within the same turn.
   */
  validateBeforeHitl?: (
    args: TParams,
    ctx: ToolExecutionContext,
  ) => Promise<HitlPreflightResult>;
}

/**
 * 客户端工具契约（execute 在前端挂载生效）
 */
export interface ClientToolManifest<TParams = any, TResult = any>
  extends BaseToolManifest<TParams, TResult> {
  target: 'client';
  /** 客户端执行器（在服务端声明时可选，在前端由 useClientTool 注入） */
  execute?: (args: TParams, ctx: ToolExecutionContext) => Promise<TResult>;
}

/**
 * 统一同构工具清单（可辨识联合类型）
 */
export type ToolManifest<TParams = any, TResult = any> =
  | ServerToolManifest<TParams, TResult>
  | ClientToolManifest<TParams, TResult>;
