/** Browser mount path injected by the host Vite plugin; logical routes are prefix-free. */
export function normalizeAdminBasePath(value: string): string {
  // Vite also permits absolute asset URLs; use only their pathname for routing.
  let path = value.trim();
  if (/^https?:\/\//i.test(path)) {
    try { path = new URL(path).pathname; } catch { return '/'; }
  }
  if (!path.startsWith('/') || path.startsWith('//') || /[?#\\]/.test(path)) return '/';
  return path.replace(/\/+$/, '') + '/';
}

export function getAdminBasePath(): string {
  const value = typeof document === 'undefined' ? '/' : document.querySelector<HTMLMetaElement>('meta[name="aibase-base-path"]')?.content || '/';
  return normalizeAdminBasePath(value);
}

export function getAdminLogicalPath(pathname = typeof window === 'undefined' ? '/' : window.location.pathname, base = getAdminBasePath()): string {
  const prefix = normalizeAdminBasePath(base);
  if (prefix === '/') return pathname;
  if (pathname === prefix.slice(0, -1)) return '/';
  return pathname.startsWith(prefix) ? '/' + pathname.slice(prefix.length) : pathname;
}

/** Accept only internal logical routes, never scheme-relative or traversal destinations. */
export function isSafeAdminRoute(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x1f]/.test(path)) return false;
  try {
    const pathname = path.split(/[?#]/, 1)[0];
    const decoded = decodeURIComponent(pathname);
    return !decoded.startsWith('//') && !decoded.includes('\\') && !decoded.split('/').some(p => p === '.' || p === '..');
  } catch { return false; }
}

export function toAdminBrowserPath(path: string, base = getAdminBasePath()): string {
  if (!isSafeAdminRoute(path)) throw new Error('Invalid admin logical route');
  return normalizeAdminBasePath(base).slice(0, -1) + path;
}
