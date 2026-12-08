import { Inject, Injectable, Optional } from '@nestjs/common';
import type pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { TenantContextService } from '../database/tenant-context.service.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';

export interface MemberQueryClient {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export interface MemberQueryOptions {
  tx?: MemberQueryClient;
  limit?: number;
}

export interface HistoricalMemberProfile {
  name: string;
  username?: string;
  code?: string;
}

export interface ActiveMemberBrief {
  id: string;
  name: string;
}

export interface MemberValidationResult {
  valid: boolean;
  name?: string;
  status?: string;
  message?: string;
}

const UNIFIED_DISPLAY_NAME_SQL = `COALESCE(NULLIF(m.name, ''), NULLIF(m.nickname, ''), NULLIF(m.username, ''), NULLIF(a.display_name, ''), m.id)`;

@Injectable()
export class MemberQueryService {
  readonly #pool?: pg.Pool;
  readonly #tenantContextService?: TenantContextService;

  constructor(
    @Optional() @Inject(KERNEL_PG_POOL) pool?: pg.Pool,
    @Optional() tenantContextService?: TenantContextService,
  ) {
    this.#pool = pool;
    this.#tenantContextService = tenantContextService;
  }

  #resolveTrustedTenantId(tenantId?: string): string {
    const sec = getCurrentSecurityContext();
    const explicit = tenantId?.trim();
    const contextual = sec?.tenantId?.trim();

    if (explicit && contextual && explicit !== contextual && !sec?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '跨租户成员查询被拒绝', 403);
    }

