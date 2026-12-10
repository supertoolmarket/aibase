import { Injectable, Optional, Inject } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import type { Module as NestModule } from '@nestjs/core/injector/module';
import {
  SCHEMA_VERSION,
  type ModuleGraph,
  type ModuleGraphNode,
  type ModuleScope,
  type ModuleGraphEdge,
} from './contracts';
import type { ModuleGraphOptions, ModuleClassifyContext } from './types';

export const MODULE_GRAPH_OPTIONS = 'MODULE_GRAPH_OPTIONS';

const DEFAULT_SCOPE_RANK: Record<string, number> = {
  app: 0,
  engine: 1,
  framework: 2,
};

const FRAMEWORK_MODULE_NAMES = new Set([
  'ConfigModule',
  'ConfigHostModule',
  'InternalCoreModule',
  'ScheduleModule',
  'JwtModule',
  'PassportModule',
  'DiscoveryModule',
  'I18nModule',
  'EventEmitterModule',
  'TerminusModule',
  'HttpModule',
  'CacheModule',
  'RouterModule',
]);

interface RawModuleInfo {
  node: ModuleGraphNode;
  metatype: unknown;
  rawDeclaredEntries: unknown[];
  nestModule: NestModule;
}

@Injectable()
export class ModuleGraphCollector {
  private readonly options: ModuleGraphOptions;

  constructor(
    private readonly modulesContainer: ModulesContainer,
    @Optional() @Inject(MODULE_GRAPH_OPTIONS) options?: ModuleGraphOptions,
  ) {
    this.options = options ?? {};
  }

