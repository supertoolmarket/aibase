import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import {
  AI_CUSTOM_SKILL_PROVIDER_TOKEN,
  AI_SKILL_POLICY_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  isSkillAllowedForRoles,
  validateSkillManifest,
  type AiCustomSkillProvider,
  type AiSkillPolicyProvider,
  type AiSkillTenantPolicyRecord,
  type AiStorageRequestContext,
  type AiUserSkillPreferenceRecord,
  type CustomSkillRecord,
  type ResolvedSkillView,
  type SkillGovernancePolicy,
  type SkillManifest,
  type SkillSessionOverrides,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../tools/server-tool.registry';

/**
 * 默认内存技能治理存储适配器（无外部数据库 SPI 时的轻量兜底实现）
 */
export class InMemoryAiSkillPolicyProvider implements AiSkillPolicyProvider {
  private readonly tenantPolicies = new Map<string, AiSkillTenantPolicyRecord>();
  private readonly userPreferences = new Map<string, AiUserSkillPreferenceRecord>();
  private readonly sessionOverrides = new Map<string, SkillSessionOverrides>();

  async listTenantPolicies(ctx: AiStorageRequestContext): Promise<AiSkillTenantPolicyRecord[]> {
    const out: AiSkillTenantPolicyRecord[] = [];
    for (const rec of this.tenantPolicies.values()) {
      if (rec.tenantId === ctx.tenantId) out.push(rec);
    }
    return out;
  }

  async upsertTenantPolicy(
    ctx: AiStorageRequestContext,
    skillId: string,
    policy: SkillGovernancePolicy,
  ): Promise<AiSkillTenantPolicyRecord> {
    const key = `${ctx.tenantId}:${skillId}`;
    const rec: AiSkillTenantPolicyRecord = {
      tenantId: ctx.tenantId,
      skillId,
      policy,
      updatedBy: ctx.memberId ?? null,
      updatedAt: new Date().toISOString(),
    };
    this.tenantPolicies.set(key, rec);
    return rec;
  }

  async listUserPreferences(ctx: AiStorageRequestContext): Promise<AiUserSkillPreferenceRecord[]> {
    if (!ctx.memberId) return [];
    const out: AiUserSkillPreferenceRecord[] = [];
    for (const rec of this.userPreferences.values()) {
      if (rec.tenantId === ctx.tenantId && rec.memberId === ctx.memberId) out.push(rec);
    }
    return out;
  }

  async upsertUserPreference(
    ctx: AiStorageRequestContext,
    skillId: string,
    enabled: boolean,
  ): Promise<AiUserSkillPreferenceRecord> {
    const memberId = ctx.memberId || 'anonymous';
    const key = `${ctx.tenantId}:${memberId}:${skillId}`;
    const rec: AiUserSkillPreferenceRecord = {
      tenantId: ctx.tenantId,
      memberId,
      skillId,
      enabled,
      updatedAt: new Date().toISOString(),
    };
    this.userPreferences.set(key, rec);
    return rec;
  }

  async getSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SkillSessionOverrides> {
    return { ...(this.sessionOverrides.get(`${ctx.tenantId}:${sessionId}`) || {}) };
  }

  async updateSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
    overrides: SkillSessionOverrides,
  ): Promise<SkillSessionOverrides> {
    const next = { ...overrides };
    this.sessionOverrides.set(`${ctx.tenantId}:${sessionId}`, next);
    return { ...next };
  }
}

/**
 * M20 技能包注册表与三级分层治理裁决服务
 */
@Injectable()
export class SkillRegistryService implements OnModuleInit {
  private readonly logger = new Logger(SkillRegistryService.name);
  private readonly manifests = new Map<string, SkillManifest>();
  private readonly fallbackProvider = new InMemoryAiSkillPolicyProvider();

  constructor(
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(AI_SKILL_POLICY_PROVIDER_TOKEN)
    private readonly policyProvider?: AiSkillPolicyProvider,
    @Optional()
    @Inject(AI_CUSTOM_SKILL_PROVIDER_TOKEN)
    private readonly customSkillProvider?: AiCustomSkillProvider,
  ) {}

  private getProvider(): AiSkillPolicyProvider {
    return this.policyProvider || this.fallbackProvider;
  }

