/**
 * 合规「独立开关」适配层。
 * 设计依据：docs/v0.02/05-compliance-tiers.md §3 + 需求「打包批量设置 + 独立开关」。
 *
 * 前端只操作 4 个可读可写的开关 + 一个层级选择；
 * 后端负责：层级 = 批量预置（preset），开关 = 相对预置的差异（overrides）。
 */
import {
  ComplianceTier,
  type ComplianceConfig,
  type ComplianceOverrides,
} from './compliance.config.js';
import { COMPLIANCE_PRESETS } from './compliance-presets.js';

/** 租户/平台可独立开关的合规项（打平，便于前端渲染开关） */
export interface EditableComplianceSettings {
  /** 强制 MFA（TOTP 两步验证） */
  mfaRequired: boolean;
  /** 是否需要超管提权（Sudo） */
  elevationRequired: boolean;
  /** 是否启用审计日志 */
  auditEnabled: boolean;
  /** 审计保留天数 */
  auditRetentionDays: number;
  /** access token 有效期（分钟，0=回退 env） */
  accessTokenTtlMin?: number;
  /** 会话空闲超时（分钟，0=不限） */
  idleTimeoutMin?: number;
  /** 每账号最大并发会话数（0=不限） */
  maxSessionsPerAccount?: number;
}

/** 从完整配置抽取可编辑开关（供前端回显当前生效值） */
export function configToSettings(cfg: ComplianceConfig): EditableComplianceSettings {
  return {
    mfaRequired: cfg.superAdmin.mfaRequired,
    elevationRequired: cfg.superAdmin.elevationRequired,
    auditEnabled: cfg.audit.enabled,
    auditRetentionDays: cfg.audit.retentionDays,
    accessTokenTtlMin: cfg.session.accessTokenTtlMin,
    idleTimeoutMin: cfg.session.idleTimeoutMin,
    maxSessionsPerAccount: cfg.session.maxSessionsPerAccount,
  };
}

/**
 * 将「层级 + 开关」折算为相对预置的最小差异 overrides。
 * 与预置一致的字段不写入 overrides（层级变化时这些字段自动跟随新预置）。
 */
export function settingsToOverrides(
  tier: ComplianceTier,
  settings: EditableComplianceSettings,
): ComplianceOverrides | undefined {
  const preset = COMPLIANCE_PRESETS[tier];
  const superAdmin: Record<string, unknown> = {};
  const audit: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};

  if (settings.mfaRequired !== preset.superAdmin.mfaRequired)
    superAdmin.mfaRequired = settings.mfaRequired;
  if (settings.elevationRequired !== preset.superAdmin.elevationRequired)
    superAdmin.elevationRequired = settings.elevationRequired;
  if (settings.auditEnabled !== preset.audit.enabled) audit.enabled = settings.auditEnabled;
  if (settings.auditRetentionDays !== preset.audit.retentionDays)
    audit.retentionDays = settings.auditRetentionDays;
  if (settings.accessTokenTtlMin != null && settings.accessTokenTtlMin !== preset.session.accessTokenTtlMin)
    session.accessTokenTtlMin = settings.accessTokenTtlMin;
  if (settings.idleTimeoutMin != null && settings.idleTimeoutMin !== preset.session.idleTimeoutMin)
    session.idleTimeoutMin = settings.idleTimeoutMin;
  if (settings.maxSessionsPerAccount != null && settings.maxSessionsPerAccount !== preset.session.maxSessionsPerAccount)
    session.maxSessionsPerAccount = settings.maxSessionsPerAccount;

  const overrides: ComplianceOverrides = {};
  if (Object.keys(superAdmin).length) overrides.superAdmin = superAdmin;
  if (Object.keys(audit).length) overrides.audit = audit;
  if (Object.keys(session).length) overrides.session = session;
  return Object.keys(overrides).length ? overrides : undefined;
}
