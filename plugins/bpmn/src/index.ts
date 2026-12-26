import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { schemaSql as schedulerSchemaSql } from '@supertoolmarket/pg-scheduler';
import { getEngineSchemaSql } from '@supertoolmarket/bpmn-engine';
import { AdminBpmnModule } from './server/bpmn.module.js';
import { bpmnFrontendPlugin, bpmnDashboardExtension } from './client/bpmn.client.js';
import { BPMN_PERMISSIONS } from './permissions.js';

export * from './permissions.js';
export * from './server/index.js';
export * from './client/index.js';

export const BPMN_SCHEDULER_SCHEMA_SQL = schedulerSchemaSql('bpmn_sch_');
export const BPMN_PLUGIN_SCHEMA_SQL = `${getEngineSchemaSql()}\n\n${BPMN_SCHEDULER_SCHEMA_SQL}`;

const BPMN_ENGINE_TABLES = [
  'bpm_ge_bytearray', 'bpm_ge_property', 'bpm_repo_deployment', 'bpm_repo_procdef',
  'bpm_repo_decision_def', 'bpm_hi_decision_exec', 'bpm_ru_event_subscription',
  'bpm_ru_execution', 'bpm_ru_identitylink', 'bpm_ru_process_instance', 'bpm_ru_task',
  'bpm_ru_variable', 'bpm_hi_activity_inst', 'bpm_hi_identitylink', 'bpm_hi_proc_inst',
  'bpm_hi_task_inst', 'bpm_hi_task_log', 'bpm_hi_var_detail', 'bpm_hi_variable_inst',
  'bpm_hi_comment', 'bpm_form_def', 'bpm_approval_draft', 'bpm_approval_command',
  'bpm_job_ref', 'bpm_cc', 'bpm_proc_category', 'bpm_application_draft',
  'bpm_approval_recall', 'bpm_ops_incident', 'bpm_ops_audit_log', 'bpm_ops_recovery_batch',
  'bpm_ops_recovery_item', 'bpm_ops_request', 'bpm_job_trace', 'bpm_delegation_rule',
  'bpm_ops_handoff_batch', 'bpm_ops_handoff_item', 'bpm_ops_task_urging',
  'bpm_ops_migration_plan', 'bpm_ops_migration_batch', 'bpm_ops_migration_item',
  'bpm_telemetry_outbox',
];

export const BPMN_FUNCTION_GRANTS: Record<string, ('runtime' | 'scheduler' | 'internal')[]> = {
  'fn_bpmn_resolve_job_tenant(VARCHAR)': ['runtime', 'scheduler'],
};

const BPMN_SCHEDULER_TABLES = [
  'bpmn_sch_job', 'bpmn_sch_deadletter_job', 'bpmn_sch_state_history',
  'bpmn_sch_node', 'bpmn_sch_config', 'bpmn_sch_task_def', 'bpmn_sch_schema',
  'bpm_job_ref',
  'bpm_ops_incident', 'bpm_ops_recovery_item',
  'bpm_ops_migration_batch', 'bpm_ops_migration_item',
  'bpm_ru_process_instance',
  'bpm_job_trace',
];

const ALL_BPMN_PLUGIN_TABLES = Array.from(new Set([...BPMN_ENGINE_TABLES, ...BPMN_SCHEDULER_TABLES]));

export const bpmnBackendPlugin: AdminBackendPlugin = {
  name: 'bpmn',
  displayName: 'BPM 流程审批工作台',
  version: '0.1.0',
  kind: 'fullstack',
  dependencies: {
    optional: ['org', 'storage', 'message', 'ai-agent'],
  },
  modules: [
    AdminBpmnModule.forRoot({
      enableScheduler:
        process.env.BPMN_ENABLE_SCHEDULER === 'false' || process.env.BPMN_READONLY_MODE === 'true'
          ? false
          : undefined,
    }),
  ],
  schemaSql: BPMN_PLUGIN_SCHEMA_SQL,
  functionGrants: BPMN_FUNCTION_GRANTS,
  schedulerTables: BPMN_SCHEDULER_TABLES,
  targetSchema: 'public',
  postInstallSql: ({ runtimeRole, schedulerRole }) => {
    const allTableList = ALL_BPMN_PLUGIN_TABLES.map((t) => `"${t}"`).join(', ');
    const schTableList = BPMN_SCHEDULER_TABLES.map((t) => `"${t}"`).join(', ');
    return `
      GRANT SELECT, INSERT, UPDATE, DELETE ON ${allTableList} TO "${runtimeRole}";
      ${schedulerRole ? `GRANT SELECT, INSERT, UPDATE, DELETE ON ${schTableList} TO "${schedulerRole}";` : ''}
      ${schedulerRole ? `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${schedulerRole}";` : ''}
      ALTER TABLE IF EXISTS "bpm_telemetry_outbox" DISABLE ROW LEVEL SECURITY;
    `;
  },
  permissions: [
    {
      module: 'bpmn',
      moduleName: '流程审批中心',
      permissions: [
        { code: BPMN_PERMISSIONS.TASK_TODO, name: '查看待我审批' },
        { code: BPMN_PERMISSIONS.TASK_DONE, name: '查看我已审批' },
        { code: BPMN_PERMISSIONS.TASK_APPLY, name: '发起流程申请' },
        { code: BPMN_PERMISSIONS.TASK_HANDLE, name: '执行审批办理' },
        { code: BPMN_PERMISSIONS.MODEL_MANAGE, name: '流程模型设计与维护' },
        { code: BPMN_PERMISSIONS.DEPLOY_WRITE, name: '流程模型发布与部署' },
        { code: BPMN_PERMISSIONS.PROCESS_MONITOR, name: '流程实例监控与运维干预' },
      ],
    },
  ],
};

export { bpmnFrontendPlugin, bpmnDashboardExtension };
export const backendPlugin: AdminBackendPlugin = bpmnBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = bpmnFrontendPlugin;
export default backendPlugin;
