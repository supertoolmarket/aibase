import './setup-env.mjs';
import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import { ErrorCode, ExecutionMode } from '@supertoolmarket/ai-agent-core';
import {
  ApprovalCancellableQueryFacade,
  ApprovalDetailToolProvider,
  ApprovalForceTerminateToolProvider,
  ApprovalTransferTaskToolProvider,
  BPMN_PERMISSIONS,
  BpmnAiContributorService,
  ProcessDesignContextToolProvider,
  ProcessDesignToolProvider,
  ProcessListLaunchableToolProvider,
  ProcessStartFormToolProvider,
  ProcessStartToolProvider,
  TodoOverviewToolProvider,
  TodoQueryToolProvider,
} from '../dist/index.js';
import { compileProcessBlueprint } from '../dist/shared/process-blueprint-compiler.js';

test('compileProcessBlueprint compiles custom FormJS fields, permissions matrix, and conditional BPMN XML with DI', () => {
  const compiled = compileProcessBlueprint(
    {
      mode: 'draft',
      code: 'purchase_request',
      name: '采购申请',
      i18nName: { zh_cn: '采购申请', en_us: 'Purchase Request', ja_jp: '購買申請' },
      description: '员工采购申请审批',
      fields: [
        {
          key: 'applicantId',
          label: '申请人',
          labelI18n: { zh_cn: '申请人', en_us: 'Applicant' },
          type: 'userSelect',
          defaultToCurrentUser: true,
          required: true,
        },
        {
          key: 'deptId',
          label: '申请部门',
          labelI18n: { zh: '申请部门', en: 'Department' },
          type: 'deptSelect',
          defaultToCurrentDept: true,
          required: true,
        },
        {
          key: 'amount',
          label: '采购金额',
          labelI18n: { zh: '采购金额', en: 'Amount' },
          type: 'number',
          min: 1,
          required: true,
        },
        {
          key: 'category',
          label: '类别',
          type: 'select',
          options: [
            { value: 'it', label: 'IT 设备', labelI18n: { zh_cn: 'IT 设备', en_us: 'IT Equipment' } },
          ],
          required: true,
        },
        {
          key: 'attachments',
          label: '报价单',
          type: 'filepicker',
          multiple: true,
        },
        {
          key: 'financeNote',
          label: '财务备注',
          type: 'textarea',
          startHidden: true,
        },
      ],
      steps: [
        {
          id: 'dept_mgr',
          name: '部门负责人审批',
          approver: { type: 'dept_head', scope: 'primary' },
        },
        {
          id: 'finance_dir',
          name: '财务总监特批',
          approver: { type: 'role', roleNameOrId: 'finance_director' },
          condition: 'amount > 5000',
          conditionLabel: '金额 > 5000',
          editableFields: ['financeNote'],
        },
      ],
      policy: { allowStarterWithdraw: true, withdrawTimeLimitMinutes: 15 },
    },
    { finance_dir: { roleId: 'role_fin_dir' } },
  );

  assert.equal(compiled.formSchema.schemaVersion, 18);
  assert.deepEqual(compiled.i18nName, {
    zh_cn: '采购申请',
    en_us: 'Purchase Request',
    ja_jp: '購買申請',
  });

  const applicantComp = compiled.formSchema.components.find((c) => c.key === 'applicantId');
  assert.equal(applicantComp.type, 'userSelect');
  assert.equal(applicantComp.defaultValue, '${currentUser}');
  assert.deepEqual(applicantComp.labelI18n, { zh: '申请人', en: 'Applicant' });
  assert.equal(applicantComp.layout.columns, 8);

  const deptComp = compiled.formSchema.components.find((c) => c.key === 'deptId');
  assert.equal(deptComp.type, 'deptSelect');
  assert.equal(deptComp.defaultValue, '${currentDept}');

  const fileComp = compiled.formSchema.components.find((c) => c.key === 'attachments');
  assert.equal(fileComp.type, 'filepicker');
  assert.equal(fileComp.multiple, true);

  const selectComp = compiled.formSchema.components.find((c) => c.key === 'category');
  assert.deepEqual(selectComp.values[0].labelI18n, { zh: 'IT 设备', en: 'IT Equipment' });

  // Permissions matrix
  assert.equal(compiled.permissions.start.applicantId, 'required');
  assert.equal(compiled.permissions.start.financeNote, 'hidden');
  assert.equal(compiled.permissions.dept_mgr.applicantId, 'readonly');
  assert.equal(compiled.permissions.dept_mgr.financeNote, 'hidden');
  assert.equal(compiled.permissions.finance_dir.financeNote, 'editable');

  // BPMN XML + assignments + gateway + DI
  assert.match(compiled.bpmnXml, /<bpm6:i18n nameZh="采购申请" nameEn="Purchase Request" nameJa="購買申請" \/>/);
  assert.match(compiled.bpmnXml, /source="admin\.starterDeptHeads"/);
  assert.match(compiled.bpmnXml, /source="admin\.role"/);
  assert.match(compiled.bpmnXml, /role_fin_dir/);
  assert.match(compiled.bpmnXml, /<bpmn:exclusiveGateway id="gw_split_finance_dir"/);
  assert.match(compiled.bpmnXml, /\$\{amount > 5000\}/);
  assert.match(compiled.bpmnXml, /<bpmndi:BPMNShape id="finance_dir_di"/);
  assert.match(compiled.bpmnXml, /<bpmndi:BPMNEdge id="flow_skip_finance_dir_di"/);
  assert.equal(compiled.publishDto.advanced.allowStarterWithdraw, true);
  assert.equal(compiled.publishDto.advanced.withdrawTimeLimitMinutes, 15);
});

