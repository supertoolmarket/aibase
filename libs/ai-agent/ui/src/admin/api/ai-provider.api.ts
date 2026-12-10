import type {
  AiAdminHttpClient,
  ModelCapabilityMetadata,
  ModelProviderSummary,
  VendorPresetMetadata,
} from '@supertoolmarket/ai-agent-core';

export interface ProviderCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface ListAiProvidersResponse {
  items: ModelProviderSummary[];
  presets: VendorPresetMetadata[];
  cacheStats: ProviderCacheStats | null;
}

export interface SaveAiProviderPayload {
  providerId: string;
  displayName: string;
  vendorPreset?: string;
  driverType: 'deepseek' | 'openai';
  baseUrl?: string | null;
  apiKey?: string;
  defaultModelId: string;
  models?: Partial<ModelCapabilityMetadata>[];
  headers?: Record<string, string>;
  organization?: string | null;
  timeoutMs?: number;
  isDefault?: boolean;
  enabled?: boolean;
}

export interface TestAiProviderResponse {
  ok: boolean;
  status: 'SUCCESS' | 'FAILED';
  message: string;
  latencyMs: number;
}

export function createAiProviderApi(http: AiAdminHttpClient) {
  return {
    listAiProviders: (): Promise<ListAiProvidersResponse> => http.get('/ai-agent/providers'),
    createAiProvider: (payload: SaveAiProviderPayload): Promise<ModelProviderSummary> =>
      http.post('/ai-agent/providers', payload),
    updateAiProvider: (
      id: string,
      payload: Partial<SaveAiProviderPayload>,
    ): Promise<ModelProviderSummary> =>
      http.put(`/ai-agent/providers/${encodeURIComponent(id)}`, payload),
    setDefaultAiProvider: (id: string): Promise<ModelProviderSummary> =>
      http.post(`/ai-agent/providers/${encodeURIComponent(id)}/default`, {}),
    deleteAiProvider: (id: string): Promise<{ deleted: boolean; id: string }> =>
      http.delete(`/ai-agent/providers/${encodeURIComponent(id)}`),
    testAiProviderConnection: (id: string): Promise<TestAiProviderResponse> =>
      http.post(`/ai-agent/providers/${encodeURIComponent(id)}/test`, {}),
  };
}
