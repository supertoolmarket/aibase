/**
 * 任务执行状态机 7 态标准枚举
 * 严格依据《01-功能清单》第 286 行 [REQ-03-06] 权威定义
 */
export enum TaskStatus {
  RUNNING = 'running',                   // 运行中
  WAITING_INPUT = 'waiting_input',       // 等待用户补充输入
  WAITING_APPROVAL = 'waiting_approval', // 等待人工确认审批
  COMPLETED = 'completed',               // 执行完成 (终态)
  FAILED = 'failed',                     // 执行失败 (终态)
  CANCELLED = 'cancelled',               // 主动取消 (终态)
  REJECTED = 'rejected',                 // 人工明确拒绝 (终态)
}

/** 终态集合：物理锁定，严禁向任何状态转移 */
export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  TaskStatus.COMPLETED,
  TaskStatus.FAILED,
  TaskStatus.CANCELLED,
  TaskStatus.REJECTED,
]);

/** 合法状态流转白名单矩阵 */
const VALID_TRANSITIONS: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  [TaskStatus.RUNNING]: new Set([
    TaskStatus.WAITING_INPUT,
    TaskStatus.WAITING_APPROVAL,
    TaskStatus.COMPLETED,
    TaskStatus.FAILED,
    TaskStatus.CANCELLED,
  ]),
  [TaskStatus.WAITING_INPUT]: new Set([
    TaskStatus.RUNNING,
    TaskStatus.FAILED,
    TaskStatus.CANCELLED,
  ]),
  [TaskStatus.WAITING_APPROVAL]: new Set([
    TaskStatus.RUNNING,   // 人工确认通过，恢复运行
    TaskStatus.REJECTED,  // 人工明确拒绝，流转至 rejected 终态
    TaskStatus.CANCELLED, // 用户主动取消
  ]),
  // 终态集合：允许流转集合为空
  [TaskStatus.COMPLETED]: new Set(),
  [TaskStatus.FAILED]: new Set(),
  [TaskStatus.CANCELLED]: new Set(),
  [TaskStatus.REJECTED]: new Set(),
};

/**
 * 校验任务状态转移是否合法
 */
export function isValidTaskStatusTransition(from: TaskStatus, to: TaskStatus): boolean {
  if (TERMINAL_TASK_STATUSES.has(from)) {
    return false;
  }
  return VALID_TRANSITIONS[from]?.has(to) ?? false;
}

