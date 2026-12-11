import { Inject, Injectable, Optional } from '@nestjs/common';
import { eq, and, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { roles, rolePermissions, roleAssignments, memberships } from '../database/schema.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';
import { PermissionService } from './permission.service.js';
import { PermissionRegistry, defaultPermissionRegistry } from './permission-registry.js';
import { normalizeDataScope } from './data-scope.js';
import type { RequestContext } from './types.js';
import type { CreateRoleDto, UpdateRoleDto } from './dto/role.dto.js';

@Injectable()
export class RolesService {
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #permissionService: PermissionService;
  readonly #permissionRegistry: PermissionRegistry;

  constructor(
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    permissionService: PermissionService,
    @Optional() permissionRegistry?: PermissionRegistry,
  ) {
    this.#db = db;
    this.#permissionService = permissionService;
    this.#permissionRegistry = permissionRegistry ?? defaultPermissionRegistry;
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
        operatorMemberId: operator?.membershipId ?? (operator as any)?.memberId ?? null,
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

    const suppliedMemberId = operator?.membershipId ?? (operator as any)?.memberId;
    if (suppliedMemberId && suppliedMemberId !== m.id) {
      throw new BusinessException('FORBIDDEN', '操作人成员身份校验不一致，禁止冒用其他成员编号', 403);
    }

    return this.#resolveOperatorForMember(tenantId, m.id, requiredPerm);
  }

  async #resolveOperatorForMember(tenantId: string, memberId: string, requiredPerm?: string) {
    const computed = await this.#permissionService.getMemberPermissions(memberId, tenantId);
    const isSuper = computed.isSuperAdmin;
    const permissions = computed.permissions;

    if (requiredPerm && !isSuper) {
      const hasPerm = this.#permissionService.checkPermission(permissions, isSuper, requiredPerm);
      if (!hasPerm) {
        throw new BusinessException('FORBIDDEN', `缺少必要操作权限: [${requiredPerm}]`, 403);
      }
    }

    return {
      isSuperAdmin: isSuper,
      permissions,
      operatorMemberId: memberId,
    };
  }

  getPermissionsTree() {
    return this.#permissionRegistry.getTree();
  }

  async listRoles(tenantId: string, operator?: RequestContext) {
    await this.#resolveOperatorContext(tenantId, operator, 'sys:role:list');
    const list = await this.#db
      .select()
      .from(roles)
      .where(eq(roles.tenantId, tenantId));
    return list;
  }

  async getRole(tenantId: string, roleId: string, operator?: RequestContext) {
    await this.#resolveOperatorContext(tenantId, operator, 'sys:role:list');
    const [role] = await this.#db
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)))
      .limit(1);

    if (!role) {
      throw new BusinessException('NOT_FOUND', '角色不存在', 404);
    }

    const perms = await this.#db
      .select({
        permission: rolePermissions.permission,
        fieldMode: rolePermissions.fieldMode,
      })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.tenantId, tenantId)));

    const fieldModes: Record<string, string> = {};
    for (const p of perms) {
      if (p.permission.startsWith('field:')) {
        fieldModes[p.permission] = p.fieldMode || 'editable';
      }
    }

    return {
      ...role,
      permissions: perms.map((p) => p.permission),
      fieldModes,
    };
  }

  async createRole(tenantId: string, dto: CreateRoleDto, operator: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:role:create');

    if (dto.code.trim().toLowerCase() === 'admin') {
      throw new BusinessException('FORBIDDEN', '角色编码 [admin] 为系统内置超管保留编码，严禁手动创建', 403);
    }

    const [existing] = await this.#db
      .select()
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, dto.code)))
      .limit(1);

    if (existing) {
      throw new BusinessException('BAD_REQUEST', `角色编码 [${dto.code}] 已存在`, 400);
    }

    const [created] = await this.#db
      .insert(roles)
      .values({
        tenantId,
        code: dto.code,
        name: dto.name,
        i18n_name: dto.i18n_name ?? null,
        description: dto.description ?? null,
        isSuperAdmin: false, // 铁律：API 创建角色绝对为普通角色
        isSystem: false,
        status: 'active',
        dataScope: dto.dataScope ? normalizeDataScope(dto.dataScope) : 'all',
        customScope: dto.customScope ?? null,
        creator: op.operatorMemberId ?? null,
        updater: op.operatorMemberId ?? null,
      })
      .returning();

    return created;
  }

  async updateRole(tenantId: string, roleId: string, dto: UpdateRoleDto, operator: RequestContext) {
    const op = await this.#resolveOperatorContext(tenantId, operator, 'sys:role:update');
    const [role] = await this.#db
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)))
      .limit(1);

    if (!role) {
      throw new BusinessException('NOT_FOUND', '角色不存在', 404);
    }

    if (role.isSuperAdmin && !op.isSuperAdmin) {
      throw new BusinessException('FORBIDDEN', '非超管无权修改超管角色', 403);
    }

    if (role.isSuperAdmin || role.isSystem || role.code === 'admin' || role.code === 'super_admin') {
      if (dto.status === 'disabled') {
        throw new BusinessException('FORBIDDEN', '系统内置超级管理员角色禁止修改或删除', 403);
      }
    }

    if (dto.status === 'active' && role.status !== 'active' && !op.isSuperAdmin) {
      const rolePerms = await this.#db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)));
      const permList = rolePerms.map((r) => r.permission);
      this.#permissionService.validateGrantablePermissions(
        op.permissions,
        op.isSuperAdmin,
        permList,
      );
    }

    const updatePayload: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
      updater: op.operatorMemberId ?? null,
    };

    if (dto.name !== undefined) updatePayload.name = dto.name;
    if (dto.description !== undefined) updatePayload.description = dto.description;
    if (dto.i18n_name !== undefined) updatePayload.i18n_name = dto.i18n_name;
    if (dto.status !== undefined) updatePayload.status = dto.status;
    if (dto.dataScope !== undefined) updatePayload.dataScope = normalizeDataScope(dto.dataScope);
    if (dto.customScope !== undefined) updatePayload.customScope = dto.customScope;

    const [updated] = await this.#db
      .update(roles)
      .set(updatePayload)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)))
      .returning();

    return updated;
  }

  async deleteRole(tenantId: string, roleId: string, operator?: RequestContext) {
    await this.#resolveOperatorContext(tenantId, operator, 'sys:role:delete');
    const [role] = await this.#db
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)))
      .limit(1);

    if (!role) {
      throw new BusinessException('NOT_FOUND', '角色不存在', 404);
    }

    if (role.isSystem || role.isSuperAdmin || role.code === 'admin' || role.code === 'super_admin') {
      throw new BusinessException('FORBIDDEN', '系统内置超级管理员角色禁止修改或删除', 403);
    }

    await this.#db
      .delete(roles)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)));

    return { success: true };
  }

  async setRolePermissions(
    tenantId: string,
    roleId: string,
    targetPermissions: string[],
    operator: RequestContext,
    fieldModes?: Record<string, 'editable' | 'readonly' | 'hidden'>,
  ) {
    const op = await this.#resolveOperatorContext(tenantId, operator);
    if (!op.isSuperAdmin) {
      const hasPerm = this.#permissionService.checkPermission(
        op.permissions,
        false,
        ['sys:role:permission:update', 'sys:role:update'],
        'any',
      );
      if (!hasPerm) {
        throw new BusinessException('FORBIDDEN', '缺少角色权限配置权限 [sys:role:update]', 403);
      }
    }

    const [role] = await this.#db
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.tenantId, tenantId)))
      .limit(1);

    if (!role) {
      throw new BusinessException('NOT_FOUND', '角色不存在', 404);
    }

    const combinedPerms = new Set(targetPermissions);
    if (fieldModes) {
      for (const code of Object.keys(fieldModes)) {
        if (code.startsWith('field:')) {
          combinedPerms.add(code);
        }
      }
    }
    const mergedTargetPerms = Array.from(combinedPerms);

    this.#permissionService.validateGrantablePermissions(
      op.permissions,
      op.isSuperAdmin,
      mergedTargetPerms,
    );

    if (role.isSuperAdmin && !op.isSuperAdmin) {
      throw new BusinessException('FORBIDDEN', '非超管无权修改超管角色权限', 403);
    }

    const uniquePerms = mergedTargetPerms;

    await this.#db.transaction(async (tx) => {
      await tx
        .delete(rolePermissions)
        .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)));

      if (uniquePerms.length > 0) {
        await tx.insert(rolePermissions).values(
          uniquePerms.map((perm) => ({
            tenantId,
            roleId,
            permission: perm,
            fieldMode: perm.startsWith('field:') ? (fieldModes?.[perm] ?? 'editable') : null,
            creator: op.operatorMemberId ?? null,
            updater: op.operatorMemberId ?? null,
          })),
        );
      }
    });

    return { success: true, count: uniquePerms.length };
  }

  async assignMemberRoles(
    tenantId: string,
    memberId: string,
    targetRoleIds: string[],
    operator: RequestContext,
  ) {
    const op = await this.#resolveOperatorContext(tenantId, operator);
    if (!op.isSuperAdmin) {
      const hasPerm = this.#permissionService.checkPermission(op.permissions, false, 'sys:role:assign');
      if (!hasPerm) {
        throw new BusinessException('FORBIDDEN', '缺少角色分配权限 [sys:role:assign]', 403);
      }
    }

    const [targetMember] = await this.#db
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .limit(1);

    if (!targetMember || targetMember.status !== 'active') {
      throw new BusinessException('FORBIDDEN', '目标成员不存在或已被停用', 403);
    }

    const uniqueRoleIds = Array.from(new Set(targetRoleIds));
    const targetRoles =
      uniqueRoleIds.length > 0
        ? await this.#db
            .select()
            .from(roles)
            .where(and(inArray(roles.id, uniqueRoleIds), eq(roles.tenantId, tenantId)))
        : [];

    if (targetRoles.length !== uniqueRoleIds.length) {
      throw new BusinessException('BAD_REQUEST', '部分角色不存在或不属于当前租户', 400);
    }

    if (!op.isSuperAdmin) {
      const hasSuperRole = targetRoles.some((r) => !!r.isSuperAdmin);
      if (hasSuperRole) {
        throw new BusinessException(
          'FORBIDDEN',
          '非超管严禁分配超级管理员特权角色',
          {
            httpStatus: 403,
            subCode: 'PRIVILEGE_ESCALATION_DENIED',
          },
        );
      }
    }

    if (!op.isSuperAdmin && uniqueRoleIds.length > 0) {
      const rolePermRows = await this.#db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(and(inArray(rolePermissions.roleId, uniqueRoleIds), eq(rolePermissions.tenantId, tenantId)));

      const targetPerms = rolePermRows.map((p) => p.permission);
      this.#permissionService.validateGrantablePermissions(
        op.permissions,
        false,
        targetPerms,
      );
    }

    await this.#db.transaction(async (tx) => {
      await tx
        .delete(roleAssignments)
        .where(and(eq(roleAssignments.tenantId, tenantId), eq(roleAssignments.memberId, memberId)));

      if (uniqueRoleIds.length > 0) {
        await tx.insert(roleAssignments).values(
          uniqueRoleIds.map((rId) => ({
            tenantId,
            memberId,
            roleId: rId,
            creator: op.operatorMemberId ?? null,
            updater: op.operatorMemberId ?? null,
          })),
        );
      }
    });

    return { success: true, count: uniqueRoleIds.length };
  }
}
