import { AdminPluginManifest } from '../manifest/types.js';
import { CustomFieldConfig } from '../custom-fields/types.js';

/** 兼容各类模块与类构造函数，不强制外部零 Peer 消费者安装 @nestjs/common */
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

/** 调度作业执行上下文契约（零 Peer 纯净设计，与 @stm/pg-scheduler 的 JobExecutionContext 一致） */
export interface AdminPluginJobExecutionContext {
  jobId: string;
  handlerCfg: Record<string, unknown>;
  tenantId: string | null;
  signal: AbortSignal;
}

/** 调度作业执行结果契约（零 Peer 纯净设计，与 @stm/pg-scheduler 的 JobExecutionResult 一致） */
export interface AdminPluginJobExecutionResult {
  outcome?: 'COMPLETED' | 'INVALIDATED' | 'DEFERRED';
  reason?: string;
  stopRepeating?: boolean;
  handlerCfg?: Record<string, unknown>;
}

/** 调度器任务执行处理器抽象接口（零 Peer 结构化定义，与 @stm/pg-scheduler 的 IJobHandler 保持契约严格一致） */
export interface AdminPluginJobHandler {
  /** 作业类型唯一标识 */
  readonly type: string;
  /** 执行作业逻辑，返回 void、JobExecutionResult 或其 Promise */
  execute(ctx: AdminPluginJobExecutionContext): Promise<void | AdminPluginJobExecutionResult>;
  /** 可选的执行后回调 */
  afterExecute?(ctx: AdminPluginJobExecutionContext): Promise<void>;
}

/** 平台周期任务与调度器对接契约模型（零 Peer 纯净设计） */
export interface AdminPluginJobDeclaration {
  /** 任务元数据（任务唯一标识 code、cronOrRepeat、分类 category、取件优先级 priority 与备注） */
  meta: {
    /** 任务唯一标识 */
    code: string;
    /** 默认执行频率：cron 表达式或 ISO 8601 重复 */
    cronOrRepeat: string;
    /** 备注（任务中心页面展示） */
    remark?: string;
    /** 分类命名空间（默认 platform-maintenance） */
    category?: string;
    /** 取件优先级（越小越先，默认 2） */
    priority?: number;
  };
  /** 实现执行器接口的服务类构造器（其实例必须包含 type 与 execute） */
  handlerClass: PluginClassType<AdminPluginJobHandler>;
}

export interface AdminPluginMetadata<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> {
  /** 插件唯一英文标识符，建议与 npm 包名一致，如 '@stm/admin-plugin-bpmn' */
  name: string;
  /** 插件 SemVer 版本号 */
  version?: string;
  /** 插件中文友好名称，用于后台展示与安装向导 */
  displayName?: string;
  /** 插件说明 */
  description?: string;

  // 1. NestJS 模块组装要素（结构兼容 NestJS Type、DynamicModule 与 ForwardReference，且零 Peer 编译无阻碍）
  imports?: PluginModuleEntry[];
  providers?: any[];
  controllers?: any[];
  exports?: any[];

  // 2. 数据库与持久化
  /** 插件自有的私有表 DDL（建表/索引/注释，语法与 schema.sql 一致） */
  schemaDdl?: string;
  /** Drizzle ORM 表模型对象集合 */
  tables?: Record<string, any>;

  // 3. 动态扩展要素
  /** 向内核核心实体注入的动态字段定义 */
  customFields?: Record<string, CustomFieldConfig[]>;
  /** 插件自包含的权限点与菜单声明 */
  manifest?: AdminPluginManifest;
  /** 注册到 @stm/pg-scheduler 的后台高频/定时作业 */
  schedulerJobs?: TJob[];

  // 4. SPI 实现挂载
  /** 插件向微内核暴露的 SPI 实现类列表 */
  spiImplementations?: Array<{
    provide: symbol | string;
    useClass?: PluginClassType<any>;
    useValue?: any;
    useFactory?: (...args: any[]) => any;
    inject?: any[];
  }>;

  // 5. 前端扩展入口
  /** 前端扩展代码的模块路径或导出对象 */
  dashboard?: string | { entry: string };

  // 6. 微内核能力依赖与插件依赖声明
  /** 插件依赖的其他插件列表（用于装配拓扑排序与启动期依赖完整性校验） */
  dependencies?: Array<{
    /** 依赖的插件 name，如 '@stm/admin-plugin-organization' */
    name: string;
    /** 依赖版本范围（可选，如 '^1.0.0'） */
    version?: string;
    /** 是否为可选依赖（默认 false，若为 true 且未安装时不阻断装配） */
    optional?: boolean;
  }>;
  /** 插件显式依赖的内核运行时能力要求 */
  capabilities?: {
    /**
     * 是否依赖内核事务发件箱（Outbox）运行时能力。
     * 规范契约：
     * 1. 插件若注入或使用 OutboxService，必须显式声明 capabilities.outbox: true；
     * 2. 若未声明能力却在代码中依赖 OutboxService，微内核在装配期抛出 PLUGIN_MISSING_CAPABILITY_DECLARATION 阻断；
     * 3. 若宿主配置 outbox.enabled = false 停用发件箱，微内核在装配期抛出 OUTBOX_DISABLED_DEPENDENCY_ERROR 阻断。
     */
    outbox?: boolean;
  };
}

/**
 * 校验插件元数据结构合法性
 */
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

