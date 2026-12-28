import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type { ApproverResolver, VariableSchema } from '@supertoolmarket/bpmn-engine';
import { DatabaseService } from '@supertoolmarket/bpmn-engine';
import {
  BusinessException,
  ORG_CONTEXT_SPI,
  NoopOrgMembershipProvider,
  type OrgContextSPI,
  type StarterDeptHeadsResult,
} from '@supertoolmarket/admin-common';
import {
  KernelSpiRegistry,
  MemberQueryService,
  TenantContextService,
  getCurrentSecurityContext,
} from '@supertoolmarket/admin-core';
import { currentEngineTenantId } from './engine-tenant-context.js';

function stripIdentityPrefix(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  const m = /^([a-zA-Z0-9_-]+):(.+)$/.exec(v);
  return m ? m[2].trim() : v;
}

function throwOrgUnavailable(): never {
  const err = new BusinessException(
    'BPMN_ORG_RESOLVER_UNAVAILABLE',
    '流程节点需要组织架构展开审批人，但当前系统未启用组织插件',
    422,
  );
  (err as any).nonRetryable = true;
  (err as any).blocking = true;
  throw err;
}

@Injectable()
export class ApproverResolverService implements ApproverResolver {
  private readonly logger = new Logger(ApproverResolverService.name);

  constructor(
    @Optional() private readonly databaseService?: DatabaseService,
    @Optional() private readonly memberQueryService?: MemberQueryService,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() @Inject(ORG_CONTEXT_SPI) private readonly directOrgContext?: OrgContextSPI,
    @Optional() @Inject('BpmnResolverRegistry') private readonly registry?: any,
    @Optional() private readonly tenantContextService?: TenantContextService,
  ) {
    if (registry) {
      registry.registerApproverResolver?.(this) ?? (registry.approverResolver = this);
    }
  }

  private getOrgContext(): OrgContextSPI | undefined {
    const fromRegistry = this.spiRegistry?.getOrgContext();
    if (fromRegistry) return fromRegistry;
    if (this.directOrgContext && !(this.directOrgContext instanceof NoopOrgMembershipProvider)) {
      return this.directOrgContext;
    }
    return undefined;
  }

  private getActiveTx(): any {
    return this.databaseService?.currentTransaction() ?? undefined;
  }

  private resolveEffectiveTenantId(tenantId?: string): string {
    const effective =
      tenantId?.trim() ||
      currentEngineTenantId()?.trim() ||
      getCurrentSecurityContext()?.tenantId?.trim() ||
      '';
    if (!effective) {
      throw new BusinessException('TENANT_REQUIRED', '缺少可信租户上下文，禁止解析审批人', 403);
    }
    return effective;
  }

  async resolveRoleMembers(roleRef: string, tenantId?: string): Promise<string[]> {
    const rawRef = (roleRef ?? '').trim();
    if (!rawRef) return [];
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();

    const org = this.getOrgContext();
    if (org) {
      return org.resolveRoleMembers(rawRef, effectiveTenantId, { tx });
    }

    if (rawRef.startsWith('dept_role:')) {
      throwOrgUnavailable();
    }

    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    return this.memberQueryService.resolveDirectRoleMemberIds(rawRef, effectiveTenantId, { tx });
  }

  async resolveDeptMembers(
    deptIds: string[],
    tenantId?: string,
    options?: { includeSubtree?: boolean },
  ): Promise<string[]> {
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    return org.resolveDeptMembers(deptIds, effectiveTenantId, {
      includeSubtree: options?.includeSubtree,
      tx,
    });
  }

  async resolveGroupMembers(groupId: string, tenantId?: string): Promise<string[]> {
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const ref = stripIdentityPrefix(groupId);
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    return org.resolveGroupMembers(ref, effectiveTenantId, { tx });
  }

  async resolveLeaderMember(
    deptId: string,
    tenantId?: string,
    options?: { recursiveUp?: boolean },
  ): Promise<string | null> {
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const ref = stripIdentityPrefix(deptId);
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    return org.resolveLeaderMember(ref, effectiveTenantId, {
      recursiveUp: options?.recursiveUp,
      tx,
    });
  }

  async resolveStarterDeptHeads(
    starterMemberId: string,
    tenantId?: string,
    options?: { scope?: 'all' | 'primary' },
  ): Promise<StarterDeptHeadsResult> {
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    return org.resolveStarterDeptHeads(starterMemberId, effectiveTenantId, {
      scope: options?.scope,
      tx,
    });
  }

