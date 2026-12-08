import 'reflect-metadata';
import assert from 'node:assert/strict';
import { of, firstValueFrom } from 'rxjs';
import { SystemController, TransformInterceptor, bootstrap, validateCorsOrigin, createCorsOriginValidator, checkAndRunMainCli } from '../main.ts';
import { runSeed, parseSeedCliArgs, checkAndRunSeedCli } from '../seed.ts';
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

const parsedMulti = parseSeedCliArgs(['--mode=multi', '--password=TestSeed!1']);
assert.equal(parsedMulti.mode, 'multiTenant');
assert.equal(parsedMulti.password, 'TestSeed!1');

const parsedSingle = parseSeedCliArgs(['--mode=single', '--password=TestSeed!2', '--tier=strict']);
assert.equal(parsedSingle.mode, 'singleTenant');
assert.equal(parsedSingle.password, 'TestSeed!2');
assert.equal(parsedSingle.complianceTier, 'strict');

const makeSeedMockDb = () => {
  const inserts = [];
  const updates = [];
  const thenable = (fn) => {
    const obj = {
      where: () => obj,
      limit: () => Promise.resolve(fn()),
      then: (resolve, reject) => Promise.resolve(fn()).then(resolve, reject),
    };
    return obj;
  };
  const db = {
    inserts,
    updates,
    select: () => ({
      from: () => thenable(() => []),
    }),
    insert: () => ({
      values: (vals) => {
        inserts.push(vals);
        return {
          returning: async () => [{ id: vals?.id || 'id_1', slug: vals?.slug || 'default', name: vals?.name || 'org' }],
          onConflictDoNothing: async () => {},
          then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
        };
      },
    }),
    update: () => ({
      set: (vals) => {
        updates.push(vals);
        return {
          where: async () => {},
        };
      },
    }),
    execute: async () => ({ rows: [{ dept_tbl: 'admin_departments', md_tbl: 'admin_member_departments' }] }),
    transaction: async (fn) => fn(db),
  };
  return db;
};

const singleMockDb = makeSeedMockDb();
const singleSeedRes = await runSeed(undefined, singleMockDb, {
  mode: 'singleTenant',
  password: 'SeedPassword!1',
});
assert.equal(singleSeedRes.mode, 'singleTenant');
assert.deepEqual(singleSeedRes.tenants.map((t) => t.slug), ['default']);
assert.deepEqual(singleSeedRes.credentials.map((c) => c.username), ['lixiao', 'xiaowang', 'zhaomin']);

const multiMockDb = makeSeedMockDb();
const multiSeedRes = await runSeed(undefined, multiMockDb, {
  mode: 'multiTenant',
  password: 'SeedPassword!1',
});
assert.equal(multiSeedRes.mode, 'multiTenant');
assert.deepEqual(multiSeedRes.tenants.map((t) => t.slug), ['demo', 'acme']);
assert.deepEqual(
  multiSeedRes.credentials.map((c) => `${c.tenantSlug}:${c.username}`),
  ['platform:admin', 'demo:lixiao', 'demo:xiaowang', 'demo:zhaomin', 'acme:zhanghua'],
);

await assert.rejects(
  () => runSeed(undefined, makeSeedMockDb(), { mode: 'singleTenant', password: 'weak' }),
  /at least 8 characters/,
);

assert.equal(checkAndRunSeedCli(undefined), null);
assert.equal(checkAndRunSeedCli('other.ts'), null);
let cliRan = false;
await checkAndRunSeedCli('server/seed.ts', async () => {
  cliRan = true;
  return singleSeedRes;
});
assert.equal(cliRan, true);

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

console.log('✓ 统一 seed.ts 单/多租户与 CLI 分支全部测试通过');
