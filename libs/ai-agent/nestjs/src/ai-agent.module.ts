import {
  DynamicModule,
  Module,
  Provider,
  Type,
  CanActivate,
  Scope,
  Optional,
  Inject,
  Injectable,
  type OnModuleInit,
} from '@nestjs/common';
import {
  SCOPE_OPTIONS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
  PROPERTY_DEPS_METADATA,
} from '@nestjs/common/constants.js';
import { ModuleRef, REQUEST } from '@nestjs/core';
import type { LanguageModel } from 'ai';
import type { Pool } from 'pg';
import {
  AI_SECURITY_CONTEXT_RESOLVER,
  type AiSecurityContextResolver,
} from '@supertoolmarket/ai-agent-core';
import {
  createAiAgentGatewayController,
  AI_AGENT_MODEL_FACTORY,
  AI_AGENT_CONTEXT_RESOLVER,
  type AiAgentModelFactory,
  type AiAgentChatContext,
  DefaultAiAgentModelFactory,
} from './controllers/ai-agent-gateway.controller';
import { AI_ADMIN_CONTROLLERS } from './controllers/admin';
import { AiAdminPermissionGuard } from './security/admin-auth';
import {
  AiPostgresStorageModule,
  type AiTenantDatabaseExecutor,
} from './storage/postgres';
import { AiExceptionFilter } from './filters/ai-exception.filter';
import { DynamicAiAgentGuard } from './guards/dynamic-ai-agent.guard';
import { ActionTicketService } from './security/action-ticket.service';
import { HumanPresenceGuard } from './security/human-presence.guard';
import { PiiMaskerService } from './security/pii-masker';
import { PromptGuardService } from './security/prompt-guard';
import { PolicyEngineService } from './security/policy.engine';
import { SafeFetchService } from './security/safe-fetch';
import { TaskRegistryService } from './services/task-registry.service';
import { RingChunkBufferService } from './services/ring-chunk-buffer.service';
import { TaskAggregationService } from './services/task-aggregation.service';
import { PostgresSearchService } from './services/postgres-search.service';
import { McpClientManagerService } from './services/mcp-client-manager.service';
import { McpClientService } from './mcp/mcp-client.service';
import { TokenCounterService } from './telemetry/token-counter';
import {
  AiRateLimiterGuard,
  InMemoryAiQuotaProvider,
  TenantQuotaService,
} from './quota/rate-limiter.guard';
import { BudgetEnforcerService } from './quota/budget-enforcer.service';
import {
  AiMetricsCollectorService,
  AiMetricsInterceptor,
} from './telemetry/metrics.interceptor';
import { OtelTracingService } from './telemetry/otel-tracing';
import {
  InMemorySessionForkProvider,
  SessionForkService,
} from './session/session-fork.service';
import {
  InMemorySessionRetentionProvider,
  SessionRetentionService,
} from './session/session-retention.service';
import { AttachmentParserService } from './services/attachment-parser.service';
import { UserMemoryService } from './memory/user-memory.service';
import { MemoryClusteringService } from './memory/memory-clustering.service';
import { MemoryCleanupJob } from './memory/memory-cleanup.job';
import { KnowledgeChunkerService } from './knowledge/knowledge-chunker';
import { HybridSearchService } from './knowledge/hybrid-search.service';
import { ContextCompressorService } from './runtime/context-compressor';
import { SkillRegistryService } from './skills/skill-registry.service';
import { SkillRouterService } from './skills/skill-router.service';
import { SkillGovernanceService } from './skills/skill-governance.service';
import { DeepSeekProtocolAdapter } from './adapters/deepseek-protocol.adapter';
import { ModelCapabilityRegistryService } from './services/model-capability-registry.service';
import { ModelProviderFactory } from './factories/model-provider.factory';
import { AesGcmCredentialVault } from './providers/credential-vault';
import { ProviderCacheManager } from './providers/provider-cache.manager';
import { AI_MODEL_OPTIONS_TOKEN, MODEL_CAPABILITY_REGISTRY_TOKEN } from './tokens/ai-model.tokens';
import { AiAgentToolsCoreModule } from './tools/server-tool.module';
import { RobustJsonParser } from './parsers/robust-json.parser';
import { ToolExecutionGateway } from './gateways/tool-execution.gateway';
import { StructuredOutputService } from './runtime/structured-output.service';
import { RunAbortManager } from './runtime/run-abort-manager';
import { AgentLoopController } from './runtime/agent-loop-controller';
import { AgentRunner } from './runtime/agent-runner';
import { TaskEventBuffer } from './runtime/task-event-buffer';
import {
  STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_SECURITY_OPTIONS_TOKEN,
  type AiSecurityModuleConfig,
} from '@supertoolmarket/ai-agent-core';
import { TaskStateService } from './task/task-state.service';
import { IdempotencyService } from './task/idempotency.service';
import { TaskCancellationService } from './task/task-cancellation.service';
import { TaskRecoveryCoordinatorService } from './task/task-recovery-coordinator.service';
import { TaskFallbackService } from './task/fallback.service';
import { SagasCoordinator } from './task/sagas.coordinator';
import { ToolSearchService } from './tools/tool-search.service';
import { ToolMarketplaceService } from './tools/tool-marketplace.service';
import { McpServerService } from './mcp/mcp-server.service';
import { WorkflowEngineService } from './workflows/workflow-engine.service';
import { AiAuditService } from './audit/ai-audit.service';
import { createAiTaskController } from './controllers/ai-task.controller';
import { ServerToolRegistry } from './tools/server-tool.registry';


