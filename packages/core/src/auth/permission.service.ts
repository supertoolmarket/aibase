import { isTenantMaintenancePermission } from './sudo-tenant-scope.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { eq, and, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { roles, roleAssignments, rolePermissions, memberships, accounts, tenants } from '../database/schema.js';
import type { RoleBrief } from './types.js';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import { PermissionRegistry, defaultPermissionRegistry } from './permission-registry.js';
import { getInternalStoreClient } from '../database/plugin-extension-store.js';
import { DATA_SCOPE, mergeDataScopes, type DataScope } from './data-scope.js';
import { SYSTEM_TENANT_SLUG } from './platform-settings.util.js';

export type FieldMode = 'editable' | 'readonly' | 'hidden';

const FIELD_MODE_RANK: Record<FieldMode, number> = {
  editable: 2,
  readonly: 1,
  hidden: 0,
};

export function mergeFieldModes(modes: Array<string | null | undefined>): FieldMode {
  const valid = modes.filter(
    (m): m is FieldMode => m === 'editable' || m === 'readonly' || m === 'hidden',
  );
  if (valid.length === 0) return 'editable';
  return valid.reduce((widest, m) =>
    FIELD_MODE_RANK[m] > FIELD_MODE_RANK[widest] ? m : widest,
  );
}

export interface ComputedPermissions {
  roles: RoleBrief[];
  permissions: string[];
  isSuperAdmin: boolean;
  dataScope: DataScope;
  fieldModes: Record<string, FieldMode>;
  tenantRoles?: RoleBrief[];
  tenantPermissions?: string[];
  tenantIsSuperAdmin?: boolean;
  tenantDataScope?: DataScope;
  tenantFieldModes?: Record<string, FieldMode>;
}

export interface MyPermissionItem {
  id: string;
  code: string;
  type: 'menu' | 'operation' | 'field';
  label: string;
  module: string;
  moduleName: string;
  fieldMode: FieldMode | null;
}

@Injectable()
export class PermissionService {
  readonly #db: NodePgDatabase<typeof schema>;
  readonly #spiRegistry?: KernelSpiRegistry;
  readonly #registry: PermissionRegistry;

  constructor(
    @Inject(KERNEL_DRIZZLE) db: NodePgDatabase<typeof schema>,
    @Optional() spiRegistry?: KernelSpiRegistry,
    @Optional() registry?: PermissionRegistry,
  ) {
    this.#db = db;
    this.#spiRegistry = spiRegistry;
    this.#registry = registry ?? defaultPermissionRegistry;
  }

  /** Only called after a memberless platform session has been authenticated. */
  getPlatformMaintenancePermissions(elevated = false): ComputedPermissions {
    const permissions = elevated ? this.#registry.getTree().flatMap(g => g.permissions.map(p => p.code)).filter(isTenantMaintenancePermission) : [];
    return {
      roles: [{ id: 'role_platform_maintenance', code: 'platform_maintenance', name: '平台运维', isSuperAdmin: false }],
      permissions,
      isSuperAdmin: false,
      dataScope: DATA_SCOPE.all,
      fieldModes: elevated ? this.#buildDefaultSuperAdminFieldModes() : {},
      tenantRoles: [],
      tenantPermissions: [],
      tenantIsSuperAdmin: false,
      tenantDataScope: DATA_SCOPE.self,
      tenantFieldModes: {},
    };
  }

