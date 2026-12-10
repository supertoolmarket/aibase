import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { AiEmbeddingProvider } from '@supertoolmarket/ai-agent-core';
import { SafeFetchService } from '../security/safe-fetch';

export interface OpenAiEmbeddingOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  batchSize?: number;
  timeoutMs?: number;
}

/**
 * 通用 OpenAI 兼容 /v1/embeddings 向量生成服务 (M19)
 * 支持硅基流动 (SiliconFlow BAAI/bge-m3)、阿里云百炼、OpenAI、本地 Ollama 等。
 * 未配置 AI_EMBEDDING_API_KEY 且非本地端点时自动静默降级为稀疏检索。
 */
@Injectable()
export class OpenAiCompatibleEmbeddingService implements AiEmbeddingProvider {
  private readonly logger = new Logger(OpenAiCompatibleEmbeddingService.name);

  constructor(
    @Optional()
    @Inject(SafeFetchService)
    private readonly safeFetch?: SafeFetchService,
  ) {}

  private resolveConfig(override?: OpenAiEmbeddingOptions) {
    const baseUrl = (
      override?.baseUrl ||
      process.env.AI_EMBEDDING_BASE_URL ||
      'https://api.siliconflow.cn/v1'
    )
      .trim()
      .replace(/\/+$/, '');
    const apiKey = (override?.apiKey || process.env.AI_EMBEDDING_API_KEY || '').trim();
    const model = (override?.model || process.env.AI_EMBEDDING_MODEL || 'BAAI/bge-m3').trim();
    const batchSize = Math.max(1, Math.min(64, override?.batchSize ?? 32));
    const timeoutMs = Math.max(2000, override?.timeoutMs ?? 20_000);
    return { baseUrl, apiKey, model, batchSize, timeoutMs };
  }

  public isConfigured(override?: OpenAiEmbeddingOptions): boolean {
    const cfg = this.resolveConfig(override);
    if (cfg.apiKey) return true;
    // 本地 Ollama/vLLM 允许无 Key 调用
    return /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b/i.test(cfg.baseUrl);
  }

  public async embedTexts(
    texts: string[],
    override?: OpenAiEmbeddingOptions,
  ): Promise<number[][]> {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    const cfg = this.resolveConfig(override);
    if (!this.isConfigured(override)) {
      throw new Error('AI_EMBEDDING_API_KEY is not configured');
    }

    const endpoint = `${cfg.baseUrl}/embeddings`;
    const isLocalEndpoint = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b/i.test(cfg.baseUrl);
    const results: number[][] = [];

    for (let i = 0; i < texts.length; i += cfg.batchSize) {
      const batch = texts.slice(i, i + cfg.batchSize).map((t) => String(t || '').slice(0, 8000));
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }
      const payload = JSON.stringify({
        model: cfg.model,
        input: batch,
      });

      let status = 0;
      let rawText = '';

      if (this.safeFetch && !isLocalEndpoint) {
        const res = await this.safeFetch.fetch(endpoint, {
          method: 'POST',
          headers,
          body: payload,
          timeoutMs: cfg.timeoutMs,
          maxResponseBytes: 8 * 1024 * 1024,
        });
        status = res.status;
        rawText = res.text();
      } else {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: payload,
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        status = res.status;
        rawText = await res.text();
      }

      if (status < 200 || status >= 300) {
        this.logger.warn(
          `[OpenAiCompatibleEmbeddingService] Embedding API returned HTTP ${status}: ${rawText.slice(0, 200)}`,
        );
        throw new Error(`Embedding API error (HTTP ${status})`);
      }

      const json = JSON.parse(rawText);
      const data = Array.isArray(json?.data) ? [...json.data] : [];
      data.sort((a: any, b: any) => Number(a?.index ?? 0) - Number(b?.index ?? 0));

      for (const item of data) {
        if (Array.isArray(item?.embedding)) {
          results.push(item.embedding);
        }
      }
    }

    return results;
  }
}
