import { Inject, Injectable, Optional } from '@nestjs/common';
import { eq, and, sql, desc, inArray, gt } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  BusinessException,
  NoopAuditSink,
  validateLoginIdentifier,
} from '@supertoolmarket/admin-common';
import pg from 'pg';
import { KERNEL_DRIZZLE, KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import {
  tenants,
  memberships,
  accounts,
  identities,
  roles,
  roleAssignments,
  rolePermissions,
  invitations,
} from '../database/schema.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';
import { PermissionService, type FieldMode } from './permission.service.js';
import { DataScopeService } from './data-scope.service.js';
import { SessionService } from './session.service.js';
import { getDeploymentMode } from './deployment.config.js';
import {
  resetAccountPasswordWithRevocation,
  upsertAccountIdentifiers,
} from './account-credential.util.js';
import { hashPassword } from '../common/utils/password.js';
import { PluginExtensionService, defaultPluginExtensionService } from '../database/plugin-extension.service.js';
import type { RequestContext } from './types.js';
import type { CreateMemberDto, UpdateMemberDto } from './dto/member.dto.js';

@Injectable()
export class MembersService {
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #pool: pg.Pool;
  readonly #permissionService: PermissionService;
  readonly #pluginExtensionService: PluginExtensionService;
  readonly #dataScopeService?: DataScopeService;
  readonly #sessions?: SessionService;
  readonly #auditSink: AuditSinkSPI;

  constructor(
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    @Inject(KERNEL_PG_POOL) pool: pg.Pool,
    permissionService: PermissionService,
    @Optional() pluginExtensionService?: PluginExtensionService,
    @Optional() dataScopeService?: DataScopeService,
    @Optional() sessions?: SessionService,
    @Optional() @Inject(AUDIT_SINK_SPI) auditSink?: AuditSinkSPI,
  ) {
    this.#db = db;
    this.#pool = pool;
    this.#permissionService = permissionService;
    this.#pluginExtensionService = pluginExtensionService ?? defaultPluginExtensionService;
    this.#dataScopeService = dataScopeService;
    this.#sessions = sessions;
    this.#auditSink = auditSink || new NoopAuditSink();
  }

  async #resolveOperatorContext(tenantId: string, operator?: RequestContext, requiredPerm?: string) {
    const current = getCurrentSecurityContext();
    if (!current) {
      throw new BusinessException('UNAUTHORIZED', '未提供可信安全上下文', 401);
    }
    if (current.tenantId && current.tenantId !== tenantId) {
      throw new BusinessException('FORBIDDEN', '跨租户越权操作阻断', 403);
    }
    if (current.accountId && operator?.accountId && current.accountId !== operator.accountId) {
      throw new BusinessException('FORBIDDEN', '操作人主体身份校验不一致', 403);
    }

    if (current.platformMaintenance && !current.isBreakGlass) throw new BusinessException('FORBIDDEN','缺少有效跨租户授权',403);
    if (current.isPlatformOperator) {
      return {
        isSuperAdmin: true,
        permissions: ['*'],
        operatorMemberId: operator?.membershipId ?? null,
      };
    }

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

    const computed = await this.#permissionService.getMemberPermissions(m.id, tenantId);
    if (requiredPerm && !computed.isSuperAdmin) {
      const hasPerm = this.#permissionService.checkPermission(
        computed.permissions,
        computed.isSuperAdmin,
        requiredPerm,
      );
      if (!hasPerm) {
        throw new BusinessException('FORBIDDEN', `缺少必要操作权限: [${requiredPerm}]`, 403);
      }
    }

    return {
      isSuperAdmin: computed.isSuperAdmin,
      permissions: computed.permissions,
      operatorMemberId: m.id,
    };
  }

  async listMembers(
    tenantId: string,
    params: {
      page?: number;
      pageSize?: number;
      keyword?: string;
      status?: string;
      roleId?: string;
    } = {},
    operator?: RequestContext,
  ) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:list');

    let visibleMemberIds: string[] | null = null;
    let fieldModes: Record<string, FieldMode> = {};
    if (!op.isSuperAdmin && op.operatorMemberId) {
      const computed = await this.#permissionService.getMemberPermissions(op.operatorMemberId, tenantId);
      fieldModes = computed.fieldModes ?? {};
      if (this.#dataScopeService) {
        const scopeRes = await this.#dataScopeService.resolveMemberScope(
          op.operatorMemberId,
          tenantId,
          computed.dataScope,
        );
        visibleMemberIds = scopeRes.visibleMemberIds;
      }
    }

    const page = Math.max(1, params.page || 1);
    const pageSize = Math.max(1, Math.min(200, params.pageSize || 10));
    const offset = (page - 1) * pageSize;

    const baseWhere =
      visibleMemberIds !== null
        ? visibleMemberIds.length > 0
          ? and(eq(memberships.tenantId, tenantId), inArray(memberships.id, visibleMemberIds))
          : and(eq(memberships.tenantId, tenantId), sql`false`)
        : eq(memberships.tenantId, tenantId);

    const membersList = await this.#db
      .select({
        id: memberships.id,
        accountId: memberships.accountId,
        tenantId: memberships.tenantId,
        username: memberships.username,
        name: memberships.name,
        i18n_name: memberships.i18n_name,
        nickname: memberships.nickname,
        status: memberships.status,
        createdAt: memberships.createdAt,
        accountDisplayName: accounts.displayName,
        accountAvatar: accounts.avatar,
        accountIsPlatformOperator: accounts.isPlatformOperator,
      })
      .from(memberships)
      .innerJoin(accounts, eq(memberships.accountId, accounts.id))
      .where(baseWhere)
      .orderBy(desc(memberships.createdAt));

    const allAssignments = await this.#db
      .select({
        memberId: roleAssignments.memberId,
        roleId: roles.id,
        code: roles.code,
        name: roles.name,
        i18n_name: roles.i18n_name,
        isSuperAdmin: roles.isSuperAdmin,
      })
      .from(roleAssignments)
      .innerJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
      .where(eq(roleAssignments.tenantId, tenantId));

    const roleMap = new Map<
      string,
      Array<{ id: string; code: string; name: string; i18n_name?: Record<string, string> | null; isSuperAdmin: boolean }>
    >();
    for (const a of allAssignments) {
      if (!roleMap.has(a.memberId)) {
        roleMap.set(a.memberId, []);
      }
      roleMap.get(a.memberId)!.push({
        id: a.roleId,
        code: a.code,
        name: a.name,
        i18n_name: a.i18n_name ?? null,
        isSuperAdmin: a.isSuperAdmin,
      });
    }

    const allAccountIds = Array.from(new Set(membersList.map((m) => m.accountId)));
    const identByAccount = new Map<string, { username?: string; email?: string; phone?: string; primary?: string }>();
    if (allAccountIds.length > 0) {
      const idents = await this.#db
        .select({
          accountId: identities.accountId,
          type: identities.type,
          value: identities.value,
          isPrimary: identities.isPrimary,
        })
        .from(identities)
        .where(inArray(identities.accountId, allAccountIds));
      for (const id of idents) {
        const entry = identByAccount.get(id.accountId) || {};
        if (id.type === 'username' && !entry.username) entry.username = id.value;
        if (id.type === 'email' && !entry.email) entry.email = id.value;
        if (id.type === 'phone' && !entry.phone) entry.phone = id.value;
        if (id.isPrimary || !entry.primary) entry.primary = id.value;
        identByAccount.set(id.accountId, entry);
      }
    }

    const hideIdentifier = fieldModes['field:member:identifier'] === 'hidden';
    const hideUsername = fieldModes['field:member:username'] === 'hidden';
    const hideName = fieldModes['field:member:name'] === 'hidden';
    const hideStatus = fieldModes['field:member:status'] === 'hidden';

    let filtered = membersList.map((m) => {
      const assignedRoles = roleMap.get(m.id) || [];
      const hasSuper = assignedRoles.some((r) => r.isSuperAdmin);
      const idEntry = identByAccount.get(m.accountId);
      const resolvedUsername = m.username || idEntry?.username || '';
      const resolvedEmail = idEntry?.email || '';
      const resolvedPhone = idEntry?.phone || '';
      const resolvedPrimary = idEntry?.primary || resolvedPhone || resolvedEmail || resolvedUsername || '';
      return {
        id: m.id,
        accountId: m.accountId,
        tenantId: m.tenantId,
        name: hideName ? null : (m.accountDisplayName || m.name || ''),
        i18n_name: hideName
          ? null
          : m.accountDisplayName &&
              m.i18n_name &&
              typeof m.i18n_name === 'object' &&
              (m.i18n_name as Record<string, string>).zh_cn &&
              m.accountDisplayName !== (m.i18n_name as Record<string, string>).zh_cn
            ? null
            : (m.i18n_name ?? null),
        username: hideUsername ? null : resolvedUsername,
        email: hideIdentifier ? null : resolvedEmail,
        phone: hideIdentifier ? null : resolvedPhone,
        identifier: hideIdentifier ? null : resolvedPrimary,
        status: hideStatus ? null : m.status,
        roles: assignedRoles,
        isSuperAdmin: hasSuper,
        isPlatformOperator: Boolean(m.accountIsPlatformOperator),
        createdAt: m.createdAt,
      };
    });

    if (params.status && !hideStatus) {
      filtered = filtered.filter((item) => item.status === params.status);
    }
    if (params.roleId) {
      filtered = filtered.filter((item) => item.roles.some((r) => r.id === params.roleId));
    }
    if (params.keyword && params.keyword.trim()) {
      const kw = params.keyword.trim().toLowerCase();
      filtered = filtered.filter(
        (item) =>
          Boolean(
            item.name?.toLowerCase().includes(kw) ||
            item.identifier?.toLowerCase().includes(kw) ||
            item.username?.toLowerCase().includes(kw) ||
            item.email?.toLowerCase().includes(kw) ||
            item.phone?.toLowerCase().includes(kw),
          ),
      );
    }

    const total = filtered.length;
    const items = filtered.slice(offset, offset + pageSize);

    return { items, total, page, pageSize };
  }

  async #assertMemberInScopeAndGetFieldModes(
    tenantId: string,
    targetMemberId: string,
    op: { isSuperAdmin: boolean; operatorMemberId: string | null },
  ): Promise<Record<string, FieldMode>> {
    if (op.isSuperAdmin || !op.operatorMemberId) {
      return {};
    }
    const computed = await this.#permissionService.getMemberPermissions(op.operatorMemberId, tenantId);
    if (this.#dataScopeService) {
      const scopeRes = await this.#dataScopeService.resolveMemberScope(
        op.operatorMemberId,
        tenantId,
        computed.dataScope,
      );
      if (scopeRes.visibleMemberIds !== null && !scopeRes.visibleMemberIds.includes(targetMemberId)) {
        throw new BusinessException('FORBIDDEN', '无权访问或操作数据范围之外的成员', 403);
      }
    }
    return computed.fieldModes;
  }

  async getMember(tenantId: string, memberId: string, operator?: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:list');
    const fieldModes = await this.#assertMemberInScopeAndGetFieldModes(tenantId, memberId, op);

    const [m] = await this.#db
      .select({
        id: memberships.id,
        accountId: memberships.accountId,
        tenantId: memberships.tenantId,
        username: memberships.username,
        name: memberships.name,
        nickname: memberships.nickname,
        status: memberships.status,
        createdAt: memberships.createdAt,
        accountDisplayName: accounts.displayName,
        accountAvatar: accounts.avatar,
        accountIsPlatformOperator: accounts.isPlatformOperator,
      })
      .from(memberships)
      .innerJoin(accounts, eq(memberships.accountId, accounts.id))
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .limit(1);

    if (!m) {
      throw new BusinessException('NOT_FOUND', '成员不存在', 404);
    }

    const assignedRoles = await this.#db
      .select({
        id: roles.id,
        code: roles.code,
        name: roles.name,
        isSuperAdmin: roles.isSuperAdmin,
      })
      .from(roleAssignments)
      .innerJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
      .where(and(eq(roleAssignments.memberId, memberId), eq(roleAssignments.tenantId, tenantId)));

    const idents = await this.#db
      .select({ type: identities.type, value: identities.value })
      .from(identities)
      .where(eq(identities.accountId, m.accountId));

    const extensions = await this.#pluginExtensionService.dispatchLoadEntityExtensions(
      'member',
      tenantId,
      memberId,
      this.#pool,
    );

    const hideIdentifier = fieldModes['field:member:identifier'] === 'hidden';
    const hideUsername = fieldModes['field:member:username'] === 'hidden';
    const hideName = fieldModes['field:member:name'] === 'hidden';
    const hideStatus = fieldModes['field:member:status'] === 'hidden';

    return {
      ...m,
      name: hideName ? null : (m.accountDisplayName || m.name || ''),
      username: hideUsername ? null : m.username,
      status: hideStatus ? null : m.status,
      identifier: hideIdentifier ? null : (idents[0]?.value ?? ''),
      identities: hideIdentifier ? [] : idents,
      roles: assignedRoles,
      isSuperAdmin: assignedRoles.some((r) => r.isSuperAdmin),
      extensions,
    };
  }

  async checkPhone(phone: string) {
    const [ident] = await this.#db
      .select({
        accountId: identities.accountId,
        displayName: accounts.displayName,
      })
      .from(identities)
      .innerJoin(accounts, eq(identities.accountId, accounts.id))
      .where(and(eq(identities.type, 'phone'), eq(identities.value, phone)))
      .limit(1);

    if (!ident) {
      return { exists: false };
    }
    return {
      exists: true,
      account: {
        id: ident.accountId,
        displayName: ident.displayName,
      },
    };
  }

  async createMember(tenantId: string, dto: CreateMemberDto, operator: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:create');
    const actor = op.operatorMemberId ?? null;

    const roleIds = dto.roleIds || [];
    if (roleIds.length > 0) {
      const targetRoles = await this.#db
        .select()
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, roleIds)));

      for (const r of targetRoles) {
        if (r.isSuperAdmin && !op.isSuperAdmin) {
          throw new BusinessException(
            'FORBIDDEN',
            '不可授予超出自身权限范围的角色：超级管理员角色仅限超管分配',
            403,
          );
        }
      }

      if (!op.isSuperAdmin) {
        const perms = await this.#db
          .select({ permission: rolePermissions.permission })
          .from(rolePermissions)
          .where(and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, roleIds)));
        const permCodes = perms.map((p) => p.permission);
        this.#permissionService.validateGrantablePermissions(
          op.permissions,
          op.isSuperAdmin,
          permCodes,
        );
      }
    }

    let resolvedUsername = dto.username || '';
    let resolvedEmail = dto.email?.trim() || '';
    let resolvedPhone = dto.phone?.trim() || '';
    const legacyId = dto.identifier?.trim() || '';
    if (legacyId) {
      if (legacyId.includes('@')) {
        if (!resolvedEmail) resolvedEmail = legacyId;
      } else if (/^\d+$/.test(legacyId)) {
        if (!resolvedPhone) resolvedPhone = legacyId;
      } else if (!resolvedUsername) {
        resolvedUsername = legacyId;
      }
    }

    const identEntries: Array<{ type: 'username' | 'email' | 'phone'; value: string }> = [];
    const all = {phone:true,email:true,username:true};
    for (const [type, raw] of [['phone',resolvedPhone],['email',resolvedEmail],['username',resolvedUsername]] as const) {
      if (!raw) continue;
      const parsed = validateLoginIdentifier(raw, all, type);
      if (!parsed.ok) throw new BusinessException('BAD_REQUEST', parsed.message, 400);
      identEntries.push({type:parsed.type,value:parsed.value});
      if (type === 'username') resolvedUsername = parsed.value;
    }

    if (identEntries.length === 0) {
      throw new BusinessException('BAD_REQUEST', '用户名、邮箱、手机号至少填写一项', 400);
    }

    const identValues = identEntries.map((e) => e.value);

    const [existingIdent] = await this.#db
      .select({
        accountId: identities.accountId,
        displayName: accounts.displayName,
      })
      .from(identities)
      .innerJoin(accounts, eq(identities.accountId, accounts.id))
      .where(inArray(identities.value, identValues))
      .limit(1);

    const client = await this.#pool.connect();
    const txDb = drizzle(client, { schema });
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_account_id', $1, true)", [operator.accountId]);
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      await this.#lockOrgDepartmentsIfPresent(client, tenantId, dto.extensions);

      // ----------------------------------------------------------------------
      // ----------------------------------------------------------------------
      if (!existingIdent) {
        if (!dto.password || dto.password.length < 8) {
          throw new BusinessException('BAD_REQUEST', '新账号必须设置初始密码且不可少于 8 位', 400);
        }
        const hasLetter = /[a-zA-Z]/.test(dto.password);
        const hasDigit = /[0-9]/.test(dto.password);
        if (!hasLetter || !hasDigit) {
          throw new BusinessException(
            'BAD_REQUEST',
            '新账号密码必须包含英文字母与数字组合（平台安全硬底线）',
            400,
          );
        }

        const passwordHash = await hashPassword(dto.password);
        const [acc] = await txDb
          .insert(accounts)
          .values({
            displayName: dto.name,
            passwordHash,
            status: 'active',
            credentialVersion: 1,
            creator: op.operatorMemberId ?? null,
            updater: op.operatorMemberId ?? null,
          })
          .returning();

        let primaryIdentId: string | null = null;
        for (let idx = 0; idx < identEntries.length; idx += 1) {
          const entry = identEntries[idx];
          const [ident] = await txDb
            .insert(identities)
            .values({
              accountId: acc.id,
              type: entry.type,
              value: entry.value,
              isVerified: true,
              isPrimary: idx === 0,
              creator: actor,
              updater: actor,
            })
            .returning();
          if (idx === 0) primaryIdentId = ident.id;
        }

        if (primaryIdentId) {
          await txDb
            .update(accounts)
            .set({ primaryIdentityId: primaryIdentId })
            .where(eq(accounts.id, acc.id));
        }

        const [mem] = await txDb
          .insert(memberships)
          .values({
            accountId: acc.id,
            tenantId,
            username: resolvedUsername || null,
            name: dto.name,
            nickname: dto.nickname ?? dto.name,
            status: 'active',
            verifiedCredentialVersion: 1,
            verifiedPolicyVersion: 1,
            creator: actor,
            updater: actor,
          })
          .returning();

        if (roleIds.length > 0) {
          for (const rid of roleIds) {
            await txDb.insert(roleAssignments).values({
              tenantId,
              memberId: mem.id,
              roleId: rid,
              creator: actor,
              updater: actor,
            });
          }
        }

        await this.#pluginExtensionService.dispatchSaveEntityExtensions(
          'member',
          tenantId,
          mem.id,
          dto.extensions,
          client,
          {
            operatorPermissions: op.isSuperAdmin ? ['*'] : op.permissions,
            isSuperAdmin: op.isSuperAdmin,
          },
        );

        await client.query('COMMIT');
        return { mode: 'created', member: mem, accountId: acc.id };
      }

      // ----------------------------------------------------------------------
      // ----------------------------------------------------------------------
      const targetAccountId = existingIdent.accountId;

      const [existingMember] = await txDb
        .select()
        .from(memberships)
        .where(and(eq(memberships.tenantId, tenantId), eq(memberships.accountId, targetAccountId)))
        .limit(1);

      if (existingMember && existingMember.status === 'active') {
        throw new BusinessException('BAD_REQUEST', '该账号已是当前租户正式成员', 400);
      }

      if (existingMember) {
        const existingAssignments = await txDb
          .select({ roleId: roleAssignments.roleId })
          .from(roleAssignments)
          .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.memberId, existingMember.id)));
        const allAssociatedRoleIds = Array.from(new Set([...existingAssignments.map((a) => a.roleId), ...roleIds]));
        if (allAssociatedRoleIds.length > 0) {
          const targetRoles = await txDb
            .select()
            .from(roles)
            .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, allAssociatedRoleIds)));
          for (const r of targetRoles) {
            if (r.isSuperAdmin && !op.isSuperAdmin) {
              throw new BusinessException(
                'FORBIDDEN',
                '不可恢复持有超级管理员角色的成员：仅限超管操作',
                403,
              );
            }
          }
          if (!op.isSuperAdmin) {
            const perms = await txDb
              .select({ permission: rolePermissions.permission })
              .from(rolePermissions)
              .where(and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, allAssociatedRoleIds)));
            const permCodes = perms.map((p) => p.permission);
            this.#permissionService.validateGrantablePermissions(
              op.permissions,
              op.isSuperAdmin,
              permCodes,
            );
          }
        }
      }

      const mode = dto.mode || 'direct';

      if (mode === 'direct') {
        let mem = existingMember;
        if (!mem) {
          const [inserted] = await txDb
            .insert(memberships)
            .values({
              accountId: targetAccountId,
              tenantId,
              name: dto.name || existingIdent.displayName || '',
              nickname: dto.nickname ?? dto.name,
              status: 'active',
              verifiedCredentialVersion: 1,
              verifiedPolicyVersion: 1,
              creator: actor,
              updater: actor,
            })
            .returning();
          mem = inserted;
        } else {
          const [updated] = await txDb
            .update(memberships)
            .set({
              status: 'active',
              name: dto.name || mem.name,
              updatedAt: new Date().toISOString(),
              updater: actor,
            })
            .where(eq(memberships.id, mem.id))
            .returning();
          mem = updated;
        }

        if (roleIds.length > 0) {
          for (const rid of roleIds) {
            await txDb
              .insert(roleAssignments)
              .values({
                tenantId,
                memberId: mem.id,
                roleId: rid,
                creator: actor,
                updater: actor,
              })
              .onConflictDoNothing();
          }
        }

        await this.#pluginExtensionService.dispatchSaveEntityExtensions(
          'member',
          tenantId,
          mem.id,
          dto.extensions,
          client,
          {
            operatorPermissions: op.isSuperAdmin ? ['*'] : op.permissions,
            isSuperAdmin: op.isSuperAdmin,
          },
        );

        await client.query('COMMIT');
        return { mode: 'direct_added', member: mem, accountId: targetAccountId };
      }

      let mem = existingMember;
      if (!mem) {
        const [inserted] = await txDb
          .insert(memberships)
          .values({
            accountId: targetAccountId,
            tenantId,
            name: dto.name || existingIdent.displayName || '',
            nickname: dto.nickname ?? dto.name,
            status: 'pending',
            verifiedCredentialVersion: 1,
            verifiedPolicyVersion: 1,
            creator: actor,
            updater: actor,
          })
          .returning();
        mem = inserted;
      } else {
        const [updated] = await txDb
          .update(memberships)
          .set({
            status: 'pending',
            updatedAt: new Date().toISOString(),
            updater: actor,
          })
          .where(eq(memberships.id, mem.id))
          .returning();
        mem = updated;
      }

      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      const [inv] = await txDb
        .insert(invitations)
        .values({
          tenantId,
          accountId: targetAccountId,
          membershipId: mem.id,
          roles: roleIds,
          status: 'pending',
          expiresAt,
          creator: op.operatorMemberId ?? null,
          updater: op.operatorMemberId ?? null,
        })
        .returning();

      await this.#pluginExtensionService.dispatchSaveEntityExtensions(
        'member',
        tenantId,
        mem.id,
        dto.extensions,
        client,
        {
          operatorPermissions: op.isSuperAdmin ? ['*'] : op.permissions,
          isSuperAdmin: op.isSuperAdmin,
        },
      );

      await client.query('COMMIT');
      return { mode: 'invited', invitation: inv, member: mem };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async acceptInvitation(tenantId: string, invitationId: string) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权主体：需要登录并携带可信身份凭据', 401);
    }
    const callerAccountId = current.accountId;

    const [inv] = await this.#db
      .select()
      .from(invitations)
      .where(and(eq(invitations.id, invitationId), eq(invitations.tenantId, tenantId)))
      .limit(1);

    if (!inv) {
      throw new BusinessException('NOT_FOUND', '邀请记录不存在', 404);
    }

    if (inv.accountId !== callerAccountId) {
      throw new BusinessException('FORBIDDEN', '无权接受非本人的邀请', 403);
    }

    if (inv.status === 'canceled') {
      throw new BusinessException('BAD_REQUEST', '邀请已被撤销或取消', 400);
    }

    const isExpired = inv.status === 'expired' || new Date(inv.expiresAt).getTime() < Date.now();
    if (isExpired) {
      if (inv.status !== 'expired') {
        await this.#db
          .update(invitations)
          .set({ status: 'expired', updatedAt: new Date().toISOString() })
          .where(eq(invitations.id, invitationId));
      }
      throw new BusinessException('BAD_REQUEST', '邀请链接已失效过期', 400);
    }

    if (inv.status !== 'pending') {
      throw new BusinessException('BAD_REQUEST', '该邀请已被处理', 400);
    }

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');

      const updateRes = await client.query(
        `UPDATE admin_invitations
         SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND tenant_id = $2 AND status = 'pending' AND expires_at > CURRENT_TIMESTAMP`,
        [invitationId, tenantId],
      );

      if (updateRes.rowCount === 0) {
        throw new BusinessException('BAD_REQUEST', '邀请已失效、已处理或已被撤销', 400);
      }

      if (inv.membershipId) {
        await client.query(
          `UPDATE admin_memberships
           SET status = 'active', updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND tenant_id = $2`,
          [inv.membershipId, tenantId],
        );

        const assignedRoleIds = (inv.roles as string[]) || [];
        for (const rid of assignedRoleIds) {
          await client.query(
            `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id)
             VALUES ('ra_' || substr(md5(random()::text), 1, 16), $1, $2, $3)
             ON CONFLICT DO NOTHING`,
            [tenantId, inv.membershipId, rid],
          );
        }
      }

      await client.query('COMMIT');
      return { success: true, membershipId: inv.membershipId };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelInvitation(tenantId: string, invitationId: string, operator: RequestContext) {
    await this.#resolveOperatorContext(tenantId, operator, 'sys:member:delete');

    const [inv] = await this.#db
      .select()
      .from(invitations)
      .where(and(eq(invitations.id, invitationId), eq(invitations.tenantId, tenantId)))
      .limit(1);

    if (!inv) {
      throw new BusinessException('NOT_FOUND', '邀请记录不存在', 404);
    }

    if (inv.status !== 'pending') {
      throw new BusinessException('BAD_REQUEST', '仅可撤回处于待确认状态的邀请', 400);
    }

    const cancelRes = await this.#db
      .update(invitations)
      .set({ status: 'canceled', updatedAt: new Date().toISOString() })
      .where(and(eq(invitations.id, invitationId), eq(invitations.tenantId, tenantId), eq(invitations.status, 'pending')))
      .returning();

    if (cancelRes.length === 0) {
      throw new BusinessException('BAD_REQUEST', '仅可撤回处于待确认状态且未失效的邀请', 400);
    }

    return { success: true };
  }

  async listPendingInvitations() {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权主体：需要登录并携带可信身份凭据', 401);
    }
    const callerAccountId = current.accountId;
    const list = await this.#db
      .select({
        id: invitations.id,
        tenantId: invitations.tenantId,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        status: invitations.status,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .innerJoin(tenants, eq(invitations.tenantId, tenants.id))
      .where(
        and(
          eq(invitations.accountId, callerAccountId),
          eq(invitations.status, 'pending'),
          gt(invitations.expiresAt, new Date().toISOString()),
        ),
      );
    return list;
  }

  async updateMember(
    tenantId: string,
    memberId: string,
    dto: UpdateMemberDto,
    operator: RequestContext,
  ) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:update');
    const fieldModes = await this.#assertMemberInScopeAndGetFieldModes(tenantId, memberId, op);
    const nameMode = fieldModes['field:member:name'];
    const effectiveName =
      nameMode === 'hidden' || nameMode === 'readonly' ? undefined : dto.name;

    const client = await this.#pool.connect();
    let targetStatus = 'active';
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');

      await this.#lockOrgDepartmentsIfPresent(client, tenantId, dto.extensions);

      const memberLock = await client.query(
        `SELECT id, account_id, name, nickname, status FROM admin_memberships WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, memberId],
      );
      if (memberLock.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '成员不存在', 404);
      }
      targetStatus = memberLock.rows[0].status;

      const targetAccountId = memberLock.rows[0].account_id as string;
      const nameChanged =
        effectiveName !== undefined && effectiveName !== (memberLock.rows[0].name as string);

      if (effectiveName !== undefined || dto.nickname !== undefined) {
        await client.query(
          `UPDATE admin_memberships
           SET name = COALESCE($1, name),
               i18n_name = CASE WHEN $6 THEN NULL ELSE i18n_name END,
               nickname = COALESCE($2, nickname),
               updated_at = CURRENT_TIMESTAMP,
               updater = $3
           WHERE tenant_id = $4 AND id = $5`,
          [
            effectiveName ?? null,
            dto.nickname ?? null,
            op.operatorMemberId ?? null,
            tenantId,
            memberId,
            nameChanged,
          ],
        );
      }

      if (nameChanged && effectiveName) {
        await client.query(
          `UPDATE admin_accounts
           SET display_name = $1,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [effectiveName, targetAccountId],
        );
      }

      if (Array.isArray(dto.roleIds)) {
        if (!op.isSuperAdmin && !op.permissions.includes('sys:role:assign')) {
          throw new BusinessException('FORBIDDEN', '缺少分配角色的必要权限: [sys:role:assign]', 403);
        }

        if (dto.roleIds.length > 0) {
          const targetRoles = await this.#db
            .select()
            .from(roles)
            .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, dto.roleIds)));

          for (const r of targetRoles) {
            if (r.isSuperAdmin && !op.isSuperAdmin) {
              throw new BusinessException(
                'FORBIDDEN',
                '不可授予超出自身权限范围的角色：超级管理员角色仅限超管分配',
                403,
              );
            }
          }

          if (!op.isSuperAdmin) {
            const perms = await this.#db
              .select({ permission: rolePermissions.permission })
              .from(rolePermissions)
              .where(and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, dto.roleIds)));
            const permCodes = perms.map((p) => p.permission);
            this.#permissionService.validateGrantablePermissions(
              op.permissions,
              op.isSuperAdmin,
              permCodes,
            );
          }
        }

        await client.query(
          `DELETE FROM admin_role_assignments WHERE tenant_id = $1 AND member_id = $2`,
          [tenantId, memberId],
        );
        for (const rid of dto.roleIds) {
          await client.query(
            `INSERT INTO admin_role_assignments (id, tenant_id, member_id, role_id, creator, updater)
             VALUES ('ra_' || substr(md5(random()::text), 1, 16), $1, $2, $3, $4, $4)`,
            [tenantId, memberId, rid, op.operatorMemberId ?? null],
          );
        }
      }

      if (dto.extensions !== undefined) {
        await this.#pluginExtensionService.dispatchSaveEntityExtensions(
          'member',
          tenantId,
          memberId,
          dto.extensions,
          client,
          {
            operatorPermissions: op.isSuperAdmin ? ['*'] : op.permissions,
            isSuperAdmin: op.isSuperAdmin,
          },
        );
      }

      await client.query('COMMIT');

      if (dto.phone !== undefined || dto.email !== undefined) {
        const identifierMode = fieldModes['field:member:identifier'];
        if (identifierMode === 'hidden' || identifierMode === 'readonly') {
          throw new BusinessException('FORBIDDEN', '当前角色对成员账号标识字段仅限只读或隐藏，禁止修改', 403);
        }
        await this.#assertSingleTenantOrNonSharedForIdentifierEdit(tenantId, targetAccountId);
        await upsertAccountIdentifiers(this.#db, targetAccountId, {
          phone: dto.phone,
          email: dto.email,
        });
      }
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }

    return {
      id: memberId,
      tenantId,
      name: dto.name,
      nickname: dto.nickname,
      status: targetStatus,
    };
  }

  async #assertSingleTenantOrNonSharedForIdentifierEdit(tenantId: string, accountId: string): Promise<void> {
    if (getDeploymentMode() === 'singleTenant') {
      return;
    }
    const [acc] = await this.#db
      .select({ isPlatformOperator: accounts.isPlatformOperator })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (acc?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '平台运营账号的登录标识仅限本人或平台运营修改', 403);
    }
    const memberRows = await this.#db
      .select({ tenantId: memberships.tenantId })
      .from(memberships)
      .where(eq(memberships.accountId, accountId));
    const otherTenants = memberRows.filter((r) => r.tenantId !== tenantId);
    if (otherTenants.length > 0) {
      throw new BusinessException('FORBIDDEN', '该账号在多个租户共享，请由本人或平台运营修改', 403);
    }
  }

  async updateMemberStatus(
    tenantId: string,
    memberId: string,
    status: 'active' | 'disabled',
    operator: RequestContext,
  ) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:update');
    const fieldModes = await this.#assertMemberInScopeAndGetFieldModes(tenantId, memberId, op);
    const statusMode = fieldModes['field:member:status'];
    if (statusMode === 'hidden' || statusMode === 'readonly') {
      throw new BusinessException('FORBIDDEN', '当前角色对成员状态字段仅限只读或隐藏，禁止修改', 403);
    }

    if (status === 'disabled') {
      const isProtected = await this.#isProtectedSuperAdminMember(tenantId, memberId);
      if (isProtected) {
        throw new BusinessException('FORBIDDEN', '系统内置超级管理员不可停用或移除', 403);
      }
    }

    const selfMemberId = op.operatorMemberId ?? operator?.membershipId;
    if (status === 'disabled' && selfMemberId && memberId === selfMemberId) {
      throw new BusinessException('BAD_REQUEST', '不可停用或移除当前正在登录的成员账号', 400);
    }

    const [updated] = await this.#db
      .update(memberships)
      .set({
        status,
        updatedAt: new Date().toISOString(),
        updater: operator.membershipId ?? null,
      })
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .returning();

    if (!updated) {
      throw new BusinessException('NOT_FOUND', '成员不存在', 404);
    }

    return updated;
  }

  async deleteMember(tenantId: string, memberId: string, operator: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:delete');

    const isProtected = await this.#isProtectedSuperAdminMember(tenantId, memberId);
    if (isProtected) {
      throw new BusinessException('FORBIDDEN', '系统内置超级管理员不可停用或移除', 403);
    }

    const selfMemberId = op.operatorMemberId ?? operator?.membershipId;
    if (selfMemberId && memberId === selfMemberId) {
      throw new BusinessException('BAD_REQUEST', '不可停用或移除当前正在登录的成员账号', 400);
    }

    const res = await this.#db
      .delete(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .returning();

    if (res.length === 0) {
      throw new BusinessException('NOT_FOUND', '成员不存在', 404);
    }

    return { success: true };
  }

  async resetMemberPassword(tenantId: string, memberId: string, operator: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:member:update');
    await this.#assertMemberInScopeAndGetFieldModes(tenantId, memberId, op);

    const selfMemberId = op.operatorMemberId ?? operator?.membershipId;
    if (selfMemberId && memberId === selfMemberId) {
      throw new BusinessException('BAD_REQUEST', '不可在此重置当前正在登录的自身密码，请前往安全中心修改', 400);
    }

    const [target] = await this.#db
      .select({
        memberId: memberships.id,
        accountId: memberships.accountId,
        isPlatformOperator: accounts.isPlatformOperator,
        isSystemTenant: tenants.isSystem,
        tenantSlug: tenants.slug,
      })
      .from(memberships)
      .innerJoin(accounts, eq(memberships.accountId, accounts.id))
      .leftJoin(tenants, eq(memberships.tenantId, tenants.id))
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .limit(1);

    if (!target) {
      throw new BusinessException('NOT_FOUND', '成员不存在', 404);
    }

    const inSystemTenant = Boolean(target.isSystemTenant) || target.tenantSlug === 'platform';
    if (target.isPlatformOperator && !(inSystemTenant && operator.isPlatformOperator)) {
      throw new BusinessException('FORBIDDEN', '无权重置平台运营账号密码', 403);
    }

    const result = await resetAccountPasswordWithRevocation({
      db: this.#db,
      accountId: target.accountId,
      actorAccountId: operator.accountId,
      tenantId,
      sessions: this.#sessions,
      auditSink: this.#auditSink,
    });

    return {
      memberId: target.memberId,
      ...result,
    };
  }

  /**
   * Protects platform operators inside the system tenant and the last remaining active
   * super-admin in a tenant; secondary super-admins can be disabled or removed.
   */
  async #isProtectedSuperAdminMember(tenantId: string, memberId: string): Promise<boolean> {
    const assignedRoles = await this.#db
      .select({
        status: memberships.status,
        isSuperAdmin: roles.isSuperAdmin,
        isPlatformOperator: accounts.isPlatformOperator,
        isSystemTenant: tenants.isSystem,
        tenantSlug: tenants.slug,
      })
      .from(memberships)
      .innerJoin(accounts, eq(memberships.accountId, accounts.id))
      .leftJoin(tenants, eq(memberships.tenantId, tenants.id))
      .leftJoin(
        roleAssignments,
        and(eq(roleAssignments.memberId, memberships.id), eq(roleAssignments.tenantId, memberships.tenantId)),
      )
      .leftJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)));

    if (assignedRoles.length === 0) return false;
    const isPlatformInSys = assignedRoles.some(
      (r) => Boolean(r.isPlatformOperator) && (Boolean(r.isSystemTenant) || r.tenantSlug === 'platform'),
    );
    if (isPlatformInSys) return true;

    const hasSuperRole = assignedRoles.some((r) => Boolean(r.isSuperAdmin));
    if (!hasSuperRole) return false;

    const isTargetActive = assignedRoles[0]?.status !== 'disabled';
    if (!isTargetActive) return false;

    const activeSuperMembers = await this.#db
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(
        roleAssignments,
        and(eq(roleAssignments.memberId, memberships.id), eq(roleAssignments.tenantId, memberships.tenantId)),
      )
      .innerJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.status, 'active'),
          eq(roles.isSuperAdmin, true),
        ),
      );

    const distinctIds = new Set(activeSuperMembers.map((m) => m.id));
    distinctIds.delete(memberId);
    return distinctIds.size === 0;
  }

  async #lockOrgDepartmentsIfPresent(
    client: pg.PoolClient,
    tenantId: string,
    extensions?: Record<string, any>,
  ): Promise<void> {
    const orgPayload = extensions?.org_affiliations;
    if (!orgPayload) return;

    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('org_dept_tree_' || $1))", [tenantId]);

    const targetDeptIds: string[] = [];
    if (orgPayload.primaryDeptId) targetDeptIds.push(orgPayload.primaryDeptId);
    if (Array.isArray(orgPayload.affiliations)) {
      for (const aff of orgPayload.affiliations) {
        if (aff.deptId && !targetDeptIds.includes(aff.deptId)) {
          targetDeptIds.push(aff.deptId);
        }
      }
    }

    if (targetDeptIds.length > 0) {
      const deptRows = await client.query(
        `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        [tenantId, targetDeptIds],
      );
      const allDeptIdsToLock = new Set<string>();
      for (const r of deptRows.rows) {
        allDeptIdsToLock.add(r.id);
        if (r.path) {
          r.path.split('/').filter(Boolean).forEach((seg: string) => allDeptIdsToLock.add(seg));
        }
      }
      for (const dId of targetDeptIds) {
        allDeptIdsToLock.add(dId);
      }
      const sortedDeptIds = Array.from(allDeptIdsToLock).sort();
      await client.query(
        `SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[]) ORDER BY id ASC FOR UPDATE`,
        [tenantId, sortedDeptIds],
      );
    }
  }
}
