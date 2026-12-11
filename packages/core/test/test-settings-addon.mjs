import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { ComplianceService } from '../dist/auth/compliance.service.js';
import { SetupService } from '../dist/auth/setup.service.js';
import { SudoService } from '../dist/auth/sudo.service.js';
import { MenuLayoutService } from '../dist/auth/menu-layout.service.js';
import { PlatformSettingsController } from '../dist/auth/platform-settings.controller.js';
import { SettingsService } from '../dist/auth/settings.service.js';
import { readLoginMethods } from '../dist/auth/platform-settings.util.js';
import { setDeploymentModeCache } from '../dist/auth/deployment.config.js';

function createChain(result) {
  const p = Promise.resolve(result);
  const chain = {
    from: () => chain,
    where: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    limit: () => chain,
    offset: () => chain,
    orderBy: () => chain,
    returning: () => chain,
    onConflictDoNothing: () => chain,
    for: () => chain,
    then: p.then.bind(p),
    catch: p.catch.bind(p),
    finally: p.finally.bind(p),
  };
  return chain;
}

function createMockDb(handlers = {}) {
  const db = {
    select: (fields) => createChain(handlers.select ? handlers.select(fields) : []),
    insert: (table) => ({
      values: (val) => createChain(handlers.insert ? handlers.insert(table, val) : [val]),
    }),
    update: (table) => ({
      set: (val) => createChain(handlers.update ? handlers.update(table, val) : [val]),
    }),
    delete: (table) => createChain(handlers.delete ? handlers.delete(table) : []),
    execute: async (sql) => handlers.execute ? handlers.execute(sql) : { rows: [] },
    transaction: async (cb) => cb(db),
  };
  return db;
}

console.log('--- Testing ComplianceService Edge Branches ---');
{
  // 1. Without db
  const compNoDb = new ComplianceService(undefined);
  await compNoDb.reload();
  await assert.rejects(() => compNoDb.setPlatformConfig('strict'), /数据库未就绪/);
  await assert.rejects(() => compNoDb.setTenantConfig('t1', 'strict'), /数据库未就绪/);

  // 2. reload error catch
  const dbThrowReload = createMockDb({
    select: () => {
      throw new Error('RELOAD_FAIL');
    },
  });
  const compReloadError = new ComplianceService(dbThrowReload);
  await compReloadError.reload(); // logs warning, does not throw

  // 3. setPlatformConfig insert branch (existing is null)
  const dbInsertPlatform = createMockDb({
    select: () => [], // no existing
    insert: (t, v) => [v],
  });
  const compInsert = new ComplianceService(dbInsertPlatform);
  await compInsert.setPlatformConfig('strict', { session: { accessTokenTtlMin: 15 } }, false);
  await compInsert.setPlatformConfig('strict', null, false);
  assert.equal(compInsert.tenantSelfService(), false);

  // 4. getTenantEntry with cache vs without cache
  assert.equal(compInsert.getTenantEntry('t_uncached').inherited, true);

  // reload with both platform row and tenant row
  const dbReloadMulti = createMockDb({
    select: () => [
      { tenantId: null, tier: 'strict', overrides: null, tenantSelfService: true },
      { tenantId: 't1', tier: 'basic', overrides: null },
    ],
  });
  const compReloadMulti = new ComplianceService(dbReloadMulti);
  await compReloadMulti.reload();
  assert.equal(compReloadMulti.getTier('t1'), 'basic');
  assert.equal(compReloadMulti.getTenantEntry('t1').inherited, false);

  // snapshotDefaultForTenant without db
  await compNoDb.snapshotDefaultForTenant('t_none');

  // setTenantConfig insert branch (existing is null)
  let existingTenantRow = null;
  const dbTenantComp = createMockDb({
    select: () => (existingTenantRow ? [existingTenantRow] : []),
    insert: (t, v) => [v],
    update: (t, v) => [v],
  });
  const compTenant = new ComplianceService(dbTenantComp);
  await compTenant.setTenantConfig('t1', 'strict', { session: { accessTokenTtlMin: 20 } });
  assert.equal(compTenant.getTier('t1'), 'strict');

  // setTenantConfig update branch (existing is not null)
  existingTenantRow = { id: 'cfg_1' };
  await compTenant.setTenantConfig('t1', 'basic');
  assert.equal(compTenant.getTier('t1'), 'basic');

  // snapshotDefaultForTenant
  await compTenant.snapshotDefaultForTenant('t_new');
  // calling again when tenantId already in cache returns early
  await compTenant.snapshotDefaultForTenant('t_new');

  // getStorageDownloadRateLimit
  assert.equal(await compNoDb.getStorageDownloadRateLimit(), 30);
  assert.equal(await compTenant.getStorageDownloadRateLimit(), 30);

  console.log('✓ ComplianceService edge branches passed');
}

console.log('--- Testing SetupService Edge Branches ---');
{
  const origDbUrl = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5433/mydb';
    const mockDb = createMockDb({
      select: () => [{ slug: 'system', isSystem: true, settings: { setupCompleted: false } }],
      execute: async () => ({ rows: [{ alive: 1, count: 5, exists: false }] }),
    });
    const setup = new SetupService(mockDb);
    const st = await setup.getDbStatus();
    assert.equal(st.info.port, '5433');
    assert.equal(st.tablesCreated, false);

    // database url invalid
    process.env.DATABASE_URL = 'invalid_url';
    const st2 = await setup.getDbStatus();
    assert.ok(st2.ok);

    // database url empty
    process.env.DATABASE_URL = '';
    const st3 = await setup.getDbStatus();
    assert.ok(st3.ok);

    // run validation branches
    await assert.rejects(() => setup.run({ mode: 'invalidMode' }), /部署模式不正确/);
    await assert.rejects(() => setup.run({ mode: 'multiTenant', admin: { identifier: '' } }), /请填写初始管理员登录标识/);
    await assert.rejects(() => setup.run({ mode: 'multiTenant', admin: { identifier: '13800000000', password: 'short' } }), /管理员密码至少 8 位/);
    await assert.rejects(() => setup.run({ mode: 'multiTenant', admin: { identifier: '138', password: 'Password123' } }), /手机号格式不正确/);
    await assert.rejects(() => setup.run({ mode: 'multiTenant', admin: { identifier: 'bad@email', password: 'Password123' } }), /邮箱格式不正确/);

    // multiTenant with initialTenant validation branches
    await assert.rejects(() => setup.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123' },
      initialTenant: {
        tenantName: 'Tenant A',
        admin: { identifier: '13800000001', password: 'short' },
      },
    }), /业务租户管理员密码至少 8 位/);

    await assert.rejects(() => setup.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123' },
      initialTenant: {
        tenantName: 'Tenant A',
        admin: { identifier: '138', password: 'Password123' },
      },
    }), /业务租户管理员[：:]?手机号格式不正确/);

    await assert.rejects(() => setup.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123' },
      initialTenant: {
        tenantName: 'Tenant A',
        admin: { identifier: 'bad@email', password: 'Password123' },
      },
    }), /业务租户管理员[：:]?邮箱格式不正确/);

    // Duplicate admin identifier
    const dbDup = createMockDb({
      select: () => [{ id: 'ident1' }],
    });
    const setupDup = new SetupService(dbDup);
    await assert.rejects(() => setupDup.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123' },
    }), /该登录标识已被占用/);

    // testDbConnection missing connStr
    await assert.rejects(() => setup.testDbConnection({}), /未提供数据库连接参数/);

    // testDbConnection with mock pg.Client
    const origPgClient = pg.Client;
    try {
      let mockClientRows = [{ exists: true }];
      pg.Client = class MockClient {
        async connect() {}
        async query(sql) {
          if (sql.includes('admin_tenants')) return { rows: mockClientRows };
          if (sql.includes('count(*)')) return { rows: [{ count: 12 }] };
          return { rows: [] };
        }
        async end() {}
      };

      const res1 = await setup.testDbConnection({ host: '127.0.0.1', username: 'postgres', password: 'pw', database: 'aibase' });
      assert.equal(res1.hasTables, true);
      assert.equal(res1.tableCount, 12);

      mockClientRows = [{ exists: false }];
      const res2 = await setup.testDbConnection({ host: '127.0.0.1', username: 'postgres', password: 'pw', database: 'aibase' });
      assert.equal(res2.hasTables, false);

      // client connect error
      pg.Client = class FailingClient {
        async connect() { throw new Error('CONN_FAILED'); }
        async end() {}
      };
      await assert.rejects(() => setup.testDbConnection({ host: '127.0.0.1', username: 'postgres', password: 'pw', database: 'aibase' }), /数据库连接未通过|无法连接到数据库/);
    } finally {
      pg.Client = origPgClient;
    }

    // initDbTables missing connStr
    await assert.rejects(() => setup.initDbTables({}), /未提供数据库连接参数/);

    // initDbTables with mock pg.Pool
    const origPgPool = pg.Pool;
    try {
      let adminExistInInit = true;
      pg.Pool = class MockPool {
        async query(sql) {
          const text = typeof sql === 'string' ? sql : (sql?.text || '');
          if (text.includes('admin_tenants')) return { rows: [{ exists: adminExistInInit }] };
          if (text.includes('count(*)')) return { rows: [{ count: 10 }] };
          return { rows: [] };
        }
        async connect() {
          return {
            query: async () => ({ rows: [] }),
            release: () => {},
          };
        }
        async end() {}
      };

      // when tables exist and confirmOverwrite is false
      const initResNeedConfirm = await setup.initDbTables({ host: '127.0.0.1', username: 'postgres', password: 'postgres', database: 'aibase' });
      assert.equal(initResNeedConfirm.needConfirm, true);

      // when tables exist and confirmOverwrite is true
      const initResOverwrite = await setup.initDbTables({ host: '127.0.0.1', username: 'postgres', password: 'postgres', database: 'aibase', confirmOverwrite: true });
      assert.equal(initResOverwrite.ok, true);

      // with pluginSchemas
      setup['pluginSchemas'] = [
        {
          pluginName: 'p_test',
          schemaSql: 'SELECT 1;',
        },
      ];
      const initResPlugin = await setup.initDbTables({ host: '127.0.0.1', username: 'postgres', password: 'postgres', database: 'aibase', confirmOverwrite: true });
      assert.equal(initResPlugin.ok, true);

      // query failure throws BusinessException
      pg.Pool = class FailingPool {
        async query() { throw new Error('INIT_FAIL'); }
        async end() {}
      };
      await assert.rejects(() => setup.initDbTables({ host: '127.0.0.1', username: 'postgres', password: 'postgres', database: 'aibase' }), /数据表初始化失败/);
    } finally {
      pg.Pool = origPgPool;
    }
  } finally {
    process.env.DATABASE_URL = origDbUrl;
  }
  console.log('✓ SetupService edge branches passed');
}

console.log('--- Testing SudoService Edge Branches ---');
{
  const mockDb = createMockDb({
    select: () => [], // no active session
  });
  const mockCompliance = {
    getConfig: () => ({ superAdmin: { elevationMaxMinutes: 30 } }),
  };

  const mockDirectChannel = {
    send: async () => {},
  };
  const mockDirectApproval = {
    launchSudoApproval: async () => {
      const err = new Error('DEF_NOT_FOUND');
      err.errorCode = 'APPROVAL_DEF_NOT_FOUND';
      throw err;
    },
  };

  const sudoService = new SudoService(mockDb, mockCompliance, undefined, undefined, mockDirectChannel, mockDirectApproval);

  // findActive without tenantId (isNull(tenantId))
  const act = await sudoService.getActiveSession('a1', null);
  assert.equal(act, null);

  // activate without tenantId and without actorIp
  const resAct = await sudoService.activate({ accountId: 'a1', tenantId: null }, 'Long enough reason for elevation');
  assert.equal(resAct.pending, false);

  // submitApprovalRequest when platformTenantId missing
  let reqCount = 0;
  const dbNoPlatform = createMockDb({
    select: () => {
      reqCount++;
      if (reqCount === 1) return []; // no active session
      if (reqCount === 2) return [{ slug: 'system', isSystem: true, settings: { advancedSecurity: { sudoApprovalRequired: true } } }]; // settings
      if (reqCount === 3) return []; // sudoRequests (no duplicate)
      return [{ slug: 'other', isSystem: false }]; // resolvePlatformTenantId (no platform tenant)
    },
  });
  const sudoNoPlatform = new SudoService(dbNoPlatform, mockCompliance);
  await assert.rejects(
    () => sudoNoPlatform.activate({ accountId: 'a1', tenantId: 't1' }, 'Valid reason for elevation here'),
    /平台租户未初始化，无法发起提权审批/,
  );

  // submitApprovalRequest with launchSudoApproval throwing APPROVAL_DEF_NOT_FOUND (downgrade branch)
  let flowReqCount = 0;
  const dbFlow = createMockDb({
    select: () => {
      flowReqCount++;
      if (flowReqCount === 1) return []; // no active session
      if (flowReqCount === 2) return [{ slug: 'system', isSystem: true, settings: { advancedSecurity: { sudoApprovalRequired: true } } }]; // settings
      if (flowReqCount === 3) return []; // sudoRequests
      if (flowReqCount === 4) return [{ id: 't_sys', slug: 'system', isSystem: true }]; // platformTenantId
      return [{ id: 'm_sys' }]; // platformMembership
    },
    insert: (t, v) => [v],
  });
  const sudoFlow = new SudoService(dbFlow, mockCompliance, undefined, undefined, mockDirectChannel, mockDirectApproval);
  const flowRes = await sudoFlow.activate({ accountId: 'a1', tenantId: 't1' }, 'Valid reason for elevation here');
  assert.equal(flowRes.pending, true);

  console.log('✓ SudoService edge branches passed');
}

