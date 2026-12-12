import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Module, DynamicModule, Type } from '@nestjs/common';
import pg from 'pg';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { PlatformSchedulerModule } from '../scheduler/scheduler.module.js';
import { PluginSchemaInstaller } from '../database/plugin-schema-installer.js';
import { CoreSchemaUpgrader } from '../database/core-schema-upgrader.js';
import { PluginExtensionService } from '../database/plugin-extension.service.js';
import { PermissionRegistry } from '../auth/permission-registry.js';
import { JobReconciliationService } from '../scheduler/job-reconciliation.service.js';
import type { AdminBackendPlugin, AdminFrontendPlugin } from '@supertoolmarket/admin-common';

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
  if (exp.extension !== undefined) {
    return {
      name: exp.name || declName,
      displayName: exp.displayName,
      version: exp.version,
      kind: exp.kind || 'client-only',
      extension: exp.extension,
    };
  }
  if (Array.isArray(exp) && (exp.length === 0 || exp.some((item) => isFrontendExtensionConfig(item)))) {
    return {
      name: declName,
      kind: 'client-only',
      extension: exp,
    };
  }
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
  public static sortPlugins(plugins: AdminBackendPlugin[]): AdminBackendPlugin[] {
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

    for (const p of plugins) {
      const required = p.dependencies?.required || [];
      for (const req of required) {
        if (!pluginMap.has(req)) {
          throw new PluginDependencyError(`插件 ${p.name} 缺失必需依赖插件 ${req}`);
        }
      }
    }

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

    if (sortedNames.length !== plugins.length) {
      const cycleNodes = plugins.filter((p) => inDegree.get(p.name)! > 0).map((p) => p.name);
      throw new CircularDependencyError(`检测到插件依赖循环成环: ${cycleNodes.join(' -> ')} -> ${cycleNodes[0]}`);
    }

    return sortedNames.map((name) => pluginMap.get(name)!);
  }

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

    for (const feName of frontendFullstack) {
      if (!backendFullstack.has(feName)) {
        throw new ConfigurationError(`全栈插件 ${feName} 未同时配置前后端组件: 缺少后端模块`);
      }
    }

    for (const beName of backendFullstack) {
      if (!frontendFullstack.has(beName)) {
        throw new ConfigurationError(`全栈插件 ${beName} 未同时配置前后端组件: 缺少前端组件`);
      }
    }
  }

  public static createAppModule(
    backendPlugins: AdminBackendPlugin[] = [],
    frontendPlugins: AdminFrontendPlugin[] = [],
    options?: {
      controllers?: any[];
      modules?: any[];
      providers?: any[];
    },
  ): Type<any> {
    this.validateFullstackConsistency(backendPlugins, frontendPlugins);

    const sortedPlugins = this.sortPlugins(backendPlugins);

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

  private static isTypeScriptRuntime(): boolean {
    const entry = process.argv[1] || '';
    if (/\.(?:ts|tsx|mts|cts)$/i.test(entry)) return true;
    const execArgs = process.execArgv.join(' ');
    return /\b(?:tsx|ts-node)\b/i.test(execArgs);
  }

  private static resolveCompiledJsCandidate(absPath: string, baseDir?: string, relDecl?: string): string | null {
    const candidates = [
      absPath.replace(/\.(?:tsx?|mts|cts)$/i, '.js'),
      absPath.replace(/\.(?:tsx?|mts|cts)$/i, '.mjs'),
    ];
    if (baseDir && relDecl && !baseDir.endsWith(`${path.sep}dist-server`)) {
      const distTarget = path.resolve(baseDir, 'dist-server', relDecl);
      candidates.push(
        distTarget.replace(/\.(?:tsx?|mts|cts)$/i, '.js'),
        distTarget.replace(/\.(?:tsx?|mts|cts)$/i, '.mjs'),
      );
    }
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  private static resolvePluginImportTarget(decl: string, configDir: string): string {
    if (decl.startsWith('./') || decl.startsWith('../') || path.isAbsolute(decl)) {
      const absTarget = path.resolve(configDir, decl);
      if (/\.(?:tsx?|mts|cts)$/i.test(absTarget) && (!this.isTypeScriptRuntime() || !fs.existsSync(absTarget))) {
        const compiled = this.resolveCompiledJsCandidate(absTarget, configDir, decl);
        if (compiled) {
          return pathToFileURL(compiled).href;
        }
      }
      return pathToFileURL(absTarget).href;
    }

    const searchDirs = Array.from(new Set([configDir, process.cwd()]));
    for (const dir of searchDirs) {
      try {
        const hostRequire = createRequire(path.join(dir, 'package.json'));
        const resolvedPath = hostRequire.resolve(decl);
        return pathToFileURL(resolvedPath).href;
      } catch {
        // Try next candidate directory or fallback to native import()
      }
    }

    return decl;
  }

  public static async resolvePluginsFromConfig(
    configOrPath?: string | { plugins?: any[] },
  ): Promise<{ backendPlugins: AdminBackendPlugin[]; frontendPlugins: AdminFrontendPlugin[] }> {
    let rawConfig: any = configOrPath;
    let configDir = process.cwd();
    const tsRuntime = this.isTypeScriptRuntime();

    if (typeof configOrPath === 'string') {
      let resolvedConfigPath = path.resolve(process.cwd(), configOrPath);
      if (!tsRuntime && /\.(?:tsx?|mts|cts)$/i.test(resolvedConfigPath)) {
        const compiled = this.resolveCompiledJsCandidate(resolvedConfigPath, process.cwd(), configOrPath);
        if (compiled) {
          resolvedConfigPath = compiled;
        }
      }
      configDir = path.dirname(resolvedConfigPath);
      try {
        const mod = await import(pathToFileURL(resolvedConfigPath).href);
        rawConfig = this.extractRawConfig(mod);
      } catch (err) {
        throw new ConfigurationError(`无法加载配置文件: ${configOrPath} (${(err as Error).message})`);
      }
    } else if (!rawConfig) {
      const candidates = tsRuntime
        ? [
            path.resolve(process.cwd(), 'admin.config.ts'),
            path.resolve(process.cwd(), 'admin.config.js'),
            path.resolve(process.cwd(), 'admin.config.mjs'),
          ]
        : [
            path.resolve(process.cwd(), 'dist-server/admin.config.js'),
            path.resolve(process.cwd(), 'dist-server/admin.config.mjs'),
            path.resolve(process.cwd(), 'admin.config.js'),
            path.resolve(process.cwd(), 'admin.config.mjs'),
            path.resolve(process.cwd(), 'admin.config.ts'),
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
        const importTarget = this.resolvePluginImportTarget(decl, configDir);

        let mod: any;
        try {
          mod = await import(importTarget);
        } catch (err) {
          throw new ConfigurationError(`无法加载插件模块 "${decl}": ${(err as Error).message}`);
        }

        const exp = this.extractRawConfig(mod);
        const declBaseName = path.basename(decl, path.extname(decl));

        const b = this.extractBackendPlugin(mod, exp);
        const targetFrontendName = b?.name || declBaseName;
        const f = this.extractFrontendPlugin(mod, exp, targetFrontendName);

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

  public static async installPluginsSchema(
    pool: pg.Pool,
    backendPlugins: AdminBackendPlugin[] = [],
    frontendPlugins: AdminFrontendPlugin[] = [],
    options: { runtimeRole?: string; schedulerRole?: string; ownerRole?: string } = {},
  ): Promise<void> {
    this.validateFullstackConsistency(backendPlugins, frontendPlugins);
    const sortedPlugins = this.sortPlugins(backendPlugins);

    const coreUpgrade = await CoreSchemaUpgrader.upgradeIfNeeded(pool, options);
    if (coreUpgrade.appliedMigrations.length > 0) {
      console.log(
        `[CoreSchemaUpgrader] Upgraded core schema v${coreUpgrade.previousVersion} -> v${coreUpgrade.currentVersion} (applied: ${coreUpgrade.appliedMigrations.join(', ')})`,
      );
    }

    await JobReconciliationService.installAuthoritativeSchema(pool, options);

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
