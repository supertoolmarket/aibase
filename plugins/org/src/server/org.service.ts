import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { TenantContextService, PermissionService, generateId } from '@stm/admin-core';
import { ORG_DATABASE_POOL } from './org.constants.js';

export interface CreateDepartmentDto {
  name: string;
  code: string;
  parentId?: string | null;
  headMemberId?: string | null;
  sortOrder?: number;
  i18nName?: Record<string, string> | null;
}

export function mapDepartmentRow(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    parentId: row.parent_id,
    name: row.name,
    code: row.code,
    i18nName: typeof row.i18n_name === 'string' ? JSON.parse(row.i18n_name) : (row.i18n_name || null),
    path: row.path,
    headMemberId: row.head_member_id,
    headMemberName: row.head_member_name || null,
    sortOrder: row.sort_order ?? 0,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    creator: row.creator,
    updater: row.updater,
    parent_id: row.parent_id,
    is_active: Boolean(row.is_active),
    sort_order: row.sort_order ?? 0,
    head_member_id: row.head_member_id,
    head_member_name: row.head_member_name || null,
  };
}

export interface UpdateDepartmentDto {
  name?: string;
  code?: string;
  headMemberId?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  i18nName?: Record<string, string> | null;
}

export interface CreateUserGroupDto {
  name: string;
  code: string;
  description?: string | null;
  i18nName?: Record<string, string> | null;
}

export interface UpdateUserGroupDto {
  name?: string;
  code?: string;
  description?: string | null;
  isActive?: boolean;
  i18nName?: Record<string, string> | null;
}

export interface OperatorContext {
  operatorMemberId?: string | null;
  permissions?: string[];
  isSuperAdmin?: boolean;
}

function validateOperatorPermissions(
  permService: any,
  operator: OperatorContext,
  permCodes: string[],
) {
  permService.validateGrantablePermissions(
    operator.permissions ?? [],
    operator.isSuperAdmin ?? false,
    permCodes,
  );
}

@Injectable()
export class DepartmentService {
  private readonly logger = new Logger(DepartmentService.name);
  readonly #pool: pg.Pool;
  readonly #permissionService: PermissionService;
  readonly #tenantContextService?: TenantContextService;

  constructor(
    @Inject(ORG_DATABASE_POOL) pool: pg.Pool,
    permissionService: PermissionService,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
    this.#permissionService = permissionService;
    this.#tenantContextService = tenantContextService;
  }

  private async withClient<T>(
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
   * 列表查询所有部门（支持按启用状态过滤，按 path 与 sort_order 排序，LEFT JOIN 部门主管姓名）
   */
  async list(tenantId: string, options: { isActive?: boolean } = {}) {
    return this.withClient(tenantId, async (client) => {
      let query = `
        SELECT d.*, m.name as head_member_name
        FROM admin_departments d
        LEFT JOIN admin_memberships m ON m.tenant_id = d.tenant_id AND m.id = d.head_member_id
        WHERE d.tenant_id = $1
      `;
      const params: any[] = [tenantId];
      if (options.isActive !== undefined) {
        params.push(options.isActive);
        query += ` AND d.is_active = $${params.length}`;
      }
      query += ` ORDER BY d.path ASC, d.sort_order ASC`;
      const res = await client.query(query, params);
      return res.rows.map(mapDepartmentRow);
    });
  }

  /**
   * 部门级联/树形选择器专用（支持分页、搜索、已选 ids 优先回显）
   */
  async listOptions(
    tenantId: string,
    query: {
      search?: string;
      page?: number;
      pageSize?: number;
      ids?: string[];
    },
  ) {
    return this.withClient(tenantId, async (client) => {
      const page = Math.max(1, query.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 30));
      const offset = (page - 1) * pageSize;

      let requestedDepts: any[] = [];
      if (query.ids && query.ids.length > 0) {
        const reqRes = await client.query(
          `SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [tenantId, query.ids],
        );
        requestedDepts = reqRes.rows;
      }

      let countSql = `SELECT count(*) as total FROM admin_departments WHERE tenant_id = $1 AND is_active = true`;
      let selectSql = `SELECT * FROM admin_departments WHERE tenant_id = $1 AND is_active = true`;
      const params: any[] = [tenantId];

      if (query.search?.trim()) {
        params.push(`%${query.search.trim()}%`);
        const searchClause = ` AND (name ILIKE $${params.length} OR code ILIKE $${params.length})`;
        countSql += searchClause;
        selectSql += searchClause;
      }

      const countRes = await client.query(countSql, params);
      const total = parseInt(countRes.rows[0]?.total || '0', 10);

      params.push(pageSize, offset);
      selectSql += ` ORDER BY path ASC, sort_order ASC LIMIT $${params.length - 1} OFFSET $${params.length}`;
      const rowsRes = await client.query(selectSql, params);
      const rows = rowsRes.rows;

      // 拼装全路径面包屑名称（如：总公司 / 研发中心 / 前端组）
      const allRelevantIds = new Set<string>();
      for (const r of [...requestedDepts, ...rows]) {
        if (r.path) {
          r.path.split('/').filter(Boolean).forEach((id: string) => allRelevantIds.add(id));
        }
      }

      let nameMap: Record<string, string> = {};
      if (allRelevantIds.size > 0) {
        const parentRes = await client.query(
          `SELECT id, name FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [tenantId, Array.from(allRelevantIds)],
        );
        for (const p of parentRes.rows) {
          nameMap[p.id] = p.name;
        }
      }

      const formatOption = (item: any) => {
        const segs = item.path ? item.path.split('/').filter(Boolean) : [];
        const breadcrumbs = segs.map((sid: string) => nameMap[sid] || sid).join(' / ');
        return {
          id: item.id,
          code: item.code,
          name: item.name,
          parentId: item.parent_id,
          path: item.path,
          label: breadcrumbs || item.name,
          isActive: item.is_active,
        };
      };

      const requestedOptions = requestedDepts.map(formatOption);
      const pageOptions = rows.map(formatOption);
      const map = new Map<string, any>();
      requestedOptions.forEach((o) => map.set(o.id, o));
      pageOptions.forEach((o) => map.set(o.id, o));

      return {
        items: Array.from(map.values()),
        total,
        page,
        pageSize,
      };
    });
  }

