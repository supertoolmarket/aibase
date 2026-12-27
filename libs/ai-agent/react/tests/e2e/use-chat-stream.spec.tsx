import 'reflect-metadata';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { type AddressInfo } from 'node:net';
import { type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { renderHook, act, waitFor } from '@testing-library/react';
import { MockLanguageModelV4 } from 'ai/test';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { AiAgentModule, type AiAgentModelFactory } from '@supertoolmarket/ai-agent-nestjs';
import { GlobalExceptionFilter } from '../../../../../../libs/base-template/server/common/filters/exception.filter';
import { normalizeAiError } from '../../src/utils/error-normalize';
import { useSafeChat } from '../../src/hooks/use-safe-chat';

describe('useSafeChat Stream Protocol & Real NestJS Gateway Integration (TC-REACT-STREAM-01)', () => {
  let app: INestApplication;
  let baseUrl: string;

  class E2ETestModelFactory implements AiAgentModelFactory {
    async createModel(body: any) {
      const scenario = body?.messages?.[0]?.content;

      if (scenario === 'trigger-pre-stream-forbidden') {
        throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '无权执行该动作 (HTTP 403)');
      }

      if (scenario === 'trigger-stream-error') {
        let pullCount = 0;
        return new MockLanguageModelV4({
          doStream: async () => ({
            stream: new ReadableStream({
              pull(controller) {
                if (pullCount === 0) {
                  controller.enqueue({ type: 'text-start', id: 'text-1' });
                  controller.enqueue({ type: 'text-delta', id: 'text-1', delta: '思考中...' });
                  controller.enqueue({ type: 'text-end', id: 'text-1' });
                  pullCount++;
                } else if (pullCount === 1) {
                  controller.enqueue({
                    type: 'error',
                    error: new BusinessException(ErrorCode.AI_PROVIDER_ERROR, '模型限流熔断'),
                  });
                  controller.close();
                  pullCount++;
                }
              },
            }),
          }),
        });
      }

      return new MockLanguageModelV4({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'text-start', id: 'text-1' });
              controller.enqueue({ type: 'text-delta', id: 'text-1', delta: '测试普通响应' });
              controller.enqueue({ type: 'text-end', id: 'text-1' });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              });
              controller.close();
            },
          }),
        }),
      });
    }
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          modelFactory: new E2ETestModelFactory(),
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.enableCors();
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('首帧建立前真实服务端抛出业务异常：宿主真实 Filter 拦截并返回 HTTP 403，useSafeChat 触发 onError 且归一化为同构错误体', async () => {
    const onErrorCallback = vi.fn();

    const { result } = renderHook(() =>
      useSafeChat({
        api: `${baseUrl}/api/ai-agent/chat`,
        sessionId: 'e2e-stream-forbidden',
        onError: onErrorCallback,
      }),
    );

    act(() => {
      void result.current.sendMessage('trigger-pre-stream-forbidden').catch(() => {});
    });

    await waitFor(
      () => {
        expect(onErrorCallback).toHaveBeenCalledTimes(1);
      },
      { timeout: 10000 },
    );

    const receivedError = onErrorCallback.mock.calls[0][0] as Error;
    expect(receivedError).toBeDefined();

    const normalized = normalizeAiError(receivedError);
    expect(normalized.code).toBe(10004);
    expect(normalized.errorCode).toBe('AI_PERMISSION_DENIED');
    expect(normalized.message).toBe('无权执行该动作 (HTTP 403)');
  }, 15000);

  it('首帧建立后服务端模型抛出异常：网关输出 Part 3 流式错误收口，useSafeChat 触发 onError 且成功同构解构', async () => {
    const onErrorCallback = vi.fn();

    const { result } = renderHook(() =>
      useSafeChat({
        api: `${baseUrl}/api/ai-agent/chat`,
        sessionId: 'e2e-stream-error',
        onError: onErrorCallback,
      }),
    );

    act(() => {
      void result.current.sendMessage('trigger-stream-error').catch(() => {});
    });

    await waitFor(
      () => {
        expect(result.current.error || onErrorCallback.mock.calls[0]?.[0]).toBeTruthy();
      },
      { timeout: 10000 },
    );

    const receivedError = (onErrorCallback.mock.calls[0]?.[0] ?? result.current.error) as Error | string;
    expect(receivedError).toBeDefined();

    const normalized = normalizeAiError(
      typeof receivedError === 'string' ? new Error(receivedError) : receivedError,
    );
    expect(normalized.code).toBe(10001);
    expect(normalized.errorCode).toBe('AI_PROVIDER_ERROR');
    expect(normalized.message).toBe('模型限流熔断');
  }, 15000);
});
