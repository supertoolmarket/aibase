
import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { defineAdminExtension } from '../../common/dist/dashboard/index.js';
import {
  ExtensionRegistry,
  defaultExtensionRegistry,
  ExtensionProvider,
  useExtensionRegistry,
  useExtensionNavItems,
  useExtensionRoutes,
  useActionBarItems,
  usePageBlocks,
  useDataTableColumns,
  useCustomProviders,
  resolveSlotPipeline,
  isPermissionAllowed,
  SlotErrorBoundary,
  RouteErrorBoundary,
  PageActionBarSlot,
  PageBlockSlot,
  mergeRoutes,
  normalizeRoutePath,
  arePermissionsEqual,
  RouterOutlet,
  AppShell,
  RouteGuard,
  CORE_STATIC_ROUTES,
  resolveBreadcrumbs,
  useAuthStore,
  bindExtensionRegistry,
  apiClient,
  getAccessToken,
  setAccessToken,
  clearAccessToken,
} from '../dist/index.js';

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

console.log('\n=== 开始执行 M2-03 声明式插槽引擎与动态路由合流测试套件 (18 项) ===\n');

let passedCount = 0;

// ============================================================================
// ============================================================================

// [M2-03-CONTRACT-001]
{
  console.log('测试 [M2-03-CONTRACT-001]: 页面区块权限码契约定义验证...');
  const extConfig = defineAdminExtension({
    pageBlocks: [
      {
        pageId: 'member-detail',
        blockId: 'security-audit-card',
        component: () => React.createElement('div', null, 'Audit Card'),
        requiresPermission: ['sys:member:audit', 'sys:log:view'],
      },
    ],
  });

  assert.ok(extConfig.pageBlocks, 'pageBlocks 必须存在');
  assert.equal(extConfig.pageBlocks.length, 1);
  assert.deepEqual(
    extConfig.pageBlocks[0].requiresPermission,
    ['sys:member:audit', 'sys:log:view'],
    'pageBlocks 必须完整支持 requiresPermission 权限要求字符串数组',
  );
  console.log('  ✓ 通过: pageBlocks 契约与操作栏/路由实现同构权限声明');
  passedCount++;
}

// ============================================================================
// ============================================================================

// [M2-03-REGISTRY-001]
{
  console.log('测试 [M2-03-REGISTRY-001]: 双作用域隔离与资源池结构化提取...');
  const registry = new ExtensionRegistry();

  registry.registerStaticExtension({
    navItems: [{ code: 'static_menu', label: '静态菜单', path: '/static' }],
    routes: [{ path: '/static', component: () => React.createElement('div', null, 'Static Page') }],
    actionBarItems: [
      { pageId: 'p1', id: 'act-1', component: () => React.createElement('button', null, 'Act 1') },
    ],
    pageBlocks: [
      { pageId: 'p1', blockId: 'blk-1', component: () => React.createElement('div', null, 'Block 1') },
    ],
    dataTables: [
      {
        pageId: 'p1',
        columns: [
          { id: 'col-1', header: 'Col 1', component: ({ row }) => React.createElement('span', null, row.name) },
        ],
      },
    ],
    customProviders: [
      { id: 'prov-1', location: 'app', component: ({ children }) => children },
    ],
  });

  registry.setScope('session-101', 'tenant-acme');
  const token = registry.getScopeGeneration();
  const regOk = registry.registerDynamicExtension({
    navItems: [{ code: 'dyn_menu', label: '动态菜单', path: '/dynamic' }],
    routes: [{ path: '/dynamic', component: () => React.createElement('div', null, 'Dynamic Page') }],
    actionBarItems: [
      { pageId: 'p1', id: 'act-2', component: () => React.createElement('button', null, 'Act 2') },
    ],
    pageBlocks: [
      { pageId: 'p1', blockId: 'blk-2', component: () => React.createElement('div', null, 'Block 2') },
    ],
  }, token);

  assert.equal(regOk, true, '建立有效作用域后动态注册必须成功');
  assert.equal(registry.getAllExtensions().length, 2, '聚合扩展总数为 2');
  assert.equal(registry.getNavItems().length, 2, '导航菜单池合并提取');
  assert.equal(registry.getRoutes().length, 2, '独立路由池合并提取');
  assert.equal(registry.getActionBarItems('p1').length, 2, '操作栏项按 pageId 正确提取');
  assert.equal(registry.getPageBlocks('p1').length, 2, '卡片区块按 pageId 正确提取');
  assert.equal(registry.getDataTableColumns('p1').length, 1, '表格列按 pageId 正确提取');
  assert.equal(registry.getCustomProviders().length, 1, 'Provider 正确提取');
  assert.ok(registry.getResourceVersion() > 0, '资源版本号随注册递增');
  console.log('  ✓ 通过: 静态与动态双作用域结构化资源池提取准确');
  passedCount++;
}

