import { Injectable, Optional, Inject } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { LanguageModelV1 } from 'ai';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import type {
  ModelProviderConfig,
  ModelCapabilityMetadata,
  TaskRequiredCapabilities,
  AiProviderConfigResolver,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_PROVIDER_CONFIG_RESOLVER_TOKEN,
  BusinessException,
  ErrorCode,
} from '@supertoolmarket/ai-agent-core';
import { AI_MODEL_OPTIONS_TOKEN, type AiModelModuleOptions } from '../tokens/ai-model.tokens';
import { ModelCapabilityRegistryService } from '../services/model-capability-registry.service';
import { ProviderCacheManager } from '../providers/provider-cache.manager';
import { resolveStructuredOutputSpec } from '../controllers/ai-agent-gateway.controller';

export interface ProviderCacheKeyParams {
  tenantId?: string;
  providerId: string;
  apiKey: string;
  endpoint?: string;
  headers?: Record<string, string>;
  organization?: string;
  timeoutMs?: number;
}

@Injectable()
export class ModelProviderFactory {
  private readonly cacheManager: ProviderCacheManager;

  constructor(
    @Optional()
    @Inject(AI_MODEL_OPTIONS_TOKEN)
    private readonly options?: AiModelModuleOptions,
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    private readonly capabilityRegistry?: ModelCapabilityRegistryService,
    @Optional()
    @Inject(ProviderCacheManager)
    cacheManager?: ProviderCacheManager,
    @Optional()
    @Inject(AI_PROVIDER_CONFIG_RESOLVER_TOKEN)
    private readonly configResolver?: AiProviderConfigResolver,
  ) {
    this.cacheManager = cacheManager || new ProviderCacheManager();
  }

