import pg from 'pg';
import { Logger } from '@nestjs/common';

export type PluginFunctionGrantTarget = 'runtime' | 'scheduler' | 'internal';

export interface PluginSchemaDefinition {
  pluginName: string;
  schemaSql: string;
  targetSchema?: string;
  tables?: string[];
  /** 插件自有的调度关联表清单（授予调度 worker 账号受控访问与 RLS 通道） */
  schedulerTables?: string[];
  /** 逐表细粒度权限配置（未指定则默认 SELECT, INSERT, UPDATE, DELETE） */
  tablePrivileges?: Record<string, ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]>;
  /**
   * 声明式数据库函数权限映射（安装器自动执行属主收归、REVOKE PUBLIC 与角色赋权）：
   * - key 为函数签名（如 'fn_xxx(text, integer)'）或唯一函数名（'fn_xxx'）；
   * - value 为授权目标数组：'runtime' | 'scheduler' | 'internal'。
   * 若 schemaSql 声明了非触发器函数但未在此登记，安装器将 Fail-Fast 报错拦截。
   */
  functionGrants?: Record<string, PluginFunctionGrantTarget[]>;
  /** 安装事务提交前执行的后置特权语句（例如显式 REVOKE 或专用角色授权，支持动态入参） */
  postInstallSql?: string | ((roles: { runtimeRole: string; schedulerRole: string; ownerRole: string }) => string);
}

/** 剥离 SQL 注释与字面量（可选剥离 $tag$...$tag$ 函数体），用于安全校验顶层 DDL 幂等性 */
function stripSqlForTopLevelDdl(sql: string): string {
  let out = '';
  let i = 0;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];
    // -- 单行注释
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    // /* 块注释 */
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
    // '...' 单引号字符串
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
    // $tag$...$tag$ Dollar-quoted 块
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

