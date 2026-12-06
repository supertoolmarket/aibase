export * from './server/index.js';
export * from './client/index.js';

import { aiAgentBackendPlugin } from './server/ai-agent.plugin.js';
import { aiAgentFrontendPlugin } from './client/ai-agent.client.js';

export const backendPlugin = aiAgentBackendPlugin;
export const frontendPlugin = aiAgentFrontendPlugin;
export default aiAgentBackendPlugin;