// [M2-03-REGISTRY-002]
{
  console.log('测试 [M2-03-REGISTRY-002]: 跨租户清退动态扩展与在途异步代数屏障...');
  const registry = new ExtensionRegistry();
  registry.registerStaticExtension({
    navItems: [{ code: 'core_menu', label: '核心菜单', path: '/core' }],
  });

  registry.setScope('session-101', 'tenant-A');
  const scopeA = registry.getScopeState();
  const tokenA = scopeA.generation;
  const scopedRegistrarA = registry.createScopedRegistrar();
  assert.ok(scopedRegistrarA, '成功创建租户 A 绑定的注册闭包');

  scopedRegistrarA({ navItems: [{ code: 'menu_A', label: '菜单 A', path: '/a' }] });
  assert.equal(registry.getNavItems().length, 2, '租户 A 下包含静态与动态菜单');

  registry.setScope('session-101', 'tenant-B');
  const scopeB = registry.getScopeState();
  assert.notEqual(scopeB.generation, tokenA, '切换租户必须递增代数');
  assert.equal(registry.getNavItems().length, 1, '旧租户 A 的动态菜单已被即刻清退');

  const staleWriteOk = registry.registerDynamicExtension(
    { navItems: [{ code: 'menu_A_late', label: '迟到的菜单 A', path: '/a-late' }] },
    tokenA,
  );
  assert.equal(staleWriteOk, false, '代数失配的在途异步注册必须被阻断拒绝');
  const staleScopedOk = scopedRegistrarA({ navItems: [{ code: 'menu_A_stale', label: '闭包迟到项', path: '/stale' }] });
  assert.equal(staleScopedOk, false, '旧租户绑定的注册闭包也被强力拦截');
  assert.equal(registry.getNavItems().length, 1, '租户 B 上下文未受旧租户迟到数据污染');

  const validWriteOk = registry.registerDynamicExtension(
    { navItems: [{ code: 'menu_B', label: '菜单 B', path: '/b' }] },
    scopeB.generation,
  );
  assert.equal(validWriteOk, true, '携带当前代数的注册顺利接受');
  assert.equal(registry.getNavItems().length, 2, '当前租户合法扩展就绪');

  const originalPost = apiClient.post;
  const initialAuthState = useAuthStore.getState();
  const initialToken = getAccessToken();
  let resolveSwitch;
  const switchPromise = new Promise((resolve) => {
    resolveSwitch = resolve;
  });
  apiClient.post = (url, body) => {
    if (url === '/auth/switch-tenant') {
      return switchPromise;
    }
    return originalPost.call(apiClient, url, body);
  };

  try {
    const customReg = new ExtensionRegistry();
    bindExtensionRegistry(customReg);
    customReg.setScope('sess-custom', 'tenant-custom');
    assert.equal(customReg.getScopeState().tenantId, 'tenant-custom');

    const inFlight = useAuthStore.getState().switchTenant('tenant-new');
    assert.equal(customReg.getScopeState().tenantId, null, '自定义注册中心实例同步获得失效保障');

    resolveSwitch({
      accessToken: 'valid-new-token',
      tenant: { id: 'tenant-new', name: '新租户' },
      member: { id: 'mem-1' },
      roles: [],
      permissions: [],
    });
    await inFlight;
    assert.equal(customReg.getScopeState().tenantId, 'tenant-new', '切换完成后自定义注册中心对齐新租户');
  } finally {
    apiClient.post = originalPost;
    bindExtensionRegistry(defaultExtensionRegistry);
    useAuthStore.setState(initialAuthState);
    if (initialToken !== null) {
      setAccessToken(initialToken);
    } else {
      clearAccessToken();
    }
  }

  console.log('  ✓ 通过: 切租户清退动态资源且代数屏障成功拦截在途脏写');
  passedCount++;
}

// [M2-03-REGISTRY-003]
{
  console.log('测试 [M2-03-REGISTRY-003]: 主动退出登录与会话失效触发全量清退...');
  const registry = new ExtensionRegistry();
  registry.setScope('session-202', 'tenant-demo');
  registry.registerDynamicExtension({
    navItems: [{ code: 'dyn', label: '动态项', path: '/dyn' }],
  }, registry.getScopeGeneration());
  assert.equal(registry.getNavItems().length, 1);

  registry.setScope(null, null);
  assert.equal(registry.getNavItems().length, 0, '退出登录必须全量清退动态扩展');

  const unauthedWriteOk = registry.registerDynamicExtension({
    navItems: [{ code: 'ghost', label: '未授权项', path: '/ghost' }],
  }, 1);
  assert.equal(unauthedWriteOk, false, '未建立有效会话与租户前严禁动态注册');
  console.log('  ✓ 通过: 登出与会话失效彻底清退动态扩展并封锁写入');
  passedCount++;
}

