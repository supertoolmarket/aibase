import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  SessionChatManager,
  mapPersistedMessagesToUi,
} from '../../src/manager/session-chat-manager';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

describe('SessionChatManager 历史会话水合与代际隔离 (TC-REACT-001 ~ TC-REACT-003)', () => {
  beforeEach(() => {
    SessionChatManager.resetAll();
  });

  afterEach(() => {
    SessionChatManager.resetAll();
  });

  describe('【TC-REACT-001】切换历史会话时的深度水合与 UI 消息还原', () => {
    it('历史消息被完整解析为包含 parts、reasoning 与已完结工具状态的 UIMessage[]', async () => {
      const sessionId = 'aisess_001';
      const manager = SessionChatManager.getInstance(sessionId);

      const mockPersistedMessages = [
        {
          id: 'aimsg_01',
          sessionId,
          tenantId: 'tnt_demo',
          role: 'user',
          content: '请帮我查询差旅审批',
          parts: [{ type: 'text', text: '请帮我查询差旅审批' }],
          createdAt: '2026-11-15T10:00:00.000Z',
        },
        {
          id: 'aimsg_02',
          sessionId,
          tenantId: 'tnt_demo',
          role: 'assistant',
          content: '正在查询...',
          parts: [
            { type: 'reasoning', reasoning: '用户想要查询差旅审批情况' },
            {
              type: 'tool-invocation',
              toolInvocation: {
                toolCallId: 'call_query_1',
                toolName: 'approval_query',
                args: { type: 'travel' },
                state: 'result',
                result: { count: 3 },
              },
            },
            { type: 'text', text: '您当前有 3 笔差旅待办。' },
          ],
          createdAt: '2026-11-15T10:00:05.000Z',
        },
      ];

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: 'SUCCESS',
          data: {
            messages: mockPersistedMessages,
            activeTask: null,
          },
        }),
      });

      await manager.switchSession(sessionId, {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        fetchFn: fetchMock as any,
      });

      const messages = manager.getMessages();
      expect(messages).toHaveLength(2);

      // 第一条用户消息
      expect(messages[0].id).toBe('aimsg_01');
      expect(messages[0].content).toBe('请帮我查询差旅审批');

      // 第二条助手消息
      const asst = messages[1];
      expect(asst.id).toBe('aimsg_02');
      expect(asst.parts).toHaveLength(3);
      expect(asst.parts[0]).toEqual({
        type: 'reasoning',
        reasoning: '用户想要查询差旅审批情况',
      });
      expect(asst.parts[1].toolInvocation.state).toBe('result');
      expect(asst.parts[1].toolInvocation.result).toEqual({ count: 3 });
      expect(asst.toolInvocations).toBeDefined();
      expect(asst.toolInvocations[0].toolCallId).toBe('call_query_1');
      expect(manager.activeTask?.status).toBe(TaskStatus.COMPLETED);
    });
  });

  describe('【TC-REACT-002】活动任务 (Active Task) 接管与待决客户端工具集合重建', () => {
    it('当会话存在未完成任务时，完整接管 activeTask、未决工具及 stepCount', async () => {
      const sessionId = 'aisess_002';
      const manager = SessionChatManager.getInstance(sessionId);

      const mockActiveTask = {
        taskId: 'task_running_1',
        status: TaskStatus.WAITING_INPUT,
        stepCount: 2,
        pendingTools: [
          {
            toolCallId: 'tool_nav_1',
            toolName: 'navigate_table',
            args: { target: 'travel_table' },
            executor: 'client',
            stepId: 'step_2',
          },
          {
            toolCallId: 'tool_confirm_1',
            toolName: 'confirm_action',
            args: { prompt: '确认提交审批吗？' },
            executor: 'client',
            stepId: 'step_2',
          },
        ],
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: 'SUCCESS',
          data: {
            messages: [],
            activeTask: mockActiveTask,
          },
        }),
      });

      await manager.switchSession(sessionId, {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        fetchFn: fetchMock as any,
      });

      const activeTask = manager.activeTask;
      expect(activeTask).not.toBeNull();
      expect(activeTask?.taskId).toBe('task_running_1');
      expect(activeTask?.status).toBe(TaskStatus.WAITING_INPUT);
      expect(activeTask?.stepCount).toBe(2);

      // 验证待执行工具集合完整重建
      expect(activeTask?.pendingTools.size).toBe(2);
      expect(activeTask?.pendingTools.get('tool_nav_1')?.toolName).toBe('navigate_table');
      expect(activeTask?.clientRequiredTools.has('tool_nav_1')).toBe(true);
      expect(activeTask?.clientRequiredTools.has('tool_confirm_1')).toBe(true);
    });
  });

  describe('【TC-REACT-003】快速切换会话的 RequestToken 代际丢弃与防串台', () => {
    it('快速连续切换会话时，旧请求被 AbortController 中止，迟到响应被物理丢弃', async () => {
      const manager = SessionChatManager.getInstance('manager_token_test');

      let abortSignalA: AbortSignal | undefined;

      const fetchMock = vi.fn().mockImplementation((url: string, init: any) => {
        if (url.includes('session_A')) {
          abortSignalA = init.signal;
          // 模拟延迟 200ms 返回
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                ok: true,
                json: async () => ({
                  code: 'SUCCESS',
                  data: {
                    messages: [
                      {
                        id: 'msg_A',
                        role: 'assistant',
                        content: 'Session A content',
                      },
                    ],
                  },
                }),
              });
            }, 200);
          });
        }
        if (url.includes('session_B')) {
          // 会话 B 延迟 50ms 返回
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                ok: true,
                json: async () => ({
                  code: 'SUCCESS',
                  data: {
                    messages: [
                      {
                        id: 'msg_B',
                        role: 'assistant',
                        content: 'Session B content',
                      },
                    ],
                  },
                }),
              });
            }, 50);
          });
        }
        return Promise.reject(new Error('Unknown url'));
      });

      // 1. 用户切换至会话 A
      const promiseA = manager.switchSession('session_A', {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        fetchFn: fetchMock as any,
      });

      // 2. 紧接着在 30ms 时用户切换至会话 B
      await new Promise((r) => setTimeout(r, 30));
      const promiseB = manager.switchSession('session_B', {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        fetchFn: fetchMock as any,
      });

      // 断言请求 A 的 AbortSignal 立即收到中止
      expect(abortSignalA?.aborted).toBe(true);

      // 等待两个 Promise 完成
      await Promise.all([promiseA, promiseB]);

      // 等待请求 A 的 200ms 定时器触发并完成检查
      await new Promise((r) => setTimeout(r, 220));

      // 验证当前会话最终是 session_B 的内容，绝不被 session_A 覆盖
      expect(manager.activeTaskId).toBe('session_B');
      const finalMessages = manager.getMessages();
      expect(finalMessages).toHaveLength(1);
      expect(finalMessages[0].content).toBe('Session B content');
    });

    it('switchSession 异常分支与工具结果辅助方法覆盖', async () => {
      const manager = SessionChatManager.getInstance('manager_branch_test');

      // 1. fetch 失败场景 (静默保护不抛错)
      const failFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
      });
      await manager.switchSession('sess_fail', {
        tenantId: 'tnt',
        memberId: 'm',
        fetchFn: failFetch as any,
      });
      expect(manager.activeTaskId).not.toBe('sess_fail');

      // 2. needsCancelCompensation & handleCreateTimeout
      const task = manager.getOrCreateTaskContext('task_cov_1');
      expect(manager.needsCancelCompensation('non_existent')).toBe(false);
      expect(manager.needsCancelCompensation('task_cov_1')).toBe(false);
      task.isExplicitlyStopped = true;
      task.isCancelAcknowledged = false;
      expect(manager.needsCancelCompensation('task_cov_1')).toBe(true);

      manager.handleCreateTimeout('non_existent');
      manager.handleCreateTimeout('task_cov_1');
      expect(task.recoveryError).toBe('TIMEOUT_UNKNOWN');

      // 3. processChunk 'a:' 兜底查找 assistant message 分支与 client_/ui_ 推断
      const task2 = manager.getOrCreateTaskContext('task_cov_2');
      const asstMsg = (manager as any).getOrCreateAssistantMessage(task2);
      asstMsg.toolInvocations = [
        {
          toolCallId: 'call_ui_1',
          toolName: 'ui_select',
          state: 'call',
        },
        {
          toolCallId: 'call_server_1',
          toolName: 'db_query',
          state: 'call',
        },
      ];
      asstMsg.parts = [
        {
          type: 'tool-invocation',
          toolInvocation: asstMsg.toolInvocations[0],
        },
      ];

      manager.processChunk('task_cov_2', {
        seq: 1,
        type: 'a:',
        payload: { toolCallId: 'call_ui_1', result: { ok: true } },
      });
      expect(asstMsg.toolInvocations[0].state).toBe('result');
      expect(asstMsg.toolInvocations[0].executor).toBe('client');

      manager.processChunk('task_cov_2', {
        seq: 2,
        type: 'a:',
        payload: { toolCallId: 'call_server_1', result: { ok: true } },
      });
      expect(asstMsg.toolInvocations[1].state).toBe('result');
      expect(asstMsg.toolInvocations[1].executor).toBe('server');

      // 4. hydrateSnapshot 失败状态与回调
      manager.setActiveTask('task_cov_2');
      const onFinish = vi.fn();
      const onError = vi.fn();
      task2.onFinishCallbacks.add(onFinish);
      task2.onErrorCallbacks.add(onError);

      manager.hydrateSnapshot({
        taskId: 'task_cov_2',
        status: TaskStatus.FAILED,
        messages: [],
        stepCount: 1,
        snapshotSeq: 5,
        epochId: 1,
        isStepFinished: true,
        error: { code: '10024', message: 'Session resume expired' },
      } as any);
      expect(onError).toHaveBeenCalled();

      // 5. processChunk 'f:' 空 assistant 消息重命名 id 与 'a:' 缺失 invocation 分支 (467, 630-632)
      const task4 = manager.getOrCreateTaskContext('task_cov_4');
      // 创建一条空白 assistant 消息
      task4.messages = [
        {
          id: 'temp_asst_id',
          role: 'assistant',
          content: '',
          reasoning: '',
          parts: [],
          toolInvocations: [],
        },
      ];
      // f: 分块带 messageId
      manager.processChunk('task_cov_4', {
        seq: 1,
        type: 'f:',
        payload: { messageId: 'new_asst_id' },
      });
      expect(task4.messages[0].id).toBe('new_asst_id');

      // a: 分块但是消息中没有对应的 toolCallId (触发 !invocation 保护分支)
      manager.processChunk('task_cov_4', {
        seq: 2,
        type: 'a:',
        payload: { toolCallId: 'missing_tool_call_id', result: { ok: true } },
      });

      // 6. switchSession 携带自定义 headers 与失败响应分支
      const failHeadersId = 'sess_fail_headers';
      const fetchWithHeaders = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
      });
      const onErrorSession = vi.fn();
      const taskFail = manager.getOrCreateTaskContext(failHeadersId);
      taskFail.onErrorCallbacks.add(onErrorSession);

      await manager.switchSession(failHeadersId, {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        headers: { Authorization: 'Bearer test-token' },
        fetchFn: fetchWithHeaders as any,
      });
      expect(fetchWithHeaders).toHaveBeenCalledWith(
        expect.stringContaining(failHeadersId),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer test-token',
            'x-tenant-id': 'tnt_demo',
          }),
        })
      );
      expect(onErrorSession).toHaveBeenCalled();

      // 7. switchSession 缓存身份校验：相同身份命中缓存，不同身份重新请求
      const sessCacheId = 'sess_cache_1';
      const cachedTask = manager.getOrCreateTaskContext(sessCacheId);
      cachedTask.tenantId = 'tnt_1';
      cachedTask.memberId = 'user_1';
      cachedTask.messages = [{ role: 'user', content: 'cached' }];

      const fetchCached = vi.fn();
      await manager.switchSession(sessCacheId, {
        tenantId: 'tnt_1',
        memberId: 'user_1',
        fetchFn: fetchCached as any,
      });
      expect(fetchCached).not.toHaveBeenCalled();

      // 不同用户则不命中缓存，发起网络请求
      const fetchNewUser = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ messages: [] }),
      });
      await manager.switchSession(sessCacheId, {
        tenantId: 'tnt_1',
        memberId: 'user_2',
        fetchFn: fetchNewUser as any,
      });
      expect(fetchNewUser).toHaveBeenCalled();

      // 8. 会话到最新任务映射及跨会话切回保留最新问答 (Finding 2)
      const sessA = 'sess_keep_history_A';
      const sessB = 'sess_keep_history_B';
      const taskUuidA = 'task_uuid_qa_01';

      // 模拟会话 A 初始水合
      const fetchInitA = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg_1', role: 'user', content: 'hello' }],
        }),
      });
      await manager.switchSession(sessA, {
        tenantId: 'tnt_1',
        memberId: 'user_1',
        fetchFn: fetchInitA as any,
      });

      // 在会话 A 中产生新问答 (以独立 UUID 任务记录)
      const taskA = manager.setActiveTask(taskUuidA);
      taskA.tenantId = 'tnt_1';
      taskA.memberId = 'user_1';
      taskA.status = TaskStatus.COMPLETED;
      taskA.messages = [
        { id: 'msg_1', role: 'user', content: 'hello' },
        { id: 'msg_2', role: 'assistant', content: 'hi there' },
      ];
      manager.syncTaskToSession(sessA, taskUuidA);

      // 切到会话 B
      const fetchB = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg_b', role: 'user', content: 'in B' }],
        }),
      });
      await manager.switchSession(sessB, {
        tenantId: 'tnt_1',
        memberId: 'user_1',
        fetchFn: fetchB as any,
      });
      expect(manager.activeTaskId).toBe(sessB);

      // 切回会话 A：核验命中了最新任务上下文 taskUuidA，新问答完整保留不丢失
      await manager.switchSession(sessA, {
        tenantId: 'tnt_1',
        memberId: 'user_1',
      });
      expect(manager.activeTaskId).toBe(taskUuidA);
      expect(manager.getMessages().length).toBe(2);
      expect(manager.getMessages()[1].content).toBe('hi there');
    });
  });
});
