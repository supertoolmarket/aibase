import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { Response } from 'express';
import { type LanguageModelV1StreamPart } from 'ai';
import { MockLanguageModelV1 } from 'ai/test';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import {
  AiAgentModule,
  AI_AGENT_MODEL_FACTORY,
  DefaultAiAgentModelFactory,
  type AiAgentModelFactory,
} from '../../src';

// 仿真宿主 packages/admin-template 既有的全局通配无参过滤器
import { ExceptionFilter, Catch, ArgumentsHost, HttpStatus } from '@nestjs/common';

@Catch()
class MockHostGlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    if (response.headersSent) return;

    // 宿主默认通配逻辑：若未识别为宿主原生异常，通配为 500
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: 500,
        message: '宿主服务器内部错误 (Host Global Caught)',
      },
    });
  }
}

/**
 * 构造响应间谍：在首帧物理写出后释放信号
 */
function attachResponseStreamSpy(res: Response) {
  let notifyFirstChunkWritten: () => void;
  const firstChunkWrittenPromise = new Promise<void>((resolve) => {
    notifyFirstChunkWritten = resolve;
  });

  const originalWrite = res.write.bind(res);
  const textDecoder = new TextDecoder('utf-8');
  let hasObservedFirstTextChunk = false;
  let lineBuffer = '';

  res.write = function (
    chunk: any,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void,
  ): boolean {
    const result = originalWrite(chunk, encodingOrCallback as any, callback as any);

    if (!hasObservedFirstTextChunk) {
      let incomingText = '';
      if (typeof chunk === 'string') {
        incomingText = chunk;
      } else if (chunk instanceof Uint8Array || Buffer.isBuffer(chunk)) {
        incomingText = textDecoder.decode(chunk, { stream: true });
      }

      lineBuffer += incomingText;
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() ?? '';

      const hasCompletePart0 = lines.some((line) => line.startsWith('0:') || line.startsWith('data: 0:') || line.startsWith('data:0:'));
      if (hasCompletePart0 && res.headersSent) {
        hasObservedFirstTextChunk = true;
        notifyFirstChunkWritten();
      }
    }

    return result;
  } as any;

  return {
    waitForFirstChunkWritten: () => firstChunkWrittenPromise,
    assertHeadersSent: () => {
      expect(res.headersSent).toBe(true);
      expect(hasObservedFirstTextChunk).toBe(true);
    },
  };
}

/**
 * 测试专用模型工厂：根据请求 body.scenario 动态产出各种异常或正常流
 */
class TestScenarioModelFactory implements AiAgentModelFactory {
  // 保存当前响应间谍引用，用于首帧同步
  public currentSyncContext?: ReturnType<typeof attachResponseStreamSpy>;

  async createModel(body: any) {
    const scenario = body?.scenario;

    // 场景 1：流建立前抛出 core 业务异常
    if (scenario === 'pre-stream-error') {
      throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '无权执行该动作');
    }

    let pullCount = 0;
    const textDelta =
      scenario === 'stream-generic-error' ? 'Thinking...' : 'Hello ';
    const streamError =
      scenario === 'stream-business-error'
        ? new BusinessException(ErrorCode.AI_PROVIDER_ERROR, '模型供应商超时')
        : scenario === 'stream-generic-error'
          ? new Error('底层网络连接意外断开')
          : undefined;

    return new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream<LanguageModelV1StreamPart>({
          pull: async (controller) => {
            if (pullCount === 0) {
              controller.enqueue({
                type: 'text-delta',
                textDelta,
              });
              pullCount++;
            } else if (pullCount === 1) {
              if (this.currentSyncContext) {
                await this.currentSyncContext.waitForFirstChunkWritten();
                this.currentSyncContext.assertHeadersSent();
              }

              if (streamError) {
                controller.enqueue({
                  type: 'error',
                  error: streamError,
                });
                controller.close();
              } else {
                controller.close();
              }
              pullCount++;
            }
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
  }
}

describe('Gateway & Exception Chain Integration Tests (Real AiAgentGatewayController & SDK Pipeline)', () => {
  let app: INestApplication;
  let modelFactory: TestScenarioModelFactory;

  beforeAll(async () => {
    modelFactory = new TestScenarioModelFactory();

    // 1. 注册真实 AiAgentModule.forRoot，使用标准端点 'api/ai-agent/chat'
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          modelFactory,
        }),
      ],
    }).compile();

    app = moduleFixture.createNestApplication();

