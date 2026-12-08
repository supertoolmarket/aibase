import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  hasCodeExt,
  findTscPath,
  copyCjsFiles,
  fixImportExtensions,
  normalizeEsmSpecifier,
  normalizeCjsSpecifier,
  isPackageOutdatedOrIncomplete,
  rebuildDependency,
  runBuild,
  checkAndRunCli,
} from '../../scripts/build.mjs';

export async function runBuildUnitTests() {
  console.log('[M0-UT] Running Common Build Script Unit Tests...');

  // 1. hasCodeExt
  assert.equal(hasCodeExt('file.js'), true);
  assert.equal(hasCodeExt('file.cjs'), true);
  assert.equal(hasCodeExt('file.mjs'), true);
  assert.equal(hasCodeExt('file.ts'), true);
  assert.equal(hasCodeExt('file.d.ts'), true);
  assert.equal(hasCodeExt('file.d.cts'), true);
  assert.equal(hasCodeExt('file.json'), true);
  assert.equal(hasCodeExt('file.txt'), false);
  assert.equal(hasCodeExt('file'), false);

  // 2. findTscPath
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-test-'));
  try {
    // 2a. fallback 1: packageRoot node_modules/.bin/tsc
    const pkgBin = path.join(tmpDir, 'pkg/node_modules/.bin');
    fs.mkdirSync(pkgBin, { recursive: true });
    fs.writeFileSync(path.join(pkgBin, 'tsc'), '');
    const found1 = findTscPath({ packageRoot: path.join(tmpDir, 'pkg'), repoRoot: path.join(tmpDir, 'repo') });
    assert.equal(found1, path.join(pkgBin, 'tsc'));

    // 2b. fallback 2: repoRoot node_modules/.bin/tsc
    const repoBin = path.join(tmpDir, 'repo/node_modules/.bin');
    fs.mkdirSync(repoBin, { recursive: true });
    fs.writeFileSync(path.join(repoBin, 'tsc'), '');
    const found2 = findTscPath({ packageRoot: path.join(tmpDir, 'pkg2'), repoRoot: path.join(tmpDir, 'repo') });
    assert.equal(found2, path.join(repoBin, 'tsc'));

    // 2c. fallback 3: packages/bpmn-engine-nest/node_modules/.bin/tsc
    const bpmnBin = path.join(tmpDir, 'repo2/packages/bpmn-engine-nest/node_modules/.bin');
    fs.mkdirSync(bpmnBin, { recursive: true });
    fs.writeFileSync(path.join(bpmnBin, 'tsc'), '');
    const found3 = findTscPath({ packageRoot: path.join(tmpDir, 'pkg3'), repoRoot: path.join(tmpDir, 'repo2') });
    assert.equal(found3, path.join(bpmnBin, 'tsc'));

    // 2d. fallback 4: none exists -> returns bpmn-engine-nest path
    const emptyPkg = path.join(tmpDir, 'empty-pkg');
    const emptyRepo = path.join(tmpDir, 'empty-repo');
    fs.mkdirSync(emptyPkg, { recursive: true });
    fs.mkdirSync(emptyRepo, { recursive: true });
    const foundFallback = findTscPath({ packageRoot: emptyPkg, repoRoot: emptyRepo });
    assert.ok(foundFallback.includes('bpmn-engine-nest'));

    // 3. copyCjsFiles
    const srcCjs = path.join(tmpDir, 'cjs-src');
    const destCjs = path.join(tmpDir, 'cjs-dest');
    fs.mkdirSync(path.join(srcCjs, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcCjs, 'index.js'), 'code');
    fs.writeFileSync(path.join(srcCjs, 'index.d.ts'), 'types');
    fs.writeFileSync(path.join(srcCjs, 'index.js.map'), 'map');
    fs.writeFileSync(path.join(srcCjs, 'index.d.ts.map'), 'dmap');
    fs.writeFileSync(path.join(srcCjs, 'sub/other.js'), 'other');
    fs.writeFileSync(path.join(srcCjs, 'ignored.txt'), 'ignore');

    copyCjsFiles(srcCjs, destCjs);

    assert.ok(fs.existsSync(path.join(destCjs, 'index.cjs')));
    assert.ok(fs.existsSync(path.join(destCjs, 'index.d.cts')));
    assert.ok(fs.existsSync(path.join(destCjs, 'index.cjs.map')));
    assert.ok(fs.existsSync(path.join(destCjs, 'index.d.cts.map')));
    assert.ok(fs.existsSync(path.join(destCjs, 'sub/other.cjs')));

    // 4. fixImportExtensions
    const extDir = path.join(tmpDir, 'ext-test');
    fs.mkdirSync(path.join(extDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(extDir, 'sub/index.js'), '// sub');
    fs.writeFileSync(path.join(extDir, 'sub/index.cjs'), '// sub');

    // ESM file with from './sub', from './sibling', import('./sub'), import('./sibling')
    fs.writeFileSync(path.join(extDir, 'test.js'), `
      import foo from './sub';
      import bar from './sibling';
      import baz from './already.js';
      const d1 = import('./sub');
      const d2 = import('./sibling');
      const d3 = import('./already.js');
    `);
    fs.writeFileSync(path.join(extDir, 'sibling.js'), '// sib');

    // CJS file with require('./sub'), require('./sibling.js'), from in d.cts, dynamic import
    fs.writeFileSync(path.join(extDir, 'test.cjs'), `
      const foo = require('./sub');
      const bar = require('./sibling.js');
      const baz = require('./already.cjs');
      const d1 = import('./sub');
      const d2 = import('./sibling.js');
    `);
    fs.writeFileSync(path.join(extDir, 'test.d.cts'), `
      import foo from './sub';
      import bar from './sibling.js';
    `);

    fixImportExtensions(extDir);

    const fixedEsm = fs.readFileSync(path.join(extDir, 'test.js'), 'utf8');
    assert.ok(fixedEsm.includes("from './sub/index.js'"));
    assert.ok(fixedEsm.includes("from './sibling.js'"));
    assert.ok(fixedEsm.includes("from './already.js'"));
    assert.ok(fixedEsm.includes("import('./sub/index.js')"));
    assert.ok(fixedEsm.includes("import('./sibling.js')"));

    const fixedCjs = fs.readFileSync(path.join(extDir, 'test.cjs'), 'utf8');
    assert.ok(fixedCjs.includes("require('./sub/index.cjs')"));
    assert.ok(fixedCjs.includes("require('./sibling.cjs')"));
    assert.ok(fixedCjs.includes("import('./sub/index.cjs')"));
    assert.ok(fixedCjs.includes("import('./sibling.cjs')"));

    const fixedDcts = fs.readFileSync(path.join(extDir, 'test.d.cts'), 'utf8');
    assert.ok(fixedDcts.includes("from './sub/index.cjs'"));
    assert.ok(fixedDcts.includes("from './sibling.cjs'"));

    // 4b. normalizeEsmSpecifier & normalizeCjsSpecifier
    fs.writeFileSync(path.join(extDir, 'plain-file'), '');
    assert.equal(normalizeEsmSpecifier(extDir, './already.js'), './already.js');
    assert.equal(normalizeEsmSpecifier(extDir, './sub'), './sub/index.js');
    assert.equal(normalizeEsmSpecifier(extDir, './sibling'), './sibling.js');
    assert.equal(normalizeEsmSpecifier(extDir, './plain-file'), './plain-file.js');

    assert.equal(normalizeCjsSpecifier(extDir, './already.cjs'), './already.cjs');
    assert.equal(normalizeCjsSpecifier(extDir, './sibling.js'), './sibling.cjs');
    assert.equal(normalizeCjsSpecifier(extDir, './sub'), './sub/index.cjs');
    assert.equal(normalizeCjsSpecifier(extDir, './sibling'), './sibling.cjs');
    assert.equal(normalizeCjsSpecifier(extDir, './plain-file'), './plain-file.cjs');

    // 5. isPackageOutdatedOrIncomplete
    const pkgDir = path.join(tmpDir, 'test-pkg');
    // 5a. missing src or dist
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);

    fs.mkdirSync(path.join(pkgDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'dist'), { recursive: true });

    // 5b. empty sources
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);

    // Add source file
    const srcFile = path.join(pkgDir, 'src/main.ts');
    fs.writeFileSync(srcFile, 'export const a = 1;');

    // 5c. missing d.ts or js
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);

    const dtsFile = path.join(pkgDir, 'dist/main.d.ts');
    const jsFile = path.join(pkgDir, 'dist/main.js');
    fs.writeFileSync(dtsFile, 'export declare const a: number;');
    fs.writeFileSync(jsFile, 'export const a = 1;');

    // 5d. outdated d.ts or js (mtime of src > mtime of dts/js)
    const now = Date.now() / 1000;
    fs.utimesSync(dtsFile, now - 100, now - 100);
    fs.utimesSync(jsFile, now - 100, now - 100);
    fs.utimesSync(srcFile, now, now);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);

    // Make dts and js newer than src
    fs.utimesSync(srcFile, now - 100, now - 100);
    fs.utimesSync(dtsFile, now, now);
    fs.utimesSync(jsFile, now, now);

    // 5e. orphan d.ts in dist
    const orphanDts = path.join(pkgDir, 'dist/deleted.d.ts');
    fs.writeFileSync(orphanDts, 'orphan');
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);
    fs.rmSync(orphanDts);

    // 5f. missing index.d.ts
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);

    const indexSrc = path.join(pkgDir, 'src/index.ts');
    fs.writeFileSync(indexSrc, 'export * from "./main.js";');
    fs.utimesSync(indexSrc, now - 100, now - 100);

    const indexJs = path.join(pkgDir, 'dist/index.js');
    fs.writeFileSync(indexJs, 'export * from "./main.js";');
    fs.utimesSync(indexJs, now + 100, now + 100);

    const indexDts = path.join(pkgDir, 'dist/index.d.ts');
    fs.writeFileSync(indexDts, 'index');
    fs.utimesSync(indexDts, now + 100, now + 100);

    // 5g. configFile modified after index.d.ts
    const pkgJson = path.join(pkgDir, 'package.json');
    fs.writeFileSync(pkgJson, JSON.stringify({ name: 'test-pkg' }));
    fs.utimesSync(pkgJson, now + 200, now + 200);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);
    fs.utimesSync(pkgJson, now - 100, now - 100);

    // tsconfig.json modified
    fs.writeFileSync(path.join(pkgDir, 'tsconfig.json'), '{}');
    fs.utimesSync(path.join(pkgDir, 'tsconfig.json'), now + 200, now + 200);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);
    fs.utimesSync(path.join(pkgDir, 'tsconfig.json'), now - 100, now - 100);

    // tsconfig.build.json modified
    fs.writeFileSync(path.join(pkgDir, 'tsconfig.build.json'), '{}');
    fs.utimesSync(path.join(pkgDir, 'tsconfig.build.json'), now + 200, now + 200);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);
    fs.utimesSync(path.join(pkgDir, 'tsconfig.build.json'), now - 100, now - 100);

    // 5h. pg-scheduler-nestjs with newer upstream, older upstream, and missing upstream
    const nestPkgDir = path.join(tmpDir, 'pg-scheduler-nestjs');
    fs.mkdirSync(path.join(nestPkgDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(nestPkgDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(nestPkgDir, 'src/index.ts'), '');
    fs.utimesSync(path.join(nestPkgDir, 'src/index.ts'), now - 100, now - 100);
    fs.writeFileSync(path.join(nestPkgDir, 'dist/index.js'), '');
    fs.utimesSync(path.join(nestPkgDir, 'dist/index.js'), now - 50, now - 50);
    fs.writeFileSync(path.join(nestPkgDir, 'dist/index.d.ts'), '');
    fs.utimesSync(path.join(nestPkgDir, 'dist/index.d.ts'), now - 50, now - 50);

    const upstreamDts = path.join(tmpDir, 'packages/pg-scheduler/dist/index.d.ts');
    fs.mkdirSync(path.dirname(upstreamDts), { recursive: true });
    fs.writeFileSync(upstreamDts, '');
    fs.utimesSync(upstreamDts, now, now);
    assert.equal(isPackageOutdatedOrIncomplete(nestPkgDir, tmpDir), true);

    // upstream older than indexMtime
    fs.utimesSync(upstreamDts, now - 100, now - 100);
    assert.equal(isPackageOutdatedOrIncomplete(nestPkgDir, tmpDir), false);

    // upstream missing
    fs.rmSync(upstreamDts);
    assert.equal(isPackageOutdatedOrIncomplete(nestPkgDir, tmpDir), false);

    // 5i. @supertoolmarket/pg-scheduler missing or invalid dist/package.json
    const schedPkgDir = path.join(tmpDir, 'packages/pg-scheduler');
    fs.writeFileSync(path.join(schedPkgDir, 'package.json'), JSON.stringify({ name: '@supertoolmarket/pg-scheduler' }));
    fs.mkdirSync(path.join(schedPkgDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(schedPkgDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(schedPkgDir, 'src/index.ts'), '');
    fs.writeFileSync(path.join(schedPkgDir, 'dist/index.js'), '');
    fs.writeFileSync(path.join(schedPkgDir, 'dist/index.d.ts'), '');
    assert.equal(isPackageOutdatedOrIncomplete(schedPkgDir, tmpDir), true);

    fs.writeFileSync(path.join(schedPkgDir, 'dist/package.json'), JSON.stringify({ type: 'module' }));
    assert.equal(isPackageOutdatedOrIncomplete(schedPkgDir, tmpDir), true);

    fs.writeFileSync(path.join(schedPkgDir, 'dist/package.json'), JSON.stringify({ type: 'commonjs' }));
    fs.utimesSync(path.join(schedPkgDir, 'package.json'), now - 100, now - 100);
    fs.utimesSync(path.join(schedPkgDir, 'src/index.ts'), now - 100, now - 100);
    fs.utimesSync(path.join(schedPkgDir, 'dist/index.js'), now, now);
    fs.utimesSync(path.join(schedPkgDir, 'dist/index.d.ts'), now, now);
    assert.equal(isPackageOutdatedOrIncomplete(schedPkgDir, tmpDir), false);

    // 5j. catch block on invalid package.json
    fs.writeFileSync(path.join(schedPkgDir, 'package.json'), '{ invalid json');
    fs.utimesSync(path.join(schedPkgDir, 'package.json'), now - 100, now - 100);
    assert.equal(isPackageOutdatedOrIncomplete(schedPkgDir, tmpDir), true);

    // 5l. jsFile outdated while dtsFile is newer
    fs.utimesSync(dtsFile, now + 10, now + 10);
    fs.utimesSync(jsFile, now - 50, now - 50);
    fs.utimesSync(srcFile, now, now);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), true);
    fs.utimesSync(jsFile, now + 10, now + 10);

    // 5m. non-ts and directory in src / dist
    fs.writeFileSync(path.join(pkgDir, 'src/readme.md'), 'doc');
    fs.mkdirSync(path.join(pkgDir, 'src/sub'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'dist/sub'), { recursive: true });
    fs.utimesSync(indexDts, now + 100, now + 100);
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir, tmpDir), false);

    // 6. rebuildDependency
    let executedCmd = null;
    const mockExec = (cmd) => { executedCmd = cmd; };
    rebuildDependency(pkgDir, '@supertoolmarket/test-pkg', mockExec, tmpDir);
    assert.equal(executedCmd, 'pnpm --filter @supertoolmarket/test-pkg build');

    // 6b. rebuildDependency when dist does not exist
    const pkgNoDist = path.join(tmpDir, 'no-dist');
    fs.mkdirSync(pkgNoDist, { recursive: true });
    let noDistExecuted = false;
    rebuildDependency(pkgNoDist, '@supertoolmarket/no-dist', () => { noDistExecuted = true; });
    assert.ok(noDistExecuted);

    // 7. runBuild with mock options (rebuild triggered)
    let buildCommands = [];
    const mockBuildExec = (cmd) => { buildCommands.push(cmd); };
    const buildDist = path.join(tmpDir, 'mock-dist');
    runBuild({
      execSync: mockBuildExec,
      packageRoot: path.resolve('aibase/packages/common'),
      repoRoot: path.resolve('.'),
      distDir: buildDist,
    });
    assert.ok(buildCommands.some(cmd => cmd.includes('tsconfig.esm.json')));
    assert.ok(buildCommands.some(cmd => cmd.includes('tsconfig.cjs.json')));

    // 7b. runBuild when upstream dependencies are up to date and outDir already exists
    buildCommands = [];
    runBuild({
      execSync: mockBuildExec,
      packageRoot: path.resolve('aibase/packages/common'),
      repoRoot: tmpDir,
      distDir: buildDist,
    });
    assert.ok(buildCommands.some(cmd => cmd.includes('tsconfig.esm.json')));

    // 7c. runBuild with default arguments (exercises real build + all defaulted parameters)
    runBuild();

    // 8. Default options fallback coverage
    assert.equal(typeof findTscPath(), 'string');
    assert.equal(isPackageOutdatedOrIncomplete(pkgDir), true);
    assert.equal(hasCodeExt('foo'), false);

    // 9. checkAndRunCli branches
    let cliRan = false;
    assert.equal(checkAndRunCli(null), false);
    assert.equal(checkAndRunCli('other.js'), false);
    assert.equal(checkAndRunCli('some/build.mjs', () => { cliRan = true; }), true);
    assert.equal(cliRan, true);

  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('    ✓ Common build script unit tests passed');
}