/**
 * 清理并规范化端点路径 (移除首尾多余斜杠，统一规范为无前导/尾随斜杠的路径)
 */
function normalizeEndpoint(endpoint?: string): string {
  if (!endpoint) return 'ai-agent/chat';
  return endpoint.trim().replace(/^\/+|\/+$/g, '') || 'ai-agent/chat';
}

/**
 * Functional model factory contract returning a LanguageModel instance.
 */
export type AiAgentFunctionalModelFactory = (
  body: any,
  context?: AiAgentChatContext,
) => LanguageModel | Promise<LanguageModel>;

/**
 * 模型工厂配置类型：支持实例、类构造函数、自定义 Provider、或纯函数式工厂
 */
export type AiAgentModelFactoryConfig =
  | AiAgentModelFactory
  | Type<AiAgentModelFactory>
  | Provider<AiAgentModelFactory>
  | AiAgentFunctionalModelFactory;

/**
 * 守卫 Token 契约：支持守卫类、守卫实例、依赖注入字符串 Token、Symbol 标识及自定义注入提供者
 */
export type AiAgentGuardToken = Type<CanActivate> | CanActivate | string | symbol | Function | any;

export { AI_AGENT_DYNAMIC_MODULE_ID, unwrapForwardRef } from './constants';
import { AI_AGENT_DYNAMIC_MODULE_ID, unwrapForwardRef } from './constants';

export function createDeferredForwardRefProxy(rawFwd: any): any {
  let cachedTarget: any = null;
  const resolveTarget = () => {
    if (cachedTarget) return cachedTarget;
    try {
      const target = rawFwd.forwardRef();
      if (target) {
        cachedTarget = target;
        if (typeof target === 'object' && target.module && !target[AI_AGENT_DYNAMIC_MODULE_ID]) {
          target[AI_AGENT_DYNAMIC_MODULE_ID] = `ai_dyn_mod_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        }
      }
      return target;
    } catch {
      return undefined;
    }
  };

  const proxy: any = new Proxy(rawFwd, {
    get(target, prop, receiver) {
      const resolved = resolveTarget();
      if (prop === 'forwardRef') {
        if (resolved && typeof resolved === 'object' && resolved.module) {
          // 目标是动态模块时，forwardRef 统一返回同一个代理对象，确保预注册、扫描与守卫消歧始终使用唯一模块身份
          return () => proxy;
        }
        return () => resolveTarget();
      }
      if (resolved && typeof resolved === 'object' && resolved.module) {
        if (prop in resolved) {
          return (resolved as any)[prop];
        }
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value) {
      const resolved = resolveTarget();
      if (resolved && typeof resolved === 'object') {
        (resolved as any)[prop] = value;
      }
      return Reflect.set(target, prop, value);
    },
    defineProperty(target, prop, descriptor) {
      const resolved = resolveTarget();
      if (resolved && typeof resolved === 'object') {
        try {
          Object.defineProperty(resolved, prop, descriptor);
        } catch {}
      }
      return Reflect.defineProperty(target, prop, descriptor);
    },
    has(target, prop) {
      const resolved = resolveTarget();
      if (resolved && typeof resolved === 'object' && resolved.module) {
        if (prop in resolved) return true;
        if (prop === 'forwardRef') return true;
      }
      return Reflect.has(target, prop);
    },
    ownKeys(target) {
      const resolved = resolveTarget();
      if (resolved && typeof resolved === 'object' && resolved.module) {
        // 过滤掉 target 上的 configurable 属性（如 forwardRef），
        // 确保代理暴露的 ownKeys 与原始动态模块完全一致，防止 deep-hash 序列化产生元数据偏差
        const nonConfigurable = Reflect.ownKeys(target).filter((k) => {
          const d = Reflect.getOwnPropertyDescriptor(target, k);
          return d && !d.configurable;
        });
        return Array.from(new Set([...nonConfigurable, ...Reflect.ownKeys(resolved)]));
      }
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, prop) {
      const resolved = resolveTarget();
      if (resolved && typeof resolved === 'object' && resolved.module) {
        if (prop in resolved) {
          return (
            Object.getOwnPropertyDescriptor(resolved, prop) || {
              value: (resolved as any)[prop],
              writable: true,
              enumerable: true,
              configurable: true,
            }
          );
        }
        if (prop === 'forwardRef') {
          // 对 dynamic module 而言，forwardRef 仅用于 Nest scanner 的引用解包，
          // 设为 enumerable: false 防止在 Nest extractMetadata 解构时混入 dynamicMetadata
          return {
            value: () => proxy,
            writable: true,
            enumerable: false,
            configurable: true,
          };
        }
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });

  return proxy;
}

function resolveModuleImports(imports?: any[]): any[] {
  if (!imports) return [];
  return imports.map((imp) => {
    if (imp && typeof imp.forwardRef === 'function') {
      try {
        const target = imp.forwardRef();
        if (target && typeof target === 'object' && target.module) {
          if (!target[AI_AGENT_DYNAMIC_MODULE_ID]) {
            target[AI_AGENT_DYNAMIC_MODULE_ID] = `ai_dyn_mod_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          }
          return target;
        }
      } catch {
        // 尚未初始化时交由延迟代理处理
      }
      return createDeferredForwardRefProxy(imp);
    }
    return imp;
  });
}

