import { describe, it, expect } from 'vitest';
import { normalizeAiError } from '../../src/utils/error-normalize';

describe('normalizeAiError (TC-REACT-ERR-01)', () => {
  it('场景 1：成功从 AI SDK 4 数据流分块 Part 3 中解析序列化 JSON 错误', () => {
    const streamErr = new Error(
      JSON.stringify({
        error: {
          code: 10001,
          errorCode: 'AI_PROVIDER_ERROR',
          message: '模型服务不可用',
          details: { retryAfter: 30 },
          timestamp: 1700000000000,
        },
      }),
    );

    const normalized = normalizeAiError(streamErr);
    expect(normalized.code).toBe(10001);
    expect(normalized.errorCode).toBe('AI_PROVIDER_ERROR');
    expect(normalized.message).toBe('模型服务不可用');
    expect(normalized.details).toEqual({ retryAfter: 30 });
    expect(normalized.timestamp).toBe(1700000000000);
  });

  it('场景 2：成功从 HTTP 错误响应体中解析结构', () => {
    const httpErrResponse = {
      error: {
        code: 10004,
        errorCode: 'AI_PERMISSION_DENIED',
        message: '权限不足',
        timestamp: 1700000000000,
      },
    };

    const normalized = normalizeAiError(httpErrResponse);
    expect(normalized.code).toBe(10004);
    expect(normalized.errorCode).toBe('AI_PERMISSION_DENIED');
    expect(normalized.message).toBe('权限不足');
    expect(normalized.timestamp).toBe(1700000000000);
  });

  it('场景 3：普通底层异常统一兜底为 INTERNAL_ERROR (10000)', () => {
    const genericErr = new Error('WebSocket connection closed');
    const normalized = normalizeAiError(genericErr);

    expect(normalized.code).toBe(10000);
    expect(normalized.errorCode).toBe('INTERNAL_ERROR');
    expect(normalized.message).toBe('WebSocket connection closed');
    expect(typeof normalized.timestamp).toBe('number');
  });

  it('场景 4：非标准字符串/非对象入参安全兜底为 INTERNAL_ERROR (10000)', () => {
    const strErr = '纯文本网络超时';
    const normalized = normalizeAiError(strErr);

    expect(normalized.code).toBe(10000);
    expect(normalized.errorCode).toBe('INTERNAL_ERROR');
    expect(normalized.message).toBe('纯文本网络超时');
  });

  it('场景 5：Error.message 为普通非 JSON 文本安全回退', () => {
    const plainError = new Error('Ordinary error string');
    const normalized = normalizeAiError(plainError);

    expect(normalized.code).toBe(10000);
    expect(normalized.errorCode).toBe('INTERNAL_ERROR');
    expect(normalized.message).toBe('Ordinary error string');
  });

  it('场景 6：Error.message 为合法 JSON 但不含 error 字段安全回退', () => {
    const jsonWithoutError = new Error(JSON.stringify({ other: 123 }));
    const normalized = normalizeAiError(jsonWithoutError);

    expect(normalized.code).toBe(10000);
    expect(normalized.errorCode).toBe('INTERNAL_ERROR');
  });

  it('场景 7：Error.message 包含前后缀并成功提取内嵌 JSON 字符串', () => {
    const embeddedErr = new Error('HTTP 500: {"error": {"code": 10012, "message": "buffer overflow"}}');
    const normalized = normalizeAiError(embeddedErr);

    expect(normalized.code).toBe(10012);
    expect(normalized.message).toBe('buffer overflow');

    // 无法解析的残缺内嵌 JSON
    const brokenEmbedded = new Error('Prefix {"error": not_valid_json } suffix');
    const normalizedBroken = normalizeAiError(brokenEmbedded);
    expect(normalizedBroken.code).toBe(10000);
  });

  it('场景 8：成功解析顶层包含 code 与 data 的 Part 3 错误及内嵌匹配', () => {
    // 1. JSON 直接包含顶层 code 与 data (serializeAiStreamError 格式)
    const topLevelPart3 = new Error(
      JSON.stringify({
        code: 10429,
        message: 'Rate limit exceeded',
        data: { isRetryable: true, retryAfterMs: 5000 },
      }),
    );
    const res1 = normalizeAiError(topLevelPart3);
    expect(res1.code).toBe(10429);
    expect(res1.errorCode).toBe('RATE_LIMIT_EXCEEDED');
    expect(res1.message).toBe('Rate limit exceeded');
    expect(res1.data).toEqual({ isRetryable: true, retryAfterMs: 5000 });

    // 2. 内嵌前后缀包含顶层 code 与 data
    const embeddedTopLevel = new Error('Error: {"code": 10401, "message": "Auth failed", "data": { "isRetryable": false }}');
    const res2 = normalizeAiError(embeddedTopLevel);
    expect(res2.code).toBe(10401);
    expect(res2.errorCode).toBe('MODEL_AUTH_FAILED');
    expect(res2.message).toBe('Auth failed');

    // 3. 直接扁平 HTTP 响应体 (AiExceptionFilter 输出)
    const flatHttpBody = {
      code: 10503,
      message: 'Service unavailable',
      data: { isRetryable: true, retryAfterMs: 3000 },
    };
    const res3 = normalizeAiError(flatHttpBody);
    expect(res3.code).toBe(10503);
    expect(res3.errorCode).toBe('MODEL_SERVICE_UNAVAILABLE');
    expect(res3.message).toBe('Service unavailable');
    expect(res3.data.isRetryable).toBe(true);
  });

  it('场景 9：边界与分支覆盖（未知错误码、空字段降级、内嵌匹配回退）', () => {
    // 1. JSON parsed.error 缺少 code / errorCode / message，使用 data 降级
    const jsonWithoutCode = new Error(JSON.stringify({ error: { data: { reason: 'unknown' } } }));
    const r1 = normalizeAiError(jsonWithoutCode);
    expect(r1.code).toBe(10000);
    expect(r1.errorCode).toBe('INTERNAL_ERROR');
    expect(r1.message).toBe('');
    expect(r1.data).toEqual({ reason: 'unknown' });

    // 2. JSON parsed.error 使用未知错误码
    const jsonUnknownCode = new Error(JSON.stringify({ error: { code: 99999 } }));
    const r2 = normalizeAiError(jsonUnknownCode);
    expect(r2.code).toBe(99999);
    expect(r2.errorCode).toBe('99999');

    // 3. JSON parsed 顶层缺少 message，使用未知 code
    const jsonTopLevelUnknown = new Error(JSON.stringify({ code: 88888 }));
    const r3 = normalizeAiError(jsonTopLevelUnknown);
    expect(r3.code).toBe(88888);
    expect(r3.errorCode).toBe('88888');
    expect(r3.message).toBe('');

    // 4. 正则匹配内嵌 JSON：error 缺少 code
    const regexEmbeddedNoCode = new Error('Prefix {"error": {"message": "inner err"}} suffix');
    const r4 = normalizeAiError(regexEmbeddedNoCode);
    expect(r4.code).toBe(10000);
    expect(r4.errorCode).toBe('INTERNAL_ERROR');
    expect(r4.message).toBe('inner err');

    // 5. 正则匹配内嵌 JSON：顶层 code 且未知 code，无 message
    const regexEmbeddedTopLevel = new Error('Prefix {"code": 77777} suffix');
    const r5 = normalizeAiError(regexEmbeddedTopLevel);
    expect(r5.code).toBe(77777);
    expect(r5.errorCode).toBe('77777');

    // 6. 场景 2 结构体缺少 code / message / details (使用 data) / timestamp
    const structNoCode = {
      error: {},
      data: { fallbackData: true },
    };
    const r6 = normalizeAiError(structNoCode);
    expect(r6.code).toBe(10000);
    expect(r6.errorCode).toBe('INTERNAL_ERROR');
    expect(r6.message).toBe('');
    expect(r6.data).toEqual({ fallbackData: true });

    // 7. 场景 2 结构体使用未知错误码
    const structUnknownCode = {
      error: { code: 66666 },
    };
    const r7 = normalizeAiError(structUnknownCode);
    expect(r7.code).toBe(66666);
    expect(r7.errorCode).toBe('66666');

    // 8. 场景 3 结构体使用未知错误码且缺少 message
    const flatUnknownCode = {
      code: 55555,
    };
    const r8 = normalizeAiError(flatUnknownCode);
    expect(r8.code).toBe(55555);
    expect(r8.errorCode).toBe('55555');
    expect(r8.message).toBe('');

    // 9. 正则匹配结果解析为 null 或非 object
    const regexInvalidParsed = new Error('Prefix [1, 2, 3] suffix');
    const r9 = normalizeAiError(regexInvalidParsed);
    expect(r9.code).toBe(10000);
  });
});


