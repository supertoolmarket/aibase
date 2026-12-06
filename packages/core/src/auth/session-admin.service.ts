import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  BusinessException,
  NoopAuditSink,
} from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { accounts, memberships, sessions, tenants } from '../database/schema.js';
import { SessionService } from './session.service.js';
import type { RequestContext } from './types.js';
import type { ListSessionsDto } from './dto/session.dto.js';

export interface SessionListItem {
  id: string;
  accountId: string;
  accountName: string | null;
  accountI18nName?: Record<string, string> | null;
  currentTenantId: string | null;
  tenantName: string | null;
  tenantI18nName?: Record<string, string> | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  revokedByAccountId: string | null;
  ip: string | null;
  userAgent: string | null;
  isMine: boolean;
}

/**
 * 会话治理服务（列表 / 我的设备 / 强制踢出）。
 * admin_sessions 无强制 RLS 租户列约束，授权边界前置在应用层（按 current_tenant_id 隔离）。
 */
@Injectable()
export class SessionAdminService {
  private readonly auditSink: AuditSinkSPI;

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    private readonly sessions: SessionService,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
  ) {
    this.auditSink = audit || new NoopAuditSink();
  }

  /** 会话列表（平台运营跨租户可按租户筛；租户管理员限本租户 current_tenant_id） */
  async list(ctx: RequestContext, q: ListSessionsDto): Promise<{ items: SessionListItem[]; total: number }> {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const conds: (SQL<unknown> | undefined)[] = this.boundaryConds(ctx, q.tenantId);
    if (q.keyword) {
      conds.push(
        or(
          ilike(accounts.displayName, `%${q.keyword}%`),
          ilike(memberships.name, `%${q.keyword}%`),
          sql`${memberships.i18n_name}::text ILIKE ${`%${q.keyword}%`}`,
          ilike(sessions.ip, `%${q.keyword}%`),
          ilike(sessions.userAgent, `%${q.keyword}%`),
        ),
      );
    }
    if (q.status === 'online' || q.status === 'active') {
      conds.push(isNull(sessions.revokedAt));
      conds.push(sql`${sessions.expiresAt} > now()`);
      if (q.status === 'online') {
        conds.push(sql`${sessions.lastActiveAt} >= now() - interval '5 minutes'`);
      }
    }
    return this.query(ctx, conds, page, pageSize);
  }

  /** 我的设备：本人全部会话（免管理权限点） */
  async listMine(ctx: RequestContext, page = 1, pageSize = 50): Promise<{ items: SessionListItem[]; total: number }> {
    return this.query(ctx, [eq(sessions.accountId, ctx.accountId)], page, pageSize);
  }

  /** 强制踢出会话：授权边界 → 吊销与实时推送 → 审计日志 */
  async kick(ctx: RequestContext, sessionId: string, reason?: string): Promise<{ ok: true }> {
    const target = await this.sessions.findByIdGlobal(sessionId);
    if (!target) {
      throw new BusinessException('NOT_FOUND', `会话不存在: ${sessionId}`, 404);
    }
    // 不可踢自己当前会话
    if (ctx.sessionId && ctx.sessionId === sessionId) {
      throw new BusinessException('BAD_REQUEST', '不能踢出当前会话，请使用登出', 400);
    }
    // 授权边界：平台运营任意；租户管理员仅本租户会话（且必须具备非空租户上下文）
    if (!ctx.isPlatformOperator && (!ctx.tenantId || target.currentTenantId !== ctx.tenantId)) {
      throw new BusinessException('FORBIDDEN', '无权踢出其他租户的会话', 403);
    }
    return this.executeRevoke(ctx, sessionId, 'admin_kick', 'SESSION_KICKED', reason);
  }

  /** 吊销本人其他设备会话（仅限本人非当前会话，无需管理权限点） */
  async revokeMine(ctx: RequestContext, sessionId: string, reason?: string): Promise<{ ok: true }> {
    const target = await this.sessions.findByIdGlobal(sessionId);
    if (!target) {
      throw new BusinessException('NOT_FOUND', `会话不存在: ${sessionId}`, 404);
    }
    if (target.accountId !== ctx.accountId) {
      throw new BusinessException('FORBIDDEN', '无权吊销其他账号的会话', 403);
    }
    if (ctx.sessionId && ctx.sessionId === sessionId) {
      throw new BusinessException('BAD_REQUEST', '不能吊销当前会话，请使用登出', 400);
    }
    return this.executeRevoke(ctx, sessionId, 'self_revoke', 'SESSION_SELF_REVOKED', reason);
  }

  private async executeRevoke(
    ctx: RequestContext,
    sessionId: string,
    revokeCode: string,
    auditAction: string,
    reason?: string,
  ): Promise<{ ok: true }> {
    const revoked = await this.sessions.revokeByAdmin(sessionId, revokeCode, ctx.accountId);
    if (!revoked) return { ok: true }; // 已被吊销，幂等

    await this.auditSink.logOperation({
      action: auditAction,
      targetType: 'session',
      targetId: sessionId,
      details: {
        kickedAccountId: revoked.accountId,
        reason: reason ?? null,
        currentTenantId: revoked.currentTenantId,
      },
      status: 'SUCCESS',
      ctx: {
        tenantId: ctx.tenantId ?? undefined,
        actorAccount: ctx.accountId,
        actorId: ctx.membershipId ?? undefined,
      },
    });

    return { ok: true };
  }

  /** 授权边界条件：平台运营（可选租户筛）/ 租户管理员（限本租户 current_tenant_id） */
  private boundaryConds(ctx: RequestContext, tenantFilter?: string) {
    if (ctx.isPlatformOperator) {
      return tenantFilter ? [eq(sessions.currentTenantId, tenantFilter)] : [];
    }
    if (!ctx.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户上下文，禁止查看会话', 403);
    }
    return [eq(sessions.currentTenantId, ctx.tenantId)];
  }

  private async query(
    ctx: RequestContext,
    conds: (SQL<unknown> | undefined)[],
    page: number,
    pageSize: number,
  ): Promise<{ items: SessionListItem[]; total: number }> {
    const validConds = conds.filter((c): c is SQL<unknown> => c !== undefined);
    const where = validConds.length ? and(...validConds) : undefined;
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(sessions)
      .leftJoin(accounts, eq(sessions.accountId, accounts.id))
      .leftJoin(memberships, eq(sessions.currentMemberId, memberships.id))
      .where(where);
    const rows = await this.db
      .select({
        id: sessions.id,
        accountId: sessions.accountId,
        accountName: sql<string | null>`coalesce(NULLIF(${memberships.name}, ''), ${accounts.displayName})`,
        accountI18nName: memberships.i18n_name,
        currentTenantId: sessions.currentTenantId,
        tenantName: tenants.name,
        tenantI18nName: tenants.i18n_name,
        createdAt: sessions.createdAt,
        lastActiveAt: sessions.lastActiveAt,
        expiresAt: sessions.expiresAt,
        revokedAt: sessions.revokedAt,
        revokeReason: sessions.revokeReason,
        revokedByAccountId: sessions.revokedByAccountId,
        ip: sessions.ip,
        userAgent: sessions.userAgent,
      })
      .from(sessions)
      .leftJoin(accounts, eq(sessions.accountId, accounts.id))
      .leftJoin(tenants, eq(sessions.currentTenantId, tenants.id))
      .leftJoin(memberships, eq(sessions.currentMemberId, memberships.id))
      .where(where)
      .orderBy(desc(sessions.lastActiveAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    const items: SessionListItem[] = rows.map((r) => ({
      ...r,
      createdAt: String(r.createdAt),
      lastActiveAt: String(r.lastActiveAt),
      expiresAt: String(r.expiresAt),
      revokedAt: r.revokedAt ? String(r.revokedAt) : null,
      isMine: r.id === ctx.sessionId,
    }));
    return { items, total: Number(total) };
  }
}