    const effective = explicit || contextual;
    if (!effective) {
      throw new BusinessException('TENANT_REQUIRED', '缺少可信租户作用域，禁止跨租户查询成员', 403);
    }
    return effective;
  }

  async #withScopedClient<T>(
    tenantId: string | undefined,
    options: MemberQueryOptions | undefined,
    fn: (client: MemberQueryClient, effectiveTenantId: string) => Promise<T>,
  ): Promise<T> {
    const effectiveTenantId = this.#resolveTrustedTenantId(tenantId);

    if (options?.tx) {
      return fn(options.tx, effectiveTenantId);
    }

    if (this.#tenantContextService) {
      const sec = getCurrentSecurityContext();
      if (sec?.accountId && sec?.sessionId) {
        return this.#tenantContextService.withPluginSecurityContext(effectiveTenantId, (safeClient) =>
          fn(safeClient, effectiveTenantId),
        );
      }
    }

    if (!this.#pool) {
      throw new Error('[MemberQueryService] 内核数据库连接池未就绪');
    }
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [effectiveTenantId]);
      const result = await fn(client, effectiveTenantId);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async resolveHistoricalUserNames(
    memberIds: string[],
    tenantId?: string,
    options?: MemberQueryOptions,
  ): Promise<Record<string, string>> {
    const uniq = Array.from(new Set((memberIds || []).filter(Boolean)));
    if (uniq.length === 0) return {};

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT m.id, ${UNIFIED_DISPLAY_NAME_SQL} AS display_name
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1 AND m.id = ANY($2::text[])`,
        [effectiveTenantId, uniq],
      );
      const map: Record<string, string> = {};
      for (const r of res.rows) {
        map[r.id] = r.display_name;
      }
      return map;
    });
  }

  async resolveHistoricalUserProfiles(
    memberIds: string[],
    tenantId?: string,
    options?: MemberQueryOptions,
  ): Promise<Record<string, HistoricalMemberProfile>> {
    const uniq = Array.from(new Set((memberIds || []).filter(Boolean)));
    if (uniq.length === 0) return {};

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT m.id, m.username, ${UNIFIED_DISPLAY_NAME_SQL} AS display_name
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1 AND m.id = ANY($2::text[])`,
        [effectiveTenantId, uniq],
      );
      const map: Record<string, HistoricalMemberProfile> = {};
      for (const r of res.rows) {
        map[r.id] = {
          name: r.display_name,
          username: r.username || undefined,
          code: r.id,
        };
      }
      return map;
    });
  }

  async filterActiveMembers(
    memberIds: string[],
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<ActiveMemberBrief[]> {
    const uniq = Array.from(new Set((memberIds || []).filter(Boolean)));
    if (uniq.length === 0) return [];

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT m.id, ${UNIFIED_DISPLAY_NAME_SQL} AS display_name
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1
           AND m.id = ANY($2::text[])
           AND m.status = 'active'
           AND a.status = 'active'`,
        [effectiveTenantId, uniq],
      );
      return res.rows.map((r: { id: string; display_name: string }) => ({
        id: r.id,
        name: r.display_name,
      }));
    });
  }

  async resolveActiveUserIdsByKeyword(
    keyword: string,
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<string[]> {
    const trimmed = keyword?.trim();
    if (!trimmed) return [];
    const limit = Math.max(1, Math.min(100, options?.limit ?? 20));

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const kw = `%${trimmed}%`;
      const res = await client.query(
        `SELECT DISTINCT m.id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         LEFT JOIN admin_identities i ON i.account_id = a.id
         WHERE m.tenant_id = $1
           AND m.status = 'active'
           AND a.status = 'active'
           AND (
             m.name ILIKE $2
             OR m.nickname ILIKE $2
             OR m.username ILIKE $2
             OR a.display_name ILIKE $2
             OR i.value ILIKE $2
           )
         LIMIT $3`,
        [effectiveTenantId, kw, limit],
      );
      return res.rows.map((r: { id: string }) => r.id);
    });
  }

  async resolveActiveUserId(
    identifier: string,
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<string | null> {
    const target = identifier?.trim();
    if (!target) return null;

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT m.id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id AND a.status = 'active'
         LEFT JOIN admin_identities i ON i.account_id = a.id
         WHERE m.tenant_id = $1
           AND m.status = 'active'
           AND (m.id = $2 OR a.id = $2 OR m.username = $2 OR i.value = $2)
         LIMIT 1`,
        [effectiveTenantId, target],
      );
      return res.rows[0]?.id || null;
    });
  }

  async validateMemberStatus(
    memberId: string,
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<MemberValidationResult> {
    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT m.id, m.status, ${UNIFIED_DISPLAY_NAME_SQL} AS name
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1
           AND m.id = $2
           AND a.status = 'active'`,
        [effectiveTenantId, memberId],
      );
      if (res.rows.length === 0) {
        return { valid: false, message: '用户不存在或账号已停用' };
      }
      const row = res.rows[0];
      return {
        valid: row.status === 'active',
        name: row.name,
        status: row.status,
        message: row.status === 'active' ? undefined : '用户处于非激活状态',
      };
    });
  }

  async resolveDirectRoleMemberIds(
    roleRef: string,
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<string[]> {
    const rawRef = (roleRef ?? '').trim();
    if (!rawRef) return [];
    const m = /^([a-zA-Z0-9_-]+):(.*)$/.exec(rawRef);
    const stripped = m ? m[2].trim() : rawRef;
    if (!stripped) return [];

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT DISTINCT ra.member_id
         FROM admin_role_assignments ra
         JOIN admin_roles r ON r.tenant_id = ra.tenant_id AND r.id = ra.role_id AND r.status = 'active'
         JOIN admin_memberships m ON m.tenant_id = ra.tenant_id AND m.id = ra.member_id AND m.status = 'active'
         JOIN admin_accounts a ON a.id = m.account_id AND a.status = 'active'
         WHERE ra.tenant_id = $1
           AND (r.id = $2 OR r.id = $3 OR r.code = $2 OR r.code = $3)`,
        [effectiveTenantId, stripped, rawRef],
      );
      return res.rows.map((r: { member_id: string }) => r.member_id);
    });
  }

  async resolveAccountIdsByMemberIds(
    memberIds: string[],
    tenantId: string,
    options?: MemberQueryOptions,
  ): Promise<string[]> {
    const uniq = Array.from(new Set((memberIds || []).filter(Boolean)));
    if (uniq.length === 0) return [];

    return this.#withScopedClient(tenantId, options, async (client, effectiveTenantId) => {
      const res = await client.query(
        `SELECT DISTINCT m.account_id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1
           AND m.id = ANY($2::text[])
           AND m.status = 'active'
           AND a.status = 'active'`,
        [effectiveTenantId, uniq],
      );
      return res.rows.map((r: { account_id: string }) => r.account_id).filter(Boolean);
    });
  }
}
