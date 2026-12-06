import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq, ne, isNotNull, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
// @ts-ignore
import { authenticator } from 'otplib';
import { BusinessException } from '@stm/admin-common';
import { AUDIT_SINK_SPI, type AuditSinkSPI, NoopAuditSink } from '@stm/admin-common';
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
import { MenuLayoutService } from './menu-layout.service.js';
import { readAllowRegister, readLoginMethods } from './platform-settings.util.js';
import { decryptSecret } from './crypto.js';
import { verifyPassword, hashPassword } from '../common/utils/password.js';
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
    authenticator.options = { window: 1 };
  }

  /** 注册新账号 */
  async register(dto: RegisterDto) {
    const allowRegister = await readAllowRegister(this.#db);
    if (!allowRegister) {
      throw new BusinessException('AUTH_REGISTER_DISABLED', '当前系统未开放自助注册，请联系管理员添加账号', {
        httpStatus: 403,
        i18nKey: 'errors:error.auth_register_disabled',
      });
    }

    const rawIdentifier = dto.identifier.trim();
    const isEmail = rawIdentifier.includes('@');
    const identifierValue = isEmail ? rawIdentifier.toLowerCase() : rawIdentifier;
    const type = isEmail ? 'email' : 'phone';

    // 检查标识是否已被占用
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

  /** 登录：验证凭证 → 返回账号令牌与租户列表（带暴力破解防护与限流拦截） */
  async login(dto: LoginDto, meta?: SessionMeta) {
    // 1. 入口频率与锁定检查
    await this.#rateLimiter?.checkLimitAsync?.(dto.identifier, meta?.ip);

    let account: AccountRow | null = null;

    // 2. 先查全局身份标识（手机号 / 邮箱 / 用户名，强唯一约束防跨租户重名碰撞）
    const rawIdentifier = dto.identifier.trim();
    const isEmail = rawIdentifier.includes('@');
    const isPhone = !isEmail && /^\d+$/.test(rawIdentifier);
    const type = isEmail ? 'email' : (isPhone ? 'phone' : 'username');
    const lookupIdentifier = isEmail ? rawIdentifier.toLowerCase() : rawIdentifier;

    // 校验平台登录方式开关（未开启的登录通道统一返回模糊凭证错误，避免暴露平台安全配置）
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
    } else {
      // 3. 兜底查全局唯一存储函数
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

    // 凭证通过：清除限流记录
    await this.#rateLimiter?.clearFailureAsync?.(dto.identifier, meta?.ip);

    // 若启用了 MFA：返回挑战令牌（严格绑定当前凭据版本哈希）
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

  /** MFA 二次校验：真实 TOTP 解密校验与限流 */
  async verifyLoginMfa(mfaToken: string, code: string, meta?: SessionMeta) {
    const mfaData = this.#token.verifyMfaToken(mfaToken);
    if (!mfaData || !mfaData.accountId) {
      throw new BusinessException('UNAUTHORIZED', 'MFA 会话已过期，请重新登录');
    }
    const accountId = mfaData.accountId;

    // 入口防爆破限流
    await this.#rateLimiter?.checkLimitAsync?.(accountId, meta?.ip);

    const [account] = await this.#db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
    if (!account || account.status !== 'active') {
      throw new BusinessException('UNAUTHORIZED', '账号不可用或已被停用');
    }

    // 强校验 MFA 凭据版本：改密使旧 MFA 挑战立即失效
    const currentCv = computeCredentialVersion(account.passwordHash);
    if (!mfaData.cv || mfaData.cv !== currentCv) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', '凭据或密码已变更，两步验证挑战已失效，请重新登录');
    }

    if (!account.mfaEnabled || !account.mfaSecret) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      throw new BusinessException('UNAUTHORIZED', '该账号尚未正确初始化两步验证密钥');
    }

    // 解密 TOTP 密钥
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

    // 真实 TOTP 校验（容忍 1 个时间步长 ±30s 漂移）
    let verified = false;
    try {
      verified = authenticator.verify({ token: cleanCode, secret: plainSecret });
    } catch {
      verified = false;
    }

    if (!verified) {
      await this.#rateLimiter?.recordFailureAsync?.(accountId, meta?.ip, accountId);
      await this.#auditSink.logLogin({
        eventType: 'LOGIN_FAILURE',
        account: account.id,
        reason: 'mfa_code_invalid',
        ctx: { actorAccount: account.id, clientIp: meta?.ip ?? undefined, userAgent: meta?.userAgent ?? undefined },
      });
      throw new BusinessException('UNAUTHORIZED', '动态验证码错误或已失效');
    }

    // MFA 验证通过：清除限流记录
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

  /** 手动解锁账号（同步内存与 PG 持久化限流窗口） */
  async unlockAccount(identifier: string): Promise<boolean> {
    return this.#rateLimiter.unlock(identifier);
  }

  /** 租户列表 */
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

  /** 选/切租户：签发 Access Token 与 Refresh Session（强制阻断待改密账号） */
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

    // 内核连接事务内原子完成账号锁定与版本核验、成员核验、平台运营成员补建及会话签发
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [accountId]);

      // 1. 统一全局加锁顺序：先行级排他锁锁定账号 (FOR UPDATE)
      const accRes = await client.query(
        'SELECT * FROM admin_accounts WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [accountId],
      );
      const acc = accRes.rows[0];
      if (!acc || acc.status !== 'active') {
        throw new BusinessException('UNAUTHORIZED', '账号不存在或已被停用');
      }

      // 2. 服务端强拦截：必须先完成初始密码修改
      if (acc.password_reset_required) {
        throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能进入租户');
      }

      // 3. 强核验账号令牌凭据版本与在途租户会话有效性（杜绝旧令牌/已吊销会话在途签发新会话）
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
        // 关键安全原则：强一致性行级排他锁核验当前租户会话存活状态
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

      let [m] = await kernelDb
        .select()
        .from(memberships)
        .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, tenantId)))
        .limit(1);

      // 平台运营如果不存在成员关系，自动为其创建
      if (!m && isOperator) {
        [m] = await kernelDb
          .insert(memberships)
          .values({
            accountId,
            tenantId,
            name: acc.display_name || '平台管理员',
            nickname: acc.display_name,
            status: 'active',
          })
          .returning();
      }

      if (!m || m.status !== 'active') {
        throw new BusinessException('FORBIDDEN', '你不属于该租户或成员已停用');
      }

      const [t] = await kernelDb.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!t || t.status !== 'active') {
        throw new BusinessException('FORBIDDEN', '租户不可用');
      }

      // 双版本锚定准入升级守卫核验
      const tenantPolicy = (t.settings as any)?.securityPolicy;
      const targetPolicyVersion = tenantPolicy?.policyVersion ?? 1;
      const accountCv = acc.credential_version ?? 1;
      const verifiedCv = m.verifiedCredentialVersion ?? 1;
      const verifiedPv = m.verifiedPolicyVersion ?? 1;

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

      // 复用当前内核特权连接发放会话，单事务提交
      const {
        id: sessionId,
        token: refreshToken,
        revokedSessionIds,
      } = await this.#sessions.issue(accountId, tenantId, m.id, meta, client);
      const ttlMin = this.#compliance?.getConfig(tenantId).session.accessTokenTtlMin;
      const accessToken = this.#token.signAccessToken(accountId, tenantId, m.id, sessionId, isOperator, ttlMin);

      await client.query('COMMIT');
      if (revokedSessionIds.length > 0) {
        await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);
      }

      return {
        sessionId,
        accessToken,
        refreshToken,
        member: {
          id: m.id,
          name: m.name,
          i18n_name: m.i18n_name,
          nickname: m.nickname,
          status: m.status,
          username: m.username,
        },
        tenant: {
          id: t.id,
          name: t.name,
          i18n_name: t.i18n_name,
          slug: t.slug,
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

  /** 刷新令牌 */
  async refresh(rawToken: string | undefined, meta: SessionMeta) {
    const rotated = await this.#sessions.rotate(rawToken ?? '', meta);
    if (!rotated) throw new BusinessException('AUTH_TOKEN_EXPIRED', '登录已过期，请重新登录');

    const s = rotated.session;
    if (!s.currentTenantId || !s.currentMemberId) {
      throw new BusinessException('UNAUTHORIZED', '会话未选择租户');
    }

    const [acc] = await this.#db.select({ isPlatformOperator: accounts.isPlatformOperator }).from(accounts).where(eq(accounts.id, s.accountId)).limit(1);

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

  /** 登出 */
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

  /** 当前账号信息 */
  async me(ctx: RequestContext) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '安全上下文缺失：未通过身份认证的主体禁止查询账号资料');
    }
    if (current.accountId !== ctx?.accountId) {
      throw new BusinessException('FORBIDDEN', '主体身份不匹配，禁止越权查询其他账号信息');
    }
    // 铁律：当前租户仅依据经过认证的可信安全上下文，严禁从未受信任的调用参数回退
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
      // 成员查询同时强约束当前认证账号、目标租户及成员记录，严禁跨租户越权探测其他成员资料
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
      if (m) {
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
        rolesList = perms.roles;
        permsList = perms.permissions;
        dataScope = perms.dataScope;
        fieldModes = perms.fieldModes;
      } else if (current.isPlatformOperator) {
        const defaultPerms = await this.#permissionService.getMyPermissions(
          undefined,
          effectiveTenantId,
          true,
        );
        for (const p of defaultPerms) {
          if (p.type === 'field') {
            fieldModes[p.code] = 'editable';
          }
        }
      }
      if (t) {
        result.tenant = {
          id: t.id,
          name: t.name,
          i18n_name: t.i18n_name,
          slug: t.slug,
          logo: t.logo,
          brandTitle: (t.settings as any)?.brandTitle ?? null,
        };
      }
      if (this.#menuLayout) {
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

  /** 修改密码（严格从不可伪造的内部安全上下文校验操作主体与会话，全流程强一致性事务原子完成） */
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

      // 关键架构原则：统一全局加锁顺序，以确定顺序锁定涉及的账号
      // 若操作人代他人改密，需同时锁定操作人账号与目标账号（按 ID 字典序升序加锁，彻底根除交叉死锁）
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
        // 关键安全校验：重新核验操作人是否具备有效的平台运营身份
        const isOperator = Boolean(callerAcc.is_platform_operator);
        if (!isOperator) {
          throw new BusinessException('FORBIDDEN', '非平台运营禁止修改其他账号密码');
        }

        // 铁律：平台运营处于待改密状态时严禁修改其他账号密码，必须先完成自身改密
        if (callerAcc.password_reset_required) {
          throw new BusinessException('FORBIDDEN', '平台运营处于待改密状态，严禁修改其他账号密码，必须先修改自身密码');
        }

        // 强核验操作人的在途凭据与会话有效性（杜绝操作人在改密或会话吊销后仍旧执行代改密）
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

        // 同一事务内原子更新目标账号密码并吊销目标账号全部已有会话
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

      // 主体修改自身密码：根据可信认证上下文严格区分租户会话阶段与账号令牌阶段
      if (current.tokenType === 'access') {
        const callerSessionId = current.sessionId;
        if (!callerSessionId) {
          throw new BusinessException('UNAUTHORIZED', '当前租户会话缺失，无法完成改密');
        }

        // 统一在锁定账号之后，行级排他锁权威核验当前租户会话存活状态
        const activeSession = await this.#sessions.findById(callerSessionId, accountId, client, true);
        if (
          !activeSession ||
          !activeSession.currentTenantId ||
          !activeSession.currentMemberId ||
          activeSession.revokedAt ||
          new Date(activeSession.expiresAt).getTime() <= Date.now()
        ) {
          // 会话已失效、被吊销或缺少租户上下文：严禁更新密码与签发令牌，直接抛错回滚事务！
          throw new BusinessException('UNAUTHORIZED', '当前租户会话已失效或被吊销，请重新登录');
        }

        // 同一事务内：吊销除当前保留会话之外的所有其他设备会话
        const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, activeSession.id, 'password_change', client);

        // 同一事务内：原子更新账号密码与状态
        const [updatedAcc] = await kernelDb
          .update(accounts)
          .set({
            passwordHash,
            credentialVersion: acc.credential_version + 1,
            passwordResetRequired: false,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(accounts.id, accountId))
          .returning();

        await client.query('COMMIT');
        await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);

        // 换发绑定当前会话的最新租户访问令牌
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

      // 账号令牌阶段（待改密/选租户前）：
      // 强校验在途请求的凭据版本 cv，防并发覆盖已更新的密码
      const currentCv = computeCredentialVersion(acc.password_hash);
      if (!current.credentialVersion || current.credentialVersion !== currentCv) {
        throw new BusinessException('UNAUTHORIZED', '账号凭据版本已失效，请重新登录');
      }

      // 同一事务内吊销该账号所有历史残留会话并更新密码
      const revokedSessionIds = await this.#sessions.revokeByAccountExcept(accountId, null, 'password_change', client);

      const [updatedAcc] = await kernelDb
        .update(accounts)
        .set({
          passwordHash,
          credentialVersion: acc.credential_version + 1,
          passwordResetRequired: false,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(accounts.id, accountId))
        .returning();

      await client.query('COMMIT');
      await this.#sessions.publishKickedEvents(accountId, revokedSessionIds);

      // 换发携带最新凭据版本 cv 的账号令牌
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
   * 凭据安全合规升级核验（双版本锚定准入，合规核验优先防跨租户循环改密）
   */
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

      // 强核验调用者携带的凭据有效性，杜绝伪造或已失效令牌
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
        // 分支一（当前密码已合规——防跨租户循环改密）：仅更新当前成员的达标记录，不改密不递增全局版本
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

      // 分支二（当前密码不合规——按需升级改密验证）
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

      // 改密安全收敛：统一收口会话吊销，事务内吊销当前自然人名下所有存量有效会话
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

  /**
   * 可信租户创建与管理员原子初始化流程（单一事实来源 SSOT）
   * 仅限平台运营安全上下文执行，严禁从参数回退或伪造
   */
  async createTenantWithAdmin(dto: CreateTenantDto) {
    // 强制执行用户名业务契约校验（防绕过 HTTP ValidationPipe 直接调用认证服务漏洞）
    const normalizedUsername = assertValidUsername(dto.ownerUsername);

    const current = getCurrentSecurityContext();
    if (!current?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '非平台运营严禁创建租户与初始化管理员', 403);
    }

    // 从数据库权威核查调用方账号状态（防待改密绕过与未激活调用）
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

    // 核验目标管理员账号有效性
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

      // 1. 事务内校验并维护 ownerUsername 全局登录身份契约（支持高并发重试与冲突转换）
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
        // 使用 SAVEPOINT 保护并发插入，防止 23505 导致整个 Postgres 事务进入 abort 状态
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
            // 并发冲突：重新核查所有者
            const [occupied] = await txDb
              .select()
              .from(schema.identities)
              .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, normalizedUsername)))
              .limit(1);
            if (occupied && occupied.accountId === dto.ownerAccountId) {
              // 确认为当前账号自身已持有的全局身份，允许安全复用
            } else {
              // 关键安全阻断：若查到已被其他账号占用，或在 REPEATABLE READ 快照隔离下因可见性查不到并发提交者，均严格阻断！
              throw new BusinessException('CONFLICT', `用户名 '${normalizedUsername}' 已被其他账号绑定或已被并发占用`, 409);
            }
          } else {
            throw identErr;
          }
        }
      }

      // 2. 创建租户
      const [newTenant] = await txDb
        .insert(schema.tenants)
        .values({
          name: dto.name,
          slug: dto.slug,
          status: 'active',
        })
        .returning();

      // 3. 创建首个活跃成员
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

      // 4. 私有原子初始化超管角色、通配符权限并绑定（严禁外部传参绕过）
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

  /**
   * 初始化租户超级管理员角色并绑定成员（外部公开入口）
   * 必须强校验当前经过认证的安全上下文是否具备平台运营权限，无任何布尔绕过参数
   */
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

  /** 内核私有实现：原子初始化超管角色、通配符权限并绑定成员（严禁外部调用） */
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
      // 关键防提权拦截：若已有 admin 角色是非系统普通角色，严禁直接提权！安全阻断！
      if (!existingAdminRole.isSystem) {
        throw new BusinessException(
          'CONFLICT',
          '检测到租户内存在非系统内置普通角色 admin，严禁自动提升为超级管理员，请先更名或处理冲突',
          409,
        );
      }
      adminRoleId = existingAdminRole.id;
      // 确保超管标记与启用状态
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
      // 关键修复：联合 tenantId + memberId + adminRoleId 检查绑定，避免误判已有普通角色的成员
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
