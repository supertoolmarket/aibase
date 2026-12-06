
export interface ApiResponse<T = unknown> {
  code: string | number;
  message: string;
  data: T;
  timestamp?: number;
}

export interface PaginationQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages?: number;
}

export interface ApiError {
  code: string;
  message: string;
  status?: number;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  fieldErrors?: Record<string, string[]>;
  extra?: Record<string, unknown>;
}

export interface AccountBrief {
  id: string;
  phone?: string | null;
  email?: string | null;
  displayName: string | null;
  avatar: string | null;
  isPlatformAdmin?: boolean;
}

export interface TenantBrief {
  tenantId: string;
  name: string;
  slug: string;
  logo: string | null;
  region?: string;
  i18n_name?: Record<string, string> | null;
}

export interface LoginSuccess {
  mfaRequired: false;
  accountToken: string;
  account: AccountBrief;
  passwordResetRequired?: boolean;
  tenants: TenantBrief[];
}

export interface LoginMfaChallenge {
  mfaRequired: true;
  mfaToken: string;
}

export type LoginResult = LoginSuccess | LoginMfaChallenge;
