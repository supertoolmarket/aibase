import assert from 'node:assert/strict';
import {
  ComplianceTier,
  COMPLIANCE_PRESETS,
  configToSettings,
  settingsToOverrides,
} from '../../dist/compliance/index.js';

export async function runComplianceUnitTests() {
  console.log('[M0-UT] Running Compliance Unit Tests...');

  // 1. ComplianceTier Enum
  assert.equal(ComplianceTier.BASIC, 'basic');
  assert.equal(ComplianceTier.STANDARD, 'standard');
  assert.equal(ComplianceTier.STRICT, 'strict');

  // 2. COMPLIANCE_PRESETS completeness
  for (const tier of [ComplianceTier.BASIC, ComplianceTier.STANDARD, ComplianceTier.STRICT]) {
    const preset = COMPLIANCE_PRESETS[tier];
    assert.equal(preset.tier, tier);
    assert.equal(typeof preset.superAdmin.mfaRequired, 'boolean');
    assert.equal(typeof preset.superAdmin.elevationRequired, 'boolean');
    assert.equal(typeof preset.audit.enabled, 'boolean');
    assert.equal(typeof preset.audit.retentionDays, 'number');
    assert.equal(typeof preset.session.accessTokenTtlMin, 'number');
    assert.equal(typeof preset.session.idleTimeoutMin, 'number');
    assert.equal(typeof preset.session.maxSessionsPerAccount, 'number');
  }

  // 3. configToSettings
  const basicPreset = COMPLIANCE_PRESETS[ComplianceTier.BASIC];
  const settings = configToSettings(basicPreset);
  assert.equal(settings.mfaRequired, basicPreset.superAdmin.mfaRequired);
  assert.equal(settings.elevationRequired, basicPreset.superAdmin.elevationRequired);
  assert.equal(settings.auditEnabled, basicPreset.audit.enabled);
  assert.equal(settings.auditRetentionDays, basicPreset.audit.retentionDays);
  assert.equal(settings.accessTokenTtlMin, basicPreset.session.accessTokenTtlMin);
  assert.equal(settings.idleTimeoutMin, basicPreset.session.idleTimeoutMin);
  assert.equal(settings.maxSessionsPerAccount, basicPreset.session.maxSessionsPerAccount);

  // 4. settingsToOverrides - no diff returns undefined
  const noDiff = settingsToOverrides(ComplianceTier.BASIC, settings);
  assert.equal(noDiff, undefined);

  // 5. settingsToOverrides - full diffs across superAdmin, audit, session
  const fullDiff = settingsToOverrides(ComplianceTier.BASIC, {
    mfaRequired: !basicPreset.superAdmin.mfaRequired,
    elevationRequired: !basicPreset.superAdmin.elevationRequired,
    auditEnabled: !basicPreset.audit.enabled,
    auditRetentionDays: 999,
    accessTokenTtlMin: 120,
    idleTimeoutMin: 60,
    maxSessionsPerAccount: 5,
  });
  assert.ok(fullDiff);
  assert.deepEqual(fullDiff.superAdmin, {
    mfaRequired: !basicPreset.superAdmin.mfaRequired,
    elevationRequired: !basicPreset.superAdmin.elevationRequired,
  });
  assert.deepEqual(fullDiff.audit, {
    enabled: !basicPreset.audit.enabled,
    retentionDays: 999,
  });
  assert.deepEqual(fullDiff.session, {
    accessTokenTtlMin: 120,
    idleTimeoutMin: 60,
    maxSessionsPerAccount: 5,
  });

  // 6. settingsToOverrides - partial diffs with null / undefined optional session fields
  const partialDiff1 = settingsToOverrides(ComplianceTier.STANDARD, {
    ...configToSettings(COMPLIANCE_PRESETS[ComplianceTier.STANDARD]),
    mfaRequired: false,
    accessTokenTtlMin: undefined,
    idleTimeoutMin: null,
  });
  assert.deepEqual(partialDiff1, {
    superAdmin: { mfaRequired: false },
  });

  const partialDiff2 = settingsToOverrides(ComplianceTier.STANDARD, {
    ...configToSettings(COMPLIANCE_PRESETS[ComplianceTier.STANDARD]),
    auditRetentionDays: 180,
  });
  assert.deepEqual(partialDiff2, {
    audit: { retentionDays: 180 },
  });

  const partialDiff3 = settingsToOverrides(ComplianceTier.STANDARD, {
    ...configToSettings(COMPLIANCE_PRESETS[ComplianceTier.STANDARD]),
    maxSessionsPerAccount: 20,
  });
  assert.deepEqual(partialDiff3, {
    session: { maxSessionsPerAccount: 20 },
  });

  console.log('    ✓ Compliance unit tests passed');
}
