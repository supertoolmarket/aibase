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
  configFile?: string;
  silent?: boolean;
}

export interface ResolvedPluginEntry {
  pluginName: string;
  importPath: string;
}

export interface ResolvedConventionAuthPages {
  loginPath?: string;
  registerPath?: string;
}

const AUTH_PAGE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js'];

function findConventionFile(baseNoExt: string): string | undefined {
  for (const ext of AUTH_PAGE_EXTENSIONS) {
    const candidate = baseNoExt + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return normalizePath(candidate);
    }
  }
  return undefined;
}

/**
 * Discovers convention-based custom auth pages under `src/auth/`:
 * - `src/auth/LoginPage.{tsx,ts,jsx,js}`
 * - `src/auth/RegisterPage.{tsx,ts,jsx,js}`
 */
export function resolveConventionAuthPages(projectRoot: string): ResolvedConventionAuthPages {
  const authDir = path.resolve(projectRoot, 'src', 'auth');
  return {
    loginPath: findConventionFile(path.join(authDir, 'LoginPage')),
    registerPath: findConventionFile(path.join(authDir, 'RegisterPage')),
  };
}

function isConventionAuthPageFile(normFile: string, projectRoot: string): boolean {
  const authDir = normalizePath(path.resolve(projectRoot, 'src', 'auth'));
  return AUTH_PAGE_EXTENSIONS.some(
    (ext) => normFile === `${authDir}/LoginPage${ext}` || normFile === `${authDir}/RegisterPage${ext}`,
  );
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/');
}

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

export function resolvePluginClientEntry(
  decl: AdminPluginDeclaration,
  projectRoot: string,
  configDir: string,
): ResolvedPluginEntry | null {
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

  if (declaredPath.startsWith('.') || declaredPath.startsWith('/')) {
    const absPath = path.isAbsolute(declaredPath)
      ? declaredPath
      : path.resolve(configDir, declaredPath);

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

    // Skip local server-only plugins (e.g. NestJS backend plugins) so server code is never bundled into the browser.
    const sourceText = fs.readFileSync(matchedPath, 'utf8');
    if (/\bkind\s*:\s*['"]server-only['"]/.test(sourceText) || /from\s+['"]@nestjs\//.test(sourceText)) {
      return null;
    }

    return {
      pluginName: pluginName || path.basename(matchedPath, path.extname(matchedPath)),
      importPath: normalizePath(matchedPath),
    };
  }

  const { packageName, subpath } = parsePackageSpecifier(declaredPath);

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

  try {
    const req = createRequire(path.resolve(projectRoot, 'package.json'));
    let pkgJsonPath: string | null = null;
    try {
      pkgJsonPath = req.resolve(`${declaredPath}/package.json`);
    } catch {
      const directPath = path.resolve(projectRoot, 'node_modules', declaredPath, 'package.json');
      if (fs.existsSync(directPath)) {
        pkgJsonPath = directPath;
      }
    }

    if (pkgJsonPath && fs.existsSync(pkgJsonPath)) {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));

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
    }

    try {
      req.resolve(`${declaredPath}/client`);
      return {
        pluginName: pluginName || declaredPath,
        importPath: `${declaredPath}/client`,
      };
    } catch {
      // client entry not found
    }

    throw new Error(
      `[admin-vite-plugin] Safe frontend client entry for plugin "${declaredPath}" could not be confirmed. A frontend plugin package must provide a "/client" subpath export or "admin.dashboard" field in package.json to prevent importing server code into the browser.`,
    );
  } catch (err: any) {
    throw new Error(
      `[admin-vite-plugin] Plugin module "${declaredPath}" could not be resolved: ${err.message}`,
    );
  }
}

export function normalizeExtension(mod: any): any[] {
  if (!mod) return [];

  if (Array.isArray(mod)) {
    return mod.flatMap(normalizeExtension);
  }

  if (mod.default !== undefined) {
    const fromDef = normalizeExtension(mod.default);
    if (fromDef.length > 0) return fromDef;
  }

  if (mod.extensions !== undefined) {
    const fromExts = normalizeExtension(mod.extensions);
    if (fromExts.length > 0) return fromExts;
  }

  if (mod.extension !== undefined) {
    const fromExt = normalizeExtension(mod.extension);
    if (fromExt.length > 0) return fromExt;
  }

  if (
    mod.navItems ||
    mod.routes ||
    mod.actionBarItems ||
    mod.pageBlocks ||
    mod.dataTables ||
    mod.customProviders ||
    mod.authPages
  ) {
    return [mod];
  }

  return [];
}

