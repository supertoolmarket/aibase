// ─────────────────────────────────────────────────────────────────────────────
// storage/pg/install.ts — 幂等安装 schema（全部 IF NOT EXISTS）+ 版本门控
// ─────────────────────────────────────────────────────────────────────────────
import type { Pool, PoolClient } from 'pg';
import { schemaSql, DEFAULT_TABLE_PREFIX, assertTablePrefix } from './schema-sql.ts';

/** 当前 schema 版本号（改表结构且需门控时递增）。v3：数据边界彻底分割，移除业务列。v4：新增 task_def 任务定义表（v0.04 装配层）。 */
export const SCHEMA_VERSION = 5;

/** 安装选项：tablePrefix 自定义表前缀（Quartz 风格，独立制品同库共存多个调度域），默认 'pgsch_'；schema 为目标模式。 */
export interface InstallOptions {
  tablePrefix?: string;
  schema?: string;
}

/** advisory 锁 key：安装期串行化，避免多实例并发建表互踩。 */
const INSTALL_LOCK_KEY = 0x70_67_73_63; // 'pgsc'

/** 前缀专属锁 key（FNV-1a）：不同前缀（调度域）的安装互不阻塞。 */
function lockKeyFor(prefix: string): number {
  if (prefix === DEFAULT_TABLE_PREFIX) return INSTALL_LOCK_KEY;
  let h = 0x811c_9dc5;
  for (let i = 0; i < prefix.length; i++) {
    h ^= prefix.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return h | 0;
}

/**
 * 可靠判断传入的是 pg.Pool 还是已获取的 PoolClient / 客户端连接。
 * PoolClient 具有 release() 方法，而 pg.Pool 具有 totalCount/idleCount 且没有 release()。
 */
export function isPgClient(clientOrPool: Pool | PoolClient): clientOrPool is PoolClient {
  return (
    typeof (clientOrPool as any)?.release === 'function' &&
    typeof (clientOrPool as any)?.totalCount !== 'number'
  );
}

export async function createSchemaIfNeeded(
  clientOrPool: Pool | PoolClient,
  opts: InstallOptions = {}
): Promise<void> {
  const prefix = assertTablePrefix(opts.tablePrefix ?? DEFAULT_TABLE_PREFIX);
  const schema = opts.schema;
  const safeSchema = schema ? schema.replace(/"/g, '""') : undefined;
  const versionTable = safeSchema ? `"${safeSchema}"."${prefix}schema"` : `"${prefix}schema"`;

  const isClient = isPgClient(clientOrPool);
  const client: PoolClient = isClient
    ? (clientOrPool as PoolClient)
    : await (clientOrPool as Pool).connect();
  const shouldManageTransaction = !isClient;

  try {
    if (shouldManageTransaction) {
      await client.query('BEGIN');
    }
    // 无论由函数管理事务还是外部调用方传入事务客户端，均在当前事务内将 DDL 绑定至目标 Schema
    // SET LOCAL 仅在当前事务内有效，事务提交或回滚后自动恢复，绝不污染连接池会话
    if (safeSchema) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${safeSchema}"`);
      await client.query(`SET LOCAL search_path TO "${safeSchema}"`);
    }
    await client.query('SELECT pg_advisory_xact_lock($1)', [lockKeyFor(prefix)]);
    await client.query(schemaSql(prefix));
    const { rows } = await client.query(`SELECT version FROM ${versionTable} ORDER BY version DESC LIMIT 1`);
    const installed = rows.length > 0 ? Number(rows[0].version) : null;
    if (installed !== null && installed > SCHEMA_VERSION) {
      throw new Error(
        `[pg-scheduler] 调度表版本 (v${installed}) 高于当前程序支持版本 (v${SCHEMA_VERSION})，拒绝降级`,
      );
    }
    if (installed !== SCHEMA_VERSION) {
      await client.query(`DELETE FROM ${versionTable}`);
      await client.query(`INSERT INTO ${versionTable} (version) VALUES ($1)`, [SCHEMA_VERSION]);
    }
    if (shouldManageTransaction) {
      await client.query('COMMIT');
    }
  } catch (err) {
    if (shouldManageTransaction) {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw err;
  } finally {
    if (!isClient) {
      client.release();
    }
  }
}

/**
 * 只读校验已安装的调度表版本是否符合预期（不执行 DDL，不修改数据）。
 * 适用于受限账号（skipSchemaCreation: true）启动时的版本门控。
 */
export async function verifySchemaVersion(
  clientOrPool: Pool | PoolClient,
  opts: InstallOptions = {}
): Promise<void> {
  const prefix = assertTablePrefix(opts.tablePrefix ?? DEFAULT_TABLE_PREFIX);
  const schema = opts.schema;
  const safeSchema = schema ? schema.replace(/"/g, '""') : undefined;
  const versionTableRaw = `${prefix}schema`;
  const taskDefTableRaw = `${prefix}task_def`;
  const regVerName = safeSchema ? `"${safeSchema}"."${versionTableRaw}"` : versionTableRaw;
  const regDefName = safeSchema ? `"${safeSchema}"."${taskDefTableRaw}"` : taskDefTableRaw;
  const queryVerTable = safeSchema ? `"${safeSchema}"."${versionTableRaw}"` : `"${versionTableRaw}"`;

  const isClient = isPgClient(clientOrPool);
  const client: PoolClient = isClient
    ? (clientOrPool as PoolClient)
    : await (clientOrPool as Pool).connect();

  try {
    // 1. 若指定目标 schema，先校验目标 schema 存在且具有 USAGE 权限，防止 search_path 包含 public 时静默回退
    if (schema) {
      const schemaRes = await client.query(
        'SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1',
        [schema]
      );
      if (schemaRes.rows.length === 0) {
        throw new Error(`[pg-scheduler] 目标 Schema "${schema}" 不存在或无访问权限`);
      }
      const privRes = await client.query(
        'SELECT has_schema_privilege(current_user, $1, \'USAGE\') AS has_usage',
        [schema]
      );
      if (!privRes.rows[0]?.has_usage) {
        throw new Error(`[pg-scheduler] 当前账号对目标 Schema "${schema}" 无 USAGE 权限`);
      }
    }

    // 2. 校验调度版本表与定义表存在（使用明确限定名，绝不回退至 public）
    const regRes = await client.query(
      'SELECT to_regclass($1) AS ver_tbl, to_regclass($2) AS def_tbl',
      [regVerName, regDefName]
    );
    if (!regRes.rows[0]?.ver_tbl || !regRes.rows[0]?.def_tbl) {
      throw new Error(
        `[pg-scheduler] 调度表缺失（版本表 "${regVerName}" 或定义表 "${regDefName}" 未创建），请先使用特权账号执行安装`
      );
    }

    // 3. 校验调度表版本
    const { rows } = await client.query(`SELECT version FROM ${queryVerTable} ORDER BY version DESC LIMIT 1`);
    const installed = rows.length > 0 ? Number(rows[0].version) : null;
    if (installed !== SCHEMA_VERSION) {
      throw new Error(
        `[pg-scheduler] 调度表版本不匹配：当前需要 v${SCHEMA_VERSION}，实库版本为 v${installed ?? '未知'}，请先使用特权账号执行迁移`
      );
    }
  } finally {
    if (!isClient) {
      client.release();
    }
  }
}
