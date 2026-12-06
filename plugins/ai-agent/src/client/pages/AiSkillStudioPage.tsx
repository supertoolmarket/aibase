import React from 'react';
import { AiSkillStudio } from '@stm/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiSkillStudioPage() {
  return (
    <Admin2AiAdminLayout>
      <AiSkillStudio />
    </Admin2AiAdminLayout>
  );
}
