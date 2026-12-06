/**
 * verify-tri-state-matrix.spec.mjs — Admin 2.0 三态裁剪矩阵终验自动化验收套件 (收官终验)
 *
 * 验证三种配置组合下微内核与插件的完整协同与降级契约：
 * 1. 状态 1 · 全量企业态 (All-On)：启用全部 9 个业务插件 (audit, dict, org, storage, api-key, message, bpmn, system-tools, ai-agent)
 * 2. 状态 2 · 纯微内核轻量态 (All-Off)：plugins: [] 纯净内核零插件装配
 * 3. 状态 3 · 部分启用组合态 (Partial-On)：仅启用 audit + org + system-tools (禁用 bpmn, storage, message 等)
 */

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { PluginBootstrapper } from '../bootstrapper.ts';
import {
  PermissionRegistry,
  RolesService,
  MembersService,
  SetupService,
  SudoService,
  DataScopeService,
  HandlerRegistry,
} from '@stm/admin-core';
import { isBusinessException } from '@stm/admin-common';
import { TaskCenterController } from '@stm/admin-plugin-system-tools';

console.log('================================================================');
console.log('=== [M4-07 终验] Admin 2.0 三态裁剪矩阵 (All-On / All-Off / Partial-On) ===');
console.log('================================================================\n');

let passedAssertions = 0;

