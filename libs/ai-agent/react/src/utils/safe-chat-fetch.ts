import {
  newAiTaskId,
  stripSseOptionalLeadingSpace,
  formatAiErrorPayloadString,
  serializeAiStreamError,
} from '@supertoolmarket/ai-agent-core';

function tryParseJson<T = any>(str: string): T | undefined {
  try {
    return JSON.parse(str);
  } catch {
    return undefined;
  }
}

/**
 * 安全聊天 Fetch 适配器选项
 */
export interface SafeChatFetchOptions {
  /**
   * 基础 Fetch 实现，默认 window.fetch
   */
  baseFetch?: typeof fetch;
}

/**
 * 基于请求 URL 解析子路径，保留查询参数并规整尾部斜杠
 */
export function resolveSubpath(requestUrl: string, subpath: string): string {
  const isRelative = !/^https?:\/\//i.test(requestUrl);
  const base = isRelative ? 'http://localhost' : undefined;
  const parsed = new URL(requestUrl, base);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${cleanPath}/${subpath.replace(/^\/+/, '')}`;
  return isRelative ? `${parsed.pathname}${parsed.search}` : parsed.toString();
}

/**
 * 为 AI SDK useChat 创建安全流式传输 Fetch 适配器：
 * 1. 自动为每次发送生成并注入标准 UUID v4 任务 ID (x-agent-task-id)
 * 2. 自动注入毫秒级时间戳 (x-agent-task-timestamp, x-agent-timestamp)，通过服务端防重放门禁
 * 3. 拦截服务端输出的 SSE 协议外壳 (id:, data:, 空行等)，将其还原为 AI SDK 标准纯净流格式透传
 */
export function createSafeChatFetch(options: SafeChatFetchOptions = {}): typeof fetch {
  const baseFetch = options.baseFetch || globalThis.fetch.bind(globalThis);

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);

    // 1. 注入必需任务 ID (必须为合法 21 位 Base62 aitask_ 前缀 ID)
    if (!headers.has('x-agent-task-id')) {
      headers.set('x-agent-task-id', newAiTaskId());
    }

    // 2. 注入必需时间戳门禁
    const now = Date.now().toString();
    if (!headers.has('x-agent-task-timestamp')) {
      headers.set('x-agent-task-timestamp', now);
    }
    if (!headers.has('x-agent-timestamp')) {
      headers.set('x-agent-timestamp', now);
    }

    const modifiedInit: RequestInit = {
      ...init,
      headers,
    };

    const response = await baseFetch(input, modifiedInit);

    // 非成功响应或无响应体直接返回
    if (!response.ok || !response.body) {
      return response;
    }

    const requestCredentials = init?.credentials;
    const abortSignal = init?.signal;

    // 3. 剥离 SSE 包装，跟踪游标与完成状态，并在异常断连时支持透明断点自动续流
    const contentType = response.headers.get('content-type') || '';
    const isSseHeader =
      contentType.includes('text/event-stream') ||
      contentType.includes('text/plain');
    let currentReader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const encoder = new TextEncoder();

    const taskId = headers.get('x-agent-task-id')!;
    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    const resumeUrl = resolveSubpath(requestUrl, 'resume');
    const snapshotBaseUrl = resolveSubpath(requestUrl, 'snapshot');

    let lastSeq = 0;
    let isFinished = false;
    let buffer = '';
    let emittedText = '';
    let retryCount = 0;
    const MAX_RETRIES = 3;

    // 已下发的工具调用 ID 集合与思考链内容，防止快照水合时重放导致 AI SDK 重复触发 onToolCall
    const deliveredToolCallIds = new Set<string>();
    let deliveredReasoning = '';
    let deliveredSourcesCount = 0;
    let deliveredFilesCount = 0;
    let deliveredRedactedReasoning = '';
    let deliveredReasoningSignature = '';
    let hasClientTools = false;

    const attemptRecovery = async (
      controller: ReadableStreamDefaultController<Uint8Array>
    ): Promise<boolean | 'done' | 'error'> => {
      if (retryCount >= MAX_RETRIES) {
        controller.error(
          new Error(`Stream interrupted unexpectedly and exceeded max recovery retries (${MAX_RETRIES})`)
        );
        return 'error';
      }
      retryCount++;

      try {
        const resumeHeaders = new Headers(headers);
        resumeHeaders.set('content-type', 'application/json');
        resumeHeaders.set('x-agent-task-id', taskId);
        resumeHeaders.set('Last-Event-ID', `${taskId}:${lastSeq}`);

        const resumeRes = await baseFetch(resumeUrl, {
          method: 'POST',
          headers: resumeHeaders,
          credentials: requestCredentials,
          signal: abortSignal,
          body: JSON.stringify({ taskId, lastSeq }),
        });

        if (resumeRes.ok && resumeRes.body) {
          currentReader = resumeRes.body.getReader();
          buffer = '';
          return true;
        } else if (resumeRes.status === 410) {
          // 410 Gone: 降级获取快照补齐
          const snapHeaders = new Headers(headers);
          snapHeaders.delete('content-type');
          const isRelative = !/^https?:\/\//i.test(snapshotBaseUrl);
          const sUrl = new URL(snapshotBaseUrl, isRelative ? 'http://localhost' : undefined);
          sUrl.searchParams.set('taskId', taskId);
          const targetSnapshotUrl = isRelative ? `${sUrl.pathname}${sUrl.search}` : sUrl.toString();
          const snapRes = await baseFetch(targetSnapshotUrl, {
            headers: snapHeaders,
            credentials: requestCredentials,
            signal: abortSignal,
          });
          if (!snapRes.ok) {
            controller.error(new Error(`Snapshot recovery failed with HTTP ${snapRes.status}`));
            return 'error';
          }
          const snapJson = await snapRes.json();
          const taskStatus = snapJson?.data?.status;

          // 若快照记录已是失败或拒绝终态，如实下发标准 AI SDK 字符串错误帧 (Part 3) 并关闭，绝不伪造成功完成帧
          if (taskStatus === 'failed' || taskStatus === 'rejected') {
            const errObj = snapJson?.data?.error || {
              code: 10000,
              message: `Task ended with status ${taskStatus}`,
            };
            const errorPayloadString = typeof errObj === 'string' ? errObj : serializeAiStreamError(errObj);
            controller.enqueue(encoder.encode(`3:${JSON.stringify(errorPayloadString)}\n`));
            isFinished = true;
            controller.close();
            return 'done';
          }

          const targetAsstId = snapJson?.data?.assistantMessageId || `asst_${taskId}`;
          const messages = snapJson?.data?.messages ?? [];
          const asstMsg =
            messages.find((m: any) => m.id === targetAsstId) ||
            messages.filter((m: any) => m.role === 'assistant').pop();
          if (asstMsg) {
            // 水合未下发的思考链增量
            if (asstMsg.reasoning) {
              const fullReasoning = asstMsg.reasoning;
              if (fullReasoning.startsWith(deliveredReasoning)) {
                const diff = fullReasoning.slice(deliveredReasoning.length);
                if (diff) {
                  controller.enqueue(encoder.encode(`g:${JSON.stringify(diff)}\n`));
                  deliveredReasoning = fullReasoning;
                }
              }
            }
            // 水合未下发的遮蔽思考链 (规范载荷格式为 { data: string })
            if (asstMsg.redactedReasoning) {
              const fullRedacted = typeof asstMsg.redactedReasoning === 'string'
                ? asstMsg.redactedReasoning
                : (asstMsg.redactedReasoning as any)?.data || JSON.stringify(asstMsg.redactedReasoning);
              if (fullRedacted.startsWith(deliveredRedactedReasoning)) {
                const diff = fullRedacted.slice(deliveredRedactedReasoning.length);
                if (diff) {
                  controller.enqueue(encoder.encode(`i:${JSON.stringify({ data: diff })}\n`));
                  deliveredRedactedReasoning = fullRedacted;
                }
              }
            }
            // 水合未下发的思考链签名 (规范载荷格式为 { signature: string })
            if (asstMsg.reasoningSignature) {
              const sigStr = typeof asstMsg.reasoningSignature === 'string'
                ? asstMsg.reasoningSignature
                : String((asstMsg.reasoningSignature as any).signature);
              if (sigStr !== deliveredReasoningSignature) {
                controller.enqueue(encoder.encode(`j:${JSON.stringify({ signature: sigStr })}\n`));
                deliveredReasoningSignature = sigStr;
              }
            }
            // 水合未下发的引用来源
            if (Array.isArray(asstMsg.sources) && asstMsg.sources.length > deliveredSourcesCount) {
              const diffSources = asstMsg.sources.slice(deliveredSourcesCount);
              for (const src of diffSources) {
                controller.enqueue(encoder.encode(`h:${JSON.stringify(src)}\n`));
                deliveredSourcesCount++;
              }
            }
            // 水合未下发的附件文件
            if (Array.isArray(asstMsg.files) && asstMsg.files.length > deliveredFilesCount) {
              const diffFiles = asstMsg.files.slice(deliveredFilesCount);
              for (const file of diffFiles) {
                controller.enqueue(encoder.encode(`k:${JSON.stringify(file)}\n`));
                deliveredFilesCount++;
              }
            }
            // 水合尚未下发的工具调用，杜绝向 AI SDK 重放已调用的工具
            if (Array.isArray(asstMsg.toolInvocations)) {
              for (const inv of asstMsg.toolInvocations) {
                if (!deliveredToolCallIds.has(inv.toolCallId)) {
                  deliveredToolCallIds.add(inv.toolCallId);
                  const metaItem = {
                    type: 'tool_metadata',
                    toolCallId: inv.toolCallId,
                    toolName: inv.toolName,
                    executor: 'client',
                  };
                  controller.enqueue(encoder.encode(`8:${JSON.stringify([metaItem])}\n`));
                  controller.enqueue(
                    encoder.encode(
                      `9:${JSON.stringify({
                        toolCallId: inv.toolCallId,
                        toolName: inv.toolName,
                        args: inv.args,
                      })}\n`
                    )
                  );
                }
                if (inv.state === 'result') {
                  controller.enqueue(
                    encoder.encode(
                      `a:${JSON.stringify({ toolCallId: inv.toolCallId, result: inv.result })}\n`
                    )
                  );
                }
              }
            }
            // 补齐文本差量
            if (asstMsg.content && asstMsg.content.length > emittedText.length) {
              const diff = asstMsg.content.slice(emittedText.length);
              controller.enqueue(encoder.encode(`0:${JSON.stringify(diff)}\n`));
              emittedText = asstMsg.content;
            }
          }

          if (taskStatus === 'running' || taskStatus === 'waiting_input') {
            const snapSeq = snapJson?.data?.snapshotSeq ?? 0;
            lastSeq = snapSeq;
            const followUpHeaders = new Headers(headers);
            followUpHeaders.set('content-type', 'application/json');
            followUpHeaders.set('x-agent-task-id', taskId);
            followUpHeaders.set('Last-Event-ID', `${taskId}:${snapSeq}`);

            const followUpRes = await baseFetch(resumeUrl, {
              method: 'POST',
              headers: followUpHeaders,
              credentials: requestCredentials,
              signal: abortSignal,
              body: JSON.stringify({ taskId, lastSeq: snapSeq }),
            });
            if (followUpRes.ok && followUpRes.body) {
              currentReader = followUpRes.body.getReader();
              buffer = '';
              return true;
            }
            controller.error(
              new Error(`Follow-up resume after snapshot failed with HTTP ${followUpRes.status}`)
            );
            return 'error';
          }

          // 权威 COMPLETED 终态收口
          const finishReason = snapJson?.data?.finishReason || 'stop';
          controller.enqueue(encoder.encode(`d:{"finishReason":"${finishReason}"}\n`));
          isFinished = true;
          controller.close();
          return 'done';
        } else {
          controller.error(new Error(`Resume stream failed with HTTP ${resumeRes.status}`));
          return 'error';
        }
      } catch (err: any) {
        controller.error(err);
        return 'error';
      }
    };

    const transformedStream = new ReadableStream({
      async pull(controller) {
        while (true) {
          let chunkResult: ReadableStreamReadResult<Uint8Array>;
          try {
            chunkResult = await currentReader.read();
          } catch (readErr) {
            if (abortSignal?.aborted) {
              controller.close();
              break;
            }
            const rec = await attemptRecovery(controller);
            if (rec === true) continue;
            break;
          }

          const { done, value } = chunkResult;
          if (done) {
            const isSseStream = isSseHeader || lastSeq > 0;
            // 对于标准 SSE 流，未闭合的残包严禁交付（防止产生语法畸变帧或提前伪造 d: 阻止后续恢复）
            if (!isSseStream && buffer.trim()) {
              const lines = buffer.split('\n');
              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (line) {
                  controller.enqueue(encoder.encode(line + '\n'));
                }
              }
            }
            buffer = '';

            // 针对真正的 SSE 流，若尚未收口终态且非主动取消，丢弃残包并触发受控断点重连
            if (!isFinished && isSseStream && !abortSignal?.aborted) {
              const rec = await attemptRecovery(controller);
              if (rec === true) continue;
              break;
            }

            controller.close();
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          // 支持跨块 CRLF：若当前分块末尾恰好为未决 \r，保留该字符避免与下一分块开头的 \n 误合成 \n\n
          let toNormalize = buffer;
          let pendingCr = '';
          if (toNormalize.endsWith('\r')) {
            pendingCr = '\r';
            toNormalize = toNormalize.slice(0, -1);
          }
          toNormalize = toNormalize.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          buffer = toNormalize + pendingCr;
          const events = buffer.split('\n\n');
          buffer = events.pop() || '';

          for (const rawEvent of events) {
            const eventStr = rawEvent.trim();
            if (!eventStr) continue;

            const lines = eventStr.split('\n');
            let eventSeq: number | undefined;
            const dataLines: string[] = [];
            const nonSseLines: string[] = [];

            for (const l of lines) {
              const line = l.trim();
              if (!line) continue;
              if (line.startsWith('id:')) {
                const parsed = parseInt(line.slice(3).trim(), 10);
                if (!isNaN(parsed)) {
                  eventSeq = parsed;
                }
              } else if (line.startsWith('data:')) {
                const cleaned = stripSseOptionalLeadingSpace(line).slice(5);
                dataLines.push(cleaned);
              } else if (!line.startsWith(':') && !line.startsWith('event:')) {
                nonSseLines.push(line);
              }
            }

            // 成功交付事件数据并跟踪已下发内容
            for (const d of dataLines) {
              if (d.startsWith('0:')) {
                const parsed = tryParseJson<string>(d.slice(2));
                if (typeof parsed === 'string') emittedText += parsed;
              } else if (d.startsWith('9:')) {
                const tc = tryParseJson<{ toolCallId?: string }>(d.slice(2));
                if (tc?.toolCallId) deliveredToolCallIds.add(tc.toolCallId);
              } else if (d.startsWith('g:')) {
                const parsed = tryParseJson<string>(d.slice(2));
                if (typeof parsed === 'string') deliveredReasoning += parsed;
              } else if (d.startsWith('h:')) {
                deliveredSourcesCount++;
              } else if (d.startsWith('k:')) {
                deliveredFilesCount++;
              } else if (d.startsWith('8:')) {
                const ann = tryParseJson(d.slice(2));
                if (ann) {
                  const items = Array.isArray(ann) ? ann : [ann];
                  for (const item of items) {
                    if (item?.type === 'tool_metadata' && item?.executor === 'client') {
                      hasClientTools = true;
                    }
                  }
                }
              } else if (d.startsWith('i:')) {
                const rObj = tryParseJson(d.slice(2));
                if (rObj) {
                  const rData = typeof rObj === 'object' && 'data' in rObj ? rObj.data : rObj;
                  deliveredRedactedReasoning += typeof rData === 'string' ? rData : JSON.stringify(rData);
                }
              } else if (d.startsWith('j:')) {
                const jObj = tryParseJson(d.slice(2));
                if (jObj) {
                  deliveredReasoningSignature = typeof jObj === 'object' && 'signature' in jObj ? jObj.signature : String(jObj);
                }
              } else if (d.startsWith('d:')) {
                const finishPayload = tryParseJson<{ finishReason?: string }>(d.slice(2));
                // 若 finishReason 为 tool-calls，且包含客户端工具（需由客户端闭环执行并提交），则正常终止流交由客户端处理；
                // 仅在纯服务端工具场景下保持 isFinished = false 以便 EOF 后无缝接续后续推演
                if (!finishPayload || finishPayload.finishReason !== 'tool-calls' || hasClientTools) {
                  isFinished = true;
                }
              }
              controller.enqueue(encoder.encode(d + '\n'));
            }
            for (const n of nonSseLines) {
              controller.enqueue(encoder.encode(n + '\n'));
            }

            // 仅在完整事件成功交付且向前推进有效游标时，更新游标并重置重试计数
            if (eventSeq !== undefined) {
              if (eventSeq > lastSeq) {
                retryCount = 0;
              }
              lastSeq = eventSeq;
            }
          }
        }
      },
      cancel(reason) {
        currentReader.cancel(reason);
      },
    });

    return new Response(transformedStream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

export const safeChatFetch = createSafeChatFetch();
