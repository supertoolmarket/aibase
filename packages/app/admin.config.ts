import type { AdminHostConfigFile } from '@stm/admin-vite-plugin';

const config: AdminHostConfigFile = {
  plugins: [
    '@stm/admin-plugin-audit',
    '@stm/admin-plugin-dict',
    '@stm/admin-plugin-org',
    '@stm/admin-plugin-storage',
    '@stm/admin-plugin-api-key',
    '@stm/admin-plugin-message',
    '@stm/admin-plugin-bpmn',
    '@stm/admin-plugin-ai-agent',
    '@stm/admin-plugin-system-tools',
  ],
};

export default config;