export function generateVirtualModuleCode(
  entries: ResolvedPluginEntry[],
  authPages: ResolvedConventionAuthPages = {},
): string {
  const imports: string[] = [];
  const normalizers: string[] = [];
  const names: string[] = [];

  entries.forEach((entry, idx) => {
    const varName = `__admin_ext_${idx}__`;
    imports.push(`import * as ${varName} from ${JSON.stringify(entry.importPath)};`);
    normalizers.push(`...__normalizeExtension__(${varName})`);
    names.push(JSON.stringify(entry.pluginName));
  });

  const authPageEntries: string[] = [];
  if (authPages.loginPath) {
    imports.push(`import * as __admin_auth_login__ from ${JSON.stringify(authPages.loginPath)};`);
    authPageEntries.push(
      `...((__admin_auth_login__.default || __admin_auth_login__.LoginPage) ? { LoginComponent: __admin_auth_login__.default || __admin_auth_login__.LoginPage } : {})`,
    );
  }
  if (authPages.registerPath) {
    imports.push(`import * as __admin_auth_register__ from ${JSON.stringify(authPages.registerPath)};`);
    authPageEntries.push(
      `...((__admin_auth_register__.default || __admin_auth_register__.RegisterPage) ? { RegisterComponent: __admin_auth_register__.default || __admin_auth_register__.RegisterPage } : {})`,
    );
  }
  if (authPageEntries.length > 0) {
    normalizers.push(`{ authPages: { ${authPageEntries.join(', ')} } }`);
  }

  return `// Generated by @supertoolmarket/admin-vite-plugin
${imports.join('\n')}

/**
 * Normalize multi-shape module exports strictly aligned with @supertoolmarket/admin-common slots.ts.
 * Supports default export (single object or array), named extension, and named extensions.
 */
function __normalizeExtension__(mod) {
  if (!mod) return [];

  // 1. Module itself is an array
  if (Array.isArray(mod)) {
    return mod.flatMap(__normalizeExtension__);
  }

  // 2. Default export
  if (mod.default !== undefined) {
    const fromDef = __normalizeExtension__(mod.default);
    if (fromDef.length > 0) return fromDef;
  }

  // 3. Named extensions export
  if (mod.extensions !== undefined) {
    const fromExts = __normalizeExtension__(mod.extensions);
    if (fromExts.length > 0) return fromExts;
  }

  // 4. Named extension export
  if (mod.extension !== undefined) {
    const fromExt = __normalizeExtension__(mod.extension);
    if (fromExt.length > 0) return fromExt;
  }

  // 5. Validate object conforms to slots.ts extension contract
  if (
    mod.navItems ||
    mod.routes ||
    mod.actionBarItems ||
    mod.pageBlocks ||
    mod.dataTables ||
    mod.customProviders ||
    mod.authPages
  ) {
    return [mod];
  }

  return [];
}

/**
 * List of all currently enabled frontend extensions.
 */
export const extensions = [
  ${normalizers.join(',\n  ')}
];

/**
 * List of identifiers for currently enabled plugins.
 */
export const pluginNames = [
  ${names.join(', ')}
];

export default extensions;
`;
}

export function generateEmptyModuleCode(): string {
  return `// Generated by @supertoolmarket/admin-vite-plugin (Empty fallback)
export const extensions = [];
export const pluginNames = [];
export default extensions;
`;
}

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

