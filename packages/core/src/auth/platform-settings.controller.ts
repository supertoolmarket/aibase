import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
  type OnModuleInit,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  BusinessException,
  NoopAuditSink,
} from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import {
  accounts,
  identities,
  memberships,
  roleAssignments,
  rolePermissions,
  roles,
  sessions,
  tenants,
} from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { hashPassword } from '../common/utils/password.js';
import { CurrentUser } from './current-user.decorator.js';
import { getDeploymentMode, setDeploymentModeCache } from './deployment.config.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { PlatformOperatorGuard } from './platform-operator.guard.js';
import { SessionService } from './session.service.js';
import {
  ADVANCED_SECURITY_MIN_OPERATORS,
  findSystemTenant,
  patchPlatformSettings,
  readPlatformSettings,
  resolveAdvancedSecurity,
  type LoginMethods,
} from './platform-settings.util.js';
import { Public } from './public.decorator.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import type { RequestContext } from './types.js';

@Controller('platform-settings')
export class PlatformSettingsController implements OnModuleInit {
  private readonly auditSink: AuditSinkSPI;

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
    @Optional() private readonly sessions?: SessionService,
  ) {
    this.auditSink = audit || new NoopAuditSink();
  }

  async onModuleInit(): Promise<void> {
    try {
      const s = await readPlatformSettings(this.db);
      setDeploymentModeCache(s.deploymentMode);
    } catch {
      // 表未就绪时保持默认多租户
    }
  }

  /**
   * 公开接口：登录页 / 注册页 / 安装状态读取平台配置（无需登录态）。
   * - 单租户模式：默认读取唯一业务租户（租户设置）的 logo 与 brandTitle
   * - 多租户模式：若传入 ?tenant=slug 则读取对应租户；否则读取平台系统租户（租户管理中的配置）
   */
  @Public()
  @Get()
  async get(@Query('tenant') tenantSlug?: string) {
    const s = await readPlatformSettings(this.db);
    let brandingTenant: { logo: string | null; settings: Record<string, any> | null } | null = null;
    const trimmedSlug = tenantSlug?.trim();
    if (trimmedSlug) {
      const [found] = await this.db
        .select({ logo: tenants.logo, settings: tenants.settings })
        .from(tenants)
        .where(
          and(
            eq(tenants.slug, trimmedSlug),
            eq(tenants.status, 'active'),
          ),
        )
        .limit(1);
      brandingTenant = (found as any) ?? null;
    } else if (s.deploymentMode === 'singleTenant') {
      const [biz] = await this.db
        .select({ logo: tenants.logo, settings: tenants.settings })
        .from(tenants)
        .where(
          and(
            eq(tenants.isSystem, false),
            eq(tenants.status, 'active'),
          ),
        )
        .orderBy(sql`CASE WHEN ${tenants.slug} = 'default' THEN 0 ELSE 1 END`, tenants.createdAt)
        .limit(1);
      brandingTenant = (biz as any) ?? null;
    } else {
      const sys = await findSystemTenant(this.db);
      brandingTenant = sys ? { logo: sys.logo ?? null, settings: (sys.settings as Record<string, any>) ?? null } : null;
    }

    return {
      loginMethods: s.loginMethods,
      allowRegister: s.allowRegister,
      deploymentMode: s.deploymentMode,
      setupCompleted: s.setupCompleted,
      advancedSecurity: s.advancedSecurity,
      storageSecurity: s.storageSecurity,
      branding: {
        logo: brandingTenant?.logo || null,
        brandTitle: ((brandingTenant?.settings as Record<string, any> | null)?.brandTitle as string | undefined) || null,
      },
    };
  }

  private async countPlatformOperators(): Promise<number> {
    const rows = await this.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(
          eq(accounts.isPlatformOperator, true),
          eq(accounts.status, 'active'),
          isNull(accounts.deletedAt),
        ),
      );
    return rows.length;
  }

  /**
   * 存储安全与防泄密配置（下载频次限流）。仅平台运营可改。
   */
  @UseGuards(JwtAuthGuard)
  @Put('storage-security')
  async updateStorageSecurity(
    @CurrentUser() user: RequestContext,
    @Body() body: { downloadRateLimit?: number },
  ) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可执行此操作', 403);
    }
    const rawLimit = body.downloadRateLimit !== undefined ? Number(body.downloadRateLimit) : 30;
    const limit = Math.max(0, Math.min(10000, Number.isNaN(rawLimit) ? 30 : rawLimit));
    await patchPlatformSettings(this.db, { storageSecurity: { downloadRateLimit: limit } });
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      details: { scope: 'platform-storage-security', storageSecurity: { downloadRateLimit: limit } },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId },
    });
    return { storageSecurity: { downloadRateLimit: limit } };
  }

  /**
   * 平台高级权限（sudo 提权需审批）。仅平台运营可改。
   */
  @UseGuards(JwtAuthGuard)
  @Put('advanced-security')
  async updateAdvancedSecurity(
    @CurrentUser() user: RequestContext,
    @Body() body: { sudoApprovalRequired?: boolean },
  ) {
    if (!user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '仅平台运营可执行此操作', 403);
    }
    const sys = await findSystemTenant(this.db);
    if (!sys) throw new BusinessException('NOT_FOUND', '系统租户不存在', 404);
    const current = await readPlatformSettings(this.db);
    const operatorCount = await this.countPlatformOperators();
    const resolution = resolveAdvancedSecurity(body, current.advancedSecurity, operatorCount);
    if (!resolution.ok) {
      const msg = `sudo 提权需审批要求至少 ${ADVANCED_SECURITY_MIN_OPERATORS} 名平台运营，当前仅 ${resolution.operatorCount} 名，请先添加平台运营`;
      throw new BusinessException('BAD_REQUEST', msg, 400);
    }
    await patchPlatformSettings(this.db, { advancedSecurity: resolution.value });
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      details: { scope: 'platform-advanced-security', advancedSecurity: resolution.value },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId },
    });
    return { advancedSecurity: resolution.value };
  }

  /**
   * 更新平台认证入口策略（登录方式 & 是否开放自助注册）。
   * 多租户模式下仅平台运营可修改；单租户模式下允许持有系统设置/租户管理权限的管理员修改。
   */
  @UseGuards(JwtAuthGuard, PermissionGuard)
  @RequirePermissions(['sys:tenant:manage', 'op:system-settings:edit'], { mode: 'any' })
  @Put()
  async update(
    @CurrentUser() user: RequestContext,
    @Body() body: { loginMethods?: Partial<LoginMethods>; allowRegister?: boolean },
  ) {
    if (getDeploymentMode() !== 'singleTenant' && !user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '多租户模式下仅平台运营可修改全平台登录方式', 403);
    }

    const hasLoginMethods = body?.loginMethods !== undefined;
    const hasAllowRegister = typeof body?.allowRegister === 'boolean';
    let normalized: LoginMethods | undefined;

    if (hasLoginMethods || !hasAllowRegister) {
      const lm = body?.loginMethods;
      normalized = {
        phone: lm?.phone === true,
        email: lm?.email === true,
        username: lm?.username === true,
      };
      if (!normalized.phone && !normalized.email && !normalized.username) {
        throw new BusinessException('BAD_REQUEST', '至少保留一种登录方式开启', 400);
      }
    }

    const sys = await findSystemTenant(this.db);
    if (!sys) throw new BusinessException('NOT_FOUND', '系统租户不存在', 404);
    const current = (sys.settings ?? {}) as Record<string, unknown>;
    const nextAllowRegister = hasAllowRegister ? body.allowRegister === true : current.allowRegister === true;
    const nextSettings: Record<string, unknown> = {
      ...current,
      ...(normalized ? { loginMethods: normalized } : {}),
      ...(hasAllowRegister ? { allowRegister: nextAllowRegister } : {}),
    };

    await this.db
      .update(tenants)
      .set({
        settings: nextSettings,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(tenants.id, sys.id));
    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      details: {
        scope: 'platform-settings',
        ...(normalized ? { loginMethods: normalized } : {}),
        ...(hasAllowRegister ? { allowRegister: nextAllowRegister } : {}),
      },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });
    return {
      ...(normalized ? { loginMethods: normalized } : {}),
      allowRegister: nextAllowRegister,
    };
  }

  /**
   * 单租户 → 多租户 升级（系统设置页「升级多租户」）。
   * 全流程原子事务包裹，提交后再更新内存缓存与写入审计日志。
   */
  @UseGuards(JwtAuthGuard, PermissionGuard)
  @RequirePermissions(['sys:tenant:manage', 'op:system-settings:upgrade'], { mode: 'any' })
  @Post('upgrade')
  async upgradeToMultiTenant(
    @CurrentUser() user: RequestContext,
    @Body()
    body: {
      operatorIdentifier?: string;
      operatorPassword?: string;
      operatorDisplayName?: string;
    },
  ) {
    if (getDeploymentMode() !== 'singleTenant') {
      throw new BusinessException('BAD_REQUEST', '当前已是多租户部署模式，无需升级', 400);
    }

    const identifier = body.operatorIdentifier?.trim();
    const password = body.operatorPassword ?? '';
    const displayName = body.operatorDisplayName?.trim() || '平台运营';
    if (!identifier) {
      throw new BusinessException('BAD_REQUEST', '请填写平台运营登录标识（手机号或邮箱）', 400);
    }
    if (password.length < 8) {
      throw new BusinessException('BAD_REQUEST', '平台运营密码至少 8 位', 400);
    }

    const type = identifier.includes('@') ? 'email' : 'phone';
    const value = type === 'email' ? identifier.toLowerCase() : identifier;
    if (type === 'phone' && !/^\d{5,20}$/.test(value)) {
      throw new BusinessException('BAD_REQUEST', '手机号格式不正确', 400);
    }
    if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      throw new BusinessException('BAD_REQUEST', '邮箱格式不正确', 400);
    }

    const passwordHash = await hashPassword(password);

    const acc = await this.db.transaction(async (tx) => {
      const currentSettings = await readPlatformSettings(tx);
      if (currentSettings.deploymentMode !== 'singleTenant') {
        throw new BusinessException('BAD_REQUEST', '当前已是多租户部署模式，无需升级', 400);
      }

      const sys = await findSystemTenant(tx);
      if (!sys) throw new BusinessException('NOT_FOUND', '系统租户不存在', 404);

      const [dup] = await tx
        .select({ id: identities.id })
        .from(identities)
        .where(and(eq(identities.type, type), eq(identities.value, value)))
        .limit(1);
      if (dup) {
        throw new BusinessException('BAD_REQUEST', '该登录标识已被其他账号使用', 400);
      }

      const [createdAcc] = await tx
        .insert(accounts)
        .values({
          id: generateId(ID_PREFIXES.account),
          displayName,
          passwordHash,
          isPlatformOperator: true,
          status: 'active',
        })
        .returning();
      const [ident] = await tx
        .insert(identities)
        .values({
          id: generateId(ID_PREFIXES.identity),
          accountId: createdAcc.id,
          type,
          value,
          isVerified: true,
          isPrimary: true,
        })
        .returning();
      await tx
        .update(accounts)
        .set({ primaryIdentityId: ident.id })
        .where(eq(accounts.id, createdAcc.id));

      const [mem] = await tx
        .insert(memberships)
        .values({
          id: generateId(ID_PREFIXES.membership),
          accountId: createdAcc.id,
          tenantId: sys.id,
          name: displayName,
          nickname: displayName,
          i18n_name: { zh_cn: '平台运营', en_us: 'Platform Ops', ja_jp: 'プラットフォーム運用' },
          status: 'active',
        })
        .returning();

      const [opRole] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, sys.id), eq(roles.code, 'platform_operator')))
        .limit(1);

      let opRoleId = opRole?.id;
      if (!opRoleId) {
        const [createdRole] = await tx
          .insert(roles)
          .values({
            id: generateId(ID_PREFIXES.role),
            tenantId: sys.id,
            code: 'platform_operator',
            name: '平台运营',
            isSuperAdmin: true,
            isSystem: true,
            status: 'active',
          })
          .returning();
        opRoleId = createdRole.id;
        await tx
          .insert(rolePermissions)
          .values({
            id: generateId(ID_PREFIXES.rolePermission),
            tenantId: sys.id,
            roleId: opRoleId,
            permission: '*',
          })
          .onConflictDoNothing();
      }

      await tx
        .insert(roleAssignments)
        .values({
          id: generateId(ID_PREFIXES.roleAssignment),
          tenantId: sys.id,
          roleId: opRoleId,
          memberId: mem.id,
        })
        .onConflictDoNothing();

      await patchPlatformSettings(tx, { deploymentMode: 'multiTenant' });
      return createdAcc;
    });

    setDeploymentModeCache('multiTenant');

    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      targetId: acc.id,
      details: {
        event: 'upgrade_to_multitenant',
        operatorAccountId: acc.id,
        operatorIdentifier: value,
      },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });

    return {
      upgraded: true,
      restartRequired: false,
      operatorIdentifier: value,
      operatorAccountId: acc.id,
    };
  }

  // ===================== 平台运营（超管）管理 =====================

  /** 列出全部活跃平台运营账号 */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Get('operators')
  async listOperators() {
    const sys = await findSystemTenant(this.db);
    const opRows = await this.db
      .select({
        accountId: accounts.id,
        displayName: accounts.displayName,
        primaryIdentityId: accounts.primaryIdentityId,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.isPlatformOperator, true),
          eq(accounts.status, 'active'),
          isNull(accounts.deletedAt),
        ),
      );
    if (opRows.length === 0) return [];

    const opIds = opRows.map((r) => r.accountId);
    const [identRows, memRows] = await Promise.all([
      this.db
        .select({
          id: identities.id,
          accountId: identities.accountId,
          value: identities.value,
          isPrimary: identities.isPrimary,
        })
        .from(identities)
        .where(inArray(identities.accountId, opIds)),
      sys
        ? this.db
            .select({
              accountId: memberships.accountId,
              name: memberships.name,
              i18n_name: memberships.i18n_name,
            })
            .from(memberships)
            .where(and(eq(memberships.tenantId, sys.id), inArray(memberships.accountId, opIds)))
        : Promise.resolve([]),
    ]);

    const identById = new Map<string, string>();
    const identByAcc = new Map<string, string>();
    for (const i of identRows) {
      identById.set(i.id, i.value);
      if (!identByAcc.has(i.accountId) || i.isPrimary) {
        identByAcc.set(i.accountId, i.value);
      }
    }
    const memByAcc = new Map(memRows.map((m) => [m.accountId, m]));

    return opRows.map((r) => {
      const m = memByAcc.get(r.accountId);
      const phone =
        (r.primaryIdentityId ? identById.get(r.primaryIdentityId) : null) ??
        identByAcc.get(r.accountId) ??
        null;
      return {
        accountId: r.accountId,
        displayName: r.displayName,
        name: m?.name ?? null,
        i18n_name: m?.i18n_name ?? null,
        phone,
      };
    });
  }

  /**
   * 设置/取消平台运营身份（仅平台运营可操作）
   * 原子双写 accounts.isPlatformOperator 与系统租户 platform_operator 角色分配；
   * 禁止移除最后 1 名运营官；开启 Sudo 双人审批时禁止降至 < 2 名；降权后立即吊销其全部会话。
   */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Put('operators')
  async setOperator(
    @CurrentUser() user: RequestContext,
    @Body() body: { accountId: string; isOperator: boolean },
  ) {
    const accountId = body?.accountId?.trim();
    const isOperator = body?.isOperator === true;
    if (!accountId) {
      throw new BusinessException('BAD_REQUEST', 'accountId 不可为空', 400);
    }

    const targetAcc = await this.db.transaction(async (tx) => {
      const [acc] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
        .limit(1);
      if (!acc) {
        throw new BusinessException('NOT_FOUND', `账号不存在: ${accountId}`, 404);
      }
      if (isOperator && acc.status !== 'active') {
        throw new BusinessException('BAD_REQUEST', '仅可为正常启用状态的账号授予平台运营身份', 400);
      }

      if (!isOperator && acc.isPlatformOperator) {
        const activeOps = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(
            and(
              eq(accounts.isPlatformOperator, true),
              eq(accounts.status, 'active'),
              isNull(accounts.deletedAt),
            ),
          );
        const remainingCount = activeOps.filter((o) => o.id !== accountId).length;
        if (remainingCount < 1) {
          throw new BusinessException('BAD_REQUEST', '系统至少需要保留 1 名活跃平台运营', 400);
        }
        const currentSettings = await readPlatformSettings(tx);
        if (
          currentSettings.advancedSecurity.sudoApprovalRequired &&
          remainingCount < ADVANCED_SECURITY_MIN_OPERATORS
        ) {
          throw new BusinessException(
            'BAD_REQUEST',
            `已开启 Sudo 提权双人审批，平台运营人数不可少于 ${ADVANCED_SECURITY_MIN_OPERATORS} 人`,
            400,
          );
        }
      }

      await tx
        .update(accounts)
        .set({ isPlatformOperator: isOperator, updatedAt: new Date().toISOString() })
        .where(eq(accounts.id, accountId));

      const sys = await findSystemTenant(tx);
      if (sys) {
        let [opRole] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.tenantId, sys.id), eq(roles.code, 'platform_operator')))
          .limit(1);

        if (!opRole && isOperator) {
          const [createdRole] = await tx
            .insert(roles)
            .values({
              id: generateId(ID_PREFIXES.role),
              tenantId: sys.id,
              code: 'platform_operator',
              name: '平台运营',
              isSuperAdmin: true,
              isSystem: true,
              status: 'active',
            })
            .returning({ id: roles.id });
          opRole = createdRole;
          await tx
            .insert(rolePermissions)
            .values({
              id: generateId(ID_PREFIXES.rolePermission),
              tenantId: sys.id,
              roleId: opRole.id,
              permission: '*',
            })
            .onConflictDoNothing();
        }

        if (opRole) {
          const [mem] = await tx
            .select({ id: memberships.id })
            .from(memberships)
            .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, sys.id)))
            .limit(1);

          if (isOperator) {
            const memberId =
              mem?.id ??
              (
                await tx
                  .insert(memberships)
                  .values({
                    id: generateId(ID_PREFIXES.membership),
                    accountId,
                    tenantId: sys.id,
                    name: acc.displayName || '平台运营',
                    nickname: acc.displayName,
                    status: 'active',
                  })
                  .returning({ id: memberships.id })
              )[0].id;
            await tx
              .insert(roleAssignments)
              .values({
                id: generateId(ID_PREFIXES.roleAssignment),
                tenantId: sys.id,
                roleId: opRole.id,
                memberId,
              })
              .onConflictDoNothing();
          } else if (mem) {
            await tx
              .delete(roleAssignments)
              .where(
                and(
                  eq(roleAssignments.tenantId, sys.id),
                  eq(roleAssignments.roleId, opRole.id),
                  eq(roleAssignments.memberId, mem.id),
                ),
              );
          }
        }
      }

      return acc;
    });

    // 取消平台运营身份时立即吊销其全部会话，使旧 JWT 中的 isPlatformOperator 立即失效
    if (!isOperator && this.sessions) {
      await this.sessions.revokeByAccountExcept(accountId, null, 'operator_revoked');
    }

    await this.auditSink.logOperation({
      action: 'COMPLIANCE_CHANGE',
      targetType: 'platform',
      targetId: accountId,
      details: {
        event: isOperator ? 'platform_operator_added' : 'platform_operator_removed',
        targetDisplayName: targetAcc.displayName,
      },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });

    return { ok: true, accountId, isOperator };
  }

  // ===================== 平台全局账号治理 =====================

  /** 账号列表（默认不含已删；includeDeleted=true 含已删） */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Get('accounts')
  async listAccounts(@Query('includeDeleted') includeDeleted?: string) {
    const rows = await this.db
      .select({
        id: accounts.id,
        displayName: accounts.displayName,
        avatar: accounts.avatar,
        status: accounts.status,
        isPlatformOperator: accounts.isPlatformOperator,
        mfaEnabled: accounts.mfaEnabled,
        deletedAt: accounts.deletedAt,
        createdAt: accounts.createdAt,
        updatedAt: accounts.updatedAt,
        primaryIdentityId: accounts.primaryIdentityId,
      })
      .from(accounts)
      .orderBy(desc(accounts.createdAt));

    const [allIdentities, memberRows] = await Promise.all([
      this.db.select().from(identities),
      this.db
        .select({
          accountId: memberships.accountId,
          tenantId: tenants.id,
          tenantName: tenants.name,
          isSystem: tenants.isSystem,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(ne(memberships.status, 'disabled')),
    ]);

    const identByAccount = new Map<string, { value: string; type: string }>();
    const identById = new Map<string, { value: string; type: string }>();
    for (const i of allIdentities) {
      identById.set(i.id, { value: i.value, type: i.type });
      if (!identByAccount.has(i.accountId) || i.isPrimary) {
        identByAccount.set(i.accountId, { value: i.value, type: i.type });
      }
    }

    const tenantsByAccount = new Map<
      string,
      Array<{ id: string; name: string; isSystem: boolean }>
    >();
    for (const m of memberRows) {
      const list = tenantsByAccount.get(m.accountId) ?? [];
      list.push({ id: m.tenantId, name: m.tenantName, isSystem: m.isSystem });
      tenantsByAccount.set(m.accountId, list);
    }

    const filtered = includeDeleted === 'true' ? rows : rows.filter((r) => r.deletedAt === null);

    return filtered.map((r) => {
      const ident =
        (r.primaryIdentityId ? identById.get(r.primaryIdentityId) : null) ??
        identByAccount.get(r.id);
      return {
        ...r,
        primaryIdentifier: ident?.value ?? null,
        identityType: ident?.type ?? null,
        isPlatformOperator: Boolean(r.isPlatformOperator),
        tenants: tenantsByAccount.get(r.id) ?? [],
      };
    });
  }

  /** 软删除账号（禁登录、可恢复，并即时吊销其全部会话） */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Delete('accounts/:id')
  async softDeleteAccount(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    await this.assertAccountDeletable(id, user.accountId);
    const now = new Date().toISOString();
    await this.db
      .update(accounts)
      .set({ status: 'deleted', deletedAt: now, updatedAt: now })
      .where(eq(accounts.id, id));

    if (this.sessions) {
      await this.sessions.revokeByAccountExcept(id, null, 'account_deleted');
    }

    await this.auditSink.logOperation({
      action: 'DELETE',
      targetType: 'account',
      targetId: id,
      details: { event: 'account_soft_deleted' },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });
    return { id, deleted: true };
  }

  /** 恢复已软删账号 */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Post('accounts/:id/restore')
  async restoreAccount(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    const [acc] = await this.db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
    if (!acc) throw new BusinessException('NOT_FOUND', `账号不存在: ${id}`, 404);
    if (!acc.deletedAt) {
      throw new BusinessException('BAD_REQUEST', '该账号未处于已删除状态', 400);
    }
    await this.db
      .update(accounts)
      .set({ status: 'active', deletedAt: null, updatedAt: new Date().toISOString() })
      .where(eq(accounts.id, id));

    await this.auditSink.logOperation({
      action: 'UPDATE',
      targetType: 'account',
      targetId: id,
      details: { event: 'account_restored' },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });
    return { id, restored: true };
  }

  /**
   * 永久物理清除账号（不可恢复）。
   * 若账号在其他租户仍是活跃成员且未传 confirm=true，返回 409 CONFIRM_REQUIRED 及活跃成员名单。
   */
  @UseGuards(JwtAuthGuard, PlatformOperatorGuard)
  @Delete('accounts/:id/purge')
  async purgeAccount(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Query('confirm') confirm?: string,
  ) {
    const acc = await this.assertAccountDeletable(id, user.accountId);

    if (confirm !== 'true') {
      const activeMembers = await this.db
        .select({
          tenantId: memberships.tenantId,
          tenantName: tenants.name,
          nickname: memberships.nickname,
          status: memberships.status,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.accountId, id), ne(memberships.status, 'disabled')));
      if (activeMembers.length > 0) {
        throw new BusinessException(
          'CONFIRM_REQUIRED',
          '账号在其他租户仍是活跃成员，请确认后重试',
          { httpStatus: 409, extra: { warnings: activeMembers } },
        );
      }
    }

    const activeSessionIds = await this.db.transaction(async (tx) => {
      const activeSessions = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.accountId, id), isNull(sessions.revokedAt)));
      const sessionIds = activeSessions.map((s) => s.id);

      const ms = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(eq(memberships.accountId, id));
      const memberIds = ms.map((m) => m.id);
      if (memberIds.length > 0) {
        await tx.delete(roleAssignments).where(inArray(roleAssignments.memberId, memberIds));
        // 解耦清理可选插件表 admin_member_departments（若 org 插件已安装）
        const regDept = await tx.execute<{ exists: string | null }>(
          sql`SELECT to_regclass('admin_member_departments')::text AS exists`,
        );
        if (regDept.rows[0]?.exists) {
          await tx.execute(
            sql`DELETE FROM admin_member_departments WHERE member_id IN (${sql.join(
              memberIds.map((m) => sql`${m}`),
              sql`, `,
            )})`,
          );
        }
      }
      // 解耦清理未来 M4-04 Sudo 表（若已存在）
      for (const table of ['admin_sudo_requests', 'admin_sudo_sessions'] as const) {
        const reg = await tx.execute<{ exists: string | null }>(
          sql`SELECT to_regclass(${table})::text AS exists`,
        );
        if (reg.rows[0]?.exists) {
          await tx.execute(sql`DELETE FROM ${sql.raw(table)} WHERE account_id = ${id}`);
        }
      }
      await tx.delete(accounts).where(eq(accounts.id, id));
      return sessionIds;
    });

    if (this.sessions && activeSessionIds.length > 0) {
      await this.sessions.publishKickedEvents(id, activeSessionIds);
    }

    await this.auditSink.logOperation({
      action: 'DELETE',
      targetType: 'account',
      targetId: id,
      details: { event: 'account_purged', displayName: acc.displayName },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });
    return { id, purged: true };
  }

  /** 防误删校验：不能删自己、不能删平台运营（须先移除其身份） */
  private async assertAccountDeletable(accountId: string, actorAccountId: string) {
    const [acc] = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!acc) throw new BusinessException('NOT_FOUND', `账号不存在: ${accountId}`, 404);
    if (accountId === actorAccountId) {
      throw new BusinessException('BAD_REQUEST', '不能删除自己的账号', 400);
    }
    if (acc.isPlatformOperator) {
      throw new BusinessException(
        'BAD_REQUEST',
        '该账号是平台运营，请先在平台运营管理中移除其身份',
        400,
      );
    }
    return acc;
  }
}
