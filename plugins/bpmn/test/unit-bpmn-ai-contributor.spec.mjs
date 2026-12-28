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
  ProcessListLaunchableToolProvider,
  ProcessStartFormToolProvider,
  ProcessStartToolProvider,
  TodoOverviewToolProvider,
  TodoQueryToolProvider,
} from '../dist/index.js';

test('BpmnAiContributorService registers/unregisters via KernelSpiRegistry and enforces guards', async () => {
  const spiRegistry = new KernelSpiRegistry();
  const facadeNoBpmn = new ApprovalCancellableQueryFacade(undefined);
  const contributorNoBpmn = new BpmnAiContributorService(
    facadeNoBpmn,
    new TodoOverviewToolProvider(facadeNoBpmn),
    new TodoQueryToolProvider(facadeNoBpmn),
    new ApprovalDetailToolProvider(facadeNoBpmn),
    new ApprovalTransferTaskToolProvider(facadeNoBpmn),
    new ApprovalForceTerminateToolProvider(),
    undefined,
    undefined,
    undefined,
    spiRegistry,
  );
  contributorNoBpmn.onModuleInit();
  assert.equal(contributorNoBpmn.isBpmnAiReady(), false);
  assert.equal(spiRegistry.getAiContributors().length, 1);
  assert.deepEqual(contributorNoBpmn.getAiContribution().tools, []);
  contributorNoBpmn.onModuleDestroy();
  assert.equal(spiRegistry.getAiContributors().length, 0);

  // With BPMN services available
  const facadeWithBpmn = new ApprovalCancellableQueryFacade(undefined);
  const contributorWithBpmn = new BpmnAiContributorService(
    facadeWithBpmn,
    new TodoOverviewToolProvider(facadeWithBpmn),
    new TodoQueryToolProvider(facadeWithBpmn),
    new ApprovalDetailToolProvider(facadeWithBpmn),
    new ApprovalTransferTaskToolProvider(facadeWithBpmn),
    new ApprovalForceTerminateToolProvider(),
    undefined,
    undefined,
    undefined,
    spiRegistry,
    undefined,
    { myTodo: async () => ({ total: 0, items: [] }) },
    undefined,
    undefined,
    undefined,
    undefined,
    { getHistoricVariableInstances: async () => [] },
    { findTasks: async () => [] },
    undefined,
    { act: async () => ({ ok: true }) },
    { approverResolver: { resolveUserId: async (id) => id } },
  );
  contributorWithBpmn.onModuleInit();
  assert.equal(contributorWithBpmn.isBpmnAiReady(), true);
  const contribution = contributorWithBpmn.getAiContribution();
  const tools = contribution.tools;
  assert.deepEqual(
    tools.map((m) => m.name).sort(),
    [
      'approval_detail',
      'approval_force_terminate',
      'approval_transfer_task',
      'todo_overview',
      'todo_query',
    ],
  );
  assert.equal(contribution.skills.length, 2);
  assert.equal(contribution.promptFragments.length, 3);
  assert.equal(contribution.marketplaceGroups[0].pluginKey, 'bpmn-workflow-tools');

  const forceTerminate = tools.find((m) => m.name === 'approval_force_terminate');
  assert.equal(forceTerminate.executionMode, ExecutionMode.HUMAN_ONLY);
  assert.equal(forceTerminate.requiredOpCode, BPMN_PERMISSIONS.PROCESS_MONITOR);
  await assert.rejects(
    () => forceTerminate.execute({ processInstanceId: 'pi_1', reason: 'test' }, { tenantId: 't1', userId: 'm1' }),
    (err) => err?.code === ErrorCode.AI_HUMAN_ONLY_ACTION,
  );

  // Self-transfer rejection
  const transfer = tools.find((m) => m.name === 'approval_transfer_task');
  assert.equal(transfer.executionMode, ExecutionMode.HITL_CONFIRM);
  assert.equal(transfer.requiredOpCode, BPMN_PERMISSIONS.TASK_HANDLE);
  await assert.rejects(
    () =>
      transfer.execute(
        { taskId: 'task_1', targetUserId: 'm1', reason: 'self' },
        { tenantId: 't1', userId: 'm1', extra: { rawContext: { user: { membershipId: 'm1' } } } },
      ),
    (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED,
  );
});

test('BpmnAiContributorService contributes and executes conversational process launch tools', async () => {
  const launchedCalls = [];
  const defs = [
    {
      id: 'def_expense',
      code: 'expense_reimbursement_approval',
      procDefKey: 'expense_reimbursement_approval',
      name: '企业差旅及费用报销审批',
      groupCode: 'finance',
      groupName: '财务报销',
      description: '差旅报销审批',
      startFormKey: 'form:expense_apply',
      version: 1,
    },
    {
      id: 'def_leave',
      code: 'leave_multi_form_demo',
      procDefKey: 'leave_multi_form_demo',
      name: '员工请假',
      groupCode: 'hr',
      groupName: '人事行政',
      description: '员工请假流程',
      startFormKey: 'custom:leave_apply_demo',
      version: 1,
    },
  ];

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
    {
      launch: async (defId, dto) => {
        launchedCalls.push({ defId, dto });
        return { id: 'pi_new_1', name: dto.name || '员工请假', businessStatus: 'RUNNING' };
      },
    },
    {
      listLaunchable: async () => defs,
      getLaunchableDef: async (keyOrId) =>
        defs.find((d) => (d.procDefKey || d.code || d.key) === keyOrId || d.id === keyOrId) ?? null,
    },
    {
      preview: async () => ({ previewToken: 'tok_preview_1', targets: [] }),
    },
    {
      startContext: async (procDefId) => {
        if (procDefId === 'def_expense') {
          return {
            formKey: 'form:expense_apply',
            access: {},
            schema: {
              components: [
                { type: 'text', id: 'intro', text: 'Intro' },
                { type: 'userSelect', key: 'applicantId', label: '发起人', defaultValue: '${currentUser}', validate: { required: true } },
                { type: 'deptSelect', key: 'costDeptId', label: '费用归属部门', defaultValue: '${currentDept}', validate: { required: true } },
                { type: 'userSelect', key: 'directManagerId', label: '直属审批主管', validate: { required: true } },
                { type: 'number', key: 'amount', label: '报销总金额', defaultValue: 1200, validate: { required: true } },
                { type: 'textarea', key: 'reason', label: '费用明细与事由说明', validate: { required: true } },
              ],
            },
          };
        }
        return {
          formKey: 'custom:leave_apply_demo',
          access: {},
          variables: [
            { key: 'applicantId', label: { zh_cn: '发起人' }, type: 'string', required: true },
            { key: 'applicantDeptId', label: { zh_cn: '发起人部门' }, type: 'string', required: true },
            { key: 'handoverUserId', label: { zh_cn: '工作交接人' }, type: 'string', required: false },
            { key: 'leaveType', label: { zh_cn: '请假类型' }, type: 'string', required: true },
            { key: 'startDate', label: { zh_cn: '开始日期' }, type: 'string', required: true },
            { key: 'endDate', label: { zh_cn: '结束日期' }, type: 'string', required: true },
            { key: 'requestedDays', label: { zh_cn: '申请天数' }, type: 'number', required: true },
            { key: 'leaveDays', label: { zh_cn: '核准天数' }, type: 'number', required: false },
            { key: 'reason', label: { zh_cn: '请假事由' }, type: 'string', required: true },
          ],
        };
      },
    },
    { getHistoricVariableInstances: async () => [] },
    { findTasks: async () => [] },
    undefined,
    { act: async () => ({ ok: true }) },
    {
      approverResolver: {
        resolveUserNames: async (ids) => Object.fromEntries(ids.map((id) => [id, '张三'])),
        resolveStarterDeptHeads: async () => ({ deptIds: ['dept_rd'] }),
        resolveDirectManager: async () => 'mgr_1',
        resolveMemberGroupIds: async () => ['grp_staff'],
        resolveUserId: async (id) => (id.startsWith('m_') || id.startsWith('mgr_') ? id : null),
        resolveUserIdsByKeyword: async (kw) => (kw === '李四' ? ['m_lisi'] : kw === '重名' ? ['m_1', 'm_2'] : []),
      },
    },
  );

  contributor.onModuleInit();
  const contribution = contributor.getAiContribution();
  const tools = contribution.tools;

  assert.deepEqual(
    tools.map((m) => m.name).sort(),
    [
      'approval_detail',
      'approval_force_terminate',
      'approval_transfer_task',
      'bpmn_get_process_start_form',
      'bpmn_list_launchable_processes',
      'bpmn_start_process',
      'todo_overview',
      'todo_query',
    ],
  );
  assert.equal(contribution.skills.length, 2);
  for (const skill of contribution.skills) {
    for (const reqTool of skill.requiredTools) {
      assert.ok(tools.some((t) => t.name === reqTool), `Missing tool ${reqTool} for skill ${skill.id}`);
    }
  }
  assert.deepEqual(
    contribution.promptFragments.map((p) => p.key).sort(),
    ['bpmn:approval-safety', 'bpmn:process-design', 'bpmn:process-launch'],
  );
  assert.equal(contribution.marketplaceGroups[0].managedToolNames.length, 8);

  const ctx = {
    tenantId: 't1',
    userId: 'm_zhangsan',
    idempotencyKey: 'idem_launch_1',
    extra: { rawContext: { user: { membershipId: 'm_zhangsan' } } },
  };

  // List & keyword filter (CatalogDef shape without .key must resolve procDefKey/code, never "undefined")
  const listTool = tools.find((m) => m.name === 'bpmn_list_launchable_processes');
  assert.equal(listTool.requiredOpCode, BPMN_PERMISSIONS.TASK_APPLY);
  const listRes = await listTool.execute({ keyword: '请假' }, ctx);
  assert.equal(listRes.total, 1);
  assert.equal(listRes.items[0].key, 'leave_multi_form_demo');
  assert.notEqual(listRes.items[0].key, 'undefined');

  // Dynamic form extraction (components)
  const formTool = tools.find((m) => m.name === 'bpmn_get_process_start_form');
  const expenseForm = await formTool.execute({ processKeyOrId: 'expense_reimbursement_approval' }, ctx);
  assert.equal(expenseForm.autoFilledDefaults.applicantId, 'm_zhangsan');
  assert.equal(expenseForm.autoFilledDefaults.costDeptId, 'dept_rd');
  assert.equal(expenseForm.autoFilledDefaults.directManagerId, 'mgr_1');
  assert.equal(expenseForm.fields.some((f) => f.key === 'intro'), false);

  // Custom form extraction (variables)
  const leaveForm = await formTool.execute({ processKeyOrId: 'leave_multi_form_demo' }, ctx);
  assert.equal(leaveForm.autoFilledDefaults.applicantId, 'm_zhangsan');
  assert.equal(leaveForm.autoFilledDefaults.applicantDeptId, 'dept_rd');
  const leaveTypeField = leaveForm.fields.find((f) => f.key === 'leaveType');
  assert.ok(leaveTypeField?.options?.some((o) => o.value === 'annual'));

  // Start process HITL mode + missing required validation + auto-fill + leaveDays sync + idempotency key
  const startTool = tools.find((m) => m.name === 'bpmn_start_process');
  assert.equal(startTool.executionMode, ExecutionMode.HITL_CONFIRM);
  await assert.rejects(
    () =>
      startTool.execute(
        {
          processKeyOrId: 'leave_multi_form_demo',
          variables: { leaveType: 'annual', startDate: '2026-12-27', endDate: '2026-12-28', requestedDays: 2 },
        },
        ctx,
      ),
    (err) => err?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED && String(err?.message).includes('reason'),
  );

  const launchOut = await startTool.execute(
    {
      processKeyOrId: 'leave_multi_form_demo',
      title: '张三请假申请',
      variables: {
        leaveType: 'annual',
        startDate: '2026-12-27',
        endDate: '2026-12-28',
        requestedDays: 2,
        reason: '家里有事',
        handoverUserId: '李四',
      },
    },
    ctx,
  );
  assert.equal(launchOut.success, true);
  assert.equal(launchOut.processInstanceId, 'pi_new_1');
  assert.equal(launchedCalls.length, 1);
  assert.equal(launchedCalls[0].defId, 'def_leave');
  assert.deepEqual(launchedCalls[0].dto.assignment, {
    previewToken: 'tok_preview_1',
    nextAssignees: [],
    requestKey: 'idem_launch_1',
  });
  assert.equal(launchedCalls[0].dto.variables.applicantId, 'm_zhangsan');
  assert.equal(launchedCalls[0].dto.variables.applicantDeptId, 'dept_rd');
  assert.equal(launchedCalls[0].dto.variables.handoverUserId, 'm_lisi');
  assert.equal(launchedCalls[0].dto.variables.leaveDays, 2);
});

