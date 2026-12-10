import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { OpenAiCompatibleEmbeddingService } from '../../src/knowledge/openai-embedding.service';

describe('OpenAiCompatibleEmbeddingService', () => {
  const origUrl = process.env.AI_EMBEDDING_BASE_URL;
  const origKey = process.env.AI_EMBEDDING_API_KEY;

  beforeEach(() => {
    delete process.env.AI_EMBEDDING_BASE_URL;
    delete process.env.AI_EMBEDDING_API_KEY;
  });

  afterEach(() => {
    process.env.AI_EMBEDDING_BASE_URL = origUrl;
    process.env.AI_EMBEDDING_API_KEY = origKey;
    vi.restoreAllMocks();
  });

  it('detects configuration for API key vs local Ollama endpoint', () => {
    const svc = new OpenAiCompatibleEmbeddingService();
    expect(svc.isConfigured()).toBe(false);
    expect(svc.isConfigured({ apiKey: 'sk-123' })).toBe(true);
    expect(svc.isConfigured({ baseUrl: 'http://localhost:11434/v1' })).toBe(true);
    expect(svc.isConfigured({ baseUrl: 'http://127.0.0.1:8000/v1' })).toBe(true);
  });

  it('returns [] for empty input and throws when unconfigured', async () => {
    const svc = new OpenAiCompatibleEmbeddingService();
    expect(await svc.embedTexts([])).toEqual([]);
    await expect(svc.embedTexts(['hello'])).rejects.toThrow('AI_EMBEDDING_API_KEY is not configured');
  });

  it('embeds texts via SafeFetchService in batches and validates response', async () => {
    const safeFetch = {
      fetch: vi.fn(async () => ({
        status: 200,
        text: () =>
          JSON.stringify({
            data: [
              { index: 1, embedding: [0.2, 0.3] },
              { index: 0, embedding: [0.1, 0.4] },
            ],
          }),
      })),
    };
    const svc = new OpenAiCompatibleEmbeddingService(safeFetch as any);

    const vectors = await svc.embedTexts(['first', 'second', 'third'], {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      batchSize: 2,
    });

    expect(safeFetch.fetch).toHaveBeenCalledTimes(2);
    expect(vectors[0]).toEqual([0.1, 0.4]);
    expect(vectors[1]).toEqual([0.2, 0.3]);
  });

  it('uses global fetch for localhost endpoints and surfaces HTTP/parse errors', async () => {
    const svc = new OpenAiCompatibleEmbeddingService();
    const prevFetch = globalThis.fetch;

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2] }] }), { status: 200 }),
    ) as any;

    try {
      const vecs = await svc.embedTexts(['local test'], {
        baseUrl: 'http://localhost:11434/v1',
      });
      expect(vecs).toEqual([[1, 2]]);

      globalThis.fetch = vi.fn(async () => new Response('rate limit', { status: 429 })) as any;
      await expect(
        svc.embedTexts(['fail'], { baseUrl: 'http://localhost:11434/v1' }),
      ).rejects.toThrow(/429/);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
