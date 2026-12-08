import React from 'react';
import { AiAuditLogViewer } from '@supertoolmarket/ai-agent-ui';
import { Admin2AiAdminLayout } from '../context/Admin2AiHostAdapter.js';

export function AiAuditLogPage() {
  return (
    <Admin2AiAdminLayout>
      <AiAuditLogViewer />
    </Admin2AiAdminLayout>
  );
}
