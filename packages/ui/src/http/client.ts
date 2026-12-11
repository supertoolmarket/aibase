import { getAdminLogicalPath, toAdminBrowserPath } from '../router/basePath.js';
import axios, { AxiosHeaders } from 'axios';
import type { AxiosError, AxiosInstance, AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';
import { createTokenRefresher, shouldAttemptRefresh, shouldPreRefresh } from './token-refresh.js';

declare module 'axios' {
  export interface AxiosRequestConfig {
    suppressSudoPrompt?: boolean;
  }
}

const TOKEN_KEY = 'admin2_accessToken';
const SCOPE_EPOCH_KEY = 'admin2_scope_epoch';
const SCOPE_CHANNEL_NAME = 'admin2_auth_scope_v1';

let sessionScopeGeneration = 0;
let sessionTransitionLocked = false;
let sessionMutationQueue: Promise<unknown> = Promise.resolve();
let customRefreshExecutor: (() => Promise<string | null>) | null = null;
const scopeInvalidationListeners = new Set<(reason: 'switch-tenant' | 'logout' | 'external-tab') => void>();

let scopeBroadcastChannel: BroadcastChannel | null = null;
let crossTabBridgeInstalled = false;

function notifyScopeInvalidation(reason: 'switch-tenant' | 'logout' | 'external-tab'): void {
  for (const listener of scopeInvalidationListeners) {
    try {
      listener(reason);
    } catch {
      // ignore listener errors
    }
  }
}

function broadcastScopeEpoch(reason: 'switch-tenant' | 'logout'): void {
  const payload = { reason, ts: Date.now(), nonce: Math.random().toString(36).slice(2) };
  try {
    scopeBroadcastChannel?.postMessage(payload);
  } catch {
    // BroadcastChannel unavailable
  }
  try {
    localStorage.setItem(SCOPE_EPOCH_KEY, JSON.stringify(payload));
  } catch {
    // storage unavailable
  }
}

function ensureCrossTabBridge(): void {
  if (crossTabBridgeInstalled || typeof window === 'undefined') return;
  crossTabBridgeInstalled = true;
  scopeBroadcastChannel = new BroadcastChannel(SCOPE_CHANNEL_NAME);
  (scopeBroadcastChannel as unknown as { unref?: () => void }).unref?.();
  scopeBroadcastChannel.onmessage = () => {
    sessionScopeGeneration += 1;
    notifyScopeInvalidation('external-tab');
  };
  window.addEventListener('storage', (ev) => {
    if (ev.key === SCOPE_EPOCH_KEY && ev.newValue) {
      sessionScopeGeneration += 1;
      notifyScopeInvalidation('external-tab');
    }
  });
}

ensureCrossTabBridge();

export function getSessionScopeGeneration(): number {
  return sessionScopeGeneration;
}

export function bumpSessionScopeGeneration(reason: 'switch-tenant' | 'logout' = 'switch-tenant'): number {
  sessionScopeGeneration += 1;
  notifyScopeInvalidation(reason);
  return sessionScopeGeneration;
}

export function subscribeSessionScopeInvalidation(
  listener: (reason: 'switch-tenant' | 'logout' | 'external-tab') => void,
): () => void {
  ensureCrossTabBridge();
  scopeInvalidationListeners.add(listener);
  return () => {
    scopeInvalidationListeners.delete(listener);
  };
}

export function setCustomRefreshExecutor(fn: (() => Promise<string | null>) | null): void {
  customRefreshExecutor = fn;
}

export async function runSessionTransition<T>(
  kind: 'switch-tenant' | 'logout',
  fn: () => Promise<T>,
): Promise<T> {
  sessionScopeGeneration += 1;
  sessionTransitionLocked = true;
  notifyScopeInvalidation(kind);
  broadcastScopeEpoch(kind);

  const prev = sessionMutationQueue;
  let releaseQueue!: () => void;
  sessionMutationQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  try {
    await prev;
    return await fn();
  } finally {
    sessionTransitionLocked = false;
    releaseQueue();
  }
}

export function setAccessToken(token: string): void {
  globalThis.localStorage?.setItem(TOKEN_KEY, token);
}

export function clearAccessToken(): void {
  globalThis.localStorage?.removeItem(TOKEN_KEY);
}

export function getAccessToken(): string | null {
  return globalThis.localStorage?.getItem(TOKEN_KEY) ?? null;
}

export interface ApiError extends Error {
  code?: string;
  errorCode?: string;
  subCode?: string;
  status?: number;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  extra?: Record<string, unknown>;
}

export const refreshClient = axios.create({
  baseURL: '/api',
  timeout: 15000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

async function doRefreshAccessToken(): Promise<string | null> {
  if (sessionTransitionLocked) {
    return null;
  }
  const genBefore = sessionScopeGeneration;

  const prev = sessionMutationQueue;
  let releaseQueue!: () => void;
  sessionMutationQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  try {
    await prev;
    if (sessionTransitionLocked || genBefore !== sessionScopeGeneration) {
      return null;
    }

    let token: string | null = null;
    if (customRefreshExecutor) {
      token = await customRefreshExecutor();
    } else {
      const r = await refreshClient.post('/auth/refresh');
      const payload = r.data?.data ?? r.data;
      token = typeof payload?.accessToken === 'string' ? payload.accessToken : null;
    }

    if (!token || sessionTransitionLocked || genBefore !== sessionScopeGeneration) {
      return null;
    }

    setAccessToken(token);
    return token;
  } catch {
    return null;
  } finally {
    releaseQueue();
  }
}

export const refreshAccessToken = createTokenRefresher(doRefreshAccessToken);

export async function unwrapAdminEnvelopeResponse(
  res: Response,
  options?: { suppressSudoPrompt?: boolean },
): Promise<Response> {
  if (res.status === 204) {
    return res;
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return res;
  }
  const cloned = res.clone();
  try {
    const json = await cloned.json();
    if (res.status === 403 && json && typeof json === 'object') {
      const bizCode = json?.error?.code || json?.code;
      if (bizCode === 'SUDO_REQUIRED' && !options?.suppressSudoPrompt) {
        const msg = json?.error?.message || json?.message || '跨租户安全隔离：请先在「安全中心」申请 Sudo 临时提权并获批';
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: msg } }));
        }
      }
    }
    if (res.ok && json && typeof json === 'object' && 'code' in json) {
      if (json.code === 0 || json.code === 200 || json.code === 201) {
        const unpacked = 'data' in json ? json.data : json;
        return new Response(JSON.stringify(unpacked), {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        });
      }
      return new Response(
        JSON.stringify({ errorCode: json.code, message: json.message || '业务执行错误' }),
        { status: 400, headers: res.headers },
      );
    }
  } catch {
    // 非合法 JSON 原样透传
  }
  return res;
}

