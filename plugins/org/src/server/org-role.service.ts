import { Injectable, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { TenantContextService, type OrgRoleResolverSPI } from '@supertoolmarket/admin-core';
import { ORG_DATABASE_POOL } from './org.constants.js';

@Injectable()
export class OrgRoleService implements OrgRoleResolverSPI {
  readonly #pool: pg.Pool;
  readonly #tenantContextService?: TenantContextService;

  constructor(
    @Inject(ORG_DATABASE_POOL) pool: pg.Pool,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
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

  async resolveAdditionalRoleIds(memberId: string, tenantId: string): Promise<string[]> {
    return this.withClient(tenantId, async (client) => {
      const groupRoleRes = await client.query(
        `SELECT DISTINCT ugr.role_id
         FROM admin_member_groups mg
         JOIN admin_user_groups ug ON ug.tenant_id = mg.tenant_id AND ug.id = mg.group_id
         JOIN admin_user_group_roles ugr ON ugr.tenant_id = ug.tenant_id AND ugr.group_id = ug.id
         JOIN admin_roles r ON r.tenant_id = ugr.tenant_id AND r.id = ugr.role_id
         WHERE mg.tenant_id = $1 AND mg.member_id = $2
           AND ug.is_active = true
           AND r.status = 'active'`,
        [tenantId, memberId],
      );
      const groupRoleIds = groupRoleRes.rows.map((r: { role_id: string }) => r.role_id);

      const deptRes = await client.query(
        `SELECT d.id, d.path
         FROM admin_member_departments md
         JOIN admin_departments d ON d.tenant_id = md.tenant_id AND d.id = md.dept_id
         WHERE md.tenant_id = $1 AND md.member_id = $2`,
        [tenantId, memberId],
      );

      const validDeptIdsToInherit = new Set<string>();

      if (deptRes.rows.length > 0) {
        const allSegments = new Set<string>();
        for (const row of deptRes.rows) {
          if (row.path) {
            row.path.split('/').filter(Boolean).forEach((s: string) => allSegments.add(s));
          }
        }

        if (allSegments.size > 0) {
          const statusRes = await client.query(
            `SELECT id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [tenantId, Array.from(allSegments)],
          );
          const activeMap = new Map<string, boolean>();
          for (const s of statusRes.rows) {
            activeMap.set(s.id, Boolean(s.is_active));
          }

          for (const row of deptRes.rows) {
            const segs = row.path ? row.path.split('/').filter(Boolean) : [];
            const allActive = segs.length > 0 && segs.every((sid: string) => activeMap.get(sid) === true);
            if (allActive) {
              for (const sid of segs) {
                validDeptIdsToInherit.add(sid);
              }
            }
          }
        }
      }

      let deptRoleIds: string[] = [];
      if (validDeptIdsToInherit.size > 0) {
        const deptRoleRes = await client.query(
          `SELECT DISTINCT dr.role_id
           FROM admin_department_roles dr
           JOIN admin_roles r ON r.tenant_id = dr.tenant_id AND r.id = dr.role_id
           WHERE dr.tenant_id = $1 AND dr.dept_id = ANY($2::text[])
             AND r.status = 'active'`,
          [tenantId, Array.from(validDeptIdsToInherit)],
        );
        deptRoleIds = deptRoleRes.rows.map((r: { role_id: string }) => r.role_id);
      }

      return Array.from(new Set([...groupRoleIds, ...deptRoleIds]));
    });
  }
}
