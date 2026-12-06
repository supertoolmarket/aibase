import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Module, DynamicModule, Type } from '@nestjs/common';
import pg from 'pg';
import {
  DatabaseModule,
  AuthModule,
  RealtimeModule,
  PlatformSchedulerModule,
  PluginSchemaInstaller,
  PluginExtensionService,
  PermissionRegistry,
  JobReconciliationService,
} from '@stm/admin-core';
import type { AdminBackendPlugin, AdminFrontendPlugin } from '@stm/admin-common';

export class PluginDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginDependencyError';
  }
}

export class CircularDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CircularDependencyError';
  }
}

export class DuplicatePluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicatePluginError';
  }
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

export function isFrontendExtensionConfig(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  return Boolean(
    obj.kind === 'client-only' ||
    obj.extension !== undefined ||
    Array.isArray(obj.navItems) ||
    Array.isArray(obj.routes) ||
    Array.isArray(obj.actionBarItems) ||
    Array.isArray(obj.pageBlocks) ||
    Array.isArray(obj.dataTables) ||
    Array.isArray(obj.headerItems) ||
    Array.isArray(obj.formFields) ||
    Array.isArray(obj.customProviders),
  );
}

export function resolveFrontendExtension(exp: any, declName: string): AdminFrontendPlugin | null {
  if (!exp) return null;
  // 1. 若导出的本身就是标准 AdminFrontendPlugin（含 extension 属性）
  if (exp.extension !== undefined) {
    return {
      name: exp.name || declName,
      displayName: exp.displayName,
      version: exp.version,
      kind: exp.kind || 'client-only',
      extension: exp.extension,
    };
  }
  // 2. 若导出的是扩展配置数组 AdminDashboardExtensionConfig[] (如 demoExtensions.tsx)
  if (Array.isArray(exp) && (exp.length === 0 || exp.some((item) => isFrontendExtensionConfig(item)))) {
    return {
      name: declName,
      kind: 'client-only',
      extension: exp,
    };
  }
  // 3. 若导出的是单个扩展配置对象 AdminDashboardExtensionConfig (含 actionBarItems / pageBlocks / dataTables 等合法插槽)
  if (isFrontendExtensionConfig(exp)) {
    return {
      name: exp.name || declName,
      displayName: exp.displayName,
      version: exp.version,
      kind: exp.kind || 'client-only',
      extension: exp.extension || exp,
    };
  }
  return null;
}

export class PluginBootstrapper {
  /**
   * 拓扑排序与依赖合法性校验（Kahn 算法）
   */
  public static sortPlugins(plugins: AdminBackendPlugin[]): AdminBackendPlugin[] {
    // 1. 唯一名称冲突检测
    const seenNames = new Set<string>();
    for (const p of plugins) {
      if (seenNames.has(p.name)) {
        throw new DuplicatePluginError(`插件名称重复: ${p.name}`);
      }
      seenNames.add(p.name);
    }

    const pluginMap = new Map<string, AdminBackendPlugin>();
    for (const p of plugins) {
      pluginMap.set(p.name, p);
    }

    // 2. 必需依赖检测
    for (const p of plugins) {
      const required = p.dependencies?.required || [];
      for (const req of required) {
        if (!pluginMap.has(req)) {
          throw new PluginDependencyError(`插件 ${p.name} 缺失必需依赖插件 ${req}`);
        }
      }
    }

    // 3. 构建有向图与入度表（Kahn 算法）
    // 边：req -> p （表示 req 必须先于 p 初始化）
    const inDegree = new Map<string, number>();
    const adjList = new Map<string, string[]>();

    for (const p of plugins) {
      inDegree.set(p.name, 0);
      adjList.set(p.name, []);
    }

    for (const p of plugins) {
      const allDeps = [
        ...(p.dependencies?.required || []),
        ...(p.dependencies?.optional || []).filter((opt) => pluginMap.has(opt)),
      ];

      for (const dep of allDeps) {
        adjList.get(dep)?.push(p.name);
        inDegree.set(p.name, (inDegree.get(p.name) || 0) + 1);
      }
    }

    // 队列：所有入度为 0 的节点
    const queue: string[] = [];
    for (const [name, deg] of inDegree.entries()) {
      if (deg === 0) {
        queue.push(name);
      }
    }

    const sortedNames: string[] = [];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      sortedNames.push(curr);

      const neighbors = adjList.get(curr)!;
      for (const neighbor of neighbors) {
        const nextDeg = inDegree.get(neighbor)! - 1;
        inDegree.set(neighbor, nextDeg);
        if (nextDeg === 0) {
          queue.push(neighbor);
        }
      }
    }

    // 4. 成环检测
    if (sortedNames.length !== plugins.length) {
      const cycleNodes = plugins.filter((p) => inDegree.get(p.name)! > 0).map((p) => p.name);
      throw new CircularDependencyError(`检测到插件依赖循环成环: ${cycleNodes.join(' -> ')} -> ${cycleNodes[0]}`);
    }

