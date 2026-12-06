/**
 * 权限点 code → i18n key 映射
 *
 * 使用：t(permLabel(point.code), point.label)
 * 翻译文件：ui.json → perm 节点
 */

const PERM = 'ui:perm.';

export const PERM_MODULE_LABEL_MAP: Record<string, string> = {
  workbench: 'ui:perm.module.workbench',
  'system:members': 'ui:perm.module.systemMembers',
  'system:menu-layout': 'ui:perm.module.systemMenuLayout',
  'system:roles': 'ui:perm.module.systemRoles',
  'system:settings': 'ui:perm.module.systemSettings',
  'system:sessions': 'ui:perm.module.systemSessions',
  'system:tools': 'ui:perm.module.systemTools',
  'platform:tenants': 'ui:perm.module.platformTenants',
  'platform:accounts': 'ui:perm.module.platformAccounts',
  'platform:settings': 'ui:perm.module.platformSettings',
  dict: 'ui:perm.module.dict',
  message: 'ui:perm.module.messageCenter',
  'message-center': 'ui:perm.module.messageCenter',
  storage: 'ui:perm.module.storage',
  bpmn: 'ui:perm.module.bpm',
  bpm: 'ui:perm.module.bpm',
  approval: 'ui:perm.module.approval',
  org: 'ui:perm.module.org',
  audit: 'ui:perm.module.audit',
  'ai-agent': 'ui:perm.module.aiAgent',
  'api-key': 'ui:perm.module.apiKey',
  sample: 'ui:perm.module.sample',
  'task-center': 'ui:perm.module.taskCenter',
  rbac: 'ui:perm.module.rbac',
  system: 'ui:perm.module.system',
  platform: 'ui:perm.module.platform',
  general: 'ui:security.otherModule',
  custom: 'ui:security.otherModule',
};

/**
 * 获取权限所属模块名称的 i18n key。
 */
export function permModuleLabel(module: string): string {
  return PERM_MODULE_LABEL_MAP[module] ?? '';
}

