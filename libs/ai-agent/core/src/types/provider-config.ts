import { ModelProviderType } from './model-capabilities';

/**
 * 模型提供商配置契约
 */
export interface ModelProviderConfig {
  /** 提供商配置唯一标识符 (如 'deepseek-official', 'openai-direct', 'azure-openai')，消除多代理同名模型冲突 */
  readonly providerId: string;
  /** 底层驱动类型 */
  readonly provider: ModelProviderType;
  /** 访问凭据 */
  readonly apiKey: string;
  /** 目标端点 base URL */
  readonly baseURL?: string;
  /** 默认选用的模型标识符 */
  readonly defaultModelId?: string;
  /** 组织标识符 */
  readonly organization?: string;
  /** 自定义请求头 */
  readonly headers?: Record<string, string>;
  /** 超时毫秒数 */
  readonly timeoutMs?: number;
}
