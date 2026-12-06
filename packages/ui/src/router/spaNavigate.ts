import * as React from 'react';

export interface AdminNavigateOptions {
  replace?: boolean;
  /** 是否同时派发原生 popstate（默认 true；受控 AI 导航传入 false 以避免误触发历史回退撤权） */
  emitPopstate?: boolean;
}

export const ADMIN_NAVIGATE_EVENT = 'admin:navigate';

/**
 * 平台统一 SPA 无感路由跳转（保留外链新窗口行为，支持 replace，派发 admin:navigate 与按需派发 popstate）
 */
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

/**
 * 平台统一导航 Hook（跨插件复用，支持 replace 与外链）
 */
export function useAdminNavigate() {
  return React.useCallback((path: string, options?: AdminNavigateOptions) => {
    spaNavigate(path, options);
  }, []);
}

/**
 * 平台统一响应式查询参数 Hook（订阅 popstate，同步同页导航与浏览器前进/后退）
 */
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
