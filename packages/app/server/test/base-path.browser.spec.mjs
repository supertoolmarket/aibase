import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '../..');
const { chromium } = await import(pathToFileURL(path.resolve(here, '../../../../plugins/ai-agent/node_modules/@playwright/test/index.mjs')).href);
const variants = [['root', '/'], ['admin', '/admin/'], ['nested', '/platform/admin/']];

// Use a real browser and production builds, with explicitly mocked API responses.
// This is a browser contract test, not an integration test of the database or auth backend.
async function launchBrowser() {
  if (process.env.CDP_URL) return chromium.connectOverCDP(process.env.CDP_URL);
  try { return await chromium.launch({ headless: true }); }
  catch (err) {
    const executable = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
    if (!fs.existsSync(executable)) throw err;
    const port = 19223;
    const profile = 'C:\\Temp\\aibase-base-path-' + Date.now();
    spawn(executable, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run'], { stdio: 'ignore' }).unref();
    for (let i = 0; i < 25; i++) {
      try {
        if ((await fetch('http://127.0.0.1:' + port + '/json/version')).ok) {
          return chromium.connectOverCDP('http://127.0.0.1:' + port);
        }
      } catch {}
      await new Promise(r => setTimeout(r, 400));
    }
    throw new Error('Cannot connect to the local headless browser');
  }
}

function serveBuild(dist, base) {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };
  return http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!pathname.startsWith(base)) {
      if (pathname === '/') { res.writeHead(200, {'content-type':'text/html'}); res.end('<h1>Storefront fixture</h1>'); }
      else { res.writeHead(404); res.end(); }
      return;
    }
    const relative = decodeURIComponent(pathname.slice(base.length));
    let file = path.resolve(dist, relative);
    if (file !== dist && !file.startsWith(dist + path.sep)) { res.writeHead(404); res.end(); return; }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (relative.startsWith('assets/')) { res.writeHead(404); res.end(); return; }
      file = path.join(dist, 'index.html');
    }
    res.writeHead(200, {'content-type': mime[path.extname(file)] || 'application/octet-stream'});
    fs.createReadStream(file).pipe(res);
  });
}

async function exactPath(page, pathname) {
  await page.waitForURL(u => u.pathname === pathname, {timeout: 15000});
  assert.equal(new URL(page.url()).pathname, pathname);
}

async function mockApi(context, initialized = true) {
  const account = {id: 'test-account', displayName: 'Route Tester'};
  const tenant = {id:'test-tenant', name:'Test tenant', slug:'test'};
  const tenants = [{tenantId: tenant.id, name:tenant.name}];
  const auth = {account, tenant, tenants, member:{id:'test-member',username:'tester',name:'Route Tester'}, roles:[{code:'admin',name:'Admin',isSuperAdmin:true}], permissions:['*'], dataScope:'all'};
  // This value is purely synthetic, never a production credential.
  const token = 'route-test-fixture-token';
  await context.route('**/api/**', async route => {
    const p = new URL(route.request().url()).pathname;
    let data = [];
    if (p === '/api/setup/status') data = {setupCompleted:initialized};
    else if (p === '/api/platform-settings') data = {loginMethods:{phone:true,email:true,username:true},allowRegister:false,deploymentMode:'multiTenant'};
    else if (p === '/api/auth/login') data = {accountToken:token,account,tenants};
    else if (p === '/api/auth/select-tenant') data = {...auth,accessToken:token};
    else if (p === '/api/auth/me') data = auth;
    else if (p === '/api/auth/tenants') data = tenants;
    else if (p === '/api/auth/refresh') data = {accessToken:token};
    else if (p === '/api/auth/logout') data = {};
    else if (p === '/api/menu-layout') data = {version:0,items:[]};
    await route.fulfill({status:200,json:{code:200,data,message:'ok'}});
  });
}

test('production browser route contract under three mount paths (mock API)', {timeout:180000}, async () => {
  const reused = process.env.AIBASE_ROUTE_BUILD_DIR;
  const buildDir = reused || fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-base-path-'));
  const browser = await launchBrowser();
  try {
    for (const [name, base] of variants) {
      const dist = path.join(buildDir, 'dist-' + name);
      if (!reused) execFileSync('pnpm', ['exec','vite','build','--base',base,'--outDir',dist,'--emptyOutDir'], {cwd:app,stdio:'inherit'});
      assert.equal(JSON.parse(fs.readFileSync(path.join(dist,'aibase-deployment.json'),'utf8')).basePath,base);
      const server = serveBuild(dist,base);
      await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
      const origin = 'http://127.0.0.1:' + server.address().port;
      try {
        const setup = await browser.newContext();
        try {
          await mockApi(setup,false);
          const page = await setup.newPage();
          await page.goto(origin+base);
          await exactPath(page,base+'setup');
        } finally { await setup.close(); }
        const ctx = await browser.newContext({viewport:{width:1440,height:900}});
        try {
          await mockApi(ctx);
          const page = await ctx.newPage();
          const brokenAssets = [];
          page.on('response',res => {
            const p = new URL(res.url()).pathname;
            if (p.includes('/assets/') && (res.status() >= 400 || !p.startsWith(base+'assets/'))) brokenAssets.push(p);
          });
          await page.goto(origin+base+'login');
          assert.equal(await page.locator('meta[name="aibase-base-path"]').getAttribute('content'),base);
          await page.locator('#identifier').fill('tester');
          await page.locator('#password').fill('test-password');
          await page.locator('button[type="submit"]').click();
          await exactPath(page,base);
          await page.getByTestId('app-shell-root').waitFor({state:'visible'});
          await page.getByTestId('user-profile-trigger').click();
          await page.getByTestId('sidebar-security-link').click();
          await exactPath(page,base+'security');
          await page.reload();
          await page.getByTestId('app-shell-root').waitFor({state:'visible'});
          await exactPath(page,base+'security');
          await page.locator('[data-admin-route="/"]').first().click();
          await exactPath(page,base);
          await page.goBack();
          await exactPath(page,base+'security');
          await page.goForward();
          await exactPath(page,base);
          await page.goto(origin+base+'security?tab=all#top');
          await page.getByTestId('app-shell-root').waitFor({state:'visible'});
          assert.equal(new URL(page.url()).pathname+new URL(page.url()).search+new URL(page.url()).hash,base+'security?tab=all#top');
          await page.getByTestId('user-profile-trigger').click();
          await page.getByTestId('header-logout-button').click();
          await exactPath(page,base+'login');
          await page.goto(origin+base+'security?tab=all#top');
          await exactPath(page,base+'login');
          assert.equal(new URL(page.url()).searchParams.get('redirect'),'/security?tab=all#top');
          await page.locator('#identifier').fill('tester');
          await page.locator('#password').fill('test-password');
          await page.locator('button[type="submit"]').click();
          await exactPath(page,base+'security');
          assert.equal(new URL(page.url()).search+new URL(page.url()).hash,'?tab=all#top');
          await page.getByTestId('app-shell-root').waitFor({state:'visible'});
          if (base !== '/') {
            await page.goto(origin+'/');
            assert.equal(await page.locator('h1').innerText(),'Storefront fixture');
          }
          assert.deepEqual(brokenAssets,[]);
          console.log('[PASS] browser route contract',base);
        } finally { await ctx.close(); }
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
  } finally { await browser.close(); }
});
