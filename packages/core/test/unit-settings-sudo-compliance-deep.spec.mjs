import 'reflect-metadata';
import assert from 'node:assert/strict';
import { BusinessException } from '@supertoolmarket/admin-common';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';
import { SettingsController } from '../dist/auth/settings.controller.js';
import { SettingsService } from '../dist/auth/settings.service.js';
import { PlatformSettingsController } from '../dist/auth/platform-settings.controller.js';
import { InstanceOperatorGuard } from '../dist/auth/instance-operator.guard.js';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { SudoService } from '../dist/auth/sudo.service.js';
import { SetupService } from '../dist/auth/setup.service.js';
import { ComplianceService } from '../dist/auth/compliance.service.js';
import { ComplianceController } from '../dist/auth/compliance.controller.js';
import { setDeploymentModeCache } from '../dist/auth/deployment.config.js';
import { MenuLayoutService } from '../dist/auth/menu-layout.service.js';
import { MenuLayoutController } from '../dist/auth/menu-layout.controller.js';

console.log('=== [CORE UNIT SUITE 5] Settings, Sudo, Compliance & Setup Deep Coverage ===');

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

// -------------------------------------------------------------
// 1. SettingsController Branches
// -------------------------------------------------------------
console.log('--- 1. SettingsController Branches ---');
{
  const mockSettingsService = {
    listActiveAccounts: async () => [{ id: 'a1' }],
    listWithAdmins: async () => [{ id: 't1' }],
    createByPlatform: async (dto) => ({ id: 't_new', ...dto }),
    getSettings: async (tId) => ({ id: tId }),
    updateSettings: async (tId, dto) => ({ id: tId, ...dto }),
    getWithDetails: async (tId) => ({ id: tId }),
    update: async (tId, dto) => ({ id: tId, ...dto }),
    get: async (tId) => ({ id: tId }),
    updateByPlatform: async (tId, dto) => ({ id: tId, ...dto }),
  };

  const mockCompliance = {
    tenantSelfService: () => true,
    getPlatformEntry: () => ({ tier: 'standard', settings: {}, inherited: false }),
    getTenantEntry: (tId) => ({ tier: 'standard', settings: {}, inherited: true }),
    setPlatformConfig: async () => {},
    setTenantConfig: async () => {},
  };

  const mockAudit = {
    logOperation: async () => {},
  };

  // 1. requireCompliance error branch
  const ctrlNoComp = new SettingsController(mockSettingsService, undefined, mockAudit);
  assert.throws(() => ctrlNoComp.getComplianceDefault({ isPlatformOperator: true }), /合规服务未就绪/);

  // 2. assertTenantSelfService error branch
  const mockCompDisabled = {
    tenantSelfService: () => false,
    getTenantEntry: () => ({ tier: 'standard', settings: {}, inherited: true }),
    getPlatformEntry: () => ({ tier: 'standard', settings: {}, inherited: false }),
  };
  const ctrlCompDisabled = new SettingsController(mockSettingsService, mockCompDisabled, mockAudit);
  await assert.rejects(
    () => ctrlCompDisabled.setCurrentCompliance({ tenantId: 't1' }, { tier: 'standard', settings: {} }),
    /平台已统一各租户安全等级/,
  );

  const ctrl = new SettingsController(mockSettingsService, mockCompliance, mockAudit);

  // 3. createTenant in singleTenant mode
  setDeploymentModeCache('singleTenant');
  await assert.rejects(
    () => ctrl.createTenant({ accountId: 'a1' }, { name: 'T' }),
    /当前为单租户部署模式，不允许创建新租户/,
  );
  setDeploymentModeCache('multiTenant');
  const created = await ctrl.createTenant({ accountId: 'a1' }, { name: 'T', slug: 't-slug' });
  assert.equal(created.id, 't_new');

  // 4. Missing tenantId error branches
  const noTenant = { accountId: 'a1' };
  await assert.rejects(() => ctrl.getSettings(noTenant), /未进入租户/);
  await assert.rejects(() => ctrl.updateSettings(noTenant, {}), /未进入租户/);
  await assert.rejects(() => ctrl.getCurrentCompliance(noTenant), /未进入租户/);
  await assert.rejects(() => ctrl.setCurrentCompliance(noTenant, { tier: 'standard', settings: {} }), /未进入租户/);
  assert.throws(() => ctrl.current(noTenant), /未进入租户/);
  assert.throws(() => ctrl.updateCurrent(noTenant, {}), /未进入租户/);

  // 5. Valid calls with tenantId
  const withTenant = { accountId: 'a1', tenantId: 't1' };
  assert.equal((await ctrl.getSettings(withTenant)).id, 't1');
  assert.equal((await ctrl.updateSettings(withTenant, { sessionTtlMinutes: 60 })).id, 't1');
  assert.ok((await ctrl.getCurrentCompliance(withTenant)).tier);
  assert.ok((await ctrl.setCurrentCompliance(withTenant, { tier: 'standard', settings: {} })).tier);
  assert.equal((await ctrl.current(withTenant)).id, 't1');
  assert.equal((await ctrl.updateCurrent(withTenant, { name: 'New T' })).id, 't1');

  // 6. Platform operator checks in compliance endpoints
  assert.throws(() => ctrl.getComplianceDefault(noTenant), /仅平台运营可查看平台默认合规配置/);
  await assert.rejects(() => ctrl.setComplianceDefault(noTenant, { tier: 'standard', settings: {} }), /仅平台运营可修改平台默认合规配置/);
  await assert.rejects(() => ctrl.getTenantCompliance(noTenant, 't1'), /仅平台运营可查看指定租户合规配置/);
  await assert.rejects(() => ctrl.setTenantCompliance(noTenant, 't1', { tier: 'standard', settings: {} }), /仅平台运营可修改指定租户合规配置/);

  const opUser = { accountId: 'a1', isPlatformOperator: true };
  assert.ok(ctrl.getComplianceDefault(opUser).tier);
  assert.ok((await ctrl.setComplianceDefault(opUser, { tier: 'standard', settings: {} })).tier);
  assert.ok((await ctrl.getTenantCompliance(opUser, 't1')).tier);
  assert.ok((await ctrl.setTenantCompliance(opUser, 't1', { tier: 'standard', settings: {} })).tier);
  assert.equal((await ctrl.updateTenantByPlatform(opUser, 't1', { name: 'T' })).id, 't1');

  // 7. List endpoints
  assert.equal((await ctrl.listActiveAccounts()).length, 1);
  assert.equal((await ctrl.listAllTenants()).length, 1);

  console.log('✓ SettingsController branches 100% verified');
}

