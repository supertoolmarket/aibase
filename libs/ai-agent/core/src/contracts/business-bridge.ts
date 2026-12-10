/**
 * 局部业务上下文挂载、双向状态同步与 L1 生成式 UI 卡片契约
 *
 * 遵循 REQ-02-02 (局部业务数据上下文动态挂载),
 *      REQ-02-03 (双向共享状态同步与并发冲突控制),
 *      REQ-01-09-L1 (L1 预置业务交互卡片)
 */

/**
 * 局部业务上下文快照
 * 挂载于当前聚焦页面/单据，自动注入 AI 请求的 viewport.businessContext
 */
export interface BusinessContextSnapshot {
  /** 实体类型，如 'approval_document' | 'todo_list' | 'form_draft' */
  entityType: string;
  /** 实体唯一标识，如 'DOC-1024' 或 'TASK-88' */
  entityId: string;
  /** 展示标题 */
  title?: string;
  /** 乐观锁版本号（每次本地或服务端变更递增） */
  version: number;
  /** 业务状态，如 'pending' | 'in_progress' | 'approved' */
  status?: string;
  /** 当前表单字段或单据关键明细数据字典 */
  fields: Record<string, unknown>;
  /** 当前视图筛选条件，如在列表或大盘页 */
  filters?: Record<string, unknown>;
  /** 最后变更时间戳 (ISO 字符串) */
  updatedAt?: string;
}

/**
 * 业务补丁字段冲突描述
 */
export interface BusinessPatchConflict {
  /** 发生冲突的字段名称 */
  field: string;
  /** 本地用户/系统当前持有的字段最新值 */
  localValue: unknown;
  /** AI 或远端拟提交写入的脏旧字段值 */
  incomingValue: unknown;
}

/**
 * 乐观锁状态补丁应用结果
 */
export interface ApplyBusinessPatchResult {
  /** 是否成功应用补丁 */
  applied: boolean;
  /** 是否检测到并发版本冲突 */
  conflict: boolean;
  /** 当前实体最新版本号 */
  currentVersion: number;
  /** 补丁提交时依据的基准版本号 */
  baseVersion: number;
  /** 冲突字段明细清单（若无冲突则为空数组） */
  conflicts: BusinessPatchConflict[];
  /** 应用后的最新完整字段快照 */
  nextFields?: Record<string, unknown>;
}

/**
 * L1 预置交互卡片变体类型
 */
export type ApprovalCardVariant = 'approval_decision' | 'risk_warning' | 'todo_filter';

/**
 * L1 审批/决策/筛选预置交互卡片载荷契约
 */
export interface ApprovalActionCardPayload {
  /** 卡片实例唯一标识 */
  cardId: string;
  /** 卡片变体：审批决策确认 / 合规风险预警 / 待办建议筛选 */
  variant: ApprovalCardVariant;
  /** 目标单据/实体标识 */
  entityId: string;
  /** 单据或卡片标题 */
  title: string;
  /** 申请人姓名 */
  applicant?: string;
  /** 涉及金额（若适用） */
  amount?: number | string;
  /** 当前单据乐观锁版本号 */
  version?: number;
  /** 核心摘要或推演说明 */
  summary: string;
  /** 风险提示条目（主要用于 risk_warning） */
  riskItems?: string[];
  /** 建议审批意见（预填至输入框） */
  suggestedComment?: string;
  /** 建议决策动作（approve 同意 / reject 驳回） */
  suggestedAction?: 'approve' | 'reject';
  /** 卡片终态/流转状态 */
  status?: 'pending' | 'approved' | 'rejected' | 'conflict';
  /** 建议应用的筛选参数（主要用于 todo_filter） */
  filterParams?: Record<string, unknown>;
  /** 冲突发生时携带的字段差异对比 */
  diffs?: BusinessPatchConflict[];
}

/**
 * 流式输出中下发的 UI 卡片注解协议
 */
export interface AiUiCardAnnotation {
  type: 'ui_card';
  cardType: 'approval_action';
  payload: ApprovalActionCardPayload;
}
