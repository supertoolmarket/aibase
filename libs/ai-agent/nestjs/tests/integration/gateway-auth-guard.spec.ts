import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createMockModelV4 } from '../_helpers/mock-model-v4';
import {
  AiAgentModule,
  type AiAgentModelFactory,
  type AiAgentChatContext,
} from '../../src';
import {
  DynamicAiAgentGuard,
} from '../../src/guards/dynamic-ai-agent.guard';
import {
  AI_AGENT_DYNAMIC_MODULE_ID,
} from '../../src/constants';

// 1. 模拟宿主 JWT 守卫
@Injectable()
class MockHostJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer valid-token')) {
      throw new UnauthorizedException('未提供有效登录凭据或令牌已失效');
    }

    // 仿真 Passport / JWT 守卫挂载的解析用户信息
    req.user = {
      id: 'usr_10001',
      username: 'test_admin',
      roles: ['admin'],
    };
    req.headers['x-tenant-id'] = 'tenant_demo_01';
    return true;
  }
}

// 2. 模拟能够感知用户和租户上下文的模型工厂
@Injectable()
class ContextAwareModelFactory implements AiAgentModelFactory {
  public lastObservedContext?: AiAgentChatContext;

  async createModel(body: any, context?: AiAgentChatContext) {
    this.lastObservedContext = context;

    return createMockModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: 'text-delta',
              textDelta: `Authenticated as [${context?.user?.username}] in [${context?.tenantId}]`,
            });
            controller.enqueue({
              type: 'finish',
              finishReason: 'stop',
              usage: { promptTokens: 10, completionTokens: 10 },
            });
            controller.close();
          },
        }),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
  }
}

describe('AI Gateway Auth Guard & Context Injection Verification (TC-NET-AUTH-01)', () => {
  let app: INestApplication;
  let factory: ContextAwareModelFactory;

  beforeAll(async () => {
    factory = new ContextAwareModelFactory();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          guards: [MockHostJwtAuthGuard],
          modelFactory: factory,
          endpoint: 'api/ai-agent/chat',
          contextResolver: (req: any) => ({
            user: req.user,
            tenantId: req.headers['x-tenant-id'],
          }),
        }),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  }, 15000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it('未登录请求调用 /api/ai-agent/chat 时被拦截并返回 401 Unauthorized', async () => {
    // 发起不带 Token 的请求
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .send({ messages: [{ role: 'user', content: 'hello' }] });

    expect(res.status).toBe(401);
    expect(res.body.message).toContain('未提供有效登录凭据或令牌已失效');
    expect(factory.lastObservedContext).toBeUndefined();
  }, 10000);

  it('已登录请求携带有效 Token 时通过鉴权，可信 User 与 Tenant 上下文成功注入模型工厂', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .set('Authorization', 'Bearer valid-token-xyz')
      .send({ messages: [{ role: 'user', content: 'test authenticated' }] });

    expect(res.status).toBe(200);
    expect(res.text).toContain('Authenticated as [test_admin] in [tenant_demo_01]');

    // 验证工厂内部接收到的 context 对象
    expect(factory.lastObservedContext).toBeDefined();
    expect(factory.lastObservedContext?.user?.username).toBe('test_admin');
    expect(factory.lastObservedContext?.user?.id).toBe('usr_10001');
    expect(factory.lastObservedContext?.tenantId).toBe('tenant_demo_01');
  });

  it('DynamicAiAgentGuard 正确命中 static 模块与 AI_AGENT_DYNAMIC_MODULE_ID 匹配分支', () => {
    class TargetModule {}

    // 1. 静态模块提取匹配
    const mockContainer = {
      getModuleCompiler: () => ({
        extractMetadata: () => ({ type: TargetModule, dynamicMetadata: undefined }),
        moduleOpaqueKeyFactory: {
          createForStatic: () => 'static_token_123',
        },
      }),
      dynamicModulesMetadata: new Map(),
    };
    const mockModuleRef: any = { container: mockContainer };
    const guard = new DynamicAiAgentGuard(mockModuleRef);

    const matchedStatic = (guard as any).matchesDynamicModule(
      { metatype: TargetModule, token: 'static_token_123' },
      { module: TargetModule },
    );
    expect(matchedStatic).toBe(true);

    // 2. AI_AGENT_DYNAMIC_MODULE_ID 比对匹配 (dynamicMetadata)
    const dynContainer = {
      getModuleCompiler: () => undefined,
      dynamicModulesMetadata: {
        get: (token: string) =>
          token === 'dyn_token_abc' ? { [AI_AGENT_DYNAMIC_MODULE_ID]: 'dyn_mod_999' } : undefined,
      },
    };
    const dynGuard = new DynamicAiAgentGuard({ container: dynContainer } as any);
    const dynMatched = (dynGuard as any).matchesDynamicModule(
      { metatype: TargetModule, token: 'dyn_token_abc' },
      { module: TargetModule, [AI_AGENT_DYNAMIC_MODULE_ID]: 'dyn_mod_999' },
    );
    expect(dynMatched).toBe(true);

    // 3. Symbol 比对匹配
    const symId = Symbol('K_MODULE_ID');
    const symGuard = new DynamicAiAgentGuard({ container: { dynamicModulesMetadata: new Map() } } as any);
    const symMatched = (symGuard as any).matchesDynamicModule(
      { metatype: TargetModule, token: 'sym_token_xyz' },
      { module: TargetModule, [symId]: 'sym_token_xyz' },
    );
    expect(symMatched).toBe(true);
  });
});

