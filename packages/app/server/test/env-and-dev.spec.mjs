import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { loadAppEnv, resolveDevEnvConfig } from '../../scripts/env.mjs';
import { startDevProcesses, checkAndRunDevCli, setDefaultSpawn } from '../../scripts/dev.mjs';

console.log('=== [SUITE APP-ENV-DEV] Testing env.mjs and dev.mjs ===');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin2-env-test-'));
try {
  const envContent = [
    '# 注释行',
    '',
    '   ',
    'export SERVER_PORT=4008',
    'PORT=4009',
    'INVALID_LINE_NO_EQUALS',
    '=NO_KEY',
    'QUOTED_DOUBLE="double val"',
    "QUOTED_SINGLE='single val'",
    'WITH_COMMENT=my_val # 这是行内注释',
    'LOCKED_VAR=from_env_file',
  ].join('\r\n');

  fs.writeFileSync(path.join(tempDir, '.env'), envContent);
  fs.writeFileSync(path.join(tempDir, '.env.local'), 'LOCAL_ONLY=local_val\n');

  const shellEnv = { LOCKED_VAR: 'locked_value' };
  loadAppEnv(tempDir, shellEnv);

  assert.equal(process.env.SERVER_PORT, '4008');
  assert.equal(process.env.QUOTED_DOUBLE, 'double val');
  assert.equal(process.env.QUOTED_SINGLE, 'single val');
  assert.equal(process.env.WITH_COMMENT, 'my_val');
  assert.equal(process.env.LOCAL_ONLY, 'local_val');
  assert.equal(process.env.LOCKED_VAR, undefined);

  const defaults = resolveDevEnvConfig({});
  assert.equal(defaults.serverPort, '3008');
  assert.equal(defaults.clientPort, '8088');
  assert.equal(defaults.serverHost, '0.0.0.0');
  assert.equal(defaults.clientHost, '0.0.0.0');
  assert.equal(defaults.dbName, 'admin2_dev');
  assert.equal(defaults.refreshCookieName, 'admin2_refreshToken');

  const customPorts = resolveDevEnvConfig({
    PORT: '3010',
    CLIENT_DEV_PORT: '9000',
    SERVER_HOST: '127.0.0.1',
    CLIENT_DEV_HOST: '127.0.0.1',
    DB_NAME: 'admin2_custom',
  });
  assert.equal(customPorts.serverPort, '3010');
  assert.equal(customPorts.clientPort, '9000');
  assert.equal(customPorts.refreshCookieName, 'admin2_refreshToken_9000');

  const customCookie = resolveDevEnvConfig({
    VITE_PORT: '9001',
    REFRESH_COOKIE_NAME: 'my_cookie',
  });
  assert.equal(customCookie.clientPort, '9001');
  assert.equal(customCookie.refreshCookieName, 'my_cookie');

  console.log('✓ env.mjs 100% 测试通过');

  function createMockChild() {
    const listeners = {};
    return {
      stdout: {
        on(event, cb) {
          if (event === 'data') {
            cb(Buffer.from('line1\n\nline2\n'));
          }
        },
      },
      stderr: {
        on(event, cb) {
          if (event === 'data') {
            cb(Buffer.from('err_line1\n\nerr_line2'));
          }
        },
      },
      on(event, cb) {
        listeners[event] = cb;
      },
      trigger(event, arg) {
        listeners[event]?.(arg);
      },
      kill(sig) {
        if (sig === 'THROW') throw new Error('kill failed');
      },
    };
  }

  const mockServer = createMockChild();
  const mockClient = createMockChild();

  let spawnCallCount = 0;
  const mockSpawn = () => {
    spawnCallCount++;
    return spawnCallCount % 2 === 1 ? mockServer : mockClient;
  };

  let exitFnCalledWith = null;
  const devInstance1 = startDevProcesses({
    appRoot: tempDir,
    spawn: mockSpawn,
    skipSignals: false,
    exitFn: (code) => {
      exitFnCalledWith = code;
    },
  });

  mockServer.trigger('exit', 1);
  mockServer.trigger('exit', 0);
  mockServer.trigger('exit', null);

  mockClient.trigger('exit', 1);
  mockClient.trigger('exit', 0);
  mockClient.trigger('exit', null);

  devInstance1.cleanup();
  assert.equal(exitFnCalledWith, 0);

  const devInstance2 = startDevProcesses({
    spawn: mockSpawn,
    skipSignals: true,
  });
  assert.ok(devInstance2.serverProcess);

  setDefaultSpawn(mockSpawn);
  const devInstanceDefault = startDevProcesses();
  assert.ok(devInstanceDefault.serverProcess);
  devInstanceDefault.cleanup();

  mockServer.kill = () => { throw new Error('kill exception'); };
  mockClient.kill = () => { throw new Error('kill exception'); };
  devInstance2.cleanup();

  assert.equal(checkAndRunDevCli(undefined), null);
  assert.equal(checkAndRunDevCli(''), null);
  assert.equal(checkAndRunDevCli('other-entry.mjs'), null);
  const devFromCli = checkAndRunDevCli('scripts/dev.mjs');
  assert.ok(devFromCli?.serverProcess);
  devFromCli.cleanup();

  console.log('✓ dev.mjs 100% 测试通过');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
