import { Inject, Injectable, Optional } from '@nestjs/common';
import type pg from 'pg';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { TenantContextService } from '../database/tenant-context.service.js';
import { getCurrentSecurityContext } from '../database/internal-security-context.js';

export interface MemberQueryClient {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export interface MemberQueryOptions {
  /** 透传当前活跃的受控物理事务连接，避免嵌套借用连接池引发死锁或丢失签名安全上下文 */
  tx?: MemberQueryClient;
  /** 仅检索类方法使用：返回条数上限 */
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

/**
 * 微内核只读成员查询服务（窄口径受控查询）
 * - 强制限定显式租户或当前可信安全上下文租户，禁止无租户全库查询；
 * - 引擎事务内通过 options.tx 复用同一受控物理连接，不额外借用连接池；
 * - 明确区分「历史姓名/档案回显」与「活跃候选人过滤」两类业务语义。
 */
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

    // 1. 若调用方传入活跃受控事务连接，直接复用同一物理连接，绝不二次借用连接池
    if (options?.tx) {
      return fn(options.tx, effectiveTenantId);
    }

    // 2. 否则在微内核受控短事务内执行（带签名安全上下文）
    if (this.#tenantContextService) {
      const sec = getCurrentSecurityContext();
      if (sec?.accountId && sec?.sessionId) {
        return this.#tenantContextService.withPluginSecurityContext(effectiveTenantId, (safeClient) =>
          fn(safeClient, effectiveTenantId),
        );
      }
    }

    // 3. 兜底受限只读短事务（仅在无安全上下文的单测或独立调用时，强制设置事务级租户 GUC）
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

  /**
   * 历史姓名回显（允许展示当前租户内已离职/停用成员的历史姓名，用于待办/已办/抄送/表单回显）
   */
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

  /**
   * 历史档案回显（允许展示当前租户内历史成员的姓名与用户名）
   */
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

  /**
   * 活跃候选人过滤（强制 m.status = 'active' AND a.status = 'active'；严格仅读取 admin2_app_user 获授列）
   */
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

  /**
   * 活跃成员关键词检索（仅返回有效在职成员）
   */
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

  /**
   * 按成员 ID / 账号 ID / 登录标识精确反查有效成员 ID
   */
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

  /**
   * 校验单个成员在目标租户下的活跃状态
   */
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

  /**
   * 系统直属角色成员展开（不依赖 Org 插件，仅查询微内核 admin_role_assignments 且严格过滤活跃成员与角色）
   */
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

  /**
   * 成员 ID 批量映射主账号 ID（供提交后 SSE 定向推流等场景使用）
   */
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
