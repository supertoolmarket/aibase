import { ModelProviderConfig, ModelProviderType } from '@supertoolmarket/ai-agent-core';

export const AI_MODEL_OPTIONS_TOKEN = Symbol('AI_MODEL_OPTIONS_TOKEN');
export const MODEL_CAPABILITY_REGISTRY_TOKEN = Symbol('MODEL_CAPABILITY_REGISTRY_TOKEN');

export interface AiModelToolRepairOptions {
  /** 是否开启工具调用自愈（默认 true） */
  readonly enabled?: boolean;
  /** 最大模型反思重试次数（默认 2，服务端硬上限 3） */
  readonly maxModelAttempts?: number;
  /** 单次反思最大输出 Token 预算（默认 1024） */
  readonly repairMaxTokens?: number;
}

export interface AiModelModuleOptions {
  /** 默认供应商 ID */
  readonly defaultProviderId?: string;
  /** 默认驱动类型 */
  readonly defaultProvider?: ModelProviderType;
  /** 默认模型标识符 */
  readonly defaultModelId?: string;
  /** 全局默认超时时间 */
  readonly defaultTimeoutMs?: number;
  /** 供应商实例配置列表 (每个实例持有独立 providerId) */
  readonly providers?: ModelProviderConfig[];
  /** M07 工具执行自愈网关配置 */
  readonly toolCallRepair?: AiModelToolRepairOptions;
}
