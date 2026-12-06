import { Controller, Get, Post, Req, Res, UseGuards, Inject } from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { Public } from '../auth/public.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { getJwtSecret } from '../auth/jwt-config.js';
import type { RequestContext } from '../auth/types.js';
import { RealtimeService } from './realtime.service.js';
import { SseAuthGuard } from './sse-auth.guard.js';
import { BypassTransform, type SseTokenClaims } from './realtime.types.js';

@Controller('realtime')
export class RealtimeController {
  readonly #jwt = new JwtService({ secret: getJwtSecret() });
  readonly #pool: pg.Pool;

  constructor(
    private readonly realtimeService: RealtimeService,
    @Inject(KERNEL_PG_POOL) pool: pg.Pool,
  ) {
    this.#pool = pool;
  }

  /**
   * 换取短效 SSE 专用建连令牌（60 秒有效）
   * 要求调用方已通过标准 AccessToken 鉴权，且必须具备租户与会话上下文
   */
  @Post('sse-token')
  issueSseToken(@CurrentUser() user: RequestContext) {
    if (!user || !user.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未登录无法申请 SSE 令牌', 401);
    }
    if (!user.tenantId || !user.sessionId) {
      throw new BusinessException('FORBIDDEN', '当前非租户会话环境，禁止申请实时通信令牌', 403);
    }

    const claims: SseTokenClaims = {
      sub: user.accountId,
      tid: user.tenantId,
      sid: user.sessionId,
      scope: 'sse',
    };

    const token = this.#jwt.sign(claims, { expiresIn: '60s' });
    return {
      token,
      expiresIn: 60,
    };
  }

  /**
   * 平台唯一 SSE 物理流接口（全站多路复用）
   */
  @Get('stream')
  @Public()
  @UseGuards(SseAuthGuard)
  @BypassTransform()
  async stream(@Req() req: Request, @Res() res: Response) {
    const user = (req as any).user as { accountId: string; tenantId: string; sessionId: string };

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    await this.realtimeService.connect(
      user.sessionId,
      user.accountId,
      user.tenantId,
      res,
      async () => {
        const check = await this.#pool.query(
          `SELECT s.id
           FROM admin_sessions s
           JOIN admin_accounts a ON a.id = s.account_id
           JOIN admin_tenants t ON t.id = s.current_tenant_id
           JOIN admin_memberships m ON m.id = s.current_member_id AND m.tenant_id = s.current_tenant_id
           WHERE s.id = $1 AND s.account_id = $2 AND s.current_tenant_id = $3
             AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP
             AND a.status = 'active' AND t.status = 'active' AND m.status = 'active'`,
          [user.sessionId, user.accountId, user.tenantId],
        );
        return check.rows.length > 0;
      },
    );
  }
}
