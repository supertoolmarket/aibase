export interface CreateApiAppDto {
  name: string;
  description?: string;
  scopes?: string[];
  allowIps?: string[];
  rateLimitPerMin?: number;
  category?: string;
  expiresAt?: string | null;
}

export interface UpdateApiAppDto {
  name?: string;
  description?: string;
  status?: 'active' | 'disabled';
  scopes?: string[];
  allowIps?: string[];
  rateLimitPerMin?: number;
  category?: string;
}

export interface CreateApiKeyDto {
  expiresAt?: string | null;
}

export interface ApiAppMeta {
  id: string;
  tenantId: string;
  appId: string;
  name: string;
  description: string | null;
  status: 'active' | 'disabled';
  scopes: string[];
  allowIps: string[];
  rateLimitPerMin: number;
  category: string | null;
  createdAt: Date;
  updatedAt: Date;
  creator: string | null;
  updater: string | null;
}

export interface ApiKeyMeta {
  id: string;
  tenantId: string;
  appId: string;
  secretPrefix: string;
  status: 'active' | 'revoked';
  expiresAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
  creator: string | null;
  // 明文密钥（仅在创建成功时单次揭示）
  appSecret?: string;
}

export interface ApiTokenMeta {
  id: string;
  tenantId: string;
  appId: string;
  keyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface TokenExchangeResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  scope: string;
  expiresAt: string;
  tokenId?: string;
  access_token?: string;
  token_type?: 'Bearer';
  expires_in?: number;
}

export interface ApiAuthPrincipal {
  type: 'app';
  accountId: string; // app internal id
  tenantId: string;
  sessionId: string; // token id
  tokenType: 'access';
  keyId: string;
  scopes: string[];
  appId: string; // client id
  allowIps?: string[];
  rateLimitPerMin?: number;
}
