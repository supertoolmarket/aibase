import { apiGet, apiPost, apiPut, apiDelete } from '@supertoolmarket/admin-ui';

export interface ApprovalDef {
  id: string;
  code: string;
  name: string;
  groupCode: string | null;
  groupName: string | null;
  procDefKey: string | null;
  status: 'draft' | 'published' | 'disabled';
}

export interface PendingTaskItem {
  id: string;
  name: string;
  taskDefinitionKey: string;
  processInstanceId: string;
  processDefinitionKey: string;
  processDefinitionName?: string;
  businessKey?: string;
  assignee?: string | null;
  assigneeName?: string | null;
  assigneeCode?: string | null;
  candidateUserIds?: string[];
  candidateGroupIds?: string[];
  candidateCount?: number;
  priority: number;
  createTime: string;
  dueDate?: string | null;
  stayDurationHours: number;
  stayDurationDesc: string;
  stalenessLevel: 'NORMAL' | 'WARN_24H' | 'ALERT_48H' | 'CRITICAL_72H';
  isDelegated?: boolean;
  delegationOwner?: string | null;
  delegationOwnerName?: string | null;
  delegationOwnerCode?: string | null;
  urgingCooldownRemainingSeconds?: number;
  urgingCountToday?: number;
}

export interface PendingTaskListResult {
  items: PendingTaskItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    total: number;
    warn24h: number;
    alert48h: number;
    critical72h: number;
  };
}

export interface PendingTaskQueryParams {
  page?: number;
  pageSize?: number;
  assignee?: string;
  assigneeId?: string;
  claimStatus?: 'ALL' | 'CLAIMED' | 'UNCLAIMED' | 'ASSIGNED' | 'UNASSIGNED';
  candidateGroup?: string;
  processDefinitionKey?: string;
  businessKey?: string;
  searchKeyword?: string;
  stalenessLevel?: 'NORMAL' | 'WARN_24H' | 'ALERT_48H' | 'CRITICAL_72H';
  sortBy?: 'createTime' | 'stayDuration';
  sortOrder?: 'asc' | 'desc';
}

export interface ReassignTasksDto {
  requestId?: string;
  taskIds: string[];
  targetUserId?: string;
  targetAssigneeId?: string;
  reason: string;
}

export interface ReassignTasksResult {
  successCount: number;
  failedCount: number;
  updatedTaskIds: string[];
  failures: Array<{ taskId: string; message: string }>;
}

export interface UrgeTaskDto {
  taskId: string;
  channel?: 'IN_APP' | 'WECOM' | 'WECHAT_WORK' | 'DINGTALK' | 'SMS' | 'EMAIL' | 'SITE' | 'ALL';
  content?: string;
  escalateToManager?: boolean;
  managerId?: string;
  escalateToManagerId?: string;
}

export interface UrgeTaskResult {
  urgingId: string;
  cooldownRemainingSeconds: number;
  urgingCountToday: number;
  escalatedToManager: boolean;
  managerId?: string | null;
  channel: string;
}

export interface TaskUrgingLogItem {
  id: string;
  taskId: string;
  procInstId: string;
  assigneeId: string;
  escalatedToManagerId?: string | null;
  channel: string;
  content: string;
  senderId: string;
  sendStatus: string;
  createdAt: string;
}

export interface HandoffAssetSummary {
  directTasks: Array<{
    id: string;
    name: string;
    processInstanceId: string;
    processDefinitionKey: string;
    createTime: string;
    stayDurationHours: number;
    stayDurationDesc?: string;
  }>;
  candidateTasks: Array<{
    id: string;
    name: string;
    processInstanceId: string;
    groupIds: string[];
    isSoleCandidate: boolean;
  }>;
  startedInstances: Array<{
    id: string;
    processDefinitionKey: string;
    businessKey?: string;
    startTime: string;
    status: string;
  }>;
  counts: {
    directTasksCount: number;
    candidateTasksCount: number;
    startedInstancesCount: number;
    soleCandidateIslandCount: number;
  };
}

export interface HandoffExecuteDto {
  requestId?: string;
  sourceUserId: string;
  targetUserId: string;
  policy: {
    autoJoinCandidateGroups?: boolean;
    transferStartedInstances?: boolean;
    handoffScope?: 'ALL' | 'CUSTOM';
    selectedTaskIds?: string[];
    selectedInstanceIds?: string[];
    selectedCandidateTaskIds?: string[];
    itemTargetUserMap?: Record<string, string>;
  };
  reason: string;
}

