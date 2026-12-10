import 'reflect-metadata';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { type AddressInfo } from 'node:net';
import { type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useChat } from '@ai-sdk/react';
import { MockLanguageModelV1 } from 'ai/test';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { AiAgentModule, type AiAgentModelFactory } from '@supertoolmarket/ai-agent-nestjs';
// 装配宿主真实全局异常过滤器，验证全栈跨端网络闭环
import { GlobalExceptionFilter } from '../../../../admin-template/server/common/filters/exception.filter';
import { normalizeAiError } from '../../src/utils/error-normalize';
import { createSafeChatFetch } from '../../src/utils/safe-chat-fetch';

describe('useChat Stream Protocol & Real NestJS Gateway Integration (TC-REACT-STREAM-01)', () => {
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
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              pull(controller) {
                if (pullCount === 0) {
                  controller.enqueue({ type: 'text-delta', textDelta: '思考中...' });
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
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }

      return new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'text-delta', textDelta: '测试普通响应' });
              controller.enqueue({
                type: 'finish',
                finishReason: 'stop',
                usage: { promptTokens: 5, completionTokens: 5 },
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });
    }
  }

  beforeAll(async () => {
    // 启动装配真实 AiAgentModule 与真实宿主 GlobalExceptionFilter 的真实 NestJS 应用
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

  it('首帧建立前真实服务端抛出业务异常：宿主真实 Filter 拦截并返回 HTTP 403，真实 useChat 触发 onError 且归一化为同构错误体', async () => {
    const onErrorCallback = vi.fn();

    const { result } = renderHook(() =>
      useChat({
        api: `${baseUrl}/api/ai-agent/chat`,
        fetch: createSafeChatFetch(),
        onError: onErrorCallback,
      }),
    );

    act(() => {
      result.current.append({
        role: 'user',
        content: 'trigger-pre-stream-forbidden',
      });
    });

    await waitFor(
      () => {
        expect(onErrorCallback).toHaveBeenCalledTimes(1);
      },
      { timeout: 10000 },
    );

    const receivedError = onErrorCallback.mock.calls[0][0] as Error;
    expect(receivedError).toBeDefined();

    // 校验前端 normalizeAiError 对真实宿主网关 HTTP 403 的归一化成功
    const normalized = normalizeAiError(receivedError);
    expect(normalized.code).toBe(10004);
    expect(normalized.errorCode).toBe('AI_PERMISSION_DENIED');
    expect(normalized.message).toBe('无权执行该动作 (HTTP 403)');
  }, 15000);

  it('首帧建立后服务端模型抛出异常：网关输出 Part 3 流式错误收口，真实 useChat 触发 onError 且成功同构解构', async () => {
    const onErrorCallback = vi.fn();

    const { result } = renderHook(() =>
      useChat({
        api: `${baseUrl}/api/ai-agent/chat`,
        fetch: createSafeChatFetch(),
        onError: onErrorCallback,
      }),
    );

    act(() => {
      result.current.append({
        role: 'user',
        content: 'trigger-stream-error',
      });
    });

    await waitFor(
      () => {
        expect(onErrorCallback).toHaveBeenCalledTimes(1);
      },
      { timeout: 10000 },
    );

    // 验证 onError 收到的原始 Error 对象
    const receivedError = onErrorCallback.mock.calls[0][0] as Error;
    expect(receivedError).toBeDefined();

    // 验证错误归一化工具成功解构 Part 3 流式错误体
    const normalized = normalizeAiError(receivedError);
    expect(normalized.code).toBe(10001);
    expect(normalized.errorCode).toBe('AI_PROVIDER_ERROR');
    expect(normalized.message).toBe('模型限流熔断');
  }, 15000);
});



