import 'reflect-metadata';
import assert from 'node:assert/strict';
import test, { describe, it, afterEach } from 'node:test';
import { createGuardrails, generateSecret, generateSync, generateURI } from 'otplib';
import {
  ComplianceTier,
  configToSettings,
  settingsToOverrides,
} from '@supertoolmarket/admin-common';
import {
  ComplianceService,
  parseTierFromEnv,
  resolveComplianceConfig,
  pickEffectiveEntry,
} from '../dist/auth/compliance.service.js';
import { encryptSecret, decryptSecret } from '../dist/auth/crypto.js';
import { verifyTotp } from '../dist/auth/totp.js';
import {
  LoginThrottleService,
  lockMinutesFor,
} from '../dist/auth/login-throttle.service.js';
import {
  resolveAdvancedSecurity,
  ADVANCED_SECURITY_MIN_OPERATORS,
  defaultAdvancedSecurity,
} from '../dist/auth/platform-settings.util.js';
import { setDeploymentModeCache } from '../dist/auth/deployment.config.js';
import { PlatformSettingsController } from '../dist/auth/platform-settings.controller.js';
import { SettingsService } from '../dist/auth/settings.service.js';
import { RateLimiterService } from '../dist/auth/rate-limiter.service.js';
import { AuthController } from '../dist/auth/auth.controller.js';

// ── 1. compliance-settings.spec ──
describe('compliance-settings (configToSettings & settingsToOverrides)', () => {
  it('Basic 预置抽取为默认开关', () => {
    const s = configToSettings(resolveComplianceConfig(ComplianceTier.BASIC));
    assert.deepEqual(s, {
      mfaRequired: false,
      elevationRequired: false,
      auditEnabled: true,
      auditRetentionDays: 365,
      accessTokenTtlMin: 30,
      idleTimeoutMin: 0,
      maxSessionsPerAccount: 0,
    });
  });

  it('Strict 预置：MFA/提权全开，保留 7 年', () => {
    const s = configToSettings(resolveComplianceConfig(ComplianceTier.STRICT));
    assert.equal(s.mfaRequired, true);
    assert.equal(s.elevationRequired, true);
    assert.equal(s.auditRetentionDays, 2555);
  });

  it('与预置一致 → 无 overrides（纯层级）', () => {
    const preset = configToSettings(resolveComplianceConfig(ComplianceTier.STANDARD));
    assert.equal(settingsToOverrides(ComplianceTier.STANDARD, preset), undefined);
  });

  it('仅改 MFA → 只产出 superAdmin 覆盖', () => {
    const base = configToSettings(resolveComplianceConfig(ComplianceTier.BASIC));
    const overrides = settingsToOverrides(ComplianceTier.BASIC, {
      ...base,
      mfaRequired: true,
    });
    assert.deepEqual(overrides, { superAdmin: { mfaRequired: true } });
  });

  it('round-trip：settings → overrides → config → settings 一致', () => {
    const custom = {
      mfaRequired: true,
      elevationRequired: false,
      auditEnabled: false,
      auditRetentionDays: 1000,
      accessTokenTtlMin: 20,
      idleTimeoutMin: 720,
      maxSessionsPerAccount: 3,
    };
    const overrides = settingsToOverrides(ComplianceTier.BASIC, custom);
    const back = configToSettings(resolveComplianceConfig(ComplianceTier.BASIC, overrides));
    assert.deepEqual(back, custom);
  });
});

