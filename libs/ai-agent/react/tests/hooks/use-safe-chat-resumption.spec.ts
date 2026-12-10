import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSafeChat } from '../../src/hooks/use-safe-chat';
import { SessionChatManager } from '../../src/manager/session-chat-manager';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

function createMockStream(chunks: string[]) {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
      } else {
        controller.close();
      }
    },
  });
}

describe('useSafeChat 续流断线自愈与快照重置测试 (TC-REACT-004A ~ TC-REACT-004B)', () => {
  beforeEach(() => {
    SessionChatManager.resetAll();
  });

  afterEach(() => {
    SessionChatManager.resetAll();
    vi.restoreAllMocks();
  });

  describe('【TC-REACT-004A】客户端接收 snapshot_reset 原子水合多步任务快照', () => {
    it('接收到 event: snapshot_reset 时原子水合全量快照，游标跳跃对齐并平滑消费后续实时帧', async () => {
      const taskId = 'task-reset-001';
      const sessionId = 'session-reset-test';

      const snapshotData = {
        taskId,
        status: TaskStatus.RUNNING,
        snapshotSeq: 150,
        messages: [
          {
            id: 'msg-u1',
            role: 'user',
            content: '查一下财务报销',
            parts: [{ type: 'text', text: '查一下财务报销' }],
          },
          {
            id: 'msg-a1',
            role: 'assistant',
            content: '第一步：分析报销单据...',
            parts: [
              { type: 'reasoning', reasoning: '需要调用财务查询工具' },
              { type: 'text', text: '第一步：分析报销单据...' },
            ],
          },
        ],
        stepCount: 2,
        pendingTools: [],
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      };

      const resetFrame =
        `event: snapshot_reset\n` +
        `id: ${taskId}:150\n` +
        `data: ${JSON.stringify({ type: 'snapshot_reset', taskId, snapshotSeq: 150, snapshot: snapshotData })}\n\n`;

      const liveFrame151 = `id: ${taskId}:151\ndata: 0:"，第二步：已为您生成财务汇总报表。"\n\n`;
      const finishFrame152 = `id: ${taskId}:152\ndata: d:{"finishReason":"stop","usage":{"promptTokens":120,"completionTokens":70}}\n\n`;

      const stream = createMockStream([resetFrame, liveFrame151, finishFrame152]);

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'x-agent-task-id': taskId,
        }),
        body: stream,
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      // 发起交互
      await act(async () => {
        await result.current.sendMessage('查一下财务报销', { taskId });
      });

      // 验证本地消息树被 snapshot_reset 原子重置并融合实时追加
      const messages = result.current.messages;
      expect(messages.length).toBeGreaterThanOrEqual(2);

      const asst = messages.find((m) => m.role === 'assistant');
      expect(asst).toBeDefined();
      expect(asst?.content).toContain('第一步：分析报销单据...');
      expect(asst?.content).toContain('第二步：已为您生成财务汇总报表。');

      // 游标推进至 152
      const manager = SessionChatManager.getInstance(sessionId);
      expect(manager.getOrCreateTaskContext(taskId).lastSeq).toBe(152);
    });
  });

  describe('【TC-REACT-004B】真实流中断自动重连补偿与 410 异常降级断言', () => {
    it('重连请求携带 Last-Event-ID 且绝不重新提交提问文本；重复帧本地自动去重', async () => {
      const taskId = 'task-reconnect-001';
      const sessionId = 'session-reconnect-test';

      let resumeCallHeaders: any = null;
      let resumeCallBody: any = null;

      const fetchMock = vi.fn().mockImplementation(async (url: string, init: any) => {
        if (url.endsWith('/resume')) {
          resumeCallHeaders = init.headers;
          resumeCallBody = JSON.parse(init.body || '{}');

          // 重连返回重复的第 10 帧与新产生的第 11 帧及结束帧 12
          const resumeStream = createMockStream([
            `id: ${taskId}:10\ndata: 0:"重复的第十帧"\n\n`,
            `id: ${taskId}:11\ndata: 0:"新产生的第十一帧"\n\n`,
            `id: ${taskId}:12\ndata: d:{"finishReason":"stop"}\n\n`,
          ]);

          return {
            ok: true,
            status: 200,
            headers: new Headers({
              'Content-Type': 'text/event-stream; charset=utf-8',
              'x-agent-task-id': taskId,
            }),
            body: resumeStream,
          };
        }

        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'x-agent-task-id': taskId,
          }),
          body: createMockStream([
            `id: ${taskId}:10\ndata: 0:"首批文本第十帧"\n\n`,
          ]),
        };
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      // 模拟第 10 帧已在本地接收
      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.setActiveTask(taskId);
      task.lastSeq = 10;
      task.messages = [
        { id: 'm1', role: 'user', content: '原始提问文本' },
        { id: 'm2', role: 'assistant', content: '首批文本第十帧' },
      ];

      // 触发 resume 续流
      await act(async () => {
        await result.current.resume(taskId);
      });

      // 验证续流请求头携带 Last-Event-ID: taskId:10
      expect(resumeCallHeaders['Last-Event-ID']).toBe(`${taskId}:10`);
      expect(resumeCallHeaders['x-agent-task-id']).toBe(taskId);

      // 验证请求体绝对不重新包含提问文本 prompt / message
      expect(resumeCallBody.prompt).toBeUndefined();
      expect(resumeCallBody.messages).toBeUndefined();
      expect(resumeCallBody.taskId).toBe(taskId);

      // 验证重复的第 10 帧被跳过，新第 11 帧被正常追加
      const assistantMsg = result.current.messages.find((m) => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('首批文本第十帧');
      expect(assistantMsg?.content).toContain('新产生的第十一帧');
      expect(assistantMsg?.content).not.toContain('重复的第十帧');
      expect(task.lastSeq).toBe(12);
    });

    it('服务端返回 410 Gone 时自动触发快照恢复', async () => {
      const taskId = 'task-gone-001';
      const sessionId = 'session-gone-test';

      let snapshotFetched = false;

      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith('/resume')) {
          return {
            ok: false,
            status: 410,
            statusText: 'Gone',
            headers: new Headers(),
            text: async () => JSON.stringify({ code: 'SESSION_RESUME_EXPIRED', message: 'Session expired' }),
          };
        }
        if (url.includes('/snapshot')) {
          snapshotFetched = true;
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'Content-Type': 'application/json' }),
            json: async () => ({
              code: 'SUCCESS',
              data: {
                taskId,
                status: TaskStatus.COMPLETED,
                snapshotSeq: 200,
                messages: [
                  { id: 'm-snap-1', role: 'user', content: '我的快照查询' },
                  { id: 'm-snap-2', role: 'assistant', content: '完整已收口快照文本' },
                ],
                stepCount: 1,
                pendingTools: [],
              },
            }),
          };
        }
        return { ok: true, status: 200, body: createMockStream([]) };
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      const manager = SessionChatManager.getInstance(sessionId);
      manager.setActiveTask(taskId);

      await act(async () => {
        await result.current.resume(taskId);
      });

      expect(snapshotFetched).toBe(true);
      const messages = result.current.messages;
      expect(messages).toHaveLength(2);
      expect(messages[1].content).toBe('完整已收口快照文本');
    });

    it('处理流式过程中的 AbortError 与用户主动取消', async () => {
      const taskId = 'task-abort-001';
      const sessionId = 'session-abort-test';

      const stream = new ReadableStream({
        start(controller) {
          const err = new Error('The user aborted a request.');
          err.name = 'AbortError';
          controller.error(err);
        },
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'text/event-stream',
          'x-agent-task-id': taskId,
        }),
        body: stream,
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      await act(async () => {
        try {
          await result.current.sendMessage('测试中止', { taskId });
        } catch {}
      });

      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.getOrCreateTaskContext(taskId);
      expect(task.recoveryError).toBeNull();
    });

    it('覆盖非法 snapshot_reset JSON、未知分块类型与无 id: 帧', async () => {
      const taskId = 'task-cov-chunks-001';
      const sessionId = 'session-cov-chunks';
      const onErrorMock = vi.fn();

      // 1. 无效 snapshot_reset JSON (触发 catch 分支)
      const badJsonFrame = `event: snapshot_reset\ndata: invalid-json-string\n\n`;
      // 2. 无 id: 的正常文本分块 (触发 hasCurrentEventId === false 分支)
      const noIdTextFrame = `data: 0:"无ID文本分块"\n\n`;
      // 3. 错误分块类型导致 processChunk 返回失败且无需重连 (触发 883-888 分支)
      const unknownChunkFrame = `id: ${taskId}:2\ndata: z:"unknown_type"\n\n`;

      const stream = createMockStream([badJsonFrame, noIdTextFrame, unknownChunkFrame]);

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'text/event-stream',
          'x-agent-task-id': taskId,
        }),
        body: stream,
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          onError: onErrorMock,
        })
      );

      await act(async () => {
        try {
          await result.current.sendMessage('测试分块', { taskId });
        } catch {}
      });

      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.getOrCreateTaskContext(taskId);
      expect(task.status).toBe(TaskStatus.FAILED);
      expect(onErrorMock).toHaveBeenCalled();
    });

    it('410 Gone 发生时优先从 /api/ai-agent/sessions/:id/messages 获取持久化历史与活跃任务', async () => {
      const taskId = 'task-410-sess-001';
      const sessionId = 'aisess_410_test';

      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.getOrCreateTaskContext(taskId);
      task.lastSeq = 5;

      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes('/resume')) {
          return Promise.resolve({
            ok: false,
            status: 410,
          });
        }
        if (url.includes('/messages')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              code: 'SUCCESS',
              data: {
                messages: [
                  {
                    id: 'msg-u1',
                    role: 'user',
                    content: '持久化提问',
                    parts: [{ type: 'text', text: '持久化提问' }],
                  },
                  {
                    id: 'msg-a1',
                    role: 'assistant',
                    content: '持久化回答',
                    parts: [{ type: 'text', text: '持久化回答' }],
                  },
                ],
                activeTask: {
                  taskId,
                  status: TaskStatus.WAITING_INPUT,
                  snapshotSeq: 10,
                  messages: [
                    { id: 'msg-active-1', role: 'assistant', content: '活跃任务状态消息' },
                  ],
                  stepCount: 2,
                  pendingTools: [],
                },
              },
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected url: ${url}`));
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          body: { sessionId },
        })
      );

      await act(async () => {
        await result.current.resume({ taskId, lastSeq: 5 });
      });

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/api/ai-agent/sessions/${sessionId}/messages`),
        expect.anything()
      );
      expect(result.current.messages.length).toBeGreaterThanOrEqual(1);
    });

    it('410 获取持久化历史失败时平滑降级至快照端点', async () => {
      const taskId = 'task-410-fallback-001';
      const sessionId = 'aisess_410_fallback';

      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.getOrCreateTaskContext(taskId);
      task.lastSeq = 5;
      manager.setActiveTask(taskId);

      let snapshotCalled = false;
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes('/resume')) {
          return Promise.resolve({ ok: false, status: 410 });
        }
        if (url.includes('/messages')) {
          return Promise.reject(new Error('DB unavailable'));
        }
        if (url.includes('/snapshot')) {
          snapshotCalled = true;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              code: 'SUCCESS',
              data: {
                taskId,
                status: TaskStatus.COMPLETED,
                snapshotSeq: 12,
                messages: [
                  { id: 'm-snap-u1', role: 'user', content: '快照端点用户问题' },
                ],
                stepCount: 1,
                pendingTools: [],
              },
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected url: ${url}`));
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      await act(async () => {
        await result.current.resume(taskId);
      });

      expect(snapshotCalled).toBe(true);
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].content).toBe('快照端点用户问题');
    });

    it('当 snapshot_reset 的 snapshotSeq 小于等于已处理 lastSeq 时安全忽略', async () => {
      const taskId = 'task-stale-reset-001';
      const sessionId = 'session-stale-reset';

      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.getOrCreateTaskContext(taskId);
      task.lastSeq = 100;

      const staleResetFrame =
        `event: snapshot_reset\n` +
        `id: ${taskId}:80\n` +
        `data: ${JSON.stringify({
          type: 'snapshot_reset',
          taskId,
          snapshotSeq: 80,
          snapshot: { taskId, status: TaskStatus.RUNNING, messages: [{ role: 'assistant', content: 'stale' }], stepCount: 1 },
        })}\n\n`;

      const normalTextFrame = `id: ${taskId}:101\ndata: 0:"最新分块"\n\n`;
      const stream = createMockStream([staleResetFrame, normalTextFrame]);

      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('/resume')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({
              'Content-Type': 'text/event-stream',
              'x-agent-task-id': taskId,
            }),
            body: stream,
          };
        }
        return { ok: true, status: 200, body: createMockStream([]) };
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      await act(async () => {
        await result.current.resume(taskId);
      });

      // lastSeq 必须推进到 101，绝不回退至 80
      expect(task.lastSeq).toBe(101);
    });

    it('410 恢复时无活动任务直接将状态置为 COMPLETED 终态收口', async () => {
      const taskId = 'task-410-completed-001';
      const sessionId = 'aisess_410_completed';

      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes('/resume')) {
          return Promise.resolve({ ok: false, status: 410 });
        }
        if (url.includes('/messages')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              code: 'SUCCESS',
              data: {
                messages: [
                  { id: 'm1', role: 'user', content: 'hello' },
                  { id: 'm2', role: 'assistant', content: 'finished answer' },
                ],
                activeTask: null,
              },
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected url: ${url}`));
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      await act(async () => {
        await result.current.resume(taskId);
      });

      expect(result.current.messages).toHaveLength(2);
      expect(result.current.status).toBe(TaskStatus.COMPLETED);
    });

    it('410 恢复时发现活动任务含待执行客户端工具自动触发执行', async () => {
      const taskId = 'task-410-tools-001';
      const sessionId = 'aisess_410_tools';

      let clientToolsSubmitted = false;
      let toolExecuted = false;
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes('/client-tools')) {
          clientToolsSubmitted = true;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ code: 'SUCCESS', data: { success: true } }),
          });
        }
        if (url.includes('/resume')) {
          if (clientToolsSubmitted) {
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'Content-Type': 'text/event-stream' }),
              body: createMockStream([`id: ${taskId}:3\ndata: d:{"finishReason":"stop"}\n\n`]),
            });
          }
          return Promise.resolve({ ok: false, status: 410 });
        }
        if (url.includes('/messages')) {
          if (clientToolsSubmitted) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                code: 'SUCCESS',
                data: {
                  messages: [
                    { id: 'm1', role: 'user', content: 'run tool' },
                    { id: 'm2', role: 'assistant', content: 'done' },
                  ],
                  activeTask: null,
                },
              }),
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              code: 'SUCCESS',
              data: {
                messages: [
                  { id: 'm1', role: 'user', content: 'run tool' },
                  {
                    id: 'm2',
                    role: 'assistant',
                    content: '',
                    toolInvocations: [
                      {
                        toolCallId: 'call_tc_1',
                        toolName: 'testTool',
                        args: {},
                        state: 'call',
                      },
                    ],
                  },
                ],
                activeTask: {
                  taskId,
                  status: TaskStatus.WAITING_INPUT,
                  snapshotSeq: 2,
                  messages: [
                    { id: 'm1', role: 'user', content: 'run tool' },
                    {
                      id: 'm2',
                      role: 'assistant',
                      content: '',
                      toolInvocations: [
                        {
                          toolCallId: 'call_tc_1',
                          toolName: 'testTool',
                          args: {},
                          state: 'call',
                        },
                      ],
                    },
                  ],
                  pendingTools: [
                    {
                      toolCallId: 'call_tc_1',
                      toolName: 'testTool',
                      args: {},
                      executor: 'client',
                      status: 'EXECUTING',
                    },
                  ],
                },
              },
            }),
          });
        }
        return Promise.reject(new Error(`Unexpected url: ${url}`));
      });
      globalThis.fetch = fetchMock;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          onToolCall: async () => {
            toolExecuted = true;
            return { done: true };
          },
        })
      );

      await act(async () => {
        await result.current.resume(taskId);
      });

      expect(toolExecuted).toBe(true);
    });
  });
});