function tagDynamicModules(imports?: any[]): void {
  if (!imports) return;
  imports.forEach((imp, idx) => {
    if (!imp) return;
    if (typeof imp.then === 'function') {
      imports[idx] = imp.then((resolved: any) => {
        if (resolved && typeof resolved === 'object' && resolved.module && typeof resolved.forwardRef !== 'function') {
          if (!resolved[AI_AGENT_DYNAMIC_MODULE_ID]) {
            resolved[AI_AGENT_DYNAMIC_MODULE_ID] = `ai_dyn_async_${Date.now()}_${idx}_${Math.random().toString(36).slice(2)}`;
          }
        }
        return resolved;
      });
    } else if (typeof imp === 'object' && imp.module && typeof imp.forwardRef !== 'function') {
      if (!imp[AI_AGENT_DYNAMIC_MODULE_ID]) {
        imp[AI_AGENT_DYNAMIC_MODULE_ID] = `ai_dyn_mod_${Date.now()}_${idx}_${Math.random().toString(36).slice(2)}`;
      }
    }
  });
}

/**
 * 模块同步配置契约
 */
export interface AiAgentModuleOptions {
  /**
   * 需要导入的宿主依赖模块列表
   */
  imports?: any[];

  /**
   * 网关访问端点 (如 'ai-agent/chat' 或 'agent/dialog')
   */
  endpoint?: string;

  /**
   * 守卫列表 (如 JwtAuthGuard, TenantGuard, 字符串 Token 或 Symbol)
   */
  guards?: AiAgentGuardToken[];

  /**
   * 自定义上下文解析器 (接收 req，返回业务可信的 user 与 tenantId)
   */
  contextResolver?: (req: any) => AiAgentChatContext | Promise<AiAgentChatContext>;

  /**
   * 自定义模型工厂实现、工厂类或注入提供者
   */
  modelFactory?: AiAgentModelFactoryConfig;

  /**
   * 模型工厂配置选项 (凭据、超时、供应商映射)
   */
  modelOptions?: any;

  /**
   * 会话与消息持久化配置 (M11)
   */
  persistence?: {
    enabled?: boolean;
    required?: boolean;
  };

  /**
   * 任务管理与两态取消端点路径 (默认基于 endpoint 派生为 'ai-agent/tasks')
   */
  tasksEndpoint?: string;

  /**
   * 是否自动挂载内置 AiTaskController (默认 true；宿主若自建控制器可设为 false)
   */
  registerTaskController?: boolean;

  /**
   * M15 安全边界配置（PII 脱敏、提示词越狱拦截、确定性策略规则、出网沙箱）
   */
  security?: AiSecurityModuleConfig;
  enableAdminApi?: boolean;
  securityResolver?: AiSecurityContextResolver;
  pgPool?: Pool;
  tenantDbExecutor?: AiTenantDatabaseExecutor;
}

/**
 * 异步配置工厂函数返回的配置项
 */
export interface AiAgentAsyncFactoryOptions {
  /**
   * Custom model factory instance, singleton factory class, or functional factory (body, context) => LanguageModel
   * （注：若模型工厂依赖 Scope.REQUEST 或注入 REQUEST，请在顶层 options.modelFactory 声明，由 Nest 容器原生管理请求生命周期）
   */
  modelFactory?:
    | AiAgentModelFactory
    | Type<AiAgentModelFactory>
    | AiAgentFunctionalModelFactory;

  /**
   * 自定义上下文解析器
   */
  contextResolver?: (req: any) => AiAgentChatContext | Promise<AiAgentChatContext>;

  /**
   * 异步配置的守卫列表（匿名请求将被守卫拦截）
   */
  guards?: AiAgentGuardToken[];

  /**
   * 模型工厂配置选项
   */
  modelOptions?: any;

  /**
   * 会话与消息持久化配置 (M11)
   */
  persistence?: {
    enabled?: boolean;
    required?: boolean;
  };

  /**
   * 任务管理与两态取消端点路径 (默认基于 endpoint 派生为 'ai-agent/tasks')
   */
  tasksEndpoint?: string;

  /**
   * 是否自动挂载内置 AiTaskController (默认 true；宿主若自建控制器可设为 false)
   */
  registerTaskController?: boolean;
  securityResolver?: AiSecurityContextResolver;

  /**
   * M15 安全边界配置（PII 脱敏、提示词越狱拦截、确定性策略规则、出网沙箱）
   */
  security?: AiSecurityModuleConfig;
}

/**
 *沿当前 AI 模块的实际依赖解析范围查找 Provider 描述对象 (优先本地与已导入模块，隔离未导入模块)
 */
