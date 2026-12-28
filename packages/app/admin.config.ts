import type { AdminHostConfigFile } from '@supertoolmarket/admin-vite-plugin';

const config: AdminHostConfigFile = {
  plugins: [
    '@supertoolmarket/admin-plugin-audit',
    '@supertoolmarket/admin-plugin-dict',
    '@supertoolmarket/admin-plugin-org',
    '@supertoolmarket/admin-plugin-storage',
    '@supertoolmarket/admin-plugin-api-key',
    '@supertoolmarket/admin-plugin-message',
    '@supertoolmarket/admin-plugin-bpmn',
    '@supertoolmarket/admin-plugin-hr-leave',
    '@supertoolmarket/admin-plugin-ai-agent',
    '@supertoolmarket/admin-plugin-system-tools',
  ],
};

export default config;
