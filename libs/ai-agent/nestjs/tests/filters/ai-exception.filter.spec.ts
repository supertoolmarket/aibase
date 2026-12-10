import { describe, it, expect, vi } from 'vitest';
import { ArgumentsHost, HttpStatus } from '@nestjs/common';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter, ERROR_CODE_TO_HTTP_STATUS_MAP } from '../../src/filters/ai-exception.filter';

describe('ERROR_CODE_TO_HTTP_STATUS_MAP (TC-NEST-FILTER-01)', () => {
  it('全量 ErrorCode 均有明确定义的 HttpStatus 映射', () => {
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.SUCCESS]).toBe(HttpStatus.OK);
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.INTERNAL_ERROR]).toBe(HttpStatus.INTERNAL_SERVER_ERROR); // 500
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_PROVIDER_ERROR]).toBe(HttpStatus.BAD_GATEWAY);          // 502
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_TOOL_NOT_FOUND]).toBe(HttpStatus.NOT_FOUND);            // 404
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_TOOL_VALIDATION_FAILED]).toBe(HttpStatus.BAD_REQUEST);  // 400
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_PERMISSION_DENIED]).toBe(HttpStatus.FORBIDDEN);         // 403
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED]).toBe(HttpStatus.PRECONDITION_REQUIRED); // 428
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_HUMAN_ONLY_ACTION]).toBe(HttpStatus.FORBIDDEN);         // 403
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_QUOTA_EXCEEDED]).toBe(HttpStatus.TOO_MANY_REQUESTS);    // 429
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_RATE_LIMITED]).toBe(HttpStatus.TOO_MANY_REQUESTS);      // 429
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_SANDBOX_UNAVAILABLE]).toBe(HttpStatus.SERVICE_UNAVAILABLE); // 503
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_CIRCUIT_BROKEN]).toBe(HttpStatus.SERVICE_UNAVAILABLE);  // 503
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_SESSION_NOT_FOUND]).toBe(HttpStatus.NOT_FOUND);         // 404
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.MODEL_CAPABILITY_MISMATCH]).toBe(HttpStatus.BAD_REQUEST);  // 400
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.MODEL_AUTH_FAILED]).toBe(HttpStatus.UNAUTHORIZED);         // 401
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.RATE_LIMIT_EXCEEDED]).toBe(HttpStatus.TOO_MANY_REQUESTS);   // 429
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.MODEL_SERVICE_UNAVAILABLE]).toBe(HttpStatus.SERVICE_UNAVAILABLE); // 503
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.MODEL_GATEWAY_TIMEOUT]).toBe(HttpStatus.GATEWAY_TIMEOUT);  // 504
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.CONTEXT_LENGTH_EXCEEDED]).toBe(HttpStatus.BAD_REQUEST);    // 400
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.UNAUTHORIZED]).toBe(HttpStatus.UNAUTHORIZED);              // 401
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.NOT_FOUND]).toBe(HttpStatus.NOT_FOUND);                    // 404
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_TOOL_EXECUTION_FAILED]).toBe(HttpStatus.UNPROCESSABLE_ENTITY); // 422
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED]).toBe(HttpStatus.INTERNAL_SERVER_ERROR); // 500
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_TOOL_NAME_CONFLICT]).toBe(HttpStatus.CONFLICT);         // 409
    expect(ERROR_CODE_TO_HTTP_STATUS_MAP[ErrorCode.AI_STRUCTURED_OUTPUT_FAILED]).toBe(HttpStatus.UNPROCESSABLE_ENTITY); // 422
  });
});

