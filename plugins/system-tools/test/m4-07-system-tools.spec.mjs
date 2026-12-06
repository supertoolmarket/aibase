import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { BusinessException, isBusinessException } from '@stm/admin-common';
import {
  PlatformOperatorGuard,
  PermissionRegistry,
  REQUIRE_PERMISSIONS_KEY,
} from '@stm/admin-core';
import { TaskCenterController } from '../dist/server/task-center.controller.js';
import { ModuleGraphPermissionGuard } from '../dist/server/module-graph-permission.guard.js';
import { SystemToolsModule } from '../dist/server/system-tools.module.js';
import {
  systemToolsBackendPlugin,
  systemToolsFrontendPlugin,
  systemToolsDashboardExtension,
} from '../dist/index.js';

console.log('================================================================');
console.log('=== [M4-07] 平台任务中心、系统诊断工具箱全量单测 (12 TC) ===');
console.log('================================================================\n');

let passedCount = 0;

// ── 模拟 PgSchedulerNestService ──
class MockSchedulerService {
  constructor() {
    this.definitions = [
      {
        code: 'audit-log-cleaner',
        remark: '合规审计清理',
        cronOrRepeat: '0 2 * * *',
        defaultCron: '0 2 * * *',
        category: 'platform-maintenance',
        appModule: 'audit',
        enabled: true,
        handlerType: 'platform-audit-retention',
        priority: 2,
        lastRunAt: '2026-11-20T02:00:00.000Z',
        lastResult: 'success',
        nextRunAt: '2026-11-21T02:00:00.000Z',
      },
      {
        code: 'sample-heartbeat',
        remark: '残留孤儿任务',
        cronOrRepeat: '*/5 * * * *',
        defaultCron: '*/5 * * * *',
        category: 'sample',
        appModule: 'sample',
        enabled: true,
        handlerType: 'sample-job-handler',
        priority: 2,
        lastRunAt: '2026-11-19T10:00:00.000Z',
        lastResult: 'failed',
        nextRunAt: null,
      },
      {
        code: 'disabled-cleaner',
        remark: '已停用审计任务',
        cronOrRepeat: '0 4 * * *',
        defaultCron: '0 4 * * *',
        category: 'platform-maintenance',
        appModule: 'audit',
        enabled: false,
        handlerType: 'platform-audit-retention',
        priority: 2,
        lastRunAt: null,
        lastResult: null,
        nextRunAt: null,
      },
    ];
    // 模拟仅启用了 audit 的 handler，sample 的 handler 缺失
    this.activeHandlerTypes = ['platform-audit-retention'];
    this.runNowCalls = [];
    this.updateCalls = [];
    this.resetCalls = [];
    this.reprocessDeadletterCalls = [];
  }

  async listDefinitions() {
    return this.definitions.map((d) => ({
      ...d,
      registered: this.activeHandlerTypes.includes(d.handlerType),
      nextRuns: ['2026-11-21T02:00:00.000Z'],
    }));
  }

  async getDefinition(code) {
    const d = this.definitions.find((x) => x.code === code);
    if (!d) return null;
    return {
      ...d,
      registered: this.activeHandlerTypes.includes(d.handlerType),
      nextRuns: ['2026-11-21T02:00:00.000Z'],
    };
  }

  async updateDefinition(code, dto) {
    const d = this.definitions.find((x) => x.code === code);
    if (!d) return null;
    if (dto.cronOrRepeat === 'INVALID_CRON') {
      throw new Error('无效的 Cron 表达式');
    }
    Object.assign(d, dto);
    this.updateCalls.push({ code, dto });
    return d;
  }

  async resetDefinition(code) {
    const d = this.definitions.find((x) => x.code === code);
    if (!d) return null;
    d.cronOrRepeat = d.defaultCron;
    this.resetCalls.push(code);
    return d;
  }

  async runNow(code) {
    this.runNowCalls.push(code);
    return { jobId: `runNow_${code}_${Date.now()}` };
  }

