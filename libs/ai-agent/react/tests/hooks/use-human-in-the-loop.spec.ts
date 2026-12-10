import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { TaskStatus, BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { useHumanInTheLoop } from '../../src/hooks/use-human-in-the-loop';

describe('useHumanInTheLoop Hook', () => {
  it('初始状态为 waiting_approval，调用 approve 切换为 running', () => {
    const onApprove = vi.fn();
    const { result } = renderHook(() => useHumanInTheLoop({ onApprove }));

    expect(result.current.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(result.current.isWaitingApproval).toBe(true);

    act(() => {
      result.current.approve();
    });

    expect(result.current.status).toBe(TaskStatus.RUNNING);
    expect(result.current.isWaitingApproval).toBe(false);
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('调用 reject 切换为 rejected 并记录拒绝原因', () => {
    const onReject = vi.fn();
    const { result } = renderHook(() => useHumanInTheLoop({ onReject }));

    act(() => {
      result.current.reject('出差预算超标，退回重填');
    });

    expect(result.current.status).toBe(TaskStatus.REJECTED);
    expect(result.current.rejectionReason).toBe('出差预算超标，退回重填');
    expect(onReject).toHaveBeenCalledWith('出差预算超标，退回重填');
  });

  it('任务已处于 rejected 终态时，禁止重复流转或批准，抛出 AI_PERMISSION_DENIED', () => {
    const { result } = renderHook(() => useHumanInTheLoop({ initialStatus: TaskStatus.REJECTED }));

    expect(() => {
      act(() => {
        result.current.approve();
      });
    }).toThrowError(BusinessException);

    expect(() => {
      act(() => {
        result.current.reject('再次拒绝');
      });
    }).toThrowError(BusinessException);
  });

  it('同一执行批次内并发触发 approve 和 reject 时，同步锁严格保证互斥，阻断后续决策', () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const { result } = renderHook(() => useHumanInTheLoop({ onApprove, onReject }));

    let rejectError: any;
    act(() => {
      result.current.approve();
      // 在同一批次内立刻紧接着调用 reject
      try {
        result.current.reject('并发拒绝');
      } catch (err) {
        rejectError = err;
      }
    });

    expect(rejectError).toBeInstanceOf(BusinessException);
    expect(rejectError.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onReject).not.toHaveBeenCalled();
    expect(result.current.status).toBe(TaskStatus.RUNNING);
  });

  it('初始状态为 waiting_input 等非待审批态时，禁止执行 approve 或 reject', () => {
    const { result } = renderHook(() => useHumanInTheLoop({ initialStatus: TaskStatus.WAITING_INPUT }));

    expect(() => {
      act(() => {
        result.current.approve();
      });
    }).toThrowError(BusinessException);

    expect(() => {
      act(() => {
        result.current.reject('非法状态拒绝');
      });
    }).toThrowError(BusinessException);
  });
});
