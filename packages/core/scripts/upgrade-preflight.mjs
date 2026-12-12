#!/usr/bin/env node
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { assertM13DbConfig, CoreSchemaUpgrader } from '../dist/index.js';

export async function runPreflight(options = {}) {
  const dbUser = options.user || process.env.DB_ADMIN_USER || process.env.DB_KERNEL_USER || process.env.DB_USER;
  const dbPassword = options.password || process.env.DB_ADMIN_PASSWORD || process.env.DB_KERNEL_PASSWORD || process.env.DB_PASSWORD;
  if (!dbPassword) {
    throw new Error('[Preflight] Missing database password (DB_ADMIN_PASSWORD / DB_PASSWORD)');
  }
  const validated = assertM13DbConfig({
    host: options.host || process.env.DB_HOST,
    port: options.port || process.env.DB_PORT,
    database: options.database || process.env.DB_NAME,
    user: dbUser,
    purpose: 'admin',
  });
  const pool = new pg.Pool({
    host: validated.host,
    port: validated.port,
    user: validated.user,
    password: dbPassword,
    database: validated.database,
  });
  try {
    return await CoreSchemaUpgrader.inspectPreflight(pool, {
      runtimeRole: options.runtimeRole || process.env.DB_APP_USER,
      schedulerRole: options.schedulerRole || process.env.DB_SCHEDULER_USER,
    });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && (process.argv[1].endsWith('scripts/upgrade-preflight.mjs') || process.argv[1] === fileURLToPath(import.meta.url))) {
  runPreflight()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('[Preflight Error]:', err);
      process.exit(1);
    });
}
