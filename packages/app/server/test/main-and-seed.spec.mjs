import 'reflect-metadata';
import assert from 'node:assert/strict';
import { of, firstValueFrom } from 'rxjs';
import { SystemController, TransformInterceptor, bootstrap, validateCorsOrigin, createCorsOriginValidator, checkAndRunMainCli } from '../main.ts';
import { runSeed, checkAndRunSeedCli } from '../seed.ts';
import pg from 'pg';

console.log('=== [SUITE APP-MAIN-SEED] Testing main.ts and seed.ts ===');

const systemCtrl = new SystemController();
const health = systemCtrl.getHealth();
assert.equal(health.status, 'ok');
assert.equal(health.service, 'admin2-app-server');
assert.ok(health.timestamp);
assert.ok(health.isolation.database);

const info = systemCtrl.getInfo();
assert.equal(info.systemName, 'Admin 2.0 Enterprise Control Center');
assert.equal(info.isInitialized, true);
assert.equal(info.modules.length, 4);
console.log('✓ SystemController 测试通过');

const mockReflectorBypass = {
  getAllAndOverride: () => true,
};
const bypassInterceptor = new TransformInterceptor(mockReflectorBypass);
const bypassContext = {
  getHandler: () => {},
  getClass: () => {},
};
const mockCallHandler = {
  handle: () => of({ myData: 'raw' }),
};
const bypassResult$ = bypassInterceptor.intercept(bypassContext, mockCallHandler);
const bypassRes = await firstValueFrom(bypassResult$);
assert.deepEqual(bypassRes, { myData: 'raw' });

const mockReflectorTransform = {
  getAllAndOverride: () => false,
};
const transformInterceptor = new TransformInterceptor(mockReflectorTransform);
const transformResult$ = transformInterceptor.intercept(bypassContext, mockCallHandler);
const transformRes = await firstValueFrom(transformResult$);
assert.deepEqual(transformRes, { code: 200, data: { myData: 'raw' }, message: 'ok' });
console.log('✓ TransformInterceptor 测试通过');

let corsAllowed1 = false;
validateCorsOrigin(undefined, ['http://localhost:8088'], (err, allow) => {
  assert.equal(err, null);
  corsAllowed1 = allow;
});
assert.equal(corsAllowed1, true);

let corsAllowed2 = false;
validateCorsOrigin('http://localhost:8088', ['http://localhost:8088'], (err, allow) => {
  assert.equal(err, null);
  corsAllowed2 = allow;
});
assert.equal(corsAllowed2, true);

let corsBlocked = false;
validateCorsOrigin('http://evil.com', ['http://localhost:8088'], (err, allow) => {
  assert.ok(err?.message?.includes('CORS blocked'));
  corsBlocked = true;
});
assert.equal(corsBlocked, true);

const originValidator = createCorsOriginValidator(['http://localhost:8088']);
let validatorAllowed = false;
originValidator('http://localhost:8088', (err, allow) => {
  assert.equal(err, null);
  validatorAllowed = allow;
});
assert.equal(validatorAllowed, true);
console.log('✓ validateCorsOrigin 与 createCorsOriginValidator 测试通过');

process.env.TRUST_PROXY = '127.0.0.1';
process.env.ALLOWED_ORIGINS = 'http://trusted1.local, http://trusted2.local';
const appWithProxy = await bootstrap();
assert.ok(appWithProxy);

delete process.env.TRUST_PROXY;
delete process.env.ALLOWED_ORIGINS;
const appWithListen = await bootstrap({ listen: 0 });
assert.ok(appWithListen);

await appWithProxy.close();
await appWithListen.close();

assert.equal(checkAndRunMainCli(undefined), null);
assert.equal(checkAndRunMainCli('other.ts'), null);
const appFromCli = await checkAndRunMainCli('server/main.ts', bootstrap, 0);
assert.ok(appFromCli);
await appFromCli.close();

