import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, timingSafeEqual } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@supertoolmarket/admin-common';
import { resolveRestrictedPoolConfig } from './db-pool-config.js';
import * as schema from './schema.js';
import { getCurrentSecurityContext, getInternalContextSecret, runWithSecurityContext, signContext } from './internal-security-context.js';

export interface SecurityContextOptions {
  tenantId?: string | null;
}

export interface WorkerCapability {
  workerId: string;
  tenantId: string;
  signature?: string;
  expiresAt?: Date | number;
  metadata?: Record<string, unknown>;
}

interface ActiveSecurityTransactionRecord {
  readonly safeClient: any;
  readonly rawClient: pg.PoolClient;
  readonly tenantId: string;
  readonly accountId: string;
  readonly sessionId: string;
  isActive: boolean;
}

export function issueWorkerCapability(
  workerId: string,
  tenantId: string,
  options?: { ttlMs?: number; metadata?: Record<string, unknown> },
): WorkerCapability {
  const secret = getInternalContextSecret();
  if (!secret) {
    throw new Error('Kernel internal context secret not initialized');
  }
  const expSec = Math.floor((Date.now() + (options?.ttlMs ?? 300000)) / 1000);
  const expiresAt = new Date(expSec * 1000);
  const payload = `worker::${workerId}::${tenantId}::${expSec}::${secret}`;
  const signature = createHash('md5').update(payload).digest('hex');
  return {
    workerId,
    tenantId,
    signature,
    expiresAt,
    metadata: options?.metadata,
  };
}

export function verifyWorkerCapability(
  capability: WorkerCapability,
  targetTenantId: string,
): boolean {
  if (!capability || !capability.workerId || !capability.tenantId || !capability.signature) {
    return false;
  }
  if (capability.tenantId !== targetTenantId) {
    return false;
  }
  const expMs = typeof capability.expiresAt === 'number' ? capability.expiresAt : capability.expiresAt?.getTime();
  if (!expMs || expMs <= Date.now()) {
    return false;
  }
  const expSec = Math.floor(expMs / 1000);
  const secret = getInternalContextSecret();
  if (!secret) return false;
  const payload = `worker::${capability.workerId}::${capability.tenantId}::${expSec}::${secret}`;
  const expected = createHash('md5').update(payload).digest('hex');
  try {
    return timingSafeEqual(Buffer.from(capability.signature, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

const BLOCKED_PROPS = new Set([
  '$client',
  'client',
  '_client',
  'session',
  'dialect',
  '_',
  'queryConfig',
  'rawQueryConfig',
]);

export interface SqlToken {
  type: 'WORD' | 'IDENTIFIER' | 'STRING' | 'SEMI' | 'LPAREN' | 'RPAREN' | 'OTHER';
  value: string;
  raw?: string;
}

export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  const len = sql.length;

  function skipWhitespaceAndComments(): void {
    while (i < len) {
      const ch = sql[i];
      const next = sql[i + 1];

      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      if (ch === '-' && next === '-') {
        i += 2;
        while (i < len && sql[i] !== '\n' && sql[i] !== '\r') i++;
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

      break;
    }
  }

  function decodeUnicodeEscape(raw: string, esc: string): string {
    if (esc.length !== 1 || /[\da-fA-F+"]/.test(esc) || /\s/.test(esc)) {
      throw new BusinessException('FORBIDDEN', '无效的 PostgreSQL UESCAPE 转义定义');
    }
    const escapedEsc = esc.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    const dblEsc = new RegExp(escapedEsc + escapedEsc, 'g');
    const u6Regex = new RegExp(escapedEsc + '\\+([0-9a-fA-F]{6})', 'g');
    const u4Regex = new RegExp(escapedEsc + '([0-9a-fA-F]{4})', 'g');

    return raw
      .replace(u6Regex, (_, hex) => {
        const cp = parseInt(hex, 16);
        if (cp > 0x10ffff) return _;
        return String.fromCodePoint(cp);
      })
      .replace(u4Regex, (_, hex) => {
        const cp = parseInt(hex, 16);
        return String.fromCodePoint(cp);
      })
      .replace(dblEsc, esc);
  }

  while (i < len) {
    skipWhitespaceAndComments();
    if (i >= len) break;

    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === ';') {
      tokens.push({ type: 'SEMI', value: ';' });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')' });
      i++;
      continue;
    }

    if ((ch === 'u' || ch === 'U') && next === '&' && sql[i + 2] === '"') {
      i += 3;
      let raw = '';
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            raw += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          raw += sql[i];
          i++;
        }
      }
      let esc = '\\';
      const savedI = i;
      skipWhitespaceAndComments();
      if (sql.slice(i, i + 7).toUpperCase() === 'UESCAPE') {
        i += 7;
        skipWhitespaceAndComments();
        if (sql[i] === "'") {
          i++;
          let escChar = '';
          while (i < len && sql[i] !== "'") {
            escChar += sql[i];
            i++;
          }
          if (sql[i] === "'") i++;
          if (escChar.length === 1) {
            esc = escChar;
          }
        }
      } else {
        i = savedI;
      }
      const decoded = decodeUnicodeEscape(raw, esc);
      tokens.push({ type: 'IDENTIFIER', value: decoded, raw });
      continue;
    }

    if ((ch === 'u' || ch === 'U') && next === '&' && sql[i + 2] === "'") {
      i += 3;
      let raw = '';
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            raw += "'";
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          raw += sql[i];
          i++;
        }
      }
      let esc = '\\';
      const savedI = i;
      skipWhitespaceAndComments();
      if (sql.slice(i, i + 7).toUpperCase() === 'UESCAPE') {
        i += 7;
        skipWhitespaceAndComments();
        if (sql[i] === "'") {
          i++;
          let escChar = '';
          while (i < len && sql[i] !== "'") {
            escChar += sql[i];
            i++;
          }
          if (sql[i] === "'") i++;
          if (escChar.length === 1) {
            esc = escChar;
          }
        }
      } else {
        i = savedI;
      }
      const decoded = decodeUnicodeEscape(raw, esc);
      tokens.push({ type: 'STRING', value: decoded, raw });
      continue;
    }

    if (ch === '"') {
      i++;
      let ident = '';
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            ident += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          ident += sql[i];
          i++;
        }
      }
      tokens.push({ type: 'IDENTIFIER', value: ident });
      continue;
    }

    if (ch === '$') {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const tag = match[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        if (endIdx !== -1) {
          tokens.push({ type: 'STRING', value: sql.slice(i + tag.length, endIdx) });
          i = endIdx + tag.length;
          continue;
        }
      }
    }

    if ((ch === 'e' || ch === 'E') && next === "'") {
      i += 2;
      let str = '';
      while (i < len) {
        if (sql[i] === '\\' && sql[i + 1]) {
          str += sql[i] + sql[i + 1];
          i += 2;
        } else if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            str += "'";
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          str += sql[i];
          i++;
        }
      }
      tokens.push({ type: 'STRING', value: str });
      continue;
    }

    if (ch === "'" || ((ch === 'b' || ch === 'B' || ch === 'x' || ch === 'X') && next === "'")) {
      if (ch !== "'") i++;
      i++;
      let str = '';
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            str += "'";
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          str += sql[i];
          i++;
        }
      }
      tokens.push({ type: 'STRING', value: str });
      continue;
    }

    if (/[a-zA-Z_$\u0080-\uffff]/.test(ch)) {
      let word = '';
      while (i < len && /[a-zA-Z0-9_$\u0080-\uffff]/.test(sql[i])) {
        word += sql[i];
        i++;
      }
      tokens.push({ type: 'WORD', value: word });
      continue;
    }

    tokens.push({ type: 'OTHER', value: ch });
    i++;
  }

  return tokens;
}

