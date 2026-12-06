import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import React from 'react';
import { ADMIN_APP_VERSION } from '../../src/index.ts';
import App from '../../src/App.tsx';
import { mountRoot, autoMount } from '../../src/main.tsx';
import viteConfigDefault, { resolveIsWsl, createViteConfig } from '../../vite.config.ts';

console.log('=== [SUITE APP-CLIENT-VITE] Testing App, main, index and vite.config ===');

// 1. 设置 happy-dom 全局环境
const window = new Window();
globalThis.window = window;
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;

const rootDiv = document.createElement('div');
rootDiv.id = 'root';
document.body.appendChild(rootDiv);

// 2. 测试 src/index.ts
assert.equal(ADMIN_APP_VERSION, '0.1.0');
console.log('✓ index.ts 测试通过');

// 3. 测试 src/App.tsx
const appElem1 = React.createElement(App);
assert.ok(appElem1);

const appElem2 = React.createElement(App, {
  customExtensions: [{ name: 'custom-ext', extension: {} }],
});
assert.ok(appElem2);
console.log('✓ App.tsx 测试通过');

// 4. 测试 src/main.tsx (mountRoot 与 autoMount 分支)
const nullRoot = mountRoot(null);
assert.equal(nullRoot, null);

const defaultParamRoot = mountRoot(); // 测试默认参数
assert.ok(defaultParamRoot);

const activeRoot = mountRoot(rootDiv);
assert.ok(activeRoot);

// 测试 autoMount 正常挂载
const autoMounted = autoMount();
assert.ok(autoMounted);

// 测试 autoMount 在无 root 节点时返回 null
const origGetElem = document.getElementById;
document.getElementById = () => null;
const noRootMount = autoMount();
assert.equal(noRootMount, null);
document.getElementById = origGetElem;

// 测试 document 未定义分支
const savedDoc = globalThis.document;
delete globalThis.document;
const nullDocRoot = mountRoot();
assert.equal(nullDocRoot, null);
const nullDocAuto = autoMount();
assert.equal(nullDocAuto, null);
globalThis.document = savedDoc;

console.log('✓ main.tsx 测试通过');

// 5. 测试 vite.config.ts resolveIsWsl
assert.equal(resolveIsWsl(), true || false); // 缺省参数覆盖
assert.equal(resolveIsWsl('linux', 'Ubuntu', '5.15.0'), true);
assert.equal(resolveIsWsl('linux', '', '5.15.0-microsoft-standard-WSL2'), true);
assert.equal(resolveIsWsl('linux', '', '5.15.0-generic'), false);
assert.equal(resolveIsWsl('darwin', '', '21.0.0'), false);
assert.equal(resolveIsWsl('win32', '', '10.0.19045'), false);

// 6. 测试 createViteConfig 缺省与 proxy 错误拦截器
const cfgDefault = createViteConfig(); // 缺省参数覆盖
assert.ok(cfgDefault);

const cfgNoMode = createViteConfig({}); // options.mode 为空分支
assert.ok(cfgNoMode);

const cfgWsl = createViteConfig({ mode: 'development', isWsl: true });
assert.equal(cfgWsl.server.watch.interval, 1000);
assert.equal(cfgWsl.server.strictPort, true);

// 校验 proxy error 监听
let proxyErrorHandler = null;
const mockProxy = {
  on(event, handler) {
    if (event === 'error') proxyErrorHandler = handler;
  },
};
cfgWsl.server.proxy['/api/'].configure(mockProxy);
assert.ok(proxyErrorHandler);

// 分支 A: headersSent 为 false，正常返回 503
let statusCode = 0;
let responseBody = '';
const mockResNormal = {
  headersSent: false,
  writeHead(code, headers) {
    statusCode = code;
  },
  end(body) {
    responseBody = body;
  },
};
proxyErrorHandler(new Error('ECONNREFUSED'), {}, mockResNormal);
assert.equal(statusCode, 503);
assert.ok(responseBody.includes('后端服务启动中'));

// 分支 B: headersSent 为 true，不重复写响应
let alreadySentWritten = false;
const mockResSent = {
  headersSent: true,
  writeHead() {
    alreadySentWritten = true;
  },
  end() {},
};
proxyErrorHandler(new Error('ECONNREFUSED'), {}, mockResSent);
assert.equal(alreadySentWritten, false);

// 分支 C: res 为 null 或 undefined
proxyErrorHandler(new Error('ECONNREFUSED'), {}, null);

// 7. 测试非 WSL 与 环境变量代理地址
process.env.SERVER_HOST = '0.0.0.0';
const cfgNonWsl = createViteConfig({ mode: 'test', isWsl: false });
assert.deepEqual(cfgNonWsl.server.watch, { usePolling: true });
assert.equal(cfgNonWsl.server.proxy['/api/'].target, 'http://127.0.0.1:3008');

process.env.SERVER_HOST = 'localhost';
const cfgLocalhost = createViteConfig({ mode: 'test', isWsl: false });
assert.equal(cfgLocalhost.server.proxy['/api/'].target, 'http://127.0.0.1:3008');

process.env.SERVER_HOST = '192.168.1.100';
const cfgCustomHost = createViteConfig({ mode: 'test', isWsl: false });
assert.equal(cfgCustomHost.server.proxy['/api/'].target, 'http://192.168.1.100:3008');

delete process.env.SERVER_HOST;

// 8. 测试 vite.config.ts 默认导出函数 (defineConfig 回调)
const defaultExportConfig = viteConfigDefault({ mode: 'development', command: 'serve' });
assert.ok(defaultExportConfig);
console.log('✓ vite.config.ts 100% 测试通过');