// ============================================================================
// ============================================================================

// [M2-03-PIPELINE-001]
{
  console.log('测试 [M2-03-PIPELINE-001]: 流水线权限初筛：无权项预先排除与防误替...');
  const defaultItems = [
    { id: 'default-X', component: 'DefaultCompX' },
  ];
  const extensionItems = [
    { id: 'plugin-A', component: 'CompA', requiresPermission: ['sys:test:view'] },
    {
      id: 'plugin-B',
      component: 'CompB',
      order: 'replace',
      targetId: 'default-X',
      requiresPermission: ['sys:super:manage'],
    },
    { id: 'plugin-C', component: 'CompC' },
  ];

  const result = resolveSlotPipeline(defaultItems, extensionItems, {
    permissions: ['sys:test:view'],
  });

  const ids = result.map((r) => r.id);
  assert.ok(ids.includes('default-X'), '未授权项 B 被排除，default-X 坚决不被替换');
  assert.ok(ids.includes('plugin-A'), '有权项 plugin-A 正常保留');
  assert.ok(ids.includes('plugin-C'), '公开项 plugin-C 正常保留');
  assert.ok(!ids.includes('plugin-B'), '未授权项 plugin-B 必须被初筛完全剔除且不重新混入');

  assert.equal(isPermissionAllowed(['p1', 'p2'], ['p1']), true, '任一满足即放行');
  assert.equal(isPermissionAllowed(['p1', 'p2'], ['p3']), false, '均不满足时拦截');
  console.log('  ✓ 通过: 第一阶段初筛剔除无权项并有效保护原默认项防误替');
  passedCount++;
}

// [M2-03-PIPELINE-002]
{
  console.log('测试 [M2-03-PIPELINE-002]: 替换决胜规则：多重替换胜出与锚点重定向...');
  const defaultItems = [
    { id: 'target-X', component: 'OriginalX' },
  ];
  const extensionItems = [
    { id: 'replace-1', component: 'CompR1', order: 'replace', targetId: 'target-X' },
    { id: 'replace-2', component: 'CompR2', order: 'replace', targetId: 'target-X' },
    { id: 'item-after', component: 'CompAfter', order: 'after', targetId: 'target-X' },
  ];

  const result = resolveSlotPipeline(defaultItems, extensionItems);
  const ids = result.map((r) => r.id);

  assert.deepEqual(
    ids,
    ['replace-2', 'item-after'],
    '后注册的 replace-2 胜出，原项 target-X 与失败项 replace-1 被完全排除，item-after 自动重定向至 replace-2 之后',
  );
  console.log('  ✓ 通过: 多重替换最后胜出且关联锚点精准重定向');
  passedCount++;
}

// [M2-03-PIPELINE-003]
{
  console.log('测试 [M2-03-PIPELINE-003]: 相对拓扑排序：前后定位与循环破环...');
  const linearItems = [
    { id: 'B', component: 'CompB' },
    { id: 'A', component: 'CompA', order: 'before', targetId: 'B' },
    { id: 'C', component: 'CompC', order: 'after', targetId: 'B' },
  ];
  const linearResult = resolveSlotPipeline([], linearItems).map((i) => i.id);
  assert.deepEqual(linearResult, ['A', 'B', 'C'], '严格满足 before 与 after 相对约束');

  const cyclicItems = [
    { id: 'D', component: 'CompD', order: 'after', targetId: 'B' },
    { id: 'A', component: 'CompA', order: 'before', targetId: 'B' },
    { id: 'B', component: 'CompB', order: 'before', targetId: 'A' },
  ];
  const cyclicResult = resolveSlotPipeline([], cyclicItems).map((i) => i.id);
  assert.deepEqual(cyclicResult, ['A', 'B', 'D'], '局部破环同时严格保持环外有效依赖约束');
  console.log('  ✓ 通过: 相对拓扑排序精准排布且环形依赖稳定破环');
  passedCount++;
}

// [M2-03-PIPELINE-004]
{
  console.log('测试 [M2-03-PIPELINE-004]: 缺失锚点降级：子图整体保序追加至末尾...');
  const defaultItems = [
    { id: 'M', component: 'CompM' },
  ];
  const unorderedExtensions = [
    { id: 'B', component: 'CompB', order: 'after', targetId: 'A' },
    { id: 'A', component: 'CompA', order: 'after', targetId: 'NON_EXISTENT_Z' },
    { id: 'rep-orphan', component: 'CompOrphan', order: 'replace', targetId: 'NON_EXISTENT_T' },
  ];

  const result = resolveSlotPipeline(defaultItems, unorderedExtensions).map((i) => i.id);
  assert.deepEqual(
    result,
    ['M', 'A', 'B', 'rep-orphan'],
    '缺失锚点的 A、孤立替换项 rep-orphan 与下游 B 作为子图整体追加到末尾，且内部保持相对依赖与稳定声明序',
  );
  console.log('  ✓ 通过: 缺失目标子图整体保序降级追加');
  passedCount++;
}

