import { describe, it, expect, vi } from 'vitest';
import { SessionChatManager } from '../../src/manager/session-chat-manager';

describe('TC-REACT-ANN-01: SessionChatManager 消费 8: 注解并归并用量', () => {
  it('模拟数据流依次输入正文分块、8: usage_metadata 以及 d: finish 帧，正确归并缓存指标', () => {
    const manager = SessionChatManager.getInstance('test-session-ann-01');
    const taskId = 'task-ann-01';
    const task = manager.setActiveTask(taskId);

    const onFinishCallback = vi.fn();
    task.onFinishCallbacks.add(onFinishCallback);

    // 1. 输入正文分块
    manager.processChunk(taskId, {
      seq: 1,
      type: '0:',
      payload: 'Hello from assistant',
    });

    // 2. 输入 8: usage_metadata 帧 (包含 promptCacheHitTokens)
    manager.processChunk(taskId, {
      seq: 2,
      type: '8:',
      payload: [
        {
          type: 'usage_metadata',
          promptCacheHitTokens: 512,
          promptCacheMissTokens: 128,
        },
      ],
    });

    // 3. 输入 d: 帧 (finishReason: stop, usage: { promptTokens: 1000, completionTokens: 200 })
    manager.processChunk(taskId, {
      seq: 3,
      type: 'd:',
      payload: {
        finishReason: 'stop',
        usage: {
          promptTokens: 1000,
          completionTokens: 200,
        },
      },
    });

    expect(onFinishCallback).toHaveBeenCalledTimes(1);
    const [msg, { usage }] = onFinishCallback.mock.calls[0];

    // 断言当前消息关联的 usage 被成功丰富并保留缓存指标
    expect(usage).toBeDefined();
    expect(usage.promptTokens).toBe(1000);
    expect(usage.completionTokens).toBe(200);
    expect(usage.promptCacheHitTokens).toBe(512);
    expect(usage.promptCacheMissTokens).toBe(128);

    expect(msg.usage).toEqual(usage);
  });

  it('覆盖 i: 和 j: 分块的各种负载类型 (string, object with data/text/signature, fallback)', () => {
    const manager = SessionChatManager.getInstance('test-session-ann-02');
    const taskId = 'task-ann-02';
    const task = manager.setActiveTask(taskId);

    // 1. i: redacted_reasoning 分块测试
    manager.processChunk(taskId, { seq: 1, type: 'i:', payload: 'text-reasoning;' });
    manager.processChunk(taskId, { seq: 2, type: 'i:', payload: { data: 'data-reasoning;' } });
    manager.processChunk(taskId, { seq: 3, type: 'i:', payload: { text: 'text-obj-reasoning;' } });
    manager.processChunk(taskId, { seq: 4, type: 'i:', payload: { custom: 123 } });

    // 2. j: reasoning_signature 分块测试
    manager.processChunk(taskId, { seq: 5, type: 'j:', payload: 'sig-str' });
    manager.processChunk(taskId, { seq: 6, type: 'j:', payload: { signature: 'sig-obj' } });
    manager.processChunk(taskId, { seq: 7, type: 'j:', payload: { other: 789 } });

    const msg = task.messages[task.messages.length - 1];
    expect(msg?.redactedReasoning).toContain('text-reasoning;');
    expect(msg?.redactedReasoning).toContain('data-reasoning;');
    expect(msg?.redactedReasoning).toContain('text-obj-reasoning;');
    expect(msg?.redactedReasoning).toContain('{"custom":123}');
    expect(msg?.reasoningSignature).toBe('[object Object]');
  });

  it('覆盖 hydrateSnapshot 的 pendingTools 解析缺省分支', () => {
    const manager = SessionChatManager.getInstance('test-session-ann-03');
    const taskId = 'task-ann-03';
    const task = manager.setActiveTask(taskId);

    manager.hydrateSnapshot({
      taskId,
      serverCursor: 5,
      clientAckCursor: 5,
      snapshotSeq: 5,
      version: 1,
      stepCount: 1,
      status: 'RUNNING' as any,
      messages: [],
      pendingTools: [
        {
          toolCallId: 'call-1',
          // executor 缺省 -> client
        },
        {
          toolCallId: 'call-2',
          toolName: 'myServerTool',
          executor: 'server',
          args: { a: 1 },
          stepId: 'custom-step',
        },
      ] as any,
    } as any);

    expect(task.pendingTools.get('call-1')?.executor).toBe('client');
    expect(task.clientRequiredTools.has('call-1')).toBe(true);
    expect(task.pendingTools.get('call-2')?.executor).toBe('server');
    expect(task.clientRequiredTools.has('call-2')).toBe(false);
  });
});
