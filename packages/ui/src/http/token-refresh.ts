const NO_RETRY_PREFIXES = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/setup',
  '/health',
  '/platform-settings',
];

function normalizePath(url?: string): string {
  if (!url) return '';
  const noQuery = url.split('?')[0].split('#')[0];
  if (/^https?:\/\//i.test(noQuery)) {
    try {
      return new URL(noQuery).pathname;
    } catch {
      return noQuery;
    }
  }
  return noQuery.startsWith('/') ? noQuery : `/${noQuery}`;
}

function isNoRetryPath(path: string): boolean {
  const p = path.startsWith('/api/') ? path.slice(4) : path;
  return NO_RETRY_PREFIXES.some((prefix) => p.startsWith(prefix));
}

export function shouldAttemptRefresh(opts: {
  url?: string;
  reason?: string;
  hasAccessToken: boolean;
  alreadyRetried?: boolean;
}): boolean {
  if (opts.alreadyRetried) return false;
  if (!opts.hasAccessToken) return false;
  if (opts.reason === 'session-revoked') return false;
  return !isNoRetryPath(normalizePath(opts.url));
}

export function createTokenRefresher(
  doRefresh: () => Promise<string | null>,
): () => Promise<string | null> {
  let inflight: Promise<string | null> | null = null;
  return function refresh(): Promise<string | null> {
    if (inflight) return inflight;
    inflight = doRefresh()
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
}

export const REFRESH_BEFORE_EXPIRY_SEC = 60;

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const jsonStr = atob(padded);
    return JSON.parse(jsonStr) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function isTokenExpiringSoon(
  token: string | null | undefined,
  thresholdSec: number = REFRESH_BEFORE_EXPIRY_SEC,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!token) return false;
  const payload = decodeJwtPayload(token);
  const exp = payload?.['exp'];
  if (typeof exp !== 'number') return false;
  return exp - nowSec <= thresholdSec;
}

export function shouldPreRefresh(opts: {
  url?: string;
  token: string | null | undefined;
  thresholdSec?: number;
}): boolean {
  if (!opts.token) return false;
  if (isNoRetryPath(normalizePath(opts.url))) return false;
  return isTokenExpiringSoon(opts.token, opts.thresholdSec);
}
