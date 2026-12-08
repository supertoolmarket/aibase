import pg from 'pg';
import { Logger } from '@nestjs/common';

export type PluginFunctionGrantTarget = 'runtime' | 'scheduler' | 'internal';

export interface PluginSchemaDefinition {
  pluginName: string;
  schemaSql: string;
  targetSchema?: string;
  tables?: string[];
  schedulerTables?: string[];
  tablePrivileges?: Record<string, ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]>;
  functionGrants?: Record<string, PluginFunctionGrantTarget[]>;
  postInstallSql?: string | ((roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) => string);
}

function stripSqlForTopLevelDdl(sql: string): string {
  let out = '';
  let i = 0;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      out += ' ';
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
      out += ' ';
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < len) {
        if (sql[i] === '\'' && sql[i + 1] === '\'') {
          i += 2;
        } else if (sql[i] === '\'') {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += ' ';
      continue;
    }
    if (ch === '$') {
      const m = /^\$([a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        i = endIdx >= 0 ? endIdx + tag.length : len;
        out += ' ';
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function stripSqlCommentsOnly(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

function assertIdempotentPluginDdl(pluginName: string, schemaSql: string): void {
  const topLevel = stripSqlForTopLevelDdl(schemaSql);
  const tableRe = /\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP(?:ORARY)?\s+)?(?:UNLOGGED\s+)?TABLE\s+(?!IF\s+NOT\s+EXISTS\b)(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?/gi;
  let m: RegExpExecArray | null;
  while ((m = tableRe.exec(topLevel)) !== null) {
    if (/\bTEMP(?:ORARY)?\b/i.test(m[0])) continue;
    throw new Error(
      `[PluginSchemaInstaller] 插件 "${pluginName}" DDL 非幂等：CREATE TABLE "${m[1]}" 缺少 IF NOT EXISTS`,
    );
  }
  const indexRe = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?!IF\s+NOT\s+EXISTS\b)(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?/gi;
  while ((m = indexRe.exec(topLevel)) !== null) {
    throw new Error(
      `[PluginSchemaInstaller] 插件 "${pluginName}" DDL 非幂等：CREATE INDEX "${m[1]}" 缺少 IF NOT EXISTS`,
    );
  }
}

function extractDeclaredFunctions(schemaSql: string): { names: string[]; signatures: Set<string> } {
  const cleaned = stripSqlCommentsOnly(schemaSql);
  const names = new Set<string>();
  const signatures = new Set<string>();
  const re = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const fnName = m[1].toLowerCase();
    names.add(fnName);
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < cleaned.length && depth > 0) {
      if (cleaned[i] === '(') depth++;
      else if (cleaned[i] === ')') depth--;
      i++;
    }
    const rawParams = cleaned.slice(start, Math.max(start, i - 1));
    signatures.add(normalizePgFunctionKey(fnName, rawParams));
  }
  return { names: Array.from(names), signatures };
}

function normalizePgSingleArgType(rawArg: string): string {
  let s = rawArg.trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/\s+default\s+[\s\S]*$/i, '').trim();
  s = s.replace(/^(?:in|out|inout|variadic)\s+/i, '').trim();
  s = s.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();

  const multiWordTypes = [
    'character varying',
    'timestamp with time zone',
    'timestamp without time zone',
    'time with time zone',
    'time without time zone',
    'double precision',
  ];
  for (const mt of multiWordTypes) {
    if (s === mt || s.endsWith(` ${mt}`)) {
      return mt;
    }
  }
  const tokens = s.split(' ').filter(Boolean);
  const last = tokens.pop()!;
  const aliasMap: Record<string, string> = {
    varchar: 'character varying',
    int: 'integer',
    int4: 'integer',
    int8: 'bigint',
    int2: 'smallint',
    bool: 'boolean',
    timestamptz: 'timestamp with time zone',
    float8: 'double precision',
    float4: 'real',
  };
  return aliasMap[last] ?? last;
}

function normalizePgFunctionKey(nameOrSig: string, identityArgs?: string): string {
  if (identityArgs !== undefined) {
    const args = identityArgs
      .split(',')
      .map((a) => normalizePgSingleArgType(a))
      .filter(Boolean)
      .join(',');
    return `${nameOrSig.trim().toLowerCase()}(${args})`;
  }
  const trimmed = nameOrSig.trim();
  const parenIdx = trimmed.indexOf('(');
  if (parenIdx < 0) {
    return trimmed.toLowerCase();
  }
  const fnName = trimmed.slice(0, parenIdx).trim().toLowerCase().replace(/^["\w]+\./, '').replace(/["']/g, '');
  const inner = trimmed.slice(parenIdx + 1, trimmed.lastIndexOf(')'));
  const args = inner
    .split(',')
    .map((a) => normalizePgSingleArgType(a))
    .filter(Boolean)
    .join(',');
  return `${fnName}(${args})`;
}

export class PluginSchemaInstaller {
  private static readonly logger = new Logger(PluginSchemaInstaller.name);
  static readonly #pluginTableWhitelist = new Map<string, Set<string>>();

  public static getPluginTables(pluginName: string): ReadonlySet<string> {
    return new Set(this.#pluginTableWhitelist.get(pluginName) || []);
  }

  public static clearRegistry(): void {
    this.#pluginTableWhitelist.clear();
  }

  public static async installPluginSchema(
    clientOrPool: pg.Pool | pg.PoolClient,
    def: PluginSchemaDefinition,
    options: {
      ownerRole?: string;
      runtimeRole?: string;
      schedulerRole?: string;
    } = {},
  ): Promise<{ installedTables: string[] }> {
    const ownerRole =
      options.ownerRole ||
      process.env.DB_OWNER_USER ||
      process.env.DB_ADMIN_USER ||
      process.env.DB_USER ||
      'admin_owner';
    const runtimeRole = options.runtimeRole || process.env.DB_APP_USER || process.env.DB_RUNTIME_USER || 'admin2_app_user';
    const schedulerRole = options.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
    const targetSchema = def.targetSchema || 'public';

    const client = 'connect' in clientOrPool && typeof clientOrPool.connect === 'function'
      ? await (clientOrPool as pg.Pool).connect()
      : (clientOrPool as pg.PoolClient);

    const isDedicatedClient = 'connect' in clientOrPool && typeof clientOrPool.connect === 'function';

    try {
      await client.query('BEGIN');

      if (targetSchema !== 'public') {
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${targetSchema}" AUTHORIZATION "${ownerRole}";`);
        await client.query(`GRANT USAGE ON SCHEMA "${targetSchema}" TO "${runtimeRole}";`);
        await client.query(`REVOKE CREATE ON SCHEMA "${targetSchema}" FROM "${runtimeRole}";`);
      }

      await client.query(`SET LOCAL search_path = "${targetSchema}";`);

      if (def.schemaSql && def.schemaSql.trim()) {
        assertIdempotentPluginDdl(def.pluginName, def.schemaSql);
        await client.query(def.schemaSql);
      }

      let tablesToProcess: string[] = def.tables || [];
      if (tablesToProcess.length === 0) {
        const tableMatches = [...def.schemaSql.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:["\w]+\.)?["']?(\w+)["']?/gi)];
        tablesToProcess = tableMatches.map((m) => m[1]);
      }

      const registeredTables = new Set<string>();

      for (const rawTable of tablesToProcess) {
        const tableName = rawTable.replace(/["']/g, '');
        const isSchedulerTable =
          Boolean(def.schedulerTables && def.schedulerTables.includes(tableName)) ||
          tableName.includes('_sch_') ||
          tableName === 'bpm_job_ref';
        registeredTables.add(`${targetSchema}.${tableName}`);

        await client.query(`ALTER TABLE "${targetSchema}"."${tableName}" OWNER TO "${ownerRole}";`);

        const colRes = await client.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'tenant_id'`,
          [targetSchema, tableName],
        );
        if (colRes.rowCount && colRes.rowCount > 0) {
          await client.query(`ALTER TABLE "${targetSchema}"."${tableName}" ENABLE ROW LEVEL SECURITY;`);
          const restrictivePolicyName = `policy_${tableName}_tenant_isolation`;
          const defaultPermissivePolicyName = `policy_${tableName}_permissive_default`;

          const statusColRes = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'status'`,
            [targetSchema, tableName],
          );
          const hasStatusCol = Boolean(statusColRes.rowCount && statusColRes.rowCount > 0);

          const lockTokenColRes = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = 'lock_token'`,
            [targetSchema, tableName],
          );
          const hasLockTokenCol = Boolean(lockTokenColRes.rowCount && lockTokenColRes.rowCount > 0);

          const schedulerPolicyName = `policy_${tableName}_scheduler_worker`;

          const permCheck = await client.query(
            `SELECT policyname, roles FROM pg_policies
             WHERE schemaname = $1 AND tablename = $2 AND permissive = 'PERMISSIVE'
               AND policyname NOT IN ($3, $4)`,
            [targetSchema, tableName, defaultPermissivePolicyName, schedulerPolicyName],
          );

          const hasCustomAppPermissive = permCheck.rows.some((row: any) => {
            const roles = row.roles || [];
            return roles.includes(runtimeRole) || roles.includes('public') || roles.length === 0;
          });

          if (!hasCustomAppPermissive) {
            await client.query(`DROP POLICY IF EXISTS "${defaultPermissivePolicyName}" ON "${targetSchema}"."${tableName}";`);
            await client.query(
              `CREATE POLICY "${defaultPermissivePolicyName}" ON "${targetSchema}"."${tableName}"
               FOR ALL
               TO "${runtimeRole}"
               USING (
                 tenant_id = current_setting('app.current_tenant_id', true)
               )
               WITH CHECK (
                 tenant_id = current_setting('app.current_tenant_id', true)
               );`,
            );
          } else {
            await client.query(`DROP POLICY IF EXISTS "${defaultPermissivePolicyName}" ON "${targetSchema}"."${tableName}";`);
          }

          await client.query(`DROP POLICY IF EXISTS "${restrictivePolicyName}" ON "${targetSchema}"."${tableName}";`);
          if (isSchedulerTable && hasStatusCol && hasLockTokenCol) {
            const match = tableName.match(/^([a-z0-9_]+_sch_)/);
            const tablePrefix = match ? match[1] : 'admin_sch_';
            const isSysWorkerCond = `COALESCE(current_setting('app.current_account_id', true), '') LIKE 'sys:%'`;
            const isAuthorizedJobCond = `public.fn_admin2_is_job_tx_authorized('${tablePrefix}', id, tenant_id)`;
            const writeConstraint = `(${isSysWorkerCond} OR ${isAuthorizedJobCond} OR (status = 'READY' AND lock_token IS NULL AND lock_owner IS NULL))`;
            const readConstraint = `(${isSysWorkerCond} OR ${isAuthorizedJobCond} OR ((status <> 'LOCKED' OR status IS NULL) AND lock_token IS NULL AND lock_owner IS NULL))`;

            await client.query(
              `CREATE POLICY "${restrictivePolicyName}" ON "${targetSchema}"."${tableName}"
               AS RESTRICTIVE
               FOR ALL
               TO "${runtimeRole}"
               USING (
                 public.fn_admin2_is_context_authorized()
                 AND current_setting('app.current_tenant_id', true) IS NOT NULL
                 AND current_setting('app.current_tenant_id', true) <> ''
                 AND tenant_id = current_setting('app.current_tenant_id', true)
                 AND ${readConstraint}
               )
               WITH CHECK (
                 public.fn_admin2_is_context_authorized()
                 AND current_setting('app.current_tenant_id', true) IS NOT NULL
                 AND current_setting('app.current_tenant_id', true) <> ''
                 AND tenant_id = current_setting('app.current_tenant_id', true)
                 AND ${writeConstraint}
               );`,
            );

          } else {
            await client.query(
              `CREATE POLICY "${restrictivePolicyName}" ON "${targetSchema}"."${tableName}"
               AS RESTRICTIVE
               FOR ALL
               TO "${runtimeRole}"
               USING (
                 public.fn_admin2_is_context_authorized()
                 AND current_setting('app.current_tenant_id', true) IS NOT NULL
                 AND current_setting('app.current_tenant_id', true) <> ''
                 AND tenant_id = current_setting('app.current_tenant_id', true)
               )
               WITH CHECK (
                 public.fn_admin2_is_context_authorized()
                 AND current_setting('app.current_tenant_id', true) IS NOT NULL
                 AND current_setting('app.current_tenant_id', true) <> ''
                 AND tenant_id = current_setting('app.current_tenant_id', true)
               );`,
            );
          }

          if (schedulerRole && schedulerRole !== runtimeRole) {
            await client.query(`DROP POLICY IF EXISTS "${schedulerPolicyName}" ON "${targetSchema}"."${tableName}";`);
            if (isSchedulerTable) {
              await client.query(
                `CREATE POLICY "${schedulerPolicyName}" ON "${targetSchema}"."${tableName}"
                 FOR ALL
                 TO "${schedulerRole}"
                 USING (true)
                 WITH CHECK (true);`,
              );
            }
          }
        } else {
          await client.query(`ALTER TABLE "${targetSchema}"."${tableName}" DISABLE ROW LEVEL SECURITY;`);
        }

        await client.query(`REVOKE ALL ON TABLE "${targetSchema}"."${tableName}" FROM "${runtimeRole}";`);
        if (schedulerRole && schedulerRole !== runtimeRole) {
          await client.query(`REVOKE ALL ON TABLE "${targetSchema}"."${tableName}" FROM "${schedulerRole}";`);
        }
        const privileges = def.tablePrivileges?.[tableName] ?? ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
        if (privileges.length > 0) {
          await client.query(`GRANT ${privileges.join(', ')} ON TABLE "${targetSchema}"."${tableName}" TO "${runtimeRole}";`);
        }

        if (schedulerRole && schedulerRole !== runtimeRole) {
          if (isSchedulerTable) {
            await client.query(`GRANT ${privileges.join(', ')} ON TABLE "${targetSchema}"."${tableName}" TO "${schedulerRole}";`);
          }
        }

        try {
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_is_context_authorized() TO "${runtimeRole}";`);
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_is_session_active(VARCHAR) TO "${runtimeRole}";`);
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_verify_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${runtimeRole}";`);
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_set_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${runtimeRole}";`);
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_ensure_system_session(VARCHAR, VARCHAR, BIGINT, VARCHAR) TO "${runtimeRole}";`);
          if (schedulerRole && schedulerRole !== runtimeRole) {
            await client.query(`REVOKE ALL ON FUNCTION public.fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM "${runtimeRole}";`);
            await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${schedulerRole}";`);
            await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_is_context_authorized() TO "${schedulerRole}";`);
          } else {
            await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${runtimeRole}";`);
          }
        } catch {
          // ignore if functions not present yet in target database
        }

        try {
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${runtimeRole}";`);
          await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) TO "${runtimeRole}";`);
          if (schedulerRole && schedulerRole !== runtimeRole) {
            await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO "${schedulerRole}";`);
            await client.query(`GRANT EXECUTE ON FUNCTION public.fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) TO "${schedulerRole}";`);
          }
        } catch {
          // ignore if functions not present yet
        }

        const seqRes = await client.query(
          `SELECT s.relname AS sequence_name
           FROM pg_class s
           JOIN pg_depend d ON d.objid = s.oid
           JOIN pg_class t ON t.oid = d.refobjid
           JOIN pg_namespace n ON n.oid = s.relnamespace
           WHERE s.relkind = 'S'
             AND n.nspname = $1
             AND t.relname = $2;`,
          [targetSchema, tableName],
        );
        for (const row of seqRes.rows) {
          await client.query(`GRANT USAGE, SELECT ON SEQUENCE "${targetSchema}"."${row.sequence_name}" TO "${runtimeRole}";`);
          if (schedulerRole && schedulerRole !== runtimeRole && isSchedulerTable) {
            await client.query(`GRANT USAGE, SELECT ON SEQUENCE "${targetSchema}"."${row.sequence_name}" TO "${schedulerRole}";`);
          }
        }
      }

      const declaredFns = def.schemaSql ? extractDeclaredFunctions(def.schemaSql) : { names: [], signatures: new Set<string>() };
      if (declaredFns.names.length > 0) {
        const normalizedGrants = new Map<string, PluginFunctionGrantTarget[]>();
        if (def.functionGrants) {
          for (const [key, targets] of Object.entries(def.functionGrants)) {
            normalizedGrants.set(normalizePgFunctionKey(key), targets);
          }
        }

        const procRes = await client.query(
          `SELECT p.proname,
                  pg_get_function_identity_arguments(p.oid) AS identity_args,
                  (p.prorettype = 'trigger'::regtype) AS is_trigger
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = $1
             AND p.prokind = 'f'
             AND lower(p.proname) = ANY($2::text[])`,
          [targetSchema, declaredFns.names],
        );

        const overloadCountByName = new Map<string, number>();
        for (const sig of declaredFns.signatures) {
          const base = sig.slice(0, sig.indexOf('('));
          overloadCountByName.set(base, (overloadCountByName.get(base) || 0) + 1);
        }

        for (const row of procRes.rows) {
          const proname = String(row.proname);
          const identityArgs = String(row.identity_args || '');
          const normSig = normalizePgFunctionKey(proname, identityArgs);
          if (!declaredFns.signatures.has(normSig)) {
            continue;
          }

          const qualifiedSig = `"${targetSchema}"."${proname}"(${identityArgs})`;
          await client.query(`ALTER FUNCTION ${qualifiedSig} OWNER TO "${ownerRole}";`);
          await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM PUBLIC;`);

          if (row.is_trigger) {
            await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM "${runtimeRole}";`);
            if (schedulerRole && schedulerRole !== runtimeRole) {
              await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM "${schedulerRole}";`);
            }
            continue;
          }

          const targets =
            normalizedGrants.get(normSig) ??
            (overloadCountByName.get(proname.toLowerCase()) === 1
              ? normalizedGrants.get(proname.toLowerCase())
              : undefined);

          if (!targets) {
            throw new Error(
              `[PluginSchemaInstaller] 插件 "${def.pluginName}" 声明了数据库函数 "${proname}(${identityArgs})"，` +
                `但未在 functionGrants 中声明权限归属（'runtime' | 'scheduler' | 'internal'）。请在插件定义中补充 functionGrants。`,
            );
          }

          await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM "${runtimeRole}";`);
          if (schedulerRole && schedulerRole !== runtimeRole) {
            await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM "${schedulerRole}";`);
          }
          if (targets.includes('runtime')) {
            await client.query(`GRANT EXECUTE ON FUNCTION ${qualifiedSig} TO "${runtimeRole}";`);
          }
          if (targets.includes('scheduler') && schedulerRole) {
            await client.query(`GRANT EXECUTE ON FUNCTION ${qualifiedSig} TO "${schedulerRole}";`);
          }
        }
      }

      if (def.postInstallSql) {
        const postSql = typeof def.postInstallSql === 'function'
          ? def.postInstallSql({ runtimeRole, schedulerRole, ownerRole })
          : def.postInstallSql;
        if (postSql && postSql.trim()) {
          await client.query(postSql);
        }
      }

      await client.query('COMMIT');

      const set = PluginSchemaInstaller.#pluginTableWhitelist.get(def.pluginName) || new Set<string>();
      for (const t of registeredTables) {
        set.add(t);
      }
      PluginSchemaInstaller.#pluginTableWhitelist.set(def.pluginName, set);

      return { installedTables: Array.from(registeredTables) };
    } catch (err) {
      await client.query('ROLLBACK');
      this.logger.error(`[PluginSchemaInstaller] Failed to install schema for ${def.pluginName}:`, err);
      throw err;
    } finally {
      if (isDedicatedClient) {
        (client as pg.PoolClient).release();
      }
    }
  }
}
