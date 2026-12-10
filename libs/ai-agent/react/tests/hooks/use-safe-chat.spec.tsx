import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSafeChat } from '../../src/hooks/use-safe-chat';
import { SessionChatManager } from '../../src/manager/session-chat-manager';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

describe('useSafeChat Hook Unit & Integration Suite', () => {
  beforeEach(() => {
    vi.useRealTimers();
    SessionChatManager.resetAll();
    vi.restoreAllMocks();
  });

  it('租约保护生命周期：挂载增加引用计数，卸载后触发防抖释放', async () => {
    const manager = SessionChatManager.getInstance('lease-session');
    expect(manager.subscriberCount).toBe(0);

    const { unmount } = renderHook(() => useSafeChat({ sessionId: 'lease-session' }));
    expect(manager.subscriberCount).toBe(1);

    unmount();
    expect(manager.subscriberCount).toBe(0);
  });

  it('sendMessage 携带任务标识与时间戳建立流式长连接', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      body: {
        getReader() {
          let count = 0;
          return {
            read: async () => {
              if (count === 0) {
                count++;
                const encoder = new TextEncoder();
                return {
                  done: false,
                  value: encoder.encode('data: 0:"你好，请假申请已接收"\ndata: d:{"finishReason":"stop"}\n\n'),
                };
              }
              return { done: true, value: undefined };
            },
          };
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'send-session' })
    );

    await act(async () => {
      await result.current.sendMessage('请假');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/chat',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'x-agent-task-id': expect.any(String),
          'x-agent-timestamp': expect.any(String),
        }),
      })
    );

    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[0].content).toBe('请假');
    expect(result.current.messages[1].content).toBe('你好，请假申请已接收');
  });

  it('sendMessage HTTP 错误与异常中断分支覆盖', async () => {
    const onErrorMock = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'error-session', onError: onErrorMock })
    );

    await act(async () => {
      await result.current.sendMessage('测试错误');
    });

    expect(onErrorMock).toHaveBeenCalled();
    expect(result.current.status).toBe(TaskStatus.FAILED);
  });

  it('sendMessage 中断 AbortError 安全忽略分支', async () => {
    const abortErr = new Error('The user aborted a request.');
    abortErr.name = 'AbortError';
    const fetchMock = vi.fn().mockRejectedValue(abortErr);
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'abort-session' })
    );

    await act(async () => {
      await result.current.sendMessage('即将中断');
    });

    // AbortError 被静默捕获，不污染状态为 FAILED
    expect(result.current.status).not.toBe(TaskStatus.FAILED);
  });

  it('stop 方法立即触发本地停止并向服务端发送显式取消请求 (含异常容错)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 'SUCCESS' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('cancel-session');
    const task = manager.setActiveTask('task-cancel-01');
    task.status = TaskStatus.RUNNING;

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'cancel-session' })
    );

    await act(async () => {
      await result.current.stop('task-cancel-01');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/task-cancel-01/cancel',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ taskId: 'task-cancel-01', reason: 'user_abort' }),
      })
    );

    expect(task.isCancelAcknowledged).toBe(true);
    expect(task.status).toBe(TaskStatus.CANCELLED);
  });

  it('stop 方法在网络异常时安全容错且不标记已确认', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network error'));
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('cancel-err-session');
    const task = manager.setActiveTask('task-cancel-err');
    task.status = TaskStatus.RUNNING;

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'cancel-err-session' })
    );

    await act(async () => {
      await result.current.stop('task-cancel-err');
    });

    expect(task.isExplicitlyStopped).toBe(true);
    expect(task.isCancelAcknowledged).toBe(false);
  });

  it('resume 方法携带 Last-Event-ID 请求头向 /resume 端点补发分块', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      body: {
        getReader() {
          let count = 0;
          return {
            read: async () => {
              if (count === 0) {
                count++;
                const encoder = new TextEncoder();
                return {
                  done: false,
                  value: encoder.encode('0:"续流补充的文本"\n'),
                };
              }
              return { done: true, value: undefined };
            },
          };
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('resume-session');
    const task = manager.setActiveTask('task-resume-01');
    task.lastSeq = 5;

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'resume-session' })
    );

    await act(async () => {
      await result.current.resume('task-resume-01');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/chat/resume',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Last-Event-ID': 'task-resume-01:5',
        }),
      })
    );

    expect(result.current.messages[0].content).toContain('续流补充的文本');
  });

  it('消费服务端权威 id 序号：重复序号安全跳过，乱序跳跃触发自适应断点续流', async () => {
    let resumeCalled = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/resume')) {
        resumeCalled = true;
        return {
          ok: true,
          body: {
            getReader() {
              let count = 0;
              return {
                read: async () => {
                  if (count === 0) {
                    count++;
                    return {
                      done: false,
                      value: new TextEncoder().encode('id: 2\ndata: 0:"续流修复"\n\n'),
                    };
                  }
                  return { done: true, value: undefined };
                },
              };
            },
          },
        };
      }
      return {
        ok: true,
        body: {
          getReader() {
            let count = 0;
            return {
              read: async () => {
                if (count === 0) {
                  count++;
                  // 发送序号 1，接着重复发送序号 1，然后跳跃发送序号 5
                  return {
                    done: false,
                    value: new TextEncoder().encode(
                      'id: 1\ndata: 0:"首次分块"\n\nid: 1\ndata: 0:"首次分块重复"\n\nid: 5\ndata: 0:"跳跃分块"\n\n'
                    ),
                  };
                }
                return { done: true, value: undefined };
              },
            };
          },
        },
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'seq-session' })
    );

    await act(async () => {
      await result.current.sendMessage('测试序号');
    });

    // 序号 1 成功应用，重复的 1 被安全跳过（内容未重复追加），跳跃的 5 触发自适应续流
    expect(result.current.messages[1].content).toContain('首次分块');
    expect(result.current.messages[1].content).not.toContain('首次分块重复');
    expect(resumeCalled).toBe(true);
  });

  it('resume 服务端返回非 200 状态抛错分支覆盖', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 410,
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('resume-410-session');
    manager.setActiveTask('task-resume-410');

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'resume-410-session' })
    );

    await expect(result.current.resume('task-resume-410')).rejects.toThrow(/Resume failed with status 410/);
  });

  it('resume 遇到 410 Gone 时成功降级获取快照并无缝接续后续流', async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/resume')) {
        if (callCount === 0) {
          callCount++;
          return { ok: false, status: 410 };
        }
        return {
          ok: true,
          body: {
            getReader() {
              let count = 0;
              return {
                read: async () => {
                  if (count === 0) {
                    count++;
                    return {
                      done: false,
                      value: new TextEncoder().encode('id: 11\ndata: 0:"续流水合完成"\n\n'),
                    };
                  }
                  return { done: true, value: undefined };
                },
              };
            },
          },
        };
      }
      if (url.includes('/snapshot')) {
        return {
          ok: true,
          json: async () => ({
            code: 'SUCCESS',
            data: {
              taskId: 'task-hydrate-410',
              status: TaskStatus.RUNNING,
              snapshotSeq: 10,
              version: 1,
              stepCount: 1,
              messages: [{ id: 'm1', role: 'assistant', content: '快照已水合' }],
            },
          }),
        };
      }
      return { ok: false, status: 500 };
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('resume-hydrate-session');
    manager.setActiveTask('task-hydrate-410');

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'resume-hydrate-session' })
    );

    await act(async () => {
      await result.current.resume('task-hydrate-410');
    });

    expect(result.current.messages[0].content).toContain('快照已水合');
    expect(result.current.messages[0].content).toContain('续流水合完成');
  });

  it('挂载时检测未确认取消任务并自动补偿取消请求', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('comp-session');
    const task = manager.setActiveTask('task-comp-01');
    task.isExplicitlyStopped = true;
    task.isCancelAcknowledged = false;

    renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'comp-session' })
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tasks/task-comp-01/cancel',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ taskId: 'task-comp-01', reason: 'unconfirmed_cancel_compensation' }),
        })
      );
    });
  });

  it('流异常且无法续流时触发失败并调用 onError', async () => {
    const onErrorMock = vi.fn();
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/resume')) {
        return Promise.resolve({ ok: false, status: 500 });
      }
      return Promise.resolve({
        ok: true,
        body: {
          getReader() {
            return {
              read: async () => {
                throw new Error('Connection abruptly closed');
              },
            };
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({ api: '/api/chat', sessionId: 'stream-fail-session', onError: onErrorMock })
    );

    await act(async () => {
      await result.current.sendMessage('触发流中断');
    });

    expect(onErrorMock).toHaveBeenCalled();
    expect(result.current.status).toBe(TaskStatus.FAILED);
  });

  it('setMessages 可更新消息列表', () => {
    const manager = SessionChatManager.getInstance('set-msgs-session');
    manager.setActiveTask('task-set-msgs');

    const { result } = renderHook(() =>
      useSafeChat({ sessionId: 'set-msgs-session' })
    );

    act(() => {
      result.current.setMessages([{ id: 'm1', role: 'user', content: '测试' }]);
    });

    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].content).toBe('测试');

    act(() => {
      result.current.setMessages((prev) => [
        ...prev,
        { id: 'm2', role: 'assistant', content: '回复' },
      ]);
    });

    expect(result.current.messages).toHaveLength(2);
    expect(result.current.messages[1].content).toBe('回复');
  });

  it('activeTask 回调绑定触发断言', () => {
    const manager = SessionChatManager.getInstance('callbacks-session');
    const task = manager.setActiveTask('task-cb');

    const onFinish = vi.fn();
    const onError = vi.fn();

    renderHook(() =>
      useSafeChat({ sessionId: 'callbacks-session', onFinish, onError })
    );

    act(() => {
      for (const cb of task.onFinishCallbacks) {
        cb({ id: 'msg1' }, { usage: {} });
      }
      for (const cb of task.onErrorCallbacks) {
        cb(new Error('test err'));
      }
    });

    expect(onFinish).toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();
  });

  it('executeClientTools 执行客户端工具并向 /client-tools 提交结果', async () => {
    const manager = SessionChatManager.getInstance('tools-session');
    const task = manager.setActiveTask('task-tool-test');
    task.clientRequiredTools.add('call_123');
    task.pendingTools.set('call_123', {
      toolCallId: 'call_123',
      toolName: 'getUserLocation',
      executor: 'client',
      status: 'PENDING',
    });
    task.messages = [
      {
        id: 'asst_1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_123',
            toolName: 'getUserLocation',
            args: '{"precision":"high"}',
          },
        ],
      },
    ];

    let submittedBody: any;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          submittedBody = JSON.parse(init.body);
          return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
        }
        if (urlStr.includes('/resume')) {
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const onToolCall = vi.fn(async ({ toolName, args }) => {
      return { latitude: 39.9, longitude: 116.4 };
    });

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'tools-session',
        onToolCall,
      })
    );

    await act(async () => {
      await result.current.executeClientTools('task-tool-test');
    });

    expect(onToolCall).toHaveBeenCalledWith({
      toolCallId: 'call_123',
      toolName: 'getUserLocation',
      args: { precision: 'high' },
    });
    expect(submittedBody?.clientResults?.[0]?.result).toEqual({
      latitude: 39.9,
      longitude: 116.4,
    });
    expect(task.clientRequiredTools.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('resume 410 快照接续续流失败时抛出错误并置为 FAILED', async () => {
    const manager = SessionChatManager.getInstance('resume-fail-session');
    const task = manager.setActiveTask('task-rf');

    let resumeCallCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          resumeCallCount++;
          if (resumeCallCount === 1) {
            return new Response(null, { status: 410 });
          }
          return new Response(null, { status: 500 });
        }
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              data: {
                status: 'running',
                snapshotSeq: 5,
                messages: [],
              },
            }),
            { status: 200 }
          );
        }
        return new Response('', { status: 200 });
      })
    );

    const onError = vi.fn();
    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'resume-fail-session',
        onError,
      })
    );

    await act(async () => {
      await expect(result.current.resume('task-rf')).rejects.toThrow(/failed with status/);
    });

    expect(task.status).toBe(TaskStatus.FAILED);
    expect(onError).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('流中包含 ping 注释行与重复序号事件时应安全过滤', async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'x-agent-task-id': 'task-ping-filter' }),
        body: new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(': ping\n'));
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part1"\n\n'));
            c.enqueue(encoder.encode('id: 1\ndata: 0:"duplicate"\n\n')); // 重复 seq，应跳过
            c.enqueue(encoder.encode('id: 2\ndata: 0:"part2"\n\n'));
            c.enqueue(encoder.encode('id: 3\ndata: d:{"finishReason":"stop"}\n\n'));
            c.close();
          },
        }),
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'ping-filter-session',
      })
    );

    await act(async () => {
      await result.current.sendMessage('hello');
    });

    const msgs = result.current.messages;
    const assistantMsg = msgs.find((m) => m.role === 'assistant');
    expect(assistantMsg?.content).toBe('part1part2');
    vi.unstubAllGlobals();
  });

  it('客户端工具提交返回 500 时更新任务为 FAILED 并触发 onError', async () => {
    const encoder = new TextEncoder();
    const onErrorMock = vi.fn();
    const fetchMock = vi.fn().mockImplementation((url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/client-tools')) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
        });
      }
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'x-agent-task-id': 'task-tool-500' }),
        body: new ReadableStream({
          start(c) {
            c.enqueue(
              encoder.encode(
                'id: 1\ndata: 8:[{"type":"tool_metadata","toolCallId":"c-tool-1","toolName":"calc","executor":"client"}]\n\n'
              )
            );
            c.enqueue(
              encoder.encode(
                'id: 2\ndata: b:{"toolCallId":"c-tool-1","toolName":"calc"}\n\n'
              )
            );
            c.enqueue(
              encoder.encode(
                'id: 3\ndata: d:{"finishReason":"tool-calls"}\n\n'
              )
            );
            c.close();
          },
        }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'tool-submit-500-session',
        onError: onErrorMock,
        onToolCall: async () => ({ res: 42 }),
      })
    );

    await act(async () => {
      await result.current.sendMessage('execute calc');
    });

    expect(onErrorMock).toHaveBeenCalled();
    expect(result.current.status).toBe(TaskStatus.WAITING_INPUT);
    expect(result.current.error).toContain('500');
    vi.unstubAllGlobals();
  });

  it('onToolCall 抛出异常时记录失败状态并提交真实错误', async () => {
    const manager = SessionChatManager.getInstance('tool-err-session');
    const task = manager.setActiveTask('task-tool-err');
    task.clientRequiredTools.add('call_err_1');
    task.pendingTools.set('call_err_1', {
      toolCallId: 'call_err_1',
      toolName: 'brokenTool',
      executor: 'client',
      status: 'PENDING',
    });
    task.messages = [
      {
        id: 'asst_1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'call_err_1',
            toolName: 'brokenTool',
            args: {},
          },
        ],
      },
    ];

    let submittedResults: any;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          submittedResults = JSON.parse(init.body).clientResults;
          return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
        }
        if (urlStr.includes('/resume')) {
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const onToolCall = vi.fn(async () => {
      throw new Error('Device permission denied');
    });

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'tool-err-session',
        onToolCall,
      })
    );

    await act(async () => {
      await result.current.executeClientTools('task-tool-err');
    });

    expect(onToolCall).toHaveBeenCalled();
    expect(submittedResults?.[0]?.result).toEqual({ error: 'Device permission denied' });
    expect(task.toolResults.get('call_err_1')?.status).toBe('FAILED');
    vi.unstubAllGlobals();
  });

  it('executeClientTools 覆盖无 onToolCall 与找不到 invocation 分支', async () => {
    const manager = SessionChatManager.getInstance('tool-fallback-session');
    const task = manager.setActiveTask('task-fallback');
    task.clientRequiredTools.add('call_no_inv');
    task.pendingTools.set('call_no_inv', { toolCallId: 'call_no_inv', toolName: 't', executor: 'client', status: 'PENDING' });
    task.messages = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
        }
        if (urlStr.includes('/resume')) {
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() => useSafeChat({ sessionId: 'tool-fallback-session' }));
    await act(async () => {
      await result.current.executeClientTools('task-fallback');
    });

    expect(task.toolResults.get('call_no_inv')?.status).toBe('FAILED');
    vi.unstubAllGlobals();
  });

  it('resume 续流读取阶段发生网络异常置为 FAILED 并触发 onError', async () => {
    const manager = SessionChatManager.getInstance('resume-read-err-session');
    const task = manager.setActiveTask('task-resume-read-err');
    task.status = TaskStatus.RUNNING;

    const onError = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          return new Response(
            new ReadableStream({
              pull() {
                throw new Error('Resume socket reset');
              },
            }),
            { status: 200 }
          );
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'resume-read-err-session',
        onError,
      })
    );

    await act(async () => {
      await result.current.resume('task-resume-read-err');
    });

    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.recoveryError).toContain('Resume socket reset');
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    vi.unstubAllGlobals();
  });

  it('resume 降级 410 快照水合后自动触发未决客户端工具执行', async () => {
    const manager = SessionChatManager.getInstance('resume-410-tools-session');
    const task = manager.setActiveTask('task-410-tools');

    let clientToolsCalled = false;
    let resumeCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          resumeCount++;
          if (resumeCount === 1) {
            return new Response(null, { status: 410 });
          }
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                taskId: 'task-410-tools',
                status: TaskStatus.WAITING_INPUT,
                snapshotSeq: 5,
                stepCount: 1,
                messages: [
                  {
                    id: 'm-asst',
                    role: 'assistant',
                    content: 'need tool',
                    toolInvocations: [
                      { state: 'call', toolCallId: 't-client-1', toolName: 'getClientData', args: {} },
                    ],
                  },
                ],
                assistantMessageId: 'm-asst',
                pendingTools: [
                  { toolCallId: 't-client-1', toolName: 'getClientData', args: {}, executor: 'client' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (urlStr.includes('/client-tools')) {
          clientToolsCalled = true;
          return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'resume-410-tools-session',
        onToolCall: async () => ({ status: 'ok' }),
      })
    );

    await act(async () => {
      await result.current.resume('task-410-tools');
    });

    expect(clientToolsCalled).toBe(true);
    vi.unstubAllGlobals();
  });

  it('executeClientTools 复用已存在工具执行结果与解析字符串参数', async () => {
    const manager = SessionChatManager.getInstance('tool-reuse-session');
    const task = manager.setActiveTask('task-reuse');
    task.isStepFinished = true;
    task.clientRequiredTools.add('tool-existing');
    task.clientRequiredTools.add('tool-str-args');
    task.toolResults.set('tool-existing', { status: 'SUCCESS', result: { cached: true } } as any);
    task.pendingTools.set('tool-str-args', { toolCallId: 'tool-str-args', toolName: 'parseMe', executor: 'client', status: 'PENDING' });
    task.messages = [
      {
        id: 'm1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          { state: 'call', toolCallId: 'tool-str-args', toolName: 'parseMe', args: '{"nested":123}' },
        ],
      },
    ];

    let submittedResults: any = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          submittedResults = JSON.parse(init.body).clientResults;
          return new Response(JSON.stringify({ code: 'SUCCESS' }), { status: 200 });
        }
        if (urlStr.includes('/resume')) {
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const onToolCall = vi.fn(async (tc: any) => {
      expect(tc.args).toEqual({ nested: 123 });
      return { parsed: true };
    });

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'tool-reuse-session',
        onToolCall,
      })
    );

    await act(async () => {
      await result.current.executeClientTools('task-reuse');
    });

    expect(submittedResults).toHaveLength(2);
    expect(submittedResults[0].result).toEqual({ cached: true });
    expect(submittedResults[1].result).toEqual({ parsed: true });
    vi.unstubAllGlobals();
  });

  it('resume 410 快照水合后执行客户端工具失败时触发 onError', async () => {
    const manager = SessionChatManager.getInstance('resume-410-tool-err');
    const task = manager.setActiveTask('task-410-err');
    const onError = vi.fn();
    let resumeCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          resumeCount++;
          if (resumeCount === 1) return new Response(null, { status: 410 });
          return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
        }
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                taskId: 'task-410-err',
                status: TaskStatus.WAITING_INPUT,
                snapshotSeq: 5,
                stepCount: 1,
                messages: [
                  {
                    id: 'm-err',
                    role: 'assistant',
                    content: 'need tool',
                    toolInvocations: [
                      { state: 'call', toolCallId: 't-err-1', toolName: 'failingTool', args: {} },
                    ],
                  },
                ],
                assistantMessageId: 'm-err',
                pendingTools: [
                  { toolCallId: 't-err-1', toolName: 'failingTool', args: {}, executor: 'client' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (urlStr.includes('/client-tools')) {
          return new Response('Internal error', { status: 500 });
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'resume-410-tool-err',
        onToolCall: async () => 'ok',
        onError,
      })
    );

    await act(async () => {
      await result.current.resume('task-410-err');
    });

    expect(onError).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('executeClientTools 服务端返回 cancelled: true 时正确收敛至 CANCELLED 终态绝不逆转为 RUNNING', async () => {
    const manager = SessionChatManager.getInstance('client-cancel-session');
    const task = manager.getOrCreateTaskContext('task-cancelled-join');
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools.add('t-cancel-1');
    task.messages = [
      {
        id: 'asst-c',
        role: 'assistant',
        content: 'need tool',
        toolInvocations: [
          { state: 'call', toolCallId: 't-cancel-1', toolName: 'testTool', args: {} },
        ],
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        if (String(url).includes('/client-tools')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                joined: false,
                cancelled: true,
              },
            }),
            { status: 200 }
          );
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'client-cancel-session',
        onToolCall: async () => 'tool-result',
      })
    );

    await act(async () => {
      await result.current.executeClientTools('task-cancelled-join');
    });

    expect(task.status).toBe(TaskStatus.CANCELLED);
    vi.unstubAllGlobals();
  });

  it('多任务独立执行锁：不同任务的工具执行彼此隔离不发生锁竞争吞丢', async () => {
    const manager = SessionChatManager.getInstance('multi-task-lock-session');
    const taskA = manager.getOrCreateTaskContext('task-A');
    taskA.status = TaskStatus.WAITING_INPUT;
    taskA.clientRequiredTools.add('t-a');
    taskA.messages = [
      {
        id: 'asst-a',
        role: 'assistant',
        toolInvocations: [{ state: 'call', toolCallId: 't-a', toolName: 'toolA', args: {} }],
      },
    ];

    const taskB = manager.getOrCreateTaskContext('task-B');
    taskB.status = TaskStatus.WAITING_INPUT;
    taskB.clientRequiredTools.add('t-b');
    taskB.messages = [
      {
        id: 'asst-b',
        role: 'assistant',
        toolInvocations: [{ state: 'call', toolCallId: 't-b', toolName: 'toolB', args: {} }],
      },
    ];

    const executedTools: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        if (String(url).includes('/client-tools')) {
          const body = JSON.parse(init.body);
          executedTools.push(body.taskId);
          return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true, cancelled: false } }), { status: 200 });
        }
        return new Response('', { status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        sessionId: 'multi-task-lock-session',
        onToolCall: async () => 'ok',
      })
    );

    await act(async () => {
      await Promise.all([
        result.current.executeClientTools('task-A'),
        result.current.executeClientTools('task-B'),
      ]);
    });

    expect(executedTools).toContain('task-A');
    expect(executedTools).toContain('task-B');
    vi.unstubAllGlobals();
  });

  it('executeClientTools 工具返回 undefined 规范化为 null 并幂等复用', async () => {
    const manager = SessionChatManager.getInstance('test-undefined-tool-session');
    const taskId = 'task-undefined-tool';
    const task = manager.getOrCreateTaskContext(taskId);
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools = new Set(['tc-void']);
    task.pendingTools = new Map([
      ['tc-void', { toolCallId: 'tc-void', toolName: 'voidTool', args: {}, executor: 'client', status: 'EXECUTING', stepId: 'step_1' }],
    ]);
    task.messages = [
      {
        id: 'asst_1',
        role: 'assistant',
        content: '',
        toolInvocations: [{ toolCallId: 'tc-void', toolName: 'voidTool', args: {}, state: 'call' }],
      },
    ];

    let callCount = 0;
    let submittedPayload: any;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: any) => {
        if (url.includes('/client-tools')) {
          submittedPayload = JSON.parse(init.body);
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ code: 0, data: { success: true } }),
          });
        }
        return Promise.resolve({ ok: true, status: 200 });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-undefined-tool-session',
        onToolCall: async () => {
          callCount++;
          return undefined; // 显式返回 undefined
        },
      })
    );

    await act(async () => {
      await result.current.executeClientTools(taskId);
    });

    expect(callCount).toBe(1);
    expect(submittedPayload?.clientResults?.[0]?.result).toBeNull();
    const cached = task.toolResults.get('tc-void');
    expect(cached?.status).toBe('SUCCESS');
    expect(cached?.result).toBeNull();

    // 再次调用，必须幂等复用，绝不重复调用副作用工具
    task.clientRequiredTools = new Set(['tc-void']);
    await act(async () => {
      await result.current.executeClientTools(taskId);
    });
    expect(callCount).toBe(1);
    vi.unstubAllGlobals();
  });

  it('executeClientTools 在异步等待期间停止任务时终止后续工具调用', async () => {
    const manager = SessionChatManager.getInstance('test-stop-in-tools-session');
    const taskId = 'task-stop-in-tools';
    const task = manager.getOrCreateTaskContext(taskId);
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools = new Set(['tc-1', 'tc-2']);
    task.pendingTools = new Map([
      ['tc-1', { toolCallId: 'tc-1', toolName: 't1', args: {}, executor: 'client', status: 'EXECUTING', stepId: 'step_1' }],
      ['tc-2', { toolCallId: 'tc-2', toolName: 't2', args: {}, executor: 'client', status: 'EXECUTING', stepId: 'step_1' }],
    ]);
    task.messages = [
      {
        id: 'asst_1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          { toolCallId: 'tc-1', toolName: 't1', args: {}, state: 'call' },
          { toolCallId: 'tc-2', toolName: 't2', args: {}, state: 'call' },
        ],
      },
    ];

    const executedTools: string[] = [];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }));

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-stop-in-tools-session',
        onToolCall: async ({ toolName }) => {
          executedTools.push(toolName);
          if (toolName === 't1') {
            // 在工具 1 执行期间用户停止任务
            task.isExplicitlyStopped = true;
          }
          return 'done';
        },
      })
    );

    await act(async () => {
      await result.current.executeClientTools(taskId);
    });

    expect(executedTools).toEqual(['t1']);
    expect(executedTools).not.toContain('t2');
    vi.unstubAllGlobals();
  });

  it('resume 异常重试超过 3 次触发 FAILED 并抛错', async () => {
    const manager = SessionChatManager.getInstance('test-retry-limit-session');
    const taskId = 'task-retry-limit';
    const task = manager.getOrCreateTaskContext(taskId);
    task.status = TaskStatus.RUNNING;

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network offline')));
    let errorFired: Error | null = null;

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-retry-limit-session',
        onError: (err) => {
          errorFired = err;
        },
      })
    );

    // 连续 3 次失败
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        try {
          await (result.current.resume as any)(taskId, true);
        } catch {}
      });
    }

    // 第 4 次重试超限
    let threwMaxRetry = false;
    await act(async () => {
      try {
        await (result.current.resume as any)(taskId, true);
      } catch (err: any) {
        threwMaxRetry = true;
      }
    });

    expect(threwMaxRetry).toBe(true);
    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.recoveryError).toContain('Max resume retry attempts exceeded');
    vi.unstubAllGlobals();
  });

  it('resume 续流长连接提前遇到 EOF 时任务安全收口为 FAILED', async () => {
    const encoder = new TextEncoder();
    const manager = SessionChatManager.getInstance('test-resume-eof-session');
    const taskId = 'task-resume-eof';
    const task = manager.getOrCreateTaskContext(taskId);
    task.status = TaskStatus.RUNNING;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'x-agent-task-id': taskId }),
        body: new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"partial text"\n\n'));
            c.close();
          },
        }),
      })
    );

    let errorFired: Error | null = null;
    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-resume-eof-session',
        onError: (err) => {
          errorFired = err;
        },
      })
    );

    await act(async () => {
      await (result.current.resume as any)(taskId, false);
    });

    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.recoveryError).toContain('Resume stream closed without completion');
    vi.unstubAllGlobals();
  });

  it('首轮正常流提前遭遇 EOF 且 resume 失败时任务置为 FAILED 并触发 onError', async () => {
    const encoder = new TextEncoder();
    const manager = SessionChatManager.getInstance('test-eof-resume-fail-session');
    let fetchCount = 0;
    let errorFired: Error | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        fetchCount++;
        if (fetchCount === 1) {
          // 首轮流：下发未完成的数据后直接 EOF
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'x-agent-task-id': 'task-eof-fail' }),
            body: new ReadableStream({
              start(c) {
                c.enqueue(encoder.encode('id: 1\ndata: 0:"starting"\n\n'));
                c.close();
              },
            }),
          });
        }
        // resume 恢复请求失败
        return Promise.reject(new Error('Resume connection refused'));
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-eof-resume-fail-session',
        onError: (err) => {
          errorFired = err;
        },
      })
    );

    await act(async () => {
      await result.current.sendMessage('hello', { taskId: 'task-eof-fail' });
    });

    const task = manager.getOrCreateTaskContext('task-eof-fail');
    expect(task.status).toBe(TaskStatus.FAILED);
    expect(task.recoveryError).toContain('Resume connection refused');
    expect(errorFired).toBeDefined();
    vi.unstubAllGlobals();
  });

  it('重入挂载时检测到 WAITING_INPUT 且包含未决客户端工具时自动触发工具提交流程', async () => {
    const manager = SessionChatManager.getInstance('test-remount-client-tools-session');
    const task = manager.setActiveTask('task-remount-tools');
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools.add('tc-remount-1');
    task.pendingTools.set('tc-remount-1', {
      toolCallId: 'tc-remount-1',
      toolName: 'confirmAction',
      args: { approved: true },
      executor: 'client',
      stepId: 'step_1',
      status: 'EXECUTING',
    });
    // 卸载期间工具已完成并缓存于 toolResults
    task.toolResults.set('tc-remount-1', {
      status: 'SUCCESS',
      result: { ok: true },
    });

    let clientToolsSubmitted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          clientToolsSubmitted = true;
          return Promise.resolve({
            ok: true,
            json: async () => ({ code: 'SUCCESS', data: { stepId: 'step_1' } }),
          });
        }
        return Promise.resolve({
          ok: true,
          body: new ReadableStream({
            start(c) {
              c.close();
            },
          }),
        });
      })
    );

    renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-remount-client-tools-session',
      })
    );

    await waitFor(() => {
      expect(clientToolsSubmitted).toBe(true);
    });

    vi.unstubAllGlobals();
  });

  it('显式调用 resume 时若处于 WAITING_INPUT 且存在未决客户端工具优先触发工具提交', async () => {
    const manager = SessionChatManager.getInstance('test-resume-waiting-tools-session');
    const task = manager.setActiveTask('task-resume-tools');
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools.add('tc-waiting-1');
    task.pendingTools.set('tc-waiting-1', {
      toolCallId: 'tc-waiting-1',
      toolName: 'myTool',
      args: {},
      executor: 'client',
      stepId: 'step_2',
      status: 'EXECUTING',
    });
    task.toolResults.set('tc-waiting-1', {
      status: 'SUCCESS',
      result: { val: 123 },
    });

    let clientToolsSubmitted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          clientToolsSubmitted = true;
          return Promise.resolve({
            ok: true,
            json: async () => ({ code: 'SUCCESS', data: { stepId: 'step_2' } }),
          });
        }
        return Promise.resolve({
          ok: true,
          body: new ReadableStream({
            start(c) {
              c.close();
            },
          }),
        });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: 'test-resume-waiting-tools-session',
      })
    );

    await act(async () => {
      await result.current.resume('task-resume-tools');
    });

    expect(clientToolsSubmitted).toBe(true);
    vi.unstubAllGlobals();
  });

  it('SessionChatManager.resetInstance 可精确重置指定会话管理器', () => {
    const sId = 'test-reset-instance-session';
    const m1 = SessionChatManager.getInstance(sId);
    expect(m1).toBeDefined();

    SessionChatManager.resetInstance(sId);
    const m2 = SessionChatManager.getInstance(sId);
    expect(m2).not.toBe(m1);
  });

  it('reload 在任务 FAILED 时重构历史并使用新 taskId 重新生成回答', async () => {
    const sId = 'test-reload-failed-session';
    const manager = SessionChatManager.getInstance(sId);
    const oldTask = manager.setActiveTask('task-old-failed');
    oldTask.status = TaskStatus.FAILED;
    oldTask.messages = [
      { id: 'msg-greeting', role: 'assistant', content: '您好' },
      { id: 'msg-user-1', role: 'user', content: '请帮我查询报销审批' },
      { id: 'msg-asst-1', role: 'assistant', content: '' },
    ];

    let capturedPostTaskId: string | null = null;
    let capturedBody: any = null;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr === '/api/chat') {
          capturedPostTaskId = init?.headers?.['x-agent-task-id'];
          capturedBody = JSON.parse(init?.body || '{}');
        }
        return Promise.resolve({
          ok: true,
          body: new ReadableStream({
            start(c) {
              c.close();
            },
          }),
        });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
      })
    );

    await act(async () => {
      await result.current.reload();
    });

    expect(capturedPostTaskId).toBeTruthy();
    expect(capturedPostTaskId).not.toBe('task-old-failed');
    expect(capturedBody?.prompt).toBe('请帮我查询报销审批');
    // baseMessages 应当只包含最后一条 user 消息之前的前序问答
    expect(capturedBody?.messages).toHaveLength(2);
    expect(capturedBody?.messages[0].content).toBe('您好');
    expect(capturedBody?.messages[1].content).toBe('请帮我查询报销审批');

    vi.unstubAllGlobals();
  });

  it('reload 在任务处于可续流 RUNNING 状态时优先调用 resume 续流', async () => {
    const sId = 'test-reload-running-session';
    const manager = SessionChatManager.getInstance(sId);
    const task = manager.setActiveTask('task-running-reload');
    task.status = TaskStatus.RUNNING;
    task.messages = [
      { id: 'msg-user-1', role: 'user', content: '查询待办' },
    ];

    let resumeCalled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          resumeCalled = true;
          return Promise.resolve({
            ok: true,
            body: new ReadableStream({
              start(c) {
                c.close();
              },
            }),
          });
        }
        return Promise.resolve({ ok: true });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
      })
    );

    await act(async () => {
      await result.current.reload();
    });

    expect(resumeCalled).toBe(true);
    vi.unstubAllGlobals();
  });

  it('reload 在消息中无 user 提问时安全跳过', async () => {
    const sId = 'test-reload-empty-session';
    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
        initialMessages: [{ id: 'm1', role: 'assistant', content: '欢迎' }],
      })
    );

    await act(async () => {
      await result.current.reload();
    });
    // 无任何异常且消息列表保持
    expect(result.current.messages).toHaveLength(1);
  });

  it('executeClientTools 跨组件重入共享在途 Promise，杜绝重复调用 onToolCall 产生重复副作用', async () => {
    const sId = 'test-shared-tool-promise-session';
    const manager = SessionChatManager.getInstance(sId);
    const task = manager.setActiveTask('task-shared-tool');
    task.clientRequiredTools.add('tool-slow-1');
    task.pendingTools.set('tool-slow-1', {
      toolCallId: 'tool-slow-1',
      toolName: 'sensitiveTransfer',
      executor: 'client',
      stepId: 'step-1',
      status: 'PENDING',
    });
    task.messages = [
      {
        id: 'asst-1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'tool-slow-1',
            toolName: 'sensitiveTransfer',
            args: { amount: 100 },
          },
        ],
      },
    ];

    let toolCallCount = 0;
    let resolveToolPromise!: (val: any) => void;
    const slowToolPromise = new Promise((resolve) => {
      resolveToolPromise = resolve;
    });

    const onToolCall = vi.fn().mockImplementation(async () => {
      toolCallCount++;
      return await slowToolPromise;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ code: 'SUCCESS' }),
          });
        }
        return Promise.resolve({
          ok: true,
          body: new ReadableStream({ start(c) { c.close(); } }),
        });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({ sessionId: sId, onToolCall })
    );

    const p1 = result.current.executeClientTools('task-shared-tool');
    expect(toolCallCount).toBe(1);

    // 二次调度或重入 Hook 触发同一工具：共享在途 Promise
    const p2 = result.current.executeClientTools('task-shared-tool');
    expect(toolCallCount).toBe(1);

    // 释放工具执行结果
    resolveToolPromise({ status: 'transferred', txId: 'tx_001' });

    await act(async () => {
      await Promise.all([p1, p2]);
    });

    expect(toolCallCount).toBe(1);
    expect(task.toolResults.get('tool-slow-1')?.status).toBe('SUCCESS');
    expect(task.toolResults.get('tool-slow-1')?.result).toEqual({ status: 'transferred', txId: 'tx_001' });

    vi.unstubAllGlobals();
  });

  it('HTTP 非 200 响应保留完整业务错误结构体附着在 Error 上', async () => {
    const sId = 'test-http-error-details-session';
    const onError = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        text: async () =>
          JSON.stringify({
            code: 'PERMISSION_DENIED',
            message: '用户无权访问该 AI Agent 模型',
            details: { reason: 'quota_exceeded' },
          }),
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
        onError,
      })
    );

    await act(async () => {
      await result.current.sendMessage('测试鉴权失败');
    });

    expect(onError).toHaveBeenCalled();
    const passedErr = onError.mock.calls[0][0];
    expect(passedErr.status).toBe(403);
    expect(passedErr.error).toEqual({
      code: 'PERMISSION_DENIED',
      message: '用户无权访问该 AI Agent 模型',
      details: { reason: 'quota_exceeded' },
    });

    vi.unstubAllGlobals();
  });

  it('HTTP 错误返回内嵌 error 结构体时正确保留在 Error.error', async () => {
    const sId = 'test-nested-error-session';
    const onError = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            error: {
              code: 'INVALID_ARGUMENT',
              message: '参数格式不正确',
            },
          }),
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
        onError,
      })
    );

    await act(async () => {
      await result.current.sendMessage('参数错误测试');
    });

    expect(onError).toHaveBeenCalled();
    const passedErr = onError.mock.calls[0][0];
    expect(passedErr.status).toBe(400);
    expect(passedErr.error).toEqual({
      code: 'INVALID_ARGUMENT',
      message: '参数格式不正确',
    });

    vi.unstubAllGlobals();
  });

  it('reload 在可续流任务调用 resume 抛错时自动降级为重新生成', async () => {
    const sId = 'test-reload-resume-fail-session';
    const manager = SessionChatManager.getInstance(sId);
    const task = manager.setActiveTask('task-running-fail');
    task.status = TaskStatus.RUNNING;
    task.messages = [
      { id: 'm1', role: 'user', content: '降级测试问题' },
    ];

    let newChatSent = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          return Promise.reject(new Error('Network resume broken'));
        }
        if (urlStr === '/api/chat') {
          newChatSent = true;
          return Promise.resolve({
            ok: true,
            body: new ReadableStream({ start(c) { c.close(); } }),
          });
        }
        return Promise.resolve({ ok: true });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
      })
    );

    await act(async () => {
      await result.current.reload();
    });

    expect(newChatSent).toBe(true);
    vi.unstubAllGlobals();
  });

  it('reload 在任务处于 COMPLETED 终态时直接触发重新生成新任务', async () => {
    const sId = 'test-reload-completed-session';
    const manager = SessionChatManager.getInstance(sId);
    const task = manager.setActiveTask('task-completed-reload');
    task.status = TaskStatus.COMPLETED;
    task.messages = [
      { id: 'm1', role: 'user', content: '已完成的提问' },
      { id: 'm2', role: 'assistant', content: '已完成的回答' },
    ];

    let newChatSent = false;
    let resumeOldTaskCalled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          if (init?.headers?.['x-agent-task-id'] === 'task-completed-reload') {
            resumeOldTaskCalled = true;
          }
          return Promise.resolve({ ok: true, body: new ReadableStream({ start(c) { c.close(); } }) });
        }
        if (urlStr === '/api/chat') {
          newChatSent = true;
          return Promise.resolve({
            ok: true,
            body: new ReadableStream({ start(c) { c.close(); } }),
          });
        }
        return Promise.resolve({ ok: true });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/chat',
        sessionId: sId,
      })
    );

    await act(async () => {
      await result.current.reload();
    });

    // 关键断言：COMPLETED 状态下不应调用旧任务的 resume，而应直接重发新任务重新生成回答
    expect(resumeOldTaskCalled).toBe(false);
    expect(newChatSent).toBe(true);
    vi.unstubAllGlobals();
  });

  it('executeClientTools 旧流程在途未完成提交时，重入 Hook 共享 Promise 并接力完成提交', async () => {
    const sId = 'test-reschedule-tool-session';
    const manager = SessionChatManager.getInstance(sId);
    const task = manager.setActiveTask('task-reschedule-tool');
    task.status = TaskStatus.WAITING_INPUT;
    task.clientRequiredTools.add('t-relay-1');
    task.pendingTools.set('t-relay-1', {
      toolCallId: 't-relay-1',
      toolName: 'relayTool',
      executor: 'client',
      stepId: 'step-1',
      status: 'PENDING',
    });
    task.messages = [
      {
        id: 'asst-1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 't-relay-1',
            toolName: 'relayTool',
            args: {},
          },
        ],
      },
    ];

    let submitCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          submitCount++;
          return Promise.resolve({
            ok: true,
            json: async () => ({ code: 'SUCCESS' }),
          });
        }
        return Promise.resolve({
          ok: true,
          body: new ReadableStream({ start(c) { c.close(); } }),
        });
      })
    );

    const onToolCall = vi.fn().mockResolvedValue({ status: 'done' });

    const { result } = renderHook(() =>
      useSafeChat({ sessionId: sId, onToolCall })
    );

    // 第一次调用
    const p1 = result.current.executeClientTools('task-reschedule-tool');
    // 重入并发调用
    const p2 = result.current.executeClientTools('task-reschedule-tool');

    await act(async () => {
      await Promise.all([p1, p2]);
    });

    // 提交应当成功完成，工具清空且状态收敛
    expect(submitCount).toBe(1);
    expect(task.clientRequiredTools.size).toBe(0);
    expect(task.toolResults.get('t-relay-1')?.status).toBe('SUCCESS');

    vi.unstubAllGlobals();
  });

  it('sendMessage 遇到冲突的 sessionId 或 threadId 时拒绝发送并抛错，正常发送时权威绑定 Hook 会话', async () => {
    let capturedBody: any = null;
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: any, init: any) => {
        if (String(url).endsWith('/chat') && init?.body) {
          try {
            capturedBody = JSON.parse(init.body);
          } catch {}
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'x-agent-task-id': 'task-binding-test' }),
          body: new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode('id: 1\ndata: 0:"hi"\n\nid: 2\ndata: d:{"finishReason":"stop"}\n\n'));
              c.close();
            },
          }),
        });
      })
    );

    const { result } = renderHook(() =>
      useSafeChat({ sessionId: 'session-anchor-alpha' })
    );

    // 1. sendOpts.body.sessionId 冲突拒绝
    await expect(
      result.current.sendMessage('hello', {
        body: { sessionId: 'session-conflict-beta' } as any,
      })
    ).rejects.toThrow(/Session ID mismatch/);

    // 2. sendOpts.body.threadId 冲突拒绝
    await expect(
      result.current.sendMessage('hello', {
        body: { threadId: 'thread-conflict-beta' } as any,
      })
    ).rejects.toThrow(/Thread ID mismatch/);

    // 3. 正常发送：传递自定义属性并保证 sessionId/threadId 锚定为 Hook 会话
    await act(async () => {
      await result.current.sendMessage('hello', {
        body: { customParam: 'value1' } as any,
      });
    });

    expect(capturedBody).toBeDefined();
    expect(capturedBody.sessionId).toBe('session-anchor-alpha');
    expect(capturedBody.threadId).toBe('session-anchor-alpha');
    expect(capturedBody.customParam).toBe('value1');

    vi.unstubAllGlobals();
  });
});