  async handlerTypes() {
    return [...this.activeHandlerTypes];
  }

  monitor() {
    return {
      runningJobs: async () => [{ id: 'job_1', handlerType: 'platform-audit-retention' }],
      deadletter: async () => [
        {
          id: 'dead_1',
          handlerType: 'platform-audit-retention',
          handlerCfg: { __taskCode: 'audit-log-cleaner' },
          errorMsg: 'DB timeout',
          createdAt: '2026-11-20T01:00:00.000Z',
        },
        {
          id: 'dead_missing',
          handlerType: 'sample-job-handler',
          handlerCfg: { __taskCode: 'sample-heartbeat' },
          errorMsg: 'Plugin missing',
          createdAt: '2026-11-19T10:00:00.000Z',
        },
        {
          id: 'dead_disabled',
          handlerType: 'platform-audit-retention',
          handlerCfg: { __taskCode: 'disabled-cleaner' },
          errorMsg: 'Task disabled',
          createdAt: '2026-11-19T12:00:00.000Z',
        },
      ],
      readyCount: async () => 3,
      nodes: async () => [{ nodeId: 'node_1', ip: '127.0.0.1' }],
    };
  }

  async reprocessDeadletter(id) {
    if (id === 'not_found') {
      throw new Error('死信作业不存在');
    }
    this.reprocessDeadletterCalls.push(id);
  }
}

// ── 模拟 AuditSinkSPI ──
class MockAuditSink {
  constructor() {
    this.logs = [];
  }
  async logOperation(entry) {
    this.logs.push(entry);
  }
}

const mockScheduler = new MockSchedulerService();
const mockAuditSink = new MockAuditSink();
const controller = new TaskCenterController(mockScheduler, mockAuditSink);