// ============================================================================
// ============================================================================

// [M2-03-SLOT-001]
{
  console.log('测试 [M2-03-SLOT-001]: 操作栏插槽渲染、参数透传与无权不显...');
  let passedToken = null;
  let passedAsyncReport = null;
  const registry = new ExtensionRegistry([
    {
      actionBars: [
        {
          slotId: 'member-list',
          id: 'export-btn',
          component: ({ context, reportAsyncError, currentToken }) => {
            passedToken = currentToken;
            passedAsyncReport = reportAsyncError;
            return React.createElement(
              'button',
              { 'data-testid': 'export-btn' },
              `导出(${context?.selectedCount || 0})`,
            );
          },
        },
        {
          slotId: 'member-list',
          id: 'secret-delete-btn',
          requiresPermission: ['sys:member:secret-delete'],
          component: () => React.createElement('button', null, '危险删除'),
        },
      ],
    },
  ]);

  const { container, cleanup } = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry },
      React.createElement(PageActionBarSlot, {
        slotId: 'member-list',
        context: { id: 'u-ctx-1', selectedCount: 5 },
        permissions: ['sys:user:list'], // 故意不给 secret-delete 权限
        defaultItems: [
          {
            id: 'refresh-btn',
            component: () => React.createElement('button', { 'data-testid': 'refresh-btn' }, '刷新'),
          },
        ],
      }),
    ),
  );

  const exportBtn = container.querySelector('[data-testid="export-btn"]');
  assert.ok(exportBtn, '公共按钮 export-btn 正常挂载');
  assert.equal(exportBtn.textContent, '导出(5)', '外部 context 状态参数正确透传给插槽组件');
  assert.equal(typeof passedToken, 'number', '操作栏插槽向子组件透传当前代数令牌');
  assert.equal(typeof passedAsyncReport, 'function', '操作栏插槽向子组件透传异步错误上报函数');

  const refreshBtn = container.querySelector('[data-testid="refresh-btn"]');
  assert.ok(refreshBtn, '默认操作项正常挂载');

  assert.ok(
    !container.textContent?.includes('危险删除'),
    '未授权的操作栏扩展项被严格初筛阻断，DOM 中绝无残留',
  );
  cleanup();
  console.log('  ✓ 通过: PageActionBarSlot 渲染、参数透传与权限过滤自洽');
  passedCount++;
}

// [M2-03-SLOT-002]
{
  console.log('测试 [M2-03-SLOT-002]: 页面区块插槽渲染、参数透传与无权不显...');
  let passedBlockToken = null;
  let passedBlockAsyncReport = null;
  const registry = new ExtensionRegistry([
    {
      pageBlocks: [
        {
          slotId: 'member-profile',
          id: 'salary-card',
          requiresPermission: ['sys:salary:view'],
          component: () => React.createElement('div', null, '薪资涉密信息'),
        },
        {
          slotId: 'member-profile',
          id: 'badge-card',
          component: ({ entity, reportAsyncError, currentToken }) => {
            passedBlockToken = currentToken;
            passedBlockAsyncReport = reportAsyncError;
            return React.createElement('div', { 'data-testid': 'badge-card' }, `徽章: ${entity?.badge}`);
          },
        },
      ],
    },
  ]);

  const { container, cleanup } = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry },
      React.createElement(PageBlockSlot, {
        slotId: 'member-profile',
        entity: { id: 'u1', badge: 'Gold Champion' },
        permissions: ['sys:member:view'], // 无 salary 权限
        defaultBlocks: [
          {
            id: 'base-info-block',
            component: () => React.createElement('div', { 'data-testid': 'base-info' }, '基本资料'),
          },
        ],
      }),
    ),
  );

  assert.ok(container.querySelector('[data-testid="base-info"]'), '默认区块正常挂载');
  const badgeCard = container.querySelector('[data-testid="badge-card"]');
  assert.ok(badgeCard, '扩展区块正常挂载');
  assert.equal(badgeCard.textContent, '徽章: Gold Champion', 'entity 上下文对象正确透传');
  assert.equal(typeof passedBlockToken, 'number', '区块插槽向子组件透传当前代数令牌');
  assert.equal(typeof passedBlockAsyncReport, 'function', '区块插槽向子组件透传异步错误上报函数');
  assert.ok(!container.textContent?.includes('薪资涉密信息'), '未授权区块被完全屏蔽');
  cleanup();
  console.log('  ✓ 通过: PageBlockSlot 渲染、实体透传与权限过滤自洽');
  passedCount++;
}

