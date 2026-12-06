import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import pg from 'pg';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import type { SessionRow } from '../database/schema.js';
import { getSessionIdleTimeoutMs, getSessionTtlMs } from './jwt-config.js';
import { REALTIME_EVENT_BUS, type IRealtimeEventBus } from '../realtime/realtime.types.js';
import { ComplianceService } from './compliance.service.js';

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function toSessionRow(r: any): SessionRow | null {
  if (!r) return null;
  return {
    id: r.id,
    accountId: r.account_id,
    currentTenantId: r.current_tenant_id,
    currentMemberId: r.current_member_id,
    refreshTokenHash: r.refresh_token_hash,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at ?? null,
    lastActiveAt: r.last_active_at,
    revokeReason: r.revoke_reason ?? null,
    revokedByAccountId: r.revoked_by_account_id ?? null,
    userAgent: r.user_agent ?? null,
    ip: r.ip ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    creator: r.creator ?? null,
    updater: r.updater ?? null,
  };
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(KERNEL_PG_POOL) private readonly pool: pg.Pool,
    @Optional() @Inject(REALTIME_EVENT_BUS) private readonly eventBus?: IRealtimeEventBus,
    @Optional() private readonly compliance?: ComplianceService,
  ) {}

  async issue(
    accountId: string,
    tenantId: string | null,
    membershipId: string | null,
    m: SessionMeta,
    existingClient?: pg.PoolClient,
  ): Promise<{ id: string; token: string; revokedSessionIds: string[] }> {
    const token = randomBytes(32).toString('hex');
    const id = 'sess_' + randomBytes(12).toString('base64url');
    const ttlMs = getSessionTtlMs();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const maxSessions = this.compliance?.getConfig(tenantId ?? undefined).session.maxSessionsPerAccount ?? 0;

    const enforceMaxSessions = async (c: pg.PoolClient | pg.Pool): Promise<string[]> => {
      if (!maxSessions || maxSessions <= 0) return [];
      const activeRes = await c.query(
        `SELECT id FROM admin_sessions
         WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
         ORDER BY last_active_at ASC, created_at ASC
         FOR UPDATE`,
        [accountId],
      );
      const activeIds: string[] = activeRes.rows.map((r: { id: string }) => r.id);
      const excess = activeIds.length - (maxSessions - 1);
      if (excess <= 0) return [];
      const toRevoke = activeIds.slice(0, excess);
      await c.query(
        `UPDATE admin_sessions
         SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = 'max_sessions', updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::text[])`,
        [toRevoke],
      );
      return toRevoke;
    };

    const insertSession = async (c: pg.PoolClient | pg.Pool) => {
      const revoked = await enforceMaxSessions(c);
      const res = await c.query(
        `INSERT INTO admin_sessions (id, account_id, current_tenant_id, current_member_id, refresh_token_hash, expires_at, user_agent, ip, last_active_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
         RETURNING id`,
        [id, accountId, tenantId, membershipId, sha256(token), expiresAt, m.userAgent ?? null, m.ip ?? null],
      );
      return { sessionId: res.rows[0].id as string, revoked };
    };

    if (existingClient) {
      // 外部事务拥有者必须在 COMMIT 后显式调用 publishKickedEvents，严禁事务未提交时提前踢出！
      const { revoked } = await insertSession(existingClient);
      return { id, token, revokedSessionIds: revoked };
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [accountId]);
      if (tenantId) {
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      }
      const { revoked } = await insertSession(client);
      await client.query('COMMIT');
      if (revoked.length > 0) {
        await this.publishKickedEvents(accountId, revoked);
      }
      return { id, token, revokedSessionIds: revoked };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async resolve(token: string | undefined | null): Promise<SessionRow | null> {
    if (!token) return null;
    const hash = sha256(token);
    const res = await this.pool.query('SELECT * FROM fn_admin2_find_session_by_refresh_token($1)', [hash]);
    const s = toSessionRow(res.rows[0]);
    if (!s) return null;

    // 1. 物理绝对过期核验
    if (new Date(s.expiresAt).getTime() < Date.now()) return null;

    // 2. 空闲超时严格核验（优先消费合规配置 idleTimeoutMin，其次消费租户 securityPolicy）
    let idleTimeoutMinutes = 30; // 默认基线 30 分钟
    const complianceIdle =
      this.compliance?.getConfig(s.currentTenantId ?? undefined).session.idleTimeoutMin ?? 0;
    if (complianceIdle > 0) {
      idleTimeoutMinutes = complianceIdle;
    } else if (s.currentTenantId) {
      try {
        const tenantRes = await this.pool.query(
          'SELECT settings FROM admin_tenants WHERE id = $1',
          [s.currentTenantId],
        );
        const policy = tenantRes.rows[0]?.settings?.securityPolicy;
        if (policy && policy.sessionIdleTimeoutMinutes !== undefined) {
          idleTimeoutMinutes = Number(policy.sessionIdleTimeoutMinutes);
        }
      } catch {
        idleTimeoutMinutes = 30;
      }
    }

    // 0 表示禁用空闲超时（业务弹性永不空闲超时，但绝对物理过期 expiresAt 依然坚决生效）
    if (idleTimeoutMinutes !== 0) {
      const effectiveMinutes = idleTimeoutMinutes;
      const idleTimeoutMs = effectiveMinutes * 60 * 1000;
      const lastActive = s.lastActiveAt ? new Date(s.lastActiveAt).getTime() : 0;
      if (lastActive > 0 && Date.now() - lastActive > idleTimeoutMs) {
        await this.revokeById(s.id, s.accountId, 'idle_timeout');
        return null;
      }
    }

    return s;
  }

  async findById(
    id: string,
    accountId: string,
    existingClient?: pg.PoolClient | pg.Pool,
    forUpdate = false,
  ): Promise<SessionRow | null> {
    const c = existingClient ?? this.pool;
    if (forUpdate) {
      const res = await c.query(
        'SELECT * FROM admin_sessions WHERE id = $1 AND account_id = $2 FOR UPDATE',
        [id, accountId],
      );
      return toSessionRow(res.rows[0]);
    }
    const res = await c.query('SELECT * FROM fn_admin2_find_session_by_id($1, $2)', [id, accountId]);
    return toSessionRow(res.rows[0]);
  }

  /** 内核管理员按主键检索任意会话（供授权边界核验） */
  async findByIdGlobal(id: string): Promise<SessionRow | null> {
    const res = await this.pool.query('SELECT * FROM admin_sessions WHERE id = $1 LIMIT 1', [id]);
    return toSessionRow(res.rows[0]);
  }

  /**
   * 管理员强制吊销会话（原子防重复踢出，记录操作者账号并推送实时下线事件）
   */
  async revokeByAdmin(
    id: string,
    reason: string,
    revokedByAccountId: string,
  ): Promise<SessionRow | null> {
    const res = await this.pool.query(
      `UPDATE admin_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           revoke_reason = $2,
           revoked_by_account_id = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING *`,
      [id, reason, revokedByAccountId],
    );
    const revoked = toSessionRow(res.rows[0]);
    if (!revoked) return null;
    await this.publishKickedEvents(revoked.accountId, [revoked.id]);
    return revoked;
  }

  async touch(id: string, accountId: string): Promise<void> {
    await this.pool.query('SELECT fn_admin2_touch_session($1, $2)', [id, accountId]);
  }

  async revokeById(id: string, accountId: string, reason: string): Promise<void> {
    await this.pool.query('SELECT fn_admin2_revoke_session($1, $2, $3)', [id, accountId, reason]);
    if (this.eventBus) {
      try {
        await this.eventBus.publish({
          id: `kick_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          topic: 'session.kicked',
          tenantId: '*',
          targetType: 'session',
          targetSessionId: id,
          targetAccountId: accountId,
          timestamp: Date.now(),
        });
      } catch {}
    }
  }

  async rotate(token: string, m: SessionMeta): Promise<{ session: SessionRow; token: string } | null> {
    const s = await this.resolve(token);
    if (!s) return null;
    const newToken = randomBytes(32).toString('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [s.accountId]);
      if (s.currentTenantId) {
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [s.currentTenantId]);
      }
      const res = await client.query(
        `UPDATE admin_sessions
         SET refresh_token_hash = $1, user_agent = COALESCE($2, user_agent), ip = COALESCE($3, ip), last_active_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = $4 AND refresh_token_hash = $5 AND revoked_at IS NULL
         RETURNING *`,
        [sha256(newToken), m.userAgent ?? null, m.ip ?? null, s.id, s.refreshTokenHash],
      );
      await client.query('COMMIT');
      const updated = toSessionRow(res.rows[0]);
      if (!updated) return null;
      return { session: updated, token: newToken };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async revoke(token: string | undefined | null, reason = 'self_logout'): Promise<SessionRow | null> {
    if (!token) return null;
    const hash = sha256(token);
    const res = await this.pool.query('SELECT * FROM fn_admin2_find_session_by_refresh_token($1)', [hash]);
    const s = toSessionRow(res.rows[0]);
    if (!s) return null;
    await this.revokeById(s.id, s.accountId, reason);
    return s;
  }

  /**
   * 吊销指定账号除 exceptSessionId 之外的所有活动会话
   * - 若传入 existingClient，则在外部事务中执行更新并返回实际被吊销的 session ID 列表，
   *   由外部事务在 COMMIT 成功后调用 publishKickedEvents 统一发布通知，杜绝事务未提交/回滚时提前踢出会话！
   * - 若未传入 existingClient，则内部开启独立事务，并在 COMMIT 成功后立即发布踢出通知。
   */
  async revokeByAccountExcept(
    accountId: string,
    exceptSessionId: string | null,
    reason: string,
    existingClient?: pg.PoolClient | pg.Pool,
  ): Promise<string[]> {
    const run = async (c: pg.PoolClient | pg.Pool) => {
      await c.query("SELECT set_config('app.current_account_id', $1, true)", [accountId]);
      const params: any[] = [reason, accountId];
      let sqlStr = `UPDATE admin_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = $1, updated_at = CURRENT_TIMESTAMP WHERE account_id = $2 AND revoked_at IS NULL`;
      if (exceptSessionId) {
        params.push(exceptSessionId);
        sqlStr += ` AND id != $3`;
      }
      sqlStr += ` RETURNING id`;
      const res = await c.query(sqlStr, params);
      return res.rows.map((r: { id: string }) => r.id);
    };

    let revokedIds: string[] = [];
    if (existingClient) {
      revokedIds = await run(existingClient);
      // 外部事务拥有者必须在 COMMIT 后显式调用 publishKickedEvents，严禁事务在途时提前发布
    } else {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        revokedIds = await run(client);
        await client.query('COMMIT');
        await this.publishKickedEvents(accountId, revokedIds);
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {}
        throw err;
      } finally {
        client.release();
      }
    }

    return revokedIds;
  }

  /**
   * 事务提交后向全平台广播 session.kicked 踢出事件
   */
  async publishKickedEvents(accountId: string, sessionIds: string[]): Promise<void> {
    if (!this.eventBus || !sessionIds || sessionIds.length === 0) return;
    for (const sid of sessionIds) {
      try {
        await this.eventBus.publish({
          id: `kick_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          topic: 'session.kicked',
          tenantId: '*',
          targetType: 'session',
          targetSessionId: sid,
          targetAccountId: accountId,
          timestamp: Date.now(),
        });
      } catch {}
    }
  }
}
