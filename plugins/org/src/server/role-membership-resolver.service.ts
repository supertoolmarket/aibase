import { Injectable, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { TenantContextService } from '@supertoolmarket/admin-core';
import {
  type OrgContextSPI,
  type MemberOrgHierarchy,
  type StarterDeptHeadsResult,
  type OrgContextQueryOptions,
} from '@supertoolmarket/admin-common';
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

  async resolveRoleMembers(
    roleRef: string,
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<string[]> {
    const rawRef = (roleRef ?? '').trim();
    const strippedRef = stripRolePrefix(rawRef);
    if (!strippedRef) return [];

    return this.withClient(tenantId, async (client) => {
      const roleRes = await client.query(
        `SELECT id, status FROM admin_roles WHERE tenant_id = $1 AND (id = $2 OR code = $2 OR id = $3 OR code = $3)`,
        [tenantId, rawRef, strippedRef],
      );
      if (roleRes.rows.length === 0 || roleRes.rows[0].status !== 'active') {
        return [];
      }
      const roleId = roleRes.rows[0].id;

      const directRes = await client.query(
        `SELECT DISTINCT member_id FROM admin_role_assignments WHERE tenant_id = $1 AND role_id = $2`,
        [tenantId, roleId],
      );
      const directMemberIds = directRes.rows.map((r: { member_id: string }) => r.member_id);

      const groupRes = await client.query(
        `SELECT DISTINCT mg.member_id
         FROM admin_user_group_roles ugr
         JOIN admin_user_groups ug ON ug.tenant_id = ugr.tenant_id AND ug.id = ugr.group_id
         JOIN admin_member_groups mg ON mg.tenant_id = ug.tenant_id AND mg.group_id = ug.id
         WHERE ugr.tenant_id = $1 AND ugr.role_id = $2 AND ug.is_active = true`,
        [tenantId, roleId],
      );
      const groupMemberIds = groupRes.rows.map((r: { member_id: string }) => r.member_id);

      const boundDeptRes = await client.query(
        `SELECT dr.dept_id, d.path
         FROM admin_department_roles dr
         JOIN admin_departments d ON d.tenant_id = dr.tenant_id AND d.id = dr.dept_id
         WHERE dr.tenant_id = $1 AND dr.role_id = $2`,
        [tenantId, roleId],
      );

      const deptMemberIds: string[] = [];

      if (boundDeptRes.rows.length > 0) {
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

        const validBoundPaths = boundDeptRes.rows
          .filter((dr: { dept_id: string; path: string }) => isPathFullyActive(dr.path))
          .map((dr: { path: string }) => dr.path);

        if (validBoundPaths.length > 0) {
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
              if (validBoundPaths.some((vp: string) => mPath.startsWith(vp))) {
                deptMemberIds.push(mRow.member_id);
              }
            }
          }
        }
      }

      const candidateMemberIds = Array.from(new Set([...directMemberIds, ...groupMemberIds, ...deptMemberIds]));
      if (candidateMemberIds.length === 0) return [];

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

      const segs = dept.path ? dept.path.split('/').filter(Boolean) : [];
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
          return null;
        }
        if (pNode.head_member_id && (await checkMemberActive(pNode.head_member_id))) {
          return pNode.head_member_id;
        }
      }

      return null;
    }, options?.tx);
  }

  async resolveStarterDeptHeads(
    starterMemberId: string,
    tenantId: string,
    options?: { scope?: 'all' | 'primary'; tx?: any },
  ): Promise<StarterDeptHeadsResult> {
    const isPrimaryScope = options?.scope === 'primary';

    return this.withClient(tenantId, async (client) => {
      const deptIdSet = new Set<string>();

      const memberRes = await client.query(
        `SELECT primary_dept_id FROM admin_memberships WHERE id = $1 AND tenant_id = $2 AND status = 'active' LIMIT 1`,
        [starterMemberId, tenantId],
      );
      const primaryDeptId = memberRes.rows[0]?.primary_dept_id;
      if (primaryDeptId) {
        deptIdSet.add(primaryDeptId);
      }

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

  async resolveMemberGroupIds(memberId: string, tenantId: string): Promise<string[]> {
    const basicIds = await this.withClient(tenantId, async (client) => {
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

      const groupRes = await client.query(
        `SELECT mg.group_id
         FROM admin_member_groups mg
         JOIN admin_user_groups ug ON ug.tenant_id = mg.tenant_id AND ug.id = mg.group_id
         WHERE mg.tenant_id = $1 AND mg.member_id = $2 AND ug.is_active = true`,
        [tenantId, memberId],
      );
      const groupIds = groupRes.rows.map((r: { group_id: string }) => r.group_id);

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

    const derivedRoleIds = await this.#orgRoleService.resolveAdditionalRoleIds(memberId, tenantId);

    return Array.from(new Set([...basicIds.groupIds, ...basicIds.directRoleIds, ...derivedRoleIds]));
  }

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

  async resolveMemberIdsByGroups(
    groupIds: string[],
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<string[]> {
    const list = await Promise.all(groupIds.map((gid) => this.resolveGroupMembers(gid, tenantId, options)));
    return Array.from(new Set(list.flat()));
  }

  async loadMemberOrgHierarchy(memberId: string, tenantId: string): Promise<MemberOrgHierarchy> {
    const groupIds = await this.resolveMemberGroupIds(memberId, tenantId);
    return { deptIds: [], deptAndChildIds: [], deptAndAncestorIds: [], groupIds };
  }
}