export function findProviderWrapperInScope(token: any, moduleRef?: ModuleRef): any {
  if (!moduleRef || !token) return null;
  const container = (moduleRef as any).container;
  if (!container?.getModules) return null;

  const allModules: any[] = Array.from(container.getModules().values());
  const currentAiAgentModule =
    allModules.find((m: any) => {
      const refWrapper = m.providers?.get(moduleRef.constructor) || m.providers?.get(ModuleRef);
      return refWrapper?.instance === moduleRef;
    }) || allModules.find((m: any) => m.metatype?.name === 'AiAgentModule');

  if (!currentAiAgentModule) return null;

  // 1. 当前模块自身注册的 providers
  if (currentAiAgentModule.providers?.has(token)) {
    return currentAiAgentModule.providers.get(token);
  }

  // 2. 当前模块直接导入或通过导出链公开的 providers
  const visited = new Set<string>();
  const searchInImports = (mod: any, isTraversing: boolean): any => {
    const imports = Array.from(mod.imports?.values() || []);
    let children: any[] = imports;
    if (isTraversing) {
      const contextModuleExports = mod.exports;
      children = children.filter((child: any) =>
        contextModuleExports?.has(child.metatype) || contextModuleExports?.has(child.token)
      );
    }
    for (const relatedModule of children) {
      if (visited.has(relatedModule.id)) continue;
      visited.add(relatedModule.id);
      const { providers, exports } = relatedModule;
      if (exports?.has(token) && providers?.has(token)) {
        return providers.get(token);
      }
      const found = searchInImports(relatedModule, true);
      if (found) return found;
    }
    return null;
  };

  const foundInImports = searchInImports(currentAiAgentModule, false);
  if (foundInImports) return foundInImports;

  // 3. 全局模块中公开导出的 providers
  for (const globalMod of (container.globalModules || [])) {
    if (globalMod.exports?.has(token) && globalMod.providers?.has(token)) {
      return globalMod.providers.get(token);
    }
  }

  return null;
}

/**
 * 检查指定 Token 是否在当前模块解析作用域内解析为请求作用域服务
 */
export function isTokenRequestScoped(rawToken: any, moduleRef?: ModuleRef, visited = new Set<any>()): boolean {
  const token = unwrapForwardRef(rawToken);
  if (!token) return false;
  if (token === REQUEST || token === 'REQUEST') return true;

  if (moduleRef) {
    const wrapper = findProviderWrapperInScope(token, moduleRef);
    if (wrapper) {
      if (
        wrapper.scope === Scope.REQUEST ||
        (typeof wrapper.isDependencyTreeStatic === 'function' && !wrapper.isDependencyTreeStatic())
      ) {
        return true;
      }
      return false;
    }
  }

  // 若 Token 本身为类构造函数，递归检查其自身元数据
  return typeof token === 'function' && isRequestScopedClass(token, moduleRef, visited);
}

/**
 * 递归检查类是否声明了 Scope.REQUEST、注入了 REQUEST，或依赖了请求作用域服务
 */
function isRequestScopedClass(target: any, moduleRef?: ModuleRef, visited = new Set<any>()): boolean {
  if (typeof target !== 'function' || visited.has(target)) return false;
  visited.add(target);

  // 1. 类自身声明了 Scope.REQUEST
  const scopeMeta = Reflect.getMetadata(SCOPE_OPTIONS_METADATA, target);
  if (scopeMeta?.scope === Scope.REQUEST) return true;

  // 2. 构造函数参数：按参数索引合并显式 @Inject 元数据与 design:paramtypes，显式声明严格覆盖同位置参数类型
  const paramTypes: any[] = Reflect.getMetadata('design:paramtypes', target) || [];
  const paramDeps: any[] = Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) || [];

  const mergedParamTokens: any[] = [...paramTypes];
  for (const d of paramDeps) {
    if (d && typeof d.index === 'number') {
      mergedParamTokens[d.index] = d.param;
    }
  }

  for (const token of mergedParamTokens) {
    if (isTokenRequestScoped(token, moduleRef, visited)) {
      return true;
    }
  }

  // 3. 属性注入中注入了 REQUEST、自定义 Token 或请求作用域服务
  const propDeps = Reflect.getMetadata(PROPERTY_DEPS_METADATA, target) || [];
  for (const d of propDeps) {
    if (isTokenRequestScoped(d?.type, moduleRef, visited)) {
      return true;
    }
  }

  return false;
}

/**
 * 模块异步配置契约 (支持依赖注入宿主 ConfigService 或业务模块)
 */
export interface AiAgentModuleAsyncOptions {
  /**
   * 模块依赖导入
   */
  imports?: any[];

  /**
   * 网关访问端点（必须在顶层配置，路由注册需静态确定）
   */
  endpoint?: string;

  /**
   * 顶层静态守卫列表
   */
  guards?: AiAgentGuardToken[];

  /**
   * 自定义上下文解析器
   */
  contextResolver?: (req: any) => AiAgentChatContext | Promise<AiAgentChatContext>;

  /**
   * 异步配置工厂函数
   */
  useFactory?: (...args: any[]) => Promise<AiAgentAsyncFactoryOptions> | AiAgentAsyncFactoryOptions;

  /**
   * 注入的依赖服务 Token
   */
  inject?: any[];

  /**
   * 顶层模型工厂实现、工厂类或注入提供者
   */
  modelFactory?: AiAgentModelFactoryConfig;

  /**
   * 模型工厂配置选项
   */
  modelOptions?: any;

  /**
   * 会话与消息持久化配置 (M11)
   */
  persistence?: {
    enabled?: boolean;
    required?: boolean;
  };

  /**
   * 任务管理与两态取消端点路径 (默认基于 endpoint 派生为 'ai-agent/tasks')
   */
  tasksEndpoint?: string;

  /**
   * 是否自动挂载内置 AiTaskController (默认 true；宿主若自建控制器可设为 false)
   */
  registerTaskController?: boolean;

  /**
   * M15 安全边界配置（PII 脱敏、提示词越狱拦截、确定性策略规则、出网沙箱）
   */
  security?: AiSecurityModuleConfig;
  enableAdminApi?: boolean;
  securityResolver?: AiSecurityContextResolver;
  pgPool?: Pool;
  tenantDbExecutor?: AiTenantDatabaseExecutor;
}