try {
  // -------------------------------------------------------------------------
  // TC-01: listDefinitions 正确标记 pluginMissing
  // -------------------------------------------------------------------------
  console.log('[TC-01] 正在测试 listDefinitions 列表返回与 pluginMissing 标注...');
  const list = await controller.listDefinitions();
  assert.equal(list.length, 3, '返回 3 条平台任务');
  const auditTask = list.find((t) => t.code === 'audit-log-cleaner');
  assert.equal(auditTask.pluginMissing, false, 'audit 插件已启用，pluginMissing 应为 false');
  const sampleTask = list.find((t) => t.code === 'sample-heartbeat');
  assert.equal(sampleTask.pluginMissing, true, 'sample 插件未启用，pluginMissing 应为 true');
  passedCount++;
  console.log('✓ TC-01 通过: 任务列表与 pluginMissing 状态正确匹配');

  // -------------------------------------------------------------------------
  // TC-02: getDefinition 详情返回与 404 处理
  // -------------------------------------------------------------------------
  console.log('[TC-02] 正在测试 getDefinition 详情与 404 异常...');
  const detail = await controller.getDefinition('audit-log-cleaner');
  assert.equal(detail.code, 'audit-log-cleaner');
  assert.equal(detail.pluginMissing, false);

  await assert.rejects(
    async () => controller.getDefinition('non-existent'),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'NOT_FOUND');
      assert.equal(err.getHttpStatus(), 404);
      return true;
    },
    '不存在任务应抛出 404 NOT_FOUND',
  );
  passedCount++;
  console.log('✓ TC-02 通过: 单任务详情及 404 错误处理正确');

  // -------------------------------------------------------------------------
  // TC-03: updateDefinition 参数修改、非法表达式与 pluginMissing 阻断
  // -------------------------------------------------------------------------
  console.log('[TC-03] 正在测试 updateDefinition 修改、校验错误与缺失插件阻断...');
  // 1. 正常修改
  const updated = await controller.updateDefinition(
    'audit-log-cleaner',
    { cronOrRepeat: '0 4 * * *', remark: '调整至每日 4 点执行' },
    { user: { tenantId: 'sys', accountId: 'acc_1' }, ip: '127.0.0.1' },
  );
  assert.equal(updated.cronOrRepeat, '0 4 * * *');
  assert.equal(updated.remark, '调整至每日 4 点执行');

  // 2. 非法表达式抛 400 BAD_REQUEST
  await assert.rejects(
    async () =>
      controller.updateDefinition(
        'audit-log-cleaner',
        { cronOrRepeat: 'INVALID_CRON' },
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'BAD_REQUEST');
      assert.equal(err.getHttpStatus(), 400);
      return true;
    },
    '非法 Cron 表达式应抛出 400 BAD_REQUEST',
  );

  // 3. 缺失插件的任务禁止修改参数，抛 409 CONFLICT
  await assert.rejects(
    async () =>
      controller.updateDefinition(
        'sample-heartbeat',
        { cronOrRepeat: '*/10 * * * *' },
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      assert.ok(err.message.includes('该任务所属插件当前未启用'));
      return true;
    },
    '修改缺失插件任务应抛出 409 CONFLICT',
  );
  passedCount++;
  console.log('✓ TC-03 通过: updateDefinition 参数修改、非法校验与 409 阻断生效');

  // -------------------------------------------------------------------------
  // TC-04: resetDefinition 恢复默认频率
  // -------------------------------------------------------------------------
  console.log('[TC-04] 正在测试 resetDefinition 恢复默认频率与 409 缺失阻断...');
  const resetResult = await controller.resetDefinition(
    'audit-log-cleaner',
    { user: { tenantId: 'sys', accountId: 'acc_1' }, ip: '127.0.0.1' },
  );
  assert.equal(resetResult.cronOrRepeat, '0 2 * * *', '应恢复为默认的 0 2 * * *');

  // 缺失插件任务重置频率抛 409 CONFLICT
  await assert.rejects(
    async () =>
      controller.resetDefinition(
        'sample-heartbeat',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      return true;
    },
    '缺失插件任务重置频率应抛出 409 CONFLICT',
  );
  passedCount++;
  console.log('✓ TC-04 通过: resetDefinition 成功恢复默认频率且阻断缺失插件');

  // -------------------------------------------------------------------------
  // TC-05: runNow 补跑成功与 pluginMissing 409 / 停用 400 阻断
  // -------------------------------------------------------------------------
  console.log('[TC-05] 正在测试 runNow 补跑及缺失插件 409 / 停用 400 阻断...');
  // 1. 正常有效任务补跑成功
  const runRes = await controller.runNow(
    'audit-log-cleaner',
    { user: { tenantId: 'sys', accountId: 'acc_1' }, ip: '127.0.0.1' },
  );
  assert.ok(runRes.jobId.startsWith('runNow_audit-log-cleaner_'));

  // 2. 缺失插件的任务补跑强行阻断，抛 409 CONFLICT
  await assert.rejects(
    async () =>
      controller.runNow(
        'sample-heartbeat',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      assert.ok(err.message.includes('该任务所属插件当前未启用'));
      return true;
    },
    '补跑缺失插件任务必须强阻断返回 409 CONFLICT',
  );

  // 3. 停用状态任务补跑强行阻断，抛 400 BAD_REQUEST
  await assert.rejects(
    async () =>
      controller.runNow(
        'disabled-cleaner',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'BAD_REQUEST');
      assert.equal(err.getHttpStatus(), 400);
      assert.ok(err.message.includes('停用状态'));
      return true;
    },
    '停用状态任务补跑必须强阻断返回 400 BAD_REQUEST',
  );
  passedCount++;
  console.log('✓ TC-05 通过: runNow 立即运行与 409 缺失/400 停用双重防护正确');

  // -------------------------------------------------------------------------
  // TC-06: monitor 与 handlerTypes 接口
  // -------------------------------------------------------------------------
  console.log('[TC-06] 正在测试 monitor 与 handlerTypes 接口及字段归一化...');
  const types = await controller.handlerTypes();
  assert.deepEqual(types, ['platform-audit-retention']);

  const mon = await controller.monitor();
  assert.equal(mon.running.length, 1);
  assert.equal(mon.deadletter.length, 3);
  assert.equal(mon.deadletter[0].errorMessage, 'DB timeout', 'deadletter 字段应映射 errorMessage');
  assert.equal(mon.deadletter[0].failedAt, '2026-11-20T01:00:00.000Z', 'deadletter 字段应映射 failedAt');
  assert.equal(mon.ready, 3);
  assert.equal(mon.nodes.length, 1);
  passedCount++;
  console.log('✓ TC-06 通过: monitor 聚合监控与 handlerTypes 返回准确，死信字段透传完整');

  // -------------------------------------------------------------------------
  // TC-07: reprocessDeadletter 死信重入
  // -------------------------------------------------------------------------
  console.log('[TC-07] 正在测试 reprocessDeadletter 死信重入与权限/插件状态校验...');
  // 1. 正常死信重投
  const reprocessRes = await controller.reprocessDeadletter(
    'dead_1',
    { user: { tenantId: 'sys', accountId: 'acc_1' }, ip: '127.0.0.1' },
  );
  assert.deepEqual(reprocessRes, { ok: true });
  assert.ok(mockScheduler.reprocessDeadletterCalls.includes('dead_1'));

  // 2. 缺失 handler 或插件未启用的死信重入抛 409 CONFLICT
  await assert.rejects(
    async () =>
      controller.reprocessDeadletter(
        'dead_missing',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.getHttpStatus(), 409);
      assert.ok(err.message.includes('未注册或插件未启用'));
      return true;
    },
    '缺失 handler 死信重投应抛 409 CONFLICT',
  );

  // 3. 关联任务已停用的死信重入抛 400 BAD_REQUEST
  await assert.rejects(
    async () =>
      controller.reprocessDeadletter(
        'dead_disabled',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'BAD_REQUEST');
      assert.equal(err.getHttpStatus(), 400);
      assert.ok(err.message.includes('停用状态'));
      return true;
    },
    '停用任务死信重投应抛 400 BAD_REQUEST',
  );

  // 4. 不存在的死信作业抛 404 NOT_FOUND
  await assert.rejects(
    async () =>
      controller.reprocessDeadletter(
        'not_found',
        { user: { tenantId: 'sys', accountId: 'acc_1' } },
      ),
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'NOT_FOUND');
      assert.equal(err.getHttpStatus(), 404);
      return true;
    },
    '不存在的死信重投应抛 404 NOT_FOUND',
  );
  passedCount++;
  console.log('✓ TC-07 通过: reprocessDeadletter 成功重投并严格校验插件与停用状态');

  // -------------------------------------------------------------------------
  // TC-08: PlatformOperatorGuard 守卫拦截普通用户
  // -------------------------------------------------------------------------
  console.log('[TC-08] 正在测试 PlatformOperatorGuard 平台运营强校验...');
  const operatorGuard = new PlatformOperatorGuard();

  // 1. 普通租户成员访问被拦截抛 403
  await assert.rejects(
    async () => {
      await operatorGuard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({ user: { isPlatformOperator: false, accountId: 'user_1' } }),
        }),
      });
    },
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'FORBIDDEN');
      assert.equal(err.getHttpStatus(), 403);
      assert.ok(err.message.includes('仅平台运营可执行'));
      return true;
    },
  );

  // 2. 初始密码未修改的平台运营被拦截
  await assert.rejects(
    async () => {
      await operatorGuard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({ user: { isPlatformOperator: true, passwordResetRequired: true } }),
        }),
      });
    },
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.code, 'FORBIDDEN');
      assert.equal(err.getHttpStatus(), 403);
      assert.ok(err.message.includes('首次登录必须修改初始密码'));
      return true;
    },
  );

  // 3. 正式平台运营放行
  const ok = await operatorGuard.canActivate({
    switchToHttp: () => ({
      getRequest: () => ({ user: { isPlatformOperator: true, passwordResetRequired: false } }),
    }),
  });
  assert.equal(ok, true);
  passedCount++;
  console.log('✓ TC-08 通过: PlatformOperatorGuard 仅放行有效平台运营官');

  // -------------------------------------------------------------------------
  // TC-09: ModuleGraphPermissionGuard 自动装配 REQUIRE_PERMISSIONS_KEY 并校验
  // -------------------------------------------------------------------------
  console.log('[TC-09] 正在测试 ModuleGraphPermissionGuard 权限对齐与拦截...');
  let checkedMeta = null;
  const mockPermissionGuard = {
    async canActivate(context) {
      checkedMeta = Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, context.getHandler());
      const req = context.switchToHttp().getRequest();
      const user = req?.user;
      if (!user) throw new BusinessException('UNAUTHORIZED', '未登录', 401);
      if (user.isPlatformOperator || user.permissions?.includes('menu:module-graph')) {
        return true;
      }
      throw new BusinessException('FORBIDDEN', '权限不足', 403);
    },
  };

  const graphGuard = new ModuleGraphPermissionGuard(mockPermissionGuard);
  const testHandler = function dynamicGetGraph() {};

  // 1. 无权限普通成员被拦截
  await assert.rejects(
    async () => {
      await graphGuard.canActivate({
        getHandler: () => testHandler,
        switchToHttp: () => ({
          getRequest: () => ({ user: { accountId: 'user_1', permissions: ['dict:type:view'] } }),
        }),
      });
    },
    (err) => {
      assert.ok(isBusinessException(err));
      assert.equal(err.getHttpStatus(), 403);
      return true;
    },
  );

  // 校验 metadata 是否已被自动注入
  assert.deepEqual(checkedMeta, { permissions: ['menu:module-graph'], mode: 'any' });

  // 2. 具备 menu:module-graph 权限放行
  const graphOk = await graphGuard.canActivate({
    getHandler: () => testHandler,
    switchToHttp: () => ({
      getRequest: () => ({ user: { accountId: 'admin_1', permissions: ['menu:module-graph'] } }),
    }),
  });
  assert.equal(graphOk, true);
  passedCount++;
  console.log('✓ TC-09 通过: ModuleGraphPermissionGuard 元数据对齐与权限控制正确');

  // -------------------------------------------------------------------------
  // TC-10: SystemToolsModule scopeClassifier 精确分层断言
  // -------------------------------------------------------------------------
  console.log('[TC-10] 正在测试 SystemToolsModule scopeClassifier 拓扑分层规则...');
  // 提取 ModuleGraphModule.forRoot 中的 scopeClassifier 规则
  const moduleImports = Reflect.getMetadata('imports', SystemToolsModule) || [];
  assert.ok(moduleImports.length > 0, 'SystemToolsModule 应有 imports');
  const graphModuleDynamic = moduleImports[0];
  const optionsProvider = graphModuleDynamic.providers?.find(
    (p) => p && p.provide && String(p.provide.toString()).includes('MODULE_GRAPH_OPTIONS'),
  );
  assert.ok(optionsProvider, '应找到 MODULE_GRAPH_OPTIONS provider');
  const scopeClassifier = optionsProvider.useValue.scopeClassifier;
  assert.equal(typeof scopeClassifier, 'function', 'scopeClassifier 应为函数');

  // 断言各路径分类
  assert.equal(scopeClassifier({ filePaths: ['/workspace/packages/bpmn-engine-nest/src/index.ts'] }), 'engine');
  assert.equal(scopeClassifier({ filePaths: ['/workspace/packages/pg-scheduler-nestjs/src/index.ts'] }), 'engine');
  assert.equal(scopeClassifier({ filePaths: ['/workspace/aibase/packages/core/src/index.ts'] }), 'core');
  assert.equal(scopeClassifier({ filePaths: ['packages/core/src/index.ts'] }), 'core');
  assert.equal(scopeClassifier({ filePaths: ['/workspace/aibase/packages/common/src/index.ts'] }), 'core');
  assert.equal(scopeClassifier({ filePaths: ['packages/common/src/index.ts'] }), 'core');
  assert.equal(scopeClassifier({ filePaths: ['/workspace/aibase/plugins/dict/src/index.ts'] }), 'plugin');
  assert.equal(scopeClassifier({ filePaths: ['plugins/system-tools/src/index.ts'] }), 'plugin');
  assert.equal(scopeClassifier({ filePaths: ['/workspace/aibase/packages/app/server/main.ts'] }), 'app');
  assert.equal(scopeClassifier({ filePaths: ['packages/app/server/main.ts'] }), 'app');
  assert.equal(scopeClassifier({ filePaths: ['/node_modules/@nestjs/core/index.js'], moduleName: 'FrameworkModule' }), undefined);
  assert.equal(scopeClassifier({ filePaths: [], moduleName: 'BpmnEngineModule' }), 'engine');
  assert.equal(scopeClassifier({ filePaths: [], moduleName: 'AuthModule' }), 'core');
  passedCount++;
  console.log('✓ TC-10 通过: scopeClassifier 精准区分 engine/core/plugin/app/framework 与类名身份回退');

  // -------------------------------------------------------------------------
  // TC-11: PermissionRegistry 注册验证（由插件清单 permissions 统一声明，避免模块内重复注册告警）
  // -------------------------------------------------------------------------
  console.log('[TC-11] 正在测试 PermissionRegistry 权限点注册与幂等...');
  const permRegistry = new PermissionRegistry();
  for (const decl of systemToolsBackendPlugin.permissions) {
    permRegistry.registerModule(decl);
  }

  assert.equal(permRegistry.has('op:task-center:view'), true);
  assert.equal(permRegistry.has('op:task-center:manage'), true);
  assert.equal(permRegistry.has('menu:module-graph'), true);
  passedCount++;
  console.log('✓ TC-11 通过: 成功向 PermissionRegistry 注册任务中心与依赖图权限点');

  // -------------------------------------------------------------------------
  // TC-12: 全栈插件元数据契约完整性校验
  // -------------------------------------------------------------------------
  console.log('[TC-12] 正在测试全栈插件清单契约...');
  assert.equal(systemToolsBackendPlugin.name, 'system-tools');
  assert.equal(systemToolsBackendPlugin.kind, 'fullstack');
  assert.deepEqual(systemToolsBackendPlugin.modules, [SystemToolsModule]);
  assert.ok(systemToolsBackendPlugin.permissions.length > 0);

  assert.equal(systemToolsFrontendPlugin.name, 'system-tools');
  assert.equal(systemToolsFrontendPlugin.kind, 'fullstack');
  assert.ok(systemToolsDashboardExtension.navItems.some((n) => n.path === '/platform/task-center'));
  assert.ok(systemToolsDashboardExtension.navItems.some((n) => n.path === '/system/module-graph'));
  const taskCenterRoute = systemToolsDashboardExtension.routes.find((r) => r.path === '/platform/task-center');
  assert.ok(taskCenterRoute, '应包含 /platform/task-center 路由');
  assert.equal(taskCenterRoute.platformOnly, true, '任务中心直达路由必须声明 platformOnly: true 门禁');
  assert.ok(systemToolsDashboardExtension.routes.some((r) => r.path === '/system/module-graph'));
  passedCount++;
  console.log('✓ TC-12 通过: 后端与前端全栈扩展契约校验无缺漏 (含 platformOnly 门禁)');

  console.log('\n================================================================');
  console.log(`=== 所有测试全部通过！共 ${passedCount} / 12 个测试用例通过 ===`);
  console.log('================================================================');
  process.exit(0);
} catch (err) {
  console.error('\n❌ 测试失败:', err);
  process.exit(1);
}
