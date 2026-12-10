import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ErrorCode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import { useSafeChat } from '../../src/hooks/use-safe-chat';
import { SessionChatManager } from '../../src/manager/session-chat-manager';
import { useAiViewportContext } from '../../src/context/AiViewportContext';

describe('M12 useSafeChat 新任务 ID、RESTful 取消与 streamEpoch 续流穿透测试 (TC-M12-REACT-001 ~ 002)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    SessionChatManager.resetInstance('m12_react_session_1');
    SessionChatManager.resetInstance('m12_react_session_2');
  });

  it('【TC-M12-REACT-001】生成 aitask_ 21 位 Base62 任务 ID 并通过 RESTful POST /api/ai-agent/tasks/:id/cancel 回传两态回执', async () => {
    let capturedTaskId = '';
    const cancelCalls: Array<{ url: string; body: any }> = [];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/ai-agent/tasks/') && urlStr.endsWith('/cancel')) {
        cancelCalls.push({
          url: urlStr,
          body: init?.body ? JSON.parse(String(init.body)) : {},
        });
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: capturedTaskId,
              cancelStage: 'in_execution',
              confirmedOperations: [
                {
                  toolName: 'approve_leave',
                  stepIndex: 0,
                  result: { approved: true, requestId: 'req_88' },
                },
              ],
              reconcileRequired: false,
            },
            message: 'Success',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // 主聊天流保持挂起直到 abort
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      if (parsedBody.taskId) {
        capturedTaskId = parsedBody.taskId;
      }

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"processing "\n\n'));
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close();
              } catch {
                // ignore
              }
            });
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    });

    function CancelReceiptHarness() {
      const chat = useSafeChat({
        api: 'https://api.example.com/api/ai-agent/chat',
        sessionId: 'm12_react_session_1',
      });

      return React.createElement(
        'div',
        null,
        React.createElement('div', { 'data-testid': 'task-id' }, chat.taskId || ''),
        React.createElement('div', { 'data-testid': 'status' }, chat.status || ''),
        React.createElement('div', { 'data-testid': 'cancel-stage' }, chat.cancelStage || ''),
        React.createElement(
          'div',
          { 'data-testid': 'confirmed-count' },
          String(chat.confirmedOperations?.length || 0),
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'send-btn',
            onClick: () => {
              chat.sendMessage('审批请假单').catch(() => {});
            },
          },
          'Send',
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'stop-btn',
            onClick: () => {
              chat.stop().catch(() => {});
            },
          },
          'Stop',
        ),
      );
    }

    render(React.createElement(CancelReceiptHarness));

    fireEvent.click(screen.getByTestId('send-btn'));

    await waitFor(() => {
      const tid = screen.getByTestId('task-id').textContent || '';
      expect(tid).toMatch(/^aitask_[0-9A-Za-z]{21}$/);
      expect(screen.getByTestId('status').textContent).toBe(TaskStatus.RUNNING);
    });

    fireEvent.click(screen.getByTestId('stop-btn'));

    await waitFor(() => {
      expect(cancelCalls.length).toBeGreaterThanOrEqual(1);
      expect(
        cancelCalls.every(
          (c) =>
            c.url === `https://api.example.com/api/ai-agent/tasks/${capturedTaskId}/cancel` &&
            !c.url.includes('/chat/cancel'),
        ),
      ).toBe(true);
      expect(cancelCalls[0].body.reason).toBe('user_abort');
      expect(screen.getByTestId('status').textContent).toBe(TaskStatus.CANCELLED);
      expect(screen.getByTestId('cancel-stage').textContent).toBe('in_execution');
      expect(screen.getByTestId('confirmed-count').textContent).toBe('1');
    });
  });

  it('【TC-M12-REACT-002】streamEpoch 递增时 snapshot_reset(resetSeq=0) 穿透陈旧序号拦截，且绝不污染视口 epochId', async () => {
    const manager = SessionChatManager.getInstance('m12_react_session_2');
    const taskId = 'aitask_EpochTest00000000001';
    const ctx = manager.setActiveTask(taskId);
    ctx.status = TaskStatus.RUNNING;
    ctx.lastSeq = 15;
    ctx.streamEpoch = 1;
    ctx.epochId = 5;

    const resumePayloads: any[] = [];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/resume')) {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        resumePayloads.push(parsed);

        if (resumePayloads.length === 1) {
          // 第一次重连：先发一条同 epoch=1 且 resetSeq=10 的陈旧快照（应忽略），再发高 epoch=2 且 resetSeq=0 的跨进程接管重置快照（应穿透水合）
          const sse = [
            'event: snapshot_reset',
            `data: ${JSON.stringify({
              type: 'snapshot_reset',
              streamEpoch: 1,
              resetSeq: 10,
              snapshot: {
                taskId,
                status: TaskStatus.FAILED,
                snapshotSeq: 10,
                streamEpoch: 1,
                usage: {},
                isUsageAvailable: false,
                pendingToolCalls: [],
              },
            })}`,
            '',
            'event: snapshot_reset',
            `data: ${JSON.stringify({
              type: 'snapshot_reset',
              streamEpoch: 2,
              resetSeq: 0,
              snapshot: {
                taskId,
                status: TaskStatus.RUNNING,
                snapshotSeq: 0,
                streamEpoch: 2,
                usage: {},
                isUsageAvailable: false,
                pendingToolCalls: [],
              },
            })}`,
            '',
            'id: 1',
            'data: 0:"recovered after takeover"',
            '',
            'id: 2',
            'data: d:{"finishReason":"stop"}',
            '',
          ].join('\n');

          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(sse));
                controller.close();
              },
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    function EpochHarness() {
      const chat = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'm12_react_session_2',
      });
      const viewport = useAiViewportContext();
      const [initialEpoch] = useState(viewport.epochId);

      return React.createElement(
        'div',
        null,
        React.createElement('div', { 'data-testid': 'chat-status' }, chat.status || ''),
        React.createElement(
          'div',
          { 'data-testid': 'viewport-epoch-diff' },
          String(viewport.epochId - initialEpoch),
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'resume-btn',
            onClick: () => {
              chat.resume(taskId).catch(() => {});
            },
          },
          'Resume',
        ),
      );
    }

    render(React.createElement(EpochHarness));

    await act(async () => {
      fireEvent.click(screen.getByTestId('resume-btn'));
    });

    await waitFor(() => {
      expect(resumePayloads.length).toBeGreaterThanOrEqual(1);
      expect(resumePayloads[0].streamEpoch).toBe(1);
      const latestCtx = manager.getOrCreateTaskContext(taskId);
      expect(latestCtx.streamEpoch).toBe(2);
      expect(latestCtx.lastSeq).toBe(2);
      expect(latestCtx.status).toBe(TaskStatus.COMPLETED);
      // 严禁篡改视口 epochId
      expect(latestCtx.epochId).toBe(5);
      expect(screen.getByTestId('viewport-epoch-diff').textContent).toBe('0');
    });
  });

  it('【TC-M12-REACT-003】resolveTaskCancelUrl 按自定义 api 前缀对称推导任务取消端点', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: ErrorCode.SUCCESS,
        data: { taskId: 'aitask_custom00000000000001', cancelStage: 'pre_execution', confirmedOperations: [], reconcileRequired: false },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = SessionChatManager.getInstance('m12_custom_api_sess');
    const tid = 'aitask_custom00000000000001';
    const ctx = manager.setActiveTask(tid);
    ctx.status = TaskStatus.RUNNING;

    function CustomApiHarness() {
      const chat = useSafeChat({
        api: '/api/v2/agent/chat',
        sessionId: 'm12_custom_api_sess',
      });
      return React.createElement('button', {
        'data-testid': 'stop-custom',
        onClick: () => {
          chat.stop(tid).catch(() => {});
        },
      });
    }

    render(React.createElement(CustomApiHarness));
    fireEvent.click(screen.getByTestId('stop-custom'));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v2/agent/tasks/aitask_custom00000000000001/cancel',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    SessionChatManager.resetInstance('m12_custom_api_sess');
  });
});
