import React from 'react';
import { AiKnowledgeManager } from '@stm/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiKnowledgePage() {
  return (
    <Admin2AiAdminLayout>
      <AiKnowledgeManager />
    </Admin2AiAdminLayout>
  );
}
