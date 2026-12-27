import { describe, it, expect, beforeEach } from 'vitest';
import { SessionChatManager } from '../../src/manager/session-chat-manager';
import { TaskStatus, BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('SessionChatManager Parts & Multi-Step (M08)', () => {
  beforeEach(() => {
    SessionChatManager.resetAll();
  });

  it('SCM-01: 完整协议帧序列（f:/8:/9:/a:/e:）驱动 step 与有序 parts 生成', () => {
    const manager = SessionChatManager.getInstance('test-session-parts');
    const taskId = 'task-scm-01';
    const task = manager.setActiveTask(taskId);

    let seq = 1;
    // Step 1: f: -> g: -> 0: -> 8: -> 9: -> a: -> e:
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 1 } });
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: { text: '思考1' } });
    manager.processChunk(taskId, { seq: seq++, type: '0:', payload: '文本1' });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'queryUser', toolCallId: 'c1' }],
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '9:',
      payload: { toolCallId: 'c1', toolName: 'queryUser', args: { id: '1' } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'a:',
      payload: { toolCallId: 'c1', result: { name: 'Alice' } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'e:',
      payload: { finishReason: 'tool-calls', isContinued: true },
    });

    // Step 2: f: -> 0: -> 8: -> 9: -> a: -> e:
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 2 } });
    manager.processChunk(taskId, { seq: seq++, type: '0:', payload: '中间文本2' });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'queryRole', toolCallId: 'c2' }],
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '9:',
      payload: { toolCallId: 'c2', toolName: 'queryRole', args: { name: 'Admin' } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'a:',
      payload: { toolCallId: 'c2', result: { roleId: 'r1' } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'e:',
      payload: { finishReason: 'tool-calls', isContinued: true },
    });

    // Step 3: f: -> 0: -> d:
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 3 } });
    manager.processChunk(taskId, { seq: seq++, type: '0:', payload: '最终回答' });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'd:',
      payload: { finishReason: 'stop' },
    });

    const messages = manager.getMessages();
    expect(messages.length).toBe(1);
    const msg = messages[0];

    // 断言 msg.parts 严格包含 6 个顺序部件
    expect(msg.parts).toBeDefined();
    expect(msg.parts.length).toBe(6);

    expect(msg.parts[0].type).toBe('reasoning');
    expect(msg.parts[0].reasoning).toBe('思考1');

    expect(msg.parts[1].type).toBe('text');
    expect(msg.parts[1].text).toBe('文本1');

    expect(msg.parts[2].type).toBe('tool-invocation');
    expect(msg.parts[2].toolInvocation.toolCallId).toBe('c1');
    expect(msg.parts[2].toolInvocation.step).toBe(0);
    expect(msg.parts[2].toolInvocation.state).toBe('result');
    expect(msg.parts[2].toolInvocation.result).toEqual({ name: 'Alice' });

    expect(msg.parts[3].type).toBe('text');
    expect(msg.parts[3].text).toBe('中间文本2');

    expect(msg.parts[4].type).toBe('tool-invocation');
    expect(msg.parts[4].toolInvocation.toolCallId).toBe('c2');
    expect(msg.parts[4].toolInvocation.step).toBe(0);
    expect(msg.parts[4].toolInvocation.state).toBe('result');
    expect(msg.parts[4].toolInvocation.result).toEqual({ roleId: 'r1' });

    expect(msg.parts[5].type).toBe('text');
    expect(msg.parts[5].text).toBe('最终回答');

    // 验证 toolInvocations 的 step 统一为 0
    expect(msg.toolInvocations.length).toBe(2);
    expect(msg.toolInvocations[0].step).toBe(0);
    expect(msg.toolInvocations[1].step).toBe(0);

    // 验证 content 包含了全部文本，中间文本不塌缩
    expect(msg.content).toContain('文本1');
    expect(msg.content).toContain('中间文本2');
    expect(msg.content).toContain('最终回答');
  });

  it('SCM-02: 缺少 8: tool_metadata 前置帧时因果屏障严格拦截', () => {
    const manager = SessionChatManager.getInstance('test-session-barrier');
    const taskId = 'task-scm-02';
    const task = manager.setActiveTask(taskId);

    // seq 1: 步骤开始
    manager.processChunk(taskId, { seq: 1, type: 'f:', payload: { step: 1 } });
    expect(task.lastSeq).toBe(1);
    const initialVersion = task.version;

    // 直接下发 9: 但未下发 8: tool_metadata
    expect(() => {
      manager.processChunk(taskId, {
        seq: 2,
        type: '9:',
        payload: { toolCallId: 'orphan-tool-1', toolName: 'queryUser', args: { id: '1' } },
      });
    }).toThrowError(BusinessException);

    // 严禁静默丢弃并推进游标：lastSeq 与 version 保持不变
    expect(task.lastSeq).toBe(1);
    expect(task.version).toBe(initialVersion);

    // 消息未被非法追加孤儿调用
    const msg = task.messages[task.messages.length - 1];
    if (msg) {
      expect(msg.toolInvocations || []).toHaveLength(0);
      expect(msg.parts || []).toHaveLength(0);
    }

    // 正确补全 8: 和 9: 之后可以恢复
    manager.processChunk(taskId, {
      seq: 2,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'queryUser', toolCallId: 'orphan-tool-1' }],
    });
    expect(task.lastSeq).toBe(2);

    manager.processChunk(taskId, {
      seq: 3,
      type: '9:',
      payload: { toolCallId: 'orphan-tool-1', toolName: 'queryUser', args: { id: '1' } },
    });
    expect(task.lastSeq).toBe(3);

    const updatedMsg = task.messages[task.messages.length - 1];
    expect(updatedMsg.toolInvocations).toHaveLength(1);
    expect(updatedMsg.toolInvocations[0].toolCallId).toBe('orphan-tool-1');
  });

  it('SCM-04: 覆盖流式工具调用（b:/c:）及错误结果分支', () => {
    const manager = SessionChatManager.getInstance('test-session-stream-tool');
    const taskId = 'task-scm-04';
    const task = manager.setActiveTask(taskId);

    manager.processChunk(taskId, { seq: 1, type: 'f:', payload: { step: 1 } });
    manager.processChunk(taskId, {
      seq: 2,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'calc', toolCallId: 'call-stream-1' }],
    });
    manager.processChunk(taskId, {
      seq: 3,
      type: 'b:',
      payload: { toolCallId: 'call-stream-1', toolName: 'calc' },
    });
    manager.processChunk(taskId, {
      seq: 4,
      type: 'c:',
      payload: { toolCallId: 'call-stream-1', argsTextDelta: '{"a":1}' },
    });
    manager.processChunk(taskId, {
      seq: 5,
      type: '9:',
      payload: { toolCallId: 'call-stream-1', toolName: 'calc', args: { a: 1 } },
    });
    manager.processChunk(taskId, {
      seq: 6,
      type: 'a:',
      payload: { toolCallId: 'call-stream-1', isError: true, result: { error: 'Division by zero' } },
    });

    const msg = task.messages[task.messages.length - 1];
    expect(msg.parts[0].toolInvocation.state).toBe('result');
    expect(msg.parts[0].toolInvocation.result).toEqual({ error: 'Division by zero' });
    expect(task.toolResults.get('call-stream-1')?.status).toBe('FAILED');
  });

  it('SCM-03: /snapshot 水合恢复保真与多步时序不塌缩', () => {
    const manager = SessionChatManager.getInstance('test-session-hydrate');
    const taskId = 'task-scm-03';
    manager.setActiveTask(taskId);

    const snapshot = {
      isSnapshot: true,
      taskId,
      status: TaskStatus.COMPLETED,
      snapshotSeq: 10,
      stepCount: 3,
      messages: [
        {
          id: 'user-1',
          role: 'user',
          content: '查询用户和权限',
        },
        {
          id: 'asst-1',
          role: 'assistant',
          content: '文本1中间文本2最终回答',
          reasoning: '思考1',
          parts: [
            { type: 'reasoning', reasoning: '思考1' },
            { type: 'text', text: '文本1' },
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'result',
                toolCallId: 'c1',
                toolName: 'queryUser',
                args: { id: '1' },
                result: { name: 'Alice' },
                step: 0,
              },
            },
            { type: 'text', text: '中间文本2' },
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'result',
                toolCallId: 'c2',
                toolName: 'queryRole',
                args: { name: 'Admin' },
                result: { roleId: 'r1' },
                step: 1,
              },
            },
            { type: 'text', text: '最终回答' },
          ],
          toolInvocations: [
            {
              state: 'result',
              toolCallId: 'c1',
              toolName: 'queryUser',
              args: { id: '1' },
              result: { name: 'Alice' },
              step: 0,
            },
            {
              state: 'result',
              toolCallId: 'c2',
              toolName: 'queryRole',
              args: { name: 'Admin' },
              result: { roleId: 'r1' },
              step: 1,
            },
          ],
        },
      ],
      pendingTools: [],
    };

    const result = manager.hydrateSnapshot(snapshot as any);
    expect(result.success).toBe(true);

    const messages = manager.getMessages();
    expect(messages.length).toBe(2);

    const asst = messages[1];
    expect(asst.parts).toHaveLength(6);
    expect(asst.parts[2].toolInvocation.step).toBe(0);
    expect(asst.parts[4].toolInvocation.step).toBe(1);

    // 确保 deep copy 隔离
    expect(asst.parts).not.toBe(snapshot.messages![1].parts);
    expect(asst.parts[2].toolInvocation).not.toBe(snapshot.messages![1].parts![2].toolInvocation);

    // 水合断点恢复后继续接收同一推演步内的工具调用，编号严格为 0 (P1 修复断点恢复编号漂移)
    manager.processChunk(taskId, {
      seq: 11,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'queryRole', toolCallId: 'c3' }],
    });
    manager.processChunk(taskId, {
      seq: 12,
      type: '9:',
      payload: { toolCallId: 'c3', toolName: 'queryRole', args: { name: 'Dev' } },
    });
    const updatedAsst = manager.getMessages()[1];
    const c3Inv = updatedAsst.toolInvocations.find((inv: any) => inv.toolCallId === 'c3');
    expect(c3Inv).toBeDefined();
    expect(c3Inv.step).toBe(0);
  });

  it('SCM-04: 多签名推理块隔离、脱敏思考与文件分块契约 (i:/j:/k:/g: multi-signature)', () => {
    const manager = SessionChatManager.getInstance('test-session-reasoning');
    const taskId = 'task-scm-04';
    manager.setActiveTask(taskId);

    let seq = 1;
    // 1. 发送第一段思考增量 A
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: 'Thinking part 1' });
    // 2. 发送第一段思考签名
    manager.processChunk(taskId, { seq: seq++, type: 'j:', payload: 'sig-part-1' });
    // 3. 发送第二段思考增量 B (应当在封闭后开启新的 text detail)
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: 'Thinking part 2' });
    // 4. 发送第二段思考签名
    manager.processChunk(taskId, { seq: seq++, type: 'j:', payload: { signature: 'sig-part-2' } });
    // 覆盖分支：当所有 text detail 均已有签名时再次发送 j: 签名，更新当前末尾 text detail 的签名
    manager.processChunk(taskId, { seq: seq++, type: 'j:', payload: 'sig-overwrite-last' });
    // 5. 发送遮蔽推理 i:
    manager.processChunk(taskId, { seq: seq++, type: 'i:', payload: 'redacted-thoughts' });
    // 6. 发送文件附件分块 k:（非 reasoning 边界）
    manager.processChunk(taskId, { seq: seq++, type: 'k:', payload: { name: 'report.pdf', size: 1024 } });
    // 7. 发送第二步推理增量 g:（跨越 k: 文件边界，必须创建新的独立 reasoning 部件）
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: 'Step 2 thinking' });

    const messages = manager.getMessages();
    expect(messages.length).toBe(1);
    const msg = messages[0];

    expect(msg.reasoning).toBe('Thinking part 1Thinking part 2Step 2 thinking');
    expect(msg.redactedReasoning).toBe('redacted-thoughts');
    expect(msg.reasoningSignature).toBe('sig-overwrite-last');
    expect(msg.files).toEqual([{ name: 'report.pdf', size: 1024 }]);

    // 断言 parts 结构：包含两个独立的 reasoning 部件，中间被 file 部件隔开，保证因果时序绝不塌缩
    expect(msg.parts).toHaveLength(3);
    expect(msg.parts[0].type).toBe('reasoning');
    expect(msg.parts[0].details).toEqual([
      { type: 'text', text: 'Thinking part 1', signature: 'sig-part-1' },
      { type: 'text', text: 'Thinking part 2', signature: 'sig-overwrite-last' },
      { type: 'redacted', data: 'redacted-thoughts' },
    ]);

    expect(msg.parts[1].type).toBe('file');
    expect(msg.parts[1].name).toBe('report.pdf');

    expect(msg.parts[2].type).toBe('reasoning');
    expect(msg.parts[2].details).toEqual([
      { type: 'text', text: 'Step 2 thinking' },
    ]);

    // 覆盖边缘分支：单独发送独立 i: 与 j:（若先前没有 reasoning part）
    const taskId2 = 'task-scm-04-edge';
    manager.setActiveTask(taskId2);
    manager.processChunk(taskId2, { seq: 1, type: 'i:', payload: { data: 'standalone-redacted' } });
    manager.processChunk(taskId2, { seq: 2, type: 'j:', payload: 'standalone-sig' });
    const msg2 = manager.getMessages()[0];
    const rPart2 = msg2.parts.find((p: any) => p.type === 'reasoning');
    expect(rPart2).toBeDefined();
    expect(rPart2.details[0]).toEqual({ type: 'redacted', data: 'standalone-redacted' });

    // 覆盖分支：inv.step === undefined 时 9: 分块设置 step（覆盖 lines 390-392）
    const taskId3 = 'task-scm-04-step';
    const task3 = manager.setActiveTask(taskId3);
    const msg3 = (manager as any).getOrCreateAssistantMessage(task3);
    msg3.toolInvocations = [{ toolCallId: 'c-nostep', state: 'call' } as any];
    task3.pendingTools.set('c-nostep', { toolCallId: 'c-nostep', toolName: 't', args: {}, executor: 'server', stepId: 'step_1', status: 'EXECUTING' });
    manager.processChunk(taskId3, { seq: 1, type: '9:', payload: { toolCallId: 'c-nostep', toolName: 't' } });
    expect(msg3.toolInvocations[0].step).toBe(0);

    // 覆盖分支：g: 载荷为对象格式包含 redacted 与 signature（覆盖 lines 277, 282, 289）
    const taskId4 = 'task-scm-04-gobj';
    manager.setActiveTask(taskId4);
    manager.processChunk(taskId4, { seq: 1, type: 'g:', payload: { text: '', redacted: 'red-first' } });
    manager.processChunk(taskId4, { seq: 2, type: 'g:', payload: { text: 'r-text', signature: 'sig-inline' } });
    manager.processChunk(taskId4, { seq: 3, type: 'g:', payload: { text: '', redacted: 'red-second' } });
    const msg4 = manager.getOrCreateTaskContext(taskId4).messages[0];
    const rPart4 = msg4.parts.find((p: any) => p.type === 'reasoning');
    expect(rPart4.details).toHaveLength(3);
    expect(rPart4.details[0]).toEqual({ type: 'redacted', data: 'red-first' });
    expect(rPart4.details[1]).toEqual({ type: 'text', text: 'r-text', signature: 'sig-inline' });
    expect(rPart4.details[2]).toEqual({ type: 'redacted', data: 'red-second' });
  });

  it('SCM-05: 接收携带 messageId 的 f: 步骤帧时，按步骤构造独立 assistant 消息并保证幂等切换与 ModelMessage 顺序 (P1)', () => {
    const manager = SessionChatManager.getInstance('test-session-multistep');
    const taskId = 'task-scm-05';
    manager.setActiveTask(taskId);

    let seq = 1;
    // Step 1: f: with messageId 'asst-step-1'
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 1, messageId: 'asst-step-1' } });
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: 'Thinking Step 1' });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '8:',
      payload: [{ type: 'tool_metadata', toolName: 'queryUser', toolCallId: 't1' }],
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: '9:',
      payload: { toolCallId: 't1', toolName: 'queryUser', args: { id: 1 } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'a:',
      payload: { toolCallId: 't1', result: { name: 'Bob' } },
    });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'e:',
      payload: { finishReason: 'tool-calls', isContinued: true },
    });

    // Step 2: f: with messageId 'asst-step-2'
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 2, messageId: 'asst-step-2' } });
    manager.processChunk(taskId, { seq: seq++, type: 'g:', payload: 'Thinking Step 2' });
    manager.processChunk(taskId, { seq: seq++, type: '0:', payload: 'Final Answer from Step 2' });
    manager.processChunk(taskId, {
      seq: seq++,
      type: 'd:',
      payload: { finishReason: 'stop' },
    });

    const messages = manager.getMessages();
    expect(messages.length).toBe(2);

    expect(messages[0].id).toBe('asst-step-1');
    expect(messages[0].reasoning).toBe('Thinking Step 1');
    expect(messages[0].toolInvocations[0].toolCallId).toBe('t1');
    expect(messages[0].toolInvocations[0].state).toBe('result');
    expect(messages[0].toolInvocations[0].step).toBe(0);

    expect(messages[1].id).toBe('asst-step-2');
    expect(messages[1].reasoning).toBe('Thinking Step 2');
    expect(messages[1].content).toBe('Final Answer from Step 2');

    // 验证重放幂等：重复收到 step 2 的 f: 帧绝不产生重复消息
    manager.processChunk(taskId, { seq: seq++, type: 'f:', payload: { step: 2, messageId: 'asst-step-2' } });
    expect(manager.getMessages().length).toBe(2);

    // Verify message order for downstream LLM conversion:
    // [assistant(Thinking Step 1, t1), tool(Bob), assistant(Thinking Step 2, Final Answer)]
    const flattenedRoles: string[] = [];
    for (const m of messages) {
      flattenedRoles.push(m.role);
      if (
        m.role === 'assistant' &&
        Array.isArray(m.toolInvocations) &&
        m.toolInvocations.some((inv: any) => inv.state === 'result')
      ) {
        flattenedRoles.push('tool');
      }
    }
    expect(flattenedRoles).toEqual(['assistant', 'tool', 'assistant']);
  });
});
