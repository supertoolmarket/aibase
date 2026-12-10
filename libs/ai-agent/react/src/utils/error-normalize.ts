import { ErrorCode, type AiErrorPayload } from '@supertoolmarket/ai-agent-core';

export interface NormalizedErrorResult {
  code: number;
  errorCode: string;
  message: string;
  data?: any;
  details?: any;
  timestamp: number;
}

/**
 * 前端统一错误归一化提取工具
 * 支持四大路径：
 * 1. HTTP 响应体 JSON: { code, message, data }
 * 2. 流式 Part 3 错误字符串反序列化: 3:"{...}"\n
 * 3. 续步/断点错误分块
 * 4. 快照恢复对象中的历史 error
 */
export function normalizeAiError(err: unknown): NormalizedErrorResult {
  if (err && typeof err === 'object') {
    // 场景 1：流式分块 Part 3 传回的 JSON 序列化字符串
    if ('message' in err && typeof (err as any).message === 'string') {
      const rawMessage = (err as any).message;
      try {
        const parsed = JSON.parse(rawMessage);
        if (parsed && typeof parsed === 'object') {
          if (parsed.error && typeof parsed.error === 'object') {
            const errObj = parsed.error;
            const code = typeof errObj.code === 'number' ? errObj.code : ErrorCode.INTERNAL_ERROR;
            return {
              code,
              errorCode: errObj.errorCode || ErrorCode[code] || String(code),
              message: errObj.message || '',
              data: errObj.details ?? errObj.data ?? parsed.data,
              details: errObj.details ?? errObj.data ?? parsed.data,
              timestamp: errObj.timestamp || Date.now(),
            };
          }
          if (typeof parsed.code === 'number') {
            const code = parsed.code;
            return {
              code,
              errorCode: ErrorCode[code] || String(code),
              message: parsed.message || '',
              data: parsed.data,
              details: parsed.data,
              timestamp: Date.now(),
            };
          }
        }
      } catch {
        const match = rawMessage.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            const parsed = JSON.parse(match[0]);
            if (parsed && typeof parsed === 'object') {
              if (parsed.error && typeof parsed.error === 'object') {
                const errObj = parsed.error;
                const code = typeof errObj.code === 'number' ? errObj.code : ErrorCode.INTERNAL_ERROR;
                return {
                  code,
                  errorCode: errObj.errorCode || ErrorCode[code] || String(code),
                  message: errObj.message || '',
                  data: errObj.details ?? errObj.data ?? parsed.data,
                  details: errObj.details ?? errObj.data ?? parsed.data,
                  timestamp: errObj.timestamp || Date.now(),
                };
              }
              if (typeof parsed.code === 'number') {
                const code = parsed.code;
                const details = parsed.details ?? parsed.data;
                return {
                  code,
                  errorCode: ErrorCode[code] || String(code),
                  message: parsed.message || '',
                  data: details,
                  details: details,
                  timestamp: Date.now(),
                };
              }
            }
          } catch {
            // ignore
          }
        }
      }
    }

    // 场景 2：包含嵌套 error 的结构体
    if ('error' in err && typeof (err as any).error === 'object' && (err as any).error !== null) {
      const errObj = (err as any).error;
      const code = typeof errObj.code === 'number' ? errObj.code : ErrorCode.INTERNAL_ERROR;
      const details = errObj.details ?? errObj.data ?? (err as any).details ?? (err as any).data;
      return {
        code,
        errorCode: errObj.errorCode || ErrorCode[code] || String(code),
        message: errObj.message || '',
        data: details,
        details: details,
        timestamp: errObj.timestamp || Date.now(),
      };
    }

    // 场景 3：直接扁平包含 code 与 details/data 的结构体 (如 HTTP 响应体或 BusinessException)
    if (typeof (err as any).code === 'number') {
      const code = (err as any).code;
      const details = (err as any).details ?? (err as any).data;
      return {
        code,
        errorCode: ErrorCode[code] || String(code),
        message: (err as any).message || '',
        data: details,
        details: details,
        timestamp: Date.now(),
      };
    }
  }

  const defaultCode = ErrorCode.INTERNAL_ERROR;
  return {
    code: defaultCode,
    errorCode: ErrorCode[defaultCode],
    message: (err as Error)?.message || String(err),
    timestamp: Date.now(),
  };
}
