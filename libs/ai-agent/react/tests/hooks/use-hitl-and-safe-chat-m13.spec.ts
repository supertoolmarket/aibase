import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ErrorCode, ExecutionMode, TaskStatus } from '@supertoolmarket/ai-agent-core';
import { SessionChatManager } from '../../src/manager/session-chat-manager';
import { useSafeChat } from '../../src/hooks/use-safe-chat';
import { useHumanInTheLoop } from '../../src/hooks/use-human-in-the-loop';

describe('M13 HITL 状态流、票据续签、审批决策与钩子锁测试 (TC-M13-REACT-001 ~ 004)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    SessionChatManager.resetInstance('m13_react_session_1');
    SessionChatManager.resetInstance('m13_react_session_2');
    SessionChatManager.resetInstance('m13_react_session_3');
  });

  it('【TC-M13-REACT-001】SessionChatManager 消费 HITL chunk、支持 REJECTED 无错态结算并在 hydrateSnapshot 精确重建待审批状态', () => {
    const manager = SessionChatManager.getInstance('m13_react_session_1');
    const errors: Error[] = [];

    const taskId = 'aitask_m13react001task001';
    const ctx = manager.setActiveTask(taskId);
    ctx.onErrorCallbacks.add((err) => errors.push(err));

    const expiresAt = Date.now() + 180_000;
    manager.processChunk(taskId, {
      seq: 1,
      type: '8:',
      payload: {
        type: 'tool_metadata',
        toolCallId: 'call_transfer_1',
        toolName: 'approval_transfer_task',
        toolLabel: '转办审批任务',
        executionMode: ExecutionMode.HITL_CONFIRM,
        requiresApproval: true,
        actionTicket: 'v1.ticket_initial',
        ticketExpiresAt: expiresAt,
        proposalVersion: 1,
        executor: 'server',
      },
    });
    manager.processChunk(taskId, {
      seq: 2,
      type: '9:',
      payload: {
        toolCallId: 'call_transfer_1',
        toolName: 'approval_transfer_task',
        args: { taskId: 'bpmn-1', targetUserId: 'un_lisi', reason: '休假代办' },
      },
    });
    manager.processChunk(taskId, {
      seq: 3,
      type: '8:',
      payload: {
        type: 'task_lifecycle',
        status: TaskStatus.WAITING_APPROVAL,
        actionTicket: 'v1.ticket_initial',
        pendingToolCallIds: ['call_transfer_1'],
      },
    });
    manager.processChunk(taskId, {
      seq: 4,
      type: 'd:',
      payload: { finishReason: 'tool-calls' },
    });

    expect(ctx.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(ctx.hitlRequiredTools.has('call_transfer_1')).toBe(true);
    const inv = ctx.messages.at(-1)?.toolInvocations?.[0] as any;
    expect(inv?.executionMode).toBe(ExecutionMode.HITL_CONFIRM);
    expect(inv?.actionTicket).toBe('v1.ticket_initial');
    expect(inv?.proposalVersion).toBe(1);

    // 收到拒签 tool-output-denied 与 REJECTED 终态时，不得触发 onErrorCallbacks
    manager.processChunk(taskId, {
      seq: 5,
      type: 'a:',
      payload: {
        toolCallId: 'call_transfer_1',
        result: {
          type: 'tool-output-denied',
          toolCallId: 'call_transfer_1',
          toolName: 'approval_transfer_task',
          reason: '暂不转办',
        },
      },
    });
    manager.processChunk(taskId, {
      seq: 6,
      type: '8:',
      payload: {
        type: 'task_lifecycle',
        status: TaskStatus.REJECTED,
      },
    });
    manager.processChunk(taskId, {
      seq: 7,
      type: 'd:',
      payload: { finishReason: 'hitl_denied' },
    });

    expect(ctx.status).toBe(TaskStatus.REJECTED);
    expect(ctx.hitlRequiredTools.size).toBe(0);
    expect(errors).toHaveLength(0);

    // 验证 REJECTED 无 error 快照不误报 onErrorCallbacks
    const rejSnapTask = manager.setActiveTask('aitask_m13react001task_rej');
    const rejErrors: Error[] = [];
    rejSnapTask.onErrorCallbacks.add((e) => rejErrors.push(e));
    manager.hydrateSnapshot({
      isSnapshot: true,
      taskId: 'aitask_m13react001task_rej',
      status: TaskStatus.REJECTED,
      snapshotSeq: 5,
      isUsageAvailable: false,
      stepCount: 1,
      messages: [],
    });
    expect(rejErrors).toHaveLength(0);

    // 验证 hydrateSnapshot 重建 WAITING_APPROVAL 与 pendingTools 票据元数据
    manager.setActiveTask('aitask_m13react001task002');
    manager.hydrateSnapshot({
      isSnapshot: true,
      taskId: 'aitask_m13react001task002',
      status: TaskStatus.WAITING_APPROVAL,
      snapshotSeq: 9,
      streamEpoch: 1,
      isUsageAvailable: false,
      stepCount: 1,
      pendingTools: [
        {
          toolCallId: 'call_transfer_2',
          toolName: 'approval_transfer_task',
          toolLabel: '转办审批任务',
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
          actionTicket: 'v1.hydrated_ticket',
          ticketExpiresAt: expiresAt,
          proposalVersion: 2,
          executor: 'server',
          stepId: 'step_1',
          status: 'WAITING_APPROVAL',
          args: { taskId: 'bpmn-2', targetUserId: 'un_wangwu' },
        },
      ],
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: '',
          toolInvocations: [
            {
              state: 'call',
              toolCallId: 'call_transfer_2',
              toolName: 'approval_transfer_task',
              args: { taskId: 'bpmn-2', targetUserId: 'un_wangwu' },
            },
          ],
        } as any,
      ],
    });

    const hydratedTask = manager.getOrCreateTaskContext('aitask_m13react001task002');
    expect(hydratedTask.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(hydratedTask.hitlRequiredTools.has('call_transfer_2')).toBe(true);
    const hydratedInv = hydratedTask.messages[0]?.toolInvocations?.[0] as any;
    expect(hydratedInv.actionTicket).toBe('v1.hydrated_ticket');
    expect(hydratedInv.proposalVersion).toBe(2);
    expect(hydratedInv.requiresApproval).toBe(true);
  });

  it('【TC-M13-REACT-002】useSafeChat.approveHitlTool 在参数被修改或票据过期时自动换绑新票据、提交决策并触发 /resume 续流', async () => {
    const fetchCalls: Array<{ url: string; method: string; headers?: Record<string, string>; body?: any }> = [];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      fetchCalls.push({
        url: urlStr,
        method: init?.method || 'GET',
        headers: init?.headers as Record<string, string>,
        body,
      });

      if (urlStr.endsWith('/hitl-ticket')) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: body.taskId,
              toolCallId: body.toolCallId,
              actionTicket: 'v1.refreshed_ticket_v2',
              ticketExpiresAt: Date.now() + 300_000,
              proposalVersion: 2,
              argsHash: 'hash_v2',
              args: body.args,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (urlStr.endsWith('/hitl-decision')) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: body.taskId,
              toolCallId: body.toolCallId,
              decision: 'approve',
              status: TaskStatus.RUNNING,
              joined: true,
              result: { transferred: true, targetUserId: body.args?.targetUserId },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (urlStr.endsWith('/resume')) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 5\ndata: 0:"已为您完成任务转办"\n\n'));
              controller.enqueue(
                new TextEncoder().encode(
                  'id: 6\ndata: d:{"finishReason":"stop"}\n\n',
                ),
              );
              controller.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        );
      }

      // 初始 /chat 流进入 WAITING_APPROVAL
      return new Response(
        new ReadableStream({
          start(controller) {
            const chunks = [
              `id: 1\ndata: 8:${JSON.stringify({
                type: 'tool_metadata',
                toolCallId: 'call_h1',
                toolName: 'approval_transfer_task',
                toolLabel: '转办审批任务',
                executionMode: ExecutionMode.HITL_CONFIRM,
                requiresApproval: true,
                actionTicket: 'v1.initial_ticket_v1',
                ticketExpiresAt: Date.now() + 300_000,
                proposalVersion: 1,
                executor: 'server',
              })}\n\n`,
              `id: 2\ndata: 9:${JSON.stringify({
                toolCallId: 'call_h1',
                toolName: 'approval_transfer_task',
                args: { taskId: 'bpmn-99', targetUserId: 'un_lisi' },
              })}\n\n`,
              `id: 3\ndata: 8:${JSON.stringify({
                type: 'task_lifecycle',
                status: TaskStatus.WAITING_APPROVAL,
              })}\n\n`,
              `id: 4\ndata: d:{"finishReason":"tool-calls"}\n\n`,
            ];
            for (const c of chunks) {
              controller.enqueue(new TextEncoder().encode(c));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    });

    function HitlApproveHarness() {
      const chat = useSafeChat({
        api: 'https://api.example.com/api/v2/agent/chat',
        sessionId: 'm13_react_session_2',
      });

      return React.createElement(
        'div',
        null,
        React.createElement('div', { 'data-testid': 'status' }, chat.status || ''),
        React.createElement(
          'div',
          { 'data-testid': 'pending-count' },
          String(chat.pendingHitlTools.length),
        ),
        React.createElement(
          'div',
          { 'data-testid': 'last-text' },
          chat.messages.at(-1)?.content || '',
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'send-btn',
            onClick: () => {
              chat.sendMessage('帮我转办请假单').catch(() => {});
            },
          },
          'Send',
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'approve-modified-btn',
            onClick: () => {
              chat
                .approveHitlTool({
                  toolCallId: 'call_h1',
                  modifiedArgs: { taskId: 'bpmn-99', targetUserId: 'un_zhaoliu' },
                })
                .catch(() => {});
            },
          },
          'ApproveModified',
        ),
      );
    }

    render(React.createElement(HitlApproveHarness));
    fireEvent.click(screen.getByTestId('send-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe(TaskStatus.WAITING_APPROVAL);
      expect(screen.getByTestId('pending-count').textContent).toBe('1');
    });

    fireEvent.click(screen.getByTestId('approve-modified-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('last-text').textContent).toContain('已为您完成任务转办');
    });

    const ticketRefreshCall = fetchCalls.find((c) => c.url.endsWith('/hitl-ticket'));
    expect(ticketRefreshCall).toBeDefined();
    expect(ticketRefreshCall?.url).toContain('/api/v2/agent/tasks/');
    expect(ticketRefreshCall?.body.args).toEqual({
      taskId: 'bpmn-99',
      targetUserId: 'un_zhaoliu',
    });

    const decisionCall = fetchCalls.find((c) => c.url.endsWith('/hitl-decision'));
    expect(decisionCall).toBeDefined();
    expect(decisionCall?.headers?.['x-action-ticket']).toBe('v1.refreshed_ticket_v2');
    expect(decisionCall?.body.actionTicket).toBe('v1.refreshed_ticket_v2');
    expect(decisionCall?.body.args).toEqual({ taskId: 'bpmn-99', targetUserId: 'un_zhaoliu' });

    const resumeCall = fetchCalls.find((c) => c.url.endsWith('/resume'));
    expect(resumeCall).toBeDefined();
  });

  it('【TC-M13-REACT-003】useSafeChat.rejectHitlTool 提交拒绝决策并收敛为 REJECTED，不拉起续流', async () => {
    const fetchCalls: string[] = [];

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      fetchCalls.push(urlStr);

      if (urlStr.endsWith('/hitl-decision')) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: 'aitask_m13reject001',
              toolCallId: 'call_r1',
              decision: 'reject',
              status: TaskStatus.REJECTED,
              result: {
                type: 'tool-output-denied',
                toolCallId: 'call_r1',
                toolName: 'approval_transfer_task',
                reason: '先留给我自己审批',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `id: 1\ndata: 8:${JSON.stringify({
                  type: 'tool_metadata',
                  toolCallId: 'call_r1',
                  toolName: 'approval_transfer_task',
                  executionMode: ExecutionMode.HITL_CONFIRM,
                  requiresApproval: true,
                  actionTicket: 'v1.reject_ticket',
                  executor: 'server',
                })}\n\n`,
              ),
            );
            controller.enqueue(
              new TextEncoder().encode(
                `id: 2\ndata: 9:${JSON.stringify({
                  toolCallId: 'call_r1',
                  toolName: 'approval_transfer_task',
                  args: { taskId: 'bpmn-77', targetUserId: 'un_lisi' },
                })}\n\n`,
              ),
            );
            controller.enqueue(
              new TextEncoder().encode(
                `id: 3\ndata: 8:${JSON.stringify({
                  type: 'task_lifecycle',
                  status: TaskStatus.WAITING_APPROVAL,
                })}\n\n`,
              ),
            );
            controller.enqueue(new TextEncoder().encode('id: 4\ndata: d:{"finishReason":"tool-calls"}\n\n'));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    });

    function HitlRejectHarness() {
      const chat = useSafeChat({
        api: 'https://api.example.com/api/ai-agent/chat',
        sessionId: 'm13_react_session_3',
      });

      return React.createElement(
        'div',
        null,
        React.createElement('div', { 'data-testid': 'status' }, chat.status || ''),
        React.createElement(
          'button',
          {
            'data-testid': 'send-btn',
            onClick: () => {
              chat.sendMessage('转办').catch(() => {});
            },
          },
          'Send',
        ),
        React.createElement(
          'button',
          {
            'data-testid': 'reject-btn',
            onClick: () => {
              chat
                .rejectHitlTool({ toolCallId: 'call_r1', reason: '先留给我自己审批' })
                .catch(() => {});
            },
          },
          'Reject',
        ),
      );
    }

    render(React.createElement(HitlRejectHarness));
    fireEvent.click(screen.getByTestId('send-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe(TaskStatus.WAITING_APPROVAL);
    });

    fireEvent.click(screen.getByTestId('reject-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe(TaskStatus.REJECTED);
    });

    expect(fetchCalls.some((u) => u.endsWith('/resume'))).toBe(false);
  });

  it('【TC-M13-REACT-004】useHumanInTheLoop 支持参数变更标记、票据过期检测、异步失败回滚与 actionError', async () => {
    const onApprove = vi.fn().mockRejectedValueOnce(new Error('票据已过期，请刷新'));
    const onRefreshTicket = vi.fn().mockResolvedValue({
      actionTicket: 'v1.fresh_ticket',
      ticketExpiresAt: Date.now() + 60_000,
      proposalVersion: 2,
      args: { amount: 200 },
    });

    const { result } = renderHook(() =>
      useHumanInTheLoop({
        initialArgs: { amount: 100 },
        actionTicket: 'v1.expired_ticket',
        ticketExpiresAt: Date.now() - 1_000,
        proposalVersion: 1,
        onApprove,
        onRefreshTicket,
      }),
    );

    expect(result.current.isTicketExpired).toBe(true);
    expect(result.current.isArgsModified).toBe(false);

    act(() => {
      result.current.setModifiedArgs({ amount: 200 });
    });
    expect(result.current.isArgsModified).toBe(true);

    // 异步批准失败 -> 回滚 WAITING_APPROVAL，记录 actionError，释放互斥锁
    await act(async () => {
      await expect(result.current.approve()).rejects.toThrow('票据已过期，请刷新');
    });

    expect(result.current.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(result.current.actionError).toBe('票据已过期，请刷新');
    expect(result.current.isSubmitting).toBe(false);

    // 刷新票据 -> 清除错误并更新票据版本号与过期时间
    await act(async () => {
      await result.current.refreshTicket();
    });
    expect(result.current.actionTicket).toBe('v1.fresh_ticket');
    expect(result.current.proposalVersion).toBe(2);
    expect(result.current.isTicketExpired).toBe(false);
    expect(result.current.actionError).toBeUndefined();

    // 覆盖刷新异常分支与 clearActionError
    onRefreshTicket.mockRejectedValueOnce(new Error('网络超时'));
    await act(async () => {
      await expect(result.current.refreshTicket({ amount: 300 })).rejects.toThrow('网络超时');
    });
    expect(result.current.actionError).toBe('网络超时');
    act(() => {
      result.current.clearActionError();
    });
    expect(result.current.actionError).toBeUndefined();

    // 覆盖异步 onApprove 成功 resolve 分支
    const onApproveOk = vi.fn().mockResolvedValue(undefined);
    const { result: okHook } = renderHook(() =>
      useHumanInTheLoop({ onApprove: onApproveOk }),
    );
    await act(async () => {
      await okHook.current.approve({ ok: true });
    });
    expect(okHook.current.status).toBe(TaskStatus.RUNNING);
    expect(okHook.current.isSubmitting).toBe(false);

    // 覆盖异步 onReject 失败回滚分支、成功 resolve 及无 initialArgs 分支
    const onRejectAsync = vi.fn().mockRejectedValueOnce(new Error('拒绝请求失败'));
    const { result: rejectHook } = renderHook(() =>
      useHumanInTheLoop({ onReject: onRejectAsync }),
    );
    expect(rejectHook.current.isArgsModified).toBe(false);
    await act(async () => {
      await expect(rejectHook.current.reject('不通过')).rejects.toThrow('拒绝请求失败');
    });
    expect(rejectHook.current.status).toBe(TaskStatus.WAITING_APPROVAL);
    expect(rejectHook.current.actionError).toBe('拒绝请求失败');

    onRejectAsync.mockResolvedValueOnce(undefined);
    await act(async () => {
      await rejectHook.current.reject('最终拒绝');
    });
    expect(rejectHook.current.status).toBe(TaskStatus.REJECTED);
  });

  it('【TC-M13-REACT-005】useSafeChat.approveHitlTool 覆盖票据过期自动换绑、无 taskId 拦截与 403/500 响应抛错分支', async () => {
    const expiredAt = Date.now() - 10_000;
    const manager = SessionChatManager.getInstance('m13_react_session_1');
    const tid = 'aitask_m13expired00001';
    const ctx = manager.setActiveTask(tid);
    manager.syncTaskToSession('m13_react_session_1', tid);
    ctx.pendingTools.set('call_exp_1', {
      toolCallId: 'call_exp_1',
      toolName: 'approval_transfer_task',
      args: { taskId: 'b1', targetUserId: 'u2' },
      executor: 'server',
      executionMode: ExecutionMode.HITL_CONFIRM,
      requiresApproval: true,
      actionTicket: 'v1.old_exp',
      ticketExpiresAt: expiredAt,
      stepId: 'step_0',
      status: 'WAITING_APPROVAL',
    });
    ctx.hitlRequiredTools.add('call_exp_1');

    global.fetch = vi
      .fn()
      // 1) approve 过期触发 refreshHitlTicket 返回 400
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: ErrorCode.AI_PERMISSION_DENIED, message: 'ticket denied' }), {
          status: 403,
        }),
      )
      // 2) approve 无参数修改且未过期时直调 decision 返回 500
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 500, message: 'server error' }), {
          status: 500,
        }),
      )
      // 3) rejectHitlTool 返回 403
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: ErrorCode.AI_PERMISSION_DENIED, message: 'reject denied' }), {
          status: 403,
        }),
      );

    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'm13_react_session_1',
      }),
    );

    await act(async () => {
      await expect(
        result.current.approveHitlTool({ toolCallId: 'call_exp_1' }),
      ).rejects.toThrow();
    });

    await act(async () => {
      await expect(
        result.current.approveHitlTool({
          taskId: tid,
          toolCallId: 'call_other',
          actionTicket: 'v1.valid_direct',
        }),
      ).rejects.toThrow();
    });

    await act(async () => {
      await expect(
        result.current.rejectHitlTool({ taskId: tid, toolCallId: 'call_exp_1', reason: 'r' }),
      ).rejects.toThrow();
    });

    // 无 activeTaskId 拦截
    SessionChatManager.resetInstance('m13_react_session_empty');
    const { result: emptyHook } = renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'm13_react_session_empty',
      }),
    );
    await act(async () => {
      await expect(
        emptyHook.current.approveHitlTool({ toolCallId: 'none' }),
      ).rejects.toThrow('No active taskId');
      await expect(
        emptyHook.current.rejectHitlTool({ toolCallId: 'none' }),
      ).rejects.toThrow('No active taskId');
      await expect(
        emptyHook.current.refreshHitlTicket({ toolCallId: 'none' }),
      ).rejects.toThrow('No active taskId');
    });
    SessionChatManager.resetInstance('m13_react_session_empty');
  });

  it('【TC-M13-REACT-006】SessionChatManager.switchSession 严禁将内存或持久化中处于 WAITING_APPROVAL / REJECTED 状态的会话强行覆写为 COMPLETED', async () => {
    const sessionWait = 'm13_switch_wait';
    const sessionRej = 'm13_switch_rej';
    SessionChatManager.resetInstance(sessionWait);
    SessionChatManager.resetInstance(sessionRej);

    // 场景 1: 内存命中 WAITING_APPROVAL -> 返回 hasActiveTask: true 且保持 WAITING_APPROVAL
    const mgrWait = SessionChatManager.getInstance(sessionWait);
    const waitTask = mgrWait.setActiveTask('aitask_wait_switch_1');
    mgrWait.syncTaskToSession(sessionWait, 'aitask_wait_switch_1');
    waitTask.tenantId = 'tnt_1';
    waitTask.memberId = 'un_1';
    waitTask.status = TaskStatus.WAITING_APPROVAL;
    waitTask.messages = [{ id: 'm1', role: 'user', content: '转办' }];

    const hitRes = await mgrWait.switchSession(sessionWait, {
      tenantId: 'tnt_1',
      memberId: 'un_1',
    });
    expect(hitRes).toEqual({ hasActiveTask: true });
    expect(waitTask.status).toBe(TaskStatus.WAITING_APPROVAL);

    // 场景 2: 服务端返回 activeTask: null，但本地任务已处于 REJECTED -> 不得篡改为 COMPLETED
    const mgrRej = SessionChatManager.getInstance(sessionRej);
    const rejTask = mgrRej.setActiveTask('aitask_rej_switch_1');
    mgrRej.syncTaskToSession(sessionRej, 'aitask_rej_switch_1');
    rejTask.tenantId = 'tnt_1';
    rejTask.memberId = 'un_1';
    rejTask.status = TaskStatus.REJECTED;
    rejTask.messages = [{ id: 'm1', role: 'user', content: '转办' }];

    const switchRejRes = await mgrRej.switchSession(sessionRej, {
      tenantId: 'tnt_1',
      memberId: 'un_1',
      forceRefresh: true,
      fetchFn: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 0, data: { messages: [], activeTask: null } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    });
    expect(switchRejRes).toEqual({ hasActiveTask: false });
    expect(rejTask.status).toBe(TaskStatus.REJECTED);

    SessionChatManager.resetInstance(sessionWait);
    SessionChatManager.resetInstance(sessionRej);
  });

  it('【TC-M13-REACT-007】9: tool_call 同步 pendingTools.args 防无效换票，且混合步批准 HITL 返回 WAITING_INPUT 后自动调度并提交客户端工具', async () => {
    const sessId = 'm13_react_mix_007';
    SessionChatManager.resetInstance(sessId);
    const manager = SessionChatManager.getInstance(sessId);

    const tid = 'aitask_m13mixreact007';
    manager.setActiveTask(tid);
    manager.syncTaskToSession(sessId, tid);

    // 验证 8: 无 args + 9: 携带真实 args 时 pendingTools.args 被同步写入，避免读到 {}
    manager.processChunk(tid, {
      seq: 1,
      type: '8:',
      payload: {
        type: 'tool_metadata',
        toolCallId: 'tc_sync_args',
        toolName: 'approval_transfer_task',
        executionMode: ExecutionMode.HITL_CONFIRM,
        requiresApproval: true,
        actionTicket: 'v1.ticket_sync',
        executor: 'server',
      },
    });
    manager.processChunk(tid, {
      seq: 2,
      type: '9:',
      payload: {
        toolCallId: 'tc_sync_args',
        toolName: 'approval_transfer_task',
        args: { taskId: 'bpm_77', targetUserId: 'un_lisi' },
      },
    });
    expect(manager.getOrCreateTaskContext(tid).pendingTools.get('tc_sync_args')?.args).toEqual({
      taskId: 'bpm_77',
      targetUserId: 'un_lisi',
    });

    // 验证混合步：批准 HITL 收到 WAITING_INPUT 后自动执行并提交待决客户端工具再 /resume
    SessionChatManager.resetInstance(sessId);
    const mgr2 = SessionChatManager.getInstance(sessId);
    const task2 = 'aitask_m13mixflow002';
    const ctx2 = mgr2.setActiveTask(task2);
    mgr2.syncTaskToSession(sessId, task2);
    ctx2.status = TaskStatus.WAITING_APPROVAL;
    ctx2.stepCount = 1;
    ctx2.isStepFinished = true;
    ctx2.pendingTools.set('tc_hitl_m', {
      toolCallId: 'tc_hitl_m',
      toolName: 'approval_transfer_task',
      args: { taskId: 'bpm_88', targetUserId: 'un_lisi' },
      executor: 'server',
      executionMode: ExecutionMode.HITL_CONFIRM,
      requiresApproval: true,
      actionTicket: 'v1.mix_tick',
      ticketExpiresAt: Date.now() + 60_000,
      stepId: 'step_1',
      status: 'WAITING_APPROVAL',
    });
    ctx2.hitlRequiredTools.add('tc_hitl_m');
    ctx2.pendingTools.set('tc_cli_m', {
      toolCallId: 'tc_cli_m',
      toolName: 'client_toast',
      args: { text: 'hello' },
      executor: 'client',
      stepId: 'step_1',
      status: 'EXECUTING',
    });
    ctx2.clientRequiredTools.add('tc_cli_m');
    ctx2.messages = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          { state: 'call', toolCallId: 'tc_hitl_m', toolName: 'approval_transfer_task', args: { taskId: 'bpm_88', targetUserId: 'un_lisi' } },
          { state: 'call', toolCallId: 'tc_cli_m', toolName: 'client_toast', args: { text: 'hello' } },
        ],
      } as any,
    ];

    const calls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      calls.push(urlStr);
      if (urlStr.endsWith('/hitl-decision')) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: task2,
              toolCallId: 'tc_hitl_m',
              decision: 'approve',
              status: TaskStatus.WAITING_INPUT,
              joined: false,
              result: { ok: true },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/client-tools')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SUCCESS, data: { joined: true, cancelled: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/resume')) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"done"\n\n'));
              c.enqueue(new TextEncoder().encode('id: 2\ndata: d:{"finishReason":"stop"}\n\n'));
              c.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const onToolCall = vi.fn().mockResolvedValue({ shown: true });
    const { result } = renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: sessId,
        onToolCall,
      }),
    );

    await act(async () => {
      // 未修改参数传入原参数对象时不触发 /hitl-ticket
      await result.current.approveHitlTool({
        toolCallId: 'tc_hitl_m',
        modifiedArgs: { taskId: 'bpm_88', targetUserId: 'un_lisi' },
      });
    });

    expect(calls.some((u) => u.endsWith('/hitl-ticket'))).toBe(false);
    expect(onToolCall).toHaveBeenCalledTimes(1);
    expect(calls.some((u) => u.endsWith('/client-tools'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/resume'))).toBe(true);

    SessionChatManager.resetInstance(sessId);
  });

  it('【TC-M13-REACT-008】挂载、switchSession 与 410 snapshot/history 恢复在混合步 WAITING_APPROVAL 下自动触发 executeClientTools，纯 HITL 则不误触发 /resume', async () => {
    // 1. 纯 HITL WAITING_APPROVAL (clientRequiredTools.size === 0) 挂载：不调用 onToolCall，也不误调用 /resume
    const pureSessId = 'm13_react_pure_wait_mount';
    SessionChatManager.resetInstance(pureSessId);
    const pureMgr = SessionChatManager.getInstance(pureSessId);
    const pureTaskId = 'aitask_m13puremount001';
    const pureCtx = pureMgr.setActiveTask(pureTaskId);
    pureMgr.syncTaskToSession(pureSessId, pureTaskId);
    pureCtx.status = TaskStatus.WAITING_APPROVAL;
    pureCtx.hitlRequiredTools.add('tc_pure_hitl');

    const pureFetchCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      pureFetchCalls.push(String(url));
      return new Response('{}', { status: 200 });
    });
    const pureOnToolCall = vi.fn().mockResolvedValue({ ok: true });
    renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: pureSessId,
        onToolCall: pureOnToolCall,
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(pureOnToolCall).not.toHaveBeenCalled();
    expect(pureFetchCalls.some((u) => u.endsWith('/resume'))).toBe(false);
    expect(pureFetchCalls.some((u) => u.endsWith('/client-tools'))).toBe(false);
    SessionChatManager.resetInstance(pureSessId);

    // 2. 混合步 WAITING_APPROVAL (clientRequiredTools.size > 0) 挂载恢复：自动执行并提交客户端工具
    const mountSessId = 'm13_react_mix_wait_mount';
    SessionChatManager.resetInstance(mountSessId);
    const mountMgr = SessionChatManager.getInstance(mountSessId);
    const mountTaskId = 'aitask_m13mixmount001';
    const mountCtx = mountMgr.setActiveTask(mountTaskId);
    mountMgr.syncTaskToSession(mountSessId, mountTaskId);
    mountCtx.status = TaskStatus.WAITING_APPROVAL;
    mountCtx.stepCount = 1;
    mountCtx.isStepFinished = true;
    mountCtx.hitlRequiredTools.add('tc_mount_hitl');
    mountCtx.clientRequiredTools.add('tc_mount_cli');
    mountCtx.pendingTools.set('tc_mount_cli', {
      toolCallId: 'tc_mount_cli',
      toolName: 'client_mount_ping',
      args: { ping: 1 },
      executor: 'client',
      stepId: 'step_1',
      status: 'EXECUTING',
    });
    mountCtx.messages = [
      {
        id: 'asst_mount_1',
        role: 'assistant',
        content: '',
        toolInvocations: [
          {
            state: 'call',
            toolCallId: 'tc_mount_cli',
            toolName: 'client_mount_ping',
            args: { ping: 1 },
          },
        ],
      } as any,
    ];

    const mountCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      mountCalls.push(String(url));
      return new Response(
        JSON.stringify({ code: ErrorCode.SUCCESS, data: { joined: false, waitingApproval: true } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const mountOnToolCall = vi.fn().mockResolvedValue({ mounted: true });
    renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: mountSessId,
        onToolCall: mountOnToolCall,
      }),
    );
    await waitFor(() => {
      expect(mountOnToolCall).toHaveBeenCalledTimes(1);
      expect(mountCalls.some((u) => u.endsWith('/client-tools'))).toBe(true);
    });
    expect(mountCalls.some((u) => u.endsWith('/resume'))).toBe(false);
    SessionChatManager.resetInstance(mountSessId);

    // 3. switchSession 切到服务端处于 WAITING_APPROVAL 且含待决客户端工具的会话：自动触发 executeClientTools
    const sessA = 'm13_react_switch_a';
    const sessB = 'm13_react_switch_b';
    SessionChatManager.resetInstance(sessA);
    SessionChatManager.resetInstance(sessB);
    const swCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      swCalls.push(urlStr);
      if (urlStr.includes(`/${sessA}/messages`)) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SUCCESS, data: { messages: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`/${sessB}/messages`)) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              messages: [],
              activeTask: {
                taskId: 'aitask_m13switchmix01',
                status: TaskStatus.WAITING_APPROVAL,
                currentStep: 1,
                messages: [
                  {
                    id: 'asst_sw_1',
                    role: 'assistant',
                    content: '',
                    toolInvocations: [
                      {
                        state: 'call',
                        toolCallId: 'tc_sw_cli',
                        toolName: 'client_sw_ping',
                        args: { ok: 1 },
                      },
                    ],
                  },
                ],
                pendingTools: [
                  {
                    toolCallId: 'tc_sw_cli',
                    toolName: 'client_sw_ping',
                    args: { ok: 1 },
                    executor: 'client',
                  },
                  {
                    toolCallId: 'tc_sw_hitl',
                    toolName: 'approval_transfer_task',
                    args: { id: 'x' },
                    executor: 'server',
                    executionMode: ExecutionMode.HITL_CONFIRM,
                    requiresApproval: true,
                    actionTicket: 'v1.sw',
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/client-tools')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SUCCESS, data: { joined: false, waitingApproval: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    const swOnToolCall = vi.fn().mockResolvedValue({ switched: true });
    const { rerender: rerenderSw } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          onToolCall: swOnToolCall,
        }),
      { initialProps: { sessionId: sessA } },
    );
    await act(async () => {
      rerenderSw({ sessionId: sessB });
    });
    await waitFor(() => {
      expect(swOnToolCall).toHaveBeenCalledTimes(1);
      expect(swCalls.some((u) => u.endsWith('/client-tools'))).toBe(true);
    });
    SessionChatManager.resetInstance(sessA);
    SessionChatManager.resetInstance(sessB);

    // 4. /resume 遇到 410 经 /history 水合为 WAITING_APPROVAL 混合步时：自动触发 executeClientTools
    const sess410 = 'm13_react_410_mix';
    SessionChatManager.resetInstance(sess410);
    const mgr410 = SessionChatManager.getInstance(sess410);
    const tid410 = 'aitask_m13hist410mix01';
    const ctx410 = mgr410.setActiveTask(tid410);
    mgr410.syncTaskToSession(sess410, tid410);
    ctx410.status = TaskStatus.RUNNING;
    ctx410.lastSeq = 1;

    const calls410: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      calls410.push(urlStr);
      if (urlStr.endsWith('/resume')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SESSION_RESUME_EXPIRED, message: 'expired' }),
          { status: 410, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`/${sess410}/messages`)) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              messages: [],
              activeTask: {
                taskId: tid410,
                status: TaskStatus.WAITING_APPROVAL,
                currentStep: 1,
                streamEpoch: 2,
                messages: [
                  {
                    id: 'asst_410_1',
                    role: 'assistant',
                    content: '',
                    toolInvocations: [
                      {
                        state: 'call',
                        toolCallId: 'tc_410_cli',
                        toolName: 'client_410_ping',
                        args: { ok: 1 },
                      },
                    ],
                  },
                ],
                pendingTools: [
                  {
                    toolCallId: 'tc_410_cli',
                    toolName: 'client_410_ping',
                    args: { ok: 1 },
                    executor: 'client',
                  },
                  {
                    toolCallId: 'tc_410_hitl',
                    toolName: 'approval_transfer_task',
                    args: { id: 'y' },
                    executor: 'server',
                    executionMode: ExecutionMode.HITL_CONFIRM,
                    requiresApproval: true,
                    actionTicket: 'v1.t410',
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/client-tools')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SUCCESS, data: { joined: false, waitingApproval: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    const onTool410 = vi.fn().mockResolvedValue({ recovered: true });
    const { result: res410 } = renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: sess410,
        onToolCall: onTool410,
      }),
    );
    await act(async () => {
      await res410.current.resume(tid410);
    });
    await waitFor(() => {
      expect(onTool410).toHaveBeenCalledTimes(1);
      expect(calls410.some((u) => u.endsWith('/client-tools'))).toBe(true);
    });
    SessionChatManager.resetInstance(sess410);

    // 5. /resume 遇到 410 且 /messages 失败降级 /snapshot 水合为 WAITING_APPROVAL 混合步时：自动触发 executeClientTools
    const sessSnap = 'm13_react_410_snap_mix';
    SessionChatManager.resetInstance(sessSnap);
    const mgrSnap = SessionChatManager.getInstance(sessSnap);
    const tidSnap = 'aitask_m13snap410mix01';
    const ctxSnap = mgrSnap.setActiveTask(tidSnap);
    mgrSnap.syncTaskToSession(sessSnap, tidSnap);
    ctxSnap.status = TaskStatus.RUNNING;
    ctxSnap.lastSeq = 1;

    const snapCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const urlStr = String(url);
      snapCalls.push(urlStr);
      if (urlStr.endsWith('/resume')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SESSION_RESUME_EXPIRED, message: 'expired' }),
          { status: 410, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`/${sessSnap}/messages`)) {
        return new Response('{}', { status: 500 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            code: ErrorCode.SUCCESS,
            data: {
              taskId: tidSnap,
              status: TaskStatus.WAITING_APPROVAL,
              currentStep: 1,
              streamEpoch: 2,
              messages: [
                {
                  id: 'asst_snap_1',
                  role: 'assistant',
                  content: '',
                  toolInvocations: [
                    {
                      state: 'call',
                      toolCallId: 'tc_snap_cli',
                      toolName: 'client_snap_ping',
                      args: { ok: 1 },
                    },
                  ],
                },
              ],
              pendingTools: [
                {
                  toolCallId: 'tc_snap_cli',
                  toolName: 'client_snap_ping',
                  args: { ok: 1 },
                  executor: 'client',
                },
                {
                  toolCallId: 'tc_snap_hitl',
                  toolName: 'approval_transfer_task',
                  args: { id: 'z' },
                  executor: 'server',
                  executionMode: ExecutionMode.HITL_CONFIRM,
                  requiresApproval: true,
                  actionTicket: 'v1.snap',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/client-tools')) {
        return new Response(
          JSON.stringify({ code: ErrorCode.SUCCESS, data: { joined: false, waitingApproval: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    const onToolSnap = vi.fn().mockResolvedValue({ snapRecovered: true });
    const { result: resSnap } = renderHook(() =>
      useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: sessSnap,
        onToolCall: onToolSnap,
      }),
    );
    await act(async () => {
      await resSnap.current.resume(tidSnap);
    });
    await waitFor(() => {
      expect(onToolSnap).toHaveBeenCalledTimes(1);
      expect(snapCalls.some((u) => u.endsWith('/client-tools'))).toBe(true);
    });
    SessionChatManager.resetInstance(sessSnap);
  });
});
