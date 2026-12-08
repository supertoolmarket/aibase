import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type {
  PluginSampleSeedContext,
  PluginSampleSeederSPI,
  PluginSampleSeedResult,
  SampleSeedTenantInfo,
} from '@supertoolmarket/admin-common';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import {
  ApprovalDefsService,
  DatabaseService,
  IntegratedPublishService,
} from '@supertoolmarket/bpmn-engine';
import { runInSystemEngineTenant } from './engine-tenant-context.js';

const MEMBER_BPMN_PERMS = [
  'bpmn:task:apply',
  'bpmn:task:todo',
  'bpmn:task:handle',
  'bpmn:task:done',
  'org:department:view',
  'sys:member:list',
];

const EXPENSE_APPLY_FORM_SCHEMA = {
  type: 'default',
  id: 'expense_apply',
  schemaVersion: 18,
  components: [
    {
      type: 'text',
      id: 'Field_exp_title',
      text: '### 差旅与费用报销申请\n请如实填写费用明细与天数，单笔金额超过 **5000 元** 将自动流转财务总监特批。',
    },
    {
      type: 'userSelect',
      id: 'Field_applicantId',
      key: 'applicantId',
      label: '发起人',
      description: '默认当前登录人员，可手动修改',
      defaultValue: '${currentUser}',
      validate: { required: true },
    },
    {
      type: 'deptSelect',
      id: 'Field_costDept',
      key: 'costDeptId',
      label: '费用归属部门',
      description: '默认当前登录人部门，可手动修改',
      defaultValue: '${currentDept}',
      validate: { required: true },
    },
    {
      type: 'userSelect',
      id: 'Field_directManager',
      key: 'directManagerId',
      label: '直属审批主管',
      description: '请选择直属部门主管',
      validate: { required: true },
    },
    {
      type: 'select',
      id: 'Field_expenseType',
      key: 'expenseType',
      label: '费用类型',
      defaultValue: 'travel',
      values: [
        { label: '差旅费 (住宿/交通/补贴)', value: 'travel' },
        { label: '业务招待费', value: 'entertainment' },
        { label: '研发/办公零星采购', value: 'procurement' },
      ],
      validate: { required: true },
    },
    {
      type: 'select',
      id: 'Field_cityTier',
      key: 'cityTier',
      label: '出差城市等级',
      defaultValue: 'tier1',
      values: [
        { label: '一线城市 (北上广深等)', value: 'tier1' },
        { label: '其他城市', value: 'other' },
      ],
    },
    {
      type: 'number',
      id: 'Field_travelDays',
      key: 'travelDays',
      label: '出差天数 (天)',
      defaultValue: 2,
      validate: { required: true, min: 1, max: 60 },
    },
    {
      type: 'number',
      id: 'Field_amount',
      key: 'amount',
      label: '报销总金额 (元)',
      defaultValue: 1200,
      validate: { required: true, min: 1 },
    },
    {
      type: 'textarea',
      id: 'Field_reason',
      key: 'reason',
      label: '费用明细与事由说明',
      validate: { required: true, minLength: 5 },
    },
  ],
};

