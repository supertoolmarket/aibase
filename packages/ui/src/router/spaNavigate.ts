import * as React from 'react';
import { getAdminLogicalPath, toAdminBrowserPath } from './basePath.js';

export interface AdminNavigateOptions {
  replace?: boolean;
  emitPopstate?: boolean;
}

export const ADMIN_NAVIGATE_EVENT = 'admin:navigate';

export function spaNavigate(path: string, options?: AdminNavigateOptions): void {
  if (/^https?:\/\//i.test(path)) {
    window.open(path, '_blank');
    return;
  }
  const browserPath = toAdminBrowserPath(path);
  if (options?.replace) {
    window.history.replaceState({}, '', browserPath);
  } else {
    window.history.pushState({}, '', browserPath);
  }
  window.dispatchEvent(new CustomEvent(ADMIN_NAVIGATE_EVENT, { detail: { path } }));
  if (options?.emitPopstate !== false) {
    window.dispatchEvent(typeof PopStateEvent !== 'undefined' ? new PopStateEvent('popstate') : new Event('popstate'));
  }
}

export function useAdminNavigate() {
  return React.useCallback((path: string, options?: AdminNavigateOptions) => {
    spaNavigate(path, options);
  }, []);
}

export function useAdminSearchParams() {
  const [params, setParams] = React.useState<URLSearchParams>(
    () => new URLSearchParams(window.location.search),
  );

  React.useEffect(() => {
    const sync = () => setParams(new URLSearchParams(window.location.search));
    window.addEventListener('popstate', sync);
    window.addEventListener(ADMIN_NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(ADMIN_NAVIGATE_EVENT, sync);
    };
  }, []);

  const setSearchParams = React.useCallback(
    (next: URLSearchParams | string, options?: AdminNavigateOptions) => {
      const qs = typeof next === 'string' ? next.replace(/^\?/, '') : next.toString();
      const url = `${getAdminLogicalPath()}${qs ? `?${qs}` : ''}${window.location.hash}`;
      spaNavigate(url, options);
    },
    [],
  );

  return [params, setSearchParams] as const;
}