const origExit = process.exit;
const origConsoleError = console.error;
let mainExitCode = null;
try {
  process.exit = (code) => { mainExitCode = code; };
  console.error = () => {};
  await checkAndRunMainCli('server/main.ts', () => Promise.reject(new Error('forced main bootstrap error')));
  assert.equal(mainExitCode, 1);
} finally {
  process.exit = origExit;
  console.error = origConsoleError;
}
console.log('✓ main.ts bootstrap 与 CLI 分支测试通过');

const testPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

try {
  await runSeed(testPool);
  await runSeed();
  console.log('✓ seed.ts 实库双跑测试通过');

  const mockInsertRet = [{
    id: 'mock_gen_id',
    name: 'mock_name',
    accountId: 'mock_acc_id',
    username: 'mock_user',
    status: 'active',
  }];
  const mockEmptyDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        returning: async () => mockInsertRet,
        then: (resolve) => Promise.resolve(mockInsertRet).then(resolve),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => {},
      }),
    }),
  };
  await runSeed(testPool, mockEmptyDb);
  console.log('✓ seed.ts 纯净冷库全插入分支打通');

  let adminOccupiedErr = null;
  try {
    let sc = 0;
    const mockDbAdmin = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              sc++;
              if (sc === 1) return [{ id: 't_demo', name: 'demo' }];
              if (sc === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
              if (sc === 3) return [{ id: 'ident_admin', accountId: 'conflict_acc' }];
              return [];
            },
          }),
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: 'mock_row' }] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    await runSeed(testPool, mockDbAdmin);
  } catch (err) {
    adminOccupiedErr = err;
  }
  assert.ok(adminOccupiedErr?.message?.includes('已被其他账号绑定'));

  let roleNotSystemErr = null;
  try {
    let sc = 0;
    const mockDbRole = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              sc++;
              if (sc === 1) return [{ id: 't_demo', name: 'demo' }];
              if (sc === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
              if (sc === 3) return [{ id: 'ident_admin', accountId: 'super_acc' }];
              if (sc === 4) return [{ id: 'ident_mgr', accountId: 'mgr_acc' }];
              if (sc === 5) return [{ id: 'ident_lixiao', accountId: 'mgr_acc' }];
              if (sc === 6) return [{ id: 'mem_mgr', tenantId: 't_demo', accountId: 'mgr_acc', username: 'lixiao' }];
              if (sc === 7) return [{ id: 'r_admin', tenantId: 't_demo', code: 'admin', isSystem: false }];
              return [];
            },
          }),
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: 'mock_row' }] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    await runSeed(testPool, mockDbRole);
  } catch (err) {
    roleNotSystemErr = err;
  }
  assert.ok(roleNotSystemErr?.message?.includes('存在同名非系统内置角色'));

  let mgrOccupiedErr = null;
  try {
    let sc = 0;
    const mockDbMgr = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              sc++;
              if (sc === 1) return [{ id: 't_demo', name: 'demo' }];
              if (sc === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
              if (sc === 3) return [{ id: 'ident_admin', accountId: 'super_acc' }];
              if (sc === 4) return [{ id: 'ident_mgr', accountId: 'mgr_acc' }];
              if (sc === 5) return [{ id: 'ident_lixiao', accountId: 'conflict_acc' }];
              return [];
            },
          }),
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: 'mock_row' }] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    await runSeed(testPool, mockDbMgr);
  } catch (err) {
    mgrOccupiedErr = err;
  }
  assert.ok(mgrOccupiedErr?.message?.includes('已被其他账号绑定'));

  let memberOccupiedErr = null;
  try {
    let sc = 0;
    const mockDbMemOcc = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              sc++;
              if (sc === 1) return [{ id: 't_demo', name: 'demo' }];
              if (sc === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
              if (sc === 3) return [{ id: 'ident_admin', accountId: 'super_acc' }];
              if (sc === 4) return [{ id: 'ident_mgr', accountId: 'mgr_acc' }];
              if (sc === 5) return [{ id: 'ident_lixiao', accountId: 'mgr_acc' }];
              if (sc === 6) return []; // mgrMember not found
              if (sc === 7) return [{ id: 'mem_other', accountId: 'other_acc' }]; // existingUserMember exists!
              return [];
            },
          }),
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: 'mock_row' }] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    await runSeed(testPool, mockDbMemOcc);
  } catch (err) {
    memberOccupiedErr = err;
  }
  assert.ok(memberOccupiedErr?.message?.includes('已被其他成员占用'));

  let wrongUsernameErr = null;
  try {
    let sc = 0;
    const mockDbWrongUser = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              sc++;
              if (sc === 1) return [{ id: 't_demo', name: 'demo' }];
              if (sc === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
              if (sc === 3) return [{ id: 'ident_admin', accountId: 'super_acc' }];
              if (sc === 4) return [{ id: 'ident_mgr', accountId: 'mgr_acc' }];
              if (sc === 5) return [{ id: 'ident_lixiao', accountId: 'mgr_acc' }];
              if (sc === 6) return [{ id: 'mem_mgr', tenantId: 't_demo', accountId: 'mgr_acc', username: 'wrong_username' }];
              return [];
            },
          }),
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: 'mock_row' }] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    await runSeed(testPool, mockDbWrongUser);
  } catch (err) {
    wrongUsernameErr = err;
  }
  assert.ok(wrongUsernameErr?.message?.includes('用户名不符'));

  let roleUpdated = false;
  let wildcardInserted = false;
  let scF = 0;
  const mockDbRoleFix = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            scF++;
            if (scF === 1) return [{ id: 't_demo', name: 'demo' }];
            if (scF === 2) return [{ id: 'ident_super', accountId: 'super_acc' }];
            if (scF === 3) return [{ id: 'ident_admin', accountId: 'super_acc' }];
            if (scF === 4) return [{ id: 'ident_mgr', accountId: 'mgr_acc' }];
            if (scF === 5) return [{ id: 'ident_lixiao', accountId: 'mgr_acc' }];
            if (scF === 6) return [{ id: 'mem_mgr', tenantId: 't_demo', accountId: 'mgr_acc', username: 'lixiao' }];
            if (scF === 7) return [{ id: 'r_admin', tenantId: 't_demo', code: 'admin', isSystem: true, isSuperAdmin: false, status: 'disabled' }];
            if (scF === 8) return []; // wildcard not found
            if (scF === 9) return [{ id: 'mock_assign' }]; // assignment exists
            if (scF === 10) return [{ id: 'mock_super_mem' }];
            if (scF === 11) return [{ id: 'mock_super_assign' }];
            if (scF === 12) return [{ id: 'mock_mem_ident' }];
            if (scF === 13) return [{ id: 'mock_mem_user' }];
            if (scF === 14) return [{ id: 'mock_wang_mem' }];
            if (scF === 15) return [{ id: 'mock_tenant_b' }];
            if (scF === 16) return [{ id: 'mock_mgr_b_ident' }];
            if (scF === 17) return [{ id: 'mock_b_member' }];
            if (scF === 18) return [{ id: 'mock_admin_role_b' }];
            if (scF === 19) return [{ id: 'mock_assign_b' }];
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: () => {
        wildcardInserted = true;
        return {
          returning: async () => [{ id: 'mock_row' }],
          then: (res) => Promise.resolve([{ id: 'mock_row' }]).then(res),
        };
      },
    }),
    update: () => ({
      set: () => {
        roleUpdated = true;
        return { where: async () => {} };
      },
    }),
  };
  await runSeed(testPool, mockDbRoleFix);
  assert.equal(roleUpdated, true);
  assert.equal(wildcardInserted, true);

  assert.equal(checkAndRunSeedCli(undefined), null);
  assert.equal(checkAndRunSeedCli('other.ts'), null);
  await checkAndRunSeedCli('server/seed.ts');

  let seedExitCode = null;
  try {
    process.exit = (code) => { seedExitCode = code; };
    console.error = () => {};
    await checkAndRunSeedCli('server/seed.ts', () => Promise.reject(new Error('forced seed error')));
    assert.equal(seedExitCode, 1);
  } finally {
    process.exit = origExit;
    console.error = origConsoleError;
  }

  console.log('✓ seed.ts 安全防护与 CLI 分支全部测试通过');
} finally {
  await testPool.end();
}
