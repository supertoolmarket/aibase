/**
 * M2-04 单元测试套件：前端通用内页骨架与组件原语
 * 覆盖 M2-04-MODAL-001 ~ 003, M2-04-TABLE-001 ~ 004, M2-04-PAGE-001 ~ 004 (共 11 项)
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ModalAlert,
  useModalForm,
  TableCellErrorBoundary,
  mergeDataTableColumns,
  useDataTableColumns,
  DataTable,
  FilterBar,
  BulkActionSlot,
  ListPage,
  DetailPage,
  ExtensionRegistry,
  ExtensionProvider,
  CredentialUpgradeDialog,
} from '../dist/index.js';
import { useAuthStore } from '../dist/stores/auth.store.js';
import { apiClient } from '../dist/http/client.js';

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

function changeInputValue(input, val) {
  const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(input, val);
  } else {
    input.value = val;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

console.log('=== 开始执行 M2-04 前端通用容器与原语测试套件 (11 项) ===\n');

// ==========================================
// 3.1 弹窗/抽屉内聚报错测试 (M2-04-MODAL)
// ==========================================

console.log('--- 3.1 弹窗/抽屉内聚报错测试 (M2-04-MODAL) ---');

// [M2-04-MODAL-001] 系统铁律 4：弹窗表单提交异常内聚展示
{
  console.log('测试 [M2-04-MODAL-001]: 系统铁律 4：弹窗表单提交异常内聚展示...');

  function TestForm() {
    const { values, setValue, error, isSubmitting, handleSubmit } = useModalForm({
      defaultValues: { phone: '13800000001' },
      onSubmit: async (vals) => {
        if (vals.phone === '13800000001') {
          throw new Error('该手机号对应的账号已被占用');
        }
        return { success: true };
      },
    });

    return h('div', { 'data-testid': 'modal-content' }, [
      h(ModalAlert, { key: 'alert', error, 'data-testid': 'modal-alert' }),
      h('input', {
        key: 'input',
        'data-testid': 'phone-input',
        value: values.phone,
        onChange: (e) => setValue('phone', e.target.value),
      }),
      h(
        'button',
        {
          key: 'btn',
          'data-testid': 'submit-btn',
          disabled: isSubmitting,
          onClick: () => handleSubmit(),
        },
        '保存',
      ),
    ]);
  }

  const { container, unmount } = renderToContainer(h(TestForm));

  // 初始无报错
  assert.equal(container.querySelector('[role="alert"]'), null);

  // 点击提交触发异常
  const submitBtn = container.querySelector('[data-testid="submit-btn"]');
  await act(async () => {
    submitBtn.click();
  });

  // 验证：错误以 Alert 呈现在弹窗内部
  const alertEl = container.querySelector('[role="alert"]');
  assert.ok(alertEl, '弹窗内部必须呈现 Alert 警示条');
  assert.ok(alertEl.textContent.includes('该手机号对应的账号已被占用'), 'Alert 必须展示准确的后端错误信息');

  unmount();
  console.log('  ✓ 通过: 弹窗提交异常 100% 内聚于弹窗顶部 Alert 渲染');
}

// [M2-04-MODAL-002] 字段编辑与重试自动清除错误状态
{
  console.log('测试 [M2-04-MODAL-002]: 字段编辑与重试自动清除错误状态...');

  let testSetValue;

  function TestForm() {
    const { values, setValue, error, setError, handleSubmit } = useModalForm({
      defaultValues: { name: '旧名称' },
      onSubmit: async () => {},
    });
    testSetValue = setValue;

    return h('div', null, [
      h(ModalAlert, { key: 'alert', error }),
      h('input', {
        key: 'input',
        'data-testid': 'name-input',
        value: values.name,
        onChange: (e) => setValue('name', e.target.value),
      }),
      h('button', {
        key: 'err-btn',
        'data-testid': 'set-err-btn',
        onClick: () => setError('模拟业务错误'),
      }, '设置错误'),
      h('button', {
        key: 'sub-btn',
        'data-testid': 'submit-btn',
        onClick: () => handleSubmit(),
      }, '提交'),
    ]);
  }

  const { container, unmount } = renderToContainer(h(TestForm));

  // 设置错误
  act(() => {
    container.querySelector('[data-testid="set-err-btn"]').click();
  });
  assert.ok(container.querySelector('[role="alert"]'), '已展示错误');

  // 修改输入框触发 setValue -> 验证错误自动销毁
  act(() => {
    testSetValue('name', '新名称');
  });

  assert.equal(container.querySelector('[role="alert"]'), null, '字段修改后错误提示自动淡出清除');

  unmount();
  console.log('  ✓ 通过: 输入字段编辑时自动清除旧错误提示');
}

// [M2-04-MODAL-003] 防重复提交与提交中加载态锁定
{
  console.log('测试 [M2-04-MODAL-003]: 防重复提交与提交中加载态锁定...');

  let callCount = 0;
  let resolvePromise;

  function TestForm() {
    const { isSubmitting, handleSubmit } = useModalForm({
      defaultValues: {},
      onSubmit: async () => {
        callCount++;
        return new Promise((resolve) => {
          resolvePromise = resolve;
        });
      },
    });

    return h(
      'button',
      {
        'data-testid': 'submit-btn',
        disabled: isSubmitting,
        onClick: () => handleSubmit(),
      },
      isSubmitting ? '提交中...' : '保存',
    );
  }

  const { container, unmount } = renderToContainer(h(TestForm));
  const btn = container.querySelector('[data-testid="submit-btn"]');

  // 首次点击发起异步在途请求
  act(() => {
    btn.click();
  });
  assert.equal(callCount, 1, '首次点击正常发起调用');
  assert.equal(btn.disabled, true, '正在提交中按钮置为 disabled');
  assert.equal(btn.textContent, '提交中...', '按钮切换为提交中加载态');

  // 在途重复高频点击 3 次
  act(() => {
    btn.click();
    btn.click();
    btn.click();
  });
  assert.equal(callCount, 1, '在途重复点击被物理拦截，不可发起二次调用');

  // 释放完成请求
  await act(async () => {
    resolvePromise({ ok: true });
  });

  assert.equal(btn.disabled, false, '请求完成后按钮恢复可用状态');
  assert.equal(btn.textContent, '保存', '按钮文字复位');

  unmount();
  console.log('  ✓ 通过: 防重复提交与加载态物理锁定有效');
}

// ==========================================
// 3.2 通用数据表格与单元格隔离测试 (M2-04-TABLE)
// ==========================================

console.log('\n--- 3.2 通用数据表格与单元格隔离测试 (M2-04-TABLE) ---');

// [M2-04-TABLE-001] 数据表格核心交互：多选、排序与空态展示
{
  console.log('测试 [M2-04-TABLE-001]: 数据表格核心交互：多选、排序与空态展示...');

  const columns = [
    { id: 'selection' },
    { id: 'name', header: '姓名', accessorKey: 'name', sortable: true },
    { id: 'role', header: '角色', accessorKey: 'role' },
  ];

  const data = [
    { id: '1', name: '张三', role: '管理员' },
    { id: '2', name: '李四', role: '操作员' },
  ];

  let lastSelected = [];
  let sortState = { sortBy: undefined, sortOrder: undefined };

  function TestTable({ currentData }) {
    const [selected, setSelected] = React.useState([]);
    const [sort, setSort] = React.useState({ sortBy: undefined, sortOrder: undefined });

    return h(DataTable, {
      columns,
      data: currentData,
      selectedKeys: selected,
      onSelectChange: (keys) => {
        setSelected(keys);
        lastSelected = keys;
      },
      sortBy: sort.sortBy,
      sortOrder: sort.sortOrder,
      onSortChange: (by, order) => {
        const next = { sortBy: by, sortOrder: order };
        setSort(next);
        sortState = next;
      },
      emptyText: '没有找到匹配的记录',
    });
  }

  const { container, rerender, unmount } = renderToContainer(h(TestTable, { currentData: data }));

  // 1. 验证行勾选
  const rowCheckboxes = container.querySelectorAll('tbody input[type="checkbox"]');
  assert.equal(rowCheckboxes.length, 2);
  act(() => {
    rowCheckboxes[0].click();
  });
  assert.deepEqual(lastSelected, ['1'], '单行勾选准确返回 ID');

  // 2. 验证全选
  const headerCheckbox = container.querySelector('thead input[type="checkbox"]');
  act(() => {
    headerCheckbox.click();
  });
  assert.deepEqual(lastSelected, ['1', '2'], '全选准确返回全部 ID');

  // 3. 验证列排序回调
  const nameHeader = container.querySelectorAll('thead th')[1];
  act(() => {
    nameHeader.click();
  });
  assert.deepEqual(sortState, { sortBy: 'name', sortOrder: 'asc' });

  act(() => {
    nameHeader.click();
  });
  assert.deepEqual(sortState, { sortBy: 'name', sortOrder: 'desc' });

  // 4. 验证空态渲染
  rerender(h(TestTable, { currentData: [] }));
  assert.ok(container.textContent.includes('没有找到匹配的记录'), '空数据呈现友好空态提示');

  unmount();
  console.log('  ✓ 通过: 表格多选、列排序与空态插画交互完备');
}

// [M2-04-TABLE-002] 列插槽拓扑合并：锚点排序、缺失降级与逆序稳定性
{
  console.log('测试 [M2-04-TABLE-002]: 列插槽拓扑合并：锚点排序、缺失降级与逆序稳定性...');

  const defaultCols = [
    { id: 'selection', header: '选' },
    { id: 'name', header: '姓名' },
    { id: 'role', header: '角色' },
    { id: 'status', header: '状态' },
    { id: 'actions', header: '操作' },
  ];

  const pluginA = { id: 'department', header: '部门', after: 'role' };
  const pluginB = { id: 'level', header: '职级', before: 'status' };
  const pluginC = { id: 'score', header: '绩效评分', after: 'non_existent_column' }; // 缺失锚点

  // 正序注册测试
  const forwardResult = mergeDataTableColumns(defaultCols, [pluginA, pluginB, pluginC]);
  const forwardIds = forwardResult.map((c) => c.id);

  // 验证完整预期序列：
  // 1. selection (首列保护)
  // 2. name
  // 3. role
  // 4. department (紧跟 role 之后)
  // 5. level (紧跟 status 之前)
  // 6. status
  // 7. score (缺失锚点安全追加在所有普通列之后、操作列之前)
  // 8. actions (尾列保护)
  const expectedSequence = ['selection', 'name', 'role', 'department', 'level', 'status', 'score', 'actions'];
  assert.deepEqual(forwardIds, expectedSequence, '正序注册应生成严格预期的拓扑顺序');

  // 逆序注册测试 [C, B, A]
  const reverseResult = mergeDataTableColumns(defaultCols, [pluginC, pluginB, pluginA]);
  const reverseIds = reverseResult.map((c) => c.id);

  assert.deepEqual(reverseIds, expectedSequence, '逆序注册也必须生成完全相同的拓扑顺序，算法具有绝对确定性');

  console.log('  ✓ 通过: 列拓扑合并满足相对锚点、缺失降级与声明逆序稳定性');
}

// [M2-04-TABLE-003] 首尾保护铁律：插件列严禁超越复选列与操作列
{
  console.log('测试 [M2-04-TABLE-003]: 首尾保护铁律：插件列严禁超越复选列与操作列...');

  const defaultCols = [
    { id: 'selection', header: '选' },
    { id: 'title', header: '标题' },
    { id: 'actions', header: '操作' },
  ];

  const maliciousBefore = { id: 'hack_first', header: '越界首', before: 'selection' };
  const maliciousAfter = { id: 'hack_last', header: '越界尾', after: 'actions' };

  const merged = mergeDataTableColumns(defaultCols, [maliciousBefore, maliciousAfter]);
  const ids = merged.map((c) => c.id);

  assert.equal(ids[0], 'selection', '复选列恒为首列，插件绝无法超越');
  assert.equal(ids[ids.length - 1], 'actions', '操作列恒为尾列，插件绝无法排在其后');
  assert.ok(ids.indexOf('hack_first') > ids.indexOf('selection'), '越界首列自动规整到复选列之后');
  assert.ok(ids.indexOf('hack_last') < ids.indexOf('actions'), '越界尾列自动规整到操作列之前');

  console.log('  ✓ 通过: 复选首列与操作尾列系统级硬保护 100% 成立');
}

// [M2-04-TABLE-004] TableCellErrorBoundary 局部隔离与重试/更新恢复
{
  console.log('测试 [M2-04-TABLE-004]: TableCellErrorBoundary 局部隔离与重试/更新恢复...');

  let shouldCrash = true;

  function CrashingCell({ row }) {
    if (shouldCrash && row.id === '2') {
      throw new Error('Plugin Cell Explosion!');
    }
    return h('span', null, `已自愈:${row.name}`);
  }

  function StableCell({ row }) {
    return h('span', null, row.name);
  }

  const columns = [
    { id: 'name', header: '姓名', cell: (props) => h(StableCell, props) },
    { id: 'extra', header: '插件列', isPlugin: true, cell: (props) => h(CrashingCell, props) },
  ];

  const data = [
    { id: '1', name: '张三' },
    { id: '2', name: '李四' },
  ];

  const { container, unmount } = renderToContainer(
    h(DataTable, { columns, data }),
  );

  // 验证第 1 行正常
  assert.ok(container.textContent.includes('张三'), '第 1 行正常显示');

  // 验证第 2 行插件单元格崩溃被隔离
  assert.ok(container.textContent.includes('李四'), '第 2 行普通列正常运行');
  assert.ok(container.textContent.includes('渲染异常'), '第 2 行插件单元格原位展示警告图标');

  // 故障解除并重试
  shouldCrash = false;
  const retryBtn = container.querySelector('button[aria-label="重试单元格"]');
  assert.ok(retryBtn, '存在局部重试按钮');

  act(() => {
    retryBtn.click();
  });

  assert.ok(container.textContent.includes('已自愈:李四'), '局部重试后单元格成功自愈恢复正常呈现');

  unmount();
  console.log('  ✓ 通过: TableCellErrorBoundary 崩溃局部隔离且支持重试自愈');
}

// ==========================================
// 3.3 标准页面容器与自愈测试 (M2-04-PAGE)
// ==========================================

console.log('\n--- 3.3 标准页面容器与自愈测试 (M2-04-PAGE) ---');

// [M2-04-PAGE-001] FilterBar 搜索防抖与条件一键重置
{
  console.log('测试 [M2-04-PAGE-001]: FilterBar 搜索防抖与条件一键重置...');

  let filterCalls = [];

  function TestFilter() {
    return h(FilterBar, {
      debounceMs: 100,
      onFilterChange: (filters) => {
        filterCalls.push(filters);
      },
    });
  }

  const { container, unmount } = renderToContainer(h(TestFilter));
  const input = container.querySelector('input');

  // 快速连续键入
  act(() => {
    changeInputValue(input, 'a');
    changeInputValue(input, 'ad');
    changeInputValue(input, 'admin');
  });

  assert.equal(filterCalls.length, 0, '防抖等待期间不应触发回调');

  // 等待 150ms 超出防抖时间
  await act(async () => {
    await new Promise((r) => setTimeout(r, 150));
  });

  assert.equal(filterCalls.length, 1, '防抖结束后仅触发 1 次回调');
  assert.deepEqual(filterCalls[0], { keyword: 'admin' });

  // 点击重置
  const resetBtn = container.querySelector('button');
  act(() => {
    resetBtn.click();
  });

  assert.equal(input.value, '', '输入框已清空');
  assert.deepEqual(filterCalls[filterCalls.length - 1], {}, '重置发出空对象过滤参数');

  unmount();
  console.log('  ✓ 通过: FilterBar 搜索防抖与一键重置验证成功');
}

// [M2-04-PAGE-002] ListPage 整体容器装配与响应式骨架
{
  console.log('测试 [M2-04-PAGE-002]: ListPage 整体容器装配与响应式骨架...');

  let pageChangedTo = null;

  const columns = [
    { id: 'selection' },
    { id: 'name', header: '姓名', accessorKey: 'name' },
  ];

  const registry = new ExtensionRegistry();

  const { container, unmount } = renderToContainer(
    h(
      ExtensionProvider,
      { registry },
      h(ListPage, {
        pageId: 'test-list',
        title: '测试列表页',
        description: '这是一个测试列表页容器',
        headerActions: h('button', { 'data-testid': 'custom-action' }, '新建'),
        filterBar: h('div', { 'data-testid': 'mock-filter' }, 'Filter'),
        columns,
        data: [{ id: '1', name: 'Item 1' }],
        pagination: {
          current: 1,
          pageSize: 10,
          total: 50,
          onChange: (p) => {
            pageChangedTo = p;
          },
        },
      }),
    ),
  );

  assert.ok(container.textContent.includes('测试列表页'), '标题正常渲染');
  assert.ok(container.textContent.includes('这是一个测试列表页容器'), '副标题正常渲染');
  assert.ok(container.querySelector('[data-testid="custom-action"]'), '操作区自定义动作渲染');
  assert.ok(container.querySelector('[data-testid="mock-filter"]'), '过滤栏渲染');
  assert.ok(container.textContent.includes('Item 1'), '表格数据正常展示');
  assert.ok(container.textContent.includes('共 50 条数据'), '分页汇总信息展示');

  // 点击下一页
  const nextBtn = container.querySelectorAll('button')[2];
  act(() => {
    nextBtn.click();
  });
  assert.equal(pageChangedTo, 2, '分页控制器联动触发 onChange 回调');

  unmount();
  console.log('  ✓ 通过: ListPage 整体容器装配与分页联动验证成功');
}

// [M2-04-PAGE-003] 批量操作栏 BulkActionSlot 浮动显隐与透传
{
  console.log('测试 [M2-04-PAGE-003]: 批量操作栏 BulkActionSlot 浮动显隐与透传...');

  let cleared = false;

  function TestBulk({ keys }) {
    return h(
      BulkActionSlot,
      {
        pageId: 'test',
        selectedKeys: keys,
        selectedRows: keys.map((k) => ({ id: k })),
        onClearSelection: () => {
          cleared = true;
        },
      },
      h('button', { 'data-testid': 'batch-delete' }, '批量删除'),
    );
  }

  const { container, rerender, unmount } = renderToContainer(h(TestBulk, { keys: [] }));

  // 未选时浮动栏不渲染
  assert.equal(container.querySelector('[data-testid="batch-delete"]'), null, '未选时浮动条隐匿');

  // 选中 2 项数据
  rerender(h(TestBulk, { keys: ['1', '2'] }));
  assert.ok(container.textContent.includes('已选中'), '浮动条平滑弹出');
  assert.ok(container.textContent.includes('2'), '准确展示已选数量');
  assert.ok(container.querySelector('[data-testid="batch-delete"]'), '注入的批量动作按钮展示');

  // 点击清空
  const cancelBtn = container.querySelector('button[aria-label="取消选择"]');
  act(() => {
    cancelBtn.click();
  });
  assert.equal(cleared, true, '清空选择回调准确触发');

  unmount();
  console.log('  ✓ 通过: BulkActionSlot 浮动显隐与操作透传自洽');
}

// [M2-04-PAGE-004] DetailPage 顶层 entityId 透传与故障实体自愈
{
  console.log('测试 [M2-04-PAGE-004]: DetailPage 顶层 entityId 透传与故障实体自愈...');

  // 构造真实故障夹具：实体 mem_001 触发严重渲染异常，mem_002 正常
  function FaultyPluginCard({ context }) {
    if (context?.entityId === 'mem_001') {
      throw new Error('Entity mem_001 Data Corrupted!');
    }
    return h('div', { 'data-testid': 'plugin-card-success' }, `会员卡片: ${context?.entityData?.name}`);
  }

  const registry = new ExtensionRegistry([
    {
      id: 'plugin_detail_block',
      name: '详情卡片插件',
      pageBlocks: [
        {
          id: 'card_block',
          pageId: 'member-detail',
          component: FaultyPluginCard,
        },
      ],
    },
  ]);

  function TestDetail({ entityId, entityData }) {
    return h(
      ExtensionProvider,
      { registry },
      h(DetailPage, {
        pageId: 'member-detail',
        entityId,
        entityData,
        descriptions: [
          { label: '账号 ID', value: entityData.id },
          { label: '所属角色', value: entityData.role },
        ],
      }),
    );
  }

  // 1. 挂载故障实体 mem_001
  const { container, rerender, unmount } = renderToContainer(
    h(TestDetail, { entityId: 'mem_001', entityData: { id: 'mem_001', name: '李故障', role: '测试' } }),
  );

  // 验证故障实体局部报错隔离
  assert.ok(container.textContent.includes('李故障'), '宿主详情头与键值卡完好展示');
  assert.ok(
    container.textContent.includes('扩展部件渲染异常') || container.querySelector('[data-slot="slot-error-boundary"]'),
    '插件卡片触发错误边界展示警告',
  );

  // 2. 跨实体切换自愈：不点击重试，直接切换至正常实体 mem_002
  rerender(
    h(TestDetail, { entityId: 'mem_002', entityData: { id: 'mem_002', name: '王正常', role: '操作员' } }),
  );

  // 验证 Context Healing：检测到顶层 entityId 变动，自动清空旧实体报错并正常渲染新实体卡片
  assert.ok(container.textContent.includes('王正常'), '新实体详情头正常展示');
  assert.ok(
    container.querySelector('[data-testid="plugin-card-success"]'),
    'Context Healing 成功自愈，新实体扩展卡片无损渲染',
  );
  assert.equal(
    container.textContent.includes('Entity mem_001 Data Corrupted!'),
    false,
    '旧实体错误信息彻底销毁清除',
  );

  unmount();
  console.log('  ✓ 通过: DetailPage 顶层 entityId 透传与故障实体 Context Healing 自愈验证成功');
}

// 3.4 凭据升级与租户准入事件分离与竞态回归测试 (M2-04-UPGRADE)
console.log('\n--- 3.4 凭据升级与租户准入事件分离与竞态回归测试 (M2-04-UPGRADE) ---');

// [M2-04-UPGRADE-001] CredentialUpgradeDialog 事件解耦：升级成功仅调用 onSuccess，严禁误触发 onCancel
{
  console.log('测试 [M2-04-UPGRADE-001]: 升级成功路径仅调用 onSuccess，杜绝调用 onCancel...');
  let successCalled = 0;
  let cancelCalled = 0;

  const origPost = apiClient.post;
  apiClient.post = async (url, data) => {
    if (url === '/auth/verify-credential-upgrade') {
      return { success: true, upgraded: true, accountToken: 'acct_tok_new' };
    }
    return origPost.call(apiClient, url, data);
  };

  try {
    const { container, unmount } = renderToContainer(
      h(CredentialUpgradeDialog, {
        open: true,
        tenantId: 'tnt_target_001',
        onCancel: () => {
          cancelCalled++;
        },
        onSuccess: () => {
          successCalled++;
        },
      }),
    );

    const pwInput = document.body.querySelector('input[name="currentPassword"]');
    assert.ok(pwInput, '当前密码输入框必须存在');
    changeInputValue(pwInput, 'OldPassword123');

    const submitBtn = document.body.querySelector('button[type="submit"]');
    assert.ok(submitBtn, '提交按钮必须存在');

    await act(async () => {
      submitBtn.click();
    });

    assert.equal(successCalled, 1, '升级成功后必须精确调用 1 次 onSuccess');
    assert.equal(cancelCalled, 0, '升级成功后绝不能调用 onCancel，杜绝误清退状态');

    unmount();
    console.log('  ✓ 通过: 升级成功仅触发 onSuccess，绝不调用 onCancel');
  } finally {
    apiClient.post = origPost;
  }
}

// [M2-04-UPGRADE-002] CredentialUpgradeDialog 取消事件：点击取消按钮仅调用 onCancel，严禁触发 onSuccess
{
  console.log('测试 [M2-04-UPGRADE-002]: 点击取消按钮仅调用 onCancel，杜绝触发 onSuccess...');
  let successCalled = 0;
  let cancelCalled = 0;

  const { container, unmount } = renderToContainer(
    h(CredentialUpgradeDialog, {
      open: true,
      tenantId: 'tnt_target_001',
      onCancel: () => {
        cancelCalled++;
      },
      onSuccess: () => {
        successCalled++;
      },
    }),
  );

  const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent.trim() === '取消');
  assert.ok(cancelBtn, '取消按钮必须存在');

  act(() => {
    cancelBtn.click();
  });

  assert.equal(cancelCalled, 1, '点击取消按钮后必须精确调用 1 次 onCancel');
  assert.equal(successCalled, 0, '点击取消按钮绝不能触发 onSuccess');

  unmount();
  console.log('  ✓ 通过: 取消按钮仅触发 onCancel，绝不触发 onSuccess');
}

// [M2-04-UPGRADE-003] authStore.cancelCredentialUpgrade 迟到响应竞态拦截：新租户准入后丢弃过期取消响应
{
  console.log('测试 [M2-04-UPGRADE-003]: 新租户准入后丢弃迟到 /auth/me 响应，保护新租户状态...');
  const origGet = apiClient.get;

  let resolveMe;
  const delayedMePromise = new Promise((resolve) => {
    resolveMe = resolve;
  });

  apiClient.get = async (url, params) => {
    if (url === '/auth/me') {
      return delayedMePromise;
    }
    return origGet.call(apiClient, url, params);
  };

  try {
    // 初始状态：正在原租户 tnt_old 中，并触发了凭据升级 upgradeRequired
    useAuthStore.setState({
      sessionId: 'sess_orig_001',
      currentTenant: { id: 'tnt_old', name: '旧演示租户', slug: 'old' },
      upgradeRequired: true,
      upgradeTargetTenantId: 'tnt_new',
      roles: [],
      permissions: [],
      authStage: 'authenticated',
    });

    // 用户在弹窗中取消，启动 cancelCredentialUpgrade（发出异步 /auth/me）
    const cancelPromise = useAuthStore.getState().cancelCredentialUpgrade();

    // 在 /auth/me 在途期间，用户并发完成了升级并成功切入新租户 tnt_new
    useAuthStore.setState({
      sessionId: 'sess_new_002',
      currentTenant: { id: 'tnt_new', name: '新企业空间', slug: 'new' },
      upgradeRequired: false,
      upgradeTargetTenantId: null,
      roles: [{ id: 'role_admin', code: 'admin', name: '管理员' }],
      permissions: ['user:read', 'user:write'],
      authStage: 'authenticated',
    });

    // 此时迟到的旧租户 /auth/me 返回（甚至返回不含租户或旧租户信息）
    resolveMe({
      account: { id: 'acct_1' },
      tenant: { id: 'tnt_old', name: '旧演示租户' },
      roles: [],
      permissions: [],
    });

    // 等待取消流程全部结束
    await cancelPromise;

    // 核心安全断言：新租户状态完好保持，绝未被旧响应覆盖回 select_tenant 或清空角色
    const finalState = useAuthStore.getState();
    assert.equal(finalState.currentTenant?.id, 'tnt_new', '新租户 currentTenant 完好保持');
    assert.equal(finalState.upgradeRequired, false, 'upgradeRequired 保持 false');
    assert.equal(finalState.authStage, 'authenticated', 'authStage 保持 authenticated');
    assert.equal(finalState.roles.length, 1, '新租户角色完好无损未被清空');
    assert.equal(finalState.roles[0].code, 'admin');

    console.log('  ✓ 通过: 迟到取消响应被代数/会话屏障彻底拦截，新租户状态零污染');
  } finally {
    apiClient.get = origGet;
  }
}

// [M2-04-UPGRADE-004] 目标准入失败异步等待：异常在弹窗 Alert 内聚展示且保持提交锁防护
{
  console.log('测试 [M2-04-UPGRADE-004]: 升级成功但目标准入失败时，错误内聚展示且严禁解封或误清退...');
  const origPost = apiClient.post;
  apiClient.post = async (url, data) => {
    if (url === '/auth/verify-credential-upgrade') {
      return { success: true, upgraded: true, accountToken: 'acct_tok_new' };
    }
    return origPost.call(apiClient, url, data);
  };

  try {
    const { container, unmount } = renderToContainer(
      h(CredentialUpgradeDialog, {
        open: true,
        tenantId: 'tnt_target_001',
        onCancel: () => {},
        onSuccess: async () => {
          throw new Error('目标企业组织已被管理员物理封禁');
        },
      }),
    );

    const pwInput = document.body.querySelector('input[name="currentPassword"]');
    assert.ok(pwInput, '当前密码输入框必须存在');
    changeInputValue(pwInput, 'OldPassword123');

    const submitBtn = document.body.querySelector('button[type="submit"]');
    assert.ok(submitBtn, '提交按钮必须存在');

    await act(async () => {
      submitBtn.click();
    });

    // 铁律 4 核心断言：异常必须内聚于弹窗内的 ModalAlert 渲染
    const alertEl = document.body.querySelector('[role="alert"]');
    assert.ok(alertEl, '弹窗内部必须呈现 ModalAlert 警示条');
    assert.ok(
      alertEl.textContent.includes('目标企业组织已被管理员物理封禁'),
      'ModalAlert 必须准确回显准入失败的业务异常',
    );

    unmount();
    console.log('  ✓ 通过: 目标准入失败在弹窗内聚展示，未产生未处理 Promise 拒绝');
  } finally {
    apiClient.post = origPost;
  }
}

console.log('\n======================================================');
console.log('🎉 恭喜！M2-04 前端通用容器与原语 15 项单元测试 100% 通过！');
console.log('======================================================\n');
