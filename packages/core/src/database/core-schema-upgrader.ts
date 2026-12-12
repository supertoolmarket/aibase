import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { SCHEMA_VERSION as SCHEDULER_SCHEMA_VERSION } from '@supertoolmarket/pg-scheduler';

const execFileAsync = promisify(execFile);

/**
 * Current core database schema version supported by this binary.
 * Increment only when adding a new ordered migration entry to CORE_MIGRATIONS.
 */
export const CORE_SCHEMA_VERSION = 2;

/** Dedicated 32-bit advisory lock key ('adm2') for serializing core schema upgrades. */
const CORE_UPGRADE_LOCK_KEY = 0x61_64_6d_32;

const ROLE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

const REQUIRED_BASELINE_TABLES = [
  'admin_tenants',
  'admin_accounts',
  'admin_memberships',
  'admin_roles',
  'admin_role_permissions',
  'admin_role_assignments',
  'admin_invitations',
  'admin_sessions',
  'admin_sudo_sessions',
  'admin_internal_context_keys',
  'admin_tenant_menu_layouts',
] as const;

const REQUIRED_V2_FUNCTIONS = [
  'fn_admin2_has_live_tenant_sudo(character varying,character varying,character varying)',
  'fn_admin2_can_access_tenant(character varying,character varying)',
  'fn_admin2_is_context_authorized()',
] as const;

const REQUIRED_V2_POLICIES = [
  'memberships_tenant_isolation',
  'roles_tenant_isolation',
  'role_permissions_tenant_isolation',
  'role_assignments_tenant_isolation',
  'invitations_tenant_isolation',
  'tenant_menu_layouts_tenant_isolation',
] as const;

export interface CoreMigrationDef {
  id: string;
  schemaVersion: number;
  description: string;
  /** Filename under database/migrations/, or null for the initial baseline marker. */
  migrationFile: string | null;
}

export const CORE_MIGRATIONS: readonly CoreMigrationDef[] = [
  {
    id: '0001-baseline-v022',
    schemaVersion: 1,
    description: 'Core schema v0.2.2 baseline',
    migrationFile: null,
  },
  {
    id: '0002-20261211-sudo-tenant-access',
    schemaVersion: 2,
    description: 'Sudo tenant-access functions and RLS policy updates',
    migrationFile: '20261211-sudo-tenant-access.sql',
  },
] as const;

export interface CoreUpgradeOptions {
  runtimeRole?: string;
  schedulerRole?: string;
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
}

export interface CoreUpgradeResult {
  previousVersion: number;
  currentVersion: number;
  appliedMigrations: string[];
  baselineDetected: boolean;
}

export interface UpgradePreflightReport {
  ok: boolean;
  checkedAt: string;
  postgresVersion: string | null;
  coreTablesReady: boolean;
  coreSchema: {
    currentVersion: number | null;
    targetVersion: number;
    baselineDetected: boolean;
    appliedMigrations: Array<{ id: string; schemaVersion: number; checksum: string; appliedAt: string }>;
    pendingMigrations: string[];
  };
  schedulerSchema: {
    tableName: string | null;
    currentVersion: number | null;
    targetVersion: number;
  };
  roles: {
    runtimeRole: string;
    runtimeRoleExists: boolean;
    schedulerRole: string;
    schedulerRoleExists: boolean;
  };
  clientTools: {
    pgDump: { available: boolean; version: string | null };
    pgRestore: { available: boolean; version: string | null };
  };
  diskFreeBytes: number | null;
  warnings: string[];
  errors: string[];
}

function validateRoleIdent(role: string, label: string): string {
  const trimmed = (role || '').trim();
  if (!ROLE_IDENT_RE.test(trimmed)) {
    throw new Error(`[CoreSchemaUpgrader] Invalid ${label} role identifier: "${role}"`);
  }
  return trimmed;
}

function resolveDatabaseDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../database'),
    path.resolve(currentDir, '../../database'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'schema.sql'))) {
      return dir;
    }
  }
  throw new Error(`[CoreSchemaUpgrader] Core database directory not found. Checked: ${candidates.join(', ')}`);
}

