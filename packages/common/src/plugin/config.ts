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
    idleTimeoutMin?: number;
  };
}

export type TenantComplianceReader = (tenantId: string) => TenantComplianceConfig | Promise<TenantComplianceConfig>;

export interface AdminOutboxConfig {
  enabled?: boolean;
  mode?: 'api' | 'worker' | 'all-in-one';
  pollerInitialDelayMs?: number;
  pollIntervalMs?: number;
  paused?: boolean;
  admin?: boolean;
}

export interface AdminCommonBaseConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> {
  db: AdminDbConfig;
  adminDb?: AdminDbConfig;
  workerDb?: AdminDbConfig;
  outbox?: AdminOutboxConfig;
  plugins: AdminPluginMetadata<TJob>[];
  spiOverrides?: Record<string | symbol, string>;
}

export type AdminBaseConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> =
  AdminCommonBaseConfig<TJob> &
    (
      | {
          auth: AdminAuthConfig;
          complianceReader: TenantComplianceReader;
        }
      | {
          auth?: undefined;
          complianceReader?: TenantComplianceReader;
        }
    );

export type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;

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

export type PluginAdminConfig<TJob extends AdminPluginJobDeclaration = AdminPluginJobDeclaration> =
  DistributiveOmit<AdminConfig<TJob>, 'workerDb' | 'adminDb' | 'auth'> & {
    readonly auth?: PluginAuthConfig;
  };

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

