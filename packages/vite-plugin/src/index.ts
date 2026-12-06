import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import { loadConfigFromFile } from 'vite';

export const VIRTUAL_MODULE_ID = 'virtual:admin-extensions';
export const RESOLVED_VIRTUAL_MODULE_ID = '\0' + VIRTUAL_MODULE_ID;

export interface AdminPluginEntryConfig {
  name?: string;
  client?: string;
  entry?: string;
  extension?: any;
}

export type AdminPluginDeclaration = string | AdminPluginEntryConfig;

export interface AdminHostConfigFile {
  plugins?: AdminPluginDeclaration[];
  extensions?: any[];
  [key: string]: any;
}

export interface AdminVitePluginOptions {
  /** 配置文件相对路径或绝对路径，缺省自动寻找 admin.config.ts / admin.config.js / admin.config.mjs */
  configFile?: string;
  /** 静默模式：是否关闭控制台日志输出 */
  silent?: boolean;
}

export interface ResolvedPluginEntry {
  pluginName: string;
  importPath: string;
}

/**
 * 将文件路径转换为跨平台正斜杠标准格式
 */
export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * 校验配置文件导出的结构是否符合契约
 */
export function validateConfigContract(rawConfig: any, configFilePath: string): AdminHostConfigFile {
  if (rawConfig === null || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new Error(
      `[admin-vite-plugin] Invalid configuration in "${configFilePath}": expected default export to be an object, but received ${Array.isArray(rawConfig) ? 'array' : typeof rawConfig}.`,
    );
  }

  if (rawConfig.plugins !== undefined && !Array.isArray(rawConfig.plugins)) {
    throw new Error(
      `[admin-vite-plugin] Invalid configuration in "${configFilePath}": "plugins" field must be an array.`,
    );
  }

  if (rawConfig.extensions !== undefined && !Array.isArray(rawConfig.extensions) && typeof rawConfig.extensions !== 'object') {
    throw new Error(
      `[admin-vite-plugin] Invalid configuration in "${configFilePath}": "extensions" field must be an array or object.`,
    );
  }

  return rawConfig as AdminHostConfigFile;
}

/**
 * 解析包标识符，分离包名与内部子路径
 */
export function parsePackageSpecifier(specifier: string): { packageName: string; subpath: string } {
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    if (parts.length >= 2) {
      const packageName = `${parts[0]}/${parts[1]}`;
      const subpath = parts.slice(2).join('/');
      return { packageName, subpath };
    }
    return { packageName: specifier, subpath: '' };
  } else {
    const packageName = parts[0];
    const subpath = parts.slice(1).join('/');
    return { packageName, subpath };
  }
}

/**
 * 解析单个插件声明的前端客户端安全入口
 */
