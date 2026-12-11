import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomBytes } from 'crypto';

export interface SecurityContextStore {
  readonly accountId: string;
  readonly tenantId?: string | null;
  readonly membershipId?: string | null;
  readonly platformMaintenance?: boolean;
  readonly sessionId?: string | null;
  readonly isPlatformOperator?: boolean;
  readonly tokenType?: 'account' | 'access' | null;
  readonly credentialVersion?: string | null;
  readonly isBreakGlass?: boolean;
  readonly breakGlassId?: string;
  readonly breakGlassReason?: string;
}

const securityStorage = new AsyncLocalStorage<SecurityContextStore>();

let internalContextSecret = '';

export function getInternalContextSecret(): string {
  return internalContextSecret;
}

export function setInternalContextSecret(secret: string): void {
  internalContextSecret = secret;
}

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

export function runWithSecurityContext<R>(store: SecurityContextStore, fn: () => R): R {
  return securityStorage.run(store, fn);
}

export function enterSecurityContext(store: SecurityContextStore): void {
  securityStorage.enterWith(store);
}

export function getCurrentSecurityContext(): SecurityContextStore | undefined {
  return securityStorage.getStore();
}

export interface SignedContext {
  token: string;
  timestamp: string;
}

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
