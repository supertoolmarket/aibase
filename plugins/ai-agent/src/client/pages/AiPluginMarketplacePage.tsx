import React from 'react';
import { AiToolMarketplace } from '@supertoolmarket/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiPluginMarketplacePage() {
  return (
    <Admin2AiAdminLayout>
      <AiToolMarketplace />
    </Admin2AiAdminLayout>
  );
}