export async function resolveModelFactoryFromConfig(
  factoryConfig: any,
  moduleRef: ModuleRef,
): Promise<AiAgentModelFactory> {
  if (!factoryConfig) {
    return moduleRef.get(ModelProviderFactory, { strict: true });
  }

  // 统一提取类构造函数进行请求作用域校验
  const targetClass =
    typeof factoryConfig === 'function'
      ? /^class\s/.test(String(factoryConfig))
        ? factoryConfig
        : null
      : typeof factoryConfig === 'object' && factoryConfig?.useClass
      ? factoryConfig.useClass
      : null;

  if (targetClass) {
    if (isRequestScopedClass(targetClass, moduleRef)) {
      throw new Error(
        `[AiAgentModule] Request-scoped model factory class '${targetClass.name}' cannot be resolved dynamically inside async useFactory(). Please declare it at top-level AiAgentModule.forRootAsync({ modelFactory: ${targetClass.name}, imports: [...] }) so NestJS can manage request-scoped lifecycles and injection context natively.`,
      );
    }
    return await moduleRef.create(targetClass);
  }

  // 1. 纯函数式工厂
  if (typeof factoryConfig === 'function') {
    return {
      createModel: (body: any, context?: AiAgentChatContext) =>
        factoryConfig(body, context),
    };
  }
  // 2. 检查是否为标准 NestJS Provider 描述对象
  if (typeof factoryConfig === 'object') {
    if ('useFactory' in factoryConfig || 'useExisting' in factoryConfig) {
      throw new Error(
        `[AiAgentModule] Dynamic Provider descriptors with 'useFactory' or 'useExisting' are not supported inside async useFactory(). Please declare your modelFactory Provider at the top-level AiAgentModule.forRootAsync({ modelFactory: ... }) so NestJS DI container can register and resolve it with native scopes and strict module isolation.`,
      );
    }
    if (factoryConfig.useValue) {
      return factoryConfig.useValue;
    }
  }
  return factoryConfig;
}

function resolveModelProviders(factory: any): Provider[] {
  if (!factory) {
    return [{ provide: AI_AGENT_MODEL_FACTORY, useExisting: ModelProviderFactory }];
  }
  if (typeof factory === 'function') {
    const isClass = /^class\s/.test(String(factory));
    return [
      isClass
        ? { provide: AI_AGENT_MODEL_FACTORY, useClass: factory }
        : {
            provide: AI_AGENT_MODEL_FACTORY,
            useValue: {
              createModel: (body: any, context?: AiAgentChatContext) => factory(body, context),
            },
          },
    ];
  }
  if (typeof factory === 'object' && 'provide' in factory) {
    const customProvider = factory as Provider;
    const customProvideToken = (customProvider as { provide: any }).provide;
    const providers: Provider[] = [customProvider];
    if (customProvideToken !== AI_AGENT_MODEL_FACTORY) {
      providers.push({
        provide: AI_AGENT_MODEL_FACTORY,
        useExisting: customProvideToken,
      });
    }
    return providers;
  }
  return [{ provide: AI_AGENT_MODEL_FACTORY, useValue: factory }];
}

export function findProviderInScope(token: any, moduleRef?: ModuleRef): any {
  if (!moduleRef) return null;
  try {
    const p = moduleRef.get(token, { strict: false });
    if (p) return p;
  } catch {}

  const container = (moduleRef as any)?.container;
  if (container?.getModules) {
    for (const mod of container.getModules().values()) {
      if (mod.providers?.has(token)) {
        const wrapper = mod.providers.get(token);
        if (wrapper?.instance) return wrapper.instance;
        if (wrapper?.value) return wrapper.value;
        return wrapper;
      }
    }
  }
  return null;
}

@Injectable()
export class AiAgentBootstrapService implements OnModuleInit {
  constructor(
    @Inject('AI_AGENT_MODULE_OPTIONS')
    private readonly moduleOptions: any,
    @Inject(ModuleRef)
    private readonly moduleRef: ModuleRef,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(IdempotencyService)
    private readonly idempotencyService?: IdempotencyService,
    @Optional()
    @Inject(ActionTicketService)
    private readonly actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(AiAuditService)
    private readonly aiAuditService?: AiAuditService,
    @Optional()
    @Inject(PolicyEngineService)
    private readonly policyEngine?: PolicyEngineService,
  ) {}

  onModuleInit() {
    if (this.serverToolRegistry && this.idempotencyService) {
      this.serverToolRegistry.setIdempotencyService(this.idempotencyService);
    }
    if (this.serverToolRegistry && this.actionTicketService) {
      this.serverToolRegistry.setActionTicketService(this.actionTicketService);
    }
    if (this.serverToolRegistry && this.aiAuditService) {
      this.serverToolRegistry.setAuditService(this.aiAuditService);
    }
    if (this.serverToolRegistry && this.policyEngine) {
      this.serverToolRegistry.setPolicyEngine(this.policyEngine);
    }

    if (this.moduleOptions?.persistence?.enabled === true) {
      const storageProvider = findProviderInScope(STORAGE_PROVIDER_TOKEN, this.moduleRef);
      if (!storageProvider) {
        throw new Error(
          '[AiAgentModule] Persistence is enabled (persistence.enabled=true), but no STORAGE_PROVIDER_TOKEN was provided. Please import AiStorageModule or provide an AiStorageProvider.',
        );
      }
      const taskStorageProvider = findProviderInScope(AI_TASK_STORAGE_PROVIDER_TOKEN, this.moduleRef);
      if (!taskStorageProvider) {
        throw new Error(
          '[AiAgentModule] Persistence is enabled (persistence.enabled=true), but no AI_TASK_STORAGE_PROVIDER_TOKEN was provided. Please import AiStorageModule or provide an AiTaskStorageProvider.',
        );
      }
      const ledgerStorageProvider = findProviderInScope(AI_LEDGER_STORAGE_PROVIDER_TOKEN, this.moduleRef);
      if (!ledgerStorageProvider) {
        throw new Error(
          '[AiAgentModule] Persistence is enabled (persistence.enabled=true), but no AI_LEDGER_STORAGE_PROVIDER_TOKEN was provided. Please import AiStorageModule or provide an AiLedgerStorageProvider.',
        );
      }
    }
  }
}

