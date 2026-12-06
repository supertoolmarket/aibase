export type M13DbPurpose = 'maintenance' | 'admin' | 'runtime' | 'scheduler';

export interface M13DbGuardInput {
  host?: string;
  port?: number | string;
  database?: string;
  user?: string;
  purpose?: M13DbPurpose;
  strict?: boolean;
}

export interface ValidatedM13DbConfig {
  host: string;
  port: number;
  database: string;
  user: string;
}

const FORBIDDEN_SHARED_DBS = new Set([
  'ai_fullstack2',
  'ai_fullstack2_single',
  'dabi_bpm_dev',
  'admin2_dev',
  'supertoolmarket_dev',
  'gocats_bpm',
  'template0',
  'template1',
]);

const M13_TARGET_DB_REGEX = /^bpmn2_m13_(clean|restore|test_[a-zA-Z0-9_]+)$/;

export function assertM13TargetDbName(dbName: string | undefined): string {
  if (!dbName || !dbName.trim()) {
    throw new Error('[M13 DB Guard] 缺少目标数据库名称 (DB_NAME)');
  }
  const normalized = dbName.trim();
  if (FORBIDDEN_SHARED_DBS.has(normalized)) {
    throw new Error(`[M13 DB Guard] 禁止命中共享库或生产库: ${normalized}`);
  }
  if (!M13_TARGET_DB_REGEX.test(normalized)) {
    throw new Error(
      `[M13 DB Guard] 数据库名称 "${normalized}" 不符合 M13 隔离规范 (要求 bpmn2_m13_clean / bpmn2_m13_restore / bpmn2_m13_test_*)`,
    );
  }
  return normalized;
}

export function assertM13DbConfig(input: M13DbGuardInput): ValidatedM13DbConfig {
  const strictIsolation = input.strict === true || process.env.M13_DB_ISOLATION === 'true';
  const host = (input.host ?? process.env.DB_HOST ?? '').trim() || (strictIsolation ? '127.0.0.1' : 'localhost');
  const rawPort = input.port ?? process.env.DB_PORT;
  let port: number;
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === '') {
    if (strictIsolation) {
      throw new Error('[M13 DB Guard] 缺少明确的数据库端口配置 (DB_PORT)');
    }
    port = 5432;
  } else {
    port = typeof rawPort === 'number' ? rawPort : parseInt(String(rawPort).trim(), 10);
  }
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`[M13 DB Guard] 无效的数据库端口: ${String(rawPort)}`);
  }
  if (strictIsolation) {
    if (port === 5432) {
      throw new Error('[M13 DB Guard] 严禁连接到默认 5432 端口！M13 隔离验证必须使用 55432');
    }
    if (port !== 55432) {
      throw new Error(`[M13 DB Guard] 非预期的数据库端口 ${port}，M13 隔离验证限定为 55432`);
    }
  }

  const purpose: M13DbPurpose = input.purpose ?? 'admin';
  const rawDb = (input.database ?? process.env.DB_NAME ?? '').trim();
  let database: string;
  if (strictIsolation) {
    if (!rawDb) {
      throw new Error('[M13 DB Guard] 缺少数据库名称 (DB_NAME)');
    }
    if (FORBIDDEN_SHARED_DBS.has(rawDb)) {
      throw new Error(`[M13 DB Guard] 禁止访问共享库: ${rawDb}`);
    }
    if (purpose === 'maintenance' && rawDb === 'postgres') {
      database = 'postgres';
    } else {
      database = assertM13TargetDbName(rawDb);
    }
  } else {
    database = rawDb || 'admin2_dev';
  }

  const user = (input.user ?? '').trim();
  if (!user) {
    throw new Error(`[M13 DB Guard] 缺少数据库角色 (${purpose})`);
  }
  if (purpose === 'runtime' && (user === 'superme' || user === 'postgres')) {
    throw new Error(`[M13 DB Guard] 业务运行时连接禁止使用特权角色: ${user}`);
  }
  if (
    purpose === 'scheduler' &&
    (user === 'superme' || user === 'postgres' || user === 'admin2_app_user')
  ) {
    throw new Error(`[M13 DB Guard] 调度连接禁止使用特权或业务角色: ${user}`);
  }

  return { host, port, database, user };
}
