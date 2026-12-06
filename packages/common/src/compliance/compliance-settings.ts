import {
  ComplianceTier,
  type ComplianceConfig,
  type ComplianceOverrides,
} from './compliance.config.js';
import { COMPLIANCE_PRESETS } from './compliance-presets.js';

export interface EditableComplianceSettings {
  mfaRequired: boolean;
  elevationRequired: boolean;
  auditEnabled: boolean;
  auditRetentionDays: number;
  accessTokenTtlMin?: number;
  idleTimeoutMin?: number;
  maxSessionsPerAccount?: number;
}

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
