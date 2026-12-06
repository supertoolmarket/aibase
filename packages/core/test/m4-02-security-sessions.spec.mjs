import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IS_BUSINESS_EXCEPTION } from '@stm/admin-common';
import { SessionAdminService } from '../dist/auth/session-admin.service.js';
import { SessionAdminController } from '../dist/auth/session-admin.controller.js';
import { PermissionService } from '../dist/auth/permission.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';

function makeFakeSession(overrides = {}) {
  return {
    id: 'sess-target-1',
    accountId: 'acc-user-1',
    currentTenantId: 'tenant-A',
    currentMemberId: 'mem-1',
    revokedAt: null,
    ...overrides,
  };
}

function makeFakeAuditSink() {
  const logs = [];
  return {
    logs,
    async logOperation(entry) {
      logs.push(entry);
    },
  };
}

describe('M4-02 SessionAdminService & PermissionService.getMyPermissions', () => {
  it('1. kick() 目标会话不存在时抛出 404 NOT_FOUND', async () => {
    const fakeSessionService = {
      async findByIdGlobal() {
        return null;
      },
      async revokeByAdmin() {
        throw new Error('should not call revokeByAdmin');
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, makeFakeAuditSink());
    await assert.rejects(
      () =>
        svc.kick(
          { accountId: 'op-1', sessionId: 'sess-self', tenantId: 'tenant-A', isPlatformOperator: true },
          'non-existent',
          'test',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'NOT_FOUND' && err.httpStatus === 404,
    );
  });

  it('2. kick() 不可踢出当前自身会话 (400 BAD_REQUEST)', async () => {
    const fakeSessionService = {
      async findByIdGlobal(id) {
        return makeFakeSession({ id });
      },
      async revokeByAdmin() {
        throw new Error('should not call revokeByAdmin');
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, makeFakeAuditSink());
    await assert.rejects(
      () =>
        svc.kick(
          { accountId: 'acc-user-1', sessionId: 'sess-self', tenantId: 'tenant-A', isPlatformOperator: false },
          'sess-self',
          'self',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'BAD_REQUEST' && err.httpStatus === 400,
    );
  });

  it('3. kick() 普通租户管理员不可跨租户踢出会话 (403 FORBIDDEN)', async () => {
    const fakeSessionService = {
      async findByIdGlobal() {
        return makeFakeSession({ id: 'sess-other-tenant', currentTenantId: 'tenant-B' });
      },
      async revokeByAdmin() {
        throw new Error('should not call revokeByAdmin');
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, makeFakeAuditSink());
    await assert.rejects(
      () =>
        svc.kick(
          { accountId: 'admin-A', sessionId: 'sess-admin-A', tenantId: 'tenant-A', isPlatformOperator: false },
          'sess-other-tenant',
          'cross tenant',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
  });

  it('4. kick() 平台运营官可跨租户强踢会话并写入 SESSION_KICKED 审计日志', async () => {
    const audit = makeFakeAuditSink();
    let revokeArgs = null;
    const fakeSessionService = {
      async findByIdGlobal(id) {
        return makeFakeSession({ id, accountId: 'acc-99', currentTenantId: 'tenant-B' });
      },
      async revokeByAdmin(id, reasonCode, actorAccountId) {
        revokeArgs = { id, reasonCode, actorAccountId };
        return makeFakeSession({ id, accountId: 'acc-99', currentTenantId: 'tenant-B', revokedAt: new Date() });
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, audit);
    const res = await svc.kick(
      { accountId: 'op-1', membershipId: 'mem-op-1', sessionId: 'sess-op', tenantId: 'tenant-A', isPlatformOperator: true },
      'sess-target-99',
      '异地风险强制下线',
    );
    assert.deepEqual(res, { ok: true });
    assert.deepEqual(revokeArgs, {
      id: 'sess-target-99',
      reasonCode: 'admin_kick',
      actorAccountId: 'op-1',
    });
    assert.equal(audit.logs.length, 1);
    assert.equal(audit.logs[0].action, 'SESSION_KICKED');
    assert.equal(audit.logs[0].targetId, 'sess-target-99');
    assert.equal(audit.logs[0].details.reason, '异地风险强制下线');
    assert.equal(audit.logs[0].details.kickedAccountId, 'acc-99');
  });

  it('5. kick() 目标会话已被吊销时幂等返回 { ok: true } 且不重复写审计', async () => {
    const audit = makeFakeAuditSink();
    const fakeSessionService = {
      async findByIdGlobal(id) {
        return makeFakeSession({ id, currentTenantId: 'tenant-A', revokedAt: new Date() });
      },
      async revokeByAdmin() {
        return null;
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, audit);
    const res = await svc.kick(
      { accountId: 'admin-A', sessionId: 'sess-admin-A', tenantId: 'tenant-A', isPlatformOperator: false },
      'sess-already-revoked',
      'repeat kick',
    );
    assert.deepEqual(res, { ok: true });
    assert.equal(audit.logs.length, 0);
  });

  it('6. list() 非平台运营且无租户上下文时拒绝越权查询 (403 FORBIDDEN)', async () => {
    const svc = new SessionAdminService({}, {}, makeFakeAuditSink());
    await assert.rejects(
      () => svc.list({ accountId: 'acc-1', isPlatformOperator: false }, {}),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
  });

  it('7. PermissionService.getMyPermissions() 普通成员仅返回已授权子集与自定义权限归组', async () => {
    const registry = new PermissionRegistry();
    registry.registerModule({
      module: 'member:fields',
      moduleName: '成员字段',
      permissions: [
        { code: 'menu:workbench', name: '工作台菜单' },
        { code: 'field:member:phone', name: '手机号字段' },
      ],
    });

    const svc = new PermissionService({}, undefined, registry);
    svc.getMemberPermissions = async () => ({
      roles: [{ id: 'r1', code: 'viewer', name: '审计员', isSystem: false }],
      permissions: ['menu:workbench', 'op:session:view', 'field:member:phone', 'custom:report:export'],
      isSuperAdmin: false,
    });

    const items = await svc.getMyPermissions('mem-1', 'tenant-1', false);
    const codes = items.map((i) => i.code);
    assert.ok(codes.includes('menu:workbench'));
    assert.ok(codes.includes('op:session:view'));
    assert.ok(codes.includes('field:member:phone'));
    assert.ok(codes.includes('custom:report:export'));
    assert.ok(!codes.includes('op:session:kick'), '未授予的强踢权限不得泄露');

    const menuItem = items.find((i) => i.code === 'menu:workbench');
    assert.equal(menuItem?.type, 'menu');
    const fieldItem = items.find((i) => i.code === 'field:member:phone');
    assert.equal(fieldItem?.type, 'field');
    const customItem = items.find((i) => i.code === 'custom:report:export');
    assert.equal(customItem?.module, 'custom');
    assert.equal(customItem?.type, 'operation');
  });

  it('8. PermissionService.getMyPermissions() 超级管理员 / 平台运营返回完整注册权限树', async () => {
    const registry = new PermissionRegistry();

    const svc = new PermissionService({}, undefined, registry);
    svc.getMemberPermissions = async () => ({
      roles: [{ id: 'r-sa', code: 'superadmin', name: '超级管理员', isSystem: true }],
      permissions: ['*'],
      isSuperAdmin: true,
    });

    const superItems = await svc.getMyPermissions('mem-sa', 'tenant-1', false);
    assert.ok(superItems.some((i) => i.code === 'op:session:view'));
    assert.ok(superItems.some((i) => i.code === 'op:session:kick'));
    assert.ok(superItems.some((i) => i.code === 'workbench:view'));

    // 无成员租户上下文但为平台运营官时同样返回完整平台权限树
    const platformItems = await svc.getMyPermissions(undefined, undefined, true);
    assert.equal(platformItems.length, superItems.length);

    // 既无成员身份又非平台运营官返回空列表
    const emptyItems = await svc.getMyPermissions(undefined, undefined, false);
    assert.deepEqual(emptyItems, []);

    // 平台运营官在未提权业务租户下 (nativeOnly: true) 仅返回当前租户原生角色持有的权限点与字段规则
    svc.getMemberPermissions = async () => ({
      roles: [{ id: 'role_platform_operator', code: 'platform_operator', name: '平台管理员', isSuperAdmin: true }],
      permissions: ['*'],
      isSuperAdmin: true,
      dataScope: 'all',
      fieldModes: { 'field:member:identifier': 'editable' },
      tenantRoles: [{ id: 'r_member', code: 'member', name: '普通成员', isSuperAdmin: false }],
      tenantPermissions: ['workbench:view', 'field:member:identifier'],
      tenantIsSuperAdmin: false,
      tenantDataScope: 'self',
      tenantFieldModes: { 'field:member:identifier': 'masked' },
    });
    const nativeItems = await svc.getMyPermissions('mem-op', 'tenant-biz', true, { nativeOnly: true });
    assert.deepEqual(
      nativeItems.map((i) => i.code).sort(),
      ['field:member:identifier', 'workbench:view'],
    );
    assert.equal(
      nativeItems.find((i) => i.code === 'field:member:identifier')?.fieldMode,
      'masked',
    );
    // 无成员归属且 nativeOnly 时返回空
    assert.deepEqual(await svc.getMyPermissions(undefined, 'tenant-biz', true, { nativeOnly: true }), []);
  });

  it('9. kick() 非平台运营且缺少 ctx.tenantId 时，即使目标 currentTenantId 也为空仍拒绝 (403 FORBIDDEN)', async () => {
    const fakeSessionService = {
      async findByIdGlobal() {
        return makeFakeSession({ id: 'sess-null-tenant', currentTenantId: null });
      },
      async revokeByAdmin() {
        throw new Error('should not call revokeByAdmin');
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, makeFakeAuditSink());
    await assert.rejects(
      () =>
        svc.kick(
          { accountId: 'admin-A', sessionId: 'sess-admin-A', tenantId: undefined, isPlatformOperator: false },
          'sess-null-tenant',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
  });

  it('10. revokeMine() 仅允许普通用户吊销本人非当前设备会话，拒绝他人或当前会话', async () => {
    const audit = makeFakeAuditSink();
    let revokeArgs = null;
    const fakeSessionService = {
      async findByIdGlobal(id) {
        if (id === 'sess-other-user') {
          return makeFakeSession({ id, accountId: 'acc-other' });
        }
        return makeFakeSession({ id, accountId: 'acc-me', currentTenantId: 'tenant-A' });
      },
      async revokeByAdmin(id, reasonCode, actorAccountId) {
        revokeArgs = { id, reasonCode, actorAccountId };
        return makeFakeSession({ id, accountId: 'acc-me', currentTenantId: 'tenant-A', revokedAt: new Date() });
      },
    };
    const svc = new SessionAdminService({}, fakeSessionService, audit);

    // 不可吊销他人会话
    await assert.rejects(
      () =>
        svc.revokeMine(
          { accountId: 'acc-me', sessionId: 'sess-current', tenantId: 'tenant-A', isPlatformOperator: false },
          'sess-other-user',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );

    // 不可吊销自身当前会话
    await assert.rejects(
      () =>
        svc.revokeMine(
          { accountId: 'acc-me', sessionId: 'sess-current', tenantId: 'tenant-A', isPlatformOperator: false },
          'sess-current',
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'BAD_REQUEST' && err.httpStatus === 400,
    );

    // 正常吊销本人其他设备
    const res = await svc.revokeMine(
      { accountId: 'acc-me', sessionId: 'sess-current', tenantId: 'tenant-A', isPlatformOperator: false },
      'sess-mobile',
      '不再使用的旧手机',
    );
    assert.deepEqual(res, { ok: true });
    assert.deepEqual(revokeArgs, {
      id: 'sess-mobile',
      reasonCode: 'self_revoke',
      actorAccountId: 'acc-me',
    });
    assert.equal(audit.logs.length, 1);
    assert.equal(audit.logs[0].action, 'SESSION_SELF_REVOKED');
    assert.equal(audit.logs[0].details.reason, '不再使用的旧手机');
  });

  it('11. SessionAdminController.revokeMine() 拦截待改密状态账号', () => {
    const ctrl = new SessionAdminController({ revokeMine: async () => ({ ok: true }) });
    assert.throws(
      () =>
        ctrl.revokeMine(
          { accountId: 'acc-1', passwordResetRequired: true, isPlatformOperator: false },
          'sess-other',
          {},
        ),
      (err) => err?.[IS_BUSINESS_EXCEPTION] === true && err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
  });
});
