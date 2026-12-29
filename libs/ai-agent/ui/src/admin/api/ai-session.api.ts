import type {
  AiAdminHttpClient,
  AiSessionShareRecord,
  AiSessionSummary,
  CreateSessionDto,
  CreateSessionShareDto,
  ForkSessionDto,
  ForkSessionResult,
  SessionBranchNode,
  UpdateSessionDto,
} from '@supertoolmarket/ai-agent-core';

export function createAiSessionApi(http: AiAdminHttpClient) {
  return {
    listAiSessions: (query?: {
      page?: number;
      pageSize?: number;
      status?: string;
      archived?: boolean;
      keyword?: string;
    }): Promise<{ items: AiSessionSummary[]; total: number }> =>
      http.get('/ai-agent/sessions', query as Record<string, unknown>),
    createAiSession: (data: CreateSessionDto): Promise<AiSessionSummary> =>
      http.post('/ai-agent/sessions', data),
    getAiSession: (sessionId: string): Promise<AiSessionSummary> =>
      http.get(`/ai-agent/sessions/${encodeURIComponent(sessionId)}`),
    updateAiSession: (sessionId: string, patch: UpdateSessionDto): Promise<void> =>
      http.patch(`/ai-agent/sessions/${encodeURIComponent(sessionId)}`, patch),
    archiveAiSession: (sessionId: string, isArchived: boolean): Promise<void> =>
      http.patch(`/ai-agent/sessions/${encodeURIComponent(sessionId)}`, {
        isArchived,
        status: isArchived ? 'archived' : 'active',
      }),
    autoTitleAiSession: (sessionId: string, prompt?: string): Promise<{ title: string }> =>
      http.post(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/auto-title`, { prompt }),
    clearAiSessions: (): Promise<{ success: boolean; count: number }> =>
      http.delete('/ai-agent/sessions'),
    deleteAiSession: (sessionId: string): Promise<void> =>
      http.delete(`/ai-agent/sessions/${encodeURIComponent(sessionId)}`),
    listAiSessionMessages: (
      sessionId: string,
    ): Promise<{ messages: any[]; activeTask?: any }> =>
      http.get(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/messages`),
    forkAiSession: (sessionId: string, dto: ForkSessionDto): Promise<ForkSessionResult> =>
      http.post(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/fork`, dto),
    listAiSessionBranches: (sessionId: string): Promise<{ items: SessionBranchNode[] }> =>
      http.get(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/branches`),
    createAiSessionShare: (
      sessionId: string,
      dto?: CreateSessionShareDto,
    ): Promise<AiSessionShareRecord> =>
      http.post(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/shares`, dto || {}),
    listAiSessionShares: (sessionId: string): Promise<{ items: AiSessionShareRecord[] }> =>
      http.get(`/ai-agent/sessions/${encodeURIComponent(sessionId)}/shares`),
    getSharedAiSessionSnapshot: (token: string): Promise<AiSessionShareRecord> =>
      http.get(`/ai-agent/sessions/shares/${encodeURIComponent(token)}`),
    revokeAiSessionShare: (shareId: string): Promise<{ success: boolean }> =>
      http.delete(`/ai-agent/sessions/shares/${encodeURIComponent(shareId)}`),
  };
}
