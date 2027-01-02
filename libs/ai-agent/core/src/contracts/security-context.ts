export interface AiSecurityContext {
  tenantId: string;
  userId: string;
  userName?: string;
  roles: string[];
  permissions: string[];
  isSuperAdmin: boolean;
  isPlatformOperator: boolean;
  bypassRls?: boolean;
  metadata?: Record<string, unknown>;
}

export function createAiSecurityContext(
  partial: Partial<AiSecurityContext> & Pick<AiSecurityContext, 'tenantId' | 'userId'>,
): AiSecurityContext {
  const permissions = Array.isArray(partial.permissions) ? partial.permissions : [];
  const isSuperAdmin = partial.isSuperAdmin ?? permissions.includes('*');
  return {
    tenantId: partial.tenantId,
    userId: partial.userId,
    userName: partial.userName,
    roles: Array.isArray(partial.roles) ? partial.roles : [],
    permissions,
    isSuperAdmin,
    isPlatformOperator: partial.isPlatformOperator ?? false,
    bypassRls: partial.bypassRls ?? false,
    metadata: partial.metadata,
  };
}

export type AiSecurityContextResolver = (
  request: unknown,
) => Promise<AiSecurityContext | null> | AiSecurityContext | null;

export const AI_SECURITY_CONTEXT_RESOLVER = Symbol('AI_SECURITY_CONTEXT_RESOLVER');

/**
 * External audit log sink SPI (optional):
 * Implement and inject via AI_EXTERNAL_AUDIT_SINK_TOKEN when the host system maintains a centralized audit table.
 */
export interface AiExternalAuditSink {
  record(entry: {
    tenantId: string;
    actorId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    outcome: 'success' | 'failure' | 'denied';
    detail?: Record<string, unknown>;
  }): Promise<void>;
}

export const AI_EXTERNAL_AUDIT_SINK_TOKEN = Symbol('AI_EXTERNAL_AUDIT_SINK_TOKEN');

/**
 * External notification channel SPI (optional):
 * Implement when human intervention/approval or budget alerts should be dispatched via host inbox or email.
 */
export interface AiExternalNotificationChannel {
  send(message: {
    tenantId: string;
    recipientIds: string[];
    title: string;
    body: string;
    category: string;
    link?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export const AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN = Symbol(
  'AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN',
);