export interface HandoffBatchItem {
  id: string;
  batchNo: string;
  tenantId: string;
  sourceUserId: string;
  targetUserId: string;
  sourceUserName?: string;
  sourceUserCode?: string;
  targetUserName?: string;
  targetUserCode?: string;
  totalTasksCount: number;
  totalInstancesCount: number;
  policySnapshot: Record<string, unknown>;
  reason?: string;
  operatorId: string;
  operatorType: string;
  createdAt: string;
}

export interface HandoffBatchDetailItem {
  id: string;
  batchId: string;
  assetType: 'TASK' | 'CANDIDATE' | 'INSTANCE';
  taskId?: string;
  procInstId: string;
  processDefinitionKey: string;
  taskName?: string;
  targetUserId?: string;
  targetUserName?: string;
  targetUserCode?: string;
  previousState?: string;
  resultStatus: string;
  errorMessage?: string;
  createdAt: string;
}

export interface HandoffBatchQueryParams {
  page?: number;
  pageSize?: number;
  sourceUserId?: string;
  targetUserId?: string;
  searchKeyword?: string;
}

export interface DelegationRuleItem {
  id: string;
  tenantId: string;
  delegatorId: string;
  delegateeId: string;
  delegatorName?: string;
  delegatorCode?: string;
  delegateeName?: string;
  delegateeCode?: string;
  startTime: string;
  endTime: string;
  scopeType: 'ALL' | 'CATEGORY' | 'PROCESS';
  scopeValues?: string[];
  excludedProcessKeys?: string[];
  reason?: string;
  status: 'ACTIVE' | 'DISABLED' | 'EXPIRED';
  dynamicStatus?: 'ACTIVE' | 'PENDING' | 'EXPIRED' | 'DISABLED';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDelegationRuleDto {
  delegatorId: string;
  delegateeId: string;
  startTime: string;
  endTime: string;
  scopeType: 'ALL' | 'CATEGORY' | 'PROCESS';
  scopeValues?: string[];
  excludedProcessKeys?: string[];
  reason?: string;
}

export interface UpdateDelegationRuleDto {
  delegateeId?: string;
  startTime?: string;
  endTime?: string;
  scopeType?: 'ALL' | 'CATEGORY' | 'PROCESS';
  scopeValues?: string[];
  excludedProcessKeys?: string[];
  reason?: string;
  status?: 'ACTIVE' | 'DISABLED';
}

export interface DelegationRuleQueryParams {
  page?: number;
  pageSize?: number;
  delegatorId?: string;
  delegateeId?: string;
  status?: 'ACTIVE' | 'DISABLED' | 'EXPIRED';
  searchKeyword?: string;
  keyword?: string;
}

function unwrapEnginePayload<T>(raw: unknown): T {
  let cur: unknown = raw;
  for (let i = 0; i < 3; i++) {
    if (cur && typeof cur === 'object' && 'code' in cur && 'data' in cur) {
      cur = (cur as { data: unknown }).data;
    } else {
      break;
    }
  }
  return cur as T;
}

export function listAllDefs(params?: { status?: string }): Promise<ApprovalDef[]> {
  return apiGet<unknown>('/bpmn/defs', params as Record<string, unknown>).then((r) => unwrapEnginePayload<ApprovalDef[]>(r));
}

export const taskGovernanceApi = {
  listPendingTasks(params?: PendingTaskQueryParams): Promise<PendingTaskListResult> {
    return apiGet<unknown>('/bpmn/ops/task/pending', params as Record<string, unknown>).then((r) =>
      unwrapEnginePayload<PendingTaskListResult>(r),
    );
  },
  reassignTasks(dto: ReassignTasksDto): Promise<ReassignTasksResult> {
    return apiPost<unknown>('/bpmn/ops/task/reassign', dto).then((r) =>
      unwrapEnginePayload<ReassignTasksResult>(r),
    );
  },
  urgeTask(dto: UrgeTaskDto): Promise<UrgeTaskResult> {
    return apiPost<unknown>('/bpmn/ops/task/urge', dto).then((r) =>
      unwrapEnginePayload<UrgeTaskResult>(r),
    );
  },
  listTaskUrgingLogs(taskId: string): Promise<TaskUrgingLogItem[]> {
    return apiGet<unknown>(`/bpmn/ops/task/${encodeURIComponent(taskId)}/urging-logs`).then((r) =>
      unwrapEnginePayload<TaskUrgingLogItem[]>(r),
    );
  },

  scanUserAssets(userId: string, groupMemberCounts?: Record<string, number>): Promise<HandoffAssetSummary> {
    const params: Record<string, unknown> = { userId };
    if (groupMemberCounts) {
      params.groupMemberCounts = JSON.stringify(groupMemberCounts);
    }
    return apiGet<unknown>('/bpmn/ops/handoff/scan', params).then((r) =>
      unwrapEnginePayload<HandoffAssetSummary>(r),
    );
  },
  executeHandoff(dto: HandoffExecuteDto): Promise<{ batchId: string; batchNo: string }> {
    return apiPost<unknown>('/bpmn/ops/handoff/execute', dto).then((r) =>
      unwrapEnginePayload<{ batchId: string; batchNo: string }>(r),
    );
  },
  listHandoffBatches(params?: HandoffBatchQueryParams): Promise<{ items: HandoffBatchItem[]; total: number }> {
    return apiGet<unknown>('/bpmn/ops/handoff/batches', params as Record<string, unknown>).then((r) =>
      unwrapEnginePayload<{ items: HandoffBatchItem[]; total: number }>(r),
    );
  },
  listHandoffItems(batchId: string): Promise<HandoffBatchDetailItem[]> {
    return apiGet<unknown>(`/bpmn/ops/handoff/batches/${encodeURIComponent(batchId)}/items`).then((r) =>
      unwrapEnginePayload<HandoffBatchDetailItem[]>(r),
    );
  },

  listDelegationRules(params?: DelegationRuleQueryParams): Promise<{ items: DelegationRuleItem[]; total: number }> {
    return apiGet<unknown>('/bpmn/ops/delegation/rules', params as Record<string, unknown>).then((r) =>
      unwrapEnginePayload<{ items: DelegationRuleItem[]; total: number }>(r),
    );
  },
  createDelegationRule(dto: CreateDelegationRuleDto): Promise<{ id: string }> {
    return apiPost<unknown>('/bpmn/ops/delegation/rules', dto).then((r) =>
      unwrapEnginePayload<{ id: string }>(r),
    );
  },
  updateDelegationRule(id: string, dto: UpdateDelegationRuleDto): Promise<{ id: string }> {
    return apiPut<unknown>(`/bpmn/ops/delegation/rules/${encodeURIComponent(id)}`, dto).then((r) =>
      unwrapEnginePayload<{ id: string }>(r),
    );
  },
  updateDelegationRuleStatus(id: string, status: 'ACTIVE' | 'DISABLED'): Promise<{ id: string; status: string }> {
    return apiPut<unknown>(`/bpmn/ops/delegation/rules/${encodeURIComponent(id)}/status`, { status }).then((r) =>
      unwrapEnginePayload<{ id: string; status: string }>(r),
    );
  },
  deleteDelegationRule(id: string): Promise<{ success: boolean }> {
    return apiDelete<unknown>(`/bpmn/ops/delegation/rules/${encodeURIComponent(id)}`).then((r) =>
      unwrapEnginePayload<{ success: boolean }>(r),
    );
  },

  listMyDelegationRules(params?: DelegationRuleQueryParams): Promise<{ items: DelegationRuleItem[]; total: number }> {
    return apiGet<unknown>('/bpmn/ops/delegation/my-rules', params as Record<string, unknown>).then((r) =>
      unwrapEnginePayload<{ items: DelegationRuleItem[]; total: number }>(r),
    );
  },
  createMyDelegationRule(dto: Omit<CreateDelegationRuleDto, 'delegatorId'>): Promise<{ id: string }> {
    return apiPost<unknown>('/bpmn/ops/delegation/my-rules', dto).then((r) =>
      unwrapEnginePayload<{ id: string }>(r),
    );
  },
  updateMyDelegationRule(id: string, dto: UpdateDelegationRuleDto): Promise<{ id: string }> {
    return apiPut<unknown>(`/bpmn/ops/delegation/my-rules/${encodeURIComponent(id)}`, dto).then((r) =>
      unwrapEnginePayload<{ id: string }>(r),
    );
  },
  updateMyDelegationRuleStatus(id: string, status: 'ACTIVE' | 'DISABLED'): Promise<{ id: string; status: string }> {
    return apiPut<unknown>(`/bpmn/ops/delegation/my-rules/${encodeURIComponent(id)}/status`, { status }).then((r) =>
      unwrapEnginePayload<{ id: string; status: string }>(r),
    );
  },
  deleteMyDelegationRule(id: string): Promise<{ success: boolean }> {
    return apiDelete<unknown>(`/bpmn/ops/delegation/my-rules/${encodeURIComponent(id)}`).then((r) =>
      unwrapEnginePayload<{ success: boolean }>(r),
    );
  },

  listCategories(): Promise<Array<{ id: string; code: string; name: string; description?: string }>> {
    return apiGet<unknown>('/bpmn/proc-categories').then((r) =>
      unwrapEnginePayload<Array<{ id: string; code: string; name: string; description?: string }>>(r),
    );
  },
};
