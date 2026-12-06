import { AdminPluginManifest } from '../manifest/types.js';
import { CustomFieldConfig } from '../custom-fields/types.js';

export type PluginClassType<T = any> = new (...args: any[]) => T;

export interface PluginDynamicModule {
  module: PluginClassType<any>;
  imports?: any[];
  providers?: any[];
  controllers?: any[];
  exports?: any[];
  [key: string]: any;
}

export interface PluginForwardReference {
  forwardRef: (...args: any[]) => any;
}

export type PluginModuleEntry =
  | PluginClassType<any>
  | PluginDynamicModule
  | Promise<PluginDynamicModule>
  | PluginForwardReference;

export interface AdminPluginJobExecutionContext {
  jobId: string;
  handlerCfg: Record<string, unknown>;
  tenantId: string | null;
  signal: AbortSignal;
}

export interface AdminPluginJobExecutionResult {
  outcome?: 'COMPLETED' | 'INVALIDATED' | 'DEFERRED';
  reason?: string;
  stopRepeating?: boolean;
  handlerCfg?: Record<string, unknown>;
}

export interface AdminPluginJobHandler {
  readonly type: string;
  execute(ctx: AdminPluginJobExecutionContext): Promise<void | AdminPluginJobExecutionResult>;
  afterExecute?(ctx: AdminPluginJobExecutionContext): Promise<void>;
}

export interface AdminPluginJobDeclaration {
  meta: {
    code: string;
    cronOrRepeat: string;
    remark?: string;
    category?: string;
    priority?: number;
  };
  handlerClass: PluginClassType<AdminPluginJobHandler>;
}

export interface AdminPluginMetadata<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> {
  name: string;
  version?: string;
  displayName?: string;
  description?: string;

  imports?: PluginModuleEntry[];
  providers?: any[];
  controllers?: any[];
  exports?: any[];

  schemaDdl?: string;
  tables?: Record<string, any>;

  customFields?: Record<string, CustomFieldConfig[]>;
  manifest?: AdminPluginManifest;
  schedulerJobs?: TJob[];

  spiImplementations?: Array<{
    provide: symbol | string;
    useClass?: PluginClassType<any>;
    useValue?: any;
    useFactory?: (...args: any[]) => any;
    inject?: any[];
  }>;

  dashboard?: string | { entry: string };

  dependencies?: Array<{
    name: string;
    version?: string;
    optional?: boolean;
  }>;
  capabilities?: {
    outbox?: boolean;
  };
}

export function validateAdminPluginMetadata(meta: unknown): asserts meta is AdminPluginMetadata {
  if (!meta || typeof meta !== 'object') {
    throw new Error('插件元数据必须是非空对象');
  }
  const m = meta as any;
  if (!m.name || typeof m.name !== 'string' || m.name.trim() === '') {
    throw new Error('插件元数据必须包含有效的字符串类型 name 标识符');
  }
  if (m.dependencies !== undefined && !Array.isArray(m.dependencies)) {
    throw new Error('插件 dependencies 属性若提供，必须是依赖声明数组');
  }
}

export interface PluginExtensionStore {
  insert: (table: string, record: Record<string, any>) => Promise<void>;
  update: (table: string, criteria: { entityId: string }, record: Record<string, any>) => Promise<void>;
  delete: (table: string, criteria?: { entityId?: string; [key: string]: any }) => Promise<void>;
  findOne: <T = Record<string, any>>(table: string, criteria?: { entityId?: string; [key: string]: any }) => Promise<T | null>;
  findMany: <T = Record<string, any>>(
    table: string,
    criteria?: Record<string, any>,
    options?: { orderBy?: string },
  ) => Promise<T[]>;
}

export interface ExtensionSaveContext {
  tenantId: string;
  entityId: string;
  store: PluginExtensionStore;
  data: any;
  operatorPermissions?: string[];
  isSuperAdmin?: boolean;
}

export interface ExtensionLoadContext {
  tenantId: string;
  entityId: string;
  store: PluginExtensionStore;
}

export interface PluginPermissionDeclaration {
  code: string;
  name: string;
  parentCode?: string;
}

export interface PluginPermissionModuleDeclaration {
  module: string;
  moduleName: string;
  permissions: PluginPermissionDeclaration[];
}

export interface AdminPluginDependencies {
  required?: string[];
  optional?: string[];
}

export interface AdminBackendPlugin {
  name: string;
  displayName?: string;
  version?: string;
  kind?: 'fullstack' | 'server-only' | 'client-only';
  dependencies?: AdminPluginDependencies;
  modules?: any[];
  controllers?: any[];
  providers?: any[];
  jobs?: any[];
  schedulerTables?: string[];
  permissions?: PluginPermissionModuleDeclaration[];
  schemaSql?: string;
  targetSchema?: string;
  tablePrivileges?: Record<string, ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]>;
  functionGrants?: Record<string, ('runtime' | 'scheduler' | 'internal')[]>;
  postInstallSql?: string | ((roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) => string);
  onSaveEntityExtensions?: (entityType: string, ctx: ExtensionSaveContext) => Promise<void>;
  onLoadEntityExtensions?: (entityType: string, ctx: ExtensionLoadContext) => Promise<Record<string, any>>;
}

export interface AdminFrontendPlugin {
  name: string;
  displayName?: string;
  version?: string;
  kind?: 'fullstack' | 'server-only' | 'client-only';
  extension: any;
}

