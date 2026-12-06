/**
 * 合规层级配置类型。
 * 设计依据：docs/v0.02/05-compliance-tiers.md §3。
 */

export enum ComplianceTier {
  /** ISO 27001 级：超管正常可用，基础审计 */
  BASIC = 'basic',
  /** SOC 2 级：提权机制 + 补偿控制 */
  STANDARD = 'standard',
  /** HIPAA 级：无永久超管，全部 break-glass */
  STRICT = 'strict',
}

export interface ComplianceConfig {
  tier: ComplianceTier;

  /** 超管控制 */
  superAdmin: {
    /** 是否允许永久超管角色 */
    permanentRoleAllowed: boolean;
    /** 是否强制提权 (sudo) 后才能执行特权操作 */
    elevationRequired: boolean;
    /** 提权最大时长（分钟），0=无限制 */
    elevationMaxMinutes: number;
    /** 提权是否需填写原因 */
    elevationReasonRequired: boolean;
    /** 是否强制 MFA */
    mfaRequired: boolean;
  };

  /** 跨租户访问控制 */
  crossTenant: {
    /** 是否需审批 */
    approvalRequired: boolean;
    /** 是否通知租户管理员 */
    notifyTenantAdmin: boolean;
    /** 是否必须记录访问原因 */
    reasonRequired: boolean;
  };

  /** 审计控制 */
  audit: {
    /** 是否启用审计日志（关闭后不再写入操作日志） */
    enabled: boolean;
    /** 审计日志是否不可篡改 */
    immutable: boolean;
    /** 审计日志保留天数 */
    retentionDays: number;
    /** 特权操作是否实时告警 */
    realTimeAlert: boolean;
    /** 是否必须事后审查 */
    reviewRequired: boolean;
  };

  /** 数据控制 */
  data: {
    /** 是否启用敏感数据读审计 */
    readAuditEnabled: boolean;
    /** 是否启用字段级脱敏 */
    fieldMaskingEnabled: boolean;
  };

  /** 会话控制（P1-1） */
  session: {
    /** access token 有效期（分钟，0=回退 env ACCESS_TOKEN_TTL） */
    accessTokenTtlMin: number;
    /** 空闲超时（分钟，0=不限）：超过未活跃时长则会话失效 */
    idleTimeoutMin: number;
    /** 每账号最大并发会话数（0=不限）：超出踢最旧 */
    maxSessionsPerAccount: number;
  };
}

/** 深度可选：允许按字段覆盖预置配置 */
export type ComplianceOverrides = {
  superAdmin?: Partial<ComplianceConfig['superAdmin']>;
  crossTenant?: Partial<ComplianceConfig['crossTenant']>;
  audit?: Partial<ComplianceConfig['audit']>;
  data?: Partial<ComplianceConfig['data']>;
  session?: Partial<ComplianceConfig['session']>;
};