  async resolveDirectManager(userId: string, tenantId?: string): Promise<string | null> {
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    const primaryInfo = await org.resolveStarterDeptHeads(userId, effectiveTenantId, {
      scope: 'primary',
      tx,
    });
    const primaryDeptId = primaryInfo.deptIds[0];
    if (!primaryDeptId) return null;
    return org.resolveLeaderMember(primaryDeptId, effectiveTenantId, {
      recursiveUp: true,
      tx,
    });
  }

  async isMemberInDept(userId: string, deptIds: string[], tenantId?: string): Promise<boolean> {
    if (!deptIds.length) return false;
    const org = this.getOrgContext();
    if (!org) {
      throwOrgUnavailable();
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const tx = this.getActiveTx();
    return org.isMemberInDept(userId, deptIds, effectiveTenantId, { tx });
  }

  async resolveUserNames(userIds: string[], tenantId?: string): Promise<Record<string, string>> {
    if (!userIds.length) return {};
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.resolveHistoricalUserNames(userIds, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  async resolveUserProfiles(
    userIds: string[],
    tenantId?: string,
  ): Promise<Record<string, { name: string; username?: string; code?: string }>> {
    if (!userIds.length) return {};
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.resolveHistoricalUserProfiles(userIds, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  async filterActiveMembers(
    memberIds: string[],
    tenantId?: string,
  ): Promise<Array<{ id: string; name: string }>> {
    if (!memberIds.length) return [];
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.filterActiveMembers(memberIds, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  async resolveUserIdsByKeyword(keyword: string, tenantId?: string): Promise<string[]> {
    if (!keyword?.trim()) return [];
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.resolveActiveUserIdsByKeyword(keyword, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  async resolveUserId(identifier: string, tenantId?: string): Promise<string | null> {
    if (!identifier?.trim()) return null;
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.resolveActiveUserId(identifier, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  async validateUser(
    userId: string,
    tenantId?: string,
  ): Promise<{ valid: boolean; name?: string; status?: string; message?: string }> {
    if (!this.memberQueryService) {
      throw new Error('[ApproverResolverService] MemberQueryService 未就绪');
    }
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    return this.memberQueryService.validateMemberStatus(userId, effectiveTenantId, {
      tx: this.getActiveTx(),
    });
  }

  private async runWithScopedClient<T>(
    tenantId: string,
    fn: (query: (sqlText: string, params?: any[]) => Promise<{ rows: any[] }>) => Promise<T>,
  ): Promise<T> {
    const activeTx = this.getActiveTx();
    if (activeTx && typeof activeTx.query === 'function') {
      return fn((sqlText, params) => activeTx.query(sqlText, params));
    }
    if (activeTx?.$client && typeof activeTx.$client.query === 'function') {
      return fn((sqlText, params) => activeTx.$client.query(sqlText, params));
    }
    if (this.tenantContextService) {
      return this.tenantContextService.withPluginSecurityContext(tenantId, (client) =>
        fn((sqlText, params) => client.query(sqlText, params)),
      );
    }
    const pool = this.databaseService?.rawPool;
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
        const result = await fn((sqlText, params) => client.query(sqlText, params));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    throw new Error('[ApproverResolverService] TenantContextService 与 DatabaseService 均未就绪');
  }

  async resolveMemberGroupIds(memberId: string, tenantId?: string): Promise<string[]> {
    if (!memberId?.trim()) return [];
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    const org = this.getOrgContext();
    if (org) {
      try {
        const hierarchy = await org.loadMemberOrgHierarchy(memberId, effectiveTenantId);
        return Array.from(new Set((hierarchy.groupIds || []).filter(Boolean)));
      } catch (err: any) {
        this.logger.warn(`解析成员组织归属失败（member=${memberId}）：${err?.message}`);
      }
    }

    try {
      return await this.runWithScopedClient(effectiveTenantId, async (query) => {
        const res = await query(
          `SELECT DISTINCT ra.role_id AS gid
             FROM admin_role_assignments ra
             JOIN admin_roles r ON r.id = ra.role_id AND r.tenant_id = ra.tenant_id
            WHERE ra.tenant_id = $1 AND ra.member_id = $2 AND r.status = 'active'`,
          [effectiveTenantId, memberId],
        );
        return res.rows.map((r: { gid: string }) => r.gid).filter(Boolean);
      });
    } catch (err: any) {
      this.logger.warn(`解析成员直授角色失败（member=${memberId}）：${err?.message}`);
      return [];
    }
  }

  async resolveNames(
    entries: Array<{ type: string; id: string }>,
    tenantId?: string,
  ): Promise<Array<{ type: string; id: string; name: string; label?: string }>> {
    if (!entries || !entries.length) return [];
    const effectiveTenantId =
      tenantId?.trim() ||
      currentEngineTenantId()?.trim() ||
      getCurrentSecurityContext()?.tenantId?.trim() ||
      '';

    const userIds = entries.filter((e) => e.type === 'user' || e.type === 'u').map((e) => e.id);
    const deptIds = entries.filter((e) => e.type === 'dept' || e.type === 'd').map((e) => e.id);
    const roleIds = entries.filter((e) => e.type === 'role' || e.type === 'r').map((e) => e.id);
    const groupIds = entries.filter((e) => e.type === 'group' || e.type === 'g').map((e) => e.id);

    const userNames = userIds.length
      ? await this.resolveUserNames(userIds, effectiveTenantId || undefined).catch(() => ({} as Record<string, string>))
      : ({} as Record<string, string>);

    const deptMap = new Map<string, string>();
    const roleMap = new Map<string, string>();
    const groupMap = new Map<string, string>();

    if (effectiveTenantId && (deptIds.length || roleIds.length || groupIds.length)) {
      await this.runWithScopedClient(effectiveTenantId, async (query) => {
        if (deptIds.length) {
          const r = await query(
            `SELECT id, name FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [effectiveTenantId, deptIds],
          ).catch(() => ({ rows: [] }));
          for (const row of r.rows) deptMap.set(row.id, row.name);
        }
        if (roleIds.length) {
          const r = await query(
            `SELECT id, code, name, i18n_name FROM admin_roles WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [effectiveTenantId, roleIds],
          ).catch(() => ({ rows: [] }));
          for (const row of r.rows) roleMap.set(row.id, row.name || row.code || row.id);
        }
        if (groupIds.length) {
          const r = await query(
            `SELECT id, name FROM admin_user_groups WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [effectiveTenantId, groupIds],
          ).catch(() => ({ rows: [] }));
          for (const row of r.rows) groupMap.set(row.id, row.name);
        }
      }).catch((err: any) => {
        this.logger.warn(`批量解析组织条目名称失败：${err?.message}`);
      });
    }

    return entries.map((e) => {
      let name = e.id;
      if (e.type === 'user' || e.type === 'u') name = userNames[e.id] ?? e.id;
      else if (e.type === 'dept' || e.type === 'd') name = deptMap.get(e.id) ?? e.id;
      else if (e.type === 'role' || e.type === 'r') name = roleMap.get(e.id) ?? e.id;
      else if (e.type === 'group' || e.type === 'g') name = groupMap.get(e.id) ?? e.id;
      return { type: e.type, id: e.id, name };
    });
  }

  async getVariableSchemas(): Promise<VariableSchema[]> {
    return [
      {
        key: 'applicant',
        label: { zh_cn: '发起人 / 申请人信息', en_us: 'Initiator / Applicant Info', ja_jp: '申請者情報' },
        group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
        type: 'object',
        i18nAdaptive: true,
        description: {
          zh_cn: '当前流程发起人的组织人事上下文信息，支持根据当前系统语言自动呈现对应语言的姓名或部门',
          en_us: 'Identity and departmental context of the workflow initiator with locale auto-adaptation',
          ja_jp: 'ワークフロー申請者の組織・人事情報（言語自動適応対応）',
        },
        children: [
          {
            key: 'applicant.name',
            label: { zh_cn: '发起人姓名', en_us: 'Applicant Name', ja_jp: '申請者氏名' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            i18nAdaptive: true,
            description: { zh_cn: '发起人多语言显示名，多语言环境下自动适配', en_us: 'Initiator display name with automatic locale adaptation', ja_jp: '申請者の多言語表示名' },
          },
          {
            key: 'applicant.dept',
            label: { zh_cn: '发起人主部门', en_us: 'Applicant Department', ja_jp: '申請者所属部門' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            i18nAdaptive: true,
            description: { zh_cn: '发起人所属主部门名称，支持多语言适配', en_us: 'Primary department name with automatic locale adaptation', ja_jp: '申請者の主所属部門名' },
          },
          {
            key: 'applicant.username',
            label: { zh_cn: '发起人用户名', en_us: 'Applicant Username', ja_jp: 'ユーザー名' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            description: { zh_cn: '发起人登录账号用户名', en_us: 'Login username of initiator', ja_jp: '申請者ログインユーザー名' },
          },
          {
            key: 'applicant.id',
            label: { zh_cn: '发起人员工标识', en_us: 'Applicant Member ID', ja_jp: '申請者社員ID' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            description: { zh_cn: '发起人租户成员唯一标识（un_...）', en_us: 'Unique tenant membership ID', ja_jp: 'テナントメンバー一意識別子' },
          },
          {
            key: 'applicant.email',
            label: { zh_cn: '发起人邮箱', en_us: 'Applicant Email', ja_jp: 'メールアドレス' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            description: { zh_cn: '发起人电子邮箱地址', en_us: 'Email address of initiator', ja_jp: '申請者メールアドレス' },
          },
          {
            key: 'applicant.mobile',
            label: { zh_cn: '发起人手机号', en_us: 'Applicant Mobile', ja_jp: '電話番号' },
            group: { zh_cn: '人员组织', en_us: 'Organization & Members', ja_jp: '組織・メンバー' },
            type: 'string',
            description: { zh_cn: '发起人联系电话', en_us: 'Mobile phone number of initiator', ja_jp: '申請者電話番号' },
          },
        ],
      },
    ];
  }

  async getVariableContext(ctx: {
    actorId?: string;
    tenantId?: string;
    procDefKey: string;
    businessKey?: string;
  }): Promise<Record<string, unknown>> {
    const actor = ctx.actorId?.trim();
    if (!actor) return {};
    const effectiveTenantId =
      ctx.tenantId?.trim() ||
      currentEngineTenantId()?.trim() ||
      getCurrentSecurityContext()?.tenantId?.trim() ||
      '';
    if (!effectiveTenantId) {
      return {
        applicant: {
          __i18n: true,
          id: actor,
          name: { __i18n: true, default: actor, zh_cn: actor, en_us: actor, ja_jp: actor },
          dept: { __i18n: true, default: '' },
          username: actor,
        },
        starter: actor,
      };
    }

    try {
      const r = await this.runWithScopedClient(effectiveTenantId, async (query) => {
        const baseRes = await query(
          `SELECT m.id AS member_id,
                  m.username AS member_username,
                  m.name AS member_name,
                  m.nickname AS member_nickname,
                  m.i18n_name AS member_i18n_name,
                  m.primary_dept_id,
                  a.id AS account_id,
                  a.display_name AS account_name
             FROM admin_memberships m
             LEFT JOIN admin_accounts a ON a.id = m.account_id
            WHERE m.tenant_id = $1 AND (m.id = $2 OR a.id = $2 OR m.username = $2)
            LIMIT 1`,
          [effectiveTenantId, actor],
        );
        const row = baseRes.rows[0];
        if (!row) return null;

        let deptName = '';
        let deptI18nName: Record<string, unknown> | null = null;
        if (this.getOrgContext()) {
          const deptRes = await query(
            `SELECT d.name, d.i18n_name
               FROM admin_departments d
              WHERE d.tenant_id = $1
                AND d.id = COALESCE(
                  $2,
                  (SELECT md.dept_id FROM admin_member_departments md WHERE md.tenant_id = $1 AND md.member_id = $3 ORDER BY md.is_primary DESC LIMIT 1)
                )
              LIMIT 1`,
            [effectiveTenantId, row.primary_dept_id ?? null, row.member_id],
          ).catch(() => ({ rows: [] }));
          if (deptRes.rows[0]) {
            deptName = String(deptRes.rows[0].name || '');
            deptI18nName = deptRes.rows[0].i18n_name ?? null;
          }
        }

        let email = '';
        let phone = '';
        if (row.account_id) {
          const idRes = await query(
            `SELECT type, value FROM admin_identities WHERE account_id = $1 AND type IN ('email', 'phone')`,
            [row.account_id],
          ).catch(() => ({ rows: [] }));
          for (const ir of idRes.rows) {
            if (ir.type === 'email' && !email) email = String(ir.value || '');
            if (ir.type === 'phone' && !phone) phone = String(ir.value || '');
          }
        }

        return { ...row, dept_name: deptName, dept_i18n_name: deptI18nName, email, phone };
      });

      if (!r) {
        return {
          applicant: {
            __i18n: true,
            id: actor,
            name: { __i18n: true, default: actor, zh_cn: actor, en_us: actor, ja_jp: actor },
            dept: { __i18n: true, default: '' },
            username: actor,
          },
          starter: actor,
        };
      }

      const defaultName = String(r.member_name || r.member_nickname || r.account_name || r.member_username || actor);
      const nameI18n: Record<string, unknown> =
        r.member_i18n_name && typeof r.member_i18n_name === 'object'
          ? { ...(r.member_i18n_name as Record<string, unknown>), default: defaultName, __i18n: true }
          : { __i18n: true, default: defaultName, zh_cn: defaultName, en_us: defaultName, ja_jp: defaultName };

      const deptName = r.dept_name ? String(r.dept_name) : '';
      const deptI18n: Record<string, unknown> =
        r.dept_i18n_name && typeof r.dept_i18n_name === 'object'
          ? { ...(r.dept_i18n_name as Record<string, unknown>), default: deptName, __i18n: true }
          : deptName
            ? { __i18n: true, default: deptName, zh_cn: deptName, en_us: deptName, ja_jp: deptName }
            : { __i18n: true, default: '' };

      const memberId = String(r.member_id || actor);
      return {
        applicant: {
          __i18n: true,
          id: memberId,
          name: nameI18n,
          dept: deptI18n,
          username: String(r.member_username || ''),
          email: String(r.email || ''),
          mobile: String(r.phone || ''),
        },
        starter: memberId,
      };
    } catch (err: any) {
      this.logger.warn(`获取流程发起上下文变量失败（actor=${actor}）：${err?.message}`);
      return {
        applicant: {
          __i18n: true,
          id: actor,
          name: { __i18n: true, default: actor, zh_cn: actor, en_us: actor, ja_jp: actor },
          dept: { __i18n: true, default: '' },
          username: actor,
        },
        starter: actor,
      };
    }
  }

  /**
   * Query tenant roles, groups, departments, and active members for AI workflow design discovery.
   * Each query degrades independently to an empty array if the optional table is absent.
   */
  async listDesignDirectory(tenantId?: string): Promise<{
    roles: Array<{
      id: string;
      code?: string;
      name: string;
      i18nName?: Record<string, string> | null;
    }>;
    groups: Array<{
      id: string;
      code?: string;
      name: string;
      i18nName?: Record<string, string> | null;
    }>;
    departments: Array<{ id: string; name: string; i18nName?: Record<string, string> | null }>;
    members: Array<{
      id: string;
      name: string;
      i18nName?: Record<string, string> | null;
      username?: string;
    }>;
  }> {
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    if (!effectiveTenantId) {
      return { roles: [], groups: [], departments: [], members: [] };
    }
    return this.runWithScopedClient(effectiveTenantId, async (query) => {
      const [rolesRes, groupsRes, deptsRes, membersRes] = await Promise.all([
        query(
          `SELECT id, code, name, i18n_name FROM admin_roles
            WHERE tenant_id = $1 AND (status IS NULL OR status = 'active')
            ORDER BY name LIMIT 50`,
          [effectiveTenantId],
        ).catch(() => ({ rows: [] })),
        query(
          `SELECT id, code, name, i18n_name FROM admin_user_groups
            WHERE tenant_id = $1 AND COALESCE(is_active, true) = true
            ORDER BY name LIMIT 50`,
          [effectiveTenantId],
        ).catch(() => ({ rows: [] })),
        query(
          `SELECT id, name, i18n_name FROM admin_departments WHERE tenant_id = $1 ORDER BY name LIMIT 50`,
          [effectiveTenantId],
        ).catch(() => ({ rows: [] })),
        query(
          `SELECT id, name, i18n_name, username FROM admin_memberships WHERE tenant_id = $1 AND (status IS NULL OR status = 'active') ORDER BY name LIMIT 50`,
          [effectiveTenantId],
        ).catch(() => ({ rows: [] })),
      ]);

      return {
        roles: (rolesRes.rows || []).map((r: any) => ({
          id: String(r.id),
          ...(r.code ? { code: String(r.code) } : {}),
          name: String(r.name || r.code || r.id),
          ...(r.i18n_name && typeof r.i18n_name === 'object' ? { i18nName: r.i18n_name } : {}),
        })),
        groups: (groupsRes.rows || []).map((g: any) => ({
          id: String(g.id),
          ...(g.code ? { code: String(g.code) } : {}),
          name: String(g.name || g.code || g.id),
          ...(g.i18n_name && typeof g.i18n_name === 'object' ? { i18nName: g.i18n_name } : {}),
        })),
        departments: (deptsRes.rows || []).map((d: any) => ({
          id: String(d.id),
          name: String(d.name || d.id),
          ...(d.i18n_name && typeof d.i18n_name === 'object' ? { i18nName: d.i18n_name } : {}),
        })),
        members: (membersRes.rows || []).map((m: any) => ({
          id: String(m.id),
          name: String(m.name || m.username || m.id),
          ...(m.i18n_name && typeof m.i18n_name === 'object' ? { i18nName: m.i18n_name } : {}),
          ...(m.username ? { username: String(m.username) } : {}),
        })),
      };
    });
  }

  /**
   * Resolve a role ID by exact ID, code, name, or localized i18n_name text.
   */
  async resolveRoleIdByKeyword(keyword: string, tenantId?: string): Promise<string | null> {
    const trimmed = keyword?.trim();
    if (!trimmed) return null;
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    if (!effectiveTenantId) return null;
    return this.runWithScopedClient(effectiveTenantId, async (query) => {
      const exactRes = await query(
        `SELECT id FROM admin_roles
          WHERE tenant_id = $1 AND (status IS NULL OR status = 'active') AND id = $2
          LIMIT 1`,
        [effectiveTenantId, trimmed],
      ).catch(() => ({ rows: [] }));
      if (exactRes.rows[0]?.id) return String(exactRes.rows[0].id);

      const lower = trimmed.toLowerCase();
      const matchRes = await query(
        `SELECT id FROM admin_roles
          WHERE tenant_id = $1
            AND (status IS NULL OR status = 'active')
            AND (LOWER(COALESCE(code, '')) = $2
                 OR LOWER(COALESCE(name, '')) = $2
                 OR LOWER(COALESCE(code, '')) LIKE $3
                 OR LOWER(COALESCE(name, '')) LIKE $3
                 OR LOWER(COALESCE(i18n_name::text, '')) LIKE $3)
          ORDER BY CASE
            WHEN LOWER(COALESCE(code, '')) = $2 OR LOWER(COALESCE(name, '')) = $2 THEN 0
            ELSE 1
          END
          LIMIT 1`,
        [effectiveTenantId, lower, `%${lower}%`],
      ).catch(() => ({ rows: [] }));
      return matchRes.rows[0]?.id ? String(matchRes.rows[0].id) : null;
    });
  }

  /**
   * Resolve a user group ID by exact ID, code, name, or localized i18n_name text.
   */
  async resolveGroupIdByKeyword(keyword: string, tenantId?: string): Promise<string | null> {
    const trimmed = keyword?.trim();
    if (!trimmed) return null;
    const effectiveTenantId = this.resolveEffectiveTenantId(tenantId);
    if (!effectiveTenantId) return null;
    return this.runWithScopedClient(effectiveTenantId, async (query) => {
      const exactRes = await query(
        `SELECT id FROM admin_user_groups
          WHERE tenant_id = $1 AND COALESCE(is_active, true) = true AND id = $2
          LIMIT 1`,
        [effectiveTenantId, trimmed],
      ).catch(() => ({ rows: [] }));
      if (exactRes.rows[0]?.id) return String(exactRes.rows[0].id);

      const lower = trimmed.toLowerCase();
      const matchRes = await query(
        `SELECT id FROM admin_user_groups
          WHERE tenant_id = $1
            AND COALESCE(is_active, true) = true
            AND (LOWER(COALESCE(code, '')) = $2
                 OR LOWER(COALESCE(name, '')) = $2
                 OR LOWER(COALESCE(code, '')) LIKE $3
                 OR LOWER(COALESCE(name, '')) LIKE $3
                 OR LOWER(COALESCE(i18n_name::text, '')) LIKE $3)
          ORDER BY CASE
            WHEN LOWER(COALESCE(code, '')) = $2 OR LOWER(COALESCE(name, '')) = $2 THEN 0
            ELSE 1
          END
          LIMIT 1`,
        [effectiveTenantId, lower, `%${lower}%`],
      ).catch(() => ({ rows: [] }));
      return matchRes.rows[0]?.id ? String(matchRes.rows[0].id) : null;
    });
  }
}
