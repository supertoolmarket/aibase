import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlatformGuard } from '../dist/auth/platform.guard.js';
import { PlatformOperatorGuard } from '../dist/auth/platform-operator.guard.js';
import { PlatformSettingsController } from '../dist/auth/platform-settings.controller.js';
import { SettingsService } from '../dist/auth/settings.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';

function makeExecCtx(user) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  };
}

function makeMockDb(selectQueue = [], returningQueue = [], executeQueue = []) {
  let sIdx = 0;
  let rIdx = 0;
  let eIdx = 0;

  const nextSelect = () => selectQueue[sIdx++] ?? [];
  const nextReturning = () => returningQueue[rIdx++] ?? [];
  const nextExecute = () => executeQueue[eIdx++] ?? { rows: [] };

  const makeThenable = (fn) => {
    const obj = {
      where: () => obj,
      innerJoin: () => obj,
      leftJoin: () => obj,
      orderBy: () => obj,
      limit: () => Promise.resolve(fn()),
      then: (resolve, reject) => Promise.resolve(fn()).then(resolve, reject),
    };
    return obj;
  };

  const db = {
    select: () => ({
      from: () => makeThenable(nextSelect),
    }),
    insert: () => ({
      values: () => ({
        returning: () => Promise.resolve(nextReturning()),
        onConflictDoNothing: () => Promise.resolve(undefined),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: () => Promise.resolve(nextReturning()),
          then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
        }),
      }),
    }),
    delete: () => ({
      where: () => Promise.resolve(undefined),
    }),
    execute: () => Promise.resolve(nextExecute()),
    transaction: async (cb) => cb(db),
  };
  return db;
}

describe('M4-03 PlatformGuard & PlatformOperatorGuard', () => {
  it('PlatformOperatorGuard 仅放行活跃平台运营，拦截普通用户与待改密账号', async () => {
    const guard = new PlatformOperatorGuard();
    assert.equal(
      await guard.canActivate(makeExecCtx({ accountId: 'acct_op', isPlatformOperator: true })),
      true,
    );
    await assert.rejects(
      () => guard.canActivate(makeExecCtx({ accountId: 'acct_u', isPlatformOperator: false })),
      (err) => err?.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        guard.canActivate(
          makeExecCtx({ accountId: 'acct_op', isPlatformOperator: true, passwordResetRequired: true }),
        ),
      (err) => err?.code === 'FORBIDDEN',
    );
  });

  it('PlatformGuard 放行平台运营与系统租户成员，拦截业务租户成员', async () => {
    const db = makeMockDb([[{ id: 'tnt_sys' }], [{ id: 'tnt_sys' }]]);
    const guard = new PlatformGuard(db);

    assert.equal(
      await guard.canActivate(makeExecCtx({ accountId: 'acct_op', isPlatformOperator: true })),
      true,
    );
    assert.equal(
      await guard.canActivate(
        makeExecCtx({ accountId: 'acct_sys_mem', tenantId: 'tnt_sys', isPlatformOperator: false }),
      ),
      true,
    );
    await assert.rejects(
      () =>
        guard.canActivate(
          makeExecCtx({ accountId: 'acct_biz', tenantId: 'tnt_biz', isPlatformOperator: false }),
        ),
      (err) => err?.code === 'FORBIDDEN',
    );
  });
});

