import { Inject, Injectable, Optional } from '@nestjs/common';
import { eq, and, inArray, or, count, isNull, desc, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_DRIZZLE, KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import {
  tenants,
  memberships,
  roles,
  rolePermissions,
  roleAssignments,
  accounts,
  identities,
  type TenantRow,
} from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';
import { PermissionService } from './permission.service.js';
import { ComplianceService } from './compliance.service.js';
import type {
  UpdateTenantSettingsDto,
  UpdateTenantDto,
  PlatformCreateTenantDto,
  PlatformUpdateTenantDto,
} from './dto/settings.dto.js';

export interface TenantSecurityPolicy {
  policyVersion: number;
  passwordMinLength: number;
  passwordRequireComplexity: boolean;
  sessionIdleTimeoutMinutes: number;
}

@Injectable()
export class SettingsService {
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #pool: pg.Pool;
  readonly #permissionService: PermissionService;
  readonly #compliance?: ComplianceService;

  constructor(
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    @Inject(KERNEL_PG_POOL) pool: pg.Pool,
    permissionService: PermissionService,
    @Optional() compliance?: ComplianceService,
  ) {
    this.#db = db;
    this.#pool = pool;
    this.#permissionService = permissionService;
    this.#compliance = compliance;
  }

  async #resolveOperatorContext(tenantId: string, requiredPerms: string[]) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未提供可信安全上下文', 401);
    }
    if (current.tenantId && current.tenantId !== tenantId) {
      throw new BusinessException('FORBIDDEN', '跨租户隔离拦截：禁止访问非当前操作租户的设置', 403);
    }

    if (current.isPlatformOperator) {
      return { isSuperAdmin: true, permissions: ['*'], operatorMemberId: null };
    }

    // 从数据库权威核查当前主体在目标租户下的成员关系 (SSOT)
    const [m] = await this.#db
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.accountId, current.accountId),
          eq(memberships.status, 'active'),
        ),
      )
      .limit(1);

    if (!m) {
      throw new BusinessException('FORBIDDEN', '操作人未绑定当前租户有效成员身份', 403);
    }

    const { isSuperAdmin, permissions } = await this.#permissionService.getMemberPermissions(
      m.id,
      tenantId,
    );

    const hasPerm =
      isSuperAdmin ||
      permissions.includes('*') ||
      requiredPerms.some((p) => permissions.includes(p));

    if (!hasPerm) {
      throw new BusinessException(
        'FORBIDDEN',
        `权限不足：仅限持有 ${requiredPerms.join(' 或 ')} 权限的操作人访问`,
        403,
      );
    }

    return { isSuperAdmin, permissions, operatorMemberId: m.id };
  }

  async getSettings(tenantId: string) {
    await this.#resolveOperatorContext(tenantId, ['sys:tenant:manage', 'sys:config:manage']);

    const [t] = await this.#db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!t) {
      throw new BusinessException('NOT_FOUND', '租户不存在', 404);
    }

    const currentSettings = (t.settings as Record<string, any>) || {};
    const rawPolicy = (currentSettings.securityPolicy as Partial<TenantSecurityPolicy>) || {};

    const securityPolicy: TenantSecurityPolicy = {
      policyVersion: rawPolicy.policyVersion ?? 1,
      passwordMinLength: rawPolicy.passwordMinLength ?? 8,
      passwordRequireComplexity: rawPolicy.passwordRequireComplexity ?? true,
      sessionIdleTimeoutMinutes: rawPolicy.sessionIdleTimeoutMinutes ?? 30,
    };

    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      logo: t.logo,
      brandTitle: (currentSettings.brandTitle as string | undefined) || null,
      region: t.region,
      securityPolicy,
    };
  }

  async updateSettings(
    tenantId: string,
    dto: UpdateTenantSettingsDto,
  ) {
    const operatorInfo = await this.#resolveOperatorContext(tenantId, ['sys:tenant:manage']);

    // 密码强制安全基线下限校验（硬底线不可逾越）
    if (
      dto.securityPolicy?.passwordMinLength !== undefined &&
      dto.securityPolicy.passwordMinLength < 8
    ) {
      throw new BusinessException(
        'BAD_REQUEST',
        '密码最小长度不可低于平台基线 8 位',
        400,
      );
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      // 行级悲观锁保障并发原子性更新
      const lockRes = await client.query(
        'SELECT settings, name, logo, slug, region FROM admin_tenants WHERE id = $1 FOR UPDATE',
        [tenantId],
      );

      if (lockRes.rowCount === 0) {
        throw new BusinessException('NOT_FOUND', '租户不存在', 404);
      }

      const t = lockRes.rows[0];
      const currentSettings = (t.settings as Record<string, any>) || {};
      const currentPolicy = (currentSettings.securityPolicy as Partial<TenantSecurityPolicy>) || {};

      let policyVersion = currentPolicy.policyVersion ?? 1;
      const currentMinLength = currentPolicy.passwordMinLength ?? 8;
      const currentComplexity = currentPolicy.passwordRequireComplexity ?? true;

      const newMinLength = dto.securityPolicy?.passwordMinLength ?? currentMinLength;
      const newComplexity = dto.securityPolicy?.passwordRequireComplexity ?? currentComplexity;

      // 若密码安全策略发生调整，原子递增 policyVersion
      if (newMinLength !== currentMinLength || newComplexity !== currentComplexity) {
        policyVersion += 1;
      }

      // 会话空闲超时业务弹性校验与非法值安全回退
      let idleTimeout = dto.securityPolicy?.sessionIdleTimeoutMinutes ?? currentPolicy.sessionIdleTimeoutMinutes ?? 30;
      if (idleTimeout < 0) {
        idleTimeout = 30;
      }

      const updatedSecurityPolicy: TenantSecurityPolicy = {
        policyVersion,
        passwordMinLength: newMinLength,
        passwordRequireComplexity: newComplexity,
        sessionIdleTimeoutMinutes: idleTimeout,
      };

      const nextBrandTitle =
        dto.brandTitle !== undefined
          ? dto.brandTitle.trim() || null
          : (currentSettings.brandTitle ?? null);

      const nextSettings = {
        ...currentSettings,
        brandTitle: nextBrandTitle,
        securityPolicy: updatedSecurityPolicy,
      };

      const nextName = dto.name !== undefined ? dto.name : t.name;
      const nextLogo = dto.logo !== undefined ? dto.logo : t.logo;

      await client.query(
        `UPDATE admin_tenants
         SET settings = $1, name = $2, logo = $3, updated_at = CURRENT_TIMESTAMP, updater = $4
         WHERE id = $5`,
        [nextSettings, nextName, nextLogo, operatorInfo.operatorMemberId ?? null, tenantId],
      );

      await client.query('COMMIT');

      return {
        id: tenantId,
        name: nextName,
        slug: t.slug,
        logo: nextLogo,
        brandTitle: nextBrandTitle,
        region: t.region,
        securityPolicy: updatedSecurityPolicy,
      };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  /** 获取当前租户基础详情（含管理员列表与 4 维规模统计，deptCount 容错解耦） */
  async getWithDetails(id: string): Promise<
    TenantRow & {
      admins: Array<{
        accountId: string;
        id: string;
        name: string | null;
        i18n_name: Record<string, string> | null;
        displayName: string | null;
        identifier: string | null;
      }>;
      stats: {
        memberCount: number;
        deptCount: number;
        roleCount: number;
      };
    }
  > {
    const [t] = await this.#db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    if (!t) throw new BusinessException('NOT_FOUND', '租户不存在', 404);

    // 查当前租户的管理员角色（Admin 2.0: code = 'admin' 或 isSuperAdmin = true）
    const adminRoles = await this.#db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(
          eq(roles.tenantId, id),
          or(eq(roles.code, 'admin'), eq(roles.isSuperAdmin, true)),
        ),
      );
    const roleIds = adminRoles.map((r) => r.id);

    let admins: Array<{
      accountId: string;
      id: string;
      name: string | null;
      i18n_name: Record<string, string> | null;
      displayName: string | null;
      identifier: string | null;
    }> = [];

    if (roleIds.length > 0) {
      const assignments = await this.#db
        .select({ memberId: roleAssignments.memberId })
        .from(roleAssignments)
        .where(and(eq(roleAssignments.tenantId, id), inArray(roleAssignments.roleId, roleIds)));
      const memberIds = [...new Set(assignments.map((a) => a.memberId))];
      if (memberIds.length > 0) {
        const memberRows = await this.#db
          .select()
          .from(memberships)
          .where(inArray(memberships.id, memberIds));
        const accountIds = [...new Set(memberRows.map((m) => m.accountId))];
        const accountRows = await this.#db.select().from(accounts).where(inArray(accounts.id, accountIds));
        const identRows = await this.#db
          .select()
          .from(identities)
          .where(and(inArray(identities.accountId, accountIds), eq(identities.isPrimary, true)));

        const accountMap = new Map(accountRows.map((a) => [a.id, a]));
        const identMap = new Map(identRows.map((i) => [i.accountId, i.value]));

        admins = memberRows.map((m) => {
          const acc = accountMap.get(m.accountId);
          return {
            accountId: m.accountId,
            id: m.id,
            name: m.name ?? null,
            i18n_name: m.i18n_name ?? null,
            displayName: acc?.displayName ?? m.nickname,
            identifier: identMap.get(m.accountId) ?? null,
          };
        });
      }
    }

    const [memberRes] = await this.#db
      .select({ count: count() })
      .from(memberships)
      .where(eq(memberships.tenantId, id));
    const [roleRes] = await this.#db
      .select({ count: count() })
      .from(roles)
      .where(eq(roles.tenantId, id));

    let deptCount = 0;
    try {
      const deptRes = await this.#pool.query(
        'SELECT count(*)::int AS cnt FROM admin_departments WHERE tenant_id = $1',
        [id],
      );
      deptCount = Number(deptRes.rows[0]?.cnt ?? 0);
    } catch {
      deptCount = 0;
    }

    return {
      ...t,
      admins,
      stats: {
        memberCount: Number(memberRes?.count ?? 0),
        deptCount,
        roleCount: Number(roleRes?.count ?? 0),
      },
    };
  }

  async get(id: string): Promise<TenantRow> {
    const [t] = await this.#db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    if (!t) throw new BusinessException('NOT_FOUND', '租户不存在', 404);
    return t;
  }

  /** 更新当前租户基本展示资料（仅白名单允许 name / i18n_name / logo，禁止绕过安全策略修改 settings / status） */
  async update(id: string, dto: UpdateTenantDto): Promise<TenantRow> {
    await this.#resolveOperatorContext(id, ['sys:tenant:manage', 'op:tenant-settings:edit']);

    const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.i18n_name !== undefined) patch.i18n_name = dto.i18n_name;
    if (dto.logo !== undefined) patch.logo = dto.logo;

    const [t] = await this.#db
      .update(tenants)
      .set(patch as any)
      .where(eq(tenants.id, id))
      .returning();
    if (!t) throw new BusinessException('NOT_FOUND', '租户不存在', 404);
    return t;
  }

  // ===================== 平台运营：租户全量管理 =====================

  /** 平台：列出所有活跃账号（供分配租户管理员与平台运营官） */
  async listActiveAccounts() {
    const accRows = await this.#db
      .select({
        id: accounts.id,
        displayName: accounts.displayName,
        primaryIdentityId: accounts.primaryIdentityId,
        isPlatformOperator: accounts.isPlatformOperator,
      })
      .from(accounts)
      .where(and(eq(accounts.status, 'active'), isNull(accounts.deletedAt)))
      .orderBy(desc(accounts.createdAt));

    if (accRows.length === 0) return [];
    const accIds = accRows.map((a) => a.id);
    const identRows = await this.#db
      .select({
        id: identities.id,
        accountId: identities.accountId,
        value: identities.value,
        isPrimary: identities.isPrimary,
      })
      .from(identities)
      .where(inArray(identities.accountId, accIds));

    const byId = new Map<string, string>();
    const byAcc = new Map<string, string>();
    for (const i of identRows) {
      byId.set(i.id, i.value);
      if (!byAcc.has(i.accountId) || i.isPrimary) {
        byAcc.set(i.accountId, i.value);
      }
    }

    return accRows.map((a) => ({
      id: a.id,
      displayName: a.displayName,
      identifier: (a.primaryIdentityId ? byId.get(a.primaryIdentityId) : null) ?? byAcc.get(a.id) ?? null,
      isPlatformOperator: Boolean(a.isPlatformOperator),
    }));
  }

  /** 平台：列出全部租户（含各租户超级管理员明细） */
  async listWithAdmins() {
    const allTenants = await this.#db.select().from(tenants).orderBy(desc(tenants.createdAt));
    if (allTenants.length === 0) return [];

    const adminRoles = await this.#db
      .select({ id: roles.id, tenantId: roles.tenantId })
      .from(roles)
      .where(or(eq(roles.code, 'admin'), eq(roles.isSuperAdmin, true)));

    const roleIds = adminRoles.map((r) => r.id);
    const adminsByTenant = new Map<
      string,
      Array<{ accountId: string; displayName: string | null; identifier: string | null }>
    >();

    if (roleIds.length > 0) {
      const assignRows = await this.#db
        .select({
          tenantId: roleAssignments.tenantId,
          memberId: roleAssignments.memberId,
        })
        .from(roleAssignments)
        .where(inArray(roleAssignments.roleId, roleIds));

      const memberIds = Array.from(new Set(assignRows.map((a) => a.memberId)));
      if (memberIds.length > 0) {
        const memRows = await this.#db
          .select({
            id: memberships.id,
            accountId: memberships.accountId,
            tenantId: memberships.tenantId,
            name: memberships.name,
            nickname: memberships.nickname,
          })
          .from(memberships)
          .where(inArray(memberships.id, memberIds));

        const accIds = Array.from(new Set(memRows.map((m) => m.accountId)));
        const [accRows, identRows] = await Promise.all([
          this.#db
            .select({
              id: accounts.id,
              displayName: accounts.displayName,
              primaryIdentityId: accounts.primaryIdentityId,
            })
            .from(accounts)
            .where(inArray(accounts.id, accIds)),
          this.#db
            .select({
              id: identities.id,
              accountId: identities.accountId,
              value: identities.value,
              isPrimary: identities.isPrimary,
            })
            .from(identities)
            .where(inArray(identities.accountId, accIds)),
        ]);

        const accMap = new Map(accRows.map((a) => [a.id, a]));
        const identById = new Map<string, string>();
        const identByAcc = new Map<string, string>();
        for (const i of identRows) {
          identById.set(i.id, i.value);
          if (!identByAcc.has(i.accountId) || i.isPrimary) {
            identByAcc.set(i.accountId, i.value);
          }
        }

        const seenPerTenant = new Set<string>();
        for (const m of memRows) {
          const dedupKey = `${m.tenantId}:${m.accountId}`;
          if (seenPerTenant.has(dedupKey)) continue;
          seenPerTenant.add(dedupKey);
          const acc = accMap.get(m.accountId);
          const identifier =
            (acc?.primaryIdentityId ? identById.get(acc.primaryIdentityId) : null) ??
            identByAcc.get(m.accountId) ??
            null;
          const list = adminsByTenant.get(m.tenantId) ?? [];
          list.push({
            accountId: m.accountId,
            displayName: acc?.displayName ?? m.nickname ?? m.name,
            identifier,
          });
          adminsByTenant.set(m.tenantId, list);
        }
      }
    }

    return allTenants.map((t) => ({
      ...t,
      admins: adminsByTenant.get(t.id) ?? [],
    }));
  }

  /** 平台：创建新租户（自动初始化超管角色、同步管理员、可选补建根部门及合规快照） */
  async createByPlatform(dto: PlatformCreateTenantDto): Promise<TenantRow> {
    const slug = dto.slug.trim().toLowerCase();
    const [dup] = await this.#db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);
    if (dup) {
      throw new BusinessException('CONFLICT', `租户标识已存在: ${slug}`, 409);
    }

    const adminIds = Array.from(
      new Set([
        ...(dto.adminAccountIds ?? []),
        ...(dto.adminAccountId ? [dto.adminAccountId] : []),
      ].filter(Boolean)),
    );

    const created = await this.#db.transaction(async (tx) => {
      const [t] = await tx
        .insert(tenants)
        .values({
          id: generateId(ID_PREFIXES.tenant),
          name: dto.name.trim(),
          i18n_name: dto.i18n_name ?? null,
          slug,
          region: dto.region?.trim() || 'cn',
          isSystem: false,
          status: 'active',
        })
        .returning();

      // 若 org 插件的 admin_departments 表存在，自动补建根部门
      const regDept = await tx.execute<{ exists: string | null }>(
        sql`SELECT to_regclass('admin_departments')::text AS exists`,
      );
      if (regDept.rows[0]?.exists) {
        const rootDeptId = generateId('dept');
        await tx.execute(sql`
          INSERT INTO admin_departments (id, tenant_id, parent_id, name, code, path, sort_order)
          VALUES (${rootDeptId}, ${t.id}, null, ${t.name}, ${slug}, ${`/${rootDeptId}/`}, 0)
          ON CONFLICT DO NOTHING
        `);
      }

      if (adminIds.length > 0) {
        await this.#syncAdmins(tx, t.id, adminIds);
      }
      return t;
    });

    await this.#compliance?.snapshotDefaultForTenant(created.id);
    return created;
  }

  /** 平台：更新租户资料、启停状态及同步管理员团队 */
  async updateByPlatform(id: string, dto: PlatformUpdateTenantDto): Promise<TenantRow> {
    const [cur] = await this.#db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
    if (!cur) throw new BusinessException('NOT_FOUND', '租户不存在', 404);

    if (dto.status === 'disabled' && cur.isSystem) {
      throw new BusinessException('BAD_REQUEST', '系统租户不可停用', 400);
    }

    const hasAdminUpdate = dto.adminAccountIds !== undefined || dto.adminAccountId !== undefined;
    const adminIds = hasAdminUpdate
      ? Array.from(
          new Set([
            ...(dto.adminAccountIds ?? []),
            ...(dto.adminAccountId ? [dto.adminAccountId] : []),
          ].filter(Boolean)),
        )
      : null;

    return this.#db.transaction(async (tx) => {
      const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
      if (dto.name !== undefined) patch.name = dto.name.trim();
      if (dto.i18n_name !== undefined) patch.i18n_name = dto.i18n_name;
      if (dto.logo !== undefined) patch.logo = dto.logo?.trim() || null;
      if (dto.status !== undefined) patch.status = dto.status;

      const [updated] = await tx
        .update(tenants)
        .set(patch as any)
        .where(eq(tenants.id, id))
        .returning();

      if (adminIds !== null) {
        await this.#syncAdmins(tx, id, adminIds);
      }

      return updated;
    });
  }

  /** 同步租户超级管理员角色（admin）绑定关系，不误伤普通成员角色 */
  async #syncAdmins(
    tx: Pick<NodePgDatabase<typeof schema>, 'select' | 'insert' | 'update' | 'delete'>,
    tenantId: string,
    accountIds: string[],
  ): Promise<void> {
    let [adminRole] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, 'admin')))
      .limit(1);

    if (!adminRole) {
      const [created] = await tx
        .insert(roles)
        .values({
          id: generateId(ID_PREFIXES.role),
          tenantId,
          code: 'admin',
          name: '超级管理员',
          description: '系统内置超级管理员，拥有当前租户最高权限',
          isSuperAdmin: true,
          isSystem: true,
          status: 'active',
        })
        .returning({ id: roles.id });
      adminRole = created;
      await tx
        .insert(rolePermissions)
        .values({
          id: generateId(ID_PREFIXES.rolePermission),
          tenantId,
          roleId: adminRole.id,
          permission: '*',
        })
        .onConflictDoNothing();
    }

    // 清除当前 admin 角色的旧绑定
    await tx
      .delete(roleAssignments)
      .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.roleId, adminRole.id)));

    if (accountIds.length === 0) return;

    const accRows = await tx
      .select({ id: accounts.id, displayName: accounts.displayName })
      .from(accounts)
      .where(and(inArray(accounts.id, accountIds), isNull(accounts.deletedAt)));
    const accMap = new Map(accRows.map((a) => [a.id, a]));

    for (const accId of accountIds) {
      const acc = accMap.get(accId);
      if (!acc) continue;

      let [mem] = await tx
        .select({ id: memberships.id, status: memberships.status })
        .from(memberships)
        .where(and(eq(memberships.accountId, accId), eq(memberships.tenantId, tenantId)))
        .limit(1);

      if (!mem) {
        const [createdMem] = await tx
          .insert(memberships)
          .values({
            id: generateId(ID_PREFIXES.membership),
            accountId: accId,
            tenantId,
            name: acc.displayName || '管理员',
            nickname: acc.displayName,
            status: 'active',
          })
          .returning({ id: memberships.id, status: memberships.status });
        mem = createdMem;
      } else if (mem.status !== 'active') {
        await tx
          .update(memberships)
          .set({ status: 'active', updatedAt: new Date().toISOString() })
          .where(eq(memberships.id, mem.id));
      }

      await tx
        .insert(roleAssignments)
        .values({
          id: generateId(ID_PREFIXES.roleAssignment),
          tenantId,
          roleId: adminRole.id,
          memberId: mem.id,
        })
        .onConflictDoNothing();
    }
  }
}
