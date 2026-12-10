import { describe, it, expect } from 'vitest';
import { TaskStatus, isValidTaskStatusTransition, TERMINAL_TASK_STATUSES } from '../../src/enums/task-status';

describe('TaskStatus Enum Definition (TC-CORE-STATUS-01)', () => {
  it('应严格包含功能清单定义的 7 个权威状态值', () => {
    expect(TaskStatus.RUNNING).toBe('running');
    expect(TaskStatus.WAITING_INPUT).toBe('waiting_input');
    expect(TaskStatus.WAITING_APPROVAL).toBe('waiting_approval');
    expect(TaskStatus.COMPLETED).toBe('completed');
    expect(TaskStatus.FAILED).toBe('failed');
    expect(TaskStatus.CANCELLED).toBe('cancelled');
    expect(TaskStatus.REJECTED).toBe('rejected');

    // 验证枚举值完整集合长度恰为 7
    const values = Object.values(TaskStatus);
    expect(values).toHaveLength(7);
    expect(values).toEqual([
      'running',
      'waiting_input',
      'waiting_approval',
      'completed',
      'failed',
      'cancelled',
      'rejected',
    ]);
  });

  it('严禁出现已废弃或非标状态定义 (pending / awaiting_approval)', () => {
    expect((TaskStatus as any).PENDING).toBeUndefined();
    expect((TaskStatus as any).pending).toBeUndefined();
    expect((TaskStatus as any).AWAITING_APPROVAL).toBeUndefined();
    expect((TaskStatus as any).awaiting_approval).toBeUndefined();
  });
});

describe('isValidTaskStatusTransition State Machine Guard (TC-CORE-STATUS-02)', () => {
  it('人工确认与拒绝的核心流转路径断言', () => {
    // 运行中 -> 等待确认
    expect(isValidTaskStatusTransition(TaskStatus.RUNNING, TaskStatus.WAITING_APPROVAL)).toBe(true);
    // 等待确认 -> 人工同意后恢复运行
    expect(isValidTaskStatusTransition(TaskStatus.WAITING_APPROVAL, TaskStatus.RUNNING)).toBe(true);
    // 等待确认 -> 人工明确拒绝 (流转至 rejected 终态)
    expect(isValidTaskStatusTransition(TaskStatus.WAITING_APPROVAL, TaskStatus.REJECTED)).toBe(true);
    // 等待确认 -> 用户主动取消任务
    expect(isValidTaskStatusTransition(TaskStatus.WAITING_APPROVAL, TaskStatus.CANCELLED)).toBe(true);
  });

  it('常规运行与输入流转路径断言', () => {
    expect(isValidTaskStatusTransition(TaskStatus.RUNNING, TaskStatus.WAITING_INPUT)).toBe(true);
    expect(isValidTaskStatusTransition(TaskStatus.WAITING_INPUT, TaskStatus.RUNNING)).toBe(true);
    expect(isValidTaskStatusTransition(TaskStatus.RUNNING, TaskStatus.COMPLETED)).toBe(true);
    expect(isValidTaskStatusTransition(TaskStatus.RUNNING, TaskStatus.FAILED)).toBe(true);
    expect(isValidTaskStatusTransition(TaskStatus.RUNNING, TaskStatus.CANCELLED)).toBe(true);
  });

  it('终态物理锁定：rejected / completed / failed / cancelled 严禁向任何状态流转', () => {
    const terminalStates = Array.from(TERMINAL_TASK_STATUSES);
    const allStates = Object.values(TaskStatus) as TaskStatus[];

    for (const terminal of terminalStates) {
      for (const target of allStates) {
        expect(isValidTaskStatusTransition(terminal, target)).toBe(false);
      }
    }
  });

  it('非法或未知状态转移安全返回 false', () => {
    expect(isValidTaskStatusTransition('unknown_state' as any, TaskStatus.RUNNING)).toBe(false);
  });
});
