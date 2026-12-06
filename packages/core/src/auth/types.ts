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
  sessionId?: string;
  tokenType: 'account' | 'access';
  passwordResetRequired?: boolean;
  credentialVersion?: string;
  roles?: RoleBrief[];
  permissions?: string[];
  isSuperAdmin?: boolean;
  /** 本租户内通过真实分配/继承角色拥有的原生权限（不含平台运营官自动提权） */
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
