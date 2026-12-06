export const AUDIT_SINK_SPI = Symbol.for('@stm/admin:AUDIT_SINK_SPI');

export interface AuditLogContext {
  tenantId?: string;
  actorId?: string;
  actorMemberId?: string;
  actorAccount?: string;
  clientIp?: string;
  userAgent?: string;
  requestId?: string;
  isBreakGlass?: boolean;
  breakGlassId?: string;
  breakGlassReason?: string;
}

export interface AuditSinkSPI {
  /** 记录系统业务操作日志 */
  logOperation(entry: {
    action: string;
    targetType: string;
    targetId?: string;
    details?: Record<string, any>;
    status: 'SUCCESS' | 'FAILURE';
    errorMessage?: string;
    isBreakGlass?: boolean;
    breakGlassId?: string;
    breakGlassReason?: string;
    ctx: AuditLogContext;
  }): Promise<void>;

  /** 记录用户登录/登出/踢出认证事件 */
  logLogin(entry: {
    eventType: 'LOGIN_SUCCESS' | 'LOGIN_FAILURE' | 'LOGOUT' | 'KICK_OUT';
    account: string;
    reason?: string;
    ctx: AuditLogContext;
  }): Promise<void>;
}

export class NoopAuditSink implements AuditSinkSPI {
  async logOperation(): Promise<void> {}
  async logLogin(): Promise<void> {}
}

