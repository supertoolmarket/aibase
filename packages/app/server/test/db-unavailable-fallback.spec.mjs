import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bootstrap,
  hasConfiguredDbEnvFile,
  shouldEnterSetupOnProbeError,
} from '../main.ts';

test('shouldEnterSetupOnProbeError separates unconfigured / missing DB from connectivity outages', () => {
  const tmpEnv = path.join(os.tmpdir(), `admin2_env_test_${Date.now()}.env`);
  fs.writeFileSync(tmpEnv, 'DB_HOST=127.0.0.1\nDB_ADMIN_USER=postgres\n', 'utf8');

  try {
    // 1. No credentials -> setup
    assert.equal(
      shouldEnterSetupOnProbeError({ adminUser: '', probeErr: null }),
      true,
    );

    // 2. Database does not exist (3D000) -> setup
    const dbMissingErr = Object.assign(new Error('database "admin2_dev" does not exist'), { code: '3D000' });
    assert.equal(
      shouldEnterSetupOnProbeError({ adminUser: 'postgres', probeErr: dbMissingErr, envFilePath: tmpEnv }),
      true,
    );

    // 3. Auth failure on first-time dev boot (no saved .env) -> setup; with saved .env -> 503 outage
    const authErr = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    assert.equal(
      shouldEnterSetupOnProbeError({ adminUser: 'postgres', probeErr: authErr, envFilePath: '/nonexistent/.env' }),
      true,
    );
    assert.equal(hasConfiguredDbEnvFile(tmpEnv), true);
    assert.equal(
      shouldEnterSetupOnProbeError({ adminUser: 'postgres', probeErr: authErr, envFilePath: tmpEnv }),
      false,
    );

    // 4. Connectivity / timeout / shutdown errors -> NEVER setup (always 503 outage)
    for (const err of [
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('connect ETIMEDOUT 10.0.0.5:5432'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('getaddrinfo ENOTFOUND db.internal'), { code: 'ENOTFOUND' }),
      Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }),
    ]) {
      assert.equal(
        shouldEnterSetupOnProbeError({ adminUser: 'postgres', probeErr: err, envFilePath: '/nonexistent/.env' }),
        false,
        `Connectivity error (${err.code}) must not enter setup wizard`,
      );
    }
  } finally {
    fs.rmSync(tmpEnv, { force: true });
  }
});

test('bootstrap serves HTTP 503 DB_UNAVAILABLE (never setup wizard) when configured DB is unreachable', async () => {
  const prevEnv = {
    DB_HOST: process.env.DB_HOST,
    DB_PORT: process.env.DB_PORT,
    DB_NAME: process.env.DB_NAME,
    DB_ADMIN_USER: process.env.DB_ADMIN_USER,
    DB_ADMIN_PASSWORD: process.env.DB_ADMIN_PASSWORD,
    DB_USER: process.env.DB_USER,
    DB_PASSWORD: process.env.DB_PASSWORD,
  };

  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '59999';
  process.env.DB_NAME = 'admin2_dev';
  process.env.DB_ADMIN_USER = 'postgres';
  process.env.DB_ADMIN_PASSWORD = 'test_password';
  delete process.env.DB_USER;
  delete process.env.DB_PASSWORD;

  const instance = await bootstrap({ listen: 0 });
  try {
    const addr = instance.getHttpServer().address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const statusRes = await fetch(`${baseUrl}/api/setup/status`);
    assert.equal(statusRes.status, 503);
    const statusJson = await statusRes.json();
    assert.equal(statusJson?.error?.code, 'DB_UNAVAILABLE');
    assert.equal(statusJson?.data?.setupCompleted, undefined);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 503);
    const healthJson = await healthRes.json();
    assert.equal(healthJson?.data?.status, 'db_unavailable');

    const initRes = await fetch(`${baseUrl}/api/setup/init-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(initRes.status, 503);
    const initJson = await initRes.json();
    assert.equal(initJson?.error?.code, 'DB_UNAVAILABLE');
  } finally {
    await instance.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
