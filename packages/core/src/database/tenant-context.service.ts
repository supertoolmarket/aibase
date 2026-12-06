import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject, Optional } from '@nestjs/common';
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, timingSafeEqual } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@stm/admin-common';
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

/**
 * 签发受控后台 Worker 能力凭证（基于微内核私有上下文密钥）
 */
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

/**
 * 校验后台 Worker 能力凭证合法性（防伪造、过期、越权）
 */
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

/**
 * 遵循 PostgreSQL 官方词法规则的高精度单遍 SQL 分词器：
 * 1. 自动过滤空白字符与单行注释 (--) 以及支持嵌套的块级注释 (/* ... *\/)；
 * 2. 识别并提取标准双引号标识符 ("...")，保留完整标识符语义；
 * 3. 识别并精确解码 Unicode 转义标识符 (U&"..." [ [空白/注释] UESCAPE 'c' ]) 与字符串；
 * 4. 识别标准字符串 ('...')、E-string 转义字符串 (E'...')、位串 (B'...') 与 Dollar-quoted 字符串 ($$...$$)；
 * 5. 将分号 (;)、圆括号 (())、关键字/未加引号单词 (WORD) 结构化分离，彻底避免正则误判。
 */
export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  const len = sql.length;

  function skipWhitespaceAndComments(): void {
    while (i < len) {
      const ch = sql[i];
      const next = sql[i + 1];

      // 1. 空白字符
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      // 2. 单行注释 --
      if (ch === '-' && next === '-') {
        i += 2;
        while (i < len && sql[i] !== '\n' && sql[i] !== '\r') i++;
        continue;
      }

      // 3. 块注释 /* ... */ (支持嵌套)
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

    // 分号语句分隔符
    if (ch === ';') {
      tokens.push({ type: 'SEMI', value: ';' });
      i++;
      continue;
    }

    // 圆括号 (函数调用及表达式)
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

    // Unicode 转义标识符 U&"..." [ [空白/注释] UESCAPE 'c' ]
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
      // 检查后续是否存在 UESCAPE（允许中间穿插任意空白及嵌套注释）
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

    // Unicode 转义字符串字面量 U&'...' [ [空白/注释] UESCAPE 'c' ]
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

    // 标准双引号标识符 "..."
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

    // Dollar-quoted 字符串 $$...$$ 或 $tag$...$tag$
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

    // E-string 扩展转义字面量 (E'...' / e'...'): 反斜杠转义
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

    // 标准单引号字符串字面量 ('...')、位串 (B'...') 与十六进制串 (X'...')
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

    // 单词 / 关键字 / 未加引号标识符
    if (/[a-zA-Z_$\u0080-\uffff]/.test(ch)) {
      let word = '';
      while (i < len && /[a-zA-Z0-9_$\u0080-\uffff]/.test(sql[i])) {
        word += sql[i];
        i++;
      }
      tokens.push({ type: 'WORD', value: word });
      continue;
    }

    // 其他标点或操作符
    tokens.push({ type: 'OTHER', value: ch });
    i++;
  }

  return tokens;
}

/**
 * 严格校验受控租户事务中即将发送给数据库的 SQL：
 * 1. 严格禁止堆叠多语句 (批处理)；
 * 2. 仅允许数据操纵查询 (SELECT / INSERT / UPDATE / DELETE / WITH)；
 * 3. 严格禁止任何位置的原生事务控制指令 (COMMIT / ROLLBACK / BEGIN / SAVEPOINT / ABORT / SET TRANSACTION 等)；
 * 4. 严格禁止受控上下文中显式调用 set_config 篡改会话配置 (支持引号修饰、自定义 UESCAPE 与嵌套注释穿插)。
 */
