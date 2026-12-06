import React from 'react';
import { AiInterventionManager } from '@stm/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiInterventionPage() {
  return (
    <Admin2AiAdminLayout>
      <AiInterventionManager />
    </Admin2AiAdminLayout>
  );
}
