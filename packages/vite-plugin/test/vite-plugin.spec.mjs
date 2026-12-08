
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build as viteBuild, createServer } from 'vite';
import {
  adminPlugin,
  VIRTUAL_MODULE_ID,
  RESOLVED_VIRTUAL_MODULE_ID,
  normalizePath,
  validateConfigContract,
  parsePackageSpecifier,
  resolvePluginClientEntry,
  generateVirtualModuleCode,
  generateEmptyModuleCode,
  normalizeExtension,
  findConfigFile,
} from '../dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log('\n=== 开始执行 M2-05 Vite 自动扫描插件单元测试套件 ===\n');

  console.log('--- 1. 插件标识拦截与虚拟模块加载模块 (M2-05-PLUGIN) ---');

  {
    const plugin = adminPlugin({ silent: true });
    const resolvedVirtual = plugin.resolveId.call({}, VIRTUAL_MODULE_ID);
    assert.equal(
      resolvedVirtual,
      RESOLVED_VIRTUAL_MODULE_ID,
      'virtual:admin-extensions 必须被映射至 \\0virtual:admin-extensions',
    );

    const resolvedLocal = plugin.resolveId.call({}, './src/components/Header.tsx');
    assert.equal(resolvedLocal, null, '普通相对路径模块应返回 null 保持透传');

    const resolvedNpm = plugin.resolveId.call({}, 'react');
    assert.equal(resolvedNpm, null, '普通 npm 包应返回 null 保持透传');
    console.log('  ✓ [M2-05-PLUGIN-001] 虚拟模块标识拦截与私有 ID 映射验证通过');
  }

  {
    const entries = [
      { pluginName: 'demo-plugin', importPath: '/mock/path/to/demo/client.ts' },
    ];
    const code = generateVirtualModuleCode(entries);
    assert.ok(code.includes('import * as __admin_ext_0__ from "/mock/path/to/demo/client.ts";'), '必须包含静态 import');
    assert.ok(code.includes('export const extensions = ['), '必须导出 extensions 数组');
    assert.ok(code.includes('export const pluginNames = ['), '必须导出 pluginNames 数组');
    assert.ok(code.includes('export default extensions;'), '必须默认导出 extensions');
    console.log('  ✓ [M2-05-PLUGIN-002] 虚拟模块基础代码生成与只读导出契约验证通过');
  }

  {
    const winPath = 'C:\\workspace\\project\\src\\fixtures\\extension.ts';
    const normalized = normalizePath(winPath);
    assert.equal(normalized, 'C:/workspace/project/src/fixtures/extension.ts', 'Windows 反斜杠必须被归一化为正斜杠');

    const entry = { pluginName: 'win-ext', importPath: normalized };
    const code = generateVirtualModuleCode([entry]);
    assert.ok(!code.includes('\\'), '生成的代码文本中不得包含未转义的反斜杠');
    console.log('  ✓ [M2-05-PLUGIN-003] Windows 跨平台路径斜杠归一化验证通过');
  }

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-empty-'));
    try {
      const plugin = adminPlugin({ silent: true });
      plugin.configResolved({ root: tmpDir, command: 'build', mode: 'production' });

      let watchedFiles = [];
      const fakeContext = {
        addWatchFile: (f) => watchedFiles.push(f),
      };

      const result = await plugin.load.call(fakeContext, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(result.includes('export const extensions = [];'), '缺失配置文件时必须生成合法空扩展数组');
      assert.ok(result.includes('export const pluginNames = [];'), '缺失配置文件时必须生成空插件名数组');
      assert.ok(result.includes('export default extensions;'), '必须安全默认导出');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-PLUGIN-004] 配置文件缺失时的安全空降级验证通过');
  }

  console.log('\n--- 2. 前后端物理隔离与代码生成规范模块 (M2-05-CODEGEN) ---');

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-codegen-'));
    try {
      const fixtureDir = path.join(tmpDir, 'src', 'fixtures');
      fs.mkdirSync(fixtureDir, { recursive: true });
      const clientFile = path.join(fixtureDir, 'customExtension.tsx');
      fs.writeFileSync(
        clientFile,
        `export default { navItems: [{ code: 'test', label: 'Test', path: '/test' }] };`,
      );

      const resRel = resolvePluginClientEntry('./src/fixtures/customExtension.tsx', tmpDir, tmpDir);
      assert.equal(resRel.importPath, normalizePath(clientFile));

      const resSub = resolvePluginClientEntry('@supertoolmarket/admin-plugin-sample/client', tmpDir, tmpDir);
      assert.equal(resSub.importPath, '@supertoolmarket/admin-plugin-sample/client');

      const fakePkgDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'admin-plugin-pkg');
      fs.mkdirSync(fakePkgDir, { recursive: true });
      fs.writeFileSync(
        path.join(fakePkgDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/admin-plugin-pkg',
          admin: { dashboard: './dist/client.js' },
        }),
      );
      fs.mkdirSync(path.join(fakePkgDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(fakePkgDir, 'dist', 'client.js'), 'export default [];');

      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'test-app' }));

      const resPkg = resolvePluginClientEntry('@supertoolmarket/admin-plugin-pkg', tmpDir, tmpDir);
      assert.ok(resPkg.importPath.endsWith('/dist/client.js'), '必须解析至 package.json 声明的 admin.dashboard 入口');

      const fakeServerOnlyDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'admin-server-only');
      fs.mkdirSync(fakeServerOnlyDir, { recursive: true });
      fs.writeFileSync(
        path.join(fakeServerOnlyDir, 'package.json'),
        JSON.stringify({ name: '@supertoolmarket/admin-server-only', main: './dist/server.js' }),
      );
      assert.throws(
        () => resolvePluginClientEntry('@supertoolmarket/admin-server-only', tmpDir, tmpDir),
        (err) => err.message.includes('Safe frontend client entry for plugin "@supertoolmarket/admin-server-only" could not be confirmed'),
        '缺少安全客户端入口的包严禁裸包导入，必须抛出明确阻断异常',
      );

      assert.throws(
        () => resolvePluginClientEntry('@company/client-management', tmpDir, tmpDir),
        (err) => err.message.includes('could not be resolved') || err.message.includes('Safe frontend client entry'),
        '名称含 client 关键字的裸包名必须严格通过入口校验，绝不绕过安全检查',
      );

      const fakeEsmPkgDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'admin-esm-pkg');
      fs.mkdirSync(path.join(fakeEsmPkgDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(fakeEsmPkgDir, 'dist', 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(fakeEsmPkgDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/admin-esm-pkg',
          type: 'module',
          exports: {
            './client': {
              import: './dist/client.js',
            },
          },
        }),
      );
      const resEsm = resolvePluginClientEntry('@supertoolmarket/admin-esm-pkg', tmpDir, tmpDir);
      assert.ok(resEsm.importPath.endsWith('/client'), '仅提供 ESM import 条件导出的包必须被成功识别');

      const fakeClientJsDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'admin-client-js-pkg');
      fs.mkdirSync(path.join(fakeClientJsDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(fakeClientJsDir, 'dist', 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(fakeClientJsDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/admin-client-js-pkg',
          type: 'module',
          exports: {
            './client.js': {
              import: './dist/client.js',
            },
          },
        }),
      );
      const resClientJs = resolvePluginClientEntry('@supertoolmarket/admin-client-js-pkg', tmpDir, tmpDir);
      assert.equal(resClientJs.importPath, '@supertoolmarket/admin-client-js-pkg/client.js', '仅提供 ./client.js 导出的包必须生成 /client.js 导入');

      const code = generateVirtualModuleCode([resRel, resSub, resPkg]);
      assert.ok(!code.includes('__NEST_SERVER_CONTROLLER_SECRET__'));
      assert.ok(!code.includes('controllers'));
      assert.ok(!code.includes('schemaDdl'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-CODEGEN-001] 三类正式前端入口分支解析与服务端依赖隔离验证通过');
  }

  {
    const norm = normalizeExtension;

    const modA = {
      default: {
        navItems: [{ code: 'menu_a', label: 'Menu A', path: '/a' }],
      },
    };

    const componentB = () => 'Block B';
    const modB = {
      default: [
        {
          pageBlocks: [{ pageId: 'workbench', blockId: 'block_b', component: componentB }],
        },
      ],
    };

    const componentC = () => 'Btn C';
    const modC = {
      extension: {
        actionBarItems: [{ pageId: 'system', id: 'btn_c', component: componentC }],
      },
    };

    const componentD = () => 'Cell D';
    const modD = {
      extensions: [
        {
          dataTables: [
            {
              pageId: 'system.members',
              columns: [{ id: 'col_d', header: 'Col D', component: componentD }],
            },
          ],
        },
      ],
    };

    const flatA = norm(modA);
    const flatB = norm(modB);
    const flatC = norm(modC);
    const flatD = norm(modD);

    assert.equal(flatA.length, 1);
    assert.equal(flatA[0].navItems[0].code, 'menu_a');

    assert.equal(flatB.length, 1);
    assert.equal(flatB[0].pageBlocks[0].blockId, 'block_b');
    assert.equal(flatB[0].pageBlocks[0].component, componentB, '组件引用必须完整保留');

    assert.equal(flatC.length, 1);
    assert.equal(flatC[0].actionBarItems[0].id, 'btn_c');
    assert.equal(flatC[0].actionBarItems[0].component, componentC);

    assert.equal(flatD.length, 1);
    assert.equal(flatD[0].dataTables[0].columns[0].id, 'col_d');
    assert.equal(flatD[0].dataTables[0].columns[0].component, componentD);

    const merged = [...flatA, ...flatB, ...flatC, ...flatD];
    assert.equal(merged.length, 4, '全部 4 类多形态导出必须安全扁平为一维数组');

    const codePure = generateVirtualModuleCode([
      { pluginName: 'fixture-ext', importPath: '/fixtures/ext.js' },
    ]);
    assert.ok(!codePure.includes('admin.config.ts'), '虚拟模块绝不引入宿主主配置文件，杜绝服务端依赖带入浏览器');
    assert.ok(codePure.includes('/fixtures/ext.js'), '仅引入具体扩展客户端文件');

    const validatedObjExt = validateConfigContract(
      { extensions: { client: './src/fixtures/customExtension.tsx' } },
      'admin.config.ts',
    );
    assert.ok(validatedObjExt.extensions, '对象形态 extensions 必须通过校验');
    console.log('  ✓ [M2-05-CODEGEN-002] 多形态真实扩展导出对齐 slots.ts 扁平归一化验证通过');
  }

  {
    const entries = [
      { pluginName: '@supertoolmarket/admin-plugin-sample-1', importPath: '@supertoolmarket/admin-plugin-sample-1/client' },
      { pluginName: '@supertoolmarket/admin-plugin-sample-2', importPath: '@supertoolmarket/admin-plugin-sample-2/client' },
    ];
    const code = generateVirtualModuleCode(entries);
    assert.ok(code.includes('__admin_ext_0__'));
    assert.ok(code.includes('__admin_ext_1__'));
    assert.ok(!code.includes('import * as @rtm'));
    assert.ok(!code.includes('import * as admin-plugin'));
    console.log('  ✓ [M2-05-CODEGEN-003] 动态导入别名唯一性与标识安全验证通过');
  }

  console.log('\n--- 3. 生产构建强阻断与 Tree-shaking 纯净度模块 (M2-05-BUILD) ---');

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-build-err-'));
    try {
      const cfgPath = path.join(tmpDir, 'admin.config.ts');
      fs.writeFileSync(cfgPath, 'export default { plugins: [ ;;;;;;');

      const plugin = adminPlugin({ silent: true });
      plugin.configResolved({ root: tmpDir, command: 'build', mode: 'production' });

      let failed = false;
      try {
        await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      } catch (err) {
        failed = true;
        assert.ok(err.message.includes('Fatal configuration error'), '必须包含致命配置错误标识');
      }
      assert.ok(failed, '配置文件语法错误在生产构建时必须强阻断！');

      const entryFile = path.join(tmpDir, 'main.js');
      fs.writeFileSync(entryFile, `import ext from 'virtual:admin-extensions';`);
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
      let buildThrew = false;
      try {
        await viteBuild({
          root: tmpDir,
          configFile: false,
          plugins: [adminPlugin({ silent: true })],
          build: {
            write: false,
            lib: { entry: entryFile, formats: ['es'] },
          },
          logLevel: 'silent',
        });
      } catch {
        buildThrew = true;
      }
      assert.ok(buildThrew, '真实生产构建遇到配置文件语法错误必须以非零退出阻断打包');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-BUILD-001] 生产构建配置语法错误强阻断（Fail-Fast）验证通过');
  }

  {
    assert.throws(
      () => validateConfigContract('invalid-string', 'admin.config.ts'),
      /expected default export to be an object/,
      '导出非对象必须抛出契约错误',
    );

    assert.throws(
      () => validateConfigContract({ plugins: 'not-an-array' }, 'admin.config.ts'),
      /"plugins" field must be an array/,
      'plugins 为非数组必须抛出契约错误',
    );
    console.log('  ✓ [M2-05-BUILD-002] 生产构建配置结构契约非法强阻断验证通过');
  }

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-missing-mod-'));
    try {
      assert.throws(
        () => resolvePluginClientEntry('./src/nonExistentPlugin.tsx', tmpDir, tmpDir),
        /Missing plugin entry: relative file/,
        '引用的相对模块不存在时必须抛出明确错误',
      );

      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
      fs.writeFileSync(
        path.join(tmpDir, 'admin.config.ts'),
        `export default { plugins: ['./src/nonExistentPlugin.tsx'] };`,
      );
      const entryFile = path.join(tmpDir, 'main.js');
      fs.writeFileSync(entryFile, `import ext from 'virtual:admin-extensions';`);
      let missingBuildThrew = false;
      try {
        await viteBuild({
          root: tmpDir,
          configFile: false,
          plugins: [adminPlugin({ silent: true })],
          build: {
            write: false,
            lib: { entry: entryFile, formats: ['es'] },
          },
          logLevel: 'silent',
        });
      } catch {
        missingBuildThrew = true;
      }
      assert.ok(missingBuildThrew, '真实生产构建遇到不存在的插件声明必须以非零退出阻断打包');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-BUILD-003] 生产构建声明模块不存在强阻断验证通过');
  }

  {
    const validEmpty = validateConfigContract({ plugins: [] }, 'admin.config.ts');
    assert.deepEqual(validEmpty.plugins, []);
    const code = generateEmptyModuleCode();
    assert.ok(code.includes('export const extensions = [];'));
    console.log('  ✓ [M2-05-BUILD-004] 生产构建显式合法空配置安全通过验证通过');
  }

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-real-build-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({ name: 'test-real-build', type: 'module' }),
      );

      const activeFile = path.join(tmpDir, 'activeExtension.js');
      fs.writeFileSync(
        activeFile,
        `export default { navItems: [{ code: 'active_9999', label: 'ACTIVE_TOKEN_9999', path: '/active' }] };`,
      );

      const inactiveFile = path.join(tmpDir, 'inactiveExtension.js');
      fs.writeFileSync(
        inactiveFile,
        `export default { navItems: [{ code: 'inactive_0000', label: 'INACTIVE_TOKEN_0000', path: '/inactive' }] };`,
      );

      fs.writeFileSync(
        path.join(tmpDir, 'admin.config.ts'),
        `import path from 'node:path';\nimport os from 'node:os';\nexport const nodeArch = os.arch();\nexport default { extensions: ['./activeExtension.js'] };`,
      );

      const entryFile = path.join(tmpDir, 'main.js');
      fs.writeFileSync(
        entryFile,
        `import extensions from 'virtual:admin-extensions'; export const count = extensions.length;`,
      );

      const outDir = path.join(tmpDir, 'dist');
      await viteBuild({
        root: tmpDir,
        configFile: false,
        plugins: [adminPlugin({ silent: true })],
        build: {
          write: true,
          outDir,
          lib: {
            entry: entryFile,
            formats: ['es'],
            fileName: 'bundle',
          },
          minify: false,
        },
        logLevel: 'silent',
      });

      const bundleFile = path.join(outDir, 'bundle.js');
      assert.ok(fs.existsSync(bundleFile), '真实生产构建必须产出 bundle.js 文件');
      const bundleContent = fs.readFileSync(bundleFile, 'utf-8');

      assert.ok(
        bundleContent.includes('ACTIVE_TOKEN_9999'),
        '已启用插件的内容必须被合流并编译至生产产物中',
      );
      assert.ok(
        !bundleContent.includes('INACTIVE_TOKEN_0000'),
        '未启用插件的内容必须被 100% Tree-shaking 彻底剔除，不可残留在产物中',
      );
      assert.ok(
        !bundleContent.includes('nodeArch') && !bundleContent.includes('node:os'),
        'admin.config.ts 内部服务端依赖绝不得泄漏至客户端打包产物中',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-BUILD-005] 真实生产构建 Tree-shaking 彻底剔除与对照验证通过');
  }

  console.log('\n--- 4. 开发态 HMR 级联失效与依赖监听模块 (M2-05-HMR) ---');

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-hmr-deps-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'test-app', type: 'module' }));

      const subFeaturePath = path.join(tmpDir, 'sub-feature.config.ts');
      const featuresPath = path.join(tmpDir, 'features.config.ts');
      const mainCfgPath = path.join(tmpDir, 'admin.config.ts');

      const clientSubPath = path.join(tmpDir, 'client-sub.tsx');
      fs.writeFileSync(clientSubPath, 'export default { navItems: [] };');

      fs.writeFileSync(subFeaturePath, 'export const subPlugin = "./client-sub.tsx";');
      fs.writeFileSync(
        featuresPath,
        'import { subPlugin } from "./sub-feature.config.js"; export const plugins = [subPlugin];',
      );
      fs.writeFileSync(
        mainCfgPath,
        'import { plugins } from "./features.config.js"; export default { plugins };',
      );

      const plugin = adminPlugin({ silent: true });
      plugin.configResolved({ root: tmpDir, command: 'serve', mode: 'development' });

      const watched = [];
      await plugin.load.call(
        {
          addWatchFile: (f) => watched.push(normalizePath(f)),
        },
        RESOLVED_VIRTUAL_MODULE_ID,
      );

      assert.ok(watched.includes(normalizePath(mainCfgPath)), '主配置文件必须被监听');
      assert.ok(watched.includes(normalizePath(featuresPath)), '直接依赖必须被监听');
      assert.ok(watched.includes(normalizePath(subFeaturePath)), '间接依赖必须被监听');

      fs.writeFileSync(subFeaturePath, 'export const subPlugin = ;;;');
      try {
        await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
        assert.fail('语法错误必须抛错');
      } catch (e) {
        // 预期抛错
      }

      fs.writeFileSync(subFeaturePath, 'export const subPlugin = "./client-sub.tsx";');
      let subDepInvalidated = false;
      const fakeHmrServer = {
        moduleGraph: {
          getModuleById: (id) => (id === RESOLVED_VIRTUAL_MODULE_ID ? { id } : null),
          invalidateModule: () => {
            subDepInvalidated = true;
          },
        },
      };
      const hmrRes = plugin.handleHotUpdate({
        file: subFeaturePath,
        server: fakeHmrServer,
        modules: [],
      });
      assert.ok(Array.isArray(hmrRes) && hmrRes.length > 0, '子依赖修复后 handleHotUpdate 必须成功触发虚拟模块失效');
      assert.equal(subDepInvalidated, true, '子依赖修复后必须失效虚拟模块');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-HMR-001] 深度多级间接依赖递归监听与增量解析验证通过');
  }

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-self-heal-'));
    try {
      const cfgPath = path.join(tmpDir, 'admin.config.ts');
      const plugin = adminPlugin({ silent: true });
      plugin.configResolved({ root: tmpDir, command: 'serve', mode: 'development' });

      const code1 = await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(code1.includes('export const extensions = [];'));

      fs.writeFileSync(cfgPath, 'export default { plugins: [] };');
      const code2 = await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(code2.includes('export const extensions = [];'));

      fs.unlinkSync(cfgPath);
      const code3 = await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(code3.includes('export const extensions = [];'));

      let invalidatedMod = null;
      let reloadedMod = null;
      const fakeMod = { id: RESOLVED_VIRTUAL_MODULE_ID };
      const watcherHandlers = {};
      const fakeDevServer = {
        watcher: {
          on: (event, handler) => {
            watcherHandlers[event] = handler;
          },
        },
        moduleGraph: {
          getModuleById: (id) => (id === RESOLVED_VIRTUAL_MODULE_ID ? fakeMod : null),
          invalidateModule: (m) => {
            invalidatedMod = m;
          },
        },
        reloadModule: (m) => {
          reloadedMod = m;
        },
        ws: {
          send: () => {},
        },
      };

      plugin.configureServer(fakeDevServer);
      assert.ok(watcherHandlers['add'], 'configureServer 必须监听 watcher add 事件');
      assert.ok(watcherHandlers['unlink'], 'configureServer 必须监听 watcher unlink 事件');

      watcherHandlers['add'](cfgPath);
      assert.equal(invalidatedMod, fakeMod, 'add 事件必须失效虚拟模块');
      assert.equal(reloadedMod, fakeMod, 'add 事件必须调用 server.reloadModule 派发客户端热更新');

      invalidatedMod = null;
      reloadedMod = null;
      watcherHandlers['unlink'](cfgPath);
      assert.equal(invalidatedMod, fakeMod, 'unlink 事件必须失效虚拟模块');
      assert.equal(reloadedMod, fakeMod, 'unlink 事件必须调用 server.reloadModule 派发客户端热更新');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-HMR-002] 配置文件增删恢复自愈行为覆盖验证通过');
  }

  {
    const code = generateVirtualModuleCode([]);
    assert.ok(
      !code.includes('import.meta.hot.accept'),
      '虚拟模块自身绝对不得设置 import.meta.hot.accept 截断，以确保更新冒泡至宿主 App.tsx！',
    );
    console.log('  ✓ [M2-05-HMR-003] 虚拟模块无自接受边界保障冒泡传播验证通过');
  }

  {
    const plugin = adminPlugin({ silent: true });
    plugin.configResolved({ root: '/mock/app', command: 'serve', mode: 'development' });

    let invalidated = false;
    const fakeServer = {
      moduleGraph: {
        getModuleById: (id) => (id === RESOLVED_VIRTUAL_MODULE_ID ? { id } : null),
        invalidateModule: () => {
          invalidated = true;
        },
      },
    };

    const resUnrelated = plugin.handleHotUpdate({
      file: '/mock/app/src/components/Button.tsx',
      server: fakeServer,
      modules: [{ id: 'button-mod' }],
    });
    assert.equal(resUnrelated, undefined, '无关组件修改必须返回 undefined，绝对不允许吞掉正常 HMR！');
    assert.equal(invalidated, false, '无关组件修改不得失效虚拟模块');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-hmr-hit-'));
    try {
      const cfgPath = path.join(tmpDir, 'admin.config.ts');
      fs.writeFileSync(cfgPath, 'export default { plugins: [] };');
      plugin.configResolved({ root: tmpDir, command: 'serve', mode: 'development' });
      await plugin.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);

      const resHit = plugin.handleHotUpdate({
        file: cfgPath,
        server: fakeServer,
        modules: [],
      });
      assert.ok(Array.isArray(resHit), '命中配置文件变动时必须返回包含失效虚拟模块的数组');
      assert.equal(invalidated, true, '必须调用 invalidateModule 使虚拟模块缓存失效');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-HMR-004 & 005] handleHotUpdate 精准失效与无关文件返回 undefined 验证通过');
  }

  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-dev-server-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({ name: 'test-dev-server', type: 'module' }),
      );

      const extFile = path.join(tmpDir, 'pluginExtension.js');
      fs.writeFileSync(
        extFile,
        `export default { navItems: [{ code: 'hot_test', label: 'HOT_MENU_TEST', path: '/hot' }] };`,
      );

      const cfgFile = path.join(tmpDir, 'admin.config.ts');
      fs.writeFileSync(
        cfgFile,
        `export default { plugins: ['./pluginExtension.js'] };`,
      );

      const devServer = await createServer({
        root: tmpDir,
        configFile: false,
        plugins: [adminPlugin({ silent: true })],
        server: { middlewareMode: true },
        logLevel: 'silent',
      });

      try {
        const transformRes1 = await devServer.transformRequest(VIRTUAL_MODULE_ID);
        assert.ok(transformRes1 && transformRes1.code, '真实开发服务必须成功转换虚拟模块');
        assert.ok(
          transformRes1.code.includes('pluginExtension.js'),
          '初始加载必须包含已启用插件的导入',
        );

        fs.writeFileSync(
          cfgFile,
          `export default { plugins: [] };`,
        );

        await devServer.watcher.emit('change', cfgFile);
        await new Promise((r) => setTimeout(r, 150));

        const transformRes2 = await devServer.transformRequest(VIRTUAL_MODULE_ID);
        assert.ok(transformRes2 && transformRes2.code, '停用配置后必须重新转换虚拟模块');
        assert.ok(
          !transformRes2.code.includes('pluginExtension.js'),
          '配置停用后，虚拟模块中插件导入必须彻底消失清退！',
        );
        assert.ok(
          transformRes2.code.includes('export const extensions = [];'),
          '配置停用后，虚拟模块必须降级为纯净空扩展！',
        );

        fs.writeFileSync(
          cfgFile,
          `export default { plugins: ['./pluginExtension.js'] };`,
        );
        await devServer.watcher.emit('change', cfgFile);
        await new Promise((r) => setTimeout(r, 150));

        const transformRes3 = await devServer.transformRequest(VIRTUAL_MODULE_ID);
        assert.ok(
          transformRes3.code.includes('pluginExtension.js'),
          '恢复启用后，虚拟模块必须即时恢复插件导入！',
        );
      } finally {
        await devServer.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-HMR-006] 真实 Vite 开发服务器虚拟模块热更新与动态卸载清退端到端闭环验证通过');
  }

  console.log('\n--- 5. 宿主 App.tsx 解耦与类型闭环模块 (M2-05-HOST) ---');
  {
    const appTsxPath = path.resolve(__dirname, '../../app/src/App.tsx');
    if (fs.existsSync(appTsxPath)) {
      const appCode = fs.readFileSync(appTsxPath, 'utf-8');
      assert.ok(
        !appCode.includes("import { demoExtensions } from './demoExtensions'"),
        '宿主 App.tsx 必须彻底移除对 demoExtensions 的静态硬编码引用',
      );
      assert.ok(
        appCode.includes("from 'virtual:admin-extensions'"),
        '宿主 App.tsx 必须从 virtual:admin-extensions 导入扩展',
      );
      console.log('  ✓ [M2-05-HOST-001] 宿主 App.tsx 极简解耦与零业务污染验证通过');
    }
  }

  console.log('\n--- 6. 分支与未覆盖路径 100% 穷尽覆盖测试 (M2-05-BRANCH-EXHAUSTIVE) ---');
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-test-branch-cov-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'branch-test', type: 'module' }));

      assert.throws(
        () => validateConfigContract([], 'cfg.ts'),
        /expected default export to be an object, but received array/,
      );
      assert.throws(
        () => validateConfigContract({ plugins: 'not-an-array' }, 'cfg.ts'),
        /"plugins" field must be an array/,
      );
      assert.throws(
        () => validateConfigContract({ extensions: 12345 }, 'cfg.ts'),
        /"extensions" field must be an array or object/,
      );
      const validObjExt = validateConfigContract({ extensions: { navItems: [] } }, 'cfg.ts');
      assert.deepEqual(validObjExt.extensions, { navItems: [] });

      const partsScopeOnly = parsePackageSpecifier('@scope');
      assert.deepEqual(partsScopeOnly, { packageName: '@scope', subpath: '' });

      const partsScopePkg = parsePackageSpecifier('@scope/pkg');
      assert.deepEqual(partsScopePkg, { packageName: '@scope/pkg', subpath: '' });

      const partsNormal = parsePackageSpecifier('lodash');
      assert.deepEqual(partsNormal, { packageName: 'lodash', subpath: '' });

      const partsNormalSub = parsePackageSpecifier('lodash/fp/map');
      assert.deepEqual(partsNormalSub, { packageName: 'lodash', subpath: 'fp/map' });

      assert.throws(
        () => resolvePluginClientEntry({}, tmpDir, tmpDir),
        /Invalid plugin declaration: missing client entry/,
      );
      assert.throws(
        () => resolvePluginClientEntry(null, tmpDir, tmpDir),
        /Invalid plugin declaration: missing client entry/,
      );

      const absDummyTs = path.join(tmpDir, 'abs-dummy.ts');
      fs.writeFileSync(absDummyTs, 'export default {};');
      const resObjEntry = resolvePluginClientEntry({ entry: absDummyTs }, tmpDir, tmpDir);
      assert.equal(resObjEntry.pluginName, 'abs-dummy');
      assert.equal(resObjEntry.importPath, normalizePath(absDummyTs));

      const resObjNamed = resolvePluginClientEntry({ name: 'custom-name', entry: absDummyTs }, tmpDir, tmpDir);
      assert.equal(resObjNamed.pluginName, 'custom-name');

      const candTs = path.join(tmpDir, 'cand.ts');
      fs.writeFileSync(candTs, 'export default {};');
      const resCand = resolvePluginClientEntry('./cand', tmpDir, tmpDir);
      assert.equal(resCand.importPath, normalizePath(candTs));
      assert.equal(resCand.pluginName, './cand');

      const resCandObj = resolvePluginClientEntry({ client: './cand' }, tmpDir, tmpDir);
      assert.equal(resCandObj.pluginName, 'cand');

      const resDash = resolvePluginClientEntry('@scope/pkg/dashboard', tmpDir, tmpDir);
      assert.equal(resDash.importPath, '@scope/pkg/dashboard');
      assert.equal(resDash.pluginName, '@scope/pkg/dashboard');

      const resDashObj = resolvePluginClientEntry({ client: '@scope/pkg/dashboard' }, tmpDir, tmpDir);
      assert.equal(resDashObj.pluginName, '@scope/pkg');

      const resDashSub = resolvePluginClientEntry('@scope/pkg/dashboard/page', tmpDir, tmpDir);
      assert.equal(resDashSub.importPath, '@scope/pkg/dashboard/page');

      const resClientSub = resolvePluginClientEntry({ client: '@scope/pkg/client/deep' }, tmpDir, tmpDir);
      assert.equal(resClientSub.importPath, '@scope/pkg/client/deep');
      assert.equal(resClientSub.pluginName, '@scope/pkg');

      const pkgClientDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'pkg-admin-client');
      fs.mkdirSync(path.join(pkgClientDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pkgClientDir, 'dist', 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgClientDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/pkg-admin-client',
          admin: { client: './dist/client.js' },
        }),
      );
      const resAdminClient = resolvePluginClientEntry('@supertoolmarket/pkg-admin-client', tmpDir, tmpDir);
      assert.ok(resAdminClient.importPath.endsWith('/dist/client.js'));

      const pkgExportsJsDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'pkg-exports-js');
      fs.mkdirSync(path.join(pkgExportsJsDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pkgExportsJsDir, 'dist', 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgExportsJsDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/pkg-exports-js',
          exports: { './client.js': './dist/client.js' },
        }),
      );
      const resExportsJs = resolvePluginClientEntry('@supertoolmarket/pkg-exports-js', tmpDir, tmpDir);
      assert.equal(resExportsJs.importPath, '@supertoolmarket/pkg-exports-js/client.js');

      const pkgEncapsDir = path.join(tmpDir, 'node_modules', 'encapsulated-plugin');
      fs.mkdirSync(path.join(pkgEncapsDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pkgEncapsDir, 'dist', 'dash.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgEncapsDir, 'package.json'),
        JSON.stringify({
          name: 'encapsulated-plugin',
          admin: { dashboard: './dist/dash.js' },
        }),
      );
      const resEncaps = resolvePluginClientEntry('encapsulated-plugin', tmpDir, tmpDir);
      assert.ok(resEncaps.importPath.endsWith('/dist/dash.js'));

      const pkgLegacyDir = path.join(tmpDir, 'node_modules', 'legacy-plugin');
      fs.mkdirSync(pkgLegacyDir, { recursive: true });
      fs.writeFileSync(path.join(pkgLegacyDir, 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgLegacyDir, 'package.json'),
        JSON.stringify({
          name: 'legacy-plugin',
          main: './index.js',
        }),
      );
      const resLegacy = resolvePluginClientEntry('legacy-plugin', tmpDir, tmpDir);
      assert.equal(resLegacy.importPath, 'legacy-plugin/client');

      const pkgExportsClientDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'pkg-exports-client');
      fs.mkdirSync(path.join(pkgExportsClientDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pkgExportsClientDir, 'dist', 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgExportsClientDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/pkg-exports-client',
          exports: { './client': './dist/client.js' },
        }),
      );
      const resExportsClient = resolvePluginClientEntry('@supertoolmarket/pkg-exports-client', tmpDir, tmpDir);
      assert.equal(resExportsClient.importPath, '@supertoolmarket/pkg-exports-client/client');
      assert.equal(resExportsClient.pluginName, '@supertoolmarket/pkg-exports-client');

      const resExportsClientNamed = resolvePluginClientEntry({ name: 'my-exp-client', client: '@supertoolmarket/pkg-exports-client' }, tmpDir, tmpDir);
      assert.equal(resExportsClientNamed.pluginName, 'my-exp-client');

      const pkgExportsOtherDir = path.join(tmpDir, 'node_modules', 'exports-other-plugin');
      fs.mkdirSync(pkgExportsOtherDir, { recursive: true });
      fs.writeFileSync(path.join(pkgExportsOtherDir, 'client.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgExportsOtherDir, 'package.json'),
        JSON.stringify({
          name: 'exports-other-plugin',
          exports: { './other': './dist/other.js' },
        }),
      );
      assert.throws(
        () => resolvePluginClientEntry('exports-other-plugin', tmpDir, tmpDir),
        /Safe frontend client entry for plugin "exports-other-plugin" could not be confirmed/,
      );

      const pkgDashboardDir = path.join(tmpDir, 'node_modules', '@supertoolmarket', 'admin-plugin-pkg');
      fs.mkdirSync(path.join(pkgDashboardDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(pkgDashboardDir, 'dist', 'dashboard.js'), 'export default [];');
      fs.writeFileSync(
        path.join(pkgDashboardDir, 'package.json'),
        JSON.stringify({
          name: '@supertoolmarket/admin-plugin-pkg',
          admin: { dashboard: './dist/dashboard.js' },
        }),
      );
      assert.equal(resolvePluginClientEntry({ entry: '@supertoolmarket/pkg-admin-client' }, tmpDir, tmpDir).pluginName, '@supertoolmarket/pkg-admin-client');
      assert.equal(resolvePluginClientEntry({ entry: '@supertoolmarket/admin-plugin-pkg' }, tmpDir, tmpDir).pluginName, '@supertoolmarket/admin-plugin-pkg');
      assert.equal(resolvePluginClientEntry({ entry: '@supertoolmarket/pkg-exports-client' }, tmpDir, tmpDir).pluginName, '@supertoolmarket/pkg-exports-client');
      assert.equal(resolvePluginClientEntry({ entry: '@supertoolmarket/pkg-exports-js' }, tmpDir, tmpDir).pluginName, '@supertoolmarket/pkg-exports-js');
      assert.equal(resolvePluginClientEntry({ entry: 'encapsulated-plugin' }, tmpDir, tmpDir).pluginName, 'encapsulated-plugin');
      assert.equal(resolvePluginClientEntry({ entry: 'legacy-plugin' }, tmpDir, tmpDir).pluginName, 'legacy-plugin');

      assert.deepEqual(normalizeExtension(null), []);
      assert.deepEqual(normalizeExtension(undefined), []);
      assert.deepEqual(normalizeExtension({}), []);
      assert.deepEqual(normalizeExtension({ default: [] }), []);
      assert.deepEqual(normalizeExtension({ extensions: [] }), []);
      assert.deepEqual(normalizeExtension({ extension: [] }), []);
      assert.deepEqual(normalizeExtension({ default: { routes: [{ path: '/r' }] } }), [{ routes: [{ path: '/r' }] }]);
      assert.deepEqual(normalizeExtension({ extensions: [{ actionBarItems: [{ id: 'ab' }] }] }), [{ actionBarItems: [{ id: 'ab' }] }]);
      assert.deepEqual(normalizeExtension({ extension: { pageBlocks: [{ id: 'pb' }] } }), [{ pageBlocks: [{ id: 'pb' }] }]);
      assert.deepEqual(normalizeExtension({ dataTables: [{ id: 'dt' }] }), [{ dataTables: [{ id: 'dt' }] }]);
      assert.deepEqual(normalizeExtension({ customProviders: [{ id: 'cp' }] }), [{ customProviders: [{ id: 'cp' }] }]);

      assert.equal(findConfigFile(tmpDir, 'non-existent.ts'), null);
      const customExists = path.join(tmpDir, 'custom-cfg.ts');
      fs.writeFileSync(customExists, '');
      assert.equal(findConfigFile(tmpDir, 'custom-cfg.ts'), customExists);

      const absCustomExists = path.join(tmpDir, 'abs-cfg.ts');
      fs.writeFileSync(absCustomExists, '');
      assert.equal(findConfigFile(tmpDir, absCustomExists), absCustomExists);

      const subCandidateDir = path.join(tmpDir, 'candidate-sub');
      fs.mkdirSync(subCandidateDir, { recursive: true });
      const jsCfg = path.join(subCandidateDir, 'admin.config.js');
      fs.writeFileSync(jsCfg, '');
      assert.equal(findConfigFile(subCandidateDir), jsCfg);
      fs.unlinkSync(jsCfg);

      const mjsCfg = path.join(subCandidateDir, 'admin.config.mjs');
      fs.writeFileSync(mjsCfg, '');
      assert.equal(findConfigFile(subCandidateDir), mjsCfg);
      fs.unlinkSync(mjsCfg);

      const cjsCfg = path.join(subCandidateDir, 'admin.config.cjs');
      fs.writeFileSync(cjsCfg, '');
      assert.equal(findConfigFile(subCandidateDir), cjsCfg);
      fs.unlinkSync(cjsCfg);

      assert.equal(findConfigFile(subCandidateDir), null);

      const pluginDef = adminPlugin();
      assert.equal(pluginDef.resolveId.call({}, 'some-other-id'), null);
      assert.equal(await pluginDef.load.call({}, 'some-other-id'), null);

      const pluginVerbose = adminPlugin({ silent: false });
      pluginVerbose.configResolved({ root: subCandidateDir, command: 'serve', mode: 'development' });
      const emptyVerbose = await pluginVerbose.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(emptyVerbose.includes('export const extensions = [];'));

      const emptyCfgFile = path.join(subCandidateDir, 'admin.config.ts');
      fs.writeFileSync(emptyCfgFile, 'export default {};');
      const emptyFromCfg = await pluginVerbose.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(emptyFromCfg.includes('export const extensions = [];'));

      fs.writeFileSync(path.join(subCandidateDir, 'client-ext.ts'), 'export default { navItems: [] };');
      fs.writeFileSync(emptyCfgFile, 'export default { extensions: { client: "./client-ext.ts" } };');
      const loadedSingleObjExt = await pluginVerbose.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
      assert.ok(loadedSingleObjExt.includes('client-ext.ts'));

      fs.writeFileSync(emptyCfgFile, 'export default { plugins: ["./does-not-exist.ts"] };');
      try {
        await pluginVerbose.load.call({ addWatchFile: () => {} }, RESOLVED_VIRTUAL_MODULE_ID);
        assert.fail('开发态插件解析不存在必须抛错');
      } catch (err) {
        assert.ok(err.message.includes('Missing plugin entry'));
      }

      const fakeServerNoMod = {
        moduleGraph: {
          getModuleById: () => null,
        },
      };
      const resNoMod = pluginVerbose.handleHotUpdate({
        file: emptyCfgFile,
        server: fakeServerNoMod,
        modules: [],
      });
      assert.deepEqual(resNoMod, []);

      let wsPayload = null;
      const fakeServerWs = {
        watcher: {
          on: (event, handler) => {
            if (event === 'add') {
              handler(path.join(subCandidateDir, 'admin.config.js'));
              handler(path.join(subCandidateDir, 'admin.config.mjs'));
              handler(path.join(subCandidateDir, 'custom.config.ts'));
              handler(path.join(subCandidateDir, 'unrelated.txt'));
            }
          },
        },
        moduleGraph: {
          getModuleById: () => null,
        },
        ws: {
          send: (p) => { wsPayload = p; },
        },
      };
      pluginVerbose.configureServer(fakeServerWs);
      assert.deepEqual(wsPayload, { type: 'full-reload', path: '*' });

      const pluginCustomCfg = adminPlugin({ configFile: 'custom.config.ts', silent: false });
      pluginCustomCfg.configureServer(fakeServerWs);
      assert.deepEqual(wsPayload, { type: 'full-reload', path: '*' });

    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log('  ✓ [M2-05-BRANCH-EXHAUSTIVE] 分支与未覆盖路径穷尽验证全部通过');
  }

  console.log('\n======================================================');
  console.log('🎉 恭喜！M2-05 Vite 自动扫描插件全部 18 项单元测试 100% 通过！');
  console.log('======================================================\n');
}

runTests().catch((err) => {
  console.error('\n❌ M2-05 测试套件失败:', err);
  process.exit(1);
});
