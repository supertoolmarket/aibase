import type { AdminBackendPlugin } from '@supertoolmarket/admin-common';
import { AI_PERMISSION_CATALOG } from '@supertoolmarket/ai-agent-core';
import { AiAgentPluginModule } from './ai-agent.module.js';
import { AiAuditRetentionJobHandler } from './jobs/ai-audit-retention.job.js';
import { AiSessionRetentionJobHandler } from './jobs/ai-session-retention.job.js';
import { AiMemoryGovernanceJobHandler } from './jobs/ai-memory-governance.job.js';
import {
  AI_AGENT_FUNCTION_GRANTS,
  AI_AGENT_SCHEMA_SQL,
  AI_AGENT_TABLE_PRIVILEGES,
  getAiAgentPostInstallSql,
} from '@supertoolmarket/ai-agent-nestjs';

export const aiAgentBackendPlugin: AdminBackendPlugin = {
  name: 'ai-agent',
  displayName: 'AI 智能助手',
  version: '0.1.0',
  kind: 'fullstack',
  dependencies: { optional: ['bpmn', 'message', 'audit'] },
  modules: [AiAgentPluginModule],
  jobs: [AiAuditRetentionJobHandler, AiSessionRetentionJobHandler, AiMemoryGovernanceJobHandler],
  schemaSql: AI_AGENT_SCHEMA_SQL,
  tablePrivileges: AI_AGENT_TABLE_PRIVILEGES,
  functionGrants: AI_AGENT_FUNCTION_GRANTS,
  postInstallSql: (roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) =>
    getAiAgentPostInstallSql(roles),
  targetSchema: 'public',
  permissions: [
    {
      module: 'ai-agent',
      moduleName: 'AI 智能助手',
      permissions: AI_PERMISSION_CATALOG.map((item) => ({
        code: item.code,
        name: item.name,
      })),
    },
  ],
};
