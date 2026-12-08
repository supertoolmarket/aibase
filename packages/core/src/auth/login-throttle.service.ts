import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';

export function lockMinutesFor(fails: number): number | null {
  if (fails >= 20) return 60;
  if (fails >= 10) return 30;
  if (fails >= 5) return 15;
  return null;
}

@Injectable()
export class LoginThrottleService {
  constructor(
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {}

  hasDb(): boolean {
    return Boolean(this.db);
  }

  hashKey(value: string): string {
    return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
  }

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

  async recordSuccess(identifierHash: string, ip?: string | null): Promise<void> {
    if (!this.db) return;
    await this.db.execute(sql`
      INSERT INTO admin_login_attempts (id, identifier_hash, account_id, ip, success)
      VALUES (${generateId(ID_PREFIXES.loginAttempt)}, ${identifierHash}, null, ${ip ?? null}, true)
    `);
  }

  private async prune(): Promise<void> {
    if (!this.db) return;
    await this.db
      .execute(sql`DELETE FROM admin_login_attempts WHERE created_at < now() - interval '24 hours'`)
      .catch(() => {
        /* 清理失败不影响登录流程 */
      });
  }
}