// ── 2. compliance.service.spec ──
describe('compliance.service (parseTierFromEnv / resolveComplianceConfig / ComplianceService)', () => {
  const original = process.env.COMPLIANCE_TIER;
  afterEach(() => {
    if (original === undefined) delete process.env.COMPLIANCE_TIER;
    else process.env.COMPLIANCE_TIER = original;
  });

  it('识别三种合法层级并大小写不敏感，非法值回退 basic', () => {
    assert.equal(parseTierFromEnv('basic'), ComplianceTier.BASIC);
    assert.equal(parseTierFromEnv('standard'), ComplianceTier.STANDARD);
    assert.equal(parseTierFromEnv('strict'), ComplianceTier.STRICT);
    assert.equal(parseTierFromEnv('STANDARD'), ComplianceTier.STANDARD);
    assert.equal(parseTierFromEnv(undefined), ComplianceTier.BASIC);
    assert.equal(parseTierFromEnv(''), ComplianceTier.BASIC);
    assert.equal(parseTierFromEnv('gibberish'), ComplianceTier.BASIC);
  });

  it('Basic / Standard / Strict 层级语义与单调增强', () => {
    const basic = resolveComplianceConfig(ComplianceTier.BASIC);
    assert.equal(basic.superAdmin.elevationRequired, false);
    assert.equal(basic.superAdmin.permanentRoleAllowed, true);
    assert.equal(basic.data.readAuditEnabled, false);
    assert.equal(basic.audit.immutable, true);
    assert.equal(basic.audit.enabled, true);

    const standard = resolveComplianceConfig(ComplianceTier.STANDARD);
    assert.equal(standard.superAdmin.elevationRequired, true);
    assert.equal(standard.superAdmin.mfaRequired, true);
    assert.equal(standard.superAdmin.elevationMaxMinutes, 60);
    assert.equal(standard.crossTenant.notifyTenantAdmin, true);
    assert.equal(standard.data.readAuditEnabled, true);

    const strict = resolveComplianceConfig(ComplianceTier.STRICT);
    assert.equal(strict.superAdmin.permanentRoleAllowed, false);
    assert.equal(strict.crossTenant.approvalRequired, true);
    assert.equal(strict.data.fieldMaskingEnabled, true);
    assert.equal(strict.audit.retentionDays, 2555);

    assert.ok(basic.audit.retentionDays < standard.audit.retentionDays);
    assert.ok(standard.audit.retentionDays < strict.audit.retentionDays);
  });

  it('overrides 覆盖预置字段', () => {
    const cfg = resolveComplianceConfig(ComplianceTier.BASIC, {
      superAdmin: { mfaRequired: true },
    });
    assert.equal(cfg.superAdmin.mfaRequired, true);
    assert.equal(cfg.superAdmin.elevationRequired, false);
  });

  it('ComplianceService 环境变量加载验证', () => {
    delete process.env.COMPLIANCE_TIER;
    const svcBasic = new ComplianceService();
    assert.equal(svcBasic.getTier(), ComplianceTier.BASIC);
    assert.equal(svcBasic.requiresElevation(), false);
    assert.equal(svcBasic.permanentSuperAdminAllowed(), true);
    assert.equal(svcBasic.auditEnabled(), true);

    process.env.COMPLIANCE_TIER = 'standard';
    const svcStd = new ComplianceService();
    assert.equal(svcStd.getTier(), ComplianceTier.STANDARD);
    assert.equal(svcStd.requiresElevation(), true);

    process.env.COMPLIANCE_TIER = 'strict';
    const svcStrict = new ComplianceService();
    assert.equal(svcStrict.permanentSuperAdminAllowed(), false);
  });
});

// ── 3. compliance-self-service.spec ──
describe('pickEffectiveEntry（租户安全等级：平台统一 vs 租户独立）', () => {
  const platform = { tier: ComplianceTier.STANDARD };
  const tenantCfg = {
    tier: ComplianceTier.STRICT,
    overrides: { audit: { retentionDays: 90 } },
  };

  it('平台锁定（selfService=false）→ 一律平台默认，租户自有配置失效不删（inherited+locked）', () => {
    const r = pickEffectiveEntry({
      selfService: false,
      tenantEntry: tenantCfg,
      platformEntry: platform,
    });
    assert.equal(r.entry, platform);
    assert.equal(r.inherited, true);
    assert.equal(r.locked, true);
  });

  it('平台锁定 + 租户无配置 → 平台默认 inherited+locked', () => {
    const r = pickEffectiveEntry({ selfService: false, platformEntry: platform });
    assert.deepEqual(r, { entry: platform, inherited: true, locked: true });
  });

  it('租户独立开启 + 租户有配置 → 用租户配置', () => {
    const r = pickEffectiveEntry({
      selfService: true,
      tenantEntry: tenantCfg,
      platformEntry: platform,
    });
    assert.equal(r.entry, tenantCfg);
    assert.equal(r.inherited, false);
    assert.equal(r.locked, false);
  });

  it('租户独立开启 + 租户无配置 → 继承平台默认（inherited=true，locked=false）', () => {
    const r = pickEffectiveEntry({ selfService: true, platformEntry: platform });
    assert.equal(r.entry, platform);
    assert.equal(r.inherited, true);
    assert.equal(r.locked, false);
  });
});

