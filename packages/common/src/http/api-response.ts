/**
 * 前后端标准通信协议与响应数据契约
 */

/** 基础统一 API 响应包装 */
export interface ApiResponse<T = unknown> {
  code: string | number;
  message: string;
  data: T;
  timestamp?: number;
}

/** 分页请求参数标准契约 */
export interface PaginationQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/** 分页响应结果标准契约 */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages?: number;
}

/** 结构化 API 错误响应体（支持 i18n 错误定位） */
export interface ApiError {
  code: string;
  message: string;
  status?: number;
  /** i18n 查找 key（前端优先用它本地化错误消息） */
  i18nKey?: string;
  /** i18n 动态插值参数 */
  i18nParams?: Record<string, string | number>;
  /** 字段级校验错误详情 */
  fieldErrors?: Record<string, string[]>;
  /** 业务附加载荷 */
  extra?: Record<string, unknown>;
}

/** 基础用户账号概要 */
export interface AccountBrief {
  id: string;
  phone?: string | null;
  email?: string | null;
  displayName: string | null;
  avatar: string | null;
  isPlatformAdmin?: boolean;
}

/** 租户简要信息 */
export interface TenantBrief {
  tenantId: string;
  name: string;
  slug: string;
  logo: string | null;
  region?: string;
  i18n_name?: Record<string, string> | null;
}

/** 登录成功结果 */
export interface LoginSuccess {
  mfaRequired: false;
  accountToken: string;
  account: AccountBrief;
  passwordResetRequired?: boolean;
  tenants: TenantBrief[];
}

/** 密码通过但需 TOTP 二次校验 */
export interface LoginMfaChallenge {
  mfaRequired: true;
  mfaToken: string;
}

/** 登录统一联合结果 */
export type LoginResult = LoginSuccess | LoginMfaChallenge;
