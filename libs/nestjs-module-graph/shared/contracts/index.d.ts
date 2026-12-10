/**
 * Data contracts and schema for nestjs-module-graph.
 * Single source of truth for backend collector and frontend components.
 */
export declare const SCHEMA_VERSION = "1.0";
export type DefaultModuleScope = 'app' | 'engine' | 'framework';
export type ModuleScope = DefaultModuleScope | (string & {});
/** Individual module node representation */
export interface ModuleGraphNode {
    /** Stable unique node identifier: e.g. "ModuleName|path" or stable instance hash */
    id: string;
    /** Class / Module name */
    name: string;
    /** Primary definition source file path (relative / shortened, null if unknown) */
    ownSource: string | null;
    /** Source files for module class and its controllers/providers */
    sources: string[];
    /** Scope category (app, framework, or host-configured scope like engine) */
    scope: ModuleScope;
    /** Whether the module is decorated with @Global() */
    isGlobal: boolean;
    /** Whether the module has been instantiated in NestJS container */
    instantiated: boolean;
    /** Number of dynamic instances aggregated under this node */
    instances: number;
    /** Controller names / tokens */
    controllers: string[];
    /** Provider names / tokens */
    providers: string[];
    /** Export tokens (classes, symbols, strings) */
    exports: string[];
    /** Declared dependencies from @Module({ imports }) */
    imports: string[];
    /** Runtime assembly dependencies (including auto-injected @Global modules) */
    importsRuntime: string[];
    /** Global modules available without explicit import */
    globalsInjected: string[];
    /** Modules importing this module (inbound edges) */
    importedBy: string[];
}
/** Directed edge: from depends on to */
export interface ModuleGraphEdge {
    from: string;
    to: string;
}
/** Graph summary metrics */
export interface ModuleGraphSummary {
    modules: number;
    edges: number;
    globals: number;
    app: number;
    engine: number;
    framework: number;
    controllers: number;
    providers: number;
    [key: string]: number | undefined;
}
/** Complete module graph payload returned by API */
export interface ModuleGraph {
    schemaVersion: string;
    generatedAt: string;
    summary: ModuleGraphSummary;
    nodes: ModuleGraphNode[];
    edges: ModuleGraphEdge[];
}
/** Visual style definition for a scope */
export interface ModuleScopeStyle {
    bg: string;
    fg: string;
    border: string;
    label?: string;
    labelKey?: string;
}
