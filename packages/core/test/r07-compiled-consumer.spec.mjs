import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AIBASE_ROOT = path.resolve(CORE_ROOT, '../..');
const TEMPLATE_DIR = path.join(AIBASE_ROOT, 'packages/create-aibase/template');

test('R07: compiled host resolves dist-server/admin.config.js and compiled ./plugins/hello/index.js under Node without tsx', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aibase-r07-fixture-'));
  try {
    // Copy template's admin.config.ts and plugins/hello (contains @Controller() decorator!)
    fs.cpSync(path.join(TEMPLATE_DIR, 'plugins'), path.join(workDir, 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(workDir, 'admin.defaults.ts'),
      `export default { plugins: [] as string[] };\n`,
    );
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'admin.config.ts'), path.join(workDir, 'admin.config.ts'));

    // Simulate tsc -p tsconfig.server.json output in dist-server/
    fs.mkdirSync(path.join(workDir, 'dist-server/plugins/hello'), { recursive: true });
    fs.writeFileSync(
      path.join(workDir, 'dist-server/admin.defaults.js'),
      `export default { plugins: [] };\n`,
    );
    fs.writeFileSync(
      path.join(workDir, 'dist-server/admin.config.js'),
      `import defaults from './admin.defaults.js';\nexport default { ...defaults, plugins: [...(defaults.plugins ?? []), './plugins/hello/index.ts'] };\n`,
    );
    fs.writeFileSync(
      path.join(workDir, 'dist-server/plugins/hello/index.js'),
      `export default { name: 'hello', kind: 'server-only', controllers: [] };\n`,
    );
    fs.writeFileSync(path.join(workDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(
      path.join(workDir, 'dist-server/boot-check.js'),
      `import { PluginBootstrapper } from ${JSON.stringify(path.join(CORE_ROOT, 'dist/index.js'))};\n` +
        `const res = await PluginBootstrapper.resolvePluginsFromConfig();\n` +
        `console.log(JSON.stringify(res.backendPlugins.map(p => p.name)));\n`,
    );

    const out = execFileSync(process.execPath, ['dist-server/boot-check.js'], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(out.trim()), ['hello']);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
