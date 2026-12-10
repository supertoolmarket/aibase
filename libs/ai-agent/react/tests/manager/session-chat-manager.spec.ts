import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TaskStatus, ErrorCode, BusinessException, AgentTaskSnapshot } from '@supertoolmarket/ai-agent-core';
import { SessionChatManager } from '../../src/manager/session-chat-manager';

describe('Spike V-01 & V-06: SessionChatManager 架构攻坚与核心技术测试套件', () => {
  const TASK_A = '01933076-7e3e-4539-81bc-569055811001';
  const TASK_B = '01933076-7e3e-4539-81bc-569055812002';

  beforeEach(() => {
    vi.useFakeTimers();
    SessionChatManager.resetAll();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('TC-V01-01: StrictMode 双重挂载防重复建连断言', () => {
    const manager = SessionChatManager.getInstance('test-session-01');

    // Mount 1
    manager.acquire();
    expect(manager.subscriberCount).toBe(1);

    // Unmount 1 at 10ms (StrictMode cleanup)
    vi.advanceTimersByTime(10);
    manager.release();
    expect(manager.subscriberCount).toBe(0);

    // Mount 2 at 15ms (10ms + 5ms, within the 50ms lease window)
    vi.advanceTimersByTime(5);
    manager.acquire();
    expect(manager.subscriberCount).toBe(1);

    // Advance 100ms: the 50ms timer should have been canceled, no disconnection occurred
    vi.advanceTimersByTime(100);
    expect(manager.subscriberCount).toBe(1);
  });

  it('TC-V01-02: 真实卸载状态保留与重入无损恢复断言', () => {
    const manager = SessionChatManager.getInstance('test-session-02');
    const task = manager.setActiveTask(TASK_A);
    task.messages = [{ id: 'msg-1', role: 'user', content: '请帮我请假' }];
    task.stepCount = 1;

    manager.acquire();
    expect(manager.subscriberCount).toBe(1);

    // Real unmount: wait 80ms (> 50ms lease timeout)
    manager.release();
    expect(manager.subscriberCount).toBe(0);
    vi.advanceTimersByTime(80);

    // Disconnected, but task state in store is 100% preserved
    expect(manager.isConnected).toBe(false);
    expect(task.messages).toHaveLength(1);
    expect(task.stepCount).toBe(1);

    // User re-enters
    manager.acquire();
    const restored = manager.activeTask;
    expect(restored?.taskId).toBe(TASK_A);
    expect(restored?.messages[0].content).toBe('请帮我请假');
    expect(restored?.stepCount).toBe(1);
  });

  it('TC-V01-03: 任务级 SDK 上下文全维度物理隔离断言', () => {
    const manager = SessionChatManager.getInstance('test-session-03');

    // Task A running
    const taskA = manager.setActiveTask(TASK_A);
    taskA.messages = [{ id: 'a-1', role: 'user', content: 'Task A' }];

    // User switches and starts Task B
    const taskB = manager.setActiveTask(TASK_B);
    taskB.messages = [{ id: 'b-1', role: 'user', content: 'Task B' }];

    // Delayed chunk for Task A arrives
    taskA.lastSeq = 1;
    manager.processChunk(TASK_A, { seq: 2, type: '0:', payload: 'A text' });

    // Task A data only enters Task A, never leaks into Task B
    expect(taskA.lastSeq).toBe(2);
    expect(taskB.messages).toHaveLength(1);
    expect(taskB.messages[0].id).toBe('b-1');

    // Aborting Task A does NOT abort Task B
    const abortASpy = vi.spyOn(taskA.abortController!, 'abort');
    const abortBSpy = vi.spyOn(taskB.abortController!, 'abort');

    manager.userStop(TASK_A);
    expect(abortASpy).toHaveBeenCalled();
    expect(abortBSpy).not.toHaveBeenCalled();
    expect(taskB.isExplicitlyStopped).toBe(false);
  });

  it('TC-V01-04: 派生加载状态与本地停止意图瞬时响应断言', () => {
    const manager = SessionChatManager.getInstance('test-session-04');
    const task = manager.setActiveTask(TASK_A);
    task.status = TaskStatus.RUNNING;
    task.isExplicitlyStopped = false;

    // Derived loading state is true
    expect(manager.isCurrentLoading).toBe(true);

    // User clicks stop
    manager.userStop(TASK_A);

    // Local stop is true, loading instantly becomes false
    expect(task.isExplicitlyStopped).toBe(true);
    expect(manager.isCurrentLoading).toBe(false);

    // Authoritative task status still stays RUNNING until server acknowledges
    expect(task.status).toBe(TaskStatus.RUNNING);

    // Server acknowledges cancellation
    manager.acknowledgeCancel(TASK_A);
    expect(task.status).toBe(TaskStatus.CANCELLED);
    expect(task.isCancelAcknowledged).toBe(true);
    expect(manager.isCurrentLoading).toBe(false);
  });

  it('TC-V01-05: 连续序号强校验与漏块自适应重连断言', () => {
    const manager = SessionChatManager.getInstance('test-session-05');
    const task = manager.setActiveTask(TASK_A);
    task.lastSeq = 3;

    // Server sends chunk with seq 5 (seq 4 was dropped by network)
    const result = manager.processChunk(TASK_A, { seq: 5, type: '0:', payload: 'skipped' });

    // Sequential check failed: draft.newSeq !== lastSeq + 1
    expect(result.success).toBe(false);
    expect(result.needReconnect).toBe(true);
    // lastSeq must strictly NOT jump forward, keeps 3
    expect(task.lastSeq).toBe(3);
  });

  it('TC-V01-06: 同任务并发冲突智能合并与权威终态收口断言', () => {
    const manager = SessionChatManager.getInstance('test-session-06');
    const task = manager.setActiveTask(TASK_A);
    task.version = 2; // User appended a message in-flight, version advanced
    task.messages = [
      { id: 'u-1', role: 'user', content: '初始问题' },
      { id: 'u-2', role: 'user', content: '在途追加的新问题' },
    ];

    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 10,
      messages: [
        { id: 'u-1', role: 'user', content: '初始问题' },
        { id: 'asst-1', role: 'assistant', content: '对初始问题的完整回答' },
      ],
      isUsageAvailable: true,
      stepCount: 1,
    };

    // Base version in flight was 1, but task.version is now 2 (conflict)
    const result = manager.hydrateSnapshot(snapshot, 1);

    expect(result.success).toBe(true);
    expect(result.merged).toBe(true);
    // Must NOT drop snapshot: retain user's appended message and merge with assistant message
    expect(task.messages.some((m) => m.content === '在途追加的新问题')).toBe(true);
    expect(task.messages.some((m) => m.content === '对初始问题的完整回答')).toBe(true);
    // Authoritatively close to COMPLETED
    expect(task.status).toBe(TaskStatus.COMPLETED);
    expect(task.lastSeq).toBe(10);
  });

  it('TC-V01-07: 快照水合 AI SDK 4 强类型契约与用量三态断言', () => {
    const manager = SessionChatManager.getInstance('test-session-07');
    manager.setActiveTask(TASK_A);

    // Scene A: valid usage
    let receivedMetaA: any = null;
    const taskA = manager.getOrCreateTaskContext(TASK_A);
    taskA.onFinishCallbacks.add((_, meta) => {
      receivedMetaA = meta;
    });

    const snapshotA: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 5,
      messages: [{ id: 'asst-1', role: 'assistant', content: 'Done' }],
      assistantMessageId: 'asst-1',
      isUsageAvailable: true,
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      stepCount: 1,
    };
    manager.hydrateSnapshot(snapshotA);

    expect(receivedMetaA).not.toBeNull();
    expect(receivedMetaA.isUsageAvailable).toBe(true);
    expect(receivedMetaA.usage.totalTokens).toBe(150);

    // Scene B: missing usage
    const TASK_B_ID = '01933076-7e3e-4539-81bc-569055812002';
    manager.setActiveTask(TASK_B_ID);
    const taskB = manager.getOrCreateTaskContext(TASK_B_ID);
    let receivedMetaB: any = null;
    taskB.onFinishCallbacks.add((_, meta) => {
      receivedMetaB = meta;
    });

    const snapshotB: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_B_ID,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 5,
      messages: [{ id: 'asst-2', role: 'assistant', content: 'Done' }],
      assistantMessageId: 'asst-2',
      isUsageAvailable: false,
      stepCount: 1,
    };
    manager.hydrateSnapshot(snapshotB);

    expect(receivedMetaB).not.toBeNull();
    expect(receivedMetaB.isUsageAvailable).toBe(false);
    expect(Number.isNaN(receivedMetaB.usage.promptTokens)).toBe(true);
    expect(Number.isNaN(receivedMetaB.usage.totalTokens)).toBe(true);
  });

  it('TC-V01-08: 基于 assistantMessageId 的精准消息定位断言', () => {
    const manager = SessionChatManager.getInstance('test-session-08');
    const task = manager.setActiveTask(TASK_A);

    let finishCalled = false;
    let errorCalled = false;
    task.onFinishCallbacks.add(() => {
      finishCalled = true;
    });
    task.onErrorCallbacks.add(() => {
      errorCalled = true;
    });

    // Task failed before producing an assistant message
    const snapshotFailed: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.FAILED,
      snapshotSeq: 2,
      messages: [{ id: 'history-prev', role: 'assistant', content: 'Previous turn message' }],
      // No assistantMessageId for this turn
      error: { code: '10014', message: 'Task timeout' },
      isUsageAvailable: false,
      stepCount: 0,
    };

    manager.hydrateSnapshot(snapshotFailed);

    // Must NOT fallback to previous turn message! Must NOT trigger onFinish
    expect(finishCalled).toBe(false);
    // Must trigger onError
    expect(errorCalled).toBe(true);
  });

  it('TC-V01-09: 异任务旧快照身份门禁与静默丢弃断言', () => {
    const manager = SessionChatManager.getInstance('test-session-09');

    // User is currently on Task B
    const taskB = manager.setActiveTask(TASK_B);
    taskB.status = TaskStatus.RUNNING;
    let finishBCalled = false;
    taskB.onFinishCallbacks.add(() => {
      finishBCalled = true;
    });

    // Old Task A has an active abort controller
    const taskA = manager.getOrCreateTaskContext(TASK_A);
    const abortASpy = vi.spyOn(taskA.abortController!, 'abort');

    // Delayed snapshot for Task A arrives
    const snapshotA: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 10,
      messages: [{ id: 'a-1', role: 'assistant', content: 'Old Task A' }],
      isUsageAvailable: true,
      stepCount: 1,
    };

    const result = manager.hydrateSnapshot(snapshotA);

    expect(result.success).toBe(false);
    expect(result.discarded).toBe(true);
    // Task B remains running and untouched
    expect(taskB.status).toBe(TaskStatus.RUNNING);
    expect(manager.isCurrentLoading).toBe(true);
    expect(finishBCalled).toBe(false);
  });

  it('TC-V06-05: 工具因果屏障与双重准入门禁断言', () => {
    const manager = SessionChatManager.getInstance('test-session-tool');
    const task = manager.setActiveTask(TASK_A);

    // Scene A: 9: tool_call arrives without preceding 8: metadata
    expect(() => {
      manager.processChunk(TASK_A, {
        seq: 1,
        type: '9:',
        payload: { toolCallId: 'call_1', toolName: 'calc' },
      });
    }).toThrowError(/Protocol violation/);

    // 关键断言：因果屏障抛错后，游标严格保持原状，绝不提前推进
    expect(task.lastSeq).toBe(0);

    // Reset task
    task.lastSeq = 0;
    task.pendingTools.clear();

    // Correct flow: 8: metadata arrives first
    manager.processChunk(TASK_A, {
      seq: 1,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolCallId: 'call_1', toolName: 'calc', executor: 'client' }],
    });
    // Then 9: arrives
    manager.processChunk(TASK_A, {
      seq: 2,
      type: '9:',
      payload: { toolCallId: 'call_1', toolName: 'calc' },
    });

    // Tool finished, but step is NOT finished yet (gate 1 not satisfied)
    manager.recordToolResult(TASK_A, 'call_1', 'SUCCESS', { val: 42 });
    expect(manager.canTriggerStepContinuation(TASK_A)).toBe(false);

    // Step finish chunk arrives (gate 1 satisfied)
    manager.processChunk(TASK_A, { seq: 3, type: 'e:', payload: { finishReason: 'tool-calls' } });

    // Both gates satisfied: can trigger continuation
    expect(manager.canTriggerStepContinuation(TASK_A)).toBe(true);

    // If a tool failed
    manager.recordToolResult(TASK_A, 'call_1', 'FAILED', undefined, 'Network error');
    expect(manager.canTriggerStepContinuation(TASK_A)).toBe(true);

    // If clientRequiredTools has an unresolved tool
    task.clientRequiredTools.add('call_2');
    expect(manager.canTriggerStepContinuation(TASK_A)).toBe(false);
  });

  it('TC-V01-08-B: REJECTED 快照错误回调触发断言', () => {
    const manager = SessionChatManager.getInstance('test-session-rejected');
    const task = manager.setActiveTask(TASK_A);

    let errorObj: any = null;
    task.onErrorCallbacks.add((err) => {
      errorObj = err;
    });

    const snapshotRejected: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.REJECTED,
      snapshotSeq: 2,
      messages: [],
      error: { code: '10001', message: 'User rejected step' },
      isUsageAvailable: false,
      stepCount: 0,
    };

    manager.hydrateSnapshot(snapshotRejected);
    expect(errorObj).not.toBeNull();
    expect(errorObj.message).toContain('User rejected step');
  });


  it('TC-V06-08: 未确认取消重入补偿断言', () => {
    const manager = SessionChatManager.getInstance('test-session-cancel');
    const task = manager.setActiveTask(TASK_A);

    // User stopped locally
    manager.userStop(TASK_A);
    // Not acknowledged by server yet
    expect(manager.needsCancelCompensation(TASK_A)).toBe(true);

    // Once acknowledged
    manager.acknowledgeCancel(TASK_A);
    expect(manager.needsCancelCompensation(TASK_A)).toBe(false);
  });

  it('TC-V06-12: 超期识别与 TIMEOUT_UNKNOWN 恢复保护断言', () => {
    const manager = SessionChatManager.getInstance('test-session-timeout');
    const task = manager.setActiveTask(TASK_A);
    task.status = TaskStatus.RUNNING;

    manager.handleCreateTimeout(TASK_A);

    expect(task.recoveryError).toBe('TIMEOUT_UNKNOWN');
    // Authoritative status stays unmodified
    expect(task.status).toBe(TaskStatus.RUNNING);
  });

  it('多轮对话并发合并严格保持问答时间线顺序断言 (P2 修复)', () => {
    const manager = SessionChatManager.getInstance('test-session-dialogue-order');
    const task = manager.setActiveTask(TASK_A);

    // 初始状态包含已发生的第 1 轮与本地追加的第 2 轮问答
    task.messages = [
      { id: 'u-1', role: 'user', content: '第一问' },
      { id: 'a-1', role: 'assistant', content: '第一答（本地临时版）' },
      { id: 'u-2', role: 'user', content: '第二问（本地追加）' },
    ];
    task.version = 1;

    // 快照携带服务端权威的第 1 轮结果（baseVersion 不一致触发合并）
    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 10,
      messages: [
        { id: 'u-1', role: 'user', content: '第一问' },
        { id: 'a-1', role: 'assistant', content: '第一答（服务端权威版）' },
      ],
      isUsageAvailable: false,
      stepCount: 1,
    };

    const res = manager.hydrateSnapshot(snapshot, 0); // 制造版本冲突
    expect(res.merged).toBe(true);

    // 关键断言：问答顺序必须严格保持：u-1 -> a-1 -> u-2！绝不能按角色重排成 u-1 -> u-2 -> a-1！
    expect(task.messages.map((m) => m.id)).toEqual(['u-1', 'a-1', 'u-2']);
    expect(task.messages[1].content).toBe('第一答（服务端权威版）');
    expect(task.messages[2].content).toBe('第二问（本地追加）');
  });

  it('完整协议分块流式解析与未知分块安全阻断断言', () => {
    const manager = SessionChatManager.getInstance('test-session-full-protocol');
    const task = manager.setActiveTask(TASK_A);

    // 1. 0: 文本分块
    manager.processChunk(TASK_A, { seq: 1, type: '0:', payload: '正文增量' });
    expect(task.messages[0].content).toBe('正文增量');
    expect(task.lastSeq).toBe(1);

    // 2. g: 思考链分块
    manager.processChunk(TASK_A, { seq: 2, type: 'g:', payload: '思考过程' });
    expect(task.messages[0].reasoning).toBe('思考过程');
    expect(task.lastSeq).toBe(2);

    // 3. h: 来源分块
    manager.processChunk(TASK_A, { seq: 3, type: 'h:', payload: { id: 's1', url: 'https://ex.com' } });
    expect(task.messages[0].sources).toHaveLength(1);
    expect(task.lastSeq).toBe(3);

    // 3.1 k: 文件分块
    manager.processChunk(TASK_A, { seq: 4, type: 'k:', payload: { name: 'report.pdf' } });
    expect(task.messages[0].files).toHaveLength(1);
    expect(task.lastSeq).toBe(4);

    // 3.2 i: 脱敏思考
    manager.processChunk(TASK_A, { seq: 5, type: 'i:', payload: 'hidden thought' });
    expect(task.messages[0].redactedReasoning).toBe('hidden thought');
    expect(task.lastSeq).toBe(5);

    // 3.3 j: 签名
    manager.processChunk(TASK_A, { seq: 6, type: 'j:', payload: 'sig_xyz' });
    expect(task.messages[0].reasoningSignature).toBe('sig_xyz');
    expect(task.lastSeq).toBe(6);

    // 4. a: 工具结果分块
    manager.processChunk(TASK_A, { seq: 7, type: '8:', payload: [{ type: 'tool_metadata', toolCallId: 't1', toolName: 'sum' }] });
    manager.processChunk(TASK_A, { seq: 8, type: '9:', payload: { toolCallId: 't1', toolName: 'sum', args: { a: 1 } } });
    manager.processChunk(TASK_A, { seq: 9, type: 'a:', payload: { toolCallId: 't1', result: 2 } });
    expect(task.messages[0].toolInvocations[0].state).toBe('result');
    expect(task.messages[0].toolInvocations[0].result).toBe(2);
    expect(task.lastSeq).toBe(9);

    // 5. 3: 错误分块
    manager.processChunk(TASK_A, { seq: 10, type: '3:', payload: '致命流异常' });
    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.recoveryError).toBe('致命流异常');
    expect(task.lastSeq).toBe(10);

    // 6. 未知协议分块：阻断提交，返回 false，游标保持为 10
    const unknownRes = manager.processChunk(TASK_A, { seq: 11, type: 'unknown_type:', payload: {} });
    expect(unknownRes.success).toBe(false);
    expect(task.lastSeq).toBe(10);
  });

  it('TC-V01-16: 覆盖工具调用流 (b:/c:)、步骤与思考 (f:/g:)、完成 (d:) 与回调通知', () => {
    const manager = SessionChatManager.getInstance('test-session-chunks');
    const task = manager.setActiveTask('task-chunks-01');

    const finishMock = vi.fn();
    const errorMock = vi.fn();
    task.onFinishCallbacks.add(finishMock);
    task.onErrorCallbacks.add(errorMock);

    // f: 步骤开始
    manager.processChunk('task-chunks-01', { seq: 1, type: 'f:', payload: { stepId: 'step_1' } });
    expect(task.stepCount).toBe(1);

    // g: 真实思考链增量
    manager.processChunk('task-chunks-01', { seq: 2, type: 'g:', payload: '思考分析中...' });
    expect(task.messages[0].reasoning).toBe('思考分析中...');

    // 8: 工具元数据
    manager.processChunk('task-chunks-01', {
      seq: 3,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolCallId: 't-stream', toolName: 'searchDoc' }],
    });

    // b: 工具调用流开始
    manager.processChunk('task-chunks-01', {
      seq: 4,
      type: 'b:',
      payload: { toolCallId: 't-stream', toolName: 'searchDoc' },
    });
    expect(task.messages[0].toolInvocations[0].state).toBe('call');

    // c: 工具参数增量
    manager.processChunk('task-chunks-01', {
      seq: 5,
      type: 'c:',
      payload: { toolCallId: 't-stream', argsTextDelta: '{"q":"dabi"}' },
    });
    expect(task.messages[0].toolInvocations[0].args).toBe('{"q":"dabi"}');

    // d: 消息完成分块，触发回调并进入 COMPLETED
    manager.processChunk('task-chunks-01', {
      seq: 6,
      type: 'd:',
      payload: { finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5 } },
    });
    expect(task.status).toBe(TaskStatus.COMPLETED);
    expect(finishMock).toHaveBeenCalledTimes(1);

    // 验证错误分块锁死失败状态并触发错误回调
    const errTask = manager.setActiveTask('task-err-01');
    const errTaskErrorMock = vi.fn();
    errTask.onErrorCallbacks.add(errTaskErrorMock);
    manager.processChunk('task-err-01', { seq: 1, type: '3:', payload: '致命流错误' });
    expect(errTask.status).toBe(TaskStatus.FAILED);
    expect(errTaskErrorMock).toHaveBeenCalledTimes(1);

    // 验证后续 d: 绝不覆盖失败终态
    manager.processChunk('task-err-01', { seq: 2, type: 'd:', payload: { finishReason: 'stop' } });
    expect(errTask.status).toBe(TaskStatus.FAILED);
  });

  it('覆盖 toolInvocations 更新、WAITING_INPUT 与 CANCELLED 分支', () => {
    const manager = SessionChatManager.getInstance('test-session-coverage');
    const task = manager.setActiveTask('task-cov-1');

    // 0. 发送 8: 元数据建立因果屏障 (声明 executor: 'client' 以注册客户端工具等待)
    manager.processChunk('task-cov-1', {
      seq: 1,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolCallId: 't-1', toolName: 'initialTool', executor: 'client' }],
    });

    // 1. 连续处理同一 toolCallId 分块以覆盖 inv 存在时的更新分支
    manager.processChunk('task-cov-1', {
      seq: 2,
      type: 'b:',
      payload: { toolCallId: 't-1', toolName: 'initialTool' },
    });
    manager.processChunk('task-cov-1', {
      seq: 3,
      type: '9:',
      payload: { toolCallId: 't-1', toolName: 'updatedTool', args: { a: 1 } },
    });
    expect(task.messages[0].toolInvocations[0].toolName).toBe('updatedTool');

    // 2. 覆盖 2: 等元数据分块记录到 annotations 分支
    manager.processChunk('task-cov-1', {
      seq: 4,
      type: '2:',
      payload: { customMeta: 'val' },
    });
    expect(task.messages[0].annotations).toBeDefined();

    // 3. 存在客户端未决工具且 finishReason 为 tool-calls 时置为 WAITING_INPUT
    manager.processChunk('task-cov-1', {
      seq: 5,
      type: 'd:',
      payload: { finishReason: 'tool-calls' },
    });
    expect(task.status).toBe(TaskStatus.WAITING_INPUT);

    // 3.1 仅有服务端工具且 finishReason 为 tool-calls 时任务保持 RUNNING 自动续推
    const serverTask = manager.setActiveTask('task-cov-server');
    manager.processChunk('task-cov-server', {
      seq: 1,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolCallId: 't-srv', toolName: 'srvTool', executor: 'server' }],
    });
    manager.processChunk('task-cov-server', {
      seq: 2,
      type: 'd:',
      payload: { finishReason: 'tool-calls' },
    });
    expect(serverTask.status).toBe(TaskStatus.RUNNING);

    // 4. CANCELLED 任务即使收到 d: 也绝不修改状态为 COMPLETED
    task.status = TaskStatus.CANCELLED;
    manager.processChunk('task-cov-1', {
      seq: 6,
      type: 'd:',
      payload: { finishReason: 'stop' },
    });
    expect(task.status).toBe(TaskStatus.CANCELLED);
  });

  it('方法传入未知 taskId 时安全防御返回', () => {
    const manager = SessionChatManager.getInstance('test-session-defense');
    expect(manager.canTriggerStepContinuation('unknown-task')).toBe(false);
    expect(manager.needsCancelCompensation('unknown-task')).toBe(false);
    manager.recordToolResult('unknown-task', 'tool-1', 'SUCCESS');
    manager.handleCreateTimeout('unknown-task');
  });

  it('hydrateSnapshot 原子重建 pendingTools 与 clientRequiredTools 集合', () => {
    const manager = SessionChatManager.getInstance('test-session-hydrate-tools');
    const task = manager.setActiveTask(TASK_A);
    task.pendingTools.set('old-tool', { toolCallId: 'old-tool' } as any);
    task.clientRequiredTools.add('old-tool');

    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId: TASK_A,
      status: TaskStatus.WAITING_INPUT,
      snapshotSeq: 5,
      messages: [{ id: 'asst-1', role: 'assistant', content: 'hello' }],
      assistantMessageId: 'asst-1',
      pendingTools: [
        { toolCallId: 'call-client', toolName: 'askUser', args: { q: '1' }, executor: 'client', status: 'PENDING' },
        { toolCallId: 'call-server', toolName: 'fetchData', args: { id: 2 }, executor: 'server', status: 'PENDING' },
      ],
      isUsageAvailable: false,
      stepCount: 1,
    };

    const res = manager.hydrateSnapshot(snapshot);
    expect(res.success).toBe(true);
    // Old tools cleared
    expect(task.pendingTools.has('old-tool')).toBe(false);
    expect(task.clientRequiredTools.has('old-tool')).toBe(false);
    // New tools hydrated
    expect(task.pendingTools.get('call-client')?.executor).toBe('client');
    expect(task.clientRequiredTools.has('call-client')).toBe(true);
    expect(task.pendingTools.get('call-server')?.executor).toBe('server');
    expect(task.clientRequiredTools.has('call-server')).toBe(false);
  });

  it('hydrateSnapshot 失败快照在缺失 error 字段时回退默认 AI_TASK_TIMEOUT 错误码', () => {
    const manager = SessionChatManager.getInstance('test-session-snapshot-noerr');
    const task = manager.setActiveTask('task-noerr');
    let capturedErr: any = null;
    task.onErrorCallbacks.add((err) => {
      capturedErr = err;
    });

    manager.hydrateSnapshot({
      isSnapshot: true,
      taskId: 'task-noerr',
      status: TaskStatus.FAILED,
      snapshotSeq: 1,
      messages: [],
      isUsageAvailable: false,
      stepCount: 0,
    });

    expect(capturedErr).toBeDefined();
    expect(capturedErr.message).toContain('Task ended with status failed');
  });

  it('canTriggerStepContinuation 当步骤完成且无需客户端工具时直接返回 true', () => {
    const manager = SessionChatManager.getInstance('test-session-no-client-tools');
    const task = manager.setActiveTask('task-pure-server');
    task.isStepFinished = true;
    task.clientRequiredTools.clear();
    expect(manager.canTriggerStepContinuation('task-pure-server')).toBe(true);
  });

  it('processChunk 处理 f: 帧时支持包含或不包含 step 字段', () => {
    const manager = SessionChatManager.getInstance('test-session-f-step');
    const task = manager.setActiveTask('task-f');
    task.stepCount = 0;

    // 不包含 step 字段，递增
    manager.processChunk('task-f', {
      seq: 1,
      type: 'f:',
      payload: { messageId: 'm1' },
    });
    expect(task.stepCount).toBe(1);

    // 包含数字 step 字段，直接赋值
    manager.processChunk('task-f', {
      seq: 2,
      type: 'f:',
      payload: { messageId: 'm1', step: 8 },
    });
    expect(task.stepCount).toBe(8);
  });

  it('processChunk 处理 i: (redacted-reasoning) 与 j: (reasoning-signature) 提取标准字段', () => {
    const manager = SessionChatManager.getInstance('test-session-ij');
    const task = manager.setActiveTask('task-ij');

    // 对象形式
    manager.processChunk('task-ij', {
      seq: 1,
      type: 'i:',
      payload: { data: 'redacted-part' },
    });
    const msg = task.messages.find((m: any) => m.role === 'assistant');
    expect(msg?.redactedReasoning).toBe('redacted-part');

    manager.processChunk('task-ij', {
      seq: 2,
      type: 'j:',
      payload: { signature: 'sig-part' },
    });
    expect(msg?.reasoningSignature).toBe('sig-part');

    // 字符串形式
    manager.processChunk('task-ij', {
      seq: 3,
      type: 'i:',
      payload: 'redacted-str',
    });
    expect(msg?.redactedReasoning).toBe('redacted-partredacted-str');

    manager.processChunk('task-ij', {
      seq: 4,
      type: 'j:',
      payload: 'sig-str',
    });
    expect(msg?.reasoningSignature).toBe('sig-str');
  });

  it('同一任务经实时流完成与快照水合对不完整用量的可用性判定保持一致', () => {
    const manager = SessionChatManager.getInstance('test-session-usage-consistency');
    const taskId = 'task-consistency-01';
    manager.setActiveTask(taskId);
    const task = manager.getOrCreateTaskContext(taskId);

    let streamFinishMeta: any = null;
    task.onFinishCallbacks.add((_, meta) => {
      streamFinishMeta = meta;
    });

    // 1. 实时流场景：下发包含 hasUnknownStep: true / isComplete: false 的完成帧
    manager.processChunk(taskId, {
      seq: 1,
      type: '0:',
      payload: 'Hello',
    });
    manager.processChunk(taskId, {
      seq: 2,
      type: 'd:',
      payload: {
        finishReason: 'stop',
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
          hasUnknownStep: true,
          isComplete: false,
        },
      },
    });

    expect(streamFinishMeta).not.toBeNull();
    expect(streamFinishMeta.isUsageAvailable).toBe(false);
    expect(streamFinishMeta.usage.totalTokens).toBe(15);

    // 2. 快照水合场景：对同一任务以相同不完整用量进行水合
    let hydrateFinishMeta: any = null;
    task.onFinishCallbacks.clear();
    task.onFinishCallbacks.add((_, meta) => {
      hydrateFinishMeta = meta;
    });

    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 2,
      messages: [{ id: `asst_${taskId}`, role: 'assistant', content: 'Hello' }],
      assistantMessageId: `asst_${taskId}`,
      isUsageAvailable: false,
      usage: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        hasUnknownStep: true,
        isComplete: false,
      },
      stepCount: 2,
    };

    manager.hydrateSnapshot(snapshot);
    expect(hydrateFinishMeta).not.toBeNull();
    expect(hydrateFinishMeta.isUsageAvailable).toBe(false);
    expect(hydrateFinishMeta.isUsageAvailable).toBe(streamFinishMeta.isUsageAvailable);
  });
});
