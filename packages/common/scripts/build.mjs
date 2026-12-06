import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultPackageRoot = path.resolve(__dirname, '..');
const defaultRepoRoot = path.resolve(defaultPackageRoot, '../../..');

export const CODE_EXTS = new Set(['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.json', '.d.ts', '.d.cts']);

export function hasCodeExt(filePath) {
  const ext = path.extname(filePath);
  return CODE_EXTS.has(ext);
}

export function isPackageOutdatedOrIncomplete(
  packageDir,
  repoRoot = defaultRepoRoot,
) {
  const srcDir = path.join(packageDir, 'src');
  const distDir = path.join(packageDir, 'dist');
  if (!fs.existsSync(srcDir) || !fs.existsSync(distDir)) return true;

  // 1. 递归收集 src 目录下所有源码文件
  const sourceFiles = [];
  function collectSources(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        collectSources(full);
      } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        sourceFiles.push(full);
      }
    }
  }
  collectSources(srcDir);

  if (sourceFiles.length === 0) return true;

  // 2. 检查每个源码文件对应的声明产物 (.d.ts) 和 JS 产物 (.js) 是否存在，且产物是否最新
  for (const srcFile of sourceFiles) {
    const rel = path.relative(srcDir, srcFile);
    const dtsFile = path.join(distDir, rel.replace(/\.ts$/, '.d.ts'));
    const jsFile = path.join(distDir, rel.replace(/\.ts$/, '.js'));
    if (!fs.existsSync(dtsFile) || !fs.existsSync(jsFile)) {
      return true;
    }
    const srcMtime = fs.statSync(srcFile).mtimeMs;
    if (fs.statSync(dtsFile).mtimeMs < srcMtime || fs.statSync(jsFile).mtimeMs < srcMtime) {
      return true;
    }
  }

  // 3. 检查 dist 目录下是否存在无对应源码的孤立声明文件（源码被删除的场景）
  const distDtsFiles = [];
  function collectDts(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        collectDts(full);
      } else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
        distDtsFiles.push(full);
      }
    }
  }
  collectDts(distDir);

  for (const dtsFile of distDtsFiles) {
    const rel = path.relative(distDir, dtsFile);
    const expectedSrc = path.join(srcDir, rel.replace(/\.d\.ts$/, '.ts'));
    if (!fs.existsSync(expectedSrc)) {
      return true;
    }
  }

  // 4. 检查配置文件变更（package.json, tsconfig.json, tsconfig.build.json）
  const indexDts = path.join(distDir, 'index.d.ts');
  if (!fs.existsSync(indexDts)) return true;
  const indexMtime = fs.statSync(indexDts).mtimeMs;

  for (const configFile of ['package.json', 'tsconfig.json', 'tsconfig.build.json']) {
    const configPath = path.join(packageDir, configFile);
    if (fs.existsSync(configPath) && fs.statSync(configPath).mtimeMs > indexMtime) {
      return true;
    }
  }

  // 4b. 检查上游依赖项（如 pg-scheduler-nestjs 依赖 pg-scheduler）的声明产物时间戳
  if (path.basename(packageDir) === 'pg-scheduler-nestjs') {
    const upstreamDts = path.resolve(repoRoot, 'libs/pg-scheduler/dist/index.d.ts');
    if (fs.existsSync(upstreamDts) && fs.statSync(upstreamDts).mtimeMs > indexMtime) {
      return true;
    }
  }

  // 5. 对 ESM 根包但以 CJS 编译的调度核心包，检查运行时模块格式标记 dist/package.json
  const rootPkgJson = path.join(packageDir, 'package.json');
  if (fs.existsSync(rootPkgJson)) {
    try {
      const rootPkg = JSON.parse(fs.readFileSync(rootPkgJson, 'utf8'));
      if (rootPkg.name === '@stm/pg-scheduler') {
        const distPkgJson = path.join(distDir, 'package.json');
        if (!fs.existsSync(distPkgJson)) return true;
        const parsedDistPkg = JSON.parse(fs.readFileSync(distPkgJson, 'utf8'));
        if (parsedDistPkg.type !== 'commonjs') return true;
      }
    } catch {
      return true;
    }
  }

  return false;
}

export function rebuildDependency(
  packageDir,
  filterName,
  runner,
  repoRoot = defaultRepoRoot,
) {
  const distDir = path.join(packageDir, 'dist');
  if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
  runner(`pnpm --filter ${filterName} build`, { cwd: repoRoot, stdio: 'inherit' });
}

export function copyCjsFiles(
  srcDir,
  targetDir,
) {
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);

    if (entry.isDirectory()) {
      fs.mkdirSync(targetPath, { recursive: true });
      copyCjsFiles(srcPath, targetPath);
    } else if (entry.name.endsWith('.js')) {
      const cjsPath = targetPath.replace(/\.js$/, '.cjs');
      fs.copyFileSync(srcPath, cjsPath);
    } else if (entry.name.endsWith('.d.ts')) {
      const dctsPath = targetPath.replace(/\.d\.ts$/, '.d.cts');
      fs.copyFileSync(srcPath, dctsPath);
    } else if (entry.name.endsWith('.js.map')) {
      const cjsMapPath = targetPath.replace(/\.js\.map$/, '.cjs.map');
      fs.copyFileSync(srcPath, cjsMapPath);
    } else if (entry.name.endsWith('.d.ts.map')) {
      const dctsMapPath = targetPath.replace(/\.d\.ts\.map$/, '.d.cts.map');
      fs.copyFileSync(srcPath, dctsMapPath);
    }
  }
}

