import type pg from 'pg';

export type RestrictedPoolRole = 'app' | 'scheduler';

export function resolveAdminDbPasswordFallback(): string {
  return (process.env.DB_ADMIN_PASSWORD || process.env.DB_OWNER_PASSWORD || process.env.DB_PASSWORD || '').trim();
}

export function resolveRestrictedDbPassword(role: RestrictedPoolRole, explicit?: string): string {
  if (explicit !== undefined && explicit !== '') {
    return explicit;
  }
  const roleSpecific =
    role === 'scheduler' ? process.env.DB_SCHEDULER_PASSWORD : process.env.DB_APP_PASSWORD;
  return (roleSpecific || resolveAdminDbPasswordFallback() || '').trim();
}

export function resolveRestrictedPoolConfig(
  role: RestrictedPoolRole,
  options: {
    max?: number;
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    database?: string;
  } = {},
): pg.PoolConfig {
  const defaultUser =
    role === 'scheduler'
      ? process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker'
      : process.env.DB_APP_USER || 'admin2_app_user';
  const password = resolveRestrictedDbPassword(role, options.password);
  return {
    host: options.host ?? (process.env.DB_HOST || 'localhost'),
    port: options.port ?? parseInt(process.env.DB_PORT || '5432', 10),
    user: options.user ?? defaultUser,
    ...(password ? { password } : {}),
    database: options.database ?? (process.env.DB_NAME || 'admin2_dev'),
    ...(options.max !== undefined ? { max: options.max } : {}),
  };
}
