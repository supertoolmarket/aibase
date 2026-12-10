import type {
  AiAdminHttpClient,
  AiFeedbackRating,
  AiMessageFeedbackRecord,
  AiOpsDashboardSummary,
  AiTraceRecord,
  SubmitAiMessageFeedbackDto,
} from '@supertoolmarket/ai-agent-core';

export function createAiOpsApi(http: AiAdminHttpClient) {
  return {
    getAiOpsSummary: (days = 30): Promise<AiOpsDashboardSummary> =>
      http.get<AiOpsDashboardSummary>('/ai-agent/ops/summary', { days }),
    listAiOpsTraces: (params?: {
      status?: 'ok' | 'error' | 'blocked';
      modelId?: string;
      limit?: number;
    }): Promise<{ items: AiTraceRecord[] }> =>
      http.get<{ items: AiTraceRecord[] }>('/ai-agent/ops/traces', params),
    getAiOpsTraceDetail: (traceId: string): Promise<AiTraceRecord> =>
      http.get<AiTraceRecord>(`/ai-agent/ops/traces/${encodeURIComponent(traceId)}`),
    updateAiOpsBudget: (dto: {
      monthlyBudgetCny?: number | null;
      budgetWarnRatio?: number;
      budgetHardCapEnabled?: boolean;
    }): Promise<{ quota: any; budget: any }> =>
      http.put<{ quota: any; budget: any }>('/ai-agent/ops/budget', dto),
    submitAiMessageFeedback: (
      dto: SubmitAiMessageFeedbackDto,
    ): Promise<AiMessageFeedbackRecord> =>
      http.post<AiMessageFeedbackRecord>('/ai-agent/ops/feedback', dto),
    listAiOpsFeedback: (params?: {
      rating?: AiFeedbackRating;
      limit?: number;
    }): Promise<{ items: AiMessageFeedbackRecord[] }> =>
      http.get<{ items: AiMessageFeedbackRecord[] }>('/ai-agent/ops/feedback', params),
  };
}
