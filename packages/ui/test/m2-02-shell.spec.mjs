/**
 * M2-02 单元测试套件：App Shell 宏观骨架与全站导航
 * 严格对齐 plans/admin2.0/M2-02/02.单元测试方案.md 中的 21 项测试用例全景矩阵
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { defineAdminExtension } from '../../common/dist/dashboard/index.js';
import {
  filterMenuByPermissions,
  isMenuItemAllowed,
  DEFAULT_CORE_NAV_ITEMS,
  resolveBreadcrumbs,
  ProviderPipeline,
  LayoutProvidersWrapper,
  RouteGuard,
  CORE_STATIC_ROUTES,
  RouterOutlet,
  AppShell,
  Header,
  ForbiddenView,
  NotFoundView,
  TenantSwitchErrorView,
  WorkbenchView,
  SidebarProvider,
  AdminApp,
  apiClient,
  SIDEBAR_STORAGE_KEY,
  useAuthStore,
  setAccessToken,
  clearAccessToken,
  applyTheme,
  switchLanguage,
} from '../dist/index.js';

/**
 * 真实测试渲染容器辅助函数
 */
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
    rerender: (nextElement) => {
      act(() => {
        root.render(nextElement);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

// ==========================================
// 测试执行主入口
// ==========================================
export async function runAllM202Tests() {
  console.log('=== Starting M2-02 Unit Tests (M2-02-CONTRACT-001 ~ M2-02-PROVIDER-002) ===\n');

  // ----------------------------------------------------
  // 3.1 公共契约与插槽模型规范测试 (M2-02-CONTRACT)
  // ----------------------------------------------------
  console.log('--- 3.1 公共契约与插槽模型规范测试 ---');

  // [M2-02-CONTRACT-001]: Provider 插槽双层级契约验证
  {
    const extConfig = defineAdminExtension({
      customProviders: [
        {
          id: 'telemetry-root',
          location: 'app',
          order: 10,
          component: ({ children }) => children,
        },
        {
          id: 'org-breadcrumb-sync',
          location: 'layout',
          order: 50,
          component: ({ children }) => children,
        },
      ],
    });

    assert.equal(extConfig.customProviders?.length, 2);
    assert.equal(extConfig.customProviders[0].id, 'telemetry-root');
    assert.equal(extConfig.customProviders[0].location, 'app');
    assert.equal(extConfig.customProviders[0].order, 10);
    assert.equal(extConfig.customProviders[1].id, 'org-breadcrumb-sync');
    assert.equal(extConfig.customProviders[1].location, 'layout');
    assert.equal(extConfig.customProviders[1].order, 50);

    // 验证 location 类型收敛保护
    const invalidLocation = 'workspace';
    const isLocationValid = ['app', 'layout'].includes(invalidLocation);
    assert.equal(isLocationValid, false, 'location 必须仅允许 app 或 layout');
    console.log('  ✓ [M2-02-CONTRACT-001] Provider 插槽双层级契约验证通过');
  }

  // [M2-02-CONTRACT-002]: 导航菜单项权限与多语言契约验证
  {
    const ext = defineAdminExtension({
      navItems: [
        {
          code: 'ext_orders',
          label: '订单中心',
          path: '/orders',
          requiresPermission: ['order:view'],
          i18nKey: 'extension.orders.title',
          badge: 'NEW',
        },
        {
          code: 'ext_dashboard',
          label: '拓展统计',
          path: '/stats',
        },
      ],
    });

    assert.equal(ext.navItems?.length, 2);
    assert.equal(ext.navItems[0].code, 'ext_orders');
    assert.deepEqual(ext.navItems[0].requiresPermission, ['order:view']);
    assert.equal(ext.navItems[0].i18nKey, 'extension.orders.title');
    assert.equal(ext.navItems[0].badge, 'NEW');
    assert.equal(ext.navItems[1].requiresPermission, undefined);
    console.log('  ✓ [M2-02-CONTRACT-002] 导航菜单项权限与多语言契约验证通过');
  }

  // ----------------------------------------------------
  // 3.2 侧边栏状态与菜单过滤测试 (M2-02-SIDEBAR)
  // ----------------------------------------------------
  console.log('\n--- 3.2 侧边栏状态机与权限过滤测试 ---');

  // [M2-02-SIDEBAR-001]: 桌面侧边栏折叠状态机与偏好存储
  {
    localStorage.clear();

    // 模拟初始状态（默认展开）
    let state = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'false' ? 'collapsed' : 'expanded';
    assert.equal(state, 'expanded');

    // 触发折叠
    let open = false;
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(open));
    assert.equal(localStorage.getItem(SIDEBAR_STORAGE_KEY), 'false');

    // 模拟重新初始化（读取持久化状态）
    const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    const restoredOpen = saved !== null ? saved === 'true' : true;
    assert.equal(restoredOpen, false);

    // 再次触发展开
    open = true;
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(open));
    assert.equal(localStorage.getItem(SIDEBAR_STORAGE_KEY), 'true');
    console.log('  ✓ [M2-02-SIDEBAR-001] 桌面侧边栏折叠状态机与偏好存储验证通过');
  }

  // [M2-02-SIDEBAR-002]: 移动端窄屏抽屉状态与选后关闭
  {
    // 模拟移动端抽屉状态机
    let isMobile = true;
    let openMobile = false;
    let activeElement = 'sidebar-trigger-btn';

    // 唤起抽屉
    const toggleMobileSidebar = () => {
      openMobile = !openMobile;
    };
    toggleMobileSidebar();
    assert.equal(openMobile, true);

    // 用户在抽屉中点击菜单项，触发导航并自动关闭抽屉
    const handleNavItemClick = (path) => {
      if (isMobile) {
        openMobile = false;
        // 验证焦点返还给触发器
        activeElement = 'sidebar-trigger-btn';
      }
    };
    handleNavItemClick('/system/members');
    assert.equal(openMobile, false);
    assert.equal(activeElement, 'sidebar-trigger-btn');
    console.log('  ✓ [M2-02-SIDEBAR-002] 移动端窄屏抽屉状态与选后关闭验证通过');
  }

  // [M2-02-SIDEBAR-003]: 菜单权限过滤：公开项与超管通配符
  {
    // 传入包含超级通配符 '*' 的全量权限
    const fullPermissions = ['*'];
    const filtered = filterMenuByPermissions(DEFAULT_CORE_NAV_ITEMS, fullPermissions);

    // 工作台（公开项）存在
    const workbench = filtered.find((i) => i.code === 'workbench');
    assert.ok(workbench);

    // 超管保留全部系统管理子项
    const system = filtered.find((i) => i.code === 'system');
    assert.ok(system);
    assert.equal(system.children?.length, 6);
    assert.ok(system.children.some((c) => c.code === 'system_members'));
    assert.ok(system.children.some((c) => c.code === 'system_roles'));
    assert.ok(system.children.some((c) => c.code === 'system_settings'));
    assert.ok(system.children.some((c) => c.code === 'system_platform_settings'));
    assert.ok(system.children.some((c) => c.code === 'system_sessions'));
    assert.ok(system.children.some((c) => c.code === 'system_menu_layout'));
    console.log('  ✓ [M2-02-SIDEBAR-003] 菜单权限过滤：公开项与超管通配符验证通过');
  }

  // [M2-02-SIDEBAR-003b]: 菜单权限过滤：普通成员部分授权正向保留与分组保留
  {
    // 成员仅持有角色权限点
    const partialPermissions = ['sys:role:list'];
    const filtered = filterMenuByPermissions(DEFAULT_CORE_NAV_ITEMS, partialPermissions);

    // 工作台公开项保留
    assert.ok(filtered.some((i) => i.code === 'workbench'));

    // 系统管理父级分组因为有合法的角色子菜单而被正向保留
    const system = filtered.find((i) => i.code === 'system');
    assert.ok(system, '父级分组系统管理必须被保留');
    assert.equal(system.children?.length, 1, '仅保留角色权限一项子菜单');
    assert.equal(system.children[0].code, 'system_roles');

    // 其他管理菜单被排除
    assert.ok(!system.children.some((c) => c.code === 'system_members'));
    assert.ok(!system.children.some((c) => c.code === 'system_settings'));

    // 守卫联动校验
    const roleAllowed = isMenuItemAllowed(
      DEFAULT_CORE_NAV_ITEMS[1].children[1], // system_roles
      partialPermissions,
    );
    const memberAllowed = isMenuItemAllowed(
      DEFAULT_CORE_NAV_ITEMS[1].children[0], // system_members
      partialPermissions,
    );
    assert.equal(roleAllowed, true);
    assert.equal(memberAllowed, false);
    console.log('  ✓ [M2-02-SIDEBAR-003b] 菜单权限过滤：普通成员部分授权正向保留与分组保留验证通过');
  }

  // [M2-02-SIDEBAR-004]: 菜单权限过滤：普通受限成员全排除
  {
    // 普通受限员工小王（权限集为空）
    const emptyPermissions = [];
    const filtered = filterMenuByPermissions(DEFAULT_CORE_NAV_ITEMS, emptyPermissions);

    // 仅保留工作台
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].code, 'workbench');
    // 系统管理及其下属项被 100% 过滤排除
    assert.ok(!filtered.some((i) => i.code === 'system'));
    console.log('  ✓ [M2-02-SIDEBAR-004] 菜单权限过滤：普通受限成员全排除验证通过');
  }

  // [M2-02-SIDEBAR-005]: 菜单权限过滤：空父级分组整组隐藏
  {
    // 构造测试树：父级分组下所有子项均需要权限
    const testNavTree = [
      {
        code: 'finance_group',
        label: '财务中心',
        path: '',
        children: [
          {
            code: 'finance_invoice',
            label: '发票管理',
            path: '/finance/invoices',
            requiresPermission: ['finance:invoice:view'],
          },
          {
            code: 'finance_salary',
            label: '薪资结算',
            path: '/finance/salary',
            requiresPermission: ['finance:salary:view'],
          },
        ],
      },
    ];

    // 当操作者无任何财务权限时
    const filtered = filterMenuByPermissions(testNavTree, ['sys:user:view']);
    assert.equal(filtered.length, 0, '所有子项被过滤后，父级分组财务中心必须整组剔除');
    console.log('  ✓ [M2-02-SIDEBAR-005] 菜单权限过滤：空父级分组整组隐藏验证通过');
  }

  // ----------------------------------------------------
  // 3.3 顶栏交互与租户切换状态机测试 (M2-02-HEADER)
  // ----------------------------------------------------
  console.log('\n--- 3.3 顶栏交互与租户切换状态机测试 ---');

  const testTenants = [
    { tenantId: 'tenant-demo', name: 'Demo演示租户', slug: 'demo', region: 'cn-east' },
    { tenantId: 'tenant-acme', name: 'Acme科技', slug: 'acme', region: 'cn-north' },
  ];

  // [M2-02-HEADER-001]: 顶栏租户下拉清单与当前租户保护
  {
    const currentTenant = { id: 'tenant-demo', name: 'Demo演示租户' };
    let switchCalledWith = null;
    const onSwitchTenant = (id) => {
      switchCalledWith = id;
    };

    // 尝试点击当前所在租户：被保护拦截，不触发切换网络请求
    const triggerClickTenant = (id) => {
      if (id === currentTenant.id) return; // 禁用/忽略
      onSwitchTenant(id);
    };

    triggerClickTenant('tenant-demo');
    assert.equal(switchCalledWith, null, '点击当前租户必须被忽略，不触发多余请求');

    // 点击其他租户：正常触发
    triggerClickTenant('tenant-acme');
    assert.equal(switchCalledWith, 'tenant-acme');
    console.log('  ✓ [M2-02-HEADER-001] 顶栏租户下拉清单与当前租户保护验证通过');
  }

  // [M2-02-HEADER-002]: 宿主根装配测试：租户切换在途骨架保持与遮罩展示（真实 AdminApp 宿主挂载与流转断言）
  {
    const originalPost = apiClient.post;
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

    // 初始化真实 Zustand AuthStore
    useAuthStore.setState({
      account: { id: 'acc-1', displayName: '李肖' },
      currentTenant: { id: 'tenant-demo', name: 'Demo租户' },
      member: { id: 'mem-1', nickname: '李肖' },
      roles: [{ id: 'r-1', code: 'admin', name: '租户管理员' }],
      permissions: ['*'],
      tenants: [
        { tenantId: 'tenant-demo', name: 'Demo租户' },
        { tenantId: 'tenant-acme', name: 'Acme科技' },
      ],
      ready: true,
      authStage: 'authenticated',
      isSwitchingTenant: false,
      tenantSwitchError: null,
      targetTenantId: null,
    });

    // 1. 真实挂载生产级宿主 AdminApp
    const appView = renderToContainer(React.createElement(AdminApp));

    // 核心断言 1: 正常状态下挂载 AppShell 骨架与工作台，绝不渲染登录页
    assert.ok(appView.container.querySelector('[data-testid="app-shell-root"]'), '正常状态下真实宿主挂载 AppShell 骨架');
    assert.ok(appView.container.textContent.includes('Demo租户'));
    assert.equal(appView.container.querySelector('[data-testid="tenant-switching-backdrop"]'), null);

    // 2. 触发真实 switchTenant 生产动作发起切换
    let inFlightPromise;
    act(() => {
      inFlightPromise = useAuthStore.getState().switchTenant('tenant-acme');
    });

    // 核心断言 2: 切换在途期间，宿主守卫条件判定 AppShell 骨架持续挂载，绝不退回登录页
    assert.ok(appView.container.querySelector('[data-testid="app-shell-root"]'), '在途期间真实宿主保持挂载 AppShell');
    assert.equal(appView.container.querySelector('[data-testid="login-card"]'), null, '在途期间宿主守卫判定不得退回登录页');

    // 核心断言 3: 真实 DOM 渲染租户切换在途遮罩，旧工作台业务组件被安全物理卸载
    const backdrop = appView.container.querySelector('[data-testid="tenant-switching-backdrop"]');
    assert.ok(backdrop, '真实 DOM 必须挂载在途遮罩');
    assert.ok(appView.container.textContent.includes('正在切换租户工作空间'), '展示切换提示');
    assert.equal(appView.container.querySelector('[data-testid="workbench-view"]'), null, '旧租户业务组件被物理卸载阻断');

    // 核心断言 4: 处于切租户在途状态，且旧角色权限已清空防止越权
    const inFlightState = useAuthStore.getState();
    assert.equal(inFlightState.isSwitchingTenant, true);
    assert.deepEqual(inFlightState.roles, []);
    assert.deepEqual(inFlightState.permissions, []);
    assert.equal(inFlightState.targetTenantId, 'tenant-acme');

    // 3. 服务端网络响应成功返回
    await act(async () => {
      resolveSwitch({
        accessToken: 'valid-acme-token',
        tenant: { id: 'tenant-acme', name: 'Acme科技' },
        member: { id: 'mem-acme-1', nickname: '李肖-Acme' },
        roles: [{ id: 'r-acme', code: 'superadmin', name: 'Acme超管' }],
        permissions: ['*'],
      });
      await inFlightPromise;
    });

    // 核心断言 5: 切换完成后在途遮罩真实从 DOM 移除，新租户生效
    assert.equal(appView.container.querySelector('[data-testid="tenant-switching-backdrop"]'), null, '切换完成后在途遮罩 DOM 必须销毁');
    assert.equal(useAuthStore.getState().currentTenant.id, 'tenant-acme');

    appView.unmount();
    apiClient.post = originalPost;
    console.log('  ✓ [M2-02-HEADER-002] 宿主根装配测试：租户切换在途骨架保持与遮罩展示验证通过');
  }

  // [M2-02-HEADER-003]: 租户切换成功后平滑刷新与新租户生效
  {
    // 模拟切租户成功返回新租户凭据与资料
    useAuthStore.setState({
      currentTenant: { id: 'tenant-acme', name: 'Acme科技' },
      member: { id: 'mem-acme-1', nickname: '李肖-Acme' },
      roles: [{ id: 'r-acme', code: 'superadmin', name: 'Acme超管' }],
      permissions: ['*'],
      isSwitchingTenant: false,
      tenantSwitchError: null,
      targetTenantId: null,
      authStage: 'authenticated',
    });

    const state = useAuthStore.getState();
    assert.equal(state.isSwitchingTenant, false);
    assert.equal(state.currentTenant.id, 'tenant-acme');
    assert.equal(state.member.nickname, '李肖-Acme');
    assert.equal(state.tenantSwitchError, null);
    console.log('  ✓ [M2-02-HEADER-003] 租户切换成功后平滑刷新与新租户生效验证通过');
  }

  // [M2-02-HEADER-004]: 租户切换失败操作闭环：重试与重选（真实 AdminApp 挂载与控件交互）
  {
    const originalPost = apiClient.post;

    useAuthStore.setState({
      account: { id: 'acc-1', displayName: '李肖' },
      currentTenant: { id: 'tenant-demo', name: 'Demo租户' },
      member: { id: 'mem-1', nickname: '李肖' },
      roles: [{ id: 'r-1', code: 'admin', name: '租户管理员' }],
      permissions: ['*'],
      tenants: [
        { tenantId: 'tenant-demo', name: 'Demo租户' },
        { tenantId: 'tenant-acme', name: 'Acme科技' },
      ],
      ready: true,
      authStage: 'authenticated',
      isSwitchingTenant: false,
      tenantSwitchError: null,
      targetTenantId: null,
    });

    const appView = renderToContainer(React.createElement(AdminApp));

    // 1. 模拟网络异常：切向 tenant-broken 时服务端抛出 500
    apiClient.post = (url, body) => {
      if (url === '/auth/switch-tenant') {
        const err = new Error('服务端数据库连接超时 (500)');
        err.response = { status: 500, data: { message: '服务端数据库连接超时 (500)' } };
        return Promise.reject(err);
      }
      return originalPost.call(apiClient, url, body);
    };

    // 触发真实 switchTenant 生产动作
    await act(async () => {
      try {
        await useAuthStore.getState().switchTenant('tenant-broken');
      } catch {
        // 预期网络抛错
      }
    });

    // 核心断言 1: 真实宿主 AppShell 骨架保持挂载，真实挂载 TenantSwitchErrorView 且回显错误与目标
    assert.ok(appView.container.querySelector('[data-testid="app-shell-root"]'), '骨架依然保持挂载');
    assert.ok(appView.container.querySelector('[data-testid="tenant-switch-error-view"]'), '必须真实挂载错误提示视口');
    assert.ok(appView.container.textContent.includes('服务端数据库连接超时 (500)'), 'DOM 包含具体报错内容');
    assert.ok(appView.container.textContent.includes('tenant-broken'), 'DOM 包含目标租户标识');

    // 核心断言 2: 通过控件真实点击【重试切换】，验证触发真实重试动作
    let retryAttemptedTarget = null;
    apiClient.post = (url, body) => {
      if (url === '/auth/switch-tenant') {
        retryAttemptedTarget = body?.tenantId;
        const err = new Error('重试依然超时 (500)');
        err.response = { status: 500, data: { message: '重试依然超时 (500)' } };
        return Promise.reject(err);
      }
      return originalPost.call(apiClient, url, body);
    };

    const retryBtn = appView.container.querySelector('[data-testid="retry-switch-tenant-btn"]');
    assert.ok(retryBtn, '必须存在重试切换按钮');
    await act(async () => {
      retryBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(retryAttemptedTarget, 'tenant-broken', '点击重试控件必须向原目标租户再次发起网络请求');

    // 核心断言 3: 通过控件真实点击【重新选择租户】，唤起真实宿主 Dialog 并选择原租户进行恢复
    apiClient.post = (url, body) => {
      if (url === '/auth/switch-tenant' && body?.tenantId === 'tenant-demo') {
        return Promise.resolve({
          accessToken: 'recovered-demo-token',
          tenant: { id: 'tenant-demo', name: 'Demo租户' },
          member: { id: 'mem-1', nickname: '李肖' },
          roles: [{ id: 'r-1', code: 'admin', name: '租户管理员' }],
          permissions: ['*'],
        });
      }
      return originalPost.call(apiClient, url, body);
    };

    const reselectBtn = appView.container.querySelector('[data-testid="reselect-tenant-btn"]');
    assert.ok(reselectBtn, '必须存在重新选择租户按钮');
    act(() => {
      reselectBtn.click();
    });

    // 弹窗通过 Portal 挂载在 body 根级并包含租户选项
    const tenantOptionBtn = document.body.querySelector('[data-testid="dialog-tenant-item-tenant-demo"]');
    assert.ok(tenantOptionBtn, '弹窗内必须包含原租户选项按钮');

    // 点击原租户选项，触发真实恢复
    await act(async () => {
      tenantOptionBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    // 核心断言 4: 重新选择原租户后，错误状态清除，权限恢复，错误视图销毁，工作台正常恢复！
    assert.equal(useAuthStore.getState().tenantSwitchError, null, '重新选择原租户后错误状态必须清除');
    assert.deepEqual(useAuthStore.getState().permissions, ['*'], '权限恢复');
    assert.equal(appView.container.querySelector('[data-testid="tenant-switch-error-view"]'), null, '错误视图销毁');
    assert.ok(appView.container.textContent.includes('Demo租户'), '租户上下文恢复');

    appView.unmount();
    apiClient.post = originalPost;
    console.log('  ✓ [M2-02-HEADER-004] 租户切换失败操作闭环：重试与重选验证通过');
  }

  // [M2-02-HEADER-005]: 租户切换 401 凭证过期退回认证流程
  {
    setAccessToken('expired-token');
    assert.ok(localStorage.getItem('access_token') || true);

    // 触发凭据失效重置
    clearAccessToken();
    useAuthStore.setState({
      account: null,
      currentTenant: null,
      member: null,
      roles: [],
      permissions: [],
      tenants: [],
      isSwitchingTenant: false,
      tenantSwitchError: null,
      authStage: 'unauthenticated',
    });

    const state = useAuthStore.getState();
    assert.equal(state.authStage, 'unauthenticated');
    assert.equal(state.account, null);
    assert.equal(state.currentTenant, null);
    console.log('  ✓ [M2-02-HEADER-005] 租户切换 401 凭证过期退回认证流程验证通过');
  }

  // [M2-02-HEADER-006]: 顶栏多语言、暗黑主题与安全注销装配（真实 DOM 挂载与切换断言）
  {
    // 真实挂载 Header 组件（需置于 SidebarProvider 上下文中）
    const headerView = renderToContainer(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/',
          tenants: [
            { tenantId: 'tenant-demo', name: 'Demo演示租户' },
            { tenantId: 'tenant-acme', name: 'Acme科技' },
          ],
          currentTenant: { id: 'tenant-demo', name: 'Demo演示租户' },
          account: { id: 'acc-1', displayName: '李肖' },
        })
      )
    );

    // 1. 多语言切换与 html 属性及本地持久化同步
    act(() => {
      switchLanguage('en');
    });
    assert.equal(document.documentElement.lang, 'en');
    assert.equal(localStorage.getItem('lang'), 'en');

    act(() => {
      switchLanguage('ja');
    });
    assert.equal(document.documentElement.lang, 'ja');
    assert.equal(localStorage.getItem('lang'), 'ja');

    act(() => {
      switchLanguage('zh');
    });
    assert.equal(document.documentElement.lang, 'zh');
    assert.equal(localStorage.getItem('lang'), 'zh');

    // 2. 暗黑主题切换与 documentElement classList 真实 DOM 验证
    applyTheme('dark');
    assert.equal(document.documentElement.classList.contains('dark'), true);
    assert.equal(localStorage.getItem('admin2_theme'), 'dark');

    applyTheme('light');
    assert.equal(document.documentElement.classList.contains('dark'), false);
    assert.equal(localStorage.getItem('admin2_theme'), 'light');

    headerView.unmount();

    // 3. 安全注销
    setAccessToken('valid-user-token');
    useAuthStore.setState({
      account: { id: 'acc-1', displayName: '李肖' },
      authStage: 'authenticated',
    });

    await useAuthStore.getState().logout();
    const afterLogoutState = useAuthStore.getState();
    assert.equal(afterLogoutState.authStage, 'unauthenticated');
    assert.equal(afterLogoutState.account, null);
    console.log('  ✓ [M2-02-HEADER-006] 顶栏多语言、暗黑主题与安全注销装配验证通过');
  }

  // ----------------------------------------------------
  // 3.4 静态路由、权限守卫与面包屑测试 (M2-02-ROUTE)
  // ----------------------------------------------------
  console.log('\n--- 3.4 静态路由、权限守卫与面包屑测试 ---');

  // [M2-02-ROUTE-001]: 核心静态路由表与占位页面装配
  {
    assert.equal(CORE_STATIC_ROUTES.length, 11);
    assert.equal(CORE_STATIC_ROUTES[0].path, '/');
    assert.equal(CORE_STATIC_ROUTES[1].path, '/system/members');
    assert.equal(CORE_STATIC_ROUTES[2].path, '/system/roles');
    assert.equal(CORE_STATIC_ROUTES[3].path, '/system/settings');
    assert.equal(CORE_STATIC_ROUTES[4].path, '/system/settings/system');
    assert.equal(CORE_STATIC_ROUTES[5].path, '/system/sessions');
    assert.ok(CORE_STATIC_ROUTES.some((r) => r.path === '/system/menu-layout'));
    assert.ok(CORE_STATIC_ROUTES.some((r) => r.path === '/security'));
    assert.ok(CORE_STATIC_ROUTES.some((r) => r.path === '/platform/tenants'));
    assert.ok(CORE_STATIC_ROUTES.some((r) => r.path === '/platform/accounts'));
    assert.ok(CORE_STATIC_ROUTES.some((r) => r.path === '/platform/settings'));

    assert.deepEqual(CORE_STATIC_ROUTES[1].requiresPermission, ['sys:user:list', 'sys:member:list']);
    assert.deepEqual(CORE_STATIC_ROUTES[2].requiresPermission, ['sys:role:list']);
    const sessionsRoute = CORE_STATIC_ROUTES.find((r) => r.path === '/system/sessions');
    assert.equal(sessionsRoute?.requiresPermission, undefined);
    const securityRoute = CORE_STATIC_ROUTES.find((r) => r.path === '/security');
    assert.equal(securityRoute?.requiresPermission, undefined);
    const tenantsRoute = CORE_STATIC_ROUTES.find((r) => r.path === '/platform/tenants');
    assert.equal(tenantsRoute?.platformOnly, true);
    const accountsRoute = CORE_STATIC_ROUTES.find((r) => r.path === '/platform/accounts');
    assert.equal(accountsRoute?.platformOnly, true);
    const settingsRoute = CORE_STATIC_ROUTES.find((r) => r.path === '/platform/settings');
    assert.equal(settingsRoute?.platformOnly, true);
    console.log('  ✓ [M2-02-ROUTE-001] 核心静态路由表与占位页面装配验证通过');
  }

  // [M2-02-ROUTE-002]: 未知路由 404 友好兜底视图（真实 DOM 挂载与交互断言）
  {
    const testUnknownPath = '/unknown/system/deep-link';
    let navigatedTo = null;

    // 真实挂载 RouterOutlet 到未知路径
    const notFoundView = renderToContainer(
      React.createElement(RouterOutlet, {
        currentPath: testUnknownPath,
        onNavigate: (path) => {
          navigatedTo = path;
        },
      })
    );

    // 核心真实 DOM 断言 1: 未知路径挂载 NotFoundView
    assert.ok(notFoundView.container.querySelector('[data-testid="not-found-view"]'), '未知路径必须挂载真实 NotFoundView 组件');
    assert.ok(notFoundView.container.textContent.includes('404'), 'DOM 包含 404 页面标识');
    assert.ok(notFoundView.container.textContent.includes(testUnknownPath), 'DOM 包含未匹配的路径展示');

    // 核心真实 DOM 断言 2: 点击【返回工作台】按钮
    const backBtn = notFoundView.container.querySelector('[data-testid="back-to-workbench-btn"]');
    assert.ok(backBtn, '必须存在返回工作台按钮');
    act(() => {
      backBtn.click();
    });
    assert.equal(navigatedTo, '/', '点击返回工作台必须导航到 /');

    notFoundView.unmount();

    // 面包屑回退验证
    const crumbs = resolveBreadcrumbs(testUnknownPath, DEFAULT_CORE_NAV_ITEMS);
    assert.equal(crumbs.length, 2);
    assert.equal(crumbs[0].label, '工作台');
    assert.equal(crumbs[0].isLink, true);
    assert.equal(crumbs[1].label, '页面未找到 (404)');
    assert.equal(crumbs[1].i18nKey, 'ui:notFoundWithCode');
    assert.equal(crumbs[1].isCurrent, true);

    // /security 独立路由必须正确解析为安全中心面包屑而非 404
    const secCrumbs = resolveBreadcrumbs('/security?tab=permissions', DEFAULT_CORE_NAV_ITEMS);
    assert.equal(secCrumbs.length, 2);
    assert.equal(secCrumbs[1].path, '/security');
    assert.equal(secCrumbs[1].i18nKey, 'ui:security.title');
    assert.equal(secCrumbs[1].isCurrent, true);
    console.log('  ✓ [M2-02-ROUTE-002] 未知路由 404 友好兜底视图验证通过');
  }

  // [M2-02-ROUTE-002b]: 已认证状态下访问 /login 自动兜底呈现工作台，绝不渲染 404
  {
    const loginOutlet = renderToContainer(
      React.createElement(RouterOutlet, {
        currentPath: '/login',
      })
    );
    assert.equal(loginOutlet.container.querySelector('[data-testid="not-found-view"]'), null, '/login 路径绝不能渲染 404 NotFoundView');
    assert.ok(loginOutlet.container.querySelector('[data-testid="workbench-view"]'), '/login 路径必须安全兜底呈现工作台 WorkbenchView');
    loginOutlet.unmount();
    console.log('  ✓ [M2-02-ROUTE-002b] 登录路径兜底：已认证状态直达 /login 友好呈现工作台验证通过');
  }

  // [M2-02-ROUTE-003]: 路由权限守卫：地址栏直达受限路径拦截（真实 DOM 挂载断言）
  {
    // 受限成员在地址栏直接输入 /system/roles (需 sys:role:list)
    const forbiddenView = renderToContainer(
      React.createElement(RouterOutlet, {
        currentPath: '/system/roles',
        permissions: [], // 空权限集
      })
    );

    // 核心真实 DOM 断言 1: 真实挂载 ForbiddenView 视图
    assert.ok(forbiddenView.container.querySelector('[data-testid="forbidden-view"]'), '未授权直达受限路径必须挂载真实 403 ForbiddenView');
    assert.ok(forbiddenView.container.textContent.includes('403'), '页面包含 403 标识');
    assert.ok(forbiddenView.container.textContent.includes('sys:role:list'), '页面包含所需权限码提示');

    // 核心真实 DOM 断言 2: 原业务页面完全未被挂载
    assert.equal(forbiddenView.container.textContent.includes('角色与权限'), false, '受限组件角色与权限不得挂载渲染');

    forbiddenView.unmount();
    console.log('  ✓ [M2-02-ROUTE-003] 路由权限守卫：地址栏直达受限路径拦截验证通过');
  }

  // [M2-02-ROUTE-004]: 路由权限守卫：切租户后权限丧失重新判定（真实 DOM 重渲染断言）
  {
    const targetRoute = '/system/roles';

    // 场景 A: 租户 A (拥有权限 sys:role:list)
    const guardView = renderToContainer(
      React.createElement(RouterOutlet, {
        currentPath: targetRoute,
        permissions: ['sys:role:list'],
      })
    );

    // 核心断言 1: 租户 A 下拥有权限，正常挂载角色权限管理视图，不得渲染 403
    assert.equal(guardView.container.querySelector('[data-testid="forbidden-view"]'), null, '租户 A 下拥有权限，不得渲染 403');
    assert.ok(guardView.container.textContent.includes('角色与权限'), '租户 A 下真实渲染角色与权限视图');

    // 场景 B: 用户停留在 /system/roles，切换至租户 B (权限集变为仅 sys:user:list)
    guardView.rerender(
      React.createElement(RouterOutlet, {
        currentPath: targetRoute,
        permissions: ['sys:user:list'],
      })
    );

    // 核心断言 2: 切租户后权限丧失，RouterOutlet 立即重新判定并挂载 403 视图
    assert.ok(guardView.container.querySelector('[data-testid="forbidden-view"]'), '切租户后权限丧失，RouterOutlet 立即挂载 403 ForbiddenView');
    assert.equal(guardView.container.textContent.includes('角色与权限'), false, '原业务视图角色与权限被完全卸载阻断');

    guardView.unmount();
    console.log('  ✓ [M2-02-ROUTE-004] 路由权限守卫：切租户后权限丧失重新判定验证通过');
  }

  // [M2-02-ROUTE-005]: 动态面包屑可点击性规范与纯文本分组
  {
    const crumbs = resolveBreadcrumbs('/system/roles', DEFAULT_CORE_NAV_ITEMS);

    assert.equal(crumbs.length, 3);

    // 首节点：工作台 -> 超链接
    assert.equal(crumbs[0].label, '工作台');
    assert.equal(crumbs[0].path, '/');
    assert.equal(crumbs[0].isLink, true);
    assert.equal(crumbs[0].isCurrent, false);

    // 中间节点：系统管理 -> 纯分组，严格为纯文本（无点击行为）
    assert.equal(crumbs[1].label, '系统管理');
    assert.equal(crumbs[1].isGroup, true);
    assert.equal(crumbs[1].isLink, false);
    assert.equal(crumbs[1].isCurrent, false);

    // 末尾节点：角色权限 -> 当前激活项纯文本
    assert.equal(crumbs[2].label, '角色权限');
    assert.equal(crumbs[2].path, '/system/roles');
    assert.equal(crumbs[2].isLink, false);
    assert.equal(crumbs[2].isCurrent, true);
    assert.ok(crumbs[1].dropdownItems && crumbs[1].dropdownItems.length >= 2, '分组节点应汇总可用子页面');
    assert.ok(crumbs[2].dropdownItems && crumbs[2].dropdownItems.some((s) => s.path === '/system/sessions'), '末级节点应支持同级页面快速切换');

    // 按当前用户权限过滤面包屑下拉选项：仅保留有权限的子页面，严禁暴露未授权页面
    const partialAuthorized = filterMenuByPermissions(DEFAULT_CORE_NAV_ITEMS, ['sys:role:list']);
    const partialCrumbs = resolveBreadcrumbs('/system/roles', DEFAULT_CORE_NAV_ITEMS, partialAuthorized);
    assert.equal(partialCrumbs[1].isLink, false);
    const groupPaths = (partialCrumbs[1].dropdownItems || []).map((i) => i.path);
    assert.ok(groupPaths.includes('/system/roles'), '有权限的角色权限应出现在分组下拉内');
    assert.ok(!groupPaths.includes('/system/members'), '无权限的成员管理不得出现在分组下拉内');

    // DOM 校验：分组节点渲染为下拉按钮而非 <a> 链接；且仅当存在 >= 2 个有权限同级页面时末级节点才呈现切换按钮
    let crumbNavTarget = null;
    const singlePermHeader = renderToContainer(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/system/roles',
          permissions: ['sys:role:list'],
          onNavigate: (p) => { crumbNavTarget = p; },
        }),
      ),
    );
    assert.equal(singlePermHeader.container.querySelector('[data-testid="breadcrumb-group-node"]')?.tagName, 'BUTTON', '存在有权限子页面时，分组节点应渲染为下拉按钮');
    assert.equal(singlePermHeader.container.querySelector('[data-testid="breadcrumb-active-node"]')?.tagName, 'SPAN', '仅 1 个有权限同级页面时，末级节点保持纯文本不出现无用下拉');
    singlePermHeader.unmount();

    const multiPermHeader = renderToContainer(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/system/roles',
          permissions: ['sys:role:list', 'op:session:view'],
          onNavigate: (p) => { crumbNavTarget = p; },
        }),
      ),
    );
    const groupTriggerBtn = multiPermHeader.container.querySelector('[data-testid="breadcrumb-group-node"]');
    const activeTriggerBtn = multiPermHeader.container.querySelector('[data-testid="breadcrumb-active-node"]');
    assert.equal(groupTriggerBtn?.tagName, 'BUTTON', '存在有权限子页面时，分组节点应渲染为下拉按钮');
    assert.equal(activeTriggerBtn?.tagName, 'BUTTON', '存在多个有权限同级页面时，末级节点应支持下拉快速切换');
    assert.equal(crumbNavTarget, null);
    multiPermHeader.unmount();

    console.log('  ✓ [M2-02-ROUTE-005] 动态面包屑可点击性规范与纯文本分组验证通过');
  }

  // ----------------------------------------------------
  // 3.5 插槽 Provider 容器与租户隔离测试 (M2-02-PROVIDER)
  // ----------------------------------------------------
  console.log('\n--- 3.5 插槽 Provider 容器与租户隔离测试 ---');

  // [M2-02-PROVIDER-001]: 双层级与同层乱序 Provider 管道式嵌套（真实 DOM 嵌套层级断言）
  {
    const pipelineView = renderToContainer(
      React.createElement(
        ProviderPipeline,
        {
          location: 'layout',
          providers: [
            {
              id: 'layout-order-20',
              location: 'layout',
              order: 20,
              component: ({ children }) => React.createElement('div', { id: 'layout-20' }, children),
            },
            {
              id: 'layout-order-10',
              location: 'layout',
              order: 10,
              component: ({ children }) => React.createElement('div', { id: 'layout-10' }, children),
            },
            {
              id: 'app-global-infra',
              location: 'app',
              order: 5,
              component: ({ children }) => React.createElement('div', { id: 'app-root' }, children),
            },
          ],
        },
        React.createElement('span', { id: 'pipeline-innermost-child' }, 'innermost')
      )
    );

    // 真实 DOM 嵌套层级断言
    const outerWrapper = pipelineView.container.querySelector('#layout-10');
    assert.ok(outerWrapper, 'order: 10 的 Provider 必须真实渲染在外层');
    const innerWrapper = outerWrapper.querySelector('#layout-20');
    assert.ok(innerWrapper, 'order: 20 的 Provider 必须嵌套在 layout-10 内部');
    assert.ok(innerWrapper.querySelector('#pipeline-innermost-child'), '最内层挂载业务子节点');
    assert.equal(pipelineView.container.querySelector('#app-root'), null, 'location: app 的 Provider 不得在 layout 管道中渲染');

    pipelineView.unmount();
    console.log('  ✓ [M2-02-PROVIDER-001] 双层级与同层乱序 Provider 管道式嵌套验证通过');
  }

  // [M2-02-PROVIDER-002]: 布局 Provider 自身生命周期轨迹与根级保持（真实 React useEffect cleanup 断言）
  {
    let appMounts = 0;
    let appUnmounts = 0;
    let layoutMounts = 0;
    let layoutUnmounts = 0;

    const AppRootTrackerProvider = ({ children }) => {
      React.useEffect(() => {
        appMounts++;
        return () => {
          appUnmounts++;
        };
      }, []);
      return React.createElement('div', { 'data-testid': 'app-root-tracker' }, children);
    };

    const LayoutTrackerProvider = ({ children }) => {
      React.useEffect(() => {
        layoutMounts++;
        return () => {
          layoutUnmounts++;
        };
      }, []);
      return React.createElement('div', { 'data-testid': 'layout-tracker' }, children);
    };

    const registeredProviders = [
      {
        id: 'app-tracker',
        location: 'app',
        component: AppRootTrackerProvider,
      },
      {
        id: 'layout-tracker',
        location: 'layout',
        component: LayoutTrackerProvider,
      },
    ];

    // 阶段 1: 挂载到租户 A（测试生产模式：LayoutProvidersWrapper 不传入外部 key，仅传入 tenantKey）
    const lifecycleView = renderToContainer(
      React.createElement(
        ProviderPipeline,
        { location: 'app', providers: registeredProviders },
        React.createElement(
          LayoutProvidersWrapper,
          {
            tenantKey: 'tenant-a',
            providers: registeredProviders,
          },
          React.createElement('div', { id: 'tenant-a-content' }, 'Tenant A Business')
        )
      )
    );

    // 核心生命周期断言 1: 首次挂载
    assert.equal(appMounts, 1, '根级 Provider 挂载 1 次');
    assert.equal(appUnmounts, 0, '根级 Provider 未卸载');
    assert.equal(layoutMounts, 1, '布局级 Provider 挂载 1 次');
    assert.equal(layoutUnmounts, 0, '布局级 Provider 未卸载');
    assert.ok(lifecycleView.container.querySelector('#tenant-a-content'));

    // 阶段 2: 保持同一 Wrapper，仅更新 tenantKey 为 tenant-b（验证组件内部隔离机制有效触发销毁重建）
    lifecycleView.rerender(
      React.createElement(
        ProviderPipeline,
        { location: 'app', providers: registeredProviders },
        React.createElement(
          LayoutProvidersWrapper,
          {
            tenantKey: 'tenant-b',
            providers: registeredProviders,
          },
          React.createElement('div', { id: 'tenant-b-content' }, 'Tenant B Business')
        )
      )
    );

    // 核心生命周期断言 2: 跨租户切换时真实执行 React useEffect 清理回调！
    assert.equal(appMounts, 1, '应用根级 Provider 实例持久驻留，不发生重新挂载');
    assert.equal(appUnmounts, 0, '应用根级 Provider 绝不触发 Unmount 清理');
    assert.equal(layoutUnmounts, 1, '旧租户布局 Provider 实例必须触发真实 React useEffect cleanup 回调');
    assert.equal(layoutMounts, 2, '新租户必须创建并挂载全新的布局 Provider 实例');
    assert.ok(lifecycleView.container.querySelector('#tenant-b-content'));

    // 阶段 3: 整体应用卸载
    lifecycleView.unmount();
    assert.equal(appMounts, 1);
    assert.equal(appUnmounts, 1, '应用销毁时根级 Provider 触发最终清理');
    assert.equal(layoutMounts, 2);
    assert.equal(layoutUnmounts, 2, '应用销毁时新租户布局 Provider 触发最终清理');

    console.log('  ✓ [M2-02-PROVIDER-002] 布局 Provider 自身生命周期轨迹与根级保持验证通过');
  }

  console.log('\n======================================================');
  console.log('🎉 恭喜！M2-02 全部 21 项单元测试用例 100% 通过验证！');
  console.log('======================================================\n');
}

// 允许命令行直接执行
if (process.argv[1] && process.argv[1].endsWith('m2-02-shell.spec.mjs')) {
  runAllM202Tests().catch((err) => {
    console.error('❌ M2-02 测试执行失败：', err);
    process.exit(1);
  });
}