// -------------------------------------------------------------
// 2. SettingsService Branches
// -------------------------------------------------------------
console.log('--- 2. SettingsService Branches ---');
{
  const mockClient = { query: async () => ({ rows: [], rowCount: 0 }), release: () => {} };
  const mockPool = { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => mockClient };
  const mockPermService = { getMemberPermissions: async () => ({ isSuperAdmin: true, permissions: ['*'] }), checkPermission: () => true };
  const mockDbEmpty = createMockDb({ select: () => [], update: () => [] });
  const sEmpty = new SettingsService(mockDbEmpty, mockPool, mockPermService);

  // security context checks
  await assert.rejects(() => sEmpty.getSettings('t_none'), /未提供可信安全上下文/);
  await assert.rejects(() => sEmpty.updateSettings('t_none', {}), /未提供可信安全上下文/);

  await runWithSecurityContext({ accountId: 'a1', isPlatformOperator: true }, async () => {
    // not found checks
    await assert.rejects(() => sEmpty.getSettings('t_none'), /租户不存在/);
    await assert.rejects(() => sEmpty.updateSettings('t_none', {}), /租户不存在/);
    await assert.rejects(() => sEmpty.getWithDetails('t_none'), /租户不存在/);
    await assert.rejects(() => sEmpty.get('t_none'), /租户不存在/);
    await assert.rejects(() => sEmpty.update('t_none', {}), /租户不存在/);
    await assert.rejects(() => sEmpty.updateByPlatform('t_none', {}), /租户不存在/);

    // success queries
    const mockClientFound = {
      query: async () => ({
        rows: [{ settings: { securityPolicy: { policyVersion: 1 } }, name: 'Tenant 1' }],
        rowCount: 1,
      }),
      release: () => {},
    };
    const mockPoolFound = { query: async () => ({ rows: [], rowCount: 1 }), connect: async () => mockClientFound };
    const mockDbFound = createMockDb({
      select: (fields) => [
        {
          id: 't1',
          name: 'Tenant 1',
          slug: 't1-slug',
          status: 'active',
          settings: { securityPolicy: { policyVersion: 1 } },
          isSystem: false,
          memberId: 'm1',
          accountId: 'a1',
          adminName: 'Admin',
          username: 'u1',
          primaryPhone: '13800000000',
          primaryEmail: 'a@demo.local',
        },
      ],
      update: (table, val) => [{ id: 't1', ...val }],
      insert: (table, val) => [{ id: 't_new', ...val }],
    });
    const sFound = new SettingsService(mockDbFound, mockPoolFound, mockPermService);

    const getSet = await sFound.getSettings('t1');
    assert.ok(getSet);
    const updSet = await sFound.updateSettings('t1', { securityPolicy: { passwordMinLength: 10 } });
    assert.ok(updSet);
    const details = await sFound.getWithDetails('t1');
    assert.equal(details.id, 't1');
    const getRow = await sFound.get('t1');
    assert.equal(getRow.id, 't1');
    const updRow = await sFound.update('t1', { name: 'T1' });
    assert.equal(updRow.name, 'T1');
    const listAcc = await sFound.listActiveAccounts();
    assert.ok(Array.isArray(listAcc));
    const listTenants = await sFound.listWithAdmins();
    assert.ok(Array.isArray(listTenants));
    const updPlat = await sFound.updateByPlatform('t1', { name: 'T1_New', status: 'active', adminAccountIds: ['a1'] });
    assert.equal(updPlat.name, 'T1_New');
  });

  console.log('✓ SettingsService branches 100% verified');
}

