/* Admin 2.0 Unit Test Coverage Measurement Engine with Node 24 & Istanbul */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { fileURLToPath } = require('node:url');

if (require.main === module) {
  measure().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  // Tests resolve packages normally. Substitute only the measured modules at load time.
  const work = process.env.ADMIN2_BASELINE_WORK;
  const replacements = readJson(path.join(work, 'modules.json'));
  require('node:module').registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'virtual:admin-extensions') {
        return {
          url: 'data:text/javascript,' + encodeURIComponent('export const extensions = [];'),
          shortCircuit: true,
        };
      }
      if (specifier.endsWith('.css') || specifier.includes('.css?')) {
        return {
          url: 'data:text/javascript,' + encodeURIComponent('export default {};'),
          shortCircuit: true,
        };
      }
      if (specifier === 'tsup') {
        const repoRoot = path.resolve(__dirname, '../..');
        const pnpmDir = path.join(repoRoot, 'node_modules/.pnpm');
        const tsupEntry = fs.readdirSync(pnpmDir).find(d => d.startsWith('tsup@'));
        if (tsupEntry) {
          const tsupIndex = path.join(pnpmDir, tsupEntry, 'node_modules/tsup/dist/index.js');
          return { url: require('node:url').pathToFileURL(tsupIndex).href, shortCircuit: true };
        }
      }
      if (context.parentURL && (specifier.startsWith('./') || specifier.startsWith('../'))) {
        try {
          const parentPath = fileURLToPath(context.parentURL);
          const resolvedTarget = path.resolve(path.dirname(parentPath), specifier);
          if (!fs.existsSync(resolvedTarget)) {
            const candidates = [
              resolvedTarget + '.tsx',
              resolvedTarget + '.ts',
              resolvedTarget + '.jsx',
              resolvedTarget + '.js',
              resolvedTarget + '.mjs',
              resolvedTarget.replace(/\.js$/, '.tsx'),
              resolvedTarget.replace(/\.js$/, '.ts'),
            ];
            for (const cand of candidates) {
              if (fs.existsSync(cand)) {
                return { url: require('node:url').pathToFileURL(cand).href, shortCircuit: true };
              }
            }
          }
        } catch {}
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const filePath = url.startsWith('file:') && fileURLToPath(url);
      const replacement = filePath && (replacements[filePath] || replacements[filePath + '.js']);
      if (replacement) {
        const format = (filePath && filePath.endsWith('.cjs')) ? 'commonjs' : 'module';
        return { format, source: fs.readFileSync(replacement, 'utf8'), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
  process.on('exit', () => {
    fs.writeFileSync(process.env.ADMIN2_BASELINE_HITS, JSON.stringify(globalThis.__coverage__ || {}));
  });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function run(command, args, options = {}) {
  const child = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(`${command} ${args.join(' ')} exited with ${child.signal || child.status}`);
}

function matchesFilter(pkgOrFile, filter) {
  if (!filter) return true;
  const normalized = pkgOrFile.replace(/^aibase\//, '');
  return normalized === filter ||
         normalized.startsWith(filter + '/') ||
         normalized.startsWith('packages/' + filter + '/') ||
         normalized.startsWith('plugins/' + filter + '/') ||
         normalized === 'packages/' + filter ||
         normalized === 'plugins/' + filter;
}

function selectedRuns(filter) {
  const runs = [];
  function add(dir, file, args = []) {
    if (matchesFilter(dir, filter)) {
      runs.push({ dir, file, args });
    }
  }
  
  // 1. common
  add('packages/common', 'test/unit/index.mjs');

  // 2. core
  add('packages/core', 'test/unit-database-and-utils.spec.mjs');
  add('packages/core', 'test/unit-auth-guards-dtos.spec.mjs');
  add('packages/core', 'test/unit-controllers-and-services.spec.mjs');
  add('packages/core', 'test/unit-auth-and-roles-deep.spec.mjs');
  add('packages/core', 'test/unit-settings-sudo-compliance-deep.spec.mjs');
  add('packages/core', 'test/unit-realtime-scheduler-db-deep.spec.mjs');
  add('packages/core', 'test/tenant-context.spec.mjs');
  add('packages/core', 'test/m2-01-rbac.spec.mjs');
  add('packages/core', 'test/m2-04-system.spec.mjs');
  add('packages/core', 'test/m3-00-member-extension.spec.mjs');
  add('packages/core', 'test/m3-00-permission-registry.spec.mjs');
  add('packages/core', 'test/m3-00-scheduler-reconciliation.spec.mjs');
  add('packages/core', 'test/m3-00-schema-installer.spec.mjs');
  add('packages/core', 'test/m3-05-realtime.spec.mjs');
  add('packages/core', 'test/m4-01-compliance.spec.mjs');
  add('packages/core', 'test/m4-02-security-sessions.spec.mjs');
  add('packages/core', 'test/m4-03-platform.spec.mjs');
  add('packages/core', 'test/m4-04-sudo-breakglass.spec.mjs');
  add('packages/core', 'test/m4-05-menu-datascope-field.spec.mjs');
  add('packages/core', 'test/m4-06-setup-register.spec.mjs');
  add('packages/core', 'test/security.spec.mjs');
  add('packages/core', 'test/test-auth-addon.mjs');
  add('packages/core', 'test/test-settings-addon.mjs');
  add('packages/core', 'test/test-realtime-scheduler-addon.mjs');

  // 3. ui
  add('packages/ui', 'test/m2-02-shell.spec.mjs');
  add('packages/ui', 'test/m2-03-slots.spec.mjs');
  add('packages/ui', 'test/m2-04-containers.spec.mjs');
  add('packages/ui', 'test/m2-05-table-sync.spec.mjs');
  add('packages/ui', 'test/m3-00-slots-extension.spec.mjs');
  add('packages/ui', 'test/m4-05-menu-layout.spec.mjs');
  add('packages/ui', 'test/m4-06-search-setup.spec.mjs');
  add('packages/ui', 'test/unit-ui-store-http-realtime.spec.mjs');
  add('packages/ui', 'test/unit-ui-hooks-components.spec.mjs');
  add('packages/ui', 'test/unit-ui-pages-layout.spec.mjs');
  add('packages/ui', 'test/unit-ui-components-deep.spec.mjs');
  add('packages/ui', 'test/unit-ui-pages-deep.spec.mjs');
  add('packages/ui', 'test/unit-ui-100-complete.spec.mjs');
  add('packages/ui', 'test/unit-ui-100-gap-closer.spec.mjs');
  add('packages/ui', 'test/unit-ui-gap-core-and-components.spec.mjs');
  add('packages/ui', 'test/unit-ui-gap-pages.spec.mjs');
  add('packages/ui', 'test/unit-ui-perfect-100.spec.mjs');

  // 4. vite-plugin
  add('packages/vite-plugin', 'test/vite-plugin.spec.mjs');

  // 5. app
  add('packages/app', 'server/test/m3-00-bootstrapper.spec.mjs');
  add('packages/app', 'server/test/env-and-dev.spec.mjs');
  add('packages/app', 'server/test/main-and-seed.spec.mjs');
  add('packages/app', 'server/test/client-and-vite-config.spec.mjs');

  // 6. plugins (ai-agent excluded per project instructions)
  add('plugins/sample', 'test/sample-plugin.spec.mjs');
  add('plugins/system-tools', 'test/m4-07-system-tools.spec.mjs');
  add('plugins/system-tools', 'test/unit-system-tools-deep.spec.mjs');
  add('plugins/audit', 'test/m3-01-audit.spec.mjs');
  add('plugins/audit', 'test/unit-audit-deep.spec.mjs');
  add('plugins/dict', 'test/m3-02-dict.spec.mjs');
  add('plugins/dict', 'test/unit-dict-deep.spec.mjs');
  add('plugins/org', 'test/m3-03-org.spec.mjs');
  add('plugins/org', 'test/unit-org-deep.spec.mjs');
  add('plugins/api-key', 'test/m3-04-api-key.spec.mjs');
  add('plugins/api-key', 'test/unit-api-key-deep.spec.mjs');
  add('plugins/storage', 'test/m3-04-storage.spec.mjs');
  add('plugins/storage', 'test/unit-storage-deep.spec.mjs');
  add('plugins/message', 'test/m3-05-message.spec.mjs');
  add('plugins/message', 'test/unit-message-deep.spec.mjs');
  add('plugins/bpmn', 'test/m3-06-bpmn.spec.mjs');
  add('plugins/bpmn', 'test/unit-bpmn-deep.spec.mjs');
  add('plugins/bpmn', 'test/unit-bpmn-server-100.spec.mjs');
  add('plugins/bpmn', 'test/unit-bpmn-client-100.spec.mjs');

  // 7. scripts
  add('scripts', 'test/check-plugin-db.spec.mjs');

  return runs;
}

async function measure() {
  const root = path.resolve(__dirname, '../..');
  process.chdir(root);
  const filter = process.argv[2];
  const library = name => require(path.join(root, 'node_modules/.pnpm/node_modules', name));
  const coverage = library('istanbul-lib-coverage');
  const sourceMaps = library('istanbul-lib-source-maps').createSourceMapStore();
  const instrumenter = library('istanbul-lib-instrument').createInstrumenter({ esModules: true, compact: false });
  const cjsInstrumenter = library('istanbul-lib-instrument').createInstrumenter({ esModules: false, compact: false });
  const ts = library('typescript');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'admin2-unit-coverage-'));
  try {
    const list = path.join(work, 'tracked');
    const fd = fs.openSync(list, 'w');
    try { run('git', ['ls-files', '-z', '--', 'aibase'], { stdio: ['ignore', fd, 'inherit'] }); }
    finally { fs.closeSync(fd); }
    const tracked = fs.readFileSync(list, 'utf8').split('\0').filter(Boolean);
    const candidates = tracked.filter(file =>
      /\.(tsx?|m?js)$/.test(file) && !/\/test\/|\/public\/|\.d\.(ts|mts)$/.test(file) &&
      !/\/(test-pack-cleanroom|test-uat-message|verify-tri-state-matrix)\.mjs$/.test(file) &&
      !/^aibase\/plugins\/ai-agent\//.test(file)); // ai-agent excluded per team assignment

    for (const manifest of tracked.filter(f => /^aibase\/(packages|plugins)\/[^/]+\/package\.json$/.test(f))) {
      const pkg = path.dirname(manifest);
      if (pkg === 'aibase/packages/app' || pkg === 'aibase/plugins/ai-agent') continue;
      if (filter && !matchesFilter(pkg, filter)) continue;
      run(process.execPath, [path.join(pkg, 'node_modules/typescript/bin/tsc'), '-p', pkg,
        '--outDir', path.join(work, pkg), '--sourceMap', 'true', '--declaration', 'false', '--declarationMap', 'false']);
    }

    const modules = {};
    const merged = coverage.createCoverageMap({});
    function instrument(key, code, source, map, isCjs = false) {
      if (map) {
        if (map.sources.length !== 1) throw Error('Expected one source in ' + key);
        sourceMaps.registerMap(key, { ...map, sources: [source], sourceRoot: '' });
      }
      const out = path.join(work, Object.keys(modules).length + '.js');
      const inst = isCjs ? cjsInstrumenter : instrumenter;
      fs.writeFileSync(out, inst.instrumentSync(code, key));
      modules[key] = out;
      merged.addFileCoverage(inst.lastFileCoverage());
    }

    const activeCandidates = filter ? candidates.filter(f => matchesFilter(f, filter)) : candidates;
    for (const file of activeCandidates) {
      const source = path.resolve(file);
      const match = file.match(/^(aibase\/(?:packages|plugins)\/[^/]+)\/src\/(.*)\.tsx?$/);
      if (match && match[1] !== 'aibase/packages/app') {
        const [pkg, relative] = match.slice(1);
        const key = path.resolve(pkg, 'dist', relative + '.js');
        const fresh = path.join(work, pkg, relative + '.js');
        const output = pkg === 'aibase/packages/common' ? key : fresh;
        instrument(key, fs.readFileSync(output, 'utf8'), source, readJson(output + '.map'));
        if (pkg === 'aibase/packages/common') {
          const cjs = path.resolve(pkg, 'dist', relative + '.cjs');
          instrument(cjs, fs.readFileSync(cjs, 'utf8'), source, readJson(cjs + '.map'), true);
        }
      } else if (file.endsWith('.mjs')) {
        instrument(source, fs.readFileSync(source, 'utf8'), source);
      } else if (file.endsWith('tsup.config.ts')) {
        const emit = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
          fileName: source,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
        });
        const transpiledKey = source + '.transpiled.js';
        instrument(transpiledKey, emit.outputText, source, JSON.parse(emit.sourceMapText));
        modules[source] = modules[transpiledKey];
      } else {
        const emit = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
          fileName: source,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
            experimentalDecorators: true, emitDecoratorMetadata: true, jsx: ts.JsxEmit.ReactJSX, sourceMap: true },
        });
        instrument(source + '.js', emit.outputText, source, JSON.parse(emit.sourceMapText));
        modules[source] = modules[source + '.js'];
      }
    }

    fs.writeFileSync(path.join(work, 'modules.json'), JSON.stringify(modules));
    const runs = selectedRuns(filter);
    if (!runs.length) {
      throw Error('No test runs matched filter: ' + filter);
    }
    for (const [index, test] of runs.entries()) {
      const hits = path.join(work, 'hits-' + index + '.json');
      run(process.execPath, ['--require', __filename, ...test.args, test.file], {
        cwd: path.join(root, 'aibase', test.dir),
        env: { ...process.env, ADMIN2_BASELINE_WORK: work, ADMIN2_BASELINE_HITS: hits },
      });
      const result = readJson(hits);
      if (!Object.keys(result).length) throw Error('No counters from ' + test.file);
      merged.merge(result);
    }

    const mapped = await sourceMaps.transformCoverage(merged);
    const groups = new Map();
    const unmapped = [];
    const missingBranches = [];
    const unhitFiles = [];

    for (const file of activeCandidates) {
      const group = file.startsWith('aibase/scripts/') ? 'scripts' : file.split('/').slice(1, 3).join('/');
      if (!groups.has(group)) groups.set(group, coverage.createCoverageSummary());
      const resolved = path.resolve(file);
      if (!mapped.data[resolved]) {
        // Pure types and barrel files without executable logic
        unmapped.push(file);
        continue;
      }
      const fileCov = mapped.fileCoverageFor(resolved);
      const summary = fileCov.toSummary();
      groups.get(group).merge(summary);
      const missing = summary.branches.total - summary.branches.covered;
      if (missing > 0) {
        missingBranches.push({ file, missing, branches: `${summary.branches.covered}/${summary.branches.total}` });
      }
      if (summary.lines.pct < 100 || summary.branches.pct < 100 || summary.functions.pct < 100 || summary.statements.pct < 100) {
        const details = [];
        const sourceCode = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
        const missingItems = [];
        for (const [bId, hits] of Object.entries(fileCov.b || {})) {
          hits.forEach((hit, idx) => {
            if (hit === 0) {
              const bMeta = fileCov.branchMap[bId];
              const loc = bMeta?.locations?.[idx]?.start?.line ?? bMeta?.loc?.start?.line ?? bMeta?.type;
              const snippet = typeof loc === 'number' && sourceCode[loc - 1] ? sourceCode[loc - 1].trim() : '';
              details.push(`b${bId}[${idx}]@L${loc}(${bMeta?.type})`);
              missingItems.push({ type: 'branch', id: bId, idx, line: loc, bType: bMeta?.type, snippet });
            }
          });
        }
        for (const [fId, hit] of Object.entries(fileCov.f || {})) {
          if (hit === 0) {
            const fnMeta = fileCov.fnMap[fId];
            const line = fnMeta?.decl?.start?.line ?? fnMeta?.loc?.start?.line;
            const snippet = typeof line === 'number' && sourceCode[line - 1] ? sourceCode[line - 1].trim() : '';
            details.push(`fn${fId}@L${line}(${fnMeta?.name || 'anonymous'})`);
            missingItems.push({ type: 'function', id: fId, name: fnMeta?.name, line, snippet });
          }
        }
        for (const [lId, hit] of Object.entries(fileCov.s || {})) {
          if (hit === 0) {
            const line = fileCov.statementMap[lId]?.start?.line;
            const snippet = typeof line === 'number' && sourceCode[line - 1] ? sourceCode[line - 1].trim() : '';
            details.push(`L${line}`);
            missingItems.push({ type: 'statement', id: lId, line, snippet });
          }
        }
        unhitFiles.push({
          file: file.replace(/^aibase\//, ''),
          lines: `${summary.lines.covered}/${summary.lines.total} (${summary.lines.pct}%)`,
          branches: `${summary.branches.covered}/${summary.branches.total} (${summary.branches.pct}%)`,
          funcs: `${summary.functions.covered}/${summary.functions.total} (${summary.functions.pct}%)`,
          stmts: `${summary.statements.covered}/${summary.statements.total} (${summary.statements.pct}%)`,
          missing: details.join(', '),
          missingItems,
        });
      }
    }
    if (unhitFiles.length) {
      fs.writeFileSync(path.resolve(root, 'aibase/unhit-detail.json'), JSON.stringify(unhitFiles, null, 2));
    }

    groups.set('TOTAL', mapped.getCoverageSummary());
    const rows = {};
    for (const [group, summary] of groups) {
      rows[group] = Object.fromEntries(['lines', 'statements', 'functions', 'branches'].map(key => {
        const { covered, total, pct } = summary[key];
        return [key, `${covered}/${total} (${pct}%)`];
      }));
    }
    console.log('\n=================== ADMIN 2.0 UNIT TEST COVERAGE ===================');
    console.table(rows);
    console.log(`\nSource candidates: ${candidates.length}. Files without mapped counters (pure types/interfaces): ${unmapped.length}`);
    if (unmapped.length) {
      console.log('Unmapped files:');
      console.log(unmapped.join('\n'));
    }
    if (filter && unhitFiles.length) {
      console.log(`\nFiles not at 100% in ${filter} (${unhitFiles.length}):`);
      for (const u of unhitFiles) {
        console.log(`- ${u.file}: stmts ${u.stmts}, branches ${u.branches}, funcs ${u.funcs} | missing: ${u.missing}`);
      }
    } else {
      console.log('\nTop 15 files with missing branches:');
      console.table(missingBranches.sort((a, b) => b.missing - a.missing).slice(0, 15));
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