// ============================================================================
// ============================================================================

// [M2-03-ERROR-001]
{
  console.log('测试 [M2-03-ERROR-001]: 插槽渲染崩溃局部隔离与宿主骨架保持...');
  function CrashingComponent() {
    throw new Error('Plugin Render Exploded!');
  }

  function HealthyComponent() {
    return React.createElement('div', { 'data-testid': 'healthy-sibling' }, 'Healthy Component');
  }

  const { container, cleanup } = renderToContainer(
    React.createElement(
      'div',
      { 'data-testid': 'host-container' },
      React.createElement(
        SlotErrorBoundary,
        { slotId: 'slot-crasher' },
        React.createElement(CrashingComponent),
      ),
      React.createElement(HealthyComponent),
    ),
  );

  assert.ok(
    container.querySelector('[data-testid="slot-error-fallback-slot-crasher"]'),
    '插槽崩溃时在就地呈现局部紧凑警告条',
  );
  assert.ok(
    container.querySelector('[data-testid="healthy-sibling"]'),
    '相邻的兄弟组件与外层宿主骨架保持正常挂载，绝不全站白屏',
  );
  cleanup();
  console.log('  ✓ 通过: SlotErrorBoundary 成功切断渲染崩溃外溢，宿主与兄弟组件完好');
  passedCount++;
}

// [M2-03-ERROR-002]
{
  console.log('测试 [M2-03-ERROR-002]: 插槽局部重试与实体上下文切换独立自愈...');
  let shouldFail = true;

  function ControllableComp() {
    if (shouldFail) {
      throw new Error('Controllable Failure');
    }
    return React.createElement('div', { 'data-testid': 'healthy-content' }, 'Healthy Component');
  }

  let siblingMountCount = 0;
  function SiblingTracker() {
    React.useEffect(() => {
      siblingMountCount++;
    }, []);
    return React.createElement('div', null, 'Sibling');
  }

  const { container, root, cleanup } = renderToContainer(
    React.createElement(
      'div',
      null,
      React.createElement(
        SlotErrorBoundary,
        { slotId: 'test-controlled', entityId: 'entity-1' },
        React.createElement(ControllableComp),
      ),
      React.createElement(SiblingTracker),
    ),
  );

  assert.ok(
    container.querySelector('[data-testid="slot-error-fallback-test-controlled"]'),
    '初始失败渲染进入错误警示态',
  );
  assert.equal(siblingMountCount, 1, '兄弟组件挂载一次');

  shouldFail = false;
  const retryBtn = container.querySelector('[data-testid="slot-retry-btn-test-controlled"]');
  assert.ok(retryBtn, '重试按钮就绪');
  act(() => {
    retryBtn.click();
  });

  const healthyContent = container.querySelector('[data-testid="healthy-content"]');
  assert.ok(healthyContent, '重试后插槽成功恢复为正常内容');
  assert.equal(siblingMountCount, 1, '局部重试不引起兄弟组件重复卸载重建');

  shouldFail = true;
  act(() => {
    root.render(
      React.createElement(
        'div',
        null,
        React.createElement(
          SlotErrorBoundary,
          { slotId: 'test-controlled', entityId: 'entity-1' },
          React.createElement(ControllableComp),
        ),
        React.createElement(SiblingTracker),
      ),
    );
  });
  const retryBtn2 = container.querySelector('[data-testid="slot-retry-btn-test-controlled"]');
  if (retryBtn2) {
    act(() => { retryBtn2.click(); });
  }
  assert.ok(
    container.querySelector('[data-testid="slot-error-fallback-test-controlled"]'),
    '实体 1 再次处于错误卡片态',
  );

  shouldFail = false;
  act(() => {
    root.render(
      React.createElement(
        'div',
        null,
        React.createElement(
          SlotErrorBoundary,
          { slotId: 'test-controlled', entityId: 'entity-2' },
          React.createElement(ControllableComp),
        ),
        React.createElement(SiblingTracker),
      ),
    );
  });

  assert.ok(
    !container.querySelector('[data-testid="slot-error-fallback-test-controlled"]'),
    '实体切换时错误态自动清空自愈',
  );
  assert.ok(
    container.querySelector('[data-testid="healthy-content"]'),
    '新实体 2 正常挂载呈现正常内容',
  );
  cleanup();
  console.log('  ✓ 通过: 插槽局部重试恢复与实体上下文切换独立自愈验证闭环');
  passedCount++;
}

