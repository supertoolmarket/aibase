import test from 'node:test';
import assert from 'node:assert/strict';
import { adminPlugin } from '../dist/index.js';
for (const base of ['/', '/admin/', '/platform/admin/']) {
  test('host Vite base is passed to UI: ' + base, () => {
    const plugin = adminPlugin({ silent: true });
    plugin.configResolved({ root: process.cwd(), command: 'build', base });
    const tags = plugin.transformIndexHtml();
    assert.deepEqual(tags, [{ tag: 'meta', attrs: { name: 'aibase-base-path', content: base }, injectTo: 'head-prepend' }]);
  });
}
