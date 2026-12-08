import assert from 'node:assert/strict';
import {
  validatePermissionCodeFormat,
  validateManifestConflicts,
  ManifestConflictException,
  ManifestReservedNamespaceException,
  ManifestInvalidPermissionCodeException,
} from '../../dist/manifest/index.js';

export async function runManifestUnitTests() {
  console.log('[M0-UT] Running Manifest Unit Tests (M0-UT-018 ~ M0-UT-023)...');

  {
    const menu = {
      code: 'bpmn:ops',
      name: '流程运维',
      visibility: 'platform',
      i18n_name: { zh_cn: '流程运维', en_us: 'BPMN Operations' },
      groupCode: 'bpmn',
      groupLabel: '流程中台',
      path: '/bpmn/ops',
      icon: 'Activity',
      sortOrder: 10,
    };
    assert.equal(menu.code, 'bpmn:ops');
    assert.equal(menu.visibility, 'platform');
    assert.equal(menu.i18n_name.en_us, 'BPMN Operations');
    console.log('    ✓ M0-UT-018 passed');
  }

  {
    const menuPoint = { type: 'menu', code: 'org:dept:view', name: '查看部门树', menuCode: 'dept-mgmt' };
    const opPoint = { type: 'operation', code: 'org:dept:create', name: '新建部门', menuCode: 'dept-mgmt' };
    const fieldPoint = { type: 'field', code: 'member:salary:mask', name: '薪资脱敏', menuCode: 'member-mgmt' };

    assert.equal(menuPoint.type, 'menu');
    assert.equal(opPoint.type, 'operation');
    assert.equal(fieldPoint.type, 'field');
    assert.ok(menuPoint.name && opPoint.name && fieldPoint.name);
    console.log('    ✓ M0-UT-019 passed');
  }

  {
    const valids = ['bpmn:instance:terminate', 'org:department:delete', 'mkt:order:refund'];
    for (const code of valids) {
      const res = validatePermissionCodeFormat(code);
      assert.equal(res.valid, true, `Code [${code}] should be valid`);
    }

    const invalids = ['terminate', 'bpmn_instance_terminate', 'bpmn:', '::: ', 'a:b', 'a:b:c:d'];
    for (const code of invalids) {
      const res = validatePermissionCodeFormat(code);
      assert.equal(res.valid, false, `Code [${code}] should be invalid`);
    }
    console.log('    ✓ M0-UT-020 passed');
  }

  {
    assert.doesNotThrow(() => {
      validateManifestConflicts([
        {
          name: 'plugin-auth',
          manifest: {
            menus: [{ code: 'auth:users', name: '用户管理' }],
            points: [{ type: 'operation', code: 'auth:user:create', name: '创建用户' }],
          },
        },
        {
          name: 'plugin-bpmn',
          manifest: {
            menus: [{ code: 'bpmn:tasks', name: '待办任务' }],
            points: [{ type: 'operation', code: 'bpmn:task:claim', name: '认领任务' }],
          },
        },
      ]);
    });

    assert.throws(
      () => {
        validateManifestConflicts([
          {
            name: 'plugin-org',
            manifest: {
              menus: [
                { code: 'org:dept', name: '部门列表' },
                { code: 'org:dept', name: '部门管理' },
              ],
            },
          },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('内部存在重复声明的菜单编码'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          {
            name: 'plugin-org',
            manifest: {
              points: [
                { type: 'operation', code: 'org:dept:create', name: '新建' },
                { type: 'operation', code: 'org:dept:create', name: '新建2' },
              ],
            },
          },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('内部存在重复声明的权限编码'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          { name: 'plugin-a', manifest: { menus: [{ code: 'tools:system', name: 'A' }] } },
          { name: 'plugin-b', manifest: { menus: [{ code: 'tools:system', name: 'B' }] } },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('菜单编码冲突: 插件 [plugin-a] 与插件 [plugin-b]'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          { name: 'plugin-a', manifest: { points: [{ type: 'operation', code: 'sys:config:update', name: 'A' }] } },
          { name: 'plugin-b', manifest: { points: [{ type: 'operation', code: 'sys:config:update', name: 'B' }] } },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('权限点编码冲突: 插件 [plugin-a] 与插件 [plugin-b]'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          { name: 'score-plugin', manifest: { menus: [{ code: 'core:dashboard', name: 'Dashboard' }] } },
        ]);
      },
      (err) => err instanceof ManifestReservedNamespaceException && err.message.includes('微内核保留命名空间'),
    );
    assert.throws(
      () => {
        validateManifestConflicts([
          { name: 'score-plugin', manifest: { points: [{ type: 'operation', code: 'core:user:delete', name: 'Del' }] } },
        ]);
      },
      (err) => err instanceof ManifestReservedNamespaceException && err.message.includes('微内核保留命名空间'),
    );

    assert.doesNotThrow(() => {
      validateManifestConflicts([
        {
          name: 'kernel-system-module',
          isCore: true,
          manifest: {
            menus: [{ code: 'core:dashboard', name: 'Dashboard' }],
            points: [{ type: 'operation', code: 'core:user:delete', name: 'Delete User' }],
          },
        },
      ]);
    });

    assert.throws(
      () => {
        validateManifestConflicts([
          {
            name: 'plugin-bad-format',
            manifest: {
              points: [{ type: 'operation', code: 'terminate', name: '非法权限码' }],
            },
          },
        ]);
      },
      (err) => err instanceof ManifestInvalidPermissionCodeException && err.message.includes('格式非法'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          {
            name: 'plugin-bad-format-2',
            manifest: {
              points: [{ type: 'operation', code: 'a:b', name: '仅两段权限码' }],
            },
          },
        ]);
      },
      (err) => err instanceof ManifestInvalidPermissionCodeException && err.message.includes('格式非法'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          {
            name: 'plugin-duplicate-name',
            manifest: { menus: [{ code: 'tool:item1', name: '条目1' }] },
          },
          {
            name: 'plugin-duplicate-name',
            manifest: { menus: [{ code: 'tool:item1', name: '条目1' }] },
          },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('重复声明的同名插件清单条目'),
    );

    assert.throws(
      () => {
        validateManifestConflicts([
          { name: '', manifest: {} },
        ]);
      },
      (err) => err instanceof ManifestConflictException && err.message.includes('插件条目名称不能为空'),
    );

    console.log('    ✓ M0-UT-021 passed');
  }

  {
    const platformMenu = {
      code: 'platform:scheduler:ops',
      name: '调度任务运维',
      visibility: 'platform',
      i18n_name: { zh_cn: '调度运维', en_us: 'Scheduler Ops' },
    };
    assert.equal(platformMenu.visibility, 'platform');
    assert.equal(platformMenu.i18n_name.zh_cn, '调度运维');
    console.log('    ✓ M0-UT-022 passed');
  }

  {
    const sensitiveFieldPoint = {
      type: 'field',
      code: 'employee:bank_card:view',
      name: '银行卡完整卡号明文查看',
      menuCode: 'employee-mgmt',
    };
    assert.equal(sensitiveFieldPoint.type, 'field');
    assert.equal(sensitiveFieldPoint.menuCode, 'employee-mgmt');

    assert.equal(validatePermissionCodeFormat(null).valid, false);
    assert.equal(validatePermissionCodeFormat(undefined).valid, false);
    assert.equal(validatePermissionCodeFormat(123).valid, false);
    assert.equal(validatePermissionCodeFormat('a::b').valid, false);
    assert.equal(validatePermissionCodeFormat('a:b:c*').valid, false);

    assert.throws(
      () => validateManifestConflicts([{ name: '' }]),
      (err) => err instanceof ManifestConflictException && err.message.includes('插件条目名称不能为空'),
    );
    assert.throws(
      () => validateManifestConflicts([{ name: 123 }]),
      (err) => err instanceof ManifestConflictException && err.message.includes('插件条目名称不能为空'),
    );
    assert.throws(
      () => validateManifestConflicts([{ name: 'p1' }, { name: 'p1' }]),
      (err) => err instanceof ManifestConflictException && err.message.includes('重复声明的同名插件清单条目'),
    );
    assert.doesNotThrow(() => validateManifestConflicts([{ name: 'empty-p' }]));

    assert.throws(
      () => validateManifestConflicts([{ name: 'p1', manifest: { menus: [{ name: 'no-code' }] } }]),
      (err) => err instanceof ManifestConflictException && err.message.includes('无有效 code'),
    );

    assert.throws(
      () => validateManifestConflicts([{ name: 'p-undef', manifest: { points: [{ name: 'no-code' }] } }]),
      (err) => err instanceof ManifestInvalidPermissionCodeException,
    );

    assert.doesNotThrow(() => {
      validateManifestConflicts([
        {
          name: '@supertoolmarket/admin-core',
          isCore: true,
          manifest: {
            menus: [{ code: 'core:system', name: '系统管理' }],
            points: [{ type: 'operation', code: 'core:system:config', name: '系统配置' }],
          },
        },
      ]);
    });

    console.log('    ✓ M0-UT-023 passed');
  }
}

if (process.argv[1] && process.argv[1].endsWith('manifest.spec.mjs')) {
  runManifestUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

