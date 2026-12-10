import { describe, it, expect } from 'vitest';
import { ErrorCode } from '../../src/enums/error-code';

describe('TC-CORE-04: ErrorCode 错误码枚举完整性与双向映射', () => {
  it('应包含标准通用与 AI 专有错误码 (包括 M02 新增网络韧性与时效错误码)', () => {
    expect(ErrorCode.SUCCESS).toBe(0);
    expect(ErrorCode.INTERNAL_ERROR).toBe(10000);
    expect(ErrorCode.AI_PROVIDER_ERROR).toBe(10001);
    expect(ErrorCode.AI_TOOL_NOT_FOUND).toBe(10002);
    expect(ErrorCode.AI_TOOL_VALIDATION_FAILED).toBe(10003);
    expect(ErrorCode.AI_PERMISSION_DENIED).toBe(10004);
    expect(ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED).toBe(10005);
    expect(ErrorCode.AI_HUMAN_ONLY_ACTION).toBe(10006);
    expect(ErrorCode.AI_QUOTA_EXCEEDED).toBe(10007);
    expect(ErrorCode.AI_RATE_LIMITED).toBe(10008);
    expect(ErrorCode.AI_SANDBOX_UNAVAILABLE).toBe(10009);
    expect(ErrorCode.AI_CIRCUIT_BROKEN).toBe(10010);
    expect(ErrorCode.AI_SESSION_NOT_FOUND).toBe(10011);
    // M02 新增
    expect(ErrorCode.AI_STREAM_BUFFER_OVERFLOW).toBe(10012);
    expect(ErrorCode.AI_PROTOCOL_VIOLATION).toBe(10013);
    expect(ErrorCode.AI_TASK_TIMEOUT).toBe(10014);
    expect(ErrorCode.AI_REQUEST_TIMEOUT).toBe(10015);
    expect(ErrorCode.AI_CONCURRENT_CONFLICT).toBe(10016);
    expect(ErrorCode.AI_TASK_NOT_FOUND).toBe(10017);
    // M06 新增
    expect(ErrorCode.UNAUTHORIZED).toBe(10018);
    expect(ErrorCode.NOT_FOUND).toBe(10019);
    expect(ErrorCode.AI_TOOL_EXECUTION_FAILED).toBe(10020);
    expect(ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED).toBe(10021);
    expect(ErrorCode.AI_TOOL_NAME_CONFLICT).toBe(10022);
    // M07 新增
    expect(ErrorCode.AI_STRUCTURED_OUTPUT_FAILED).toBe(10023);
  });

  it('错误码双向映射合法', () => {
    expect(ErrorCode[10000]).toBe('INTERNAL_ERROR');
    expect(ErrorCode[10001]).toBe('AI_PROVIDER_ERROR');
    expect(ErrorCode[10004]).toBe('AI_PERMISSION_DENIED');
    expect(ErrorCode[10012]).toBe('AI_STREAM_BUFFER_OVERFLOW');
    expect(ErrorCode[10013]).toBe('AI_PROTOCOL_VIOLATION');
    expect(ErrorCode[10015]).toBe('AI_REQUEST_TIMEOUT');
    expect(ErrorCode[10018]).toBe('UNAUTHORIZED');
    expect(ErrorCode[10020]).toBe('AI_TOOL_EXECUTION_FAILED');
    expect(ErrorCode[10021]).toBe('AI_TOOL_OUTPUT_VALIDATION_FAILED');
    expect(ErrorCode[10022]).toBe('AI_TOOL_NAME_CONFLICT');
    expect(ErrorCode[10023]).toBe('AI_STRUCTURED_OUTPUT_FAILED');
  });
});