    return sortedNames.map((name) => pluginMap.get(name)!);
  }

  /**
   * 全栈插件一致性静态校验（单侧配置强阻断，在特权安装前发生，零 DDL 执行）
   */
  public static validateFullstackConsistency(
    backendPlugins: AdminBackendPlugin[] = [],
    frontendPlugins: AdminFrontendPlugin[] = [],
  ): void {
    const backendFullstack = new Set(
      backendPlugins.filter((p) => p.kind === 'fullstack').map((p) => p.name),
    );
    const frontendFullstack = new Set(
      frontendPlugins.filter((p) => p.kind === 'fullstack').map((p) => p.name),
    );

    // 检查前端有而后端无
    for (const feName of frontendFullstack) {
      if (!backendFullstack.has(feName)) {
        throw new ConfigurationError(`全栈插件 ${feName} 未同时配置前后端组件: 缺少后端模块`);
      }
    }

    // 检查后端有而前端无
    for (const beName of backendFullstack) {
      if (!frontendFullstack.has(beName)) {
        throw new ConfigurationError(`全栈插件 ${beName} 未同时配置前后端组件: 缺少前端组件`);
      }
    }
  }

  /**
   * 动态装配宿主 NestJS AppModule
   */
  public static createAppModule(
    backendPlugins: AdminBackendPlugin[] = [],
    frontendPlugins: AdminFrontendPlugin[] = [],
    options?: {
      controllers?: any[];
      modules?: any[];
      providers?: any[];
    },
  ): Type<any> {
    // 1. 全栈一致性校验（失败直接抛出 ConfigurationError，不执行任何安装）
    this.validateFullstackConsistency(backendPlugins, frontendPlugins);

    // 2. 依赖拓扑排序与循环检测
    const sortedPlugins = this.sortPlugins(backendPlugins);

    // 3. 为当前应用创建独立的扩展服务与权限中心实例（杜绝跨应用与测试生命周期共享污染）
    const appPermissionRegistry = new PermissionRegistry();
    const appExtensionService = new PluginExtensionService();
    appExtensionService.setPlugins(sortedPlugins);

    for (const plugin of sortedPlugins) {
      if (plugin.permissions && Array.isArray(plugin.permissions)) {
        for (const permModule of plugin.permissions) {
          appPermissionRegistry.registerModule(permModule);
        }
      }
    }

    // 4. 收集各插件的动态模块、控制器与提供者
    const dynamicImports: any[] = [
      DatabaseModule,
      RealtimeModule,
      AuthModule.forRoot({
        permissionRegistry: appPermissionRegistry,
        pluginExtensionService: appExtensionService,
      }),
      PlatformSchedulerModule.forRoot({
        pluginExtensionService: appExtensionService,
      }),
      ...(options?.modules || []),
    ];
    const extraControllers: any[] = [...(options?.controllers || [])];
    const extraProviders: any[] = [...(options?.providers || [])];

    for (const plugin of sortedPlugins) {
      if (plugin.modules) {
        dynamicImports.push(...plugin.modules);
      }
      if (plugin.controllers) {
        extraControllers.push(...plugin.controllers);
      }
      if (plugin.providers) {
        extraProviders.push(...plugin.providers);
      }
    }

    @Module({
      imports: dynamicImports,
      controllers: extraControllers,
      providers: extraProviders,
      exports: dynamicImports,
    })
    class HostAppModule {}

    return HostAppModule;
  }

  private static extractRawConfig(mod: any) {
    if (mod && mod.default) {
      return mod.default;
    }
    return mod;
  }

  private static extractBackendPlugin(mod: any, exp: any): AdminBackendPlugin | null {
    if (mod && mod.backendPlugin) {
      return mod.backendPlugin;
    }
    if (exp && exp.backend) {
      return exp.backend;
    }
    if (exp && (exp.kind === 'server-only' || exp.kind === 'fullstack' || exp.modules)) {
      return exp;
    }
    return null;
  }

  private static extractFrontendPlugin(mod: any, exp: any, targetName: string): AdminFrontendPlugin | null {
    if (mod && mod.frontendPlugin) {
      return mod.frontendPlugin;
    }
    if (exp && exp.frontend) {
      return resolveFrontendExtension(exp.frontend, targetName);
    }
    return resolveFrontendExtension(exp, targetName);
  }

  /**
   * 消费 admin.config.ts 配置文件加载全栈插件
   */
  public static async resolvePluginsFromConfig(
    configOrPath?: string | { plugins?: any[] },
  ): Promise<{ backendPlugins: AdminBackendPlugin[]; frontendPlugins: AdminFrontendPlugin[] }> {
    let rawConfig: any = configOrPath;
    let configDir = process.cwd();

    if (typeof configOrPath === 'string') {
      const resolvedConfigPath = path.resolve(process.cwd(), configOrPath);
      configDir = path.dirname(resolvedConfigPath);
      try {
        const mod = await import(pathToFileURL(resolvedConfigPath).href);
        rawConfig = this.extractRawConfig(mod);
      } catch (err) {
        throw new ConfigurationError(`无法加载配置文件: ${configOrPath} (${(err as Error).message})`);
      }
    } else if (!rawConfig) {
      const candidates = [
        path.resolve(process.cwd(), 'admin.config.ts'),
        path.resolve(process.cwd(), 'admin.config.js'),
        path.resolve(process.cwd(), 'admin.config.mjs'),
      ];
      let foundPath: string | null = null;
      for (const c of candidates) {
        if (fs.existsSync(c)) {
          foundPath = c;
          break;
        }
      }

      if (foundPath) {
        configDir = path.dirname(foundPath);
        try {
          const mod = await import(pathToFileURL(foundPath).href);
          rawConfig = this.extractRawConfig(mod);
        } catch (err) {
          throw new ConfigurationError(`配置文件解析失败: ${foundPath} (${(err as Error).message})`);
        }
      } else {
        rawConfig = { plugins: [] };
      }
    }

    const pluginDeclarations = Array.isArray(rawConfig?.plugins) ? rawConfig.plugins : [];
    const backendPlugins: AdminBackendPlugin[] = [];
    const frontendPlugins: AdminFrontendPlugin[] = [];

    for (const decl of pluginDeclarations) {
      if (typeof decl === 'string') {
        const isRelative = decl.startsWith('./') || decl.startsWith('../');
        const resolvedTarget = isRelative ? path.resolve(configDir, decl) : decl;
        const importTarget = isRelative ? pathToFileURL(resolvedTarget).href : resolvedTarget;

        let mod: any;
        try {
          mod = await import(importTarget);
        } catch (err) {
          throw new ConfigurationError(`无法加载插件模块 "${decl}": ${(err as Error).message}`);
        }

        const exp = this.extractRawConfig(mod);
        const declBaseName = path.basename(decl, path.extname(decl));

        // 依据真实契约结构精确解析前后端插件
        const b = this.extractBackendPlugin(mod, exp);
        const targetFrontendName = b?.name || declBaseName;
        const f = this.extractFrontendPlugin(mod, exp, targetFrontendName);

        // 如果后端插件声明了 kind === 'fullstack'，且前端插件也是该插件导出的，确保前端插件的 name 与 kind 保持 fullstack 一致
        if (b && b.kind === 'fullstack' && f && (!f.kind || f.kind === 'client-only')) {
          f.name = b.name;
          f.kind = 'fullstack';
        }

        if (!b && !f) {
          throw new ConfigurationError(`插件 "${decl}" 未导出有效的后端 (backendPlugin) 或前端 (frontendPlugin) 契约`);
        }

        if (b) backendPlugins.push(b);
        if (f) frontendPlugins.push(f);
      } else if (decl && typeof decl === 'object') {
        const prevBeLen = backendPlugins.length;
        const prevFeLen = frontendPlugins.length;
        if (decl.backend) backendPlugins.push(decl.backend);
        if (decl.frontend) {
          const fFromFrontend = resolveFrontendExtension(decl.frontend, decl.frontend.name || decl.name || 'frontend-plugin');
          if (fFromFrontend) frontendPlugins.push(fFromFrontend);
        }
        if (decl.kind === 'fullstack' || decl.kind === 'server-only' || decl.modules || decl.controllers || decl.schemaSql || decl.jobs) {
          backendPlugins.push(decl as any);
        }
        const hasFrontendContent =
          Boolean(decl.extension !== undefined || isFrontendExtensionConfig(decl) || Array.isArray(decl));
        if (decl.kind === 'client-only' || hasFrontendContent) {
          const fObj = resolveFrontendExtension(decl.extension || decl, decl.name || 'frontend-plugin');
          if (fObj) {
            frontendPlugins.push(fObj);
          }
        }
        if (backendPlugins.length === prevBeLen && frontendPlugins.length === prevFeLen) {
          throw new ConfigurationError(`插件配置对象未声明有效的后端或前端插件契约`);
        }
      }
    }

    return { backendPlugins, frontendPlugins };
  }

  /**
   * 特权安装全部已启用插件的 Schema 与调度权威 7 表结构
   */
  public static async installPluginsSchema(
    pool: pg.Pool,
    backendPlugins: AdminBackendPlugin[] = [],
    frontendPlugins: AdminFrontendPlugin[] = [],
    options: { runtimeRole?: string; schedulerRole?: string; ownerRole?: string } = {},
  ): Promise<void> {
    this.validateFullstackConsistency(backendPlugins, frontendPlugins);
    const sortedPlugins = this.sortPlugins(backendPlugins);

    // 1. 特权部署调度权威 7 表及版本初始化，向受限运行账号赋权
    await JobReconciliationService.installAuthoritativeSchema(pool, options);

    // 2. 特权部署各插件声明的 Schema、表结构、RLS 策略与受限账号赋权
    for (const plugin of sortedPlugins) {
      if (plugin.schemaSql) {
        await PluginSchemaInstaller.installPluginSchema(pool, {
          pluginName: plugin.name,
          schemaSql: plugin.schemaSql,
          targetSchema: plugin.targetSchema,
          schedulerTables: plugin.schedulerTables,
          tablePrivileges: plugin.tablePrivileges,
          functionGrants: plugin.functionGrants,
          postInstallSql: plugin.postInstallSql,
        }, options);
      }
    }
  }
}
