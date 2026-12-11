export interface RoleBrief {
  id: string;
  code: string;
  name: string;
  isSuperAdmin?: boolean;
}

export interface RequestContext {
  accountId: string;
  isPlatformOperator: boolean;
  tenantId?: string;
  membershipId?: string;
  /** Cross-tenant operator session, not an employee membership. */
  platformMaintenance?: boolean;
  sudoActive?: boolean;
  sudoExpiresAt?: string;
  sessionId?: string;
  tokenType: 'account' | 'access';
  passwordResetRequired?: boolean;
  credentialVersion?: string;
  roles?: RoleBrief[];
  permissions?: string[];
  isSuperAdmin?: boolean;
  tenantPermissions?: string[];
  tenantIsSuperAdmin?: boolean;
}

export interface PublicAccount {
  id: string;
  displayName: string | null;
  avatar: string | null;
}

export interface TenantBrief {
  tenantId: string;
  name: string;
  i18n_name: Record<string, string> | null;
  slug: string;
  logo: string | null;
  region: string;
}