@Module({
  imports: [AiAgentToolsCoreModule],
  providers: [
    AiExceptionFilter,
    DynamicAiAgentGuard,
    ActionTicketService,
    HumanPresenceGuard,
    TaskRegistryService,
    RingChunkBufferService,
    TaskAggregationService,
    PostgresSearchService,
    McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
    DeepSeekProtocolAdapter,
    ModelCapabilityRegistryService,
    AesGcmCredentialVault,
    ProviderCacheManager,
    ModelProviderFactory,
    RobustJsonParser,
    ToolExecutionGateway,
    StructuredOutputService,
    RunAbortManager,
    AgentLoopController,
    AgentRunner,
    TaskEventBuffer,
    TaskStateService,
    IdempotencyService,
    TaskCancellationService,
    TaskRecoveryCoordinatorService,
    TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
    AiAuditService,
    PiiMaskerService,
    PromptGuardService,
    PolicyEngineService,
    SafeFetchService,
    {
      provide: AI_SECURITY_OPTIONS_TOKEN,
      useValue: {},
    },
    {
      provide: MODEL_CAPABILITY_REGISTRY_TOKEN,
      useExisting: ModelCapabilityRegistryService,
    },
    {
      provide: AI_AGENT_MODEL_FACTORY,
      useExisting: ModelProviderFactory,
    },
  ],
  exports: [
    AiAgentToolsCoreModule,
    AiExceptionFilter,
    DynamicAiAgentGuard,
    ActionTicketService,
    HumanPresenceGuard,
    TaskRegistryService,
    RingChunkBufferService,
    TaskAggregationService,
    PostgresSearchService,
    McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
    DeepSeekProtocolAdapter,
    ModelCapabilityRegistryService,
    AesGcmCredentialVault,
    ProviderCacheManager,
    ModelProviderFactory,
    RobustJsonParser,
    ToolExecutionGateway,
    StructuredOutputService,
    RunAbortManager,
    AgentLoopController,
    AgentRunner,
    TaskEventBuffer,
    TaskStateService,
    IdempotencyService,
    TaskCancellationService,
    TaskRecoveryCoordinatorService,
    TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
    AiAuditService,
    PiiMaskerService,
    PromptGuardService,
    PolicyEngineService,
    SafeFetchService,
    {
      provide: AI_SECURITY_OPTIONS_TOKEN,
      useValue: {},
    },
    MODEL_CAPABILITY_REGISTRY_TOKEN,
    AI_AGENT_MODEL_FACTORY,
  ],
})

export class AiAgentModule {

