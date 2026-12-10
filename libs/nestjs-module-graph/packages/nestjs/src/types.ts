import type { ModuleGraph, ModuleGraphNode, ModuleScope } from './contracts';
export * from './contracts';

/** Context passed to custom scope classifier */
export interface ModuleClassifyContext {
  moduleName: string;
  metatype: unknown;
  memberRefs: unknown[];
  filePaths: string[];
}

/** Options for ModuleGraphModule and Collector */
export interface ModuleGraphOptions {
  /** Master switch. If false, collector is not registered and endpoints are disabled. Default: true */
  enabled?: boolean;
  /** Enable standalone unauthenticated UI middleware at uiPath. Default: true */
  enableUi?: boolean;
  /** Controller route path for module graph API. Default: 'system-tools/module-graph' */
  path?: string;
  /** UI dashboard route path for static dashboard serving. Default: '/__module-graph' */
  uiPath?: string;
  /** Host authentication / authorization guards passed through to the controller */
  guards?: any[];
  /** Permission codes passed to guard metadata (e.g. ['menu:module-graph']) */
  permissions?: string[];
  /** Custom scope classifier function */
  scopeClassifier?: (ctx: ModuleClassifyContext) => ModuleScope | undefined;
  /** Scope rank / priority when merging instances: lower number = higher priority */
  scopeRank?: Record<string, number>;
}
