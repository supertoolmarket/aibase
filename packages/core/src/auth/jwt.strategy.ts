import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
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

/**
 * JWT 校验策略（内部核心 Provider，不对外导出；特权引用使用 ECMAScript 私有字段彻底隔离）
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  readonly #sessions: SessionService;
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #permissions: PermissionService;

  constructor(
    sessions: SessionService,
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    permissions: PermissionService,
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

      // 强校验凭据版本：cv 设为必填，缺失或不匹配时直接拒绝
      const currentCv = computeCredentialVersion(acc.passwordHash);
      if (!payload.cv || payload.cv !== currentCv) {
        throw new UnauthorizedException('账号令牌缺失凭据版本或凭据已失效，请重新登录');
      }

      // 铁律：令牌签发时若处于待改密状态，即便数据库状态已被更新，该旧令牌也绝不可伪装为已改密令牌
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

      // 贯通租户会话空闲超时判定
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

      // 节流更新最后活跃时间（60s 节流）
      if (now - lastActive > 60_000) {
        await this.#sessions.touch(sess.id, sess.accountId);
      }

      // 强校验会话与令牌归属一致性
      if (sess.accountId !== payload.sub) {
        throw new UnauthorizedException('访问令牌账号与会话不一致');
      }
      if (sess.currentTenantId !== payload.tnt) {
        throw new UnauthorizedException('访问令牌租户与会话不一致');
      }
      if (sess.currentMemberId !== payload.un) {
        throw new UnauthorizedException('访问令牌成员与会话不一致');
      }

      // 实时核验账号状态
      const [acc] = await this.#db
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, payload.sub), isNull(accounts.deletedAt)))
        .limit(1);
      if (!acc || acc.status !== 'active') {
        throw new UnauthorizedException('账号已被停用或删除');
      }

      // 实时核验租户状态
      const [t] = await this.#db
        .select()
        .from(tenants)
        .where(eq(tenants.id, payload.tnt))
        .limit(1);
      if (!t || t.status !== 'active') {
        throw new UnauthorizedException('所属租户已被停用');
      }

      // 实时核验成员状态（使用内核连接直接核实成员有效性）
      const [m] = await this.#db
        .select()
        .from(memberships)
        .where(and(eq(memberships.id, payload.un), eq(memberships.tenantId, payload.tnt)))
        .limit(1);
      if (!m || m.status !== 'active') {
        throw new UnauthorizedException('租户成员已被禁用');
      }

      // 在已验证的可信会话安全上下文中计算租户权限与角色（确保组织架构等 SPI resolver 正常执行）
      const perms = await runWithSecurityContext(
        {
          accountId: payload.sub,
          tenantId: payload.tnt,
          membershipId: payload.un,
          sessionId: payload.sid,
          isPlatformOperator: !!acc.isPlatformOperator,
          tokenType: 'access',
        },
        () => this.#permissions.getMemberPermissions(payload.un, payload.tnt),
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
      };
    }

    throw new UnauthorizedException('无效的令牌类型');
  }
}
