import { SetMetadata } from '@nestjs/common';

export const API_KEY_SCOPES_KEY = 'API_KEY_SCOPES_KEY';

/**
 * 标记开放 API 接口所需的 Scope 权限范围
 * @param scopes 必须满足的 Scope 列表（默认需包含全部）
 */
export const RequireApiScope = (...scopes: string[]) => SetMetadata(API_KEY_SCOPES_KEY, scopes);
