import { AiAttachmentController } from './ai-attachment.controller';
import { AiAuditController } from './ai-audit.controller';
import { AiInterventionController } from './ai-intervention.controller';
import { AiKnowledgeController } from './ai-knowledge.controller';
import { AiMcpServerController } from './ai-mcp-server.controller';
import { AiMcpController } from './ai-mcp.controller';
import { AiMemoryGovernanceController } from './ai-memory-governance.controller';
import { AiMemoryController } from './ai-memory.controller';
import { AiModelProviderController } from './ai-model-provider.controller';
import { AiOpsController } from './ai-ops.controller';
import { AiQuotaController } from './ai-quota.controller';
import { AiSessionGovernanceController } from './ai-session-governance.controller';
import { AiSessionController } from './ai-session.controller';
import { AiSkillController } from './ai-skill.controller';
import { AiToolMarketplaceController } from './ai-tool-marketplace.controller';

export {
  AiAttachmentController,
  AiAuditController,
  AiInterventionController,
  AiKnowledgeController,
  AiMcpServerController,
  AiMcpController,
  AiMemoryGovernanceController,
  AiMemoryController,
  AiModelProviderController,
  AiOpsController,
  AiQuotaController,
  AiSessionGovernanceController,
  AiSessionController,
  AiSkillController,
  AiToolMarketplaceController,
};

export const AI_ADMIN_CONTROLLERS = [
  AiModelProviderController,
  AiMemoryController,
  AiMemoryGovernanceController,
  AiKnowledgeController,
  AiSkillController,
  AiToolMarketplaceController,
  AiOpsController,
  AiMcpController,
  AiMcpServerController,
  AiQuotaController,
  AiSessionGovernanceController,
  AiSessionController,
  AiAttachmentController,
  AiInterventionController,
  AiAuditController,
] as const;