  /**
   * 基于凭据安全摘要与路由要素联合计算唯一缓存键 (SHA256)
   * 禁止使用脱敏串，保证单变量改动严格隔离
   */
  public computeCacheKey(params: ProviderCacheKeyParams): string {
    const raw = JSON.stringify({
      tenantId: params.tenantId ?? '',
      providerId: params.providerId,
      apiKey: params.apiKey,
      endpoint: params.endpoint ?? '',
      headers: params.headers ?? {},
      organization: params.organization ?? '',
      timeoutMs: params.timeoutMs ?? 0,
    });
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * 清洗与安全过滤 HTTP 请求体
   * 1. 过滤空工具数组 tools: [] -> undefined (避免 DeepSeek 400 崩溃)
   * 2. 针对推理模型过滤 temperature, top_p, presence_penalty, frequency_penalty
   */
  private sanitizeRequestBody(bodyText: string): string {
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed === 'object') {
        let modified = false;

        // 1. 空工具数组清洗门禁
        if (Array.isArray(parsed.tools) && parsed.tools.length === 0) {
          delete parsed.tools;
          delete parsed.tool_choice;
          modified = true;
        }

        // 2. 推理模型冲突参数自动屏蔽
        const modelName = String(parsed.model || '');
        const isReasoner =
          modelName === 'deepseek-reasoner' ||
          modelName.includes('reasoner') ||
          (this.capabilityRegistry?.getModel(modelName)?.isReasoningModel ?? false);

        if (isReasoner) {
          if ('temperature' in parsed) {
            delete parsed.temperature;
            modified = true;
          }
          if ('top_p' in parsed) {
            delete parsed.top_p;
            modified = true;
          }
          if ('presence_penalty' in parsed) {
            delete parsed.presence_penalty;
            modified = true;
          }
          if ('frequency_penalty' in parsed) {
            delete parsed.frequency_penalty;
            modified = true;
          }
        }

        if (modified) {
          return JSON.stringify(parsed);
        }
      }
    } catch {
      // 非 JSON 报文原样放行
    }
    return bodyText;
  }

  /**
   * 构造包装后的 Fetch 函数，拦截清洗请求报文并支持 timeoutMs 超时控制
   */
  private createSanitizingFetch(baseFetch?: typeof fetch, timeoutMs?: number): typeof fetch {
    const targetFetch = baseFetch || globalThis.fetch;
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      let timer: any;
      let effectiveSignal = init?.signal;
      let timeoutController: AbortController | undefined;

      const resetTimer = () => {
        if (timer) clearTimeout(timer);
        if (typeof timeoutMs === 'number' && timeoutMs > 0 && timeoutController) {
          timer = setTimeout(() => {
            const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
            timeoutErr.name = 'TimeoutError';
            timeoutController!.abort(timeoutErr);
          }, timeoutMs);
        }
      };

      if (typeof timeoutMs === 'number' && timeoutMs > 0) {
        timeoutController = new AbortController();
        resetTimer();

        if (init?.signal) {
          if (init.signal.aborted) {
            if (timer) clearTimeout(timer);
            timeoutController.abort(init.signal.reason);
          } else {
            init.signal.addEventListener('abort', () => {
              if (timer) clearTimeout(timer);
              timeoutController?.abort(init.signal?.reason);
            }, { once: true });
          }
        }
        effectiveSignal = timeoutController.signal;
      }

      let fetchInit: RequestInit | undefined = init;
      if (effectiveSignal) {
        fetchInit = { ...init, signal: effectiveSignal };
      }
      if (fetchInit && typeof fetchInit.body === 'string') {
        const cleanedBody = this.sanitizeRequestBody(fetchInit.body);
        fetchInit = {
          ...fetchInit,
          body: cleanedBody,
        };
      }

      let response: Response;
      try {
        response = await targetFetch(input, fetchInit);
      } catch (err) {
        if (timer) clearTimeout(timer);
        throw err;
      }

      if (!response.body || !timeoutController || typeof timeoutMs !== 'number' || timeoutMs <= 0) {
        if (timer) clearTimeout(timer);
        return response;
      }

      const reader = response.body.getReader();
      const readWithAbort = async () => {
        if (timeoutController!.signal.aborted) {
          throw timeoutController!.signal.reason;
        }
        return await new Promise<ReadableStreamReadResult<any>>((resolve, reject) => {
          const onAbort = () => {
            reader.cancel(timeoutController!.signal.reason).catch(() => {});
            reject(timeoutController!.signal.reason);
          };
          timeoutController!.signal.addEventListener('abort', onAbort, { once: true });
          reader.read().then(
            (res) => {
              timeoutController!.signal.removeEventListener('abort', onAbort);
              if (timeoutController!.signal.aborted) {
                reject(timeoutController!.signal.reason);
              } else {
                resolve(res);
              }
            },
            (err) => {
              timeoutController!.signal.removeEventListener('abort', onAbort);
              reject(err);
            },
          );
        });
      };

      const wrappedStream = new ReadableStream({
        async pull(controller) {
          try {
            resetTimer();
            const { done, value } = await readWithAbort();
            if (done) {
              if (timer) clearTimeout(timer);
              controller.close();
            } else {
              resetTimer();
              controller.enqueue(value);
            }
          } catch (err) {
            if (timer) clearTimeout(timer);
            controller.error(err);
          }
        },
        cancel(reason) {
          if (timer) clearTimeout(timer);
          return reader.cancel(reason);
        },
      });

      return new Response(wrappedStream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  /**
   * 获取或动态创建 Provider 客户端实例 (带缓存与凭据隔离)
   */
  public getProvider(
    config: ModelProviderConfig,
    tenantId?: string,
    customFetch?: typeof fetch,
  ): any {
    const cacheKey = this.computeCacheKey({
      tenantId,
      providerId: config.providerId,
      apiKey: config.apiKey,
      endpoint: config.baseURL,
      headers: config.headers,
      organization: config.organization,
      timeoutMs: config.timeoutMs,
    });

    return this.cacheManager.getOrCreate(
      {
        tenantId,
        providerId: config.providerId,
        fingerprintKey: cacheKey,
      },
      () => {
        const sanitizingFetch = this.createSanitizingFetch(customFetch, config.timeoutMs);

        if (config.provider === 'deepseek') {
          return createDeepSeek({
            apiKey: config.apiKey,
            baseURL: config.baseURL,
            headers: config.headers,
            fetch: sanitizingFetch,
          });
        }
        // 统一使用 OpenAI 兼容驱动 (支持 DashScope、Moonshot、Ollama、vLLM 等)
        return createOpenAI({
          apiKey: config.apiKey,
          baseURL: config.baseURL,
          headers: config.headers,
          organization: config.organization,
          fetch: sanitizingFetch,
        });
      },
    );
  }

  /**
   * 获取指定模型的 LanguageModelV1 实例
   */
  public getModel(
    modelId: string,
    tenantConfig?: Partial<ModelProviderConfig> & {
      tenantId?: string;
      customFetch?: typeof fetch;
      structuredOutputs?: boolean;
    },
  ): LanguageModelV1 {
    const meta = this.capabilityRegistry?.getModel(modelId, tenantConfig?.providerId);
    const hasExplicitCredentials = Boolean(tenantConfig?.apiKey && tenantConfig?.provider);
    if (
      tenantConfig?.providerId &&
      !meta &&
      !hasExplicitCredentials &&
      !this.options?.providers?.some((p) => p.providerId === tenantConfig.providerId)
    ) {
      throw new BusinessException(
        ErrorCode.MODEL_CAPABILITY_MISMATCH,
        `Provider "${tenantConfig.providerId}" does not support model "${modelId}"`,
      );
    }

    const providerId = tenantConfig?.providerId || meta?.providerId || this.options?.defaultProviderId || 'deepseek-official';
    const providerType = tenantConfig?.provider || meta?.provider || this.options?.defaultProvider || 'deepseek';

    // 优先从 options 寻找匹配的预设配置
    const matchedOption = this.options?.providers?.find((p) => p.providerId === providerId);

    // 凭据严格按供应商类型隔离，严禁跨供应商密钥泄漏
    let apiKey = tenantConfig?.apiKey || matchedOption?.apiKey;
    if (!apiKey) {
      if (providerType === 'deepseek') {
        apiKey = process.env.DEEPSEEK_API_KEY;
      } else if (providerType === 'openai') {
        apiKey = process.env.OPENAI_API_KEY;
      }
    }
    if (!apiKey) {
      throw new BusinessException(
        ErrorCode.MODEL_AUTH_FAILED,
        '请前往「AI 智能体 -> AI 模型供应商」配置模型与 API Key',
      );
    }

    const mergedConfig: ModelProviderConfig = {
      providerId,
      provider: providerType,
      apiKey,
      baseURL: tenantConfig?.baseURL || matchedOption?.baseURL,
      organization: tenantConfig?.organization || matchedOption?.organization,
      headers: { ...matchedOption?.headers, ...tenantConfig?.headers },
      timeoutMs: tenantConfig?.timeoutMs || matchedOption?.timeoutMs || this.options?.defaultTimeoutMs,
    };

    const providerClient = this.getProvider(mergedConfig, tenantConfig?.tenantId, tenantConfig?.customFetch);
    const upstreamModel = meta?.upstreamModelId || modelId;

    // 为 OpenAI 驱动配置严格结构化输出 (区分普通 json 模式与 json_schema 约束模式)
    const modelOptions: any = {};
    if (providerType === 'openai') {
      if (tenantConfig?.structuredOutputs !== undefined) {
        modelOptions.structuredOutputs = tenantConfig.structuredOutputs;
      } else if (meta?.supportsStructuredOutput || modelId.startsWith('gpt-4o')) {
        modelOptions.structuredOutputs = true;
      }
    }

    return providerClient(upstreamModel, modelOptions);
  }

  /**
   * 仅解析当前租户生效的 modelId 与 providerId，并将动态模型能力同步至 capabilityRegistry（不提前触发凭据缺失异常）
   */
  public async resolveModelMeta(
    body: any,
    context?: any,
  ): Promise<{ modelId: string; providerId?: string }> {
    const requestedModelId = body?.modelId || body?.model;
    const requestedProviderId = body?.providerId;

    if (this.configResolver) {
      const resolved = await this.configResolver.resolveProviderForChat({
        tenantId: context?.tenantId,
        providerId: requestedProviderId,
        modelId: requestedModelId,
      });
      if (resolved) {
        if (this.capabilityRegistry && Array.isArray(resolved.models)) {
          for (const modelMeta of resolved.models) {
            this.capabilityRegistry.registerModel({
              ...modelMeta,
              providerId: resolved.providerId,
              provider: resolved.provider,
            });
          }
        }
        return {
          modelId:
            requestedModelId ||
            resolved.defaultModelId ||
            this.options?.defaultModelId ||
            'deepseek-chat',
          providerId: resolved.providerId,
        };
      }
    }

    return {
      modelId: requestedModelId || this.options?.defaultModelId || 'deepseek-chat',
      providerId: requestedProviderId,
    };
  }

  /**
   * 异步动态解析租户数据库供应商配置并构建 LanguageModelV1 与生效的模型/供应商标识（支持免重启热更新）
   */
  public async resolveModelWithMeta(
    body: any,
    context?: any,
  ): Promise<{ model: LanguageModelV1; modelId: string; providerId?: string }> {
    const requestedModelId = body?.modelId || body?.model;
    const requestedProviderId = body?.providerId;
    const spec = resolveStructuredOutputSpec(body);
    const structuredOutputs = spec.isJsonSchema ? true : (spec.isStructured ? false : undefined);

    if (this.configResolver) {
      const resolved = await this.configResolver.resolveProviderForChat({
        tenantId: context?.tenantId,
        providerId: requestedProviderId,
        modelId: requestedModelId,
      });

      if (resolved) {
        if (!resolved.enabled) {
          throw new BusinessException(
            ErrorCode.MODEL_AUTH_FAILED,
            `Provider "${resolved.providerId}" is disabled for current tenant`,
          );
        }
        if (this.capabilityRegistry && Array.isArray(resolved.models)) {
          for (const modelMeta of resolved.models) {
            this.capabilityRegistry.registerModel({
              ...modelMeta,
              providerId: resolved.providerId,
              provider: resolved.provider,
            });
          }
        }
        const effectiveModelId =
          requestedModelId ||
          resolved.defaultModelId ||
          this.options?.defaultModelId ||
          'deepseek-chat';
        const model = this.getModel(effectiveModelId, {
          tenantId: context?.tenantId,
          providerId: resolved.providerId,
          provider: resolved.provider,
          apiKey: resolved.apiKey,
          baseURL: resolved.baseURL,
          headers: resolved.headers,
          organization: resolved.organization,
          timeoutMs: resolved.timeoutMs,
          customFetch: context?.customFetch,
          structuredOutputs,
        });
        return {
          model,
          modelId: effectiveModelId,
          providerId: resolved.providerId,
        };
      }
    }

    const envFallbackModelId = process.env.DEEPSEEK_API_KEY
      ? 'deepseek-chat'
      : process.env.OPENAI_API_KEY
        ? 'gpt-4o'
        : 'deepseek-chat';
    const fallbackModelId = requestedModelId || this.options?.defaultModelId || envFallbackModelId;
    const model = this.getModel(fallbackModelId, {
      tenantId: context?.tenantId,
      providerId: requestedProviderId,
      customFetch: context?.customFetch,
      structuredOutputs,
    });
    return {
      model,
      modelId: fallbackModelId,
      providerId: requestedProviderId,
    };
  }

  /**
   * 异步动态解析租户数据库供应商配置并构建 LanguageModelV1（支持免重启热更新）
   */
  public async resolveModel(body: any, context?: any): Promise<LanguageModelV1> {
    const { model } = await this.resolveModelWithMeta(body, context);
    return model;
  }

  /**
   * 兼容现有 AiAgentModelFactory 接口
   */
  public createModel(body: any, context?: any): Promise<LanguageModelV1> | LanguageModelV1 {
    if (this.configResolver) {
      return this.resolveModel(body, context);
    }
    const modelId = body?.modelId || body?.model || this.options?.defaultModelId || 'deepseek-chat';
    const spec = resolveStructuredOutputSpec(body);
    return this.getModel(modelId, {
      tenantId: context?.tenantId,
      providerId: body?.providerId,
      customFetch: context?.customFetch,
      structuredOutputs: spec.isJsonSchema ? true : (spec.isStructured ? false : undefined),
    });
  }

  /**
   * 主动失效指定租户/供应商的 LRU 缓存
   */
  public invalidateTenantProviderCache(tenantId: string, providerId?: string): number {
    return this.cacheManager.invalidateProvider(tenantId, providerId);
  }

  /**
   * 清除本地 Provider 缓存
   */
  public clearCache(): void {
    this.cacheManager.clearAll();
  }
}
