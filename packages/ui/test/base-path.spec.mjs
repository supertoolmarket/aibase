import test from 'node:test';
import assert from 'node:assert/strict';
import { GlobalWindow } from 'happy-dom';
import { spaNavigate } from '../dist/router/spaNavigate.js';

for (const base of ['/', '/admin/', '/platform/admin/']) {
  test(`logical SPA navigation under ${base}`, () => {
    const win = new GlobalWindow({ url: `http://localhost${base}login` });
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.CustomEvent = win.CustomEvent;
    globalThis.PopStateEvent = win.PopStateEvent;
    const meta = document.createElement('meta');
    meta.name = 'aibase-base-path'; meta.content = base; document.head.append(meta);
    spaNavigate('/', { replace: true });
    assert.equal(win.location.pathname, base);
    spaNavigate('/system/roles?tab=all#top');
    assert.equal(win.location.pathname + win.location.search + win.location.hash, `${base}system/roles?tab=all#top`);
    spaNavigate('/login', { replace: true });
    assert.equal(win.location.pathname, `${base}login`);
    win.close();
  });
}

test('logical route conversion and unsafe redirect rejection', async () => {
  const { normalizeAdminBasePath, getAdminLogicalPath, toAdminBrowserPath, isSafeAdminRoute } = await import('../dist/router/basePath.js');
  assert.equal(normalizeAdminBasePath('/platform/admin///'), '/platform/admin/');
  assert.equal(normalizeAdminBasePath('/'), '/');
  assert.equal(normalizeAdminBasePath('https://example.test/admin/'), '/admin/');
  assert.equal(normalizeAdminBasePath('https://'), '/');
  assert.equal(getAdminLogicalPath('/admin', '/admin/'), '/');
  assert.equal(getAdminLogicalPath('/admin/', '/admin/'), '/');
  assert.equal(getAdminLogicalPath('/admin/system/roles', '/admin/'), '/system/roles');
  assert.equal(getAdminLogicalPath('/administrator', '/admin/'), '/administrator');
  assert.equal(toAdminBrowserPath('/admin/orders?tab=all#top', '/admin/'), '/admin/admin/orders?tab=all#top');
  for (const path of ['//outside.test', '/\\outside.test', '/%2foutside.test', '/a/../b', '/a/%2e%2e/b', 'https://outside.test', 'relative', '/bad%']) {
    assert.equal(isSafeAdminRoute(path), false, path);
    assert.throws(() => toAdminBrowserPath(path, '/admin/'));
  }
});
