import React from 'react';
import { AiSharedSessionViewer } from '@stm/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiSharedSessionPage() {
  return (
    <Admin2AiAdminLayout>
      <AiSharedSessionViewer />
    </Admin2AiAdminLayout>
  );
}
