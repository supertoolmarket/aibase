import { describe, it, expect } from 'vitest';
import { ErrorCode } from '../../src/enums/error-code';
import {
  AiErrorPayload,
  serializeAiStreamError,
  deserializeAiStreamError,
} from '../../src/exceptions/error-payload';

describe('TC-CORE-ERR-01 & TC-CORE-ERR-02: AiErrorPayload Contract & Serialization', () => {
  it('TC-CORE-ERR-01: 统一错误契约 AiErrorPayload 包含 code, message, data 并支持强类型断言', () => {
    const payload: AiErrorPayload<{ isRetryable: boolean; retryAfterMs: number }> = {
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: '模型访问频率超限',
      data: {
        isRetryable: true,
        retryAfterMs: 5000,
      },
    };

    expect(payload.code).toBe(10429);
    expect(payload.message).toBe('模型访问频率超限');
    expect(payload.data?.isRetryable).toBe(true);
    expect(payload.data?.retryAfterMs).toBe(5000);
  });

  it('TC-CORE-ERR-02: 跨端同构序列化为 AI SDK 4 Part 3 字符串并反序列化 100% 还原', () => {
    const original: AiErrorPayload<{ isRetryable: boolean; retryAfterMs: number }> = {
      code: ErrorCode.RATE_LIMIT_EXCEEDED,
      message: '模型访问频率超限',
      data: {
        isRetryable: true,
        retryAfterMs: 5000,
      },
    };

    const serialized = serializeAiStreamError(original);
    // 必须是可反序列化的有效 JSON 字符串，且无 [object Object] 污染
    expect(typeof serialized).toBe('string');
    expect(serialized).not.toContain('[object Object]');
    expect(serialized).toContain('"code":10429');

    const deserialized = deserializeAiStreamError<{ isRetryable: boolean; retryAfterMs: number }>(serialized);
    expect(deserialized.code).toBe(original.code);
    expect(deserialized.message).toBe(original.message);
    expect(deserialized.data).toEqual(original.data);
  });

  it('TC-CORE-ERR-02 边界: deserializeAiStreamError 兼容向后嵌套 error 结构与未知异常兜底', () => {
    const legacyRaw = JSON.stringify({
      error: {
        code: 10401,
        message: '凭据无效',
        details: { isRetryable: false },
      },
    });

    const parsedLegacy = deserializeAiStreamError(legacyRaw);
    expect(parsedLegacy.code).toBe(10401);
    expect(parsedLegacy.message).toBe('凭据无效');
    expect(parsedLegacy.data).toEqual({ isRetryable: false });

    // 非 JSON 格式兜底
    const fallback = deserializeAiStreamError('网络中断');
    expect(fallback.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(fallback.message).toBe('网络中断');

    // 空字符串非 JSON 格式兜底
    const emptyFallback = deserializeAiStreamError('');
    expect(emptyFallback.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(emptyFallback.message).toBe('未知内部错误');

    // 解析为基础类型（非对象）兜底
    const primitiveFallback = deserializeAiStreamError('123');
    expect(primitiveFallback.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(primitiveFallback.message).toBe('123');

    // 缺少 code 与 message 的默认推导
    const emptyObjFallback = deserializeAiStreamError('{}');
    expect(emptyObjFallback.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(emptyObjFallback.message).toBe('');

    const emptyErrorObjFallback = deserializeAiStreamError('{"error":{}}');
    expect(emptyErrorObjFallback.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(emptyErrorObjFallback.message).toBe('');

    const errorDetailsFallback = deserializeAiStreamError(JSON.stringify({ error: { code: 10001 }, data: { isRetryable: true } }));
    expect(errorDetailsFallback.data).toEqual({ isRetryable: true });

    // 无 data 序列化
    const noDataSerialized = serializeAiStreamError({ code: 10000, message: '内部错误' });
    expect(noDataSerialized).toBe('{"code":10000,"message":"内部错误"}');

    // 显式包含 error 对象的序列化
    const withErrorSerialized = serializeAiStreamError({
      code: 10000,
      message: '内部错误',
      error: { code: 10000, errorCode: 'INTERNAL_ERROR', message: '内部错误', timestamp: 123 },
    });
    expect(withErrorSerialized).toContain('"error":');
  });
});
