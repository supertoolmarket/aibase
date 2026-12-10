import { ErrorCode } from '../enums/error-code';
import { isAiBusinessException } from './business-exception';

/**
 * 跨端同构业务错误结构契约
 * 统一 HTTP 响应体、流式 Part 3 与失败快照数据载荷
 */
export interface AiErrorPayload<T = Record<string, unknown>> {
  readonly code: number | ErrorCode;
  readonly message: string;
  readonly data?: T;
  /** 向后兼容原有嵌套 error 属性 */
  readonly error?: {
    code: number;
    errorCode: string;
    message: string;
    details?: unknown;
    timestamp: number;
  };
}

/**
 * 包含完整向后兼容嵌套 error 结构的格式化载荷
 */
export interface FormattedAiErrorPayload<T = Record<string, unknown>> extends AiErrorPayload<T> {
  readonly error: {
    code: number;
    errorCode: string;
    message: string;
    details?: unknown;
    timestamp: number;
  };
}

/**
 * 统一构造标准结构化错误对象 (向后兼容旧版调用与测试)
 */
export function formatAiErrorPayload(err: unknown): FormattedAiErrorPayload {
  if (isAiBusinessException(err)) {
    const code = err.code;
    const message = err.message;
    const details = err.details;
    return {
      code,
      message,
      data: (details && typeof details === 'object' ? details : undefined) as Record<string, unknown> | undefined,
      error: {
        code,
        errorCode: ErrorCode[code] || String(code),
        message,
        details,
        timestamp: Date.now(),
      },
    };
  }

  // 若入参已经是标准化 AiErrorPayload 结构体，直接保留业务属性
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const rawCode = (err as any).code;
    const code = typeof rawCode === 'number' ? rawCode : ErrorCode.INTERNAL_ERROR;
    const message = typeof (err as any).message === 'string' ? (err as any).message : '未知内部错误';
    const data = (err as any).data ?? (err as any).details;
    return {
      code,
      message,
      data: (data && typeof data === 'object' ? data : undefined) as Record<string, unknown> | undefined,
      error: (err as any).error || {
        code,
        errorCode: ErrorCode[code] || String(code),
        message,
        details: data,
        timestamp: Date.now(),
      },
    };
  }

  const defaultCode = ErrorCode.INTERNAL_ERROR;
  const message = err instanceof Error ? err.message : String(err);
  return {
    code: defaultCode,
    message: message || '未知内部错误',
    error: {
      code: defaultCode,
      errorCode: ErrorCode[defaultCode],
      message: message || '未知内部错误',
      timestamp: Date.now(),
    },
  };
}

/**
 * 统一格式化为 JSON 字符串 (供 AI SDK 4 getErrorMessage 及 formatDataStreamPart 使用)
 */
export function formatAiErrorPayloadString(err: unknown): string {
  return JSON.stringify(formatAiErrorPayload(err));
}

/**
 * 序列化 AiErrorPayload 为符合 AI SDK 4 Stream Protocol 的标准 JSON 字符串
 */
export function serializeAiStreamError(payload: AiErrorPayload): string {
  const result: Record<string, unknown> = {
    code: payload.code,
    message: payload.message,
    ...(payload.data !== undefined ? { data: payload.data } : {}),
    ...(payload.error !== undefined ? { error: payload.error } : {}),
  };
  return JSON.stringify(result);
}

/**
 * 反序列化流中 Error Part 3 字符串或 JSON 对象为 AiErrorPayload
 */
export function deserializeAiStreamError<T = Record<string, unknown>>(raw: string): AiErrorPayload<T> {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      code: ErrorCode.INTERNAL_ERROR,
      message: raw || '未知内部错误',
    };
  }

  if (parsed && typeof parsed === 'object') {
    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error;
      const code = typeof errObj.code === 'number' ? errObj.code : ErrorCode.INTERNAL_ERROR;
      const message = typeof errObj.message === 'string' ? errObj.message : '';
      const data = (errObj.details !== undefined ? errObj.details : parsed.data) as T;
      return {
        code,
        message,
        data,
        error: errObj,
      };
    }
    const code = typeof parsed.code === 'number' ? parsed.code : ErrorCode.INTERNAL_ERROR;
    const message = typeof parsed.message === 'string' ? parsed.message : '';
    return {
      code,
      message,
      data: parsed.data as T,
    };
  }

  return {
    code: ErrorCode.INTERNAL_ERROR,
    message: String(raw),
  };
}
