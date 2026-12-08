import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  SetupService,
  schema,
  seedQuickExperience,
  type DeploymentMode,
  type QuickSeedOptions,
  type QuickSeedResult,
} from '@supertoolmarket/admin-core';

export interface SeedCliOptions {
  mode: DeploymentMode;
  password: string;
  complianceTier?: 'basic' | 'standard' | 'strict';
}

export function parseSeedCliArgs(argv: string[] = process.argv.slice(2)): SeedCliOptions {
  let rawMode = process.env.SEED_MODE || 'multiTenant';
  let password = process.env.SEED_PASSWORD || '';
  let complianceTier = process.env.SEED_COMPLIANCE_TIER as 'basic' | 'standard' | 'strict' | undefined;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      rawMode = arg.slice('--mode='.length).trim();
    } else if (arg.startsWith('--password=')) {
      password = arg.slice('--password='.length);
    } else if (arg.startsWith('--tier=')) {
      complianceTier = arg.slice('--tier='.length).trim() as any;
    }
  }

  const normalizedMode: DeploymentMode =
    rawMode === 'single' || rawMode === 'singleTenant' ? 'singleTenant' : 'multiTenant';

  if (!password && process.env.NODE_ENV !== 'production') {
    password = process.env.DB_ADMIN_PASSWORD || 'Demo@12345';
  }
  if (!password) {
    throw new Error('[Seed] Missing required seed password (--password=<pwd> or SEED_PASSWORD env var)');
  }

  return {
    mode: normalizedMode,
    password,
    complianceTier,
  };
}

export async function runSeed(
  customPool?: pg.Pool,
  customDb?: any,
  overrides?: Partial<QuickSeedOptions>,
): Promise<QuickSeedResult> {
  const cli = parseSeedCliArgs();
  const mode = overrides?.mode ?? cli.mode;
  const password = overrides?.password ?? cli.password;
  const complianceTier = overrides?.complianceTier ?? cli.complianceTier;

  if (customDb) {
    return seedQuickExperience(customDb, {
      mode,
      password,
      complianceTier,
      ...overrides,
    });
  }

  if (customPool) {
    const db = drizzle(customPool, { schema });
    return seedQuickExperience(db, {
      mode,
      password,
      complianceTier,
      ...overrides,
    });
  }

  console.log(`--- Starting Unified Admin 2.0 Seed (mode=${mode}) ---`);
  if (!process.env.BPMN_ENABLE_SCHEDULER) {
    process.env.BPMN_ENABLE_SCHEDULER = 'false';
  }
  const { bootstrap } = await import('./main.js');
  const app = await bootstrap({ listen: false });
  if (!app || typeof (app as any).get !== 'function') {
    throw new Error('[Seed] Application context failed to initialize (check database tables and .env)');
  }

  try {
    if (typeof (app as any).init === 'function') {
      await (app as any).init();
    }
    const setupService = (app as any).get(SetupService);
    const result: QuickSeedResult = await setupService.runQuickSeedIdempotent({
      mode,
      password,
      complianceTier,
    });

    console.log(
      `[Seed] Completed (${result.mode}). Tenants: ${result.tenants.map((t) => t.slug).join(', ')}.`,
    );
    if (result.seededPluginItems.length > 0) {
      console.log(`[Seed] Workflows/Plugins: ${result.seededPluginItems.join(', ')}`);
    }
    if (result.seederWarnings.length > 0) {
      console.warn(`[Seed] Warnings: ${result.seederWarnings.join('; ')}`);
    }
    return result;
  } finally {
    await (app as any).close();
  }
}

export function checkAndRunSeedCli(entryArg = process.argv[1], runFn = runSeed) {
  if (
    entryArg &&
    (entryArg.endsWith('server/seed.ts') ||
      entryArg.endsWith('server/seed.js') ||
      entryArg === fileURLToPath(import.meta.url))
  ) {
    return runFn().catch((err) => {
      console.error('Seed error:', err);
      process.exit(1);
    });
  }
  return null;
}

checkAndRunSeedCli();