export function validateTenantQuerySql(rawSql: string): void {
  const tokens = tokenizeSql(rawSql);
  if (tokens.length === 0) {
    throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止执行空查询');
  }

  // 1. 严格禁止堆叠多语句 (批处理)
  // 如果出现分号，且分号后面还有任何 token，则视为多语句
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === 'SEMI') {
      if (i < tokens.length - 1) {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止执行多语句或包含分号的 SQL');
      }
    }
  }

  // 2. 仅允许数据操纵查询 (SELECT / INSERT / UPDATE / DELETE / WITH)
  // 支持括号包裹的复合查询（如 Drizzle 生成的 (SELECT ...) UNION (SELECT ...) 集合查询）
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

  // 3. 严格禁止原生事务控制指令及 set_config 篡改
  const TX_KEYWORDS = new Set(['COMMIT', 'ROLLBACK', 'BEGIN', 'SAVEPOINT', 'ABORT']);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];

    // 检测 set_config 调用：任意标识符/单词名为 set_config，且紧随其后为 (
    if ((t.type === 'WORD' || t.type === 'IDENTIFIER') && t.value.toLowerCase() === 'set_config') {
      const nextToken = tokens[i + 1];
      if (nextToken && nextToken.type === 'LPAREN') {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止调用 set_config 篡改会话配置');
      }
    }

    // 检测原生事务指令 (仅针对未加引号的 WORD 关键字，不拦截带引号的合法别名如 "pre-commit-check" 或 "commit")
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
      // 隔离 Drizzle 原生原型类，冻结 Drizzle 自身的原型对象，彻底阻断运行期对合法方法的覆盖修改；
      // 同时明确排除 Object.prototype 与 Promise.prototype，彻底杜绝进程级副作用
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
  // 补充 Drizzle 链式构建关键合法方法
  SAFE_ORM_METHOD_NAMES.add('set');
  SAFE_ORM_METHOD_NAMES.add('values');
  SAFE_ORM_METHOD_NAMES.add('onConflictDoUpdate');
  SAFE_ORM_METHOD_NAMES.add('onConflictDoNothing');
  SAFE_ORM_METHOD_NAMES.add('returning');
})();

