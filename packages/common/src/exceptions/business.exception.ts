export const IS_BUSINESS_EXCEPTION = Symbol.for('@stm/admin:IS_BUSINESS_EXCEPTION');

/** 标准错误码 → HTTP 状态映射（下沉自原 error-codes.ts 与 api_response_code.ts） */
export const DEFAULT_ERROR_CODE_HTTP_STATUS: Record<string, number> = {
  // 401 Unauthorized
  AUTH_REQUIRED: 401,
  AUTH_TOKEN_EXPIRED: 401,
  AUTH_TOKEN_INVALID: 401,
  AUTH_CREDENTIALS_INVALID: 401,
  UNAUTHORIZED: 401,

  // 403 Forbidden
  PERM_DENIED: 403,
  PERM_INSUFFICIENT_ROLE: 403,
  PERM_TENANT_MISMATCH: 403,
  PERM_RLS_DENIED: 403,
  PERM_BREAK_GLASS_REQUIRED: 403,
  PERM_SUDO_REQUIRED: 403,
  AUTH_REGISTER_DISABLED: 403,
  FORBIDDEN: 403,

  // 404 Not Found
  RESOURCE_NOT_FOUND: 404,
  TENANT_NOT_FOUND: 404,
  USER_NOT_FOUND: 404,
  NOT_FOUND: 404,

  // 409 Conflict
  RESOURCE_ALREADY_EXISTS: 409,
  CONFLICT: 409,
  INVALID_STATE: 409,
  CONCURRENT_MODIFICATION: 409,
  BREAK_GLASS_ALREADY_ACTIVE: 409,
  SUDO_REQUEST_PENDING: 409,

  // 422 Unprocessable Entity
  VALIDATION_ERROR: 422,
  BUSINESS_ERROR: 422,

  // 429 Too Many Requests
  RATE_LIMITED: 429,
  TOO_MANY_REQUESTS: 429,

  // 400 Bad Request
  BAD_REQUEST: 400,
  INVALID_INPUT: 400,
  STORAGE_NOT_CONFIGURED: 400,
};

export interface BusinessExceptionOptions {
  httpStatus?: number;
  subCode?: string;
  i18nKey?: string;
  i18nParams?: Record<string, unknown>;
  details?: string;
  fieldErrors?: Record<string, string[]>;
  extra?: Record<string, unknown>;
}

export class BusinessException extends Error {
  /** 稳定全局跨包标记 */
  readonly [IS_BUSINESS_EXCEPTION] = true;
  readonly isBusinessException = true;
  public readonly httpStatus?: number;
  public readonly subCode?: string;
  public readonly i18nKey?: string;
  public readonly i18nParams?: Record<string, unknown>;
  public readonly details?: string;
  public readonly fieldErrors?: Record<string, string[]>;
  public readonly extra?: Record<string, unknown>;

  constructor(
    public readonly code: string,
    message: string,
    optionsOrHttpStatus?: number | BusinessExceptionOptions,
    details?: string,
    fieldErrors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'BusinessException';

    if (typeof optionsOrHttpStatus === 'number') {
      this.httpStatus = optionsOrHttpStatus;
      this.details = details;
      this.fieldErrors = fieldErrors;
    } else if (typeof optionsOrHttpStatus === 'object' && optionsOrHttpStatus !== null) {
      this.httpStatus = optionsOrHttpStatus.httpStatus;
      this.subCode = optionsOrHttpStatus.subCode;
      this.i18nKey = optionsOrHttpStatus.i18nKey;
      this.i18nParams = optionsOrHttpStatus.i18nParams;
      this.details = optionsOrHttpStatus.details ?? details;
      this.fieldErrors = optionsOrHttpStatus.fieldErrors ?? fieldErrors;
      this.extra = optionsOrHttpStatus.extra;
    }

    Object.setPrototypeOf(this, new.target.prototype);
  }

  /**
   * 获取 HTTP 状态码：
   * 优先使用显式指定的 httpStatus，缺失时自动查表匹配；未命中则兜底 400。
   */
  getHttpStatus(): number {
    return this.httpStatus ?? DEFAULT_ERROR_CODE_HTTP_STATUS[this.code] ?? 400;
  }
}

/**
 * 标准业务阻断异常类：继承自统一的 BusinessException，
 * 携带标准错误码 STORAGE_NOT_CONFIGURED，由 getHttpStatus() 自动推导为 HTTP 400，
 * 配合 isBusinessException 类型守卫，杜绝 HTTP 500 内部错误。
 */
export class StorageNotConfiguredException extends BusinessException {
  constructor(message = '系统未启用对象存储插件 (@stm/admin-plugin-storage)，无法处理文件上传、下载与附件操作') {
    super('STORAGE_NOT_CONFIGURED', message, 400);
    this.name = 'StorageNotConfiguredException';
  }
}

/**
 * 跨包跨格式鲁棒类型守卫：
 * 综合检验稳定标识符、错误码与状态码提取函数，杜绝跨 Bundle 伪造对象导致运行时崩溃或 500 退化。
 */
export function isBusinessException(error: unknown): error is BusinessException {
  if (!error || typeof error !== 'object') return false;
  const err = error as any;
  const hasMarker =
    err[IS_BUSINESS_EXCEPTION] === true ||
    err.isBusinessException === true ||
    error instanceof BusinessException;
  return Boolean(
    hasMarker &&
    typeof err.code === 'string' &&
    typeof err.getHttpStatus === 'function',
  );
}