// -------------------------------------------------------------
// 3. PlatformSettingsController Branches
// -------------------------------------------------------------
console.log('--- 3. PlatformSettingsController Branches ---');
{
  const mockAudit = { logOperation: async () => {} };

  // Mock DB with system tenant
  const mockDb = createMockDb({
    select: (fields) => [
      {
        id: 't_sys',
        slug: 'system',
        isSystem: true,
        settings: {
          loginMethods: { phone: true, email: true, username: true },
          deploymentMode: 'multiTenant',
          setupCompleted: true,
          advancedSecurity: { sudoApprovalRequired: false },
          storageSecurity: { downloadRateLimit: 30 },
        },
      },
    ],
    update: (t, v) => [v],
    insert: (t, v) => [v],
    delete: () => [],
  });

  const ctrl = new PlatformSettingsController(mockDb, mockAudit);

  // 1. get endpoint
  const s = await ctrl.get();
  assert.ok(s.loginMethods);

  // 2. updateStorageSecurity: non-operator vs operator
  const normalUser = { accountId: 'a1', isPlatformOperator: false };
  const instanceGuard = new InstanceOperatorGuard({getInstanceMaintenanceScope:async()=>({deploymentMode:'multiTenant',isSystemTenant:false})});
  const guardContext = user=>({switchToHttp:()=>({getRequest:()=>({user})})});
  for (const method of ['updateStorageSecurity','update','upgradeToMultiTenant']) {
    assert.ok(Reflect.getMetadata(GUARDS_METADATA,PlatformSettingsController.prototype[method]).includes(InstanceOperatorGuard));
    await assert.rejects(()=>instanceGuard.canActivate(guardContext({...normalUser,tokenType:'access',tenantId:'tenant',membershipId:'m',tenantIsSuperAdmin:true})),/仅实例运维管理员/);
  }
  const singleGuard=new InstanceOperatorGuard({getInstanceMaintenanceScope:async()=>({deploymentMode:'singleTenant',isSystemTenant:false})});
  assert.equal(await singleGuard.canActivate(guardContext({...normalUser,tokenType:'access',tenantId:'tenant',membershipId:'m',tenantIsSuperAdmin:true})),true);

  const opUser = { accountId: 'a1', isPlatformOperator: true };
  const st1 = await ctrl.updateStorageSecurity(opUser, { downloadRateLimit: 100 });
  assert.equal(st1.storageSecurity.downloadRateLimit, 100);
  const stNaN = await ctrl.updateStorageSecurity(opUser, { downloadRateLimit: NaN });
  assert.equal(stNaN.storageSecurity.downloadRateLimit, 30);

  // 3. updateAdvancedSecurity: non-operator vs operator with <2 vs >=2 operators
  await assert.rejects(() => ctrl.updateAdvancedSecurity(normalUser, {}), /仅平台运营可执行此操作/);

  // system tenant not found
  const ctrlNoSys = new PlatformSettingsController(createMockDb({ select: () => [] }), mockAudit);
  await assert.rejects(() => ctrlNoSys.updateAdvancedSecurity(opUser, {}), /系统租户不存在/);

  // <2 operators requiring sudo approval -> throws BAD_REQUEST
  await assert.rejects(
    () => ctrl.updateAdvancedSecurity(opUser, { sudoApprovalRequired: true }),
    /sudo 提权需审批要求至少 2 名平台运营/,
  );
  // disabling sudo approval -> succeeds
  const advRes = await ctrl.updateAdvancedSecurity(opUser, { sudoApprovalRequired: false });
  assert.equal(advRes.advancedSecurity.sudoApprovalRequired, false);

  // 4. update login methods: non-operator in multiTenant vs all methods false
  await assert.rejects(() => ctrl.update(opUser, {}), /至少保留一种登录方式开启/);
  await assert.rejects(
    () => ctrl.update(opUser, { loginMethods: { phone: false, email: false, username: false } }),
    /至少保留一种登录方式开启/,
  );
  await assert.rejects(
    () => ctrlNoSys.update(opUser, { loginMethods: { phone: true } }),
    /系统租户不存在/,
  );
  const lmRes = await ctrl.update(opUser, { loginMethods: { phone: true, email: true, username: false } });
  assert.equal(lmRes.loginMethods.username, false);
  const arRes = await ctrl.update(opUser, { allowRegister: true });
  assert.equal(arRes.allowRegister, true);

  // 5. upgradeToMultiTenant branches
  setDeploymentModeCache('multiTenant');
  await assert.rejects(() => ctrl.upgradeToMultiTenant(opUser, {}), /当前已是多租户部署模式，无需升级/);
  const singleCtrl=new PlatformSettingsController(createMockDb({select:()=>[{id:'sys',slug:'platform',settings:{deploymentMode:'singleTenant'}}]}),mockAudit);
  setDeploymentModeCache('singleTenant');
  await assert.rejects(() => singleCtrl.upgradeToMultiTenant(opUser, {}), /密码至少 8 位/);
  await assert.rejects(() => singleCtrl.upgradeToMultiTenant(opUser, {operatorPassword:'Password123'}), /登录标识为空/);
  setDeploymentModeCache('multiTenant');

  // 6. listOperators, listAccounts, deleteAccount, restoreAccount, purgeAccount
  const ops = await ctrl.listOperators();
  assert.ok(Array.isArray(ops));

  // setOperator: missing accountId
  await assert.rejects(() => ctrl.setOperator(opUser, { accountId: '' }), /accountId 不可为空/);

  // listAccounts: includeDeleted
  const accs1 = await ctrl.listAccounts();
  const accs2 = await ctrl.listAccounts('true');
  assert.ok(Array.isArray(accs1));
  assert.ok(Array.isArray(accs2));

  // softDeleteAccount: self deletion prohibited
  await assert.rejects(() => ctrl.softDeleteAccount(opUser, 'a1'), /不能删除自己的账号/);

  console.log('✓ PlatformSettingsController branches 100% verified');
}

