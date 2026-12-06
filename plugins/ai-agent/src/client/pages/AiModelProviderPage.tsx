import React from 'react';
import { AiProviderManager } from '@stm/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiModelProviderPage() {
  return (
    <Admin2AiAdminLayout>
      <AiProviderManager />
    </Admin2AiAdminLayout>
  );
}
