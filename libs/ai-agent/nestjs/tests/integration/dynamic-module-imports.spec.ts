import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import {
  Injectable,
  Module,
  Global,
  Inject,
  Scope,
  Controller,
  UseGuards,
  Get,
  forwardRef,
  type INestApplication,
  type CanActivate,
  type ExecutionContext,
  type DynamicModule,
  type OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { of } from 'rxjs';
import { Test, TestingModule } from '@nestjs/testing';
import realRequest from 'supertest';

const request = (app: any) => {
  const reqObj = realRequest(app);
  const origPost = reqObj.post.bind(reqObj);
  reqObj.post = (url: string) => {
    return origPost(url).set('x-agent-task-timestamp', String(Date.now()));
  };
  return reqObj;
};
import { MockLanguageModelV1 } from 'ai/test';
import {
  AiAgentModule,
  ModelProviderFactory,
  DefaultAiAgentModelFactory,
  type AiAgentModuleOptions,
  type AiAgentModuleAsyncOptions,
  type AiAgentModelFactory,
  type AiAgentChatContext,
} from '../../src';

// 1. 模拟宿主非全局模块与配置服务
@Injectable()
class HostExternalConfigService {
  getSystemPrompt(): string {
    return 'HOST_INJECTED_SYSTEM_PROMPT';
  }

  getApiKey(): string {
    return 'HOST_SECRET_KEY';
  }
}

@Module({
  providers: [HostExternalConfigService],
  exports: [HostExternalConfigService],
})
class HostExternalConfigModule {}

// 2. 模拟依赖非全局宿主服务的自定义工厂
@Injectable()
class CustomModelFactoryWithExternalDep implements AiAgentModelFactory {
  constructor(
    @Inject(HostExternalConfigService)
    private readonly configService: HostExternalConfigService,
  ) {}

  async createModel(body: any, context?: AiAgentChatContext) {
    const prompt = this.configService.getSystemPrompt();
    return new MockLanguageModelV1({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-delta', textDelta: `Echo from factory [${prompt}]` });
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

// 3. 模拟动态鉴权守卫
@Injectable()
class TestAsyncAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader = req.headers['authorization'];
    if (!authHeader || authHeader !== 'Bearer test-valid-token') {
      throw new UnauthorizedException('未认证的访问请求');
    }
    return true;
  }
}

describe('Dynamic Module Imports & forRootAsync Verification (TC-NET-MOD-01)', () => {
  const appsToClose: INestApplication[] = [];

  beforeAll(() => {
    vi.spyOn(ModelProviderFactory.prototype, 'createModel').mockImplementation((body) => {
      return new DefaultAiAgentModelFactory().createModel(body);
    });
  });

  afterAll(async () => {
    for (const app of appsToClose) {
      await app.close();
    }
  });

  it('AiAgentModule.forRoot 携带 imports 时成功解析依赖外部非全局模块的工厂 Class', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          imports: [HostExternalConfigModule],
          modelFactory: CustomModelFactoryWithExternalDep,
          endpoint: 'api/ai-agent/chat-sync',
        }),
      ],
    }).compile();

    const appSync = moduleRef.createNestApplication();
    await appSync.init();
    appsToClose.push(appSync);

    const res = await request(appSync.getHttpServer())
      .post('/api/ai-agent/chat-sync')
      .send({ messages: [{ role: 'user', content: 'hello' }] });

    expect(res.status).toBe(200);
    expect(res.text).toContain('HOST_INJECTED_SYSTEM_PROMPT');
  }, 15000);

  it('AiAgentModule.forRootAsync 异步注入宿主服务成功配置模型工厂', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          imports: [HostExternalConfigModule],
          inject: [HostExternalConfigService],
          endpoint: 'api/ai-agent/chat-async',
          useFactory: (config: HostExternalConfigService) => {
            return {
              modelFactory: {
                async createModel() {
                  const key = config.getApiKey();
                  return new MockLanguageModelV1({
                    doStream: async () => ({
                      stream: new ReadableStream({
                        start(controller) {
                          controller.enqueue({ type: 'text-delta', textDelta: `Async factory key [${key}]` });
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
                },
              },
            };
          },
        }),
      ],
    }).compile();

    const appAsync = moduleRef.createNestApplication();
    await appAsync.init();
    appsToClose.push(appAsync);

    const res = await request(appAsync.getHttpServer())
      .post('/api/ai-agent/chat-async')
      .send({ messages: [{ role: 'user', content: 'test-async' }] });

    expect(res.status).toBe(200);
    expect(res.text).toContain('HOST_SECRET_KEY');
  }, 15000);

  it('AiAgentModule.forRootAsync 省略 useFactory 缺省配置时仍可正常解析默认工厂并启动服务', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-default-async',
        }),
      ],
    }).compile();

    const appDefault = moduleRef.createNestApplication();
    await appDefault.init();
    appsToClose.push(appDefault);

    const res = await request(appDefault.getHttpServer())
      .post('/api/ai-agent/chat-default-async')
      .send({ prompt: 'Ping default' });

    expect(res.status).toBe(200);
    expect(res.text).toContain('AI Agent Gateway Ready');
  }, 15000);

  it('AiAgentModule.forRootAsync 支持顶层直接传入工厂类 Class 并由 DI 容器自动解析依赖', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          imports: [HostExternalConfigModule],
          modelFactory: CustomModelFactoryWithExternalDep,
          endpoint: 'api/ai-agent/chat-top-class',
        }),
      ],
    }).compile();

    const appTopClass = moduleRef.createNestApplication();
    await appTopClass.init();
    appsToClose.push(appTopClass);

    const res = await request(appTopClass.getHttpServer())
      .post('/api/ai-agent/chat-top-class')
      .send({ prompt: 'Test top class' });

    if (res.status !== 200) {
      console.error('Test top class error status:', res.status, res.body, res.text);
    }

    expect(res.status).toBe(200);
    expect(res.text).toContain('HOST_INJECTED_SYSTEM_PROMPT');
  }, 15000);

  it('AiAgentModule.forRootAsync 支持顶层传入自定义 Provider 对象并成功调用', async () => {
    const CUSTOM_TOKEN = Symbol('CUSTOM_TOKEN');
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          imports: [HostExternalConfigModule],
          modelFactory: {
            provide: CUSTOM_TOKEN,
            useClass: CustomModelFactoryWithExternalDep,
          },
          endpoint: 'api/ai-agent/chat-top-provider',
        }),
      ],
    }).compile();

    const appTopProvider = moduleRef.createNestApplication();
    await appTopProvider.init();
    appsToClose.push(appTopProvider);

    const res = await request(appTopProvider.getHttpServer())
      .post('/api/ai-agent/chat-top-provider')
      .send({ prompt: 'Test top provider' });

    if (res.status !== 200) {
      console.error('Test top provider error status:', res.status, res.body, res.text);
    }

    expect(res.status).toBe(200);
    expect(res.text).toContain('HOST_INJECTED_SYSTEM_PROMPT');
  }, 15000);

  it('AiAgentModule.forRootAsync 异步 useFactory 返回 guards 时被正确执行，匿名请求返回 401，已认证请求通过', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-async-guards',
          useFactory: () => ({
            guards: [TestAsyncAuthGuard],
          }),
        }),
      ],
    }).compile();

    const appGuards = moduleRef.createNestApplication();
    await appGuards.init();
    appsToClose.push(appGuards);

    // 1. 匿名未携带 Token 请求 -> 应被 TestAsyncAuthGuard 拦截并返回 401
    const unauthRes = await request(appGuards.getHttpServer())
      .post('/api/ai-agent/chat-async-guards')
      .send({ prompt: 'Anonymous ping' });

    expect(unauthRes.status).toBe(401);

    // 2. 携带有效 Token 请求 -> 成功通过鉴权返回 200
    const authRes = await request(appGuards.getHttpServer())
      .post('/api/ai-agent/chat-async-guards')
      .set('Authorization', 'Bearer test-valid-token')
      .send({ prompt: 'Authenticated ping' });

    expect(authRes.status).toBe(200);
  }, 15000);

  it('静态守卫与异步守卫混用时，按配置顺序依次执行（静态鉴权守卫先执行建立 req.user，异步租户守卫后执行）', async () => {
    // 静态守卫：校验 Bearer 并写入 req.user
    class Step1StaticAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        if (req.headers['authorization'] === 'Bearer valid-user') {
          req.user = { userId: 'u-1', tenantId: 't-1' };
          return true;
        }
        return false;
      }
    }

    // 异步守卫：依赖 req.user 已经存在，若顺序颠倒会导致 req.user 为空从而抛出 403
    class Step2AsyncTenantGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        if (req.user && req.user.tenantId === 't-1') {
          return true;
        }
        return false;
      }
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-guard-order',
          guards: [Step1StaticAuthGuard], // 静态守卫在前
          useFactory: () => ({
            guards: [Step2AsyncTenantGuard], // 异步守卫在后
          }),
        }),
      ],
    }).compile();

    const appOrder = moduleRef.createNestApplication();
    await appOrder.init();
    appsToClose.push(appOrder);

    // 1. 无 Token -> Step 1 拒绝
    const resNoToken = await request(appOrder.getHttpServer())
      .post('/api/ai-agent/chat-guard-order')
      .send({ prompt: 'test' });
    expect(resNoToken.status).toBe(403);

    // 2. 有效 Token -> Step 1 先建立 req.user，Step 2 紧接着校验通过
    const resOk = await request(appOrder.getHttpServer())
      .post('/api/ai-agent/chat-guard-order')
      .set('Authorization', 'Bearer valid-user')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('异步动态守卫携带注入依赖时，通过 NestJS DI 容器安全解析，不绕过依赖注入', async () => {
    @Injectable()
    class GuardWithDependency implements CanActivate {
      constructor(
        @Inject(HostExternalConfigService)
        private readonly config: HostExternalConfigService,
      ) {}

      canActivate(context: ExecutionContext): boolean {
        const key = this.config.getApiKey();
        const req = context.switchToHttp().getRequest();
        return req.headers['x-api-key'] === key;
      }
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        HostExternalConfigModule,
        AiAgentModule.forRootAsync({
          imports: [HostExternalConfigModule],
          endpoint: 'api/ai-agent/chat-guard-di',
          useFactory: () => ({
            guards: [GuardWithDependency],
          }),
        }),
      ],
    }).compile();

    const appDI = moduleRef.createNestApplication();
    await appDI.init();
    appsToClose.push(appDI);

    // 1. 未携带匹配的 key -> 403
    const resForbidden = await request(appDI.getHttpServer())
      .post('/api/ai-agent/chat-guard-di')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 2. 携带由注入配置服务生成的匹配 key -> 200
    const resOk = await request(appDI.getHttpServer())
      .post('/api/ai-agent/chat-guard-di')
      .set('x-api-key', 'HOST_SECRET_KEY')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('请求作用域守卫（Scope.REQUEST）注入 REQUEST 时，通过 ContextIdFactory 正确解析并绑定当前请求数据', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class RequestScopedGuardWithRequestInject implements CanActivate {
      constructor(@Inject(REQUEST) private readonly req: any) {}

      canActivate(): boolean {
        // 验证注入的 req 实例是当前 HTTP 请求，并正确读取 Header
        return this.req?.headers?.['x-request-guard'] === 'allow-secret';
      }
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-request-scoped-guard',
          guards: [RequestScopedGuardWithRequestInject],
        }),
      ],
    }).compile();

    const appRequestScoped = moduleRef.createNestApplication();
    await appRequestScoped.init();
    appsToClose.push(appRequestScoped);

    // 1. 未携带合法的 x-request-guard -> 403
    const resForbidden = await request(appRequestScoped.getHttpServer())
      .post('/api/ai-agent/chat-request-scoped-guard')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 2. 携带合法的 x-request-guard -> 200，说明 @Inject(REQUEST) 正确获取到当前请求上下文
    const resOk = await request(appRequestScoped.getHttpServer())
      .post('/api/ai-agent/chat-request-scoped-guard')
      .set('x-request-guard', 'allow-secret')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('异步 useFactory 动态返回未预注册的请求作用域守卫（注入 REQUEST）时，通过 moduleRef.create(guard, contextId) 正确获取请求依赖', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class UnregisteredAsyncRequestGuard implements CanActivate {
      constructor(@Inject(REQUEST) private readonly req: any) {}

      canActivate(): boolean {
        return this.req?.headers?.['x-async-request-guard'] === 'valid-async-secret';
      }
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-async-unregistered-guard',
          useFactory: () => ({
            guards: [UnregisteredAsyncRequestGuard],
          }),
        }),
      ],
    }).compile();

    const appAsyncGuard = moduleRef.createNestApplication();
    await appAsyncGuard.init();
    appsToClose.push(appAsyncGuard);

    // 1. 未携带合法的 Header -> 403
    const resForbidden = await request(appAsyncGuard.getHttpServer())
      .post('/api/ai-agent/chat-async-unregistered-guard')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 2. 携带合法的 Header -> 200，说明即便守卫未在 providers 预注册，create(guard, contextId) 也能正确绑定请求实例
    const resOk = await request(appAsyncGuard.getHttpServer())
      .post('/api/ai-agent/chat-async-unregistered-guard')
      .set('x-async-request-guard', 'valid-async-secret')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('复合守卫对 Observable 处理遵循 Nest 原生语义（lastValueFrom）：多次发射值以最终值为准，先 true 最终 false 则拒绝 (403)', async () => {
    @Injectable()
    class MultiEmitRejectGuard implements CanActivate {
      canActivate(): any {
        // 先发射 true，但最终发射 false
        return of(true, false);
      }
    }

    @Injectable()
    class MultiEmitAllowGuard implements CanActivate {
      canActivate(): any {
        // 先发射 false，但最终发射 true
        return of(false, true);
      }
    }

    const moduleRefReject: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-obs-reject',
          guards: [MultiEmitRejectGuard],
        }),
      ],
    }).compile();

    const appReject = moduleRefReject.createNestApplication();
    await appReject.init();
    appsToClose.push(appReject);

    // 先 true 后 false -> 必须拒绝 (403)
    const resReject = await request(appReject.getHttpServer())
      .post('/api/ai-agent/chat-obs-reject')
      .send({ prompt: 'test' });
    expect(resReject.status).toBe(403);

    const moduleRefAllow: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-obs-allow',
          guards: [MultiEmitAllowGuard],
        }),
      ],
    }).compile();

    const appAllow = moduleRefAllow.createNestApplication();
    await appAllow.init();
    appsToClose.push(appAllow);

    // 先 false 后 true -> 最终放行 (200)
    const resAllow = await request(appAllow.getHttpServer())
      .post('/api/ai-agent/chat-obs-allow')
      .send({ prompt: 'test' });
    expect(resAllow.status).toBe(200);
  }, 15000);

  it('已注册的请求作用域 Provider 解析失败时，保留原异常并拒绝请求，绝不绕过已注册 Provider 创建新实例', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class FailingRegisteredGuard implements CanActivate {
      constructor() {
        throw new Error('FATAL_AUTH_PROVIDER_FAILURE');
      }
      canActivate(): boolean {
        return true;
      }
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [FailingRegisteredGuard],
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-failing-provider',
          guards: [FailingRegisteredGuard],
        }),
      ],
    }).compile();

    const appFailing = moduleRef.createNestApplication();
    await appFailing.init();
    appsToClose.push(appFailing);

    // 预期：捕获到原异常并返回 500（由全局 Exception Filter 兜底），严禁绕过 Provider 报错放行
    const res = await request(appFailing.getHttpServer())
      .post('/api/ai-agent/chat-failing-provider')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('宿主模块导出守卫但未导出其内部私有依赖时，AI 动态模块直接复用宿主导出实例，无重复注册冲突', async () => {
    @Injectable()
    class HostPrivateAuthSecretService {
      getSecret(): string {
        return 'HOST_PRIVATE_SECRET';
      }
    }

    @Injectable()
    class HostExportedGuardWithPrivateDep implements CanActivate {
      constructor(
        @Inject(HostPrivateAuthSecretService)
        private readonly secretService: HostPrivateAuthSecretService,
      ) {}
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['x-private-auth'] === this.secretService.getSecret();
      }
    }

    @Module({
      providers: [HostPrivateAuthSecretService, HostExportedGuardWithPrivateDep],
      exports: [HostExportedGuardWithPrivateDep], // 仅导出守卫，内部依赖不公开导出
    })
    class HostSecurityModule {}

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        HostSecurityModule,
        AiAgentModule.forRootAsync({
          imports: [HostSecurityModule],
          endpoint: 'api/ai-agent/chat-reuse-host-guard',
          guards: [HostExportedGuardWithPrivateDep],
        }),
      ],
    }).compile();

    const appReuse = moduleRef.createNestApplication();
    await appReuse.init();
    appsToClose.push(appReuse);

    // 1. 无头信息 -> 403
    const resForbidden = await request(appReuse.getHttpServer())
      .post('/api/ai-agent/chat-reuse-host-guard')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 2. 正确头信息 -> 200，说明成功复用宿主导出的实例且私有依赖正常工作
    const resOk = await request(appReuse.getHttpServer())
      .post('/api/ai-agent/chat-reuse-host-guard')
      .set('x-private-auth', 'HOST_PRIVATE_SECRET')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('两个模块注册同一守卫 Token 但返回不同策略时，AI 网关严格限定使用 imports 导入模块的 Provider，不执行未导入模块的宽松实例', async () => {
    const SHARED_AUTH_GUARD_TOKEN = 'SHARED_AUTH_GUARD_TOKEN';

    // 严格策略守卫（属于 StrictSecurityModule）：要求 Authorization 头为 Bearer STRICT_KEY，否则拒绝 (403)
    @Injectable()
    class StrictPolicyGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['authorization'] === 'Bearer STRICT_KEY';
      }
    }

    // 宽松策略守卫（属于 LooseSecurityModule）：无需任何校验直接放行 (true)
    @Injectable()
    class LoosePolicyGuard implements CanActivate {
      canActivate(): boolean {
        return true;
      }
    }

    @Module({
      providers: [{ provide: SHARED_AUTH_GUARD_TOKEN, useClass: StrictPolicyGuard }],
      exports: [SHARED_AUTH_GUARD_TOKEN],
    })
    class StrictSecurityModule {}

    @Module({
      providers: [{ provide: SHARED_AUTH_GUARD_TOKEN, useClass: LoosePolicyGuard }],
      exports: [SHARED_AUTH_GUARD_TOKEN],
    })
    class LooseSecurityModule {}

    // 装配测试应用：同时导入 StrictSecurityModule 与 LooseSecurityModule，但 AiAgentModule 仅 imports: [StrictSecurityModule]
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        StrictSecurityModule,
        LooseSecurityModule,
        AiAgentModule.forRootAsync({
          imports: [StrictSecurityModule], // 明确声明仅使用 StrictSecurityModule
          endpoint: 'api/ai-agent/chat-scoped-token-guard',
          guards: [SHARED_AUTH_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 1. 无有效 Strict Token -> 403 拒绝（绝不被 LoosePolicyGuard 误放行）
    const resForbidden = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-scoped-token-guard')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 2. 提供 Loose Token -> 仍被 403 拒绝
    const resLooseDenied = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-scoped-token-guard')
      .set('authorization', 'Bearer LOOSE_KEY')
      .send({ prompt: 'test' });
    expect(resLooseDenied.status).toBe(403);

    // 3. 提供 Strict Token -> 200 通过
    const resStrictOk = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-scoped-token-guard')
      .set('authorization', 'Bearer STRICT_KEY')
      .send({ prompt: 'test' });
    expect(resStrictOk.status).toBe(200);
  }, 15000);

  it('未配置 imports 且多个外部模块注册同一守卫 Token 时，AI 网关拒绝模糊匹配，严禁随意挑选最后一个或更宽松的实例', async () => {
    const AMBIGUOUS_TOKEN = 'AMBIGUOUS_GUARD_TOKEN';

    @Injectable()
    class GuardA implements CanActivate {
      canActivate(): boolean {
        return false;
      }
    }

    @Injectable()
    class GuardB implements CanActivate {
      canActivate(): boolean {
        return true;
      }
    }

    @Module({
      providers: [{ provide: AMBIGUOUS_TOKEN, useClass: GuardA }],
      exports: [AMBIGUOUS_TOKEN],
    })
    class ModuleA {}

    @Module({
      providers: [{ provide: AMBIGUOUS_TOKEN, useClass: GuardB }],
      exports: [AMBIGUOUS_TOKEN],
    })
    class ModuleB {}

    // AiAgentModule 未配置 imports
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        ModuleA,
        ModuleB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-ambiguous-guard',
          guards: [AMBIGUOUS_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 请求时应当拒绝并报错，绝不误放行
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-ambiguous-guard')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('守卫类已在未导入模块中注册时，AI 网关拒绝私自调用 moduleRef.create 绕过 Provider 配置创建新实例', async () => {
    @Injectable()
    class ConfiguredSecretGuard implements CanActivate {
      constructor(private readonly requiredKey: string) {}
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['x-secret-key'] === this.requiredKey;
      }
    }

    @Module({
      providers: [
        {
          provide: ConfiguredSecretGuard,
          useFactory: () => new ConfiguredSecretGuard('HOST_SECRET_KEY'),
        },
      ],
      exports: [ConfiguredSecretGuard],
    })
    class UnimportedHostSecurityModule {}

    // AiAgentModule 未导入 UnimportedHostSecurityModule，但声明了 ConfiguredSecretGuard
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        UnimportedHostSecurityModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-unimported-provider-guard',
          guards: [ConfiguredSecretGuard],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 应当拒绝执行并拦截，绝不通过 moduleRef.create 创建无参实例
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-unimported-provider-guard')
      .set('x-secret-key', 'HOST_SECRET_KEY')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('全局模块 (@Global) 导出的守卫，无需在 options.imports 中显式重复声明，AI 网关直接识别并正确执行', async () => {
    const GLOBAL_GUARD_TOKEN = 'GLOBAL_GUARD_TOKEN';

    @Injectable()
    class GlobalAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['authorization'] === 'Bearer GLOBAL_KEY';
      }
    }

    @Global()
    @Module({
      providers: [{ provide: GLOBAL_GUARD_TOKEN, useClass: GlobalAuthGuard }],
      exports: [GLOBAL_GUARD_TOKEN],
    })
    class GlobalSecurityModule {}

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        GlobalSecurityModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-global-guard',
          guards: [GLOBAL_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 未带 token -> 403
    const resForbidden = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-guard')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 带 global token -> 200
    const resOk = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-guard')
      .set('authorization', 'Bearer GLOBAL_KEY')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);
  }, 15000);

  it('支持直接传入已实例化的守卫对象 (CanActivate 实例) 与未注册字符串 Token 的异常阻断', async () => {
    class PreinstantiatedGuard implements CanActivate {
      canActivate(): boolean {
        return true;
      }
    }
    const guardInstance = new PreinstantiatedGuard();

    // 1. 守卫实例正常放行
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-instance-guard',
          guards: [guardInstance],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const resOk = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-instance-guard')
      .send({ prompt: 'test' });
    expect(resOk.status).toBe(200);

    // 2. 未注册字符串 Token 触发阻断
    const moduleRefBad: TestingModule = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-unknown-str-guard',
          guards: ['TOTALLY_UNKNOWN_TOKEN'],
        }),
      ],
    }).compile();

    const appBad = moduleRefBad.createNestApplication();
    await appBad.init();
    appsToClose.push(appBad);

    const resBad = await request(appBad.getHttpServer())
      .post('/api/ai-agent/chat-unknown-str-guard')
      .send({ prompt: 'test' });
    expect(resBad.status).toBe(500);
  }, 15000);

  it('消费端类型检查：AiAgentModuleOptions 与 forRoot/forRootAsync 公开类型完全支持字符串 Token、Symbol、守卫类与实例', () => {
    @Injectable()
    class CustomGuardClass implements CanActivate {
      canActivate(): boolean {
        return true;
      }
    }
    const guardInstance = new CustomGuardClass();
    const strToken = 'CUSTOM_STR_TOKEN';
    const symToken = Symbol('CUSTOM_SYM_TOKEN');

    // 静态配置类型检查
    const staticOptions: AiAgentModuleOptions = {
      guards: [CustomGuardClass, guardInstance, strToken, symToken],
    };
    expect(staticOptions.guards).toHaveLength(4);

    // 异步配置类型检查
    const asyncOptions: AiAgentModuleAsyncOptions = {
      guards: [CustomGuardClass, guardInstance, strToken, symToken],
      useFactory: () => ({
        guards: [CustomGuardClass, guardInstance, strToken, symToken],
      }),
    };
    expect(asyncOptions.guards).toHaveLength(4);
  });

  it('真实管理端模块装配模式：多个全局模块控制器局部使用 JwtAuthGuard，仅 AuthModule 明确导出，AI 网关精准解析且无 Ambiguous 冲突', async () => {
    @Injectable()
    class HostJwtAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        if (req.headers.authorization === 'Bearer valid-jwt-token') {
          req.user = { id: 'user-001', tenantId: 'tenant-001' };
          return true;
        }
        throw new UnauthorizedException('Authentication required');
      }
    }

    // 1. 真实 AuthModule：导出 HostJwtAuthGuard
    @Module({
      providers: [HostJwtAuthGuard],
      exports: [HostJwtAuthGuard],
    })
    class HostAuthModule {}

    // 2. 模拟真实 AuditController 与 AuditModule：控制器局部标注 @UseGuards，但模块未导出
    @Controller('audit')
    @UseGuards(HostJwtAuthGuard)
    class AuditTestController {
      @Get('logs')
      getLogs() {
        return 'audit-logs';
      }
    }

    @Global()
    @Module({
      controllers: [AuditTestController],
    })
    class AuditTestGlobalModule {}

    // 3. 模拟真实 MessageModule：同样有局部控制器使用 HostJwtAuthGuard
    @Controller('message')
    @UseGuards(HostJwtAuthGuard)
    class MessageTestController {
      @Get('list')
      getList() {
        return 'msg-list';
      }
    }

    @Global()
    @Module({
      controllers: [MessageTestController],
    })
    class MessageTestGlobalModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        HostAuthModule,
        AuditTestGlobalModule,
        MessageTestGlobalModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-real-admin',
          imports: [HostAuthModule],
          guards: [HostJwtAuthGuard],
          modelFactory: () =>
            new MockLanguageModelV1({
              defaultObjectGenerationMode: 'json',
              doStream: async () => ({
                stream: new ReadableStream({
                  start(controller) {
                    controller.enqueue({
                      type: 'text-delta',
                      textDelta: 'real-admin-ok',
                    });
                    controller.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              }),
            }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 验证未登录请求拦截返回 401
    const unauthRes = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-real-admin')
      .send({ prompt: 'hello' });
    expect(unauthRes.status).toBe(401);

    // 验证已登录携带合规 Token 成功鉴权返回 200，绝不抛出 500 Ambiguous
    const authRes = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-real-admin')
      .set('Authorization', 'Bearer valid-jwt-token')
      .send({ prompt: 'hello' });
    expect(authRes.status).toBe(200);
    expect(authRes.text).toContain('real-admin-ok');
  }, 15000);

  it('多 AI 模块并存隔离验证：两个不同端点的 AiAgentModule 并存挂载，各自依据所属模块 imports 解析守卫互不串扰', async () => {
    @Injectable()
    class GuardForModuleA implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['x-auth-a'] === 'allowed-a';
      }
    }

    @Injectable()
    class GuardForModuleB implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        return req.headers['x-auth-b'] === 'allowed-b';
      }
    }

    @Module({
      providers: [GuardForModuleA],
      exports: [GuardForModuleA],
    })
    class SecurityModuleA {}

    @Module({
      providers: [GuardForModuleB],
      exports: [GuardForModuleB],
    })
    class SecurityModuleB {}

    const createDummyModel = (reply: string) =>
      new MockLanguageModelV1({
        defaultObjectGenerationMode: 'json',
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'text-delta',
                textDelta: reply,
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });

    const moduleRef = await Test.createTestingModule({
      imports: [
        SecurityModuleA,
        SecurityModuleB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/endpoint-a',
          imports: [SecurityModuleA],
          guards: [GuardForModuleA],
          modelFactory: () => createDummyModel('reply-a'),
        }),
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/endpoint-b',
          imports: [SecurityModuleB],
          guards: [GuardForModuleB],
          modelFactory: () => createDummyModel('reply-b'),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 1. 测试 Endpoint A
    const resAUnauth = await request(app.getHttpServer())
      .post('/api/ai-agent/endpoint-a')
      .send({ prompt: 'test' });
    expect(resAUnauth.status).toBe(403);

    const resAAuth = await request(app.getHttpServer())
      .post('/api/ai-agent/endpoint-a')
      .set('x-auth-a', 'allowed-a')
      .send({ prompt: 'test' });
    expect(resAAuth.status).toBe(200);
    expect(resAAuth.text).toContain('reply-a');

    // 2. 测试 Endpoint B (使用自己专属模块的 GuardForModuleB，不被 Endpoint A 影响)
    const resBUnauth = await request(app.getHttpServer())
      .post('/api/ai-agent/endpoint-b')
      .send({ prompt: 'test' });
    expect(resBUnauth.status).toBe(403);

    const resBAuth = await request(app.getHttpServer())
      .post('/api/ai-agent/endpoint-b')
      .set('x-auth-b', 'allowed-b')
      .send({ prompt: 'test' });
    expect(resBAuth.status).toBe(200);
    expect(resBAuth.text).toContain('reply-b');
  }, 15000);

  it('导入模块导出已注册的请求作用域守卫 (Scope.REQUEST) 时通过 resolvePerContext 正确解析', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class ExternalScopedGuard implements CanActivate {
      constructor(@Inject(REQUEST) private req: any) {}
      canActivate(): boolean {
        return this.req.headers['x-scoped-token'] === 'scoped-ok';
      }
    }

    @Module({
      providers: [ExternalScopedGuard],
      exports: [ExternalScopedGuard],
    })
    class ExternalScopedModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ExternalScopedModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-external-scoped',
          imports: [ExternalScopedModule],
          guards: [ExternalScopedGuard],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const resFail = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-external-scoped')
      .send({ prompt: 'test' });
    expect(resFail.status).toBe(403);

    const resPass = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-external-scoped')
      .set('x-scoped-token', 'scoped-ok')
      .send({ prompt: 'test' });
    expect(resPass.status).toBe(200);
  }, 15000);

  it('纯守卫类构造函数在依赖解析抛异常时由网关捕获并抛出清晰的报错', async () => {
    @Injectable()
    class CrashingGuard implements CanActivate {
      constructor() {
        throw new Error('INTENTIONAL_CRASH_IN_CONSTRUCTOR');
      }
      canActivate(): boolean {
        return true;
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-crashing-guard',
          guards: [CrashingGuard],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-crashing-guard')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('同一动态模块类创建多个不同配置实例时，AiAgentModule 精确匹配其导入的特定实例，不产生歧义', async () => {
    interface ConfigOptions {
      role: string;
    }

    class ConfigurableSecurityModule {
      static register(options: ConfigOptions): DynamicModule {
        @Injectable()
        class ConfigurableGuard implements CanActivate {
          canActivate(context: ExecutionContext): boolean {
            const req = context.switchToHttp().getRequest();
            return req.headers['x-role'] === options.role;
          }
        }

        return {
          module: ConfigurableSecurityModule,
          providers: [ConfigurableGuard],
          exports: [ConfigurableGuard],
        };
      }
    }

    const strictMod = ConfigurableSecurityModule.register({ role: 'admin' });
    const laxMod = ConfigurableSecurityModule.register({ role: 'guest' });

    // 宿主装配中同时存在两个不同配置的动态模块实例，但 AI 网关仅显式导入 strictMod
    const moduleRef = await Test.createTestingModule({
      imports: [
        strictMod,
        laxMod,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-dynamic-distinct',
          imports: [strictMod],
          guards: [(strictMod.providers![0] as any)],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 角色不匹配被拒绝
    const resForbidden = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-dynamic-distinct')
      .set('x-role', 'guest')
      .send({ prompt: 'test' });
    expect(resForbidden.status).toBe(403);

    // 角色匹配 strict 策略通过
    const resPass = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-dynamic-distinct')
      .set('x-role', 'admin')
      .send({ prompt: 'test' });
    expect(resPass.status).toBe(200);
  }, 15000);

  it('真实管理端装配：AuthModule 导出 JwtAuthGuard 与 TenantGuard 组合鉴权，覆盖未登录、缺少租户与合法登录访问', async () => {
    @Injectable()
    class HostJwtAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        const auth = req.headers['authorization'];
        if (!auth || !auth.startsWith('Bearer valid-jwt')) {
          throw new UnauthorizedException('未认证的访问请求');
        }
        req.user = { id: 'u1', tokenType: 'access', tenantId: req.headers['x-mock-tenant-id'] || 't-demo', membershipId: 'm1' };
        if (req.headers['x-test-no-tenant'] === 'true') {
          delete req.user.tenantId;
        }
        return true;
      }
    }

    @Injectable()
    class HostTenantGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        const user = req.user;
        if (!user || user.tokenType !== 'access' || !user.tenantId || !user.membershipId) {
          throw new UnauthorizedException('租户上下文缺失');
        }
        return true;
      }
    }

    @Controller('auth')
    class HostAuthController {
      @UseGuards(HostJwtAuthGuard)
      @Get('profile')
      profile() {
        return { ok: true };
      }
    }

    @Module({
      controllers: [HostAuthController],
      providers: [HostJwtAuthGuard, HostTenantGuard],
      exports: [HostJwtAuthGuard, HostTenantGuard],
    })
    class RealHostAuthModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        RealHostAuthModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-real-auth-tenant',
          imports: [RealHostAuthModule],
          guards: [HostJwtAuthGuard, HostTenantGuard],
          contextResolver: (req: any) => ({
            user: req.user,
            tenantId: req.user?.tenantId,
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 1. 未携带 Token 请求 -> 401
    const resNoToken = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-real-auth-tenant')
      .send({ prompt: 'test' });
    expect(resNoToken.status).toBe(401);

    // 2. 携带 Token 但未选择租户 -> 401 租户缺失
    const resNoTenant = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-real-auth-tenant')
      .set('authorization', 'Bearer valid-jwt')
      .set('x-test-no-tenant', 'true')
      .send({ prompt: 'test' });
    expect(resNoTenant.status).toBe(401);

    // 3. 携带完整 Token 与租户 -> 200 OK
    const resValid = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-real-auth-tenant')
      .set('authorization', 'Bearer valid-jwt')
      .set('x-mock-tenant-id', 't-test-123')
      .send({ prompt: 'test' });
    expect(resValid.status).toBe(200);
  }, 15000);

  it('两个全局模块导出同名守卫时抛出明确的歧义报错 (distinctGlobalLinks > 1)', async () => {
    @Injectable()
    class DuplicateGlobalGuard implements CanActivate {
      canActivate(): boolean {
        return true;
      }
    }

    @Global()
    @Module({
      providers: [DuplicateGlobalGuard],
      exports: [DuplicateGlobalGuard],
    })
    class GlobalModA {}

    @Global()
    @Module({
      providers: [DuplicateGlobalGuard],
      exports: [DuplicateGlobalGuard],
    })
    class GlobalModB {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        GlobalModA,
        GlobalModB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-global-ambiguous',
          guards: [DuplicateGlobalGuard],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-ambiguous')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('forRootAsync useFactory 返回不一致的 endpoint 时抛出异常', async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-static-ep',
            useFactory: (() => ({
              endpoint: 'api/ai-agent/different-ep',
            })) as any,
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/endpoint/);
  }, 15000);

  it('forRootAsync useFactory 动态返回工厂类与纯函数时正常解析', async () => {
    class DynamicFactoryClass implements AiAgentModelFactory {
      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'dyn-class' });
                c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-dyn-factory-class',
          useFactory: () => ({
            modelFactory: DynamicFactoryClass,
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-dyn-factory-class')
      .send({ prompt: 'test' });
    expect(res.status).toBe(200);

    // 验证纯函数工厂分支
    const moduleRefFn = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-dyn-factory-fn',
          useFactory: () => ({
            modelFactory: () =>
              new MockLanguageModelV1({
                doStream: async () => ({
                  stream: new ReadableStream({
                    start(c) {
                      c.enqueue({ type: 'text-delta', textDelta: 'dyn-fn' });
                      c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                      c.close();
                    },
                  }),
                  rawCall: { rawPrompt: null, rawSettings: {} },
                }),
              }),
          }),
        }),
      ],
    }).compile();

    const appFn = moduleRefFn.createNestApplication();
    await appFn.init();
    appsToClose.push(appFn);

    const resFn = await request(appFn.getHttpServer())
      .post('/api/ai-agent/chat-dyn-factory-fn')
      .send({ prompt: 'test' });
    expect(resFn.status).toBe(200);
  }, 15000);

  it('多个显式导入模块重复导出同名守卫时抛出歧义报错 (distinctImportedLinks > 1)', async () => {
    const SHARED_TOKEN = 'SHARED_TOKEN_DUPLICATE';
    @Injectable()
    class Guard1 implements CanActivate { canActivate() { return true; } }
    @Injectable()
    class Guard2 implements CanActivate { canActivate() { return true; } }

    @Module({ providers: [{ provide: SHARED_TOKEN, useClass: Guard1 }], exports: [SHARED_TOKEN] })
    class ImportedMod1 {}

    @Module({ providers: [{ provide: SHARED_TOKEN, useClass: Guard2 }], exports: [SHARED_TOKEN] })
    class ImportedMod2 {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ImportedMod1,
        ImportedMod2,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-distinct-imported-ambiguous',
          imports: [ImportedMod1, ImportedMod2],
          guards: [SHARED_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-distinct-imported-ambiguous')
      .send({ prompt: 'test' });
    expect(res.status).toBe(500);
  }, 15000);

  it('模块内部私有依赖未重导出时严禁穿透访问守卫；通过 exports 明确重导出时可正常访问', async () => {
    @Injectable()
    class PrivateGuard implements CanActivate {
      canActivate() { return true; }
    }

    @Module({
      providers: [PrivateGuard],
      exports: [PrivateGuard],
    })
    class PrivateInternalModule {}

    // 仅内部 imports PrivateInternalModule，但未在 exports 中重导出
    @Module({
      imports: [PrivateInternalModule],
      exports: [],
    })
    class NonExportingHostModule {}

    // 明确在 exports 中重导出 PrivateInternalModule
    @Module({
      imports: [PrivateInternalModule],
      exports: [PrivateInternalModule],
    })
    class ReExportingHostModule {}

    // 1. 未重导出时：访问被拦截并抛出 500 (未导入未授权守卫)
    const moduleRefBlocked = await Test.createTestingModule({
      imports: [
        NonExportingHostModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-private-blocked',
          imports: [NonExportingHostModule],
          guards: [PrivateGuard],
        }),
      ],
    }).compile();

    const appBlocked = moduleRefBlocked.createNestApplication();
    await appBlocked.init();
    appsToClose.push(appBlocked);

    const resBlocked = await request(appBlocked.getHttpServer())
      .post('/api/ai-agent/chat-private-blocked')
      .send({ prompt: 'test' });
    expect(resBlocked.status).toBe(500);

    // 2. 明确重导出时：允许正常访问
    const moduleRefAllowed = await Test.createTestingModule({
      imports: [
        ReExportingHostModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-reexported-allowed',
          imports: [ReExportingHostModule],
          guards: [PrivateGuard],
        }),
      ],
    }).compile();

    const appAllowed = moduleRefAllowed.createNestApplication();
    await appAllowed.init();
    appsToClose.push(appAllowed);

    const resAllowed = await request(appAllowed.getHttpServer())
      .post('/api/ai-agent/chat-reexported-allowed')
      .send({ prompt: 'test' });
    expect(resAllowed.status).toBe(200);
  }, 15000);

  it('两个全局模块导出同名守卫时，通过 imports 显式指定目标全局模块成功消除歧义', async () => {
    const GLOBAL_GUARD_TOKEN = 'GLOBAL_GUARD_TOKEN_DISAMBIGUATION';

    @Injectable()
    class GuardA implements CanActivate {
      canActivate(ctx: ExecutionContext) {
        ctx.switchToHttp().getResponse().header('x-guard-run', 'GuardA');
        return true;
      }
    }

    @Injectable()
    class GuardB implements CanActivate {
      canActivate(ctx: ExecutionContext) {
        ctx.switchToHttp().getResponse().header('x-guard-run', 'GuardB');
        return true;
      }
    }

    @Global()
    @Module({
      providers: [{ provide: GLOBAL_GUARD_TOKEN, useClass: GuardA }],
      exports: [GLOBAL_GUARD_TOKEN],
    })
    class GlobalModA {}

    @Global()
    @Module({
      providers: [{ provide: GLOBAL_GUARD_TOKEN, useClass: GuardB }],
      exports: [GLOBAL_GUARD_TOKEN],
    })
    class GlobalModB {}

    // 显式在 imports 中声明 GlobalModA，消除歧义
    const moduleRef = await Test.createTestingModule({
      imports: [
        GlobalModA,
        GlobalModB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-global-disambiguated',
          imports: [GlobalModA],
          guards: [GLOBAL_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-disambiguated')
      .send({ prompt: 'test' });
    expect(res.status).toBe(200);
    expect(res.headers['x-guard-run']).toBe('GuardA');
  }, 15000);

  it('函数式模型工厂完整接收到请求 body 与已认证/解析的 context (含 user 与 tenantId)', async () => {
    let capturedBodySync: any = null;
    let capturedContextSync: any = null;

    let capturedBodyAsync: any = null;
    let capturedContextAsync: any = null;

    // 1. 同步 forRoot 配置函数式工厂
    const moduleRefSync = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-functional-sync',
          contextResolver: (req) => ({
            user: { id: 'u100', role: 'admin' },
            tenantId: 'tenant-sync-100',
            req,
          }),
          modelFactory: (body, context) => {
            capturedBodySync = body;
            capturedContextSync = context;
            return new MockLanguageModelV1({
              doStream: async () => ({
                stream: new ReadableStream({
                  start(c) {
                    c.enqueue({ type: 'text-delta', textDelta: `tenant=${context?.tenantId}` });
                    c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                    c.close();
                  },
                }),
                rawCall: { rawPrompt: null, rawSettings: {} },
              }),
            });
          },
        }),
      ],
    }).compile();

    const appSync = moduleRefSync.createNestApplication();
    await appSync.init();
    appsToClose.push(appSync);

    const resSync = await request(appSync.getHttpServer())
      .post('/api/ai-agent/chat-functional-sync')
      .send({ prompt: 'hello-sync', extraField: 'val-1' });

    expect(resSync.status).toBe(200);
    expect(resSync.text).toContain('tenant=tenant-sync-100');
    expect(capturedBodySync?.prompt).toBe('hello-sync');
    expect(capturedBodySync?.extraField).toBe('val-1');
    expect(capturedContextSync?.tenantId).toBe('tenant-sync-100');
    expect(capturedContextSync?.user?.id).toBe('u100');

    // 2. 异步 forRootAsync 配置函数式工厂
    const moduleRefAsync = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-functional-async',
          useFactory: () => ({
            contextResolver: (req: any) => ({
              user: { id: 'u200', role: 'member' },
              tenantId: 'tenant-async-200',
              req,
            }),
            modelFactory: (body: any, context?: any) => {
              capturedBodyAsync = body;
              capturedContextAsync = context;
              return new MockLanguageModelV1({
                doStream: async () => ({
                  stream: new ReadableStream({
                    start(c) {
                      c.enqueue({ type: 'text-delta', textDelta: `async-tenant=${context?.tenantId}` });
                      c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                      c.close();
                    },
                  }),
                  rawCall: { rawPrompt: null, rawSettings: {} },
                }),
              });
            },
          }),
        }),
      ],
    }).compile();

    const appAsync = moduleRefAsync.createNestApplication();
    await appAsync.init();
    appsToClose.push(appAsync);

    const resAsync = await request(appAsync.getHttpServer())
      .post('/api/ai-agent/chat-functional-async')
      .send({ prompt: 'hello-async', customKey: 'custom-val' });

    expect(resAsync.status).toBe(200);
    expect(resAsync.text).toContain('async-tenant=tenant-async-200');
    expect(capturedBodyAsync?.prompt).toBe('hello-async');
    expect(capturedBodyAsync?.customKey).toBe('custom-val');
    expect(capturedContextAsync?.tenantId).toBe('tenant-async-200');
    expect(capturedContextAsync?.user?.id).toBe('u200');
  }, 20000);

  it('同一动态模块类、同一守卫 Token、不同策略配置时，AI 网关精确选用所属模块 imports 导入的实例，隔离外部未导入实例', async () => {
    const CONFIG_GUARD_TOKEN = 'CONFIG_GUARD_TOKEN_TEST';

    class DynamicConfigurableGuard implements CanActivate {
      constructor(private readonly mode: 'strict' | 'loose') {}
      canActivate(context: ExecutionContext): boolean {
        context.switchToHttp().getResponse().header('x-guard-mode', this.mode);
        if (this.mode === 'strict') {
          throw new UnauthorizedException('严格模式拒绝访问');
        }
        return true;
      }
    }

    class ConfigurableGuardModule {
      static register(mode: 'strict' | 'loose'): DynamicModule {
        return {
          module: ConfigurableGuardModule,
          providers: [
            {
              provide: CONFIG_GUARD_TOKEN,
              useValue: new DynamicConfigurableGuard(mode),
            },
          ],
          exports: [CONFIG_GUARD_TOKEN],
        };
      }
    }

    const looseModule = ConfigurableGuardModule.register('loose');
    const strictModule = ConfigurableGuardModule.register('strict');

    // 宿主全局引入 loose 配置，但 AI 模块在 imports 中明确指定 strict 配置
    const moduleRef = await Test.createTestingModule({
      imports: [
        looseModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-dynamic-instance-isolation',
          imports: [strictModule],
          guards: [CONFIG_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-dynamic-instance-isolation')
      .send({ prompt: 'test' });

    // 必须执行 AI 模块导入的 strict 实例（返回 401），绝不能误选外部 loose 实例（200）
    expect(res.status).toBe(401);
    expect(res.headers['x-guard-mode']).toBe('strict');
  }, 15000);

  it('两个全局动态模块 (@Global) 使用同一守卫 Token、不同策略配置时，通过 imports 显式指定其一成功消除歧义', async () => {
    const GLOBAL_DYN_TOKEN = 'GLOBAL_DYN_GUARD_TOKEN';

    class GlobalDynConfigGuard implements CanActivate {
      constructor(private readonly mode: 'strict' | 'loose') {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-dyn-mode', this.mode);
        if (this.mode === 'strict') {
          throw new UnauthorizedException('严格全局模式拒绝');
        }
        return true;
      }
    }

    @Global()
    @Module({})
    class GlobalDynGuardModule {
      static register(mode: 'strict' | 'loose'): DynamicModule {
        return {
          module: GlobalDynGuardModule,
          providers: [
            {
              provide: GLOBAL_DYN_TOKEN,
              useValue: new GlobalDynConfigGuard(mode),
            },
          ],
          exports: [GLOBAL_DYN_TOKEN],
        };
      }
    }

    const looseGlobal = GlobalDynGuardModule.register('loose');
    const strictGlobal = GlobalDynGuardModule.register('strict');

    const moduleRef = await Test.createTestingModule({
      imports: [
        looseGlobal,
        strictGlobal,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-global-dyn-disambiguation',
          imports: [strictGlobal],
          guards: [GLOBAL_DYN_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-dyn-disambiguation')
      .send({ prompt: 'test' });

    expect(res.status).toBe(401);
    expect(res.headers['x-dyn-mode']).toBe('strict');
  }, 15000);

  it('forRootAsync useFactory 动态返回 Provider 描述对象时在运行时由容器安全解析或友好拒绝', async () => {
    @Injectable()
    class AsyncDepConfigService {
      getPrefix() { return 'DEPS_OK'; }
    }

    @Injectable()
    class ClassFromProviderModelFactory implements AiAgentModelFactory {
      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: 'useClass-provider-ok' });
                c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    @Module({
      providers: [AsyncDepConfigService],
      exports: [AsyncDepConfigService],
    })
    class AsyncDepModule {}

    // 1. useFactory 返回 { provide, useClass } 成功通过容器实例化
    const moduleRefClass = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-provider-useclass',
          useFactory: () => ({
            modelFactory: {
              provide: 'ANY_TOKEN',
              useClass: ClassFromProviderModelFactory,
            } as any,
          }),
        }),
      ],
    }).compile();

    const appClass = moduleRefClass.createNestApplication();
    await appClass.init();
    appsToClose.push(appClass);

    const resClass = await request(appClass.getHttpServer())
      .post('/api/ai-agent/chat-provider-useclass')
      .send({ prompt: 'test' });
    expect(resClass.status).toBe(200);
    expect(resClass.text).toContain('useClass-provider-ok');

    // 1.1 useFactory 返回 { provide, useValue }
    const moduleRefValue = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-provider-usevalue',
          useFactory: () => ({
            modelFactory: {
              provide: 'VAL_TOKEN',
              useValue: new ClassFromProviderModelFactory(),
            } as any,
          }),
        }),
      ],
    }).compile();

    const appValue = moduleRefValue.createNestApplication();
    await appValue.init();
    appsToClose.push(appValue);

    const resValue = await request(appValue.getHttpServer())
      .post('/api/ai-agent/chat-provider-usevalue')
      .send({ prompt: 'test' });
    expect(resValue.status).toBe(200);
    expect(resValue.text).toContain('useClass-provider-ok');

    // 2. 顶层 options.modelFactory 声明复杂 Provider (useFactory + inject)：由 Nest 容器原生管理依赖和模块隔离
    const moduleRefTopLevel = await Test.createTestingModule({
      imports: [
        AsyncDepModule,
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-provider-top-level',
          imports: [AsyncDepModule],
          modelFactory: {
            provide: 'DEP_FACTORY_TOKEN',
            useFactory: (dep: AsyncDepConfigService) => {
              const prefix = dep.getPrefix();
              return {
                createModel: async () => new MockLanguageModelV1({
                  doStream: async () => ({
                    stream: new ReadableStream({
                      start(c) {
                        c.enqueue({ type: 'text-delta', textDelta: `useFactory-${prefix}` });
                        c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                        c.close();
                      },
                    }),
                    rawCall: { rawPrompt: null, rawSettings: {} },
                  }),
                }),
              };
            },
            inject: [AsyncDepConfigService],
          },
        }),
      ],
    }).compile();

    const appTopLevel = moduleRefTopLevel.createNestApplication();
    await appTopLevel.init();
    appsToClose.push(appTopLevel);

    const resTopLevel = await request(appTopLevel.getHttpServer())
      .post('/api/ai-agent/chat-provider-top-level')
      .send({ prompt: 'test' });
    expect(resTopLevel.status).toBe(200);
    expect(resTopLevel.text).toContain('useFactory-DEPS_OK');

    // 3. useFactory 内部返回未支持的 useFactory Provider 时在编译初始化时抛出清晰错误指引
    await expect(
      Test.createTestingModule({
        imports: [
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-provider-unsupported',
            useFactory: () => ({
              modelFactory: {
                provide: 'UNSUPPORTED',
                useFactory: () => ({ createModel: () => null as any }),
              } as any,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Dynamic Provider descriptors with 'useFactory'/);
  }, 20000);

  it('两个全局动态模块分别通过 useFactory 或不同内部 imports 配置创建时，显式导入成功消除歧义', async () => {
    const GLOBAL_TOKEN_FACTORY = 'GLOBAL_FACTORY_GUARD_TOKEN';

    class DynFactoryGuard implements CanActivate {
      constructor(private readonly label: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-dyn-label', this.label);
        if (this.label === 'fail') {
          throw new UnauthorizedException('Factory Guard 阻断');
        }
        return true;
      }
    }

    @Injectable()
    class SubDepA {
      getLabel() { return 'pass'; }
    }
    @Module({ providers: [SubDepA], exports: [SubDepA] })
    class SubModA {}

    @Injectable()
    class SubDepB {
      getLabel() { return 'fail'; }
    }
    @Module({ providers: [SubDepB], exports: [SubDepB] })
    class SubModB {}

    @Global()
    @Module({})
    class ConfigurableGlobalDynModule {
      static forFeature(subMod: any, depCls: any): DynamicModule {
        return {
          module: ConfigurableGlobalDynModule,
          imports: [subMod],
          providers: [
            {
              provide: GLOBAL_TOKEN_FACTORY,
              useFactory: (dep: any) => new DynFactoryGuard(dep.getLabel()),
              inject: [depCls],
            },
          ],
          exports: [GLOBAL_TOKEN_FACTORY],
        };
      }
    }

    const dynModPass = ConfigurableGlobalDynModule.forFeature(SubModA, SubDepA);
    const dynModFail = ConfigurableGlobalDynModule.forFeature(SubModB, SubDepB);

    const moduleRef = await Test.createTestingModule({
      imports: [
        dynModPass,
        dynModFail,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-global-dyn-usefactory',
          imports: [dynModPass],
          guards: [GLOBAL_TOKEN_FACTORY],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-global-dyn-usefactory')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    expect(res.headers['x-dyn-label']).toBe('pass');
  }, 15000);

  it('模型工厂支持 Scope.REQUEST / REQUEST 注入并在顶层声明原生解析，而在异步 useFactory 内部返回时被明确拒绝', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class RequestScopedModelFactory implements AiAgentModelFactory {
      constructor(@Inject(REQUEST) private readonly req: any) {}

      async createModel() {
        const headerVal = this.req?.headers?.['x-custom-tenant'] || 'no-tenant';
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: 'text-delta', textDelta: `req-scoped:${headerVal}` });
                c.enqueue({ type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } });
                c.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    // 1. 顶层 options.modelFactory 声明支持请求作用域工厂与 REQUEST 注入
    const moduleRefTopLevel = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-req-scope-top-level',
          modelFactory: RequestScopedModelFactory,
        }),
      ],
    }).compile();

    const appTopLevel = moduleRefTopLevel.createNestApplication();
    await appTopLevel.init();
    appsToClose.push(appTopLevel);

    const resTopLevel = await request(appTopLevel.getHttpServer())
      .post('/api/ai-agent/chat-req-scope-top-level')
      .set('x-custom-tenant', 'tenant-888')
      .send({ prompt: 'test' });

    expect(resTopLevel.status).toBe(200);
    expect(resTopLevel.text).toContain('req-scoped:tenant-888');

    // 2. 异步 useFactory() 动态返回请求作用域工厂类时在应用编译启动时明确友好拒绝
    await expect(
      Test.createTestingModule({
        imports: [
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-req-scope-unsupported',
            useFactory: () => ({
              modelFactory: RequestScopedModelFactory,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'RequestScopedModelFactory' cannot be resolved dynamically/);
  }, 20000);

  it('在 Nest deep-hash 模块算法配置下，全局动态模块双实例显式导入依然能够精准消除歧义，且守卫状态变更后连续请求稳定生效', async () => {
    const DEEP_HASH_GUARD_TOKEN = 'DEEP_HASH_GUARD_TOKEN';

    class DeepHashGuard implements CanActivate {
      private callCount = 0;
      constructor(private readonly tag: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        this.callCount++;
        ctx.switchToHttp().getResponse().header('x-deep-hash-tag', `${this.tag}-${this.callCount}`);
        if (this.tag === 'deny') {
          throw new UnauthorizedException('Deep-hash Guard 阻断');
        }
        return true;
      }
    }

    @Global()
    @Module({})
    class DeepHashDynModule {
      static register(tag: string): DynamicModule {
        return {
          module: DeepHashDynModule,
          providers: [
            {
              provide: DEEP_HASH_GUARD_TOKEN,
              useValue: new DeepHashGuard(tag),
            },
          ],
          exports: [DEEP_HASH_GUARD_TOKEN],
        };
      }
    }

    const dynAllow = DeepHashDynModule.register('allow');
    const dynDeny = DeepHashDynModule.register('deny');

    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          dynAllow,
          dynDeny,
          AiAgentModule.forRoot({
            endpoint: 'api/ai-agent/chat-deep-hash-disambiguation',
            imports: [dynAllow],
            guards: [DEEP_HASH_GUARD_TOKEN],
          }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 连续两次请求验证：即使内部状态 (callCount) 发生变化，装配期确立的模块对应关系依然稳定生效
    const res1 = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-deep-hash-disambiguation')
      .send({ prompt: 'test-1' });

    expect(res1.status).toBe(200);
    expect(res1.headers['x-deep-hash-tag']).toBe('allow-1');

    const res2 = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-deep-hash-disambiguation')
      .send({ prompt: 'test-2' });

    expect(res2.status).toBe(200);
    expect(res2.headers['x-deep-hash-tag']).toBe('allow-2');
  }, 15000);

  it('异步工厂对属性注入 REQUEST、间接请求作用域依赖、自定义 Token 与 useClass 描述对象均能准确拦截', async () => {
    const CUSTOM_SCOPED_TOKEN = Symbol('CUSTOM_SCOPED_TOKEN');

    @Injectable({ scope: Scope.REQUEST })
    class InnerRequestScopedService {
      getGreeting() { return 'hello-inner'; }
    }

    // 属性注入 REQUEST
    @Injectable()
    class PropertyInjectedModelFactory implements AiAgentModelFactory {
      @Inject(REQUEST)
      private readonly req: any;

      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    // 间接依赖请求作用域服务
    @Injectable()
    class IndirectRequestScopedModelFactory implements AiAgentModelFactory {
      constructor(@Inject(InnerRequestScopedService) private readonly innerService: InnerRequestScopedService) {}

      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    // 自定义 Token 注入请求作用域服务
    @Injectable()
    class CustomTokenModelFactory implements AiAgentModelFactory {
      constructor(@Inject(CUSTOM_SCOPED_TOKEN) private readonly innerService: any) {}

      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    @Module({
      providers: [
        InnerRequestScopedService,
        { provide: CUSTOM_SCOPED_TOKEN, useExisting: InnerRequestScopedService },
      ],
      exports: [InnerRequestScopedService, CUSTOM_SCOPED_TOKEN],
    })
    class InnerDepModule {}

    // 1. 属性注入 REQUEST 的工厂类在 useFactory 中被拦截
    await expect(
      Test.createTestingModule({
        imports: [
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-prop-inject',
            useFactory: () => ({
              modelFactory: PropertyInjectedModelFactory,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'PropertyInjectedModelFactory'/);

    // 2. 间接依赖请求作用域服务的工厂类在 useFactory 中被拦截
    await expect(
      Test.createTestingModule({
        imports: [
          InnerDepModule,
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-indirect-inject',
            imports: [InnerDepModule],
            useFactory: () => ({
              modelFactory: IndirectRequestScopedModelFactory,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'IndirectRequestScopedModelFactory'/);

    // 3. 自定义 Token 依赖请求作用域服务的工厂类在 useFactory 中被拦截
    await expect(
      Test.createTestingModule({
        imports: [
          InnerDepModule,
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-custom-token-inject',
            imports: [InnerDepModule],
            useFactory: () => ({
              modelFactory: CustomTokenModelFactory,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'CustomTokenModelFactory'/);

    // 4. useClass 描述对象传入请求作用域类同样被拦截
    await expect(
      Test.createTestingModule({
        imports: [
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-useclass-scoped',
            useFactory: () => ({
              modelFactory: {
                provide: 'TOKEN',
                useClass: PropertyInjectedModelFactory,
              } as any,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'PropertyInjectedModelFactory'/);
  }, 20000);

  it('deep-hash 模式下，共享 useValue 守卫在首次 AI 请求前已被其他调用修改状态，装配期固化映射免疫 Token 漂移', async () => {
    const PRE_MUTATED_GUARD_TOKEN = 'PRE_MUTATED_GUARD_TOKEN';

    class PreMutatedStatefulGuard implements CanActivate {
      public callCount = 0;
      constructor(public readonly name: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        this.callCount++;
        ctx.switchToHttp().getResponse().header('x-guard-run-count', `${this.name}:${this.callCount}`);
        return true;
      }
    }

    const statefulGuardInstance = new PreMutatedStatefulGuard('early-mutated');

    @Global()
    @Module({})
    class StatefulDynModule {
      static register(): DynamicModule {
        return {
          module: StatefulDynModule,
          providers: [
            {
              provide: PRE_MUTATED_GUARD_TOKEN,
              useValue: statefulGuardInstance,
            },
          ],
          exports: [PRE_MUTATED_GUARD_TOKEN],
        };
      }
    }

    const dynMod = StatefulDynModule.register();

    // 宿主装配 AI 模块，显式导入 dynMod
    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          dynMod,
          AiAgentModule.forRoot({
            endpoint: 'api/ai-agent/chat-pre-mutated-guard',
            imports: [dynMod],
            guards: [PRE_MUTATED_GUARD_TOKEN],
          }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    // 在首个 AI 请求到达之前，模拟其他路由或逻辑多次触发并修改守卫对象的内部状态
    statefulGuardInstance.callCount = 10;
    (statefulGuardInstance as any).extraRuntimeProp = 'mutated-before-first-ai-request';

    // 发起首次 AI 网关请求：装配期绑定的唯一标识与 onModuleInit 固化映射必须生效，绝不因状态变更引发 500
    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-pre-mutated-guard')
      .send({ prompt: 'test-pre-mutated' });

    expect(res.status).toBe(200);
    expect(res.headers['x-guard-run-count']).toBe('early-mutated:11');
  }, 15000);

  it('同一 Token 在已导入和未导入模块中具有不同作用域时，按当前 AI 模块实际解析范围精准检查 Provider 作用域', async () => {
    const SHARED_SCOPE_TOKEN = Symbol('SHARED_SCOPE_TOKEN');

    // 1. 未导入模块注册为 REQUEST 作用域，已导入模块注册为单例 (DEFAULT)
    @Injectable({ scope: Scope.REQUEST })
    class UnimportedRequestService {
      getValue() { return 'unimported-request'; }
    }

    @Injectable()
    class ImportedSingletonService {
      getValue() { return 'imported-singleton'; }
    }

    @Module({
      providers: [
        { provide: SHARED_SCOPE_TOKEN, useClass: UnimportedRequestService },
      ],
      exports: [SHARED_SCOPE_TOKEN],
    })
    class UnimportedModuleWithRequestScope {}

    @Module({
      providers: [
        { provide: SHARED_SCOPE_TOKEN, useClass: ImportedSingletonService },
      ],
      exports: [SHARED_SCOPE_TOKEN],
    })
    class ImportedModuleWithSingletonScope {}

    @Injectable()
    class FactoryInjectingSharedToken implements AiAgentModelFactory {
      constructor(@Inject(SHARED_SCOPE_TOKEN) private readonly service: any) {}
      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    // AI 模块仅导入单例模块：此时在 AI 模块作用域内 SHARED_SCOPE_TOKEN 是单例，应当正常放行，绝不被外部未导入模块的 REQUEST 作用域误判
    const moduleRefAllowed = await Test.createTestingModule({
      imports: [
        UnimportedModuleWithRequestScope,
        ImportedModuleWithSingletonScope,
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-scoped-token-singleton',
          imports: [ImportedModuleWithSingletonScope],
          useFactory: () => ({
            modelFactory: FactoryInjectingSharedToken,
          }),
        }),
      ],
    }).compile();

    const appAllowed = moduleRefAllowed.createNestApplication();
    await appAllowed.init();
    appsToClose.push(appAllowed);

    const resAllowed = await request(appAllowed.getHttpServer())
      .post('/api/ai-agent/chat-scoped-token-singleton')
      .send({ prompt: 'test' });
    expect(resAllowed.status).toBe(200);

    // 2. 反向验证：AI 模块导入的是 REQUEST 作用域模块，外部未导入模块为单例：此时必须准确拦截报错
    await expect(
      Test.createTestingModule({
        imports: [
          ImportedModuleWithSingletonScope,
          UnimportedModuleWithRequestScope,
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-scoped-token-rejection',
            imports: [UnimportedModuleWithRequestScope],
            useFactory: () => ({
              modelFactory: FactoryInjectingSharedToken,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'FactoryInjectingSharedToken'/);
  }, 20000);

  it('工厂通过 @Inject(forwardRef(() => token)) 依赖请求作用域服务时，正确解包 forwardRef 并精准拦截', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class ForwardReferencedScopedService {
      getScope() { return 'scoped'; }
    }

    @Injectable()
    class ForwardRefFactoryClass implements AiAgentModelFactory {
      constructor(
        @Inject(forwardRef(() => ForwardReferencedScopedService))
        private readonly scopedService: any,
      ) {}

      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    @Module({
      providers: [ForwardReferencedScopedService],
      exports: [ForwardReferencedScopedService],
    })
    class ForwardRefDepModule {}

    await expect(
      Test.createTestingModule({
        imports: [
          ForwardRefDepModule,
          AiAgentModule.forRootAsync({
            endpoint: 'api/ai-agent/chat-forward-ref-scoped',
            imports: [ForwardRefDepModule],
            useFactory: () => ({
              modelFactory: ForwardRefFactoryClass,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toThrow(/Request-scoped model factory class 'ForwardRefFactoryClass'/);
  }, 20000);

  it('构造参数通过 @Inject 显式指向单例时，优先覆盖同位置的请求作用域类型注解，合法工厂正常通过', async () => {
    const SINGLETON_TOKEN = Symbol('SINGLETON_TOKEN');

    @Injectable({ scope: Scope.REQUEST })
    class ActualRequestScopedType {
      getRequestId() { return 'req-123'; }
    }

    @Injectable()
    class SingletonServiceImplementation {
      getSingletonId() { return 'singleton-456'; }
    }

    // 工厂类的 TS 类型标注为 ActualRequestScopedType，但显式使用 @Inject(SINGLETON_TOKEN)
    @Injectable()
    class ParamOverrideFactoryClass implements AiAgentModelFactory {
      constructor(
        @Inject(SINGLETON_TOKEN)
        private readonly service: ActualRequestScopedType,
      ) {}

      async createModel() {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({ start: (c) => c.close() }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    @Module({
      providers: [
        ActualRequestScopedType,
        { provide: SINGLETON_TOKEN, useClass: SingletonServiceImplementation },
      ],
      exports: [ActualRequestScopedType, SINGLETON_TOKEN],
    })
    class MixedDepModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        MixedDepModule,
        AiAgentModule.forRootAsync({
          endpoint: 'api/ai-agent/chat-param-override',
          imports: [MixedDepModule],
          useFactory: () => ({
            modelFactory: ParamOverrideFactoryClass,
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-param-override')
      .send({ prompt: 'test' });
    expect(res.status).toBe(200);
  }, 20000);

  it('以 Promise 形式导入全局动态模块时，异步解析后正确建立模块映射并消除多个全局守卫实例的歧义', async () => {
    const PROMISE_GLOBAL_TOKEN = 'PROMISE_GLOBAL_GUARD_TOKEN';

    class PromiseGlobalGuard implements CanActivate {
      constructor(public readonly mode: 'allow' | 'deny') {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-promise-mode', this.mode);
        if (this.mode === 'deny') {
          throw new UnauthorizedException('Promise Global 拒绝');
        }
        return true;
      }
    }

    @Global()
    @Module({})
    class PromiseGlobalDynModule {
      static async registerAsync(mode: 'allow' | 'deny'): Promise<DynamicModule> {
        return {
          module: PromiseGlobalDynModule,
          providers: [
            {
              provide: PROMISE_GLOBAL_TOKEN,
              useValue: new PromiseGlobalGuard(mode),
            },
          ],
          exports: [PROMISE_GLOBAL_TOKEN],
        };
      }
    }

    const dynAllowPromise = PromiseGlobalDynModule.registerAsync('allow');
    const dynDenyPromise = PromiseGlobalDynModule.registerAsync('deny');

    const moduleRef = await Test.createTestingModule({
      imports: [
        dynAllowPromise,
        dynDenyPromise,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-promise-global-disambiguated',
          imports: [dynAllowPromise],
          guards: [PROMISE_GLOBAL_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-promise-global-disambiguated')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    expect(res.headers['x-promise-mode']).toBe('allow');
  }, 20000);

  it('异步导入 Promise 拒绝时，错误沿模块导入链正常传播，不会产生未捕获的 unhandledRejection', async () => {
    let unhandledTriggered = false;
    const unhandledListener = () => {
      unhandledTriggered = true;
    };
    process.on('unhandledRejection', unhandledListener);

    const rejectingPromise = Promise.reject(new Error('Async module import rejected'));

    try {
      await expect(
        Test.createTestingModule({
          imports: [
            AiAgentModule.forRoot({
              endpoint: 'api/ai-agent/chat-rejected-promise',
              imports: [rejectingPromise],
            }),
          ],
        }).compile(),
      ).rejects.toThrow('Async module import rejected');
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.removeListener('unhandledRejection', unhandledListener);
    }

    expect(unhandledTriggered).toBe(false);
  }, 20000);

  it('通过 forwardRef 显式导入全局模块时，能够正确消歧并匹配该模块导出的守卫', async () => {
    const SHARED_FORWARD_GUARD_TOKEN = 'SHARED_FORWARD_GUARD_TOKEN';

    class ForwardDisambiguatedGuard implements CanActivate {
      constructor(public readonly tag: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-guard-tag', this.tag);
        return true;
      }
    }

    @Global()
    @Module({
      providers: [
        {
          provide: SHARED_FORWARD_GUARD_TOKEN,
          useValue: new ForwardDisambiguatedGuard('selected-target'),
        },
      ],
      exports: [SHARED_FORWARD_GUARD_TOKEN],
    })
    class TargetGlobalModule {}

    @Global()
    @Module({
      providers: [
        {
          provide: SHARED_FORWARD_GUARD_TOKEN,
          useValue: new ForwardDisambiguatedGuard('other-candidate'),
        },
      ],
      exports: [SHARED_FORWARD_GUARD_TOKEN],
    })
    class OtherGlobalModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        TargetGlobalModule,
        OtherGlobalModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-forward-ref-global',
          imports: [forwardRef(() => TargetGlobalModule)],
          guards: [SHARED_FORWARD_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-forward-ref-global')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    expect(res.headers['x-guard-tag']).toBe('selected-target');
  }, 20000);

  it('在模块声明阶段使用 forwardRef 引入尚未初始化的模块（循环依赖）时，不会提前执行 forwardRef 回调导致 ReferenceError', async () => {
    let CircularDepModuleLater: any;

    expect(() => {
      AiAgentModule.forRoot({
        endpoint: 'api/ai-agent/chat-circular-deferred',
        imports: [
          forwardRef(() => {
            if (!CircularDepModuleLater) {
              throw new ReferenceError('Cannot access CircularDepModuleLater before initialization');
            }
            return CircularDepModuleLater;
          }),
        ],
      });

      AiAgentModule.forRootAsync({
        endpoint: 'api/ai-agent/chat-circular-async-deferred',
        imports: [
          forwardRef(() => {
            if (!CircularDepModuleLater) {
              throw new ReferenceError('Cannot access CircularDepModuleLater before initialization');
            }
            return CircularDepModuleLater;
          }),
        ],
        useFactory: () => ({}),
      });
    }).not.toThrow();

    @Module({})
    class ActualCircularModule {}
    CircularDepModuleLater = ActualCircularModule;
  });

  it('在 deep-hash 模式下，通过 forwardRef 显式导入全局动态模块时，延迟标记与身份映射依然能够精准消除歧义', async () => {
    const DEEP_HASH_FWD_TOKEN = 'DEEP_HASH_FWD_GUARD_TOKEN';

    class DeepHashFwdGuard implements CanActivate {
      constructor(public readonly mode: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-fwd-dyn-mode', this.mode);
        return true;
      }
    }

    @Global()
    @Module({})
    class DeepHashFwdGlobalDynModule {
      static register(mode: string): DynamicModule {
        return {
          module: DeepHashFwdGlobalDynModule,
          providers: [
            {
              provide: DEEP_HASH_FWD_TOKEN,
              useValue: new DeepHashFwdGuard(mode),
            },
          ],
          exports: [DEEP_HASH_FWD_TOKEN],
        };
      }
    }

    const dynA = DeepHashFwdGlobalDynModule.register('mode-A');
    const dynB = DeepHashFwdGlobalDynModule.register('mode-B');

    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          dynA,
          dynB,
          AiAgentModule.forRoot({
            endpoint: 'api/ai-agent/chat-deep-hash-fwd-disambiguated',
            imports: [forwardRef(() => dynA)],
            guards: [DEEP_HASH_FWD_TOKEN],
          }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-deep-hash-fwd-disambiguated')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    expect(res.headers['x-fwd-dyn-mode']).toBe('mode-A');
  }, 20000);

  it('静态 Provider 依赖动态模块导出的动态 Provider 时，forwardRef 导入不破坏元数据且正常启动注入', async () => {
    const DYNAMIC_CONFIG = 'DYNAMIC_CONFIG_TOKEN';

    @Injectable()
    class ConsumerService {
      constructor(@Inject(DYNAMIC_CONFIG) public readonly config: { value: string }) {}
    }

    @Module({})
    class DynamicConfigModule {
      static register(value: string): DynamicModule {
        return {
          module: DynamicConfigModule,
          providers: [{ provide: DYNAMIC_CONFIG, useValue: { value } }],
          exports: [DYNAMIC_CONFIG],
        };
      }
    }

    @Module({
      imports: [DynamicConfigModule.register('dynamic-val-123')],
      providers: [ConsumerService],
      exports: [ConsumerService],
    })
    class StaticConsumerModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        StaticConsumerModule,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-static-consumer',
          imports: [forwardRef(() => StaticConsumerModule)],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const consumer = moduleRef.get(ConsumerService);
    expect(consumer.config.value).toBe('dynamic-val-123');
  }, 20000);

  it('使用 forwardRef 引入动态模块工厂且回调每次返回新对象时，记忆化确保守卫匹配到同一实例且消歧成功', async () => {
    const FWD_NEW_GUARD_TOKEN = 'FWD_NEW_GUARD_TOKEN';

    class FwdNewGuard implements CanActivate {
      constructor(public readonly label: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-fwd-new-label', this.label);
        return true;
      }
    }

    @Global()
    @Module({})
    class FwdNewObjDynModule {
      static register(label: string): DynamicModule {
        return {
          module: FwdNewObjDynModule,
          providers: [{ provide: FWD_NEW_GUARD_TOKEN, useValue: new FwdNewGuard(label) }],
          exports: [FWD_NEW_GUARD_TOKEN],
        };
      }
    }

    const dynA = FwdNewObjDynModule.register('label-A');
    const dynB = FwdNewObjDynModule.register('label-B');

    let factoryCallCount = 0;
    const forwardRefWithNewObj = forwardRef(() => {
      factoryCallCount++;
      return FwdNewObjDynModule.register(`call-${factoryCallCount}`);
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        dynA,
        dynB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-fwd-new-obj',
          imports: [forwardRefWithNewObj],
          guards: [FWD_NEW_GUARD_TOKEN],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-fwd-new-obj')
      .send({ prompt: 'hi' });

    expect(res.status).toBe(200);
    expect(res.headers['x-fwd-new-label']).toBe('call-1');
  }, 20000);

  it('两个全局动态模块共享首个配置 Provider 但提供不同守卫时，全量 Provider 一致性比对杜绝假阳性并精确匹配目标守卫', async () => {
    const SHARED_CONFIG_TOKEN = 'SHARED_CONFIG_TOKEN';
    const GUARD_TOKEN_A = 'GUARD_TOKEN_A';
    const GUARD_TOKEN_B = 'GUARD_TOKEN_B';

    class SharedConfigGuardA implements CanActivate {
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-guard-variant', 'guard-A');
        return true;
      }
    }

    class SharedConfigGuardB implements CanActivate {
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-guard-variant', 'guard-B');
        return true;
      }
    }

    const sharedConfig = { appName: 'SharedPlatform', version: 1 };

    @Global()
    @Module({})
    class SharedFirstDynModule {
      static register(guardToken: string, guardInstance: any): DynamicModule {
        return {
          module: SharedFirstDynModule,
          providers: [
            { provide: SHARED_CONFIG_TOKEN, useValue: sharedConfig },
            { provide: guardToken, useValue: guardInstance },
          ],
          exports: [SHARED_CONFIG_TOKEN, guardToken],
        };
      }
    }

    const dynA = SharedFirstDynModule.register(GUARD_TOKEN_A, new SharedConfigGuardA());
    const dynB = SharedFirstDynModule.register(GUARD_TOKEN_B, new SharedConfigGuardB());

    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          dynA,
          dynB,
          AiAgentModule.forRoot({
            endpoint: 'api/ai-agent/chat-shared-first-provider',
            imports: [dynA],
            guards: [GUARD_TOKEN_A],
          }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-shared-first-provider')
      .send({ prompt: 'hi' });

    expect(res.status).toBe(200);
    expect(res.headers['x-guard-variant']).toBe('guard-A');
  }, 20000);

  it('循环依赖中 forwardRef 首次返回 undefined 时不被缓存，待目标模块赋值后正常启动', async () => {
    let DeferredModuleTarget: any = undefined;

    const fwd = forwardRef(() => DeferredModuleTarget);

    const dynamicAiModule = AiAgentModule.forRoot({
      endpoint: 'api/ai-agent/chat-deferred-fwd',
      imports: [fwd],
    });

    @Module({})
    class LateInitializedModule {}
    DeferredModuleTarget = LateInitializedModule;

    const moduleRef = await Test.createTestingModule({
      imports: [LateInitializedModule, dynamicAiModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    expect(moduleRef.get(LateInitializedModule)).toBeDefined();
  }, 20000);

  it('两个全局动态模块具有相同 Provider 列表但不同外部 imports 时，准确识别目标模块并消除守卫歧义', async () => {
    const SAME_PROVIDER_GUARD = 'SAME_PROVIDER_GUARD_TOKEN';

    @Injectable()
    class LabelServiceA {
      readonly label = 'ConfigA';
    }

    @Injectable()
    class LabelServiceB {
      readonly label = 'ConfigB';
    }

    @Module({
      providers: [LabelServiceA],
      exports: [LabelServiceA],
    })
    class ConfigModuleA {}

    @Module({
      providers: [LabelServiceB],
      exports: [LabelServiceB],
    })
    class ConfigModuleB {}

    class SameProviderGuard implements CanActivate {
      constructor(private readonly label: string) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-same-provider-guard', this.label);
        return true;
      }
    }

    @Global()
    @Module({})
    class SameProviderDynModule {
      static register(configModule: any, labelClass: any): DynamicModule {
        return {
          module: SameProviderDynModule,
          imports: [configModule],
          providers: [
            {
              provide: SAME_PROVIDER_GUARD,
              useFactory: (svc: any) => new SameProviderGuard(svc.label),
              inject: [labelClass],
            },
          ],
          exports: [SAME_PROVIDER_GUARD],
        };
      }
    }

    const dynA = SameProviderDynModule.register(ConfigModuleA, LabelServiceA);
    const dynB = SameProviderDynModule.register(ConfigModuleB, LabelServiceB);

    const moduleRef = await Test.createTestingModule({
      imports: [
        dynA,
        dynB,
        AiAgentModule.forRoot({
          endpoint: 'api/ai-agent/chat-same-provider-dyn',
          imports: [dynA],
          guards: [SAME_PROVIDER_GUARD],
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-same-provider-dyn')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    expect(res.headers['x-same-provider-guard']).toBe('ConfigA');
  }, 20000);

  it('循环依赖中 forwardRef 首次返回 undefined，随后才解析为 DynamicModule 时，代理保留完整元数据并成功启动和注入', async () => {
    let DeferredDynModuleTarget: any = undefined;

    const DYNAMIC_VAL_TOKEN = 'DEFERRED_DYNAMIC_VAL_TOKEN';

    @Injectable()
    class DeferredDynamicService {
      constructor(@Inject(DYNAMIC_VAL_TOKEN) public readonly value: string) {}
    }

    @Module({})
    class LateDynamicModule {
      static register(val: string): DynamicModule {
        return {
          module: LateDynamicModule,
          providers: [
            { provide: DYNAMIC_VAL_TOKEN, useValue: val },
            DeferredDynamicService,
          ],
          exports: [DYNAMIC_VAL_TOKEN, DeferredDynamicService],
        };
      }
    }

    const fwd = forwardRef(() => DeferredDynModuleTarget);

    const dynamicAiModule = AiAgentModule.forRoot({
      endpoint: 'api/ai-agent/chat-deferred-dyn-fwd',
      imports: [fwd],
    });

    // 声明阶段之后，动态模块才完成初始化赋值
    DeferredDynModuleTarget = LateDynamicModule.register('deferred-dynamic-success');

    const moduleRef = await Test.createTestingModule({
      imports: [DeferredDynModuleTarget, dynamicAiModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const service = moduleRef.get(DeferredDynamicService);
    expect(service).toBeDefined();
    expect(service.value).toBe('deferred-dynamic-success');
  }, 20000);

  it('动态模块仅通过延迟 forwardRef 导入时（默认与 deep-hash 模式），Provider 只创建一次且全局守卫不歧义', async () => {
    let createdCount = 0;
    const ONLY_FWD_GUARD = 'ONLY_FWD_GUARD_TOKEN';

    class OnlyFwdGuard implements CanActivate {
      constructor(public readonly id: number) {}
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-only-fwd-guard', String(this.id));
        return true;
      }
    }

    @Global()
    @Module({})
    class OnlyFwdLateDynModule {
      static register(): DynamicModule {
        createdCount++;
        return {
          module: OnlyFwdLateDynModule,
          providers: [
            {
              provide: ONLY_FWD_GUARD,
              useValue: new OnlyFwdGuard(createdCount),
            },
          ],
          exports: [ONLY_FWD_GUARD],
        };
      }
    }

    for (const algorithm of ['default', 'deep-hash'] as const) {
      createdCount = 0;
      let DeferredTarget: any = undefined;
      const fwd = forwardRef(() => DeferredTarget);

      const dynamicAiModule = AiAgentModule.forRoot({
        endpoint: `api/ai-agent/chat-only-fwd-${algorithm}`,
        imports: [fwd],
        guards: [ONLY_FWD_GUARD],
      });

      DeferredTarget = OnlyFwdLateDynModule.register();

      const moduleRef = await Test.createTestingModule(
        {
          imports: [dynamicAiModule],
        },
        algorithm === 'deep-hash' ? { moduleIdGeneratorAlgorithm: 'deep-hash' } : undefined,
      ).compile();

      const app = moduleRef.createNestApplication();
      await app.init();
      appsToClose.push(app);

      const container = (moduleRef as any).container;
      const allModules: any[] = Array.from(container.getModules().values());
      const lateDynModules = allModules.filter((m) => m.metatype === OnlyFwdLateDynModule);
      expect(lateDynModules.length).toBe(1);

      const res = await request(app.getHttpServer())
        .post(`/api/ai-agent/chat-only-fwd-${algorithm}`)
        .send({ prompt: 'test' });

      expect(res.status).toBe(200);
      expect(res.headers['x-only-fwd-guard']).toBe('1');
    }
  }, 30000);

  it('deep-hash 模式下根模块直接导入与 AI 模块延迟 forwardRef 导入同一动态模块，只注册单个模块实例且准确消除多全局模块守卫歧义', async () => {
    let providerInitCount = 0;
    let hookCount = 0;
    const SHARED_DYNAMIC_TOKEN = 'DEEP_HASH_SHARED_DYNAMIC_TOKEN';
    const AMBIGUOUS_GUARD_TOKEN = 'DEEP_HASH_AMBIGUOUS_GUARD_TOKEN';

    class SharedDynGuard implements CanActivate {
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-disambiguated-guard', 'shared-target');
        return true;
      }
    }

    class OtherGlobalDynGuard implements CanActivate {
      canActivate(ctx: ExecutionContext): boolean {
        ctx.switchToHttp().getResponse().header('x-disambiguated-guard', 'other-target');
        return true;
      }
    }

    @Injectable()
    class DeepHashLifecycleService implements OnModuleInit {
      constructor() {
        providerInitCount++;
      }
      onModuleInit() {
        hookCount++;
      }
    }

    @Global()
    @Module({})
    class DeepHashSharedDynModule {
      static register(): DynamicModule {
        return {
          module: DeepHashSharedDynModule,
          providers: [
            DeepHashLifecycleService,
            {
              provide: SHARED_DYNAMIC_TOKEN,
              useValue: 'shared-dynamic-ok',
            },
            {
              provide: AMBIGUOUS_GUARD_TOKEN,
              useClass: SharedDynGuard,
            },
          ],
          exports: [DeepHashLifecycleService, SHARED_DYNAMIC_TOKEN, AMBIGUOUS_GUARD_TOKEN],
        };
      }
    }

    @Global()
    @Module({})
    class OtherGlobalDynModule {
      static register(): DynamicModule {
        return {
          module: OtherGlobalDynModule,
          providers: [
            {
              provide: AMBIGUOUS_GUARD_TOKEN,
              useClass: OtherGlobalDynGuard,
            },
          ],
          exports: [AMBIGUOUS_GUARD_TOKEN],
        };
      }
    }

    let DeferredTarget: any = undefined;
    const fwd = forwardRef(() => DeferredTarget);

    const dynamicAiModule = AiAgentModule.forRoot({
      endpoint: 'api/ai-agent/chat-deep-hash-shared',
      imports: [fwd],
      guards: [AMBIGUOUS_GUARD_TOKEN],
    });

    // 声明阶段之后，动态模块才完成初始化赋值
    DeferredTarget = DeepHashSharedDynModule.register();
    const otherGlobalDyn = OtherGlobalDynModule.register();

    // 根模块直接导入 DeferredTarget 和 otherGlobalDyn，AI 模块仅通过延迟 forwardRef 显式导入 DeferredTarget
    const moduleRef = await Test.createTestingModule(
      {
        imports: [DeferredTarget, otherGlobalDyn, dynamicAiModule],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    appsToClose.push(app);

    const container = (moduleRef as any).container;
    const allModules: any[] = Array.from(container.getModules().values());
    const matchedModules = allModules.filter((m) => m.metatype === DeepHashSharedDynModule);

    // 断言容器只有一个模块实例
    expect(matchedModules.length).toBe(1);

    // 断言 Provider 只实例化一次
    expect(providerInitCount).toBe(1);

    // 断言 OnModuleInit 生命周期钩子只执行一次
    expect(hookCount).toBe(1);

    const res = await request(app.getHttpServer())
      .post('/api/ai-agent/chat-deep-hash-shared')
      .send({ prompt: 'test' });

    expect(res.status).toBe(200);
    // 验证请求精准执行了显式导入模块的守卫，而非未导入的 OtherGlobalDynModule
    expect(res.headers['x-disambiguated-guard']).toBe('shared-target');
  }, 30000);
});