export function resolvePluginClientEntry(
  decl: AdminPluginDeclaration,
  projectRoot: string,
  configDir: string,
): ResolvedPluginEntry {
  let pluginName = '';
  let declaredPath = '';

  if (typeof decl === 'string') {
    declaredPath = decl.trim();
    pluginName = declaredPath;
  } else if (decl && typeof decl === 'object') {
    pluginName = decl.name || '';
    declaredPath = decl.client || decl.entry || '';
  }

  if (!declaredPath) {
    throw new Error(
      `[admin-vite-plugin] Invalid plugin declaration: missing client entry or package path in declaration ${JSON.stringify(decl)}.`,
    );
  }

  // 分支 3：显式相对路径文件 (如 './src/demoExtensions.tsx' 或 '../plugins/foo/client.tsx')
  if (declaredPath.startsWith('.') || declaredPath.startsWith('/')) {
    const absPath = path.isAbsolute(declaredPath)
      ? declaredPath
      : path.resolve(configDir, declaredPath);

    // 尝试直接匹配或补全常见扩展名
    const extensions = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs'];
    let matchedPath: string | null = null;
    for (const ext of extensions) {
      const candidate = absPath + ext;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        matchedPath = candidate;
        break;
      }
    }

    if (!matchedPath) {
      throw new Error(
        `[admin-vite-plugin] Missing plugin entry: relative file "${declaredPath}" (resolved to "${absPath}") could not be found.`,
      );
    }

    return {
      pluginName: pluginName || path.basename(matchedPath, path.extname(matchedPath)),
      importPath: normalizePath(matchedPath),
    };
  }

  const { packageName, subpath } = parsePackageSpecifier(declaredPath);

  // 分支 1：包含明确客户端子路径的 npm 包引入 (如 '@stm/admin-plugin-sample/client')
  // 严格判定是否为客户端明确子路径，防止 '@company/client-management' 等包名被误判为子路径
  const isExplicitClientSubpath =
    subpath === 'client' ||
    subpath.startsWith('client/') ||
    subpath === 'dashboard' ||
    subpath.startsWith('dashboard/');

  if (isExplicitClientSubpath) {
    return {
      pluginName: pluginName || packageName,
      importPath: normalizePath(declaredPath),
    };
  }

  // 分支 2：裸包名 (如 '@stm/admin-plugin-sample' 或 '@company/client-management')
  // 严格按客户端 ESM 条件和 package.json 元数据校验其前端安全入口
  try {
    const req = createRequire(path.resolve(projectRoot, 'package.json'));
    let pkgJsonPath: string | null = null;
    try {
      pkgJsonPath = req.resolve(`${declaredPath}/package.json`);
    } catch {
      // 部分现代包开启 exports 封装未导出 package.json，直接在 node_modules 中探寻物理 package.json
      const directPath = path.resolve(projectRoot, 'node_modules', declaredPath, 'package.json');
      if (fs.existsSync(directPath)) {
        pkgJsonPath = directPath;
      }
    }

    if (pkgJsonPath && fs.existsSync(pkgJsonPath)) {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));

      if (pkgJson.admin && typeof pkgJson.admin.dashboard === 'string') {
        const dashboardRel = pkgJson.admin.dashboard;
        const dashboardAbs = path.resolve(path.dirname(pkgJsonPath), dashboardRel);
        return {
          pluginName: pluginName || declaredPath,
          importPath: normalizePath(dashboardAbs),
        };
      }

      if (pkgJson.admin && typeof pkgJson.admin.client === 'string') {
        const clientRel = pkgJson.admin.client;
        const clientAbs = path.resolve(path.dirname(pkgJsonPath), clientRel);
        return {
          pluginName: pluginName || declaredPath,
          importPath: normalizePath(clientAbs),
        };
      }

      if (pkgJson.exports) {
        if (pkgJson.exports['./client']) {
          return {
            pluginName: pluginName || declaredPath,
            importPath: `${declaredPath}/client`,
          };
        }
        if (pkgJson.exports['./client.js']) {
          return {
            pluginName: pluginName || declaredPath,
            importPath: `${declaredPath}/client.js`,
          };
        }
      }
    }

    // 2. 尝试使用 CommonJS require.resolve 校验 `${declaredPath}/client`
    try {
      req.resolve(`${declaredPath}/client`);
      return {
        pluginName: pluginName || declaredPath,
        importPath: `${declaredPath}/client`,
      };
    } catch {
      // client entry not found
    }

    // 强阻断防护：无法确认明确安全的前端客户端入口时，严禁回退至裸包名，杜绝将服务端代码引入浏览器
    throw new Error(
      `[admin-vite-plugin] Safe frontend client entry for plugin "${declaredPath}" could not be confirmed. A frontend plugin package must provide a "/client" subpath export or "admin.dashboard" field in package.json to prevent importing server code into the browser.`,
    );
  } catch (err: any) {
    throw new Error(
      `[admin-vite-plugin] Plugin module "${declaredPath}" could not be resolved: ${err.message}`,
    );
  }
}

/**
 * 严格对齐 @stm/admin-common slots.ts 契约的多形态导出归一化函数
 * 支持外部模块的 default 导出 (单对象/数组)、具名 extension 与具名 extensions
 */
export function normalizeExtension(mod: any): any[] {
  if (!mod) return [];

  // 1. 若自身为数组
  if (Array.isArray(mod)) {
    return mod.flatMap(normalizeExtension);
  }

  // 2. 若存在 default 导出
  if (mod.default !== undefined) {
    const fromDef = normalizeExtension(mod.default);
    if (fromDef.length > 0) return fromDef;
  }

  // 3. 若存在具名 extensions 导出
  if (mod.extensions !== undefined) {
    const fromExts = normalizeExtension(mod.extensions);
    if (fromExts.length > 0) return fromExts;
  }

  // 4. 若存在具名 extension 导出
  if (mod.extension !== undefined) {
    const fromExt = normalizeExtension(mod.extension);
    if (fromExt.length > 0) return fromExt;
  }

  // 5. 校验是否为具备 slots.ts 字段的有效扩展配置对象
  if (
    mod.navItems ||
    mod.routes ||
    mod.actionBarItems ||
    mod.pageBlocks ||
    mod.dataTables ||
    mod.customProviders
  ) {
    return [mod];
  }

  return [];
}

/**
 * 生成虚拟模块 virtual:admin-extensions 的代码文本
 * 严格仅引入已解析的前端客户端入口模块，杜绝将宿主主配置文件或服务端代码带入浏览器
 */