export function adminPlugin(options: AdminVitePluginOptions = {}): Plugin {
  let projectRoot = process.cwd();
  let isBuild = false;
  let basePath = '/';
  let resolvedConfigPath: string | null = null;
  let watchedDependencies = new Set<string>();

  return {
    name: '@supertoolmarket/admin-vite-plugin',
    enforce: 'pre',

    config() {
      return {
        resolve: {
          dedupe: [
            'react',
            'react-dom',
            'react-i18next',
            'i18next',
            'zustand',
            'use-sync-external-store',
            '@supertoolmarket/admin-ui',
            '@supertoolmarket/admin-common',
          ],
        },
        optimizeDeps: {
          include: [
            'react',
            'react-dom',
            'react-dom/client',
            'react-i18next',
            'i18next',
            'use-sync-external-store/shim',
            'use-sync-external-store/shim/with-selector',
            'zustand',
          ],
        },
      };
    },

    configResolved(config: ResolvedConfig) {
      projectRoot = config.root;
      isBuild = config.command === 'build';
      basePath = config.base || '/';
    },

    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { name: 'aibase-base-path', content: basePath }, injectTo: 'head-prepend' }];
    },

    generateBundle() {
      // The standalone host can mount the same build at its configured base.
      this.emitFile({ type: 'asset', fileName: 'aibase-deployment.json', source: JSON.stringify({ basePath }) });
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

      const authPages = resolveConventionAuthPages(projectRoot);
      if (authPages.loginPath) this.addWatchFile(authPages.loginPath);
      if (authPages.registerPath) this.addWatchFile(authPages.registerPath);

      const configFilePath = findConfigFile(projectRoot, options.configFile);
      resolvedConfigPath = configFilePath ? normalizePath(configFilePath) : null;

      if (!configFilePath) {
        watchedDependencies.clear();
        if (!options.silent) {
          console.warn(
            '[admin-vite-plugin] No admin.config.ts found, falling back to empty extensions.',
          );
        }
        return authPages.loginPath || authPages.registerPath
          ? generateVirtualModuleCode([], authPages)
          : generateEmptyModuleCode();
      }

      this.addWatchFile(configFilePath);
      for (const prevDep of watchedDependencies) {
        this.addWatchFile(prevDep);
      }

      let loadedResult: { path: string; config: any; dependencies: string[] } | null = null;
      try {
        loadedResult = await loadConfigFromFile(
          { command: isBuild ? 'build' : 'serve', mode: isBuild ? 'production' : 'development' },
          configFilePath,
          projectRoot,
        );
      } catch (err: any) {
        if (isBuild) {
          throw new Error(
            `[admin-vite-plugin] Fatal configuration error in "${configFilePath}": ${err.message}`,
          );
        }
        console.error(`[admin-vite-plugin] Failed to load config "${configFilePath}":`, err);
        throw err;
      }

      const nextDependencies = new Set<string>();
      nextDependencies.add(normalizePath(configFilePath));
      for (const dep of loadedResult!.dependencies) {
        const normDep = normalizePath(dep);
        this.addWatchFile(dep);
        nextDependencies.add(normDep);
      }
      watchedDependencies = nextDependencies;

      const configObj = validateConfigContract(loadedResult!.config, configFilePath);
      const pluginsList = configObj.plugins || [];
      const rawExt = configObj.extensions;
      const extensionsList = Array.isArray(rawExt)
        ? rawExt
        : rawExt
          ? [rawExt]
          : [];
      const allDeclarations = [...pluginsList, ...extensionsList];

      if (allDeclarations.length === 0) {
        return authPages.loginPath || authPages.registerPath
          ? generateVirtualModuleCode([], authPages)
          : generateEmptyModuleCode();
      }

      const configDir = path.dirname(configFilePath);
      const entries: ResolvedPluginEntry[] = [];

      for (const decl of allDeclarations) {
        try {
          const entry = resolvePluginClientEntry(decl, projectRoot, configDir);
          if (entry) entries.push(entry);
        } catch (err: any) {
          if (isBuild) {
            throw err;
          }
          console.error(err.message);
          throw err;
        }
      }

      return generateVirtualModuleCode(entries, authPages);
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
          return [mod];
        }
        return [];
      }

      return undefined;
    },

    configureServer(server: ViteDevServer) {
      const handleFileEvent = (changedFile: string) => {
        const normFile = normalizePath(changedFile);
        const isTarget =
          (resolvedConfigPath && normFile === resolvedConfigPath) ||
          (options.configFile && normFile.endsWith(normalizePath(options.configFile))) ||
          normFile.endsWith('admin.config.ts') ||
          normFile.endsWith('admin.config.js') ||
          normFile.endsWith('admin.config.mjs') ||
          watchedDependencies.has(normFile) ||
          isConventionAuthPageFile(normFile, projectRoot);

        if (isTarget) {
          if (!options.silent) {
            console.log(
              `[admin-vite-plugin] Configuration file add/unlink detected in "${path.basename(normFile)}", triggering HMR update...`,
            );
          }

          resolvedConfigPath = findConfigFile(projectRoot, options.configFile);

          const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_MODULE_ID);
          if (mod) {
            server.moduleGraph.invalidateModule(mod);
            server.reloadModule(mod);
          } else {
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
