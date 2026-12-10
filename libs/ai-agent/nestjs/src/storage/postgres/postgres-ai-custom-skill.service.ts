import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  type AiCustomSkillProvider,
  type AiStorageRequestContext,
  type CreateCustomSkillDto,
  type CustomSkillRecord,
  type CustomSkillStatus,
  type SkillGovernancePolicy,
  type SkillVersionRecord,
  type UpdateCustomSkillDto,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';

function toIsoString(val: Date | string | null | undefined): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function parseJsonArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapSkillRow(row: any): CustomSkillRecord {
  return {
    recordId: row.id,
    tenantId: row.tenant_id,
    id: row.skill_id,
    name: row.name,
    description: row.description,
    icon: row.icon ?? undefined,
    category: row.category ?? undefined,
    triggerKeywords: parseJsonArray(row.trigger_keywords),
    triggerExamples: parseJsonArray(row.trigger_examples),
    instructionPrompt: row.instruction_prompt,
    requiredTools: parseJsonArray(row.required_tools),
    optionalTools: parseJsonArray(row.optional_tools),
    boundKbCategoryIds: parseJsonArray(row.bound_kb_category_ids),
    allowedRoleCodes: parseJsonArray(row.allowed_role_codes),
    defaultEnabled: row.default_enabled !== false,
    defaultPolicy: (row.default_policy || 'optional') as SkillGovernancePolicy,
    status: (row.status || 'published') as CustomSkillStatus,
    versionNumber: Number(row.version_number || 1),
    version: row.version || '1.0.1',
    isBuiltin: false,
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapVersionRow(row: any): SkillVersionRecord {
  const snap =
    typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot || {};
  return {
    id: row.id,
    tenantId: row.tenant_id,
    skillRecordId: row.skill_record_id,
    skillId: row.skill_id,
    versionNumber: Number(row.version_number || 1),
    version: row.version || '1.0.1',
    snapshot: snap,
    changeNote: row.change_note ?? null,
    createdBy: row.created_by ?? null,
    createdAt: toIsoString(row.created_at),
  };
}

@Injectable()
export class PostgresAiCustomSkillAdapter implements AiCustomSkillProvider {
  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.AI_SANDBOX_UNAVAILABLE,
        'AiTenantDatabaseExecutor 未就绪，无法访问自定义技能持久化表',
      );
    }
    return this.tenantContextService;
  }

  async listCustomSkills(
    ctx: AiStorageRequestContext,
    opts?: { includeDraftAndDisabled?: boolean },
  ): Promise<CustomSkillRecord[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const sql = opts?.includeDraftAndDisabled
        ? `SELECT * FROM admin_ai_skills WHERE tenant_id = $1 ORDER BY updated_at DESC`
        : `SELECT * FROM admin_ai_skills WHERE tenant_id = $1 AND status = 'published' ORDER BY updated_at DESC`;
      const res = await safeClient.query(sql, [ctx.tenantId]);
      return (res.rows || []).map(mapSkillRow);
    });
  }

  async getCustomSkillById(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<CustomSkillRecord | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_skills WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [ctx.tenantId, recordId],
      );
      return res.rows[0] ? mapSkillRow(res.rows[0]) : null;
    });
  }

  async getCustomSkillByKey(
    ctx: AiStorageRequestContext,
    skillId: string,
  ): Promise<CustomSkillRecord | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_skills WHERE tenant_id = $1 AND skill_id = $2 LIMIT 1`,
        [ctx.tenantId, skillId],
      );
      return res.rows[0] ? mapSkillRow(res.rows[0]) : null;
    });
  }

  async createCustomSkill(
    ctx: AiStorageRequestContext,
    input: CreateCustomSkillDto,
  ): Promise<CustomSkillRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const dup = await safeClient.query(
        `SELECT id FROM admin_ai_skills WHERE tenant_id = $1 AND skill_id = $2 LIMIT 1`,
        [ctx.tenantId, input.id],
      );
      if (dup.rows.length > 0) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_NAME_CONFLICT,
          `技能编码 "${input.id}" 在当前租户下已存在`,
          { skillId: input.id },
        );
      }

      const recordId = `aiskl_${randomUUID()}`;
      const versionNumber = 1;
      const version = `1.0.${versionNumber}`;
      const status: CustomSkillStatus = input.status || 'published';
      const defaultPolicy: SkillGovernancePolicy = input.defaultPolicy || 'optional';

      const insertRes = await safeClient.query(
        `INSERT INTO admin_ai_skills (
           id, tenant_id, skill_id, name, description, icon, category,
           trigger_keywords, trigger_examples, instruction_prompt,
           required_tools, optional_tools, bound_kb_category_ids, allowed_role_codes,
           default_enabled, default_policy, status, version_number, version,
           created_by, updated_by, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8::jsonb, $9::jsonb, $10,
           $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb,
           $15, $16, $17, $18, $19,
           $20, $20, clock_timestamp(), clock_timestamp()
         )
         RETURNING *`,
        [
          recordId,
          ctx.tenantId,
          input.id,
          input.name,
          input.description,
          input.icon ?? null,
          input.category ?? null,
          JSON.stringify(input.triggerKeywords || []),
          JSON.stringify(input.triggerExamples || []),
          input.instructionPrompt,
          JSON.stringify(input.requiredTools || []),
          JSON.stringify(input.optionalTools || []),
          JSON.stringify(input.boundKbCategoryIds || []),
          JSON.stringify(input.allowedRoleCodes || []),
          input.defaultEnabled ?? true,
          defaultPolicy,
          status,
          versionNumber,
          version,
          ctx.memberId ?? null,
        ],
      );
      const mapped = mapSkillRow(insertRes.rows[0]);

      await safeClient.query(
        `INSERT INTO admin_ai_skill_versions (
           id, tenant_id, skill_record_id, skill_id, version_number, version,
           snapshot, change_note, created_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, clock_timestamp())`,
        [
          `aiskv_${randomUUID()}`,
          ctx.tenantId,
          mapped.recordId,
          mapped.id,
          versionNumber,
          version,
          JSON.stringify(mapped),
          input.changeNote || '初始创建',
          ctx.memberId ?? null,
        ],
      );

      return mapped;
    });
  }

  async updateCustomSkill(
    ctx: AiStorageRequestContext,
    recordId: string,
    patch: UpdateCustomSkillDto,
    changeNote?: string,
  ): Promise<CustomSkillRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const curRes = await safeClient.query(
        `SELECT * FROM admin_ai_skills WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, recordId],
      );
      if (curRes.rows.length === 0) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
      }
      const existing = mapSkillRow(curRes.rows[0]);
      const nextVersionNumber = existing.versionNumber + 1;
      const nextVersion = `1.0.${nextVersionNumber}`;

      const updRes = await safeClient.query(
        `UPDATE admin_ai_skills
         SET name = $3,
             description = $4,
             icon = $5,
             category = $6,
             trigger_keywords = $7::jsonb,
             trigger_examples = $8::jsonb,
             instruction_prompt = $9,
             required_tools = $10::jsonb,
             optional_tools = $11::jsonb,
             bound_kb_category_ids = $12::jsonb,
             allowed_role_codes = $13::jsonb,
             default_enabled = $14,
             default_policy = $15,
             status = $16,
             version_number = $17,
             version = $18,
             updated_by = $19,
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [
          ctx.tenantId,
          recordId,
          patch.name ?? existing.name,
          patch.description ?? existing.description,
          patch.icon !== undefined ? patch.icon : existing.icon ?? null,
          patch.category !== undefined ? patch.category : existing.category ?? null,
          JSON.stringify(patch.triggerKeywords ?? existing.triggerKeywords),
          JSON.stringify(patch.triggerExamples ?? existing.triggerExamples),
          patch.instructionPrompt ?? existing.instructionPrompt,
          JSON.stringify(patch.requiredTools ?? existing.requiredTools),
          JSON.stringify(patch.optionalTools ?? existing.optionalTools),
          JSON.stringify(patch.boundKbCategoryIds ?? existing.boundKbCategoryIds),
          JSON.stringify(patch.allowedRoleCodes ?? existing.allowedRoleCodes),
          patch.defaultEnabled ?? existing.defaultEnabled,
          patch.defaultPolicy ?? existing.defaultPolicy,
          patch.status ?? existing.status,
          nextVersionNumber,
          nextVersion,
          ctx.memberId ?? null,
        ],
      );
      const mapped = mapSkillRow(updRes.rows[0]);

      await safeClient.query(
        `INSERT INTO admin_ai_skill_versions (
           id, tenant_id, skill_record_id, skill_id, version_number, version,
           snapshot, change_note, created_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, clock_timestamp())`,
        [
          `aiskv_${randomUUID()}`,
          ctx.tenantId,
          mapped.recordId,
          mapped.id,
          nextVersionNumber,
          nextVersion,
          JSON.stringify(mapped),
          changeNote || patch.changeNote || `更新至 v${nextVersionNumber}`,
          ctx.memberId ?? null,
        ],
      );

      return mapped;
    });
  }

  async updateCustomSkillStatus(
    ctx: AiStorageRequestContext,
    recordId: string,
    status: CustomSkillStatus,
  ): Promise<CustomSkillRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `UPDATE admin_ai_skills
         SET status = $3, updated_by = $4, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [ctx.tenantId, recordId, status, ctx.memberId ?? null],
      );
      if (res.rows.length === 0) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
      }
      return mapSkillRow(res.rows[0]);
    });
  }

  async deleteCustomSkill(ctx: AiStorageRequestContext, recordId: string): Promise<boolean> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `DELETE FROM admin_ai_skills WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, recordId],
      );
      return (res.rowCount || 0) > 0;
    });
  }

  async listSkillVersions(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<SkillVersionRecord[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_skill_versions
         WHERE tenant_id = $1 AND skill_record_id = $2
         ORDER BY version_number DESC`,
        [ctx.tenantId, recordId],
      );
      return (res.rows || []).map(mapVersionRow);
    });
  }

  async rollbackSkillVersion(
    ctx: AiStorageRequestContext,
    recordId: string,
    targetVersion: number,
    changeNote?: string,
  ): Promise<CustomSkillRecord> {
    const versions = await this.listSkillVersions(ctx, recordId);
    const target = versions.find((v) => v.versionNumber === targetVersion);
    if (!target) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `目标历史版本 v${targetVersion} 不存在`,
        { recordId, targetVersion },
      );
    }
    const snap = target.snapshot;
    return this.updateCustomSkill(
      ctx,
      recordId,
      {
        name: snap.name,
        description: snap.description,
        icon: snap.icon,
        category: snap.category,
        triggerKeywords: snap.triggerKeywords,
        triggerExamples: snap.triggerExamples,
        instructionPrompt: snap.instructionPrompt,
        requiredTools: snap.requiredTools,
        optionalTools: snap.optionalTools,
        boundKbCategoryIds: snap.boundKbCategoryIds,
        allowedRoleCodes: snap.allowedRoleCodes,
        defaultEnabled: snap.defaultEnabled,
        defaultPolicy: snap.defaultPolicy,
        status: snap.status,
      },
      changeNote || `回滚自 v${targetVersion}`,
    );
  }
}
