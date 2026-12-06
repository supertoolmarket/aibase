import * as React from 'react';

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
  if (options?.replace) {
    window.history.replaceState({}, '', path);
  } else {
    window.history.pushState({}, '', path);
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
      const url = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
      spaNavigate(url, options);
    },
    [],
  );

  return [params, setSearchParams] as const;
}
