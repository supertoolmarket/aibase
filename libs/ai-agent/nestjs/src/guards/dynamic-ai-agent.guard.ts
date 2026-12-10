import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Inject,
  Optional,
  Type,
  Scope,
  OnModuleInit,
} from '@nestjs/common';
import { ModuleRef, ContextIdFactory } from '@nestjs/core';
import { isObservable, lastValueFrom } from 'rxjs';
import type { AiAgentModuleOptions } from '../ai-agent.module';
import { AI_AGENT_DYNAMIC_MODULE_ID, unwrapForwardRef } from '../constants';

/**
 * 动态复合守卫：按统一配置顺序依次执行全部声明的守卫（包含静态配置与 useFactory 异步返回的 guards）
 * 严格使用 NestJS 依赖注入容器解析守卫，杜绝无参实例化导致的依赖缺失
 */
@Injectable()
export class DynamicAiAgentGuard implements CanActivate, OnModuleInit {
  private explicitDirectModules?: Set<any>;

  constructor(
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Optional()
    @Inject('AI_AGENT_MODULE_OPTIONS')
    private readonly options?: AiAgentModuleOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.getExplicitDirectModules();
  }

  /**
   * 动态模块实例精确匹配：优先使用装配阶段保存的唯一 DynamicModule 标识比对，免疫运行时状态变更与 deep-hash 漂移
   */
  private matchesDynamicModule(m: any, rawImp: any): boolean {
    const imp = unwrapForwardRef(rawImp);
    if (!imp || m.metatype !== unwrapForwardRef(imp.module)) return false;

    const container = (this.moduleRef as any).container;

    // 1. 优先使用 Nest 容器原生 moduleCompiler 提取元数据并生成 token（同步精确比对，完美兼容 default 与 deep-hash）
    const compiler = container?.getModuleCompiler?.() || container?.moduleCompiler;
    if (compiler) {
      try {
        const { type, dynamicMetadata } = compiler.extractMetadata(imp);
        const keyFactory = compiler.moduleOpaqueKeyFactory || compiler._moduleOpaqueKeyFactory;
        const token = dynamicMetadata
          ? keyFactory?.createForDynamic(type, dynamicMetadata, imp)
          : keyFactory?.createForStatic(type, imp);
        if (token && m.token === token) return true;
      } catch {}
    }

    const dynamicMeta = container?.dynamicModulesMetadata?.get?.(m.token);

    // 2. 使用模块装配阶段保存的唯一 DynamicModule 标识比对（免疫运行时状态变更与 deep-hash 漂移）
    if (imp[AI_AGENT_DYNAMIC_MODULE_ID] && dynamicMeta?.[AI_AGENT_DYNAMIC_MODULE_ID] === imp[AI_AGENT_DYNAMIC_MODULE_ID]) {
      return true;
    }

    // 3. 检查 Nest 赋予 originalRef 的 K_MODULE_ID Symbol 标识 (default 模式)
    for (const s of Object.getOwnPropertySymbols(imp)) {
      if (imp[s] === m.token) return true;
    }

    return false;
  }

