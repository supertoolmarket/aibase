import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  type AiSkillPolicyProvider,
  type AiSkillTenantPolicyRecord,
  type AiStorageRequestContext,
  type AiUserSkillPreferenceRecord,
  type SkillGovernancePolicy,
  type SkillSessionOverrides,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

@Injectable()
export class PostgresAiSkillPolicyAdapter implements AiSkillPolicyProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.AI_SANDBOX_UNAVAILABLE,
        'AiTenantDatabaseExecutor 未就绪，无法访问技能治理持久化表',
      );
    }
    return this.tenantContextService;
  }

  private toSecurityContext(ctx: AiStorageRequestContext) {
    const memberId = ctx.memberId || ctx.accountId || 'system';
    return resolveCurrentSecurityContext({
      tenantId: ctx.tenantId,
      userId: memberId,
      metadata: ctx.accountId ? { accountId: ctx.accountId } : undefined,
    });
  }

  async listTenantPolicies(ctx: AiStorageRequestContext): Promise<AiSkillTenantPolicyRecord[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT tenant_id, skill_id, policy, updated_by, updated_at
         FROM admin_ai_skill_policies
         WHERE tenant_id = $1`,
        [ctx.tenantId],
      );
      return (res.rows || []).map((row: any) => ({
        tenantId: row.tenant_id,
        skillId: row.skill_id,
        policy: row.policy as SkillGovernancePolicy,
        updatedBy: row.updated_by ?? null,
        updatedAt: toIsoString(row.updated_at),
      }));
    });
  }

  async upsertTenantPolicy(
    ctx: AiStorageRequestContext,
    skillId: string,
    policy: SkillGovernancePolicy,
  ): Promise<AiSkillTenantPolicyRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `INSERT INTO admin_ai_skill_policies (tenant_id, skill_id, policy, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, clock_timestamp())
         ON CONFLICT (tenant_id, skill_id)
         DO UPDATE SET policy = EXCLUDED.policy,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = clock_timestamp()
         RETURNING tenant_id, skill_id, policy, updated_by, updated_at`,
        [ctx.tenantId, skillId, policy, ctx.memberId ?? null],
      );
      const row = res.rows[0];
      return {
        tenantId: row.tenant_id,
        skillId: row.skill_id,
        policy: row.policy as SkillGovernancePolicy,
        updatedBy: row.updated_by ?? null,
        updatedAt: toIsoString(row.updated_at),
      };
    });
  }

  async listUserPreferences(ctx: AiStorageRequestContext): Promise<AiUserSkillPreferenceRecord[]> {
    if (!ctx.memberId) return [];
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT tenant_id, member_id, skill_id, enabled, updated_at
         FROM admin_ai_user_skill_preferences
         WHERE tenant_id = $1 AND member_id = $2`,
        [ctx.tenantId, ctx.memberId],
      );
      return (res.rows || []).map((row: any) => ({
        tenantId: row.tenant_id,
        memberId: row.member_id,
        skillId: row.skill_id,
        enabled: Boolean(row.enabled),
        updatedAt: toIsoString(row.updated_at),
      }));
    });
  }

  async upsertUserPreference(
    ctx: AiStorageRequestContext,
    skillId: string,
    enabled: boolean,
  ): Promise<AiUserSkillPreferenceRecord> {
    const memberId = ctx.memberId || ctx.accountId || 'anonymous';
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `INSERT INTO admin_ai_user_skill_preferences (tenant_id, member_id, skill_id, enabled, updated_at)
         VALUES ($1, $2, $3, $4, clock_timestamp())
         ON CONFLICT (tenant_id, member_id, skill_id)
         DO UPDATE SET enabled = EXCLUDED.enabled,
                       updated_at = clock_timestamp()
         RETURNING tenant_id, member_id, skill_id, enabled, updated_at`,
        [ctx.tenantId, memberId, skillId, enabled],
      );
      const row = res.rows[0];
      return {
        tenantId: row.tenant_id,
        memberId: row.member_id,
        skillId: row.skill_id,
        enabled: Boolean(row.enabled),
        updatedAt: toIsoString(row.updated_at),
      };
    });
  }

  async getSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SkillSessionOverrides> {
    const memberId = ctx.memberId || ctx.accountId;
    if (!sessionId || !memberId) return {};
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT skill_overrides
         FROM admin_ai_sessions
         WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND status = 'active'
         LIMIT 1`,
        [ctx.tenantId, sessionId, memberId],
      );
      const raw = res.rows[0]?.skill_overrides;
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    });
  }

  async updateSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
    overrides: SkillSessionOverrides,
  ): Promise<SkillSessionOverrides> {
    const memberId = ctx.memberId || ctx.accountId;
    if (!memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        '缺少成员身份标识，禁止修改会话技能配置',
      );
    }
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, this.toSecurityContext(ctx), async (safeClient) => {
      const res = await safeClient.query(
        `UPDATE admin_ai_sessions
         SET skill_overrides = $4::jsonb,
             updated_at = clock_timestamp(),
             updater = COALESCE($5, updater)
         WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND status = 'active'
         RETURNING skill_overrides`,
        [ctx.tenantId, sessionId, memberId, JSON.stringify(overrides || {}), memberId],
      );
      if ((res.rowCount ?? 0) === 0) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          '目标会话不存在或无权操作',
          { sessionId },
        );
      }
      const raw = res.rows[0]?.skill_overrides;
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    });
  }
}