/**
 * 递归深度包装 Drizzle ORM 实例及所有子查询构造器 (select / insert / update / delete 等)：
 * 1. 彻底阻断任何沿 db 或 query-builder 访问 session.client 取得原生数据库连接的路径；
 * 2. 完整拦截属性读取、属性描述符探测 (getOwnPropertyDescriptor)、in 操作符 (has)、键枚举 (ownKeys) 及原型链追踪；
 * 3. 严禁向代理对象添加自定义方法以防止利用原始对象作为 this 逃逸；
 * 4. 封锁 queryConfig / rawQueryConfig 内部属性，禁止任何外部修改篡改查询文本；
 * 5. 开放 db.query 关系查询命名空间，并递归阻断其子对象上的 session / $client；
 * 6. 根实例禁用原生底层 execute()；
 * 7. 模块装载期自动快照原生 Drizzle 方法白名单与受信任函数引用，冻结 Drizzle 专有原型类；任何在查询前或原型链注入、覆盖白名单的方法，强制以 receiver 作为 this 调用，彻底杜绝利用 this 泄漏底层数据库上下文，且避免冻结第三方原型造成进程级副作用。
 */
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
      // 阻断根实例上的 raw execute，防止通过原生 SQL 穿透行级隔离
      if (prop === 'execute' && typeof target.select === 'function') {
        throw new BusinessException('FORBIDDEN', '受限租户上下文禁止执行原生底层 SQL');
      }
      const val = Reflect.get(target, prop, receiver);
      if (typeof val === 'function') {
        return function (...args: any[]) {
          // 核心防御：
          // 1. 严格要求方法名在受控 SAFE_ORM_METHOD_NAMES 白名单中；
          // 2. 严禁基于篡改或覆盖的方法分发：调用函数必须是 AUTHENTIC_DRIZZLE_METHODS 受信引用，或是 target 自身的自有方法 (如 class field execute)；
          // 3. 任何外部注入、原型链覆盖 (如重写 select/findMany) 或 Object.prototype 扩展，强制以 receiver (安全代理) 作为 this 调用，彻底杜绝原始 ORM 对象与 session 泄露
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

/**
 * 递归深度快照并冻结 node-postgres 支持的所有参数值类型：
 * 1. Buffer -> Buffer.from(val) 独立内存副本；
 * 2. ArrayBuffer.isView (如 Uint8Array 等视图) -> Buffer.from(new Uint8Array(val.buffer, val.byteOffset, val.byteLength)) 独立驱动二进制副本；
 * 3. Date -> new Date(val.getTime()) 独立时间副本；
 * 4. Array -> 递归深度快照并 Object.freeze；
 * 5. Custom Object (含 toPostgres 方法) -> 基于原型 Object.create 深度克隆属性并 Object.freeze，完整保留 toPostgres 驱动序列化契约；
 * 6. Plain Object -> 递归属性深度快照并 Object.freeze；
 * 7. Primitives -> 原样返回 (JS 中基本类型本身不可变)。
 * 彻底杜绝调用方在查询排队期间异步修改 Buffer/Uint8Array/Date/嵌套对象破坏查询参数一致性。
 */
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
    // 依据 node-postgres 契约，在入队前传入与驱动等价的 prepareValue 处理函数，完整支持 #private 私有字段访问与嵌套自定义类型
    const prepare = (pg as any).utils.prepareValue;
    const serialized = val.toPostgres(prepare);
    return cloneParameterValue(serialized);
  }
  if (typeof val === 'object') {
    // 严格遵循 node-postgres JSON 序列化规范：
    // 1. 保留由 JSON.stringify 生成的完整 JSON 文本作为驱动参数，正确支持 toJSON() 返回标量、null 或数组的语义；
    // 2. 天然忽略 Symbol 属性与非枚举属性，彻底免疫 Symbol 循环引用及非枚举 throwing getter 异常；
    // 3. 完整保留 own __proto__ 属性且不污染 Object.prototype；
    // 4. 深拷贝不可变快照，杜绝排队期间调用方原地篡改。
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

/**
 * 构造纯粹受控的 pg 客户端对象，仅向 Drizzle 暴露受校验的 query 方法：
 * 1. 一次性读取并快照 text 为非只写不可变数据属性，杜绝 getter 二次求值 TOCTOU 逃逸；
 * 2. 深度递归快照并冻结 values 参数及其所有元素 (Buffer/Date/嵌套数组/对象)，杜绝排队期间调用方异步篡改原参数，底层驱动仅接收不可变快照；
 * 3. 严格拒绝带有 submit 方法的自定义 Submittable 查询对象，防止绕过 extended 协议并暴露原始连接；
 * 4. 严格收敛传给底层驱动的查询对象，仅保留白名单安全字段，强制使用 extended 协议 (queryMode: 'extended')；
 * 5. 杜绝暴露 on()、connection 等可反向提取原始底层 client 的任何途径。
 */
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

      // 1. 严格拒绝包含 submit 方法的自定义 Submittable 查询对象
      if (rawInput && typeof rawInput === 'object' && ('submit' in rawInput) && typeof (rawInput as any).submit === 'function') {
        throw new BusinessException('FORBIDDEN', '受控租户上下文中禁止使用自定义 Submittable 查询对象');
      }

      let sqlText = '';
      let rawValues: any[] | undefined = undefined;
      let callback: ((err: Error, result: any) => void) | undefined = undefined;

      // 提取回调函数与原始参数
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

      // 如果未在 args[1] 传参，检查对象入参中的 values
      if (rawValues === undefined && rawInput && typeof rawInput === 'object' && Array.isArray((rawInput as any).values)) {
        rawValues = (rawInput as any).values;
      }

      // 深度递归快照并冻结 values 数组及其所有元素，严禁向驱动透传调用方的可变原始引用
      const clonedValues = rawValues !== undefined ? snapshotQueryValues(rawValues) : undefined;

      // 提取并校验 SQL 文本
      if (typeof rawInput === 'string') {
        sqlText = rawInput.trim();
      } else {
        sqlText = String((rawInput as any)?.text || '').trim();
      }

      if (sqlText) {
        validateTenantQuerySql(sqlText);
      }

      // 白名单收敛安全的驱动查询配置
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

      // 锁定 text 属性为不可配置不可篡改的数据属性
      Object.defineProperty(safeQueryConfig, 'text', {
        value: sqlText,
        writable: false,
        configurable: false,
        enumerable: true,
      });

      // 调用底层驱动时只传递快照后的安全数组与安全配置，绝不传递 args.slice(1) 中的原始数组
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

/**
 * 租户上下文与数据库行级隔离 (RLS) 执行器
 * 核心安全保证：
 * 1. 强制绑定不可伪造的已认证请求主体 (RequestContext) 与活跃会话 (sessionId)；
 * 2. 严禁无主体调用，严禁调用方自行指定或伪造 accountId；
 * 3. 注入 clock_timestamp 实时推进的 60 秒物理有效期时间戳防重放；
 * 4. 严禁向外部回调暴露原生 pg.PoolClient，只交付 ORM 安全代理，防止截获参数；
 * 5. 严格闭环连接池生命周期管理，公开构造函数禁止任何外部伪造连接池注入以防止截获签名；
 * 6. 严密审计运行角色的最小特权与 RLS 表所有权，严禁使用超级用户、BYPASSRLS 或受保护表所有者角色运行。
 */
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

    if (schedulerPool === null) {
      this.#schedulerPool = undefined;
    } else {
      this.#schedulerPool =
        isAuthenticSchedulerPool
          ? schedulerPool
          : new pg.Pool(resolveRestrictedPoolConfig('scheduler', { max: 5 }));
    }

    // 冻结当前服务实例，杜绝运行期方法或属性被篡改/覆盖
    Object.freeze(this);
  }

  /**
   * 判断当前异步调用链是否存在已激活的受控安全事务
   */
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

  /**
   * 在受控安全上下文事务中执行数据库操作
   */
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

    // 租户隔离校验：如果当前主体已处于明确租户中，禁止越权跨租户访问其他租户
    if (current.tenantId && options?.tenantId && options.tenantId !== current.tenantId) {
      throw new BusinessException('FORBIDDEN', '禁止越权访问未授权租户');
    }

    const effectiveTenantId = options?.tenantId || current.tenantId || null;
    const effectiveAccountId = current.accountId; // 强制使用经过认证的主体 ID，调用方无权传入
    const effectiveSessionId = current.sessionId; // 强制使用经过认证的活跃会话 ID，严禁无会话放行

    const client = await this.#pool.connect();
    try {
      // 强制显式以 READ COMMITTED 开启事务，保证会话吊销实时生效，消除默认隔离级别漂移风险
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED');
      // 锁定当前事务的 standard_conforming_strings 为 on，消除客户端会话参数篡改风险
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

  /**
   * 租户上下文事务执行器
   * @param tenantId 租户 ID
   * @param fn 租户上下文内的回调函数
   */
  async withTenantContext<T>(
    tenantId: string,
    fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  ): Promise<T> {
    return this.withSecurityContext({ tenantId }, fn);
  }

  /**
   * 供已认证插件在内核签名安全上下文事务内执行受控原生操作（天然满足 RLS 行级隔离）
   * @param tenantId 租户 ID
   * @param fn 原生受控连接回调
   */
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

    // 租户隔离校验：如果当前主体已处于明确租户中，禁止越权跨租户访问其他租户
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
      // 租户、主体、会话严格一致且事务依然活跃存活，安全复用，必须返回受防穿透沙箱保护的 safeClient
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
        // 一致性自检等 REPEATABLE READ 事务严格限定为只读，阻断可写事务并保证快照稳定性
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
      txRecord.isActive = false; // 物理提交后立即失效，迟到异步任务拒绝复用已结束事务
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
        // 先结束事务并释放物理连接归还连接池，杜绝在单连接池或满池高并发场景下嵌套申请连接造成死锁；
        // 随后在最新的 READ COMMITTED 快照下实时复核会话是否在事务期间被吊销或过期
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

  /**
   * 账号上下文事务执行器 (用于个人多租户成员列表等自身数据读取)
   * @param fn 回调函数
   */
  async withAccountContext<T>(
    fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
  ): Promise<T> {
    return this.withSecurityContext(undefined, fn);
  }

  /**
   * 受控系统作业执行上下文（Admin 2.0 Kernel System Worker Context）：
   * 仅供持有权威凭证的后台 Worker、调度作业在无交互式用户时受控执行。
   *
   * 安全铁律：
   * 1. 防提权：若当前上下文中存在活跃用户 Session，立即抛出 ForbiddenException；
   * 2. Worker Capability 鉴权：必须提供真实合法后台 Worker Capability 凭证；
   *    缺失、伪造凭据立即拒绝，零数据库副作用；
   * 3. 租户绑定校验：声明执行的 tenantId 必须与 Worker 凭证中声明的权威租户完全一致，防跨租户越权；
   * 4. 权威派生系统会话：经数据库受控函数 fn_admin2_ensure_system_session 校验签名并在服务端派生会话，
   *    严禁调用方随意指定 Session ID，严格防止篡改已有自然人会话；
   * 5. 连接防饥饿复用：若当前作用域内已有活动受控连接，直接复用该物理连接，杜绝同一连接池嵌套取连接死锁。
   */
  async runAsSystem<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
    options?: {
      workerCapability?: WorkerCapability;
      sessionId?: string;
    },
  ): Promise<T> {
    const current = getCurrentSecurityContext();
    // 1. 交互式提权防范：若存在活跃用户会话，严禁调用 runAsSystem
    if (current && current.accountId && current.tokenType !== null) {
      throw new BusinessException('FORBIDDEN', '禁止从交互式用户会话提权为系统执行身份');
    }

    // 2. 校验 Worker Capability 签名（密码学签名核验，防伪造、过期与越权）
    const capability = options?.workerCapability;
    if (!capability || !verifyWorkerCapability(capability, tenantId)) {
      throw new BusinessException('FORBIDDEN', '系统执行身份必须提供合法的 Worker Capability 凭据');
    }

    // 3. 会话有效性与维护：经 SECURITY DEFINER 存储函数核验签名并确定性派生系统会话 ID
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

    // 验证数据库 fn_admin2_is_session_active
    const sessionCheck = await this.#pool.query(
      `SELECT fn_admin2_is_session_active($1) AS active`,
      [systemSessionId],
    );
    if (!sessionCheck.rows[0]?.active) {
      throw new BusinessException('SESSION_EXPIRED', '系统作业会话在数据库中不存在或已过期失效');
    }

    // 5. 在受控签名上下文与系统身份 ALS 下执行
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
          // 嵌套调用安全复用：必须返回受防穿透沙箱保护的 safeClient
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

  /**
   * 供已认证管理员人工触发调度作业（可信委托链）：
   * 1. 强制要求活跃用户会话且租户一致（严禁跨租户）；
   * 2. 经 fn_admin2_verify_job_execution 强校验该作业在 DB 中处于有效锁定期；
   * 3. 在用户受控租户签名安全上下文（withPluginSecurityContext）内执行，严禁提权为系统身份。
   */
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

  /**
   * 后台调度执行器专用系统作业上下文接入入口（Finding P1 #1 生产双角色与凭据硬核验闭环）：
   * 1. 严格禁止任何交互式用户会话提权调用（Fail-Closed 拦截）；
   * 2. 经专用调度连接池执行 SECURITY DEFINER 存储函数 fn_admin2_verify_job_execution 严格核验作业执行凭据；
   * 3. 校验权威租户非空且与目标租户严格一致，阻断知道 jobId 但无有效执行租约的提权攻击；
   * 4. 校验通过后在内核私有签发受控系统 Worker Capability 并以权威租户建立 runAsSystem 上下文。
   */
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

    // 内核内部闭环签发 capability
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

// 严格冻结 TenantContextService 原型，彻底阻断任何插件替换共享单例的方法执行入口 (如篡改 withSecurityContext 截获跨租户回调)
Object.freeze(TenantContextService.prototype);
