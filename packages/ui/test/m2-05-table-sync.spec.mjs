
import './setup-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ListPage,
  AppShell,
  PageActionBarSlot,
  ExtensionRegistry,
  ExtensionProvider,
  useDataTableColumns,
  useExtensionDataTableColumns,
  useExtensionNavItems,
} from '../dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const h = React.createElement;

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    rerender: (newElement) => {
      act(() => {
        root.render(newElement);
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

async function runTests() {
  console.log('\n=== 开始执行 M2-05 表格列响应式版本订阅测试套件 ===\n');

  console.log('测试 [M2-05-TABLE-SYNC-001]: ListPage 与 useDataTableColumns 响应式列提取调用链...');
  {
    const listPageSrcPath = path.resolve(__dirname, '../src/components/page/ListPage.tsx');
    const hookSrcPath = path.resolve(__dirname, '../src/components/table/useDataTableColumns.ts');

    const listPageCode = fs.readFileSync(listPageSrcPath, 'utf-8');
    const hookCode = fs.readFileSync(hookSrcPath, 'utf-8');

    assert.ok(
      listPageCode.includes('useExtensionDataTableColumns(pageId)'),
      'ListPage 必须调用具备版本感知的 useExtensionDataTableColumns(pageId)',
    );
    assert.ok(
      !listPageCode.includes('registry.getDataTableColumns(pageId)'),
      'ListPage 绝对不可再保留无版本感知的 registry.getDataTableColumns(pageId) 静态调用',
    );

    assert.ok(
      hookCode.includes('useExtensionDataTableColumns'),
      'useDataTableColumns 内部必须引入并调用 useExtensionDataTableColumns',
    );

    console.log('  ✓ 通过: ListPage 与 useDataTableColumns 响应式列提取调用链规范成立');
  }

  console.log('测试 [M2-05-TABLE-SYNC-002]: 不卸载组件场景下配置热更新驱动表格列增减...');
  {
    const registry = new ExtensionRegistry();

    const ext1 = {
      dataTables: [
        {
          pageId: 'test.users',
          columns: [
            {
              id: 'col_extra_1',
              header: '扩展列 1',
              component: () => h('span', null, 'EXTRA_1'),
            },
          ],
        },
      ],
    };

    registry.setStaticExtensions([ext1]);

    const defaultCols = [
      { id: 'col_name', header: '姓名', accessorKey: 'name' },
      { id: 'col_role', header: '角色', accessorKey: 'role' },
    ];

    const testData = [
      { id: 'u1', name: '张三', role: '研发工程师' },
      { id: 'u2', name: '李四', role: '产品经理' },
    ];

    const view = renderToContainer(
      h(
        ExtensionProvider,
        { registry },
        h(ListPage, {
          pageId: 'test.users',
          title: '用户列表',
          data: testData,
          columns: defaultCols,
          rowKey: 'id',
        }),
      ),
    );

    let text = view.container.textContent;
    assert.ok(text.includes('姓名'), '表格必须包含默认姓名列');
    assert.ok(text.includes('角色'), '表格必须包含默认角色列');
    assert.ok(text.includes('扩展列 1'), '表格初始必须渲染插件扩展列 1');
    assert.ok(text.includes('EXTRA_1'), '表格必须渲染插件列单元格内容');
    assert.ok(!text.includes('扩展列 2'), '初始状态绝对不包含扩展列 2');

    const ext2 = {
      dataTables: [
        {
          pageId: 'test.users',
          columns: [
            {
              id: 'col_extra_2',
              header: '扩展列 2',
              component: () => h('span', null, 'EXTRA_2'),
            },
          ],
        },
      ],
    };

    act(() => {
      registry.setStaticExtensions([ext1, ext2]);
    });

    text = view.container.textContent;
    assert.ok(text.includes('扩展列 1'), '扩展更新后扩展列 1 依然存在');
    assert.ok(text.includes('扩展列 2'), '扩展更新后新增的扩展列 2 必须即时呈现！');
    assert.ok(text.includes('EXTRA_2'), '新增扩展列单元格内容必须即时渲染！');

    act(() => {
      registry.setStaticExtensions([ext2]);
    });

    text = view.container.textContent;
    assert.ok(!text.includes('扩展列 1'), '停用后扩展列 1 必须被物理移除！');
    assert.ok(!text.includes('EXTRA_1'), '扩展列 1 单元格内容必须被清除');
    assert.ok(text.includes('扩展列 2'), '扩展列 2 保持正常展示');
    assert.ok(text.includes('EXTRA_2'), '扩展列 2 内容保持正常展示');
    assert.ok(text.includes('姓名'), '默认姓名列完好无损');

    view.unmount();
    console.log('  ✓ 通过: 不卸载组件场景下配置热更新即时驱动表格列增减与物理清退');
  }

  console.log('测试 [M2-05-TABLE-SYNC-003]: 宿主 App 级热重载驱动菜单、插槽与状态机完整启停清退...');
  {
    const registry = new ExtensionRegistry();
    const pluginA = {
      navItems: [{ code: 'menu_hot_a', label: 'HOT_MENU_A', path: '/hot-a' }],
      actionBarItems: [
        { pageId: 'workbench', id: 'btn_hot_a', component: () => h('button', null, 'HOT_BTN_A') },
      ],
    };

    function HostShell() {
      const navItems = useExtensionNavItems();
      return h(
        AppShell,
        { customNavItems: navItems },
        h(
          'div',
          { id: 'test-content' },
          h('span', null, 'HOST_BODY'),
          h('input', { id: 'host-input', defaultValue: 'PERSISTED_STATE' }),
          h(PageActionBarSlot, { pageId: 'workbench' }),
        ),
      );
    }

    registry.setStaticExtensions([pluginA]);
    const view = renderToContainer(h(ExtensionProvider, { registry }, h(HostShell)));
    const inputEl = view.container.querySelector('#host-input');
    inputEl.value = 'USER_TYPED_VALUE';
    let text = view.container.textContent;
    assert.ok(text.includes('HOT_MENU_A'), '初始加载必须渲染 pluginA 菜单项');
    assert.ok(text.includes('HOT_BTN_A'), '初始加载必须渲染 pluginA 操作栏按钮插槽');

    act(() => {
      registry.setStaticExtensions([]);
    });
    text = view.container.textContent;
    assert.ok(!text.includes('HOT_MENU_A'), 'HMR 停用后 pluginA 菜单必须从 DOM 中彻底清退！');
    assert.ok(!text.includes('HOT_BTN_A'), 'HMR 停用后 pluginA 操作栏按钮插槽必须彻底清退！');
    assert.ok(text.includes('HOST_BODY'), '宿主 AppShell 骨架与页面内容必须完好无损，无整页重载！');
    const inputAfterHmr = view.container.querySelector('#host-input');
    assert.equal(inputAfterHmr.value, 'USER_TYPED_VALUE', 'HMR 热重载期间宿主已有表单/交互状态必须完整保留，杜绝刷新重置！');

    act(() => {
      registry.setStaticExtensions([pluginA]);
    });
    text = view.container.textContent;
    assert.ok(text.includes('HOT_MENU_A'), 'HMR 恢复后 pluginA 菜单必须即刻重新渲染！');
    assert.ok(text.includes('HOT_BTN_A'), 'HMR 恢复后 pluginA 操作栏插槽必须即刻恢复渲染！');
    assert.equal(inputAfterHmr.value, 'USER_TYPED_VALUE', '恢复启用后宿主状态仍然完好');

    view.unmount();
    console.log('  ✓ 通过: 宿主 App 级热重载驱动菜单与插槽完整启停清退验证成立');
  }

  console.log('\n🎉 M2-05 表格列响应式版本订阅测试全部通过！(100% GREEN)\n');
}

runTests().catch((err) => {
  console.error('\n❌ M2-05 表格列测试失败:', err);
  process.exit(1);
});
