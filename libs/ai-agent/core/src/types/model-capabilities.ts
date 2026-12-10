/**
 * 模型提供商底层驱动类型枚举
 */
export type ModelProviderType =
  | 'deepseek'
  | 'openai'
  | 'dashscope'
  | 'moonshot'
  | 'ollama'
  | 'custom';

/**
 * 推理/深度思考等级枚举（兼容 OpenAI 3档/5档、Gemini、DeepSeek 等模型差异）
 */
export type ReasoningEffortLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

/**
 * 结构化模型能力元数据契约
 * 声明模型的物理特性与调用门禁限制
 */
export interface ModelCapabilityMetadata {
  /** 模型系统内路由唯一标识符 (如 'deepseek-chat', 'openai-direct/gpt-4o', 'qwen-proxy/gpt-4o') */
  readonly modelId: string;
  /** 绑定的提供商唯一标识 (对应 ModelProviderConfig.providerId) */
  readonly providerId: string;
  /** 所属驱动适配器类型 ('deepseek' | 'openai' | 'dashscope' 等) */
  readonly provider: ModelProviderType;
  /** 目标供应商的上游模型标识符 (若省略则默认与 modelId 一致) */
  readonly upstreamModelId?: string;
  /** 显示友好名称 (如 'DeepSeek-V3 快速对话', 'DeepSeek-R1 深度思考') */
  readonly displayName: string;
  /** 是否支持图像/视觉输入 (Vision) */
  readonly supportsVision: boolean;
  /** 是否支持原生工具/函数调用 (Tool / Function Calling) */
  readonly supportsToolCalling: boolean;
  /** 是否支持原生结构化 JSON 输出 (Structured Outputs / JSON Schema) */
  readonly supportsStructuredOutput: boolean;
  /** 是否为原生深度思考/推理模型 (如 DeepSeek-R1, o1, o3-mini) */
  readonly isReasoningModel: boolean;
  /** 最大上下文窗口大小 (Token 数，如 64_000, 128_000) */
  readonly maxContextTokens: number;
  /** 最大生成单次输出限制 (Token 数，如 4_096, 8_192) */
  readonly maxOutputTokens: number;
  /** 厂商官方推荐的默认温度 (推理模型通常为 undefined 或 1.0) */
  readonly defaultTemperature?: number;
  /** 支持的思考等级列表（未配置或为空表示不支持思考等级切换） */
  readonly supportedReasoningEfforts?: ReasoningEffortLevel[];
  /** 默认思考等级 */
  readonly defaultReasoningEffort?: ReasoningEffortLevel;
}

/**
 * 任务所需能力契约
 */
export interface TaskRequiredCapabilities {
  /** 任务是否包含图片输入 */
  requiresVision?: boolean;
  /** 任务是否需要工具调用 */
  requiresToolCalling?: boolean;
  /** 任务是否需要结构化 JSON 输出 */
  requiresStructuredOutput?: boolean;
  /** 预估输入 Token 数 */
  estimatedTokens?: number;
  /** 客户端建议的单次最大输出 Token 预算 */
  maxOutputTokensBudget?: number;
}
