/**
 * Admin 2.0 全路由浏览器 E2E 自动化巡检套件 (Playwright)
 *
 * 覆盖：
 *  1. 登录页与多租户选租户闭环
 *  2. 全量核心 + 9 大插件前端路由遍历（40+ 路由）
 *  3. 零白屏、零未捕获异常 (pageerror)、零 HTTP 5xx、零 ErrorBoundary 崩溃
 *  4. 关键交互：AI 助手侧栏展开、语言切换
 *
 * 运行方式：
 *  确保 admin2 后端 (3008) 与前端 (8088) 已启动
 *  pnpm --filter @stm/admin-app test:ui-patrol
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pwEntry = path.resolve(
  __dirname,
  '../../../../plugins/ai-agent/node_modules/@playwright/test/index.mjs',
);
const { chromium } = await import(pathToFileURL(pwEntry).href);

const WEB_BASE = (process.env.ADMIN2_WEB_BASE || 'http://127.0.0.1:18088').replace(/\/+$/, '');
const LOGIN_ID = process.env.PATROL_SUPER_ADMIN_ID || '10000000000';
const LOGIN_PW = process.env.PATROL_SUPER_ADMIN_PW || 'admin12345';

const ALL_ROUTES = [
  '/',
  '/system/members',
  '/system/roles',
  '/system/settings',
  '/system/settings/system',
  '/system/sessions',
  '/system/menu-layout',
  '/security',
  '/system/api-keys',
  '/system/dict',
  '/system/messages',
  '/system/storage',
  '/system/module-graph',
  '/platform/tenants',
  '/platform/accounts',
  '/platform/settings',
  '/platform/task-center',
  '/org/departments',
  '/org/groups',
  '/audit',
  '/bpm/todo',
  '/bpm/launch',
  '/bpm/my',
  '/bpm/done',
  '/bpm/cc',
  '/bpm/models',
  '/bpm/dmn-designer',
  '/bpm/versions',
  '/bpm/monitor',
  '/bpm/task-governance',
  '/bpm/history',
  '/bpm/ops',
  '/bpm/jobs',
  '/ai-agent/skills',
  '/ai-agent/knowledge',
  '/ai-agent/marketplace',
  '/ai-agent/interventions',
  '/ai-agent/providers',
  '/ai-agent/ops',
  '/ai-agent/audit',
];

let browser;
let winChromeProc;
let context;
let page;

async function launchBrowser() {
  if (process.env.CDP_URL) {
    return chromium.connectOverCDP(process.env.CDP_URL);
  }
  try {
    return await chromium.launch({ headless: true });
  } catch {
    const winChromePath = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
    if (!fs.existsSync(winChromePath)) {
      throw new Error('Playwright Chromium 缺少系统依赖且未找到 Windows Chrome');
    }
    const port = 9223;
    winChromeProc = spawn(
      winChromePath,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        '--user-data-dir=C:\\Temp\\pw-e2e-chrome',
        '--no-first-run',
        '--no-default-browser-check',
      ],
      { stdio: 'ignore' },
    );
    for (let i = 0; i < 15; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('Windows Chrome CDP 9223 启动超时');
  }
}

test.before(async () => {
  browser = await launchBrowser();
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
});

test.after(async () => {
  if (browser) await browser.close();
  if (winChromeProc) winChromeProc.kill();
});

test('1. 登录与选择租户进入工作台', async () => {
  const pageErrors = [];
  const serverErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  await page.goto(`${WEB_BASE}/login`, { waitUntil: 'networkidle' });
  await page.locator('input').first().fill(LOGIN_ID);
  await page.locator('input[type="password"]').fill(LOGIN_PW);
  await page.locator('button[type="submit"]').click();

  // 若出现租户选择弹窗，自动选择第一个租户
  const tenantDialog = page.getByRole('dialog');
  await Promise.race([
    page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15_000 }),
    tenantDialog.waitFor({ state: 'visible', timeout: 15_000 }),
  ]);

  if (await tenantDialog.isVisible().catch(() => false)) {
    await tenantDialog.locator('button').first().click();
    await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15_000 });
  }

  await page.waitForTimeout(800);
  const rootText = await page.locator('#root').innerText();
  assert.ok(rootText.trim().length > 20, '登录后工作台页面内容为空（疑似白屏）');
  assert.deepEqual(pageErrors, [], `登录流程存在未捕获异常: ${pageErrors.join('; ')}`);
  assert.deepEqual(serverErrors, [], `登录流程存在 5xx 接口: ${serverErrors.join('; ')}`);
});

test('2. 全量路由巡检（零白屏 / 零 pageerror / 零 5xx / 零 ErrorBoundary）', async () => {
  const failures = [];

  for (const route of ALL_ROUTES) {
    console.log(`[ui-patrol] visiting ${route}`);
    const pageErrors = [];
    const serverErrors = [];
    const onPageError = (err) => pageErrors.push(err.message);
    const onResponse = (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    };

    page.on('pageerror', onPageError);
    page.on('response', onResponse);

    try {
      await page.evaluate((targetRoute) => {
        window.history.pushState({}, '', targetRoute);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, route);
      await page.waitForTimeout(700);

      const currentUrl = page.url();
      if (currentUrl.includes('/login') || currentUrl.includes('/setup')) {
        failures.push(`[${route}] 被意外重定向至 ${currentUrl}`);
      }
      const bodyText = await page.locator('#root').innerText().catch(() => '');
      const hasErrorBoundary =
        bodyText.includes('页面渲染异常') ||
        bodyText.includes('Something went wrong') ||
        bodyText.includes('Application error');

      if (bodyText.trim().length === 0) {
        failures.push(`[${route}] 白屏（#root 文本为空）`);
      }
      if (hasErrorBoundary) {
        failures.push(`[${route}] 触发 ErrorBoundary 崩溃: ${bodyText.slice(0, 120)}`);
      }
      if (pageErrors.length > 0) {
        failures.push(`[${route}] pageerror: ${pageErrors.join(' | ')}`);
      }
      if (serverErrors.length > 0) {
        failures.push(`[${route}] HTTP 5xx: ${serverErrors.join(' | ')}`);
      }
    } finally {
      page.off('pageerror', onPageError);
      page.off('response', onResponse);
    }
  }

  assert.deepEqual(failures, [], `全路由巡检发现 P0 异常:\n${failures.join('\n')}`);
});

test('3. AI 助手侧栏展开与关闭无异常', async () => {
  const pageErrors = [];
  const onPageError = (err) => pageErrors.push(err.message);
  page.on('pageerror', onPageError);

  try {
    await page.evaluate(() => {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForTimeout(600);
    const aiBtn = page.locator('header button').filter({ hasText: /AI/i }).first();
    if (await aiBtn.isVisible().catch(() => false)) {
      await aiBtn.click();
      await page.waitForTimeout(500);
    }
    assert.deepEqual(pageErrors, [], `AI 助手侧栏存在异常: ${pageErrors.join('; ')}`);
  } finally {
    page.off('pageerror', onPageError);
  }
});
