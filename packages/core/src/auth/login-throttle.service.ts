import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';

/**
 * 失败次数 → 锁定时长（分钟）；未达阈值返回 null。
 * 指数退避：≥5 次锁 15 分钟，≥10 次锁 30 分钟，≥20 次锁 60 分钟。
 */
export function lockMinutesFor(fails: number): number | null {
  if (fails >= 20) return 60;
  if (fails >= 10) return 30;
  if (fails >= 5) return 15;
  return null;
}

/**
 * 登录限速服务（H2 / SOC 2 CC6.1 防暴力破解 + CC7.2 异常检测）。
 *
 * 计数存 PostgreSQL `admin_login_attempts`（identifier_hash/IP 维度），
 * 标识符只存 sha256 摘要，不落明文手机号/邮箱。
 */
@Injectable()
export class LoginThrottleService {
  constructor(
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {}

  /** 是否已挂载 PostgreSQL 持久化存储 */
  hasDb(): boolean {
    return Boolean(this.db);
  }

  /** 标识符归一化哈希（不落明文） */
  hashKey(value: string): string {
    return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
  }

  /**
   * 距最近一次成功之后的连续失败统计（15 分钟窗口内）。
   * identifier_hash 与 ip 任一条目命中即计入（IP 作为共享出口的粗粒度兜底）。
   */
  async failureStats(
    identifierHash: string,
    ip?: string | null,
  ): Promise<{ fails: number; lastFailureAt: Date | null }> {
    if (!this.db) return { fails: 0, lastFailureAt: null };
    const ipValue = ip ?? null;
    const r = await this.db.execute<{ fails: number; last_failure: string | null }>(sql`
      SELECT count(*)::int AS fails, max(created_at) AS last_failure
      FROM admin_login_attempts
      WHERE success = false
        AND (identifier_hash = ${identifierHash} OR ip = ${ipValue})
        AND created_at > now() - interval '15 minutes'
        AND created_at > COALESCE(
          (SELECT max(created_at) FROM admin_login_attempts
            WHERE success = true AND (identifier_hash = ${identifierHash} OR ip = ${ipValue})),
          '1970-01-01'::timestamptz)
    `);
    const row = r.rows[0];
    return {
      fails: row?.fails ?? 0,
      lastFailureAt: row?.last_failure ? new Date(row.last_failure) : null,
    };
  }

  /** 若当前处于锁定窗口，抛 RATE_LIMITED；否则放行 */
  async assertNotLocked(identifierHash: string, ip?: string | null): Promise<void> {
    const { fails, lastFailureAt } = await this.failureStats(identifierHash, ip);
    const lockMin = lockMinutesFor(fails);
    if (!lockMin || !lastFailureAt) return;
    const elapsed = Date.now() - lastFailureAt.getTime();
    if (elapsed >= lockMin * 60_000) return;
    const retryAfterSeconds = Math.ceil((lockMin * 60_000 - elapsed) / 1000);
    const waitMinutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    throw new BusinessException(
      'RATE_LIMITED',
      `登录尝试过于频繁，请 ${waitMinutes} 分钟后再试`,
      { httpStatus: 429, extra: { minutes: lockMin } },
    );
  }

  /** 记录一次失败尝试（登录密码错误 / MFA 验证失败） */
  async recordFailure(
    identifierHash: string,
    ip?: string | null,
    accountId?: string | null,
  ): Promise<void> {
    if (!this.db) return;
    await this.prune();
    await this.db.execute(sql`
      INSERT INTO admin_login_attempts (id, identifier_hash, account_id, ip, success)
      VALUES (${generateId(ID_PREFIXES.loginAttempt)}, ${identifierHash}, ${accountId ?? null}, ${ip ?? null}, false)
    `);
  }

  /** 记录一次成功（重置失败计数窗口） */
  async recordSuccess(identifierHash: string, ip?: string | null): Promise<void> {
    if (!this.db) return;
    await this.db.execute(sql`
      INSERT INTO admin_login_attempts (id, identifier_hash, account_id, ip, success)
      VALUES (${generateId(ID_PREFIXES.loginAttempt)}, ${identifierHash}, null, ${ip ?? null}, true)
    `);
  }

  /** 惰性清理过期记录（24h），防止表无限增长；失败静默 */
  private async prune(): Promise<void> {
    if (!this.db) return;
    await this.db
      .execute(sql`DELETE FROM admin_login_attempts WHERE created_at < now() - interval '24 hours'`)
      .catch(() => {
        /* 清理失败不影响登录流程 */
      });
  }
}
