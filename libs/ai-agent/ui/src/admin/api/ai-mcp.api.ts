import type {
  AiAdminHttpClient,
  McpElicitationResponse,
  McpPromptDescriptor,
  McpPromptMessage,
  McpResourceContent,
  McpResourceDescriptor,
  McpServerConfig,
  UpsertMcpServerDto,
} from '@supertoolmarket/ai-agent-core';

export function createAiMcpApi(http: AiAdminHttpClient) {
  return {
    listMcpServers: (): Promise<{ items: McpServerConfig[] }> =>
      http.get('/ai-agent/mcp/servers'),
    upsertMcpServer: (data: UpsertMcpServerDto): Promise<McpServerConfig> =>
      http.post('/ai-agent/mcp/servers', data),
    deleteMcpServer: (serverKey: string): Promise<{ success: boolean }> =>
      http.delete(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}`),
    reconnectMcpServer: (
      serverKey: string,
    ): Promise<{ state: string; lastError?: string | null }> =>
      http.post(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/reconnect`, {}),
    oauthRefreshMcpServer: (
      serverKey: string,
      token: string,
      pendingRequestId?: string,
    ): Promise<{ status: string; retryResult?: any }> =>
      http.post(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/oauth-refresh`, {
        token,
        pendingRequestId,
      }),
    listMcpResources: (serverKey: string): Promise<{ items: McpResourceDescriptor[] }> =>
      http.get(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/resources`),
    readMcpResource: (serverKey: string, uri: string): Promise<McpResourceContent> =>
      http.post(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/resources/read`, { uri }),
    listMcpPrompts: (serverKey: string): Promise<{ items: McpPromptDescriptor[] }> =>
      http.get(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/prompts`),
    getMcpPrompt: (
      serverKey: string,
      name: string,
      args?: Record<string, string>,
    ): Promise<{ description?: string; messages: McpPromptMessage[] }> =>
      http.post(`/ai-agent/mcp/servers/${encodeURIComponent(serverKey)}/prompts/get`, {
        name,
        arguments: args,
      }),
    respondMcpElicitation: (
      elicitationId: string,
      response: McpElicitationResponse,
    ): Promise<any> =>
      http.post(
        `/ai-agent/mcp/elicitations/${encodeURIComponent(elicitationId)}/respond`,
        response,
      ),
  };
}