// ── 4. mfa-totp.spec ──
describe('MFA TOTP & AES-256-GCM 加解密闭环', () => {
  it('生成密钥 → AES-256-GCM 加密解密 → 验证码生成与校验通过', () => {
    const secret = generateSecret();
    assert.ok(secret);
    const enc = encryptSecret(secret);
    assert.ok(enc.startsWith('gcm1:'));
    assert.notEqual(enc, secret);
    const dec = decryptSecret(enc);
    assert.equal(dec, secret);

    const token = generateSync({ secret: dec });
    assert.match(token, /^\d{6}$/);
    assert.equal(verifyTotp(token, dec), true);
  });

  it('错误验证码 → 校验失败', () => {
    const secret = generateSecret();
    const wrong = generateSync({ secret }) === '000000' ? '000001' : '000000';
    assert.equal(verifyTotp(wrong, secret), false);
  });

  it('generates a valid otpauth URI', () => {
    const secret = generateSecret();
    const uri = generateURI({ label: 'user@example.com', issuer: 'AdminTemplate', secret });
    assert.ok(uri.startsWith('otpauth://totp/'));
    assert.ok(uri.includes('secret='));
  });

  it('accepts existing 10-byte secrets within one adjacent period', (t) => {
    const epoch = 1_700_000_000;
    t.mock.method(Date, 'now', () => epoch * 1_000);
    const secret = 'JBSWY3DPEHPK3PXP';
    const guardrails = createGuardrails({ MIN_SECRET_BYTES: 10 });
    for (const seconds of [-60, -30, 0, 30, 60]) {
      const token = generateSync({ secret, epoch: epoch + seconds, guardrails });
      assert.equal(verifyTotp(token, secret), Math.abs(seconds) <= 30);
    }
  });
});

// ── 5. login-throttle.service.spec ──
describe('LoginThrottleService（5/10/20 次指数退避与锁定判断）', () => {
  it('lockMinutesFor：低于 5 次不锁定；≥5→15；≥10→30；≥20→60', () => {
    assert.equal(lockMinutesFor(0), null);
    assert.equal(lockMinutesFor(4), null);
    assert.equal(lockMinutesFor(5), 15);
    assert.equal(lockMinutesFor(10), 30);
    assert.equal(lockMinutesFor(20), 60);
    assert.equal(lockMinutesFor(100), 60);
  });

  it('hashKey：归一化（去空格 + 小写）后 sha256', () => {
    const svc = new LoginThrottleService();
    const a = svc.hashKey('Test@Demo.local');
    const b = svc.hashKey('  test@demo.LOCAL ');
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.ok(!a.includes('Test'));
  });

  it('assertNotLocked：窗口内 ≥5 次抛 RATE_LIMITED，过窗口放行', async () => {
    let calls = 0;
    const mockDb = {
      execute: async () => {
        calls += 1;
        return { rows: [] };
      },
    };
    const svc = new LoginThrottleService(mockDb);

    svc.failureStats = async () => ({ fails: 0, lastFailureAt: null });
    await svc.assertNotLocked('h', '1.2.3.4');

    svc.failureStats = async () => ({ fails: 4, lastFailureAt: new Date() });
    await svc.assertNotLocked('h');

    svc.failureStats = async () => ({ fails: 5, lastFailureAt: new Date() });
    await assert.rejects(
      () => svc.assertNotLocked('h'),
      (err) => err?.code === 'RATE_LIMITED',
    );

    const longAgo = new Date(Date.now() - 16 * 60_000);
    svc.failureStats = async () => ({ fails: 5, lastFailureAt: longAgo });
    await svc.assertNotLocked('h');

    await svc.recordFailure('h', '1.2.3.4', 'acct_1');
    await svc.recordSuccess('h', '1.2.3.4');
    assert.equal(calls, 3); // prune + insert failure + insert success
  });
});

