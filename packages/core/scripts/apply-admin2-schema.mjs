#!/usr/bin/env node
/**
 * admin2/packages/core/scripts/apply-admin2-schema.mjs
 *
 * 将 admin2/packages/core/database/schema.sql 结构变更应用到目标数据库 (默认 admin2_dev)
 */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { assertM13DbConfig } from '../dist/database/m13-db-guard.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SCHEMA_FILE = join(__dirname, '../database/schema.sql');

export async function apply(clientOrOptions = {}) {
  const shouldClose = !clientOrOptions.query;
  let client = clientOrOptions.query ? clientOrOptions : null;
  let dbName = clientOrOptions.dbName || process.env.DB_NAME;
  if (!client) {
    const dbUser = process.env.DB_KERNEL_USER || process.env.DB_USER;
    const dbPassword = process.env.DB_KERNEL_PASSWORD || process.env.DB_PASSWORD;
    if (!dbPassword) {
      throw new Error('[M13 DB Guard] 缺少数据库密码 (DB_KERNEL_PASSWORD 或 DB_PASSWORD)');
    }
    const validated = assertM13DbConfig({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: dbName,
      user: dbUser,
      purpose: 'admin',
    });
    dbName = validated.database;
    client = new pg.Client({
      host: validated.host,
      port: validated.port,
      user: validated.user,
      password: dbPassword,
      database: validated.database,
    });
  }

  if (shouldClose) {
    await client.connect();
  }
  console.log(`\n=== 正在将 schema.sql 应用到数据库 [${dbName}] ===`);

  try {
    const sql = readFileSync(SCHEMA_FILE, 'utf8');
    await client.query(sql);
    console.log(`✅ schema.sql 成功应用到数据库 [${dbName}]！\n`);
  } finally {
    if (shouldClose) {
      await client.end();
    }
  }
}

export function checkAndRunApplyCli(entryArg = process.argv[1], applyFn = apply) {
  if (entryArg && (entryArg.endsWith('scripts/apply-admin2-schema.mjs') || entryArg === fileURLToPath(import.meta.url))) {
    return applyFn().catch((err) => {
      console.error('[Apply Schema Error]:', err);
      process.exit(1);
    });
  }
  return null;
}

checkAndRunApplyCli();
