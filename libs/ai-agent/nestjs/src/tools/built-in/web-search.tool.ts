import { z } from 'zod';
import {
  ExecutionMode,
  type AiWebSearchProvider,
  type ServerToolManifest,
  type WebSearchResponse,
  type WebSearchResultItem,
} from '@supertoolmarket/ai-agent-core';
import { escapeXmlDelimiterTags } from '../../security/prompt-guard';
import type { SafeFetchService } from '../../security/safe-fetch';

const HARD_TIMEOUT_MS = 5_000;
const MAX_SNIPPET_CHARS = 400;

function cleanSnippet(raw: string): string {
  const plain = (raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced = plain.length > MAX_SNIPPET_CHARS ? `${plain.slice(0, MAX_SNIPPET_CHARS)}...` : plain;
  return escapeXmlDelimiterTags(sliced);
}

export class TavilyWebSearchProvider implements AiWebSearchProvider {
  public readonly providerName = 'tavily';

  constructor(
    private readonly safeFetch: SafeFetchService,
    private readonly apiKey: string,
  ) {}

  async search(
    query: string,
    opts: { maxResults: number; timeoutMs: number; signal?: AbortSignal },
  ): Promise<WebSearchResultItem[]> {
    const res = await this.safeFetch.fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: this.apiKey,
        query,
        max_results: opts.maxResults,
        search_depth: 'basic',
      }),
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (res.status >= 400) {
      const err: any = new Error(`Tavily HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const parsed = res.json<any>();
    const items = Array.isArray(parsed?.results) ? parsed.results : [];
    return items.slice(0, opts.maxResults).map((r: any, idx: number) => ({
      index: idx + 1,
      title: cleanSnippet(r.title || r.url || `Result ${idx + 1}`),
      url: String(r.url || ''),
      snippet: cleanSnippet(r.content || ''),
      publishedDate: r.published_date,
      source: 'tavily',
      score: typeof r.score === 'number' ? r.score : undefined,
    }));
  }
}

export class BochaWebSearchProvider implements AiWebSearchProvider {
  public readonly providerName = 'bocha';

  constructor(
    private readonly safeFetch: SafeFetchService,
    private readonly apiKey: string,
  ) {}

  async search(
    query: string,
    opts: { maxResults: number; timeoutMs: number; signal?: AbortSignal },
  ): Promise<WebSearchResultItem[]> {
    const res = await this.safeFetch.fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ query, count: opts.maxResults, summary: true }),
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (res.status >= 400) {
      const err: any = new Error(`Bocha HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const parsed = res.json<any>();
    const items = parsed?.data?.webPages?.value || parsed?.webPages?.value || [];
    return items.slice(0, opts.maxResults).map((r: any, idx: number) => ({
      index: idx + 1,
      title: cleanSnippet(r.name || r.url || `Result ${idx + 1}`),
      url: String(r.url || ''),
      snippet: cleanSnippet(r.summary || r.snippet || ''),
      publishedDate: r.dateLastCrawled,
      source: 'bocha',
    }));
  }
}

export class BingWebSearchProvider implements AiWebSearchProvider {
  public readonly providerName = 'bing';

  constructor(
    private readonly safeFetch: SafeFetchService,
    private readonly apiKey: string,
  ) {}

  async search(
    query: string,
    opts: { maxResults: number; timeoutMs: number; signal?: AbortSignal },
  ): Promise<WebSearchResultItem[]> {
    const url = `https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=${opts.maxResults}`;
    const res = await this.safeFetch.fetch(url, {
      method: 'GET',
      headers: { 'Ocp-Apim-Subscription-Key': this.apiKey },
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    if (res.status >= 400) {
      const err: any = new Error(`Bing HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const parsed = res.json<any>();
    const items = parsed?.webPages?.value || [];
    return items.slice(0, opts.maxResults).map((r: any, idx: number) => ({
      index: idx + 1,
      title: cleanSnippet(r.name || r.url || `Result ${idx + 1}`),
      url: String(r.url || ''),
      snippet: cleanSnippet(r.snippet || ''),
      publishedDate: r.dateLastCrawled,
      source: 'bing',
    }));
  }
}

export class CompositeWebSearchProvider implements AiWebSearchProvider {
  public readonly providerName: string;
  private readonly delegate?: AiWebSearchProvider;

  constructor(safeFetch: SafeFetchService) {
    if (process.env.TAVILY_API_KEY) {
      this.delegate = new TavilyWebSearchProvider(safeFetch, process.env.TAVILY_API_KEY);
    } else if (process.env.BOCHA_API_KEY) {
      this.delegate = new BochaWebSearchProvider(safeFetch, process.env.BOCHA_API_KEY);
    } else if (process.env.BING_SEARCH_API_KEY) {
      this.delegate = new BingWebSearchProvider(safeFetch, process.env.BING_SEARCH_API_KEY);
    }
    this.providerName = this.delegate?.providerName || 'unconfigured';
  }

  async search(
    query: string,
    opts: { maxResults: number; timeoutMs: number; signal?: AbortSignal; locale?: string },
  ): Promise<WebSearchResultItem[]> {
    if (!this.delegate) {
      const err: any = new Error('WEB_SEARCH_KEY_NOT_CONFIGURED');
      err.code = 'WEB_SEARCH_KEY_NOT_CONFIGURED';
      throw err;
    }
    return this.delegate.search(query, opts);
  }
}

export function createWebSearchTool(deps: {
  provider?: AiWebSearchProvider;
  safeFetch?: SafeFetchService;
  resolveTenantConfig?: (ctx: any) => Promise<{ tavilyApiKey?: string; bochaApiKey?: string } | null>;
}): ServerToolManifest<any, WebSearchResponse> {
  const defaultProvider =
    deps.provider || (deps.safeFetch ? new CompositeWebSearchProvider(deps.safeFetch) : undefined);

  const parameters = z.object({
    query: z.string().min(1).max(400).describe('实时联网搜索关键词'),
    maxResults: z.number().int().min(1).max(5).default(5).describe('返回结果条数（1~5）'),
  });

  return {
    name: 'web_search',
    label: '互联网实时搜索',
    description:
      '查询最新互联网实时资讯、工商政策或技术文档，返回 Top-5 结构化摘要与 [1]~[5] 可点击出处角标。',
    target: 'server',
    executionMode: ExecutionMode.AUTONOMOUS,
    parameters,
    outputSchema: z.any(),
    execute: async (rawArgs, ctx): Promise<WebSearchResponse> => {
      const parsed = parameters.parse(rawArgs);
      const t0 = Date.now();
      const maxResults = Math.max(1, Math.min(5, parsed.maxResults ?? 5));

      let provider = defaultProvider;
      if (deps.resolveTenantConfig && deps.safeFetch) {
        try {
          const tenantCfg = await deps.resolveTenantConfig(ctx);
          if (tenantCfg?.tavilyApiKey) {
            provider = new TavilyWebSearchProvider(deps.safeFetch, tenantCfg.tavilyApiKey);
          } else if (tenantCfg?.bochaApiKey) {
            provider = new BochaWebSearchProvider(deps.safeFetch, tenantCfg.bochaApiKey);
          }
        } catch {
          // 租户配置解析失败时回退默认环境配置
        }
      }

      if (!provider) {
        return {
          query: parsed.query,
          provider: 'unconfigured',
          results: [],
          citations: [],
          degraded: true,
          degradedReason: 'WEB_SEARCH_PROVIDER_UNAVAILABLE',
          fallbackHint:
            '外部联网搜索暂时不可用，请基于已知知识作答并向用户说明未获取到最新实时资讯。',
          durationMs: Date.now() - t0,
        };
      }

      const mergedCtrl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onCallerAbort: (() => void) | undefined;
      try {
        if (ctx.abortSignal?.aborted) {
          mergedCtrl.abort();
        } else if (ctx.abortSignal) {
          onCallerAbort = () => mergedCtrl.abort();
          ctx.abortSignal.addEventListener('abort', onCallerAbort, { once: true });
        }

        const searchPromise = provider.search(parsed.query, {
          maxResults,
          timeoutMs: HARD_TIMEOUT_MS,
          signal: mergedCtrl.signal,
          locale: ctx.locale,
        });
        // 防止 Promise.race 提前退出后底层异步失败触发 unhandledRejection
        searchPromise.catch(() => {});

        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            mergedCtrl.abort();
            const err: any = new Error('WEB_SEARCH_TIMEOUT_5S');
            err.code = 'ETIMEDOUT';
            reject(err);
          }, HARD_TIMEOUT_MS);
        });

        const raceList: Array<Promise<WebSearchResultItem[]>> = [searchPromise, timeoutPromise];
        let onRaceAbort: (() => void) | undefined;
        if (ctx.abortSignal) {
          raceList.push(
            new Promise<never>((_, reject) => {
              onRaceAbort = () => {
                mergedCtrl.abort();
                const err: any = new Error('WEB_SEARCH_ABORTED');
                err.code = 'ECONNABORTED';
                reject(err);
              };
              if (ctx.abortSignal!.aborted) onRaceAbort();
              else ctx.abortSignal!.addEventListener('abort', onRaceAbort, { once: true });
            }),
          );
        }

        const rawResults = await Promise.race(raceList).finally(() => {
          if (onRaceAbort && ctx.abortSignal) {
            ctx.abortSignal.removeEventListener('abort', onRaceAbort);
          }
        });
        const normalized = (rawResults || []).slice(0, maxResults).map((r, i) => ({
          ...r,
          index: i + 1,
          title: cleanSnippet(r.title),
          snippet: cleanSnippet(r.snippet),
        }));
        const citations = normalized.map((r) => ({
          index: r.index,
          title: r.title,
          url: r.url,
        }));
        return {
          query: parsed.query,
          provider: provider.providerName,
          results: normalized,
          citations,
          citationPromptHint:
            citations.length > 0
              ? '请在答复中使用 [1]、[2] 标注引用来源，并在末尾附上对应参考链接。'
              : undefined,
          durationMs: Date.now() - t0,
        };
      } catch (err: any) {
        const status = Number(err?.status || err?.statusCode || 0);
        const reason =
          status === 402 || status === 403
            ? `QUOTA_OR_BILLING_ERROR_${status}`
            : status === 429
              ? 'RATE_LIMITED_429'
              : err?.code === 'ETIMEDOUT'
                ? 'TIMEOUT_5000MS'
                : err?.message || 'WEB_SEARCH_FAILED';
        return {
          query: parsed.query,
          provider: provider.providerName,
          results: [],
          citations: [],
          degraded: true,
          degradedReason: reason,
          fallbackHint:
            '外部联网搜索暂时不可用，请基于已知知识作答并向用户说明未获取到最新实时资讯。',
          durationMs: Date.now() - t0,
        };
      } finally {
        if (timer) clearTimeout(timer);
        if (onCallerAbort && ctx.abortSignal) {
          ctx.abortSignal.removeEventListener('abort', onCallerAbort);
        }
      }
    },
  };
}