export function validateTenantQuerySql(rawSql: string): void {
  const tokens = tokenizeSql(rawSql);
  if (tokens.length === 0) {
    throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止执行空查询');
  }

  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === 'SEMI') {
      if (i < tokens.length - 1) {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止执行多语句或包含分号的 SQL');
      }
    }
  }

  let firstIdx = 0;
  while (tokens[firstIdx]?.type === 'LPAREN') {
    firstIdx++;
  }
  const firstToken = tokens[firstIdx];
  const ALLOWED_INITIAL = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH']);
  if (!firstToken || firstToken.type !== 'WORD' || !ALLOWED_INITIAL.has(firstToken.value.toUpperCase())) {
    throw new BusinessException(
      'FORBIDDEN',
      '受控租户上下文中仅允许执行标准 DML 数据操作 (SELECT/INSERT/UPDATE/DELETE/WITH)',
    );
  }

  const TX_KEYWORDS = new Set(['COMMIT', 'ROLLBACK', 'BEGIN', 'SAVEPOINT', 'ABORT']);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    if ((t.type === 'WORD' || t.type === 'IDENTIFIER') && t.value.toLowerCase() === 'set_config') {
      const nextToken = tokens[i + 1];
      if (nextToken && nextToken.type === 'LPAREN') {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止调用 set_config 篡改会话配置');
      }
    }

    if (t.type === 'WORD') {
      const upper = t.value.toUpperCase();
      if (TX_KEYWORDS.has(upper)) {
        throw new BusinessException('FORBIDDEN', `受控租户事务禁止执行任何原生事务控制语句 (${upper})`);
      }
      if (upper === 'SET' && tokens[i + 1]?.type === 'WORD' && tokens[i + 1]?.value.toUpperCase() === 'TRANSACTION') {
        throw new BusinessException('FORBIDDEN', '受控租户事务禁止执行任何原生事务控制语句 (SET TRANSACTION)');
      }
      if (upper === 'RELEASE' && tokens[i + 1]?.type === 'WORD' && tokens[i + 1]?.value.toUpperCase() === 'SAVEPOINT') {
        throw new BusinessException('FORBIDDEN', '受控租户事务禁止执行任何原生事务控制语句 (RELEASE SAVEPOINT)');
      }
      if (upper === 'START' && tokens[i + 1]?.type === 'WORD' && tokens[i + 1]?.value.toUpperCase() === 'TRANSACTION') {
        throw new BusinessException('FORBIDDEN', '受控租户事务禁止执行任何原生事务控制语句 (START TRANSACTION)');
      }
    }
  }
}