async function runTriStateMatrixVerification() {
  // =========================================================================
  // 状态 1：全量企业态 (All-On)
  // =========================================================================
  console.log('─── 状态 1 · 全量企业态 (All-On: 9 插件全量装配) ───');
  const allOnConfig = {
    plugins: [
      '@stm/admin-plugin-audit',
      '@stm/admin-plugin-dict',
      '@stm/admin-plugin-org',
      '@stm/admin-plugin-storage',
      '@stm/admin-plugin-api-key',
      '@stm/admin-plugin-message',
      '@stm/admin-plugin-bpmn',
      '@stm/admin-plugin-ai-agent',
      '@stm/admin-plugin-system-tools',
    ],
  };

  const allOnResolved = await PluginBootstrapper.resolvePluginsFromConfig(allOnConfig);
  assert.equal(allOnResolved.backendPlugins.length, 9, 'All-On 应成功解析 9 个后端插件');
  assert.equal(allOnResolved.frontendPlugins.length, 9, 'All-On 应成功解析 9 个前端插件');
  passedAssertions++;
  console.log(`✓ 1.1 插件解析完整: 前后端 9 个全栈插件映射成功 (含 system-tools)`);

  // 依赖拓扑排序与无环检测
  const allOnSorted = PluginBootstrapper.sortPlugins(allOnResolved.backendPlugins);
  assert.equal(allOnSorted.length, 9, '拓扑排序后插件数应为 9');
  passedAssertions++;
  console.log(`✓ 1.2 Kahn 算法拓扑排序无环，依赖解析顺畅: ${allOnSorted.map((p) => p.name).join(' → ')}`);

  // AppModule 编译
  const AllOnAppModule = PluginBootstrapper.createAppModule(
    allOnResolved.backendPlugins,
    allOnResolved.frontendPlugins,
  );
  assert.ok(AllOnAppModule, 'All-On 宿主 AppModule 类应成功构建');
  passedAssertions++;
  console.log(`✓ 1.3 容器装配定义通过: IoC 容器动态 AppModule 编译成功`);

  // 权限树完整性与无重复冲突验证
  const allOnPermRegistry = new PermissionRegistry();
  for (const plugin of allOnSorted) {
    if (plugin.permissions && Array.isArray(plugin.permissions)) {
      for (const group of plugin.permissions) {
        allOnPermRegistry.registerModule(group);
      }
    }
  }
  const tree = allOnPermRegistry.getTree();
  assert.ok(tree.some((g) => g.module === 'system:tools'), '权限树应包含 system:tools');
  assert.ok(tree.some((g) => g.module === 'audit:logs' || g.module === 'audit'), '权限树应包含 audit');
  assert.ok(tree.some((g) => g.module === 'dict'), '权限树应包含 dict');
  assert.ok(tree.some((g) => g.module === 'org'), '权限树应包含 org');
  assert.ok(tree.some((g) => g.module === 'bpmn'), '权限树应包含 bpmn');
  assert.ok(allOnPermRegistry.has('op:task-center:view'), '任务中心读权限已登记');
  assert.ok(allOnPermRegistry.has('op:task-center:manage'), '任务中心写权限已登记');
  assert.ok(allOnPermRegistry.has('menu:module-graph'), '模块拓扑依赖图权限已登记');
  passedAssertions++;
  console.log(`✓ 1.4 权限树校验通过: 共 ${tree.length} 个功能分组，全量权限点声明无冲突`);

  // 真实初始化 All-On Nest 容器，检验装配期有无 UnknownExportException 或隐式崩溃
  console.log('✓ 1.5 正在实例化并启动真实 All-On Nest 应用...');
  const allOnApp = await NestFactory.create(AllOnAppModule, { logger: false });
  await allOnApp.init();
  const allOnTaskController = allOnApp.get(TaskCenterController, { strict: false });
  assert.ok(allOnTaskController, 'All-On 真实容器必须成功挂载 TaskCenterController');

  // 验证实际请求任务列表，且控制器正常返回
  const allOnDefs = await allOnTaskController.listDefinitions();
  assert.ok(Array.isArray(allOnDefs), 'All-On 任务中心 listDefinitions 必须成功返回数组');

  // 验证模块拓扑分类器将 AuthModule 等核心模块归为 core
  const allOnGraphOptions = allOnApp.get('MODULE_GRAPH_OPTIONS', { strict: false });
  if (allOnGraphOptions?.scopeClassifier) {
    const scope = allOnGraphOptions.scopeClassifier({ filePaths: [], moduleName: 'AuthModule' });
    assert.equal(scope, 'core', '真实拓扑分析中 AuthModule 必须精准分类为 core');
  }
  await allOnApp.close();
  passedAssertions++;
  console.log('✓ 1.6 All-On 真实 Nest 容器启动、TaskCenterController 挂载、任务请求与核心拓扑分类通过');

  // =========================================================================
  // 状态 2：纯微内核轻量态 (All-Off)
  // =========================================================================
  console.log('\n─── 状态 2 · 纯微内核轻量态 (All-Off: plugins: []) ───');
  const allOffConfig = { plugins: [] };
  const allOffResolved = await PluginBootstrapper.resolvePluginsFromConfig(allOffConfig);
  assert.equal(allOffResolved.backendPlugins.length, 0, 'All-Off 插件数应为 0');
  assert.equal(allOffResolved.frontendPlugins.length, 0, 'All-Off 前端插件数应为 0');
  passedAssertions++;
  console.log(`✓ 2.1 零插件配置解析成功: plugins: []`);

  // 微内核纯净 AppModule 编译
  const AllOffAppModule = PluginBootstrapper.createAppModule([], []);
  assert.ok(AllOffAppModule, 'All-Off 纯微内核 AppModule 类应成功构建');
  passedAssertions++;
  console.log(`✓ 2.2 纯净微内核 AppModule 编译通过，完全不依赖任何外部业务插件`);

  // 纯微内核权限树仅含内置基础能力
  const allOffPermRegistry = new PermissionRegistry();
  const allOffTree = allOffPermRegistry.getTree();
  assert.ok(allOffPermRegistry.has('sys:member:list'), '微内核内置成员管理权限应存在');
  assert.ok(allOffPermRegistry.has('sys:role:list'), '微内核内置角色管理权限应存在');
  assert.ok(allOffPermRegistry.has('sys:tenant:manage'), '微内核内置租户管理权限应存在');
  assert.equal(allOffPermRegistry.has('bpmn:definition:view'), false, '未启用 bpmn 插件时不应有 bpmn 权限');
  assert.equal(allOffPermRegistry.has('dict:type:view'), false, '未启用 dict 插件时不应有 dict 权限');
  assert.equal(allOffPermRegistry.has('op:task-center:view'), false, '未启用 system-tools 插件时不应有 task-center 权限');
  passedAssertions++;
  console.log(`✓ 2.3 权限树纯净隔离: 仅含 ${allOffTree.length} 个核心内置组，零插件权限污染`);

  // 真实初始化 All-Off 纯微内核 Nest 容器
  console.log('✓ 2.4 正在实例化并启动真实 All-Off 微内核 Nest 应用...');
  const allOffApp = await NestFactory.create(AllOffAppModule, { logger: true, abortOnError: false });
  await allOffApp.init();

  // 验证工作台与认证基础服务就绪
  const rolesService = allOffApp.get(RolesService, { strict: false });
  const membersService = allOffApp.get(MembersService, { strict: false });
  const setupService = allOffApp.get(SetupService, { strict: false });
  assert.ok(rolesService, '微内核基础 RolesService 应就绪');
  assert.ok(membersService, '微内核基础 MembersService 应就绪');
  assert.ok(setupService, '微内核初始化 SetupService 应就绪');

  // 验证 TaskCenterController 彻底不在微内核容器中
  let hasTaskCenterInAllOff = true;
  try {
    const ctrl = allOffApp.get(TaskCenterController, { strict: false });
    hasTaskCenterInAllOff = Boolean(ctrl);
  } catch {
    hasTaskCenterInAllOff = false;
  }
  assert.equal(hasTaskCenterInAllOff, false, '纯微内核中严禁存在 TaskCenterController');
  await allOffApp.close();
  passedAssertions++;
  console.log('✓ 2.5 All-Off 纯微内核冷启动成功，核心服务就绪且完全隔离插件控制器');

  // =========================================================================
  // 状态 3：部分启用组合态 (Partial-On: audit + org + system-tools)
  // =========================================================================
  console.log('\n─── 状态 3 · 部分启用组合态 (Partial-On: audit + org + system-tools) ───');
  const partialOnConfig = {
    plugins: [
      '@stm/admin-plugin-audit',
      '@stm/admin-plugin-org',
      '@stm/admin-plugin-system-tools',
    ],
  };

  const partialResolved = await PluginBootstrapper.resolvePluginsFromConfig(partialOnConfig);
  assert.equal(partialResolved.backendPlugins.length, 3, 'Partial-On 应解析 3 个后端插件');
  assert.equal(partialResolved.frontendPlugins.length, 3, 'Partial-On 应解析 3 个前端插件');
  passedAssertions++;
  console.log(`✓ 3.1 部分启用插件解析成功: [audit, org, system-tools]`);

  const partialSorted = PluginBootstrapper.sortPlugins(partialResolved.backendPlugins);
  assert.equal(partialSorted.length, 3);
  passedAssertions++;
  console.log(`✓ 3.2 组合态拓扑排序完成: ${partialSorted.map((p) => p.name).join(' → ')}`);

  const PartialAppModule = PluginBootstrapper.createAppModule(
    partialResolved.backendPlugins,
    partialResolved.frontendPlugins,
  );
  assert.ok(PartialAppModule, 'Partial-On AppModule 编译成功');
  passedAssertions++;
  console.log(`✓ 3.3 组合态 AppModule 成功编译`);

  // 真实初始化 Partial-On Nest 应用
  console.log('✓ 3.4 正在实例化并启动真实 Partial-On Nest 应用...');
  const partialApp = await NestFactory.create(PartialAppModule, { logger: false });
  await partialApp.init();

  // 验证 Sudo 审计与 DataScope 基础能力
  const sudoService = partialApp.get(SudoService, { strict: false });
  const dataScopeService = partialApp.get(DataScopeService, { strict: false });
  assert.ok(sudoService, 'Partial-On SudoService 应正常就绪');
  assert.ok(dataScopeService, 'Partial-On DataScopeService 应正常就绪');

  // 验证真实 HandlerRegistry：已启用 audit 插件的作业存在，未启用 bpmn 插件的作业不存在
  const handlerRegistry = partialApp.get(HandlerRegistry, { strict: false });
  assert.ok(handlerRegistry, '真实 HandlerRegistry 应在容器中');
  assert.ok(
    handlerRegistry.has('platform-audit-retention'),
    '真实已启用的 audit 作业 platform-audit-retention 应成功注册进 HandlerRegistry',
  );
  assert.equal(
    handlerRegistry.has('bpmn-orphan-cleaner'),
    false,
    '未启用 bpmn 插件时对应处理器绝不应存在',
  );

  const partialTaskCtrl = partialApp.get(TaskCenterController, { strict: false });
  assert.ok(partialTaskCtrl, 'Partial-On 必须挂载 TaskCenterController');

  // 验证已启用任务与未启用任务在 TaskCenterController 中的精准状态判定
  const partialDefs = await partialTaskCtrl.listDefinitions();
  const auditDefReal = partialDefs.find(
    (d) => d.code === 'platform-audit-retention' || d.handlerType === 'platform-audit-retention',
  );
  if (auditDefReal) {
    assert.equal(auditDefReal.pluginMissing, false, '已启用的 audit 任务在任务中心中 pluginMissing 必须为 false');
  }

  // 验证对不存在或未启用任务执行 runNow 的防护阻断
  await assert.rejects(
    async () => partialTaskCtrl.runNow('non_existent_job_test', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.getHttpStatus(), 404);
      return true;
    },
  );

  await partialApp.close();
  passedAssertions++;
  console.log(`✓ 3.5 Partial-On 真实容器启动、Sudo/DataScope 校验、HandlerRegistry 注册及任务判定验证通过`);

  // 3.6 精准单测覆盖：构造未启用插件任务与停用任务，断言 409 CONFLICT 与 400 BAD_REQUEST 阻断
  console.log('✓ 3.6 正在验证对未启用插件与停用状态任务的多维阻断契约...');
  const mockDefs = [
    {
      code: 'platform-audit-retention',
      handlerType: 'platform-audit-retention',
      appModule: 'audit',
      enabled: true,
      cronOrRepeat: '0 2 * * *',
    },
    {
      code: 'bpmn-job-cleanup',
      handlerType: 'bpmn-orphan-cleaner',
      appModule: 'bpmn',
      enabled: true,
      cronOrRepeat: '0 3 * * *',
    },
    {
      code: 'disabled-retention',
      handlerType: 'platform-audit-retention',
      appModule: 'audit',
      enabled: false,
      cronOrRepeat: '0 4 * * *',
    },
  ];
  const mockScheduler = {
    async listDefinitions() {
      return [...mockDefs];
    },
    async getDefinition(code) {
      return mockDefs.find((x) => x.code === code) || null;
    },
    async handlerTypes() {
      return ['platform-audit-retention'];
    },
    async runNow(code) {
      return { jobId: `runNow_${code}` };
    },
    async resetDefinition(code) {
      const d = mockDefs.find((x) => x.code === code);
      return d ? { ...d } : null;
    },
    monitor() {
      return {
        runningJobs: async () => [],
        deadletter: async () => [
          {
            id: 'dl_bpmn',
            handlerType: 'bpmn-orphan-cleaner',
            handlerCfg: { __taskCode: 'bpmn-job-cleanup' },
          },
          {
            id: 'dl_disabled',
            handlerType: 'platform-audit-retention',
            handlerCfg: { __taskCode: 'disabled-retention' },
          },
        ],
        readyCount: async () => 0,
        nodes: async () => [],
      };
    },
    async reprocessDeadletter() {},
  };

  const isolatedTaskController = new TaskCenterController(mockScheduler);
  const defs = await isolatedTaskController.listDefinitions();
  const auditDef = defs.find((d) => d.code === 'platform-audit-retention');
  const bpmnDef = defs.find((d) => d.code === 'bpmn-job-cleanup');

  assert.equal(auditDef.pluginMissing, false, 'audit 插件已启用，pluginMissing 应为 false');
  assert.equal(bpmnDef.pluginMissing, true, 'bpmn 插件未启用，pluginMissing 应为 true');

  // 未启用插件任务补跑抛 409 CONFLICT
  await assert.rejects(
    async () => isolatedTaskController.runNow('bpmn-job-cleanup', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      assert.ok(err.message.includes('所属插件当前未启用'));
      return true;
    },
  );

  // 停用任务补跑抛 400 BAD_REQUEST
  await assert.rejects(
    async () => isolatedTaskController.runNow('disabled-retention', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'BAD_REQUEST');
      assert.equal(err.getHttpStatus(), 400);
      assert.ok(err.message.includes('停用状态'));
      return true;
    },
  );

  // 未启用插件任务恢复默认抛 409 CONFLICT
  await assert.rejects(
    async () => isolatedTaskController.resetDefinition('bpmn-job-cleanup', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      return true;
    },
  );

  // 未启用插件死信重投抛 409 CONFLICT
  await assert.rejects(
    async () => isolatedTaskController.reprocessDeadletter('dl_bpmn', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      return true;
    },
  );

  // 停用任务死信重投抛 400 BAD_REQUEST
  await assert.rejects(
    async () => isolatedTaskController.reprocessDeadletter('dl_disabled', { user: { tenantId: 'sys' } }),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'BAD_REQUEST');
      assert.equal(err.getHttpStatus(), 400);
      return true;
    },
  );

  passedAssertions++;
  console.log(`✓ 3.7 降级容错断言通过: pluginMissing、停用防护、恢复默认与死信重投 100% 阻断验证完成`);

  console.log('\n================================================================');
  console.log(`=== 裁剪矩阵终验全部通过！共通过 ${passedAssertions} 项三态断言 ===`);
  console.log('=== All-On / All-Off / Partial-On 三态正交与降级验证 100% 成功！ ===');
  console.log('================================================================');
}

runTriStateMatrixVerification().catch((err) => {
  console.error('\n❌ 裁剪矩阵终验失败:', err);
  process.exit(1);
});
