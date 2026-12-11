import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SetupService } from '../dist/auth/setup.service.js';
import { ComplianceService } from '../dist/auth/compliance.service.js';
import { PgDialect } from 'drizzle-orm/pg-core';

// Settings are now updated atomically with a bound JSONB patch; assert the
// actual SQL parameter rather than treating the expression as a plain object.
function extractSetupPatch(updates) {
  for (const u of updates) {
    if (u.settings?.setupCompleted === true) return u.settings;
    if (!u.settings?.getSQL) continue;
    const {sql,params} = new PgDialect().sqlToQuery(u.settings);
    assert.ok(sql.includes('||'), 'settings patch must be an atomic merge');
    for (const param of params) {
      if (typeof param !== 'string') continue;
      try { const patch=JSON.parse(param); if (patch.setupCompleted === true) return patch; } catch {}
    }
  }
}

function makeMockDb({ setupCompleted = false, selectQueue = [] } = {}) {
  let sIdx = 0;
  const inserts = [];
  const updates = [];

  const nextSelect = () => {
    if (sIdx < selectQueue.length) {
      return selectQueue[sIdx++];
    }
    return [];
  };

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
    inserts,
    updates,
    select: () => ({
      from: () => makeThenable(nextSelect),
    }),
    insert: () => ({
      values: (vals) => {
        inserts.push(vals);
        return {
          returning: () => Promise.resolve([{ id: vals?.id || 'id_1', slug: vals?.slug || 'platform' }]),
          onConflictDoNothing: () => Promise.resolve(undefined),
          then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
        };
      },
    }),
    update: () => ({
      set: (vals) => {
        updates.push(vals);
        return {
          where: () => ({
            returning: () => Promise.resolve([]),
            then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
          }),
        };
      },
    }),
    execute: async () => ({ rows: [{ alive: 1, count: 10, exists: true }] }),
    transaction: async (fn) => fn(db),
  };

  if (setupCompleted) {
    // readPlatformSettings -> findSystemTenant
    selectQueue.unshift([{ id: 'tnt_sys', slug: 'platform', settings: { setupCompleted: true } }]);
  }

  return db;
}