test('bpmn_get_design_context and bpmn_design_process enforce permissions, resolve identities, and persist draft/publish', async () => {
  const savedDrafts = [];
  const published = [];

  const spiRegistry = new KernelSpiRegistry();
  const facade = new ApprovalCancellableQueryFacade(undefined);
  const contributor = new BpmnAiContributorService(
    facade,
    new TodoOverviewToolProvider(facade),
    new TodoQueryToolProvider(facade),
    new ApprovalDetailToolProvider(facade),
    new ApprovalTransferTaskToolProvider(facade),
    new ApprovalForceTerminateToolProvider(),
    new ProcessListLaunchableToolProvider(facade),
    new ProcessStartFormToolProvider(facade),
    new ProcessStartToolProvider(facade),
    spiRegistry,
    undefined,
    { myTodo: async () => ({ total: 0, items: [] }) },
    undefined,
    {
      listDefs: async () => [{ code: 'leave_multi_form_demo', name: 'Employee Leave' }],
    },
    undefined,
    undefined,
    { getHistoricVariableInstances: async () => [] },
    { findTasks: async () => [] },
    undefined,
    undefined,
    {
      approverResolver: {
        listDesignDirectory: async () => ({
          roles: [{ id: 'role_fin', name: 'finance', displayName: 'Finance' }],
          groups: [{ id: 'grp_hr', name: 'HR Team' }],
          departments: [{ id: 'dept_rd', name: 'R&D', i18nName: { en_us: 'R&D Dept' } }],
          members: [{ id: 'm_alice', name: 'Alice' }],
        }),
        resolveRoleIdByKeyword: async (kw) => (kw.toLowerCase().includes('fin') ? 'role_fin' : null),
        resolveGroupIdByKeyword: async () => 'grp_hr',
        resolveUserId: async (id) => (id === 'Alice' ? 'm_alice' : null),
      },
    },
    new ProcessDesignContextToolProvider(facade),
    new ProcessDesignToolProvider(facade),
    {
      save: async (dto) => {
        savedDrafts.push(dto);
        return { code: dto.code, updatedAt: '2026-12-28T00:00:00.000Z' };
      },
    },
    {
      publish: async (dto) => {
        published.push(dto);
        return { id: 'def_new', code: dto.code, version: 1 };
      },
    },
    {
      list: async () => [{ code: 'finance', name: 'Finance', i18nName: { en_us: 'Finance' } }],
    },
  );
  contributor.onModuleInit();

  const tools = contributor.getAiContribution().tools;
  const ctxTool = tools.find((t) => t.name === 'bpmn_get_design_context');
  const designTool = tools.find((t) => t.name === 'bpmn_design_process');

  assert.ok(ctxTool);
  assert.ok(designTool);
  assert.equal(ctxTool.requiredOpCode, BPMN_PERMISSIONS.MODEL_MANAGE);
  assert.equal(designTool.requiredOpCode, BPMN_PERMISSIONS.MODEL_MANAGE);
  assert.equal(designTool.executionMode, ExecutionMode.HITL_CONFIRM);

  const execCtx = {
    tenantId: 't_demo',
    userId: 'm_admin',
    locale: 'en-US',
    extra: { rawContext: { user: { membershipId: 'm_admin' } } },
  };

  const designCtx = await ctxTool.execute({}, execCtx);
  assert.equal(designCtx.categories[0].code, 'finance');
  assert.equal(designCtx.directory.roles[0].id, 'role_fin');
  assert.equal(designCtx.directory.departments[0].name, 'R&D Dept');
  assert.ok(designCtx.supportedComponents.some((c) => c.type === 'userSelect'));

  // Reject form_user_field pointing to non-userSelect field
  await assert.rejects(
    () =>
      designTool.execute(
        {
          mode: 'draft',
          code: 'bad_flow',
          name: 'Bad Flow',
          fields: [{ key: 'title', label: 'Title', type: 'textfield' }],
          steps: [{ id: 's1', name: 'Review', approver: { type: 'form_user_field', fieldKey: 'title' } }],
        },
        execCtx,
      ),
    (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED,
  );

  // Draft save
  const draftRes = await designTool.execute(
    {
      mode: 'draft',
      code: 'purchase_demo',
      name: 'Purchase Demo',
      fields: [
        { key: 'applicantId', label: 'Applicant', type: 'userSelect', defaultToCurrentUser: true, required: true },
        { key: 'amount', label: 'Amount', type: 'number', required: true },
      ],
      steps: [
        { id: 'fin', name: 'Finance Approval', approver: { type: 'role', roleNameOrId: 'Finance' } },
      ],
    },
    execCtx,
  );
  assert.equal(draftRes.success, true);
  assert.equal(draftRes.mode, 'draft');
  assert.equal(savedDrafts.length, 1);
  assert.match(savedDrafts[0].bpmnXml, /role_fin/);

  // Publish save
  const pubRes = await designTool.execute(
    {
      mode: 'publish',
      code: 'purchase_pub',
      name: 'Purchase Published',
      fields: [{ key: 'amount', label: 'Amount', type: 'number', required: true }],
      steps: [{ id: 's1', name: 'Alice Review', approver: { type: 'users', namesOrIds: ['Alice'] } }],
    },
    execCtx,
  );
  assert.equal(pubRes.success, true);
  assert.equal(pubRes.mode, 'publish');
  assert.equal(pubRes.launchPath, '/bpm/launch');
  assert.equal(published.length, 1);
  assert.match(published[0].bpmnXml, /m_alice/);
});
