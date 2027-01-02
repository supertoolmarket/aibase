import { Injectable } from '@nestjs/common';
import {
  ModelCapabilityMetadata,
  TaskRequiredCapabilities,
  BusinessException,
  ErrorCode,
} from '@supertoolmarket/ai-agent-core';

/**
 * Preset default model capability metadata registry
 */
const PRESET_MODELS: ModelCapabilityMetadata[] = [
  {
    modelId: 'deepseek-chat',
    providerId: 'deepseek-official',
    provider: 'deepseek',
    displayName: 'DeepSeek-V3 Chat',
    supportsVision: false,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: false,
    maxContextTokens: 64_000,
    maxOutputTokens: 4_096,
    defaultTemperature: 0.7,
    supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  },
  {
    modelId: 'deepseek-reasoner',
    providerId: 'deepseek-official',
    provider: 'deepseek',
    displayName: 'DeepSeek-R1 Reasoner',
    supportsVision: false,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: true,
    maxContextTokens: 64_000,
    maxOutputTokens: 8_192,
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
  },
  {
    modelId: 'gpt-4o',
    providerId: 'openai-direct',
    provider: 'openai',
    displayName: 'GPT-4o (Multimodal)',
    supportsVision: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: false,
    maxContextTokens: 128_000,
    maxOutputTokens: 4_096,
    defaultTemperature: 0.7,
  },
  {
    modelId: 'gpt-4o-mini',
    providerId: 'openai-direct',
    provider: 'openai',
    displayName: 'GPT-4o-mini Fast',
    supportsVision: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: false,
    maxContextTokens: 128_000,
    maxOutputTokens: 4_096,
    defaultTemperature: 0.7,
  },
  {
    modelId: 'qwen-max',
    providerId: 'dashscope-proxy',
    provider: 'dashscope',
    displayName: 'Qwen-Max',
    supportsVision: false,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: false,
    maxContextTokens: 32_000,
    maxOutputTokens: 2_048,
    defaultTemperature: 0.7,
  },
];

@Injectable()
export class ModelCapabilityRegistryService {
  private readonly registry = new Map<string, ModelCapabilityMetadata>();

  constructor() {
    for (const preset of PRESET_MODELS) {
      this.registerModel(preset);
    }
  }

  /**
   * 生成复合键以支持同名模型在不同 Provider 下无冲突共存
   */
  private makeKey(providerId: string, modelId: string): string {
    return `${providerId}:${modelId}`;
  }

  /**
   * 注册模型能力元数据
   */
  public registerModel(metadata: ModelCapabilityMetadata): void {
    const key = this.makeKey(metadata.providerId, metadata.modelId);
    this.registry.set(key, metadata);
    // 同时保留基于 modelId 的索引，便于缺省 providerId 时解析
    if (!this.registry.has(metadata.modelId)) {
      this.registry.set(metadata.modelId, metadata);
    }
  }

  /**
   * 精确或按默认查找模型能力元数据
   */
  public getModel(modelId: string, providerId?: string): ModelCapabilityMetadata | undefined {
    if (providerId) {
      return this.registry.get(this.makeKey(providerId, modelId));
    }
    return this.registry.get(modelId);
  }

  /**
   * 获取所有可用模型列表 (去重)
   */
  public listModels(): ModelCapabilityMetadata[] {
    const unique = new Map<string, ModelCapabilityMetadata>();
    for (const [key, meta] of this.registry.entries()) {
      // 仅收集包含冒号的唯一全复合键条目，防止重复
      if (key.includes(':')) {
        unique.set(key, meta);
      }
    }
    return Array.from(unique.values());
  }

  /**
   * 校验任务能力并执行上下文与单次输出预算门禁校验算法
   */
  public validateTaskCapability(
    modelId: string,
    requiredCaps?: TaskRequiredCapabilities,
    providerId?: string,
  ): { effectiveMaxTokens: number; model: ModelCapabilityMetadata } {
    const model = this.getModel(modelId, providerId);
    if (!model) {
      throw new BusinessException(
        ErrorCode.MODEL_CAPABILITY_MISMATCH,
        `未找到目标模型 [${modelId}] 的能力配置元数据`,
      );
    }

    // 1. 视觉能力校验
    if (requiredCaps?.requiresVision && !model.supportsVision) {
      throw new BusinessException(
        ErrorCode.MODEL_CAPABILITY_MISMATCH,
        `当前选择的模型 [${model.displayName}] 不支持图片分析，请切换至支持视觉的模型`,
      );
    }

    // 2. 原生工具/函数调用校验
    if (requiredCaps?.requiresToolCalling && !model.supportsToolCalling) {
      throw new BusinessException(
        ErrorCode.MODEL_CAPABILITY_MISMATCH,
        `当前选择的模型 [${model.displayName}] 不支持工具调用能力`,
      );
    }

    // 3. 结构化 JSON 输出校验
    if (requiredCaps?.requiresStructuredOutput && !model.supportsStructuredOutput) {
      throw new BusinessException(
        ErrorCode.MODEL_CAPABILITY_MISMATCH,
        `当前选择的模型 [${model.displayName}] 不支持结构化输出模式`,
      );
    }

    // 4. 上下文与输出预算校验
    const estimatedTokens = Math.max(0, requiredCaps?.estimatedTokens ?? 0);
    if (estimatedTokens >= model.maxContextTokens) {
      throw new BusinessException(
        ErrorCode.CONTEXT_LENGTH_EXCEEDED,
        `对话上下文超出模型单次最大窗口限制 (${estimatedTokens} >= ${model.maxContextTokens})`,
      );
    }

    const remainingContext = Math.max(0, model.maxContextTokens - estimatedTokens);
    if (remainingContext < 128) {
      throw new BusinessException(
        ErrorCode.CONTEXT_LENGTH_EXCEEDED,
        `对话上下文可用物理空间耗尽 (剩余 ${remainingContext} Tokens < 最小门槛 128)`,
      );
    }

    const budget = requiredCaps?.maxOutputTokensBudget;
    const requestedBudget = budget && budget > 0 ? budget : model.maxOutputTokens;
    const effectiveMaxTokens = Math.min(requestedBudget, model.maxOutputTokens, remainingContext);

    return {
      effectiveMaxTokens,
      model,
    };
  }
}
