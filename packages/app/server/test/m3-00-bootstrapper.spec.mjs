import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import {
  PluginBootstrapper,
  PluginDependencyError,
  CircularDependencyError,
  DuplicatePluginError,
  ConfigurationError,
  isFrontendExtensionConfig,
  resolveFrontendExtension,
} from '../bootstrapper.ts';
import { PermissionRegistry, PluginExtensionService } from '@stm/admin-core';
import {
  sampleBackendPlugin,
  sampleFrontendPlugin,
  SampleController,
  SampleService,
  SampleHeartbeatJobHandler,
} from '../../../../plugins/sample/dist/index.js';

console.log('================================================================');
console.log('=== [SUITE 1] PluginBootstrapper 容器装配与依赖拓扑测试 (7 TC) ===');
console.log('================================================================\n');

const pool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

let passedCount = 0;

try {
  // -----------------------------------------------------------------------------
  // TC-BOOT-01：真实 Nest 容器编译与微内核纯净冷启动
  // -----------------------------------------------------------------------------
  console.log('[TC-BOOT-01] 正在测试真实 Nest 容器编译与微内核纯净冷启动...');
  const t0 = Date.now();
  const CleanAppModule = PluginBootstrapper.createAppModule([], []);
  const app = await NestFactory.create(CleanAppModule, { logger: false });
  await app.init();
  const elapsed = Date.now() - t0;
  assert.ok(app, 'Nest 容器应成功实例化');
  assert.ok(elapsed < 15000, `冷启动耗时应小于 15000ms，实际耗时: ${elapsed}ms`);
  await app.close();
  console.log(`[TC-BOOT-01] PASS: 微内核纯净冷启动成功，耗时 ${elapsed}ms`);
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-02：真实样板插件装配与全栈生命周期打通
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-02] 正在测试真实样板插件装配与全栈生命周期打通...');
  const SampleAppModule = PluginBootstrapper.createAppModule(
    [sampleBackendPlugin],
    [sampleFrontendPlugin],
  );
  const sampleApp = await NestFactory.create(SampleAppModule, { logger: false });
  await sampleApp.init();

  const sampleController = sampleApp.get(SampleController, { strict: false });
  const sampleService = sampleApp.get(SampleService, { strict: false });
  const sampleJobHandler = sampleApp.get(SampleHeartbeatJobHandler, { strict: false });

  assert.ok(sampleController, 'SampleController 应被正确挂载进入 IoC 容器');
  assert.ok(sampleService, 'SampleService 应被正确挂载进入 IoC 容器');
  assert.ok(sampleJobHandler, 'SampleHeartbeatJobHandler 应被正确注册进入 IoC 容器');

  const recordsRes = sampleController.getRecords();
  assert.equal(recordsRes.total, 2, 'SampleController.getRecords 应返回 2 条数据');
  assert.equal(sampleJobHandler.type, 'sample-heartbeat', 'JobHandler type 应为 sample-heartbeat');

  const permRegistry = sampleApp.get(PermissionRegistry, { strict: false });
  assert.ok(permRegistry.has('sample:record:view'), '样板插件权限点 sample:record:view 应注册到 PermissionRegistry');
  assert.ok(permRegistry.has('sample:record:edit'), '样板插件权限点 sample:record:edit 应注册到 PermissionRegistry');

  // 验证真实 execute 与 afterExecute 回调契约
  const execRes = await sampleJobHandler.execute({ jobId: 'test_boot_job', handlerType: 'sample-heartbeat', runCount: 1 });
  assert.equal(execRes.outcome, 'COMPLETED', 'Job execute 应返回 COMPLETED');
  await sampleJobHandler.afterExecute?.({ jobId: 'test_boot_job', handlerType: 'sample-heartbeat', runCount: 1 });
  assert.equal(sampleJobHandler.afterExecuteCalled, true, 'afterExecute 回调应成功触发');

  await sampleApp.close();
  console.log('[TC-BOOT-02] PASS: 全栈样板插件装配成功，Controller、Service 与 Job 挂载正常');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-03：正常多插件依赖的 Kahn 拓扑排序
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-03] 正在测试正常多插件依赖的 Kahn 拓扑排序...');
  const pluginA = { name: 'plugin_A', dependencies: {} };
  const pluginB = { name: 'plugin_B', dependencies: { required: ['plugin_A'] } };
  const pluginC = { name: 'plugin_C', dependencies: { required: ['plugin_B'] } };

  // 故意打乱顺序为 [C, A, B]
  const sorted = PluginBootstrapper.sortPlugins([pluginC, pluginA, pluginB]);
  const sortedNames = sorted.map((p) => p.name);
  assert.deepEqual(sortedNames, ['plugin_A', 'plugin_B', 'plugin_C'], 'Kahn 排序结果必须严格为 [A, B, C]');
  console.log('[TC-BOOT-03] PASS: 拓扑排序准确，输出为 [plugin_A, plugin_B, plugin_C]');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-04：缺失必需依赖时的启动期强阻断
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-04] 正在测试缺失必需依赖时的启动期强阻断...');
  let depErr = null;
  try {
    PluginBootstrapper.sortPlugins([pluginB]); // 缺少必需的 plugin_A
  } catch (err) {
    depErr = err;
  }
  assert.ok(depErr instanceof PluginDependencyError, '应抛出 PluginDependencyError 异常');
  assert.ok(depErr.message.includes('缺失必需依赖插件 plugin_A'), '错误信息应清晰提示缺失依赖');
  console.log('[TC-BOOT-04] PASS: 缺失必需依赖被成功拦截并抛出 PluginDependencyError');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-05：循环依赖成环检测与阻断
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-05] 正在测试循环依赖成环检测与阻断...');
  const cyclePluginA = { name: 'cycle_A', dependencies: { required: ['cycle_B'] } };
  const cyclePluginB = { name: 'cycle_B', dependencies: { required: ['cycle_A'] } };

  let cycleErr = null;
  try {
    PluginBootstrapper.sortPlugins([cyclePluginA, cyclePluginB]);
  } catch (err) {
    cycleErr = err;
  }
  assert.ok(cycleErr instanceof CircularDependencyError, '成环依赖应抛出 CircularDependencyError 异常');
  assert.ok(cycleErr.message.includes('循环成环'), '错误提示应明确包含循环成环说明');
  console.log('[TC-BOOT-05] PASS: 循环依赖成环被准确检测并阻断');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-06：全栈插件单侧配置的强阻断与 DDL 零执行断言
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-06] 正在测试全栈插件单侧配置强阻断与 DDL 零执行断言...');
  const fakeFsPlugin = {
    name: 'fake_fs_test',
    kind: 'fullstack',
    schemaSql: 'CREATE TABLE IF NOT EXISTS admin_fake_fs_should_never_exist (id text PRIMARY KEY);',
  };

  // 场景 A：仅配置服务端，未配置前端组件
  let cfgErrA = null;
  try {
    PluginBootstrapper.createAppModule([fakeFsPlugin], []);
  } catch (err) {
    cfgErrA = err;
  }
  assert.ok(cfgErrA instanceof ConfigurationError, '后端单侧配置应抛出 ConfigurationError');
  assert.ok(cfgErrA.message.includes('未同时配置前后端组件'), '异常信息应提示未同时配置');

  // 场景 B：仅配置前端组件，未配置服务端模块
  let cfgErrB = null;
  try {
    PluginBootstrapper.createAppModule([], [{ name: 'fake_fs_test', kind: 'fullstack', extension: {} }]);
  } catch (err) {
    cfgErrB = err;
  }
  assert.ok(cfgErrB instanceof ConfigurationError, '前端单侧配置应抛出 ConfigurationError');

  // 断言数据库绝对未执行任何 DDL，目标表不存在
  const chkTable = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_name = 'admin_fake_fs_should_never_exist'`,
  );
  assert.equal(chkTable.rowCount, 0, '阻断前绝对未执行任何 DDL，表记录数严格为 0');
  console.log('[TC-BOOT-06] PASS: 全栈单侧配置被强阻断，且已验证数据库零 DDL 执行');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-07：插件唯一名称冲突启动阻断与 DDL 零执行断言 (负例测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-07] 正在测试插件唯一名称冲突启动阻断与 DDL 零执行断言...');
  const dupP1 = {
    name: 'duplicate_sample',
    schemaSql: 'CREATE TABLE IF NOT EXISTS admin_dup_should_never_exist (id text PRIMARY KEY);',
  };
  const dupP2 = {
    name: 'duplicate_sample',
    schemaSql: 'CREATE TABLE IF NOT EXISTS admin_dup_should_never_exist (id text PRIMARY KEY);',
  };

  let dupErr = null;
  try {
    PluginBootstrapper.createAppModule([dupP1, dupP2], []);
  } catch (err) {
    dupErr = err;
  }
  assert.ok(dupErr instanceof DuplicatePluginError, '同名插件注册应抛出 DuplicatePluginError 异常');
  assert.ok(dupErr.message.includes('插件名称重复: duplicate_sample'), '异常信息应明确标明重复的插件名称');

  // 断言数据库中绝对未创建对应表
  const chkDupTable = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_name = 'admin_dup_should_never_exist'`,
  );
  assert.equal(chkDupTable.rowCount, 0, '重名阻断生效，数据库中绝无任何 DDL 残留');
  console.log('[TC-BOOT-07] PASS: 插件重名强阻断成功，零 DDL 执行验证通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-08：多应用实例权限中心与扩展服务深度隔离验证 (杜绝跨应用污染)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-08] 正在测试多应用实例权限中心与扩展服务深度隔离...');
  const AppWithPluginModule = PluginBootstrapper.createAppModule(
    [sampleBackendPlugin],
    [sampleFrontendPlugin],
  );
  const appA = await NestFactory.create(AppWithPluginModule, { logger: false });
  await appA.init();

  const CleanAppModuleB = PluginBootstrapper.createAppModule([], []);
  const appB = await NestFactory.create(CleanAppModuleB, { logger: false });
  await appB.init();

  const regA = appA.get(PermissionRegistry, { strict: false });
  const regB = appB.get(PermissionRegistry, { strict: false });
  const extA = appA.get(PluginExtensionService, { strict: false });
  const extB = appB.get(PluginExtensionService, { strict: false });

  assert.notEqual(regA, regB, '不同应用实例必须持有独立的 PermissionRegistry 实例');
  assert.notEqual(extA, extB, '不同应用实例必须持有独立的 PluginExtensionService 实例');

  assert.equal(regA.has('sample:record:view'), true, '含插件应用 A 应包含 sample:record:view 权限点');
  assert.equal(regB.has('sample:record:view'), false, '纯净应用 B 绝不能受到应用 A 污染，不应包含样板权限点');

  assert.equal(extA.getPlugins().length, 1, '应用 A 扩展列表长度应为 1');
  assert.equal(extB.getPlugins().length, 0, '应用 B 扩展列表长度必须为 0');

  await appA.close();
  await appB.close();
  console.log('[TC-BOOT-08] PASS: 多应用实例 PermissionRegistry 与 PluginExtensionService 100% 独立隔离');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-09：配置驱动 resolvePluginsFromConfig 解析加载验证
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-09] 正在测试配置驱动 resolvePluginsFromConfig 解析加载...');
  const resolved = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: ['@stm/admin-plugin-sample'],
  });
  assert.equal(resolved.backendPlugins.length, 1, '应解析出 1 个后端插件');
  assert.equal(resolved.backendPlugins[0].name, 'sample', '后端插件名称应为 sample');
  assert.equal(resolved.frontendPlugins.length, 1, '应解析出 1 个前端插件');
  assert.equal(resolved.frontendPlugins[0].name, 'sample', '前端插件名称应为 sample');
  console.log('[TC-BOOT-09] PASS: 配置驱动 resolvePluginsFromConfig 正确加载全栈插件');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-10：配置加载失败强阻断 (不存在模块抛出 ConfigurationError，禁止静默回退)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-10] 正在测试配置加载失败强阻断...');
  let nonexistentErr = null;
  try {
    await PluginBootstrapper.resolvePluginsFromConfig({
      plugins: ['@stm/nonexistent-plugin-should-fail'],
    });
  } catch (err) {
    nonexistentErr = err;
  }
  assert.ok(nonexistentErr instanceof ConfigurationError, '不存在的插件模块必须抛出 ConfigurationError');
  assert.ok(nonexistentErr.message.includes('无法加载插件模块'), '错误信息应清晰提示无法加载插件模块');
  console.log('[TC-BOOT-10] PASS: 不存在插件配置强阻断成功，绝不静默回退');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-11：真实 admin.config.ts 完整加载与前端扩展形态兼容验证 (包含数组导出与纯前端插槽)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-11] 正在测试真实 admin.config.ts 与前端扩展数组/插槽兼容...');
  const appConfigPath = path.resolve(process.cwd(), 'admin.config.ts');
  const appResolved = await PluginBootstrapper.resolvePluginsFromConfig(appConfigPath);
  assert.ok(appResolved.backendPlugins.length >= 7, 'admin.config.ts 应正确解析出全部正式后端插件');
  assert.ok(appResolved.backendPlugins.some((p) => p.name === 'bpmn'), '应包含 bpmn 后端插件');
  assert.ok(appResolved.frontendPlugins.length >= 7, 'admin.config.ts 应解析出全部正式前端插件');
  assert.ok(!appResolved.frontendPlugins.some((p) => p.name === 'demoExtensions'), '开发诊断 demoExtensions 不应出现在正式站点配置中');
  assert.ok(!appResolved.backendPlugins.some((p) => p.name === 'sample'), '样板插件 sample 不应出现在正式站点配置中');

  const arrayFrontendResolved = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [[{ routes: [{ path: '/inline-array-demo', component: () => null }] }]],
  });
  assert.equal(arrayFrontendResolved.frontendPlugins.length, 1);
  assert.equal(arrayFrontendResolved.frontendPlugins[0].kind, 'client-only');
  assert.ok(Array.isArray(arrayFrontendResolved.frontendPlugins[0].extension), '纯前端扩展数组导出必须保留完整扩展配置数组');
  console.log('[TC-BOOT-11] PASS: 真实 admin.config.ts 配置文件加载与前端扩展归一化验证通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-12：仅扩展 dataTables 的前端插件归一化与全栈正向契约一致性校验
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-12] 正在测试仅含 dataTables 的前端扩展归一化与全栈正向校验...');
  // 1) 仅含 dataTables 的单对象与数组导出测试
  const singleDataTableExt = {
    dataTables: [
      {
        pageId: 'member-list',
        columns: [{ id: 'col_status_tag', header: '状态标签', component: () => null }],
      },
    ],
  };
  const arrayDataTableExt = [singleDataTableExt];

  const resolvedDataTableSingle = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [singleDataTableExt],
  });
  assert.equal(resolvedDataTableSingle.frontendPlugins.length, 1, '单对象 dataTables 扩展应成功解析');
  assert.ok(resolvedDataTableSingle.frontendPlugins[0].extension.dataTables, 'extension 必须保留 dataTables 插槽');

  const resolvedDataTableArray = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [arrayDataTableExt],
  });
  assert.equal(resolvedDataTableArray.frontendPlugins.length, 1, '数组 dataTables 扩展应成功解析');
  assert.ok(Array.isArray(resolvedDataTableArray.frontendPlugins[0].extension), '数组 dataTables extension 应为数组');

  // 2) 组合描述符的全栈正向用例，验证 fullstack 契约一致性校验顺利通过
  const fullstackComposite = {
    backend: {
      name: 'composite-plugin',
      kind: 'fullstack',
      modules: [],
    },
    frontend: {
      name: 'composite-plugin',
      kind: 'fullstack',
      extension: singleDataTableExt,
    },
  };
  const resolvedFullstack = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [fullstackComposite],
  });
  assert.equal(resolvedFullstack.backendPlugins.length, 1);
  assert.equal(resolvedFullstack.frontendPlugins.length, 1);
  assert.equal(resolvedFullstack.frontendPlugins[0].kind, 'fullstack', '必须保留显式 fullstack 描述符');

  // 验证特权安装前的一致性检查通过，不抛出 FullstackPluginConsistencyError
  PluginBootstrapper.validateFullstackConsistency(
    resolvedFullstack.backendPlugins,
    resolvedFullstack.frontendPlugins,
  );

  // 3) 经 resolvePluginsFromConfig 解析的后端单侧负例：配置仅声明 kind: 'fullstack' 但没有任何前端内容
  const backendOnlyWithoutFrontend = {
    name: 'backend-only-fake-fullstack',
    kind: 'fullstack',
    modules: [],
  };
  const resolvedBackendOnly = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [backendOnlyWithoutFrontend],
  });
  assert.equal(resolvedBackendOnly.backendPlugins.length, 1);
  assert.equal(
    resolvedBackendOnly.frontendPlugins.length,
    0,
    '无实际前端插槽或入口时，严禁依据 kind: fullstack 伪造前端插件',
  );
  let consistencyErrorCaught = false;
  try {
    PluginBootstrapper.validateFullstackConsistency(
      resolvedBackendOnly.backendPlugins,
      resolvedBackendOnly.frontendPlugins,
    );
  } catch (err) {
    if (err instanceof ConfigurationError && err.message.includes('缺少前端组件')) {
      consistencyErrorCaught = true;
    }
  }
  assert.ok(consistencyErrorCaught, '无前端实现的全栈插件必须被一致性检查阻断');

  console.log('[TC-BOOT-12] PASS: dataTables 单对象/数组扩展归一化、全栈正向与后端单侧负例通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-13：可选依赖与复杂有向图拓扑排序
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-13] 正在测试可选依赖与复杂有向图拓扑排序...');
  const p1 = { name: 'p1', dependencies: {} };
  const p2 = { name: 'p2', dependencies: {} };
  const p3 = {
    name: 'p3',
    dependencies: {
      required: ['p1'],
      optional: ['p2', 'p_absent'],
    },
  };
  const p4 = {
    name: 'p4',
    dependencies: {
      required: ['p1', 'p2'],
    },
  };
  const sortedOpt = PluginBootstrapper.sortPlugins([p4, p3, p2, p1]);
  assert.equal(sortedOpt.length, 4);
  assert.ok(sortedOpt.indexOf(p1) < sortedOpt.indexOf(p3));
  assert.ok(sortedOpt.indexOf(p2) < sortedOpt.indexOf(p3));
  assert.ok(sortedOpt.indexOf(p1) < sortedOpt.indexOf(p4));
  assert.ok(sortedOpt.indexOf(p2) < sortedOpt.indexOf(p4));
  console.log('[TC-BOOT-13] PASS: 可选依赖与菱形拓扑排序测试通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-14：validateFullstackConsistency 默认参数与边界
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-14] 正在测试 validateFullstackConsistency 默认参数...');
  PluginBootstrapper.validateFullstackConsistency();
  PluginBootstrapper.validateFullstackConsistency([], []);
  console.log('[TC-BOOT-14] PASS: 默认参数校验通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-15：createAppModule 扩展 options 与完整插件元数据挂载
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-15] 正在测试 createAppModule 扩展 options 与插件完整元数据...');
  const richPlugin = {
    name: 'rich_plugin',
    modules: [],
    controllers: [],
    providers: [],
    permissions: [{ code: 'rich', name: 'Rich Module', permissions: [{ code: 'rich:view', name: 'View' }] }],
  };
  const richAppModule = PluginBootstrapper.createAppModule([richPlugin], [], {
    modules: [],
    controllers: [],
    providers: [],
  });
  assert.ok(richAppModule, '动态模块应顺利生成');
  console.log('[TC-BOOT-15] PASS: createAppModule options 与元数据挂载测试通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-16：resolvePluginsFromConfig 边界与异常分支
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-16] 正在测试 resolvePluginsFromConfig 各类插槽与异常阻断...');
  // 无参调用，解析当前目录配置文件
  const defaultResolved = await PluginBootstrapper.resolvePluginsFromConfig();
  assert.ok(defaultResolved.backendPlugins);

  // 各种插槽类型的前端扩展测试
  const slotFrontend = {
    name: 'slots-plugin',
    kind: 'client-only',
    navItems: [{ id: 'n1', title: 'Nav 1' }],
    actionBarItems: [{ id: 'a1', label: 'Action 1' }],
    pageBlocks: [{ id: 'b1', name: 'Block 1' }],
    headerItems: [{ id: 'h1', name: 'Header 1' }],
    formFields: [{ id: 'f1', type: 'text' }],
    customProviders: [{ id: 'p1' }],
  };
  const resolvedSlots = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [slotFrontend],
  });
  assert.equal(resolvedSlots.frontendPlugins.length, 1);

  // decl 为对象且包含 backend / frontend / modules / controllers / schemaSql / jobs
  const complexDecl = {
    backend: { name: 'be_part' },
    frontend: { name: 'fe_part', extension: { routes: [] } },
  };
  const complexDecl2 = {
    name: 'obj_plugin',
    controllers: [],
    schemaSql: 'SELECT 1;',
    jobs: [],
  };
  const resolvedComplex = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [complexDecl, complexDecl2],
  });
  assert.equal(resolvedComplex.backendPlugins.length, 2);
  assert.equal(resolvedComplex.frontendPlugins.length, 1);

  // 负例 1: 无法加载的相对路径
  let relErr = null;
  try {
    await PluginBootstrapper.resolvePluginsFromConfig({
      plugins: ['./nonexistent-relative-plugin-path.ts'],
    });
  } catch (err) {
    relErr = err;
  }
  assert.ok(relErr instanceof ConfigurationError);

  // 负例 2: 配置文件路径不存在
  let noCfgErr = null;
  try {
    await PluginBootstrapper.resolvePluginsFromConfig('./nonexistent-admin.config.ts');
  } catch (err) {
    noCfgErr = err;
  }
  assert.ok(noCfgErr instanceof ConfigurationError);

  // 负例 3: 对象未导出后端或前端契约
  let invalidObjErr = null;
  try {
    await PluginBootstrapper.resolvePluginsFromConfig({
      plugins: [{ foo: 'bar' }],
    });
  } catch (err) {
    invalidObjErr = err;
  }
  assert.ok(invalidObjErr instanceof ConfigurationError);
  console.log('[TC-BOOT-16] PASS: resolvePluginsFromConfig 各类插槽与异常阻断通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-17：installPluginsSchema 特权安装执行打通
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-17] 正在测试 installPluginsSchema 特权安装执行打通...');
  await PluginBootstrapper.installPluginsSchema(
    pool,
    [sampleBackendPlugin],
    [sampleFrontendPlugin],
    { runtimeRole: 'admin2_app_user' },
  );
  // 测试无 schemaSql 插件直接跳过
  const noSqlPlugin = { name: 'no_sql_plugin' };
  await PluginBootstrapper.installPluginsSchema(pool, [noSqlPlugin], []);
  // 测试全缺省参数 (backendPlugins = [], frontendPlugins = [])
  await PluginBootstrapper.installPluginsSchema(pool);
  console.log('[TC-BOOT-17] PASS: installPluginsSchema 特权安装执行打通');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-18：isFrontendExtensionConfig 与 resolveFrontendExtension 边界穷举
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-18] 正在测试前端扩展解析底层辅助函数边界...');
  assert.equal(isFrontendExtensionConfig(null), false);
  assert.equal(isFrontendExtensionConfig(undefined), false);
  assert.equal(isFrontendExtensionConfig(123), false);
  assert.equal(isFrontendExtensionConfig('string'), false);
  assert.equal(isFrontendExtensionConfig({ foo: 'bar' }), false);

  assert.equal(resolveFrontendExtension(null, 'test'), null);
  assert.equal(resolveFrontendExtension(undefined, 'test'), null);
  assert.equal(resolveFrontendExtension({ foo: 'bar' }, 'test'), null);

  const unnamedExt = resolveFrontendExtension({ extension: { routes: [] } }, 'defaultName');
  assert.equal(unnamedExt.name, 'defaultName');
  assert.equal(unnamedExt.kind, 'client-only');

  // createAppModule 缺省参数与无权限插件测试
  const defaultAppModule = PluginBootstrapper.createAppModule();
  assert.ok(defaultAppModule);
  const noPermAppModule = PluginBootstrapper.createAppModule([{ name: 'no_perms_plugin' }]);
  assert.ok(noPermAppModule);

  console.log('[TC-BOOT-18] PASS: 前端扩展底层辅助函数与缺省参数测试通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-19：配置文件候选检索分支与非数组 plugins 回退
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-19] 正在测试配置文件候选遍历与缺省分支...');
  const resNullPlugins = await PluginBootstrapper.resolvePluginsFromConfig({ plugins: null });
  assert.equal(resNullPlugins.backendPlugins.length, 0);

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-admin-config-'));
  const origCwd = process.cwd();
  try {
    process.chdir(emptyDir);
    // 此时目录下无任何 admin.config.* 文件，触发 candidates 循环穷举与 else { plugins: [] } 分支
    const resEmpty = await PluginBootstrapper.resolvePluginsFromConfig();
    assert.equal(resEmpty.backendPlugins.length, 0);

    // 写入异常 admin.config.js 触发配置文件解析失败 catch 分支
    fs.writeFileSync(path.join(emptyDir, 'admin.config.js'), 'throw new Error("bad config file");');
    let badCfgErr = null;
    try {
      await PluginBootstrapper.resolvePluginsFromConfig();
    } catch (err) {
      badCfgErr = err;
    }
    assert.ok(badCfgErr?.message?.includes('配置文件解析失败'));
  } finally {
    process.chdir(origCwd);
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
  console.log('[TC-BOOT-19] PASS: 配置文件候选遍历与异常解析分支通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-20：各种形态的插件声明与 hasBackend 判定分支
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-20] 正在测试各类插件契约形态与 hasBackend 属性判定...');
  const resKinds = await PluginBootstrapper.resolvePluginsFromConfig({
    plugins: [
      { name: 'server_only_plugin', kind: 'server-only' },
      { name: 'jobs_plugin', jobs: [] },
      { name: 'modules_plugin', modules: [] },
      { name: 'controllers_plugin', controllers: [] },
      { name: 'schema_plugin', schemaSql: 'SELECT 1;' },
      { name: 'client_only_plugin', kind: 'client-only' },
    ],
  });
  assert.equal(resKinds.backendPlugins.length, 5);
  assert.equal(resKinds.frontendPlugins.length, 1);
  console.log('[TC-BOOT-20] PASS: 各类插件契约形态测试通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-BOOT-21：模块导入导出形态全矩阵覆盖与 fullstack 契约对齐
  // -----------------------------------------------------------------------------
  console.log('\n[TC-BOOT-21] 正在测试动态模块导入导出形态与 fullstack 契约对齐...');
  const tempModDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin2-mod-test-'));
  try {
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-be-fe.mjs'),
      'export default { backend: { name: "be1" }, frontend: { routes: [] } };',
    );
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-fullstack.mjs'),
      'export const backendPlugin = { name: "be2", kind: "fullstack" }; export const frontendPlugin = { name: "fe2", routes: [] };',
    );
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-self-fullstack.mjs'),
      'export default { kind: "fullstack", name: "be3", routes: [] };',
    );
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-invalid.mjs'),
      'export default { invalid: true };',
    );
    fs.writeFileSync(
      path.join(tempModDir, 'admin.config.mjs'),
      `export const plugins = [
        "${path.join(tempModDir, 'plugin-be-fe.mjs')}",
        "${path.join(tempModDir, 'plugin-fullstack.mjs')}",
        "${path.join(tempModDir, 'plugin-self-fullstack.mjs')}"
      ];`,
    );

    const resFromNoDefault = await PluginBootstrapper.resolvePluginsFromConfig(
      path.join(tempModDir, 'admin.config.mjs'),
    );
    assert.equal(resFromNoDefault.backendPlugins.length, 3);
    assert.equal(resFromNoDefault.frontendPlugins.length, 3);

    const fe2 = resFromNoDefault.frontendPlugins.find((p) => p.name === 'be2');
    assert.ok(fe2);
    assert.equal(fe2.kind, 'fullstack');

    // 模块 6: 纯前端插件字符串模块 (b 为 null, f 不为 null) -> 覆盖 if (b) false 分支
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-fe-only.mjs'),
      'export const frontendPlugin = { name: "client-only-mod", routes: [] };',
    );
    // 模块 7: 纯后端插件字符串模块 (b 不为 null, f 为 null) -> 覆盖 if (f) false 分支
    fs.writeFileSync(
      path.join(tempModDir, 'plugin-be-only.mjs'),
      'export const backendPlugin = { name: "server-only-mod", kind: "server-only" };',
    );

    const resStringMods = await PluginBootstrapper.resolvePluginsFromConfig({
      plugins: [
        null, // 非 string 非 object，覆盖 else if false 分支
        123,
        path.join(tempModDir, 'plugin-fe-only.mjs'),
        path.join(tempModDir, 'plugin-be-only.mjs'),
      ],
    });
    assert.equal(resStringMods.frontendPlugins.length, 1);
    assert.equal(resStringMods.backendPlugins.length, 1);

    // 测试 decl.frontend 与 decl.extension 各类命名优先与空分支
    const resDeclNames = await PluginBootstrapper.resolvePluginsFromConfig({
      plugins: [
        // decl.frontend.name 优先
        { frontend: { name: 'explicit_fe_name', routes: [] } },
        // decl.name 次之
        { name: 'from_decl_name', frontend: { routes: [] } },
        // 缺省回退 'frontend-plugin'
        { frontend: { routes: [] } },
        // decl.frontend 解析失败 (fFromFrontend 为 null)
        { backend: { name: 'be_valid' }, frontend: { invalid: true } },
        // decl.extension 解析失败 (fObj 为 null)
        { backend: { name: 'be_valid2' }, extension: { invalid: true } },
      ],
    });
    assert.equal(resDeclNames.frontendPlugins.length, 3);
    assert.equal(resDeclNames.backendPlugins.length, 2);

    let modInvalidErr = null;
    try {
      await PluginBootstrapper.resolvePluginsFromConfig({
        plugins: [path.join(tempModDir, 'plugin-invalid.mjs')],
      });
    } catch (err) {
      modInvalidErr = err;
    }
    assert.ok(modInvalidErr?.message?.includes('未导出有效的后端'));
  } finally {
    fs.rmSync(tempModDir, { recursive: true, force: true });
  }
  console.log('[TC-BOOT-21] PASS: 动态模块导出形态与 fullstack 对齐测试通过');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 1 COMPLETED] All ${passedCount}/12 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 1 FAILED]:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
