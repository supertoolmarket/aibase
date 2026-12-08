import React from 'react';
import { AiOpsDashboard } from '@supertoolmarket/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiOpsDashboardPage() {
  return (
    <Admin2AiAdminLayout>
      <AiOpsDashboard />
    </Admin2AiAdminLayout>
  );
}
