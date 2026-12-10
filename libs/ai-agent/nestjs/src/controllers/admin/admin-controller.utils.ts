import {
  BusinessException,
  ErrorCode,
  type AiSecurityContext,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';

export function toAiStorageContext(sec?: AiSecurityContext): AiStorageRequestContext {
  if (!sec?.tenantId) {
    throw new BusinessException(
      ErrorCode.UNAUTHORIZED,
      '缺少租户身份上下文，无法访问 AI 管理接口',
    );
  }
  return {
    tenantId: sec.tenantId,
    memberId: sec.userId,
    accountId: (sec.metadata?.accountId as string) || sec.userId,
    isPlatformOperator: Boolean(sec.isPlatformOperator || sec.isSuperAdmin),
  };
}

export function throwMappedAdminError(code: string, message: string): never {
  switch (code) {
    case 'NOT_FOUND':
      throw new BusinessException(ErrorCode.NOT_FOUND, message);
    case 'FORBIDDEN':
      throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, message);
    case 'UNAUTHORIZED':
      throw new BusinessException(ErrorCode.UNAUTHORIZED, message);
    case 'SERVICE_UNAVAILABLE':
      throw new BusinessException(ErrorCode.AI_SANDBOX_UNAVAILABLE, message);
    case 'BAD_REQUEST':
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, message);
    default:
      throw new BusinessException(ErrorCode.INTERNAL_ERROR, message);
  }
}
