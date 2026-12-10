import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ErrorCode } from '../../src/enums/error-code';
import { BusinessException } from '../../src/exceptions/business-exception';
import { formatAiErrorPayload, formatAiErrorPayloadString } from '../../src/exceptions/error-payload';

describe('formatAiErrorPayload Consistency (Fake Timers) (TC-CORE-ERR-02)', () => {
  const FIXED_TIMESTAMP = 1700000000000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIMESTAMP);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('处理 BusinessException 时输出结构同构、时间戳稳定且数字码与名称严格一致', () => {
    const ex = new BusinessException(ErrorCode.AI_PROVIDER_ERROR, '模型超时', { provider: 'openai' });
    const payload = formatAiErrorPayload(ex);

    expect(payload.error.code).toBe(ErrorCode.AI_PROVIDER_ERROR); // 10001
    expect(payload.error.errorCode).toBe('AI_PROVIDER_ERROR');    // ErrorCode[10001]
    expect(payload.error.message).toBe('模型超时');
    expect(payload.error.details).toEqual({ provider: 'openai' });
    expect(payload.error.timestamp).toBe(FIXED_TIMESTAMP);

    // JSON 字符串序列化验证 (消除跨毫秒抖动)
    const jsonStr = formatAiErrorPayloadString(ex);
    expect(JSON.parse(jsonStr)).toEqual(payload);
  });

  it('处理未在枚举中注册的未知错误码时回退至字符串转换', () => {
    const ex = new BusinessException(99999 as any, '未注册码');
    const payload = formatAiErrorPayload(ex);
    expect(payload.error.code).toBe(99999);
    expect(payload.error.errorCode).toBe('99999');
    expect(payload.error.message).toBe('未注册码');
  });

  it('普通原生 Error 兜底时必须返回 INTERNAL_ERROR (10000)，数字码与名称严禁脱节', () => {
    const normalErr = new Error('底层网络重置');
    const payload = formatAiErrorPayload(normalErr);

    expect(payload.error.code).toBe(ErrorCode.INTERNAL_ERROR); // 10000
    expect(payload.error.errorCode).toBe('INTERNAL_ERROR');     // ErrorCode[10000]
    expect(payload.error.errorCode).toBe(ErrorCode[ErrorCode.INTERNAL_ERROR]);
    expect(payload.error.message).toBe('底层网络重置');
    expect(payload.error.timestamp).toBe(FIXED_TIMESTAMP);
  });

  it('错误消息为空字符串时自动兜底为 未知内部错误', () => {
    const emptyErr = new Error('');
    const payload = formatAiErrorPayload(emptyErr);
    expect(payload.error.message).toBe('未知内部错误');
  });

  it('非 Error 异常（字符串/未知对象/undefined）兜底测试', () => {
    const payloadStr = formatAiErrorPayload('未知网络故障');
    expect(payloadStr.error.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(payloadStr.error.errorCode).toBe('INTERNAL_ERROR');
    expect(payloadStr.error.message).toBe('未知网络故障');
    expect(payloadStr.error.timestamp).toBe(FIXED_TIMESTAMP);

    const payloadUndefined = formatAiErrorPayload(undefined);
    expect(payloadUndefined.error.message).toBe('undefined');
  });

  it('入参为标准化 AiErrorPayload 结构体时直接保留业务属性与数据', () => {
    const payloadStruct = formatAiErrorPayload({
      code: 10429,
      message: 'Too many requests',
      data: { isRetryable: true },
    });
    expect(payloadStruct.code).toBe(10429);
    expect(payloadStruct.message).toBe('Too many requests');
    expect(payloadStruct.data).toEqual({ isRetryable: true });
    expect(payloadStruct.error.errorCode).toBe('RATE_LIMIT_EXCEEDED');

    // 包含既有 error 对象分支
    const payloadWithExistingError = formatAiErrorPayload({
      code: 10401,
      message: 'Auth fail',
      error: { code: 10401, errorCode: 'MODEL_AUTH_FAILED', message: 'Auth fail', timestamp: 12345 },
    });
    expect(payloadWithExistingError.error.timestamp).toBe(12345);

    // 非数值 code 与非字符串 message 降级分支
    const fallbackStruct = formatAiErrorPayload({
      code: 'not-number' as any,
      message: 12345 as any,
    });
    expect(fallbackStruct.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(fallbackStruct.message).toBe('未知内部错误');

    // 数值 code 但缺失 message
    const noMsgStruct = formatAiErrorPayload({
      code: 10001,
      message: undefined as any,
    });
    expect(noMsgStruct.message).toBe('未知内部错误');

    // 未在枚举中的数值 code
    const unknownCodeStruct = formatAiErrorPayload({
      code: 99999,
      message: '未知错误',
    });
    expect(unknownCodeStruct.error.errorCode).toBe('99999');
  });
});
