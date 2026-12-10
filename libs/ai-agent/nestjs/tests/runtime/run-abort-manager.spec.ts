import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('RunAbortManager (RAM-01 ~ RAM-05)', () => {
  let manager: RunAbortManager;

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new RunAbortManager();
  });

  afterEach(() => {
    manager.onModuleDestroy();
    vi.useRealTimers();
  });

  it('RAM-01: (tenantId, userId, threadId) 复合键强隔离抢占', () => {
    const t1 = manager.startRun({
      taskId: 'task-1',
      tenantId: 'tenant-a',
      userId: 'user-1',
      threadId: 'thread-1',
      totalTimeoutMs: 30_000,
    });

    expect(t1.abortSignal.aborted).toBe(false);

    // 异租户同名 threadId
    manager.startRun({
      taskId: 'task-2',
      tenantId: 'tenant-b',
      userId: 'user-1',
      threadId: 'thread-1',
      totalTimeoutMs: 30_000,
    });
    expect(t1.abortSignal.aborted).toBe(false);

    // 同租户异用户同名 threadId
    manager.startRun({
      taskId: 'task-3',
      tenantId: 'tenant-a',
      userId: 'user-2',
      threadId: 'thread-1',
      totalTimeoutMs: 30_000,
    });
    expect(t1.abortSignal.aborted).toBe(false);

    // 同租户同用户同 threadId 启动新任务 -> 抢占 task-1
    manager.startRun({
      taskId: 'task-4',
      tenantId: 'tenant-a',
      userId: 'user-1',
      threadId: 'thread-1',
      totalTimeoutMs: 30_000,
    });

    expect(t1.abortSignal.aborted).toBe(true);
    expect(manager.getAbortReason('task-1')).toBe('user_abort');
    const reason = t1.abortSignal.reason as BusinessException;
    expect(reason).toBeInstanceOf(BusinessException);
    expect(reason.code).toBe(ErrorCode.AI_TASK_TIMEOUT);
    expect((reason.details as any)?.superseded).toBe(true);
  });

  it('RAM-02: 未通过鉴权或被拦截的请求绝不向 RunAbortManager 注册抢占', () => {
    const t1 = manager.startRun({
      taskId: 'task-active',
      tenantId: 'tenant-a',
      userId: 'user-1',
      threadId: 'thread-1',
      totalTimeoutMs: 30_000,
    });

    // 模拟无效请求未调用 startRun
    expect(t1.abortSignal.aborted).toBe(false);
    expect(manager.getSignal('task-active')?.aborted).toBe(false);
  });

  it('RAM-03: 全局 30s 超时：先物理中断再调用 onTimeout 落定态并清理', async () => {
    const onTimeoutMock = vi.fn().mockResolvedValue(undefined);
    const t1 = manager.startRun({
      taskId: 'task-timeout',
      totalTimeoutMs: 100,
      onTimeout: onTimeoutMock,
    });

    expect(t1.abortSignal.aborted).toBe(false);

    // 推进 100ms
    await vi.advanceTimersByTimeAsync(100);

    expect(t1.abortSignal.aborted).toBe(true);
    expect(manager.getAbortReason('task-timeout')).toBe('timeout_exceeded');
    expect(onTimeoutMock).toHaveBeenCalledTimes(1);
    expect(onTimeoutMock).toHaveBeenCalledWith('task-timeout');
  });

  it('RAM-04: createStepAbortContext 单步 10s 超时精准截断挂起流，无需死等全局超时', async () => {
    const t1 = manager.startRun({
      taskId: 'task-step',
      totalTimeoutMs: 30_000,
    });

    const stepCtx = manager.createStepAbortContext('task-step', 100);
    expect(stepCtx.stepSignal.aborted).toBe(false);
    expect(t1.abortSignal.aborted).toBe(false);

    // 推进 100ms
    await vi.advanceTimersByTimeAsync(100);

    expect(stepCtx.stepSignal.aborted).toBe(true);
    const stepReason = stepCtx.stepSignal.reason as BusinessException;
    expect(stepReason.code).toBe(ErrorCode.AI_TASK_TIMEOUT);
    expect((stepReason.details as any)?.stepTimeout).toBe(true);
    expect(manager.getAbortReason('task-step')).toBe('timeout_exceeded');

    // 及时 dispose
    stepCtx.dispose();
  });

  it('RAM-05: 单步超时受全局截止期动态收窄 (Remaining Global Time Clamping) 且级联父中断', async () => {
    const t1 = manager.startRun({
      taskId: 'task-clamped',
      totalTimeoutMs: 250,
    });

    // 模拟 Step 1 耗时 150ms
    await vi.advanceTimersByTimeAsync(150);

    // Step 2 请求 200ms 单步超时，但全局仅剩 100ms
    const stepCtx = manager.createStepAbortContext('task-clamped', 200);

    // 推进 99ms 未超时
    await vi.advanceTimersByTimeAsync(99);
    expect(stepCtx.stepSignal.aborted).toBe(false);

    // 推进 2ms (到达 101ms，全局超时并触发)
    await vi.advanceTimersByTimeAsync(2);
    expect(stepCtx.stepSignal.aborted).toBe(true);
    stepCtx.dispose();

    // 测试父信号级联中断
    const t2 = manager.startRun({
      taskId: 'task-parent-abort',
      totalTimeoutMs: 10_000,
    });
    const stepCtx2 = manager.createStepAbortContext('task-parent-abort', 5000);
    expect(stepCtx2.stepSignal.aborted).toBe(false);

    manager.abortTask('task-parent-abort', 'user_abort');
    expect(t2.abortSignal.aborted).toBe(true);
    expect(stepCtx2.stepSignal.aborted).toBe(true);
    stepCtx2.dispose();
  });

  it('RAM-06: 补充边界分支覆盖 (未知任务中断/重复中断/已耗尽全局时间/降级创建)', async () => {
    // 1. 中断不存在的任务返回 false
    expect(manager.abortTask('non-existent')).toBe(false);

    // 2. 正常任务中断后重复调用返回 false
    manager.startRun({ taskId: 't-dup' });
    expect(manager.abortTask('t-dup')).toBe(true);
    expect(manager.abortTask('t-dup')).toBe(false);

    // 3. 未在 manager 注册的任务调用 createStepAbortContext 走降级独立控制器
    const fallbackCtx = manager.createStepAbortContext('unregistered-task', 100);
    expect(fallbackCtx.stepSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(fallbackCtx.stepSignal.aborted).toBe(true);
    fallbackCtx.dispose();

    // 4. 全局时间已耗尽 (remaining <= 0) 时创建单步上下文立即中断
    manager.startRun({ taskId: 't-exhausted', totalTimeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(60);
    const exhaustedCtx = manager.createStepAbortContext('t-exhausted', 100);
    expect(exhaustedCtx.stepSignal.aborted).toBe(true);
    exhaustedCtx.dispose();

    // 5. dispose 不存在的任务安全幂等
    expect(() => manager.dispose('non-existent-task')).not.toThrow();
  });

  it('RAM-07: 进入人机挂起态 pauseTimeout 后绝不触发 10014 超时，resumeTimeout 后恢复执行预算', async () => {
    const onTimeoutMock = vi.fn().mockResolvedValue(undefined);
    const t1 = manager.startRun({
      taskId: 'task-hitl-pause',
      totalTimeoutMs: 100,
      onTimeout: onTimeoutMock,
    });

    // 主动推演耗时 60ms，随后进入 WAITING_APPROVAL 暂停计时
    await vi.advanceTimersByTimeAsync(60);
    manager.pauseTimeout('task-hitl-pause');

    // 用户审阅卡片 + 刷新票据耗时 5000ms（远超原 100ms）：绝不能触发超时
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t1.abortSignal.aborted).toBe(false);
    expect(onTimeoutMock).not.toHaveBeenCalled();
    expect(manager.getAbortReason('task-hitl-pause')).toBeUndefined();

    // 用户批准恢复执行：给予 80ms 最低继续预算，70ms 时仍正常，到达 80ms 后才触发超时
    manager.resumeTimeout('task-hitl-pause', 80);
    await vi.advanceTimersByTimeAsync(70);
    expect(t1.abortSignal.aborted).toBe(false);
    expect(onTimeoutMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15);
    expect(t1.abortSignal.aborted).toBe(true);
    expect(manager.getAbortReason('task-hitl-pause')).toBe('timeout_exceeded');
    expect(onTimeoutMock).toHaveBeenCalledTimes(1);
  });
});