export const PERM_LABEL_MAP: Record<string, string> = {
  'workbench:view':        PERM + 'menu.workbench',
  // ── 菜单入口 ──
  'menu:workbench':        PERM + 'menu.workbench',
  'menu:message-center':   PERM + 'menu.messageCenter',
  'menu:approval-todo':    PERM + 'menu.approvalTodo',
  'menu:approval-launch':  PERM + 'menu.approvalLaunch',
  'menu:approval-my':      PERM + 'menu.approvalMy',
  'menu:approval-done':    PERM + 'menu.approvalDone',
  'menu:approval-cc':      PERM + 'menu.approvalCc',
  'menu:approval-admin':   PERM + 'menu.approvalAdmin',
  'menu:bpmn-design':      PERM + 'menu.bpmnDesign',
  'menu:bpmn-dmn':         PERM + 'menu.bpmnDmn',
  'menu:bpmn-ops':         PERM + 'menu.bpmnOps',
  'menu:bpmn-monitor':     PERM + 'menu.bpmnMonitor',
  'menu:bpmn-history':     PERM + 'menu.bpmnHistory',
  'menu:bpmn-jobs':        PERM + 'menu.bpmnJobs',
  'menu:bpmn-incident-ops':PERM + 'menu.bpmnIncidentOps',
  'menu:bpmn-task-governance': PERM + 'menu.bpmnTaskGovernance',
  'menu:bpmn-versions':    PERM + 'menu.bpmnVersions',
  'menu:org':              PERM + 'menu.org',
  'menu:member-mgmt':      PERM + 'menu.memberMgmt',
  'menu:dept-mgmt':        PERM + 'menu.deptMgmt',
  'menu:group-mgmt':       PERM + 'menu.groupMgmt',
  'menu:rbac':             PERM + 'menu.rbac',
  'menu:role-mgmt':        PERM + 'menu.roleMgmt',
  'menu:menu-layout':      PERM + 'menu.menuLayout',
  'menu:tenant-settings':  PERM + 'menu.tenantSettings',
  'menu:system-settings':  PERM + 'menu.systemSettings',
  'menu:sys-tools':        PERM + 'menu.sysTools',
  'menu:audit-log':        PERM + 'menu.auditLog',
  'menu:dict-mgmt':        PERM + 'menu.dictMgmt',
  'menu:storage-mgmt':     PERM + 'menu.storageMgmt',
  'menu:session-mgmt':     PERM + 'menu.sessionMgmt',
  'menu:api-key-mgmt':     PERM + 'menu.apiKeyMgmt',
  'menu:module-graph':     PERM + 'menu.moduleGraph',
  'menu:tenant-mgmt':      PERM + 'menu.tenantMgmt',
  'menu:platform-accounts':PERM + 'menu.platformAccounts',
  'menu:platform-settings':PERM + 'menu.platformSettings',
  'menu:task-center':      PERM + 'menu.taskCenter',
  'menu:platform':         PERM + 'menu.platform',
  'menu:bpmn-designer':    PERM + 'menu.bpmnDesigner',
  'menu:bpmn-tasks':       PERM + 'menu.bpmnTasks',
  'menu:security':         PERM + 'menu.security',

  // ── 成员管理 ──
  'sys:member:list':         PERM + 'member.list',
  'sys:user:list':           PERM + 'member.userList',
  'sys:member:create':       PERM + 'member.create',
  'sys:member:update':       PERM + 'member.update',
  'sys:member:delete':       PERM + 'member.delete',
  'sys:role:assign':         PERM + 'role.assign',
  'op:member-mgmt:create':   PERM + 'member.create',
  'op:member-mgmt:edit':     PERM + 'member.edit',
  'op:member-mgmt:delete':   PERM + 'member.delete',
  'field:member:identifier': PERM + 'member.identifier',
  'field:member:name':       PERM + 'member.name',
  'field:member:nickname':   PERM + 'member.nickname',
  'field:member:username':   PERM + 'member.username',
  'field:member:dept':       PERM + 'member.dept',
  'field:member:status':     PERM + 'member.status',

  // ── 部门管理 / 组织架构 ──
  'org:department:view':   PERM + 'org.departmentView',
  'org:department:manage': PERM + 'org.departmentManage',
  'org:group:view':        PERM + 'org.groupView',
  'org:group:manage':      PERM + 'org.groupManage',
  'op:dept-mgmt:create':   PERM + 'dept.create',
  'op:dept-mgmt:edit':     PERM + 'dept.edit',
  'op:dept-mgmt:delete':   PERM + 'dept.delete',

  // ── 用户组 ──
  'op:group-mgmt:create': PERM + 'group.create',
  'op:group-mgmt:edit':   PERM + 'group.edit',
  'op:group-mgmt:delete': PERM + 'group.delete',

  // ── 角色 ──
  'sys:role:list':              PERM + 'role.list',
  'sys:role:create':            PERM + 'role.create',
  'sys:role:update':            PERM + 'role.edit',
  'sys:role:delete':            PERM + 'role.delete',
  'sys:role:permission:update': PERM + 'role.permissionUpdate',
  'op:role-mgmt:create': PERM + 'role.create',
  'op:role-mgmt:edit':   PERM + 'role.edit',
  'op:role-mgmt:delete': PERM + 'role.delete',
  'op:role-mgmt:assign': PERM + 'role.assign',
  'op:role-mgmt:config': PERM + 'role.config',

  // ── 菜单管理 ──
  'op:menu-layout:edit': PERM + 'menu-layout.edit',

  // ── 租户设置 ──
  'sys:config:manage':       PERM + 'tenantSettings.view',
  'sys:tenant:manage':       PERM + 'tenantSettings.edit',
  'op:tenant-settings:edit': PERM + 'tenantSettings.edit',

  // ── 系统设置 ──
  'op:system-settings:edit':       PERM + 'systemSettings.edit',
  'op:system-settings:compliance': PERM + 'systemSettings.compliance',
  'op:system-settings:upgrade':    PERM + 'systemSettings.upgrade',

  // ── 审计日志 ──
  'audit:log:view':          PERM + 'auditLog.list',
  'audit:log:export':        PERM + 'auditLog.export',
  'audit:retention:manage':  PERM + 'auditLog.retentionManage',
  'op:audit-log:list':   PERM + 'auditLog.list',
  'op:audit-log:export': PERM + 'auditLog.export',
  'op:audit-log:verify': PERM + 'auditLog.verify',

  // ── 字典管理 ──
  'dict:type:view':        PERM + 'dict.typeView',
  'dict:type:manage':      PERM + 'dict.typeManage',
  'dict:item:view':        PERM + 'dict.itemView',
  'dict:item:manage':      PERM + 'dict.itemManage',
  'dict:platform:manage':  PERM + 'dict.platform',
  'op:dict-mgmt:create':   PERM + 'dict.create',
  'op:dict-mgmt:edit':     PERM + 'dict.edit',
  'op:dict-mgmt:delete':   PERM + 'dict.delete',
  'op:dict-mgmt:import':   PERM + 'dict.import',
  'op:dict-mgmt:platform': PERM + 'dict.platform',

  // ── 存储管理 ──
  'storage:object:view':     PERM + 'storage.view',
  'storage:object:manage':   PERM + 'storage.manage',
  'op:storage-mgmt:upload':  PERM + 'storage.upload',
  'op:storage-mgmt:delete':  PERM + 'storage.delete',
  'op:storage-mgmt:cleanup': PERM + 'storage.cleanup',

  // ── 会话管理 ──
  'op:session:view': PERM + 'session.view',
  'op:session:kick': PERM + 'session.kick',

  // ── API 密钥 ──
  'api-key:app:view':    PERM + 'openApi.appView',
  'api-key:app:manage':  PERM + 'openApi.appManage',
  'api-key:key:view':    PERM + 'openApi.keyView',
  'api-key:key:create':  PERM + 'openApi.keyCreate',
  'api-key:key:revoke':  PERM + 'openApi.keyRevoke',
  'op:api-key:view':   PERM + 'apiKey.view',
  'op:api-key:manage': PERM + 'apiKey.manage',
  'op:api-key:doc':    PERM + 'apiKey.doc',

  // ── 协同审批 / 流程引擎 ──
  'bpmn:task:todo':       PERM + 'workflow.todo',
  'bpmn:task:done':       PERM + 'workflow.done',
  'bpmn:task:apply':      PERM + 'workflow.apply',
  'bpmn:task:handle':     PERM + 'workflow.handle',
  'bpmn:model:manage':    PERM + 'workflow.modelManage',
  'bpmn:deploy:write':    PERM + 'workflow.deployWrite',
  'bpmn:process:monitor': PERM + 'workflow.processMonitor',
  'op:approval:launch': PERM + 'approval.launch',
  'op:approval:todo':   PERM + 'approval.todo',
  'op:approval:my':     PERM + 'approval.my',
  'op:approval:done':   PERM + 'approval.done',
  'op:approval:cc':     PERM + 'approval.cc',
  'op:approval:admin':  PERM + 'approval.admin',
  'op:approval:admin:assign-manager': PERM + 'approval.adminAssignManager',

  // ── 消息中心 ──
  'message:message:view':   PERM + 'message.view',
  'message:message:send':   PERM + 'message.announce',
  'message:message:manage': PERM + 'message.manage',
  'op:message:announce': PERM + 'message.announce',
  'op:message:manage':   PERM + 'message.manage',

  // ── AI 智能体 ──
  'ai:assistant:use':       PERM + 'ai.assistantUse',
  'ai:session:manage':      PERM + 'ai.sessionManage',
  'ai:intervention:view':   PERM + 'ai.interventionView',
  'ai:intervention:manage': PERM + 'ai.interventionManage',
  'ai:audit:view':          PERM + 'ai.auditView',
  'ai:audit:export':        PERM + 'ai.auditExport',
  'ai:audit:manage':        PERM + 'ai.auditManage',
  'ai:provider:view':       PERM + 'ai.providerView',
  'ai:provider:manage':     PERM + 'ai.providerManage',
  'ai:knowledge:view':      PERM + 'ai.knowledgeView',
  'ai:knowledge:manage':    PERM + 'ai.knowledgeManage',
  'ai:skill:manage':        PERM + 'ai.skillManage',
  'ai:mcp:view':            PERM + 'ai.mcpView',
  'ai:mcp:manage':          PERM + 'ai.mcpManage',
  'ai:ops:view':            PERM + 'ai.opsView',
  'ai:quota:manage':        PERM + 'ai.quotaManage',

  // ── 样板插件 ──
  'sample:record:view': PERM + 'sample.view',
  'sample:record:edit': PERM + 'sample.edit',

  // ── 平台运营 ──
  'op:tenant-mgmt:create': PERM + 'platform.create',
  'op:tenant-mgmt:edit':   PERM + 'platform.edit',

  // ── 任务中心 ──
  'op:task-center:view':   PERM + 'taskCenter.view',
  'op:task-center:manage': PERM + 'taskCenter.manage',

  // ── 流程作业 ──
  'op:bpmn-jobs:view':          PERM + 'bpmnJobs.view',
  'op:bpmn-jobs:manage':        PERM + 'bpmnJobs.manage',
  'op:bpmn-jobs:system-manage': PERM + 'bpmnJobs.systemManage',

  // ── 故障与死信运维 ──
  'op:bpmn-ops:retry':              PERM + 'bpmnOps.retry',
  'op:bpmn-ops:deadletter-manage':   PERM + 'bpmnOps.deadletterManage',
  'op:bpmn-ops:diagnostics-read':   PERM + 'bpmnOps.diagnosticsRead',
  'op:bpmn-ops:audit-view':         PERM + 'bpmnOps.auditView',
  'op:bpmn-ops:terminate':          PERM + 'bpmnOps.terminate',
  'op:bpmn-ops:skip':               PERM + 'bpmnOps.skip',
  'op:bpmn-ops:patch-var':          PERM + 'bpmnOps.patchVar',
  'op:bpmn-ops:lock-release':       PERM + 'bpmnOps.lockRelease',
  'op:bpmn-ops:orphan-reassign':    PERM + 'bpmnOps.orphanReassign',
  'op:bpmn-ops:sign-govern':        PERM + 'bpmnOps.signGovern',

  // ── 流程监控 ──
  'op:bpmn-monitor:modify':   PERM + 'bpmnMonitor.modify',
  'op:bpmn-monitor:rollback': PERM + 'bpmnMonitor.rollback',

  // ── 待办治理 ──
  'op:bpmn-task:reassign':   PERM + 'bpmnTask.reassign',
  'op:bpmn-task:urge':       PERM + 'bpmnTask.urge',
  'op:bpmn-task:handoff':    PERM + 'bpmnTask.handoff',
  'op:bpmn-task:delegation': PERM + 'bpmnTask.delegation',

  // ── 流程版本与迁移 ──
  'op:bpmn-versions:view':        PERM + 'bpmnVersions.view',
  'op:bpmn-versions:export':      PERM + 'bpmnVersions.export',
  'op:bpmn-versions:control':     PERM + 'bpmnVersions.control',
  'op:bpmn-versions:plan-manage': PERM + 'bpmnVersions.planManage',
  'op:bpmn-versions:execute':     PERM + 'bpmnVersions.execute',
  'op:bpmn-versions:stop':        PERM + 'bpmnVersions.stop',
  'op:bpmn-versions:audit-view':  PERM + 'bpmnVersions.auditView',

  // ── 安全/合规 ──
  'op:break-glass:approve': PERM + 'breakGlass.approve',
};

/**
 * 获取权限点的 i18n key。
 * 若没有显式映射，且属于 menu: 权限点，自动派生动态进入菜单 key。
 */
export function permLabel(code: string): string {
  if (PERM_LABEL_MAP[code]) {
    return PERM_LABEL_MAP[code];
  }
  if (code.startsWith('menu:')) {
    const raw = code.slice(5);
    const camel = raw.replace(/-([a-z])/g, (_, g) => g.toUpperCase());
    return PERM + 'menu.' + camel;
  }
  return '';
}