console.log('--- Testing MenuLayoutService Edge Branches ---');
{
  const mockDb = createMockDb({
    select: () => [{ overrides: [], disabledCodes: [] }],
    delete: () => [],
    insert: (t, v) => [v],
  });
  const menuService = new MenuLayoutService(mockDb);

  // saveLayout with items: null (triggers non-array check)
  const l1 = await menuService.saveLayout('t1', null);
  assert.ok(l1);

  // saveLayout with duplicate menuCode & empty menuCode & NaN sortOrder
  const l2 = await menuService.saveLayout('t1', {
    items: [
      { menuCode: '' },
      { menuCode: 'menu1', sortOrder: NaN, parentCode: '  ', groupCode: '  ' },
      { menuCode: 'menu1' }, // duplicate
    ],
  }, 'm_actor');
  assert.ok(l2);

  console.log('✓ MenuLayoutService edge branches passed');
}

console.log('--- Testing PlatformSettingsController & SettingsService Edge Branches ---');
{
  const mockDb = createMockDb({
    select: () => [
      {
        id: 'sys1',
        isSystem: true,
        slug: 'system',
        settings: { deploymentMode: 'singleTenant', downloadRateLimitPerMinute: 60 },
      },
    ],
    insert: (t, v) => [v],
    update: (t, v) => [v],
  });

  const ctrl = new PlatformSettingsController(mockDb);

  // upgradeToMultiTenant phone validation
  setDeploymentModeCache('singleTenant');
  try {
    await assert.rejects(
      () => ctrl.upgradeToMultiTenant({ isPlatformOperator: true }, { operatorIdentifier: '138', operatorPassword: 'Password123' }),
      /手机号格式不正确/,
    );
    await assert.rejects(
      () => ctrl.upgradeToMultiTenant({ isPlatformOperator: true }, { operatorIdentifier: 'bad@email', operatorPassword: 'Password123' }),
      /邮箱格式不正确/,
    );

    // duplicate identity
    const dbDup = createMockDb({
      select: (f) => [
        { id: 'ident1', isSystem: true, slug: 'system', settings: { deploymentMode: 'singleTenant' } },
      ],
    });
    const ctrlDup = new PlatformSettingsController(dbDup);
    await assert.rejects(
      () => ctrlDup.upgradeToMultiTenant({ isPlatformOperator: true }, { operatorIdentifier: '13800000000', operatorPassword: 'Password123' }),
      /该登录标识已被其他账号使用/,
    );

    // system tenant not found
    let sysCall = 0;
    const dbNoSys = createMockDb({
      select: () => {
        sysCall++;
        if (sysCall === 1) return [{ settings: { deploymentMode: 'singleTenant' } }];
        return [];
      },
    });
    const ctrlNoSys = new PlatformSettingsController(dbNoSys);
    await assert.rejects(
      () => ctrlNoSys.upgradeToMultiTenant({ isPlatformOperator: true }, { operatorIdentifier: '13800000000', operatorPassword: 'Password123' }),
      /系统租户不存在/,
    );
  } finally {
    setDeploymentModeCache('multiTenant');
  }

  // deploymentMode is multiTenant (already upgraded): persisted mode is authoritative
  const multiCtrl = new PlatformSettingsController(createMockDb({select:()=>[{id:'sys',slug:'platform',settings:{deploymentMode:'multiTenant'}}]}));
  await assert.rejects(
    () => multiCtrl.upgradeToMultiTenant({ isPlatformOperator: true }, { operatorIdentifier: '13800000000', operatorPassword: 'Password123' }),
    /当前已是多租户部署模式，无需升级/,
  );

  // SettingsService operator lacking member check
  const dbNoMem = createMockDb({ select: () => [] });
  const mockPermService = {
    getMemberPermissions: async () => ({ isSuperAdmin: false, permissions: [] }),
  };
  const mockPool = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }) };
  const settingsService = new SettingsService(dbNoMem, mockPool, mockPermService);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(() => settingsService.getSettings('t1'), /操作人未绑定当前租户有效成员身份/);
  });

  // Operator lacking permissions
  const dbMemFound = createMockDb({ select: () => [{ id: 'm1', status: 'active' }] });
  const settingsNoPerm = new SettingsService(dbMemFound, mockPool, mockPermService);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(() => settingsNoPerm.getSettings('t1'), /权限不足/);
  });

  // SettingsService updateSettings passwordMinLength < 8
  const dbSettings = createMockDb({
    select: () => [{ id: 'm1', status: 'active' }],
  });
  const mockPermManage = {
    getMemberPermissions: async () => ({ isSuperAdmin: true, permissions: ['sys:tenant:manage'] }),
  };
  const settingsSvc = new SettingsService(dbSettings, mockPool, mockPermManage);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    await assert.rejects(
      () => settingsSvc.updateSettings('t1', { securityPolicy: { passwordMinLength: 6 } }),
      /密码最小长度不可低于平台基线 8 位/,
    );
  });

  // getWithDetails when tenant has no admin roles
  let roleQueryCall = 0;
  const dbNoRoles = createMockDb({
    select: () => {
      roleQueryCall++;
      if (roleQueryCall === 1) return [{ id: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn', settings: {} }];
      return []; // roles empty
    },
  });
  const settingsNoRoles = new SettingsService(dbNoRoles, mockPool, mockPermManage);
  const detailNoRoles = await settingsNoRoles.getWithDetails('t1');
  assert.equal(detailNoRoles.admins.length, 0);

  // readLoginMethods when system tenant has no settings (raw null)
  const dbNoSysTenant = createMockDb({ select: () => [] });
  const rawMethods = await readLoginMethods(dbNoSysTenant);
  assert.equal(rawMethods.phone, true);

  // PlatformSettingsController updateLoginMethods with sys.settings null
  const dbSysNullSettings = createMockDb({
    select: () => [{ id: 'sys1', isSystem: true, slug: 'system', settings: null }],
    update: (t, v) => [v],
  });
  const mockAudit = { logOperation: async () => {} };
  const ctrlSettings = new PlatformSettingsController(dbSysNullSettings, mockAudit);
  await ctrlSettings.update({ accountId: 'a1', isPlatformOperator: true, tenantId: null }, { loginMethods: { phone: true, email: false, username: false } });

  // upgradeToMultiTenant: identity duplicate & opRole existing in db & user.tenantId undefined
  setDeploymentModeCache('singleTenant');
  let upgradeCall = 0;
  const dbUpgradeEdge = createMockDb({
    select: () => {
      upgradeCall++;
      if (upgradeCall === 1) return [{ slug: 'system', isSystem: true, settings: { deploymentMode: 'singleTenant' } }];
      if (upgradeCall === 2) return [{ id: 'sys1', slug: 'system', isSystem: true }];
      if (upgradeCall === 3) return [{ id: 'sys1', settings:{deploymentMode:'singleTenant'} }]; // locked tenant
      if (upgradeCall === 4) return [{ id: 'ident_dup' }]; // dup identity!
      return [];
    },
  });
  const ctrlUpgradeDup = new PlatformSettingsController(dbUpgradeEdge, mockAudit);
  await assert.rejects(
    () => ctrlUpgradeDup.upgradeToMultiTenant({ accountId: 'a1' }, { operatorIdentifier: '13800000000', operatorPassword: 'Password123' }),
    /该登录标识已被其他账号使用/,
  );

  // upgradeToMultiTenant with existing opRole
  setDeploymentModeCache('singleTenant');
  let upgradeCall2 = 0;
  const dbUpgradeRoleExists = createMockDb({
    select: () => {
      upgradeCall2++;
      if (upgradeCall2 === 1) return [{ slug: 'system', isSystem: true, settings: { deploymentMode: 'singleTenant' } }];
      if (upgradeCall2 === 2) return [{ id: 'sys1', slug: 'system', isSystem: true }];
      if (upgradeCall2 === 3) return [{id:'sys1',settings:{deploymentMode:'singleTenant'}}]; // locked tenant
      if (upgradeCall2 === 4) return []; // no dup
      if (upgradeCall2 === 5) return [{ id: 'role_op_existing' }]; // opRole exists!
      return [];
    },
    insert: (t, v) => [{ id: 'new_id', ...v }],
    update: (t, v) => [{ id: 'new_id', ...v }],
  });
  const ctrlUpgradeRoleExists = new PlatformSettingsController(dbUpgradeRoleExists, mockAudit);
  const upgradeRes = await ctrlUpgradeRoleExists.upgradeToMultiTenant(
    { accountId: 'a1', tenantId: undefined },
    { operatorIdentifier: '13800000000', operatorPassword: 'Password123' },
  );
  assert.equal(upgradeRes.upgraded, true);

  // listOperators edge branches: opRows empty, sys is null, multiple identities
  const dbOpRowsEmpty = createMockDb({
    select: () => [],
  });
  const ctrlOpEmpty = new PlatformSettingsController(dbOpRowsEmpty, mockAudit);
  const emptyOps = await ctrlOpEmpty.listOperators();
  assert.equal(emptyOps.length, 0);

  // listOperators sys null and multiple identities (one primary)
  let opQueryCall = 0;
  const dbOpSysNull = createMockDb({
    select: () => {
      opQueryCall++;
      if (opQueryCall === 1) return []; // sys is null
      if (opQueryCall === 2) return [{ accountId: 'a1', displayName: 'Admin', primaryIdentityId: 'i_prim' }];
      if (opQueryCall === 3) {
        return [
          { id: 'i1', accountId: 'a1', value: '13800000000', isPrimary: false },
          { id: 'i_prim', accountId: 'a1', value: '13800000001', isPrimary: true },
        ];
      }
      return [];
    },
  });
  const ctrlOpSysNull = new PlatformSettingsController(dbOpSysNull, mockAudit);
  const opsList = await ctrlOpSysNull.listOperators();
  assert.equal(opsList.length, 1);

  // SettingsService getSettings & updateSettings when t.settings is null
  let setQueryCall = 0;
  const dbTenantNullSettings = createMockDb({
    select: () => {
      setQueryCall++;
      if (setQueryCall === 1) return [{ id: 'm1', status: 'active' }];
      return [{ id: 't1', name: 'Tenant 1', slug: 't1', settings: null }];
    },
    update: (t, v) => [v],
  });
  const settingsSvcNull = new SettingsService(dbTenantNullSettings, mockPool, mockPermManage);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    const s = await settingsSvcNull.getSettings('t1');
    assert.equal(s.securityPolicy.policyVersion, 1);
  });

  // SetupService URL without port (defaults to 5432)
  const complianceSvc = new ComplianceService(undefined);
  const origDbUrl = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost/testdb';
    const dbSetupNotCompleted = createMockDb({
      select: () => [{ slug: 'system', isSystem: true, settings: { setupCompleted: false } }],
      execute: async () => ({ rows: [{ alive: 1, count: 5, exists: true }] }),
    });
    const setupSvc = new SetupService(dbSetupNotCompleted, complianceSvc);
    const statusRes = await setupSvc.getDbStatus();
    assert.equal(statusRes.info.port, '5432');
  } finally {
    process.env.DATABASE_URL = origDbUrl;
  }

  // SetupService run with mode: 'singleTenant'
  let setupCallCount = 0;
  const dbSetupRun = createMockDb({
    select: () => {
      setupCallCount++;
      return []; // no dup
    },
    insert: (t, v) => [{ id: 'id1', ...v }],
    update: (t, v) => [{ id: 'id1', ...v }],
  });
  const setupRunSvc = new SetupService(dbSetupRun, complianceSvc);
  const runSingle = await setupRunSvc.run({
    mode: 'singleTenant',
    admin: { identifier: '13800000000', password: 'Password123' },
  });
  assert.equal(runSingle.mode, 'singleTenant');

  // SetupService run with hasInitialTenant and email
  let setupMultiCount = 0;
  const dbSetupMulti = createMockDb({
    select: () => {
      setupMultiCount++;
      return []; // no dup
    },
    insert: (t, v) => [{ id: 'id1', ...v }],
    update: (t, v) => [{ id: 'id1', ...v }],
  });
  const setupMultiSvc = new SetupService(dbSetupMulti, complianceSvc);
  const runMulti = await setupMultiSvc.run({
    mode: 'multiTenant',
    admin: { identifier: '13800000000', password: 'Password123' },
    initialTenant: {
      tenantName: 'Biz Tenant',
      admin: { identifier: 'admin@biz.com', password: 'Password123' },
    },
  });
  assert.equal(runMulti.mode, 'multiTenant');

  // SetupService run with tDup (initialTenant identity occupied)
  let setupDupCount = 0;
  const dbSetupDup = createMockDb({
    select: () => {
      setupDupCount++;
      if (setupDupCount === 1) return []; // platform admin not dup
      return [{ id: 'ident_biz_dup' }]; // biz admin dup!
    },
  });
  const setupDupSvc = new SetupService(dbSetupDup, complianceSvc);
  await assert.rejects(
    () => setupDupSvc.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123' },
      initialTenant: {
        tenantName: 'Biz Tenant',
        admin: { identifier: '13800000001', password: 'Password123' },
      },
    }),
    /已被占用/,
  );

  // SudoService edge branches: elevationMaxMinutes undefined, ctx.tenantId undefined, unexpected error
  const mockCompNoLimit = {
    getConfig: () => ({
      superAdmin: { elevationRequired: true, elevationMaxMinutes: null },
    }),
  };
  const mockApprovalThrow = {
    launchSudoApproval: async () => {
      const err = new Error('UNEXPECTED_FAILURE');
      err.errorCode = 'UNEXPECTED_FAILURE';
      throw err;
    },
  };
  const createSudoDb = () => {
    const db = {
      select: () => {
        let selectedTable = null;
        const chain = {
          from: (tbl) => { selectedTable = tbl; return chain; },
          where: () => chain,
          innerJoin: () => chain,
          leftJoin: () => chain,
          limit: () => chain,
          offset: () => chain,
          orderBy: () => chain,
          returning: () => chain,
          onConflictDoNothing: () => chain,
          then: (onfulfilled, onrejected) => {
            const tName = selectedTable?._?.name || selectedTable?.[Symbol.for('drizzle:Name')] || '';
            let rows = [];
            if (String(tName).includes('sudo_request')) {
              rows = [];
            } else if (String(tName).includes('membership')) {
              rows = [{ id: 'mem1' }];
            } else {
              rows = [{ id: 'sys1', isSystem: true, slug: 'system', settings: { advancedSecurity: { sudoApprovalRequired: true } } }];
            }
            return Promise.resolve(rows).then(onfulfilled, onrejected);
          },
          catch: (fn) => chain.then().catch(fn),
          finally: (fn) => chain.then().finally(fn),
        };
        return chain;
      },
      insert: (t) => ({ values: (v) => createChain([v]) }),
      update: (t) => ({ set: (v) => createChain([v]) }),
      delete: (t) => createChain([]),
      execute: async () => ({ rows: [] }),
      transaction: async (cb) => cb(db),
    };
    return db;
  };

  const sudoEdgeSvc = new SudoService(createSudoDb(), mockCompNoLimit, undefined, undefined, undefined, mockApprovalThrow);
  await runWithSecurityContext({ accountId: 'a1', isPlatformOperator: true }, async () => {
    await assert.rejects(
      () => sudoEdgeSvc.activate({ accountId: 'a1', tenantId: undefined }, 'Valid reason for sudo elevation'),
      /UNEXPECTED_FAILURE/,
    );
  });

  // SudoService with no approval provider
  const sudoNoApproval = new SudoService(createSudoDb(), mockCompNoLimit);
  await runWithSecurityContext({ accountId: 'a1', isPlatformOperator: true }, async () => {
    const res = await sudoNoApproval.activate({ accountId: 'a1', tenantId: undefined }, 'Valid reason for sudo elevation');
    assert.equal(res.pending, true);
  });

  // --- PlatformSettingsUtil empty db ---
  const emptyDb = createMockDb({ select: () => [] });
  const loginMethods = await readLoginMethods(emptyDb);
  assert.equal(loginMethods.phone, true);

  // --- SettingsService zero accounts & update with i18n_name / logo ---
  const dbZeroAcc = createMockDb({ select: () => [] });
  const settingsSvcZero = new SettingsService(dbZeroAcc);
  assert.deepEqual(await settingsSvcZero.listActiveAccounts(), []);

  const dbUpdTenant = createMockDb({
    select: () => [{ id: 'm1', status: 'active', isSuperAdmin: true }],
    update: () => [{ id: 't1', name: 'New Name', i18n_name: 'Custom', logo: 'logo.png' }],
  });
  const mockPermSvc = { checkPermission: () => true };
  const settingsSvcUpd = new SettingsService(dbUpdTenant, undefined, mockPermSvc);
  await runWithSecurityContext({ accountId: 'a1', isPlatformOperator: true }, async () => {
    const updated = await settingsSvcUpd.update('t1', { i18n_name: 'Custom', logo: 'logo.png' });
    assert.equal(updated.i18n_name, 'Custom');
  });

  // --- PlatformSettingsController deployment mode & missing account ---
  setDeploymentModeCache('multiTenant');
  const dbMulti = createMockDb({
    select: () => [{ id: 'sys1', isSystem: true, slug: 'system', settings: { deploymentMode: 'multiTenant' } }],
  });
  const ctrlMulti = new PlatformSettingsController(dbMulti);
  await assert.rejects(
    () => ctrlMulti.upgradeToMultiTenant({ accountId: 'a1' }, { operatorIdentifier: '13800000000', operatorPassword: 'Password123' }),
    /当前已是多租户部署模式，无需升级/,
  );

  const dbSetOpNoAcc = createMockDb({
    select: () => [],
  });
  const ctrlSetOp = new PlatformSettingsController(dbSetOpNoAcc);
  await assert.rejects(
    () => ctrlSetOp.setOperator({ accountId: 'a1', isPlatformOperator: true }, { accountId: 'a_missing', isOperator: true }),
    /账号不存在/,
  );

  // --- SudoService handleApprovalTerminal branches ---
  const sudoApprovalHandlerSvc = new SudoService(createSudoDb(), mockCompNoLimit);
  await sudoApprovalHandlerSvc.handleApprovalTerminal({ defCode: 'other_proc' });

  const dbReqNull = createMockDb({ select: () => [] });
  const sudoReqNull = new SudoService(dbReqNull, mockCompNoLimit);
  await sudoReqNull.handleApprovalTerminal({ defCode: 'approval_sudo', procInstId: 'inst1', businessKey: '' });

  const dbReqNotPending = createMockDb({ select: () => [{ id: 'r1', status: 'approved' }] });
  const sudoReqNotPending = new SudoService(dbReqNotPending, mockCompNoLimit);
  await sudoReqNotPending.handleApprovalTerminal({ defCode: 'approval_sudo', businessKey: 'r1' });

  let updatedStatus = null;
  const dbWithdraw = createMockDb({
    select: () => [{ id: 'r1', status: 'pending', accountId: 'a1' }],
    update: (t, v) => { updatedStatus = v.status; return [v]; },
  });
  const sudoWithdraw = new SudoService(dbWithdraw, mockCompNoLimit);
  await sudoWithdraw.handleApprovalTerminal({ defCode: 'approval_sudo', businessKey: 'r1', businessStatus: 'WITHDRAWN' });
  assert.equal(updatedStatus, 'cancelled');

  const sudoReject = new SudoService(dbWithdraw, mockCompNoLimit);
  await sudoReject.handleApprovalTerminal({ defCode: 'approval_sudo', businessKey: 'r1', businessStatus: 'REJECTED' });
  assert.equal(updatedStatus, 'rejected');

  // ==========================================
  // PlatformSettingsController Deep Edge Tests
  // ==========================================

  // setOperator(true) on inactive account
  const dbOpInactive = createMockDb({
    select: () => [{ id: 'a_dis', status: 'disabled', isPlatformOperator: false }],
  });
  const ctrlOpInactive = new PlatformSettingsController(dbOpInactive);
  await assert.rejects(
    () => ctrlOpInactive.setOperator({ accountId: 'a1', isPlatformOperator: true }, { accountId: 'a_dis', isOperator: true }),
    /仅可为正常启用状态的账号授予平台运营身份/,
  );

  // setOperator(false) with remainingCount < 1
  const dbOpRemZero = createMockDb({
    select: () => [{ id: 'a_op1', status: 'active', isPlatformOperator: true }],
  });
  const ctrlOpRemZero = new PlatformSettingsController(dbOpRemZero);
  await assert.rejects(
    () => ctrlOpRemZero.setOperator({ accountId: 'a1', isPlatformOperator: true }, { accountId: 'a_op1', isOperator: false }),
    /系统至少需要保留 1 名活跃平台运营/,
  );

  // setOperator(false) with sudoApprovalRequired and remainingCount < 2
  let selectOpCount = 0;
  const dbOpRemSudo = createMockDb({
    select: () => {
      selectOpCount++;
      if (selectOpCount === 1) {
        return [{ id: 'a_op2', status: 'active', isPlatformOperator: true }];
      }
      if (selectOpCount === 2) {
        return [{ id: 'a_op2' }, { id: 'a_other' }]; // remaining count = 1 (< 2)
      }
      return [{ id: 'sys1', isSystem: true, slug: 'system', settings: { advancedSecurity: { sudoApprovalRequired: true } } }];
    },
  });
  const ctrlOpRemSudo = new PlatformSettingsController(dbOpRemSudo);
  await assert.rejects(
    () => ctrlOpRemSudo.setOperator({ accountId: 'a1', isPlatformOperator: true }, { accountId: 'a_op2', isOperator: false }),
    /已开启 Sudo 提权双人审批/,
  );

  // setOperator(false) successful removal and session revocation
  let opRevokedSession = false;
  const mockSessionsForCtrl = {
    revokeByAccountExcept: async () => { opRevokedSession = true; },
  };
  const mockAuditSinkCtrl = {
    logOperation: async () => {},
  };
  let selStep = 0;
  const dbOpRemoveOk = createMockDb({
    select: () => {
      selStep++;
      if (selStep === 1) return [{ id: 'a_rem', status: 'active', isPlatformOperator: true, displayName: 'Op' }];
      if (selStep === 2) return [{ id: 'a_rem' }, { id: 'a_other1' }, { id: 'a_other2' }];
      if (selStep === 3) return [{ id: 'sys1', isSystem: true, slug: 'system', settings: {} }];
      if (selStep === 4) return [{ id: 'sys1', isSystem: true, slug: 'system' }];
      if (selStep === 5) return [{ id: 'role_op_1' }];
      if (selStep === 6) return [{ id: 'mem_op_1' }];
      return [];
    },
    update: () => [{ id: 'a_rem' }],
    delete: () => [{ id: 'del1' }],
  });
  const ctrlOpRemoveOk = new PlatformSettingsController(dbOpRemoveOk, mockAuditSinkCtrl, mockSessionsForCtrl);
  const remRes = await ctrlOpRemoveOk.setOperator(
    { accountId: 'a1', isPlatformOperator: true },
    { accountId: 'a_rem', isOperator: false },
  );
  assert.equal(remRes.ok, true);
  assert.equal(opRevokedSession, true);

  // setOperator(true) with opRole not existing yet (creates opRole, rolePermission, membership)
  let addStep = 0;
  const dbOpAddNoRole = createMockDb({
    select: () => {
      addStep++;
      if (addStep === 1) return [{ id: 'a_new_op', status: 'active', isPlatformOperator: false, displayName: 'New Op' }];
      if (addStep === 2) return [{ id: 'sys1', isSystem: true, slug: 'system' }];
      if (addStep === 3) return [];
      if (addStep === 4) return [];
      return [];
    },
    insert: (t, v) => [{ id: 'gen_id_1', ...v }],
    update: () => [{ id: 'a_new_op' }],
  });
  const ctrlOpAddNoRole = new PlatformSettingsController(dbOpAddNoRole, mockAuditSinkCtrl);
  const addRes = await ctrlOpAddNoRole.setOperator(
    { accountId: 'a1', isPlatformOperator: true },
    { accountId: 'a_new_op', isOperator: true },
  );
  assert.equal(addRes.ok, true);

  // restoreAccount: 404, 400 (not deleted), 200 (deleted)
  const dbRestore404 = createMockDb({ select: () => [] });
  const ctrlRestore404 = new PlatformSettingsController(dbRestore404, mockAuditSinkCtrl);
  await assert.rejects(() => ctrlRestore404.restoreAccount({ accountId: 'a1' }, 'acc_404'), /账号不存在/);

  const dbRestoreNotDel = createMockDb({ select: () => [{ id: 'acc_act', deletedAt: null }] });
  const ctrlRestoreNotDel = new PlatformSettingsController(dbRestoreNotDel, mockAuditSinkCtrl);
  await assert.rejects(() => ctrlRestoreNotDel.restoreAccount({ accountId: 'a1' }, 'acc_act'), /未处于已删除状态/);

  const dbRestoreOk = createMockDb({
    select: () => [{ id: 'acc_del', deletedAt: '2026-01-01' }],
    update: () => [{ id: 'acc_del', status: 'active', deletedAt: null }],
  });
  const ctrlRestoreOk = new PlatformSettingsController(dbRestoreOk, mockAuditSinkCtrl);
  const restRes = await ctrlRestoreOk.restoreAccount({ accountId: 'a1' }, 'acc_del');
  assert.equal(restRes.restored, true);

  // assertAccountDeletable: self-deletion (400), operator deletion (400)
  const dbDelSelf = createMockDb({ select: () => [{ id: 'a_same', isPlatformOperator: false }] });
  const ctrlDelSelf = new PlatformSettingsController(dbDelSelf, mockAuditSinkCtrl);
  await assert.rejects(() => ctrlDelSelf.softDeleteAccount({ accountId: 'a_same' }, 'a_same'), /不能删除自己的账号/);

  const dbDelOp = createMockDb({ select: () => [{ id: 'a_op_del', isPlatformOperator: true }] });
  const ctrlDelOp = new PlatformSettingsController(dbDelOp, mockAuditSinkCtrl);
  await assert.rejects(() => ctrlDelOp.softDeleteAccount({ accountId: 'a1' }, 'a_op_del'), /该账号是平台运营/);

  // purgeAccount: confirm !== 'true' with active members (409)
  let purgeStep = 0;
  const dbPurge409 = createMockDb({
    select: () => {
      purgeStep++;
      if (purgeStep === 1) return [{ id: 'a_purge_409', isPlatformOperator: false }];
      return [{ tenantId: 't1', tenantName: 'Tenant 1', nickname: 'Nick', status: 'active' }];
    },
  });
  const ctrlPurge409 = new PlatformSettingsController(dbPurge409, mockAuditSinkCtrl);
  await assert.rejects(
    () => ctrlPurge409.purgeAccount({ accountId: 'a1' }, 'a_purge_409', 'false'),
    /账号在其他租户仍是活跃成员/,
  );

  // purgeAccount: confirm === 'true' with regclass tables present
  let kickedAccount = null;
  const mockSessionsKick = {
    publishKickedEvents: async (accId) => { kickedAccount = accId; },
  };
  let purgeOkStep = 0;
  const dbPurgeOk = createMockDb({
    select: () => {
      purgeOkStep++;
      if (purgeOkStep === 1) return [{ id: 'a_purge_ok', isPlatformOperator: false, displayName: 'ToPurge' }];
      if (purgeOkStep === 2) return [{ id: 'sess_1' }];
      if (purgeOkStep === 3) return [{ id: 'mem_1' }];
      return [];
    },
    execute: async () => ({ rows: [{ exists: 'table_exists' }] }),
    delete: () => [{ id: 'del1' }],
  });
  const ctrlPurgeOk = new PlatformSettingsController(dbPurgeOk, mockAuditSinkCtrl, mockSessionsKick);
  const purgeRes = await ctrlPurgeOk.purgeAccount({ accountId: 'a1' }, 'a_purge_ok', 'true');
  assert.equal(purgeRes.purged, true);
  assert.equal(kickedAccount, 'a_purge_ok');

  // ==========================================
  // SettingsService Deep Edge Tests
  // ==========================================

  // getTenantDetail: admin_departments query failure fallback
  const mockPoolDeptFail = {
    query: async (sql) => {
      if (typeof sql === 'string' && sql.includes('admin_departments')) {
        throw new Error('DEPT_FAIL');
      }
      return { rows: [] };
    },
  };
  const dbTenantDetail = createMockDb({
    select: () => [{ id: 't_dept_fail', name: 'Tenant Dept Fail' }],
  });
  const settingsSvcDeptFail = new SettingsService(dbTenantDetail, mockPoolDeptFail);
  const detailRes = await settingsSvcDeptFail.getWithDetails('t_dept_fail');
  assert.equal(detailRes.stats.deptCount, 0);

  // listWithAdmins: empty tenants list & duplicate membership dedup
  const dbListEmpty = createMockDb({ select: () => [] });
  const settingsSvcListEmpty = new SettingsService(dbListEmpty);
  assert.deepEqual(await settingsSvcListEmpty.listWithAdmins(), []);

  let listStep = 0;
  const dbListDedup = createMockDb({
    select: () => {
      listStep++;
      if (listStep === 1) return [{ id: 't1', name: 'Tenant 1' }];
      if (listStep === 2) return [{ id: 'r1', tenantId: 't1' }];
      if (listStep === 3) return [{ memberId: 'm1', roleId: 'r1' }];
      if (listStep === 4) return [
        { id: 'm1', tenantId: 't1', accountId: 'acc1', name: 'Admin 1' },
        { id: 'm2', tenantId: 't1', accountId: 'acc1', name: 'Admin 1 Dup' },
      ];
      if (listStep === 5) return [{ id: 'acc1', displayName: 'Admin 1', primaryIdentityId: 'ident1' }];
      if (listStep === 6) return [{ id: 'ident1', value: '13800000001' }];
      return [];
    },
  });
  const settingsSvcListDedup = new SettingsService(dbListDedup);
  const listDedupRes = await settingsSvcListDedup.listWithAdmins();
  assert.equal(listDedupRes[0].admins.length, 1);

  // createByPlatform: admin_departments exists
  const dbCreatePlat = createMockDb({
    select: () => [],
    insert: (t, v) => [{ id: 't_new', slug: 'new_tenant', name: 'New Tenant', ...v }],
    execute: async () => ({ rows: [{ exists: 'admin_departments' }] }),
  });
  const settingsSvcCreatePlat = new SettingsService(dbCreatePlat);
  const createdPlat = await settingsSvcCreatePlat.createByPlatform({ slug: 'new_tenant', name: 'New Tenant' });
  assert.ok(createdPlat.id.startsWith('tnt_'));

  // updateByPlatform: i18n_name, empty logo, adminAccountIds: []
  const dbUpdPlat = createMockDb({
    select: () => [{ id: 't_upd', isSystem: false }],
    update: (t, v) => [{ id: 't_upd', ...v }],
    delete: () => [{ id: 'del1' }],
  });
  const settingsSvcUpdPlat = new SettingsService(dbUpdPlat);
  const updPlatRes = await settingsSvcUpdPlat.updateByPlatform('t_upd', {
    i18n_name: { en: 'Tenant' },
    logo: '   ',
    adminAccountIds: [],
  });
  assert.equal(updPlatRes.id, 't_upd');

  // ==========================================
  // SetupService Deep Edge Tests
  // ==========================================

  // resolveConnectionString and ensureBizTenant / createMembership / ensureRole existing record reuse
  const dbSetupReuse = createMockDb({
    select: (fields) => {
      if (fields && fields.id) {
        return []; // identity check -> not dup
      }
      return [{ id: 'ex_record_id', slug: 'biz', code: 'admin' }];
    },
    insert: (t, v) => [{ id: 'id1', ...v }],
    update: (t, v) => [{ id: 'id1', ...v }],
  });
  const setupReuseSvc = new SetupService(dbSetupReuse, complianceSvc);
  const reuseRes = await setupReuseSvc.run({
    mode: 'multiTenant',
    admin: { identifier: '13800000000', password: 'Password123' },
    initialTenant: {
      tenantName: 'Biz Tenant',
      admin: { identifier: 'biz@demo.local', password: 'Password123' },
    },
    dbConfig: {
      connectionString: 'postgresql://u:p@localhost:5432/db_custom',
    },
  });
  assert.equal(reuseRes.ok, true);

  // SetupService testDbConnection failure
  const setupConnFail = new SetupService(createMockDb({ select: () => [] }), complianceSvc);
  await assert.rejects(
    () => setupConnFail.testDbConnection({ host: '127.0.0.1', port: 9999, database: 'non_existent' }),
    /数据库连接未通过|无法连接到数据库/,
  );

  // ==========================================
  // SudoService Deep Edge Tests
  // ==========================================

  // listPendingRequests: empty rows vs non-empty rows
  const dbPendingEmpty = createMockDb({ select: () => [] });
  const sudoPendingEmpty = new SudoService(dbPendingEmpty);
  assert.deepEqual(await sudoPendingEmpty.listPendingRequests('a1'), []);

  let pendingStep = 0;
  const dbPendingWithRows = createMockDb({
    select: () => {
      pendingStep++;
      if (pendingStep === 1) {
        return [{ id: 'req_1', accountId: 'a1', targetTenantId: 't1', status: 'pending' }];
      }
      return [{ id: 't1', name: 'Target Tenant 1' }];
    },
  });
  const sudoPendingRows = new SudoService(dbPendingWithRows);
  const pendingList = await sudoPendingRows.listPendingRequests('a1');
  assert.equal(pendingList[0].isSelf, true);
  assert.equal(pendingList[0].targetTenantName, 'Target Tenant 1');

  // decideRequest: 404, 409 already decided, 409 approvalInstId, 409 SoD self-approval, rejected, approved
  const dbDecide404 = createMockDb({ select: () => [] });
  const sudoDecide404 = new SudoService(dbDecide404);
  await assert.rejects(() => sudoDecide404.decideRequest('a_approver', 'req_missing', true), /提权申请单不存在/);

  const dbDecideNotPending = createMockDb({ select: () => [{ id: 'req_done', status: 'approved' }] });
  const sudoDecideNotPending = new SudoService(dbDecideNotPending);
  await assert.rejects(() => sudoDecideNotPending.decideRequest('a_approver', 'req_done', true), /无法重复审批/);

  const dbDecideInst = createMockDb({ select: () => [{ id: 'req_inst', status: 'pending', approvalInstId: 'inst_1' }] });
  const sudoDecideInst = new SudoService(dbDecideInst);
  await assert.rejects(() => sudoDecideInst.decideRequest('a_approver', 'req_inst', true), /该提权申请已由审批流托管/);

  const dbDecideSelf = createMockDb({ select: () => [{ id: 'req_self', status: 'pending', accountId: 'a_same' }] });
  const sudoDecideSelf = new SudoService(dbDecideSelf);
  await assert.rejects(() => sudoDecideSelf.decideRequest('a_same', 'req_self', true), /违反职责分离/);

  // decideRequest: approved = false
  const mockMsgChannel = {
    sendMessage: async () => {},
  };
  const mockSpiMsg = {
    getMessageChannel: () => mockMsgChannel,
    registerSudoApprovalTerminalHandler: () => {},
  };
  const dbDecideReject = createMockDb({
    select: () => [
      { id: 'req_rej', status: 'pending', accountId: 'a_applicant', targetTenantId: 't1', memberId: 'mem_app' },
      { id: 'sys1', slug: 'system' },
    ],
    update: () => [{ id: 'req_rej', status: 'rejected' }],
  });
  const sudoDecideReject = new SudoService(dbDecideReject, undefined, undefined, mockSpiMsg, mockMsgChannel);
  const rejectRes = await sudoDecideReject.decideRequest('a_approver', 'req_rej', false, 'Reject comment');
  assert.equal(rejectRes.status, 'rejected');

  // decideRequest: approved = true
  const dbDecideApprove = createMockDb({
    select: () => [
      { id: 'req_app', status: 'pending', accountId: 'a_applicant', targetTenantId: 't1', reason: 'Emergency fix', memberId: 'mem_app' },
      { id: 'sys1', slug: 'system' },
    ],
    update: () => [{ id: 'req_app', status: 'approved' }],
    insert: (t, v) => [{ id: 'sudo_sess_app', ...v }],
  });
  const sudoDecideApprove = new SudoService(dbDecideApprove, mockCompNoLimit, undefined, mockSpiMsg, mockMsgChannel);
  const approveRes = await sudoDecideApprove.decideRequest('a_approver', 'req_app', true, 'Approved comment');
  assert.equal(approveRes.status, 'elevated');

  // deactivate: not found vs found
  const dbDeactNotFound = createMockDb({ select: () => [] });
  const sudoDeactNotFound = new SudoService(dbDeactNotFound);
  const deactNotFoundRes = await sudoDeactNotFound.deactivate({ accountId: 'a1', tenantId: 't1' });
  assert.equal(deactNotFoundRes.deactivated, false);

  const dbDeactFound = createMockDb({
    select: () => [{ id: 'sess_active', status: 'active', expiresAt: new Date(Date.now() + 60000).toISOString() }],
    update: () => [{ id: 'sess_active', status: 'closed' }],
  });
  const sudoDeactFound = new SudoService(dbDeactFound);
  const deactFoundRes = await sudoDeactFound.deactivate({ accountId: 'a1', tenantId: 't1' });
  assert.equal(deactFoundRes.deactivated, true);

  // ==========================================
  // Additional Edge Tests for Settings & Sudo
  // ==========================================

  // 1. PlatformSettingsController upgradeToMultiTenant when already multiTenant (L250-251)
  try {
    setDeploymentModeCache('singleTenant');
    const dbUpgradeMulti = createMockDb({
      select: () => [{ id: 'sys_multi', isSystem: true, slug: 'platform', settings: { deploymentMode: 'multiTenant' } }],
    });
    const ctrlUpgradeMulti = new PlatformSettingsController(dbUpgradeMulti, mockAudit);
    await assert.rejects(
      () => ctrlUpgradeMulti.upgradeToMultiTenant(
        { accountId: 'a1', isPlatformOperator: true, tenantId: null },
        { operatorIdentifier: '13800000000', operatorPassword: 'Password123' },
      ),
      /当前已是多租户部署模式，无需升级/,
    );

    // 2. PlatformSettingsController upgradeToMultiTenant when opRole does not exist (L312-326)
    let opRoleStep = 0;
    const dbUpgradeNoOpRole = createMockDb({
      select: () => {
        opRoleStep++;
        if (opRoleStep <= 3) {
          return [{ id: 'sys_single', isSystem: true, slug: 'platform', settings: { deploymentMode: 'singleTenant' } }];
        }
        return [];
      },
      insert: (tbl, v) => [{ id: 'role_new_op', ...v }],
      update: (tbl, v) => [v],
    });
    const ctrlUpgradeNoOpRole = new PlatformSettingsController(dbUpgradeNoOpRole, mockAudit);
    const upResNoOp = await ctrlUpgradeNoOpRole.upgradeToMultiTenant(
      { accountId: 'a1', isPlatformOperator: true, tenantId: null },
      { operatorIdentifier: '13800000000', operatorPassword: 'Password123' },
    );
    assert.ok(upResNoOp);
  } finally {
    setDeploymentModeCache('multiTenant');
  }

  // 3. PlatformSettingsController assertAccountDeletable when account not found (L828)
  const dbPurgeNoAcc = createMockDb({ select: () => [] });
  const ctrlPurgeNoAcc = new PlatformSettingsController(dbPurgeNoAcc, mockAudit);
  await assert.rejects(
    () => ctrlPurgeNoAcc.purgeAccount({ accountId: 'op_actor', isPlatformOperator: true, tenantId: null }, 'acc_ghost_id'),
    /账号不存在: acc_ghost_id/,
  );

  // 4. SettingsService updateSettings when t.settings is null (L171-174)
  const mockPoolNullSettings = {
    connect: async () => ({
      query: async (sql) => {
        const sqlText = typeof sql === 'string' ? sql : (sql?.text || '');
        if (sqlText.includes('admin_tenants') && sqlText.includes('FOR UPDATE')) {
          return { rowCount: 1, rows: [{ id: 't1', settings: null }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const settingsSvcNullSettings = new SettingsService(dbSettings, mockPoolNullSettings, mockPermManage);
  await runWithSecurityContext({ accountId: 'a1', tenantId: 't1' }, async () => {
    const updNullRes = await settingsSvcNullSettings.updateSettings('t1', {
      securityPolicy: { passwordMinLength: 8, passwordRequireComplexity: true },
    });
    assert.ok(updNullRes);
  });

  // 5. SettingsService listWithAdmins when roleIds.length === 0 (L428)
  let listNoRolesCall = 0;
  const dbListNoRoles = createMockDb({
    select: () => {
      listNoRolesCall++;
      if (listNoRolesCall === 1) {
        return [{ id: 't1', name: 'Tenant 1', slug: 't1', isSystem: false }];
      }
      return []; // adminRoles empty
    },
  });
  const settingsSvcNoRoles = new SettingsService(dbListNoRoles, mockPool, mockPermManage);
  const listNoRoles = await settingsSvcNoRoles.listWithAdmins();
  assert.equal(listNoRoles.length, 1);
  assert.deepEqual(listNoRoles[0].admins, []);

  // 6. SetupService isCompleted outage propagation (503 DB_UNAVAILABLE)
  const dbThrowOnSelect = {
    select: () => { throw new Error('DB_QUERY_CRASH'); },
  };
  const setupSvcCrash = new SetupService(dbThrowOnSelect, complianceSvc);
  await assert.rejects(
    () => setupSvcCrash.isCompleted(),
    (err) => err.code === 'DB_UNAVAILABLE' && err.httpStatus === 503,
  );

  // 7. SetupService getDbStatus client.query throw catch branch (L117)
  const mockPoolDbStatusCrash = {
    connect: async () => ({
      query: async () => { throw new Error('CONN_QUERY_CRASH'); },
      release: () => {},
    }),
  };
  const dbSetupStatus = createMockDb({
    select: () => [{ id: 'sys1', slug: 'system', isSystem: true, settings: { setupCompleted: false } }],
  });
  const setupSvcDbStatusCrash = new SetupService(dbSetupStatus, complianceSvc, mockPoolDbStatusCrash);
  const statusRes = await setupSvcDbStatusCrash.getDbStatus();
  assert.equal(statusRes.tablesCreated, false);

  // 8. SetupService run with tDup occupied (L320)
  let setupTDupStep = 0;
  const dbSetupTDup = createMockDb({
    select: () => {
      setupTDupStep++;
      if (setupTDupStep === 1) {
        // readPlatformSettings -> findSystemTenant -> empty
        return [];
      }
      if (setupTDupStep === 2) {
        // admin ident dup check -> empty
        return [];
      }
      // initialTenant admin ident dup check -> occupied!
      return [{ id: 'ident_occupied_t' }];
    },
  });
  const setupSvcTDup = new SetupService(dbSetupTDup, complianceSvc);
  await assert.rejects(
    () => setupSvcTDup.run({
      mode: 'multiTenant',
      admin: {
        identifier: '13800000001',
        password: 'Password123',
      },
      initialTenant: {
        tenantName: 'Acme Corp',
        admin: {
          identifier: '13800000002',
          password: 'Password123',
        },
      },
    }),
    /业务租户管理员账号 13800000002 已被占用/,
  );

  // 9. SetupService resolveConnectionString with explicit host/port/database
  const origDbUrlEdge = process.env.DATABASE_URL;
  const origDbUser = process.env.DB_USER;
  const origDbAdminUser = process.env.DB_ADMIN_USER;
  const origDbPass = process.env.DB_PASSWORD;
  const origDbAdminPass = process.env.DB_ADMIN_PASSWORD;
  try {
    delete process.env.DB_USER;
    delete process.env.DB_ADMIN_USER;
    delete process.env.DB_PASSWORD;
    delete process.env.DB_ADMIN_PASSWORD;
    process.env.DATABASE_URL = 'postgresql://usr:pwd@127.0.0.1:5432/same_db';

    const connStrSame = setupSvcTDup['resolveConnectionString']({
      host: '127.0.0.1',
      port: 5432,
      database: 'same_db',
      username: 'usr',
      password: 'pwd',
    });
    assert.equal(connStrSame, process.env.DATABASE_URL);

    // Matching host, different port -> builds with explicit user
    const connStrDiffPort = setupSvcTDup['resolveConnectionString']({
      host: '127.0.0.1',
      port: 9999,
      database: 'same_db',
      username: 'postgres',
    });
    assert.equal(connStrDiffPort, 'postgresql://postgres@127.0.0.1:9999/same_db');

    // Matching host & port, different db
    const connStrDiffDb = setupSvcTDup['resolveConnectionString']({
      host: '127.0.0.1',
      port: 5432,
      database: 'diff_db',
      username: 'postgres',
    });
    assert.equal(connStrDiffDb, 'postgresql://postgres@127.0.0.1:5432/diff_db');

    // Non-matching host
    const connStrDiff = setupSvcTDup['resolveConnectionString']({
      host: 'diff_host',
      port: 9999,
      database: 'diff_db',
      username: 'postgres',
    });
    assert.equal(connStrDiff, 'postgresql://postgres@diff_host:9999/diff_db');

    // Default 5432 port fallback in dto
    const connStrDefaultPort = setupSvcTDup['resolveConnectionString']({
      host: '127.0.0.1',
      database: 'admin2_dev',
      username: 'usr',
      password: 'pwd',
    });
    assert.equal(connStrDefaultPort, 'postgresql://usr:pwd@127.0.0.1:5432/admin2_dev');

    // Empty database fallback in dto -> defaults to 'aibase'
    const connStrEmptyDb = setupSvcTDup['resolveConnectionString']({
      host: '127.0.0.1',
      port: 5432,
      username: 'postgres',
    });
    assert.equal(connStrEmptyDb, 'postgresql://postgres@127.0.0.1:5432/aibase');

    // buildConnectionString with null host (L499)
    const buildNull = setupSvcTDup['buildConnectionString']({});
    assert.equal(buildNull, null);
  } finally {
    if (origDbUser !== undefined) process.env.DB_USER = origDbUser;
    if (origDbAdminUser !== undefined) process.env.DB_ADMIN_USER = origDbAdminUser;
    if (origDbPass !== undefined) process.env.DB_PASSWORD = origDbPass;
    if (origDbAdminPass !== undefined) process.env.DB_ADMIN_PASSWORD = origDbAdminPass;
    process.env.DATABASE_URL = origDbUrlEdge;
  }

  // 10. SudoService with tenantContext where withPluginSecurityContext throws error (L564, L598, L646 catch blocks)
  const mockTenantCtxThrow = {
    withPluginSecurityContext: async () => { throw new Error('PLUGIN_SEC_CTX_CRASH'); },
  };
  const sudoWithThrowCtx = new SudoService(dbDecideApprove, mockCompNoLimit, undefined, mockSpiMsg, mockMsgChannel, undefined, mockTenantCtxThrow);
  const appThrowRes = await sudoWithThrowCtx.decideRequest('a_approver', 'req_app', true, 'Approved comment');
  assert.equal(appThrowRes.status, 'elevated');

  // 11. SudoService getActiveElevation when active is expired or pending exists (L528-537)
  let elevStep = 0;
  const dbElevPending = createMockDb({
    select: (fields, tbl) => {
      elevStep++;
      if (elevStep === 1) {
        // active session not found
        return [];
      }
      // pending request
      return [{ id: 'req_pending_1', createdAt: new Date().toISOString() }];
    },
  });
  const sudoActivePending = new SudoService(dbElevPending);
  const activePendingRes = await sudoActivePending.status({ accountId: 'a1', tenantId: 't1' });
  assert.equal(activePendingRes.active, false);
  assert.equal(activePendingRes.pending.requestId, 'req_pending_1');

  // 12. SetupService isCompleted error handling (503 DB_UNAVAILABLE)
  const dbSetupThrow = createMockDb({
    select: () => { throw new Error('DB_DOWN'); },
  });
  const setupSvcThrow = new SetupService(dbSetupThrow, null, mockAuditSinkCtrl, null, null);
  await assert.rejects(
    () => setupSvcThrow.isCompleted(),
    (err) => err.code === 'DB_UNAVAILABLE' && err.httpStatus === 503,
  );

  // 13. SetupService getDbStatus query error handling (L117)
  const poolSetupErr = {
    query: async () => { throw new Error('TABLE_CHECK_FAIL'); },
  };
  const setupSvcStatusErr = new SetupService(createMockDb(), poolSetupErr, null, null, null);
  const statusErr = await setupSvcStatusErr.getDbStatus();
  assert.equal(statusErr.connected, false);
  assert.equal(statusErr.tablesCreated, false);

  // 14. SetupService resolveConnectionString edge cases (L481, L484)
  const connCustom = setupSvcStatusErr['resolveConnectionString']({ connectionString: 'postgres://custom_conn' });
  assert.equal(connCustom, 'postgres://custom_conn');
  const savedEnv=Object.fromEntries(['DATABASE_URL','DB_NAME','DB_ADMIN_USER','DB_OWNER_USER','DB_USER'].map(k=>[k,process.env[k]]));
  try {
    process.env.DATABASE_URL = 'postgres://user:pw@host:5432/db';
    process.env.DB_NAME='fixture_isolated';
    process.env.DB_ADMIN_USER='fixture_admin';
    const structured=setupSvcStatusErr['resolveConnectionString']({host:undefined});
    assert.equal(new URL(structured).pathname,'/fixture_isolated');
    delete process.env.DB_NAME;
    assert.equal(setupSvcStatusErr['resolveConnectionString']({host:undefined}),'postgres://user:pw@host:5432/db');
  } finally {
    for(const [k,v] of Object.entries(savedEnv)) {if(v===undefined)delete process.env[k];else process.env[k]=v;}
  }

  // 15. SudoService onModuleInit (L62)
  let terminalHandlerRegistered = false;
  const mockSpiRegSudo = {
    registerSudoApprovalTerminalHandler: (fn) => { terminalHandlerRegistered = true; },
  };
  const sudoWithInit = new SudoService(createMockDb(), undefined, undefined, mockSpiRegSudo);
  sudoWithInit.onModuleInit();
  assert.equal(terminalHandlerRegistered, true);

  // 16. SudoService recordAudit when auditSink throws (L742)
  const mockAuditSinkThrow = {
    logOperation: async () => { throw new Error('AUDIT_LOG_CRASH'); },
  };
  const sudoAuditThrow = new SudoService(createMockDb(), undefined, undefined, undefined, undefined, mockAuditSinkThrow);
  await sudoAuditThrow['recordAudit']({ action: 'TEST_ACTION', targetType: 'test' });

  // 17. SudoService notifyApprovers with no memberIds (L661)
  const mockChannelApprovers = {
    sendMessage: async () => {},
  };
  const mockSpiChannelApprovers = {
    getMessageChannel: () => mockChannelApprovers,
  };
  const sudoNotifyEmpty = new SudoService(createMockDb({ select: () => [] }), undefined, undefined, mockSpiChannelApprovers);
  await sudoNotifyEmpty['notifyApprovers']('t1', 'applicant_acc', 'Test Title');

  // 18. SudoService notifyApplicant with null memberId (L689)
  const sudoNotifyApplicantNoMem = new SudoService(createMockDb({ select: () => [] }), undefined, undefined, mockSpiChannelApprovers);
  await sudoNotifyApplicantNoMem['notifyApplicant']({ id: 'r1', accountId: 'a1' }, 'info', 'Title', {});

  // 19. SudoService notifyApplicant with channel throwing (L703)
  const mockChannelThrow = {
    sendMessage: async () => { throw new Error('CHANNEL_OFFLINE'); },
  };
  const mockSpiChannelThrow = {
    getMessageChannel: () => mockChannelThrow,
  };
  const sudoNotifyApplicantThrow = new SudoService(createMockDb(), undefined, undefined, mockSpiChannelThrow);
  await sudoNotifyApplicantThrow['notifyApplicant']({ id: 'r1', accountId: 'a1', memberId: 'm1' }, 'info', 'Title', {});

  // 20. PlatformSettingsController purgeAccount when activeMembers > 0 (L757)
  let purgeActiveStep = 0;
  const dbHardDeleteActive = createMockDb({
    select: () => {
      purgeActiveStep++;
      if (purgeActiveStep === 1) return [{ id: 'acc_delete_target', status: 'disabled', isPlatformOperator: false }];
      return [{ tenantId: 't1', tenantName: 'Tenant 1' }];
    },
  });
  const ctrlHardDelete = new PlatformSettingsController(
    dbHardDeleteActive,
    mockAuditSinkCtrl,
    mockSessionsForCtrl,
  );
  await assert.rejects(
    () => ctrlHardDelete.purgeAccount({ accountId: 'op1' }, 'acc_delete_target'),
    /账号在其他租户仍是活跃成员/,
  );

  // 21. PlatformSettingsController purgeAccount when regDept table exists (L784)
  let purgeDeptStep = 0;
  const dbHardDeleteWithDept = createMockDb({
    select: () => {
      purgeDeptStep++;
      if (purgeDeptStep === 1) return [{ id: 'acc_delete_target_2', status: 'disabled', isPlatformOperator: false }];
      if (purgeDeptStep === 2) return []; // no active members
      if (purgeDeptStep === 3) return [{ id: 'm_disabled_1' }]; // memberships to delete
      return [];
    },
    execute: async (sqlText) => {
      const lower = String(sqlText).toLowerCase();
      if (lower.includes('admin_member_departments')) {
        return { rows: [{ exists: 'admin_member_departments' }] };
      }
      return { rows: [] };
    },
  });
  const ctrlHardDeleteWithDept = new PlatformSettingsController(
    dbHardDeleteWithDept,
    mockAuditSinkCtrl,
    mockSessionsForCtrl,
  );
  const deleteRes = await ctrlHardDeleteWithDept.purgeAccount({ accountId: 'op1' }, 'acc_delete_target_2', 'true');
  assert.equal(deleteRes.purged, true);

  // --- SetupService isCompleted catch (L62) & getDbStatus catch (L117) & default loginMethods (L326) ---
  {
    const dbSetupThrowIsComp = createMockDb({
      select: () => { throw new Error('DB_DOWN'); },
      execute: async () => { throw new Error('EXEC_DOWN'); },
    });
    const setupSvcThrowIsCompleted = new SetupService(dbSetupThrowIsComp, new ComplianceService(dbSetupThrowIsComp));
    await assert.rejects(
      () => setupSvcThrowIsCompleted.isCompleted(),
      (err) => err.code === 'DB_UNAVAILABLE' && err.httpStatus === 503,
    );

    const originalClient=pg.Client;
    try {
      pg.Client=class {async connect(){throw new Error('fixture connection failure')} async end(){}};
      const statusRes2 = await new SetupService(null, new ComplianceService(dbSetupThrowIsComp)).getDbStatus();
      assert.equal(statusRes2.ok, true);
      assert.equal(statusRes2.connected, false);
    } finally {pg.Client=originalClient;}


    // SetupService initPlatformAdmin with all false loginMethods (L326)
    let capturedLoginMethods = null;
    const dbSetupLogin = createMockDb({
      select: (f) => [],
      insert: (t, v) => {
        if (t && typeof t === 'object' && t._ === 'tenants') {
          capturedLoginMethods = v?.settings?.loginMethods;
        }
        return [v];
      },
      update: (t, v) => [v],
      execute: async () => ({ rows: [] }),
    });
    const setupSvcLoginMethods = new SetupService(dbSetupLogin, new ComplianceService(dbSetupLogin));
    await setupSvcLoginMethods.run({
      mode: 'singleTenant',
      admin: { identifier: '13800000000', password: 'Password123!', displayName: 'Super' },
      loginMethods: { phone: false, email: false, username: false },
    });

    // --- SudoService onModuleInit (L62), terminal fail (L357), audit fail (L687), SOC error (L316) ---
    let terminalCb = null;
    const mockSpiRegForSudo = {
      registerSudoApprovalTerminalHandler: (cb) => { terminalCb = cb; },
      getMessageChannel: () => ({
        sendMessage: async () => { throw new Error('CHANNEL_FAIL'); },
      }),
    };
    const mockAuditFail = {
      logOperation: async () => { throw new Error('AUDIT_FAIL'); },
    };
    const sudoSvcTerminalFail = new SudoService(
      createMockDb({
        select: () => [{ id: 'req_term', status: 'pending', accountId: 'a1', targetTenantId: 't1' }],
        update: () => [{ id: 'req_term' }],
      }),
      new ComplianceService(createMockDb()),
      mockAuditFail,
      mockSpiRegForSudo,
    );
    sudoSvcTerminalFail.onModuleInit();
    assert.ok(terminalCb);
    // Call terminal callback with APPROVED but grantElevation fails
    await terminalCb({ defCode: 'approval_sudo', businessKey: 'req_term', businessStatus: 'APPROVED' });

    // SudoService SOC notify throws (L316)
    const dbSudoSocFail = createMockDb({
      select: () => [{ id: 't_biz', isSystem: false, code: 'admin', isSuperAdmin: true }],
      insert: (t, v) => [v],
    });
    const sudoSvcSocFail = new SudoService(
      dbSudoSocFail,
      new ComplianceService(dbSudoSocFail),
      mockAuditFail,
      mockSpiRegForSudo,
    );
    await sudoSvcSocFail.grantElevation({
      accountId: 'a1',
      tenantId: 't_biz',
      reason: 'test soc fail',
      via: 'direct',
    });

    // --- PlatformSettingsController: getOperators with secondary identity (L424), setOperator empty name (L559), remove operator no mem (L574), sys null (L510) ---
    const dbCtrlOpEdge = createMockDb({
      select: (f) => [
        // accounts
        { id: 'op_acc_1', accountId: 'op_acc_1', displayName: '', isPlatformOperator: true, isSystem: true, primaryIdentityId: null },
        // identities (secondary non-primary)
        { id: 'i1', accountId: 'op_acc_1', value: '13800000001', type: 'phone', isPrimary: false },
        { id: 'i2', accountId: 'op_acc_1', value: '13800000002', type: 'phone', isPrimary: false },
      ],
      update: (t, v) => [v],
    });
    const ctrlOpEdge = new PlatformSettingsController(dbCtrlOpEdge);
    await ctrlOpEdge.listOperators();

    // setOperator with empty displayName and sys tenant null (L510, L559)
    let setOpStep = 0;
    const dbSetOpSysNull = createMockDb({
      select: () => {
        setOpStep++;
        if (setOpStep === 1) return [{ id: 'acc1', displayName: '', status: 'active' }];
        if (setOpStep === 2) return [{ count: 2 }]; // operators count
        return []; // findSystemTenant null
      },
      update: (t, v) => [v],
    });
    const ctrlSetOpSysNull = new PlatformSettingsController(dbSetOpSysNull);
    await ctrlSetOpSysNull.setOperator({ accountId: 'caller1' }, { accountId: 'acc1', isOperator: true });

    // setOperator(false) where mem does not exist (L574)
    let setOpNoMemStep = 0;
    const dbSetOpNoMem = createMockDb({
      select: () => {
        setOpNoMemStep++;
        if (setOpNoMemStep === 1) return [{ id: 'acc1', displayName: 'User', status: 'active' }];
        if (setOpNoMemStep === 2) return [{ count: 3 }];
        if (setOpNoMemStep === 3) return [{ id: 'sys', isSystem: true }]; // system tenant
        if (setOpNoMemStep === 4) return [{ id: 'role_op' }]; // opRole
        return []; // mem null
      },
      update: (t, v) => [v],
      delete: () => [],
    });
    const ctrlSetOpNoMem = new PlatformSettingsController(dbSetOpNoMem);
    await ctrlSetOpNoMem.setOperator({ accountId: 'caller1' }, { accountId: 'acc1', isOperator: false });

    // listAccounts with primary and secondary identities (L651, L670)
    const dbListAcc = createMockDb({
      select: () => [
        { id: 'acc_no_primary', primaryIdentityId: null, isPlatformOperator: false, deletedAt: null },
        { id: 'i_sec', accountId: 'acc_no_primary', value: 'sec_val', type: 'email', isPrimary: false },
      ],
    });
    const ctrlListAcc = new PlatformSettingsController(dbListAcc);
    await ctrlListAcc.listAccounts({ accountId: 'op1' }, 'false');

    // softDeleteAccount without sessions and without tenantId in user (L693, L703)
    const dbSoftDelete = createMockDb({
      select: () => [{ id: 'acc_target', isPlatformOperator: false }],
      update: (t, v) => [v],
    });
    const ctrlSoftDeleteNoSess = new PlatformSettingsController(dbSoftDelete);
    await ctrlSoftDeleteNoSess.softDeleteAccount({ accountId: 'op1' }, 'acc_target');

    // purgeAccount with activeMembers === 0 without confirm (L757)
    let purgeStep = 0;
    const dbPurgeNoMembers = createMockDb({
      select: () => {
        purgeStep++;
        if (purgeStep === 1) return [{ id: 'acc_purge', isPlatformOperator: false }];
        return []; // activeMembers empty
      },
      delete: () => [],
    });
    const ctrlPurgeNoMembers = new PlatformSettingsController(dbPurgeNoMembers);
    await ctrlPurgeNoMembers.purgeAccount({ accountId: 'op1' }, 'acc_purge');
  }

  {
    // PlatformSettingsController: setOperator with null sys, null opRole, null mem (L510, L542, L574)
    let setOpStep = 0;
    const dbSetOpNulls = createMockDb({
      select: () => {
        setOpStep++;
        if (setOpStep === 1) return [{ id: 'acc_nulls', displayName: 'User', status: 'active' }];
        if (setOpStep === 2) return [{ count: 3 }];
        if (setOpStep === 3) return []; // sys is null (L510)
        return [];
      },
      update: (t, v) => [v],
    });
    const ctrlSetOpNulls = new PlatformSettingsController(dbSetOpNulls);
    await ctrlSetOpNulls.setOperator({ accountId: 'caller1' }, { accountId: 'acc_nulls', isOperator: false });

    // PlatformSettingsController: setOperator(!isOperator) with sys but null opRole (L542)
    let setOpNullRoleStep = 0;
    const dbSetOpNullRole = createMockDb({
      select: () => {
        setOpNullRoleStep++;
        if (setOpNullRoleStep === 1) return [{ id: 'acc_null_role', displayName: 'User', status: 'active' }];
        if (setOpNullRoleStep === 2) return [{ count: 3 }];
        if (setOpNullRoleStep === 3) return [{ id: 'sys_1', isSystem: true }]; // sys exists
        return []; // opRole is null
      },
      update: (t, v) => [v],
    });
    const ctrlSetOpNullRole = new PlatformSettingsController(dbSetOpNullRole);
    await ctrlSetOpNullRole.setOperator({ accountId: 'caller1' }, { accountId: 'acc_null_role', isOperator: false });

    // PlatformSettingsController: listAccounts with multiple identities (L651: has && !isPrimary, L670: primaryIdentityId null)
    let listAccStep = 0;
    const dbListAccMulti = createMockDb({
      select: () => {
        listAccStep++;
        if (listAccStep === 1) {
          return [
            { id: 'acc_multi_1', primaryIdentityId: null, isPlatformOperator: false, deletedAt: null },
          ];
        }
        if (listAccStep === 2) {
          return [
            { id: 'i_pri', accountId: 'acc_multi_1', value: 'primary_val', type: 'phone', isPrimary: true },
            { id: 'i_sec', accountId: 'acc_multi_1', value: 'secondary_val', type: 'email', isPrimary: false },
          ];
        }
        return []; // memberRows
      },
    });
    const ctrlListAccMulti = new PlatformSettingsController(dbListAccMulti);
    const accs = await ctrlListAccMulti.listAccounts({ accountId: 'op1' }, 'false');
    assert.equal(accs.length, 1);

    // SettingsService: getWithAdmins with memberIds empty (L280), accountIds empty (L288, L294), m.name null (L304)
    let getWithAdminsStep = 0;
    const dbGetWithAdminsEmpty = createMockDb({
      select: () => {
        getWithAdminsStep++;
        if (getWithAdminsStep === 1) return [{ id: 't_empty', name: 'Tenant Empty', isSystem: false }];
        if (getWithAdminsStep === 2) return [{ id: 'r_adm' }]; // roles
        if (getWithAdminsStep === 3) return []; // assignments empty -> memberIds.length === 0 (L280)
        return [{ count: 0 }]; // memberRes
      },
    });
    const svcGetWithAdmins = new SettingsService(dbGetWithAdminsEmpty, mockPool, mockPermManage);
    const resEmptyAdmins = await svcGetWithAdmins.getWithDetails('t_empty');
    assert.deepEqual(resEmptyAdmins.admins, []);

    // SettingsService: getWithDetails with m.name null and accountIds empty (L288, L294, L304)
    let getAdminsNullStep = 0;
    const dbGetAdminsNullName = createMockDb({
      select: () => {
        getAdminsNullStep++;
        if (getAdminsNullStep === 1) return [{ id: 't_n', name: 'Tenant N', isSystem: false }];
        if (getAdminsNullStep === 2) return [{ id: 'r_adm' }];
        if (getAdminsNullStep === 3) return [{ memberId: 'm_null' }];
        if (getAdminsNullStep === 4) return [{ id: 'm_null', accountId: 'acc_null', name: null, i18n_name: null, nickname: 'Nick' }];
        if (getAdminsNullStep === 5) return []; // accountRows empty
        if (getAdminsNullStep === 6) return []; // identRows empty
        return [{ count: 1 }];
      },
    });
    const svcGetAdminsNull = new SettingsService(dbGetAdminsNullName, mockPool, mockPermManage);
    const resNullName = await svcGetAdminsNull.getWithDetails('t_n');
    assert.equal(resNullName.admins[0].name, null);

    // SettingsService: listOperators with duplicate identity per account (L399: byAcc.has && !isPrimary, L407: primaryIdentityId null)
    let listOpsStep = 0;
    const dbListOpsMulti = createMockDb({
      select: () => {
        listOpsStep++;
        if (listOpsStep === 1) {
          return [
            { id: 'acc_op_1', displayName: 'Op1', primaryIdentityId: null, isPlatformOperator: true },
          ];
        }
        return [
          { id: 'i1', accountId: 'acc_op_1', value: 'phone_num', isPrimary: true },
          { id: 'i2', accountId: 'acc_op_1', value: 'email_addr', isPrimary: false },
        ];
      },
    });
    const svcListOps = new SettingsService(dbListOpsMulti, mockPool, mockPermManage);
    const opList = await svcListOps.listActiveAccounts();
    assert.equal(opList.length, 1);

    // SettingsService: listWithAdmins with memberIds empty (L438) and duplicate identByAcc (L476)
    let listAdminsStep = 0;
    const dbListAdminsEmpty = createMockDb({
      select: () => {
        listAdminsStep++;
        if (listAdminsStep === 1) return [{ id: 't_all_1', name: 'T1' }];
        if (listAdminsStep === 2) return [{ id: 'r_adm', tenantId: 't_all_1' }];
        return []; // assignRows empty -> memberIds empty (L438)
      },
    });
    const svcListAdminsEmpty = new SettingsService(dbListAdminsEmpty, mockPool, mockPermManage);
    const allT1 = await svcListAdminsEmpty.listWithAdmins();
    assert.equal(allT1[0].admins.length, 0);

    // SettingsService: listWithAdmins with duplicate identByAcc (L476: identByAcc.has && !isPrimary)
    let listAdminsIdentStep = 0;
    const dbListAdminsIdent = createMockDb({
      select: () => {
        listAdminsIdentStep++;
        if (listAdminsIdentStep === 1) return [{ id: 't_all_2', name: 'T2' }];
        if (listAdminsIdentStep === 2) return [{ id: 'r_adm', tenantId: 't_all_2' }];
        if (listAdminsIdentStep === 3) return [{ tenantId: 't_all_2', memberId: 'm_2' }];
        if (listAdminsIdentStep === 4) return [{ id: 'm_2', accountId: 'acc_2', tenantId: 't_all_2', name: 'M2', nickname: 'Nick2' }];
        if (listAdminsIdentStep === 5) return [{ id: 'acc_2', displayName: null, primaryIdentityId: null }];
        return [
          { id: 'i_pri_2', accountId: 'acc_2', value: 'val_pri', isPrimary: true },
          { id: 'i_sec_2', accountId: 'acc_2', value: 'val_sec', isPrimary: false },
        ];
      },
    });
    const svcListAdminsIdent = new SettingsService(dbListAdminsIdent, mockPool, mockPermManage);
    const allT2 = await svcListAdminsIdent.listWithAdmins();
    assert.equal(allT2[0].admins.length, 1);

    // SettingsService: createByPlatform without adminAccountId (L523)
    let createTStep = 0;
    const dbCreateTNoAdminAcc = createMockDb({
      select: () => [],
      insert: (table, val) => [val],
    });
    const svcCreateTNoAdminAcc = new SettingsService(dbCreateTNoAdminAcc, mockPool, mockPermManage);
    await svcCreateTNoAdminAcc.createByPlatform({
      name: 'Tenant No Admin Acc',
      slug: 't_no_admin_acc',
      adminAccountIds: ['acc_a', 'acc_b'],
    });

    // SettingsService: updateByPlatform without adminAccountIds & without adminAccountId (L573, L596), logo = "" (L587)
    const dbUpdateNoAdmins = createMockDb({
      select: () => [{ id: 't_upd_1', isSystem: false }],
      update: (table, val) => [val],
    });
    const svcUpdateNoAdmins = new SettingsService(dbUpdateNoAdmins, mockPool, mockPermManage);
    await svcUpdateNoAdmins.updateByPlatform('t_upd_1', {
      name: 'Updated Name',
      logo: '   ', // L587: logo trimmed to empty string -> null
    });

    // SettingsService: syncAdmins where acc.displayName is empty (L672) and mem.status === 'active' (L678)
    let syncAdminStep = 0;
    const dbSyncActive = createMockDb({
      select: () => [{ id: 't_upd_2', isSystem: false }],
      update: (table, val) => [val],
    });
    // Call updateByPlatform with adminAccountIds to trigger syncAdmins
    let syncAdminsMockStep = 0;
    const dbSyncAdminsActive = createMockDb({
      select: () => {
        syncAdminsMockStep++;
        if (syncAdminsMockStep === 1) return [{ id: 't_sync', isSystem: false }];
        if (syncAdminsMockStep === 2) return [{ id: 'r_adm_sync' }]; // adminRole
        if (syncAdminsMockStep === 3) return [{ id: 'acc_sync_empty_name', displayName: '' }]; // L672 empty displayName
        if (syncAdminsMockStep === 4) return [{ id: 'mem_sync_1', status: 'active' }]; // L678 active member
        return [];
      },
      update: (table, val) => [val],
      insert: (table, val) => [val],
      delete: () => [],
    });
    const svcSyncAdminsActive = new SettingsService(dbSyncAdminsActive, mockPool, mockPermManage);
    await svcSyncAdminsActive.updateByPlatform('t_sync', {
      adminAccountIds: ['acc_sync_empty_name'],
    });

    // SetupService: getDbStatus when res.rows is empty (L100)
    const dbStatusEmptyRows = createMockDb({
      select: () => [{ id: 'sys', slug: 'system', isSystem: true, settings: { setupCompleted: false } }],
      execute: async () => ({ rows: [] }),
    });
    const setupSvcStatusEmpty = new SetupService(dbStatusEmptyRows, complianceSvc);
    const statusEmptyRes = await setupSvcStatusEmpty.getDbStatus();
    assert.equal(statusEmptyRes.connected, false);
    assert.equal(statusEmptyRes.tableCount, 0);
    assert.equal(statusEmptyRes.tablesCreated, false);

    // SetupService: testDbConnection when countRes.rows is empty (L157)
    const origClient = pg.Client;
    const origPool = pg.Pool;
    try {
      pg.Client = class MockEmptyClient {
        async connect() {}
        async query(sql) {
          if (sql.includes('admin_tenants')) return { rows: [{ exists: false }] };
          return { rows: [] };
        }
        async end() {}
      };
      const setupSvcTestEmpty = new SetupService(createMockDb(), complianceSvc);
      const testConnRes = await setupSvcTestEmpty.testDbConnection({ connectionString: 'postgresql://postgres:pwd@127.0.0.1:5432/test_db' });
      assert.equal(testConnRes.tableCount, 0);

      pg.Pool = class MockInitPool {
        async query(sql) {
          if (sql.includes('admin_tenants')) return { rows: [{ exists: true }] };
          return { rows: [] };
        }
        async end() {}
      };
      const setupSvcInitExist = new SetupService(null, complianceSvc);
      const initResExist = await setupSvcInitExist.initDbTables({ connectionString: 'postgresql://usr:pwd@127.0.0.1:5432/db', confirmOverwrite: false });
      assert.equal(initResExist.tableCount, 0);

      pg.Pool = class MockInitNoTablesPool {
        async query(sql) {
          const text = typeof sql === 'string' ? sql : sql?.text || '';
          if (text.includes('admin_tenants')) return { rows: [{ exists: false }] };
          return { rows: [] };
        }
        async end() {}
      };
      const setupSvcInitNoTables = new SetupService(null, complianceSvc);
      setupSvcInitNoTables.loadCoreSchemaSql = () => 'SELECT 1;';
      const initResNoTables = await setupSvcInitNoTables.initDbTables({ connectionString: 'postgresql://usr:pwd@127.0.0.1:5432/db', confirmOverwrite: true });
      assert.equal(initResNoTables.ok, true);
    } finally {
      pg.Client = origClient;
      pg.Pool = origPool;
    }

    // SetupService: run in multiTenant mode without initialTenant, complianceSettings undefined, auditSink provided (L330, L360, L446, L454)
    const mockAuditSinkSetup = {
      logOperation: async () => {},
    };
    const mockComplianceOk = {
      setPlatformConfig: async () => {},
      setTenantConfig: async () => {},
      getConfig: () => ({ superAdmin: { elevationMaxMinutes: 60 } }),
    };
    let setupRunMultiStep = 0;
    const dbSetupRunMulti = createMockDb({
      select: () => {
        setupRunMultiStep++;
        if (setupRunMultiStep === 1) return []; // findSystemTenant null
        if (setupRunMultiStep === 2) return []; // ident dup check
        return [];
      },
      insert: (table, val) => [val],
      update: (table, val) => [val],
    });
    const setupSvcMultiNoInit = new SetupService(dbSetupRunMulti, mockComplianceOk, mockAuditSinkSetup);
    const runMultiNoInitRes = await setupSvcMultiNoInit.run({
      mode: 'multiTenant',
      admin: {
        identifier: '13900000099',
        password: 'Password123!',
      },
      // initialTenant undefined (L360)
      // complianceSettings undefined (L330)
    });
    assert.equal(runMultiNoInitRes.ok, true);

    // SetupService: run in multiTenant with initialTenant where initialTenant.admin.identifier === admin.identifier (L362)
    let setupRunSameIdentStep = 0;
    const dbSetupSameIdent = createMockDb({
      select: () => {
        setupRunSameIdentStep++;
        if (setupRunSameIdentStep === 1) return []; // findSystemTenant null
        if (setupRunSameIdentStep === 2) return []; // ident dup check
        return [];
      },
      insert: (table, val) => [val],
      update: (table, val) => [val],
    });
    const setupSvcSameIdent = new SetupService(dbSetupSameIdent, complianceSvc);
    const runSameIdentRes = await setupSvcSameIdent.run({
      mode: 'multiTenant',
      admin: {
        identifier: '13900000088',
        password: 'Password123!',
      },
      initialTenant: {
        name: 'Demo Corp',
        admin: {
          identifier: '13900000088', // same identifier (L362)
          password: 'Password123!',
        },
      },
    });
    assert.equal(runSameIdentRes.ok, true);

    // SetupService: resolveConnectionString matching own URL (L487-490) and buildConnectionString with password (L502)
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://usr:pwd@dbhost:5432/mydb';
    try {
      const setupSvcConn = new SetupService(createMockDb(), complianceSvc);
      const connMatched = setupSvcConn.resolveConnectionString({
        host: 'dbhost',
        port: 5432,
        database: 'mydb',
        username: 'usr',
        password: 'pwd',
      });
      assert.equal(connMatched, 'postgresql://usr:pwd@dbhost:5432/mydb');

      const builtConn = setupSvcConn.buildConnectionString({
        host: 'otherhost',
        port: 5433,
        database: 'otherdb',
        username: 'myuser',
        password: 'mypassword',
      });
      assert.equal(builtConn, 'postgresql://myuser:mypassword@otherhost:5433/otherdb');
    } finally {
      process.env.DATABASE_URL = prevDbUrl;
    }

    // SudoService: activate with platformMemberId null, ctx.membershipId null (L172, L197) and approvalInstId null (L179)
    let sudoReqNullStep = 0;
    const dbSudoNullMem = createMockDb({
      select: () => {
        sudoReqNullStep++;
        if (sudoReqNullStep === 1) return []; // findActive empty
        if (sudoReqNullStep === 2) return [{ id: 'sys_t', slug: 'system', isSystem: true, settings: { advancedSecurity: { sudoApprovalRequired: true } } }]; // readPlatformSettings
        if (sudoReqNullStep === 3) return []; // dup check
        if (sudoReqNullStep === 4) return [{ id: 'sys_t', slug: 'system', isSystem: true }]; // resolvePlatformTenantId
        if (sudoReqNullStep === 5) return []; // resolvePlatformMembership null
        return [];
      },
      insert: (table, val) => [val],
    });
    const mockApprovalProviderNull = {
      launchSudoApproval: async () => ({ approvalInstId: null }), // L179 null
    };
    const sudoSvcNullMem = new SudoService(dbSudoNullMem, complianceSvc, null, null, null, mockApprovalProviderNull);
    await sudoSvcNullMem.activate(
      { accountId: 'acc_no_mem', membershipId: null, isPlatformOperator: true },
      'Legitimate emergency maintenance check',
    );

    // SudoService: launchSudoApproval throws error without code (L181)
    let sudoReqErrStep = 0;
    const dbSudoErr = createMockDb({
      select: () => {
        sudoReqErrStep++;
        if (sudoReqErrStep === 1) return []; // findActive
        if (sudoReqErrStep === 2) return [{ id: 'sys_t', slug: 'system', isSystem: true, settings: { advancedSecurity: { sudoApprovalRequired: true } } }]; // readPlatformSettings
        if (sudoReqErrStep === 3) return []; // dup
        if (sudoReqErrStep === 4) return [{ id: 'sys_t', slug: 'system', isSystem: true }]; // resolvePlatformTenantId
        return [];
      },
      insert: (table, val) => [val],
    });
    const mockApprovalProviderErr = {
      launchSudoApproval: async () => { throw new Error('LAUNCH_NETWORK_FAIL'); },
    };
    const sudoSvcErr = new SudoService(dbSudoErr, complianceSvc, null, null, null, mockApprovalProviderErr);
    await assert.rejects(
      () => sudoSvcErr.activate(
        { accountId: 'acc_op', isPlatformOperator: true },
        'Valid reason exceeding eight characters',
      ),
      /LAUNCH_NETWORK_FAIL/,
    );

    // SudoService: grantElevation with findTenantAdminMemberIds returning [] (L291 false branch)
    let sudoGrantStep = 0;
    const dbSudoGrantNoAdmins = createMockDb({
      select: () => {
        sudoGrantStep++;
        if (sudoGrantStep === 1) return [{ id: 'biz_t', slug: 'biz', isSystem: false }]; // resolvePlatformTenantId (non-system tenant)
        if (sudoGrantStep === 2) return []; // findTenantAdminMemberIds empty (L291 false branch)
        return [];
      },
      insert: (table, val) => [val],
    });
    const mockChannelGrant = {
      sendMessage: async () => {},
    };
    const complianceSvcStdLocal = {
      getConfig: () => ({
        superAdmin: { elevationMaxMinutes: 60 },
        crossTenant: { notifyTenantAdmin: true },
      }),
    };
    const sudoSvcGrantNoAdmins = new SudoService(dbSudoGrantNoAdmins, complianceSvcStdLocal, null, null, mockChannelGrant);
    await sudoSvcGrantNoAdmins.grantElevation({
      accountId: 'op_grant_1',
      tenantId: 'biz_tenant_no_admins',
      reason: 'Direct sudo elevation test',
      via: 'direct',
    });

    // SudoService: grantElevation where channel.sendMessage throws error (L316)
    let sudoChannelFailStep = 0;
    const dbSudoChannelFail = createMockDb({
      select: () => {
        sudoChannelFailStep++;
        if (sudoChannelFailStep === 1) return [{ id: 'biz_t', slug: 'biz', isSystem: false }];
        if (sudoChannelFailStep === 2) return [{ memberId: 'm_adm_fail', accountId: 'acc_other' }]; // admin pairs
        return [];
      },
      insert: (table, val) => [val],
    });
    const mockChannelThrows = {
      sendMessage: async () => { throw new Error('CHANNEL_OFFLINE'); },
    };
    const sudoSvcChannelFail = new SudoService(dbSudoChannelFail, complianceSvc, null, null, mockChannelThrows);
    await sudoSvcChannelFail.grantElevation({
      accountId: 'op_grant_2',
      tenantId: 'biz_tenant_channel_fail',
      reason: 'Direct elevation test for channel error branch',
      via: 'direct',
    });

    // SudoService: handleApprovalTerminal where grantElevation throws (L357)
    let sudoTerminalStep = 0;
    const dbSudoTerminalThrow = createMockDb({
      select: () => {
        sudoTerminalStep++;
        if (sudoTerminalStep === 1) {
          return [{
            id: 'req_terminal_fail',
            status: 'pending',
            accountId: 'acc_term_fail',
            targetTenantId: 'biz_t',
            memberId: 'm_term',
            reason: 'Some reason',
            approvalInstId: 'pi_fail',
          }];
        }
        return [];
      },
    });
    const sudoSvcTerminalThrow = new SudoService(dbSudoTerminalThrow, complianceSvc);
    sudoSvcTerminalThrow.grantElevation = async () => { throw new Error('GRANT_ELEVATION_CRASH'); };
    await sudoSvcTerminalThrow.handleApprovalTerminal({
      defCode: 'approval_sudo',
      businessKey: 'req_terminal_fail',
      businessStatus: 'APPROVED',
    });

    // SudoService: decideRequest with comment = "   " on both APPROVED and REJECTED (L450, L467, L477)
    let sudoDecideStep = 0;
    const dbSudoDecideEmptyComment = createMockDb({
      select: () => {
        sudoDecideStep++;
        if (sudoDecideStep === 1) {
          return [{
            id: 'req_decide_1',
            status: 'pending',
            accountId: 'acc_applicant_1',
            targetTenantId: 'biz_t',
            reason: 'Emergency audit',
            approvalInstId: null,
          }];
        }
        if (sudoDecideStep === 2) {
          return [{
            id: 'req_decide_2',
            status: 'pending',
            accountId: 'acc_applicant_2',
            targetTenantId: 'biz_t',
            reason: 'Emergency check',
            approvalInstId: null,
          }];
        }
        return [];
      },
      update: (table, val) => [val],
    });
    const sudoSvcDecideEmptyComment = new SudoService(dbSudoDecideEmptyComment, complianceSvc);
    sudoSvcDecideEmptyComment.grantElevation = async () => ({ id: 'sess_decide', expiresAt: new Date().toISOString() });
    await sudoSvcDecideEmptyComment.decideRequest('op_approver', 'req_decide_1', true, '   ');
    await sudoSvcDecideEmptyComment.decideRequest('op_approver', 'req_decide_2', false, '   ');

    // SudoService: getStatus with ctx.tenantId null and pendingReq null (L536, L537)
    const dbSudoStatusNull = createMockDb({
      select: () => [],
    });
    const sudoSvcStatusNull = new SudoService(dbSudoStatusNull, complianceSvc);
    const statusNullRes = await sudoSvcStatusNull.status({
      accountId: 'op_status_null',
      tenantId: null,
      isPlatformOperator: true,
    });
    assert.equal(statusNullRes.tenantId, null);
    assert.equal(statusNullRes.pending, null);

    // SudoService: findTenantAdminMemberIds without excludeAccountId (L582)
    const dbFindAdminsNoExclude = createMockDb({
      select: () => [
        { memberId: 'm_adm_1', accountId: 'acc_1' },
        { memberId: 'm_adm_2', accountId: 'acc_2' },
      ],
    });
    const sudoSvcFindAdmins = new SudoService(dbFindAdminsNoExclude, complianceSvc);
    const adminIdsNoExclude = await sudoSvcFindAdmins.findTenantAdminMemberIds('t_sample');
    assert.deepEqual(adminIdsNoExclude, ['m_adm_1', 'm_adm_2']);

    // --- Final Edge Tests for 100% Coverage ---
    // 1. PlatformSettingsController.setOperator with sys = null (L510 false branch)
    let setOpNoSysStep = 0;
    const dbSetOpNoSys = createMockDb({
      select: () => {
        setOpNoSysStep++;
        if (setOpNoSysStep === 1) return [{ id: 'acc_no_sys', status: 'active', isPlatformOperator: false, displayName: 'SysOp' }];
        return []; // sys is null
      },
      update: () => [{ id: 'acc_no_sys', isPlatformOperator: true }],
    });
    const ctrlSetOpNoSys = new PlatformSettingsController(dbSetOpNoSys);
    await ctrlSetOpNoSys.setOperator({ accountId: 'op_caller' }, { accountId: 'acc_no_sys', isOperator: true });

    // 2. PlatformSettingsController.listAccounts with primaryIdentityId truthy (L670 true branch)
    let listAccIdentStep = 0;
    const dbListAccIdent = createMockDb({
      select: () => {
        listAccIdentStep++;
        if (listAccIdentStep === 1) {
          return [{ id: 'acc_p1', primaryIdentityId: 'ident_p1', deletedAt: null, isPlatformOperator: true }];
        }
        if (listAccIdentStep === 2) {
          return [{ id: 'ident_p1', accountId: 'acc_p1', type: 'email', value: 'admin@p1.local' }];
        }
        return [];
      },
    });
    const ctrlListAcc = new PlatformSettingsController(dbListAccIdent);
    const listAccRes = await ctrlListAcc.listAccounts();
    assert.equal(listAccRes[0].primaryIdentifier, 'admin@p1.local');
    assert.equal(listAccRes[0].identityType, 'email');

    // 3. SettingsService.listActiveAccounts with primaryIdentityId truthy (L407 true branch)
    let listActiveStep = 0;
    const dbListActiveIdent = createMockDb({
      select: () => {
        listActiveStep++;
        if (listActiveStep === 1) {
          return [{ id: 'acc_act_p1', displayName: 'Active User', primaryIdentityId: 'id_act_1', isPlatformOperator: false }];
        }
        if (listActiveStep === 2) {
          return [{ id: 'id_act_1', accountId: 'acc_act_p1', value: '13800000001' }];
        }
        return [];
      },
    });
    const settingsListActive = new SettingsService(dbListActiveIdent, complianceSvc, null);
    const activeAccs = await settingsListActive.listActiveAccounts();
    assert.equal(activeAccs[0].identifier, '13800000001');

    // 4. SettingsService.createByPlatform with dto.adminAccountId & empty displayName (L523, L668)
    let createPlatStep = 0;
    const dbCreatePlatSingleAdmin = createMockDb({
      select: () => {
        createPlatStep++;
        if (createPlatStep === 1) return []; // slug does not exist
        if (createPlatStep === 2) return [{ id: 'role_admin' }]; // admin role exists
        if (createPlatStep === 3) return [{ id: 'acc_single', displayName: '' }];
        return []; // membership does not exist -> triggers insert membership
      },
      insert: (t, v) => [{ id: 't_single_adm', ...v }],
      execute: async () => ({ rows: [] }),
    });
    const settingsCreatePlat = new SettingsService(dbCreatePlatSingleAdmin, complianceSvc, null);
    const createdSingleAdm = await settingsCreatePlat.createByPlatform({
      name: 'Tenant Single Admin',
      slug: 'tenant-single-admin',
      adminAccountId: 'acc_single', // L523 true branch
    });
    assert.ok(createdSingleAdm);

    // 4b. SettingsService.createByPlatform with truthy displayName (L668 truthy branch)
    let createPlatNamedStep = 0;
    const dbCreatePlatNamed = createMockDb({
      select: () => {
        createPlatNamedStep++;
        if (createPlatNamedStep === 1) return []; // slug check
        if (createPlatNamedStep === 2) return [{ id: 'role_admin' }]; // admin role exists
        if (createPlatNamedStep === 3) return [{ id: 'acc_named', displayName: 'Named Admin' }]; // account with displayName
        return []; // membership does not exist -> triggers insert membership
      },
      insert: (t, v) => [{ id: 't_named_adm', ...v }],
      execute: async () => ({ rows: [] }),
    });
    const settingsCreatePlatNamed = new SettingsService(dbCreatePlatNamed, complianceSvc, null);
    await settingsCreatePlatNamed.createByPlatform({
      name: 'Tenant Named Admin',
      slug: 'tenant-named-admin',
      adminAccountId: 'acc_named',
    });

    // 5. SettingsService.updateByPlatform with dto.adminAccountId & empty logo (L578, L587)
    let updPlatStep = 0;
    const dbUpdPlat = createMockDb({
      select: () => {
        updPlatStep++;
        if (updPlatStep === 1) {
          return [{ id: 't_upd_1', isSystem: false, status: 'active' }];
        }
        return [{ id: 'acc_upd_adm', displayName: 'Admin Name' }];
      },
      update: (t, v) => [{ id: 't_upd_1', status: 'active', ...v }],
      insert: (t, v) => [{ id: 'm_new', ...v }],
    });
    const settingsUpdPlat = new SettingsService(dbUpdPlat, complianceSvc, null);
    const updPlatRes = await settingsUpdPlat.updateByPlatform('t_upd_1', {
      adminAccountId: 'acc_upd_adm', // L578 true branch
      logo: '   ', // L587 empty logo triggers null
    });
    assert.ok(updPlatRes);

    // 6. SetupService: isCompleted() DB error propagates 503, getDbStatus with connected false
    const dbSetupThrow = {
      select: () => { throw new Error('DB_DOWN'); },
      execute: async (sql) => {
        const s = typeof sql === 'string' ? sql : sql?.text || '';
        if (s.includes('SELECT 1 as alive')) return { rows: [] };
        return { rows: [] };
      },
      transaction: async (cb) => cb(dbSetupThrow),
    };
    const setupThrow = new SetupService(dbSetupThrow, complianceSvc);
    await assert.rejects(
      () => setupThrow.isCompleted(),
      (err) => err.code === 'DB_UNAVAILABLE' && err.httpStatus === 503,
    );
    const dbSetupEmptyTable = {
      select: () => {
        throw new Error('relation "admin_tenants" does not exist');
      },
      execute: async () => ({ rows: [] }),
    };
    const statusDisconnected = await new SetupService(dbSetupEmptyTable, complianceSvc).getDbStatus();
    assert.equal(statusDisconnected.connected, false);

    // 7. SetupService.run with complianceSettings & tValue === value (L331, L363)
    let runMultiStep = 0;
    const dbSetupMultiSameIdent = createMockDb({
      select: () => {
        runMultiStep++;
        if (runMultiStep === 1) return []; // isCompleted false
        if (runMultiStep === 2) return []; // dup identity check: false
        if (runMultiStep === 3) return [{ slug: 'system', isSystem: true }]; // system tenant
        return [{ id: 'r_adm' }];
      },
      insert: (t, v) => [{ id: 'id_multi_' + Math.random(), ...v }],
      execute: async () => ({ rows: [] }),
    });
    const setupMultiSame = new SetupService(dbSetupMultiSameIdent, complianceSvc);
    const multiSameRes = await setupMultiSame.run({
      mode: 'multiTenant',
      admin: {
        identifier: '13899998888',
        password: 'Password123!',
      },
      complianceSettings: { superAdminMfaRequired: true }, // L331 true branch
      initialTenant: {
        tenantName: 'Same Tenant',
        slug: 'same-tenant',
        admin: {
          identifier: '13899998888', // tValue === value -> L363 false branch
          password: 'Password123!',
        },
      },
    });
    assert.ok(multiSameRes.ok);

    // 8. SudoService: activate with non-system tenant and 0 admin member IDs (L291 false branch)
    const complianceSvcStandard = {
      getConfig: () => ({
        crossTenant: { notifyTenantAdmin: true },
        superAdmin: { elevationMaxMinutes: 60 },
        sudo: { maxDurationMinutes: 60, promptIntervalMinutes: 15, approvalRequired: false },
        advancedSecurity: {},
      }),
      getEffectiveConfig: async () => ({
        crossTenant: { notifyTenantAdmin: true },
        superAdmin: { elevationMaxMinutes: 60 },
        sudo: { maxDurationMinutes: 60, promptIntervalMinutes: 15, approvalRequired: false },
        advancedSecurity: {},
      }),
    };
    let sudoNoAdminsStep = 0;
    const dbSudoNoAdmins = createMockDb({
      select: () => {
        sudoNoAdminsStep++;
        if (sudoNoAdminsStep === 1) return []; // findActive null
        if (sudoNoAdminsStep === 2) return [{ id: 't_biz_empty', isSystem: false }]; // non-system tenant
        return []; // findTenantAdminMemberIds returns [] -> L291 false branch
      },
      insert: (t, v) => [{ id: 'sess_sudo_no_adm', ...v }],
    });
    const sudoSvcNoAdmins = new SudoService(dbSudoNoAdmins, complianceSvcStandard, null, null, mockChannelGrant);
    const actNoAdminsRes = await sudoSvcNoAdmins.activate(
      { accountId: 'op_biz_1', tenantId: 't_biz_empty', isPlatformOperator: true },
      'Reason with sufficient length for audit',
    );
    assert.ok(actNoAdminsRes);

    // 9. SudoService: activate with channel throwing error (L316 catch branch)
    let sudoThrowStep = 0;
    const dbSudoThrowChan = createMockDb({
      select: () => {
        sudoThrowStep++;
        if (sudoThrowStep === 1) return []; // findActive null
        if (sudoThrowStep === 2) return [{ id: 't_biz_throw', isSystem: false }]; // non-system tenant
        return [{ memberId: 'm_biz_1', accountId: 'acc_biz_1' }]; // adminMemberIds has 1
      },
      insert: (t, v) => [{ id: 'sess_sudo_throw', ...v }],
    });
    const mockChannelThrow = {
      sendMessage: async () => { throw new Error('CHANNEL_CRASH'); }, // L316
    };
    const sudoSvcThrowChan = new SudoService(dbSudoThrowChan, complianceSvcStandard, null, null, mockChannelThrow);
    const actThrowRes = await sudoSvcThrowChan.activate(
      { accountId: 'op_biz_2', tenantId: 't_biz_throw', isPlatformOperator: true },
      'Reason with sufficient length for audit',
    );
    assert.ok(actThrowRes);

    // 10. SudoService: decideRequest with non-empty comment (L467, L477 true branch)
    const dbSudoDecideComment = createMockDb({
      select: () => [{
        id: 'req_decide_comment',
        status: 'pending',
        accountId: 'acc_applicant_c',
        targetTenantId: 'biz_t',
        reason: 'Emergency check',
        approvalInstId: null,
      }],
      update: (table, val) => [val],
    });
    const sudoSvcDecideComment = new SudoService(dbSudoDecideComment, complianceSvc);
    await sudoSvcDecideComment.decideRequest('op_approver', 'req_decide_comment', false, 'Explicit rejection comment for testing');
  }

  console.log('✓ PlatformSettingsController & SettingsService edge branches passed');
}