test('BpmnAiContributorService resolves locale-aware process, applicant, department, and form i18n names for en-US', async () => {
  const defs = [
    {
      id: 'def_leave',
      code: 'leave_multi_form_demo',
      procDefKey: 'leave_multi_form_demo',
      name: '员工请假',
      i18nName: { zh_cn: '员工请假', en_us: 'Employee Leave', ja_jp: '従業員休暇申請' },
      groupCode: 'hr',
      groupName: '人事行政',
      description: '员工请假流程',
      i18nDescription: {
        zh_cn: '员工请假流程',
        en_us: 'Employee leave approval workflow',
        ja_jp: '従業員休暇承認フロー',
      },
      startFormKey: 'custom:leave_apply_demo',
      version: 1,
    },
  ];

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
    {
      launch: async (_defId, dto) => ({
        id: 'pi_en_1',
        name: dto.name || 'Employee Leave',
        businessStatus: 'RUNNING',
      }),
    },
    {
      listLaunchable: async () => defs,
      getLaunchableDef: async (keyOrId) =>
        defs.find((d) => (d.procDefKey || d.code) === keyOrId || d.id === keyOrId) ?? null,
    },
    undefined,
    {
      startContext: async () => ({
        formKey: 'custom:leave_apply_demo',
        variables: [
          {
            key: 'leaveType',
            label: { zh_cn: '请假类型', en_us: 'Leave Type' },
            type: 'string',
            required: true,
          },
          {
            key: 'requestedDays',
            label: { zh_cn: '申请天数', en_us: 'Requested Days' },
            type: 'number',
            required: true,
          },
        ],
      }),
    },
    { getHistoricVariableInstances: async () => [] },
    { findTasks: async () => [] },
    undefined,
    { act: async () => ({ ok: true }) },
    {
      approverResolver: {
        getVariableContext: async () => ({
          applicant: {
            id: 'm_lixiao',
            name: { __i18n: true, default: '李肖', zh_cn: '李肖', en_us: 'Li Xiao' },
            dept: { __i18n: true, default: '研发部', zh_cn: '研发部', en_us: 'R&D Department' },
          },
        }),
        resolveStarterDeptHeads: async () => ({ deptIds: ['dept_rd'] }),
        resolveMemberGroupIds: async () => ['grp_hr'],
        resolveUserNames: async () => ({ m_lixiao: '李肖' }),
      },
    },
  );
  contributor.onModuleInit();

  const tools = contributor.getAiContribution().tools;
  const listTool = tools.find((t) => t.name === 'bpmn_list_launchable_processes');
  const formTool = tools.find((t) => t.name === 'bpmn_get_process_start_form');
  const startTool = tools.find((t) => t.name === 'bpmn_start_process');

  const ctx = {
    tenantId: 't_demo',
    userId: 'm_lixiao',
    locale: 'en-US',
    extra: { rawContext: { user: { membershipId: 'm_lixiao' } } },
  };

  const listOut = await listTool.execute({ keyword: 'leave' }, ctx);
  assert.equal(listOut.total, 1);
  assert.equal(listOut.items[0].name, 'Employee Leave');
  assert.equal(listOut.items[0].description, 'Employee leave approval workflow');

  const formOut = await formTool.execute({ processKeyOrId: 'leave_multi_form_demo' }, ctx);
  assert.equal(formOut.processName, 'Employee Leave');
  assert.equal(formOut.starterProfile.name, 'Li Xiao');
  assert.equal(formOut.starterProfile.primaryDeptName, 'R&D Department');
  assert.equal(formOut.fields.find((f) => f.key === 'leaveType').label, 'Leave Type');
  assert.equal(
    formOut.fields.find((f) => f.key === 'leaveType').options.find((o) => o.value === 'annual').label,
    'Annual Leave',
  );
  assert.equal(formOut.fields.find((f) => f.key === 'requestedDays').label, 'Requested Days');

  const startOut = await startTool.execute(
    {
      processKeyOrId: 'leave_multi_form_demo',
      title: 'Annual Leave Request',
      variables: { leaveType: 'annual', requestedDays: 2 },
    },
    ctx,
  );
  assert.equal(startOut.processName, 'Employee Leave');
});