// ── 6. platform-settings.util.spec ──
describe('resolveAdvancedSecurity（sudo 提权审批门控）', () => {
  const OFF = { ...defaultAdvancedSecurity };
  const ON = { sudoApprovalRequired: true };
  const MIN = ADVANCED_SECURITY_MIN_OPERATORS;

  it('关闭态 + 未传字段 → 保持关闭（运营不足也不拒绝）', () => {
    const r = resolveAdvancedSecurity({}, OFF, 1);
    assert.deepEqual(r, { ok: true, value: OFF });
  });

  it('开启 sudo 审批且运营 ≥2 → 允许', () => {
    const r = resolveAdvancedSecurity({ sudoApprovalRequired: true }, OFF, MIN);
    assert.deepEqual(r, { ok: true, value: ON });
  });

  it('开启 sudo 审批但运营不足 → 拒绝 sudo-need-admins', () => {
    const r = resolveAdvancedSecurity({ sudoApprovalRequired: true }, OFF, 1);
    assert.deepEqual(r, { ok: false, gate: 'sudo-need-admins', operatorCount: 1 });
  });

  it('已开启 → 关闭时不受运营数限制（运营不足也能关）', () => {
    const r = resolveAdvancedSecurity({ sudoApprovalRequired: false }, ON, 1);
    assert.deepEqual(r, { ok: true, value: OFF });
  });

  it('最低运营数常量为 2', () => {
    assert.equal(ADVANCED_SECURITY_MIN_OPERATORS, 2);
  });
});