  /**
   * Generates the module dependency graph by introspecting the live NestJS container.
   */
  build(customOptions?: Partial<ModuleGraphOptions>): ModuleGraph {
    const opts = { ...this.options, ...customOptions };
    const fileIndex = getClassFileIndex();

    // Map each distinct metatype (when without source file) to a unique discriminator
    const metatypeIdMap = new Map<unknown, string>();
    const nameCountMap = new Map<string, number>();

    const rawList: RawModuleInfo[] = [];

    for (const m of this.modulesContainer.values()) {
      const name = m.name;
      const ownSource = fileIndex.get(m.metatype) ?? null;
      let nodeId: string;

      if (ownSource) {
        nodeId = `${name}|${ownSource}`;
      } else {
        if (!metatypeIdMap.has(m.metatype)) {
          const currentCount = (nameCountMap.get(name) ?? 0) + 1;
          nameCountMap.set(name, currentCount);
          metatypeIdMap.set(m.metatype, currentCount === 1 ? name : `${name}#${currentCount}`);
        }
        nodeId = metatypeIdMap.get(m.metatype)!;
      }

      const controllers = uniqueNames(wrapperNames([...m.controllers.values()]));
      const providers = uniqueNames(wrapperNames([...m.providers.values()]));
      const memberRefs = [...m.controllers.values(), ...m.providers.values()]
        .map((w) => (w as { metatype?: unknown }).metatype)
        .filter(Boolean);

      const sources = dedupe([ownSource, ...memberRefs.map((ref) => fileIndex.get(ref) ?? '')].filter(Boolean) as string[]);

      const scope = this.resolveScope(name, m.metatype, memberRefs, sources, opts);

      const rawDeclared = this.extractDeclaredImports(m);

      const node: ModuleGraphNode = {
        id: nodeId,
        name,
        ownSource,
        sources,
        scope,
        isGlobal: m.isGlobal,
        instantiated: m.isInstantiated,
        instances: 1,
        controllers,
        providers,
        exports: uniqueNames([...m.exports].map((t) => tokenName(t))),
        imports: [],
        importsRuntime: uniqueNames([...m.imports].map((dep) => dep.name)),
        globalsInjected: [],
        importedBy: [],
      };

      rawList.push({
        node,
        metatype: m.metatype,
        rawDeclaredEntries: rawDeclared,
        nestModule: m,
      });
    }

    // Merge instances sharing the exact same nodeId (e.g. dynamic modules registered multiple times)
    const byId = new Map<string, { node: ModuleGraphNode; metatype: unknown; declaredMetatypes: Set<unknown>; declaredNames: Set<string> }>();

    for (const item of rawList) {
      const { node, metatype, rawDeclaredEntries } = item;
      const existing = byId.get(node.id);

      const declaredMetatypes = new Set<unknown>();
      const declaredNames = new Set<string>();
      for (const entry of rawDeclaredEntries) {
        if (typeof entry === 'function') {
          declaredMetatypes.add(entry);
          if ((entry as { name?: string }).name) declaredNames.add((entry as { name: string }).name);
        } else if (typeof entry === 'string') {
          declaredNames.add(entry);
        }
      }

      if (!existing) {
        byId.set(node.id, {
          node: { ...node },
          metatype,
          declaredMetatypes,
          declaredNames,
        });
        continue;
      }

      const prev = existing.node;
      prev.instances += 1;
      prev.isGlobal = prev.isGlobal || node.isGlobal;
      prev.instantiated = prev.instantiated || node.instantiated;
      prev.controllers = uniqueNames([...prev.controllers, ...node.controllers]);
      prev.providers = uniqueNames([...prev.providers, ...node.providers]);
      prev.exports = uniqueNames([...prev.exports, ...node.exports]);
      prev.importsRuntime = dedupe([...prev.importsRuntime, ...node.importsRuntime]);
      prev.sources = dedupe([...prev.sources, ...node.sources]);
      prev.scope = this.bestScope(prev.scope, node.scope, opts.scopeRank);

      for (const meta of declaredMetatypes) existing.declaredMetatypes.add(meta);
      for (const nm of declaredNames) existing.declaredNames.add(nm);
    }

    const aggregated = [...byId.values()];
    const nodes = aggregated.map((a) => a.node);

    // Fast lookup indices
    const byMetatype = new Map<unknown, ModuleGraphNode>();
    const byName = new Map<string, ModuleGraphNode[]>();

    for (const entry of aggregated) {
      if (entry.metatype) byMetatype.set(entry.metatype, entry.node);
      byName.set(entry.node.name, [...(byName.get(entry.node.name) ?? []), entry.node]);
    }

    // Resolve declared imports and edges
    const edges: ModuleGraphEdge[] = [];
    const edgeKeySet = new Set<string>();

    for (const entry of aggregated) {
      const { node, declaredMetatypes, declaredNames } = entry;
      const resolvedTargetNodes = new Set<ModuleGraphNode>();

      // 1. Resolve by metatype identity first (most accurate)
      for (const meta of declaredMetatypes) {
        const target = byMetatype.get(meta);
        if (target && target.id !== node.id) {
          resolvedTargetNodes.add(target);
        }
      }

      // 2. Resolve by declared name fallback
      for (const depName of declaredNames) {
        if (depName === node.name) continue;
        const target = resolveByName(byName, depName, node);
        if (target && target.id !== node.id) {
          resolvedTargetNodes.add(target);
        }
      }

      // Fill node.imports
      node.imports = uniqueNames([...resolvedTargetNodes].map((t) => t.name));

      // Filter runtime imports to existing container modules
      node.importsRuntime = dedupe(node.importsRuntime).filter((n) => n !== node.name && byName.has(n));

      // Calculate globalsInjected: present in runtime imports, not in declared imports, and target is global
      node.globalsInjected = node.importsRuntime.filter(
        (n) => !node.imports.includes(n) && (byName.get(n) ?? []).some((c) => c.isGlobal),
      );

      // Create edges and fill importedBy
      for (const target of resolvedTargetNodes) {
        const edgeKey = `${node.id}->${target.id}`;
        if (!edgeKeySet.has(edgeKey)) {
          edgeKeySet.add(edgeKey);
          edges.push({ from: node.id, to: target.id });
        }
        target.importedBy.push(node.name);
      }
    }

    for (const node of nodes) {
      node.importedBy = uniqueNames(node.importedBy);
    }

    // Sort nodes: lower scope rank first, then alphabetical
    const rankMap = { ...DEFAULT_SCOPE_RANK, ...(opts.scopeRank ?? {}) };
    nodes.sort((a, b) => {
      const ra = rankMap[a.scope] ?? 50;
      const rb = rankMap[b.scope] ?? 50;
      return ra - rb || a.name.localeCompare(b.name);
    });

    const summary = {
      modules: nodes.length,
      edges: edges.length,
      globals: nodes.filter((n) => n.isGlobal).length,
      app: nodes.filter((n) => n.scope === 'app').length,
      engine: nodes.filter((n) => n.scope === 'engine').length,
      framework: nodes.filter((n) => n.scope === 'framework').length,
      controllers: nodes.reduce((sum, n) => sum + n.controllers.length, 0),
      providers: nodes.reduce((sum, n) => sum + n.providers.length, 0),
    };

    return {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      summary,
      nodes,
      edges,
    };
  }

  private resolveScope(
    moduleName: string,
    metatype: unknown,
    memberRefs: unknown[],
    sources: string[],
    opts: ModuleGraphOptions,
  ): ModuleScope {
    if (opts.scopeClassifier) {
      const ctx: ModuleClassifyContext = {
        moduleName,
        metatype,
        memberRefs,
        filePaths: sources,
      };
      const custom = opts.scopeClassifier(ctx);
      if (custom) return custom;
    }

    // Default classification rules
    for (const p of sources) {
      if (p.includes('node_modules')) return 'framework';
    }
    if (FRAMEWORK_MODULE_NAMES.has(moduleName)) {
      return 'framework';
    }
    return 'app';
  }