export function generateVirtualModuleCode(entries: ResolvedPluginEntry[]): string {
  const imports: string[] = [];
  const normalizers: string[] = [];
  const names: string[] = [];

  entries.forEach((entry, idx) => {
    const varName = `__admin_ext_${idx}__`;
    // 采用标准静态 import 引入客户端入口模块
    imports.push(`import * as ${varName} from ${JSON.stringify(entry.importPath)};`);
    normalizers.push(`...__normalizeExtension__(${varName})`);
    names.push(JSON.stringify(entry.pluginName));
  });

  return `// Generated by @stm/admin-vite-plugin
${imports.join('\n')}

/**
 * 严格对齐 @stm/admin-common slots.ts 契约的多形态导出归一化函数
 * 支持外部模块的 default 导出 (单对象/数组)、具名 extension 与具名 extensions
 */
function __normalizeExtension__(mod) {
  if (!mod) return [];

  // 1. 若自身为数组
  if (Array.isArray(mod)) {
    return mod.flatMap(__normalizeExtension__);
  }

  // 2. 若存在 default 导出
  if (mod.default !== undefined) {
    const fromDef = __normalizeExtension__(mod.default);
    if (fromDef.length > 0) return fromDef;
  }

  // 3. 若存在具名 extensions 导出
  if (mod.extensions !== undefined) {
    const fromExts = __normalizeExtension__(mod.extensions);
    if (fromExts.length > 0) return fromExts;
  }

  // 4. 若存在具名 extension 导出
  if (mod.extension !== undefined) {
    const fromExt = __normalizeExtension__(mod.extension);
    if (fromExt.length > 0) return fromExt;
  }

  // 5. 校验是否为具备 slots.ts 字段的有效扩展配置对象
  if (
    mod.navItems ||
    mod.routes ||
    mod.actionBarItems ||
    mod.pageBlocks ||
    mod.dataTables ||
    mod.customProviders
  ) {
    return [mod];
  }

  return [];
}

/**
 * 当前启用的全部前端扩展列表
 */
export const extensions = [
  ${normalizers.join(',\n  ')}
];

/**
 * 当前启用的插件标识清单
 */
export const pluginNames = [
  ${names.join(', ')}
];

export default extensions;
`;
}

/**
 * 生成合法的安全空扩展代码
 */
export function generateEmptyModuleCode(): string {
  return `// Generated by @stm/admin-vite-plugin (Empty fallback)
export const extensions = [];
export const pluginNames = [];
export default extensions;
`;
}

/**
 * 嗅探配置文件物理路径
 */
export function findConfigFile(root: string, customFile?: string): string | null {
  if (customFile) {
    const absCustom = path.isAbsolute(customFile) ? customFile : path.resolve(root, customFile);
    return fs.existsSync(absCustom) ? absCustom : null;
  }

  const candidates = [
    'admin.config.ts',
    'admin.config.js',
    'admin.config.mjs',
    'admin.config.cjs',
  ];

  for (const c of candidates) {
    const absPath = path.resolve(root, c);
    if (fs.existsSync(absPath)) {
      return absPath;
    }
  }

  return null;
}

/**
 * Admin 2.0 Vite 构建插件核心工厂函数
 */
