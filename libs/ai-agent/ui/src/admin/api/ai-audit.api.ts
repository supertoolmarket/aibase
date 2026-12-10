import type {
  AiAdminHttpClient,
  AiAuditQueryFilter,
  AiAuditRecord,
  AiAuditRetentionRule,
  AiAuditVerifyResult,
} from '@supertoolmarket/ai-agent-core';

export interface AiAuditLogListResponse {
  items: AiAuditRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AiAuditEpochItem {
  id: string;
  tenantId: string;
  epochStart: string;
  genesisHash: string;
  latestHash: string;
  terminalHash?: string | null;
  prevEpochId?: string | null;
  recordCount: number;
  status: string;
  archivedAt?: string | null;
}

export function createAiAuditApi(
  http: AiAdminHttpClient,
  options?: {
    apiBaseUrl?: string;
    getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  },
) {
  const baseUrl = (options?.apiBaseUrl ?? '/api').replace(/\/+$/, '');
  return {
    listAiAuditLogs: (query?: AiAuditQueryFilter): Promise<AiAuditLogListResponse> =>
      http.get('/ai-agent/audit/logs', query as Record<string, unknown>),
    getAiAuditLogDetail: (id: string): Promise<AiAuditRecord> =>
      http.get(`/ai-agent/audit/logs/${encodeURIComponent(id)}`),
    listAiAuditEpochs: (): Promise<AiAuditEpochItem[]> => http.get('/ai-agent/audit/epochs'),
    verifyAiAuditChain: (epochId?: string): Promise<AiAuditVerifyResult> =>
      http.post('/ai-agent/audit/verify', epochId ? { epochId } : {}),
    rolloverAiAuditEpoch: (reason?: string): Promise<Record<string, any>> =>
      http.post('/ai-agent/audit/epochs/rollover', reason ? { reason } : {}),
    getAiAuditRetentionRule: (): Promise<AiAuditRetentionRule> =>
      http.get('/ai-agent/audit/retention'),
    updateAiAuditRetentionRule: (input: {
      retentionDays: number;
      archiveBeforeDrop?: boolean;
    }): Promise<AiAuditRetentionRule> => http.put('/ai-agent/audit/retention', input),
    downloadAiAuditExport: async (
      filter: AiAuditQueryFilter,
      format: 'csv' | 'json' = 'csv',
    ): Promise<void> => {
      const params = new URLSearchParams();
      params.set('format', format);
      if (filter.eventType) params.set('eventType', filter.eventType);
      if (filter.outcome) params.set('outcome', filter.outcome);
      if (filter.toolName) params.set('toolName', filter.toolName);
      if (filter.taskRunId) params.set('taskRunId', filter.taskRunId);
      if (filter.from) params.set('from', filter.from);
      if (filter.to) params.set('to', filter.to);

      const headers = options?.getHeaders ? await options.getHeaders() : {};
      const res = await fetch(`${baseUrl}/ai-agent/audit/export?${params.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (!res.ok) {
        throw new Error(`导出失败 (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ai-audit-logs-${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  };
}