const AUTHENTIC_DRIZZLE_METHODS = new WeakSet<Function>();
const SAFE_ORM_METHOD_NAMES = new Set<string>();

(function initSafeOrmMethods() {
  const dummyPool = { connect: () => undefined, query: () => undefined };
  dummyPool.connect();
  dummyPool.query();
  const sampleDb = drizzle(dummyPool as any, { schema });

  function registerAndFreeze(obj: any): void {
    let p = obj;
    while (p && p !== Object.prototype && p !== Promise.prototype) {
      for (const name of Object.getOwnPropertyNames(p)) {
        try {
          const val = p[name];
          if (name !== 'constructor' && typeof val === 'function') {
            SAFE_ORM_METHOD_NAMES.add(name);
            AUTHENTIC_DRIZZLE_METHODS.add(val);
          }
        } catch {}
      }
      if (p !== obj && !Object.isFrozen(p)) {
        Object.freeze(p);
      }
      p = Object.getPrototypeOf(p);
    }
  }

  registerAndFreeze(sampleDb);
  const sBuilder = sampleDb.select();
  registerAndFreeze(sBuilder);
  const qSel = sBuilder.from(schema.memberships);
  registerAndFreeze(qSel);
  registerAndFreeze(qSel.prepare('dummy'));
  const qInsBuilder = sampleDb.insert(schema.memberships);
  registerAndFreeze(qInsBuilder);
  const qIns = qInsBuilder.values({ accountId: '1' } as any);
  registerAndFreeze(qIns);
  const qUpdBuilder = sampleDb.update(schema.memberships);
  registerAndFreeze(qUpdBuilder);
  const qUpd = qUpdBuilder.set({ accountId: '1' } as any);
  registerAndFreeze(qUpd);
  const qDel = sampleDb.delete(schema.memberships);
  registerAndFreeze(qDel);
  for (const rel of Object.values((sampleDb as any).query)) {
    registerAndFreeze(rel);
    registerAndFreeze((rel as any).findMany());
    registerAndFreeze((rel as any).findFirst());
  }
  SAFE_ORM_METHOD_NAMES.add('set');
  SAFE_ORM_METHOD_NAMES.add('values');
  SAFE_ORM_METHOD_NAMES.add('onConflictDoUpdate');
  SAFE_ORM_METHOD_NAMES.add('onConflictDoNothing');
  SAFE_ORM_METHOD_NAMES.add('returning');
})();

function wrapSafeOrm<T extends object>(obj: T, isRoot: boolean): T {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return obj;
  }

  try {
    delete (obj as any).$client;
  } catch {}

  const handler: ProxyHandler<any> = {
    get(target, prop, receiver) {
      if (BLOCKED_PROPS.has(prop as string)) {
        return undefined;
      }
      if (prop === 'query' && !isRoot && typeof target.select !== 'function') {
        return undefined;
      }
      if (prop === 'execute' && typeof target.select === 'function') {
        throw new BusinessException('FORBIDDEN', '受限租户上下文禁止执行原生底层 SQL');
      }
      const val = Reflect.get(target, prop, receiver);
      if (typeof val === 'function') {
        return function (...args: any[]) {
          const isAuthentic =
            SAFE_ORM_METHOD_NAMES.has(prop as string) &&
            (AUTHENTIC_DRIZZLE_METHODS.has(val) ||
              Object.prototype.hasOwnProperty.call(target, prop));

          if (!isAuthentic) {
            return val.apply(receiver, args);
          }
          const res = val.apply(target, args);
          if (res === target) {
            return receiver;
          }
          return wrapSafeOrm(res, false);
        };
      }
      return wrapSafeOrm(val, false);
    },
    set(target, prop, value, receiver) {
      throw new BusinessException(
        'FORBIDDEN',
        `受控租户上下文中禁止向 ORM 实例或查询对象添加/修改属性: ${String(prop)}`,
      );
    },
    defineProperty(target, prop, descriptor) {
      throw new BusinessException(
        'FORBIDDEN',
        `受控租户上下文中禁止重新定义 ORM 属性: ${String(prop)}`,
      );
    },
    deleteProperty(target, prop) {
      return false;
    },
    setPrototypeOf(target, proto) {
      throw new BusinessException(
        'FORBIDDEN',
        '受控租户上下文中禁止修改 ORM 实例或查询对象原型',
      );
    },
    has(target, prop) {
      if (BLOCKED_PROPS.has(prop as string)) {
        return false;
      }
      if (prop === 'query' && !isRoot && typeof target.select !== 'function') {
        return false;
      }
      if (prop === 'execute' && typeof target.select === 'function') {
        return false;
      }
      return Reflect.has(target, prop);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target).filter(
        (key) =>
          !BLOCKED_PROPS.has(key as string) &&
          !(key === 'query' && !isRoot && typeof target.select !== 'function') &&
          !(key === 'execute' && typeof target.select === 'function'),
      );
    },
    getOwnPropertyDescriptor(target, prop) {
      if (BLOCKED_PROPS.has(prop as string)) {
        return undefined;
      }
      if (prop === 'query' && !isRoot && typeof target.select !== 'function') {
        return undefined;
      }
      if (prop === 'execute' && typeof target.select === 'function') {
        return undefined;
      }
      const desc = Reflect.getOwnPropertyDescriptor(target, prop);
      if (!desc) return undefined;
      if (
        'value' in desc &&
        desc.value &&
        (typeof desc.value === 'object' || typeof desc.value === 'function')
      ) {
        return {
          ...desc,
          value: wrapSafeOrm(desc.value, false),
        };
      }
      if (desc.get) {
        const origGet = desc.get;
        return {
          ...desc,
          get: function () {
            return wrapSafeOrm(origGet.call(target), false);
          },
        };
      }
      return desc;
    },
    getPrototypeOf(target) {
      return Reflect.getPrototypeOf(target);
    },
  };

  return new Proxy(obj, handler);
}