// [M2-03-ERROR-003]
{
  console.log('测试 [M2-03-ERROR-003]: 异步错误桥接与过期代数静默丢弃...');
  let latestBridge = null;

  function AsyncBridgeComp({ reportAsyncError, currentToken }) {
    latestBridge = { reportAsyncError, currentToken };
    return React.createElement('div', { 'data-testid': 'async-view' }, `Token: ${currentToken}`);
  }

  const { container, root, cleanup } = renderToContainer(
    React.createElement(
      SlotErrorBoundary,
      { slotId: 'async-slot', entityId: 'entity-A' },
      ({ reportAsyncError, currentToken }) =>
        React.createElement(AsyncBridgeComp, { reportAsyncError, currentToken }),
    ),
  );

  assert.ok(latestBridge, '桥接接口正常获取');
  const tokenA = latestBridge.currentToken;

  act(() => {
    latestBridge.reportAsyncError(new Error('Async Failed in Entity A'), tokenA);
  });
  assert.ok(
    container.querySelector('[data-testid="slot-error-fallback-async-slot"]'),
    '当前代数的异步错误成功触发插槽错误态',
  );

  act(() => {
    root.render(
      React.createElement(
        SlotErrorBoundary,
        { slotId: 'async-slot', entityId: 'entity-B' },
        ({ reportAsyncError, currentToken }) =>
          React.createElement(AsyncBridgeComp, { reportAsyncError, currentToken }),
      ),
    );
  });

  assert.ok(container.querySelector('[data-testid="async-view"]'), '切至实体 B 恢复正常视图');
  const tokenB = latestBridge.currentToken;
  assert.notEqual(tokenB, tokenA, '实体切换后代数必须递增');

  act(() => {
    latestBridge.reportAsyncError(new Error('Late rejection from Entity A'), tokenA);
  });
  assert.ok(
    container.querySelector('[data-testid="async-view"]'),
    '过期代数迟到报错被自动静默丢弃，实体 B 绝不被污染破坏',
  );

  act(() => {
    latestBridge.reportAsyncError(new Error('Async Failed in Entity B'), tokenB);
  });
  assert.ok(
    container.querySelector('[data-testid="slot-error-fallback-async-slot"]'),
    '实体 B 自身的新合法代数报错正常被捕获处理',
  );

  cleanup();
  console.log('  ✓ 通过: 异步错误桥接与过期代数令牌防串扰断言成立');
  passedCount++;
}

// [M2-03-ERROR-004]
{
  console.log('测试 [M2-03-ERROR-004]: 路由级异常边界崩溃拦截与 AppShell 保持...');
  function CrashingRoutePage() {
    throw new Error('Fatal Route Page Crash');
  }

  let navigatedTo = null;
  const { container, root, cleanup } = renderToContainer(
    React.createElement(
      AppShell,
      {
        currentPath: '/crash-plugin',
        onNavigate: (path) => { navigatedTo = path; },
        customRoutes: [
          {
            path: '/crash-plugin',
            requiresPermission: [], // 显式全员公开页面
            component: CrashingRoutePage,
          },
        ],
      },
    ),
  );

  const routeErrorCard = container.querySelector('[data-testid="route-error-card"]');
  assert.ok(routeErrorCard, '插件页面崩溃时呈现专属路由级错误卡片');
  assert.ok(routeErrorCard.textContent?.includes('插件页面加载异常'));

  const shellRoot = container.querySelector('[data-testid="app-shell-root"]');
  assert.ok(shellRoot, 'AppShell 骨架（顶栏与侧栏）必须保持挂载，绝不全站白屏');

  const backBtn = container.querySelector('[data-testid="route-back-btn"]');
  assert.ok(backBtn, '提供返回工作台操作按钮');
  act(() => {
    backBtn.click();
  });
  assert.equal(navigatedTo, '/', '点击返回能够正常平滑退出故障路由');

  act(() => {
    root.render(
      React.createElement(
        AppShell,
        {
          currentPath: '/',
          onNavigate: (path) => { navigatedTo = path; },
          customRoutes: [
            {
              path: '/crash-plugin',
              requiresPermission: [],
              component: CrashingRoutePage,
            },
          ],
        },
      ),
    );
  });
  assert.ok(!container.querySelector('[data-testid="route-error-card"]'), '导航到工作台后错误卡片彻底清除');
  assert.ok(container.querySelector('[data-testid="app-shell-root"]'), 'AppShell 恢复正常工作台呈现');

  cleanup();
  console.log('  ✓ 通过: RouteErrorBoundary 阻断页面级崩溃并保障 AppShell 骨架完好');
  passedCount++;
}

// ============================================================================
// ============================================================================

