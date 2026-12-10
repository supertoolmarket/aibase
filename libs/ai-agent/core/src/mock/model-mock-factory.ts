import { ModelCapabilityMetadata } from '../types/model-capabilities';
import { ModelProviderConfig } from '../types/provider-config';
import { AiLanguageModelUsage } from '../contracts/language-model-usage';
import { AiErrorPayload } from '../exceptions/error-payload';
import { ErrorCode } from '../enums/error-code';

/**
 * 创建 Mock 模型能力元数据
 */
export function createMockModelMetadata(
  overrides: Partial<ModelCapabilityMetadata> = {},
): ModelCapabilityMetadata {
  return {
    modelId: 'mock-model',
    providerId: 'mock-provider',
    provider: 'deepseek',
    displayName: 'Mock Model',
    supportsVision: false,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    isReasoningModel: false,
    maxContextTokens: 64_000,
    maxOutputTokens: 4_096,
    defaultTemperature: 0.7,
    ...overrides,
  };
}

/**
 * 创建 Mock 提供商配置
 */
export function createMockProviderConfig(
  overrides: Partial<ModelProviderConfig> = {},
): ModelProviderConfig {
  return {
    providerId: 'mock-provider',
    provider: 'deepseek',
    apiKey: 'mock-api-key',
    baseURL: 'https://api.mock.local/v1',
    defaultModelId: 'mock-model',
    ...overrides,
  };
}

/**
 * 创建 Mock Token 用量
 */
export function createMockUsage(
  overrides: Partial<AiLanguageModelUsage> = {},
): AiLanguageModelUsage {
  return {
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    promptCacheHitTokens: 20,
    promptCacheMissTokens: 80,
    ...overrides,
  };
}

/**
 * 创建 Mock 错误载荷
 */
export function createMockErrorPayload(
  overrides: Partial<AiErrorPayload> = {},
): AiErrorPayload {
  return {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    message: '模型访问频率超限',
    data: {
      isRetryable: true,
      retryAfterMs: 5000,
    },
    ...overrides,
  };
}
