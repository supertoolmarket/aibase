import { describe, it, expect, vi } from 'vitest';
import { createSafeChatFetch, resolveSubpath } from '../../src/utils/safe-chat-fetch';

describe('createSafeChatFetch', () => {
  it('should inject required x-agent-task-id and timestamp headers if not present', async () => {
    let capturedHeaders: Headers | undefined;
    const mockBaseFetch = vi.fn(async (input: any, init: any) => {
      capturedHeaders = init?.headers;
      return new Response('0:"Hello"\n', { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    expect(mockBaseFetch).toHaveBeenCalledTimes(1);
    expect(capturedHeaders).toBeDefined();
    const taskId = capturedHeaders?.get('x-agent-task-id');
    expect(taskId).toBeDefined();
    // 校验符合 21 位 Base62 aitask_ 前缀 ID 规范 (M12)
    expect(taskId).toMatch(/^aitask_[0-9A-Za-z]{21}$/);
    expect(capturedHeaders?.get('x-agent-task-timestamp')).toBeDefined();
    expect(capturedHeaders?.get('x-agent-timestamp')).toBeDefined();
  });

  it('should strip SSE outer frames and pass pure AI SDK stream', async () => {
    const sseBody = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode('id: 1\ndata: 0:"Hello "\n\n'));
        controller.enqueue(encoder.encode('id: 2\ndata: 0:"world!"\n\n'));
        controller.enqueue(encoder.encode('id: 3\ndata: d:{"finishReason":"stop"}\n\n'));
        controller.close();
      },
    });

    const mockBaseFetch = vi.fn(async () => {
      return new Response(sseBody, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');

    expect(res.ok).toBe(true);
    const text = await res.text();
    expect(text).toBe('0:"Hello "\n0:"world!"\nd:{"finishReason":"stop"}\n');
  });

  it('should pass error responses without modifying them', async () => {
    const mockBaseFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ code: 'AUTH_REQUIRED' }), { status: 401 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.code).toBe('AUTH_REQUIRED');
  });

  it('should support non-SSE streams, buffer flush on completion, and stream cancellation', async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode('raw line 1\n'));
        controller.enqueue(encoder.encode('data: 0:"buffered without trailing newline"'));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });

    const mockBaseFetch = vi.fn(async () => new Response(stream, { status: 200 }));
    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('raw line 1\n');
    expect(text).toContain('0:"buffered without trailing newline"\n');

    // 测试 cancel 分支
    const cancellableStream = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const mockCancelFetch = vi.fn(async () => new Response(cancellableStream, { status: 200 }));
    const safeCancelFetch = createSafeChatFetch({ baseFetch: mockCancelFetch as any });
    const res2 = await safeCancelFetch('http://localhost:3000/api/ai-agent/chat');
    await res2.body?.cancel('test cancel');
    expect(cancelled).toBe(true);
  });

  it('should auto-recover stream when unexpected EOF occurs before completion', async () => {
    let callCount = 0;
    const encoder = new TextEncoder();

    const mockBaseFetch = vi.fn(async (url: any) => {
      callCount++;
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        const resumeStream = new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 2\ndata: 0:"continued!"\n\n'));
            c.enqueue(encoder.encode('id: 3\ndata: d:{"finishReason":"stop"}\n\n'));
            c.close();
          },
        });
        return new Response(resumeStream, { status: 200 });
      }
      // 首流异常提前 EOF
      const firstStream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"part1 "\n\n'));
          c.close();
        },
      });
      return new Response(firstStream, { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"part1 "\n');
    expect(text).toContain('0:"continued!"\n');
    expect(text).toContain('d:{"finishReason":"stop"}\n');
    expect(callCount).toBe(2);
  });

  it('should fallback to snapshot when resume returns 410 Gone', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response(null, { status: 410 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            data: {
              status: 'completed',
              snapshotSeq: 10,
              messages: [{ id: 'asst_1', role: 'assistant', content: '完整快照补齐内容' }],
            },
          }),
          { status: 200 }
        );
      }
      // 首流异常中断
      const firstStream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"完整"\n\n'));
          c.close();
        },
      });
      return new Response(firstStream, { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"完整"\n');
    expect(text).toContain('0:"快照补齐内容"\n');
    expect(text).toContain('d:{"finishReason":"stop"}\n');
  });

  it('should continue streaming if snapshot status is running', async () => {
    const encoder = new TextEncoder();
    let resumeCalls = 0;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        resumeCalls++;
        if (resumeCalls === 1) {
          return new Response(null, { status: 410 });
        }
        const followUpStream = new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 11\ndata: 0:"续写回答"\n\n'));
            c.enqueue(encoder.encode('id: 12\ndata: d:{"finishReason":"stop"}\n\n'));
            c.close();
          },
        });
        return new Response(followUpStream, { status: 200 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            data: {
              status: 'running',
              snapshotSeq: 10,
              messages: [{ id: 'asst_1', role: 'assistant', content: '前文' }],
            },
          }),
          { status: 200 }
        );
      }
      const firstStream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"前文"\n\n'));
          c.close();
        },
      });
      return new Response(firstStream, { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"前文"\n');
    expect(text).toContain('0:"续写回答"\n');
    expect(text).toContain('d:{"finishReason":"stop"}\n');
  });

  it('should report error when snapshot request returns 500', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response(null, { status: 410 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response('Server Error', { status: 500 });
      }
      const firstStream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"hello"\n\n'));
          c.close();
        },
      });
      return new Response(firstStream, { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    await expect(res.text()).rejects.toThrow(/Snapshot recovery failed/);
  });

  it('should abort recovery when retry count exceeds MAX_RETRIES', async () => {
    const mockBaseFetch = vi.fn(async (url: any) => {
      if (String(url).includes('/resume')) {
        return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
      }
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"hi"\n\n'));
          c.close();
        }
      }), { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    await expect(res.text()).rejects.toThrow(/exceeded max recovery retries/);
  });

  it('should process buffer with d: frame and raw text on stream done', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async () => {
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: 0:"hello"\ndata: d:{"finishReason":"stop"}\ncustom-raw-text'));
          c.close();
        }
      }), { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"hello"');
    expect(text).toContain('d:{"finishReason":"stop"}');
    expect(text).toContain('custom-raw-text');
  });

  it('should recover when currentReader.read() throws network error', async () => {
    const encoder = new TextEncoder();
    let hasThrown = false;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode('id: 2\ndata: 0:" recovered"\n\n'));
              c.enqueue(encoder.encode('id: 3\ndata: d:{"finishReason":"stop"}\n\n'));
              c.close();
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part1"\n\n'));
          },
          pull() {
            throw new Error('Socket network error');
          },
        }),
        { status: 200 }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"part1"');
    expect(text).toContain('0:" recovered"');
    expect(text).toContain('d:{"finishReason":"stop"}');
  });

  it('should hydrate snapshot reasoning and tool results, and pass mixed non-sse event lines', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response(null, { status: 410 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            data: {
              status: 'completed',
              snapshotSeq: 10,
              messages: [
                {
                  id: 'asst_1',
                  role: 'assistant',
                  content: 'final text',
                  reasoning: 'step by step thinking',
                  toolInvocations: [
                    {
                      state: 'result',
                      toolCallId: 't-1',
                      toolName: 'calculator',
                      args: { a: 1 },
                      result: 2,
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\nevent: message\ncustom_raw_text\ndata: 0:"init"\n\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('custom_raw_text\n');
    expect(text).toContain('g:"step by step thinking"\n');
    expect(text).toContain('8:[{"type":"tool_metadata","toolCallId":"t-1"');
    expect(text).toContain('9:{"toolCallId":"t-1"');
    expect(text).toContain('a:{"toolCallId":"t-1","result":2}\n');
  });

  it('should return raw response directly if response is not ok or body is null', async () => {
    const mockBaseFetch = vi.fn(async () => new Response(null, { status: 404 }));
    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    expect(res.status).toBe(404);
  });

  it('should track deliveredToolCallIds and deliveredReasoning from normal stream events', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async () => {
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('id: 1\ndata: g:"thinking"\ndata: h:{"id":"s1"}\ndata: k:{"name":"f1"}\ndata: i:{"data":"redacted"}\ndata: j:{"signature":"sig"}\ndata: 9:{"toolCallId":"tc-1","toolName":"myTool"}\ndata: d:{"finishReason":"stop"}\n\n'));
          c.close();
        }
      }), { status: 200 });
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('g:"thinking"');
    expect(text).toContain('i:{"data":"redacted"}');
    expect(text).toContain('j:{"signature":"sig"}');
    expect(text).toContain('9:{"toolCallId":"tc-1"');
  });

  it('should cleanly close stream when read error occurs after abortSignal is aborted', async () => {
    const abortCtrl = new AbortController();
    const mockBaseFetch = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          pull() {
            abortCtrl.abort();
            throw new Error('Aborted network break');
          },
        }),
        { status: 200 }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', { signal: abortCtrl.signal });
    const text = await res.text();
    expect(text).toBe('');
  });

  it('resolveSubpath 正确解析相对路径、绝对路径、查询参数及自定义网关端点', () => {
    expect(resolveSubpath('/api/agent/dialog', 'resume')).toBe('/api/agent/dialog/resume');
    expect(resolveSubpath('/api/agent/dialog?model=deepseek', 'resume')).toBe('/api/agent/dialog/resume?model=deepseek');
    expect(resolveSubpath('http://localhost:3000/api/ai-agent/chat/', 'snapshot')).toBe('http://localhost:3000/api/ai-agent/chat/snapshot');
    expect(resolveSubpath('/chat', 'resume')).toBe('/chat/resume');
  });

  it('自定义网关端点在发生断线恢复时生成正确的 /resume 请求地址', async () => {
    let capturedResumeUrl = '';
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        capturedResumeUrl = urlStr;
        return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
      }
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"hello"\n\n'));
            c.close();
          },
        }),
        { status: 200 }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const customEndpoint = '/api/agent/dialog?tenant=abc';
    const res = await safeFetch(customEndpoint);
    await res.text().catch(() => {});

    expect(capturedResumeUrl).toBe('/api/agent/dialog/resume?tenant=abc');
    expect(capturedResumeUrl).not.toContain('/chat/resume');
  });

  it('410 快照降级恢复时全量补发 sources(h:), files(k:), redactedReasoning(i:), reasoningSignature(j:)', async () => {
    const encoder = new TextEncoder();
    let resumeCalls = 0;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        resumeCalls++;
        return new Response(null, { status: 410, statusText: 'Gone' });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            code: 'SUCCESS',
            data: {
              status: 'completed',
              finishReason: 'stop',
              messages: [
                {
                  id: 'asst_snap',
                  role: 'assistant',
                  content: 'final text',
                  sources: [{ id: 's1', url: 'https://test.com' }],
                  files: [{ name: 'f1.txt', mimeType: 'text/plain' }],
                  redactedReasoning: { data: 'secret thought' },
                  reasoningSignature: { signature: 'sig-abc' },
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // 首轮连接断开触发恢复
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part"\n\n'));
            c.error(new Error('Network drop'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-410-protocol' },
    });
    const text = await res.text();

    expect(text).toContain('h:{"id":"s1"');
    expect(text).toContain('k:{"name":"f1.txt"');
    expect(text).toContain('i:{"data":"secret thought"}');
    expect(text).toContain('j:{"signature":"sig-abc"}');
    expect(text).toContain('d:{"finishReason":"stop"}');
  });

  it('410 快照降级恢复时补发 string 格式的 redactedReasoning 与 reasoningSignature', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response(null, { status: 410, statusText: 'Gone' });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            code: 'SUCCESS',
            data: {
              status: 'completed',
              messages: [
                {
                  id: 'asst_snap_str',
                  role: 'assistant',
                  content: 'done',
                  redactedReasoning: 'raw-string-redacted',
                  reasoningSignature: 'raw-string-signature',
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part"\n\n'));
            c.error(new Error('Drop'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-410-str' },
    });
    const text = await res.text();
    expect(text).toContain('i:{"data":"raw-string-redacted"}');
    expect(text).toContain('j:{"signature":"raw-string-signature"}');
  });

  it('attemptRecovery 发生异常时 controller 报错并返回 error', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        throw new Error('Fatal network crash during resume');
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part"\n\n'));
            c.error(new Error('Initial stream failed'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-recovery-crash' },
    });
    await expect(res.text()).rejects.toThrow('Fatal network crash during resume');
  });

  it('跨分块拆分 CRLF 时正确保留末尾 \\r 并在后续块拼合', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          start(c) {
            // 第一个块在 \r\n 的 \r 处被截断
            c.enqueue(encoder.encode('id: 1\r\ndata: 0:"split"\r'));
            // 第二个块带来 \n\r\n 形成完整的事件分隔
            c.enqueue(encoder.encode('\ndata: d:{"finishReason":"stop"}\r\n\r\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('0:"split"');
    expect(text).toContain('d:{"finishReason":"stop"}');
  });

  it('d: 帧载荷为 finishReason: tool-calls 时不终止流，遇 EOF 主动向 /resume 发起接续', async () => {
    const encoder = new TextEncoder();
    let resumeCalled = false;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        resumeCalled = true;
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode('id: 2\ndata: 0:"continued answer"\n\ndata: d:{"finishReason":"stop"}\n\n'));
              c.close();
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      }
      // 首轮流下发 tool-calls 步骤完成帧后 EOF
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: d:{"finishReason":"tool-calls"}\n\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-tool-call-resume' },
    });
    const text = await res.text();

    expect(resumeCalled).toBe(true);
    expect(text).toContain('d:{"finishReason":"tool-calls"}');
    expect(text).toContain('0:"continued answer"');
    expect(text).toContain('d:{"finishReason":"stop"}');
  });

  it('attemptRecovery 中 /resume 返回非 200/410 状态码时向 controller 抛错', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        return new Response('Internal Server Error', { status: 500 });
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"part"\n\n'));
            c.error(new Error('Initial stream failed'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-resume-500' },
    });
    await expect(res.text()).rejects.toThrow('Resume stream failed with HTTP 500');
  });

  it('d: 帧格式非法时回退捕获异常并将 isFinished 置为 true', async () => {
    const encoder = new TextEncoder();
    const mockBaseFetch = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: d:invalid-json\n\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat');
    const text = await res.text();
    expect(text).toContain('d:invalid-json');
  });

  it('d: 帧载荷为 finishReason: tool-calls 且存在客户端工具时终止流交付客户端处理', async () => {
    const encoder = new TextEncoder();
    let resumeCalled = false;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        resumeCalled = true;
        return new Response(null, { status: 200 });
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              encoder.encode(
                'id: 1\ndata: 8:[{"type":"tool_metadata","toolCallId":"tc-1","executor":"client"}]\n\ndata: d:{"finishReason":"tool-calls"}\n\n'
              )
            );
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-client-tool-calls' },
    });
    const text = await res.text();

    expect(resumeCalled).toBe(false);
    expect(text).toContain('tool_metadata');
    expect(text).toContain('d:{"finishReason":"tool-calls"}');
  });

  it('410 快照状态为 running 但 follow-up resume 请求失败时向 controller 抛错', async () => {
    const encoder = new TextEncoder();
    let followUpCalled = false;
    const mockBaseFetch = vi.fn(async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/resume')) {
        if (!followUpCalled) {
          followUpCalled = true;
          return new Response(null, { status: 410 });
        }
        return new Response('Follow-up Failed', { status: 502 });
      }
      if (urlStr.includes('/snapshot')) {
        return new Response(
          JSON.stringify({
            code: 'SUCCESS',
            data: { status: 'running', snapshotSeq: 1, messages: [] },
          }),
          { status: 200 }
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('id: 1\ndata: 0:"a"\n\n'));
            c.error(new Error('drop'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });

    const safeFetch = createSafeChatFetch({ baseFetch: mockBaseFetch as any });
    const res = await safeFetch('http://localhost:3000/api/ai-agent/chat', {
      headers: { 'x-agent-task-id': 'task-followup-fail' },
    });
    await expect(res.text()).rejects.toThrow('Follow-up resume after snapshot failed with HTTP 502');
  });
});