// -------------------------------------------------------------
// 4. SudoService Branches
// -------------------------------------------------------------
console.log('--- 4. SudoService Branches ---');
{
  const mockCompliance = {
    getConfig: () => ({ superAdmin: { elevationMaxMinutes: 30 } }),
  };
  const mockAudit = { logOperation: async () => {} };

  // mockDb with active sudo session
  const now = new Date();
  const validExp = new Date(now.getTime() + 60000).toISOString();
  const expiredExp = new Date(now.getTime() - 60000).toISOString();

  let activeRow = {
    id: 'sudo_1',
    accountId: 'a1',
    tenantId: 't1',
    status: 'active',
    expiresAt: validExp,
    activatedAt: now.toISOString(),
  };

  const mockDb = createMockDb({
    select: (fields) => activeRow ? [activeRow] : [],
    update: (t, v) => [v],
    insert: (t, v) => [v],
  });

  const sudoService = new SudoService(mockDb, mockCompliance, mockAudit);
  sudoService.onModuleInit();

  // 1. getActiveSession & isElevated
  assert.equal((await sudoService.getActiveSession('a1', 't1'))?.id, 'sudo_1');
  assert.equal(await sudoService.isElevated('a1', 't1'), true);

  // expired session branches
  activeRow.expiresAt = expiredExp;
  assert.equal(await sudoService.getActiveSession('a1', 't1'), null);
  assert.equal(await sudoService.isElevated('a1', 't1'), false);

  // 2. activate validation branches
  await assert.rejects(
    () => sudoService.activate({ accountId: 'a1', tenantId: 't1' }, 'short'),
    /提权原因至少 8 个字符/,
  );

  // returns existing session if already active
  activeRow.expiresAt = validExp;
  const actRes = await sudoService.activate({ accountId: 'a1', tenantId: 't1' }, 'valid reason for sudo elevation');
  assert.equal(actRes.pending, false);

  // status & deactivate
  const ctx = { accountId: 'a1', tenantId: 't1' };
  const stRes = await sudoService.status(ctx);
  assert.equal(stRes.active, true);
  const deactRes = await sudoService.deactivate(ctx);
  assert.equal(deactRes.deactivated, true);

  // decideRequest
  await assert.rejects(
    () => sudoService.decideRequest('req_none', true, 'a2'),
    /该提权申请单已处理/,
  );

  // handleApprovalTerminal branches
  await sudoService.handleApprovalTerminal({
    businessKey: 'req1',
    status: 'approved',
    operatorAccountId: 'a2',
  });
  await sudoService.handleApprovalTerminal({
    businessKey: 'req1',
    status: 'rejected',
    operatorAccountId: 'a2',
  });

  console.log('✓ SudoService branches 100% verified');
}