  static forRoot(options: AiAgentModuleOptions = {}): DynamicModule {
    const safeImports = resolveModuleImports(options.imports);
    tagDynamicModules(safeImports);
    const cleanEndpoint = normalizeEndpoint(options.endpoint);
    const guards = options.guards || [];
    const controllerClass = createAiAgentGatewayController(cleanEndpoint, guards);
    const controllers: Type<any>[] = [controllerClass];
    if (options.registerTaskController !== false) {
      controllers.push(createAiTaskController(options.tasksEndpoint ?? cleanEndpoint));
    }
    if (options.enableAdminApi) {
      controllers.push(...AI_ADMIN_CONTROLLERS);
    }

    const storageImports =
      options.pgPool || options.tenantDbExecutor
        ? [
            AiPostgresStorageModule.forRoot({
              pgPool: options.pgPool,
              tenantDbExecutor: options.tenantDbExecutor,
            }),
          ]
        : [];

    const securityResolverProviders: Provider[] = options.securityResolver
      ? [{ provide: AI_SECURITY_CONTEXT_RESOLVER, useValue: options.securityResolver }]
      : [];

    const modelProviders = resolveModelProviders(options.modelFactory);

    const contextResolverProviders: Provider[] = [
      {
        provide: AI_AGENT_CONTEXT_RESOLVER,
        useValue: options.contextResolver || null,
      },
    ];

    const resolvedOptions: AiAgentModuleOptions = {
      ...options,
      imports: safeImports,
    };

    return {
      module: AiAgentModule,
      global: true,
      imports: [AiAgentToolsCoreModule, ...storageImports, ...safeImports],
      controllers,
      providers: [
        {
          provide: 'AI_AGENT_MODULE_OPTIONS',
          useValue: resolvedOptions,
        },
        {
          provide: AI_MODEL_OPTIONS_TOKEN,
          useValue: options.modelOptions || {},
        },
        {
          provide: AI_SECURITY_OPTIONS_TOKEN,
          useValue: options.security || {},
        },
        DynamicAiAgentGuard,
        ActionTicketService,
        HumanPresenceGuard,
        TaskRegistryService,
        RingChunkBufferService,
        TaskAggregationService,
        PostgresSearchService,
        McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
        DeepSeekProtocolAdapter,
        ModelCapabilityRegistryService,
        AesGcmCredentialVault,
        ProviderCacheManager,
        ModelProviderFactory,
        RobustJsonParser,
        ToolExecutionGateway,
        StructuredOutputService,
        RunAbortManager,
        AgentLoopController,
        AgentRunner,
        TaskEventBuffer,
        TaskStateService,
        IdempotencyService,
        TaskCancellationService,
        TaskRecoveryCoordinatorService,
        TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
        AiAuditService,
        PiiMaskerService,
        PromptGuardService,
        PolicyEngineService,
        SafeFetchService,
        {
          provide: MODEL_CAPABILITY_REGISTRY_TOKEN,
          useExisting: ModelCapabilityRegistryService,
        },
        ...contextResolverProviders,
        ...(options.enableAdminApi || options.securityResolver
          ? [
              {
                provide: AI_SECURITY_CONTEXT_RESOLVER,
                useFactory: (opts: any) =>
                  opts?.securityResolver || options.securityResolver || null,
                inject: ['AI_AGENT_MODULE_OPTIONS'],
              },
            ]
          : []),
        ...modelProviders,
        AiAdminPermissionGuard,
        AiAgentBootstrapService,
        AiExceptionFilter,
      ],
      exports: [
        AiAgentToolsCoreModule,
        ...storageImports,
        ...(options.enableAdminApi || options.securityResolver
          ? [AI_SECURITY_CONTEXT_RESOLVER]
          : []),
        AiAdminPermissionGuard,
        AiAgentBootstrapService,
        AiExceptionFilter,
        DynamicAiAgentGuard,
        ActionTicketService,
        HumanPresenceGuard,
        TaskRegistryService,
        RingChunkBufferService,
        TaskAggregationService,
        PostgresSearchService,
        McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
        DeepSeekProtocolAdapter,
        ModelCapabilityRegistryService,
        AesGcmCredentialVault,
        ProviderCacheManager,
        ModelProviderFactory,
        RobustJsonParser,
        ToolExecutionGateway,
        StructuredOutputService,
        RunAbortManager,
        AgentLoopController,
        AgentRunner,
        TaskEventBuffer,
        TaskStateService,
        IdempotencyService,
        TaskCancellationService,
        TaskRecoveryCoordinatorService,
        TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
        AiAuditService,
        PiiMaskerService,
        PromptGuardService,
        PolicyEngineService,
        SafeFetchService,
        MODEL_CAPABILITY_REGISTRY_TOKEN,
        AI_AGENT_MODEL_FACTORY,
        AI_AGENT_CONTEXT_RESOLVER,
        AI_MODEL_OPTIONS_TOKEN,
        AI_SECURITY_OPTIONS_TOKEN,
        'AI_AGENT_MODULE_OPTIONS',
      ],

    };
  }