/** 仅剥离 SQL 注释（保留 DO $$ 内部可能嵌套的 CREATE FUNCTION） */
function stripSqlCommentsOnly(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** 校验插件顶层 CREATE TABLE / CREATE INDEX 必须具备 IF NOT EXISTS 幂等性 */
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

/** 提取插件 schemaSql 中通过 CREATE [OR REPLACE] FUNCTION 声明的精确函数签名与名称集合 */
function extractDeclaredFunctions(schemaSql: string): { names: string[]; signatures: Set<string> } {
  const cleaned = stripSqlCommentsOnly(schemaSql);
  const names = new Set<string>();
  const signatures = new Set<string>();
  const re = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const fnName = m[1].toLowerCase();
    names.add(fnName);
    // 平衡括号扫描参数列表（兼容 VARCHAR(64) 等带括号类型修饰符）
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

/** 标准化单个 PostgreSQL 函数参数类型（剥离参数名/模式/长度修饰符并统一类型别名） */
function normalizePgSingleArgType(rawArg: string): string {
  let s = rawArg.trim().toLowerCase();
  if (!s) return '';
  // 去掉 DEFAULT ...
  s = s.replace(/\s+default\s+[\s\S]*$/i, '').trim();
  // 去掉参数模式 IN / OUT / INOUT / VARIADIC
  s = s.replace(/^(?:in|out|inout|variadic)\s+/i, '').trim();
  // 去掉括号长度修饰符如 varchar(64)
  s = s.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();

  // 如果带有参数名（如 "p_tenant_id character varying"），从后往前匹配已知多词/单词类型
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

/** 将 'fn_foo(TEXT, VARCHAR)' 或 pg_get_function_identity_arguments 输出标准化为 'fn_foo(text,character varying)' */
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
  /** 插件已注册私有表白名单（精确 Set<tableName>） */
  static readonly #pluginTableWhitelist = new Map<string, Set<string>>();

  /**
   * 获取插件已注册的私有表白名单（返回不可变快照，格式严格为 schema.tableName）
   */
  public static getPluginTables(pluginName: string): ReadonlySet<string> {
    return new Set(this.#pluginTableWhitelist.get(pluginName) || []);
  }

  /**
   * 清理表白名单（测试复位）
   */
  public static clearRegistry(): void {
    this.#pluginTableWhitelist.clear();
  }

  /**
   * 执行特权安装流程（使用特权账号/连接池执行）
   */
  public static async installPluginSchema(
    clientOrPool: pg.Pool | pg.PoolClient,
    def: PluginSchemaDefinition,
    options: {
      ownerRole?: string;
      runtimeRole?: string;
      schedulerRole?: string;
    } = {},
  ): Promise<{ installedTables: string[] }> {
    const ownerRole = options.ownerRole || process.env.DB_OWNER_USER || 'admin_owner';
    const runtimeRole = options.runtimeRole || process.env.DB_APP_USER || process.env.DB_RUNTIME_USER || 'admin2_app_user';
    const schedulerRole = options.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
    const targetSchema = def.targetSchema || 'public';

    const client = 'connect' in clientOrPool && typeof clientOrPool.connect === 'function'
      ? await (clientOrPool as pg.Pool).connect()
      : (clientOrPool as pg.PoolClient);

    const isDedicatedClient = 'connect' in clientOrPool && typeof clientOrPool.connect === 'function';

    try {
      await client.query('BEGIN');

      // 1. 若为自定义 Schema，特权账号按需创建并授予 USAGE 给受限运行账号（绝不授予 CREATE）
      if (targetSchema !== 'public') {
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${targetSchema}" AUTHORIZATION "${ownerRole}";`);
        await client.query(`GRANT USAGE ON SCHEMA "${targetSchema}" TO "${runtimeRole}";`);
        // 确保没有 CREATE 权限
        await client.query(`REVOKE CREATE ON SCHEMA "${targetSchema}" FROM "${runtimeRole}";`);
      }

      // 2. 严格绑定 search_path，杜绝 fallback 污染 public
      await client.query(`SET LOCAL search_path = "${targetSchema}";`);

      // 3. 幂等性校验并执行插件私有 DDL
      if (def.schemaSql && def.schemaSql.trim()) {
        assertIdempotentPluginDdl(def.pluginName, def.schemaSql);
        await client.query(def.schemaSql);
      }

      // 4. 解析或提取该插件所创建的表
      let tablesToProcess: string[] = def.tables || [];
      if (tablesToProcess.length === 0) {
        // 从当前 targetSchema 中查询出可能属于插件的表，或由 CREATE (UNLOGGED) TABLE 语句正则提取
        const tableMatches = [...def.schemaSql.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:["\w]+\.)?["']?(\w+)["']?/gi)];
        tablesToProcess = tableMatches.map((m) => m[1]);
      }

      // 5. 对每个创建的表强制配置：RLS、属主收归特权账号、授权表与序列权限
      const registeredTables = new Set<string>();

      for (const rawTable of tablesToProcess) {
        const tableName = rawTable.replace(/["']/g, '');
        const isSchedulerTable =
          Boolean(def.schedulerTables && def.schedulerTables.includes(tableName)) ||
          tableName.includes('_sch_') ||
          tableName === 'bpm_job_ref';
        registeredTables.add(`${targetSchema}.${tableName}`);

        // 5.1 属主收归特权账号
        await client.query(`ALTER TABLE "${targetSchema}"."${tableName}" OWNER TO "${ownerRole}";`);

        // 5.2 检查是否存在 tenant_id 字段，若存在则开启 RLS 并创建严格隔离策略；无 tenant_id 则关闭 RLS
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

          // 检查该表是否已有插件自身 DDL 显式声明的且适用于业务角色的 PERMISSIVE 策略
          // 严格排除：
          // 1. 安装器默认许可策略 (${defaultPermissivePolicyName})
          // 2. 调度执行 Worker 专用策略 (${schedulerPolicyName}，该策略仅 TO schedulerRole，绝不能算作业务角色的许可策略)
          const permCheck = await client.query(
            `SELECT policyname, roles FROM pg_policies
             WHERE schemaname = $1 AND tablename = $2 AND permissive = 'PERMISSIVE'
               AND policyname NOT IN ($3, $4)`,
            [targetSchema, tableName, defaultPermissivePolicyName, schedulerPolicyName],
          );

          // 确认已有策略中确实存在覆盖 runtimeRole 或 public 的自定义许可策略
          const hasCustomAppPermissive = permCheck.rows.some((row: any) => {
            const roles = row.roles || [];
            return roles.includes(runtimeRole) || roles.includes('public') || roles.length === 0;
          });

          // 仅在插件未显式声明任何自定义许可策略时，才创建基于受信租户的基础许可策略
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

          // 核心限制策略（AS RESTRICTIVE 强制要求内核签名授权有效且租户严格一致，与所有许可策略做 AND 运算）
          await client.query(`DROP POLICY IF EXISTS "${restrictivePolicyName}" ON "${targetSchema}"."${tableName}";`);
          if (isSchedulerTable && hasStatusCol && hasLockTokenCol) {
            // 调度队列表业务运行账号防护：
            // 1. 严格限定只能在已授权租户上下文下操作自己租户的数据；
            // 2. 普通业务账号 (非系统 Worker 上下文) 写入与修改严格限定 status='READY' 且 lock_token/lock_owner 必须为空，杜绝伪造 LOCKED 状态或构造执行令牌；
            // 3. 普通业务账号读取约束同样严格限定 status <> 'LOCKED' 且 lock_token/lock_owner 必须为空，彻底阻断同租户普通主体窥探/窃取正在执行的作业锁凭据；
            // 4. 持有合法 Worker Capability 的受控系统执行上下文 (app.current_account_id 满足 sys: 前缀且通过 HMAC 验签) 允许在同一受控事务内终局流转 LOCKED 状态 (完成、重排、延后、移入死信)。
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

          // 若存在专用调度执行角色，仅对调度专属表授予跨租户任务管理与状态查询专属通道策略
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
          // 对无 tenant_id 的全局/配置表，确保不开启 RLS，避免缺少 policy 导致运行时账号无权访问
          await client.query(`ALTER TABLE "${targetSchema}"."${tableName}" DISABLE ROW LEVEL SECURITY;`);
        }

        // 5.4 精确赋权受限运行账号与专用调度角色（支持 tablePrivileges 细粒度定制）
        await client.query(`REVOKE ALL ON TABLE "${targetSchema}"."${tableName}" FROM "${runtimeRole}";`);
        if (schedulerRole && schedulerRole !== runtimeRole) {
          await client.query(`REVOKE ALL ON TABLE "${targetSchema}"."${tableName}" FROM "${schedulerRole}";`);
        }
        const privileges = def.tablePrivileges?.[tableName] ?? ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
        if (privileges.length > 0) {
          await client.query(`GRANT ${privileges.join(', ')} ON TABLE "${targetSchema}"."${tableName}" TO "${runtimeRole}";`);
        }

        // 调度角色仅被授予调度队列表（isSchedulerTable）的 DML 权限，严禁越权访问业务表
        if (schedulerRole && schedulerRole !== runtimeRole) {
          if (isSchedulerTable) {
            await client.query(`GRANT ${privileges.join(', ')} ON TABLE "${targetSchema}"."${tableName}" TO "${schedulerRole}";`);
          }
        }

        // 赋权受限运行账号执行 RLS 认证与上下文相关核心函数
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

        // 5.5 精确赋权该表实际从属的专属序列（最小权限原则：仅 USAGE, SELECT，移除 UPDATE）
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

      // 5.55 声明式数据库函数属主收归与最小权限自动授权（Fail-Fast 拦截漏声明函数）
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

        // 统计本插件内各函数名声明的重载数量，唯一重载时允许在 functionGrants 中写裸函数名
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

          // 属主统一收归特权账号，并强制剥离 PUBLIC 默认执行权
          const qualifiedSig = `"${targetSchema}"."${proname}"(${identityArgs})`;
          await client.query(`ALTER FUNCTION ${qualifiedSig} OWNER TO "${ownerRole}";`);
          await client.query(`REVOKE ALL ON FUNCTION ${qualifiedSig} FROM PUBLIC;`);

          // 触发器函数仅由数据库触发器内部调用，不向业务/调度角色开放直接 EXECUTE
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

          // 先收紧旧权再按声明精确赋权，确保增减权限完全幂等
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

      // 5.6 执行插件后置特权语句（例如专用作业角色授权、显式安全收紧等，支持动态角色入参）
      if (def.postInstallSql) {
        const postSql = typeof def.postInstallSql === 'function'
          ? def.postInstallSql({ runtimeRole, schedulerRole, ownerRole })
          : def.postInstallSql;
        if (postSql && postSql.trim()) {
          await client.query(postSql);
        }
      }

      await client.query('COMMIT');

      // 登记进白名单（严格仅收录安装流程产出的 targetSchema.tableName 格式）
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