export function loadMigrationSql(migrationFile: string): { rawSql: string; checksum: string } {
  const dbDir = resolveDatabaseDir();
  const fullPath = path.join(dbDir, 'migrations', migrationFile);
  if (!existsSync(fullPath)) {
    throw new Error(`[CoreSchemaUpgrader] Missing migration file: ${fullPath}`);
  }
  const rawSql = readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
  const checksum = createHash('sha256').update(rawSql, 'utf8').digest('hex');
  return { rawSql, checksum };
}

function baselineChecksum(id: string): string {
  return createHash('sha256').update(`baseline:${id}`, 'utf8').digest('hex');
}

/**
 * Strip top-level BEGIN;/COMMIT; transaction wrappers outside string literals, comments,
 * and dollar-quoted blocks so migrations execute atomically inside the outer transaction.
 */
function stripTopLevelTransactionWrappers(sql: string): string {
  const spansToRemove: Array<{ start: number; end: number }> = [];
  let i = 0;
  const len = sql.length;
  let stmtStart = 0;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < len) {
        if (sql[i] === '\'' && sql[i + 1] === '\'') i += 2;
        else if (sql[i] === '\'') {
          i++;
          break;
        } else i++;
      }
      continue;
    }
    if (ch === '$') {
      const m = /^\$([a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        i = endIdx >= 0 ? endIdx + tag.length : len;
        continue;
      }
    }
    if (ch === ';') {
      const rawStmt = sql.slice(stmtStart, i + 1);
      const stripped = rawStmt
        .replace(/--[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim();
      if (/^(?:BEGIN|START\s+TRANSACTION|COMMIT|END)\s*;$/i.test(stripped)) {
        spansToRemove.push({ start: stmtStart, end: i + 1 });
      }
      stmtStart = i + 1;
    }
    i++;
  }

  if (spansToRemove.length === 0) return sql;
  let out = '';
  let cursor = 0;
  for (const span of spansToRemove) {
    out += sql.slice(cursor, span.start);
    cursor = span.end;
  }
  out += sql.slice(cursor);
  return out;
}

export function prepareMigrationSql(
  rawSql: string,
  runtimeRole: string,
  schedulerRole: string,
): string {
  let sql = stripTopLevelTransactionWrappers(rawSql);

  if (runtimeRole !== 'admin2_app_user') {
    sql = sql.replaceAll(/\badmin2_app_user\b/g, runtimeRole);
  }
  if (schedulerRole !== 'admin2_scheduler_worker') {
    sql = sql.replaceAll(/\badmin2_scheduler_worker\b/g, schedulerRole);
  }
  return sql;
}

function ensureMigrationTableSql(runtimeRole: string): string {
  return `
    CREATE TABLE IF NOT EXISTS "admin_core_schema_migrations" (
      "id" varchar(128) PRIMARY KEY,
      "schema_version" integer NOT NULL,
      "checksum" varchar(64) NOT NULL,
      "description" text,
      "applied_at" timestamptz DEFAULT now() NOT NULL
    );
    COMMENT ON TABLE "admin_core_schema_migrations" IS 'Tracks applied AIBase core database schema migrations and baseline versions';
    COMMENT ON COLUMN "admin_core_schema_migrations"."id" IS 'Stable migration identifier';
    COMMENT ON COLUMN "admin_core_schema_migrations"."schema_version" IS 'Monotonic core schema version number';
    COMMENT ON COLUMN "admin_core_schema_migrations"."checksum" IS 'SHA-256 checksum of the raw migration SQL';
    COMMENT ON COLUMN "admin_core_schema_migrations"."description" IS 'Human-readable migration summary';
    COMMENT ON COLUMN "admin_core_schema_migrations"."applied_at" IS 'Timestamp when the migration was recorded';
    REVOKE ALL ON "admin_core_schema_migrations" FROM PUBLIC;
    REVOKE ALL ON "admin_core_schema_migrations" FROM "${runtimeRole}";
  `;
}

async function verifySupportedBaselineStructure(client: pg.PoolClient): Promise<void> {
  const tblRes = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1)`,
    [[...REQUIRED_BASELINE_TABLES]],
  );
  const existingTables = new Set(tblRes.rows.map((r) => r.tablename));
  const missingTables = REQUIRED_BASELINE_TABLES.filter((t) => !existingTables.has(t));
  if (missingTables.length > 0) {
    throw new Error(
      `[CoreSchemaUpgrader] Unrecognized core schema baseline: missing required tables (${missingTables.join(', ')}). Manual inspection required.`,
    );
  }

  const fnRes = await client.query<{ sig: string }>(
    `SELECT p.oid::regprocedure::text AS sig
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('fn_admin2_is_context_authorized', 'fn_admin2_is_member_of_tenant', 'fn_admin2_is_session_active')`,
  );
  const sigs = new Set(fnRes.rows.map((r) => r.sig));
  for (const reqSig of [
    'fn_admin2_is_context_authorized()',
    'fn_admin2_is_member_of_tenant(character varying,character varying)',
    'fn_admin2_is_session_active(character varying)',
  ]) {
    if (!sigs.has(reqSig)) {
      throw new Error(
        `[CoreSchemaUpgrader] Unrecognized core schema baseline: missing required security function "${reqSig}".`,
      );
    }
  }
}

async function verifyV2Integrity(client: pg.PoolClient, runtimeRole: string): Promise<string[]> {
  const issues: string[] = [];
  for (const sig of REQUIRED_V2_FUNCTIONS) {
    const fnRes = await client.query<{ reg: string | null }>(
      `SELECT to_regprocedure($1)::text AS reg`,
      [`public.${sig}`],
    );
    if (!fnRes.rows[0]?.reg) {
      issues.push(`Missing security function "${sig}"`);
      continue;
    }
    const privRes = await client.query<{ ok: boolean }>(
      `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`,
      [runtimeRole, `public.${sig}`],
    );
    if (!privRes.rows[0]?.ok) {
      issues.push(`Runtime role "${runtimeRole}" lacks EXECUTE privilege on "${sig}"`);
    }
  }

  const polRes = await client.query<{ polname: string; expr: string; wcexpr: string | null }>(
    `SELECT polname, pg_get_expr(polqual, polrelid) AS expr, pg_get_expr(polwithcheck, polrelid) AS wcexpr
       FROM pg_policy
      WHERE polname = ANY($1)`,
    [[...REQUIRED_V2_POLICIES]],
  );
  const polMap = new Map(polRes.rows.map((r) => [r.polname, r]));
  for (const polName of REQUIRED_V2_POLICIES) {
    const row = polMap.get(polName);
    if (!row) {
      issues.push(`Missing RLS policy "${polName}"`);
      continue;
    }
    if (!String(row.expr || '').includes('fn_admin2_can_access_tenant')) {
      issues.push(`RLS policy "${polName}" USING clause does not reference fn_admin2_can_access_tenant`);
    }
    if (polName !== 'memberships_tenant_isolation' && !String(row.wcexpr || '').includes('fn_admin2_can_access_tenant')) {
      issues.push(`RLS policy "${polName}" WITH CHECK clause does not reference fn_admin2_can_access_tenant`);
    }
  }
  return issues;
}

async function detectToolVersion(binName: string): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout } = await execFileAsync(binName, ['--version'], { timeout: 3000 });
    return { available: true, version: stdout.trim().split('\n')[0] || null };
  } catch {
    return { available: false, version: null };
  }
}

export class CoreSchemaUpgrader {
  /**
   * Idempotently upgrade an existing core database to CORE_SCHEMA_VERSION under
   * an advisory transaction lock. Refuses to downgrade newer schemas.
   */
  static async upgradeIfNeeded(
    pool: pg.Pool,
    options: CoreUpgradeOptions = {},
  ): Promise<CoreUpgradeResult> {
    const runtimeRole = validateRoleIdent(
      options.runtimeRole || process.env.DB_APP_USER || 'admin2_app_user',
      'runtime',
    );
    const schedulerRole = validateRoleIdent(
      options.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker',
      'scheduler',
    );
    const lockTimeoutMs = Math.max(1000, Number(options.lockTimeoutMs ?? 15000));
    const statementTimeoutMs = Math.max(5000, Number(options.statementTimeoutMs ?? 120000));

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);
      await client.query('SELECT pg_advisory_xact_lock($1)', [CORE_UPGRADE_LOCK_KEY]);

      const coreCheck = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'admin_tenants'
         ) AS exists`,
      );
      if (!coreCheck.rows[0]?.exists) {
        throw new Error('[CoreSchemaUpgrader] Core table "admin_tenants" does not exist; run first-time setup first.');
      }

      await client.query(ensureMigrationTableSql(runtimeRole));

      const existingRes = await client.query<{
        id: string;
        schema_version: number;
        checksum: string;
      }>('SELECT id, schema_version, checksum FROM "admin_core_schema_migrations" ORDER BY schema_version ASC');

      const appliedMap = new Map<string, { schemaVersion: number; checksum: string }>();
      let maxInstalledVersion = 0;
      for (const row of existingRes.rows) {
        const ver = Number(row.schema_version);
        appliedMap.set(row.id, { schemaVersion: ver, checksum: row.checksum });
        if (ver > maxInstalledVersion) maxInstalledVersion = ver;
      }

      if (maxInstalledVersion > CORE_SCHEMA_VERSION) {
        throw new Error(
          `[CoreSchemaUpgrader] Database core schema version (v${maxInstalledVersion}) is newer than supported version (v${CORE_SCHEMA_VERSION}). Refusing to downgrade or start.`,
        );
      }

      let baselineDetected = false;
      if (appliedMap.size === 0) {
        baselineDetected = true;
        await verifySupportedBaselineStructure(client);
        const baseDef = CORE_MIGRATIONS[0];
        const baseSum = baselineChecksum(baseDef.id);
        await client.query(
          `INSERT INTO "admin_core_schema_migrations" (id, schema_version, checksum, description)
           VALUES ($1, $2, $3, $4)`,
          [baseDef.id, baseDef.schemaVersion, baseSum, 'Baseline verified from existing core schema'],
        );
        appliedMap.set(baseDef.id, { schemaVersion: baseDef.schemaVersion, checksum: baseSum });
        maxInstalledVersion = Math.max(maxInstalledVersion, baseDef.schemaVersion);
      }

      const previousVersion = maxInstalledVersion;
      const appliedMigrations: string[] = [];

      for (const def of CORE_MIGRATIONS) {
        const expectedChecksum = def.migrationFile
          ? loadMigrationSql(def.migrationFile).checksum
          : baselineChecksum(def.id);

        const existing = appliedMap.get(def.id);
        if (existing) {
          if (def.migrationFile && existing.checksum !== expectedChecksum) {
            throw new Error(
              `[CoreSchemaUpgrader] Checksum mismatch for migration "${def.id}" (db=${existing.checksum}, expected=${expectedChecksum}). Manual intervention required.`,
            );
          }
          continue;
        }

        if (def.migrationFile) {
          const { rawSql } = loadMigrationSql(def.migrationFile);
          const preparedSql = prepareMigrationSql(rawSql, runtimeRole, schedulerRole);
          await client.query(preparedSql);
        }

        await client.query(
          `INSERT INTO "admin_core_schema_migrations" (id, schema_version, checksum, description)
           VALUES ($1, $2, $3, $4)`,
          [def.id, def.schemaVersion, expectedChecksum, def.description],
        );
        appliedMigrations.push(def.id);
        maxInstalledVersion = Math.max(maxInstalledVersion, def.schemaVersion);
      }

      // Verify post-upgrade structural & privilege integrity
      const integrityIssues = await verifyV2Integrity(client, runtimeRole);
      if (integrityIssues.length > 0) {
        throw new Error(
          `[CoreSchemaUpgrader] Post-upgrade integrity verification failed: ${integrityIssues.join('; ')}`,
        );
      }

      await client.query('COMMIT');
      return {
        previousVersion,
        currentVersion: maxInstalledVersion,
        appliedMigrations,
        baselineDetected,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const msg = (err as Error)?.message || String(err);
      throw new Error(`[CoreSchemaUpgrader] Core schema upgrade failed and rolled back: ${msg}`);
    } finally {
      client.release();
    }
  }

  /**
   * Record all built-in core migrations as applied immediately after a fresh schema.sql install.
   */
  static async recordBaselineForFreshInstall(
    pool: pg.Pool,
    options: CoreUpgradeOptions = {},
  ): Promise<void> {
    const runtimeRole = validateRoleIdent(
      options.runtimeRole || process.env.DB_APP_USER || 'admin2_app_user',
      'runtime',
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [CORE_UPGRADE_LOCK_KEY]);
      await client.query(ensureMigrationTableSql(runtimeRole));
      for (const def of CORE_MIGRATIONS) {
        const checksum = def.migrationFile
          ? loadMigrationSql(def.migrationFile).checksum
          : baselineChecksum(def.id);
        await client.query(
          `INSERT INTO "admin_core_schema_migrations" (id, schema_version, checksum, description)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [def.id, def.schemaVersion, checksum, def.description],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Read-only preflight diagnostic for upgrade readiness (never executes DDL or writes).
   */
  static async inspectPreflight(
    pool: pg.Pool,
    options: CoreUpgradeOptions = {},
  ): Promise<UpgradePreflightReport> {
    const runtimeRole = (options.runtimeRole || process.env.DB_APP_USER || 'admin2_app_user').trim();
    const schedulerRole = (options.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker').trim();
    const warnings: string[] = [];
    const errors: string[] = [];

    const [pgDump, pgRestore] = await Promise.all([
      detectToolVersion('pg_dump'),
      detectToolVersion('pg_restore'),
    ]);
    if (!pgDump.available) warnings.push('pg_dump not found in PATH; database backup will be unavailable.');
    if (!pgRestore.available) warnings.push('pg_restore not found in PATH; database restore verification will be unavailable.');

    let diskFreeBytes: number | null = null;
    try {
      const stat = statfsSync(os.tmpdir());
      diskFreeBytes = Number(stat.bavail) * Number(stat.bsize);
    } catch {
      diskFreeBytes = null;
    }

    const client = await pool.connect();
    try {
      const verRes = await client.query<{ version: string }>('SELECT version()');
      const postgresVersion = verRes.rows[0]?.version || null;

      const roleRes = await client.query<{ rolname: string }>(
        'SELECT rolname FROM pg_roles WHERE rolname = ANY($1)',
        [[runtimeRole, schedulerRole]],
      );
      const roleSet = new Set(roleRes.rows.map((r) => r.rolname));
      const runtimeRoleExists = roleSet.has(runtimeRole);
      const schedulerRoleExists = roleSet.has(schedulerRole);
      if (!runtimeRoleExists) errors.push(`Runtime role "${runtimeRole}" does not exist.`);
      if (!schedulerRoleExists) errors.push(`Scheduler role "${schedulerRole}" does not exist.`);

      const tablesRes = await client.query<{ core_ready: boolean; mig_ready: boolean }>(
        `SELECT
           to_regclass('public.admin_tenants') IS NOT NULL AS core_ready,
           to_regclass('public.admin_core_schema_migrations') IS NOT NULL AS mig_ready`,
      );
      const coreTablesReady = Boolean(tablesRes.rows[0]?.core_ready);
      const migTableReady = Boolean(tablesRes.rows[0]?.mig_ready);

      let currentCoreVersion: number | null = null;
      let baselineDetected = false;
      const appliedMigrations: Array<{ id: string; schemaVersion: number; checksum: string; appliedAt: string }> = [];
      const pendingMigrations: string[] = [];

      if (!coreTablesReady) {
        errors.push('Core table "admin_tenants" is missing; complete first-time setup before upgrading.');
      } else if (migTableReady) {
        const rowsRes = await client.query<{
          id: string;
          schema_version: number;
          checksum: string;
          applied_at: Date;
        }>('SELECT id, schema_version, checksum, applied_at FROM "admin_core_schema_migrations" ORDER BY schema_version ASC');

        const appliedIds = new Set<string>();
        for (const r of rowsRes.rows) {
          const sv = Number(r.schema_version);
          appliedIds.add(r.id);
          appliedMigrations.push({
            id: r.id,
            schemaVersion: sv,
            checksum: r.checksum,
            appliedAt: new Date(r.applied_at).toISOString(),
          });
          currentCoreVersion = currentCoreVersion === null ? sv : Math.max(currentCoreVersion, sv);
        }
        if (currentCoreVersion !== null && currentCoreVersion > CORE_SCHEMA_VERSION) {
          errors.push(
            `Database core schema version (v${currentCoreVersion}) is newer than supported version (v${CORE_SCHEMA_VERSION}).`,
          );
        }
        for (const def of CORE_MIGRATIONS) {
          if (!appliedIds.has(def.id)) {
            pendingMigrations.push(def.id);
          } else if (def.migrationFile) {
            const expected = loadMigrationSql(def.migrationFile).checksum;
            const actual = appliedMigrations.find((m) => m.id === def.id)?.checksum;
            if (actual && actual !== expected) {
              errors.push(`Checksum mismatch for applied migration "${def.id}".`);
            }
          }
        }
        if (pendingMigrations.length === 0 && runtimeRoleExists) {
          const issues = await verifyV2Integrity(client, runtimeRole);
          for (const issue of issues) {
            errors.push(issue);
          }
        }
      } else {
        baselineDetected = true;
        try {
          await verifySupportedBaselineStructure(client);
          const v2Issues = runtimeRoleExists ? await verifyV2Integrity(client, runtimeRole) : ['runtimeRole missing'];
          currentCoreVersion = v2Issues.length === 0 ? 2 : 1;
          if (v2Issues.length > 0) {
            pendingMigrations.push(CORE_MIGRATIONS[1].id);
          }
        } catch (err) {
          errors.push((err as Error).message);
        }
      }

      let schedTableName: string | null = null;
      let schedVersion: number | null = null;
      const schedRegRes = await client.query<{ tbl: string | null }>(
        `SELECT COALESCE(to_regclass('public.admin_sch_schema')::text, to_regclass('public.pgsch_schema')::text) AS tbl`,
      );
      schedTableName = schedRegRes.rows[0]?.tbl || null;
      if (schedTableName) {
        const svRes = await client.query<{ version: number }>(
          `SELECT version FROM ${schedTableName} ORDER BY version DESC LIMIT 1`,
        );
        schedVersion = svRes.rows[0]?.version !== undefined ? Number(svRes.rows[0].version) : null;
        if (schedVersion !== null && schedVersion > SCHEDULER_SCHEMA_VERSION) {
          errors.push(
            `Scheduler schema version (v${schedVersion}) is newer than supported version (v${SCHEDULER_SCHEMA_VERSION}).`,
          );
        }
      }

      return {
        ok: errors.length === 0,
        checkedAt: new Date().toISOString(),
        postgresVersion,
        coreTablesReady,
        coreSchema: {
          currentVersion: currentCoreVersion,
          targetVersion: CORE_SCHEMA_VERSION,
          baselineDetected,
          appliedMigrations,
          pendingMigrations,
        },
        schedulerSchema: {
          tableName: schedTableName,
          currentVersion: schedVersion,
          targetVersion: SCHEDULER_SCHEMA_VERSION,
        },
        roles: {
          runtimeRole,
          runtimeRoleExists,
          schedulerRole,
          schedulerRoleExists,
        },
        clientTools: {
          pgDump,
          pgRestore,
        },
        diskFreeBytes,
        warnings,
        errors,
      };
    } finally {
      client.release();
    }
  }
}