export function adminPlugin(options: AdminVitePluginOptions = {}): Plugin {
  let projectRoot = process.cwd();
  let isBuild = false;
  let resolvedConfigPath: string | null = null;
  let watchedDependencies = new Set<string>();

  return {
    name: '@stm/admin-vite-plugin',
    enforce: 'pre',

    configResolved(config: ResolvedConfig) {
      projectRoot = config.root;
      isBuild = config.command === 'build';
    },

    resolveId(id: string) {
      if (id === VIRTUAL_MODULE_ID) {
        return RESOLVED_VIRTUAL_MODULE_ID;
      }
      return null;
    },

    async load(id: string) {
      if (id !== RESOLVED_VIRTUAL_MODULE_ID) {
        return null;
      }

      // 1. 查找配置文件
      const configFilePath = findConfigFile(projectRoot, options.configFile);
      resolvedConfigPath = configFilePath ? normalizePath(configFilePath) : null;

      if (!configFilePath) {
        watchedDependencies.clear();
        if (!options.silent) {
          console.warn(
            '[admin-vite-plugin] No admin.config.ts found, falling back to empty extensions.',
          );
        }
        return generateEmptyModuleCode();
      }

      // 将配置文件本身以及上一轮有效缓存的所有间接依赖均预先加入当前监听树
      this.addWatchFile(configFilePath);
      for (const prevDep of watchedDependencies) {
        this.addWatchFile(prevDep);
      }

      // 2. 加载并解析配置文件
      let loadedResult: { path: string; config: any; dependencies: string[] } | null = null;
      try {
        loadedResult = await loadConfigFromFile(
          { command: isBuild ? 'build' : 'serve', mode: isBuild ? 'production' : 'development' },
          configFilePath,
          projectRoot,
        );
      } catch (err: any) {
        // 关键自愈防护：解析失败时绝不丢弃先前积累的 watchedDependencies！
        // 确保开发者修复间接依赖的语法错误后，handleHotUpdate 仍可命中依赖并触发重载自愈！
        if (isBuild) {
          throw new Error(
            `[admin-vite-plugin] Fatal configuration error in "${configFilePath}": ${err.message}`,
          );
        }
        console.error(`[admin-vite-plugin] Failed to load config "${configFilePath}":`, err);
        throw err;
      }

      // 解析成功后，原子替换更新 watchedDependencies 依赖集合
      const nextDependencies = new Set<string>();
      nextDependencies.add(normalizePath(configFilePath));
      for (const dep of loadedResult!.dependencies) {
        const normDep = normalizePath(dep);
        this.addWatchFile(dep);
        nextDependencies.add(normDep);
      }
      watchedDependencies = nextDependencies;

      // 3. 契约校验
      const configObj = validateConfigContract(loadedResult!.config, configFilePath);
      const pluginsList = configObj.plugins || [];
      const rawExt = configObj.extensions;
      const extensionsList = Array.isArray(rawExt)
        ? rawExt
        : rawExt
          ? [rawExt]
          : [];
      const allDeclarations = [...pluginsList, ...extensionsList];

      // 若显式为空配置（无插件且无扩展声明）
      if (allDeclarations.length === 0) {
        return generateEmptyModuleCode();
      }

      // 4. 解析每个插件/扩展的前端安全入口
      const configDir = path.dirname(configFilePath);
      const entries: ResolvedPluginEntry[] = [];

      for (const decl of allDeclarations) {
        try {
          const entry = resolvePluginClientEntry(decl, projectRoot, configDir);
          entries.push(entry);
        } catch (err: any) {
          if (isBuild) {
            throw err;
          }
          console.error(err.message);
          throw err;
        }
      }

      // 5. 生成标准 ESM 虚拟代码（仅引用已安全解析的客户端入口文件，绝不将 admin.config.ts 引入浏览器）
      return generateVirtualModuleCode(entries);
    },

    handleHotUpdate(ctx) {
      const file = normalizePath(ctx.file);
      const isConfigFile = resolvedConfigPath && file === resolvedConfigPath;
      const isDependency = watchedDependencies.has(file);

      if (isConfigFile || isDependency) {
        if (!options.silent) {
          console.log(
            `[admin-vite-plugin] Configuration change detected in "${path.basename(file)}", invalidating ${VIRTUAL_MODULE_ID}...`,
          );
        }

        const mod = ctx.server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_MODULE_ID);
        if (mod) {
          ctx.server.moduleGraph.invalidateModule(mod);
          // 返回失效模块节点，让更新沿依赖树自然冒泡至 App.tsx
          return [mod];
        }
        return [];
      }

      // CRITICAL: 对于非配置文件及非依赖变动，严格返回 undefined，绝不干扰普通组件或样式的 HMR 链路
      return undefined;
    },

    configureServer(server: ViteDevServer) {
      // 监听配置文件的增加与删除事件，落实完整的更新传播
      const handleFileEvent = (changedFile: string) => {
        const normFile = normalizePath(changedFile);
        const isTarget =
          (resolvedConfigPath && normFile === resolvedConfigPath) ||
          (options.configFile && normFile.endsWith(normalizePath(options.configFile))) ||
          normFile.endsWith('admin.config.ts') ||
          normFile.endsWith('admin.config.js') ||
          normFile.endsWith('admin.config.mjs') ||
          watchedDependencies.has(normFile);

        if (isTarget) {
          if (!options.silent) {
            console.log(
              `[admin-vite-plugin] Configuration file add/unlink detected in "${path.basename(normFile)}", triggering HMR update...`,
            );
          }

          // 重新探查当前配置文件路径
          resolvedConfigPath = findConfigFile(projectRoot, options.configFile);

          const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_MODULE_ID);
          if (mod) {
            server.moduleGraph.invalidateModule(mod);
            server.reloadModule(mod);
          } else {
            // 若模块图尚未建立或已被清理，执行全量重载通知客户端
            server.ws.send({
              type: 'full-reload',
              path: '*',
            });
          }
        }
      };

      server.watcher.on('add', handleFileEvent);
      server.watcher.on('unlink', handleFileEvent);
    },
  };
}

export default adminPlugin;