describe('M4-03 SettingsService 平台租户管理', () => {
  it('createByPlatform：slug 重复抛出 409 CONFLICT', async () => {
    const db = makeMockDb([[{ id: 'tnt_existing' }]]);
    const svc = new SettingsService(db, {}, {});
    await assert.rejects(
      () => svc.createByPlatform({ name: 'Dup', slug: 'dup' }),
      (err) => err?.code === 'CONFLICT',
    );
  });

  it('createByPlatform：新建租户自动同步合规快照，并支持指定初始管理员', async () => {
    let snapshottedTenantId = null;
    const compliance = {
      snapshotDefaultForTenant: async (tid) => {
        snapshottedTenantId = tid;
      },
    };
    const db = makeMockDb(
      [
        [], // dup check
        [], // adminRole check (not exists)
        [{ id: 'acct_1', displayName: 'Alice' }], // accRows
        [], // existing membership check
      ],
      [
        [{ id: 'tnt_new', name: 'Acme', slug: 'acme', region: 'cn', isSystem: false, status: 'active' }], // insert tenant
        [{ id: 'role_admin' }], // insert admin role
        [{ id: 'mem_1' }], // insert membership
      ],
      [
        { rows: [{ exists: null }] }, // to_regclass('admin_departments') -> null (org plugin disabled)
      ],
    );
    const svc = new SettingsService(db, {}, {}, compliance);
    const created = await svc.createByPlatform({
      name: 'Acme',
      slug: 'acme',
      adminAccountIds: ['acct_1'],
    });
    assert.equal(created.id, 'tnt_new');
    assert.equal(snapshottedTenantId, 'tnt_new');
  });

  it('updateByPlatform：系统租户不可停用', async () => {
    const db = makeMockDb([[{ id: 'tnt_sys', isSystem: true, status: 'active' }]]);
    const svc = new SettingsService(db, {}, {});
    await assert.rejects(
      () => svc.updateByPlatform('tnt_sys', { status: 'disabled' }),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });
});

describe('M4-03 PlatformSettingsController 运营官与全局账号治理', () => {
  const actor = { accountId: 'acct_op1', tenantId: 'tnt_sys', isPlatformOperator: true };

  it('setOperator：禁止移除最后 1 名平台运营', async () => {
    const db = makeMockDb([
      [{ id: 'acct_op1', displayName: 'Op1', isPlatformOperator: true }],
      [{ id: 'acct_op1' }], // only 1 active operator
    ]);
    const ctrl = new PlatformSettingsController(db);
    await assert.rejects(
      () => ctrl.setOperator(actor, { accountId: 'acct_op1', isOperator: false }),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });

  it('setOperator：开启 sudoApprovalRequired 时禁止将运营官减至 < 2 名', async () => {
    const db = makeMockDb([
      [{ id: 'acct_op2', displayName: 'Op2', isPlatformOperator: true }],
      [{ id: 'acct_op1' }, { id: 'acct_op2' }], // 2 operators, removing 1 leaves 1 < 2
      [{ id: 'tnt_sys', slug: 'platform', settings: { advancedSecurity: { sudoApprovalRequired: true } } }],
    ]);
    const ctrl = new PlatformSettingsController(db);
    await assert.rejects(
      () => ctrl.setOperator(actor, { accountId: 'acct_op2', isOperator: false }),
      (err) => err?.code === 'BAD_REQUEST',
    );
  });

  it('softDeleteAccount：禁止自删、禁止删平台运营，正常软删同步吊销全部会话', async () => {
    const dbSelf = makeMockDb([[{ id: 'acct_op1', isPlatformOperator: true }]]);
    const ctrlSelf = new PlatformSettingsController(dbSelf);
    await assert.rejects(
      () => ctrlSelf.softDeleteAccount(actor, 'acct_op1'),
      (err) => err?.code === 'BAD_REQUEST',
    );

    const dbOtherOp = makeMockDb([[{ id: 'acct_op2', isPlatformOperator: true }]]);
    const ctrlOtherOp = new PlatformSettingsController(dbOtherOp);
    await assert.rejects(
      () => ctrlOtherOp.softDeleteAccount(actor, 'acct_op2'),
      (err) => err?.code === 'BAD_REQUEST',
    );

    const revokedCalls = [];
    const sessions = {
      revokeByAccountExcept: async (accId, exceptId, reason) => {
        revokedCalls.push({ accId, exceptId, reason });
        return [];
      },
    };
    const dbNormal = makeMockDb([[{ id: 'acct_u1', isPlatformOperator: false }]]);
    const ctrlNormal = new PlatformSettingsController(dbNormal, undefined, sessions);
    const res = await ctrlNormal.softDeleteAccount(actor, 'acct_u1');
    assert.deepEqual(res, { id: 'acct_u1', deleted: true });
    assert.equal(revokedCalls.length, 1);
    assert.equal(revokedCalls[0].reason, 'account_deleted');
  });

  it('purgeAccount：存在活跃成员且未确认返回 409 CONFIRM_REQUIRED，confirm=true 后彻底删除', async () => {
    const dbWarn = makeMockDb([
      [{ id: 'acct_u1', displayName: 'User1', isPlatformOperator: false }],
      [{ tenantId: 'tnt_1', tenantName: 'Acme', nickname: 'Alice', status: 'active' }],
    ]);
    const ctrlWarn = new PlatformSettingsController(dbWarn);
    await assert.rejects(
      () => ctrlWarn.purgeAccount(actor, 'acct_u1'),
      (err) =>
        err?.code === 'CONFIRM_REQUIRED' &&
        err?.httpStatus === 409 &&
        Array.isArray(err?.extra?.warnings) &&
        err.extra.warnings.length === 1,
    );

    const dbForce = makeMockDb(
      [
        [{ id: 'acct_u1', displayName: 'User1', isPlatformOperator: false }],
        [{ id: 'mem_1' }],
      ],
      [],
      [{ rows: [{ exists: null }] }, { rows: [{ exists: null }] }, { rows: [{ exists: null }] }],
    );
    const ctrlForce = new PlatformSettingsController(dbForce);
    const res = await ctrlForce.purgeAccount(actor, 'acct_u1', 'true');
    assert.deepEqual(res, { id: 'acct_u1', purged: true });
  });
});

describe('M4-03 PermissionRegistry 平台运营权限点', () => {
  it('已内置注册 platform:tenants / platform:accounts / platform:settings 权限模块', () => {
    const reg = new PermissionRegistry();
    const mods = new Set(reg.getTree().map((g) => g.module));
    assert.ok(mods.has('platform:tenants'));
    assert.ok(mods.has('platform:accounts'));
    assert.ok(mods.has('platform:settings'));
  });
});
