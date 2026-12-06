import { Injectable, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { TenantContextService } from '@stm/admin-core';
import {
  type OrgContextSPI,
  type MemberOrgHierarchy,
  type StarterDeptHeadsResult,
  type OrgContextQueryOptions,
} from '@stm/admin-common';
import { ORG_DATABASE_POOL } from './org.constants.js';
import { OrgRoleService } from './org-role.service.js';

export function stripRolePrefix(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  const m = /^([a-zA-Z0-9_-]+):(.+)$/.exec(v);
  return m ? m[2].trim() : v;
}

@Injectable()
export class RoleMembershipResolver implements OrgContextSPI {
  readonly #pool: pg.Pool;
  readonly #tenantContextService?: TenantContextService;
  readonly #orgRoleService: OrgRoleService;

  constructor(
    @Inject(ORG_DATABASE_POOL) pool: pg.Pool,
    @Optional() tenantContextService?: TenantContextService,
    @Optional() orgRoleService?: OrgRoleService,
  ) {
    this.#pool = pool;
    this.#tenantContextService = tenantContextService;
    this.#orgRoleService = orgRoleService || new OrgRoleService(pool, tenantContextService);
  }

  private async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    tx?: any,
  ): Promise<T> {
    if (tx && typeof tx.query === 'function') {
      return fn(tx as pg.PoolClient);
    }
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
   * 角色维度逆向展开成员：直授 + 启用用户组 + 完整启用路径部门及其子树成员
   * 严格过滤停用角色、停用部门/祖先、停用群组、非 active 成员与非 active 账号
   */
  async resolveRoleMembers(
    roleRef: string,
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<string[]> {
    const rawRef = (roleRef ?? '').trim();
    const strippedRef = stripRolePrefix(rawRef);
    if (!strippedRef) return [];

    return this.withClient(tenantId, async (client) => {
      // 1. 目标角色必须归属于当前租户且 status = 'active'
      const roleRes = await client.query(
        `SELECT id, status FROM admin_roles WHERE tenant_id = $1 AND (id = $2 OR code = $2 OR id = $3 OR code = $3)`,
        [tenantId, rawRef, strippedRef],
      );
      if (roleRes.rows.length === 0 || roleRes.rows[0].status !== 'active') {
        return [];
      }
      const roleId = roleRes.rows[0].id;

      // 2. 直授成员
      const directRes = await client.query(
        `SELECT DISTINCT member_id FROM admin_role_assignments WHERE tenant_id = $1 AND role_id = $2`,
        [tenantId, roleId],
      );
      const directMemberIds = directRes.rows.map((r: { member_id: string }) => r.member_id);

      // 3. 启用用户组成员
      const groupRes = await client.query(
        `SELECT DISTINCT mg.member_id
         FROM admin_user_group_roles ugr
         JOIN admin_user_groups ug ON ug.tenant_id = ugr.tenant_id AND ug.id = ugr.group_id
         JOIN admin_member_groups mg ON mg.tenant_id = ug.tenant_id AND mg.group_id = ug.id
         WHERE ugr.tenant_id = $1 AND ugr.role_id = $2 AND ug.is_active = true`,
        [tenantId, roleId],
      );
      const groupMemberIds = groupRes.rows.map((r: { member_id: string }) => r.member_id);

      // 4. 部门及其子树成员（完整路径必须全为 active）
      const boundDeptRes = await client.query(
        `SELECT dr.dept_id, d.path
         FROM admin_department_roles dr
         JOIN admin_departments d ON d.tenant_id = dr.tenant_id AND d.id = dr.dept_id
         WHERE dr.tenant_id = $1 AND dr.role_id = $2`,
        [tenantId, roleId],
      );

      const deptMemberIds: string[] = [];

      if (boundDeptRes.rows.length > 0) {
        // 先收集所有部门的路径节点并验证祖先有效性
        const allDeptsRes = await client.query(
          `SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1`,
          [tenantId],
        );
        const activeMap = new Map<string, boolean>();
        const pathMap = new Map<string, string>();
        for (const row of allDeptsRes.rows) {
          activeMap.set(row.id, Boolean(row.is_active));
          pathMap.set(row.id, row.path || '');
        }

        // 判定某个部门及其祖先链路是否全为 active
        const isPathFullyActive = (p?: string | null): boolean => {
          if (!p) return false;
          const segs = p.split('/').filter(Boolean);
          if (segs.length === 0) return false;
          return segs.every((sid) => activeMap.get(sid) === true);
        };

        // 筛选出自身及祖先全有效的被绑定部门
        const validBoundPaths = boundDeptRes.rows
          .filter((dr: { dept_id: string; path: string }) => isPathFullyActive(dr.path))
          .map((dr: { path: string }) => dr.path);

        if (validBoundPaths.length > 0) {
          // 查询属于这些有效被绑定部门子树下的所有成员任职
          const memberDeptRes = await client.query(
            `SELECT md.member_id, d.path
             FROM admin_member_departments md
             JOIN admin_departments d ON d.tenant_id = md.tenant_id AND d.id = md.dept_id
             WHERE md.tenant_id = $1`,
            [tenantId],
          );

          for (const mRow of memberDeptRes.rows) {
            const mPath = mRow.path || '';
            if (isPathFullyActive(mPath)) {
              // 检查该成员所在部门是否在某个有效被绑定部门的子树内（即 mPath 以 validBoundPath 开头）
              if (validBoundPaths.some((vp: string) => mPath.startsWith(vp))) {
                deptMemberIds.push(mRow.member_id);
              }
            }
          }
        }
      }

      // 5. 合并并集
      const candidateMemberIds = Array.from(new Set([...directMemberIds, ...groupMemberIds, ...deptMemberIds]));
      if (candidateMemberIds.length === 0) return [];

      // 6. 最终过滤：成员自身状态 = 'active' 且关联账号未被删除且 active
      const finalRes = await client.query(
        `SELECT m.id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1
           AND m.id = ANY($2::text[])
           AND m.status = 'active'
           AND a.status = 'active'`,
        [tenantId, candidateMemberIds],
      );

      return finalRes.rows.map((r: { id: string }) => r.id);
    }, options?.tx);
  }

  /**
   * 部门维度逆向展开成员：单层或递归子树，严格过滤停用祖先节点与停用成员
   */
  async resolveDeptMembers(
    deptIds: string[],
    tenantId: string,
    options: { includeSubtree?: boolean; tx?: any } = {},
  ): Promise<string[]> {
    if (!deptIds || deptIds.length === 0) return [];

    return this.withClient(tenantId, async (client) => {
      const allDeptsRes = await client.query(
        `SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1`,
        [tenantId],
      );
      const activeMap = new Map<string, boolean>();
      const pathMap = new Map<string, string>();
      for (const row of allDeptsRes.rows) {
        activeMap.set(row.id, Boolean(row.is_active));
        pathMap.set(row.id, row.path || '');
      }

      const isPathFullyActive = (p?: string | null): boolean => {
        if (!p) return false;
        const segs = p.split('/').filter(Boolean);
        if (segs.length === 0) return false;
        return segs.every((sid) => activeMap.get(sid) === true);
      };

      const validTargetPaths = deptIds
        .filter((did) => {
          const p = pathMap.get(did);
          return p ? isPathFullyActive(p) : false;
        })
        .map((did) => ({ id: did, path: pathMap.get(did)! }));

      if (validTargetPaths.length === 0) return [];

      let matchingDeptIds = new Set<string>();

      if (!options.includeSubtree) {
        validTargetPaths.forEach((item) => matchingDeptIds.add(item.id));
      } else {
        // 递归模式：包含该部门及其所有启用子孙部门
        for (const row of allDeptsRes.rows) {
          if (isPathFullyActive(row.path)) {
            if (validTargetPaths.some((tp) => row.path.startsWith(tp.path))) {
              matchingDeptIds.add(row.id);
            }
          }
        }
      }

      const memberRes = await client.query(
        `SELECT DISTINCT md.member_id
         FROM admin_member_departments md
         JOIN admin_memberships m ON m.tenant_id = md.tenant_id AND m.id = md.member_id
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE md.tenant_id = $1
           AND md.dept_id = ANY($2::text[])
           AND m.status = 'active'
           AND a.status = 'active'`,
        [tenantId, Array.from(matchingDeptIds)],
      );

      return memberRes.rows.map((r: { member_id: string }) => r.member_id);
    }, options?.tx);
  }

  /**
   * 用户组维度逆向展开成员：仅在用户组启用时有效，过滤非 active 成员
   */
  async resolveGroupMembers(
    groupId: string,
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<string[]> {
    return this.withClient(tenantId, async (client) => {
      const groupRes = await client.query(
        `SELECT id, is_active FROM admin_user_groups WHERE tenant_id = $1 AND id = $2`,
        [tenantId, groupId],
      );
      if (groupRes.rows.length === 0 || !groupRes.rows[0].is_active) {
        return [];
      }

      const memberRes = await client.query(
        `SELECT DISTINCT mg.member_id
         FROM admin_member_groups mg
         JOIN admin_memberships m ON m.tenant_id = mg.tenant_id AND m.id = mg.member_id
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE mg.tenant_id = $1
           AND mg.group_id = $2
           AND m.status = 'active'
           AND a.status = 'active'`,
        [tenantId, groupId],
      );

      return memberRes.rows.map((r: { member_id: string }) => r.member_id);
    }, options?.tx);
  }

  /**
   * 主管维度逆向寻址：当前部门主管或逐级上溯判定
   * 严格分支：直接命中、关闭上溯返回 null、逐级上溯命中祖先、中途祖先停用中断返回 null、主管停用/软删除继续上溯
   */
  async resolveLeaderMember(
    deptId: string,
    tenantId: string,
    options: { recursiveUp?: boolean; tx?: any } = {},
  ): Promise<string | null> {
    return this.withClient(tenantId, async (client) => {
      const deptRes = await client.query(
        `SELECT id, path, head_member_id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = $2`,
        [tenantId, deptId],
      );
      if (deptRes.rows.length === 0 || !deptRes.rows[0].is_active) {
        return null;
      }
      const dept = deptRes.rows[0];

      const checkMemberActive = async (mid: string): Promise<boolean> => {
        const mRes = await client.query(
          `SELECT m.id
           FROM admin_memberships m
           JOIN admin_accounts a ON a.id = m.account_id
           WHERE m.tenant_id = $1 AND m.id = $2 AND m.status = 'active' AND a.status = 'active'`,
          [tenantId, mid],
        );
        return mRes.rows.length > 0;
      };

      if (dept.head_member_id && (await checkMemberActive(dept.head_member_id))) {
        return dept.head_member_id;
      }

      if (!options.recursiveUp) {
        return null;
      }

      // 逐级向上回溯
      const segs = dept.path ? dept.path.split('/').filter(Boolean) : [];
      // 排除当前部门自身，倒序逐级遍历各级父部门
      const parentIds = segs.slice(0, -1).reverse();
      if (parentIds.length === 0) return null;

      const pRes = await client.query(
        `SELECT id, head_member_id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        [tenantId, parentIds],
      );
      const pMap = new Map<string, { head_member_id?: string | null; is_active: boolean }>();
      for (const row of pRes.rows) {
        pMap.set(row.id, { head_member_id: row.head_member_id, is_active: Boolean(row.is_active) });
      }

      for (const pid of parentIds) {
        const pNode = pMap.get(pid);
        if (!pNode || !pNode.is_active) {
          // 遇到停用祖先节点，追溯安全中断
          return null;
        }
        if (pNode.head_member_id && (await checkMemberActive(pNode.head_member_id))) {
          return pNode.head_member_id;
        }
      }

      return null;
    }, options?.tx);
  }

  /**
   * 发起人所在部门及其主管/负责人查询（原从 bpmn 越界迁移归位至 org）
   * 保留 scope: 'primary' | 'all' 语义，且仅返回有效启用部门及其有效在职主管
   */
  async resolveStarterDeptHeads(
    starterMemberId: string,
    tenantId: string,
    options?: { scope?: 'all' | 'primary'; tx?: any },
  ): Promise<StarterDeptHeadsResult> {
    const isPrimaryScope = options?.scope === 'primary';

    return this.withClient(tenantId, async (client) => {
      const deptIdSet = new Set<string>();

      // 1. 查找成员主部门（兼容 admin_memberships.primary_dept_id 与 admin_member_departments.is_primary=true）
      const memberRes = await client.query(
        `SELECT primary_dept_id FROM admin_memberships WHERE id = $1 AND tenant_id = $2 AND status = 'active' LIMIT 1`,
        [starterMemberId, tenantId],
      );
      const primaryDeptId = memberRes.rows[0]?.primary_dept_id;
      if (primaryDeptId) {
        deptIdSet.add(primaryDeptId);
      }

      // 2. 查找所属部门（scope === 'primary' 时仅查主部门 is_primary = true；否则查全部主/兼任部门）
      const mdRes = await client.query(
        isPrimaryScope
          ? `SELECT dept_id FROM admin_member_departments WHERE member_id = $1 AND tenant_id = $2 AND is_primary = true`
          : `SELECT dept_id FROM admin_member_departments WHERE member_id = $1 AND tenant_id = $2`,
        [starterMemberId, tenantId],
      );
      for (const r of mdRes.rows) {
        if (r.dept_id) {
          deptIdSet.add(r.dept_id);
        }
      }

      if (deptIdSet.size === 0) {
        return {
          deptIds: [],
          deptRows: [],
          headMemberIds: [],
          headToDepts: new Map(),
          warnings: ['starter.noDept'],
        };
      }

      // 3. 查部门主管（admin_departments.head_member_id），校验部门与主管状态均有效（仅读 admin2_app_user 获授列）
      const deptIds = Array.from(deptIdSet);
      const deptRes = await client.query(
        `SELECT d.id, d.name,
                CASE
                  WHEN m.id IS NOT NULL AND m.status = 'active' AND a.status = 'active'
                  THEN d.head_member_id
                  ELSE NULL
                END AS head
         FROM admin_departments d
         LEFT JOIN admin_memberships m ON m.tenant_id = d.tenant_id AND m.id = d.head_member_id
         LEFT JOIN admin_accounts a ON a.id = m.account_id
         WHERE d.id = ANY($1::text[]) AND d.tenant_id = $2 AND d.is_active = true`,
        [deptIds, tenantId],
      );

      const headToDepts = new Map<string, string[]>();
      const headMemberIds: string[] = [];
      const warnings: string[] = [];

      for (const d of deptRes.rows) {
        if (d.head) {
          const arr = headToDepts.get(d.head) ?? [];
          arr.push(d.name);
          headToDepts.set(d.head, arr);
          if (!headMemberIds.includes(d.head)) {
            headMemberIds.push(d.head);
          }
        } else {
          warnings.push(`dept.noHead:${d.name}`);
        }
      }

      return {
        deptIds,
        deptRows: deptRes.rows,
        headMemberIds,
        headToDepts,
        warnings,
      };
    }, options?.tx);
  }

  /**
   * 判定指定成员是否归属于目标部门集合（含主部门与兼任部门）
   */
  async isMemberInDept(
    memberId: string,
    deptIds: string[],
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<boolean> {
    if (!deptIds || deptIds.length === 0) return false;
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT 1 FROM admin_memberships m
         WHERE m.id = $1 AND m.tenant_id = $2 AND m.status = 'active'
           AND (m.primary_dept_id = ANY($3::text[]) OR EXISTS (
             SELECT 1 FROM admin_member_departments md
             WHERE md.tenant_id = m.tenant_id AND md.member_id = m.id AND md.dept_id = ANY($3::text[])
           ))
         LIMIT 1`,
        [memberId, tenantId, deptIds],
      );
      return res.rows.length > 0;
    }, options?.tx);
  }

  /**
   * 成员所属用户组 ID 列表与全部有效角色 ID 聚合（专供工作流候选组对齐）
   */
  async resolveMemberGroupIds(memberId: string, tenantId: string): Promise<string[]> {
    const basicIds = await this.withClient(tenantId, async (client) => {
      // 0. 校验成员自身及其主账号处于启用状态
      const memberCheck = await client.query(
        `SELECT m.id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1 AND m.id = $2
           AND m.status = 'active' AND a.status = 'active'`,
        [tenantId, memberId],
      );
      if (memberCheck.rows.length === 0) {
        return null;
      }

      // 1. 启用的用户组 ID
      const groupRes = await client.query(
        `SELECT mg.group_id
         FROM admin_member_groups mg
         JOIN admin_user_groups ug ON ug.tenant_id = mg.tenant_id AND ug.id = mg.group_id
         WHERE mg.tenant_id = $1 AND mg.member_id = $2 AND ug.is_active = true`,
        [tenantId, memberId],
      );
      const groupIds = groupRes.rows.map((r: { group_id: string }) => r.group_id);

      // 2. 直授有效角色
      const directRoleRes = await client.query(
        `SELECT ra.role_id
         FROM admin_role_assignments ra
         JOIN admin_roles r ON r.tenant_id = ra.tenant_id AND r.id = ra.role_id
         WHERE ra.tenant_id = $1 AND ra.member_id = $2 AND r.status = 'active'`,
        [tenantId, memberId],
      );
      const directRoleIds = directRoleRes.rows.map((r: { role_id: string }) => r.role_id);

      return { groupIds, directRoleIds };
    });

    if (!basicIds) {
      return [];
    }

    // 3. 复用完整组织派生角色解析（用户组继承角色 + 部门有效祖先路径继承角色）
    const derivedRoleIds = await this.#orgRoleService.resolveAdditionalRoleIds(memberId, tenantId);

    return Array.from(new Set([...basicIds.groupIds, ...basicIds.directRoleIds, ...derivedRoleIds]));
  }

  /**
   * 满足 OrgContextSPI 契约：根据部门 ID 列表解析全部归属成员 ID
   */
  async resolveMemberIdsByDepts(
    deptIds: string[],
    tenantId: string,
    options?: { includeSubDepts?: boolean; tx?: any },
  ): Promise<string[]> {
    return this.resolveDeptMembers(deptIds, tenantId, {
      includeSubtree: options?.includeSubDepts,
      tx: options?.tx,
    });
  }

  /**
   * 满足 OrgContextSPI 契约：根据用户组 ID 列表解析全部归属成员 ID
   */
  async resolveMemberIdsByGroups(
    groupIds: string[],
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<string[]> {
    const list = await Promise.all(groupIds.map((gid) => this.resolveGroupMembers(gid, tenantId, options)));
    return Array.from(new Set(list.flat()));
  }

  /**
   * 满足 OrgContextSPI 契约：加载指定成员组织层级上下文
   */
  async loadMemberOrgHierarchy(memberId: string, tenantId: string): Promise<MemberOrgHierarchy> {
    const groupIds = await this.resolveMemberGroupIds(memberId, tenantId);
    return { deptIds: [], deptAndChildIds: [], deptAndAncestorIds: [], groupIds };
  }
}