  private bestScope(a: ModuleScope, b: ModuleScope, customRank?: Record<string, number>): ModuleScope {
    const rank = { ...DEFAULT_SCOPE_RANK, ...(customRank ?? {}) };
    const ra = rank[a] ?? 50;
    const rb = rank[b] ?? 50;
    return ra <= rb ? a : b;
  }

  /**
   * Extracts declared imports from @Module({ imports }) metadata,
   * supporting functions, DynamicModules ({ module: ... }), and forwardRef.
   */
  private extractDeclaredImports(m: NestModule): unknown[] {
    const meta = Reflect.getMetadata('imports', m.metatype) as unknown;
    if (!Array.isArray(meta)) return [];

    const out: unknown[] = [];

    for (const item of meta) {
      if (!item) continue;

      // Class reference
      if (typeof item === 'function') {
        out.push(item);
        continue;
      }

      // Object形式：DynamicModule 或 forwardRef
      if (typeof item === 'object') {
        // forwardRef: { forwardRef: () => class }
        if ('forwardRef' in item && typeof (item as { forwardRef: unknown }).forwardRef === 'function') {
          try {
            const unwrapped = (item as { forwardRef: () => unknown }).forwardRef();
            if (unwrapped) out.push(unwrapped);
          } catch {
            /* forwardRef function execution error fallback */
          }
          continue;
        }

        // DynamicModule: { module: Class, ... }
        if ('module' in item) {
          const mod = (item as { module?: unknown }).module;
          if (mod) out.push(mod);
          continue;
        }
      }
    }

    return out;
  }
}

/** Token name normalization ensuring string return value for safe comparison */
function tokenName(token: unknown): string {
  if (typeof token === 'string') return token;
  if (typeof token === 'function') return (token as { name?: string }).name || 'anonymous';
  if (typeof token === 'symbol') return token.description ?? token.toString();
  if (token === null || token === undefined) return '';
  return String(token);
}

function wrapperNames(wrappers: Array<{ name?: unknown; token?: unknown }>): string[] {
  return wrappers
    .map((w) => (w?.name !== undefined && w?.name !== null ? w.name : w?.token))
    .map((v) => tokenName(v))
    .filter(Boolean);
}

function uniqueNames(list: string[]): string[] {
  return [...new Set(list)].sort((a, b) => a.localeCompare(b));
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}

function resolveByName(
  byName: Map<string, ModuleGraphNode[]>,
  depName: string,
  importer: ModuleGraphNode,
): ModuleGraphNode | undefined {
  const candidates = byName.get(depName);
  if (!candidates?.length) return undefined;
  if (candidates.length === 1) return candidates[0];
  return candidates.find((c) => c.scope === importer.scope) ?? candidates[0];
}

let classFileCache: Map<unknown, string> | null = null;

function getClassFileIndex(): Map<unknown, string> {
  if (classFileCache) return classFileCache;
  const index = new Map<unknown, string>();

  const cache = (typeof require === 'function' ? (require as { cache?: unknown }).cache : undefined) as
    | Record<string, { exports?: unknown }>
    | undefined;

  for (const file of Object.keys(cache ?? {})) {
    try {
      const exportsObj = cache?.[file]?.exports;
      if (!exportsObj) continue;
      const short = shortenPath(file);
      if (typeof exportsObj === 'function') {
        index.set(exportsObj, short);
        continue;
      }
      if (typeof exportsObj === 'object') {
        for (const key of Object.getOwnPropertyNames(exportsObj)) {
          const desc = Object.getOwnPropertyDescriptor(exportsObj, key);
          const value = desc && 'value' in desc ? desc.value : undefined;
          if (typeof value === 'function') index.set(value, short);
        }
      }
    } catch {
      /* Single file index error ignored */
    }
  }

  classFileCache = index;
  return index;
}

function shortenPath(file: string): string {
  const normalized = file.replace(/\\/g, '/');
  const admin2Idx = normalized.indexOf('admin2/');
  if (admin2Idx >= 0) return normalized.slice(admin2Idx);
  const pkgIdx = normalized.indexOf('packages/');
  if (pkgIdx >= 0) return normalized.slice(pkgIdx);
  const compIdx = normalized.indexOf('components/');
  if (compIdx >= 0) return normalized.slice(compIdx);
  const nmIdx = normalized.indexOf('node_modules/');
  if (nmIdx >= 0) return normalized.slice(nmIdx + 'node_modules/'.length);
  return normalized;
}
