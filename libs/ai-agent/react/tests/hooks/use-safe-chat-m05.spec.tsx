import React, { useEffect, useState } from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { definePageAction } from '@supertoolmarket/ai-agent-core';
import {
  useSafeChat,
  AiViewportProvider,
  AiI18nProvider,
  SessionChatManager,
  useRegisterPageActions,
  useAiViewportContext,
} from '../../src';

describe('UT-REACT-03: useSafeChat Viewport & i18n Integration', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    SessionChatManager.resetAll();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    SessionChatManager.resetAll();
  });

  it('should auto-inject viewport, locale into request body and Accept-Language into headers', async () => {
    let capturedRequest = null as { url: string; headers: Record<string, string>; body: any } | null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/chat')) {
        capturedRequest = {
          url: urlStr,
          headers: init?.headers || {},
          body: init?.body ? JSON.parse(init.body) : null,
        };
      }

      // 返回一个已安全关闭的空流避免长连接挂起
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }
      );
    });

    function TestApp() {
      const { sendMessage, viewport, locale } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_m05_session',
      });

      useEffect(() => {
        sendMessage('请假审批怎么走？');
      }, []);

      return (
        <div>
          <div data-testid="hook-locale">{locale}</div>
          <div data-testid="hook-path">{viewport?.pathname}</div>
        </div>
      );
    }

    render(
      <AiI18nProvider locale="en-US">
        <AiViewportProvider
          location={{ pathname: '/approval/leave', search: '?taskId=555&token=evil' }}
          pageTitle="Leave Request"
        >
          <TestApp />
        </AiViewportProvider>
      </AiI18nProvider>
    );

    await waitFor(() => {
      expect(capturedRequest).not.toBeNull();
    });

    // 1. 验证请求头贯通 Accept-Language
    expect(capturedRequest?.headers['Accept-Language']).toBe('en-US');

    // 2. 验证 Body 自动注入脱敏后的 Viewport 与归一化的 Locale
    expect(capturedRequest?.body.locale).toBe('en-US');
    expect(capturedRequest?.body.viewport).toBeDefined();
    expect(capturedRequest?.body.viewport.pathname).toBe('/approval/leave');
    expect(capturedRequest?.body.viewport.search).toBe('?taskId=555'); // token 已被清洗过滤
    expect(capturedRequest?.body.viewport.title).toBe('Leave Request');
  });

  it('should preserve custom allowed query keys when configured in provider or options', async () => {
    let capturedRequest = null as { url: string; headers: Record<string, string>; body: any } | null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/chat')) {
        capturedRequest = {
          url: urlStr,
          headers: init?.headers || {},
          body: init?.body ? JSON.parse(init.body) : null,
        };
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }
      );
    });

    function CustomApp() {
      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_m05_custom',
        viewportOptions: {
          allowedQueryKeys: ['taskId', 'customBizParam'],
        },
      });

      useEffect(() => {
        sendMessage('测试自定义白名单');
      }, []);

      return <div>Custom</div>;
    }

    render(
      <AiViewportProvider
        location={{ pathname: '/approval/todo', search: '?taskId=999&customBizParam=hello&bad=evil' }}
        options={{ allowedQueryKeys: ['taskId', 'customBizParam'] }}
      >
        <CustomApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(capturedRequest).not.toBeNull();
    });

    expect(capturedRequest?.body.viewport.search).toContain('customBizParam=hello');
    expect(capturedRequest?.body.viewport.search).not.toContain('bad=evil');
    expect(capturedRequest?.body.viewportOptions?.allowedQueryKeys).toContain('customBizParam');
  });

  it('自动将视口活动 Page Actions 序列化为 tools 注入请求体', async () => {
    let capturedBody: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      if (String(url).endsWith('/chat')) {
        capturedBody = init?.body ? JSON.parse(init.body) : null;
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function PageWithActions() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_filter_todo',
          label: '筛选待办',
          description: '按分类筛选',
          parameters: z.object({ category: z.string().describe('分类') }),
          execute: () => ({ success: true }),
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_m05_tools',
      });

      useEffect(() => {
        sendMessage('请帮我把采购类的过滤出来');
      }, []);

      return <div>Page With Action</div>;
    }

    render(
      <AiViewportProvider>
        <PageWithActions />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(capturedBody).not.toBeNull();
    });

    expect(capturedBody.tools).toBeDefined();
    expect(capturedBody.tools.ui_filter_todo).toBeDefined();
    expect(capturedBody.tools.ui_filter_todo.description).toBe('按分类筛选');
    expect(capturedBody.tools.ui_filter_todo.parameters.type).toBe('object');
    expect(capturedBody.tools.ui_filter_todo.parameters.properties.category.type).toBe('string');
  });

  it('当执行已注销或离开的 ui_ 视口动作时，精准回传 PAGE_ACTION_UNMOUNTED 且 retryable 为 false', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // 返回带有 ui_filter_todo 调用的 SSE 流 (包含元数据声明、调用帧与工具调用步骤封口帧)
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_ui_1","toolName":"ui_filter_todo","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_ui_1","toolName":"ui_filter_todo","args":{"category":"purchase"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function AppWithoutAction() {
      // 当前视口中没有任何注册的 ui_ 动作（例如页面已跳转或组件卸载）
      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_unmounted_action_session',
      });

      useEffect(() => {
        sendMessage('执行未挂载的视口动作');
      }, []);

      return <div>No Actions</div>;
    }

    render(
      <AiViewportProvider>
        <AppWithoutAction />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toBeDefined();
    expect(clientToolsPayload.clientResults.length).toBe(1);
    const item = clientToolsPayload.clientResults[0];
    expect(item.toolCallId).toBe('tc_ui_1');
    expect(item.isError).toBe(true);
    expect(item.errorCode).toBe(4001);
    expect(item.errorMessage).toContain('PAGE_ACTION_UNMOUNTED');
    expect(item.retryable).toBe(false);
    expect(item.result?.error).toBe('PAGE_ACTION_UNMOUNTED');
  });

  it('租户切换时触发显式取消并自增 epochId', async () => {
    let cancelCalled = false;
    let cancelTaskId: string | null = null;
    let cancelHeaders: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/cancel')) {
        cancelCalled = true;
        const b = init?.body ? JSON.parse(init.body) : {};
        cancelTaskId = b.taskId;
        cancelHeaders = init?.headers;
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            // 保持流处于 RUNNING 状态
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"hello"\n\n'));
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function TenantSwitcherHost() {
      const [tenantId, setTenantId] = useState('tenant-001');
      const { epochId } = useAiViewportContext();
      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_tenant_switch_session',
        tenantId,
      });

      return (
        <div>
          <div data-testid="epoch-id">{epochId}</div>
          <button
            type="button"
            data-testid="send-msg-btn"
            onClick={() => sendMessage('保持运行中')}
          >
            Send
          </button>
          <button
            type="button"
            data-testid="switch-tenant-btn"
            onClick={() => setTenantId('tenant-002')}
          >
            Switch Tenant
          </button>
        </div>
      );
    }

    render(
      <AiViewportProvider>
        <TenantSwitcherHost />
      </AiViewportProvider>
    );

    expect(screen.getByTestId('epoch-id').textContent).toBe('1');

    // 触发提问
    fireEvent.click(screen.getByTestId('send-msg-btn'));

    // 切换租户
    fireEvent.click(screen.getByTestId('switch-tenant-btn'));

    await waitFor(() => {
      expect(cancelCalled).toBe(true);
    });

    expect(cancelTaskId).toBeDefined();
    expect(cancelHeaders['x-tenant-id']).toBe('tenant-001');
    expect(screen.getByTestId('epoch-id').textContent).toBe('2');
  });

  it('普通动作业务失败保留原始 retryable，不强行设置为 false', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_ui_fail","toolName":"ui_retry_action","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_ui_fail","toolName":"ui_retry_action","args":{}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function AppWithFailingAction() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_retry_action',
          label: '可能重试的动作',
          description: '测试瞬态失败',
          parameters: z.object({}),
          execute: async () => {
            return {
              success: false,
              isError: true,
              errorMessage: 'NETWORK_TIMEOUT',
              retryable: true,
            };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_retry_action_session',
      });

      useEffect(() => {
        sendMessage('执行可重试动作');
      }, []);

      return <div>Action With Retryable</div>;
    }

    render(
      <AiViewportProvider>
        <AppWithFailingAction />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    const item = clientToolsPayload.clientResults[0];
    expect(item.toolCallId).toBe('tc_ui_fail');
    expect(item.isError).toBe(true);
    expect(item.retryable).toBe(true);
  });

  it('动作异步执行期间若 epochId 发生跃迁，结果安全作废并返回不可重试失效', async () => {
    let clientToolsPayload: any = null;
    let triggerEpochBump: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_ui_stale","toolName":"ui_slow_action","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_ui_stale","toolName":"ui_slow_action","args":{}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function AppWithSlowAction() {
      const { bumpEpoch } = useAiViewportContext();
      triggerEpochBump = bumpEpoch;

      useRegisterPageActions([
        definePageAction({
          name: 'ui_slow_action',
          label: '慢速动作',
          description: '测试执行中 epoch 跃迁',
          parameters: z.object({}),
          execute: async () => {
            // 模拟异步操作期间，路由或代际发生变化
            triggerEpochBump();
            await new Promise((r) => setTimeout(r, 50));
            return { success: true, message: 'done' };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_slow_action_session',
      });

      useEffect(() => {
        sendMessage('执行慢动作');
      }, []);

      return <div>Slow Action App</div>;
    }

    render(
      <AiViewportProvider>
        <AppWithSlowAction />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    const item = clientToolsPayload.clientResults[0];
    expect(item.toolCallId).toBe('tc_ui_stale');
    expect(item.isError).toBe(true);
    expect(item.errorCode).toBe(4001);
    expect(item.errorMessage).toContain('PAGE_ACTION_UNMOUNTED');
    expect(item.retryable).toBe(false);
  });

  it('若任务启动时的 epoch 与当前视口 epoch 不一致，工具执行前直接拦截并返回不可重试失效', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_stale_before","toolName":"ui_some_action","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_stale_before","toolName":"ui_some_action","args":{"a":1}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function StaleBeforeApp() {
      const { bumpEpoch } = useAiViewportContext();
      useRegisterPageActions([
        definePageAction({
          name: 'ui_some_action',
          label: '普通动作',
          description: '测试执行前过期',
          parameters: z.object({ a: z.number() }),
          execute: () => ({ success: true }),
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_stale_before_session',
      });

      useEffect(() => {
        // 先发送消息绑定当前 epoch
        sendMessage('测试');
        // 立即跃迁视口 epoch，使得后续流到达时 task.epochId 与 currentEpoch 不匹配
        bumpEpoch();
      }, []);

      return <div>Stale Before App</div>;
    }

    render(
      <AiViewportProvider>
        <StaleBeforeApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    const item = clientToolsPayload.clientResults[0];
    expect(item.toolCallId).toBe('tc_stale_before');
    expect(item.isError).toBe(true);
    expect(item.errorCode).toBe(4001);
    expect(item.errorMessage).toContain('PAGE_ACTION_UNMOUNTED: 视口环境已变更 (epoch 不匹配)');
    expect(item.retryable).toBe(false);
  });

  it('支持字符串化入参解析与返回 undefined 的受控动作归一化', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_str_args","toolName":"ui_void_action","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_str_args","toolName":"ui_void_action","args":"{\\"count\\":42}"}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    let receivedArgs: any = null;

    function VoidActionApp() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_void_action',
          label: '无返回值动作',
          description: '返回 undefined',
          parameters: z.object({ count: z.number() }),
          execute: (args) => {
            receivedArgs = args;
            return undefined as any;
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_void_action_session',
      });

      useEffect(() => {
        sendMessage('测试无返回值与字符串参数');
      }, []);

      return <div>Void Action App</div>;
    }

    render(
      <AiViewportProvider>
        <VoidActionApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(receivedArgs).toEqual({ count: 42 });
    const item = clientToolsPayload.clientResults[0];
    expect(item.toolCallId).toBe('tc_str_args');
    expect(item.isError).toBe(false);
    expect(item.result).toBeNull();
  });

  it('动作抛出异常带 retryable 属性时予以保留，onToolCall 返回错误元数据透传', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_err_1","toolName":"ui_throw_action","executor":"client"},{"type":"tool_metadata","toolCallId":"tc_err_2","toolName":"non_ui_custom","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_err_1","toolName":"ui_throw_action","args":"invalid json{"}\n',
        'id: 3\n',
        'data: 9:{"toolCallId":"tc_err_2","toolName":"non_ui_custom","args":{}}\n',
        'id: 4\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function ThrowActionApp() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_throw_action',
          label: '异常动作',
          description: '抛出异常带 retryable',
          parameters: z.object({}),
          execute: () => {
            const err: any = new Error('CUSTOM_RETRYABLE_ERROR');
            err.retryable = true;
            throw err;
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_throw_action_session',
        onToolCall: async ({ toolName }) => {
          if (toolName === 'non_ui_custom') {
            return {
              success: false,
              errorCode: 5002,
              errorMessage: 'EXTERNAL_SERVICE_BUSY',
              retryable: true,
            };
          }
        },
      });

      useEffect(() => {
        sendMessage('测试异常与外部工具错误元数据');
      }, []);

      return <div>Throw Action App</div>;
    }

    render(
      <AiViewportProvider>
        <ThrowActionApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults.length).toBe(2);
    const item1 = clientToolsPayload.clientResults[0];
    expect(item1.toolCallId).toBe('tc_err_1');
    expect(item1.isError).toBe(true);
    expect(item1.errorMessage).toContain('CUSTOM_RETRYABLE_ERROR');
    expect(item1.retryable).toBe(true);

    const item2 = clientToolsPayload.clientResults[1];
    expect(item2.toolCallId).toBe('tc_err_2');
    expect(item2.isError).toBe(true);
    expect(item2.errorCode).toBe(5002);
    expect(item2.errorMessage).toBe('EXTERNAL_SERVICE_BUSY');
    expect(item2.retryable).toBe(true);
  });

  it('租户切换时若无 lastActiveTask 快照但存在 activeTaskId 时通过兜底路径发出 cancel 请求', async () => {
    let cancelCalled = false;
    let cancelTaskId: string | null = null;
    let cancelHeaders: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/cancel')) {
        cancelCalled = true;
        const b = init?.body ? JSON.parse(init.body) : {};
        cancelTaskId = b.taskId;
        cancelHeaders = init?.headers;
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"hello"\n\n'));
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function FallbackCancelHost() {
      const [tenantId, setTenantId] = useState('tenant-A');
      const { sendMessage, taskId: activeTaskId } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_fallback_cancel_session',
        tenantId,
      });

      return (
        <div>
          <div data-testid="active-task-id">{activeTaskId || 'none'}</div>
          <button
            type="button"
            data-testid="send-btn"
            onClick={() => {
              sendMessage('启动任务');
              const mgr = SessionChatManager.getInstance('test_fallback_cancel_session');
              const ctx = mgr.activeTask;
              if (ctx) {
                ctx.tenantId = 'tenant-other';
              }
            }}
          >
            Start
          </button>
          <button
            type="button"
            data-testid="switch-btn"
            onClick={() => setTenantId('tenant-B')}
          >
            Switch
          </button>
        </div>
      );
    }

    render(
      <AiViewportProvider>
        <FallbackCancelHost />
      </AiViewportProvider>
    );

    fireEvent.click(screen.getByTestId('send-btn'));
    fireEvent.click(screen.getByTestId('switch-btn'));

    await waitFor(() => {
      expect(cancelCalled).toBe(true);
    });
    expect(cancelTaskId).toBeDefined();
    expect(cancelHeaders['x-tenant-id']).toBe('tenant-A');
  });

  it('Plan 06 闸口二：当执行当前状态不可用的视口动作时拦截并返回 4005 且 retryable 为 false', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_unavail","toolName":"ui_filter_todo","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_unavail","toolName":"ui_filter_todo","args":{}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function UnavailableActionApp() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_filter_todo',
          label: '筛选待办',
          description: '筛选待办',
          parameters: z.object({}),
          available: () => false, // 模拟当前页签下不可用
          execute: async () => ({ success: true }),
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_unavail_session',
      });

      useEffect(() => {
        sendMessage('测试不可用动作');
      }, []);

      return <div>Unavailable Test</div>;
    }

    render(
      <AiViewportProvider>
        <UnavailableActionApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toHaveLength(1);
    const res = clientToolsPayload.clientResults[0];
    expect(res.toolCallId).toBe('tc_nav_unavail');
    expect(res.isError).toBe(true);
    expect(res.errorCode).toBe(4005);
    expect(res.errorMessage).toContain('ACTION_UNAVAILABLE_IN_CURRENT_STATE');
    expect(res.retryable).toBe(false);
  });

  it('Plan 06 受控代际跃迁：ui_navigate 触发受控跃迁，安全放行并原子更新 task.epochId', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_1","toolName":"ui_navigate","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_1","toolName":"ui_navigate","args":{"route":"/approval/todo"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function NavigateApp() {
      const { bumpEpoch } = useAiViewportContext();

      useRegisterPageActions([
        definePageAction({
          name: 'ui_navigate',
          label: '页面导航',
          description: '导航',
          parameters: z.object({ route: z.string() }),
          execute: async ({ route }) => {
            // 模拟路由变化及代际自增
            window.history.pushState({}, '', route);
            bumpEpoch();
            await new Promise((r) => setTimeout(r, 60));
            return {
              success: true,
              navigated: true,
              currentRoute: route,
              epoch: 2,
              activeToolsSnapshot: [{ name: 'ui_filter_todo', description: '筛选', parameters: {} }],
            };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_nav_session',
      });

      useEffect(() => {
        sendMessage('请导航到待办');
      }, []);

      return <div>Navigate Test</div>;
    }

    render(
      <AiViewportProvider location={{ pathname: '/' }}>
        <NavigateApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toHaveLength(1);
    const res = clientToolsPayload.clientResults[0];
    expect(res.toolCallId).toBe('tc_nav_1');
    expect(res.isError).toBe(false);
    expect(res.result.navigated).toBe(true);
    expect(res.result.activeToolsSnapshot).toBeDefined();
    expect(res.result.activeToolsSnapshot[0].name).toBe('ui_filter_todo');

    // 验证 SessionChatManager 中任务代际同步更新至新代际 2
    const mgr = SessionChatManager.getInstance('test_nav_session');
    const task = mgr.activeTask;
    expect(task?.epochId).toBe(2);
  });

  it('Plan 06 受控代际跃迁：popstate 事件立即撤销受控放行许可', async () => {
    let clientToolsPayload: any = null;
    window.history.pushState({}, '', '/'); // 重置初始浏览器地址

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_popstate","toolName":"ui_navigate","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_popstate","toolName":"ui_navigate","args":{"route":"/approval/todo"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function PopstateApp() {
      const { bumpEpoch } = useAiViewportContext();

      useRegisterPageActions([
        definePageAction({
          name: 'ui_navigate',
          label: '页面导航',
          description: '导航',
          parameters: z.object({ route: z.string() }),
          execute: async ({ route }) => {
            // 真实切换浏览器路径至目标路由，满足目标路由匹配条件
            window.history.pushState({}, '', route);
            // 在动作执行在途期间，人为触发 popstate 外部回退事件
            window.dispatchEvent(new PopStateEvent('popstate'));
            bumpEpoch();
            await new Promise((r) => setTimeout(r, 60));
            return {
              success: true,
              navigated: true,
              currentRoute: route,
              epoch: 2,
            };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_popstate_session',
      });

      useEffect(() => {
        sendMessage('请导航并触发 popstate');
      }, []);

      return <div>Popstate Test</div>;
    }

    render(
      <AiViewportProvider location={{ pathname: '/' }}>
        <PopstateApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toHaveLength(1);
    const res = clientToolsPayload.clientResults[0];
    expect(res.toolCallId).toBe('tc_nav_popstate');
    // 因 popstate 撤销了许可，即便当前浏览器路径与目标路由一致，代际跃迁仍被拦截并返回 PAGE_ACTION_UNMOUNTED
    expect(res.isError).toBe(true);
    expect(res.errorCode).toBe(4001);
    expect(res.errorMessage).toContain('PAGE_ACTION_UNMOUNTED');
  });

  it('Plan 06 受控代际跃迁：非授权 history.pushState 立即撤销受控放行许可', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_unauth_push","toolName":"ui_navigate","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_unauth_push","toolName":"ui_navigate","args":{"route":"/approval/todo"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function UnauthPushApp() {
      const { bumpEpoch } = useAiViewportContext();

      useRegisterPageActions([
        definePageAction({
          name: 'ui_navigate',
          label: '页面导航',
          description: '导航',
          parameters: z.object({ route: z.string() }),
          execute: async () => {
            // 在导航过程中，外部发生非授权的 pushState（如用户点击侧边栏菜单跳转到其他路由）
            window.history.pushState({}, '', '/unauthorized/route');
            bumpEpoch();
            await new Promise((r) => setTimeout(r, 60));
            return {
              success: true,
              navigated: true,
              currentRoute: '/approval/todo',
              epoch: 2,
            };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_unauth_push_session',
      });

      useEffect(() => {
        sendMessage('请导航');
      }, []);

      return <div>Unauth Push Test</div>;
    }

    render(
      <AiViewportProvider location={{ pathname: '/' }}>
        <UnauthPushApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toHaveLength(1);
    const res = clientToolsPayload.clientResults[0];
    expect(res.toolCallId).toBe('tc_nav_unauth_push');
    expect(res.isError).toBe(true);
    expect(res.errorCode).toBe(4001);
    expect(res.errorMessage).toContain('PAGE_ACTION_UNMOUNTED');
  });

  it('Plan 06 受控代际跃迁：history.replaceState 拦截非目标路由变更并撤销放行', async () => {
    let clientToolsPayload: any = null;

    global.fetch = vi.fn().mockImplementation(async (url: string, init: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/client-tools')) {
        clientToolsPayload = init?.body ? JSON.parse(init.body) : null;
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { joined: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const sseStream = [
        'id: 1\n',
        'data: 8:[{"type":"tool_metadata","toolCallId":"tc_nav_replace","toolName":"ui_navigate","executor":"client"}]\n',
        'id: 2\n',
        'data: 9:{"toolCallId":"tc_nav_replace","toolName":"ui_navigate","args":{"route":"/approval/todo"}}\n',
        'id: 3\n',
        'data: d:{"finishReason":"tool-calls"}\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sseStream));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    });

    function ReplaceStateApp() {
      const { bumpEpoch } = useAiViewportContext();

      useRegisterPageActions([
        definePageAction({
          name: 'ui_navigate',
          label: '页面导航',
          description: '导航',
          parameters: z.object({ route: z.string() }),
          execute: async () => {
            // 外部 replaceState 触发非授权跳转
            window.history.replaceState({}, '', '/other-path');
            bumpEpoch();
            await new Promise((r) => setTimeout(r, 60));
            return {
              success: true,
              navigated: true,
              currentRoute: '/approval/todo',
              epoch: 2,
            };
          },
        }),
      ]);

      const { sendMessage } = useSafeChat({
        api: '/api/ai-agent/chat',
        sessionId: 'test_replace_session',
      });

      useEffect(() => {
        sendMessage('请导航');
      }, []);

      return <div>Replace State Test</div>;
    }

    render(
      <AiViewportProvider location={{ pathname: '/' }}>
        <ReplaceStateApp />
      </AiViewportProvider>
    );

    await waitFor(() => {
      expect(clientToolsPayload).not.toBeNull();
    });

    expect(clientToolsPayload.clientResults).toHaveLength(1);
    const res = clientToolsPayload.clientResults[0];
    expect(res.toolCallId).toBe('tc_nav_replace');
    expect(res.isError).toBe(true);
    expect(res.errorCode).toBe(4001);
  });
});
