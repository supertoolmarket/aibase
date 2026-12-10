import type { AiAdminHttpClient, InterventionTicketRecord } from '@supertoolmarket/ai-agent-core';

export interface InterventionListResponse {
  items: InterventionTicketRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export function createAiInterventionApi(http: AiAdminHttpClient) {
  return {
    listAiInterventionTickets: (query?: {
      status?: string;
      page?: number;
      pageSize?: number;
    }): Promise<InterventionListResponse> =>
      http.get('/ai-agent/interventions', query as Record<string, unknown>),
    getAiInterventionTicket: (id: string): Promise<InterventionTicketRecord> =>
      http.get(`/ai-agent/interventions/${encodeURIComponent(id)}`),
    resolveAiInterventionTicket: (
      id: string,
      resolutionNote: string,
    ): Promise<InterventionTicketRecord> =>
      http.post(`/ai-agent/interventions/${encodeURIComponent(id)}/resolve`, {
        resolutionNote,
      }),
    dismissAiInterventionTicket: (
      id: string,
      reason: string,
    ): Promise<InterventionTicketRecord> =>
      http.post(`/ai-agent/interventions/${encodeURIComponent(id)}/dismiss`, {
        reason,
      }),
  };
}