  onModuleInit(): void {
    if (!this.serverToolRegistry) return;
    const registeredTools = new Set(
      this.serverToolRegistry.getAllTools().map((t) => t.name),
    );
    if (registeredTools.size === 0) return;
    for (const manifest of this.manifests.values()) {
      validateSkillManifest(manifest, registeredTools);
    }
  }

  /**
   * 注册或更新标准技能包，并强制校验元数据完整性与 requiredTools 依赖
   */
  public registerSkill(
    manifest: SkillManifest,
    options?: { skipToolCheck?: boolean },
  ): void {
    const registeredToolNames =
      !options?.skipToolCheck && this.serverToolRegistry
        ? this.serverToolRegistry.getAllTools().map((t) => t.name)
        : undefined;
    validateSkillManifest(manifest, registeredToolNames);
    this.manifests.set(manifest.id, {
      ...manifest,
      triggerKeywords: [...manifest.triggerKeywords],
      triggerExamples: manifest.triggerExamples ? [...manifest.triggerExamples] : undefined,
      requiredTools: [...manifest.requiredTools],
      optionalTools: manifest.optionalTools ? [...manifest.optionalTools] : undefined,
      boundKbCategoryIds: manifest.boundKbCategoryIds
        ? [...manifest.boundKbCategoryIds]
        : undefined,
      requiredPermissions: manifest.requiredPermissions
        ? [...manifest.requiredPermissions]
        : undefined,
    });
    this.logger.log(`[SkillRegistry] Registered skill "${manifest.id}" v${manifest.version}`);
  }

  public unregisterSkill(skillId: string): boolean {
    return this.manifests.delete(skillId);
  }

  public getSkill(skillId: string): SkillManifest | undefined {
    return this.manifests.get(skillId);
  }

  public listManifests(): SkillManifest[] {
    return Array.from(this.manifests.values());
  }

  /**
   * 三级治理优先级裁决：
   * 1. 租户管理员红线（mandatory / disabled）
   * 2. 会话级即时覆写（sessionOverrides）
   * 3. 用户默认偏好（user_default） / 技能缺省配置（manifest_default）
   */
  public async resolveEffectiveSkills(
    ctx: AiStorageRequestContext,
    sessionOverrides?: SkillSessionOverrides,
    options?: { roleCodes?: string[]; isSuperAdmin?: boolean },
  ): Promise<ResolvedSkillView[]> {
    const provider = this.getProvider();
    const [tenantPolicies, userPrefs, customSkills] = await Promise.all([
      ctx?.tenantId ? provider.listTenantPolicies(ctx) : Promise.resolve([]),
      ctx?.tenantId && ctx?.memberId
        ? provider.listUserPreferences(ctx)
        : Promise.resolve([]),
      this.customSkillProvider && ctx?.tenantId
        ? this.customSkillProvider.listCustomSkills(ctx, { includeDraftAndDisabled: false })
        : Promise.resolve([] as CustomSkillRecord[]),
    ]);

    const tenantPolicyMap = new Map<string, SkillGovernancePolicy>();
    for (const p of tenantPolicies) {
      tenantPolicyMap.set(p.skillId, p.policy);
    }
    const userPrefMap = new Map<string, boolean>();
    for (const u of userPrefs) {
      userPrefMap.set(u.skillId, u.enabled);
    }

    type CandidateEntry = {
      manifest: SkillManifest;
      isBuiltin: boolean;
      allowedRoleCodes?: string[];
      versionNumber?: number;
      recordId?: string;
      status?: CustomSkillRecord['status'];
    };

    const candidateMap = new Map<string, CandidateEntry>();
    for (const manifest of this.manifests.values()) {
      candidateMap.set(manifest.id, { manifest, isBuiltin: true });
    }
    for (const cs of customSkills) {
      if (cs.status !== 'published') continue;
      if (candidateMap.has(cs.id)) continue;
      candidateMap.set(cs.id, {
        manifest: cs,
        isBuiltin: false,
        allowedRoleCodes: cs.allowedRoleCodes,
        versionNumber: cs.versionNumber,
        recordId: cs.recordId,
        status: cs.status,
      });
    }

    const views: ResolvedSkillView[] = [];
    for (const entry of candidateMap.values()) {
      const { manifest } = entry;
      if (!isSkillAllowedForRoles(entry.allowedRoleCodes, options?.roleCodes, options?.isSuperAdmin)) {
        continue;
      }

      const policy: SkillGovernancePolicy =
        tenantPolicyMap.get(manifest.id) ?? manifest.defaultPolicy ?? 'optional';

      const meta = {
        isBuiltin: entry.isBuiltin,
        ...(entry.allowedRoleCodes !== undefined ? { allowedRoleCodes: entry.allowedRoleCodes } : {}),
        ...(entry.versionNumber !== undefined ? { versionNumber: entry.versionNumber } : {}),
        ...(entry.recordId !== undefined ? { recordId: entry.recordId } : {}),
        ...(entry.status !== undefined ? { status: entry.status } : {}),
      };

      if (policy === 'disabled') {
        views.push({
          ...manifest,
          ...meta,
          policy,
          effectiveEnabled: false,
          locked: true,
          source: 'tenant_disabled',
        });
        continue;
      }

      if (policy === 'mandatory') {
        views.push({
          ...manifest,
          ...meta,
          policy,
          effectiveEnabled: true,
          locked: true,
          source: 'tenant_mandatory',
        });
        continue;
      }

      if (
        sessionOverrides &&
        Object.prototype.hasOwnProperty.call(sessionOverrides, manifest.id)
      ) {
        views.push({
          ...manifest,
          ...meta,
          policy,
          effectiveEnabled: Boolean(sessionOverrides[manifest.id]),
          locked: false,
          source: 'session_override',
        });
        continue;
      }

      if (userPrefMap.has(manifest.id)) {
        views.push({
          ...manifest,
          ...meta,
          policy,
          effectiveEnabled: Boolean(userPrefMap.get(manifest.id)),
          locked: false,
          source: 'user_default',
        });
        continue;
      }

      views.push({
        ...manifest,
        ...meta,
        policy,
        effectiveEnabled: manifest.defaultEnabled ?? true,
        locked: false,
        source: 'manifest_default',
      });
    }

    return views;
  }

