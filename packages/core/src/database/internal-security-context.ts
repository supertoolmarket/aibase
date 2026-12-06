import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomBytes } from 'crypto';

export interface SecurityContextStore {
  readonly accountId: string;
  readonly tenantId?: string | null;
  readonly membershipId?: string | null;
  readonly sessionId?: string | null;
  readonly isPlatformOperator?: boolean;
  readonly tokenType?: 'account' | 'access' | null;
  readonly credentialVersion?: string | null;
  readonly isBreakGlass?: boolean;
  readonly breakGlassId?: string;
  readonly breakGlassReason?: string;
}

// 模块内部完全私有的 AsyncLocalStorage 与密钥，严禁对外导出给插件或公共 index，严禁写入 process.env
const securityStorage = new AsyncLocalStorage<SecurityContextStore>();

let internalContextSecret = '';

export function getInternalContextSecret(): string {
  return internalContextSecret;
}

export function setInternalContextSecret(secret: string): void {
  internalContextSecret = secret;
}

/**
 * 权威初始化/加载内部上下文密钥（同步至实库并初始化内存签名，保证非空与一致性，Fail-Closed）
 */
export async function ensureInternalContextSecret(db: {
  query: (sql: string, params?: any[]) => Promise<any>;
}): Promise<string> {
  const existing = await db.query(
    `SELECT secret FROM admin_internal_context_keys WHERE key_id = 'primary' LIMIT 1`,
  );
  let secret: string = existing.rows?.[0]?.secret || '';
  if (!secret) {
    const generated = randomBytes(32).toString('hex');
    await db.query(
      `INSERT INTO admin_internal_context_keys (key_id, secret)
       VALUES ('primary', $1)
       ON CONFLICT (key_id) DO UPDATE SET secret = EXCLUDED.secret
       WHERE admin_internal_context_keys.secret IS NULL OR admin_internal_context_keys.secret = ''`,
      [generated],
    );
    // 写入后重新从实库查询（确保多实例并发冲突时以数据库实际持久化值为准）
    const refreshed = await db.query(
      `SELECT secret FROM admin_internal_context_keys WHERE key_id = 'primary' LIMIT 1`,
    );
    secret = refreshed.rows?.[0]?.secret || '';
  }

  if (!secret) {
    throw new Error('Fail-Closed: Internal context secret in admin_internal_context_keys is empty.');
  }

  setInternalContextSecret(secret);
  return secret;
}

/**
 * 内核私有安全上下文运行器（供拦截器、中间件或测试内部调用）
 */
export function runWithSecurityContext<R>(store: SecurityContextStore, fn: () => R): R {
  return securityStorage.run(store, fn);
}

/**
 * 内核私有安全上下文写入器（供 Guard 内部调用）
 */
export function enterSecurityContext(store: SecurityContextStore): void {
  securityStorage.enterWith(store);
}

/**
 * 内核私有安全上下文读取器
 */
export function getCurrentSecurityContext(): SecurityContextStore | undefined {
  return securityStorage.getStore();
}

export interface SignedContext {
  token: string;
  timestamp: string;
}

/**
 * 内核私有计算行级隔离会话签名（绑定当前秒级时间戳与会话 ID 防重放，严禁向插件导出）
 */
export function signContext(
  tenantId?: string | null,
  accountId?: string | null,
  sessionId?: string | null,
  customTs?: number,
): SignedContext {
  const ts = (customTs !== undefined ? customTs : Math.floor(Date.now() / 1000)).toString();
  const token = createHash('md5')
    .update(`${tenantId || ''}::${accountId || ''}::${sessionId || ''}::${ts}::${internalContextSecret}`)
    .digest('hex');
  return { token, timestamp: ts };
}