export function createSafeDrizzleProxy(db: NodePgDatabase<typeof schema>): NodePgDatabase<typeof schema> {
  return wrapSafeOrm(db, true);
}

export function cloneParameterValue(val: any): any {
  if (val === null || val === undefined) {
    return val;
  }
  if (
    typeof val === 'number' ||
    typeof val === 'string' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    return val;
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.from(val);
  }
  if (ArrayBuffer.isView(val)) {
    return Buffer.from(new Uint8Array(val.buffer, val.byteOffset, val.byteLength));
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (Array.isArray(val)) {
    return Object.freeze(val.map(cloneParameterValue));
  }
  if (val && typeof val.toPostgres === 'function') {
    const prepare = (pg as any).utils.prepareValue;
    const serialized = val.toPostgres(prepare);
    return cloneParameterValue(serialized);
  }
  if (typeof val === 'object') {
    const jsonStr = JSON.stringify(val);
    if (jsonStr === undefined) {
      return undefined;
    }
    return jsonStr;
  }
  return val;
}

export function snapshotQueryValues(values: any[]): readonly any[] {
  return Object.freeze(values.map(cloneParameterValue));
}

export function createSafeClient(
  client: pg.PoolClient,
  lifecycle?: {
    afterCommit?: (hook: () => Promise<void> | void) => void;
    afterRollback?: (hook: () => Promise<void> | void) => void;
  },
): pg.PoolClient & {
  afterCommit?: (hook: () => Promise<void> | void) => void;
  afterRollback?: (hook: () => Promise<void> | void) => void;
} {
  return {
    afterCommit: lifecycle?.afterCommit,
    afterRollback: lifecycle?.afterRollback,
    query: function (...args: any[]) {
      const rawInput = args[0];

      if (rawInput && typeof rawInput === 'object' && ('submit' in rawInput) && typeof (rawInput as any).submit === 'function') {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止使用自定义 Submittable 查询对象');
      }

      let sqlText = '';
      let rawValues: any[] | undefined = undefined;
      let callback: ((err: Error, result: any) => void) | undefined = undefined;

      if (typeof args[1] === 'function') {
        callback = args[1];
      } else if (Array.isArray(args[1])) {
        rawValues = args[1];
        if (typeof args[2] === 'function') {
          callback = args[2];
        }
      } else if (typeof args[2] === 'function') {
        callback = args[2];
      }

      if (rawValues === undefined && rawInput && typeof rawInput === 'object' && Array.isArray((rawInput as any).values)) {
        rawValues = (rawInput as any).values;
      }

      const clonedValues = rawValues !== undefined ? snapshotQueryValues(rawValues) : undefined;

      if (typeof rawInput === 'string') {
        sqlText = rawInput.trim();
      } else {
        sqlText = String((rawInput as any)?.text || '').trim();
      }

      if (sqlText) {
        validateTenantQuerySql(sqlText);
      }

      const safeQueryConfig: Record<string, any> = {
        text: sqlText,
        queryMode: 'extended',
      };

      if (clonedValues !== undefined) {
        safeQueryConfig.values = clonedValues as any;
      }

      if (rawInput && typeof rawInput === 'object') {
        if ((rawInput as any).name !== undefined) safeQueryConfig.name = String((rawInput as any).name);
        if ((rawInput as any).types !== undefined) safeQueryConfig.types = (rawInput as any).types;
        if ((rawInput as any).rowMode !== undefined) safeQueryConfig.rowMode = (rawInput as any).rowMode;
      }

      Object.defineProperty(safeQueryConfig, 'text', {
        value: sqlText,
        writable: false,
        configurable: false,
        enumerable: true,
      });

      if (clonedValues !== undefined) {
        return callback
          ? (client.query as any).call(client, safeQueryConfig, clonedValues, callback)
          : (client.query as any).call(client, safeQueryConfig, clonedValues);
      }

      return callback
        ? (client.query as any).call(client, safeQueryConfig, callback)
        : (client.query as any).call(client, safeQueryConfig);
    },
  } as any;
}

function parseAuditStringArray(val: unknown, fieldName: string): string[] {
  if (Array.isArray(val)) {
    return val.map(String);
  }
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) {
        return parsed.map(String);
      }
    } catch {
      throw new Error(
        `Database security audit error: field '${fieldName}' string value could not be parsed as array: ${val}`,
      );
    }
  }
  throw new Error(
    `Database security audit error: field '${fieldName}' expected array or JSON array string, got ${typeof val}`,
  );
}