describe('AiExceptionFilter Unit - 响应尚未开始场景 (headersSent=false) (TC-NEST-FILTER-02)', () => {
  it('设置 HTTP 状态码并返回标准 JSON 体，绝不执行流式写入', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();
    const mockWrite = vi.fn();
    const mockEnd = vi.fn();

    const mockResponse = {
      headersSent: false,
      status: mockStatus,
      json: mockJson,
      write: mockWrite,
      end: mockEnd,
    };

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => ({ method: 'POST', url: '/api/ai-agent/chat' }),
      }),
    } as unknown as ArgumentsHost;

    const exception = new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '权限不足');
    filter.catch(exception, mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.FORBIDDEN); // 403
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 10004,
          errorCode: 'AI_PERMISSION_DENIED',
          message: '权限不足',
        }),
      }),
    );
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockEnd).not.toHaveBeenCalled();
  });

  it('TC-NEST-ERR-02: 外层同步异常拦截输出标准同构体与多语言话术', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();

    const mockResponse = {
      headersSent: false,
      status: mockStatus,
      json: mockJson,
      write: vi.fn(),
      end: vi.fn(),
    };

    const mockHostEn = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => ({
          method: 'POST',
          url: '/api/ai-agent/chat',
          headers: { 'accept-language': 'en-US,en;q=0.9' },
        }),
      }),
    } as unknown as ArgumentsHost;

    const rateLimitEx = new BusinessException(ErrorCode.RATE_LIMIT_EXCEEDED, '');
    filter.catch(rateLimitEx, mockHostEn);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS); // 429
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 10429,
        data: expect.objectContaining({
          isRetryable: true,
          retryAfterMs: 5000,
        }),
        message: expect.stringContaining('rate limit'),
      }),
    );
  });

  it('500 级异常正常记录日志并下发 HTTP 状态', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();

    const mockResponse = {
      headersSent: false,
      status: mockStatus,
      json: mockJson,
    };

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => null, // 覆盖无 request 对象的防御分支
      }),
    } as unknown as ArgumentsHost;

    const exception = new BusinessException(ErrorCode.INTERNAL_ERROR, '服务器内部故障');
    filter.catch(exception, mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(mockJson).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 10000,
          errorCode: 'INTERNAL_ERROR',
        }),
      }),
    );
  });
});

describe('AiExceptionFilter Unit - 首帧输出后流式场景 (headersSent=true) (TC-NEST-FILTER-03)', () => {
  it('转换为 AI SDK 4 Part 3 错误分块下发并正常结束连接，绝不触碰 status()/json()', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();
    let writtenChunk = '';
    const mockWrite = vi.fn((chunk: string) => {
      writtenChunk = chunk;
      return true;
    });
    const mockEnd = vi.fn();

    const mockResponse = {
      headersSent: true, // 核心前置条件：流已建立，HTTP 头已发送
      status: mockStatus,
      json: mockJson,
      write: mockWrite,
      end: mockEnd,
    };

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => ({ method: 'POST', url: '/api/ai-agent/chat' }),
      }),
    } as unknown as ArgumentsHost;

    const exception = new BusinessException(ErrorCode.AI_PROVIDER_ERROR, '模型接口超时');
    filter.catch(exception, mockHost);

    // 1. 绝不调用 status() 和 json()，防止 ERR_HTTP_HEADERS_SENT
    expect(mockStatus).not.toHaveBeenCalled();
    expect(mockJson).not.toHaveBeenCalled();

    // 2. 必须写入 AI SDK 4 UI Stream Protocol Part 3 格式分块
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(writtenChunk.startsWith('3:')).toBe(true);
    expect(writtenChunk.endsWith('\n')).toBe(true);

    // 解构分块中的 JSON 字符串
    const rawSerialized = writtenChunk.slice(2, -1);
    const unescapedString = JSON.parse(rawSerialized);
    const parsedPayload = typeof unescapedString === 'string' ? JSON.parse(unescapedString) : unescapedString;

    expect(parsedPayload.error).toEqual(
      expect.objectContaining({
        code: 10001,
        errorCode: 'AI_PROVIDER_ERROR',
        message: '模型接口超时',
      }),
    );

    // 3. 必须调用 end() 优雅结束流
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });

  it('未映射的未知错误码兜底使用 400 Bad Request', () => {
    const filter = new AiExceptionFilter();
    const mockStatus = vi.fn().mockReturnThis();
    const mockJson = vi.fn();

    const mockResponse = {
      headersSent: false,
      status: mockStatus,
      json: mockJson,
    };

    const mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => ({ method: 'GET', url: '/unknown' }),
      }),
    } as unknown as ArgumentsHost;

    const exception = new BusinessException(99999 as any, '未知错误');
    filter.catch(exception, mockHost);

    expect(mockStatus).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
  });
});