function combineAbortSignals(primary: AbortSignal, secondary?: AbortSignal | null): AbortSignal {
  if (!secondary) return primary;
  return AbortSignal.any([primary, secondary]);
}

export interface HostWcRequestAdapterOptions {
  signal: AbortSignal;
  getToken?: () => string | null;
  onTokenUpdated?: (token: string) => void;
}

export function createHostWcRequestAdapter(options: HostWcRequestAdapterOptions) {
  const { signal, getToken, onTokenUpdated } = options;
  const readToken = () => getToken?.() || getAccessToken() || '';

  return {
    skipBuiltinRefresh: true,
    headers: (): Record<string, string> => {
      const token = readToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    },
    requestInterceptor: (ctx: { url: string; init: RequestInit }) => {
      ctx.init = ctx.init || {};
      ctx.init.signal = combineAbortSignals(signal, ctx.init.signal);
      const token = readToken();
      if (token) {
        const headers = new Headers(ctx.init.headers);
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        ctx.init.headers = headers;
      }
    },
    responseInterceptor: async (res: Response, ctx: { url: string; init: RequestInit }) => {
      if (res.status === 401) {
        const effectiveSignal = combineAbortSignals(signal, ctx.init?.signal);
        if (effectiveSignal.aborted) {
          throw new DOMException('Request aborted prior to refresh', 'AbortError');
        }
        const genBefore = getSessionScopeGeneration();
        const reason = res.headers.get('x-reason') || undefined;
        const canRefresh = shouldAttemptRefresh({
          url: ctx.url,
          reason,
          hasAccessToken: Boolean(readToken()),
          alreadyRetried: false,
        });
        if (!canRefresh) {
          return unwrapAdminEnvelopeResponse(res);
        }

        const newToken = await refreshAccessToken();
        if (effectiveSignal.aborted || genBefore !== getSessionScopeGeneration() || !newToken) {
          throw new DOMException('Request aborted due to scope change', 'AbortError');
        }

        onTokenUpdated?.(newToken);
        const retryHeaders = new Headers(ctx.init?.headers);
        retryHeaders.set('Authorization', `Bearer ${newToken}`);
        const retryInit: RequestInit = {
          ...ctx.init,
          headers: retryHeaders,
          signal: effectiveSignal,
        };
        const fullUrl =
          ctx.url.startsWith('http') || ctx.url.startsWith('/api')
            ? ctx.url
            : `/api${ctx.url.startsWith('/') ? '' : '/'}${ctx.url}`;
        const retryRes = await fetch(fullUrl, retryInit);
        return unwrapAdminEnvelopeResponse(retryRes);
      }
      if (res.status === 403) {
        try {
          const cloned403 = res.clone();
          const j403 = await cloned403.json();
          const code403 = j403?.error?.code || j403?.code;
          if (code403 === 'SUDO_REQUIRED') {
            const msg = j403?.error?.message || j403?.message || '跨租户安全隔离：请先在「安全中心」申请 Sudo 临时提权并获批';
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: msg } }));
            }
            throw new DOMException(msg, 'AbortError');
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            throw err;
          }
        }
      }
      return unwrapAdminEnvelopeResponse(res);
    },
  };
}

