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
  ProcCategoryService,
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
      textI18n: {
        zh: '### 差旅与费用报销申请\n请如实填写费用明细与天数，单笔金额超过 **5000 元** 将自动流转财务总监特批。',
        en: '### Travel & Expense Reimbursement\nPlease provide accurate expense details and travel duration. Requests exceeding **5,000** are automatically escalated to the Finance Director.',
        ja: '### 出張・経費精算申請\n経費明細と出張日数を正確に入力してください。1件あたり **5,000** を超える場合は財務ディレクターの特別承認へ自動回付されます。',
      },
    },
    {
      type: 'userSelect',
      id: 'Field_applicantId',
      key: 'applicantId',
      label: '发起人',
      labelI18n: { zh: '发起人', en: 'Applicant', ja: '申請者' },
      description: '默认当前登录人员，可手动修改',
      descriptionI18n: {
        zh: '默认当前登录人员，可手动修改',
        en: 'Defaults to the signed-in user; editable',
        ja: 'ログイン中のユーザーが初期設定されます（変更可）',
      },
      defaultValue: '${currentUser}',
      validate: { required: true },
    },
    {
      type: 'deptSelect',
      id: 'Field_costDept',
      key: 'costDeptId',
      label: '费用归属部门',
      labelI18n: { zh: '费用归属部门', en: 'Cost Center Department', ja: '経費負担部門' },
      description: '默认当前登录人部门，可手动修改',
      descriptionI18n: {
        zh: '默认当前登录人部门，可手动修改',
        en: 'Defaults to your primary department; editable',
        ja: '所属部門が初期設定されます（変更可）',
      },
      defaultValue: '${currentDept}',
      validate: { required: true },
    },
    {
      type: 'userSelect',
      id: 'Field_directManager',
      key: 'directManagerId',
      label: '直属审批主管',
      labelI18n: { zh: '直属审批主管', en: 'Direct Manager', ja: '直属承認者' },
      description: '请选择直属部门主管',
      descriptionI18n: {
        zh: '请选择直属部门主管',
        en: 'Select your direct department manager',
        ja: '直属の部門マネージャーを選択してください',
      },
      validate: { required: true },
    },
    {
      type: 'select',
      id: 'Field_expenseType',
      key: 'expenseType',
      label: '费用类型',
      labelI18n: { zh: '费用类型', en: 'Expense Type', ja: '経費区分' },
      defaultValue: 'travel',
      values: [
        {
          label: '差旅费 (住宿/交通/补贴)',
          labelI18n: {
            zh: '差旅费 (住宿/交通/补贴)',
            en: 'Travel (Hotel / Transport / Allowance)',
            ja: '出張費（宿泊・交通・日当）',
          },
          value: 'travel',
        },
        {
          label: '业务招待费',
          labelI18n: {
            zh: '业务招待费',
            en: 'Business Entertainment',
            ja: '接待交際費',
          },
          value: 'entertainment',
        },
        {
          label: '研发/办公零星采购',
          labelI18n: {
            zh: '研发/办公零星采购',
            en: 'R&D / Office Supplies',
            ja: '研究開発・備品購入',
          },
          value: 'procurement',
        },
      ],
      validate: { required: true },
    },
    {
      type: 'select',
      id: 'Field_cityTier',
      key: 'cityTier',
      label: '出差城市等级',
      labelI18n: { zh: '出差城市等级', en: 'Destination City Tier', ja: '出張先都市区分' },
      defaultValue: 'tier1',
      values: [
        {
          label: '一线城市 (北上广深等)',
          labelI18n: {
            zh: '一线城市 (北上广深等)',
            en: 'Tier-1 City (Major Metro)',
            ja: '主要都市（一級都市）',
          },
          value: 'tier1',
        },
        {
          label: '其他城市',
          labelI18n: {
            zh: '其他城市',
            en: 'Other Cities',
            ja: 'その他の都市',
          },
          value: 'other',
        },
      ],
    },
    {
      type: 'number',
      id: 'Field_travelDays',
      key: 'travelDays',
      label: '出差天数 (天)',
      labelI18n: { zh: '出差天数 (天)', en: 'Travel Duration (Days)', ja: '出張日数（日）' },
      defaultValue: 2,
      validate: { required: true, min: 1, max: 60 },
    },
    {
      type: 'number',
      id: 'Field_amount',
      key: 'amount',
      label: '报销总金额 (元)',
      labelI18n: { zh: '报销总金额 (元)', en: 'Total Amount', ja: '精算合計金額' },
      defaultValue: 1200,
      validate: { required: true, min: 1 },
    },
    {
      type: 'textarea',
      id: 'Field_reason',
      key: 'reason',
      label: '费用明细与事由说明',
      labelI18n: { zh: '费用明细与事由说明', en: 'Expense Details & Justification', ja: '経費明細および申請理由' },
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
      textI18n: {
        zh: '请核实申请人、所属部门、请假类型与周期，并填写最终核准天数与审批说明（核准天数 > 3 天需总监复核）。',
        en: 'Please verify the applicant, department, leave type, and period, then enter the approved days and remarks (leaves > 3 days require Director review).',
        ja: '申請者・所属部門・休暇種別・期間を確認し、承認日数と承認コメントを入力してください（3日超はディレクター確認が必要です）。',
      },
    },
    {
      type: 'userSelect',
      id: 'Field_mgr_applicantId',
      key: 'applicantId',
      label: '发起人',
      labelI18n: { zh: '发起人', en: 'Applicant', ja: '申請者' },
      disabled: true,
      layout: { row: 'Row_mgr_person', columns: 8 },
    },
    {
      type: 'deptSelect',
      id: 'Field_mgr_applicantDeptId',
      key: 'applicantDeptId',
      label: '发起人部门',
      labelI18n: { zh: '发起人部门', en: 'Department', ja: '所属部門' },
      disabled: true,
      layout: { row: 'Row_mgr_person', columns: 8 },
    },
    {
      type: 'select',
      id: 'Field_mgr_leaveType',
      key: 'leaveType',
      label: '请假类型',
      labelI18n: { zh: '请假类型', en: 'Leave Type', ja: '休暇種別' },
      disabled: true,
      layout: { row: 'Row_mgr_type', columns: 8 },
      values: [
        { label: '年假', labelI18n: { zh: '年假', en: 'Annual Leave', ja: '年次有給休暇' }, value: 'annual' },
        { label: '调休', labelI18n: { zh: '调休', en: 'Comp Time', ja: '振替休日' }, value: 'comp' },
        { label: '事假', labelI18n: { zh: '事假', en: 'Personal Leave', ja: '私用休暇' }, value: 'personal' },
        { label: '病假', labelI18n: { zh: '病假', en: 'Sick Leave', ja: '病気休暇' }, value: 'sick' },
        { label: '婚/产/其他', labelI18n: { zh: '婚/产/其他', en: 'Other Leave', ja: '慶弔・その他' }, value: 'other' },
      ],
    },
    {
      type: 'userSelect',
      id: 'Field_mgr_handoverUserId',
      key: 'handoverUserId',
      label: '工作交接人',
      labelI18n: { zh: '工作交接人', en: 'Handover Colleague', ja: '業務引継者' },
      disabled: true,
      layout: { row: 'Row_mgr_type', columns: 8 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_startDate',
      key: 'startDate',
      label: '开始日期',
      labelI18n: { zh: '开始日期', en: 'Start Date', ja: '開始日' },
      disabled: true,
      layout: { row: 'Row_mgr_dates', columns: 8 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_endDate',
      key: 'endDate',
      label: '结束日期',
      labelI18n: { zh: '结束日期', en: 'End Date', ja: '終了日' },
      disabled: true,
      layout: { row: 'Row_mgr_dates', columns: 8 },
    },
    {
      type: 'number',
      id: 'Field_mgr_requestedDays',
      key: 'requestedDays',
      label: '原申请天数 (天)',
      labelI18n: { zh: '原申请天数 (天)', en: 'Requested Days', ja: '申請日数（日）' },
      disabled: true,
      layout: { row: 'Row_mgr_days', columns: 8 },
    },
    {
      type: 'number',
      id: 'Field_mgr_leaveDays',
      key: 'leaveDays',
      label: '最终核准天数 (天)',
      labelI18n: { zh: '最终核准天数 (天)', en: 'Approved Days', ja: '最終承認日数（日）' },
      layout: { row: 'Row_mgr_days', columns: 8 },
      validate: { required: true, min: 0.5 },
    },
    {
      type: 'textfield',
      id: 'Field_mgr_contactPhone',
      key: 'contactPhone',
      label: '紧急联系电话',
      labelI18n: { zh: '紧急联系电话', en: 'Emergency Contact', ja: '緊急連絡先' },
      disabled: true,
      layout: { row: 'Row_mgr_contact' },
    },
    {
      type: 'textarea',
      id: 'Field_mgr_reason',
      key: 'reason',
      label: '请假事由',
      labelI18n: { zh: '请假事由', en: 'Leave Reason', ja: '休暇理由' },
      disabled: true,
      layout: { row: 'Row_mgr_reason' },
    },
    {
      type: 'textarea',
      id: 'Field_mgr_managerRemark',
      key: 'managerRemark',
      label: '经理核准说明',
      labelI18n: { zh: '经理核准说明', en: 'Manager Approval Remarks', ja: 'マネージャー承認コメント' },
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
    <bpmn:extensionElements>
      <bpm6:i18n nameZh="企业差旅及费用报销审批" nameEn="Travel &amp; Expense Reimbursement" nameJa="出張・経費精算承認" docZh="填写报销部门、出差天数与报销金额；单笔超过 5000 元自动升级至财务总监特批。" docEn="Submit travel days, cost center, and amount; expenses over 5,000 are automatically escalated to the Finance Director." docJa="負担部門・出張日数・精算金額を入力してください。1件あたり5,000を超える場合は財務ディレクターの特別承認へ自動エスカレーションされます。" />
    </bpmn:extensionElements>

    <bpmn:startEvent id="StartEvent_Expense" name="提交报销申请" flowable:initiator="starter" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="提交报销申请" nameEn="Submit Expense Request" nameJa="経費精算申請" />
      </bpmn:extensionElements>
      <bpmn:outgoing>Flow_exp_1</bpmn:outgoing>
    </bpmn:startEvent>

    <bpmn:userTask id="Task_DeptManager" name="直属主管审批" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="直属主管审批" nameEn="Direct Manager Approval" nameJa="直属マネージャー承認" />
        ${mgrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_1</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_2</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:exclusiveGateway id="Gateway_Amount" name="金额判断是否特批" default="Flow_exp_normal">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="金额判断是否特批" nameEn="Escalation Threshold Check" nameJa="金額による特別承認判定" />
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_2</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_high</bpmn:outgoing>
      <bpmn:outgoing>Flow_exp_normal</bpmn:outgoing>
    </bpmn:exclusiveGateway>

    <bpmn:userTask id="Task_FinanceDirector" name="财务总监特批 (&gt;5000元)" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="财务总监特批 (&gt;5000元)" nameEn="Finance Director Approval (&gt;5,000)" nameJa="財務ディレクター特別承認 (&gt;5,000)" />
        ${dirRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_high</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_dir_to_audit</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:userTask id="Task_FinanceAudit" name="财务出纳复核打款" flowable:formKey="form:expense_apply">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="财务出纳复核打款" nameEn="Finance Audit &amp; Payout" nameJa="経理確認・振込処理" />
        ${finRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_exp_normal</bpmn:incoming>
      <bpmn:incoming>Flow_exp_dir_to_audit</bpmn:incoming>
      <bpmn:outgoing>Flow_exp_end</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:endEvent id="EndEvent_Expense" name="报销归档完成">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="报销归档完成" nameEn="Completed &amp; Archived" nameJa="精算完了・アーカイブ" />
      </bpmn:extensionElements>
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
    <bpmn:extensionElements>
      <bpm6:i18n nameZh="员工请假与人事核算审批" nameEn="Employee Leave &amp; HR Reconciliation" nameJa="従業員休暇・人事集計承認" docZh="填写请假类型、起止时间与交接人；超过 3 天自动升级至总监复核，终审后由人事核算年度累计假期。" docEn="Submit leave type, dates, and handover colleague; leaves over 3 days escalate to the Director before final HR balance reconciliation." docJa="休暇種別・期間・引継者を入力してください。3日を超える場合はディレクター確認へ進み、最終承認後に人事が年間累計日数を集計します。" />
    </bpmn:extensionElements>

    <bpmn:startEvent id="StartEvent_Leave" name="提交请假申请" flowable:initiator="starter" flowable:formKey="custom:leave_apply_demo">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="提交请假申请" nameEn="Submit Leave Request" nameJa="休暇申請提出" />
      </bpmn:extensionElements>
      <bpmn:outgoing>Flow_lv_1</bpmn:outgoing>
    </bpmn:startEvent>

    <bpmn:userTask id="Task_LeaveManager" name="部门经理核准" flowable:formKey="form:leave_manager_demo">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="部门经理核准" nameEn="Department Manager Approval" nameJa="部門マネージャー承認" />
        ${mgrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_1</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_2</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:exclusiveGateway id="Gateway_LeaveDays" name="核准天数判断" default="Flow_lv_short">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="核准天数判断" nameEn="Leave Duration Check" nameJa="承認日数判定" />
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_2</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_long</bpmn:outgoing>
      <bpmn:outgoing>Flow_lv_short</bpmn:outgoing>
    </bpmn:exclusiveGateway>

    <bpmn:userTask id="Task_DirectorReview" name="总监复核 (&gt;3天)" flowable:formKey="form:leave_manager_demo">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="总监复核 (&gt;3天)" nameEn="Director Review (&gt;3 Days)" nameJa="ディレクター確認 (&gt;3日)" />
        ${dirRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_long</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_dir_to_hr</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:userTask id="Task_HrCalculate" name="人事核算累计" flowable:formKey="custom:leave_hr_demo">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="人事核算累计" nameEn="HR Leave Balance Reconciliation" nameJa="人事休暇残数集計" />
        ${hrRule}
      </bpmn:extensionElements>
      <bpmn:incoming>Flow_lv_short</bpmn:incoming>
      <bpmn:incoming>Flow_lv_dir_to_hr</bpmn:incoming>
      <bpmn:outgoing>Flow_lv_end</bpmn:outgoing>
    </bpmn:userTask>

    <bpmn:endEvent id="EndEvent_Leave" name="请假备案完成">
      <bpmn:extensionElements>
        <bpm6:i18n nameZh="请假备案完成" nameEn="Leave Recorded" nameJa="休暇登録完了" />
      </bpmn:extensionElements>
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
    @Optional() private readonly procCategories?: ProcCategoryService,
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
        if (this.procCategories) {
          const sampleCategories = [
            {
              code: 'hr',
              name: '人事行政',
              i18nName: { zh_cn: '人事行政', en_us: 'HR & Admin', ja_jp: '人事・総務' },
              sortOrder: 10,
            },
            {
              code: 'finance',
              name: '财务报销',
              i18nName: { zh_cn: '财务报销', en_us: 'Finance Reimbursement', ja_jp: '財務精算' },
              sortOrder: 20,
            },
          ];
          const existingCats = await this.procCategories.list();
          const byCode = new Map(existingCats.map((c) => [c.code, c]));
          for (const spec of sampleCategories) {
            const cur = byCode.get(spec.code);
            if (!cur) {
              try {
                await this.procCategories.create(spec);
              } catch (err) {
                this.logger.warn(`Failed to create sample category ${spec.code}: ${(err as Error).message}`);
              }
            } else if (!cur.i18nName || cur.sortOrder !== spec.sortOrder) {
              try {
                await this.procCategories.update(cur.id, {
                  i18nName: cur.i18nName ?? spec.i18nName,
                  sortOrder: spec.sortOrder,
                });
              } catch (err) {
                this.logger.warn(`Failed to update sample category ${spec.code}: ${(err as Error).message}`);
              }
            }
          }
        }

        const existing = await this.approvalDefs!.listDefs({});
        const existingCodes = new Set(existing.map((d) => d.code));

        if (!existingCodes.has('expense_reimbursement_approval')) {
          await this.integratedPublish!.publish({
            code: 'expense_reimbursement_approval',
            name: '企业差旅及费用报销审批',
            i18nName: {
              zh_cn: '企业差旅及费用报销审批',
              en_us: 'Travel & Expense Reimbursement',
              ja_jp: '出張・経費精算承認',
            },
            groupCode: 'finance',
            groupName: '财务报销',
            sortOrder: 20,
            description: '填写报销部门、出差天数与报销金额；单笔超过 5000 元自动升级至财务总监特批。',
            i18nDescription: {
              zh_cn: '填写报销部门、出差天数与报销金额；单笔超过 5000 元自动升级至财务总监特批。',
              en_us: 'Submit travel days, cost center, and amount; expenses over 5,000 are automatically escalated to the Finance Director.',
              ja_jp: '負担部門・出張日数・精算金額を入力してください。1件あたり5,000を超える場合は財務ディレクターの特別承認へ自動エスカレーションされます。',
            },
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
            i18nName: {
              zh_cn: '员工请假与人事核算审批',
              en_us: 'Employee Leave & HR Reconciliation',
              ja_jp: '従業員休暇・人事集計承認',
            },
            groupCode: 'hr',
            groupName: '人事行政',
            sortOrder: 10,
            description: '填写请假类型、起止时间与交接人；超过 3 天自动升级至总监复核，终审后由人事核算年度累计假期。',
            i18nDescription: {
              zh_cn: '填写请假类型、起止时间与交接人；超过 3 天自动升级至总监复核，终审后由人事核算年度累计假期。',
              en_us: 'Submit leave type, dates, and handover colleague; leaves over 3 days escalate to the Director before final HR balance reconciliation.',
              ja_jp: '休暇種別・期間・引継者を入力してください。3日を超える場合はディレクター確認へ進み、最終承認後に人事が年間累計日数を集計します。',
            },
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
                  { key: 'applicantId', label: { zh_cn: '发起人', en_us: 'Applicant', ja_jp: '申請者' }, type: 'string', required: true },
                  { key: 'applicantDeptId', label: { zh_cn: '发起人部门', en_us: 'Department', ja_jp: '所属部門' }, type: 'string', required: true },
                  { key: 'handoverUserId', label: { zh_cn: '工作交接人', en_us: 'Handover Colleague', ja_jp: '業務引継者' }, type: 'string' },
                  { key: 'leaveType', label: { zh_cn: '请假类型', en_us: 'Leave Type', ja_jp: '休暇種別' }, type: 'string', required: true },
                  { key: 'startDate', label: { zh_cn: '开始日期', en_us: 'Start Date', ja_jp: '開始日' }, type: 'string', required: true },
                  { key: 'endDate', label: { zh_cn: '结束日期', en_us: 'End Date', ja_jp: '終了日' }, type: 'string', required: true },
                  { key: 'requestedDays', label: { zh_cn: '申请天数', en_us: 'Requested Days', ja_jp: '申請日数' }, type: 'number', required: true },
                  { key: 'reason', label: { zh_cn: '请假事由', en_us: 'Leave Reason', ja_jp: '休暇理由' }, type: 'string', required: true },
                  { key: 'contactPhone', label: { zh_cn: '紧急联系电话', en_us: 'Emergency Contact', ja_jp: '緊急連絡先' }, type: 'string' },
                  { key: 'leaveDays', label: { zh_cn: '最终核准天数', en_us: 'Approved Days', ja_jp: '最終承認日数' }, type: 'number', required: true },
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
                  { key: 'applicantId', label: { zh_cn: '发起人', en_us: 'Applicant', ja_jp: '申請者' }, type: 'string' },
                  { key: 'applicantDeptId', label: { zh_cn: '发起人部门', en_us: 'Department', ja_jp: '所属部門' }, type: 'string' },
                  { key: 'leaveType', label: { zh_cn: '请假类型', en_us: 'Leave Type', ja_jp: '休暇種別' }, type: 'string' },
                  { key: 'startDate', label: { zh_cn: '开始日期', en_us: 'Start Date', ja_jp: '開始日' }, type: 'string' },
                  { key: 'endDate', label: { zh_cn: '结束日期', en_us: 'End Date', ja_jp: '終了日' }, type: 'string' },
                  { key: 'requestedDays', label: { zh_cn: '原申请天数', en_us: 'Requested Days', ja_jp: '申請日数' }, type: 'number' },
                  { key: 'leaveDays', label: { zh_cn: '核准天数', en_us: 'Approved Days', ja_jp: '承認日数' }, type: 'number' },
                  { key: 'managerRemark', label: { zh_cn: '经理核准说明', en_us: 'Manager Remarks', ja_jp: 'マネージャー承認コメント' }, type: 'string' },
                  { key: 'yearUsedDays', label: { zh_cn: '年内已休天数', en_us: 'YTD Leave Used', ja_jp: '当年取得済み日数' }, type: 'number' },
                  { key: 'yearTotalDays', label: { zh_cn: '年内累计天数', en_us: 'YTD Total Leave', ja_jp: '当年累計日数' }, type: 'number' },
                  { key: 'hrRemark', label: { zh_cn: '人事核算备注', en_us: 'HR Reconciliation Note', ja_jp: '人事集計メモ' }, type: 'string' },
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