  public async getSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SkillSessionOverrides> {
    if (!ctx?.tenantId || !sessionId) return {};
    return this.getProvider().getSessionSkillOverrides(ctx, sessionId);
  }

  public async updateSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
    patch: SkillSessionOverrides,
  ): Promise<SkillSessionOverrides> {
    const resolved = await this.resolveEffectiveSkills(ctx);
    const viewMap = new Map(resolved.map((v) => [v.id, v]));

    for (const [skillId, desiredEnabled] of Object.entries(patch || {})) {
      const view = viewMap.get(skillId);
      if (!view) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `技能 "${skillId}" 不存在或未注册`,
          { skillId },
        );
      }
      if (view.policy === 'mandatory' && desiredEnabled === false) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `技能「${view.name}」已被租户管理员设为强制开启，不可关闭`,
          { skillId, policy: view.policy },
        );
      }
      if (view.policy === 'disabled' && desiredEnabled === true) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `技能「${view.name}」已被租户管理员全局禁用，不可开启`,
          { skillId, policy: view.policy },
        );
      }
    }

    const provider = this.getProvider();
    const current = await provider.getSessionSkillOverrides(ctx, sessionId);
    const merged: SkillSessionOverrides = { ...current, ...patch };
    return provider.updateSessionSkillOverrides(ctx, sessionId, merged);
  }

  private async assertSkillExists(ctx: AiStorageRequestContext, skillId: string): Promise<void> {
    if (this.manifests.has(skillId)) return;
    if (this.customSkillProvider && ctx?.tenantId) {
      const custom = await this.customSkillProvider.getCustomSkillByKey(ctx, skillId);
      if (custom) return;
    }
    throw new BusinessException(
      ErrorCode.NOT_FOUND,
      `技能 "${skillId}" 不存在或未注册`,
      { skillId },
    );
  }

  public async upsertTenantPolicy(
    ctx: AiStorageRequestContext,
    skillId: string,
    policy: SkillGovernancePolicy,
  ): Promise<AiSkillTenantPolicyRecord> {
    await this.assertSkillExists(ctx, skillId);
    return this.getProvider().upsertTenantPolicy(ctx, skillId, policy);
  }

  public async upsertUserPreference(
    ctx: AiStorageRequestContext,
    skillId: string,
    enabled: boolean,
  ): Promise<AiUserSkillPreferenceRecord> {
    await this.assertSkillExists(ctx, skillId);
    return this.getProvider().upsertUserPreference(ctx, skillId, enabled);
  }
}
