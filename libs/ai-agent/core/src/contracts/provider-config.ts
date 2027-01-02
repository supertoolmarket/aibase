import type { ModelCapabilityMetadata } from '../types/model-capabilities';

export const AI_PROVIDER_CONFIG_RESOLVER_TOKEN = 'AI_PROVIDER_CONFIG_RESOLVER_TOKEN';

export type VendorPresetId =
  | 'deepseek'
  | 'siliconflow'
  | 'volcengine'
  | 'dashscope'
  | 'moonshot'
  | 'openai'
  | 'ollama'
  | 'custom';

export interface VendorPresetMetadata {
  vendorPreset: VendorPresetId;
  providerId: string;
  displayName: string;
  driverType: 'deepseek' | 'openai';
  defaultBaseUrl: string;
  defaultModelId: string;
  recommendedModels: Array<
    Omit<ModelCapabilityMetadata, 'providerId' | 'provider'> & {
      upstreamModelId?: string;
    }
  >;
}

export const VENDOR_PRESETS: VendorPresetMetadata[] = [
  {
    vendorPreset: 'deepseek',
    providerId: 'deepseek-official',
    displayName: 'DeepSeek Official',
    driverType: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModelId: 'deepseek-chat',
    recommendedModels: [
      {
        modelId: 'deepseek-chat',
        displayName: 'DeepSeek-V3 Chat',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 64_000,
        maxOutputTokens: 4_096,
      },
      {
        modelId: 'deepseek-reasoner',
        displayName: 'DeepSeek-R1 Reasoner',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: true,
        maxContextTokens: 64_000,
        maxOutputTokens: 8_192,
      },
    ],
  },
  {
    vendorPreset: 'siliconflow',
    providerId: 'siliconflow',
    displayName: 'SiliconFlow',
    driverType: 'openai',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultModelId: 'deepseek-ai/DeepSeek-V3',
    recommendedModels: [
      {
        modelId: 'deepseek-ai/DeepSeek-V3',
        displayName: 'DeepSeek-V3 (SiliconFlow)',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 64_000,
        maxOutputTokens: 4_096,
      },
      {
        modelId: 'Qwen/Qwen2.5-72B-Instruct',
        displayName: 'Qwen2.5-72B-Instruct',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 32_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
  {
    vendorPreset: 'volcengine',
    providerId: 'volcengine-ark',
    displayName: 'Volcengine Ark (Doubao / DeepSeek)',
    driverType: 'openai',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModelId: 'deepseek-v3-250324',
    recommendedModels: [
      {
        modelId: 'deepseek-v3-250324',
        displayName: 'DeepSeek-V3 (Ark)',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 64_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
  {
    vendorPreset: 'dashscope',
    providerId: 'dashscope',
    displayName: 'Alibaba Cloud Model Studio (DashScope)',
    driverType: 'openai',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModelId: 'qwen-max',
    recommendedModels: [
      {
        modelId: 'qwen-max',
        displayName: 'Qwen-Max',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 32_000,
        maxOutputTokens: 4_096,
      },
      {
        modelId: 'qwen-vl-max',
        displayName: 'Qwen-VL-Max (Multimodal)',
        supportsVision: true,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 32_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
  {
    vendorPreset: 'moonshot',
    providerId: 'moonshot',
    displayName: 'Moonshot (Kimi)',
    driverType: 'openai',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModelId: 'moonshot-v1-32k',
    recommendedModels: [
      {
        modelId: 'moonshot-v1-32k',
        displayName: 'Moonshot V1 32K',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 32_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
  {
    vendorPreset: 'openai',
    providerId: 'openai-direct',
    displayName: 'OpenAI / Compatible Proxy',
    driverType: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModelId: 'gpt-4o',
    recommendedModels: [
      {
        modelId: 'gpt-4o',
        displayName: 'GPT-4o (Multimodal)',
        supportsVision: true,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 128_000,
        maxOutputTokens: 4_096,
      },
      {
        modelId: 'gpt-4o-mini',
        displayName: 'GPT-4o-mini',
        supportsVision: true,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 128_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
  {
    vendorPreset: 'ollama',
    providerId: 'ollama-local',
    displayName: 'Self-Hosted Ollama / vLLM',
    driverType: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModelId: 'qwen2.5:14b',
    recommendedModels: [
      {
        modelId: 'qwen2.5:14b',
        displayName: 'Qwen2.5 14B (Local)',
        supportsVision: false,
        supportsToolCalling: true,
        supportsStructuredOutput: true,
        isReasoningModel: false,
        maxContextTokens: 32_000,
        maxOutputTokens: 4_096,
      },
    ],
  },
];

export interface ResolvedTenantProviderConfig {
  tenantId?: string;
  providerId: string;
  provider: 'deepseek' | 'openai';
  vendorPreset?: VendorPresetId | string;
  displayName: string;
  baseURL?: string;
  apiKey: string;
  defaultModelId?: string;
  models?: ModelCapabilityMetadata[];
  headers?: Record<string, string>;
  organization?: string;
  timeoutMs?: number;
  isDefault?: boolean;
  enabled: boolean;
  updatedAt?: string;
}

export interface AiProviderConfigResolver {
  resolveProviderForChat(params: {
    tenantId?: string;
    providerId?: string;
    modelId?: string;
  }): Promise<ResolvedTenantProviderConfig | null>;
}

export interface ModelProviderSummary {
  id: string;
  tenantId: string;
  providerId: string;
  displayName: string;
  vendorPreset: string;
  driverType: 'deepseek' | 'openai';
  baseUrl?: string | null;
  apiKeyMasked: string;
  keyVersion: string;
  defaultModelId: string;
  models: ModelCapabilityMetadata[];
  headers?: Record<string, string>;
  organization?: string | null;
  timeoutMs: number;
  isDefault: boolean;
  enabled: boolean;
  lastTestStatus?: string | null;
  lastTestMessage?: string | null;
  lastTestedAt?: string | null;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}