describe('M4-06 首次安装向导 (SetupService) 与防重入锁死', () => {
  it('isCompleted() 空库(42P01)安全返回 false，断网/数据库连接异常抛 503 DB_UNAVAILABLE，已初始化时返回 true', async () => {
    const emptyDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              throw new Error('relation "admin_tenants" does not exist');
            },
          }),
        }),
      }),
    };
    const svcEmpty = new SetupService(emptyDb, new ComplianceService());
    assert.equal(await svcEmpty.isCompleted(), false);

    const outageDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              const err = new Error('connect ECONNREFUSED 127.0.0.1:5432');
              err.code = 'ECONNREFUSED';
              throw err;
            },
          }),
        }),
      }),
    };
    const svcOutage = new SetupService(outageDb, new ComplianceService());
    await assert.rejects(
      () => svcOutage.isCompleted(),
      (err) => err.code === 'DB_UNAVAILABLE' && err.httpStatus === 503,
    );

    const doneDb = makeMockDb({ setupCompleted: true });
    const svcDone = new SetupService(doneDb, new ComplianceService());
    assert.equal(await svcDone.isCompleted(), true);
  });

  it('isCompleted() honors ADMIN_SKIP_SETUP=true only when accounts exist', async () => {
    const prev = process.env.ADMIN_SKIP_SETUP;
    process.env.ADMIN_SKIP_SETUP = 'true';
    try {
      const makeSkipDb = (accountRows, { throwOnAccounts = false } = {}) => ({
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [{ settings: {} }] }),
            limit: async () => {
              if (throwOnAccounts) throw new Error('relation "admin_accounts" does not exist');
              return accountRows;
            },
          }),
        }),
      });

      const svcWithAccounts = new SetupService(makeSkipDb([{ id: 'acc_1' }]), new ComplianceService());
      assert.equal(await svcWithAccounts.isCompleted(), true);

      const svcEmptyAccounts = new SetupService(makeSkipDb([]), new ComplianceService());
      assert.equal(await svcEmptyAccounts.isCompleted(), false);

      const svcMissingTable = new SetupService(
        makeSkipDb([], { throwOnAccounts: true }),
        new ComplianceService(),
      );
      assert.equal(await svcMissingTable.isCompleted(), false);
    } finally {
      if (prev === undefined) delete process.env.ADMIN_SKIP_SETUP;
      else process.env.ADMIN_SKIP_SETUP = prev;
    }
  });

  it('setupCompleted=true 后 testDbConnection / initDbTables / run 一律抛 403 FORBIDDEN', async () => {
    const makeDoneSvc = () => new SetupService(makeMockDb({ setupCompleted: true }), new ComplianceService());

    await assert.rejects(
      () => makeDoneSvc().testDbConnection({}),
      (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
    await assert.rejects(
      () => makeDoneSvc().initDbTables({}),
      (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
    await assert.rejects(
      () =>
        makeDoneSvc().run({
          mode: 'multiTenant',
          admin: { identifier: '13800000000', password: 'Password123' },
        }),
      (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );
  });

  it('getDbStatus() 在 setupCompleted=true 时脱敏剥离数据库 info 明细', async () => {
    const svc = new SetupService(makeMockDb({ setupCompleted: true }), new ComplianceService());
    const status = await svc.getDbStatus();
    assert.deepEqual(status, { ok: true, setupCompleted: true });
    assert.equal('info' in status, false);
  });

  it('run() 校验弱密码与非法模式报错，单/多租户初始化成功写入 setupCompleted=true', async () => {
    const svcWeak = new SetupService(makeMockDb({ selectQueue: [[]] }), new ComplianceService());
    await assert.rejects(
      () =>
        svcWeak.run({
          mode: 'multiTenant',
          admin: { identifier: '13800000000', password: 'short' },
        }),
      (err) => err.code === 'BAD_REQUEST' && err.httpStatus === 400,
    );

    // selectQueue:
    // 1) isCompleted -> []
    // 2) dup check main -> []
    // 3) dup check tenant admin -> []
    // 4) ensureSystemTenant -> []
    // 5) ensureRole platform_operator -> []
    // 6) createMembership -> []
    // 7) ensureBizTenant -> []
    // 8) ensureRole admin -> []
    // 9) ensureRole member -> []
    // 10) createMembership biz -> []
    // 11) patchPlatformSettings -> findSystemTenant -> [{ id: 'tnt_sys', slug: 'platform', settings: {} }]
    const selectQueue = [
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [{ id: 'tnt_sys', slug: 'platform', settings: {} }],
    ];
    const dbOk = makeMockDb({ selectQueue });
    const complianceMock = {
      setPlatformConfig: async () => {},
      setTenantConfig: async () => {},
    };
    const svcOk = new SetupService(dbOk, complianceMock);
    const res = await svcOk.run({
      mode: 'multiTenant',
      admin: { identifier: '13800000000', password: 'Password123', displayName: '平台超管' },
      complianceTier: 'standard',
      initialTenant: {
        tenantName: '演示企业',
        slug: 'demo',
        admin: { identifier: '13800000001' },
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'multiTenant');
    assert.equal(res.adminIdentifier, '13800000000');
    assert.equal(res.tenantAdmin?.tenantName, '演示企业');
    const settingsUpdate = extractSetupPatch(dbOk.updates);
    assert.ok(settingsUpdate);
    assert.equal(settingsUpdate.deploymentMode, 'multiTenant');
  });

  it('resolveRestrictedRoleCredentials 与 applyRestrictedRoleCredentials 应支持选填两个账号且留空时复用超管 postgres 密码（绝不用默认密码）', async () => {
    const svc = new SetupService(makeMockDb(), new ComplianceService());
    const queries = [];
    const mockPool = {
      query: async (sql) => {
        queries.push(sql);
        return { rows: [] };
      },
    };
    const origEnvPath = process.env.ADMIN_ENV_FILE_PATH;
    const tmpEnv = path.join(os.tmpdir(), `admin2_setup_sec_${Date.now()}.env`);

    try {
      process.env.ADMIN_ENV_FILE_PATH = tmpEnv;

      assert.throws(
        () => svc['resolveRestrictedRoleCredentials']({}, ''),
        /严禁使用硬编码默认密码/,
      );

      const credsReuse = svc['resolveRestrictedRoleCredentials']({}, 'MyPostgresSecret!88');
      assert.equal(credsReuse.appUser, 'admin2_app_user');
      assert.equal(credsReuse.appPassword, 'MyPostgresSecret!88');
      assert.equal(credsReuse.schedulerUser, 'admin2_scheduler_worker');
      assert.equal(credsReuse.schedulerPassword, 'MyPostgresSecret!88');

      const credsCustom = svc['resolveRestrictedRoleCredentials'](
        {
          appUser: 'custom_app',
          appPassword: 'AppSecret!1',
          schedulerUser: 'custom_sched',
          schedulerPassword: 'SchedSecret!2',
        },
        'MyPostgresSecret!88',
      );
      await svc['applyRestrictedRoleCredentials'](mockPool, credsCustom);
      assert.equal(queries.length, 2);
      assert.ok(queries[0].includes('CREATE ROLE "custom_app" WITH LOGIN PASSWORD \'AppSecret!1\''));
      assert.ok(queries[1].includes('CREATE ROLE "custom_sched" WITH LOGIN PASSWORD \'SchedSecret!2\''));

      const written = svc['persistEnvConfig']('postgresql://postgres:MyPostgresSecret!88@127.0.0.1:5432/prod_db', credsReuse);
      assert.equal(written.envWritten, true);
      const envText = fs.readFileSync(tmpEnv, 'utf8');
      assert.ok(envText.includes('DB_APP_USER=admin2_app_user'));
      assert.ok(envText.includes('DB_APP_PASSWORD=MyPostgresSecret!88'));
      assert.ok(envText.includes('DB_SCHEDULER_USER=admin2_scheduler_worker'));
      assert.ok(envText.includes('DB_SCHEDULER_PASSWORD=MyPostgresSecret!88'));
      assert.ok(!envText.includes('_dev_pw'), '.env 中严禁写入任何开发默认密码');
    } finally {
      try { if (fs.existsSync(tmpEnv)) fs.unlinkSync(tmpEnv); } catch {}
      if (origEnvPath !== undefined) process.env.ADMIN_ENV_FILE_PATH = origEnvPath;
      else delete process.env.ADMIN_ENV_FILE_PATH;
    }
  });

  it('runQuick() 应校验防重入、密码复杂度与模式，并按单/多租户统一样例分发 SPI', async () => {
    const { KernelSpiRegistry } = await import('../dist/auth/kernel-spi.registry.js');

    // 1. Setup already completed -> 403
    const svcDone = new SetupService(makeMockDb({ setupCompleted: true }), new ComplianceService());
    await assert.rejects(
      () => svcDone.runQuick({ mode: 'singleTenant', password: 'Password123' }),
      (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
    );

    // 2. Weak password -> 400
    const svcWeak = new SetupService(makeMockDb({ selectQueue: [[]] }), new ComplianceService());
    await assert.rejects(
      () => svcWeak.runQuick({ mode: 'singleTenant', password: 'weak' }),
      (err) => err.code === 'BAD_REQUEST' && err.httpStatus === 400,
    );

    const makeSeedTestDb = () => {
      const updates = [];
      const inserts = [];
      let createdPlatform = null;
      const makeChain = () => {
        const obj = {
          where: () => obj,
          limit: async (n) => (n === 5 && createdPlatform ? [createdPlatform] : []),
          then: (resolve, reject) => Promise.resolve([]).then(resolve, reject),
        };
        return obj;
      };
      const db = {
        updates,
        inserts,
        select: () => ({
          from: () => makeChain(),
        }),
        insert: () => ({
          values: (vals) => {
            inserts.push(vals);
            if (vals?.slug === 'platform') {
              createdPlatform = { id: vals?.id || 'tnt_sys', slug: 'platform', name: '平台', settings: {} };
            }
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
            return { where: async () => {} };
          },
        }),
        execute: async () => ({ rows: [{ dept_tbl: null, md_tbl: null }] }),
        transaction: async (fn) => fn(db),
      };
      return db;
    };

    // 3. singleTenant quick setup dispatches SPI & returns 3 personas (lixiao/xiaowang/zhaomin)
    const spiSingle = new KernelSpiRegistry();
    const capturedSingle = [];
    spiSingle.registerSampleSeeder({
      key: 'test-single-seeder',
      seedSampleData: async (ctx) => {
        capturedSingle.push(ctx);
        return { seededItems: ['default:expense_reimbursement_approval'] };
      },
    });
    const dbSingle = makeSeedTestDb();
    const svcSingle = new SetupService(
      dbSingle,
      { setPlatformConfig: async () => {}, setTenantConfig: async () => {} },
      undefined,
      undefined,
      spiSingle,
    );
    const resSingle = await svcSingle.runQuick({ mode: 'singleTenant', password: 'Password123' });
    assert.equal(resSingle.ok, true);
    assert.equal(resSingle.mode, 'singleTenant');
    assert.equal(resSingle.tenants.length, 1);
    assert.equal(resSingle.tenants[0].slug, 'default');
    assert.equal(resSingle.tenants[0].isPrimaryDemo, true);
    assert.deepEqual(
      resSingle.credentials.map((c) => c.username),
      ['lixiao', 'xiaowang', 'zhaomin'],
    );
    assert.deepEqual(resSingle.seededPluginItems, ['default:expense_reimbursement_approval']);
    assert.equal(capturedSingle.length, 1);
    assert.equal(typeof capturedSingle[0].grantRolePermissions, 'function');
    const singleSettingsWrite = extractSetupPatch(dbSingle.updates);
    assert.ok(singleSettingsWrite);
    assert.equal(singleSettingsWrite.deploymentMode, 'singleTenant');

    // 4. multiTenant quick setup creates platform + demo + acme
    const spiMulti = new KernelSpiRegistry();
    const capturedMulti = [];
    spiMulti.registerSampleSeeder({
      key: 'test-multi-seeder',
      seedSampleData: async (ctx) => {
        capturedMulti.push(ctx);
        return { seededItems: ['demo:leave_multi_form_demo'] };
      },
    });
    const dbMulti = makeSeedTestDb();
    const svcMulti = new SetupService(
      dbMulti,
      { setPlatformConfig: async () => {}, setTenantConfig: async () => {} },
      undefined,
      undefined,
      spiMulti,
    );
    const resMulti = await svcMulti.runQuick({ mode: 'multiTenant', password: 'Password123' });
    assert.equal(resMulti.ok, true);
    assert.equal(resMulti.mode, 'multiTenant');
    assert.deepEqual(
      resMulti.tenants.map((t) => ({ slug: t.slug, primary: t.isPrimaryDemo })),
      [
        { slug: 'demo', primary: true },
        { slug: 'acme', primary: false },
      ],
    );
    assert.deepEqual(
      resMulti.credentials.map((c) => `${c.tenantSlug}:${c.username}`),
      ['platform:admin', 'demo:lixiao', 'demo:xiaowang', 'demo:zhaomin', 'acme:zhanghua'],
    );
    assert.equal(capturedMulti.length, 1);
    const multiSettingsWrite = extractSetupPatch(dbMulti.updates);
    assert.ok(multiSettingsWrite);
    assert.equal(multiSettingsWrite.deploymentMode, 'multiTenant');
  });
});
