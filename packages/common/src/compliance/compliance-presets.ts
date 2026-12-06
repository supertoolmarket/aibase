import { ComplianceTier, type ComplianceConfig } from './compliance.config.js';

/**
 * 三级合规预置配置。
 * 设计依据：docs/v0.02/05-compliance-tiers.md §3.2。
 */
export const COMPLIANCE_PRESETS: Record<ComplianceTier, ComplianceConfig> = {
  [ComplianceTier.BASIC]: {
    tier: ComplianceTier.BASIC,
    superAdmin: {
      permanentRoleAllowed: true,
      elevationRequired: false,
      elevationMaxMinutes: 0,
      elevationReasonRequired: false,
      mfaRequired: false,
    },
    crossTenant: {
      approvalRequired: false,
      notifyTenantAdmin: false,
      reasonRequired: false,
    },
    audit: {
      enabled: true,
      immutable: true,
      retentionDays: 365,
      realTimeAlert: false,
      reviewRequired: false,
    },
    data: {
      readAuditEnabled: false,
      fieldMaskingEnabled: false,
    },
    session: {
      accessTokenTtlMin: 30,
      idleTimeoutMin: 0,
      maxSessionsPerAccount: 0,
    },
  },

  [ComplianceTier.STANDARD]: {
    tier: ComplianceTier.STANDARD,
    superAdmin: {
      permanentRoleAllowed: true,
      elevationRequired: true,
      elevationMaxMinutes: 60,
      elevationReasonRequired: true,
      mfaRequired: true,
    },
    crossTenant: {
      approvalRequired: false,
      notifyTenantAdmin: true,
      reasonRequired: true,
    },
    audit: {
      enabled: true,
      immutable: true,
      retentionDays: 730,
      realTimeAlert: true,
      reviewRequired: true,
    },
    data: {
      readAuditEnabled: true,
      fieldMaskingEnabled: false,
    },
    session: {
      accessTokenTtlMin: 15,
      idleTimeoutMin: 1440,
      maxSessionsPerAccount: 10,
    },
  },

  [ComplianceTier.STRICT]: {
    tier: ComplianceTier.STRICT,
    superAdmin: {
      permanentRoleAllowed: false,
      elevationRequired: true,
      elevationMaxMinutes: 30,
      elevationReasonRequired: true,
      mfaRequired: true,
    },
    crossTenant: {
      approvalRequired: true,
      notifyTenantAdmin: true,
      reasonRequired: true,
    },
    audit: {
      enabled: true,
      immutable: true,
      retentionDays: 2555,
      realTimeAlert: true,
      reviewRequired: true,
    },
    data: {
      readAuditEnabled: true,
      fieldMaskingEnabled: true,
    },
    session: {
      accessTokenTtlMin: 5,
      idleTimeoutMin: 480,
      maxSessionsPerAccount: 5,
    },
  },
};