  static forRootAsync(options: AiAgentModuleAsyncOptions): DynamicModule {
    const safeImports = resolveModuleImports(options.imports);
    tagDynamicModules(safeImports);
    const cleanEndpoint = normalizeEndpoint(options.endpoint);
    const guards = options.guards || [];
    const controllerClass = createAiAgentGatewayController(cleanEndpoint, guards);
    const controllers: Type<any>[] = [controllerClass];
    if (options.registerTaskController !== false) {
      controllers.push(createAiTaskController(options.tasksEndpoint ?? cleanEndpoint));
    }
    if (options.enableAdminApi) {
      controllers.push(...AI_ADMIN_CONTROLLERS);
    }

    const storageImports =
      options.pgPool || options.tenantDbExecutor
        ? [
            AiPostgresStorageModule.forRoot({
              pgPool: options.pgPool,
              tenantDbExecutor: options.tenantDbExecutor,
            }),
          ]
        : [];

    // 1. 异步配置 Options 提供者：即使省略 useFactory 也能返回默认配置，杜绝启动报错
    const asyncOptionsProvider: Provider = {
      provide: 'AI_AGENT_MODULE_OPTIONS',
      useFactory: async (...args: any[]) => {
        const factoryOpts = options.useFactory ? await options.useFactory(...args) : {};
        if (
          (factoryOpts as any)?.endpoint &&
          normalizeEndpoint((factoryOpts as any).endpoint) !== cleanEndpoint
        ) {
          throw new Error(
            `[AiAgentModule] 'endpoint' cannot be dynamically returned from useFactory because NestJS route registration is synchronous at module definition time. Please configure 'endpoint' directly in AiAgentModule.forRootAsync({ endpoint: '...' }).`,
          );
        }
        return {
          ...options,
          ...factoryOpts,
          imports: safeImports,
          // 严格按静态守卫在前、异步守卫在后的顺序合并，确保执行顺序与依赖关系正确
          guards: [...(options.guards || []), ...((factoryOpts as any)?.guards || [])],
        };
      },
      inject: options.inject || [],
    };

    // 2. 上下文解析器提供者
    const contextResolverProviders: Provider[] = [
      {
        provide: AI_AGENT_CONTEXT_RESOLVER,
        useFactory: (opts: any) =>
          opts?.contextResolver || options.contextResolver || null,
        inject: ['AI_AGENT_MODULE_OPTIONS'],
      },
    ];

    // 3. 模型选项提供者
    const modelOptionsProvider: Provider = {
      provide: AI_MODEL_OPTIONS_TOKEN,
      useFactory: (opts: any) => opts?.modelOptions || options.modelOptions || {},
      inject: ['AI_AGENT_MODULE_OPTIONS'],
    };

    const securityOptionsProvider: Provider = {
      provide: AI_SECURITY_OPTIONS_TOKEN,
      useFactory: (opts: any) => opts?.security || options.security || {},
      inject: ['AI_AGENT_MODULE_OPTIONS'],
    };

    // 4. 统一模型工厂实例化与解析提供者 (支持顶层 Class / Provider / 实例 / 函数式工厂，及通过容器安全解析)
    const modelProviders: Provider[] = options.modelFactory
      ? resolveModelProviders(options.modelFactory)
      : [
          {
            provide: AI_AGENT_MODEL_FACTORY,
            useFactory: async (
              opts: any,
              defaultFactory: ModelProviderFactory,
              moduleRef: ModuleRef,
            ) => {
              if (!opts?.modelFactory) {
                return defaultFactory;
              }
              return await resolveModelFactoryFromConfig(opts.modelFactory, moduleRef);
            },
            inject: ['AI_AGENT_MODULE_OPTIONS', ModelProviderFactory, ModuleRef],
          },
        ];

    return {
      module: AiAgentModule,
      global: true,
      imports: [AiAgentToolsCoreModule, ...storageImports, ...safeImports],
      controllers,
      providers: [
        asyncOptionsProvider,
        modelOptionsProvider,
        securityOptionsProvider,
        DynamicAiAgentGuard,
        ActionTicketService,
        HumanPresenceGuard,
        TaskRegistryService,
        RingChunkBufferService,
        TaskAggregationService,
        PostgresSearchService,
        McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
        DeepSeekProtocolAdapter,
        ModelCapabilityRegistryService,
        AesGcmCredentialVault,
        ProviderCacheManager,
        ModelProviderFactory,
        RobustJsonParser,
        ToolExecutionGateway,
        StructuredOutputService,
        RunAbortManager,
        AgentLoopController,
        AgentRunner,
        TaskEventBuffer,
        TaskStateService,
        IdempotencyService,
        TaskCancellationService,
        TaskRecoveryCoordinatorService,
        TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
        AiAuditService,
        PiiMaskerService,
        PromptGuardService,
        PolicyEngineService,
        SafeFetchService,
        {
          provide: MODEL_CAPABILITY_REGISTRY_TOKEN,
          useExisting: ModelCapabilityRegistryService,
        },
        ...contextResolverProviders,
        ...(options.enableAdminApi || options.securityResolver
          ? [
              {
                provide: AI_SECURITY_CONTEXT_RESOLVER,
                useFactory: (opts: any) =>
                  opts?.securityResolver || options.securityResolver || null,
                inject: ['AI_AGENT_MODULE_OPTIONS'],
              },
            ]
          : []),
        ...modelProviders,
        AiAdminPermissionGuard,
        AiAgentBootstrapService,
        AiExceptionFilter,
      ],
      exports: [
        AiAgentToolsCoreModule,
        ...storageImports,
        ...(options.enableAdminApi || options.securityResolver
          ? [AI_SECURITY_CONTEXT_RESOLVER]
          : []),
        AiAdminPermissionGuard,
        AiAgentBootstrapService,
        AiExceptionFilter,
        DynamicAiAgentGuard,
        ActionTicketService,
        HumanPresenceGuard,
        TaskRegistryService,
        RingChunkBufferService,
        TaskAggregationService,
        PostgresSearchService,
        McpClientManagerService,
    McpClientService,
    TokenCounterService,
    InMemoryAiQuotaProvider,
    TenantQuotaService,
    BudgetEnforcerService,
    AiMetricsCollectorService,
    AiMetricsInterceptor,
    OtelTracingService,
    AiRateLimiterGuard,
    InMemorySessionForkProvider,
    SessionForkService,
    InMemorySessionRetentionProvider,
    SessionRetentionService,
    AttachmentParserService,
    UserMemoryService,
    MemoryClusteringService,
    MemoryCleanupJob,
    KnowledgeChunkerService,
    HybridSearchService,
    ContextCompressorService,
    SkillRegistryService,
    SkillRouterService,
    SkillGovernanceService,
        DeepSeekProtocolAdapter,
        ModelCapabilityRegistryService,
        AesGcmCredentialVault,
        ProviderCacheManager,
        ModelProviderFactory,
        RobustJsonParser,
        ToolExecutionGateway,
        StructuredOutputService,
        RunAbortManager,
        AgentLoopController,
        AgentRunner,
        TaskEventBuffer,
        TaskStateService,
        IdempotencyService,
        TaskCancellationService,
        TaskRecoveryCoordinatorService,
        TaskFallbackService,
    SagasCoordinator,
    ToolSearchService,
    ToolMarketplaceService,
    McpServerService,
    WorkflowEngineService,
        AiAuditService,
        PiiMaskerService,
        PromptGuardService,
        PolicyEngineService,
        SafeFetchService,
        MODEL_CAPABILITY_REGISTRY_TOKEN,
        AI_AGENT_MODEL_FACTORY,
        AI_AGENT_CONTEXT_RESOLVER,
        AI_MODEL_OPTIONS_TOKEN,
        AI_SECURITY_OPTIONS_TOKEN,
        'AI_AGENT_MODULE_OPTIONS',
      ],

    };
  }
}
