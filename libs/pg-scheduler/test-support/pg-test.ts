// ─────────────────────────────────────────────────────────────────────────────
// test-support/pg-test.ts — 集成测试库连接/建库/清库辅助
//
// 独立测试库 dabi_pgsch_test（与引擎 dabi_bpm_dev 物理隔离；禁碰 dev 库）。
// 只 TRUNCATE pgsch_* 表；连不上 PG 时集成测试整体 skip。
// ─────────────────────────────────────────────────────────────────────────────
import pg from 'pg';
import type { Pool } from 'pg';
import { createSchemaIfNeeded } from '../src/storage/pg/install.ts';

export function connectionConfig(): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  return {
    host: process.env['DB_HOST'] ?? 'localhost',
    port: Number(process.env['DB_PORT'] ?? 5432),
    user: process.env['DB_USER'] ?? 'superme',
    password: process.env['DB_PASSWORD'] ?? 'superme',
    database: process.env['DB_NAME'] ?? 'dabi_pgsch_test',
  };
}

function maintenanceConfig(): pg.ClientConfig {
  const c = connectionConfig();
  return { host: c.host, port: c.port, user: c.user, password: c.password, database: 'postgres' };
}

export function connectionString(): string {
  const c = connectionConfig();
  return `postgresql://${c.user}:${c.password}@${c.host}:${c.port}/${c.database}`;
}

let poolInstance: Pool | null = null;
let schemaReady = false;

export async function pgAvailable(): Promise<boolean> {
  if (process.env['PGSCH_SKIP_PG'] === '1') return false;
  const client = new pg.Client(maintenanceConfig());
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

export async function ensureDatabaseAndSchema(): Promise<void> {
  const cfg = connectionConfig();
  const admin = new pg.Client(maintenanceConfig());
  await admin.connect();
  try {
    const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [cfg.database]);
    if (rows.length === 0) {
      await admin.query(`CREATE DATABASE "${cfg.database}"`);
    }
  } finally {
    await admin.end();
  }
  if (!schemaReady) {
    await createSchemaIfNeeded(getPool());
    schemaReady = true;
  }
}

export function getPool(): Pool {
  if (poolInstance === null) {
    poolInstance = new pg.Pool({ ...connectionConfig(), max: 10 });
  }
  return poolInstance;
}

export async function cleanDatabase(): Promise<void> {
  await getPool().query(
    `TRUNCATE pgsch_job, pgsch_deadletter_job,
             pgsch_state_history, pgsch_node, pgsch_config
     RESTART IDENTITY CASCADE`,
  );
}

export async function closePool(): Promise<void> {
  if (poolInstance !== null) {
    const p = poolInstance;
    poolInstance = null;
    await p.end();
  }
}

/** 独立连接池（模拟另一个实例）。 */
export function newPool(): Pool {
  return new pg.Pool({ ...connectionConfig(), max: 5 });
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms)),
  ]);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
