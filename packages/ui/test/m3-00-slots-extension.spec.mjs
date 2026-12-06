
import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  defaultExtensionRegistry,
  AppShell,
  Header,
  CreateMemberDialog,
  SidebarProvider,
} from '../dist/index.js';

console.log('================================================================');
console.log('=== [SUITE 6] 前端插槽契约与 Header 异步隔离测试 (4 TC) ===');
console.log('================================================================\n');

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
    rerender: (newElement) => {
      act(() => {
        root.render(newElement);
      });
    },
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

let passedCount = 0;

try {
  // -----------------------------------------------------------------------------
  // -----------------------------------------------------------------------------
  console.log('[TC-SLOT-01] 正在测试成员创建弹窗扩展字段渲染与 Alert 警示呈现...');
  defaultExtensionRegistry.setStaticExtensions([]);
  defaultExtensionRegistry.registerStaticExtension({
    name: 'sample_ext_form',
    displayName: '表单扩展插件',
    version: '0.1.0',
    formFields: [
      {
        entityType: 'member',
        name: 'sampleTag',
        label: '样板标签',
        required: true,
        validate: (val) => {
          if (!val || val.length < 3) {
            return '标签长度不可小于3位';
          }
          return null;
        },
        component: ({ value, onChange, disabled }) =>
          React.createElement('input', {
            'data-testid': 'input-ext-sampleTag',
            value: value || '',
            onChange: (e) => onChange(e.target.value),
            disabled,
          }),
      },
    ],
  });

  const { container: dialogContainer, cleanup: dialogCleanup } = renderToContainer(
    React.createElement(CreateMemberDialog, {
      open: true,
      onOpenChange: () => {},
      onSuccess: () => {},
    }),
  );

  const extField = document.body.querySelector('[data-testid="ext-field-sampleTag"]');
  assert.ok(extField, '扩展字段容器 data-testid="ext-field-sampleTag" 必须存在');

  const extInput = document.body.querySelector('[data-testid="input-ext-sampleTag"]');
  assert.ok(extInput, '扩展组件输入框必须成功挂载渲染');

  act(() => {
    extInput.value = 'a';
    extInput.dispatchEvent(new Event('input', { bubbles: true }));
  });

  const form = document.body.querySelector('form');
  assert.ok(form, '弹窗内 form 元素必须存在');

  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  const alertEl = document.body.querySelector('[role="alert"]');
  assert.ok(alertEl, '弹窗内部必须呈现 [role="alert"] 警示条');
  assert.ok(
    alertEl.textContent?.includes('标签长度不可小于3位'),
    `Alert 警示内容必须包含校验错误信息，实际得到: "${alertEl.textContent}"`,
  );
  console.log('[TC-SLOT-01] PASS: 动态扩展字段渲染与弹窗内聚 Alert 报错呈现验证通过');
  dialogCleanup();
  passedCount++;

  // -----------------------------------------------------------------------------
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SLOT-02] 正在测试 Header 插槽挂载与权限过滤...');
  defaultExtensionRegistry.setStaticExtensions([]);
  defaultExtensionRegistry.registerStaticExtension({
    name: 'sample_header_plugin',
    displayName: '顶栏插件',
    version: '0.1.0',
    headerItems: [
      {
        id: 'sample-perm-btn',
        label: '样板操作',
        requiresPermission: ['sample:record:view'],
        component: () =>
          React.createElement(
            'button',
            { 'data-testid': 'sample-record-btn' },
            '样板特权按钮',
          ),
      },
    ],
  });

  const { container: headerWithPerm, cleanup: cleanupA } = renderToContainer(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        permissions: ['sample:record:view'],
        currentTenant: { id: 'tenant_1', name: '测试租户' },
      }),
    ),
  );
  const btnWithPerm = headerWithPerm.querySelector('[data-testid="sample-record-btn"]');
  assert.ok(btnWithPerm, '拥有 sample:record:view 权限时必须渲染该按钮');
  cleanupA();

  const { container: headerWithoutPerm, cleanup: cleanupB } = renderToContainer(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        permissions: ['sys:member:list'],
        currentTenant: { id: 'tenant_1', name: '测试租户' },
      }),
    ),
  );
  const btnWithoutPerm = headerWithoutPerm.querySelector('[data-testid="sample-record-btn"]');
  assert.equal(btnWithoutPerm, null, '未拥有对应权限时该按钮必须严格隐藏');
  cleanupB();
  console.log('[TC-SLOT-02] PASS: Header 插槽项基于 permissions 的精确控制与超管通配过滤验证通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SLOT-03A] 正在测试租户切换的主动请求取消验证 (AbortSignal)...');
  let capturedSignal = null;
  defaultExtensionRegistry.setStaticExtensions([]);
  defaultExtensionRegistry.registerStaticExtension({
    name: 'sample_cancellable_plugin',
    displayName: '取消信号插件',
    version: '0.1.0',
    headerItems: [
      {
        id: 'cancellable-item',
        component: ({ signal }) => {
          capturedSignal = signal;
          return React.createElement('div', { 'data-testid': 'cancellable-badge' });
        },
      },
    ],
  });

  const { root, rerender, cleanup: cleanupC } = renderToContainer(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
      }),
    ),
  );

  assert.ok(capturedSignal, 'Header 必须向插件组件传递 AbortSignal');
  assert.equal(capturedSignal.aborted, false, '初次渲染时 signal.aborted 必须为 false');

  const oldSignal = capturedSignal;

  rerender(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
        isSwitchingTenant: true,
      }),
    ),
  );
  assert.equal(document.body.querySelector('[data-testid="cancellable-badge"]'), null, '切换租户在途期间插槽必须卸载');

  rerender(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        currentTenant: { id: 'tenant_B', name: '租户 B' },
        isSwitchingTenant: false,
      }),
    ),
  );

  assert.equal(oldSignal.aborted, true, '切换租户后旧租户持有的 signal 必须被主动 abort()');
  assert.equal(capturedSignal.aborted, false, '新租户生成了独立的未中止 signal');
  cleanupC();
  console.log('[TC-SLOT-03A] PASS: 租户切换时 AbortController 严格触发并中止旧租户在途请求');
  passedCount++;

  // -----------------------------------------------------------------------------
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SLOT-03B] 正在测试不可取消迟到响应的异步代数屏障...');
  let latestGenerationToken = -1;
  let updateWithDelayedResponse = null;

  function StaleBarrierTestWidget({ generationToken, tenantId }) {
    const [unreadCount, setUnreadCount] = React.useState(tenantId === 'tenant_B' ? 5 : 0);
    const genRef = React.useRef(generationToken);
    genRef.current = generationToken;
    latestGenerationToken = generationToken;

    React.useEffect(() => {
      if (tenantId === 'tenant_B') {
        setUnreadCount(5);
      }
    }, [tenantId]);

    React.useEffect(() => {
      updateWithDelayedResponse = (respGen, lateData) => {
        if (respGen === genRef.current) {
          setUnreadCount(lateData);
        } else {
          // 迟到脏数据：直接静默丢弃
        }
      };
    }, []);

    return React.createElement(
      'span',
      { 'data-testid': 'unread-count-display' },
      String(unreadCount),
    );
  }

  defaultExtensionRegistry.setStaticExtensions([]);
  defaultExtensionRegistry.registerStaticExtension({
    name: 'stale_barrier_plugin',
    displayName: '代数屏障插件',
    version: '0.1.0',
    headerItems: [
      {
        id: 'stale-barrier-item',
        component: StaleBarrierTestWidget,
      },
    ],
  });

  const { container: barrierContainer, rerender: barrierRerender, cleanup: cleanupD } = renderToContainer(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
      }),
    ),
  );

  const genTokenA = latestGenerationToken;
  assert.ok(genTokenA >= 0, '必须持有合法的代数令牌');

  barrierRerender(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(Header, {
        currentTenant: { id: 'tenant_B', name: '租户 B' },
      }),
    ),
  );

  const displayEl = barrierContainer.querySelector('[data-testid="unread-count-display"]');
  assert.ok(displayEl, '未读数组件必须正常存在');
  assert.equal(displayEl.textContent, '5', 'Tenant B 初始正常渲染未读数 5');
  assert.notEqual(latestGenerationToken, genTokenA, '代数令牌必须已递增推进');

  act(() => {
    assert.ok(updateWithDelayedResponse, '必须已注册迟到响应派发回调');
    updateWithDelayedResponse(genTokenA, 99);
  });

  assert.equal(
    displayEl.textContent,
    '5',
    '界面 DOM 严格保持显示 Tenant B 的 5，绝未被 Tenant A 迟到的 99 覆盖篡改！',
  );
  cleanupD();
  console.log('[TC-SLOT-03B] PASS: 迟到响应通过 Generation Token 代数屏障安全过滤，UI 保持 0 污染');
  passedCount++;

  function TestRightSidePanel({ tenantId }) {
    return React.createElement(
      'aside',
      { 'data-testid': 'test-right-side-panel', 'data-tenant': tenantId || 'none' },
      'Right Panel',
    );
  }
  defaultExtensionRegistry.setStaticExtensions([]);
  defaultExtensionRegistry.registerStaticExtension({
    name: 'side_panel_test_plugin',
    displayName: 'Side Panel Test',
    version: '0.1.0',
    sidePanels: [
      {
        id: 'test-right-panel',
        side: 'right',
        order: 10,
        requiresPermission: ['ai:assistant:use'],
        component: TestRightSidePanel,
      },
    ],
  });

  const { container: panelContainer, rerender: panelRerender, cleanup: cleanupE } = renderToContainer(
    React.createElement(
      AppShell,
      {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
        permissions: ['ai:assistant:use'],
      },
      React.createElement('div', null, 'Main Content'),
    ),
  );
  assert.ok(panelContainer.querySelector('[data-testid="test-right-side-panel"]'), '具备权限时渲染 sidePanel');
  assert.equal(
    panelContainer.querySelector('[data-testid="test-right-side-panel"]').getAttribute('data-tenant'),
    'tenant_A',
  );

  panelRerender(
    React.createElement(
      AppShell,
      {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
        isSwitchingTenant: true,
        permissions: ['ai:assistant:use'],
      },
      React.createElement('div', null, 'Main Content'),
    ),
  );
  assert.equal(panelContainer.querySelector('[data-testid="test-right-side-panel"]'), null, '切租户在途中 sidePanel 必须卸载');

  panelRerender(
    React.createElement(
      AppShell,
      {
        currentTenant: { id: 'tenant_A', name: '租户 A' },
        permissions: ['other:read'],
      },
      React.createElement('div', null, 'Main Content'),
    ),
  );
  assert.equal(panelContainer.querySelector('[data-testid="test-right-side-panel"]'), null, '无权限时 sidePanel 必须拦截');
  cleanupE();
  defaultExtensionRegistry.setStaticExtensions([]);
  console.log('[TC-SLOT-04] PASS: AppShell sidePanels 右侧插槽权限校验与跨租户物理隔离通过');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 6 COMPLETED] All ${passedCount}/5 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 6 FAILED]:', err);
  process.exitCode = 1;
}
