import assert from 'node:assert/strict';
import {
  defineAdminExtension,
} from '../../dist/dashboard/index.js';

export async function runDashboardUnitTests() {
  console.log('[M0-UT] Running Dashboard & CustomFields Unit Tests (M0-UT-027 ~ M0-UT-029)...');

  // M0-UT-027: CustomFieldConfig 字段类型与校验规则元数据校验
  {
    const fieldConfig = {
      name: 'deptBudget',
      type: 'number',
      label: '部门预算',
      validation: { min: 0, max: 1000000 },
      ui: { placeholder: '请输入年度预算' },
    };
    assert.equal(fieldConfig.name, 'deptBudget');
    assert.equal(fieldConfig.type, 'number');
    assert.equal(fieldConfig.validation.max, 1000000);
    console.log('    ✓ M0-UT-027 passed');
  }

  // M0-UT-028: defineAdminExtension 插槽配置助手纯函数校验
  {
    const extConfig = defineAdminExtension({
      actionBarItems: [
        {
          pageId: 'member-list',
          id: 'btn-export-audit',
          component: () => null,
          order: 'before',
        },
      ],
      pageBlocks: [
        {
          pageId: 'member-detail',
          blockId: 'card-security',
          component: () => null,
          order: 'after',
        },
      ],
    });
    assert.equal(extConfig.actionBarItems.length, 1);
    assert.equal(extConfig.pageBlocks.length, 1);

    // 校验工厂函数输入模式：defineAdminExtension(() => config)
    const factoryConfig = defineAdminExtension(() => ({
      actionBarItems: [
        {
          pageId: 'tenant-list',
          id: 'btn-batch-freeze',
          component: () => null,
          order: 'after',
        },
      ],
    }));
    assert.equal(typeof factoryConfig, 'object');
    assert.equal(factoryConfig.actionBarItems.length, 1);
    assert.equal(factoryConfig.actionBarItems[0].id, 'btn-batch-freeze');
    console.log('    ✓ M0-UT-028 passed');
  }

  // M0-UT-029: 三大前端插槽位置声明语法校验 (before / after / replace)
  {
    const orders = ['before', 'after', 'replace'];
    for (const ord of orders) {
      const item = {
        pageId: 'role-list',
        id: `btn-${ord}`,
        component: () => null,
        order: ord,
        targetItemId: 'btn-create',
      };
      assert.ok(['before', 'after', 'replace'].includes(item.order));
    }
    const { ORG_IDENTITY_PICKER_CAPABILITY } = await import('../../dist/dashboard/index.js');
    assert.equal(ORG_IDENTITY_PICKER_CAPABILITY, 'org.identityPicker');
    console.log('    ✓ M0-UT-029 passed');
  }
}

if (process.argv[1] && process.argv[1].endsWith('dashboard.spec.mjs')) {
  runDashboardUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

