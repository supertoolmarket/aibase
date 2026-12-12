import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq, ne, isNotNull, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException, validateLoginIdentifier } from '@supertoolmarket/admin-common';
import { AUDIT_SINK_SPI, type AuditSinkSPI, NoopAuditSink } from '@supertoolmarket/admin-common';
import pg from 'pg';
import { KERNEL_DRIZZLE, KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';
import * as schema from '../database/schema.js';
import { accounts, identities, memberships, tenants, type AccountRow } from '../database/schema.js';
import { RegisterDto, LoginDto, CreateTenantDto, assertValidUsername } from './dto/auth.dto.js';
import { TokenService, computeCredentialVersion } from './token.service.js';
import { SessionService, type SessionMeta } from './session.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { PermissionService } from './permission.service.js';
import { ComplianceService } from './compliance.service.js';
import { SudoService } from './sudo.service.js';
import { MenuLayoutService } from './menu-layout.service.js';
import { readAllowRegister, readLoginMethods, readPlatformSettings, findSystemTenant } from './platform-settings.util.js';
import { decryptSecret } from './crypto.js';
import { verifyTotp } from './totp.js';
import { verifyPassword, hashPassword } from '../common/utils/password.js';
import { upsertAccountIdentifiers } from './account-credential.util.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import type { RequestContext, TenantBrief, PublicAccount, RoleBrief } from './types.js';

function publicAccount(a: AccountRow): PublicAccount {
  return {
    id: a.id,
    displayName: a.displayName,
    avatar: a.avatar,
  };
}

@Injectable()
export class AuthService {
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #pool: pg.Pool;
  readonly #token: TokenService;
  readonly #sessions: SessionService;
  readonly #rateLimiter: RateLimiterService;
  readonly #permissionService: PermissionService;
  readonly #auditSink: AuditSinkSPI;
  readonly #compliance?: ComplianceService;
  readonly #menuLayout?: MenuLayoutService;

  constructor(
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    @Inject(KERNEL_PG_POOL) pool: pg.Pool,
    sessions: SessionService,
    rateLimiter: RateLimiterService,
    permissionService: PermissionService,
    @Optional() token?: TokenService,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
    @Optional() compliance?: ComplianceService,
    @Optional() menuLayout?: MenuLayoutService,
    @Optional() private readonly sudo?: SudoService,
  ) {
    this.#db = db;
    this.#pool = pool;
    this.#token = token ?? new TokenService();
    this.#sessions = sessions;
    this.#rateLimiter = rateLimiter;
    this.#permissionService = permissionService;
    this.#auditSink = audit || new NoopAuditSink();
    this.#compliance = compliance;
    this.#menuLayout = menuLayout;
  }

  async register(dto: RegisterDto) {
    const allowRegister = await readAllowRegister(this.#db);
    if (!allowRegister) {
      throw new BusinessException('AUTH_REGISTER_DISABLED', '当前系统未开放自助注册，请联系管理员添加账号', {
        httpStatus: 403,
        i18nKey: 'errors:error.auth_register_disabled',
      });
    }

    const loginMethods = await readLoginMethods(this.#db);
    const parsed = validateLoginIdentifier(dto.identifier, { ...loginMethods, username: false });
    if (!parsed.ok) throw new BusinessException('BAD_REQUEST', parsed.message, 400);
    const { type, value: identifierValue } = parsed;

    const [existingIdent] = await this.#db
      .select()
      .from(identities)
      .where(and(eq(identities.type, type), eq(identities.value, identifierValue)))
      .limit(1);

    if (existingIdent) {
      throw new BusinessException('RESOURCE_ALREADY_EXISTS', '该手机号或邮箱已被注册');
    }

    const passwordHash = await hashPassword(dto.password);
    const [acc] = await this.#db
      .insert(accounts)
      .values({
        passwordHash,
        displayName: dto.displayName || identifierValue,
        status: 'active',
      })
      .returning();

    const [ident] = await this.#db
      .insert(identities)
      .values({
        accountId: acc.id,
        type,
        value: identifierValue,
        isVerified: true,
        isPrimary: true,
      })
      .returning();

    await this.#db
      .update(accounts)
      .set({ primaryIdentityId: ident.id })
      .where(eq(accounts.id, acc.id));

    const cv = computeCredentialVersion(passwordHash);
    return {
      accountToken: this.#token.signAccountToken(acc.id, acc.isPlatformOperator, acc.passwordResetRequired, cv),
      account: publicAccount(acc),
      tenants: await this.listTenants(acc.id),
    };
  }

  async login(dto: LoginDto, meta?: SessionMeta) {
    await this.#rateLimiter?.checkLimitAsync?.(dto.identifier, meta?.ip);

    let account: AccountRow | null = null;

    const rawIdentifier = dto.identifier.trim();
    const isEmail = rawIdentifier.includes('@');
    const isPhone = !isEmail && /^\d+$/.test(rawIdentifier);
    const type = isEmail ? 'email' : (isPhone ? 'phone' : 'username');
    const lookupIdentifier = isEmail ? rawIdentifier.toLowerCase() : rawIdentifier;

    const loginMethods = await readLoginMethods(this.#db);
    if (!loginMethods[type]) {
      throw new BusinessException('AUTH_CREDENTIALS_INVALID', '账号或密码错误', 401);
    }
    const [identRow] = await this.#db
      .select({ account: accounts })
      .from(identities)
      .innerJoin(accounts, eq(identities.accountId, accounts.id))
      .where(and(eq(identities.type, type), eq(identities.value, lookupIdentifier)))
      .limit(1);

    if (identRow) {
      account = identRow.account;
    } else if (type === 'username') {
      const usernameAccountRes = await this.#pool.query(
        'SELECT fn_admin2_find_account_id_by_username($1) as account_id',
        [lookupIdentifier],
      );
      const foundAccountId = usernameAccountRes.rows[0]?.account_id;
      if (foundAccountId) {
        const [acc] = await this.#db.select().from(accounts).where(eq(accounts.id, foundAccountId)).limit(1);
        if (acc) account = acc;
      }
    }

    if (!account) {
      await this.#rateLimiter?.recordFailureAsync?.(dto.identifier, meta?.ip);
      await this.#auditSink.logLogin({
        eventType: 'LOGIN_FAILURE',
        account: dto.identifier,
        reason: 'invalid_credentials',
        ctx: { clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
      throw new BusinessException('AUTH_CREDENTIALS_INVALID', '账号或密码错误');
    }

    if (account.status !== 'active') {
      await this.#rateLimiter?.recordFailureAsync?.(dto.identifier, meta?.ip, account.id);
      await this.#auditSink.logLogin({
        eventType: 'LOGIN_FAILURE',
        account: dto.identifier,
        reason: 'account_disabled',
        ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
      throw new BusinessException('FORBIDDEN', '账号已被禁用');
    }

    const ok = await verifyPassword(dto.password, account.passwordHash ?? '');
    if (!ok) {
      await this.#rateLimiter?.recordFailureAsync?.(dto.identifier, meta?.ip, account.id);
      await this.#auditSink.logLogin({
        eventType: 'LOGIN_FAILURE',
        account: dto.identifier,
        reason: 'invalid_credentials',
        ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
      throw new BusinessException('AUTH_CREDENTIALS_INVALID', '账号或密码错误');
    }

    await this.#rateLimiter?.clearFailureAsync?.(dto.identifier, meta?.ip);

    if (account.mfaEnabled) {
      const cv = computeCredentialVersion(account.passwordHash);
      return {
        mfaRequired: true as const,
        mfaToken: this.#token.signMfaToken(account.id, cv),
      };
    }

    await this.#auditSink.logLogin({
      eventType: 'LOGIN_SUCCESS',
      account: dto.identifier,
      ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
    });

    const cv = computeCredentialVersion(account.passwordHash);
    return {
      mfaRequired: false as const,
      accountToken: this.#token.signAccountToken(account.id, account.isPlatformOperator, account.passwordResetRequired, cv),
      account: publicAccount(account),
      isPlatformOperator: !!account.isPlatformOperator,
      passwordResetRequired: account.passwordResetRequired,
      tenants: await this.listTenants(account.id),
    };
  }

  async verifyLoginMfa(mfaToken: string, code: string, meta?: SessionMeta) {
    const mfaData = this.#token.verifyMfaToken(mfaToken);
    if (!mfaData || !mfaData.accountId) {
      throw new BusinessException('UNAUTHORIZED', 'MFA 会话已过期，请重新登录');
    }
    const accountId = mfaData.accountId;

    await this.#rateLimiter?.checkLimitAsync?.(accountId, meta?.ip);

    const [account] = await this.#db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
    if (!account || account.status !== 'active') {
      throw new BusinessException('UNAUTHORIZED', '账号不可用或已被停用');
    }

    const currentCv = computeCredentialVersion(account.passwordHash);
    if (!mfaData.cv || mfaData.cv !== currentCv) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', '凭据或密码已变更，两步验证挑战已失效，请重新登录');
    }

    if (!account.mfaEnabled || !account.mfaSecret) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', '该账号尚未正确初始化两步验证密钥');
    }

    let plainSecret: string;
    try {
      plainSecret = decryptSecret(account.mfaSecret);
    } catch {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', 'MFA 密钥解密失败，请联系管理员');
    }

    const cleanCode = (code || '').trim();
    if (cleanCode.length !== 6 || !/^\d{6}$/.test(cleanCode)) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', '验证码必须为 6 位数字');
    }

    if (!verifyTotp(cleanCode, plainSecret)) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      await this.#auditSink.logLogin({
        eventType: 'LOGIN_FAILURE',
        account: account.id,
        reason: 'mfa_code_invalid',
        ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
      throw new BusinessException('UNAUTHORIZED', '动态验证码错误或已失效');
    }

    await this.#rateLimiter?.clearFailureAsync?.(accountId, meta?.ip);

    await this.#auditSink.logLogin({
      eventType: 'LOGIN_SUCCESS',
      account: account.id,
      ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
    });

    const cv = computeCredentialVersion(account.passwordHash);
    return {
      mfaRequired: false as const,
      accountToken: this.#token.signAccountToken(account.id, account.isPlatformOperator, account.passwordResetRequired, cv),
      account: publicAccount(account),
      isPlatformOperator: !!account.isPlatformOperator,
      passwordResetRequired: account.passwordResetRequired,
      tenants: await this.listTenants(account.id),
    };
  }

  async unlockAccount(identifier: string): Promise<boolean> {
    return this.#rateLimiter.unlock(identifier);
  }

  async listTenants(accountId: string): Promise<TenantBrief[]> {
    const [acc] = await this.#db.select({ isPlatformOperator: accounts.isPlatformOperator }).from(accounts).where(eq(accounts.id, accountId)).limit(1);

    if (acc?.isPlatformOperator) {
      const allTenants = await this.#db
        .select({
          tenantId: tenants.id,
          name: tenants.name,
          i18n_name: tenants.i18n_name,
          slug: tenants.slug,
          logo: tenants.logo,
          region: tenants.region,
        })
        .from(tenants)
        .where(eq(tenants.status, 'active'));
      return allTenants;
    }

    const userTenants = await this.#db
      .select({
        tenantId: tenants.id,
        name: tenants.name,
        i18n_name: tenants.i18n_name,
        slug: tenants.slug,
        logo: tenants.logo,
        region: tenants.region,
      })
      .from(memberships)
      .innerJoin(tenants, eq(memberships.tenantId, tenants.id))
      .where(
        and(
          eq(memberships.accountId, accountId),
          ne(memberships.status, 'disabled'),
          eq(tenants.status, 'active'),
        ),
      );
    return userTenants;
  }

  async enterTenant(accountId: string, tenantId: string, meta: SessionMeta) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException(
        'UNAUTHORIZED',
        '安全上下文缺失：未通过身份认证的主体禁止进入租户',
      );
    }
    if (current.accountId !== accountId) {
      throw new BusinessException(
        'FORBIDDEN',
        '请求主体与目标账号不匹配，禁止越权签发租户会话',
      );
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [accountId]);

      const accRes = await client.query(
        'SELECT * FROM admin_accounts WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [accountId],
      );
      const acc = accRes.rows[0];
      if (!acc || acc.status !== 'active') {
        throw new BusinessException('UNAUTHORIZED', '账号不存在或已被停用');
      }

      if (acc.password_reset_required) {
        throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能进入租户');
      }

      if (current.tokenType === 'account') {
        const currentCv = computeCredentialVersion(acc.password_hash);
        if (!current.credentialVersion || current.credentialVersion !== currentCv) {
          throw new BusinessException('UNAUTHORIZED', '账号凭据版本已失效，请重新登录');
        }
      } else if (current.tokenType === 'access') {
        const callerSessionId = current.sessionId;
        if (!callerSessionId) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话缺失，无法切换租户');
        }
        const callerSession = await this.#sessions.findById(callerSessionId, accountId, client, true);
        if (
          !callerSession ||
          callerSession.revokedAt ||
          new Date(callerSession.expiresAt).getTime() <= Date.now()
        ) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话已失效或被吊销，请重新登录');
        }
      }

      const isOperator = !!acc.is_platform_operator;
      const kernelDb = drizzle(client, { schema });

      const [actualMember] = await kernelDb.select().from(memberships)
        .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, tenantId))).limit(1);
      if (!isOperator && (!actualMember || actualMember.status !== 'active')) throw new BusinessException('FORBIDDEN', '你不属于该租户或成员已停用');
      const [t] = await kernelDb.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!t || t.status !== 'active') throw new BusinessException('FORBIDDEN', '租户不可用');
      const platformVisit = isOperator && !t.isSystem && t.slug !== 'platform';
      // Preserve all stored memberships, but never reuse them as the actor of a
      // platform maintenance visit.
      const m = platformVisit ? undefined : actualMember;
      if (!platformVisit && (!m || m.status !== 'active')) throw new BusinessException('FORBIDDEN', '你不属于该租户或成员已停用');
      let sudoGrant: Awaited<ReturnType<SudoService['getActiveSession']>> | null = null;
      if (platformVisit) {
        const platform = await findSystemTenant(kernelDb);
        const [platformMember] = platform && platform.id !== tenantId && platform.status === 'active'
          ? await kernelDb.select({ id: memberships.id }).from(memberships)
              .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, platform.id), eq(memberships.status, 'active'))).limit(1)
          : [];
        if (!platformMember) throw new BusinessException('FORBIDDEN', '缺少有效平台成员身份');
        sudoGrant = await this.sudo?.getActiveSession(accountId, tenantId) ?? null;
        if (!sudoGrant) throw new BusinessException('SUDO_REQUIRED', '进入企业前必须获得该租户的 Sudo 授权', { httpStatus:403, subCode:'PERM_SUDO_REQUIRED' });
      }

      const tenantPolicy = (t.settings as any)?.securityPolicy;
      const targetPolicyVersion = tenantPolicy?.policyVersion ?? 1;
      const accountCv = acc.credential_version ?? 1;
      const verifiedCv = m?.verifiedCredentialVersion ?? 1;
      const verifiedPv = m?.verifiedPolicyVersion ?? 1;

      if (!isOperator && (verifiedCv !== accountCv || verifiedPv < targetPolicyVersion)) {
        throw new BusinessException(
          'CREDENTIAL_UPGRADE_REQUIRED',
          '当前凭据未满足租户最新安全策略，需进行安全合规核验或升级密码',
          {
            httpStatus: 403,
            subCode: 'CREDENTIAL_UPGRADE_REQUIRED',
            extra: {
              tenantId,
              policyVersion: targetPolicyVersion,
              accountCredentialVersion: accountCv,
              verifiedCredentialVersion: verifiedCv,
              verifiedPolicyVersion: verifiedPv,
            },
          },
        );
      }

      const {
        id: sessionId,
        token: refreshToken,
        revokedSessionIds,
      } = await this.#sessions.issue(accountId, tenantId, m?.id ?? null, meta, client);
      const ttlMin = this.#compliance?.getConfig(tenantId).session.accessTokenTtlMin;
      const accessToken = this.#token.signAccessToken(accountId, tenantId, m?.id ?? null, sessionId, isOperator, ttlMin);

      await client.query('COMMIT');
      if (revokedSessionIds.length > 0) {
        await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);
      }

      return {
        sessionId,
        accessToken,
        refreshToken,
        platformMaintenance: !m,
        sudoActive: Boolean(sudoGrant),
        sudoExpiresAt: sudoGrant?.expiresAt,
        member: m ? {
          id: m.id,
          name: m.name,
          i18n_name: m.i18n_name,
          nickname: m.nickname,
          status: m.status,
          username: m.username,
        } : null,
        tenant: {
          id: t.id,
          name: t.name,
          i18n_name: t.i18n_name,
          slug: t.slug,
          isSystem: t.isSystem,
          logo: t.logo,
          brandTitle: (t.settings as any)?.brandTitle ?? null,
        },
      };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async refresh(rawToken: string | undefined, meta: SessionMeta) {
    const rotated = await this.#sessions.rotate(rawToken ?? '', meta);
    if (!rotated) throw new BusinessException('AUTH_TOKEN_EXPIRED', '登录已过期，请重新登录');

    const s = rotated.session;
    if (!s.currentTenantId) {
      throw new BusinessException('UNAUTHORIZED', '会话未选择租户');
    }

    const [acc] = await this.#db.select({ isPlatformOperator: accounts.isPlatformOperator }).from(accounts).where(eq(accounts.id, s.accountId)).limit(1);

    if (!s.currentMemberId && !acc?.isPlatformOperator) throw new BusinessException('UNAUTHORIZED', '平台运维会话授权已失效');
    const ttlMin = this.#compliance?.getConfig(s.currentTenantId).session.accessTokenTtlMin;
    const accessToken = this.#token.signAccessToken(
      s.accountId,
      s.currentTenantId,
      s.currentMemberId,
      s.id,
      !!acc?.isPlatformOperator,
      ttlMin,
    );

    return {
      accessToken,
      refreshToken: rotated.token,
    };
  }

  async logout(rawToken: string | undefined, meta?: SessionMeta, reason = 'self_logout') {
    const revoked = await this.#sessions.revoke(rawToken, reason);
    if (revoked) {
      await this.#auditSink.logLogin({
        eventType: 'LOGOUT',
        account: revoked.accountId,
        reason,
        ctx: { actorAccount: revoked.accountId, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
    }
  }

  /** Authoritative instance scope, deliberately not cached across deployment-mode changes. */
  async getInstanceMaintenanceScope(tenantId: string) {
    const settings = await readPlatformSettings(this.#db);
    if (!settings.setupCompleted) return null;
    const [tenant] = await this.#db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    if (!tenant || tenant.status !== 'active') return null;
    const systemTenant = await findSystemTenant(this.#db);
    if (!systemTenant) return null;
    const isSystemTenant = systemTenant.id === tenantId;
    if (settings.deploymentMode === 'singleTenant') {
      const businessTenants = await this.#db.select({ id: tenants.id }).from(tenants)
        .where(eq(tenants.isSystem, false)).limit(2);
      if (businessTenants.length !== 1 || businessTenants[0].id !== tenantId) return null;
    }
    return { deploymentMode: settings.deploymentMode, isSystemTenant };
  }

  async me(ctx: RequestContext) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '安全上下文缺失：未通过身份认证的主体禁止查询账号资料');
    }
    if (current.accountId !== ctx?.accountId) {
      throw new BusinessException('FORBIDDEN', '主体身份不匹配，禁止越权查询其他账号信息');
    }
    if (ctx?.tenantId && ctx.tenantId !== current.tenantId) {
      throw new BusinessException('FORBIDDEN', '主体租户不匹配，禁止越权查询其他租户资料');
    }

    const [acc] = await this.#db.select().from(accounts).where(eq(accounts.id, ctx.accountId)).limit(1);
    if (!acc) throw new BusinessException('USER_NOT_FOUND', '账号不存在');

    const result: Record<string, unknown> = {
      account: publicAccount(acc),
      isPlatformOperator: !!acc.isPlatformOperator,
      tenants: await this.listTenants(ctx.accountId),
      passwordResetRequired: acc.passwordResetRequired,
    };

    const effectiveTenantId = current.tenantId || null;
    let rolesList: RoleBrief[] = [];
    let permsList: string[] = [];

    if (ctx.tokenType === 'access' && effectiveTenantId) {
      const [m, t] = await Promise.all([
        this.#db
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.accountId, current.accountId),
              eq(memberships.tenantId, effectiveTenantId),
              ctx.membershipId ? eq(memberships.id, ctx.membershipId) : undefined,
            ),
          )
          .limit(1)
          .then((r) => r[0]),
        this.#db.select().from(tenants).where(eq(tenants.id, effectiveTenantId)).limit(1).then((r) => r[0]),
      ]);
      let dataScope = current.isPlatformOperator ? 'all' : 'self';
      let fieldModes: Record<string, string> = {};
      let menuLayout = { overrides: [] as any[], disabledCodes: [] as string[] };
      if (m && !ctx.platformMaintenance) {
        if (m.status !== 'active') {
          throw new BusinessException('FORBIDDEN', '租户成员已停用');
        }
        result.member = {
          id: m.id,
          name: m.name,
          i18n_name: m.i18n_name,
          nickname: m.nickname,
          status: m.status,
          primaryDeptId: m.primaryDeptId,
          username: m.username,
        };

        const perms = await this.#permissionService.getMemberPermissions(m.id, effectiveTenantId);
        result.tenantIsSuperAdmin = Boolean(perms.tenantIsSuperAdmin);
        rolesList = perms.roles;
        permsList = perms.permissions;
        dataScope = perms.dataScope;
        fieldModes = perms.fieldModes;
      } else if (ctx.platformMaintenance && current.isPlatformOperator) {
        const perms = this.#permissionService.getPlatformMaintenancePermissions(Boolean(ctx.sudoActive));
        result.member = null;
        result.platformMaintenance = true;
        result.sudoActive = Boolean(ctx.sudoActive);
        result.sudoExpiresAt = ctx.sudoExpiresAt;
        result.tenantIsSuperAdmin = false;
        rolesList = perms.roles;
        permsList = perms.permissions;
        dataScope = perms.dataScope;
        fieldModes = perms.fieldModes;
      } else if (current.isPlatformOperator) {
        const defaultPerms = await this.#permissionService.getMyPermissions(undefined, effectiveTenantId, true);
        for (const p of defaultPerms) if (p.type === 'field') fieldModes[p.code] = 'editable';
      }
      if (t) {
        result.tenant = {
          id: t.id,
          name: t.name,
          i18n_name: t.i18n_name,
          slug: t.slug,
          isSystem: t.isSystem,
          logo: t.logo,
          brandTitle: (t.settings as any)?.brandTitle ?? null,
        };
      }
      if (this.#menuLayout && (!ctx.platformMaintenance || ctx.sudoActive)) {
        menuLayout = await this.#menuLayout.getLayoutForTenant(effectiveTenantId);
      }
      result.dataScope = dataScope;
      result.fieldModes = fieldModes;
      result.menuLayout = menuLayout;
    }

    result.roles = rolesList;
    result.permissions = permsList;

    return result;
  }

  async updateSelfIdentifiers(
    accountId: string,
    dto: { currentPassword: string; phone?: string | null; email?: string | null },
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    if (!dto?.currentPassword) {
      throw new BusinessException('BAD_REQUEST', '请输入当前登录密码以验证身份', 400);
    }
    const [acc] = await this.#db
      .select({ id: schema.accounts.id, passwordHash: schema.accounts.passwordHash })
      .from(schema.accounts)
      .where(and(eq(schema.accounts.id, accountId), isNull(schema.accounts.deletedAt)))
      .limit(1);
    if (!acc || !acc.passwordHash) {
      throw new BusinessException('NOT_FOUND', '账号不存在或未设置密码', 404);
    }
    const ok = await verifyPassword(dto.currentPassword, acc.passwordHash);
    if (!ok) {
      throw new BusinessException('UNAUTHORIZED', '当前密码校验失败', 401);
    }
    const updated = await upsertAccountIdentifiers(this.#db, accountId, {
      phone: dto.phone,
      email: dto.email,
    });
    await this.#auditSink.logOperation({
      action: 'UPDATE',
      targetType: 'account',
      targetId: accountId,
      details: { event: 'self_identifiers_updated' },
      status: 'SUCCESS',
      ctx: { actorAccount: accountId, tenantId: current.tenantId ?? undefined },
    });
    return { accountId, ...updated };
  }

  async changePassword(accountId: string, newPassword: string) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '操作主体缺失，必须处于有效认证上下文中执行改密');
    }
    if (current.accountId !== accountId && !current.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '无权修改其他账号的密码');
    }

    const passwordHash = await hashPassword(newPassword);
    const isSelfChange = current.accountId === accountId;

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [current.accountId]);
      if (current.tenantId) {
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [current.tenantId]);
      }

      const lockIds = Array.from(new Set([current.accountId, accountId])).sort();
      const lockedAccountsMap = new Map<string, any>();
      for (const id of lockIds) {
        const accRes = await client.query(
          'SELECT * FROM admin_accounts WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [id],
        );
        const row = accRes.rows[0];
        if (row) {
          lockedAccountsMap.set(id, row);
        }
      }

      const callerAcc = lockedAccountsMap.get(current.accountId);
      const targetAcc = lockedAccountsMap.get(accountId);

      if (!callerAcc || callerAcc.status !== 'active') {
        throw new BusinessException('UNAUTHORIZED', '操作主体不存在或已被停用');
      }

      const kernelDb = drizzle(client, { schema });

      if (!isSelfChange) {
        const isOperator = Boolean(callerAcc.is_platform_operator);
        if (!isOperator) {
          throw new BusinessException('FORBIDDEN', '非平台运营禁止修改其他账号密码');
        }

        if (callerAcc.password_reset_required) {
          throw new BusinessException('FORBIDDEN', '平台运营处于待改密状态，严禁修改其他账号密码，必须先修改自身密码');
        }

        if (current.tokenType === 'account') {
          const callerCv = computeCredentialVersion(callerAcc.password_hash);
          if (!current.credentialVersion || current.credentialVersion !== callerCv) {
            throw new BusinessException('UNAUTHORIZED', '操作人账号凭据已失效，请重新登录');
          }
        } else if (current.tokenType === 'access') {
          if (!current.sessionId) {
            throw new BusinessException('UNAUTHORIZED', '操作人租户会话缺失，请重新登录');
          }
          const opSession = await this.#sessions.findById(current.sessionId, current.accountId, client, true);
          if (
            !opSession ||
            opSession.revokedAt ||
            new Date(opSession.expiresAt).getTime() <= Date.now()
          ) {
            throw new BusinessException('UNAUTHORIZED', '操作人租户会话已失效或被吊销，请重新登录');
          }
        }

        if (!targetAcc || targetAcc.status !== 'active') {
          throw new BusinessException('NOT_FOUND', '目标账号不存在或已被停用');
        }

        const [updatedAcc] = await kernelDb
          .update(accounts)
          .set({
            passwordHash,
            credentialVersion: (targetAcc.credential_version ?? 1) + 1,
            passwordResetRequired: false,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(accounts.id, accountId))
          .returning();

        const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, null, 'admin_password_reset', client);

        await client.query('COMMIT');
        await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);
        return {
          ok: true,
          tokenType: null,
          token: null,
          accessToken: null,
          accountToken: null,
        };
      }

      const acc = targetAcc!;

      if (current.tokenType === 'access') {
        const callerSessionId = current.sessionId;
        if (!callerSessionId) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话缺失，无法完成改密');
        }

        const activeSession = await this.#sessions.findById(callerSessionId, accountId, client, true);
        if (
          !activeSession ||
          !activeSession.currentTenantId ||
          (!activeSession.currentMemberId && !acc.is_platform_operator) ||
          activeSession.revokedAt ||
          new Date(activeSession.expiresAt).getTime() <= Date.now()
        ) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话已失效或被吊销，请重新登录');
        }

        const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, activeSession.id, 'password_change', client);

        const nextCredVer = (acc.credential_version ?? 1) + 1;
        const [updatedAcc] = await kernelDb
          .update(accounts)
          .set({
            passwordHash,
            credentialVersion: nextCredVer,
            passwordResetRequired: false,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(accounts.id, accountId))
          .returning();

        await this.#syncVerifiedMembershipsAfterPasswordChange(client, accountId, newPassword, nextCredVer);
        await client.query('COMMIT');
        await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);

        const ttlMin = this.#compliance?.getConfig(activeSession.currentTenantId).session.accessTokenTtlMin;
        const newAccessToken = this.#token.signAccessToken(
          accountId,
          activeSession.currentTenantId,
          activeSession.currentMemberId,
          activeSession.id,
          !!updatedAcc?.isPlatformOperator,
          ttlMin,
        );
        return {
          ok: true,
          tokenType: 'access',
          accessToken: newAccessToken,
          accountToken: null,
          token: newAccessToken,
        };
      }

      const currentCv = computeCredentialVersion(acc.password_hash);
      if (!current.credentialVersion || current.credentialVersion !== currentCv) {
        throw new BusinessException('UNAUTHORIZED', '账号凭据版本已失效，请重新登录');
      }

      const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, null, 'password_change', client);

      const nextCredVer = (acc.credential_version ?? 1) + 1;
      const [updatedAcc] = await kernelDb
        .update(accounts)
        .set({
          passwordHash,
          credentialVersion: nextCredVer,
          passwordResetRequired: false,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(accounts.id, accountId))
        .returning();

      await this.#syncVerifiedMembershipsAfterPasswordChange(client, accountId, newPassword, nextCredVer);
      await client.query('COMMIT');
      await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);

      const newCv = computeCredentialVersion(passwordHash);
      const newAccountToken = this.#token.signAccountToken(
        accountId,
        !!updatedAcc?.isPlatformOperator,
        false,
        newCv,
      );

      return {
        ok: true,
        tokenType: 'account',
        accessToken: null,
        accountToken: newAccountToken,
        token: newAccountToken,
      };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Syncs verified_credential_version for memberships whose tenant password policy is
   * already satisfied by the newly set password, avoiding a redundant compliance popup.
   */
  async #syncVerifiedMembershipsAfterPasswordChange(
    client: pg.PoolClient,
    accountId: string,
    newPassword: string,
    nextCredVer: number,
  ): Promise<void> {
    const res = await client.query(
      `SELECT m.id AS member_id, t.settings AS tenant_settings
       FROM admin_memberships m
       INNER JOIN admin_tenants t ON t.id = m.tenant_id
       WHERE m.account_id = $1`,
      [accountId],
    );
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    for (const row of rows) {
      const policy = row.tenant_settings?.securityPolicy || {};
      const targetPolicyVersion = policy.policyVersion ?? 1;
      const minLength = policy.passwordMinLength ?? 8;
      const requireComplexity = policy.passwordRequireComplexity ?? true;
      const hasLetter = /[a-zA-Z]/.test(newPassword);
      const hasDigit = /[0-9]/.test(newPassword);
      const hasSpecial = /[^a-zA-Z0-9]/.test(newPassword);
      const ok =
        Boolean(newPassword) &&
        newPassword.length >= Math.max(8, minLength) &&
        hasLetter &&
        hasDigit &&
        (!requireComplexity || minLength < 12 || hasSpecial);
      if (ok) {
        await client.query(
          `UPDATE admin_memberships
           SET verified_credential_version = $1,
               verified_policy_version = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $3`,
          [nextCredVer, targetPolicyVersion, row.member_id],
        );
      }
    }
  }

  async verifyCredentialUpgrade(
    accountId: string,
    tenantId: string,
    dto: { currentPassword: string; newPassword?: string },
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未提供可信安全上下文', 401);
    }
    if (current.accountId !== accountId) {
      throw new BusinessException('FORBIDDEN', '主体身份不一致：禁止跨账号越权升级他人凭据', 403);
    }

    if (!dto.currentPassword) {
      throw new BusinessException('BAD_REQUEST', '必须输入当前密码进行核验', 400);
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query('SELECT * FROM admin_accounts WHERE id = $1 FOR UPDATE', [accountId]);
      const acc = accRes.rows[0];
      if (!acc) {
        throw new BusinessException('NOT_FOUND', '账号不存在', 404);
      }

      if (current.tokenType === 'account') {
        const currentCv = computeCredentialVersion(acc.password_hash);
        if (!current.credentialVersion || current.credentialVersion !== currentCv) {
          throw new BusinessException('UNAUTHORIZED', '账号凭据版本已失效，请重新登录', 401);
        }
      } else if (current.tokenType === 'access') {
        if (!current.sessionId) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话缺失', 401);
        }
        const sessRes = await client.query(
          'SELECT * FROM admin_sessions WHERE id = $1 AND account_id = $2 FOR UPDATE',
          [current.sessionId, accountId],
        );
        const sess = sessRes.rows[0];
        if (!sess || sess.revoked_at || (sess.expires_at && new Date(sess.expires_at).getTime() <= Date.now())) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话已失效或被吊销，请重新登录', 401);
        }
      } else {
        throw new BusinessException('UNAUTHORIZED', '不支持的安全凭据类型', 401);
      }

      const isCurrentPwValid = await verifyPassword(dto.currentPassword, acc.password_hash);
      if (!isCurrentPwValid) {
        throw new BusinessException('BAD_REQUEST', '当前密码核验失败', 400);
      }

      const tenantRes = await client.query('SELECT * FROM admin_tenants WHERE id = $1', [tenantId]);
      const tenant = tenantRes.rows[0];
      if (!tenant) {
        throw new BusinessException('NOT_FOUND', '租户不存在', 404);
      }

      const tenantPolicy = tenant.settings?.securityPolicy || {};
      const targetPolicyVersion = tenantPolicy.policyVersion ?? 1;
      const minLength = tenantPolicy.passwordMinLength ?? 8;
      const requireComplexity = tenantPolicy.passwordRequireComplexity ?? true;

      const satisfies = (pw: string) => {
        if (!pw || pw.length < 8) return false;
        const hasLetter = /[a-zA-Z]/.test(pw);
        const hasDigit = /[0-9]/.test(pw);
        if (!hasLetter || !hasDigit) return false;

        if (pw.length < minLength) return false;
        if (requireComplexity) {
          const hasSpecial = /[^a-zA-Z0-9]/.test(pw);
          if (minLength >= 12 && !hasSpecial) return false;
        }
        return true;
      };

      const isOperator = !!acc.is_platform_operator;
      const resetReq = !!acc.password_reset_required;

      if (satisfies(dto.currentPassword)) {
        await client.query(
          `UPDATE admin_memberships
           SET verified_credential_version = $1, verified_policy_version = $2, updated_at = CURRENT_TIMESTAMP
           WHERE account_id = $3 AND tenant_id = $4`,
          [acc.credential_version, targetPolicyVersion, accountId, tenantId],
        );
        await client.query('COMMIT');
        const currentTokenCv = computeCredentialVersion(acc.password_hash);
        const accountToken = this.#token.signAccountToken(accountId, isOperator, resetReq, currentTokenCv);
        return { success: true, upgraded: false, message: '合规核验通过', accountToken, token: accountToken };
      }

      if (!dto.newPassword) {
        throw new BusinessException(
          'BAD_REQUEST',
          `当前密码不满足租户要求：需不少于 ${Math.max(8, minLength)} 位且包含字母与数字复杂度要求`,
          400,
        );
      }

      if (!satisfies(dto.newPassword)) {
        throw new BusinessException(
          'BAD_REQUEST',
          `新密码不满足租户要求：需不少于 ${Math.max(8, minLength)} 位且包含字母与数字复杂度要求`,
          400,
        );
      }

      const newHash = await hashPassword(dto.newPassword);
      const nextCv = acc.credential_version + 1;

      await client.query(
        `UPDATE admin_accounts
         SET password_hash = $1, credential_version = $2, updated_at = CURRENT_TIMESTAMP
         WHERE id = $3`,
        [newHash, nextCv, accountId],
      );

      await client.query(
        `UPDATE admin_memberships
         SET verified_credential_version = $1, verified_policy_version = $2, updated_at = CURRENT_TIMESTAMP
         WHERE account_id = $3 AND tenant_id = $4`,
        [nextCv, targetPolicyVersion, accountId, tenantId],
      );

      const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, null, 'password_change', client);

      await client.query('COMMIT');
      await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);
      const newTokenCv = computeCredentialVersion(newHash);
      const accountToken = this.#token.signAccountToken(accountId, isOperator, false, newTokenCv);
      return { success: true, upgraded: true, message: '密码已升级且达标', accountToken, token: accountToken };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async createTenantWithAdmin(dto: CreateTenantDto) {
    const normalizedUsername = assertValidUsername(dto.ownerUsername);

    const current = getCurrentSecurityContext();
    if (!current?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '非平台运营严禁创建租户与初始化管理员', 403);
    }

    const [callerAcc] = await this.#db
      .select()
      .from(schema.accounts)
      .where(and(eq(schema.accounts.id, current.accountId), isNull(schema.accounts.deletedAt)))
      .limit(1);

    if (!callerAcc || !callerAcc.isPlatformOperator || callerAcc.status !== 'active') {
      throw new BusinessException('FORBIDDEN', '非平台运营严禁创建租户与初始化管理员', 403);
    }
    if (callerAcc.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录或密码待重置状态严禁执行租户创建操作，必须先修改密码', {
        httpStatus: 403,
        subCode: 'PASSWORD_RESET_REQUIRED',
      });
    }

    const [ownerAcc] = await this.#db
      .select()
      .from(schema.accounts)
      .where(and(eq(schema.accounts.id, dto.ownerAccountId), isNull(schema.accounts.deletedAt)))
      .limit(1);

    if (!ownerAcc || ownerAcc.status !== 'active') {
      throw new BusinessException('USER_NOT_FOUND', '指定的租户初始管理员账号不存在或已停用', 404);
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const txDb = drizzle(client, { schema });

      const [existingUserIdent] = await txDb
        .select()
        .from(schema.identities)
        .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, normalizedUsername)))
        .limit(1);

      if (existingUserIdent) {
        if (existingUserIdent.accountId !== dto.ownerAccountId) {
          throw new BusinessException('CONFLICT', `用户名 '${normalizedUsername}' 已被其他账号绑定`, 409);
        }
      } else {
        await client.query('SAVEPOINT sp_insert_identity');
        try {
          await txDb.insert(schema.identities).values({
            id: generateId(ID_PREFIXES.identity),
            accountId: dto.ownerAccountId,
            type: 'username',
            value: normalizedUsername,
            isVerified: true,
            isPrimary: false,
          });
          await client.query('RELEASE SAVEPOINT sp_insert_identity');
        } catch (identErr: any) {
          await client.query('ROLLBACK TO SAVEPOINT sp_insert_identity');
          if (identErr.code === '23505') {
            const [occupied] = await txDb
              .select()
              .from(schema.identities)
              .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, normalizedUsername)))
              .limit(1);
            if (occupied && occupied.accountId === dto.ownerAccountId) {
              // 确认为当前账号自身已持有的全局身份，允许安全复用
            } else {
              throw new BusinessException('CONFLICT', `用户名 '${normalizedUsername}' 已被其他账号绑定或已被并发占用`, 409);
            }
          } else {
            throw identErr;
          }
        }
      }

      const [newTenant] = await txDb
        .insert(schema.tenants)
        .values({
          name: dto.name,
          slug: dto.slug,
          status: 'active',
        })
        .returning();

      const [newMember] = await txDb
        .insert(schema.memberships)
        .values({
          accountId: dto.ownerAccountId,
          tenantId: newTenant.id,
          username: normalizedUsername,
          name: dto.ownerDisplayName ?? normalizedUsername,
          status: 'active',
        })
        .returning();

      const adminRoleId = await this.#initTenantAdminRole(
        newTenant.id,
        newMember.id,
        client,
      );

      await client.query('COMMIT');
      await this.#compliance?.snapshotDefaultForTenant(newTenant.id);
      return {
        tenant: newTenant,
        member: newMember,
        adminRoleId,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async initializeTenantAdminRole(
    tenantId: string,
    memberId?: string,
    client?: pg.PoolClient,
  ) {
    const current = getCurrentSecurityContext();
    if (!current?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '非平台运营严禁直接调用租户管理员初始化', 403);
    }
    return this.#initTenantAdminRole(tenantId, memberId, client);
  }

  async #initTenantAdminRole(
    tenantId: string,
    memberId?: string,
    client?: pg.PoolClient,
  ): Promise<string> {
    const kernelDb = client ? drizzle(client, { schema }) : this.#db;

    const [existingAdminRole] = await kernelDb
      .select()
      .from(schema.roles)
      .where(and(eq(schema.roles.tenantId, tenantId), eq(schema.roles.code, 'admin')))
      .limit(1);

    let adminRoleId: string;
    if (!existingAdminRole) {
      const actor = memberId ?? null;
      const [newAdmin] = await kernelDb
        .insert(schema.roles)
        .values({
          tenantId,
          code: 'admin',
          name: '超级管理员',
          description: '系统内置超级管理员，拥有当前租户最高权限',
          isSuperAdmin: true,
          isSystem: true,
          status: 'active',
          creator: actor,
          updater: actor,
        })
        .returning();
      adminRoleId = newAdmin.id;

      await kernelDb.insert(schema.rolePermissions).values({
        tenantId,
        roleId: adminRoleId,
        permission: '*',
        creator: actor,
        updater: actor,
      });
    } else {
      if (!existingAdminRole.isSystem) {
        throw new BusinessException(
          'CONFLICT',
          '检测到租户内存在非系统内置普通角色 admin，严禁自动提升为超级管理员，请先更名或处理冲突',
          409,
        );
      }
      adminRoleId = existingAdminRole.id;
      if (!existingAdminRole.isSuperAdmin || existingAdminRole.status !== 'active') {
        await kernelDb
          .update(schema.roles)
          .set({ isSuperAdmin: true, status: 'active' })
          .where(eq(schema.roles.id, adminRoleId));
      }
      const [existingWildcard] = await kernelDb
        .select()
        .from(schema.rolePermissions)
        .where(and(eq(schema.rolePermissions.roleId, adminRoleId), eq(schema.rolePermissions.permission, '*')))
        .limit(1);
      if (!existingWildcard) {
        await kernelDb.insert(schema.rolePermissions).values({
          tenantId,
          roleId: adminRoleId,
          permission: '*',
          creator: memberId ?? null,
          updater: memberId ?? null,
        });
      }
    }

    if (memberId) {
      const [existingAssignment] = await kernelDb
        .select()
        .from(schema.roleAssignments)
        .where(
          and(
            eq(schema.roleAssignments.tenantId, tenantId),
            eq(schema.roleAssignments.memberId, memberId),
            eq(schema.roleAssignments.roleId, adminRoleId),
          ),
        )
        .limit(1);

      if (!existingAssignment) {
        await kernelDb.insert(schema.roleAssignments).values({
          tenantId,
          memberId,
          roleId: adminRoleId,
          creator: memberId,
          updater: memberId,
        });
      }
    }

    return adminRoleId;
  }
}