  /**
   * 获取单个部门详情
   */
  async getById(tenantId: string, id: string) {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT d.*, m.name as head_member_name
         FROM admin_departments d
         LEFT JOIN admin_memberships m ON m.tenant_id = d.tenant_id AND m.id = d.head_member_id
         WHERE d.tenant_id = $1 AND d.id = $2`,
        [tenantId, id],
      );
      if (res.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '部门不存在', 404);
      }
      return mapDepartmentRow(res.rows[0]);
    });
  }

  /**
   * 新建部门（前置咨询锁、防编码重复、生成物化路径）
   */
  async create(tenantId: string, dto: CreateDepartmentDto, operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 1. 获取同租户拓扑排他咨询锁
      await client.query("SELECT pg_advisory_xact_lock(hashtext('org_dept_tree_' || $1))", [tenantId]);

      // 2. 校验编码唯一
      const codeCheck = await client.query(
        `SELECT id FROM admin_departments WHERE tenant_id = $1 AND code = $2`,
        [tenantId, dto.code],
      );
      if (codeCheck.rows.length > 0) {
        throw new BusinessException('BAD_REQUEST', `部门业务编码 "${dto.code}" 已被占用`, 400);
      }

      // 3. 计算物化路径
      const deptId = generateId('dept_');
      let path = `/${deptId}/`;
      if (dto.parentId) {
        const parentRes = await client.query(
          `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
          [tenantId, dto.parentId],
        );
        if (parentRes.rows.length === 0) {
          throw new BusinessException('BAD_REQUEST', '指定的父部门不存在', 400);
        }
        path = `${parentRes.rows[0].path}${deptId}/`;
      }

      const res = await client.query(
        `INSERT INTO admin_departments (
           id, tenant_id, parent_id, name, code, i18n_name, path, head_member_id, sort_order, is_active, creator, updater
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $10)
         RETURNING *`,
        [
          deptId,
          tenantId,
          dto.parentId || null,
          dto.name,
          dto.code,
          dto.i18nName ? JSON.stringify(dto.i18nName) : null,
          path,
          dto.headMemberId || null,
          dto.sortOrder ?? 0,
          operator?.operatorMemberId ?? null,
        ],
      );

      const createdRow = mapDepartmentRow(res.rows[0]);
      if (createdRow?.headMemberId) {
        const mRes = await client.query(
          `SELECT name FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
          [tenantId, createdRow.headMemberId],
        );
        if (mRes.rows.length > 0) {
          createdRow.headMemberName = mRes.rows[0].name;
          createdRow.head_member_name = mRes.rows[0].name;
        }
      }
      return createdRow;
    });
  }

  /**
   * 修改部门基本信息（重新启用时校验权限恢复闭包）
   */
  async update(tenantId: string, id: string, dto: UpdateDepartmentDto, operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 获取共享咨询锁
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('org_dept_tree_' || $1))", [tenantId]);

      const deptRes = await client.query(
        `SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, id],
      );
      if (deptRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '部门不存在', 404);
      }
      const existing = deptRes.rows[0];

      // 若修改 code，检查唯一性
      if (dto.code && dto.code !== existing.code) {
        const codeCheck = await client.query(
          `SELECT id FROM admin_departments WHERE tenant_id = $1 AND code = $2 AND id != $3`,
          [tenantId, dto.code, id],
        );
        if (codeCheck.rows.length > 0) {
          throw new BusinessException('BAD_REQUEST', `部门业务编码 "${dto.code}" 已被占用`, 400);
        }
      }

      // 动作四反提权：若将部门从停用变更为启用 (isActive: false -> true)
      if (existing.is_active === false && dto.isActive === true) {
        if (!operator.isSuperAdmin) {
          // 查询该部门自身、子孙节点以及路径祖先节点恢复生效的所有角色
          const ancestorIds = existing.path ? existing.path.split('/').filter(Boolean) : [];
          const allRelevantIds = Array.from(new Set([...ancestorIds, id]));
          const roleRes = await client.query(
            `SELECT DISTINCT dr.role_id, r.is_super_admin
             FROM admin_department_roles dr
             JOIN admin_roles r ON r.tenant_id = dr.tenant_id AND r.id = dr.role_id
             JOIN admin_departments d ON d.tenant_id = dr.tenant_id AND d.id = dr.dept_id
             WHERE dr.tenant_id = $1 AND (d.id = ANY($2::text[]) OR d.path LIKE $3 || '%')
               AND r.status = 'active'`,
            [tenantId, allRelevantIds, existing.path],
          );

          for (const r of roleRes.rows) {
            if (r.is_super_admin) {
              throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '禁止恢复包含超级管理员角色的部门', 403);
            }
          }

          const roleIds = roleRes.rows.map((r: { role_id: string }) => r.role_id);
          if (roleIds.length > 0) {
            const permRes = await client.query(
              `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
              [tenantId, roleIds],
            );
            const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
            validateOperatorPermissions(this.#permissionService, operator, permCodes);
          }
        }
      }

      const res = await client.query(
        `UPDATE admin_departments
         SET name = COALESCE($1, name),
             code = COALESCE($2, code),
             head_member_id = $3,
             sort_order = COALESCE($4, sort_order),
             is_active = COALESCE($5, is_active),
             i18n_name = COALESCE($6, i18n_name),
             updated_at = CURRENT_TIMESTAMP,
             updater = $7
         WHERE tenant_id = $8 AND id = $9
         RETURNING *`,
        [
          dto.name ?? null,
          dto.code ?? null,
          dto.headMemberId !== undefined ? (dto.headMemberId || null) : existing.head_member_id,
          dto.sortOrder !== undefined ? dto.sortOrder : null,
          dto.isActive !== undefined ? dto.isActive : null,
          dto.i18nName ? JSON.stringify(dto.i18nName) : null,
          operator?.operatorMemberId ?? null,
          tenantId,
          id,
        ],
      );

      const createdRow = mapDepartmentRow(res.rows[0]);
      if (createdRow?.headMemberId) {
        const mRes = await client.query(
          `SELECT name FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
          [tenantId, createdRow.headMemberId],
        );
        if (mRes.rows.length > 0) {
          createdRow.headMemberName = mRes.rows[0].name;
          createdRow.head_member_name = mRes.rows[0].name;
        }
      }
      return createdRow;
    });
  }

  /**
   * 移动部门（排他咨询锁、防环校验、逐部门细粒度差集反提权校验、子树路径级联重算）
   */
  async move(
    tenantId: string,
    id: string,
    targetParentId: string | null,
    sortOrder: number | undefined,
    operator: OperatorContext,
  ) {
    return this.withClient(tenantId, async (client) => {
      // 1. 获取同租户排他咨询锁
      await client.query("SELECT pg_advisory_xact_lock(hashtext('org_dept_tree_' || $1))", [tenantId]);

      // 2. 重新读取当前节点最新快照
      const currentRes = await client.query(
        `SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id],
      );
      if (currentRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '被移动部门不存在', 404);
      }
      const currentDept = currentRes.rows[0];
      const oldPath = currentDept.path;

      // 3. 防环校验
      if (targetParentId === id) {
        throw new BusinessException('BAD_REQUEST', '不能移动到自身或子孙部门之下', 400);
      }

      let newParentPath = '/';
      let targetParentDept: any = null;
      if (targetParentId) {
        const pRes = await client.query(
          `SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
          [tenantId, targetParentId],
        );
        if (pRes.rows.length === 0) {
          throw new BusinessException('BAD_REQUEST', '目标父部门不存在', 400);
        }
        targetParentDept = pRes.rows[0];
        if (targetParentDept.path.startsWith(oldPath)) {
          throw new BusinessException('BAD_REQUEST', '不能移动到自身或子孙部门之下', 400);
        }
        newParentPath = targetParentDept.path;
      }

      const newPath = `${newParentPath}${id}/`;

      // 4. 逐部门细粒度差集反提权校验 (Action 3)
      if (!operator.isSuperAdmin) {
        // 查询整棵子树中的全部部门节点
        const subtreeRes = await client.query(
          `SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1 AND (path LIKE $2 || '%' OR id = $3)`,
          [tenantId, oldPath, id],
        );
        const subtreeNodes = subtreeRes.rows;

        // 全局拉取租户下全部部门的状态和绑定角色以构建快照内存网格
        const allDeptsRes = await client.query(
          `SELECT id, is_active FROM admin_departments WHERE tenant_id = $1`,
          [tenantId],
        );
        const deptActiveMap = new Map<string, boolean>();
        allDeptsRes.rows.forEach((r: { id: string; is_active: boolean }) => deptActiveMap.set(r.id, Boolean(r.is_active)));

        const allDeptRolesRes = await client.query(
          `SELECT dr.dept_id, dr.role_id, r.is_super_admin
           FROM admin_department_roles dr
           JOIN admin_roles r ON r.tenant_id = dr.tenant_id AND r.id = dr.role_id
           WHERE dr.tenant_id = $1 AND r.status = 'active'`,
          [tenantId],
        );
        const deptRolesMap = new Map<string, Array<{ role_id: string; is_super_admin: boolean }>>();
        for (const dr of allDeptRolesRes.rows) {
          if (!deptRolesMap.has(dr.dept_id)) deptRolesMap.set(dr.dept_id, []);
          deptRolesMap.get(dr.dept_id)!.push(dr);
        }

        // 计算某个路径下所有有效继承角色（完整路径上各节点必须全部 is_active = true）
        const getEffectiveRolesForPath = (pathStr: string): Set<string> => {
          const segs = pathStr.split('/').filter(Boolean);
          const allActive = segs.every((sid) => deptActiveMap.get(sid) === true);
          const rolesSet = new Set<string>();
          if (allActive) {
            for (const sid of segs) {
              const rList = deptRolesMap.get(sid) || [];
              for (const r of rList) rolesSet.add(r.role_id);
            }
          }
          return rolesSet;
        };

        const totalDiffRoles = new Set<string>();

        // 逐部门节点计算细粒度差集
        for (const node of subtreeNodes) {
          const nodeOldPath = node.path;
          const nodeNewPath = `${newPath}${nodeOldPath.slice(oldPath.length)}`;

          const beforeRoles = getEffectiveRolesForPath(nodeOldPath);
          const afterRoles = getEffectiveRolesForPath(nodeNewPath);

          // delta = afterRoles \ beforeRoles
          for (const rid of afterRoles) {
            if (!beforeRoles.has(rid)) {
              totalDiffRoles.add(rid);
            }
          }
        }

        if (totalDiffRoles.size > 0) {
          // 检查是否有超管角色
          const diffRoleIds = Array.from(totalDiffRoles);
          const superCheckRes = await client.query(
            `SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [tenantId, diffRoleIds],
          );
          for (const r of superCheckRes.rows) {
            if (r.is_super_admin) {
              throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '移动部门导致非超管用户间接获得超级管理员角色', 403);
            }
          }

          // 校验操作人权限闭包
          const permRes = await client.query(
            `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
            [tenantId, diffRoleIds],
          );
          const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
          validateOperatorPermissions(this.#permissionService, operator, permCodes);
        }
      }

      // 5. 更新当前节点
      await client.query(
        `UPDATE admin_departments
         SET parent_id = $1, path = $2, sort_order = COALESCE($3, sort_order), updated_at = CURRENT_TIMESTAMP, updater = $4
         WHERE tenant_id = $5 AND id = $6`,
        [targetParentId || null, newPath, sortOrder ?? null, operator.operatorMemberId ?? null, tenantId, id],
      );

      // 6. 级联重算整棵子树的物化路径
      await client.query(
        `UPDATE admin_departments
         SET path = $1 || SUBSTRING(path FROM $2::int)
         WHERE tenant_id = $3 AND path LIKE $4 || '%' AND id != $5`,
        [newPath, oldPath.length + 1, tenantId, oldPath, id],
      );

      return { success: true, newPath };
    });
  }

  /**
   * 删除部门（排他咨询锁、子部门 RESTRICT 拦截、成员主部门原子替补时序协议）
   */
  async delete(tenantId: string, id: string, operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 1. 获取同租户拓扑排他咨询锁
      await client.query("SELECT pg_advisory_xact_lock(hashtext('org_dept_tree_' || $1))", [tenantId]);

      // 2. 检查是否有子部门
      const childRes = await client.query(
        `SELECT count(*) as cnt FROM admin_departments WHERE tenant_id = $1 AND parent_id = $2`,
        [tenantId, id],
      );
      if (parseInt(childRes.rows[0]?.cnt || '0', 10) > 0) {
        throw new BusinessException('BAD_REQUEST', '请先迁移或删除子部门', 400);
      }

      // 3. 锁定归属于该部门的所有成员
      const memberRes = await client.query(
        `SELECT DISTINCT member_id FROM admin_member_departments WHERE tenant_id = $1 AND dept_id = $2`,
        [tenantId, id],
      );
      const memberIds = memberRes.rows.map((r: { member_id: string }) => r.member_id);

      if (memberIds.length > 0) {
        await client.query(
          `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = ANY($2::text[]) ORDER BY id ASC`,
          [tenantId, memberIds],
        );

        // 4. 检查被删除部门是否为这些成员的主部门
        for (const mId of memberIds) {
          const checkPrimary = await client.query(
            `SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
            [tenantId, mId, id],
          );
          if (checkPrimary.rows[0]?.is_primary) {
            // 查找该成员的其他兼岗
            const otherAffRes = await client.query(
              `SELECT dept_id FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3 ORDER BY sort_order ASC, created_at ASC`,
              [tenantId, mId, id],
            );
            if (otherAffRes.rows.length > 0) {
              const replacementDeptId = otherAffRes.rows[0].dept_id;
              // 严格时序规避部分唯一索引：先将当前记录置为 false 释放唯一槽位，再将兼岗更新为 true
              await client.query(
                `UPDATE admin_member_departments SET is_primary = false WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
                [tenantId, mId, id],
              );
              await client.query(
                `UPDATE admin_member_departments SET is_primary = true WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
                [tenantId, mId, replacementDeptId],
              );
            }
          }
        }
      }

      // 5. 执行部门删除（外键级联清理剩余普通任职及部门角色）
      const delRes = await client.query(
        `DELETE FROM admin_departments WHERE tenant_id = $1 AND id = $2 RETURNING id`,
        [tenantId, id],
      );
      if (delRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '部门不存在', 404);
      }

      return { success: true };
    });
  }

  /**
   * 解析部门规范化物化路径前缀（不存在返回 undefined）
   */
  private async resolveDeptPrefixPath(
    client: any,
    tenantId: string,
    deptId: string,
  ): Promise<string | null | undefined> {
    const deptRes = await client.query(
      `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
      [tenantId, deptId],
    );
    if (deptRes.rows.length === 0) {
      return undefined;
    }
    const rawPath: string | null = deptRes.rows[0].path;
    return rawPath ? (rawPath.endsWith('/') ? rawPath : `${rawPath}/`) : null;
  }

  /**
   * 部门成员管理：获取成员列表（默认含下级子部门成员并附带所属组织信息，传 includeSubtree: false 时仅查本级）
   */
  async getMembers(
    tenantId: string,
    deptId: string,
    options: { includeSubtree?: boolean } = {},
  ) {
    const includeSubtree = options.includeSubtree !== false;
    return this.withClient(tenantId, async (client) => {
      let prefixPath: string | null = null;
      if (includeSubtree) {
        const resolved = await this.resolveDeptPrefixPath(client, tenantId, deptId);
        if (resolved === undefined) return [];
        prefixPath = resolved;
      }

      const whereClause = includeSubtree
        ? `md.tenant_id = $1 AND (md.dept_id = $2 OR ($3::text IS NOT NULL AND starts_with(d.path, $3)))`
        : `md.tenant_id = $1 AND md.dept_id = $2`;
      const orderClause = includeSubtree
        ? `(CASE WHEN md.dept_id = $2 THEN 0 ELSE 1 END) ASC, d.path ASC, md.is_primary DESC, md.sort_order ASC`
        : `md.is_primary DESC, md.sort_order ASC`;
      const params = includeSubtree ? [tenantId, deptId, prefixPath] : [tenantId, deptId];

      const res = await client.query(
        `SELECT
           md.dept_id,
           md.dept_id AS "deptId",
           d.name AS dept_name,
           d.name AS "deptName",
           d.code AS dept_code,
           d.code AS "deptCode",
           d.path AS dept_path,
           d.path AS "deptPath",
           md.member_id,
           md.member_id AS "memberId",
           md.member_id AS id,
           md.is_primary,
           md.is_primary AS "isPrimary",
           md.position,
           md.sort_order,
           md.sort_order AS "sortOrder",
           m.name,
           m.status
         FROM admin_member_departments md
         JOIN admin_departments d ON d.tenant_id = md.tenant_id AND d.id = md.dept_id
         JOIN admin_memberships m ON m.tenant_id = md.tenant_id AND m.id = md.member_id
         WHERE ${whereClause}
         ORDER BY ${orderClause}`,
        params,
      );
      return res.rows;
    });
  }

  /**
   * 部门成员管理：添加成员
   */
  async addMember(
    tenantId: string,
    deptId: string,
    memberId: string,
    position?: string,
    isPrimary?: boolean,
    operator?: OperatorContext,
  ) {
    return this.withClient(tenantId, async (client) => {
      // 1. 获取共享咨询锁
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('org_dept_tree_' || $1))", [tenantId]);

      // 2. 锁定部门及其祖先链
      const deptRes = await client.query(
        `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
        [tenantId, deptId],
      );
      if (deptRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '部门不存在', 404);
      }
      const segs = deptRes.rows[0].path ? deptRes.rows[0].path.split('/').filter(Boolean) : [deptId];
      await client.query(
        `SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[]) ORDER BY id ASC FOR UPDATE`,
        [tenantId, segs],
      );

      // 3. 校验成员存在性
      const mLock = await client.query(
        `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
        [tenantId, memberId],
      );
      if (mLock.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '成员不存在', 404);
      }

      // 4. 间接赋权反提权校验（Action 2）：校验操作人必须持有该部门及祖先链角色的权限
      if (operator && !operator.isSuperAdmin) {
        const roleRes = await client.query(
          `SELECT DISTINCT dr.role_id, r.is_super_admin
           FROM admin_department_roles dr
           JOIN admin_roles r ON r.tenant_id = dr.tenant_id AND r.id = dr.role_id
           WHERE dr.tenant_id = $1 AND dr.dept_id = ANY($2::text[]) AND r.status = 'active'`,
          [tenantId, segs],
        );
        for (const r of roleRes.rows) {
          if (r.is_super_admin) {
            throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '禁止将成员加入包含超级管理员角色的部门', 403);
          }
        }
        const roleIds = roleRes.rows.map((r: { role_id: string }) => r.role_id);
        if (roleIds.length > 0) {
          const permRes = await client.query(
            `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
            [tenantId, roleIds],
          );
          const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
          validateOperatorPermissions(this.#permissionService, operator, permCodes);
        }
      }

      // 5. 判断主部门
      const currentAffRes = await client.query(
        `SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
        [tenantId, memberId, deptId],
      );
      let targetIsPrimary: boolean;
      if (currentAffRes.rows.length > 0) {
        // 重复添加已存在任职时：未传 isPrimary 则保留原主部门状态
        targetIsPrimary = isPrimary !== undefined ? isPrimary : Boolean(currentAffRes.rows[0].is_primary);
      } else {
        const existingAffRes = await client.query(
          `SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2`,
          [tenantId, memberId],
        );
        const isFirst = parseInt(existingAffRes.rows[0]?.cnt || '0', 10) === 0;
        targetIsPrimary = isFirst ? true : (isPrimary ?? false);
      }

      if (targetIsPrimary) {
        // 先释放已有的主部门槽位
        await client.query(
          `UPDATE admin_member_departments SET is_primary = false WHERE tenant_id = $1 AND member_id = $2`,
          [tenantId, memberId],
        );
      }

      await client.query(
        `INSERT INTO admin_member_departments (tenant_id, member_id, dept_id, is_primary, position)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, member_id, dept_id) DO UPDATE
         SET is_primary = EXCLUDED.is_primary,
             position = EXCLUDED.position,
             updated_at = CURRENT_TIMESTAMP`,
        [tenantId, memberId, deptId, targetIsPrimary, position || null],
      );

      return { success: true };
    });
  }

  /**
   * 部门成员管理：移除成员
   */
  async removeMember(tenantId: string, deptId: string, memberId: string) {
    return this.withClient(tenantId, async (client) => {
      // 校验成员
      await client.query(
        `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
        [tenantId, memberId],
      );

      const check = await client.query(
        `SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
        [tenantId, memberId, deptId],
      );
      if (check.rows.length === 0) {
        return { success: true };
      }

      if (check.rows[0].is_primary) {
        const otherRes = await client.query(
          `SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3`,
          [tenantId, memberId, deptId],
        );
        if (parseInt(otherRes.rows[0]?.cnt || '0', 10) > 0) {
          throw new BusinessException('BAD_REQUEST', '请先指定新的主部门，再移除当前主部门任职', 400);
        }
      }

      await client.query(
        `DELETE FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3`,
        [tenantId, memberId, deptId],
      );

      return { success: true };
    });
  }

  /**
   * 部门角色管理：获取角色（默认含下级子部门关联角色并附带所属组织/路径层级，传 includeSubtree: false 时仅查本级）
   */
  async getRoles(
    tenantId: string,
    deptId: string,
    options: { includeSubtree?: boolean } = {},
  ) {
    const includeSubtree = options.includeSubtree !== false;
    return this.withClient(tenantId, async (client) => {
      let prefixPath: string | null = null;
      if (includeSubtree) {
        const resolved = await this.resolveDeptPrefixPath(client, tenantId, deptId);
        if (resolved === undefined) return [];
        prefixPath = resolved;
      }

      const whereClause = includeSubtree
        ? `dr.tenant_id = $1 AND (dr.dept_id = $2 OR ($3::text IS NOT NULL AND starts_with(d.path, $3)))`
        : `dr.tenant_id = $1 AND dr.dept_id = $2`;
      const orderClause = includeSubtree
        ? `(CASE WHEN dr.dept_id = $2 THEN 0 ELSE 1 END) ASC, d.path ASC, r.name ASC`
        : `r.name ASC`;
      const params = includeSubtree ? [tenantId, deptId, prefixPath] : [tenantId, deptId];

      const res = await client.query(
        `SELECT
           dr.dept_id,
           dr.dept_id AS "deptId",
           d.name AS dept_name,
           d.name AS "deptName",
           d.code AS dept_code,
           d.code AS "deptCode",
           d.path AS dept_path,
           d.path AS "deptPath",
           dr.role_id,
           dr.role_id AS "roleId",
           r.name AS role_name,
           r.name AS "roleName",
           r.code AS role_code,
           r.code AS "roleCode",
           r.is_super_admin,
           r.is_super_admin AS "isSuperAdmin"
         FROM admin_department_roles dr
         JOIN admin_departments d ON d.tenant_id = dr.tenant_id AND d.id = dr.dept_id
         JOIN admin_roles r ON r.tenant_id = dr.tenant_id AND r.id = dr.role_id
         WHERE ${whereClause}
         ORDER BY ${orderClause}`,
        params,
      );
      return res.rows;
    });
  }

  /**
   * 部门角色管理：保存角色（Action 1 反提权校验）
   */
  async setRoles(tenantId: string, deptId: string, roleIds: string[], operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 过滤与清洗 roleIds，杜绝 null、undefined、非字符串及空字符串
      const validRoleIds = (roleIds || []).filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      );

      // 1. 获取共享咨询锁
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('org_dept_tree_' || $1))", [tenantId]);

      // 2. 锁定部门
      const deptRes = await client.query(
        `SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, deptId],
      );
      if (deptRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '部门不存在', 404);
      }

      // 3. 反提权校验 (Action 1)
      if (validRoleIds.length > 0 && !operator.isSuperAdmin) {
        const targetRolesRes = await client.query(
          `SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [tenantId, validRoleIds],
        );
        for (const r of targetRolesRes.rows) {
          if (r.is_super_admin) {
            throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '超级管理员角色仅限超管分配', 403);
          }
        }

        const permRes = await client.query(
          `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
          [tenantId, validRoleIds],
        );
        const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
        validateOperatorPermissions(this.#permissionService, operator, permCodes);
      }

      // 4. 全量覆盖
      await client.query(
        `DELETE FROM admin_department_roles WHERE tenant_id = $1 AND dept_id = $2`,
        [tenantId, deptId],
      );
      for (const rid of validRoleIds) {
        await client.query(
          `INSERT INTO admin_department_roles (tenant_id, dept_id, role_id) VALUES ($1, $2, $3)`,
          [tenantId, deptId, rid],
        );
      }

      return { success: true };
    });
  }
}

@Injectable()
export class UserGroupService {
  private readonly logger = new Logger(UserGroupService.name);
  readonly #pool: pg.Pool;
  readonly #permissionService: PermissionService;
  readonly #tenantContextService?: TenantContextService;

  constructor(
    @Inject(ORG_DATABASE_POOL) pool: pg.Pool,
    permissionService: PermissionService,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
    this.#permissionService = permissionService;
    this.#tenantContextService = tenantContextService;
  }

  private async withClient<T>(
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

  async list(tenantId: string, query: { keyword?: string } = {}) {
    return this.withClient(tenantId, async (client) => {
      let sqlStr = `
        SELECT ug.*,
               (SELECT count(*) FROM admin_member_groups mg WHERE mg.tenant_id = ug.tenant_id AND mg.group_id = ug.id) as "memberCount",
               (SELECT count(*) FROM admin_user_group_roles ugr WHERE ugr.tenant_id = ug.tenant_id AND ugr.group_id = ug.id) as "roleCount"
        FROM admin_user_groups ug
        WHERE ug.tenant_id = $1
      `;
      const params: any[] = [tenantId];
      if (query.keyword?.trim()) {
        params.push(`%${query.keyword.trim()}%`);
        sqlStr += ` AND (ug.name ILIKE $${params.length} OR ug.code ILIKE $${params.length})`;
      }
      sqlStr += ` ORDER BY ug.created_at DESC`;
      const res = await client.query(sqlStr, params);
      return res.rows.map((r: any) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        description: r.description,
        isActive: Boolean(r.is_active),
        memberCount: parseInt(r.memberCount || '0', 10),
        roleCount: parseInt(r.roleCount || '0', 10),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    });
  }

  async getById(tenantId: string, id: string) {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT * FROM admin_user_groups WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id],
      );
      if (res.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '用户组不存在', 404);
      }
      return res.rows[0];
    });
  }

  async create(tenantId: string, dto: CreateUserGroupDto, operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      const codeCheck = await client.query(
        `SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND code = $2`,
        [tenantId, dto.code],
      );
      if (codeCheck.rows.length > 0) {
        throw new BusinessException('BAD_REQUEST', `用户组业务编码 "${dto.code}" 已被占用`, 400);
      }

      const groupId = generateId('grp_');
      const res = await client.query(
        `INSERT INTO admin_user_groups (
           id, tenant_id, code, name, description, i18n_name, is_active, creator, updater
         ) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $7)
         RETURNING *`,
        [
          groupId,
          tenantId,
          dto.code,
          dto.name,
          dto.description || null,
          dto.i18nName ? JSON.stringify(dto.i18nName) : null,
          operator.operatorMemberId ?? null,
        ],
      );

      return res.rows[0];
    });
  }

  async update(tenantId: string, id: string, dto: UpdateUserGroupDto, operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      const groupRes = await client.query(
        `SELECT * FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, id],
      );
      if (groupRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '用户组不存在', 404);
      }
      const existing = groupRes.rows[0];

      if (dto.code && dto.code !== existing.code) {
        const codeCheck = await client.query(
          `SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND code = $2 AND id != $3`,
          [tenantId, dto.code, id],
        );
        if (codeCheck.rows.length > 0) {
          throw new BusinessException('BAD_REQUEST', `用户组业务编码 "${dto.code}" 已被占用`, 400);
        }
      }

      // 动作四反提权：若重新启用用户组 (isActive: false -> true)
      if (existing.is_active === false && dto.isActive === true) {
        if (!operator.isSuperAdmin) {
          const roleRes = await client.query(
            `SELECT DISTINCT ugr.role_id, r.is_super_admin
             FROM admin_user_group_roles ugr
             JOIN admin_roles r ON r.tenant_id = ugr.tenant_id AND r.id = ugr.role_id
             WHERE ugr.tenant_id = $1 AND ugr.group_id = $2 AND r.status = 'active'`,
            [tenantId, id],
          );
          for (const r of roleRes.rows) {
            if (r.is_super_admin) {
              throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '禁止恢复包含超级管理员角色的用户组', 403);
            }
          }
          const roleIds = roleRes.rows.map((r: { role_id: string }) => r.role_id);
          if (roleIds.length > 0) {
            const permRes = await client.query(
              `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
              [tenantId, roleIds],
            );
            const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
            validateOperatorPermissions(this.#permissionService, operator, permCodes);
          }
        }
      }

      const res = await client.query(
        `UPDATE admin_user_groups
         SET name = COALESCE($1, name),
             code = COALESCE($2, code),
             description = COALESCE($3, description),
             is_active = COALESCE($4, is_active),
             i18n_name = COALESCE($5, i18n_name),
             updated_at = CURRENT_TIMESTAMP,
             updater = $6
         WHERE tenant_id = $7 AND id = $8
         RETURNING *`,
        [
          dto.name ?? null,
          dto.code ?? null,
          dto.description ?? null,
          dto.isActive !== undefined ? dto.isActive : null,
          dto.i18nName ? JSON.stringify(dto.i18nName) : null,
          operator.operatorMemberId ?? null,
          tenantId,
          id,
        ],
      );

      return res.rows[0];
    });
  }

  async delete(tenantId: string, id: string) {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 RETURNING id`,
        [tenantId, id],
      );
      if (res.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '用户组不存在', 404);
      }
      return { success: true };
    });
  }

  async getMembers(tenantId: string, groupId: string) {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT mg.member_id as "memberId", m.name
         FROM admin_member_groups mg
         JOIN admin_memberships m ON m.tenant_id = mg.tenant_id AND m.id = mg.member_id
         WHERE mg.tenant_id = $1 AND mg.group_id = $2
         ORDER BY mg.created_at ASC`,
        [tenantId, groupId],
      );
      return res.rows;
    });
  }

  async addMember(tenantId: string, groupId: string, memberId: string, operator?: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 1. 检查群组存在性并锁定
      const groupRes = await client.query(
        `SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, groupId],
      );
      if (groupRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '用户组不存在', 404);
      }

      // 2. 校验成员存在性
      const mLock = await client.query(
        `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
        [tenantId, memberId],
      );
      if (mLock.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '成员不存在', 404);
      }

      // 3. 间接赋权反提权校验（Action 2）：校验操作人持有群组绑定角色的全部权限
      if (operator && !operator.isSuperAdmin) {
        const roleRes = await client.query(
          `SELECT DISTINCT ugr.role_id, r.is_super_admin
           FROM admin_user_group_roles ugr
           JOIN admin_roles r ON r.tenant_id = ugr.tenant_id AND r.id = ugr.role_id
           WHERE ugr.tenant_id = $1 AND ugr.group_id = $2 AND r.status = 'active'`,
          [tenantId, groupId],
        );
        for (const r of roleRes.rows) {
          if (r.is_super_admin) {
            throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '禁止将成员加入包含超级管理员角色的用户组', 403);
          }
        }
        const roleIds = roleRes.rows.map((r: { role_id: string }) => r.role_id);
        if (roleIds.length > 0) {
          const permRes = await client.query(
            `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
            [tenantId, roleIds],
          );
          const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
          validateOperatorPermissions(this.#permissionService, operator, permCodes);
        }
      }

      await client.query(
        `INSERT INTO admin_member_groups (tenant_id, member_id, group_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, member_id, group_id) DO NOTHING`,
        [tenantId, memberId, groupId],
      );

      return { success: true };
    });
  }

  async removeMember(tenantId: string, groupId: string, memberId: string) {
    return this.withClient(tenantId, async (client) => {
      await client.query(
        `DELETE FROM admin_member_groups WHERE tenant_id = $1 AND member_id = $2 AND group_id = $3`,
        [tenantId, memberId, groupId],
      );
      return { success: true };
    });
  }

  async getRoles(tenantId: string, groupId: string) {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT ugr.role_id as "roleId", r.name as "roleName", r.code as "roleCode", r.is_super_admin as "isSuperAdmin"
         FROM admin_user_group_roles ugr
         JOIN admin_roles r ON r.tenant_id = ugr.tenant_id AND r.id = ugr.role_id
         WHERE ugr.tenant_id = $1 AND ugr.group_id = $2`,
        [tenantId, groupId],
      );
      return res.rows;
    });
  }

  async setRoles(tenantId: string, groupId: string, roleIds: string[], operator: OperatorContext) {
    return this.withClient(tenantId, async (client) => {
      // 过滤与清洗 roleIds，杜绝 null、undefined、非字符串及空字符串
      const validRoleIds = (roleIds || []).filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      );

      // 1. 锁定用户组
      const groupRes = await client.query(
        `SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, groupId],
      );
      if (groupRes.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '用户组不存在', 404);
      }

      // 2. 反提权校验 (Action 1)
      if (validRoleIds.length > 0 && !operator.isSuperAdmin) {
        const targetRolesRes = await client.query(
          `SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [tenantId, validRoleIds],
        );
        for (const r of targetRolesRes.rows) {
          if (r.is_super_admin) {
            throw new BusinessException('PRIVILEGE_ESCALATION_DENIED', '超级管理员角色仅限超管分配', 403);
          }
        }
        const permRes = await client.query(
          `SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY($2::text[])`,
          [tenantId, validRoleIds],
        );
        const permCodes = permRes.rows.map((p: { permission: string }) => p.permission);
        validateOperatorPermissions(this.#permissionService, operator, permCodes);
      }

      await client.query(
        `DELETE FROM admin_user_group_roles WHERE tenant_id = $1 AND group_id = $2`,
        [tenantId, groupId],
      );
      for (const rid of validRoleIds) {
        await client.query(
          `INSERT INTO admin_user_group_roles (tenant_id, group_id, role_id) VALUES ($1, $2, $3)`,
          [tenantId, groupId, rid],
        );
      }

      return { success: true };
    });
  }
}
