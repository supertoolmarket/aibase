import { ErrorCode } from '../enums/error-code';

/**
 * 跨端纯 TypeScript 业务异常
 * 不依赖任何 NestJS 或 Node 专有包，纯净同构
 */
export class BusinessException extends Error {
  public readonly isAiAgentException = true; // 鸭子类型守卫标识符

  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'BusinessException';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 跨包鸭子类型守卫函数 (供宿主过滤器识别跨包实例) */
export function isAiBusinessException(err: unknown): err is BusinessException {
  return (
    err instanceof BusinessException ||
    (typeof err === 'object' &&
      err !== null &&
      'isAiAgentException' in err &&
      'code' in err &&
      typeof (err as any).code === 'number')
  );
}