/** 受控实体扩展操作接口，严禁直接暴露微内核私有 ORM 实例、原始连接或通用 SQL 执行器 */
export interface PluginExtensionStore {
  /**
   * 向当前插件声明的私有扩展表插入记录
   * 内部强制限定 table 必须为当前插件私有表（以插件私有前缀命名），禁止访问微内核核心表
   * 内部强制使用可信的 tenantId 与 entityId 覆盖入参，禁止跨租户或篡改主键
   */
  insert: (table: string, record: Record<string, any>) => Promise<void>;
  /**
   * 更新当前插件私有扩展表记录
   */
  update: (table: string, criteria: { entityId: string }, record: Record<string, any>) => Promise<void>;
  /**
   * 删除当前插件私有扩展表记录
   */
  delete: (table: string, criteria?: { entityId?: string; [key: string]: any }) => Promise<void>;
  /**
   * 查询当前插件私有扩展表单条记录（自动限定受信 tenantId 与 entityId）
   */
  findOne: <T = Record<string, any>>(table: string, criteria?: { entityId?: string; [key: string]: any }) => Promise<T | null>;
  /**
   * 查询当前插件私有扩展表多条记录（自动限定受信 tenantId 与 entityId）
   */
  findMany: <T = Record<string, any>>(
    table: string,
    criteria?: Record<string, any>,
    options?: { orderBy?: string },
  ) => Promise<T[]>;
}

/** 实体扩展保存上下文契约 */
export interface ExtensionSaveContext {
  tenantId: string;
  entityId: string;
  store: PluginExtensionStore;
  data: any;
  operatorPermissions?: string[];
  isSuperAdmin?: boolean;
}

/** 实体扩展加载上下文契约 */
export interface ExtensionLoadContext {
  tenantId: string;
  entityId: string;
  store: PluginExtensionStore;
}

/** 插件权限点元数据声明 */
export interface PluginPermissionDeclaration {
  code: string;
  name: string;
  parentCode?: string;
}

/** 插件权限模块元数据声明 */
export interface PluginPermissionModuleDeclaration {
  module: string;
  moduleName: string;
  permissions: PluginPermissionDeclaration[];
}

/** 插件显式依赖关系声明 */
export interface AdminPluginDependencies {
  /** 必需前置依赖的插件唯一名称列表（缺失时启动强阻断） */
  required?: string[];
  /** 可选依赖列表（存在时按依赖拓扑排序，缺失时不阻断启动） */
  optional?: string[];
}

/** 后端插件扩展契约 */
export interface AdminBackendPlugin {
  /** 插件唯一英文标识（如 'sample', 'audit', 'org'） */
  name: string;
  /** 插件中文名称 */
  displayName?: string;
  /** 插件版本号 */
  version?: string;
  /** 插件类型：全栈、纯后端或纯前端 */
  kind?: 'fullstack' | 'server-only' | 'client-only';
  /** 依赖声明 */
  dependencies?: AdminPluginDependencies;
  /** 导出的 NestJS 模块或动态模块，供宿主 AppModule 动态 imports 挂载 */
  modules?: any[];
  controllers?: any[];
  providers?: any[];
  /** 插件自包含的后台调度作业处理器或声明 */
  jobs?: any[];
  /** 插件自有的调度关联表清单（授予调度 worker 账号受控访问与 RLS 通道） */
  schedulerTables?: string[];
  /** 插件自包含的权限点声明，宿主启动时自动注册至 PermissionRegistry */
  permissions?: PluginPermissionModuleDeclaration[];
  /** 插件自有的私有 DDL 脚本，由特权安装器在宿主启动时自动执行 */
  schemaSql?: string;
  /** 自定义目标 Schema（默认 public） */
  targetSchema?: string;
  /** 逐表细粒度权限配置（未指定则默认 SELECT, INSERT, UPDATE, DELETE） */
  tablePrivileges?: Record<string, ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]>;
  /**
   * 声明式数据库函数权限映射（由 PluginSchemaInstaller 自动执行属主收归、REVOKE PUBLIC 与角色赋权）：
   * - key 为 PostgreSQL 函数标识（支持完整签名如 'fn_xxx(text, integer)' 或唯一函数名 'fn_xxx'）；
   * - value 为授权目标：'runtime'（业务受限角色）、'scheduler'（调度角色）、'internal'（仅内部调用，不对外授权）。
   * 若 schemaSql 创建/替换了非触发器函数但未在此声明，安装器将 Fail-Fast 报错拦截。
   */
  functionGrants?: Record<string, ('runtime' | 'scheduler' | 'internal')[]>;
  /** 安装事务提交前执行的后置特权语句（例如显式 REVOKE 或细粒度授权，支持动态角色函数） */
  postInstallSql?: string | ((roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) => string);
  /** 插件实体扩展保存钩子（与核心创建在同一事务内运行） */
  onSaveEntityExtensions?: (entityType: string, ctx: ExtensionSaveContext) => Promise<void>;
  /** 插件实体扩展加载钩子 */
  onLoadEntityExtensions?: (entityType: string, ctx: ExtensionLoadContext) => Promise<Record<string, any>>;
}

/** 前端插件扩展契约 */
export interface AdminFrontendPlugin {
  /** 插件唯一英文标识 */
  name: string;
  /** 插件中文名称 */
  displayName?: string;
  /** 插件版本号 */
  version?: string;
  /** 插件类型 */
  kind?: 'fullstack' | 'server-only' | 'client-only';
  /** 前端插槽扩展配置 */
  extension: any;
}