describe('M4-01 安全与事务边界回归验证', () => {
  it('PlatformSettingsController.update：多租户非平台运营拒绝 & 全关登录方式拒绝', async () => {
    setDeploymentModeCache('multiTenant');
    const mockDb = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) };
    const ctrl = new PlatformSettingsController(mockDb);

    await assert.rejects(
      () =>
        ctrl.update(
          { accountId: 'acct_1', isPlatformOperator: false, tokenType: 'access' },
          { loginMethods: { phone: true, email: true, username: false } },
        ),
      (err) => err?.code === 'FORBIDDEN',
    );

    await assert.rejects(
      () =>
        ctrl.update(
          { accountId: 'acct_op', isPlatformOperator: true, tokenType: 'access' },
          { loginMethods: { phone: false, email: false, username: false } },
        ),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });

  it('RateLimiterService.unlock：同步清除内存并调用 LoginThrottleService.recordSuccess 重置 DB 窗口', async () => {
    const recorded = [];
    const mockThrottle = {
      hashKey: (v) => `hash_${v}`,
      recordSuccess: async (h, ip) => recorded.push({ h, ip }),
    };
    const limiter = new RateLimiterService(mockThrottle);
    for (let i = 0; i < 5; i++) limiter.recordFailure('userA');
    assert.throws(() => limiter.checkLimit('userA'));
    const existed = await limiter.unlock('userA');
    assert.equal(existed, true);
    assert.doesNotThrow(() => limiter.checkLimit('userA'));
    assert.deepEqual(recorded, [{ h: 'hash_userA', ip: null }]);
  });

  it('AuthController MFA 端点：拦截待改密账号 & 失败计数限流', async () => {
    let failCount = 0;
    const limiter = new RateLimiterService();
    const mockMfa = {
      setup: async () => ({ secret: 'S', otpauthUri: 'otpauth://', qrDataUrl: 'data:' }),
      enable: async () => {
        failCount += 1;
        throw new Error('验证码不正确');
      },
      disable: async () => ({ enabled: false }),
    };
    const mockAuth = { me: async () => ({ account: { displayName: 'Test' } }) };
    const ctrl = new AuthController(mockAuth, {}, mockMfa, limiter);

    await assert.rejects(
      () =>
        ctrl.mfaSetup({
          accountId: 'acct_reset',
          isPlatformOperator: false,
          passwordResetRequired: true,
          tokenType: 'access',
        }),
      (err) => err?.code === 'FORBIDDEN',
    );

    const userCtx = {
      accountId: 'acct_mfa_brute',
      isPlatformOperator: false,
      passwordResetRequired: false,
      tokenType: 'access',
    };
    const fakeReq = { ip: '127.0.0.1', socket: {} };
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => ctrl.mfaEnable(userCtx, { code: '000000' }, fakeReq), /验证码不正确/);
    }
    assert.equal(failCount, 5);
    await assert.rejects(
      () => ctrl.mfaEnable(userCtx, { code: '000000' }, fakeReq),
      (err) => err?.code === 'TOO_MANY_REQUESTS',
    );
  });

  it('ComplianceService.setPlatformConfig：未传 tenantSelfService 时保留现有 selfService 状态', async () => {
    const updatedSets = [];
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'cmpl_1' }],
          }),
        }),
      }),
      update: () => ({
        set: (vals) => {
          updatedSets.push(vals);
          return { where: async () => {} };
        },
      }),
    };
    const svc = new ComplianceService(mockDb);
    await svc.setPlatformConfig(ComplianceTier.STANDARD, undefined, false);
    assert.equal(svc.tenantSelfService(), false);
    await svc.setPlatformConfig(ComplianceTier.STRICT, undefined, undefined);
    assert.equal(svc.tenantSelfService(), false);
    assert.equal(updatedSets[1].tenantSelfService, false);
  });

  it('PlatformSettingsController.setOperator：禁止将停用/锁定账号授予平台运营身份', async () => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'acct_disabled', status: 'disabled', isPlatformOperator: false }],
          }),
        }),
      }),
    };
    const ctrl = new PlatformSettingsController({ transaction: (fn) => fn(tx) });
    await assert.rejects(
      () =>
        ctrl.setOperator(
          { accountId: 'op_1', isPlatformOperator: true },
          { accountId: 'acct_disabled', isOperator: true },
        ),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });

  it('PlatformSettingsController.restoreAccount：未软删账号禁止调用恢复', async () => {
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'acct_active', status: 'disabled', deletedAt: null }],
          }),
        }),
      }),
    };
    const ctrl = new PlatformSettingsController(mockDb);
    await assert.rejects(
      () => ctrl.restoreAccount({ accountId: 'op_1', isPlatformOperator: true }, 'acct_active'),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });

  it('PlatformSettingsController.purgeAccount：事务回滚前绝不提前踢出会话，仅在提交后广播踢出', async () => {
    const events = [];
    const fakeSessions = {
      revokeByAccountExcept: async () => {
        events.push('early_revoke');
      },
      publishKickedEvents: async (aid, ids) => {
        events.push(['publish', aid, ids]);
      },
    };
    const makeDb = (failDelete) => ({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'acct_target', displayName: 'Target', isPlatformOperator: false }],
          }),
        }),
      }),
      transaction: async (fn) => {
        let selIdx = 0;
        const tx = {
          select: () => ({
            from: () => ({
              where: async () => {
                selIdx += 1;
                if (selIdx === 1) return [{ id: 'sess_a' }, { id: 'sess_b' }];
                return [];
              },
            }),
          }),
          execute: async () => ({ rows: [{ exists: null }] }),
          delete: () => ({
            where: async () => {
              if (failDelete) throw new Error('FK_CONSTRAINT');
            },
          }),
        };
        return fn(tx);
      },
    });

    const failCtrl = new PlatformSettingsController(makeDb(true), undefined, fakeSessions);
    await assert.rejects(
      () => failCtrl.purgeAccount({ accountId: 'op_1', isPlatformOperator: true }, 'acct_target', 'true'),
      /FK_CONSTRAINT/,
    );
    assert.deepEqual(events, []);

    const okCtrl = new PlatformSettingsController(makeDb(false), undefined, fakeSessions);
    const res = await okCtrl.purgeAccount({ accountId: 'op_1', isPlatformOperator: true }, 'acct_target', 'true');
    assert.deepEqual(res, { id: 'acct_target', purged: true });
    assert.deepEqual(events, [['publish', 'acct_target', ['sess_a', 'sess_b']]]);
  });

  it('SettingsService.updateByPlatform：清空 logo 置 null 并重新激活 disabled 的既有管理员成员行', async () => {
    const patches = [];
    const membershipUpdates = [];
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 't1', name: 'T1', isSystem: false, logo: 'https://old.png' }],
          }),
        }),
      }),
      transaction: async (fn) => {
        let selectCount = 0;
        const tx = {
          update: () => ({
            set: (vals) => {
              if ('logo' in vals || 'name' in vals) {
                patches.push(vals);
                return { where: () => ({ returning: async () => [{ id: 't1', ...vals }] }) };
              }
              membershipUpdates.push(vals);
              return { where: async () => {} };
            },
          }),
          delete: () => ({ where: async () => {} }),
          select: () => ({
            from: () => ({
              where: (...args) => {
                selectCount += 1;
                if (selectCount === 1) {
                  return { limit: async () => [{ id: 'role_admin' }] };
                }
                if (selectCount === 2) {
                  return Promise.resolve([{ id: 'acc_1', displayName: 'Alice' }]);
                }
                return { limit: async () => [{ id: 'mem_disabled', status: 'disabled' }] };
              },
            }),
          }),
          insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }),
        };
        return fn(tx);
      },
    };
    const svc = new SettingsService(mockDb, {}, {});
    await svc.updateByPlatform('t1', { logo: '   ', adminAccountIds: ['acc_1'] });
    assert.equal(patches[0].logo, null);
    assert.equal(membershipUpdates.length, 1);
    assert.equal(membershipUpdates[0].status, 'active');
  });
});
