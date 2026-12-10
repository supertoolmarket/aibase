import { useMemo } from 'react';
import type { AiAdminHttpClient } from '@supertoolmarket/ai-agent-core';
import { useAiAdmin } from '../context/AiAdminContext';
import { createAiProviderApi } from './ai-provider.api';
import { createAiInterventionApi } from './ai-intervention.api';
import { createAiAuditApi } from './ai-audit.api';
import { createAiKnowledgeApi } from './ai-knowledge.api';
import { createAiSkillApi } from './ai-skill.api';
import { createAiMarketplaceApi } from './ai-marketplace.api';
import { createAiOpsApi } from './ai-ops.api';
import { createAiSessionApi } from './ai-session.api';
import { createAiMemoryApi } from './ai-memory.api';
import { createAiMcpApi } from './ai-mcp.api';
import { createAiAttachmentApi } from './ai-attachment.api';

export * from './ai-provider.api';
export * from './ai-intervention.api';
export * from './ai-audit.api';
export * from './ai-knowledge.api';
export * from './ai-skill.api';
export * from './ai-marketplace.api';
export * from './ai-ops.api';
export * from './ai-session.api';
export * from './ai-memory.api';
export * from './ai-mcp.api';
export * from './ai-attachment.api';

export function createAiAdminApi(
  http: AiAdminHttpClient,
  options?: {
    apiBaseUrl?: string;
    getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  },
) {
  return {
    ...createAiProviderApi(http),
    ...createAiInterventionApi(http),
    ...createAiAuditApi(http, options),
    ...createAiKnowledgeApi(http),
    ...createAiSkillApi(http),
    ...createAiMarketplaceApi(http),
    ...createAiOpsApi(http),
    ...createAiSessionApi(http),
    ...createAiMemoryApi(http),
    ...createAiMcpApi(http),
    ...createAiAttachmentApi(http),
  };
}

export type AiAdminApiClient = ReturnType<typeof createAiAdminApi>;

export function useAiAdminApi(): AiAdminApiClient {
  const { httpClient, apiBaseUrl, getHeaders } = useAiAdmin();
  return useMemo(
    () => createAiAdminApi(httpClient, { apiBaseUrl, getHeaders }),
    [httpClient, apiBaseUrl, getHeaders],
  );
}
