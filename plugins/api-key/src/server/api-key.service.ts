import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import pg from 'pg';
import { createHash, randomBytes } from 'crypto';
import { BusinessException } from '@stm/admin-common';
import { TenantContextService } from '@stm/admin-core';
import {
  API_KEY_DATABASE_POOL,
  API_DEFAULT_RATE_LIMIT,
  API_TOKEN_TTL_SEC,
} from './api-key.constants.js';
import type {
  CreateApiAppDto,
  UpdateApiAppDto,
  CreateApiKeyDto,
  ApiAppMeta,
  ApiKeyMeta,
  TokenExchangeResult,
  ApiAuthPrincipal,
} from './api-key.types.js';

function sha256(val: string): string {
  return createHash('sha256').update(val, 'utf8').digest('hex');
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomBytes(8).toString('hex')}`;
}

function newAppPublicId(): string {
  return `app_${randomBytes(8).toString('hex')}`;
}

function newSecret(): string {
  return `sec_${randomBytes(24).toString('hex')}`;
}

function secretPrefix(sec: string): string {
  return sec.slice(0, 8);
}

function mapAppRow(row: any): ApiAppMeta {
  const scopes = typeof row.scopes === 'string' ? JSON.parse(row.scopes) : (row.scopes || []);
  const allowIps = typeof row.allow_ips === 'string' ? JSON.parse(row.allow_ips) : (row.allow_ips || []);
  return {
    id: row.id,
    tenantId: row.tenant_id,
    appId: row.app_id,
    name: row.name,
    description: row.description || null,
    status: row.status,
    scopes,
    allowIps,
    rateLimitPerMin: Number(row.rate_limit_per_min || API_DEFAULT_RATE_LIMIT),
    category: row.category || null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    creator: row.creator || null,
    updater: row.updater || null,
  };
}

function mapKeyRow(row: any): ApiKeyMeta {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    appId: row.app_id,
    secretPrefix: row.secret_prefix,
    status: row.status,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    createdAt: new Date(row.created_at),
    revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
    creator: row.creator || null,
  };
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    @Inject(API_KEY_DATABASE_POOL) private readonly pool: pg.Pool,
    private readonly tenantContextService: TenantContextService,
  ) {
    if (!tenantContextService) {
      throw new Error('[ApiKeyService] 缺少必需的 TenantContextService 依赖');
    }
  }

  private async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    txClient?: pg.PoolClient,
  ): Promise<T> {
    if (txClient) {
      return fn(txClient);
    }
    return await this.tenantContextService.withPluginSecurityContext(tenantId, fn);
  }

  // ==========================================================================
  // 开放应用管理
  // ==========================================================================

  async listApps(tenantId: string): Promise<ApiAppMeta[]> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM admin_api_apps WHERE tenant_id = $1 ORDER BY created_at DESC;`,
        [tenantId],
      );
      return res.rows.map(mapAppRow);
    });
  }

  async createApp(
    tenantId: string,
    dto: CreateApiAppDto,
    creator?: string,
  ): Promise<{ app: ApiAppMeta; appId: string; appSecret: string }> {
    const internalId = generateId('app');
    const publicAppId = newAppPublicId();
    const plainSecret = newSecret();
    const keyId = generateId('key');
    const prefix = secretPrefix(plainSecret);
    const hash = sha256(plainSecret);

    return this.withClient(tenantId, async (client) => {
      const appSql = `
        INSERT INTO admin_api_apps (
          id, tenant_id, app_id, name, description, status, scopes, allow_ips, rate_limit_per_min, category, created_at, updated_at, creator
        ) VALUES (
          $1, $2, $3, $4, $5, 'active', $6, $7, $8, $9, clock_timestamp(), clock_timestamp(), $10
        ) RETURNING *;
      `;
      const appRes = await client.query(appSql, [
        internalId,
        tenantId,
        publicAppId,
        dto.name,
        dto.description || null,
        JSON.stringify(dto.scopes || []),
        JSON.stringify(dto.allowIps || []),
        dto.rateLimitPerMin || API_DEFAULT_RATE_LIMIT,
        dto.category || null,
        creator || null,
      ]);

      const keySql = `
        INSERT INTO admin_api_keys (
          id, tenant_id, app_id, secret_prefix, secret_hash, status, expires_at, created_at, creator
        ) VALUES (
          $1, $2, $3, $4, $5, 'active', $6, clock_timestamp(), $7
        );
      `;
      await client.query(keySql, [
        keyId,
        tenantId,
        internalId,
        prefix,
        hash,
        dto.expiresAt ? new Date(dto.expiresAt) : null,
        creator || null,
      ]);

      return {
        app: mapAppRow(appRes.rows[0]),
        appId: publicAppId,
        appSecret: plainSecret,
      };
    });
  }

  async getApp(tenantId: string, idOrAppId: string): Promise<ApiAppMeta> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM admin_api_apps WHERE tenant_id = $1 AND (id = $2 OR app_id = $2);`,
        [tenantId, idOrAppId],
      );
      if (!res.rows[0]) {
        throw new BusinessException('NOT_FOUND', '开放应用不存在', 404);
      }
      return mapAppRow(res.rows[0]);
    });
  }

  async updateApp(
    tenantId: string,
    id: string,
    dto: UpdateApiAppDto,
    updater?: string,
  ): Promise<ApiAppMeta> {
    const app = await this.getApp(tenantId, id);
    return this.withClient(tenantId, async (client) => {
      const updates: string[] = ['updated_at = clock_timestamp()'];
      const params: any[] = [tenantId, app.id];

      if (dto.name !== undefined) {
        params.push(dto.name);
        updates.push(`name = $${params.length}`);
      }
      if (dto.description !== undefined) {
        params.push(dto.description);
        updates.push(`description = $${params.length}`);
      }
      if (dto.status !== undefined) {
        params.push(dto.status);
        updates.push(`status = $${params.length}`);
      }
      if (dto.scopes !== undefined) {
        params.push(JSON.stringify(dto.scopes));
        updates.push(`scopes = $${params.length}`);
      }
      if (dto.allowIps !== undefined) {
        params.push(JSON.stringify(dto.allowIps));
        updates.push(`allow_ips = $${params.length}`);
      }
      if (dto.rateLimitPerMin !== undefined) {
        params.push(dto.rateLimitPerMin);
        updates.push(`rate_limit_per_min = $${params.length}`);
      }
      if (dto.category !== undefined) {
        params.push(dto.category);
        updates.push(`category = $${params.length}`);
      }
      if (updater) {
        params.push(updater);
        updates.push(`updater = $${params.length}`);
      }

      const res = await client.query(
        `UPDATE admin_api_apps SET ${updates.join(', ')} WHERE tenant_id = $1 AND id = $2 RETURNING *;`,
        params,
      );
      return mapAppRow(res.rows[0]);
    });
  }

  async deleteApp(tenantId: string, id: string): Promise<void> {
    const app = await this.getApp(tenantId, id);
    return this.withClient(tenantId, async (client) => {
      await client.query(`DELETE FROM admin_api_apps WHERE tenant_id = $1 AND id = $2;`, [tenantId, app.id]);
    });
  }

  // ==========================================================================
  // 密钥凭证管理
  // ==========================================================================

  async listKeys(tenantId: string, appInternalId: string): Promise<ApiKeyMeta[]> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM admin_api_keys WHERE tenant_id = $1 AND app_id = $2 ORDER BY created_at DESC;`,
        [tenantId, appInternalId],
      );
      return res.rows.map(mapKeyRow);
    });
  }

  async createKey(
    tenantId: string,
    appInternalId: string,
    dto: CreateApiKeyDto,
    creator?: string,
  ): Promise<{ key: ApiKeyMeta; appSecret: string }> {
    await this.getApp(tenantId, appInternalId);

    const keyId = generateId('key');
    const plainSecret = newSecret();
    const prefix = secretPrefix(plainSecret);
    const hash = sha256(plainSecret);

    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO admin_api_keys (
          id, tenant_id, app_id, secret_prefix, secret_hash, status, expires_at, created_at, creator
        ) VALUES (
          $1, $2, $3, $4, $5, 'active', $6, clock_timestamp(), $7
        ) RETURNING *;`,
        [keyId, tenantId, appInternalId, prefix, hash, dto.expiresAt ? new Date(dto.expiresAt) : null, creator || null],
      );

      const mapped = mapKeyRow(res.rows[0]);
      return {
        key: mapped,
        appSecret: plainSecret,
      };
    });
  }

  async revokeKey(tenantId: string, keyId: string): Promise<void> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE admin_api_keys 
         SET status = 'revoked', revoked_at = clock_timestamp() 
         WHERE tenant_id = $1 AND id = $2 AND status = 'active'
         RETURNING id;`,
        [tenantId, keyId],
      );
      if (!res.rows[0]) {
        throw new BusinessException('NOT_FOUND', '密钥不存在或已被吊销', 404);
      }

      // 同步撤销名下有效 Token
      await client.query(
        `UPDATE admin_api_tokens 
         SET revoked_at = clock_timestamp() 
         WHERE tenant_id = $1 AND key_id = $2 AND revoked_at IS NULL;`,
        [tenantId, keyId],
      );
    });
  }

  async revokeToken(tenantId: string, tokenId: string): Promise<void> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE admin_api_tokens 
         SET revoked_at = clock_timestamp() 
         WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
         RETURNING id;`,
        [tenantId, tokenId],
      );
      if (!res.rows[0]) {
        throw new BusinessException('NOT_FOUND', '令牌不存在或已被撤销', 404);
      }
    });
  }

  // ==========================================================================
  // OAuth2 令牌交换与身份核验 (受控通道)
  // ==========================================================================

  async exchangeToken(
    clientId: string,
    clientSecret: string,
    expiresInSec = API_TOKEN_TTL_SEC,
  ): Promise<TokenExchangeResult> {
    const tokenId = generateId('tok');
    const tokenString = `tok_${randomBytes(32).toString('hex')}`;
    const tokenHash = sha256(tokenString);

    const res = await this.pool.query(
      `SELECT * FROM admin_fn_exchange_api_token($1, $2, $3, $4, $5);`,
      [clientId, clientSecret, tokenId, tokenHash, expiresInSec],
    );

    const out = res.rows[0];
    if (!out || !out.out_success) {
      const errCode = out?.out_error_code || 'INVALID_CREDENTIAL';
      if (errCode === 'APP_DISABLED') {
        throw new BusinessException('FORBIDDEN', '开放应用已停用', 403);
      }
      if (errCode === 'KEY_EXPIRED') {
        throw new BusinessException('UNAUTHORIZED', '应用密钥已过期', 401);
      }
      if (errCode === 'KEY_REVOKED') {
        throw new BusinessException('UNAUTHORIZED', '应用密钥已吊销', 401);
      }
      throw new BusinessException('UNAUTHORIZED', '客户端凭证无效或密钥错误', 401);
    }

    const scopes = typeof out.out_scopes === 'string' ? JSON.parse(out.out_scopes) : (out.out_scopes || []);
    return {
      accessToken: tokenString,
      tokenType: 'Bearer',
      expiresIn: expiresInSec,
      scope: Array.isArray(scopes) ? scopes.join(' ') : '',
      expiresAt: new Date(out.out_expires_at).toISOString(),
      tokenId,
      access_token: tokenString,
      token_type: 'Bearer',
      expires_in: expiresInSec,
    };
  }

  async authenticateToken(tokenString: string): Promise<ApiAuthPrincipal> {
    const tokenHash = sha256(tokenString);
    const res = await this.pool.query(
      `SELECT * FROM admin_fn_authenticate_api_token($1);`,
      [tokenHash],
    );

    const out = res.rows[0];
    if (!out || !out.out_valid) {
      const errCode = out?.out_error_code || 'TOKEN_INVALID';
      if (errCode === 'TOKEN_EXPIRED') {
        throw new BusinessException('TOKEN_EXPIRED', '访问令牌已超期过期', 401);
      }
      if (errCode === 'TOKEN_REVOKED') {
        throw new BusinessException('TOKEN_REVOKED', '访问令牌已被主动撤销', 401);
      }
      if (errCode === 'KEY_REVOKED' || errCode === 'KEY_EXPIRED') {
        throw new BusinessException('UNAUTHORIZED', '签发该令牌的凭据密钥已失效', 401);
      }
      if (errCode === 'APP_DISABLED') {
        throw new BusinessException('FORBIDDEN', '应用已停用', 403);
      }
      throw new BusinessException('UNAUTHORIZED', '无效的访问令牌', 401);
    }

    const scopes = typeof out.out_scopes === 'string' ? JSON.parse(out.out_scopes) : (out.out_scopes || []);
    const allowIps = typeof out.out_allow_ips === 'string' ? JSON.parse(out.out_allow_ips) : (out.out_allow_ips || []);

    return {
      type: 'app',
      accountId: out.out_app_internal_id,
      tenantId: out.out_tenant_id,
      sessionId: out.out_token_id,
      tokenType: 'access',
      keyId: out.out_key_id,
      scopes: Array.isArray(scopes) ? scopes : [],
      appId: out.out_app_internal_id,
      allowIps: Array.isArray(allowIps) ? allowIps : [],
      rateLimitPerMin: Number(out.out_rate_limit_per_min || API_DEFAULT_RATE_LIMIT),
    };
  }
}
