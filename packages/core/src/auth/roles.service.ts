import { Inject, Injectable, Optional } from '@nestjs/common';
import { eq, and, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@stm/admin-common';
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

    if (current.isPlatformOperator) {
      return {
        isSuperAdmin: true,
        permissions: ['*'],
        operatorMemberId: operator?.membershipId ?? (operator as any)?.memberId ?? null,
      };
    }

    // 强制从数据库权威核实当前认证账号在目标租户下的真实成员身份 (SSOT)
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

    // 严厉防提权防线：严禁冒用同租户其他成员（特别是超管）的 membershipId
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

  /** 获取微内核系统权限点树形结构 (消费 PermissionRegistry 动态聚合 SSOT) */
  getPermissionsTree() {
    return this.#permissionRegistry.getTree();
  }

  /** 查询租户内所有角色 */
  async listRoles(tenantId: string, operator?: RequestContext) {
    await this.#resolveOperatorContext(tenantId, operator, 'sys:role:list');
    const list = await this.#db
      .select()
      .from(roles)
      .where(eq(roles.tenantId, tenantId));
    return list;
  }

  /** 获取单个角色详情（含权限点） */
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

  /** 创建角色（严格屏蔽 is_super_admin 提权注入） */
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

  /** 更新角色（系统内置角色不可改 code/isSystem/isSuperAdmin） */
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

    // 特权角色保护：非超管不得修改超管角色（含状态与基本信息）
    if (role.isSuperAdmin && !op.isSuperAdmin) {
      throw new BusinessException('FORBIDDEN', '非超管无权修改超管角色', 403);
    }

    if (role.isSuperAdmin || role.isSystem || role.code === 'admin' || role.code === 'super_admin') {
      if (dto.status === 'disabled') {
        throw new BusinessException('FORBIDDEN', '系统内置超级管理员角色禁止修改或删除', 403);
      }
    }

    // 启用角色视为权限恢复操作：校验目标角色拥有的权限是否处于操作人的可授权闭包内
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

  /** 删除角色（系统内置保护角色不可删除） */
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

  /** 角色赋权（最大可授权闭包校验、字段三态持久化与本人角色防注入） */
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

    // 合并显式配置的 fieldModes 权限码，确保字段三态配置完整落库
    const combinedPerms = new Set(targetPermissions);
    if (fieldModes) {
      for (const code of Object.keys(fieldModes)) {
        if (code.startsWith('field:')) {
          combinedPerms.add(code);
        }
      }
    }
    const mergedTargetPerms = Array.from(combinedPerms);

    // 1. 授权范围闭包核验（反提权核心规则：基于权威数据库权限计算，彻底防止伪造 operator 参数）
    this.#permissionService.validateGrantablePermissions(
      op.permissions,
      op.isSuperAdmin,
      mergedTargetPerms,
    );

    // 2. 特权角色保护：非超管不得修改超管角色权限
    if (role.isSuperAdmin && !op.isSuperAdmin) {
      throw new BusinessException('FORBIDDEN', '非超管无权修改超管角色权限', 403);
    }

    // 3. 去重与事务更新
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

  /** 为成员分配角色（防越权分配超管与防跳板提权） */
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

    // 1. 验证目标成员在租户下存在且有效
    const [targetMember] = await this.#db
      .select()
      .from(memberships)
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .limit(1);

    if (!targetMember || targetMember.status !== 'active') {
      throw new BusinessException('FORBIDDEN', '目标成员不存在或已被停用', 403);
    }

    // 2. 查出待分配的所有角色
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

    // 3. 反提权检查 1：非超管严禁分配包含 isSuperAdmin 的角色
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

    // 4. 反提权检查 2：可授权权限闭包检测（非超管为任何成员分配角色，目标角色所有权限必须完全属于当前操作人实库权限）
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

    // 5. 事务执行分配更新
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