  async getMemberPermissions(memberId: string, tenantId: string): Promise<ComputedPermissions> {
    if (!memberId || !tenantId) {
      return {
        roles: [],
        permissions: [],
        isSuperAdmin: false,
        dataScope: DATA_SCOPE.self,
        fieldModes: {},
        tenantRoles: [],
        tenantPermissions: [],
        tenantIsSuperAdmin: false,
        tenantDataScope: DATA_SCOPE.self,
        tenantFieldModes: {},
      };
    }

    const [m] = await this.#db
      .select({
        id: memberships.id,
        status: memberships.status,
        accountId: memberships.accountId,
        isPlatformOperator: accounts.isPlatformOperator,
      })
      .from(memberships)
      .leftJoin(accounts, eq(memberships.accountId, accounts.id))
      .where(and(eq(memberships.id, memberId), eq(memberships.tenantId, tenantId)))
      .limit(1);

    if (!m || m.status !== 'active') {
      throw new BusinessException('FORBIDDEN', '成员不存在或已被停用');
    }

    const isPlatformOp = !!m.isPlatformOperator;

    const assignedRows = await this.#db
      .select({
        roleId: roles.id,
        code: roles.code,
        name: roles.name,
        isSuperAdmin: roles.isSuperAdmin,
        status: roles.status,
      })
      .from(roleAssignments)
      .innerJoin(roles, and(eq(roleAssignments.roleId, roles.id), eq(roleAssignments.tenantId, roles.tenantId)))
      .where(
        and(
          eq(roleAssignments.memberId, memberId),
          eq(roleAssignments.tenantId, tenantId),
          eq(roles.status, 'active'),
        ),
      );

    const spiRoleIds: string[] = [];
    const resolver = this.#spiRegistry?.getOrgRoleResolver();
    if (resolver) {
      const extraIds = await resolver.resolveAdditionalRoleIds(memberId, tenantId);
      if (Array.isArray(extraIds)) {
        spiRoleIds.push(...extraIds);
      }
    }

    const allRoleIds = Array.from(new Set([...assignedRows.map((r) => r.roleId), ...spiRoleIds]));
    if (allRoleIds.length === 0) {
      if (isPlatformOp) {
        return {
          roles: [
            {
              id: 'role_platform_operator',
              code: 'platform_operator',
              name: '平台管理员',
              isSuperAdmin: true,
            },
          ],
          permissions: ['*'],
          isSuperAdmin: true,
          dataScope: DATA_SCOPE.all,
          fieldModes: this.#buildDefaultSuperAdminFieldModes(),
          tenantRoles: [],
          tenantPermissions: [],
          tenantIsSuperAdmin: false,
          tenantDataScope: DATA_SCOPE.self,
          tenantFieldModes: {},
        };
      }
      return {
        roles: [],
        permissions: [],
        isSuperAdmin: false,
        dataScope: DATA_SCOPE.self,
        fieldModes: {},
        tenantRoles: [],
        tenantPermissions: [],
        tenantIsSuperAdmin: false,
        tenantDataScope: DATA_SCOPE.self,
        tenantFieldModes: {},
      };
    }

    const allRoles = await this.#db
      .select({
        id: roles.id,
        code: roles.code,
        name: roles.name,
        isSuperAdmin: roles.isSuperAdmin,
        status: roles.status,
        dataScope: roles.dataScope,
      })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, allRoleIds), eq(roles.status, 'active')));

    const tenantIsSuperAdmin = allRoles.some((r) => !!r.isSuperAdmin);
    const tenantDataScope: DataScope = tenantIsSuperAdmin
      ? DATA_SCOPE.all
      : mergeDataScopes(allRoles.map((r) => r.dataScope));
    const tenantRoles: RoleBrief[] = allRoles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      isSuperAdmin: !!r.isSuperAdmin,
    }));

    const isSuperAdmin = isPlatformOp || tenantIsSuperAdmin;
    const dataScope: DataScope = isSuperAdmin ? DATA_SCOPE.all : tenantDataScope;

    const rolesBrief: RoleBrief[] = allRoles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      isSuperAdmin: isPlatformOp || !!r.isSuperAdmin,
    }));

    const activeRoleIds = allRoles.map((r) => r.id);

    const permRows = await this.#db
      .select({
        permission: rolePermissions.permission,
        fieldMode: rolePermissions.fieldMode,
      })
      .from(rolePermissions)
      .where(and(inArray(rolePermissions.roleId, activeRoleIds), eq(rolePermissions.tenantId, tenantId)));

    const tenantPermSet = new Set<string>(permRows.map((p) => p.permission));
    if (tenantIsSuperAdmin) {
      tenantPermSet.add('*');
    }

    const permSet = new Set<string>(tenantPermSet);

    if (isSuperAdmin) {
      permSet.add('*');
    }

    const tenantFieldModes: Record<string, FieldMode> = {};
    if (tenantIsSuperAdmin) {
      Object.assign(tenantFieldModes, this.#buildDefaultSuperAdminFieldModes());
    } else {
      const groupedFieldModes = new Map<string, string[]>();
      for (const p of permRows) {
        if (!p?.permission?.startsWith('field:')) continue;
        const mode = p.fieldMode || 'editable';
        const list = groupedFieldModes.get(p.permission) ?? [];
        list.push(mode);
        groupedFieldModes.set(p.permission, list);
      }
      for (const [code, list] of groupedFieldModes.entries()) {
        tenantFieldModes[code] = mergeFieldModes(list);
      }
    }

    const fieldModes: Record<string, FieldMode> = isSuperAdmin
      ? this.#buildDefaultSuperAdminFieldModes()
      : { ...tenantFieldModes };

    return {
      roles: rolesBrief,
      permissions: Array.from(permSet),
      isSuperAdmin,
      dataScope,
      fieldModes,
      tenantRoles,
      tenantPermissions: Array.from(tenantPermSet),
      tenantIsSuperAdmin,
      tenantDataScope,
      tenantFieldModes,
    };
  }

  async isSystemTenant(tenantId: string): Promise<boolean> {
    if (!tenantId) return false;
    try {
      const [row] = await this.#db
        .select({ isSystem: tenants.isSystem, slug: tenants.slug })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      return Boolean(row?.isSystem || row?.slug === SYSTEM_TENANT_SLUG);
    } catch {
      return false;
    }
  }

  #buildDefaultSuperAdminFieldModes(): Record<string, FieldMode> {
    const out: Record<string, FieldMode> = {};
    for (const group of this.#registry.getTree()) {
      for (const p of group.permissions) {
        if (p.code.startsWith('field:') || p.type === 'field') {
          out[p.code] = 'editable';
        }
      }
    }
    return out;
  }

  checkPermission(
    operatorPermissions: string[] = [],
    isSuperAdmin: boolean = false,
    required: string | string[],
    mode: 'any' | 'all' = 'any',
  ): boolean {
    if (isSuperAdmin || operatorPermissions.includes('*')) {
      return true;
    }

    const requiredArray = Array.isArray(required) ? required : [required];
    if (requiredArray.length === 0) {
      return true;
    }

    if (mode === 'all') {
      return requiredArray.every((code) => operatorPermissions.includes(code));
    }
    return requiredArray.some((code) => operatorPermissions.includes(code));
  }

  validateGrantablePermissions(
    operatorPermissions: string[] = [],
    isSuperAdmin: boolean = false,
    targetPermissions: string[],
  ): void {
    if (isSuperAdmin) {
      return;
    }

    const hasWildcard = operatorPermissions.includes('*');

    for (const perm of targetPermissions) {
      if (perm === '*') {
        throw new BusinessException('FORBIDDEN', '普通管理员严禁向角色授予超级通配符 *', {
          httpStatus: 403,
          subCode: 'PRIVILEGE_ESCALATION_DENIED',
        });
      }
      if (!hasWildcard && !operatorPermissions.includes(perm)) {
        throw new BusinessException(
          'FORBIDDEN',
          `严禁授予超出自身有效持有范围的权限: ${perm}`,
          {
            httpStatus: 403,
            subCode: 'PRIVILEGE_ESCALATION_DENIED',
          },
        );
      }
    }
  }

  async validateRolesGrantable(
    tenantId: string,
    roleIds: string[],
    operatorPermissions: string[] = [],
    isSuperAdmin: boolean = false,
    storeOrClient?: any,
  ): Promise<void> {
    if (isSuperAdmin || !roleIds || roleIds.length === 0) {
      return;
    }

    let client: { query: (sql: string, params?: any[]) => Promise<any> } | null = null;
    if (storeOrClient) {
      const storeClient = getInternalStoreClient(storeOrClient);
      if (storeClient && typeof (storeClient as any).query === 'function') {
        client = storeClient as any;
      } else if (typeof storeOrClient.query === 'function') {
        client = storeOrClient;
      }
    }

    let roleRows: Array<{ id: string; isSuperAdmin: boolean; status: string }>;
    if (client) {
      const res = await client.query(
        `SELECT id, is_super_admin AS "isSuperAdmin", status FROM admin_roles WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        [tenantId, roleIds],
      );
      roleRows = res.rows || [];
    } else {
      roleRows = await this.#db
        .select({ id: roles.id, isSuperAdmin: roles.isSuperAdmin, status: roles.status })
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, roleIds)));
    }

    for (const r of roleRows) {
      if (r.status === 'active' && r.isSuperAdmin) {
        throw new BusinessException(
          'PRIVILEGE_ESCALATION_DENIED',
          '禁止将成员加入包含超级管理员角色的部门',
          403,
        );
      }
    }

    const activeRoleIds = roleRows.filter((r) => r.status === 'active').map((r) => r.id);
    if (activeRoleIds.length === 0) return;

    let permCodes: string[];
    if (client) {
      const res = await client.query(
        `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
        [tenantId, activeRoleIds],
      );
      permCodes = res.rows.map((r: any) => r.permission);
    } else {
      const permRows = await this.#db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(and(eq(rolePermissions.tenantId, tenantId), inArray(rolePermissions.roleId, activeRoleIds)));
      permCodes = permRows.map((p) => p.permission);
    }

    this.validateGrantablePermissions(operatorPermissions, isSuperAdmin, permCodes);
  }

  async getMyPermissions(
    memberId?: string,
    tenantId?: string,
    isPlatformOperator = false,
    options?: { nativeOnly?: boolean },
  ): Promise<MyPermissionItem[]> {
    const nativeOnly = Boolean(options?.nativeOnly);
    let isAll = !nativeOnly && isPlatformOperator;
    let grantedCodes = new Set<string>();
    let fieldModes: Record<string, FieldMode> = {};

    if (memberId && tenantId) {
      const computed = await this.getMemberPermissions(memberId, tenantId);
      if (nativeOnly) {
        const tenantPerms = computed.tenantPermissions ?? [];
        isAll = Boolean(computed.tenantIsSuperAdmin) || tenantPerms.includes('*');
        grantedCodes = new Set(tenantPerms.filter((c) => c !== '*'));
        fieldModes = computed.tenantFieldModes ?? computed.fieldModes ?? {};
      } else {
        isAll = isAll || computed.isSuperAdmin || computed.permissions.includes('*');
        grantedCodes = new Set(computed.permissions.filter((c) => c !== '*'));
        fieldModes = computed.fieldModes ?? {};
      }
    } else if (nativeOnly || !isPlatformOperator) {
      return [];
    }

    const toType = (code: string): 'menu' | 'operation' | 'field' =>
      code.startsWith('menu:') ? 'menu' : code.startsWith('field:') ? 'field' : 'operation';

    const tree = this.#registry.getTree();
    const result: MyPermissionItem[] = [];
    const seen = new Set<string>();

    for (const group of tree) {
      for (const item of group.permissions) {
        const permType = item.type ?? toType(item.code);
        if (!isAll && !grantedCodes.has(item.code)) continue;
        seen.add(item.code);
        result.push({
          id: item.code,
          code: item.code,
          type: permType,
          label: item.name,
          module: group.module,
          moduleName: group.name,
          fieldMode: permType === 'field' ? (isAll ? 'editable' : (fieldModes[item.code] ?? 'editable')) : null,
        });
      }
    }

    if (!isAll) {
      for (const code of grantedCodes) {
        if (seen.has(code)) continue;
        const permType = toType(code);
        result.push({
          id: code,
          code,
          type: permType,
          label: code,
          module: 'custom',
          moduleName: '其他权限',
          fieldMode: permType === 'field' ? (fieldModes[code] ?? 'editable') : null,
        });
      }
    }

    return result;
  }
}
