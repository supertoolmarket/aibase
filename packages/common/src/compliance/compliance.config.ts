
export enum ComplianceTier {
  BASIC = 'basic',
  STANDARD = 'standard',
  STRICT = 'strict',
}

export interface ComplianceConfig {
  tier: ComplianceTier;

  superAdmin: {
    permanentRoleAllowed: boolean;
    elevationRequired: boolean;
    elevationMaxMinutes: number;
    elevationReasonRequired: boolean;
    mfaRequired: boolean;
  };

  crossTenant: {
    approvalRequired: boolean;
    notifyTenantAdmin: boolean;
    reasonRequired: boolean;
  };

  audit: {
    enabled: boolean;
    immutable: boolean;
    retentionDays: number;
    realTimeAlert: boolean;
    reviewRequired: boolean;
  };

  data: {
    readAuditEnabled: boolean;
    fieldMaskingEnabled: boolean;
  };

  session: {
    accessTokenTtlMin: number;
    idleTimeoutMin: number;
    maxSessionsPerAccount: number;
  };
}

export type ComplianceOverrides = {
  superAdmin?: Partial<ComplianceConfig['superAdmin']>;
  crossTenant?: Partial<ComplianceConfig['crossTenant']>;
  audit?: Partial<ComplianceConfig['audit']>;
  data?: Partial<ComplianceConfig['data']>;
  session?: Partial<ComplianceConfig['session']>;
};