const LEAVE_MANAGER_FORM_SCHEMA = {
  type: 'default',
  id: 'leave_manager_demo',
  schemaVersion: 18,
  components: [
    {
      type: 'text',
      id: 'Field_header_mgr',
      layout: { row: 'Row_mgr_intro' },
      text: '请核实申请人、所属部门、请假类型与周期，并填写最终核准天数与审批说明（核准天数 > 3 天需总监复核）。',
    },
    {
      type: 'userSelect',
      id: 'Field_mgr_applicantId',
      key: 'applicantId',
      label: '发起人',
      disabled: true,
      layout: { row: 'Row_mgr_person', columns: 8 },
    },
    {
      type: 'deptSelect',
      id: 'Field_mgr_applicantDeptId',
      key: 'applicantDeptId',
      label: '发起人部门',
      disabled: true,
      layout: { row: 'Row_mgr_person', columns: 8 },
    },
    {
      type: 'select',
      id: 'Field_mgr_leaveType',
      key: 'leaveType',
      label: '请假类型',
      disabled: true,
      layout: { row: 'Row_mgr_type', columns: 8 },
      values: [
        { label: '年假', value: 'annual' },
        { label: '调休', value: 'comp' },
        { label: '事假', value: 'personal' },
        { label: '病假', value: 'sick' },
        { label: '婚/产/其他', value: 'other' },
      ],
    },
    {
      type: 'userSelect',
      id: 'Field_mgr_handoverUserId',
      key: 'handoverUserId',
      label: '工作交接人',
      disabled: true,
      layout: { row: 'Row_mgr_type', columns: 8 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_startDate',
      key: 'startDate',
      label: '开始日期',
      disabled: true,
      layout: { row: 'Row_mgr_dates', columns: 8 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_endDate',
      key: 'endDate',
      label: '结束日期',
      disabled: true,
      layout: { row: 'Row_mgr_dates', columns: 8 },
    },
    {
      type: 'number',
      id: 'Field_mgr_requestedDays',
      key: 'requestedDays',
      label: '原申请天数 (天)',
      disabled: true,
      layout: { row: 'Row_mgr_days', columns: 8 },
    },
    {
      type: 'number',
      id: 'Field_mgr_leaveDays',
      key: 'leaveDays',
      label: '最终核准天数 (天)',
      layout: { row: 'Row_mgr_days', columns: 8 },
      validate: { required: true, min: 0.5 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_contactPhone',
      key: 'contactPhone',
      label: '紧急联系电话',
      disabled: true,
      layout: { row: 'Row_mgr_contact' },
    },
    {
      type: 'textarea',
      id: 'Field_mgr_reason',
      key: 'reason',
      label: '请假事由',
      disabled: true,
      layout: { row: 'Row_mgr_reason' },
    },
    {
      type: 'textarea',
      id: 'Field_mgr_managerRemark',
      key: 'managerRemark',
      label: '经理核准说明',
      layout: { row: 'Row_mgr_remark' },
    },
  ],
};

function escapeXmlAttrJson(obj: Record<string, unknown>): string {
  return JSON.stringify(obj)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildAssignmentXml(userIds: string[], ruleId: string): string {
  const validIds = userIds.filter(Boolean);
  if (validIds.length === 0) {
    return `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union">
          <bpm6:rules ruleId="${ruleId}" source="admin.starter" sourceVersion="1" />
        </bpm6:assignment>`;
  }
  const cfg = escapeXmlAttrJson({ userIds: validIds });
  return `<bpm6:assignment schemaVersion="3" handlingMode="assign" combination="union">
          <bpm6:rules ruleId="${ruleId}" source="admin.users" sourceVersion="1" config="${cfg}" />
        </bpm6:assignment>`;
}

export function buildExpenseSampleXml(tenant: SampleSeedTenantInfo): string {
  const mgrRule = buildAssignmentXml([tenant.users.adminMemberId], 'rule_exp_mgr');
  const dirRule = buildAssignmentXml([tenant.users.adminMemberId], 'rule_exp_director');
  const finRule = buildAssignmentXml([tenant.users.financeMemberId], 'rule_exp_audit');

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  xmlns:flowable="http://flowable.org/bpmn"
  xmlns:bpm6="http://gocats.io/schema/bpm6"
  id="Definitions_ExpenseApproval"
  targetNamespace="http://gocats.io/bpmn/finance">

  <bpmn:process id="expense_reimbursement_approval" name="企业差旅及费用报销审批" isExecutable="true">
    <bpmn:documentation>填写报销部门、出差天数与报销金额；单笔超过 5000 元自动升级至财务总监特批。</bpmn:documentation>

    <bpmn:startEvent id="StartEvent_Expense" name="提交报销申请" flowable:initiator="starter" flowable:formKey="form:expense_apply">
      <bpmn:outgoing>Flow_exp_1</bpmn:outgoing>
    </bpmn:startEvent>

    <bpmn:userTask id="Task_DeptManager" name="直属主管审批" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        ${mgrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_1</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_2</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:exclusiveGateway id="Gateway_Amount" name="金额判断是否特批" default="Flow_exp_normal">
      <bpmn:incoming>Flow_exp_2</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_high</bpmn:outgoing>
      <bpmn:outgoing>Flow_exp_normal</bpmn:outgoing>
    </bpmn:exclusiveGateway>

    <bpmn:userTask id="Task_FinanceDirector" name="财务总监特批 (&gt;5000元)" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        ${dirRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_high</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_dir_to_audit</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:userTask id="Task_FinanceAudit" name="财务出纳复核打款" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        ${finRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_normal</bpmn:incoming>
      <bpmn:incoming>Flow_exp_dir_to_audit</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_end</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:endEvent id="EndEvent_Expense" name="报销归档完成">
      <bpmn:incoming>Flow_exp_end</bpmn:incoming>
    </bpmn:endEvent>

    <bpmn:sequenceFlow id="Flow_exp_1" sourceRef="StartEvent_Expense" targetRef="Task_DeptManager" />
    <bpmn:sequenceFlow id="Flow_exp_2" sourceRef="Task_DeptManager" targetRef="Gateway_Amount" />
    <bpmn:sequenceFlow id="Flow_exp_high" name="amount &gt; 5000" sourceRef="Gateway_Amount" targetRef="Task_FinanceDirector">
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">\${amount &gt; 5000}</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="Flow_exp_normal" name="amount &lt;= 5000 (默认)" sourceRef="Gateway_Amount" targetRef="Task_FinanceAudit" />
    <bpmn:sequenceFlow id="Flow_exp_dir_to_audit" sourceRef="Task_FinanceDirector" targetRef="Task_FinanceAudit" />
    <bpmn:sequenceFlow id="Flow_exp_end" sourceRef="Task_FinanceAudit" targetRef="EndEvent_Expense" />
  </bpmn:process>

  <bpmndi:BPMNDiagram id="BPMNDiagram_Expense">
    <bpmndi:BPMNPlane id="BPMNPlane_Expense" bpmnElement="expense_reimbursement_approval">
      <bpmndi:BPMNShape id="StartEvent_Expense_di" bpmnElement="StartEvent_Expense">
        <dc:Bounds x="160" y="162" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_DeptManager_di" bpmnElement="Task_DeptManager">
        <dc:Bounds x="260" y="140" width="110" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Gateway_Amount_di" bpmnElement="Gateway_Amount" isMarkerVisible="true">
        <dc:Bounds x="435" y="155" width="50" height="50" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_FinanceDirector_di" bpmnElement="Task_FinanceDirector">
        <dc:Bounds x="550" y="260" width="120" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_FinanceAudit_di" bpmnElement="Task_FinanceAudit">
        <dc:Bounds x="730" y="140" width="110" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="EndEvent_Expense_di" bpmnElement="EndEvent_Expense">
        <dc:Bounds x="902" y="162" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_exp_1_di" bpmnElement="Flow_exp_1">
        <di:waypoint x="196" y="180" />
        <di:waypoint x="260" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_exp_2_di" bpmnElement="Flow_exp_2">
        <di:waypoint x="370" y="180" />
        <di:waypoint x="435" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_exp_high_di" bpmnElement="Flow_exp_high">
        <di:waypoint x="460" y="205" />
        <di:waypoint x="460" y="300" />
        <di:waypoint x="550" y="300" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_exp_normal_di" bpmnElement="Flow_exp_normal">
        <di:waypoint x="485" y="180" />
        <di:waypoint x="730" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_exp_dir_to_audit_di" bpmnElement="Flow_exp_dir_to_audit">
        <di:waypoint x="670" y="300" />
        <di:waypoint x="785" y="300" />
        <di:waypoint x="785" y="220" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_exp_end_di" bpmnElement="Flow_exp_end">
        <di:waypoint x="840" y="180" />
        <di:waypoint x="902" y="180" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

export function buildLeaveMultiFormSampleXml(tenant: SampleSeedTenantInfo): string {
  const mgrRule = buildAssignmentXml([tenant.users.adminMemberId], 'rule_lv_mgr');
  const dirRule = buildAssignmentXml([tenant.users.adminMemberId], 'rule_lv_dir');
  const hrRule = buildAssignmentXml([tenant.users.financeMemberId], 'rule_lv_hr');

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
  xmlns:flowable="http://flowable.org/bpmn"
  xmlns:bpm6="http://gocats.io/schema/bpm6"
  id="Definitions_LeaveMultiForm"
  targetNamespace="http://gocats.io/bpmn/hr">

  <bpmn:process id="leave_multi_form_demo" name="员工请假与人事核算审批" isExecutable="true">
    <bpmn:documentation>填写请假类型、起止时间与交接人；超过 3 天自动升级至总监复核，终审后由人事核算年度累计假期。</bpmn:documentation>

    <bpmn:startEvent id="StartEvent_Leave" name="提交请假申请" flowable:initiator="starter" flowable:formKey="custom:leave_apply_demo">
      <bpmn:outgoing>Flow_lv_1</bpmn:outgoing>
    </bpmn:startEvent>

    <bpmn:userTask id="Task_LeaveManager" name="部门经理核准" flowable:formKey="form:leave_manager_demo">
      <bpmn:extensionElements>
        ${mgrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_1</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_2</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:exclusiveGateway id="Gateway_LeaveDays" name="核准天数判断" default="Flow_lv_short">
      <bpmn:incoming>Flow_lv_2</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_long</bpmn:outgoing>
      <bpmn:outgoing>Flow_lv_short</bpmn:outgoing>
    </bpmn:exclusiveGateway>

    <bpmn:userTask id="Task_DirectorReview" name="总监复核 (&gt;3天)" flowable:formKey="form:leave_manager_demo">
      <bpmn:extensionElements>
        ${dirRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_long</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_dir_to_hr</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:userTask id="Task_HrCalculate" name="人事核算累计" flowable:formKey="custom:leave_hr_demo">
      <bpmn:extensionElements>
        ${hrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_short</bpmn:incoming>
      <bpmn:incoming>Flow_lv_dir_to_hr</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_end</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:endEvent id="EndEvent_Leave" name="请假备案完成">
      <bpmn:incoming>Flow_lv_end</bpmn:incoming>
    </bpmn:endEvent>

    <bpmn:sequenceFlow id="Flow_lv_1" sourceRef="StartEvent_Leave" targetRef="Task_LeaveManager" />
    <bpmn:sequenceFlow id="Flow_lv_2" sourceRef="Task_LeaveManager" targetRef="Gateway_LeaveDays" />
    <bpmn:sequenceFlow id="Flow_lv_long" name="leaveDays &gt; 3" sourceRef="Gateway_LeaveDays" targetRef="Task_DirectorReview">
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">\${leaveDays &gt; 3}</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="Flow_lv_short" name="leaveDays &lt;= 3 (默认)" sourceRef="Gateway_LeaveDays" targetRef="Task_HrCalculate" />
    <bpmn:sequenceFlow id="Flow_lv_dir_to_hr" sourceRef="Task_DirectorReview" targetRef="Task_HrCalculate" />
    <bpmn:sequenceFlow id="Flow_lv_end" sourceRef="Task_HrCalculate" targetRef="EndEvent_Leave" />
  </bpmn:process>

  <bpmndi:BPMNDiagram id="BPMNDiagram_LeaveMulti">
    <bpmndi:BPMNPlane id="BPMNPlane_LeaveMulti" bpmnElement="leave_multi_form_demo">
      <bpmndi:BPMNShape id="StartEvent_Leave_di" bpmnElement="StartEvent_Leave">
        <dc:Bounds x="150" y="162" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_LeaveManager_di" bpmnElement="Task_LeaveManager">
        <dc:Bounds x="240" y="140" width="110" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Gateway_LeaveDays_di" bpmnElement="Gateway_LeaveDays" isMarkerVisible="true">
        <dc:Bounds x="405" y="155" width="50" height="50" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_DirectorReview_di" bpmnElement="Task_DirectorReview">
        <dc:Bounds x="510" y="260" width="110" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="Task_HrCalculate_di" bpmnElement="Task_HrCalculate">
        <dc:Bounds x="680" y="140" width="110" height="80" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="EndEvent_Leave_di" bpmnElement="EndEvent_Leave">
        <dc:Bounds x="852" y="162" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_lv_1_di" bpmnElement="Flow_lv_1">
        <di:waypoint x="186" y="180" />
        <di:waypoint x="240" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_lv_2_di" bpmnElement="Flow_lv_2">
        <di:waypoint x="350" y="180" />
        <di:waypoint x="405" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_lv_long_di" bpmnElement="Flow_lv_long">
        <di:waypoint x="430" y="205" />
        <di:waypoint x="430" y="300" />
        <di:waypoint x="510" y="300" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_lv_short_di" bpmnElement="Flow_lv_short">
        <di:waypoint x="455" y="180" />
        <di:waypoint x="680" y="180" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_lv_dir_to_hr_di" bpmnElement="Flow_lv_dir_to_hr">
        <di:waypoint x="620" y="300" />
        <di:waypoint x="735" y="300" />
        <di:waypoint x="735" y="220" />
      </bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="Flow_lv_end_di" bpmnElement="Flow_lv_end">
        <di:waypoint x="790" y="180" />
        <di:waypoint x="852" y="180" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

@Injectable()
export class BpmnSampleSeederService implements PluginSampleSeederSPI, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BpmnSampleSeederService.name);
  readonly key = 'bpmn-sample-workflows';

  constructor(
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() private readonly databaseService?: DatabaseService,
    @Optional() private readonly integratedPublish?: IntegratedPublishService,
    @Optional() private readonly approvalDefs?: ApprovalDefsService,
  ) {}

  onModuleInit(): void {
    this.spiRegistry?.registerSampleSeeder(this);
  }

  onModuleDestroy(): void {
    this.spiRegistry?.unregisterSampleSeeder(this);
  }

  async seedSampleData(ctx: PluginSampleSeedContext): Promise<PluginSampleSeedResult> {
    const seededItems: string[] = [];

    for (const tenant of ctx.tenants) {
      if (ctx.grantRolePermissions && tenant.memberRoleId) {
        await ctx.grantRolePermissions(tenant.id, tenant.memberRoleId, MEMBER_BPMN_PERMS);
      }

      if (!tenant.isPrimaryDemo) continue;
      if (!this.integratedPublish || !this.approvalDefs) {
        this.logger.warn('BPMN engine publish services unavailable; skipping workflow sample seeding');
        continue;
      }

      const runTenantPublish = async () => {
        const existing = await this.approvalDefs!.listDefs({});
        const existingCodes = new Set(existing.map((d) => d.code));

        if (!existingCodes.has('expense_reimbursement_approval')) {
          await this.integratedPublish!.publish({
            code: 'expense_reimbursement_approval',
            name: '企业差旅及费用报销审批',
            groupCode: 'finance',
            groupName: '财务报销',
            description: '填写报销部门、出差天数与报销金额；单笔超过 5000 元自动升级至财务总监特批。',
            integrationType: 'studio',
            visibleInLaunch: true,
            forms: [
              {
                code: 'expense_apply',
                name: '差旅与费用报销申请表',
                type: 'default',
                isMain: true,
                schema: EXPENSE_APPLY_FORM_SCHEMA,
              },
            ],
            bpmnXml: buildExpenseSampleXml(tenant),
          });
          seededItems.push(`${tenant.slug}:expense_reimbursement_approval`);
        }

        if (!existingCodes.has('leave_multi_form_demo')) {
          await this.integratedPublish!.publish({
            code: 'leave_multi_form_demo',
            name: '员工请假与人事核算审批',
            groupCode: 'hr',
            groupName: '人事行政',
            description: '填写请假类型、起止时间与交接人；超过 3 天自动升级至总监复核，终审后由人事核算年度累计假期。',
            integrationType: 'studio',
            visibleInLaunch: true,
            forms: [
              {
                code: 'leave_apply_demo',
                name: '请假申请表 (React 自定义)',
                formKey: 'custom:leave_apply_demo',
                type: 'custom',
                isMain: true,
                schema: { type: 'custom', id: 'leave_apply_demo', name: '请假申请表 (React 自定义)' },
                variables: [
                  { key: 'applicantId', label: { zh_cn: '发起人' }, type: 'string', required: true },
                  { key: 'applicantDeptId', label: { zh_cn: '发起人部门' }, type: 'string', required: true },
                  { key: 'handoverUserId', label: { zh_cn: '工作交接人' }, type: 'string' },
                  { key: 'leaveType', label: { zh_cn: '请假类型' }, type: 'string', required: true },
                  { key: 'startDate', label: { zh_cn: '开始日期' }, type: 'string', required: true },
                  { key: 'endDate', label: { zh_cn: '结束日期' }, type: 'string', required: true },
                  { key: 'requestedDays', label: { zh_cn: '申请天数' }, type: 'number', required: true },
                  { key: 'reason', label: { zh_cn: '请假事由' }, type: 'string', required: true },
                  { key: 'contactPhone', label: { zh_cn: '紧急联系电话' }, type: 'string' },
                  { key: 'leaveDays', label: { zh_cn: '最终核准天数' }, type: 'number', required: true },
                ],
              },
              {
                code: 'leave_manager_demo',
                name: '部门经理核准表',
                type: 'default',
                schema: LEAVE_MANAGER_FORM_SCHEMA,
                permissions: {
                  Task_LeaveManager: {
                    applicantId: 'readonly',
                    applicantDeptId: 'readonly',
                    leaveType: 'readonly',
                    handoverUserId: 'readonly',
                    startDate: 'readonly',
                    endDate: 'readonly',
                    requestedDays: 'readonly',
                    leaveDays: 'required',
                    contactPhone: 'readonly',
                    reason: 'readonly',
                    managerRemark: 'editable',
                  },
                  Task_DirectorReview: {
                    applicantId: 'readonly',
                    applicantDeptId: 'readonly',
                    leaveType: 'readonly',
                    handoverUserId: 'readonly',
                    startDate: 'readonly',
                    endDate: 'readonly',
                    requestedDays: 'readonly',
                    leaveDays: 'readonly',
                    contactPhone: 'readonly',
                    reason: 'readonly',
                    managerRemark: 'readonly',
                  },
                },
              },
              {
                code: 'leave_hr_demo',
                name: '人事核算表 (React 自定义)',
                formKey: 'custom:leave_hr_demo',
                type: 'custom',
                schema: { type: 'custom', id: 'leave_hr_demo', name: '人事核算表 (React 自定义)' },
                permissions: {
                  Task_HrCalculate: {
                    applicantId: 'readonly',
                    applicantDeptId: 'readonly',
                    leaveType: 'readonly',
                    startDate: 'readonly',
                    endDate: 'readonly',
                    requestedDays: 'readonly',
                    leaveDays: 'readonly',
                    managerRemark: 'readonly',
                    yearUsedDays: 'required',
                    yearTotalDays: 'required',
                    hrRemark: 'editable',
                  },
                },
                variables: [
                  { key: 'applicantId', label: { zh_cn: '发起人' }, type: 'string' },
                  { key: 'applicantDeptId', label: { zh_cn: '发起人部门' }, type: 'string' },
                  { key: 'leaveType', label: { zh_cn: '请假类型' }, type: 'string' },
                  { key: 'startDate', label: { zh_cn: '开始日期' }, type: 'string' },
                  { key: 'endDate', label: { zh_cn: '结束日期' }, type: 'string' },
                  { key: 'requestedDays', label: { zh_cn: '原申请天数' }, type: 'number' },
                  { key: 'leaveDays', label: { zh_cn: '核准天数' }, type: 'number' },
                  { key: 'managerRemark', label: { zh_cn: '经理核准说明' }, type: 'string' },
                  { key: 'yearUsedDays', label: { zh_cn: '年内已休天数' }, type: 'number' },
                  { key: 'yearTotalDays', label: { zh_cn: '年内累计天数' }, type: 'number' },
                  { key: 'hrRemark', label: { zh_cn: '人事核算备注' }, type: 'string' },
                ],
              },
            ],
            bpmnXml: buildLeaveMultiFormSampleXml(tenant),
          });
          seededItems.push(`${tenant.slug}:leave_multi_form_demo`);
        }
      };

      await runInSystemEngineTenant(
        {
          tenantId: tenant.id,
          userId: tenant.users.adminMemberId || 'system',
          membershipId: tenant.users.adminMemberId || 'system',
          userName: 'lixiao',
          isPlatformOperator: true,
        },
        async () => {
          if (ctx.runInTenantSystemClient && this.databaseService) {
            return ctx.runInTenantSystemClient(tenant.id, (safeClient) =>
              this.databaseService!.runWithExternalTransaction(safeClient, runTenantPublish),
            );
          }
          return runTenantPublish();
        },
      );
    }

    if (seededItems.length > 0) {
      this.logger.log(`Seeded BPMN demo workflows: ${seededItems.join(', ')}`);
    }
    return { seededItems };
  }
}
