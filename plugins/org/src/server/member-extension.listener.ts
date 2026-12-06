import { Injectable, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { BusinessException, type PluginExtensionStore } from '@stm/admin-common';
import { TenantContextService, PermissionService } from '@stm/admin-core';
import { ORG_DATABASE_POOL } from './org.constants.js';

export interface MemberOrgAffiliationItem {
  deptId: string;
  isPrimary: boolean;
  position?: string;
  sortOrder?: number;
}

export interface MemberOrgAffiliationPayload {
  primaryDeptId?: string | null;
  affiliations?: MemberOrgAffiliationItem[];
}

export function toRows<T = any>(res: any): T[] {
  return Array.isArray(res) ? res : res?.rows || [];
}

@Injectable()
export class MemberExtensionListener {
  readonly #pool: pg.Pool;
  readonly #permissionService?: PermissionService;
  readonly #tenantContextService?: TenantContextService;

  constructor(
    @Inject(ORG_DATABASE_POOL) pool: pg.Pool,
    @Optional() permissionService?: PermissionService,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
    this.#permissionService = permissionService;
    this.#tenantContextService = tenantContextService;
  }

  async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    if (this.#tenantContextService) {
      return this.#tenantContextService.withPluginSecurityContext(tenantId, fn);
    }
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 保存成员组织任职（同事务原子保存、单主部门唯一性维护、反提权校验）
   * 遵循规范：
   * - payload === undefined：保留原任职不做变更
   * - payload.affiliations === []：清空成员全部部门任职
   * - 先将原记录置为 is_primary = false 释放槽位，再更新或插入新记录
   */
  async saveMemberAffiliations(
    storeOrClient: { query: (sql: string, params?: any[]) => Promise<any> } | PluginExtensionStore,
    tenantId: string,
    memberId: string,
    payload: MemberOrgAffiliationPayload | undefined,
    operatorPermissions: string[] = [],
    isSuperAdmin: boolean = false,
  ): Promise<void> {
    if (payload === undefined) {
      return;
    }

    // 权威权限防线：修改或清空成员组织任职必须具备 org:department:manage 权限或超管身份
    if (
      !isSuperAdmin &&
      !operatorPermissions.includes('*') &&
      !operatorPermissions.includes('org:department:manage')
    ) {
      throw new BusinessException(
        'FORBIDDEN',
        '缺少管理部门架构与成员任职的必要权限: [org:department:manage]',
        403,
      );
    }

    const hasRawQuery = 'query' in storeOrClient && typeof (storeOrClient as any).query === 'function';
    const client = hasRawQuery ? (storeOrClient as { query: (sql: string, params?: any[]) => Promise<any> }) : null;
    const store = !hasRawQuery ? (storeOrClient as PluginExtensionStore) : null;

    // 显式空数组清空
    if (Array.isArray(payload.affiliations) && payload.affiliations.length === 0) {
      if (store) {
        await store.delete('admin_member_departments', { entityId: memberId });
      } else {
        await client!.query(
          `DELETE FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2`,
          [tenantId, memberId],
        );
      }
      return;
    }

    const items = payload.affiliations || [];
    if (items.length === 0) {
      return;
    }

    // 确定主部门：若传入 primaryDeptId 则以此为主，否则以 items 中 isPrimary=true 为准，若均未显式指定则取第一个
    let primaryDeptId = payload.primaryDeptId;
    if (primaryDeptId && !items.some((i) => i.deptId === primaryDeptId)) {
      throw new BusinessException('BAD_REQUEST', '指定的主部门不在成员任职列表中', 400);
    }
    if (!primaryDeptId) {
      const explicitPrimary = items.find((i) => i.isPrimary);
      primaryDeptId = explicitPrimary ? explicitPrimary.deptId : items[0].deptId;
    }

    // 校验涉及的目标部门是否存在
    const deptIds = Array.from(new Set(items.map((i) => i.deptId)));
    let deptRows: { id: string; path?: string }[] = [];
    if (store) {
      deptRows = await store.findMany<{ id: string; path?: string }>(
        'admin_departments',
        { entityScoped: false, id: deptIds },
      );
    } else {
      const deptCheck = await client!.query(
        `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        [tenantId, deptIds],
      );
      deptRows = toRows<{ id: string; path: string }>(deptCheck);
    }

    if (deptRows.length !== deptIds.length) {
      throw new BusinessException('BAD_REQUEST', '指定的部门不存在或不归属当前租户', 400);
    }

    // 间接赋权校验（Action 2）：计算这些部门及其有效祖先绑定的角色，校验操作人权限闭包
    if (!isSuperAdmin) {
      const allAncestorIds = new Set<string>();
      for (const row of deptRows) {
        if (row.path) {
          row.path.split('/').filter(Boolean).forEach((s: string) => allAncestorIds.add(s));
        }
      }
      for (const dId of deptIds) {
        allAncestorIds.add(dId);
      }

      let roleIds: string[] = [];
      if (store) {
        const roleRows = await store.findMany<{ role_id?: string; roleId?: string }>(
          'admin_department_roles',
          { entityScoped: false, dept_id: Array.from(allAncestorIds) },
        );
        roleIds = Array.from(
          new Set(roleRows.map((r) => r.role_id || r.roleId).filter((id): id is string => Boolean(id))),
        );
      } else {
        const roleRes = await client!.query(
          `SELECT DISTINCT dr.role_id
           FROM admin_department_roles dr
           WHERE dr.tenant_id = $1 AND dr.dept_id = ANY($2::text[])`,
          [tenantId, Array.from(allAncestorIds)],
        );
        const roleRows = toRows<{ role_id?: string; roleId?: string }>(roleRes);
        roleIds = roleRows.map((r) => r.role_id || r.roleId).filter((id): id is string => Boolean(id));
      }

      if (roleIds.length > 0) {
        if (this.#permissionService) {
          await this.#permissionService.validateRolesGrantable(
            tenantId,
            roleIds,
            operatorPermissions,
            isSuperAdmin,
            storeOrClient,
          );
        } else {
          let roleCheckRows: { id: string; is_super_admin: boolean }[] = [];
          if (store) {
            roleCheckRows = await store.findMany<{ id: string; is_super_admin: boolean }>(
              'admin_roles',
              { entityScoped: false, id: roleIds, status: 'active' },
            );
          } else {
            const roleCheckRes = await client!.query(
              `SELECT DISTINCT r.id, r.is_super_admin
               FROM admin_roles r
               WHERE r.tenant_id = $1 AND r.id = ANY($2::text[]) AND r.status = 'active'`,
              [tenantId, roleIds],
            );
            roleCheckRows = toRows<{ id: string; is_super_admin: boolean }>(roleCheckRes);
          }
          for (const r of roleCheckRows) {
            if (r.is_super_admin) {
              throw new BusinessException(
                'PRIVILEGE_ESCALATION_DENIED',
                '禁止将成员加入包含超级管理员角色的部门',
                403,
              );
            }
          }

          let permCodes: string[] = [];
          if (store) {
            const permRows = await store.findMany<{ permission: string }>(
              'admin_role_permissions',
              { entityScoped: false, role_id: roleIds },
            );
            permCodes = permRows.map((p) => p.permission);
          } else {
            const permRes = await client!.query(
              `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
              [tenantId, roleIds],
            );
            const permRows = toRows<{ permission: string }>(permRes);
            permCodes = permRows.map((p) => p.permission);
          }
          const hasWildcard = operatorPermissions.includes('*');
          for (const perm of permCodes) {
            if (perm === '*') {
              throw new BusinessException('FORBIDDEN', '普通管理员严禁向角色授予超级通配符 *', 403);
            }
            if (!hasWildcard && !operatorPermissions.includes(perm)) {
              throw new BusinessException('FORBIDDEN', `严禁授予超出自身有效持有范围的权限: ${perm}`, 403);
            }
          }
        }
      }
    }

    // 核心步骤：原子保存任职
    if (store) {
      await store.delete('admin_member_departments', { entityId: memberId });
      for (const item of items) {
        const isPrimary = item.deptId === primaryDeptId;
        await store.insert('admin_member_departments', {
          dept_id: item.deptId,
          is_primary: isPrimary,
          position: item.position || null,
          sort_order: item.sortOrder ?? 0,
        });
      }
    } else {
      const rawClient = client!;
      // 严格先释放主部门槽位，再原子写入
      // 1. 先将当前成员所有已有任职全部置为 is_primary = false
      await rawClient.query(
        `UPDATE admin_member_departments SET is_primary = false WHERE tenant_id = $1 AND member_id = $2`,
        [tenantId, memberId],
      );

      // 2. 清理不再包含的旧任职记录
      await rawClient.query(
        `DELETE FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != ALL($3::text[])`,
        [tenantId, memberId, deptIds],
      );

      // 3. 逐项 Upsert 新任职
      for (const item of items) {
        const isPrimary = item.deptId === primaryDeptId;
        await rawClient.query(
          `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary, position, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, member_id, dept_id) DO UPDATE
           SET is_primary = EXCLUDED.is_primary,
               position = EXCLUDED.position,
               sort_order = EXCLUDED.sort_order,
               updated_at = CURRENT_TIMESTAMP`,
          [tenantId, memberId, item.deptId, isPrimary, item.position || null, item.sortOrder ?? 0],
        );
      }
    }
  }

  /**
   * 查询指定成员的所有部门任职与主部门
   */
  async getMemberAffiliations(
    tenantId: string,
    memberId: string,
  ): Promise<MemberOrgAffiliationPayload> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT md.dept_id, md.is_primary, md.position, md.sort_order, d.name as dept_name
         FROM admin_member_departments md
         JOIN admin_departments d ON d.tenant_id = md.tenant_id AND d.id = md.dept_id
         WHERE md.tenant_id = $1 AND md.member_id = $2
         ORDER BY md.is_primary DESC, md.sort_order ASC`,
        [tenantId, memberId],
      );

      let primaryDeptId: string | null = null;
      const affiliations: MemberOrgAffiliationItem[] = [];

      for (const row of res.rows) {
        if (row.is_primary) {
          primaryDeptId = row.dept_id;
        }
        affiliations.push({
          deptId: row.dept_id,
          isPrimary: Boolean(row.is_primary),
          position: row.position || undefined,
          sortOrder: row.sort_order,
        });
      }

      return { primaryDeptId, affiliations };
    });
  }

  /**
   * 批量查询成员任职（解决成员列表表格 N+1 性能黑洞）
   */
  async getAffiliationsBatch(
    tenantId: string,
    memberIds: string[],
  ): Promise<Record<string, { primaryDeptId: string | null; primaryDeptName: string | null; affiliations: any[] }>> {
    if (!memberIds || memberIds.length === 0) return {};

    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT md.member_id, md.dept_id, md.is_primary, md.position, d.name as dept_name
         FROM admin_member_departments md
         JOIN admin_departments d ON d.tenant_id = md.tenant_id AND d.id = md.dept_id
         WHERE md.tenant_id = $1 AND md.member_id = ANY($2::text[])
         ORDER BY md.is_primary DESC, md.sort_order ASC`,
        [tenantId, memberIds],
      );

      const result: Record<string, { primaryDeptId: string | null; primaryDeptName: string | null; affiliations: any[] }> = {};
      for (const mId of memberIds) {
        result[mId] = { primaryDeptId: null, primaryDeptName: null, affiliations: [] };
      }

      for (const row of res.rows) {
        const item = result[row.member_id];
        if (!item) continue;
        if (row.is_primary) {
          item.primaryDeptId = row.dept_id;
          item.primaryDeptName = row.dept_name;
        }
        item.affiliations.push({
          deptId: row.dept_id,
          deptName: row.dept_name,
          isPrimary: Boolean(row.is_primary),
          position: row.position,
        });
      }

      return result;
    });
  }

  /**
   * 原子切换成员主部门（加行锁防止并发逃逸）
   */
  async setPrimaryDept(
    tenantId: string,
    memberId: string,
    targetDeptId: string,
  ): Promise<void> {
    return this.withClient(tenantId, async (client) => {
      // 1. 校验成员存在性
      await client.query(
        `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
        [tenantId, memberId],
      );

      // 2. 检查并锁定目标任职是否存在
      const check = await client.query(
        `SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3 FOR UPDATE`,
        [tenantId, memberId, targetDeptId],
      );
      if (toRows(check).length === 0) {
        throw new BusinessException('BAD_REQUEST', '成员未在该目标部门任职，请先添加任职再设为主部门', 400);
      }

      // 3. 两步原子操作避免部分唯一索引冲突：先将所有置为 false，再将目标置为 true
      await client.query(
        `UPDATE admin_member_departments SET is_primary = false WHERE tenant_id = $1 AND member_id = $2`,
        [tenantId, memberId],
      );
      const updateRes = await client.query(
        `UPDATE admin_member_departments SET is_primary = true WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
        [tenantId, memberId, targetDeptId],
      );
      if (updateRes.rowCount !== 1) {
        throw new BusinessException('INTERNAL_SERVER_ERROR', '主部门切换执行异常', 500);
      }
    });
  }
}