export function normalizeEsmSpecifier(dir, relPath) {
  if (!hasCodeExt(relPath)) {
    const absTarget = path.resolve(dir, relPath);
    if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
      return `${relPath}/index.js`;
    }
    return `${relPath}.js`;
  }
  return relPath;
}

export function normalizeCjsSpecifier(dir, relPath) {
  let cleanPath = relPath;
  if (cleanPath.endsWith('.js')) {
    cleanPath = cleanPath.slice(0, -3);
  }
  if (!hasCodeExt(cleanPath)) {
    const absTarget = path.resolve(dir, cleanPath);
    if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
      return `${cleanPath}/index.cjs`;
    }
    return `${cleanPath}.cjs`;
  }
  return cleanPath;
}

export function fixImportExtensions(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      fixImportExtensions(fullPath);
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) {
      let content = fs.readFileSync(fullPath, 'utf8');
      content = content.replace(/(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g, (_, prefix, relPath, suffix) =>
        `${prefix}${normalizeEsmSpecifier(dir, relPath)}${suffix}`);
      content = content.replace(/(import\(['"])(\.\.?\/[^'"]+?)(['"]\))/g, (_, prefix, relPath, suffix) =>
        `${prefix}${normalizeEsmSpecifier(dir, relPath)}${suffix}`);
      fs.writeFileSync(fullPath, content, 'utf8');
    } else if (entry.name.endsWith('.cjs') || entry.name.endsWith('.d.cts')) {
      let content = fs.readFileSync(fullPath, 'utf8');
      content = content.replace(/(require\(['"])(\.\.?\/[^'"]+?)(['"]\))/g, (_, prefix, relPath, suffix) =>
        `${prefix}${normalizeCjsSpecifier(dir, relPath)}${suffix}`);
      content = content.replace(/(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g, (_, prefix, relPath, suffix) =>
        `${prefix}${normalizeCjsSpecifier(dir, relPath)}${suffix}`);
      content = content.replace(/(import\(['"])(\.\.?\/[^'"]+?)(['"]\))/g, (_, prefix, relPath, suffix) =>
        `${prefix}${normalizeCjsSpecifier(dir, relPath)}${suffix}`);
      fs.writeFileSync(fullPath, content, 'utf8');
    }
  }
}

export function findTscPath({
  packageRoot: pkgRoot = defaultPackageRoot,
  repoRoot: repo = defaultRepoRoot,
} = {}) {
  let tscPath = path.resolve(pkgRoot, 'node_modules/.bin/tsc');
  if (!fs.existsSync(tscPath)) {
    tscPath = path.resolve(repo, 'node_modules/.bin/tsc');
  }
  if (!fs.existsSync(tscPath)) {
    tscPath = path.resolve(repo, 'bpmn2/packages/engine/node_modules/.bin/tsc');
  }
  return tscPath;
}

export function runBuild({
  execSync: runner = execSync,
  packageRoot: pkgRoot = defaultPackageRoot,
  repoRoot: repo = defaultRepoRoot,
  distDir: outDir = path.resolve(pkgRoot, 'dist'),
} = {}) {
  const tempCjsDir = path.resolve(outDir, 'cjs');

  console.log('[build] Starting admin-common dual-format build...');

  const schedulerDir = path.resolve(repo, 'libs/pg-scheduler');
  const schedulerNestDir = path.resolve(repo, 'libs/pg-scheduler-nestjs');

  let schedulerCoreRebuilt = false;

  if (isPackageOutdatedOrIncomplete(schedulerDir, repo)) {
    console.log('[build] Upstream pg-scheduler declaration/runtime artifacts missing, incomplete or outdated, rebuilding...');
    rebuildDependency(schedulerDir, '@stm/pg-scheduler', runner, repo);
    schedulerCoreRebuilt = true;
  }

  if (schedulerCoreRebuilt || isPackageOutdatedOrIncomplete(schedulerNestDir, repo)) {
    console.log('[build] Upstream pg-scheduler-nestjs declaration artifacts missing, incomplete, outdated or upstream core rebuilt, rebuilding...');
    rebuildDependency(schedulerNestDir, '@stm/pg-scheduler-nestjs', runner, repo);
  }

  // 1. 清理 dist
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const tscPath = findTscPath({ packageRoot: pkgRoot, repoRoot: repo });

  // 2. 编译 ESM 产物及 .d.ts
  console.log('[build] Compiling ESM output (.js + .d.ts)...');
  runner(`"${tscPath}" -p tsconfig.esm.json`, { cwd: pkgRoot, stdio: 'inherit' });

  // 3. 编译 CommonJS 产物到临时目录
  console.log('[build] Compiling CJS output (.cjs + .d.cts)...');
  runner(`"${tscPath}" -p tsconfig.cjs.json`, { cwd: pkgRoot, stdio: 'inherit' });

  // 4. 将 cjs 产物重命名并移动到对应 dist 路径
  if (fs.existsSync(tempCjsDir)) {
    copyCjsFiles(tempCjsDir, outDir);
    fs.rmSync(tempCjsDir, { recursive: true, force: true });
  }

  // 5. 补齐 ESM 和 CJS 内部相对引用的文件扩展名
  fixImportExtensions(outDir);

  console.log('[build] Build and extension normalization completed successfully.');
}

export function checkAndRunCli(entryArg = process.argv[1], buildFn = runBuild) {
  if (entryArg && entryArg.endsWith('build.mjs')) {
    buildFn();
    return true;
  }
  return false;
}

checkAndRunCli();
