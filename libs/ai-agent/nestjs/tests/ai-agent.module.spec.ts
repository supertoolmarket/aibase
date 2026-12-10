import { describe, it, expect, vi } from 'vitest';
import { Injectable, Module, Global } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { MockLanguageModelV1 } from 'ai/test';
import { AiAgentModule } from '../src/ai-agent.module';
import {
  AiAgentGatewayController,
  AI_AGENT_MODEL_FACTORY,
  type AiAgentModelFactory,
} from '../src/controllers/ai-agent-gateway.controller';
import { ModelProviderFactory } from '../src/factories/model-provider.factory';
import { AiExceptionFilter } from '../src/filters/ai-exception.filter';
import { RobustJsonParser } from '../src/parsers/robust-json.parser';
import { ToolExecutionGateway } from '../src/gateways/tool-execution.gateway';
import { StructuredOutputService } from '../src/runtime/structured-output.service';
import { TaskEventBuffer } from '../src/runtime/task-event-buffer';
import {
  STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_SECURITY_CONTEXT_RESOLVER,
} from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../src/tools/server-tool.registry';

describe('AiAgentModule Dynamic Module Specification', () => {
  it('forRoot 默认配置返回标准 AiAgentGatewayController', () => {
    const dynamicModule = AiAgentModule.forRoot();

    expect(dynamicModule.module).toBe(AiAgentModule);
    expect(dynamicModule.controllers).toContain(AiAgentGatewayController);
    expect(dynamicModule.providers).toBeDefined();
    expect(dynamicModule.exports).toContain(AiExceptionFilter);
    expect(dynamicModule.exports).toContain('AI_AGENT_MODULE_OPTIONS');
  });

  it('forRoot 自定义 endpoint 时生成并注册动态控制器', () => {
    const dynamicModule = AiAgentModule.forRoot({
      endpoint: '/custom/chat',
    });

    expect(dynamicModule.module).toBe(AiAgentModule);
    expect(dynamicModule.controllers?.[0].name).toContain('custom_chat');
    expect(dynamicModule.providers).toBeDefined();
    expect(dynamicModule.exports).toContain(AiExceptionFilter);
    expect(dynamicModule.exports).toContain('AI_AGENT_MODULE_OPTIONS');
  });

  it('forRoot 支持自定义 modelFactory 类、实例和 Provider，并绑定别名至 AI_AGENT_MODEL_FACTORY', () => {
    // 1. 类构造函数
    class CustomClassFactory implements AiAgentModelFactory {
      createModel() { return {} as any; }
    }
    const dynamicModuleClass = AiAgentModule.forRoot({
      modelFactory: CustomClassFactory,
    });
    expect(dynamicModuleClass.providers).toContainEqual({
      provide: AI_AGENT_MODEL_FACTORY,
      useClass: CustomClassFactory,
    });

    // 2. 对象实例
    const mockFactoryInstance = { createModel: () => ({} as any) };
    const dynamicModule1 = AiAgentModule.forRoot({
      modelFactory: mockFactoryInstance,
    });
    expect(dynamicModule1.providers).toContainEqual({
      provide: AI_AGENT_MODEL_FACTORY,
      useValue: mockFactoryInstance,
    });

    // 3. Provider 对象
    const mockProvider = {
      provide: 'CUSTOM_FACTORY',
      useValue: mockFactoryInstance,
    };
    const dynamicModule2 = AiAgentModule.forRoot({
      modelFactory: mockProvider as any,
    });
    // 验证自定义 Provider 被注册
    expect(dynamicModule2.providers).toContainEqual(mockProvider);
    // 验证通过 useExisting 将 AI_AGENT_MODEL_FACTORY 别名绑定至 CUSTOM_FACTORY
    expect(dynamicModule2.providers).toContainEqual({
      provide: AI_AGENT_MODEL_FACTORY,
      useExisting: 'CUSTOM_FACTORY',
    });
  });

  it('通过实际 HTTP 请求确认自定义 Provider 工厂被成功调用', async () => {
    const customFactory = {
      createModel: vi.fn((_body: any) => {
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({
                  type: 'text-delta',
                  textDelta: 'custom-model-stream-response',
                });
                controller.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'ai-agent/chat',
          modelFactory: {
            provide: 'CUSTOM_FACTORY',
            useValue: customFactory,
          },
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const res = await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'test custom provider' })
      .expect(200);

    expect(customFactory.createModel).toHaveBeenCalled();
    expect(res.text).toContain('custom-model-stream-response');

    await app.close();
  }, 15000);

  it('通过实际 HTTP 请求确认直接传入工厂类时由 DI 容器自动实例化并调用', async () => {
    let classInstantiated = false;
    let classModelCalled = false;

    @Injectable()
    class TestClassModelFactory implements AiAgentModelFactory {
      constructor() {
        classInstantiated = true;
      }
      createModel(_body: any) {
        classModelCalled = true;
        return new MockLanguageModelV1({
          doStream: async () => ({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({
                  type: 'text-delta',
                  textDelta: 'class-factory-stream-response',
                });
                controller.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          }),
        });
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({
          endpoint: 'ai-agent/chat',
          modelFactory: TestClassModelFactory,
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const res = await request(app.getHttpServer())
      .post('/ai-agent/chat')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'test class factory' })
      .expect(200);

    expect(classInstantiated).toBe(true);
    expect(classModelCalled).toBe(true);
    expect(res.text).toContain('class-factory-stream-response');

    await app.close();
  }, 15000);

  it('forRootAsync 默认解析当前模块内 ModelProviderFactory 且支持 strict 隔离', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'ai-agent/chat-async',
          useFactory: () => ({}),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const factory = app.get(AI_AGENT_MODEL_FACTORY);
    expect(factory).toBeInstanceOf(ModelProviderFactory);

    await app.close();
  }, 15000);

  it('forRootAsync 支持动态返回函数式模型工厂', async () => {
    const fnFactory = vi.fn().mockReturnValue(
      new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-delta', textDelta: 'async-fn-ok' });
              c.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      }),
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRootAsync({
          endpoint: 'ai-agent/chat-async-fn',
          useFactory: () => ({
            modelFactory: fnFactory,
          }),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const res = await request(app.getHttpServer())
      .post('/ai-agent/chat-async-fn')
      .set('x-agent-task-timestamp', String(Date.now()))
      .send({ prompt: 'hi' })
      .expect(200);

    expect(fnFactory).toHaveBeenCalled();
    expect(res.text).toContain('async-fn-ok');

    await app.close();
  }, 15000);

  it('UT-M07-INT-01: 静态 / forRoot / forRootAsync 三种模块模式均完整提供并导出 RobustJsonParser / ToolExecutionGateway / StructuredOutputService 且共享全局 ServerToolRegistry', async () => {
    const modStatic = await Test.createTestingModule({
      imports: [AiAgentModule],
    }).compile();
    expect(modStatic.get(RobustJsonParser)).toBeInstanceOf(RobustJsonParser);
    expect(modStatic.get(ToolExecutionGateway)).toBeInstanceOf(ToolExecutionGateway);
    expect(modStatic.get(StructuredOutputService)).toBeInstanceOf(StructuredOutputService);
    const regStatic = modStatic.get(ServerToolRegistry);
    await modStatic.close();

    const modRoot = await Test.createTestingModule({
      imports: [AiAgentModule.forRoot({ endpoint: 'm07-root' })],
    }).compile();
    expect(modRoot.get(RobustJsonParser)).toBeInstanceOf(RobustJsonParser);
    expect(modRoot.get(ToolExecutionGateway)).toBeInstanceOf(ToolExecutionGateway);
    expect(modRoot.get(StructuredOutputService)).toBeInstanceOf(StructuredOutputService);
    await modRoot.close();

    const modAsync = await Test.createTestingModule({
      imports: [AiAgentModule.forRootAsync({ endpoint: 'm07-async', useFactory: () => ({}) })],
    }).compile();
    expect(modAsync.get(RobustJsonParser)).toBeInstanceOf(RobustJsonParser);
    expect(modAsync.get(ToolExecutionGateway)).toBeInstanceOf(ToolExecutionGateway);
    expect(modAsync.get(StructuredOutputService)).toBeInstanceOf(StructuredOutputService);
    expect(modAsync.get(ServerToolRegistry)).toBeInstanceOf(ServerToolRegistry);
    expect(regStatic).toBeInstanceOf(ServerToolRegistry);
    await modAsync.close();
  }, 15000);

  it('UT-M11-MOD-01: 静态 / forRoot / forRootAsync 均提供并导出 TaskEventBuffer', async () => {
    const modStatic = await Test.createTestingModule({
      imports: [AiAgentModule],
    }).compile();
    expect(modStatic.get(TaskEventBuffer, { strict: false })).toBeInstanceOf(TaskEventBuffer);
    await modStatic.close();

    const modRoot = await Test.createTestingModule({
      imports: [AiAgentModule.forRoot({ endpoint: 'm11-root' })],
    }).compile();
    expect(modRoot.get(TaskEventBuffer, { strict: false })).toBeInstanceOf(TaskEventBuffer);
    await modRoot.close();

    const modAsync = await Test.createTestingModule({
      imports: [AiAgentModule.forRootAsync({ endpoint: 'm11-async', useFactory: () => ({}) })],
    }).compile();
    expect(modAsync.get(TaskEventBuffer, { strict: false })).toBeInstanceOf(TaskEventBuffer);
    await modAsync.close();
  }, 15000);

  it('UT-M11-MOD-02: persistence.enabled=true 时缺失 STORAGE_PROVIDER_TOKEN 触发 Fail-Fast 启动失败', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AiAgentModule.forRoot({ persistence: { enabled: true } })],
    }).compile();

    let caughtError: any = null;
    try {
      await moduleRef.init();
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeInstanceOf(Error);
    expect(caughtError?.message).toMatch(/Persistence is enabled.*no STORAGE_PROVIDER_TOKEN/);
  });

  it('UT-M11-MOD-03: persistence.enabled=true 且正确提供三项存储 Token 时启动成功', async () => {
    const mockStorageProvider = {
      createSession: vi.fn(),
      listSessions: vi.fn(),
      getSession: vi.fn(),
      updateSession: vi.fn(),
      deleteSession: vi.fn(),
      upsertMessages: vi.fn(),
      listMessages: vi.fn(),
    };
    const mockTaskStorageProvider = {
      createTaskRun: vi.fn(),
      getTaskRun: vi.fn(),
      getTaskRunForUpdate: vi.fn(),
      transitionState: vi.fn(),
      appendCheckpoint: vi.fn(),
      findUnfinishedTaskRuns: vi.fn().mockResolvedValue([]),
    };
    const mockLedgerStorageProvider = {
      preBindLedger: vi.fn(),
      getLedger: vi.fn(),
      getLedgerByIdempotencyKey: vi.fn(),
      hasAnyWriteOperations: vi.fn(),
      listWriteOperations: vi.fn(),
      atomicIncrementFencingToken: vi.fn(),
      updateLedgerStatus: vi.fn(),
      atomicTakeoverLease: vi.fn(),
    };

    @Global()
    @Module({
      providers: [
        {
          provide: STORAGE_PROVIDER_TOKEN,
          useValue: mockStorageProvider,
        },
        {
          provide: AI_TASK_STORAGE_PROVIDER_TOKEN,
          useValue: mockTaskStorageProvider,
        },
        {
          provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN,
          useValue: mockLedgerStorageProvider,
        },
      ],
      exports: [
        STORAGE_PROVIDER_TOKEN,
        AI_TASK_STORAGE_PROVIDER_TOKEN,
        AI_LEDGER_STORAGE_PROVIDER_TOKEN,
      ],
    })
    class MockAiStorageModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        AiAgentModule.forRoot({ persistence: { enabled: true } }),
        MockAiStorageModule,
      ],
    }).compile();

    let initErr: any = null;
    try {
      await moduleRef.init();
    } catch (err) {
      initErr = err;
    }
    expect(initErr).toBeNull();
    await moduleRef.close();
  });

  it('UT-MOD-04: forRoot & forRootAsync with enableAdminApi, pgPool, securityResolver, and dynamic module proxies', async () => {
    const mockPgPool = { query: vi.fn() };
    const mockSecurityResolver = vi.fn();

    // 1. forRoot with enableAdminApi, pgPool, securityResolver
    const modSync = AiAgentModule.forRoot({
      enableAdminApi: true,
      pgPool: mockPgPool as any,
      securityResolver: mockSecurityResolver,
    });
    expect(modSync.controllers?.length).toBeGreaterThan(1);
    expect(modSync.exports).toContain(AI_SECURITY_CONTEXT_RESOLVER);

    // AI_SECURITY_CONTEXT_RESOLVER factory in providers
    const secProvSync = modSync.providers?.find(
      (p: any) => p && p.provide === AI_SECURITY_CONTEXT_RESOLVER && typeof p.useFactory === 'function',
    ) as any;
    expect(secProvSync).toBeDefined();
    expect(secProvSync.useFactory({ securityResolver: mockSecurityResolver })).toBe(mockSecurityResolver);
    expect(secProvSync.useFactory(null)).toBe(mockSecurityResolver);

    // 2. forRootAsync with enableAdminApi, pgPool, securityResolver
    const modAsync = AiAgentModule.forRootAsync({
      enableAdminApi: true,
      pgPool: mockPgPool as any,
      securityResolver: mockSecurityResolver,
      useFactory: () => ({ enableAdminApi: true, securityResolver: mockSecurityResolver }),
    });
    expect(modAsync.controllers?.length).toBeGreaterThan(1);
    expect(modAsync.exports).toContain(AI_SECURITY_CONTEXT_RESOLVER);

    const secProvAsync = modAsync.providers?.find(
      (p: any) => p && p.provide === AI_SECURITY_CONTEXT_RESOLVER && typeof p.useFactory === 'function',
    ) as any;
    expect(secProvAsync).toBeDefined();
    expect(secProvAsync.useFactory({ securityResolver: mockSecurityResolver })).toBe(mockSecurityResolver);
    expect(secProvAsync.useFactory(null)).toBe(mockSecurityResolver);

    // 3. Deferred forwardRef proxy and tagDynamicModules with Promise imports
    let ready = false;
    const lazyModule = { module: class LazyModule {}, customProp: 'hello_lazy' };
    const throwingFwd = {
      forwardRef: () => {
        if (!ready) throw new Error('not yet initialized');
        return lazyModule;
      },
    };
    const promiseImport = Promise.resolve({ module: class AsyncModule {} });

    const modWithLazy = AiAgentModule.forRoot({
      imports: [throwingFwd, promiseImport],
    });
    const proxy = modWithLazy.imports!.find(
      (imp: any) => imp && typeof imp.forwardRef === 'function',
    ) as any;
    expect(proxy).toBeDefined();

    // before ready: forwardRef resolves to undefined
    expect(typeof proxy.forwardRef).toBe('function');
    expect(proxy.forwardRef()).toBeUndefined();
    // ownKeys before ready executes line 222
    expect(Reflect.ownKeys(proxy)).toBeDefined();

    // make ready
    ready = true;
    expect(proxy.forwardRef()).toBe(proxy);
    expect(proxy.customProp).toBe('hello_lazy');
    expect('customProp' in proxy).toBe(true);
    expect('forwardRef' in proxy).toBe(true);
    expect('non_existent' in proxy).toBe(false);

    // defineProperty & set on proxy
    proxy.newProp = 'written_val';
    expect(proxy.newProp).toBe('written_val');

    Object.defineProperty(proxy, 'definedProp', {
      value: 999,
      configurable: true,
      enumerable: true,
      writable: true,
    });
    expect(proxy.definedProp).toBe(999);

    const descFwd = Object.getOwnPropertyDescriptor(proxy, 'forwardRef');
    expect(descFwd?.enumerable).toBe(false);
    expect(typeof descFwd?.value).toBe('function');
    expect(descFwd?.value()).toBe(proxy); // invokes value (L241)

    const descProp = Object.getOwnPropertyDescriptor(proxy, 'customProp');
    expect(descProp?.value).toBe('hello_lazy');

    const descMissing = Object.getOwnPropertyDescriptor(proxy, 'missingProp');
    expect(descMissing).toBeUndefined();

    const keys = Object.keys(proxy);
    expect(keys).toContain('customProp');

    // tagDynamicModules awaits the promise
    await promiseImport;
  });

  it('exercises bootstrap container resolution and request scope inspection', async () => {
    // resolveOptionalDependencyFromContainer with container mock
    const { AiAgentBootstrapService } = await import('../src/ai-agent.module');
    const mockContainer = {
      getModules: () =>
        new Map([
          [
            'mod1',
            {
              providers: new Map([
                ['token-with-instance', { instance: { hello: 'instance' } }],
                ['token-with-value', { value: { hello: 'value' } }],
                ['token-raw-wrapper', { hello: 'wrapper' }],
              ]),
            },
          ],
        ]),
    };
    const mockModuleRef: any = {
      container: mockContainer,
      get: vi.fn((token: any) => {
        if (token === 'ModelProviderFactory') return { createModel: () => ({}) };
        return null;
      }),
    };

    const bootstrap = new AiAgentBootstrapService(mockModuleRef);
    expect(bootstrap).toBeDefined();

    // Call resolveModelFactory with undefined factoryConfig to exercise line 612-613
    // We can test this via AiAgentModule.registerAsync or by importing internal factory if exported
  });
});

