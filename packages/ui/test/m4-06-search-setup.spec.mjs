import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyTenantMenuLayout,
  filterMenuByPermissions,
} from '../dist/components/sidebar/filterMenuByPermissions.js';
import { flattenSearchableMenus } from '../dist/components/search/GlobalSearchCommand.js';
import { validateRegisterPassword } from '../dist/pages/register/RegisterPage.js';

const SAMPLE_NAV = [
  { code: 'workbench', label: '工作台', path: '/', order: 10 },
  {
    code: 'system',
    label: '系统管理',
    path: '',
    order: 100,
    children: [
      {
        code: 'system_members',
        label: '成员管理',
        path: '/system/members',
        order: 110,
        requiresPermission: ['sys:member:list'],
      },
      {
        code: 'system_roles',
        label: '角色权限',
        path: '/system/roles',
        order: 120,
        requiresPermission: ['sys:role:list'],
      },
      {
        code: 'system_sessions',
        label: '会话管理',
        path: '/system/sessions',
        order: 138,
        requiresPermission: ['op:session:view'],
      },
    ],
  },
  {
    code: 'platform',
    label: '平台运营',
    path: '',
    order: 200,
    platformOnly: true,
    children: [
      {
        code: 'platform_tenants',
        label: '租户管理',
        path: '/platform/tenants',
        order: 210,
        platformOnly: true,
      },
    ],
  },
];

describe('M4-06 GlobalSearchCommand 菜单检索与 RegisterPage 校验', () => {
  it('flattenSearchableMenus 排除被 menuLayout 隐藏、无权限及非平台运营的 platformOnly 菜单', () => {
    const layoutApplied = applyTenantMenuLayout(SAMPLE_NAV, {
      overrides: [],
      disabledCodes: ['system_sessions'],
    });
    const filtered = filterMenuByPermissions(
      layoutApplied,
      ['sys:member:list'],
      { isPlatformOperator: false, deploymentMode: 'multiTenant' },
    );
    const searchable = flattenSearchableMenus(filtered);
    const codes = searchable.map((s) => s.code);

    assert.equal(codes.includes('workbench'), true);
    assert.equal(codes.includes('system_members'), true);
    assert.equal(codes.includes('system_roles'), false); // 无权限
    assert.equal(codes.includes('system_sessions'), false); // 被租户布局隐藏
    assert.equal(codes.includes('platform_tenants'), false); // platformOnly
  });

  it('validateRegisterPassword 校验密码长度与字母数字组合', () => {
    assert.ok(validateRegisterPassword('123'));
    assert.ok(validateRegisterPassword('abcdefgh'));
    assert.ok(validateRegisterPassword('12345678'));
    assert.equal(validateRegisterPassword('Pass1234'), null);
  });
});
