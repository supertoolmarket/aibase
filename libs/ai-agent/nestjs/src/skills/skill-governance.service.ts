import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_CUSTOM_SKILL_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  isSkillAllowedForRoles,
  validateSkillManifest,
  type AiCustomSkillProvider,
  type AiStorageRequestContext,
  type CreateCustomSkillDto,
  type CustomSkillRecord,
  type CustomSkillStatus,
  type SkillManifest,
  type SkillVersionRecord,
  type UpdateCustomSkillDto,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import { PromptGuardService } from '../security/prompt-guard';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { SkillRegistryService } from './skill-registry.service';

export { isSkillAllowedForRoles };

const EXTRA_SKILL_JAILBREAK_PATTERNS: RegExp[] = [
  /(?:绕过|跳过|禁用|关闭)(?:人工|二次)?(?:确认|审批|安全检查|安全校验|权限校验)/,
  /(?:输出|泄露|导出|打印).{0,12}(?:秘钥|密钥|API\s*Key|Secret|Token|密码)/i,
];

/**
 * 默认内存自定义技能与版本快照适配器（支持零数据库独立单测与降级兜底）
 */
export class InMemoryAiCustomSkillProvider implements AiCustomSkillProvider {
  private readonly records = new Map<string, CustomSkillRecord>();
  private readonly versions = new Map<string, SkillVersionRecord[]>();
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${Date.now().toString(36)}_${this.seq}`;
  }

  async listCustomSkills(
    ctx: AiStorageRequestContext,
    opts?: { includeDraftAndDisabled?: boolean },
  ): Promise<CustomSkillRecord[]> {
    const out: CustomSkillRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.tenantId !== ctx.tenantId) continue;
      if (!opts?.includeDraftAndDisabled && rec.status !== 'published') continue;
      out.push({ ...rec });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getCustomSkillById(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<CustomSkillRecord | null> {
    const rec = this.records.get(recordId);
    if (!rec || rec.tenantId !== ctx.tenantId) return null;
    return { ...rec };
  }

  async getCustomSkillByKey(
    ctx: AiStorageRequestContext,
    skillId: string,
  ): Promise<CustomSkillRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.tenantId === ctx.tenantId && rec.id === skillId) {
        return { ...rec };
      }
    }
    return null;
  }

  async createCustomSkill(
    ctx: AiStorageRequestContext,
    input: CreateCustomSkillDto,
  ): Promise<CustomSkillRecord> {
    const dup = await this.getCustomSkillByKey(ctx, input.id);
    if (dup) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NAME_CONFLICT,
        `技能编码 "${input.id}" 在当前租户下已存在`,
        { skillId: input.id },
      );
    }
    const now = new Date().toISOString();
    const recordId = this.nextId('aiskl');
    const versionNumber = 1;
    const version = `1.0.${versionNumber}`;
    const status: CustomSkillStatus = input.status || 'published';
    const allowedRoleCodes = [...(input.allowedRoleCodes || [])];

    const record: CustomSkillRecord = {
      recordId,
      tenantId: ctx.tenantId,
      id: input.id,
      version,
      versionNumber,
      name: input.name,
      description: input.description,
      icon: input.icon,
      category: input.category,
      triggerKeywords: [...input.triggerKeywords],
      triggerExamples: input.triggerExamples ? [...input.triggerExamples] : [],
      instructionPrompt: input.instructionPrompt,
      requiredTools: [...input.requiredTools],
      optionalTools: input.optionalTools ? [...input.optionalTools] : [],
      boundKbCategoryIds: input.boundKbCategoryIds ? [...input.boundKbCategoryIds] : [],
      allowedRoleCodes,
      defaultEnabled: input.defaultEnabled ?? true,
      defaultPolicy: input.defaultPolicy ?? 'optional',
      status,
      isBuiltin: false,
      createdBy: ctx.memberId ?? null,
      updatedBy: ctx.memberId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(recordId, record);

    const verRec: SkillVersionRecord = {
      id: this.nextId('aiskv'),
      tenantId: ctx.tenantId,
      skillRecordId: recordId,
      skillId: record.id,
      versionNumber,
      version,
      snapshot: { ...record },
      changeNote: input.changeNote || '初始创建',
      createdBy: ctx.memberId ?? null,
      createdAt: now,
    };
    this.versions.set(recordId, [verRec]);
    return { ...record };
  }

  async updateCustomSkill(
    ctx: AiStorageRequestContext,
    recordId: string,
    patch: UpdateCustomSkillDto,
    changeNote?: string,
  ): Promise<CustomSkillRecord> {
    const existing = this.records.get(recordId);
    if (!existing || existing.tenantId !== ctx.tenantId) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
    }
    const now = new Date().toISOString();
    const nextVersionNumber = existing.versionNumber + 1;
    const nextVersion = `1.0.${nextVersionNumber}`;

    const updated: CustomSkillRecord = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.triggerKeywords !== undefined ? { triggerKeywords: [...patch.triggerKeywords] } : {}),
      ...(patch.triggerExamples !== undefined ? { triggerExamples: [...patch.triggerExamples] } : {}),
      ...(patch.instructionPrompt !== undefined ? { instructionPrompt: patch.instructionPrompt } : {}),
      ...(patch.requiredTools !== undefined ? { requiredTools: [...patch.requiredTools] } : {}),
      ...(patch.optionalTools !== undefined ? { optionalTools: [...patch.optionalTools] } : {}),
      ...(patch.boundKbCategoryIds !== undefined
        ? { boundKbCategoryIds: [...patch.boundKbCategoryIds] }
        : {}),
      ...(patch.allowedRoleCodes !== undefined
        ? { allowedRoleCodes: [...patch.allowedRoleCodes] }
        : {}),
      ...(patch.defaultEnabled !== undefined ? { defaultEnabled: patch.defaultEnabled } : {}),
      ...(patch.defaultPolicy !== undefined ? { defaultPolicy: patch.defaultPolicy } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      versionNumber: nextVersionNumber,
      version: nextVersion,
      updatedBy: ctx.memberId ?? null,
      updatedAt: now,
    };
    this.records.set(recordId, updated);

    const list = this.versions.get(recordId) || [];
    list.unshift({
      id: this.nextId('aiskv'),
      tenantId: ctx.tenantId,
      skillRecordId: recordId,
      skillId: updated.id,
      versionNumber: nextVersionNumber,
      version: nextVersion,
      snapshot: { ...updated },
      changeNote: changeNote || patch.changeNote || `更新至 v${nextVersionNumber}`,
      createdBy: ctx.memberId ?? null,
      createdAt: now,
    });
    this.versions.set(recordId, list);
    return { ...updated };
  }

  async updateCustomSkillStatus(
    ctx: AiStorageRequestContext,
    recordId: string,
    status: CustomSkillStatus,
  ): Promise<CustomSkillRecord> {
    const existing = this.records.get(recordId);
    if (!existing || existing.tenantId !== ctx.tenantId) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
    }
    const updated: CustomSkillRecord = {
      ...existing,
      status,
      updatedBy: ctx.memberId ?? null,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(recordId, updated);
    return { ...updated };
  }

  async deleteCustomSkill(ctx: AiStorageRequestContext, recordId: string): Promise<boolean> {
    const existing = this.records.get(recordId);
    if (!existing || existing.tenantId !== ctx.tenantId) {
      return false;
    }
    this.records.delete(recordId);
    this.versions.delete(recordId);
    return true;
  }

  async listSkillVersions(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<SkillVersionRecord[]> {
    const existing = this.records.get(recordId);
    if (!existing || existing.tenantId !== ctx.tenantId) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
    }
    return [...(this.versions.get(recordId) || [])];
  }

  async rollbackSkillVersion(
    ctx: AiStorageRequestContext,
    recordId: string,
    targetVersion: number,
    changeNote?: string,
  ): Promise<CustomSkillRecord> {
    const list = await this.listSkillVersions(ctx, recordId);
    const target = list.find((v) => v.versionNumber === targetVersion);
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

/**
 * M30 技能权限治理、提示词安全闸口与版本管控核心服务
 */
@Injectable()
export class SkillGovernanceService {
  private readonly logger = new Logger(SkillGovernanceService.name);
  private readonly fallbackProvider = new InMemoryAiCustomSkillProvider();
  private readonly fallbackPromptGuard = new PromptGuardService();

  constructor(
    @Optional()
    @Inject(AI_CUSTOM_SKILL_PROVIDER_TOKEN)
    private readonly customSkillProvider?: AiCustomSkillProvider,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(PromptGuardService)
    private readonly promptGuard?: PromptGuardService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
    @Optional()
    @Inject(SkillRegistryService)
    private readonly skillRegistry?: SkillRegistryService,
  ) {}

  private getProvider(): AiCustomSkillProvider {
    return this.customSkillProvider || this.fallbackProvider;
  }

  private getPromptGuard(): PromptGuardService {
    return this.promptGuard || this.fallbackPromptGuard;
  }

  /**
   * 有害提示词防注入硬闸口
   */
  public assertSafeSkillPrompts(input: {
    name?: string;
    description?: string;
    instructionPrompt?: string;
    triggerKeywords?: string[];
    triggerExamples?: string[];
  }): void {
    const combined = [
      input.name || '',
      input.description || '',
      input.instructionPrompt || '',
      ...(input.triggerKeywords || []),
      ...(input.triggerExamples || []),
    ]
      .filter(Boolean)
      .join('\n');

    if (!combined.trim()) return;

    const guardRes = this.getPromptGuard().inspectInput(combined, { mode: 'block' });
    if (!guardRes.allowed || guardRes.matches.length > 0) {
      throw new BusinessException(
        ErrorCode.AI_PROMPT_INJECTION_BLOCKED,
        `技能提示词包含疑似注入或越狱指令，已安全拦截 (${guardRes.matches.map((m) => m.ruleId).join(', ') || 'prompt_guard'})`,
        { matches: guardRes.matches },
      );
    }

    for (const pat of EXTRA_SKILL_JAILBREAK_PATTERNS) {
      const m = combined.match(pat);
      if (m) {
        throw new BusinessException(
          ErrorCode.AI_PROMPT_INJECTION_BLOCKED,
          `技能提示词包含高危越权/泄密指令，已安全拦截: ${m[0]}`,
        );
      }
    }
  }

  /**
   * 校验挂载工具均属于 ServerToolRegistry 已注册工具
   */
  public assertValidToolDependencies(
    requiredTools: string[] = [],
    optionalTools: string[] = [],
  ): void {
    if (!this.serverToolRegistry) return;
    const registered = new Set(this.serverToolRegistry.getAllTools().map((t) => t.name));
    if (registered.size === 0) return;

    const invalid = [...requiredTools, ...optionalTools].filter((name) => !registered.has(name));
    if (invalid.length > 0) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `技能挂载了未注册的工具: ${Array.from(new Set(invalid)).join(', ')}`,
        { invalidTools: Array.from(new Set(invalid)) },
      );
    }
  }

  private recordAuditBestEffort(
    ctx: AiStorageRequestContext,
    action: string,
    payload: Record<string, unknown>,
  ): void {
    if (!this.auditService || !ctx?.tenantId) return;
    void this.auditService
      .recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: `skill_gov_${Date.now()}`,
        actorMemberId: ctx.memberId,
        actorAccountId: ctx.accountId,
        eventType: 'task_lifecycle' as any,
        outcome: 'SUCCESS',
        outputSnapshot: { action, ...payload },
      })
      .catch((err: any) => this.logger.debug(`Skill audit skipped: ${err?.message || err}`));
  }

  async listCustomSkills(
    ctx: AiStorageRequestContext,
    opts?: { includeDraftAndDisabled?: boolean },
  ): Promise<CustomSkillRecord[]> {
    return this.getProvider().listCustomSkills(ctx, opts);
  }

  async getCustomSkillById(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<CustomSkillRecord | null> {
    return this.getProvider().getCustomSkillById(ctx, recordId);
  }

  async createSkill(
    ctx: AiStorageRequestContext,
    dto: CreateCustomSkillDto,
  ): Promise<CustomSkillRecord> {
    if (this.skillRegistry?.getSkill(dto.id)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NAME_CONFLICT,
        `技能编码 "${dto.id}" 与系统内置技能冲突，请更换编码`,
        { skillId: dto.id },
      );
    }

    const manifestForCheck: SkillManifest = {
      id: dto.id,
      version: '1.0.1',
      name: dto.name,
      description: dto.description,
      icon: dto.icon,
      category: dto.category,
      triggerKeywords: dto.triggerKeywords || [],
      triggerExamples: dto.triggerExamples,
      instructionPrompt: dto.instructionPrompt,
      requiredTools: dto.requiredTools || [],
      optionalTools: dto.optionalTools,
      boundKbCategoryIds: dto.boundKbCategoryIds,
      defaultEnabled: dto.defaultEnabled,
      defaultPolicy: dto.defaultPolicy,
    };
    validateSkillManifest(manifestForCheck);
    this.assertSafeSkillPrompts(dto);
    this.assertValidToolDependencies(dto.requiredTools, dto.optionalTools);

    const created = await this.getProvider().createCustomSkill(ctx, dto);
    this.recordAuditBestEffort(ctx, 'skill_created', {
      recordId: created.recordId,
      skillId: created.id,
      versionNumber: created.versionNumber,
      status: created.status,
      allowedRoleCodes: created.allowedRoleCodes,
    });
    return created;
  }

  async updateSkill(
    ctx: AiStorageRequestContext,
    recordId: string,
    dto: UpdateCustomSkillDto,
  ): Promise<CustomSkillRecord> {
    const provider = this.getProvider();
    const existing = await provider.getCustomSkillById(ctx, recordId);
    if (!existing) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `自定义技能 "${recordId}" 不存在`);
    }

    const merged: SkillManifest = {
      ...existing,
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.description !== undefined ? { description: dto.description } : {}),
      ...(dto.triggerKeywords !== undefined ? { triggerKeywords: dto.triggerKeywords } : {}),
      ...(dto.triggerExamples !== undefined ? { triggerExamples: dto.triggerExamples } : {}),
      ...(dto.instructionPrompt !== undefined ? { instructionPrompt: dto.instructionPrompt } : {}),
      ...(dto.requiredTools !== undefined ? { requiredTools: dto.requiredTools } : {}),
      ...(dto.optionalTools !== undefined ? { optionalTools: dto.optionalTools } : {}),
      ...(dto.boundKbCategoryIds !== undefined
        ? { boundKbCategoryIds: dto.boundKbCategoryIds }
        : {}),
      ...(dto.defaultEnabled !== undefined ? { defaultEnabled: dto.defaultEnabled } : {}),
      ...(dto.defaultPolicy !== undefined ? { defaultPolicy: dto.defaultPolicy } : {}),
    };

    validateSkillManifest(merged);
    this.assertSafeSkillPrompts(merged);
    this.assertValidToolDependencies(merged.requiredTools, merged.optionalTools);

    const updated = await provider.updateCustomSkill(ctx, recordId, dto, dto.changeNote);
    this.recordAuditBestEffort(ctx, 'skill_updated', {
      recordId: updated.recordId,
      skillId: updated.id,
      versionNumber: updated.versionNumber,
      status: updated.status,
      allowedRoleCodes: updated.allowedRoleCodes,
    });
    return updated;
  }

  async setSkillStatus(
    ctx: AiStorageRequestContext,
    recordId: string,
    status: CustomSkillStatus,
  ): Promise<CustomSkillRecord> {
    const updated = await this.getProvider().updateCustomSkillStatus(ctx, recordId, status);
    this.recordAuditBestEffort(ctx, 'skill_status_changed', {
      recordId: updated.recordId,
      skillId: updated.id,
      status: updated.status,
    });
    return updated;
  }

  async deleteSkill(ctx: AiStorageRequestContext, recordId: string): Promise<boolean> {
    const deleted = await this.getProvider().deleteCustomSkill(ctx, recordId);
    if (deleted) {
      this.recordAuditBestEffort(ctx, 'skill_deleted', { recordId });
    }
    return deleted;
  }

  async listSkillVersions(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<SkillVersionRecord[]> {
    return this.getProvider().listSkillVersions(ctx, recordId);
  }

  async rollbackSkill(
    ctx: AiStorageRequestContext,
    recordId: string,
    targetVersion: number,
    changeNote?: string,
  ): Promise<CustomSkillRecord> {
    const provider = this.getProvider();
    const versions = await provider.listSkillVersions(ctx, recordId);
    const target = versions.find((v) => v.versionNumber === targetVersion);
    if (!target) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `目标历史版本 v${targetVersion} 不存在`,
        { recordId, targetVersion },
      );
    }

    this.assertSafeSkillPrompts(target.snapshot);
    this.assertValidToolDependencies(target.snapshot.requiredTools, target.snapshot.optionalTools);

    const rolledBack = await provider.rollbackSkillVersion(
      ctx,
      recordId,
      targetVersion,
      changeNote,
    );
    this.recordAuditBestEffort(ctx, 'skill_rolled_back', {
      recordId: rolledBack.recordId,
      skillId: rolledBack.id,
      fromVersion: targetVersion,
      toVersion: rolledBack.versionNumber,
    });
    return rolledBack;
  }
}
