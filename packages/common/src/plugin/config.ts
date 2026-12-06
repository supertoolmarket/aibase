import { AdminPluginJobDeclaration, AdminPluginMetadata } from './metadata.js';

export interface AdminDbConfig {
  host?: string;
  port?: number;
  database: string;
  user?: string;
  password?: string;
  schema?: string;
  ssl?: boolean | any;
  maxConnections?: number;
}

export interface AdminAuthConfig {
  sessionTtlDays?: number;
  idleTimeoutMin?: number;
  enableMfa?: boolean;
  jwtSecret?: string;
}

export interface TenantComplianceConfig {
  session?: {
    /** 租户空闲超时分钟数：0 为显式禁用空闲超时；> 0 为实际超时判定阈值；缺省与宿主默认合规基线（0，禁用空闲超时）严格对齐 */
    idleTimeoutMin?: number;
  };
}

export type TenantComplianceReader = (tenantId: string) => TenantComplianceConfig | Promise<TenantComplianceConfig>;

export interface AdminOutboxConfig {
  /**
   * 是否启用事务发件箱（Transactional Outbox）完整可靠事件能力（默认 true）。
   * 显式配置为 false 时完全停用该能力：
   * 1. 数据库安装向导跳过 admin_outbox_events 表与 claim 函数部署，无需配置 workerDb 与作业受限账号；
   * 2. 宿主不装配 Outbox 轮询守护作业；
   * 3. 装配期强校验：若有插件声明依赖 OutboxService，装配期立即抛出 OUTBOX_DISABLED_DEPENDENCY_ERROR 致命阻断；
   * 4. 业务层若直接调用 OutboxService.enqueueInTx 将抛出 OUTBOX_DISABLED 业务阻断。
   */
  enabled?: boolean;
  /**
   * 发件箱运行时部署角色模式（默认 'all-in-one'）：
   * - 'api': 仅作为业务 API 写入端（Producer），使用受限业务连接 db，绝不加载 workerDb，绝不注册作业连接池与轮询器，从架构物理上杜绝插件在 API 进程中渗透凭据；
   * - 'worker': 仅作为后台消费端（Consumer），独立持有 workerDb 运行轮询派发守护作业，绝不挂载外部不可信业务插件；
   * - 'all-in-one': 单体开发调试模式，单进程同时包含写入端与内置轮询守护作业。
   */
  mode?: 'api' | 'worker' | 'all-in-one';
  /** 轮询守护作业初始延迟启动毫秒数（用于集成测试或预热阶段暂缓拉取，默认 0） */
  pollerInitialDelayMs?: number;
  /** 轮询守护作业轮询间隔毫秒数（默认 5000ms） */
  pollIntervalMs?: number;
  /** 是否挂起轮询消费（测试或维护模式下置为 true，仅持久化不派发，默认 false） */
  paused?: boolean;
  /** 是否挂载发件箱管理运维 API 控制器（OutboxAdminController 与人工重试端点，默认 true；纯 Producer 业务调度节点设为 false 免除 adminDb 依赖） */
  admin?: boolean;
}

export interface AdminCommonBaseConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> {
  /** 数据库主连接配置（业务运行时受限应用连接账号，严禁在此配置超级用户或特权凭据） */
  db: AdminDbConfig;
  /** 内部特权管理连接配置（用于执行重试函数等受限运维管理操作；若未指定则可复用 workerDb，严禁暴露给插件） */
  adminDb?: AdminDbConfig;
  /** 数据库后台作业专用连接配置（专用于发件箱等全租户后台作业调度，配置具备 claim 函数执行权限的独立受限作业账号；当 outbox.enabled !== false 时必填） */
  workerDb?: AdminDbConfig;
  /** 事务发件箱运行时配置（默认开启） */
  outbox?: AdminOutboxConfig;
  /** 已启用的插件列表（装配器将按此数组顺序加载） */
  plugins: AdminPluginMetadata<TJob>[];
  /**
   * 当多个插件声明了相同的单实现 SPI（如存储插件、组织架构插件）时，
   * 宿主显式指定的生效插件映射表：Record<string | symbol, string> (Token -> 插件名)
   */
  spiOverrides?: Record<string | symbol, string>;
}

/**
 * 宿主基础配置判别联合类型：
 * 启用认证模块（auth 配置存在）时，complianceReader 声明为必填强约束；未配置 auth 时，complianceReader 为可选。
 */
export type AdminBaseConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> =
  AdminCommonBaseConfig<TJob> &
    (
      | {
          /** 认证与安全策略 */
          auth: AdminAuthConfig;
          /**
           * 权威租户合规策略读取器。
           * 启用认证模块时必填（类型与启动期双重强校验，缺失直接抛出异常阻断启动），确保微内核中间件与宿主Guard接入同一权威合规服务，彻底杜绝策略分裂与静默放宽隐患。
           */
          complianceReader: TenantComplianceReader;
        }
      | {
          auth?: undefined;
          complianceReader?: TenantComplianceReader;
        }
    );

/**
 * 分布式 Omit 工具类型：对联合类型中的每个分支分别执行 Omit，完整保全判别联合（Discriminated Union）收窄特性
 */
export type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;

/**
 * 宿主配置联合类型（Discriminated Union）：
 * - 多租户模式：mode 为 'multi-tenant'（或缺省），defaultTenantId 可选
 * - 单租户模式：mode 显式为 'single-tenant'，defaultTenantId 必填强约束
 */
export type AdminConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> =
  | (AdminBaseConfig<TJob> & {
      mode?: 'multi-tenant';
      defaultTenantId?: string;
    })
  | (AdminBaseConfig<TJob> & {
      mode: 'single-tenant';
      defaultTenantId: string;
    });

export type PluginAuthConfig = Omit<AdminAuthConfig, 'jwtSecret'>;

/**
 * 暴露给业务插件的脱敏运行时配置（彻底剔除后台作业凭据 workerDb、特权管理凭据 adminDb 以及认证签名密钥 auth.jwtSecret）
 * 采用 DistributiveOmit 完整保全单租户/多租户判别联合收窄特性
 */
export type PluginAdminConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> =
  DistributiveOmit<AdminConfig<TJob>, 'workerDb' | 'adminDb' | 'auth'> & {
    readonly auth?: PluginAuthConfig;
  };

/**
 * 生产脱敏函数：将宿主完整 AdminConfig 转换为安全注入给插件 IoC 容器的 PluginAdminConfig
 * 强力剔除 workerDb、adminDb 与 auth.jwtSecret，防止插件读取签名密钥伪造身份令牌
 */
export function sanitizeAdminConfigForPlugins<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration>(
  config: AdminConfig<TJob>
): PluginAdminConfig<TJob> {
  const { workerDb, adminDb, auth, ...rest } = config as any;
  const sanitizedAuth = auth
    ? (({ jwtSecret, ...safeAuth }) => safeAuth)(auth)
    : undefined;
  return {
    ...rest,
    ...(sanitizedAuth !== undefined ? { auth: sanitizedAuth } : {}),
  } as PluginAdminConfig<TJob>;
}

export function defineAdminConfig<
  TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration,
  T extends AdminConfig<TJob> = AdminConfig<TJob>,
>(config: T): T {
  return config;
}

