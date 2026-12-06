import { Inject, Injectable } from '@nestjs/common';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { API_KEY_DATABASE_POOL } from './api-key.constants.js';

@Injectable()
export class ApiKeyRateLimiterService {
  constructor(
    @Inject(API_KEY_DATABASE_POOL) private readonly pool: pg.Pool,
  ) {}

  async checkRateLimit(
    tokenHash: string,
  ): Promise<{ allowed: boolean; currentCount: number; limit: number; tenantId?: string; appId?: string }> {
    // 通过受控安全函数由权威 Token Hash 执行计数并校验，内部计算 UTC 窗口，规避调用方跨租户篡改限额与时间 (Finding 5)
    const res = await this.pool.query(
      `SELECT * FROM admin_fn_check_api_rate_limit($1);`,
      [tokenHash],
    );
    const row = res.rows[0];
    const allowed = Boolean(row?.out_allowed);
    const currentCount = Number(row?.out_current_count || 0);
    const limit = Number(row?.out_limit || 0);

    if (!allowed) {
      if (currentCount > 0 && limit > 0) {
        throw new BusinessException(
          'TOO_MANY_REQUESTS',
          `请求频次超出限制（当前限流 ${limit} 次/分）`,
          429,
        );
      }
      throw new BusinessException('UNAUTHORIZED', '无效或已失效的访问令牌凭据', 401);
    }

    return {
      allowed: true,
      currentCount,
      limit,
      tenantId: row?.out_tenant_id,
      appId: row?.out_app_id,
    };
  }
}
