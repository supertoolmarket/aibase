import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { HttpStatus, type INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createMockModelV4 } from '../_helpers/mock-model-v4';
import {
  BusinessException,
  ErrorCode,
} from '@supertoolmarket/ai-agent-core';
import { normalizeAiError } from '../../../react/src/utils/error-normalize';
import {
  AiAgentModule,
  type AiAgentModelFactory,
} from '../../src';
// 直接装配宿主真实的全局异常过滤器 (验证真实宿主过滤器与网关管道协同)
import { GlobalExceptionFilter } from '../../../../../../libs/base-template/server/common/filters/exception.filter';

describe('Real Host Global Filter & Gateway E2E Exception Chain (TC-NET-REAL-E2E-01)', () => {
  let app: INestApplication;

  class E2ETestModelFactory implements AiAgentModelFactory {
    async createModel(body: any) {
      const scenario = body?.scenario;

      if (scenario === 'pre-stream-forbidden') {
        throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, '无权执行该动作');
      }

      if (scenario === 'pre-stream-quota') {
        throw new BusinessException(ErrorCode.AI_QUOTA_EXCEEDED, 'AI 额度已耗尽');
      }

      if (scenario === 'post-stream-error') {
        let pullCount = 0;
        return createMockModelV4({
          doStream: async () => ({
            stream: new ReadableStream({
              pull(controller) {
                if (pullCount === 0) {
                  controller.enqueue({ type: 'text-delta', textDelta: '处理中...' });
                  pullCount++;
                } else if (pullCount === 1) {
                  controller.enqueue({
                    type: 'error',
                    error: new BusinessException(ErrorCode.AI_PROVIDER_ERROR, '模型接口调用超时'),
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

      return createMockModelV4({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'text-delta', textDelta: 'Hello World' });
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
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat',
          modelFactory: new E2ETestModelFactory(),
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // 挂载真实宿主全局 Filter (非本地 Mock 替代实现)
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.use((req: any, _res: any, next: any) => {
      req.headers['x-agent-task-timestamp'] = req.headers['x-agent-task-timestamp'] || String(Date.now());
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('响应首帧建立前抛出 AI_PERMISSION_DENIED：真实宿主 Filter 拦截输出 HTTP 403，前端成功归一化', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ scenario: 'pre-stream-forbidden' });

    // 1. 验证 HTTP 状态码为 403 (由真实宿主 GlobalExceptionFilter 读取 ERROR_CODE_TO_HTTP_STATUS_MAP 输出)
    expect(res.status).toBe(HttpStatus.FORBIDDEN);

    // 2. 验证响应体为标准的结构化 payload
    expect(res.body.error).toBeDefined();
    expect(res.body.error.code).toBe(10004);
    expect(res.body.error.errorCode).toBe('AI_PERMISSION_DENIED');
    expect(res.body.error.message).toBe('无权执行该动作');

    // 3. 验证公共包实际导出的 normalizeAiError 对真实返回体的归一化解构
    const clientExtracted = normalizeAiError(res.body);
    expect(clientExtracted.code).toBe(10004);
    expect(clientExtracted.errorCode).toBe('AI_PERMISSION_DENIED');
    expect(clientExtracted.message).toBe('无权执行该动作');
  });

  it('响应首帧建立前抛出 AI_QUOTA_EXCEEDED：真实宿主 Filter 拦截输出 HTTP 429，前端成功归一化', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ scenario: 'pre-stream-quota' });

    expect(res.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(res.body.error.code).toBe(10007);
    expect(res.body.error.errorCode).toBe('AI_QUOTA_EXCEEDED');
    expect(res.body.error.message).toBe('AI 额度已耗尽');

    const clientExtracted = normalizeAiError(res.body);
    expect(clientExtracted.code).toBe(10007);
    expect(clientExtracted.errorCode).toBe('AI_QUOTA_EXCEEDED');
  });

  it('响应首帧建立后抛出流式异常：通过 Part 3 流式收口，真实宿主 Filter headersSent 安全熔断无崩溃，前端解构同构错误', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ scenario: 'post-stream-error' });

    // 首帧已发，HTTP 响应码已固定为 200
    expect(res.status).toBe(200);

    // 流中必须包含首帧 0: 与错误分块 3:
    expect(res.text).toContain('0:');
    expect(res.text).toContain('3:');

    // 提取 Part 3 的 JSON 内容
    const part3Line = res.text
      .split('\n')
      .map((l) => (l.startsWith('data:') ? l.slice(5).trim() : l))
      .find((l) => l.startsWith('3:'));
    expect(part3Line).toBeDefined();

    const rawJsonStr = JSON.parse(part3Line!.slice(2));
    const parsedPayload = typeof rawJsonStr === 'string' ? JSON.parse(rawJsonStr) : rawJsonStr;

    // 验证公共包真实导出的 normalizeAiError 对流式 Part 3 提取的结果与 HTTP 场景完全同构
    const clientExtracted = normalizeAiError(parsedPayload);
    expect(clientExtracted.code).toBe(10001);
    expect(clientExtracted.errorCode).toBe('AI_PROVIDER_ERROR');
    expect(clientExtracted.message).toBe('模型接口调用超时');
  });
});
