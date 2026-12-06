import type pg from 'pg';

export type RestrictedPoolRole = 'app' | 'scheduler';

/** 解析管理账号默认口令回退值（用户配置的管理/postgres 密码；严禁写死默认密码）。 */
export function resolveAdminDbPasswordFallback(): string {
  return (process.env.DB_ADMIN_PASSWORD || process.env.DB_OWNER_PASSWORD || process.env.DB_PASSWORD || '').trim();
}

/**
 * 解析受限业务角色 (`app`) 与后台调度角色 (`scheduler`) 的连接口令：
 * 1. 若调用方传入 explicit，优先使用；
 * 2. 否则读取对应环境变量 `DB_APP_PASSWORD` / `DB_SCHEDULER_PASSWORD`；
 * 3. 未单独配置时复用用户设置的超管 / `postgres` 密码 (`DB_ADMIN_PASSWORD` / `DB_PASSWORD`)。
 * 严禁在源码中内置任何硬编码默认密码。
 */
export function resolveRestrictedDbPassword(role: RestrictedPoolRole, explicit?: string): string {
  if (explicit !== undefined && explicit !== '') {
    return explicit;
  }
  const roleSpecific =
    role === 'scheduler' ? process.env.DB_SCHEDULER_PASSWORD : process.env.DB_APP_PASSWORD;
  return (roleSpecific || resolveAdminDbPasswordFallback() || '').trim();
}

/** 构造受限业务 / 后台调度连接池配置，统一消除各模块重复逻辑与默认口令。 */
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
