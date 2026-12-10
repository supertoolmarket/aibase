import { ErrorCode } from '../enums/error-code';
import { BusinessException } from '../exceptions/business-exception';
import type { AiStorageRequestContext } from '../contracts/storage';

/**
 * 技能治理政策 provider 注入 Token
 */
export const AI_SKILL_POLICY_PROVIDER_TOKEN = Symbol('AI_SKILL_POLICY_PROVIDER_TOKEN');

/**
 * M30 自定义技能与版本快照 provider 注入 Token
 */
export const AI_CUSTOM_SKILL_PROVIDER_TOKEN = Symbol('AI_CUSTOM_SKILL_PROVIDER_TOKEN');

/**
 * 自定义技能生命周期状态
 */
export type CustomSkillStatus = 'draft' | 'published' | 'disabled';

/**
 * 租户级技能治理策略：
 * - mandatory: 租户管理员强制开启，用户不可在会话或个人偏好中关闭
 * - optional: 允许用户按个人默认偏好或会话即时开关自主启停
 * - disabled: 租户管理员全局禁用，用户不可在任何会话中开启
 */
export type SkillGovernancePolicy = 'mandatory' | 'optional' | 'disabled';

/**
 * 技能当前生效状态来源
 */
export type SkillResolutionSource =
  | 'tenant_mandatory'
  | 'tenant_disabled'
  | 'session_override'
  | 'user_default'
  | 'manifest_default';

/**
 * M20 Agent Skill 标准元数据契约
 */
export interface SkillManifest {
  /** 唯一编码，如 'approval-audit'（小写字母/数字/连字符） */
  id: string;
  /** SemVer 版本号，如 '1.0.0' */
  version: string;
  /** 技能展示名称 */
  name: string;
  /** 技能能力与适用场景描述 */
  description: string;
  /** Lucide 图标名 */
  icon?: string;
  /** 业务分类，如 'approval' | 'finance' | 'productivity' */
  category?: string;
  /** 强匹配触发关键词 */
  triggerKeywords: string[];
  /** 意图示例句（用于语义/词项相似度打分） */
  triggerExamples?: string[];
  /** 激活后动态注入的专属系统指导指令 */
  instructionPrompt: string;
  /** 强依赖工具名清单（缺失则注册校验失败） */
  requiredTools: string[];
  /** 可选增强工具名清单 */
  optionalTools?: string[];
  /** 绑定的 M19 知识库分类白名单 */
  boundKbCategoryIds?: string[];
  /** 可选策略下是否默认启用（默认 true） */
  defaultEnabled?: boolean;
  /** 缺省租户策略（默认 'optional'） */
  defaultPolicy?: SkillGovernancePolicy;
  /** 访问所需权限码 */
  requiredPermissions?: string[];
}

/**
 * 会话级技能即时开关覆写映射（skillId -> enabled）
 */
export type SkillSessionOverrides = Record<string, boolean>;

/**
 * 经过三级治理裁决后的技能视图（供前端面板与路由器消费）
 */
export interface ResolvedSkillView extends SkillManifest {
  policy: SkillGovernancePolicy;
  effectiveEnabled: boolean;
  locked: boolean;
  source: SkillResolutionSource;
  isBuiltin?: boolean;
  allowedRoleCodes?: string[];
  versionNumber?: number;
  recordId?: string;
  status?: CustomSkillStatus;
}

/**
 * M30 自定义技能持久化记录
 */