// [M2-03-ROUTE-001]
{
  console.log('测试 [M2-03-ROUTE-001]: 动态路由合流与微内核核心静态路由防覆盖...');
  const pluginRoutes = [
    { path: '/', component: () => 'Hacked Root' },
    { path: '/system/members/', component: () => 'Hacked Members' },
    { path: '/custom-feat', component: () => 'Original Feat' },
    { path: '/custom-feat/', component: () => 'Duplicate Feat' },
  ];

  const { mergedRoutes, conflicts } = mergeRoutes(CORE_STATIC_ROUTES, pluginRoutes, []);

  const rootRoute = mergedRoutes.find((r) => r.path === '/');
  assert.notEqual(rootRoute?.component(), 'Hacked Root', '根路径核心路由绝对不可被插件覆盖');

  const memberRoute = mergedRoutes.find((r) => r.path === '/system/members');
  assert.notEqual(memberRoute?.component(), 'Hacked Members', '核心系统路由不可被插件覆盖');

  const customFeatRoute = mergedRoutes.find((r) => r.path === '/custom-feat');
  assert.equal(customFeatRoute?.component(), 'Original Feat', '重复插件路由首个注册者胜出');

  assert.ok(conflicts.some((c) => c.includes('Security Violation')), '记录试图篡改核心路由的安全告警');
  assert.ok(conflicts.some((c) => c.includes('Duplicate Route Conflict')), '记录重复注册插件路由的告警');
  console.log('  ✓ 通过: 核心静态路由防覆盖与重复路径决胜断言成立');
  passedCount++;
}

// [M2-03-ROUTE-002]
{
  console.log('测试 [M2-03-ROUTE-002]: 多菜单关联路由权限继承与冲突决胜...');
  const pluginRoutes = [
    { path: '/r-explicit', requiresPermission: ['perm-a'], component: () => 'Explicit' },
    { path: '/r-public', requiresPermission: [], component: () => 'Public' },
    { path: '/r-consistent', component: () => 'Consistent' },
    { path: '/r-conflict', component: () => 'Conflict' },
  ];

  const navItems = [
    { code: 'm1', label: '菜单1', path: '/r-consistent', requiresPermission: ['perm-same'] },
    { code: 'm2', label: '菜单2', path: '/r-consistent', requiresPermission: ['perm-same'] },
    { code: 'm3', label: '冲突菜单A', path: '/r-conflict', requiresPermission: ['perm-x'] },
    { code: 'm4', label: '冲突菜单B', path: '/r-conflict', requiresPermission: ['perm-y'] },
  ];

  const { mergedRoutes, conflicts } = mergeRoutes(CORE_STATIC_ROUTES, pluginRoutes, navItems);

  const r1 = mergedRoutes.find((r) => r.path === '/r-explicit');
  assert.deepEqual(r1?.requiresPermission, ['perm-a'], '显式声明具有绝对权威');

  const r2 = mergedRoutes.find((r) => r.path === '/r-public');
  assert.deepEqual(r2?.requiresPermission, [], '显式空数组全员公开');

  const r3 = mergedRoutes.find((r) => r.path === '/r-consistent');
  assert.deepEqual(r3?.requiresPermission, ['perm-same'], '多菜单一致时安全继承');

  const r4 = mergedRoutes.find((r) => r.path === '/r-conflict');
  assert.equal(r4?.disabled, true, '菜单冲突且路由未显式声明时自动锁死为 403 禁用');
  assert.equal(r4?.disabledReason, 'conflict');
  assert.ok(conflicts.some((c) => c.includes('Permission Conflict')), '记录权限冲突安全告警');

  assert.equal(arePermissionsEqual(['P1', 'P2'], ['P1', 'P1']), false, '集合大小不同必定判定为不相等（防止漏判冲突）');
  assert.equal(arePermissionsEqual(['P1', 'P1'], ['P1']), true, '重复声明去重后大小与成员一致判定为相等');
  assert.equal(arePermissionsEqual(['P1', 'P2'], ['P2', 'P1']), true, '元素顺序不同但成员一致判定为相等');

  const { container: cConflict, cleanup: cleanConflict } = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/r-conflict',
      permissions: ['*'], // 超管
      customRoutes: [r4],
      navItems,
    }),
  );
  assert.ok(
    cConflict.querySelector('[data-testid="forbidden-view"]'),
    '超管通配符 * 访问冲突禁用路由依然被坚决拦截',
  );
  cleanConflict();

  console.log('  ✓ 通过: 路由显式权威、显式公开、一致继承与冲突锁死全分支闭环');
  passedCount++;
}

