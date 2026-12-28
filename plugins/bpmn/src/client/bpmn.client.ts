import { lazy } from 'react';
import type { AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { createBpmnWcPage } from './BpmnEmbed.js';
import HeaderTodoBadge from './HeaderTodoBadge.js';
import ApprovalTimelineBlock from './ApprovalTimelineBlock.js';
import {
  WorkbenchBpmnActionBar,
  WorkbenchBpmnDashboard,
} from './WorkbenchBpmnBlocks.js';
import { BpmnStartProcessToolCard } from './ai/BpmnStartProcessToolCard.js';
import { BpmnDesignProcessToolCard } from './ai/BpmnDesignProcessToolCard.js';

const TaskGovernancePage = lazy(() => import('./task-governance/TaskGovernancePage.js'));

const ApprovalTodoPage = createBpmnWcPage('stm-bpmn-approval-todo', {
  memberOnlyTitleKey: 'ui:menu.approval-todo',
  refreshOnTopic: 'bpm:todo:update',
  orgPickerMode: 'runtime',
  handleNavigationEvents: true,
});
const ApprovalLaunchPage = createBpmnWcPage('stm-bpmn-approval-launch', {
  memberOnlyTitleKey: 'ui:menu.approval-launch',
  orgPickerMode: 'runtime',
});
const ApprovalMyPage = createBpmnWcPage('stm-bpmn-approval-my', {
  memberOnlyTitleKey: 'ui:menu.approval-my',
  handleNavigationEvents: true,
});
const ApprovalDonePage = createBpmnWcPage('stm-bpmn-approval-done', {
  memberOnlyTitleKey: 'ui:menu.approval-done',
  handleNavigationEvents: true,
});
const ApprovalCcPage = createBpmnWcPage('stm-bpmn-approval-cc', {
  memberOnlyTitleKey: 'ui:menu.approval-cc',
  handleNavigationEvents: true,
});
const ApprovalTaskHandlePage = createBpmnWcPage('stm-bpmn-approval-task', {
  memberOnlyTitleKey: 'ui:menu.approval-todo',
  orgPickerMode: 'runtime',
  cardContainer: true,
  searchParamAliases: {
    'task-id': ['taskId', 'task-id'],
    'inst-id': ['instId', 'inst-id', 'procInstId'],
    'todo-kind': ['todoKind', 'todo-kind'],
  },
});

const BpmnModelManagePage = createBpmnWcPage('stm-bpmn-process-manage', {
  orgPickerMode: 'manage',
  searchParamAttrs: ['code'],
});
const BpmnDmnDesignerPage = createBpmnWcPage('stm-bpmn-dmn-designer', {
  cardContainer: true,
});

const ProcessInstanceAdminPage = createBpmnWcPage('stm-bpmn-monitor', {
  orgPickerMode: 'monitor',
  cardContainer: true,
  searchParamAliases: {
    'instance-id': ['instanceId', 'instance-id', 'procInstId'],
    'activity-id': ['activityId', 'activity-id'],
  },
});
const BpmnHistoryPage = createBpmnWcPage('stm-bpmn-history', {
  cardContainer: true,
});
const BpmnJobsPage = createBpmnWcPage('stm-bpmn-jobs', {
  orgPickerMode: 'monitor',
  injectTenantId: true,
  injectJobPermissions: true,
  cardContainer: true,
  searchParamAliases: {
    'active-tab': ['tab', 'activeTab', 'active-tab'],
    'incident-id': ['incidentId', 'incident-id'],
    'job-id': ['jobId', 'job-id'],
    'proc-inst-id': ['procInstId', 'proc-inst-id'],
  },
});
const BpmnOpsPage = createBpmnWcPage('stm-bpmn-ops', {
  orgPickerMode: 'monitor',
  injectTenantId: true,
  injectJobPermissions: true,
  cardContainer: true,
  searchParamAliases: {
    'active-tab': ['tab', 'activeTab', 'active-tab'],
    'incident-id': ['incidentId', 'incident-id'],
    'job-id': ['jobId', 'job-id'],
    'proc-inst-id': ['procInstId', 'proc-inst-id'],
  },
});
const BpmnVersionsPage = createBpmnWcPage('stm-bpmn-versions', {
  injectTenantId: true,
  cardContainer: true,
  searchParamAliases: {
    'active-tab': ['tab', 'activeTab', 'active-tab'],
    'plan-id': ['planId', 'plan-id'],
    'batch-id': ['batchId', 'batch-id'],
    'source-def-id': ['sourceDefId', 'source-def-id'],
    'target-def-id': ['targetDefId', 'target-def-id'],
  },
});

export const bpmnDashboardExtension = {
  routes: [
    {
      path: '/bpm/todo',
      component: ApprovalTodoPage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/launch',
      component: ApprovalLaunchPage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/my',
      component: ApprovalMyPage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/done',
      component: ApprovalDonePage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/cc',
      component: ApprovalCcPage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/handle',
      component: ApprovalTaskHandlePage as any,
      requiresPermission: [],
    },
    {
      path: '/bpm/models',
      component: BpmnModelManagePage as any,
      requiresPermission: ['bpmn:model:manage'],
    },
    {
      path: '/bpm/dmn-designer',
      component: BpmnDmnDesignerPage as any,
      requiresPermission: ['bpmn:model:manage'],
    },
    {
      path: '/bpm/monitor',
      component: ProcessInstanceAdminPage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      path: '/bpm/history',
      component: BpmnHistoryPage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      path: '/bpm/jobs',
      component: BpmnJobsPage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      path: '/bpm/ops',
      component: BpmnOpsPage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      path: '/bpm/task-governance',
      component: TaskGovernancePage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      path: '/bpm/versions',
      component: BpmnVersionsPage as any,
      requiresPermission: ['bpmn:process:monitor'],
    },
    { path: '/approval/todo', component: ApprovalTodoPage as any, requiresPermission: [] },
    { path: '/approval/launch', component: ApprovalLaunchPage as any, requiresPermission: [] },
    { path: '/approval/my', component: ApprovalMyPage as any, requiresPermission: [] },
    { path: '/approval/done', component: ApprovalDonePage as any, requiresPermission: [] },
    { path: '/approval/cc', component: ApprovalCcPage as any, requiresPermission: [] },
    { path: '/approval/handle', component: ApprovalTaskHandlePage as any, requiresPermission: [] },
    { path: '/approval/admin', component: BpmnModelManagePage as any, requiresPermission: ['bpmn:model:manage'] },
    { path: '/bpmn/designer', component: BpmnModelManagePage as any, requiresPermission: ['bpmn:model:manage'] },
    { path: '/bpmn/dmn-designer', component: BpmnDmnDesignerPage as any, requiresPermission: ['bpmn:model:manage'] },
    { path: '/bpmn/monitor', component: ProcessInstanceAdminPage as any, requiresPermission: ['bpmn:process:monitor'] },
    { path: '/bpmn/history', component: BpmnHistoryPage as any, requiresPermission: ['bpmn:process:monitor'] },
    { path: '/bpmn/jobs', component: BpmnJobsPage as any, requiresPermission: ['bpmn:process:monitor'] },
    { path: '/bpmn/ops', component: BpmnOpsPage as any, requiresPermission: ['bpmn:process:monitor'] },
    { path: '/bpmn/task-governance', component: TaskGovernancePage as any, requiresPermission: ['bpmn:process:monitor'] },
    { path: '/bpmn/versions', component: BpmnVersionsPage as any, requiresPermission: ['bpmn:process:monitor'] },
  ],
  menus: [
    {
      id: 'bpm',
      code: 'bpm',
      label: '流程中台',
      path: '/bpm/todo',
      icon: 'Workflow',
    },
  ],
  navItems: [
    {
      code: 'approval-center',
      label: '审批中心',
      i18nKey: 'ui:menu.approval-center',
      path: '',
      icon: 'ClipboardCheck',
      parentCode: 'workspace',
      order: 20,
    },
    {
      code: 'bpm:todo',
      label: '我的待办',
      i18nKey: 'ui:menu.approval-todo',
      path: '/bpm/todo',
      icon: 'BriefcaseBusiness',
      parentCode: 'approval-center',
      order: 10,
    },
    {
      code: 'bpm:launch',
      label: '发起申请',
      i18nKey: 'ui:menu.approval-launch',
      path: '/bpm/launch',
      icon: 'Send',
      parentCode: 'approval-center',
      order: 20,
    },
    {
      code: 'bpm:my',
      label: '我的申请',
      i18nKey: 'ui:menu.approval-my',
      path: '/bpm/my',
      icon: 'FileClock',
      parentCode: 'approval-center',
      order: 30,
    },
    {
      code: 'bpm:done',
      label: '我的已办',
      i18nKey: 'ui:menu.approval-done',
      path: '/bpm/done',
      icon: 'ClipboardCheck',
      parentCode: 'approval-center',
      order: 40,
    },
    {
      code: 'bpm:cc',
      label: '抄送我的',
      i18nKey: 'ui:menu.approval-cc',
      path: '/bpm/cc',
      icon: 'Inbox',
      parentCode: 'approval-center',
      order: 50,
    },

    {
      code: 'bpmn-design',
      label: '流程编排',
      i18nKey: 'ui:menu.bpmn-design',
      path: '',
      icon: 'Workflow',
      parentCode: 'bpm',
      order: 10,
    },
    {
      code: 'bpm:models',
      label: '流程管理',
      i18nKey: 'ui:menu.approval-admin',
      path: '/bpm/models',
      icon: 'Workflow',
      parentCode: 'bpmn-design',
      order: 10,
      requiresPermission: ['bpmn:model:manage'],
    },
    {
      code: 'bpm:dmn',
      label: 'DMN 决策器',
      i18nKey: 'ui:menu.bpmn-dmn',
      path: '/bpm/dmn-designer',
      icon: 'TableProperties',
      parentCode: 'bpmn-design',
      order: 20,
      requiresPermission: ['bpmn:model:manage'],
    },
    {
      code: 'bpm:versions',
      label: '流程版本',
      i18nKey: 'ui:menu.bpmn-versions',
      path: '/bpm/versions',
      icon: 'GitBranch',
      parentCode: 'bpmn-design',
      order: 30,
      requiresPermission: ['bpmn:model:manage'],
    },

    {
      code: 'bpmn-ops',
      label: '调度运维',
      i18nKey: 'ui:menu.bpmn-ops',
      path: '',
      icon: 'Gauge',
      parentCode: 'bpm',
      order: 20,
    },
    {
      code: 'bpm:monitor',
      label: '流程监控',
      i18nKey: 'ui:menu.bpmn-monitor',
      path: '/bpm/monitor',
      icon: 'Activity',
      parentCode: 'bpmn-ops',
      order: 10,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      code: 'bpm:task-governance',
      label: '待办治理',
      i18nKey: 'ui:menu.bpmn-task-governance',
      path: '/bpm/task-governance',
      icon: 'UserCheck',
      parentCode: 'bpmn-ops',
      order: 20,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      code: 'bpm:history',
      label: '流程历史',
      i18nKey: 'ui:menu.bpmn-history',
      path: '/bpm/history',
      icon: 'History',
      parentCode: 'bpmn-ops',
      order: 30,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      code: 'bpm:incident-ops',
      label: '故障与死信',
      i18nKey: 'ui:menu.bpmn-incident-ops',
      path: '/bpm/ops',
      icon: 'ShieldAlert',
      parentCode: 'bpmn-ops',
      order: 40,
      requiresPermission: ['bpmn:process:monitor'],
    },
    {
      code: 'bpm:jobs',
      label: '流程作业',
      i18nKey: 'ui:menu.bpmn-jobs',
      path: '/bpm/jobs',
      icon: 'ListChecks',
      parentCode: 'bpmn-ops',
      order: 50,
      requiresPermission: ['bpmn:process:monitor'],
    },
  ],
  headerItems: [
    {
      id: 'bpmn-header-todo',
      component: HeaderTodoBadge as any,
      order: 25,
    },
  ],
  pageActionBars: [
    {
      pageId: 'workbench',
      barId: 'bpmn-workbench-actions',
      component: WorkbenchBpmnActionBar as any,
      order: 10,
    },
  ],
  pageBlocks: [
    {
      pageId: 'workbench',
      blockId: 'bpmn-workbench-dashboard',
      component: WorkbenchBpmnDashboard as any,
      order: 10,
    },
    {
      pageId: 'entity-detail',
      blockId: 'bpmn-approval-timeline',
      component: ApprovalTimelineBlock as any,
      order: 90,
    },
  ],
  aiToolCardRenderers: [
    {
      toolName: 'bpmn_start_process',
      component: BpmnStartProcessToolCard as any,
    },
    {
      toolName: 'bpmn_design_process',
      component: BpmnDesignProcessToolCard as any,
    },
  ],
};

export const bpmnFrontendPlugin: AdminFrontendPlugin = {
  name: 'bpmn',
  displayName: 'BPM 流程审批工作台',
  version: '0.1.0',
  kind: 'fullstack',
  extension: bpmnDashboardExtension,
};