export interface CustomSkillRecord extends SkillManifest {
  recordId: string;
  tenantId: string;
  status: CustomSkillStatus;
  versionNumber: number;
  allowedRoleCodes: string[];
  isBuiltin: false;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * M30 自定义技能版本快照记录
 */
export interface SkillVersionRecord {
  id: string;
  tenantId: string;
  skillRecordId: string;
  skillId: string;
  versionNumber: number;
  version: string;
  snapshot: SkillManifest & {
    allowedRoleCodes: string[];
    status: CustomSkillStatus;
  };
  changeNote?: string | null;
  createdBy?: string | null;
  createdAt: string;
}

export interface CreateCustomSkillDto {
  id: string;
  name: string;
  description: string;
  icon?: string;
  category?: string;
  triggerKeywords: string[];
  triggerExamples?: string[];
  instructionPrompt: string;
  requiredTools: string[];
  optionalTools?: string[];
  boundKbCategoryIds?: string[];
  allowedRoleCodes?: string[];
  defaultEnabled?: boolean;
  defaultPolicy?: SkillGovernancePolicy;
  status?: CustomSkillStatus;
  changeNote?: string;
}

export interface UpdateCustomSkillDto {
  name?: string;
  description?: string;
  icon?: string;
  category?: string;
  triggerKeywords?: string[];
  triggerExamples?: string[];
  instructionPrompt?: string;
  requiredTools?: string[];
  optionalTools?: string[];
  boundKbCategoryIds?: string[];
  allowedRoleCodes?: string[];
  defaultEnabled?: boolean;
  defaultPolicy?: SkillGovernancePolicy;
  status?: CustomSkillStatus;
  changeNote?: string;
}

export interface UpdateCustomSkillStatusDto {
  status: CustomSkillStatus;
}

export interface RollbackCustomSkillDto {
  targetVersion: number;
  changeNote?: string;
}

/**
 * M30 自定义技能与版本快照持久化 SPI
 */
export interface AiCustomSkillProvider {
  listCustomSkills(
    ctx: AiStorageRequestContext,
    opts?: { includeDraftAndDisabled?: boolean },
  ): Promise<CustomSkillRecord[]>;
  getCustomSkillById(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<CustomSkillRecord | null>;
  getCustomSkillByKey(
    ctx: AiStorageRequestContext,
    skillId: string,
  ): Promise<CustomSkillRecord | null>;
  createCustomSkill(
    ctx: AiStorageRequestContext,
    input: CreateCustomSkillDto,
  ): Promise<CustomSkillRecord>;
  updateCustomSkill(
    ctx: AiStorageRequestContext,
    recordId: string,
    patch: UpdateCustomSkillDto,
    changeNote?: string,
  ): Promise<CustomSkillRecord>;
  updateCustomSkillStatus(
    ctx: AiStorageRequestContext,
    recordId: string,
    status: CustomSkillStatus,
  ): Promise<CustomSkillRecord>;
  deleteCustomSkill(ctx: AiStorageRequestContext, recordId: string): Promise<boolean>;
  listSkillVersions(
    ctx: AiStorageRequestContext,
    recordId: string,
  ): Promise<SkillVersionRecord[]>;
  rollbackSkillVersion(
    ctx: AiStorageRequestContext,
    recordId: string,
    targetVersion: number,
    changeNote?: string,
  ): Promise<CustomSkillRecord>;
}

/**
 * 判定角色编码是否有权访问目标技能（大小写不敏感 trim 比对）
 */
export function isSkillAllowedForRoles(
  allowedRoleCodes?: readonly string[] | null,
  userRoleCodes?: readonly string[] | null,
  isSuperAdmin?: boolean,
): boolean {
  if (isSuperAdmin) return true;
  if (!allowedRoleCodes || allowedRoleCodes.length === 0) return true;
  const normalizedAllowed = new Set(
    allowedRoleCodes.map((r) => String(r).trim().toLowerCase()).filter(Boolean),
  );
  if (normalizedAllowed.size === 0) return true;
  if (!userRoleCodes || userRoleCodes.length === 0) return false;
  return userRoleCodes.some((r) =>
    normalizedAllowed.has(String(r).trim().toLowerCase()),
  );
}

/**
 * 租户级技能红线策略记录
 */
export interface AiSkillTenantPolicyRecord {
  tenantId: string;
  skillId: string;
  policy: SkillGovernancePolicy;
  updatedBy?: string | null;
  updatedAt: string;
}

/**
 * 用户默认技能偏好记录
 */
export interface AiUserSkillPreferenceRecord {
  tenantId: string;
  memberId: string;
  skillId: string;
  enabled: boolean;
  updatedAt: string;
}

/**
 * 技能治理持久化 SPI（由宿主数据库适配器或内存实现提供）
 */
export interface AiSkillPolicyProvider {
  listTenantPolicies(ctx: AiStorageRequestContext): Promise<AiSkillTenantPolicyRecord[]>;
  upsertTenantPolicy(
    ctx: AiStorageRequestContext,
    skillId: string,
    policy: SkillGovernancePolicy,
  ): Promise<AiSkillTenantPolicyRecord>;
  listUserPreferences(ctx: AiStorageRequestContext): Promise<AiUserSkillPreferenceRecord[]>;
  upsertUserPreference(
    ctx: AiStorageRequestContext,
    skillId: string,
    enabled: boolean,
  ): Promise<AiUserSkillPreferenceRecord>;
  getSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SkillSessionOverrides>;
  updateSessionSkillOverrides(
    ctx: AiStorageRequestContext,
    sessionId: string,
    overrides: SkillSessionOverrides,
  ): Promise<SkillSessionOverrides>;
}

const SKILL_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 校验 SkillManifest 元数据完整性及 requiredTools 依赖就绪性
 */
export function validateSkillManifest(
  manifest: SkillManifest,
  registeredToolNames?: ReadonlySet<string> | readonly string[],
): void {
  if (!manifest || typeof manifest !== 'object') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      'SkillManifest 必须为有效对象',
    );
  }
  if (!manifest.id || !SKILL_ID_PATTERN.test(manifest.id)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill id 非法（仅允许小写字母、数字与连字符）: ${String(manifest.id)}`,
      { skillId: manifest.id },
    );
  }
  if (!manifest.version || !SEMVER_PATTERN.test(manifest.version)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" version 必须符合 SemVer 格式（如 1.0.0）: ${String(manifest.version)}`,
      { skillId: manifest.id, version: manifest.version },
    );
  }
  if (!manifest.name || !manifest.name.trim()) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 缺少 name`,
      { skillId: manifest.id },
    );
  }
  if (!manifest.description || !manifest.description.trim()) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 缺少 description`,
      { skillId: manifest.id },
    );
  }
  if (!manifest.instructionPrompt || !manifest.instructionPrompt.trim()) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 缺少 instructionPrompt`,
      { skillId: manifest.id },
    );
  }
  if (
    !Array.isArray(manifest.triggerKeywords) ||
    manifest.triggerKeywords.filter((k) => typeof k === 'string' && k.trim()).length === 0
  ) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 至少需要配置 1 个有效 triggerKeywords`,
      { skillId: manifest.id },
    );
  }
  if (!Array.isArray(manifest.requiredTools)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 的 requiredTools 必须为数组`,
      { skillId: manifest.id },
    );
  }
  if (
    manifest.defaultPolicy !== undefined &&
    manifest.defaultPolicy !== 'mandatory' &&
    manifest.defaultPolicy !== 'optional' &&
    manifest.defaultPolicy !== 'disabled'
  ) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Skill "${manifest.id}" 的 defaultPolicy 非法: ${String(manifest.defaultPolicy)}`,
      { skillId: manifest.id, defaultPolicy: manifest.defaultPolicy },
    );
  }

  if (registeredToolNames !== undefined) {
    const toolSet =
      registeredToolNames instanceof Set
        ? registeredToolNames
        : new Set(registeredToolNames);
    const missingTools = manifest.requiredTools.filter(
      (toolName) => !toolSet.has(toolName),
    );
    if (missingTools.length > 0) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Skill "${manifest.id}" 依赖的工具未在 ServerToolRegistry 注册: ${missingTools.join(', ')}`,
        { skillId: manifest.id, missingTools },
      );
    }
  }
}