  /**
   * 获取当前 AI 模块显式导入并可直接访问的模块集合（装配期或首次初始化即固化缓存）
   */
  private async getExplicitDirectModules(): Promise<Set<any>> {
    if (this.explicitDirectModules) {
      return this.explicitDirectModules;
    }

    const resolvedImports = await Promise.all(
      (this.options?.imports || []).map(async (rawImp: any) => {
        let unwrapped = unwrapForwardRef(rawImp);
        if (unwrapped && typeof unwrapped.then === 'function') {
          unwrapped = await unwrapped;
        }
        return unwrapForwardRef(unwrapped);
      }),
    );

    const allModules: any[] = Array.from((this.moduleRef as any).container?.getModules()?.values() || []);
    const currentAiAgentModule =
      allModules.find((m: any) => {
        const refWrapper = m.providers?.get(this.moduleRef.constructor) || m.providers?.get(ModuleRef);
        if (refWrapper?.instance === this.moduleRef) return true;
        const guardWrapper = m.providers?.get(DynamicAiAgentGuard);
        if (guardWrapper?.instance === this) return true;
        return false;
      }) || allModules.find((m: any) => m.metatype?.name === 'AiAgentModule') || allModules[0];

    this.explicitDirectModules = new Set<any>();
    if (currentAiAgentModule) {
      this.explicitDirectModules.add(currentAiAgentModule);
      for (const m of currentAiAgentModule.imports || []) {
        if (!m.isGlobal) {
          // 非全局模块：只有当前模块实际导入的容器实例才会出现在 currentAiAgentModule.imports 中
          this.explicitDirectModules.add(m);
        } else {
          // 全局模块：检查调用方是否显式在 options.imports 中指定了该全局模块（用于消除同名全局模块歧义）
          const isExplicitGlobal = resolvedImports.some((rawImp: any) => {
            const imp = unwrapForwardRef(rawImp);
            if (imp === m || imp === m.metatype) return true;
            if (imp?.module) return this.matchesDynamicModule(m, imp);
            return false;
          });
          if (isExplicitGlobal) {
            this.explicitDirectModules.add(m);
          }
        }
      }
    }
    return this.explicitDirectModules;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allGuards = this.options?.guards || [];
    if (allGuards.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const contextId = ContextIdFactory.getByRequest(req);
    this.moduleRef.registerRequestByContextId(req, contextId);

    // 获取当前 DynamicAiAgentGuard 实例所属的唯一 AiAgentModule 实例
    const allModules: any[] = Array.from((this.moduleRef as any).container?.getModules()?.values() || []);
    const currentAiAgentModule = allModules.find((m: any) => {
      const refWrapper = m.providers?.get(this.moduleRef.constructor) || m.providers?.get(ModuleRef);
      if (refWrapper?.instance === this.moduleRef) return true;
      const guardWrapper = m.providers?.get(DynamicAiAgentGuard);
      if (guardWrapper?.instance === this) return true;
      return false;
    }) || allModules.find((m: any) => m.metatype?.name === 'AiAgentModule') || allModules[0];

    const directModules = await this.getExplicitDirectModules();

    // 2. 导出链递归遍历：仅沿当前模块实际导入关系链检查 exports
    const isModuleExportedBy = (parent: any, child: any): boolean => {
      const exports = parent?.exports;
      if (!exports || !child) return false;
      return Boolean(
        exports.has(child) ||
        (child.metatype && exports.has(child.metatype)) ||
        (child.token && exports.has(child.token)),
      );
    };

    const accessibleModules = new Set<any>(directModules);
    const exportQueue = Array.from(directModules);
    while (exportQueue.length > 0) {
      const current = exportQueue.shift();
      if (!current?.exports) continue;
      // 只检查 current 实际导入的模块（child 必须是 current.imports 中的真实模块实例）
      for (const child of current.imports || []) {
        if (!accessibleModules.has(child) && isModuleExportedBy(current, child)) {
          accessibleModules.add(child);
          exportQueue.push(child);
        }
      }
    }

    const isExplicitlyImported = (host: any): boolean => {
      return Boolean(host && accessibleModules.has(host));
    };

    const isExportedBy = (host: any, guardToken: any): boolean => {
      if (!host) return false;
      if (host === currentAiAgentModule) return true;
      return Boolean(host.exports?.has(guardToken));
    };

    const isExportedProvider = (host: any, link: any, guardToken: any): boolean => {
      if (!host || !isExportedBy(host, guardToken)) {
        return false;
      }
      // 必须是模块明确声明的实际 Provider（位于 host.providers 中），而非控制器或方法上 @UseGuards 动态生成于 host.injectables 的局部守卫记录
      const wrapper = link.wrapperRef;
      if (!wrapper) return false;
      return Boolean(host.providers?.has(link.token) || host.providers?.has(guardToken) || host.providers?.has(wrapper.token));
    };

    for (const rawGuard of allGuards) {
      const guard = unwrapForwardRef(rawGuard);
      let instance!: CanActivate;
      if (typeof guard === 'function' || typeof guard === 'string' || typeof guard === 'symbol') {
        let instanceLinks: any[] = [];
        try {
          instanceLinks = (this.moduleRef as any).instanceLinksHost.get(guard, { each: true });
        } catch {
          instanceLinks = [];
        }

        const guardName = typeof guard === 'function' ? guard.name : String(guard);

        // 1. 显式导入/重导出优先匹配（包含显式导入的 @Global 模块，以消除同名多全局模块冲突）
        const explicitlyImportedExportedLinks = instanceLinks.filter(
          (l) =>
            (l.wrapperRef?.host === currentAiAgentModule || isExplicitlyImported(l.wrapperRef?.host)) &&
            isExportedProvider(l.wrapperRef?.host, l, guard),
        );

        // 2. 未显式导入的全局模块回退
        const globalExportedLinks = instanceLinks.filter(
          (l) =>
            l.wrapperRef?.host?.isGlobal &&
            !isExplicitlyImported(l.wrapperRef?.host) &&
            isExportedProvider(l.wrapperRef?.host, l, guard),
        );

        // 按 host 模块去重（对静态模块按 metatype 去重，杜绝 forwardRef 在容器中生成双重 Module 实例导致的自我假歧义；动态模块按唯一 token 去重）
        const getHostDedupeKey = (host: any): any => {
          const container = (this.moduleRef as any).container;
          const isDynamic = container?.dynamicModulesMetadata?.has?.(host.token);
          if (isDynamic) {
            return host.token;
          }
          return host.metatype;
        };

        const uniqueImportedHostMap = new Map<any, any>();
        for (const link of explicitlyImportedExportedLinks) {
          const host = link.wrapperRef?.host;
          const key = getHostDedupeKey(host);
          if (key && !uniqueImportedHostMap.has(key)) {
            uniqueImportedHostMap.set(key, link);
          }
        }
        const distinctImportedLinks = Array.from(uniqueImportedHostMap.values());

        const uniqueGlobalHostMap = new Map<any, any>();
        for (const link of globalExportedLinks) {
          const host = link.wrapperRef?.host;
          const key = getHostDedupeKey(host);
          if (key && !uniqueGlobalHostMap.has(key)) {
            uniqueGlobalHostMap.set(key, link);
          }
        }
        const distinctGlobalLinks = Array.from(uniqueGlobalHostMap.values());

        let targetLink: any = null;

        if (distinctImportedLinks.length === 1) {
          targetLink = distinctImportedLinks[0];
        } else if (distinctImportedLinks.length > 1) {
          // 多个显式导入模块重复导出了同名守卫：拒绝并提示消除歧义
          const moduleNames = distinctImportedLinks
            .map((l) => l.wrapperRef?.host?.metatype?.name)
            .filter(Boolean)
            .join(', ');
          throw new Error(
            `[AiAgentModule] Ambiguous guard provider '${guardName}': registered and exported by multiple imported modules (${moduleNames}). Please disambiguate by importing only the intended module in 'imports' of AiAgentModule.`,
          );
        } else if (distinctGlobalLinks.length === 1) {
          targetLink = distinctGlobalLinks[0];
        } else if (distinctGlobalLinks.length > 1) {
          const moduleNames = distinctGlobalLinks
            .map((l) => l.wrapperRef?.host?.metatype?.name)
            .filter(Boolean)
            .join(', ');
          throw new Error(
            `[AiAgentModule] Ambiguous guard provider '${guardName}': exported by multiple global modules (${moduleNames}). Please disambiguate by specifying the intended module in 'imports' of AiAgentModule.`,
          );
        } else if (instanceLinks.length > 0) {
          // 守卫已在容器中注册，但所在模块未导入且非授权导出：严禁绕过 Provider 配置私自调用 moduleRef.create 创建无参/未授权实例
          const registeredModules = instanceLinks
            .map((l) => l.wrapperRef?.host?.metatype?.name)
            .filter(Boolean)
            .join(', ');
          throw new Error(
            `[AiAgentModule] Guard provider '${guardName}' is registered in module(s) [${registeredModules}], but none of them are imported by AiAgentModule. Please import the module in AiAgentModule.forRoot({ imports: [...] }) or declare it as @Global().`,
          );
        } else if (typeof guard === 'function') {
          // 容器中未注册任何该 Token 的 Provider：允许作为纯净守卫类通过 Nest 容器携带请求上下文实例化
          try {
            instance = await this.moduleRef.create(guard as Type<CanActivate>, contextId);
          } catch (err: any) {
            throw new Error(
              `[AiAgentModule] Failed to resolve guard '${guardName}' via NestJS DI container: ${err.message}. Ensure the guard is provided in module providers or exported from an imported module.`,
            );
          }
        } else {
          throw new Error(
            `[AiAgentModule] Guard provider '${guardName}' was not found in imported modules or AiAgentModule providers.`,
          );
        }

        if (targetLink) {
          const wrapper = targetLink.wrapperRef;
          const isRequestScoped =
            wrapper.scope === Scope.REQUEST ||
            wrapper.scope === Scope.TRANSIENT ||
            (typeof wrapper.isDependencyTreeStatic === 'function' && !wrapper.isDependencyTreeStatic());

          if (isRequestScoped) {
            instance = await (this.moduleRef as any).resolvePerContext(
              guard,
              targetLink.wrapperRef.host,
              contextId,
              { strict: true },
            );
          } else {
            instance = targetLink.wrapperRef.instance;
          }
        }
      } else {
        instance = guard;
      }

      let can = instance.canActivate(context);
      if (isObservable(can)) {
        // 与 Nest 原生守卫逻辑保持一致：等待 Observable 全部发射完毕并取最终值 (lastValueFrom)
        can = await lastValueFrom(can);
      } else {
        can = await can;
      }

      if (!can) {
        return false;
      }
    }
    return true;
  }
}

