import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  adminPlugin,
  RESOLVED_VIRTUAL_MODULE_ID,
  resolveConventionAuthPages,
} from '../dist/index.js';

function makeTempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'admin-vite-auth-pages-'));
}

test('resolveConventionAuthPages discovers src/auth/LoginPage.tsx and RegisterPage.tsx', () => {
  const root = makeTempProject();
  try {
    assert.deepEqual(resolveConventionAuthPages(root), {
      loginPath: undefined,
      registerPath: undefined,
    });

    const authDir = path.join(root, 'src', 'auth');
    fs.mkdirSync(authDir, { recursive: true });
    const loginFile = path.join(authDir, 'LoginPage.tsx');
    const registerFile = path.join(authDir, 'RegisterPage.tsx');
    fs.writeFileSync(loginFile, 'export default function LoginPage() { return null; }\n');
    fs.writeFileSync(registerFile, 'export default function RegisterPage() { return null; }\n');

    const resolved = resolveConventionAuthPages(root);
    assert.equal(resolved.loginPath, loginFile.replace(/\\/g, '/'));
    assert.equal(resolved.registerPath, registerFile.replace(/\\/g, '/'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('virtual:admin-extensions includes convention authPages without admin.config.ts', async () => {
  const root = makeTempProject();
  try {
    const authDir = path.join(root, 'src', 'auth');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(
      path.join(authDir, 'LoginPage.tsx'),
      'export default function LoginPage() { return null; }\n',
    );

    const plugin = adminPlugin({ silent: true });
    plugin.configResolved({ root, command: 'serve', base: '/' });

    const watchFiles = [];
    const code = await plugin.load.call(
      { addWatchFile: (f) => watchFiles.push(f) },
      RESOLVED_VIRTUAL_MODULE_ID,
    );

    assert.match(code, /__admin_auth_login__/);
    assert.match(code, /authPages:/);
    assert.match(code, /LoginComponent:/);
    assert.equal(watchFiles.some((f) => f.endsWith('/src/auth/LoginPage.tsx')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
