import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GlobalWindow } from 'happy-dom';

import {
  SampleService,
  SampleController,
  SampleHeartbeatJobHandler,
  SampleModule,
  SAMPLE_SCHEMA_SQL,
  sampleBackendPlugin,
  sampleFrontendPlugin,
  SampleHeaderBadge,
  SamplePageView,
  sampleDashboardExtension,
} from '../dist/index.js';
import clientDefaultExtension, {
  SampleHeaderBadge as ClientSampleHeaderBadge,
  SamplePageView as ClientSamplePageView,
  sampleDashboardExtension as clientDashboardExtension,
} from '../dist/client/index.js';

console.log('================================================================');
console.log('=== [M0-SAMPLE] 样板演示插件 (@stm/admin-plugin-sample) 全量单测 ===');
console.log('================================================================\n');

// 1. 初始化 Happy DOM 隔离环境供前端组件渲染
const window = new GlobalWindow({ url: 'http://localhost:8088' });
globalThis.window = window;
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.HTMLButtonElement = window.HTMLButtonElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let passed = 0;

async function runSampleTests() {
  // --- Suite 1: SampleService ---
  console.log('[TC-01] 测试 SampleService.getRecords 副本隔离与初始数据...');
  const service = new SampleService();
  const records1 = service.getRecords();
  assert.equal(records1.length, 2);
  assert.equal(records1[0].id, 'sample-1');
  assert.equal(records1[1].id, 'sample-2');

  // 修改返回值，断言内部状态不可变
  records1.push({ id: 'sample-fake', title: '篡改数据', status: 'disabled' });
  const records2 = service.getRecords();
  assert.equal(records2.length, 2, 'getRecords 必须返回浅拷贝副本，杜绝内部引用污染');
  passed++;
  console.log('✓ TC-01 通过: SampleService 记录完整且不可变');

  // --- Suite 2: SampleController ---
  console.log('[TC-02] 测试 SampleController.getRecords 控制器返回格式...');
  const controller = new SampleController(service);
  const resp = controller.getRecords();
  assert.deepEqual(resp, {
    items: [
      { id: 'sample-1', title: '示例数据 1', status: 'active' },
      { id: 'sample-2', title: '示例数据 2', status: 'active' },
    ],
    total: 2,
  });
  passed++;
  console.log('✓ TC-02 通过: SampleController 成功交付 { items, total } 结构');

  // --- Suite 3: SampleHeartbeatJobHandler ---
  console.log('[TC-03] 测试 SampleHeartbeatJobHandler 平台后台作业生命周期...');
  const handler = new SampleHeartbeatJobHandler();
  assert.equal(handler.type, 'sample-heartbeat');
  assert.equal(handler.executionCount, 0);
  assert.equal(handler.afterExecuteCalled, false);

  const execRes = await handler.execute({
    jobId: 'job_1',
    code: 'sample-heartbeat',
    payload: {},
  });
  assert.deepEqual(execRes, { outcome: 'COMPLETED' });
  assert.equal(handler.executionCount, 1);

  await handler.afterExecute({
    jobId: 'job_1',
    code: 'sample-heartbeat',
    payload: {},
  });
  assert.equal(handler.afterExecuteCalled, true);
  passed++;
  console.log('✓ TC-03 通过: SampleHeartbeatJobHandler 调度生命周期执行顺畅');

  // --- Suite 4: SampleModule & Schema SQL ---
  console.log('[TC-04] 测试 SampleModule 模块元数据与 DDL 声明...');
  const controllers = Reflect.getMetadata('controllers', SampleModule);
  const providers = Reflect.getMetadata('providers', SampleModule);
  const exportsList = Reflect.getMetadata('exports', SampleModule);
  assert.deepEqual(controllers, [SampleController]);
  assert.deepEqual(providers, [SampleService, SampleHeartbeatJobHandler]);
  assert.deepEqual(exportsList, [SampleService, SampleHeartbeatJobHandler]);

  assert.ok(SAMPLE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_sample_records'));
  assert.ok(SAMPLE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_sample_member_ext'));
  passed++;
  console.log('✓ TC-04 通过: SampleModule 与 DDL 契约准确无误');

  // --- Suite 5: sampleBackendPlugin ---
  console.log('[TC-05] 测试 sampleBackendPlugin 清单属性与实体扩展钩子...');
  assert.equal(sampleBackendPlugin.name, 'sample');
  assert.equal(sampleBackendPlugin.displayName, '样板演示插件');
  assert.equal(sampleBackendPlugin.version, '0.1.0');
  assert.equal(sampleBackendPlugin.kind, 'fullstack');
  assert.equal(sampleBackendPlugin.schemaSql, SAMPLE_SCHEMA_SQL);
  assert.equal(sampleBackendPlugin.targetSchema, 'public');
  assert.equal(sampleBackendPlugin.permissions?.length, 1);

  // 扩展存储模拟器
  const inserted = [];
  let findOneResult = null;
  const mockStore = {
    insert: async (table, data) => {
      inserted.push({ table, data });
    },
    findOne: async (table) => {
      return findOneResult;
    },
  };

  // 1. 非 member 实体 -> 跳过
  await sampleBackendPlugin.onSaveEntityExtensions('role', {
    store: mockStore,
    data: { sampleTag: 'VIP' },
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.equal(inserted.length, 0);

  // 2. member 实体但无 sampleTag -> 跳过
  await sampleBackendPlugin.onSaveEntityExtensions('member', {
    store: mockStore,
    data: {},
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.equal(inserted.length, 0);

  // 3. TRIGGER_ROLLBACK -> 抛出异常
  await assert.rejects(
    async () => {
      await sampleBackendPlugin.onSaveEntityExtensions('member', {
        store: mockStore,
        data: { sampleTag: 'TRIGGER_ROLLBACK' },
        memberId: 'm1',
        tenantId: 't1',
      });
    },
    /TAG_INVALID/,
  );

  // 4. INVALID_TAG -> 抛出异常
  await assert.rejects(
    async () => {
      await sampleBackendPlugin.onSaveEntityExtensions('member', {
        store: mockStore,
        data: { sampleTag: 'INVALID_TAG' },
        memberId: 'm1',
        tenantId: 't1',
      });
    },
    /TAG_INVALID/,
  );

  // 5. 合法 tag -> insert 成功
  await sampleBackendPlugin.onSaveEntityExtensions('member', {
    store: mockStore,
    data: { sampleTag: 'VIP_PLATINUM' },
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].table, 'admin_sample_member_ext');
  assert.equal(inserted[0].data.tag, 'VIP_PLATINUM');

  // 6. 经 extensions.sampleTag 传入
  await sampleBackendPlugin.onSaveEntityExtensions('member', {
    store: mockStore,
    extensions: { sampleTag: 'VIP_GOLD' },
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.equal(inserted.length, 2);
  assert.equal(inserted[1].data.tag, 'VIP_GOLD');

  // 7. onLoadEntityExtensions 非 member -> {}
  const extNonMember = await sampleBackendPlugin.onLoadEntityExtensions('role', {
    store: mockStore,
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.deepEqual(extNonMember, {});

  // 8. onLoadEntityExtensions member 空查库 -> {}
  findOneResult = null;
  const extNull = await sampleBackendPlugin.onLoadEntityExtensions('member', {
    store: mockStore,
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.deepEqual(extNull, {});

  // 9. onLoadEntityExtensions member 有 tag -> { sampleTag }
  findOneResult = { tag: 'SUPER_VIP' };
  const extFound = await sampleBackendPlugin.onLoadEntityExtensions('member', {
    store: mockStore,
    memberId: 'm1',
    tenantId: 't1',
  });
  assert.deepEqual(extFound, { sampleTag: 'SUPER_VIP' });
  passed++;
  console.log('✓ TC-05 通过: sampleBackendPlugin 实体扩展存取钩子全分支覆盖');

  // --- Suite 6: sampleFrontendPlugin & sampleDashboardExtension ---
  console.log('[TC-06] 测试 sampleFrontendPlugin、路由与表单字段校验器...');
  assert.equal(sampleFrontendPlugin.name, 'sample');
  assert.equal(sampleFrontendPlugin.extension, sampleDashboardExtension);
  assert.equal(sampleDashboardExtension.navItems?.length, 1);
  assert.equal(sampleDashboardExtension.routes?.length, 1);
  assert.equal(sampleDashboardExtension.headerItems?.length, 1);
  assert.equal(sampleDashboardExtension.formFields?.length, 1);

  // 表单字段验证器分支覆盖
  const tagValidator = sampleDashboardExtension.formFields[0].validate;
  assert.equal(tagValidator('VIP'), undefined);
  assert.equal(tagValidator(''), undefined);
  assert.equal(tagValidator(null), undefined);
  assert.equal(
    tagValidator('this_is_illegal_tag'),
    '标签包含非法字符 (触发弹窗 Alert 错误呈现)',
  );
  passed++;
  console.log('✓ TC-06 通过: sampleFrontendPlugin 声明契约与表单验证覆盖完成');

  // --- Suite 7: SamplePageView & SampleHeaderBadge 组件渲染 ---
  console.log('[TC-07] 测试 SamplePageView 与 SampleHeaderBadge DOM 渲染...');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  // 渲染 SamplePageView
  await act(async () => {
    root.render(React.createElement(SamplePageView));
  });
  const pageView = container.querySelector('[data-testid="sample-page-view"]');
  assert.ok(pageView, 'SamplePageView 必须成功渲染');
  assert.ok(pageView?.textContent?.includes('样板演示页面'));
  assert.equal(clientDefaultExtension, sampleDashboardExtension);
  assert.equal(ClientSamplePageView, SamplePageView);
  assert.equal(ClientSampleHeaderBadge, SampleHeaderBadge);
  assert.equal(clientDashboardExtension, sampleDashboardExtension);

  // 渲染 SampleHeaderBadge (常规租户 -> 1)
  const ac1 = new AbortController();
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_A',
        signal: ac1.signal,
      }),
    );
  });
  const badge1 = container.querySelector('[data-testid="sample-unread-count"]');
  assert.equal(badge1?.textContent, '1', 'tenant_A 初始未读角标应为 1');

  // 运行中触发 signal.abort()，触发 onAbort 回调
  await act(async () => {
    ac1.abort();
  });

  // 渲染 SampleHeaderBadge (tenant_B -> 5)
  const ac2 = new AbortController();
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_B',
        signal: ac2.signal,
      }),
    );
  });
  const badge2 = container.querySelector('[data-testid="sample-unread-count"]');
  assert.equal(badge2?.textContent, '5', 'tenant_B 初始未读角标应为 5');

  // 渲染 SampleHeaderBadge (tenant_overflow -> 99+)
  const acOverflow = new AbortController();
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_overflow',
        signal: acOverflow.signal,
      }),
    );
  });
  const badgeOverflow = container.querySelector('[data-testid="sample-unread-count"]');
  assert.equal(badgeOverflow?.textContent, '99+', '超过 99 呈现 99+');

  // 渲染 SampleHeaderBadge (tenant_zero -> 不展示角标)
  const acZero = new AbortController();
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_zero',
        signal: acZero.signal,
      }),
    );
  });
  const badgeZero = container.querySelector('[data-testid="sample-unread-count"]');
  assert.equal(badgeZero, null, '未读数为 0 时不渲染数字角标');

  // 渲染 SampleHeaderBadge 在无 signal 情况下的默认分支
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_default',
      }),
    );
  });
  const badgeDefault = container.querySelector('[data-testid="sample-unread-count"]');
  assert.equal(badgeDefault?.textContent, '1');

  // 渲染 SampleHeaderBadge 在 aborted 信号下的边界分支
  const acAborted = new AbortController();
  acAborted.abort();
  await act(async () => {
    root.render(
      React.createElement(SampleHeaderBadge, {
        tenantId: 'tenant_C',
        signal: acAborted.signal,
      }),
    );
  });

  // 清理
  await act(async () => {
    root.unmount();
  });
  document.body.removeChild(container);
  passed++;
  console.log('✓ TC-07 通过: SampleHeaderBadge & SamplePageView DOM 交互与生命周期全覆盖');

  console.log('\n================================================================');
  console.log(`=== 🏆 全部测试通过！sample 插件共 ${passed} / 7 组场景全部 100% 成功 ===`);
  console.log('================================================================');
}

runSampleTests().catch((err) => {
  console.error('\n❌ 测试失败:', err);
  process.exit(1);
});
