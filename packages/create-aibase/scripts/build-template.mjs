import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = fileURLToPath(new URL('../', import.meta.url));
const aibase = path.resolve(packageDir, '../..');
const app = path.join(aibase, 'packages/app');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function standaloneManifest() {
  const host = readJson(path.join(app, 'package.json'));
  const versions = new Map();
  for (const group of ['packages', 'plugins']) {
    const root = path.join(aibase, group);
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const manifest = path.join(root, entry.name, 'package.json');
      if (!entry.isDirectory() || !fs.existsSync(manifest)) continue;
      const pkg = readJson(manifest);
      if (!pkg.private) versions.set(pkg.name, pkg.version);
    }
  }

  for (const dependencies of [host.dependencies, host.devDependencies]) {
    // The standalone project ships its own hello plugin.
    delete dependencies['@supertoolmarket/admin-plugin-sample'];
    for (const [name, spec] of Object.entries(dependencies)) {
      if (!spec.startsWith('workspace:')) continue;
      if (!versions.has(name)) throw new Error(`Missing public AIBase package for ${name}`);
      dependencies[name] = '^' + versions.get(name);
    }
  }
  const overrides = readJson(path.join(packageDir, 'standalone.json'));
  return {
    ...host,
    ...overrides,
    scripts: { ...host.scripts, ...overrides.scripts },
    dependencies: { ...host.dependencies, ...overrides.dependencies },
  };
}

export function buildTemplate(target) {
  const manifest = standaloneManifest();
  fs.cpSync(path.join(packageDir, 'template'), target, { recursive: true });
  for (const name of ['src', 'public', 'index.html', 'scripts', 'server', 'vite.config.ts']) {
    fs.cpSync(path.join(app, name), path.join(target, name), {
      recursive: true,
      filter: source => !/^(?:test$|test-)/.test(path.basename(source)),
    });
  }
  fs.copyFileSync(path.join(app, 'admin.config.ts'), path.join(target, 'admin.defaults.ts'));
  fs.cpSync(path.join(aibase, 'docker/postgres/init-pgvector.sql'), path.join(target, 'docker/postgres/init-pgvector.sql'));
  const cssFile = path.join(target, 'src/index.css');
  // Workspace source directories live outside the app. Scan the installed packages instead.
  const css = fs.readFileSync(cssFile, 'utf8').replace(/^@source ["']\.\.\/\.\.\/.*?;\r?\n/gm, '');
  const standaloneSources = [
    '@source "../plugins";',
    '@source "../node_modules/@supertoolmarket/admin-ui/dist";',
    '@source "../node_modules/@supertoolmarket/admin-plugin-*/dist";',
  ];
  fs.writeFileSync(cssFile, [css, ...standaloneSources, ''].join('\n'));
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = path.join(packageDir, 'dist/template');
  fs.rmSync(output, { recursive: true, force: true });
  buildTemplate(output);
}
