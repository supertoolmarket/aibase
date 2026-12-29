import { z } from 'zod';

/**
 * 页面动作执行结果载荷
 */
export interface PageActionResult<TData = any> {
  success: boolean;
  message?: string;
  error?: string;                       // 结构化错误标识，如 FETCH_TIMEOUT, VIEWPORT_ELEMENT_NOT_FOUND, PAGE_ACTION_UNMOUNTED
  /** 对齐后端 AgentToolCallRecord 标准错误判定契约（供 Loop Controller 精准识别失败与熔断） */
  isError?: boolean;
  errorCode?: number;
  errorMessage?: string;
  retryable?: boolean;
  /** 执行后页面加载就绪的数据摘要（供大模型下一步推演决策，如过滤后列表中首批工单的 ID 与标题） */
  viewportDataSummary?: TData;
}

/**
 * 纯 JSON 格式工具定义快照（去除函数与 Zod 对象，符合 JSON Schema 标准）
 */
export interface SerializedToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

/**
 * 纯 JSON 视口动作执行结果载荷（支持跨路由与切签就绪握手快照回传）
 */
export interface ViewportActionToolResult<TData = any> extends PageActionResult<TData> {
  navigated?: boolean;
  activeTab?: string;
  currentRoute?: string;
  epoch?: number | string;
  activeToolsSnapshot?: SerializedToolDefinition[];
}

/**
 * 等待表格/详情数据异步就绪选项
 */
export interface WaitForFetchOptions {
  targetFilters?: Record<string, any>;  // 预期的目标过滤条件
  timeoutMs?: number;                   // 最大等待超时（默认 5000ms）
  abortSignal?: AbortSignal;            // 取消信号
}

/**
 * 视口页面动作执行期上下文 (代际栅栏与取消信号)
 */
export interface PageActionExecutionContext {
  signal?: AbortSignal;
  epochId: number;
  isStale: () => boolean;
}

/**
 * 前端视口页面动作元数据契约
 */
export interface PageActionManifest<TParams = any, TResult = PageActionResult> {
  /** 动作唯一英文标识符（必须符合 /^[a-zA-Z0-9_-]{1,64}$/） */
  name: string;
  /** 人类可读名称（如“筛选待办列表”） */
  label: string;
  /** 描述大模型理解的工具功能用途、使用场景与约束 */
  description: string;
  /** 入参 Zod 校验 Schema */
  parameters: z.ZodType<TParams, z.ZodTypeDef, any>;
  /**
   * Dynamic availability toggle for the current viewport state.
   * 为 false 或执行返回 false 时，动作保留在注册表中，但从向大模型下发的 tools 列表中物理剔除，
   * 且在执行前复核拦截并返回硬终止错误。
   */
  available?: boolean | (() => boolean);
  /** 关联的微观焦点标识（例如 tab:task、tab:resubmit、drawer:detail） */
  focusScope?: string;
  /**
   * 页面驱动回调：支持异步等待页面数据拉取就绪（如 await tableRef.current.waitForFetchComplete(...)）
   * 并返回包含当前界面展示数据的轻量摘要，供多步 ReAct 闭环使用
   */
  execute: (args: TParams, context?: PageActionExecutionContext) => Promise<TResult> | TResult;
  /** 视觉反馈提示配置 */
  visualFeedback?: {
    highlightSelector?: string;         // 执行后在界面高亮的目标元素选择器
    toastMessage?: string;              // 完成后的轻量 Toast 提示
  };
}

/**
 * 辅助构建 PageActionManifest 的类型安全工具函数
 */
export function definePageAction<TParams = any, TResult = PageActionResult>(
  action: PageActionManifest<TParams, TResult>,
): PageActionManifest<TParams, TResult> {
  if (!action.name || typeof action.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(action.name)) {
    throw new Error(`PageAction name "${action.name}" is invalid. Must match /^[a-zA-Z0-9_-]{1,64}$/.`);
  }
  if (!action.label || typeof action.label !== 'string') {
    throw new Error(`PageAction "${action.name}" must have a non-empty label.`);
  }
  if (!action.description || typeof action.description !== 'string') {
    throw new Error(`PageAction "${action.name}" must have a non-empty description.`);
  }
  if (!action.parameters) {
    throw new Error(`PageAction "${action.name}" must have a valid Zod parameters schema.`);
  }
  if (typeof action.execute !== 'function') {
    throw new Error(`PageAction "${action.name}" must provide an execute function.`);
  }
  return action;
}
