import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { loadAppEnv, resolveDevEnvConfig } from '../../scripts/env.mjs';
import { startDevProcesses, checkAndRunDevCli, setDefaultSpawn } from '../../scripts/dev.mjs';

console.log('=== [SUITE APP-ENV-DEV] Testing env.mjs and dev.mjs ===');

// 1. 测试 loadAppEnv 与各类 .env 语法解析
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
  assert.equal(process.env.LOCKED_VAR, undefined); // 锁定的变量不被写入

  // 2. 测试 resolveDevEnvConfig 各种分支
  // 分支 A: 缺省回退
  const defaults = resolveDevEnvConfig({});
  assert.equal(defaults.serverPort, '3008');
  assert.equal(defaults.clientPort, '8088');
  assert.equal(defaults.serverHost, '0.0.0.0');
  assert.equal(defaults.clientHost, '0.0.0.0');
  assert.equal(defaults.dbName, 'admin2_dev');
  assert.equal(defaults.refreshCookieName, 'admin2_refreshToken');

  // 分支 B: PORT 与 WEB_PORT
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

  // 分支 C: VITE_PORT 与 显式 REFRESH_COOKIE_NAME
  const customCookie = resolveDevEnvConfig({
    VITE_PORT: '9001',
    REFRESH_COOKIE_NAME: 'my_cookie',
  });
  assert.equal(customCookie.clientPort, '9001');
  assert.equal(customCookie.refreshCookieName, 'my_cookie');

  console.log('✓ env.mjs 100% 测试通过');

  // 3. 测试 startDevProcesses 及其输出与退出事件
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

  // 跑 A: 带 appRoot，测试信号注册 (skipSignals: false) 与 exitFn 调用
  let exitFnCalledWith = null;
  const devInstance1 = startDevProcesses({
    appRoot: tempDir,
    spawn: mockSpawn,
    skipSignals: false,
    exitFn: (code) => {
      exitFnCalledWith = code;
    },
  });

  // 触发 exit 事件 (覆盖 code !== 0 与 code === 0 / null 分支)
  mockServer.trigger('exit', 1);
  mockServer.trigger('exit', 0);
  mockServer.trigger('exit', null);

  mockClient.trigger('exit', 1);
  mockClient.trigger('exit', 0);
  mockClient.trigger('exit', null);

  // 触发 cleanup
  devInstance1.cleanup();
  assert.equal(exitFnCalledWith, 0);

  // 跑 B: 不带 appRoot，测试默认 appRoot 回退
  const devInstance2 = startDevProcesses({
    spawn: mockSpawn,
    skipSignals: true,
  });
  assert.ok(devInstance2.serverProcess);

  // 跑 C: 测试 options 缺省与 setDefaultSpawn
  setDefaultSpawn(mockSpawn);
  const devInstanceDefault = startDevProcesses();
  assert.ok(devInstanceDefault.serverProcess);
  devInstanceDefault.cleanup();

  // 测试 kill 异常保护分支
  mockServer.kill = () => { throw new Error('kill exception'); };
  mockClient.kill = () => { throw new Error('kill exception'); };
  devInstance2.cleanup();

  // 4. 测试 checkAndRunDevCli 全部分支
  assert.equal(checkAndRunDevCli(undefined), null);
  assert.equal(checkAndRunDevCli(''), null);
  assert.equal(checkAndRunDevCli('other-entry.mjs'), null);
  // 测试命中分支
  const devFromCli = checkAndRunDevCli('scripts/dev.mjs');
  assert.ok(devFromCli?.serverProcess);
  devFromCli.cleanup();

  console.log('✓ dev.mjs 100% 测试通过');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
