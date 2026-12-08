import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KernelSpiRegistry } from '../../../packages/core/dist/index.js';
import {
  BpmnSampleSeederService,
  buildExpenseSampleXml,
  buildLeaveMultiFormSampleXml,
} from '../dist/server/bpmn-sample-seeder.service.js';

describe('BpmnSampleSeederService', () => {
  it('registers and unregisters itself on KernelSpiRegistry lifecycle hooks', () => {
    const registry = new KernelSpiRegistry();
    const seeder = new BpmnSampleSeederService(registry);

    seeder.onModuleInit();
    assert.equal(registry.getSampleSeeders().length, 1);
    assert.equal(registry.getSampleSeeders()[0].key, 'bpmn-sample-workflows');

    seeder.onModuleDestroy();
    assert.equal(registry.getSampleSeeders().length, 0);
  });

  it('builds BPMN XML binding real seeded member IDs in assignment rules', () => {
    const tenant = {
      id: 'tnt_demo',
      slug: 'demo',
      name: 'Demo Org',
      isPrimaryDemo: true,
      departments: { rd: 'dept_rd', finance: 'dept_fin' },
      users: {
        adminMemberId: 'mem_lixiao',
        memberMemberId: 'mem_xiaowang',
        financeMemberId: 'mem_zhaomin',
      },
      memberRoleId: 'role_member',
      adminRoleId: 'role_admin',
    };

    const expXml = buildExpenseSampleXml(tenant);
    assert.ok(expXml.includes('id="expense_reimbursement_approval"'));
    assert.ok(expXml.includes('flowable:formKey="form:expense_apply"'));
    assert.ok(expXml.includes('mem_lixiao'));
    assert.ok(expXml.includes('mem_zhaomin'));

    const leaveXml = buildLeaveMultiFormSampleXml(tenant);
    assert.ok(leaveXml.includes('id="leave_multi_form_demo"'));
    assert.ok(leaveXml.includes('flowable:formKey="custom:leave_apply_demo"'));
    assert.ok(leaveXml.includes('flowable:formKey="form:leave_manager_demo"'));
    assert.ok(leaveXml.includes('flowable:formKey="custom:leave_hr_demo"'));
    assert.ok(leaveXml.includes('mem_lixiao'));
    assert.ok(leaveXml.includes('mem_zhaomin'));
  });

  it('grants member BPMN perms and idempotently publishes both configured and custom workflows only to primary demo tenants', async () => {
    const granted = [];
    const published = [];
    const existingDefs = [];
    let wrappedTenantId = null;

    const seeder = new BpmnSampleSeederService(
      undefined,
      {
        runWithExternalTransaction: async (_client, fn) => fn({}),
      },
      {
        publish: async (dto) => {
          published.push(dto);
          existingDefs.push({ code: dto.code });
          return { processDefinitionId: `pd_${dto.code}` };
        },
      },
      {
        listDefs: async () => [...existingDefs],
      },
    );

    const ctx = {
      mode: 'multiTenant',
      tenants: [
        {
          id: 'tnt_demo',
          slug: 'demo',
          name: '演示企业',
          isPrimaryDemo: true,
          departments: { rd: 'd_rd', finance: 'd_fin' },
          users: {
            adminMemberId: 'm_lixiao',
            memberMemberId: 'm_xiaowang',
            financeMemberId: 'm_zhaomin',
          },
          memberRoleId: 'r_member_demo',
          adminRoleId: 'r_admin_demo',
        },
        {
          id: 'tnt_acme',
          slug: 'acme',
          name: '创新企业',
          isPrimaryDemo: false,
          departments: {},
          users: {
            adminMemberId: 'm_zhanghua',
            memberMemberId: 'm_zhanghua',
            financeMemberId: 'm_zhanghua',
          },
          memberRoleId: 'r_member_acme',
          adminRoleId: 'r_admin_acme',
        },
      ],
      runInTenantSystemClient: async (tenantId, fn) => {
        wrappedTenantId = tenantId;
        return fn({});
      },
      grantRolePermissions: async (tenantId, roleId, perms) => {
        granted.push({ tenantId, roleId, perms });
      },
    };

    const firstRun = await seeder.seedSampleData(ctx);
    assert.equal(wrappedTenantId, 'tnt_demo');
    assert.equal(granted.length, 2);
    assert.deepEqual(granted[0].perms, [
      'bpmn:task:apply',
      'bpmn:task:todo',
      'bpmn:task:handle',
      'bpmn:task:done',
      'org:department:view',
      'sys:member:list',
    ]);
    assert.equal(published.length, 2);
    assert.equal(published[0].code, 'expense_reimbursement_approval');
    assert.equal(published[0].forms[0].code, 'expense_apply');
    assert.equal(published[0].forms[0].type, 'default');
    const expenseSchema = typeof published[0].forms[0].schema === 'string'
      ? JSON.parse(published[0].forms[0].schema)
      : published[0].forms[0].schema;
    const starterField = expenseSchema.components.find((c) => c.key === 'applicantId');
    assert.ok(starterField);
    assert.equal(starterField.type, 'userSelect');
    assert.equal(starterField.label, '发起人');
    assert.equal(starterField.defaultValue, '${currentUser}');
    const costDeptField = expenseSchema.components.find((c) => c.key === 'costDeptId');
    assert.ok(costDeptField);
    assert.equal(costDeptField.type, 'deptSelect');
    assert.equal(costDeptField.defaultValue, '${currentDept}');
    const directMgrField = expenseSchema.components.find((c) => c.key === 'directManagerId');
    assert.ok(directMgrField);
    assert.equal(directMgrField.defaultValue, undefined);
    assert.equal(published[1].code, 'leave_multi_form_demo');
    assert.deepEqual(
      published[1].forms.map((f) => `${f.type}:${f.code}`),
      ['custom:leave_apply_demo', 'default:leave_manager_demo', 'custom:leave_hr_demo'],
    );
    const managerForm = published[1].forms[1];
    assert.equal(managerForm.permissions?.Task_LeaveManager?.leaveDays, 'required');
    assert.equal(managerForm.permissions?.Task_LeaveManager?.managerRemark, 'editable');
    assert.equal(managerForm.permissions?.Task_LeaveManager?.reason, 'readonly');
    const hrForm = published[1].forms[2];
    assert.equal(hrForm.permissions?.Task_HrCalculate?.yearUsedDays, 'required');
    assert.equal(hrForm.permissions?.Task_HrCalculate?.yearTotalDays, 'required');
    assert.equal(hrForm.permissions?.Task_HrCalculate?.hrRemark, 'editable');
    assert.deepEqual(firstRun.seededItems, [
      'demo:expense_reimbursement_approval',
      'demo:leave_multi_form_demo',
    ]);

    // Second run must skip already-published workflow codes idempotently
    const secondRun = await seeder.seedSampleData(ctx);
    assert.equal(published.length, 2);
    assert.deepEqual(secondRun.seededItems, []);
  });
});