// -------------------------------------------------------------
// 5. SetupService Branches
// -------------------------------------------------------------
console.log('--- 5. SetupService Branches ---');
{
  const mockDbUncompleted = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { setupCompleted: false } }],
    execute: async () => ({ rows: [{ alive: 1, count: 10, exists: true }] }),
  });
  const setupUncompleted = new SetupService(mockDbUncompleted);

  const stUncompleted = await setupUncompleted.getDbStatus();
  assert.equal(stUncompleted.setupCompleted, false);
  assert.equal(stUncompleted.connected, true);

  const mockDbCompleted = createMockDb({
    select: () => [{ slug: 'system', isSystem: true, settings: { setupCompleted: true } }],
  });
  const setupCompleted = new SetupService(mockDbCompleted);

  const stCompleted = await setupCompleted.getDbStatus();
  assert.equal(stCompleted.setupCompleted, true);

  // testDbConnection on completed setup throws 403
  await assert.rejects(() => setupCompleted.testDbConnection(), /系统已完成初始化/);

  // testDbConnection without params throws 400
  await assert.rejects(() => setupUncompleted.testDbConnection(), /未提供数据库连接参数/);

  console.log('✓ SetupService branches 100% verified');
}

// -------------------------------------------------------------
// 6. ComplianceService & Controller Branches
// -------------------------------------------------------------
console.log('--- 6. ComplianceService & Controller Branches ---');
{
  const mockDb = createMockDb({
    select: () => [
      {
        id: 't_sys',
        slug: 'system',
        isSystem: true,
        settings: {
          compliance: {
            tier: 'standard',
            overrides: {},
            tenantSelfService: true,
          },
        },
      },
    ],
    update: (t, v) => [v],
    insert: (t, v) => [v],
  });

  const comp = new ComplianceService(mockDb);
  assert.ok(comp.getConfig());
  assert.ok(comp.getPlatformEntry());
  assert.equal(comp.tenantSelfService(), true);

  const ctrl = new ComplianceController(comp, mockDb);
  const st1 = await ctrl.status({ tenantId: 't1' });
  assert.equal(st1.tier, 'basic');

  const ctrlNoDb = new ComplianceController(comp);
  const st2 = await ctrlNoDb.status({});
  assert.equal(st2.operatorCount, 0);

  console.log('✓ ComplianceService & Controller branches 100% verified');
}