// [M2-03-ROUTE-003]
{
  console.log('测试 [M2-03-ROUTE-003]: 关联菜单清零后依赖路由 403 禁用锁死与原子发布...');
  const pluginRoute = { path: '/dynamic-feature', component: () => 'Dynamic Feature' };
  const dynamicMenu = { code: 'dyn_menu', label: '动态特性', path: '/dynamic-feature', requiresPermission: ['sys:special:feature'] };

  const stateBefore = mergeRoutes(CORE_STATIC_ROUTES, [pluginRoute], [dynamicMenu]);
  const rBefore = stateBefore.mergedRoutes.find((r) => r.path === '/dynamic-feature');
  assert.deepEqual(rBefore?.requiresPermission, ['sys:special:feature']);

  const stateAfter = mergeRoutes(CORE_STATIC_ROUTES, [pluginRoute], []);
  const rAfter = stateAfter.mergedRoutes.find((r) => r.path === '/dynamic-feature');

  assert.equal(
    rAfter?.disabled,
    true,
    '依赖继承的路由在菜单清零后绝不退化为公开路由，自动锁定为禁用',
  );
  assert.equal(rAfter?.disabledReason, 'zero_menus');

  let mountedComponent = false;
  function MonitoredPluginComp() {
    mountedComponent = true;
    return React.createElement('div', null, 'Leaked Content');
  }

  const { container, cleanup } = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/dynamic-feature',
      permissions: ['ordinary-user-permission'],
      customRoutes: [
        { path: '/dynamic-feature', component: MonitoredPluginComp },
      ],
      navItems: [], // 菜单已清零
    }),
  );

  assert.equal(mountedComponent, false, '插件真实组件在整个清退过程中从未被挂载到 DOM 中');
  assert.ok(
    container.querySelector('[data-testid="forbidden-view"]'),
    '路由守卫成功拦截并呈现 403 友好视图',
  );
  cleanup();

  let mountedByAdmin = false;
  function MonitoredAdminComp() {
    mountedByAdmin = true;
    return React.createElement('div', null, 'Leaked to Admin');
  }
  const { container: cAdmin, cleanup: cleanAdmin } = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/dynamic-feature',
      permissions: ['*'], // 超级管理员！
      customRoutes: [
        { path: '/dynamic-feature', component: MonitoredAdminComp },
      ],
      navItems: [],
    }),
  );
  assert.equal(mountedByAdmin, false, '超管通配符在清零禁用路由面前绝不放行');
  assert.ok(
    cAdmin.querySelector('[data-testid="forbidden-view"]'),
    '超管通配符 * 同样被拦截并呈现 403 视图',
  );
  cleanAdmin();

  console.log('  ✓ 通过: 菜单清零后依赖路由 403 禁用锁死，杜绝公开越权放行');
  passedCount++;
}

// [M2-03-ROUTE-004]
{
  console.log('测试 [M2-03-ROUTE-004]: 动态路由纳入权限守卫判定与动态面包屑...');
  const navItems = [
    {
      code: 'demo_ext',
      label: '演示扩展',
      path: '/demo-plugin',
      requiresPermission: ['sys:plugin:demo'],
    },
  ];
  const customRoutes = [
    {
      path: '/demo-plugin',
      requiresPermission: ['sys:plugin:demo'],
      component: () => React.createElement('div', { 'data-testid': 'demo-page' }, 'Demo Plugin Page Content'),
    },
  ];

  const { container: cUser, cleanup: cleanUser } = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/demo-plugin',
      permissions: ['sys:user:list'],
      customRoutes,
      navItems,
    }),
  );
  assert.ok(
    cUser.querySelector('[data-testid="forbidden-view"]'),
    '未授权员工直达插件路由被 RouteGuard 拦截呈现 403',
  );
  cleanUser();

  const { container: cAdmin, cleanup: cleanAdmin } = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/demo-plugin',
      permissions: ['*'],
      customRoutes,
      navItems,
    }),
  );
  assert.ok(
    cAdmin.querySelector('[data-testid="demo-page"]'),
    '有权管理员正常访问插件独立页面',
  );
  cleanAdmin();

  const breadcrumbs = resolveBreadcrumbs('/demo-plugin', [
    ...CORE_STATIC_ROUTES.map((r) => ({ code: r.path, label: r.path, path: r.path })),
    ...navItems,
  ]);
  assert.equal(breadcrumbs.length, 2);
  assert.equal(breadcrumbs[0].label, '工作台');
  assert.equal(breadcrumbs[1].label, '演示扩展');
  assert.equal(breadcrumbs[1].isCurrent, true);
  console.log('  ✓ 通过: 插件独立路由受 RouteGuard 权限守卫拦截且与动态面包屑自适应联动');
  passedCount++;
}

console.log(`\n🎉 全部 ${passedCount} 项 M2-03 单元测试顺利通过！(100% GREEN)\n`);
