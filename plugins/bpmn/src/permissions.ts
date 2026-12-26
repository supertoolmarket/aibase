export const BPMN_PERMISSIONS = {
  TASK_TODO: 'bpmn:task:todo',
  TASK_DONE: 'bpmn:task:done',
  TASK_APPLY: 'bpmn:task:apply',
  TASK_HANDLE: 'bpmn:task:handle',
  MODEL_MANAGE: 'bpmn:model:manage',
  DEPLOY_WRITE: 'bpmn:deploy:write',
  PROCESS_MONITOR: 'bpmn:process:monitor',
} as const;

export type BpmnPermissionCode = (typeof BPMN_PERMISSIONS)[keyof typeof BPMN_PERMISSIONS];