    // 2. 全局注册宿主通配 Filter，断言控制器级 Filter 是否严格优先拦截
    app.useGlobalFilters(new MockHostGlobalExceptionFilter());

    // 3. 中间件注入响应间谍
    app.use((req: any, res: any, next: any) => {
      req.headers['x-agent-task-timestamp'] = req.headers['x-agent-task-timestamp'] || String(Date.now());
      modelFactory.currentSyncContext = attachResponseStreamSpy(res);
      next();
    });

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  // TC-INT-GATEWAY-01: 流建立前拦截断言
  it('TC-INT-GATEWAY-01: 流建立前抛出 core BusinessException，由实际网关绑定的 AiExceptionFilter 优先返回 403 业务 JSON，而非宿主 500', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .send({ scenario: 'pre-stream-error' })
      .expect(403);

    expect(res.body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: 10004,
          errorCode: 'AI_PERMISSION_DENIED',
          message: '无权执行该动作',
        }),
      }),
    );
    expect(res.body.error.message).not.toContain('宿主服务器内部错误');
  });

  // TC-INT-GATEWAY-02: 真实 pipeDataStreamToResponse 管道业务异常转译断言
  it('TC-INT-GATEWAY-02: 实际网关执行 pipeDataStreamToResponse 管道在观察到首帧 res.write() 且 headersSent=true 后产生 BusinessException，通过 getErrorMessage 下发 Part 3 错误分块并优雅收口', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .send({ scenario: 'stream-business-error' })
      .timeout(2000)
      .expect(200);

    const rawText = res.text;
    expect(rawText).toContain('0:"Hello "\n');
    expect(rawText).toContain('3:');

    const lines = rawText.split('\n').filter(Boolean).map(l => l.startsWith('data:') ? l.slice(5).trim() : l);
    const errorLine = lines.find((l) => l.startsWith('3:'));
    expect(errorLine).toBeDefined();

    const rawErrorJson = JSON.parse(errorLine!.slice(2));
    const parsedPayload =
      typeof rawErrorJson === 'string' ? JSON.parse(rawErrorJson) : rawErrorJson;

    expect(parsedPayload.error).toEqual(
      expect.objectContaining({
        code: 10001,
        errorCode: 'AI_PROVIDER_ERROR',
        message: '模型供应商超时',
      }),
    );
  });

  // TC-INT-GATEWAY-03: 真实 pipeDataStreamToResponse 管道普通原生 Error 转译与防挂起断言
  it('TC-INT-GATEWAY-03: 实际网关执行 pipeDataStreamToResponse 管道在观察到首帧 res.write() 且 headersSent=true 后产生普通 Error，下发 INTERNAL_ERROR (10000) 分块并优雅收口，绝不超时挂起', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .send({ scenario: 'stream-generic-error' })
      .timeout(2000)
      .expect(200);

    const rawText = res.text;
    expect(rawText).toContain('0:"Thinking..."\n');
    expect(rawText).toContain('3:');

    const lines = rawText.split('\n').filter(Boolean).map(l => l.startsWith('data:') ? l.slice(5).trim() : l);
    const errorLine = lines.find((l) => l.startsWith('3:'));
    expect(errorLine).toBeDefined();

    const rawErrorJson = JSON.parse(errorLine!.slice(2));
    const parsedPayload =
      typeof rawErrorJson === 'string' ? JSON.parse(rawErrorJson) : rawErrorJson;

    expect(parsedPayload.error).toEqual(
      expect.objectContaining({
        code: 10000,
        errorCode: 'INTERNAL_ERROR',
        message: '底层网络连接意外断开',
      }),
    );
  });

  // TC-INT-GATEWAY-04: 自定义 endpoint 配置决定真实 HTTP 路由
  it('TC-INT-GATEWAY-04: AiAgentModule.forRoot 自定义 endpoint 配置决定真实 HTTP 路由', async () => {
    // 实例化独立应用，配置自定义 endpoint
    const customModule: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: '/custom-tenant/ai-chat',
          modelFactory: DefaultAiAgentModelFactory,
        }),
      ],
    }).compile();

    const customApp = customModule.createNestApplication();
    await customApp.init();

    try {
      // 访问自定义路径成功响应流式输出
      const res = await request(customApp.getHttpServer())
        .post('/custom-tenant/ai-chat')
        .set('x-agent-task-timestamp', String(Date.now()))
        .expect(200);

      expect(res.text).toContain('0:"AI Agent Gateway Ready"\n');
    } finally {
      await customApp.close();
    }
  });
});
