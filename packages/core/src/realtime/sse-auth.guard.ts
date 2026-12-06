import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { getJwtSecret } from '../auth/jwt-config.js';
import type { SseTokenClaims } from './realtime.types.js';

@Injectable()
export class SseAuthGuard implements CanActivate {
  readonly #pool: pg.Pool;
  readonly #jwt = new JwtService({ secret: getJwtSecret() });
  private readonly logger = new Logger(SseAuthGuard.name);

  constructor(@Inject(KERNEL_PG_POOL) pool: pg.Pool) {
    this.#pool = pool;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const token = req.query?.token as string | undefined;

    if (!token) {
      throw new BusinessException('UNAUTHORIZED', '缺少 SSE 鉴权令牌 (?token=...)', 401);
    }

    let claims: SseTokenClaims;
    try {
      claims = this.#jwt.verify<SseTokenClaims>(token);
    } catch (err: any) {
      throw new BusinessException('UNAUTHORIZED', `SSE 鉴权令牌无效或已过期: ${err.message}`, 401);
    }

    if (claims.scope !== 'sse' || !claims.sub || !claims.tid || !claims.sid) {
      throw new BusinessException('UNAUTHORIZED', 'SSE 令牌载荷作用域无效', 401);
    }

    // 实库深度校验会话、账号、租户、成员活跃状态四位一体
    const sessionRes = await this.#pool.query(
      `SELECT s.id, s.account_id, s.current_tenant_id, s.current_member_id
       FROM admin_sessions s
       JOIN admin_accounts a ON a.id = s.account_id
       JOIN admin_tenants t ON t.id = s.current_tenant_id
       JOIN admin_memberships m ON m.id = s.current_member_id AND m.tenant_id = s.current_tenant_id
       WHERE s.id = $1 AND s.account_id = $2 AND s.current_tenant_id = $3
         AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP
         AND a.status = 'active' AND t.status = 'active' AND m.status = 'active'`,
      [claims.sid, claims.sub, claims.tid],
    );

    if (sessionRes.rows.length === 0) {
      throw new BusinessException('UNAUTHORIZED', 'SSE 令牌关联的会话、账号或租户成员已失效', 401);
    }

    // 注入上下文信息
    req.user = {
      accountId: claims.sub,
      tenantId: claims.tid,
      sessionId: claims.sid,
      membershipId: sessionRes.rows[0].current_member_id,
      tokenType: 'sse',
    };

    return true;
  }
}