@Injectable()
export class TenantContextService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TenantContextService.name);
  readonly #pool: pg.Pool;
  readonly #schedulerPool?: pg.Pool;
  readonly #isCustomPool: boolean;
  readonly #isCustomSchedulerPool: boolean;
  readonly #activeTxAls = new AsyncLocalStorage<ActiveSecurityTransactionRecord>();

  constructor(
    @Optional() @Inject('TENANT_DATABASE_POOL') pool?: pg.Pool,
    @Optional() @Inject('SCHEDULER_DATABASE_POOL') schedulerPool?: pg.Pool,
  ) {
    const isAuthenticPool = pool instanceof pg.Pool;
    const isAuthenticSchedulerPool = schedulerPool instanceof pg.Pool;
    this.#isCustomPool = isAuthenticPool;
    this.#isCustomSchedulerPool = isAuthenticSchedulerPool;
    this.#pool =
      isAuthenticPool
        ? pool
        : new pg.Pool(resolveRestrictedPoolConfig('app', { max: 20 }));
    if (!isAuthenticPool) {
      this.#pool.on('error', (err) => {
        console.error('[TenantContextService] Idle app pool client error:', err?.message || err);
      });
    }

    if (schedulerPool === null) {
      this.#schedulerPool = undefined;
    } else {
      this.#schedulerPool =
        isAuthenticSchedulerPool
          ? schedulerPool
          : new pg.Pool(resolveRestrictedPoolConfig('scheduler', { max: 5 }));
      if (!isAuthenticSchedulerPool) {
        this.#schedulerPool.on('error', (err) => {
          console.error('[TenantContextService] Idle scheduler pool client error:', err?.message || err);
        });
      }
    }

    Object.freeze(this);
  }

  hasActiveTransaction(): boolean {
    return Boolean(this.#activeTxAls.getStore());
  }

  async onModuleInit() {
    try {
      const appRes = await this.#pool.query(`
        SELECT 
          r.rolname, 
          r.rolsuper, 
          r.rolbypassrls,
          EXISTS (
            SELECT 1 
            FROM pg_roles m 
            WHERE (m.rolsuper = true OR m.rolbypassrls = true)
              AND pg_has_role(r.oid, m.oid, 'MEMBER')
              AND m.oid <> r.oid
          ) as has_privileged_role_membership,
          EXISTS (
            SELECT 1
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
              AND c.relkind IN ('r', 'p')
              AND c.relrowsecurity = true
              AND pg_has_role(r.oid, c.relowner, 'MEMBER')
          ) as owns_protected_tables,
          COALESCE(
            (
              SELECT json_agg(m.rolname)
              FROM pg_roles m
              WHERE (m.rolsuper = true OR m.rolbypassrls = true)
                AND pg_has_role(r.oid, m.oid, 'MEMBER')
                AND m.oid <> r.oid
            ),
            '[]'::json
          ) as assumed_privileged_roles,
          COALESCE(
            (
              SELECT json_agg(n.nspname || '.' || c.relname)
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
                AND c.relkind IN ('r', 'p')
                AND c.relrowsecurity = true
                AND pg_has_role(r.oid, c.relowner, 'MEMBER')
            ),
            '[]'::json
          ) as owned_rls_tables
        FROM pg_roles r
        WHERE r.rolname = CURRENT_USER
      `);
      const appRole = appRes.rows[0];
      const assumedPrivilegedRoles = parseAuditStringArray(
        appRole?.assumed_privileged_roles,
        'assumed_privileged_roles',
      );
      const ownedRlsTables = parseAuditStringArray(
        appRole?.owned_rls_tables,
        'owned_rls_tables',
      );
      const isPrivileged = Boolean(
        appRole?.rolsuper ||
        appRole?.rolbypassrls ||
        appRole?.has_privileged_role_membership ||
        appRole?.owns_protected_tables ||
        assumedPrivilegedRoles.length > 0 ||
        ownedRlsTables.length > 0,
      );

      this.logger.log(
        `App runtime connected as role: ${appRole?.rolname} (rolsuper=${appRole?.rolsuper}, rolbypassrls=${appRole?.rolbypassrls}, assumed_privileged_roles=${JSON.stringify(assumedPrivilegedRoles)}, owned_rls_tables=${JSON.stringify(ownedRlsTables)})`,
      );

      if (isPrivileged) {
        throw new Error(
          `Database security violation: application runtime connection must use a restricted role (NOBYPASSRLS, NOSUPERUSER, NOT TABLE OWNER, NO PRIVILEGED ROLE MEMBERSHIP). Current role: ${appRole?.rolname} (rolsuper=${appRole?.rolsuper}, rolbypassrls=${appRole?.rolbypassrls}, assumed_privileged_roles=${JSON.stringify(assumedPrivilegedRoles)}, owned_rls_tables=${JSON.stringify(ownedRlsTables)})`,
        );
      }
    } catch (err: any) {
      this.logger.error(`Database role audit error: ${err.message}`);
      if (process.env.NODE_ENV === 'production') {
        throw err;
      }
    }
  }

  async onModuleDestroy() {
    try {
      if (!this.#isCustomPool) {
        await this.#pool.end();
      }
      if (!this.#isCustomSchedulerPool && this.#schedulerPool) {
        await this.#schedulerPool.end();
      }
    } catch {}
  }

  async withSecurityContext<T>(
    options: SecurityContextOptions | undefined,
    fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException(
        'UNAUTHORIZED',
        '安全上下文缺失：未通过身份认证的请求禁止建立租户数据库上下文',
      );
    }
    if (!current.sessionId) {
      throw new BusinessException(
        'UNAUTHORIZED',
        '安全上下文缺失：租户数据库上下文必须绑定有效活跃会话',
      );
    }

    if (current.tenantId && options?.tenantId && options.tenantId !== current.tenantId) {
      throw new BusinessException('FORBIDDEN', '禁止越权访问未授权租户');
    }

    const effectiveTenantId = options?.tenantId || current.tenantId || null;
    const effectiveAccountId = current.accountId;
    const effectiveSessionId = current.sessionId;

    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL standard_conforming_strings = 'on'");
      const { token, timestamp } = signContext(
        effectiveTenantId,
        effectiveAccountId,
        effectiveSessionId,
      );
      await client.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        effectiveTenantId || '',
        effectiveAccountId,
        effectiveSessionId,
        timestamp,
        token,
      ]);

      const safeClient = createSafeClient(client);

      const rawDb = drizzle(safeClient, { schema });
      const safeDb = createSafeDrizzleProxy(rawDb);
      const result = await fn(safeDb);

      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async withTenantContext<T>(
    tenantId: string,
    fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  ): Promise<T> {
    return this.withSecurityContext({ tenantId }, fn);
  }

  async withPluginSecurityContext<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    options?: { isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ' },
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException(
        'UNAUTHORIZED',
        '安全上下文缺失：未通过身份认证的请求禁止建立租户数据库上下文',
      );
    }
    if (!current.sessionId) {
      throw new BusinessException(
        'UNAUTHORIZED',
        '安全上下文缺失：租户数据库上下文必须绑定有效活跃会话',
      );
    }

    if (current.tenantId && tenantId && tenantId !== current.tenantId) {
      throw new BusinessException('FORBIDDEN', '禁止越权访问未授权租户');
    }

    const effectiveTenantId = tenantId || current.tenantId || '';
    const effectiveAccountId = current.accountId;
    const effectiveSessionId = current.sessionId;
    const validIsolations = ['READ COMMITTED', 'REPEATABLE READ'];
    const isolation = validIsolations.includes(options?.isolationLevel as string)
      ? options?.isolationLevel
      : 'READ COMMITTED';

    const currentTx = this.#activeTxAls.getStore();
    if (
      currentTx &&
      currentTx.isActive &&
      currentTx.tenantId === effectiveTenantId &&
      currentTx.accountId === effectiveAccountId &&
      currentTx.sessionId === effectiveSessionId
    ) {
      return fn(currentTx.safeClient);
    }

    const client = await this.#pool.connect();
    let clientReleased = false;
    const commitHooks: Array<() => Promise<void> | void> = [];
    const rollbackHooks: Array<() => Promise<void> | void> = [];
    const txRecord: ActiveSecurityTransactionRecord = {
      safeClient: null as any,
      rawClient: client,
      tenantId: effectiveTenantId,
      accountId: effectiveAccountId,
      sessionId: effectiveSessionId,
      isActive: false,
    };
    try {
      if (isolation === 'REPEATABLE READ') {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      } else {
        await client.query(`BEGIN TRANSACTION ISOLATION LEVEL ${isolation}`);
      }
      await client.query("SET LOCAL standard_conforming_strings = 'on'");
      const { token, timestamp } = signContext(
        effectiveTenantId,
        effectiveAccountId,
        effectiveSessionId,
      );
      await client.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
        effectiveTenantId,
        effectiveAccountId,
        effectiveSessionId,
        timestamp,
        token,
      ]);

      const safeClient = createSafeClient(client, {
        afterCommit: (hook) => commitHooks.push(hook),
        afterRollback: (hook) => rollbackHooks.push(hook),
      });
      (txRecord as any).safeClient = safeClient;
      txRecord.isActive = true;
      const result = await this.#activeTxAls.run(txRecord, () => fn(safeClient));

      await client.query('COMMIT');
      txRecord.isActive = false;
      clientReleased = true;
      client.release();

      for (const hook of commitHooks) {
        try {
          await hook();
        } catch (hookErr) {
          this.logger.warn(`Transaction afterCommit hook failed: ${String(hookErr)}`);
        }
      }

      if (isolation === 'REPEATABLE READ') {
        const sessionCheck = await this.#pool.query(
          `SELECT fn_admin2_is_session_active($1) AS active`,
          [effectiveSessionId],
        );
        if (!sessionCheck.rows[0]?.active) {
          throw new BusinessException(
            'UNAUTHORIZED',
            '会话在事务期间已被注销或吊销，事务已安全终止',
          );
        }
      }

      return result;
    } catch (err) {
      if (!clientReleased) {
        try { await client.query('ROLLBACK'); } catch {}
        for (const hook of rollbackHooks) {
          try {
            await hook();
          } catch (hookErr) {
            this.logger.warn(`Transaction afterRollback hook failed: ${String(hookErr)}`);
          }
        }
      }
      throw err;
    } finally {
      txRecord.isActive = false;
      if (!clientReleased) {
        client.release();
      }
    }
  }

  async withAccountContext<T>(
    fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  ): Promise<T> {
    return this.withSecurityContext(undefined, fn);
  }

  async runAsSystem<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    options?: {
      workerCapability?: WorkerCapability;
      sessionId?: string;
    },
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    if (current && current.accountId && current.tokenType !== null) {
      throw new BusinessException('FORBIDDEN', '禁止从交互式用户会话提权为系统执行身份');
    }

    const capability = options?.workerCapability;
    if (!capability || !verifyWorkerCapability(capability, tenantId)) {
      throw new BusinessException('FORBIDDEN', '系统执行身份必须提供合法的 Worker Capability 凭据');
    }

    const expEpoch = Math.floor(new Date(capability.expiresAt!).getTime() / 1000);
    let systemSessionId = options?.sessionId;
    try {
      const sessionRes = await this.#pool.query(
        `SELECT public.fn_admin2_ensure_system_session($1, $2, $3, $4) AS session_id`,
        [capability.workerId, tenantId, expEpoch, capability.signature],
      );
      systemSessionId = sessionRes.rows?.[0]?.session_id || systemSessionId;
    } catch (err: any) {
      throw new BusinessException('FORBIDDEN', `系统作业凭证服务端验证失败: ${err.message}`);
    }

    if (!systemSessionId) {
      systemSessionId = `sys_worker_${capability.workerId}_${tenantId}`;
    }

    const sessionCheck = await this.#pool.query(
      `SELECT fn_admin2_is_session_active($1) AS active`,
      [systemSessionId],
    );
    if (!sessionCheck.rows[0]?.active) {
      throw new BusinessException('SESSION_EXPIRED', '系统作业会话在数据库中不存在或已过期失效');
    }

    return runWithSecurityContext(
      {
        accountId: `sys:${capability.workerId}`,
        tenantId,
        sessionId: systemSessionId,
        tokenType: null,
      },
      async () => {
        const currentTx = this.#activeTxAls.getStore();
        if (
          currentTx &&
          currentTx.isActive &&
          currentTx.tenantId === tenantId &&
          currentTx.accountId === `sys:${capability.workerId}` &&
          currentTx.sessionId === systemSessionId
        ) {
          return fn(currentTx.safeClient);
        }

        const client = await this.#pool.connect();
        let clientReleased = false;
        const commitHooks: Array<() => Promise<void> | void> = [];
        const rollbackHooks: Array<() => Promise<void> | void> = [];
        const txRecord: ActiveSecurityTransactionRecord = {
          safeClient: null as any,
          rawClient: client,
          tenantId,
          accountId: `sys:${capability.workerId}`,
          sessionId: systemSessionId,
          isActive: false,
        };
        try {
          await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
          await client.query("SET LOCAL standard_conforming_strings = 'on'");
          const { token, timestamp } = signContext(
            tenantId,
            `sys:${capability.workerId}`,
            systemSessionId,
          );
          await client.query('SELECT fn_admin2_set_security_context($1, $2, $3, $4, $5)', [
            tenantId,
            `sys:${capability.workerId}`,
            systemSessionId,
            timestamp,
            token,
          ]);

          const safeClient = createSafeClient(client, {
            afterCommit: (hook) => commitHooks.push(hook),
            afterRollback: (hook) => rollbackHooks.push(hook),
          });
          (txRecord as any).safeClient = safeClient;
          txRecord.isActive = true;
          const result = await this.#activeTxAls.run(txRecord, () => fn(safeClient));

          await client.query('COMMIT');
          txRecord.isActive = false;
          clientReleased = true;
          client.release();

          for (const hook of commitHooks) {
            try {
              await hook();
            } catch (hookErr) {
              this.logger.warn(`Transaction afterCommit hook failed: ${String(hookErr)}`);
            }
          }
          return result;
        } catch (err) {
          try { await client.query('ROLLBACK'); } catch {}
          for (const hook of rollbackHooks) {
            try {
              await hook();
            } catch (hookErr) {
              this.logger.warn(`Transaction afterRollback hook failed: ${String(hookErr)}`);
            }
          }
          throw err;
        } finally {
          txRecord.isActive = false;
          if (!clientReleased) {
            client.release();
          }
        }
      },
    );
  }

  async runJobInUserContext<T>(
    job: {
      jobId: string;
      lockToken: string;
      lockOwner?: string;
      tenantId: string;
      tablePrefix?: string;
    },
    fn: (safeClient: any) => Promise<T>,
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未通过身份认证的请求禁止调用人工执行委托链');
    }
    if (current.tenantId && current.tenantId !== job.tenantId) {
      throw new BusinessException(
        'FORBIDDEN',
        `禁止跨租户人工触发调度作业: 当前用户租户 "${current.tenantId}" 与作业租户 "${job.tenantId}" 不匹配`,
      );
    }
    if (!job?.jobId || !job?.lockToken || !job?.tenantId) {
      throw new BusinessException(
        'BAD_REQUEST',
        '调度作业执行凭据不完整: jobId, lockToken 与 tenantId 必填',
      );
    }

    const prefix = job.tablePrefix || 'bpmn_sch_';
    const ALLOWED_PREFIXES = new Set(['bpmn_sch_', 'admin_sch_']);
    if (!ALLOWED_PREFIXES.has(prefix)) {
      throw new BusinessException('FORBIDDEN', `非法调度表前缀: ${prefix}`);
    }

    let authoritativeTenantId: string;
    try {
      const verifierPool = this.#schedulerPool || this.#pool;
      const res = await verifierPool.query(
        `SELECT public.fn_admin2_verify_job_execution($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar) AS tenant_id`,
        [prefix, job.jobId, job.lockToken, job.lockOwner || null, job.tenantId],
      );
      authoritativeTenantId = res.rows?.[0]?.tenant_id;
    } catch (err: any) {
      throw new BusinessException('FORBIDDEN', `调度作业执行资格核验失败: ${err.message}`);
    }

    if (!authoritativeTenantId || authoritativeTenantId !== job.tenantId) {
      throw new BusinessException(
        'FORBIDDEN',
        `调度作业租户归属校验未通过: 权威租户 (${authoritativeTenantId}) 与传入租户 (${job.tenantId}) 不匹配`,
      );
    }

    return this.withPluginSecurityContext(authoritativeTenantId, async (safeClient) => {
      await safeClient.query(
        `SELECT public.fn_admin2_authorize_job_tx($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar)`,
        [prefix, job.jobId, job.lockToken, job.lockOwner || null, authoritativeTenantId],
      );
      return fn(safeClient);
    });
  }

  async runJobInSystemContext<T>(
    job: {
      jobId: string;
      lockToken: string;
      lockOwner?: string;
      tenantId: string;
      tablePrefix?: string;
    },
    fn: (safeClient: any) => Promise<T>,
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    if (current && current.accountId) {
      throw new BusinessException('FORBIDDEN', '禁止从用户会话提权请求进入调度系统作业上下文');
    }

    if (!job?.jobId || !job?.lockToken || !job?.tenantId) {
      throw new BusinessException(
        'BAD_REQUEST',
        '调度作业执行凭据不完整: jobId, lockToken 与 tenantId 必填',
      );
    }

    const prefix = job.tablePrefix || 'bpmn_sch_';
    const ALLOWED_PREFIXES = new Set(['bpmn_sch_', 'admin_sch_']);
    if (!ALLOWED_PREFIXES.has(prefix)) {
      throw new BusinessException('FORBIDDEN', `非法调度表前缀: ${prefix}`);
    }

    let authoritativeTenantId: string;
    try {
      const verifierPool = this.#schedulerPool || this.#pool;
      const res = await verifierPool.query(
        `SELECT public.fn_admin2_verify_job_execution($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar) AS tenant_id`,
        [prefix, job.jobId, job.lockToken, job.lockOwner || null, job.tenantId],
      );
      authoritativeTenantId = res.rows?.[0]?.tenant_id;
    } catch (err: any) {
      throw new BusinessException(
        'FORBIDDEN',
        `调度作业执行资格核验失败: ${err.message}`,
      );
    }

    if (!authoritativeTenantId || authoritativeTenantId !== job.tenantId) {
      throw new BusinessException(
        'FORBIDDEN',
        `调度作业租户归属校验未通过: 权威租户 (${authoritativeTenantId}) 与传入租户 (${job.tenantId}) 不匹配`,
      );
    }

    const capability = issueWorkerCapability(
      `job_${job.jobId}`,
      authoritativeTenantId,
      { ttlMs: 300000, metadata: { jobId: job.jobId, lockToken: job.lockToken } },
    );

    return this.runAsSystem(
      authoritativeTenantId,
      async (safeClient) => {
        await safeClient.query(
          `SELECT public.fn_admin2_authorize_job_tx($1::varchar, $2::varchar, $3::varchar, $4::varchar, $5::varchar)`,
          [prefix, job.jobId, job.lockToken, job.lockOwner || null, authoritativeTenantId],
        );
        return fn(safeClient);
      },
      {
        workerCapability: capability,
      },
    );
  }
}

Object.freeze(TenantContextService.prototype);
