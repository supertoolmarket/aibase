import { describe, it, expect } from 'vitest';
import {
  InvalidToolArgumentsError,
  JSONParseError,
  NoObjectGeneratedError,
  NoSuchToolError,
  ToolCallRepairError,
  TypeValidationError,
} from 'ai';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { normalizeProviderError } from '../../src/utils/normalize-provider-error';

describe('normalizeProviderError (TC-NEST-ERR-01)', () => {
  it('正确归一化 BusinessException (含缺省与自定义 i18n 消息与 details)', () => {
    // 1. 标准 BusinessException 无附加 details
    const be1 = new BusinessException(ErrorCode.RATE_LIMIT_EXCEEDED, '');
    const res1 = normalizeProviderError(be1, 'zh');
    expect(res1.code).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);
    expect((res1.data as any)?.isRetryable).toBe(true);
    expect((res1.data as any)?.retryAfterMs).toBe(5000);
    expect(res1.message).toContain('模型当前访问频率超限');

    // 2. 携带英语 lang 与自定义 details
    const be2 = new BusinessException(ErrorCode.MODEL_AUTH_FAILED, 'Custom auth error', {
      isRetryable: true,
      retryAfterMs: 1234,
      tenantId: 't-1',
    });
    const res2 = normalizeProviderError(be2, 'en');
    expect(res2.code).toBe(ErrorCode.MODEL_AUTH_FAILED);
    expect(res2.message).toBe('Custom auth error');
    expect((res2.data as any)?.isRetryable).toBe(true);
    expect((res2.data as any)?.retryAfterMs).toBe(1234);
    expect((res2.data as any)?.tenantId).toBe('t-1');

    // 3. 日语 lang
    const be3 = new BusinessException(ErrorCode.MODEL_SERVICE_UNAVAILABLE, '');
    const res3 = normalizeProviderError(be3, 'ja');
    expect(res3.message).toContain('AIサービスは一時的に利用できません');

    // 4. 未收录在 ERROR_I18N_MAP 的自定义业务异常
    const beCustom = new BusinessException(99999 as any, 'Custom non-mapped error');
    const resCustom = normalizeProviderError(beCustom, 'zh');
    expect(resCustom.code).toBe(99999);
    expect(resCustom.message).toBe('Custom non-mapped error');
    expect((resCustom.data as any)?.isRetryable).toBe(false);

    // 5. 空 message 的标准异常回退到 i18n 定义
    const beEmptyMsg = new BusinessException(ErrorCode.AI_REQUEST_TIMEOUT, '');
    const resEmptyMsg = normalizeProviderError(beEmptyMsg, 'zh');
    expect(resEmptyMsg.message).toBe('请求时效超期或时间戳无效');
  });

  it('解构各 HTTP 状态码与原生异常特征为同构结构', () => {
    // 429
    const err429 = { status: 429, message: 'Too many requests' };
    expect(normalizeProviderError(err429).code).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);

    // response.data.message 回退
    const errRespData = { response: { status: 400, data: { message: 'rate_limit hit' } } };
    expect(normalizeProviderError(errRespData).code).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);

    // rate-limit 正则匹配
    const errRateLimitRegex = { statusCode: 400, message: 'Error: rate_limit exceeded' };
    expect(normalizeProviderError(errRateLimitRegex).code).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);

    // 503 / 502 / bad gateway
    const err503 = { response: { status: 503 } };
    expect(normalizeProviderError(err503).code).toBe(ErrorCode.MODEL_SERVICE_UNAVAILABLE);
    const errBadGateway = new Error('Bad Gateway from proxy');
    expect(normalizeProviderError(errBadGateway).code).toBe(ErrorCode.MODEL_SERVICE_UNAVAILABLE);

    // 504 / timeout
    const err504 = { status: 504 };
    expect(normalizeProviderError(err504).code).toBe(ErrorCode.MODEL_GATEWAY_TIMEOUT);
    const errTimeout = new Error('request timed out');
    expect(normalizeProviderError(errTimeout).code).toBe(ErrorCode.MODEL_GATEWAY_TIMEOUT);

    // 401 / unauthorized
    const err401 = { statusCode: 401 };
    expect(normalizeProviderError(err401).code).toBe(ErrorCode.MODEL_AUTH_FAILED);
    const errInvalidKey = new Error('invalid api key provided');
    expect(normalizeProviderError(errInvalidKey).code).toBe(ErrorCode.MODEL_AUTH_FAILED);

    // 408
    const err408 = { status: 408 };
    expect(normalizeProviderError(err408).code).toBe(ErrorCode.AI_REQUEST_TIMEOUT);

    // 403 / quota
    const err403 = { status: 403 };
    expect(normalizeProviderError(err403).code).toBe(ErrorCode.AI_QUOTA_EXCEEDED);
    const errQuota = new Error('insufficient quota for user');
    expect(normalizeProviderError(errQuota).code).toBe(ErrorCode.AI_QUOTA_EXCEEDED);

    // context length
    const errContext = new Error('maximum context length is 128000 tokens');
    expect(normalizeProviderError(errContext).code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED);

    // capability mismatch
    const errCap = new Error('model does not support vision capabilities');
    expect(normalizeProviderError(errCap).code).toBe(ErrorCode.MODEL_CAPABILITY_MISMATCH);
  });

  it('处理字符串异常与兜底内部错误', () => {
    const resStr = normalizeProviderError('Simple string error message');
    expect(resStr.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(resStr.message).toBe('Simple string error message');

    const resEmpty = normalizeProviderError(null);
    expect(resEmpty.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(resEmpty.message).toBe('未知内部错误');
  });

  it('拆包 AI SDK ToolExecutionError 等嵌套 cause 中的 BusinessException 并保留原始业务码', () => {
    const wrapped = new Error('Error executing tool todo_query', {
      cause: new BusinessException(ErrorCode.AI_PERMISSION_DENIED, 'Forbidden tool call'),
    });
    const normalized = normalizeProviderError(wrapped);
    expect(normalized.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
    expect(normalized.message).toBe('Forbidden tool call');
  });

  it('UT-M07-ERR-01: 通过 .isInstance() 精确映射 AI SDK 工具与结构化异常族并输出三语摘要与脱敏诊断', () => {
    const noTool = new NoSuchToolError({ toolName: 'ghost_tool', availableTools: ['todo_query'] });
    const rNoTool = normalizeProviderError(noTool, 'zh');
    expect(rNoTool.code).toBe(ErrorCode.AI_TOOL_NOT_FOUND);
    expect((rNoTool.data as any)?.statusCode).toBe(404);
    expect((rNoTool.data as any)?.toolName).toBe('ghost_tool');
    expect(rNoTool.message).toContain('未注册');

    const invalidArgs = new InvalidToolArgumentsError({
      toolName: 'search_logs',
      toolArgs: '{"limit":"bad"}',
      cause: new Error('limit must be integer'),
    });
    const rInvalid = normalizeProviderError(invalidArgs, 'en');
    expect(rInvalid.code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);
    expect((rInvalid.data as any)?.statusCode).toBe(400);
    expect((rInvalid.data as any)?.toolName).toBe('search_logs');
    expect(rInvalid.message).toContain('Tool invocation arguments failed');

    const repairFromNoTool = new ToolCallRepairError({
      originalError: new NoSuchToolError({ toolName: 'ghost_tool' }),
      cause: new Error('repair failed'),
    });
    expect(normalizeProviderError(repairFromNoTool, 'ja').code).toBe(ErrorCode.AI_TOOL_NOT_FOUND);

    const repairFromInvalid = new ToolCallRepairError({
      originalError: invalidArgs,
      cause: new Error('repair failed'),
    });
    expect(normalizeProviderError(repairFromInvalid, 'ja').code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);

    const secretBlob = 'SECRET_PAYLOAD_'.repeat(30);
    const noObj = new NoObjectGeneratedError({
      message: 'No object generated',
      cause: new JSONParseError({ text: secretBlob, cause: new Error('Unexpected token') }),
      text: secretBlob,
      response: { id: 'r1', timestamp: new Date(), modelId: 'gpt-4o' },
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
      finishReason: 'stop',
    });
    const rStructZh = normalizeProviderError(noObj, 'zh');
    const rStructEn = normalizeProviderError(noObj, 'en');
    const rStructJa = normalizeProviderError(noObj, 'ja');
    expect(rStructZh.code).toBe(ErrorCode.AI_STRUCTURED_OUTPUT_FAILED);
    expect((rStructZh.data as any)?.statusCode).toBe(422);
    expect(rStructZh.message).toContain('结构化输出');
    expect(rStructEn.message).toContain('Structured output');
    expect(rStructJa.message).toContain('構造化出力');
    expect(rStructZh.message).not.toContain('SECRET_PAYLOAD_');

    expect(
      normalizeProviderError(new TypeValidationError({ value: {}, cause: new Error('bad') })).code,
    ).toBe(ErrorCode.AI_STRUCTURED_OUTPUT_FAILED);

    // 不覆盖已有 BusinessException
    const protocolEx = new BusinessException(ErrorCode.AI_PROTOCOL_VIOLATION, 'raw protocol err');
    expect(normalizeProviderError(protocolEx, 'zh').code).toBe(ErrorCode.AI_PROTOCOL_VIOLATION);
    const ctxEx = new BusinessException(ErrorCode.CONTEXT_LENGTH_EXCEEDED, 'too long');
    expect(normalizeProviderError(ctxEx, 'zh').code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED);
  });

  it('补充覆盖边界分支：null/非对象/ToolCallRepairError无orig/JSONParseError/超长诊断截断/非标准语言回退', () => {
    // 1. null / undefined / 纯字符串输入
    expect(normalizeProviderError(null).code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(normalizeProviderError(undefined).code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(normalizeProviderError('raw failure string').code).toBe(ErrorCode.INTERNAL_ERROR);

    // 2. ToolCallRepairError 无 originalError
    const repairNoOrig = new ToolCallRepairError({
      originalError: undefined as any,
      cause: new Error('repair failed'),
    });
    expect(normalizeProviderError(repairNoOrig).code).toBe(ErrorCode.AI_TOOL_VALIDATION_FAILED);

    // 3. 直接捕获 JSONParseError
    const jsonErr = new JSONParseError({ text: 'bad json', cause: new Error('parse error') });
    expect(normalizeProviderError(jsonErr).code).toBe(ErrorCode.AI_STRUCTURED_OUTPUT_FAILED);

    // 4. 超长 diagnostic 截断 (>220 字符) 与 空白 diagnostic 丢弃
    const longErr = new NoSuchToolError({ toolName: 'toolX', message: 'x'.repeat(300) });
    const longRes = normalizeProviderError(longErr);
    expect((longRes.data as any)?.diagnostic).toBeDefined();
    expect(((longRes.data as any)?.diagnostic as string).length).toBeLessThanOrEqual(220);

    const blankErr = new NoSuchToolError({ toolName: 'toolBlank' });
    (blankErr as any).message = '    ';
    expect((normalizeProviderError(blankErr).data as any)?.diagnostic).toBeUndefined();

    // 5. 语言回退 (非 zh/en/ja 默认回退 zh-CN)
    const resLangFallback = normalizeProviderError(new BusinessException(ErrorCode.RATE_LIMIT_EXCEEDED, ''), 'fr');
    expect(resLangFallback.message).toContain('模型当前访问频率超限');

    // 6. 普通 400 状态码兜底
    const gen400 = { statusCode: 400, message: 'Bad param input' };
    expect(normalizeProviderError(gen400).code).toBe(ErrorCode.INTERNAL_ERROR);
  });
});
