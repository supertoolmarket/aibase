import { Inject, Injectable, UnauthorizedException, Optional } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { eq, and, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { accounts, tenants, memberships } from '../database/schema.js';
import { SessionService } from './session.service.js';
import { PermissionService } from './permission.service.js';
import { getJwtSecret, getSessionIdleTimeoutMs } from './jwt-config.js';
import { type AnyTokenPayload, computeCredentialVersion } from './token.service.js';
import { runWithSecurityContext } from '../database/internal-security-context.js';
import type { RequestContext } from './types.js';
import { SudoService } from './sudo.service.js';
import { findSystemTenant } from './platform-settings.util.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  readonly #sessions: SessionService;
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #permissions: PermissionService;

  constructor(
    sessions: SessionService,
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    permissions: PermissionService,
    @Optional() private readonly sudo?: SudoService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(),
    });
    this.#sessions = sessions;
    this.#db = db;
    this.#permissions = permissions;
  }

  async validate(payload: AnyTokenPayload): Promise<RequestContext> {
    if (payload.typ === 'account') {
      const [acc] = await this.#db
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, payload.sub), isNull(accounts.deletedAt)))
        .limit(1);

      if (!acc || acc.status !== 'active') {
        throw new UnauthorizedException('账号不存在或已被停用');
      }

      const currentCv = computeCredentialVersion(acc.passwordHash);
      if (!payload.cv || payload.cv !== currentCv) {
        throw new UnauthorizedException('账号令牌缺失凭据版本或凭据已失效，请重新登录');
      }

      const isResetRequired = !!(payload.passwordResetRequired || acc.passwordResetRequired);

      return {
        accountId: payload.sub,
        isPlatformOperator: !!acc.isPlatformOperator,
        passwordResetRequired: isResetRequired,
        tokenType: 'account',
        credentialVersion: payload.cv,
      };
    }

    if (payload.typ === 'access') {
      const sess = await this.#sessions.findById(payload.sid, payload.sub);
      if (!sess || sess.revokedAt) {
        throw new UnauthorizedException('会话已失效或被吊销');
      }

      const now = Date.now();
      if (new Date(sess.expiresAt).getTime() <= now) {
        throw new UnauthorizedException('会话已过期，请重新登录');
      }

      let idleTimeoutMinutes = 30;
      if (sess.currentTenantId) {
        try {
          const [tenantRow] = await this.#db
            .select({ settings: tenants.settings })
            .from(tenants)
            .where(eq(tenants.id, sess.currentTenantId))
            .limit(1);
          const policy = (tenantRow?.settings as any)?.securityPolicy;
          if (policy && policy.sessionIdleTimeoutMinutes !== undefined) {
            idleTimeoutMinutes = Number(policy.sessionIdleTimeoutMinutes);
          }
        } catch {
          idleTimeoutMinutes = 30;
        }
      }

      const lastActive = new Date(sess.lastActiveAt).getTime();
      if (idleTimeoutMinutes !== 0) {
        const effectiveMinutes = idleTimeoutMinutes > 0 ? idleTimeoutMinutes : 30;
        const idleTimeoutMs = effectiveMinutes * 60 * 1000;
        if (now - lastActive > idleTimeoutMs) {
          await this.#sessions.revokeById(sess.id, sess.accountId, 'idle_timeout');
          throw new UnauthorizedException('会话长时间未操作已空闲超时，请重新登录');
        }
      }

      if (now - lastActive > 60_000) {
        await this.#sessions.touch(sess.id, sess.accountId);
      }

      if (sess.accountId !== payload.sub) {
        throw new UnauthorizedException('访问令牌账号与会话不一致');
      }
      if (sess.currentTenantId !== payload.tnt) {
        throw new UnauthorizedException('访问令牌租户与会话不一致');
      }
      if (sess.currentMemberId !== payload.un) {
        throw new UnauthorizedException('访问令牌成员与会话不一致');
      }

      const [acc] = await this.#db
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, payload.sub), isNull(accounts.deletedAt)))
        .limit(1);
      if (!acc || acc.status !== 'active') {
        throw new UnauthorizedException('账号已被停用或删除');
      }

      const [t] = await this.#db
        .select()
        .from(tenants)
        .where(eq(tenants.id, payload.tnt))
        .limit(1);
      if (!t || t.status !== 'active') {
        throw new UnauthorizedException('所属租户已被停用');
      }

      if (payload.un === null) {
        if (!acc.isPlatformOperator || acc.passwordResetRequired || t.isSystem || t.slug === 'platform') {
          throw new UnauthorizedException('平台运维会话授权已失效');
        }
        const platform = await findSystemTenant(this.#db);
        const [platformMember] = platform && platform.status === 'active' ? await this.#db.select({ id: memberships.id }).from(memberships)
          .where(and(eq(memberships.accountId, payload.sub), eq(memberships.tenantId, platform.id), eq(memberships.status, 'active'))).limit(1) : [];
        if (!platformMember) throw new UnauthorizedException('平台成员身份已失效');
        const grant = await this.sudo?.getActiveSession(payload.sub, payload.tnt);
        const perms = this.#permissions.getPlatformMaintenancePermissions(Boolean(grant));
        return {
          accountId: payload.sub, isPlatformOperator: true, tenantId: payload.tnt,
          sessionId: payload.sid, tokenType: 'access', platformMaintenance: true, sudoActive: Boolean(grant), sudoExpiresAt: grant?.expiresAt,
          roles: perms.roles, permissions: perms.permissions, isSuperAdmin: false,
          tenantPermissions: [], tenantIsSuperAdmin: false, passwordResetRequired: false,
        };
      }
      if (acc.isPlatformOperator && !t.isSystem && t.slug !== 'platform') throw new UnauthorizedException('旧平台成员会话已失效，请重新选择租户并申请 Sudo');
      const memberId = payload.un;
      if (!memberId) throw new UnauthorizedException('访问令牌缺少成员身份');
      const [m] = await this.#db
        .select()
        .from(memberships)
        .where(and(eq(memberships.id, payload.un), eq(memberships.tenantId, payload.tnt), eq(memberships.accountId, payload.sub)))
        .limit(1);
      if (!m || m.status !== 'active') {
        throw new UnauthorizedException('租户成员已被禁用');
      }

      const perms = await runWithSecurityContext(
        {
          accountId: payload.sub,
          tenantId: payload.tnt,
          membershipId: payload.un,
          sessionId: payload.sid,
          isPlatformOperator: !!acc.isPlatformOperator,
          tokenType: 'access',
        },
        () => this.#permissions.getMemberPermissions(memberId, payload.tnt),
      );

      return {
        accountId: payload.sub,
        isPlatformOperator: !!acc.isPlatformOperator,
        tenantId: payload.tnt,
        membershipId: payload.un,
        sessionId: payload.sid,
        tokenType: 'access',
        roles: perms.roles,
        permissions: perms.permissions,
        isSuperAdmin: perms.isSuperAdmin,
        tenantPermissions: perms.tenantPermissions ?? [],
        tenantIsSuperAdmin: Boolean(perms.tenantIsSuperAdmin),
        passwordResetRequired: Boolean(acc.passwordResetRequired),
      };
    }

    throw new UnauthorizedException('无效的令牌类型');
  }
}
