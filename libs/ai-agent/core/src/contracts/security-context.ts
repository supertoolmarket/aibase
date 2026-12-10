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
 * 外部审计日志接收器 SPI（可选）：
 * 当宿主系统有集中审计表时实现此接口并通过 AI_EXTERNAL_AUDIT_SINK_TOKEN 注入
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
 * 外部消息通知通道 SPI（可选）：
 * 当人工干预/审批或预算告警需要通过宿主站内信/邮件推送时实现此接口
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
