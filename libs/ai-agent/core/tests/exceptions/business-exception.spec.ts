import { describe, it, expect } from 'vitest';
import { BusinessException, isAiBusinessException } from '../../src/exceptions/business-exception';
import { ErrorCode } from '../../src/enums/error-code';

describe('BusinessException & Duck Typing Guard (TC-CORE-ERR-01)', () => {
  it('标准实例构造与属性校验', () => {
    const ex = new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '无权操作', { ruleId: 'r-01' });
    expect(ex).toBeInstanceOf(Error);
    expect(ex.name).toBe('BusinessException');
    expect(ex.code).toBe(10004);
    expect(ex.message).toBe('无权操作');
    expect(ex.details).toEqual({ ruleId: 'r-01' });
    expect(ex.isAiAgentException).toBe(true);
    expect(isAiBusinessException(ex)).toBe(true);
  });

  it('跨包同构无原生类实例时鸭子类型匹配', () => {
    const mockCrossPackageErr = {
      isAiAgentException: true,
      code: 10007,
      message: '配额熔断',
    };
    expect(isAiBusinessException(mockCrossPackageErr)).toBe(true);
  });

  it('普通 Error 或非法对象守卫排他断言', () => {
    expect(isAiBusinessException(new Error('Normal error'))).toBe(false);
    expect(isAiBusinessException(null)).toBe(false);
    expect(isAiBusinessException(undefined)).toBe(false);
    expect(isAiBusinessException('string error')).toBe(false);
    expect(isAiBusinessException(123)).toBe(false);
    expect(isAiBusinessException({ code: 10004 })).toBe(false); // 缺失 isAiAgentException 标识
    expect(isAiBusinessException({ isAiAgentException: true })).toBe(false); // 缺失 code 标识
  });
});