async function getTokenForRequest(url?: string): Promise<string | null> {
  const token = getAccessToken();
  if (shouldPreRefresh({ url, token })) {
    return (await refreshAccessToken()) ?? token;
  }
  return token;
}

interface ErrorBody {
  code?: string;
  message?: string;
  subCode?: string;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  extra?: Record<string, unknown>;
}

export function toApiError(error: AxiosError): ApiError {
  const data = error.response?.data as { error?: ErrorBody; message?: string; code?: string } | undefined;
  const body = data?.error;
  const msg = body?.message || data?.message || error.message || '请求失败，请稍后重试';
  const bizCode = body?.code || data?.code;
  const suppressSudoPrompt = Boolean((error.config as AxiosRequestConfig | undefined)?.suppressSudoPrompt);
  if (bizCode === 'SUDO_REQUIRED' && !suppressSudoPrompt) {
    window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: msg } }));
  }
  const err = new Error(msg);
  if (error.name && error.name !== 'AxiosError') {
    err.name = error.name;
  }
  return Object.assign(err, {
    code: bizCode,
    errorCode: bizCode,
    subCode: body?.subCode,
    status: error.response?.status,
    i18nKey: body?.i18nKey,
    i18nParams: body?.i18nParams,
    extra: body?.extra,
  });
}

type RetryableConfig = InternalAxiosRequestConfig & { _retry?: boolean };

async function resolveUnauthorized(error: AxiosError, instance: AxiosInstance): Promise<unknown> {
  const config = error.config as RetryableConfig | undefined;
  const url = config?.url || '';

  const isAuthEndpoint =
    url.includes('/auth/login') ||
    url.includes('/auth/register') ||
    url.includes('/auth/logout') ||
    url.includes('/auth/change-password');
  if (isAuthEndpoint) {
    return Promise.reject(toApiError(error));
  }

  const reason = error.response?.headers?.['x-reason'] as string | undefined;

  if (
    config &&
    shouldAttemptRefresh({
      url: config.url,
      reason,
      hasAccessToken: !!getAccessToken(),
      alreadyRetried: config._retry,
    })
  ) {
    const token = await refreshAccessToken();
    if (token) {
      config._retry = true;
      const headers = AxiosHeaders.from(config.headers);
      headers.set('Authorization', `Bearer ${token}`);
      config.headers = headers;
      return instance.request(config);
    }
  }

  clearAccessToken();
  const currentPath = getAdminLogicalPath();
  const isRootOrAuth =
    currentPath === '/' ||
    /^\/(?:login|register)(?:\/|$)/i.test(currentPath);
  if (!isRootOrAuth) {
    const redirectParam = encodeURIComponent(currentPath + (window.location.search || '') + (window.location.hash || ''));
    window.location.replace(toAdminBrowserPath(`/login?redirect=${redirectParam}${reason === 'session-revoked' ? '&reason=session-revoked' : ''}`));
  }
  return Promise.reject(toApiError(error));
}

export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 15000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use(async (config) => {
  const token = await getTokenForRequest(config.url);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    if (response.data && typeof response.data === 'object' && 'data' in response.data) {
      return response.data.data;
    }
    return response.data;
  },
  (error: AxiosError) => {
    if (error.response?.status === 401) {
      return resolveUnauthorized(error, apiClient);
    }
    return Promise.reject(toApiError(error));
  },
);

export function apiGet<T>(url: string, params?: Record<string, unknown>, config?: AxiosRequestConfig): Promise<T> {
  return apiClient.get(url, { params, ...config }) as unknown as Promise<T>;
}

export function apiPost<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  return apiClient.post(url, body, config) as unknown as Promise<T>;
}

export function apiPatch<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  return apiClient.patch(url, body, config) as unknown as Promise<T>;
}

export function apiPut<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  return apiClient.put(url, body, config) as unknown as Promise<T>;
}

export function apiDelete<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  return apiClient.delete(url, { data: body, ...config }) as unknown as Promise<T>;
}