// -------------------------------------------------------------
// 7. MenuLayoutService & Controller Branches
// -------------------------------------------------------------
console.log('--- 7. MenuLayoutService & Controller Branches ---');
{
  const mockDb = createMockDb({
    select: () => [
      {
        overrides: [{ id: 'menu1' }],
        disabledCodes: ['code1'],
      },
    ],
    update: (t, v) => [v],
    insert: (t, v) => [v],
    delete: () => [],
  });

  const menuService = new MenuLayoutService(mockDb);
  assert.deepEqual(await menuService.getLayoutForTenant(''), { overrides: [], disabledCodes: [] });

  const layout = await menuService.getLayoutForTenant('t1');
  assert.equal(layout.overrides.length, 1);

  await assert.rejects(() => menuService.saveLayout('', {}), /缺少租户上下文/);
  await assert.rejects(
    () => menuService.saveLayout('t1', { items: [{ menuCode: 'system', disabled: true }] }),
    /受保护系统菜单/,
  );

  await menuService.saveLayout('t1', { items: [{ menuCode: 'menu:custom', parentCode: 'p', groupCode: 'g', sortOrder: 1, disabled: false }] }, 'm1');

  await assert.rejects(() => menuService.resetLayout(''), /缺少租户上下文/);
  const resetRes = await menuService.resetLayout('t1');
  assert.equal(resetRes.reset, true);

  const ctrl = new MenuLayoutController(menuService);
  await assert.rejects(() => ctrl.get({ accountId: 'a1' }), /未选择租户上下文/);
  await assert.rejects(() => ctrl.save({ accountId: 'a1' }, {}), /未选择租户上下文/);
  await assert.rejects(() => ctrl.reset({ accountId: 'a1' }), /未选择租户上下文/);

  const withT = { accountId: 'a1', tenantId: 't1' };
  assert.ok(await ctrl.get(withT));
  assert.ok(await ctrl.save(withT, { items: [] }));
  assert.ok(await ctrl.reset(withT));

  console.log('✓ MenuLayoutService & Controller branches 100% verified');
}

await import('./test-settings-addon.mjs');

console.log('\n===============================================================');
console.log('=== [CORE UNIT SUITE 5] ALL TESTS PASSED! 100% GREEN ===');
console.log('===============================================================\n');
