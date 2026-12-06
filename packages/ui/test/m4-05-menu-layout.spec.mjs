import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyTenantMenuLayout,
  collectDisabledMenuPaths,
} from '../dist/components/sidebar/filterMenuByPermissions.js';

const SAMPLE_TREE = [
  { code: 'workbench', label: '工作台', path: '/', order: 10 },
  {
    code: 'system',
    label: '系统管理',
    path: '',
    order: 100,
    children: [
      { code: 'system_members', label: '成员管理', path: '/system/members', order: 110 },
      { code: 'system_roles', label: '角色权限', path: '/system/roles', order: 120 },
      { code: 'system_sessions', label: '会话管理', path: '/system/sessions', order: 138 },
      { code: 'system_menu_layout', label: '菜单管理', path: '/system/menu-layout', order: 139 },
    ],
  },
];

describe('M4-05 前端菜单布局融合与路由拦截', () => {
  it('applyTenantMenuLayout 支持重排、跨容器移动、禁用节点剔除与已裁剪插件容错', () => {
    const layout = {
      overrides: [
        { menuCode: 'system_roles', parentCode: 'system', groupCode: null, sortOrder: 10, disabled: false },
        { menuCode: 'system_members', parentCode: 'system', groupCode: null, sortOrder: 20, disabled: false },
        { menuCode: 'system_sessions', parentCode: 'system', groupCode: null, sortOrder: 30, disabled: true },
        // 已禁用插件的历史覆盖行应被忽略不报错
        { menuCode: 'plugin_removed_item', parentCode: 'system', groupCode: null, sortOrder: 40, disabled: false },
      ],
      disabledCodes: ['system_sessions'],
    };

    const merged = applyTenantMenuLayout(SAMPLE_TREE, layout);
    const system = merged.find((n) => n.code === 'system');
    assert.ok(system);
    assert.equal(system.children[0].code, 'system_roles');
    assert.equal(system.children[1].code, 'system_members');
    assert.equal(
      system.children.some((c) => c.code === 'system_sessions'),
      false,
    );
  });

  it('受保护菜单 system / system_menu_layout 即使覆盖行标记 disabled=true 也不会被隐藏', () => {
    const merged = applyTenantMenuLayout(SAMPLE_TREE, {
      overrides: [
        { menuCode: 'system', parentCode: null, groupCode: null, sortOrder: 100, disabled: true },
        { menuCode: 'system_menu_layout', parentCode: 'system', groupCode: null, sortOrder: 139, disabled: true },
      ],
      disabledCodes: ['system', 'system_menu_layout'],
    });
    const system = merged.find((n) => n.code === 'system');
    assert.ok(system);
    assert.ok(system.children.some((c) => c.code === 'system_menu_layout'));
  });

  it('collectDisabledMenuPaths 收集被隐藏菜单及其后代路由路径', () => {
    const treeWithDir = [
      ...SAMPLE_TREE,
      {
        code: 'bpm',
        label: '流程中台',
        path: '',
        order: 30,
        children: [
          { code: 'bpm_todo', label: '我的待办', path: '/bpm/todo', order: 10 },
          { code: 'bpm_models', label: '流程设计', path: '/bpm/models', order: 20 },
        ],
      },
    ];
    const disabledPaths = collectDisabledMenuPaths(treeWithDir, {
      overrides: [],
      disabledCodes: ['system_sessions', 'bpm'],
    });
    assert.equal(disabledPaths.has('/system/sessions'), true);
    assert.equal(disabledPaths.has('/bpm/todo'), true);
    assert.equal(disabledPaths.has('/bpm/models'), true);
    assert.equal(disabledPaths.has('/system/members'), false);
  });
});
