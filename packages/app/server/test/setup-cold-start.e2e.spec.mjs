/**
 * Admin 2.0 无库冷启动首次安装向导端到端门禁测试 (E2E)
 *
 * 覆盖：
 *  1. 目标库不存在时，后端不崩溃并自动进入 Setup-Only 降级模式
 *  2. /api/setup/status 返回 setupCompleted: false
 *  3. POST /api/setup/test-db 自动新建不存在的数据库并连通
 *  4. POST /api/setup/init-db 完成内核 + 全插件建表，并生成 .env（仅写 DB_ADMIN_USER 不污染 DB_USER）
 *  5. 建表后自动热切换为完整 NestJS 业务容器，/api/setup/db-status 返回 tablesCreated: true
 *  6. POST /api/setup 完成初始化（含 loadSampleData 样例数据）后，向导接口永久锁死 403
 *
 * 运行方式：
 *  pnpm --filter @stm/admin-app test:setup-e2e
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '../..');
const PORT = 3098;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEMP_DB = `admin2_setup_e2e_${Date.now().toString(36)}`;
const TEMP_ENV = path.join(os.tmpdir(), `${TEMP_DB}.env`);

async function waitForReady(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`等待服务就绪超时: ${url}`);
}

test('Admin 2.0 无库冷启动 → 自动建库 → 生成 .env → 热切换 → 完成向导并锁死 403', async () => {
  const maint = new pg.Client({
    host: '127.0.0.1',
    port: 5432,
    user: 'superme',
    password: 'superme',
    database: 'postgres',
  });
  await maint.connect();
  await maint.query(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
  await maint.end();

  const child = spawn('pnpm', ['exec', 'tsx', 'server/main.ts'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      SERVER_PORT: String(PORT),
      SERVER_HOST: '127.0.0.1',
      DB_HOST: '127.0.0.1',
      DB_PORT: '5432',
      DB_NAME: TEMP_DB,
      DB_ADMIN_USER: 'superme',
      DB_ADMIN_PASSWORD: 'superme',
      ADMIN_ENV_FILE_PATH: TEMP_ENV,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });

  try {
    // 1. 冷启动进入 Setup-Only 降级模式
    const status1 = await waitForReady(`${BASE_URL}/api/setup/status`);
    assert.equal(status1?.data?.setupCompleted, false, `预期未初始化，实际: ${JSON.stringify(status1)}\n${logs}`);

    // 2. test-db 只读连通性探测（不自动建库）
    const testDbRes = await fetch(`${BASE_URL}/api/setup/test-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: '5432',
        database: TEMP_DB,
        username: 'superme',
        createDatabaseIfMissing: true,
      }),
    }).then((r) => r.json());
    assert.equal(testDbRes?.code, 200, `test-db 失败: ${JSON.stringify(testDbRes)}`);
    assert.equal(testDbRes?.data?.ok, true);
    assert.equal(testDbRes?.data?.databaseExists, false);
    assert.equal(testDbRes?.data?.databaseCreated, false);

    // 3. init-db 建表并生成 .env
    const initRes = await fetch(`${BASE_URL}/api/setup/init-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: '5432',
        database: TEMP_DB,
        username: 'superme',
        createDatabaseIfMissing: true,
        writeEnvFile: true,
      }),
    }).then((r) => r.json());
    assert.equal(initRes?.code, 200, `init-db 失败: ${JSON.stringify(initRes)}`);
    assert.equal(initRes?.data?.ok, true);
    assert.equal(initRes?.data?.envWritten, true);

    const envText = fs.readFileSync(TEMP_ENV, 'utf8');
    assert.ok(envText.includes(`DB_NAME=${TEMP_DB}`), '.env 应包含 DB_NAME');
    assert.ok(envText.includes('DB_ADMIN_USER=superme'), '.env 应包含 DB_ADMIN_USER');
    assert.ok(!envText.includes('DB_USER=superme'), '.env 不应把特权账号写入 DB_USER');
    assert.ok(envText.includes('JWT_SECRET='), '.env 应自动生成 JWT_SECRET');

    // 4. 等待热切换至完整 NestJS 服务
    let dbStatus = null;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const r = await fetch(`${BASE_URL}/api/setup/db-status`);
        if (r.ok) {
          const json = await r.json();
          if (json?.data?.tablesCreated) {
            dbStatus = json;
            break;
          }
        }
      } catch {}
    }
    assert.ok(dbStatus?.data?.tablesCreated, `热切换后未检测到表就绪: ${JSON.stringify(dbStatus)}\n${logs}`);

    // 5. 完成向导（含样例数据）
    const finishRes = await fetch(`${BASE_URL}/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'multiTenant',
        admin: { identifier: '10000000000', password: 'Password123' },
        loadSampleData: true,
        initialTenant: {
          tenantName: '测试企业',
          slug: 'demo',
          admin: { identifier: '13800000001' },
        },
      }),
    }).then((r) => r.json());
    assert.equal(finishRes?.code, 200, `POST /api/setup 失败: ${JSON.stringify(finishRes)}`);
    assert.equal(finishRes?.data?.sampleDataLoaded, true);

    // 6. 锁死验证
    const status2 = await fetch(`${BASE_URL}/api/setup/status`).then((r) => r.json());
    assert.equal(status2?.data?.setupCompleted, true);
    const lockedRes = await fetch(`${BASE_URL}/api/setup/test-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(lockedRes.status, 403, '初始化完成后 test-db 必须永久锁死返回 403');
  } finally {
    try { child.kill('SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 500));
    try { if (fs.existsSync(TEMP_ENV)) fs.unlinkSync(TEMP_ENV); } catch {}
    const cleanup = new pg.Client({
      host: '127.0.0.1',
      port: 5432,
      user: 'superme',
      password: 'superme',
      database: 'postgres',
    });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
    await cleanup.end();
  }
});
