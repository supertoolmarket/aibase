import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  type ServerToolManifest,
  type UniversalHttpToolOptions,
} from '@supertoolmarket/ai-agent-core';
import type { AiAuditService } from '../../audit/ai-audit.service';
import type { PromptGuardService } from '../../security/prompt-guard';
import { escapeXmlDelimiterTags } from '../../security/prompt-guard';
import type { SafeFetchService } from '../../security/safe-fetch';

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576; // 1MB
const DEFAULT_MAX_OUTPUT_CHARS = 4_000;
const FORBIDDEN_REQUEST_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);

/**
 * HTML 去脚本/去标签纯文本清洗与 Token 预算安全裁剪
 */
export function sanitizeHttpResponseBody(
  rawBody: string,
  contentType?: string,
  maxChars: number = DEFAULT_MAX_OUTPUT_CHARS,
): { text: string; truncated: boolean } {
  let text = rawBody || '';
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('html') || /<html[\s>]|<body[\s>]|<script[\s>]/i.test(text)) {
    text = text
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
      .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
  }

  let truncated = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }

  return {
    text: escapeXmlDelimiterTags(text),
    truncated,
  };
}

export function createUniversalHttpTool(deps: {
  safeFetch: SafeFetchService;
  promptGuard?: PromptGuardService;
  auditService?: AiAuditService;
  options?: UniversalHttpToolOptions;
  resolveAllowedDomains?: (ctx: any) => Promise<string[] | undefined>;
}): ServerToolManifest {
  const maxOutputChars = deps.options?.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const maxResponseBytes = deps.options?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const defaultTimeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    deps.options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  const parameters = z.object({
    url: z.string().url().describe('目标 HTTP/HTTPS URL 地址'),
    method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).default('GET').describe('HTTP 请求方法'),
    headers: z.record(z.string(), z.string()).optional().describe('可选请求头'),
    queryParams: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    body: z.union([z.string(), z.record(z.string(), z.any())]).optional().describe('请求体（仅写方法）'),
    timeoutMs: z.number().int().min(500).max(MAX_TIMEOUT_MS).optional().describe('超时毫秒数（上限 8000ms）'),
  });

  return {
    name: 'universal_http_request',
    label: '安全网络请求',
    description:
      '通过平台 SSRF 防护网关发起受控 HTTP/HTTPS 请求（自动拦截私网 IP、8s 超时、HTML 去毒与预算裁剪）。写操作方法需要人工确认。',
    target: 'server',
    executionMode: ExecutionMode.AUTONOMOUS,
    parameters,
    outputSchema: z.any(),
    execute: async (rawArgs, ctx) => {
      const parsed = parameters.parse(rawArgs);
      const method = parsed.method.toUpperCase();

      // 写方法分级闸口：POST / PUT / DELETE 必须有 HITL 确认标记
      if (method !== 'GET' && (!deps.options?.allowWriteMethods || ctx.extra?.hitlApproved !== true)) {
        return {
          requiresApproval: true,
          executionMode: ExecutionMode.HITL_CONFIRM,
          isError: true,
          errorCode: 'HITL_CONFIRM_REQUIRED',
          message: `外部 HTTP ${method} 写操作需要人工二次确认后方可执行`,
        };
      }

      if (ctx.abortSignal?.aborted) {
        throw new BusinessException(ErrorCode.AI_TOOL_EXECUTION_FAILED, 'HTTP request aborted by user');
      }

      // 安全拼接 Query 参数
      const urlObj = new URL(parsed.url);
      if (parsed.queryParams) {
        for (const [k, v] of Object.entries(parsed.queryParams)) {
          urlObj.searchParams.set(k, String(v));
        }
      }

      // 剥离危险请求头
      const safeHeaders: Record<string, string> = {};
      if (parsed.headers) {
        for (const [k, v] of Object.entries(parsed.headers)) {
          if (!FORBIDDEN_REQUEST_HEADERS.has(k.toLowerCase())) {
            safeHeaders[k] = v;
          }
        }
      }

      let serializedBody: string | undefined;
      if (parsed.body !== undefined && method !== 'GET') {
        if (typeof parsed.body === 'string') {
          serializedBody = parsed.body;
        } else {
          serializedBody = JSON.stringify(parsed.body);
          if (!safeHeaders['content-type'] && !safeHeaders['Content-Type']) {
            safeHeaders['Content-Type'] = 'application/json';
          }
        }
      }

      let allowedHosts = deps.options?.allowedDomains;
      if (deps.resolveAllowedDomains) {
        try {
          const tenantDomains = await deps.resolveAllowedDomains(ctx);
          if (Array.isArray(tenantDomains) && tenantDomains.length > 0) {
            allowedHosts = tenantDomains;
          }
        } catch {
          // ignore and fallback to static options
        }
      }

      const timeoutMs = Math.min(MAX_TIMEOUT_MS, parsed.timeoutMs ?? defaultTimeoutMs);
      const fetchPromise = deps.safeFetch.fetch(urlObj.toString(), {
        method,
        headers: safeHeaders,
        body: serializedBody,
        timeoutMs,
        maxResponseBytes,
        truncateOnMaxBytes: true,
        allowedHosts,
        signal: ctx.abortSignal,
      });
      // 防止 Promise.race 提前退出后底层异步失败触发 unhandledRejection
      fetchPromise.catch(() => {});

      // 与 ctx.abortSignal 物理级联，用户停止生成时立即中止等待
      let onAbortHandler: (() => void) | undefined;
      const response = ctx.abortSignal
        ? await Promise.race([
            fetchPromise,
            new Promise<never>((_, reject) => {
              onAbortHandler = () =>
                reject(
                  new BusinessException(
                    ErrorCode.AI_TOOL_EXECUTION_FAILED,
                    'HTTP request aborted by AbortSignal',
                  ),
                );
              ctx.abortSignal!.addEventListener('abort', onAbortHandler, { once: true });
            }),
          ]).finally(() => {
            if (onAbortHandler) {
              ctx.abortSignal!.removeEventListener('abort', onAbortHandler);
            }
          })
        : await fetchPromise;

      const contentType = response.headers?.['content-type'] || '';
      const rawText = typeof response.text === 'function' ? response.text() : '';
      const { text, truncated } = sanitizeHttpResponseBody(
        rawText,
        contentType,
        maxOutputChars,
      );
      const wrappedContent = deps.promptGuard
        ? deps.promptGuard.wrapUntrustedContent(text, 'tool_output')
        : text;

      if (deps.auditService && ctx.tenantId) {
        void deps.auditService
          .recordBestEffort(
            { tenantId: ctx.tenantId, memberId: ctx.userId || 'system' },
            {
              tenantId: ctx.tenantId,
              traceId: `http_${Date.now()}`,
              taskRunId: ctx.taskId,
              sessionId: ctx.sessionId,
              actorMemberId: ctx.userId,
              toolName: 'universal_http_request',
              eventType: 'tool_execution' as any,
              outcome: 'SUCCESS',
              outputSnapshot: {
                method,
                host: urlObj.hostname,
                status: response.status,
                truncated,
              },
            },
          )
          .catch(() => {});
      }

      return {
        status: response.status,
        url: response.url || urlObj.toString(),
        contentType,
        truncated,
        content: wrappedContent,
      };
    },
  };
}
