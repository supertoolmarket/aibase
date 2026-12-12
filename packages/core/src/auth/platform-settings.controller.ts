import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Patch,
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
  validateLoginIdentifier,
} from '@supertoolmarket/admin-common';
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
import { InstanceOperatorGuard } from './instance-operator.guard.js';
import { SessionService } from './session.service.js';
import {
  resetAccountPasswordWithRevocation,
  upsertAccountIdentifiers,
} from './account-credential.util.js';
import {
  ADVANCED_SECURITY_MIN_OPERATORS,
  defaultLoginMethods,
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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Put('storage-security')
  async updateStorageSecurity(
    @CurrentUser() user: RequestContext,
    @Body() body: { downloadRateLimit?: number },
  ) {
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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard, PermissionGuard)
  @RequirePermissions(['sys:tenant:manage', 'op:system-settings:edit'], { mode: 'any' })
  @Put()
  async update(
    @CurrentUser() user: RequestContext,
    @Body() body: { loginMethods?: Partial<LoginMethods>; allowRegister?: boolean },
  ) {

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
    await patchPlatformSettings(this.db, {
      ...(normalized ? { loginMethods: normalized } : {}),
      allowRegister: nextAllowRegister,
    });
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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard, PermissionGuard)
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
    if ((await readPlatformSettings(this.db)).deploymentMode !== 'singleTenant') {
      throw new BusinessException('BAD_REQUEST', '当前已是多租户部署模式，无需升级', 400);
    }

    const identifier = body?.operatorIdentifier;
    const password = body?.operatorPassword ?? '';
    const displayName = typeof body?.operatorDisplayName === 'string' ? body.operatorDisplayName.trim() || '平台运营' : '平台运营';
    if (typeof password !== 'string' || password.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
      throw new BusinessException('BAD_REQUEST', '平台运营密码至少 8 位且需同时包含字母和数字', 400);
    }
    const parsed = validateLoginIdentifier(identifier, {phone:true,email:true,username:true});
    if (!parsed.ok) throw new BusinessException('BAD_REQUEST', parsed.message, 400);
    const { type, value } = parsed;
    const passwordHash = await hashPassword(password);

    const acc = await this.db.transaction(async (tx) => {
      const sys = await findSystemTenant(tx);
      if (!sys) throw new BusinessException('NOT_FOUND', '系统租户不存在', 404);
      // Serialize concurrent upgrades and re-read the committed deployment mode under the row lock.
      const [locked] = await tx.select().from(tenants).where(eq(tenants.id, sys.id)).for('update');
      if ((locked?.settings as any)?.deploymentMode !== 'singleTenant') {
        throw new BusinessException('BAD_REQUEST', '当前已是多租户部署模式，无需升级', 400);
      }
      const loginMethods = { ...defaultLoginMethods, ...((locked?.settings as any)?.loginMethods ?? {}) };
      if (!loginMethods[type]) {
        throw new BusinessException('BAD_REQUEST', '请先启用新平台管理员对应的登录方式，再升级多租户', 400);
      }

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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Get('accounts')
  async listAccounts(
    @CurrentUser() user: RequestContext,
    @Query('includeDeleted') includeDeleted?: string,
  ) {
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
    const identDetailsByAccount = new Map<string, { phone: string | null; email: string | null; username: string | null }>();
    for (const i of allIdentities) {
      identById.set(i.id, { value: i.value, type: i.type });
      if (!identByAccount.has(i.accountId) || i.isPrimary) {
        identByAccount.set(i.accountId, { value: i.value, type: i.type });
      }
      const det = identDetailsByAccount.get(i.accountId) ?? { phone: null, email: null, username: null };
      if (i.type === 'phone' && !det.phone) det.phone = i.value;
      if (i.type === 'email' && !det.email) det.email = i.value;
      if (i.type === 'username' && !det.username) det.username = i.value;
      identDetailsByAccount.set(i.accountId, det);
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

    const isSingleTenantScope = getDeploymentMode() === 'singleTenant' && !user?.isPlatformOperator;
    const filtered = (includeDeleted === 'true' ? rows : rows.filter((r) => r.deletedAt === null)).filter((r) => {
      if (!isSingleTenantScope) return true;
      if (r.isPlatformOperator || r.id === 'acct_system_worker') return false;
      const acctTenants = tenantsByAccount.get(r.id) ?? [];
      const hasSystemOnlyMembership = acctTenants.length > 0 && acctTenants.every((t) => t.isSystem);
      return !hasSystemOnlyMembership;
    });

    return filtered.map((r) => {
      const ident =
        (r.primaryIdentityId ? identById.get(r.primaryIdentityId) : null) ??
        identByAccount.get(r.id);
      const det = identDetailsByAccount.get(r.id) ?? { phone: null, email: null, username: null };
      return {
        ...r,
        primaryIdentifier: ident?.value ?? null,
        identityType: ident?.type ?? null,
        phone: det.phone,
        email: det.email,
        username: det.username,
        isPlatformOperator: Boolean(r.isPlatformOperator),
        tenants: tenantsByAccount.get(r.id) ?? [],
      };
    });
  }

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Delete('accounts/:id')
  async softDeleteAccount(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    await this.assertAccountManageable(id, user, { requireNotSelf: true, protectLastSuperAdmin: true });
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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Post('accounts/:id/restore')
  async restoreAccount(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    await this.assertAccountManageable(id, user, { requireNotSelf: false, protectLastSuperAdmin: false });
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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Delete('accounts/:id/purge')
  async purgeAccount(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Query('confirm') confirm?: string,
  ) {
    const acc = await this.assertAccountManageable(id, user, { requireNotSelf: true, protectLastSuperAdmin: true });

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

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Post('accounts/:id/reset-password')
  async resetAccountPassword(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    await this.assertAccountManageable(id, user, { requireNotSelf: true, protectLastSuperAdmin: false });
    return resetAccountPasswordWithRevocation({
      db: this.db,
      accountId: id,
      actorAccountId: user.accountId,
      tenantId: user.tenantId ?? undefined,
      sessions: this.sessions,
      auditSink: this.auditSink,
    });
  }

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Patch('accounts/:id')
  async updateAccount(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body()
    body: {
      displayName?: string;
      username?: string | null;
      phone?: string | null;
      email?: string | null;
    },
  ) {
    const acc = await this.assertAccountManageable(id, user, { requireNotSelf: false, protectLastSuperAdmin: false });
    if (acc.deletedAt) {
      throw new BusinessException('NOT_FOUND', `账号不存在或已删除: ${id}`, 404);
    }

    let nextDisplayName = acc.displayName;
    if (body?.displayName !== undefined) {
      const trimmed = body.displayName.trim();
      if (!trimmed) {
        throw new BusinessException('BAD_REQUEST', '显示姓名不可为空', 400);
      }
      if (trimmed.length > 100) {
        throw new BusinessException('BAD_REQUEST', '显示姓名长度不可超过 100 个字符', 400);
      }
      await this.db
        .update(accounts)
        .set({ displayName: trimmed, updatedAt: new Date().toISOString() })
        .where(eq(accounts.id, id));
      if (trimmed !== acc.displayName) {
        await this.db
          .update(memberships)
          .set({ name: trimmed, i18n_name: null, updatedAt: new Date().toISOString() })
          .where(eq(memberships.accountId, id));
      }
      nextDisplayName = trimmed;
    }

    const hasIdentUpdates =
      body?.username !== undefined || body?.phone !== undefined || body?.email !== undefined;
    const updatedIdents = hasIdentUpdates
      ? await upsertAccountIdentifiers(this.db, id, {
          username: body?.username,
          phone: body?.phone,
          email: body?.email,
        })
      : null;

    await this.auditSink.logOperation({
      action: 'UPDATE',
      targetType: 'account',
      targetId: id,
      details: { event: 'account_updated', hasIdentUpdates, displayNameUpdated: body?.displayName !== undefined },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });

    return {
      id,
      displayName: nextDisplayName,
      ...(updatedIdents ?? {}),
    };
  }

  @UseGuards(JwtAuthGuard, InstanceOperatorGuard)
  @Post('accounts/:id/reset-mfa')
  async resetAccountMfa(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const acc = await this.assertAccountManageable(id, user, { requireNotSelf: true, protectLastSuperAdmin: false });
    if (acc.deletedAt) {
      throw new BusinessException('NOT_FOUND', `账号不存在或已删除: ${id}`, 404);
    }
    await this.db
      .update(accounts)
      .set({ mfaEnabled: false, mfaSecret: null, updatedAt: new Date().toISOString() })
      .where(eq(accounts.id, id));

    await this.auditSink.logOperation({
      action: 'UPDATE',
      targetType: 'account',
      targetId: id,
      details: { event: 'account_mfa_reset_by_admin' },
      status: 'SUCCESS',
      ctx: { actorAccount: user.accountId, tenantId: user.tenantId ?? undefined },
    });

    return { id, mfaEnabled: false };
  }

  private async assertAccountManageable(
    accountId: string,
    user: RequestContext,
    opts: { requireNotSelf: boolean; protectLastSuperAdmin: boolean },
  ) {
    const [acc] = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!acc) throw new BusinessException('NOT_FOUND', `账号不存在: ${accountId}`, 404);
    if (opts.requireNotSelf && accountId === user.accountId) {
      throw new BusinessException('BAD_REQUEST', '不能删除或重置自己的账号', 400);
    }
    if (acc.isPlatformOperator) {
      if (opts.protectLastSuperAdmin) {
        throw new BusinessException(
          'BAD_REQUEST',
          '该账号是平台运营，请先在平台运营管理中移除其身份',
          400,
        );
      }
      if (!user.isPlatformOperator) {
        throw new BusinessException('FORBIDDEN', '无权操作平台运营账号', 403);
      }
    }

    const isSingleTenantScope = getDeploymentMode() === 'singleTenant' && !user.isPlatformOperator;
    if (isSingleTenantScope) {
      const acctTenants = await this.db
        .select({ tenantId: tenants.id, isSystem: tenants.isSystem })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(eq(memberships.accountId, accountId));
      const hasSystemOnly = acctTenants.length > 0 && acctTenants.every((t) => t.isSystem);
      if (hasSystemOnly) {
        throw new BusinessException('FORBIDDEN', '无权操作系统平台账号', 403);
      }
      if (opts.protectLastSuperAdmin && user.tenantId) {
        const activeSuperAccounts = await this.db
          .select({ accountId: memberships.accountId })
          .from(memberships)
          .innerJoin(
            roleAssignments,
            and(eq(roleAssignments.memberId, memberships.id), eq(roleAssignments.tenantId, memberships.tenantId)),
          )
          .innerJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
          .where(
            and(
              eq(memberships.tenantId, user.tenantId),
              eq(memberships.status, 'active'),
              eq(roles.isSuperAdmin, true),
            ),
          );
        const remainingSupers = new Set(activeSuperAccounts.map((r) => r.accountId));
        remainingSupers.delete(accountId);
        if (activeSuperAccounts.some((r) => r.accountId === accountId) && remainingSupers.size === 0) {
          throw new BusinessException('BAD_REQUEST', '系统至少需要保留 1 名活跃超级管理员', 400);
        }
      }
    }
    return acc;
  }
}
