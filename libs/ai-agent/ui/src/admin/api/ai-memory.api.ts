import type {
  AiAdminHttpClient,
  AiMemoryCategory,
  AiMemoryGovernancePolicy,
  AiMemoryOverviewResponse,
  AiMemorySettings,
  AiMemoryStatus,
  AiUserMemoryItem,
  MemoryCleanupRunOptions,
  MemoryCleanupSummary,
  UpdateAiMemorySettingsInput,
  UpdateAiUserMemoryInput,
  UpsertAiMemoryGovernancePolicyInput,
} from '@supertoolmarket/ai-agent-core';

export function createAiMemoryApi(http: AiAdminHttpClient) {
  return {
    listAiMemories: (params?: {
      category?: AiMemoryCategory;
      keyword?: string;
      status?: AiMemoryStatus | 'all';
    }): Promise<AiMemoryOverviewResponse> =>
      http.get<AiMemoryOverviewResponse>('/ai-agent/memories', params),
    restoreAiMemory: (id: string): Promise<AiUserMemoryItem | null> =>
      http.post<AiUserMemoryItem | null>(`/ai-agent/memories/${encodeURIComponent(id)}/restore`, {}),
    getMemoryGovernancePolicy: (): Promise<AiMemoryGovernancePolicy> =>
      http.get<AiMemoryGovernancePolicy>('/ai-agent/memory-governance/policy'),
    updateMemoryGovernancePolicy: (
      patch: UpsertAiMemoryGovernancePolicyInput,
    ): Promise<AiMemoryGovernancePolicy> =>
      http.put<AiMemoryGovernancePolicy>('/ai-agent/memory-governance/policy', patch),
    runMemoryGovernance: (options?: MemoryCleanupRunOptions): Promise<MemoryCleanupSummary> =>
      http.post<MemoryCleanupSummary>('/ai-agent/memory-governance/run', options || {}),
    createAiMemory: (input: {
      category?: AiMemoryCategory;
      factKey?: string;
      content: string;
      isPinned?: boolean;
    }): Promise<AiUserMemoryItem> => http.post<AiUserMemoryItem>('/ai-agent/memories', input),
    updateAiMemory: (
      id: string,
      patch: UpdateAiUserMemoryInput,
    ): Promise<AiUserMemoryItem> =>
      http.patch<AiUserMemoryItem>(`/ai-agent/memories/${encodeURIComponent(id)}`, patch),
    deleteAiMemory: (id: string): Promise<{ deleted: boolean; id: string }> =>
      http.delete<{ deleted: boolean; id: string }>(`/ai-agent/memories/${encodeURIComponent(id)}`),
    clearAiMemories: (): Promise<{ deletedCount: number }> =>
      http.delete<{ deletedCount: number }>('/ai-agent/memories'),
    updateAiMemorySettings: (patch: UpdateAiMemorySettingsInput): Promise<AiMemorySettings> =>
      http.patch<AiMemorySettings>('/ai-agent/memories/settings', patch),
  };
}
