import axios, { AxiosHeaders } from 'axios';
import type { AxiosError, AxiosInstance, AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';
import { createTokenRefresher, shouldAttemptRefresh, shouldPreRefresh } from './token-refresh.js';

declare module 'axios' {
  export interface AxiosRequestConfig {
    /**
     * 可选/后台静默请求（如收起的侧边面板预取、头部状态检查等）设为 true 时，
     * 收到 403 SUDO_REQUIRED 不触发全局整页 `admin:sudo-required` 劫持。
     */
    suppressSudoPrompt?: boolean;
  }
}

const TOKEN_KEY = 'admin2_accessToken';
const SCOPE_EPOCH_KEY = 'admin2_scope_epoch';
const SCOPE_CHANNEL_NAME = 'admin2_auth_scope_v1';

// ── 宿主会话作用域代数与串行化协调器（保护 HttpOnly Refresh Cookie 并发安全）──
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

/** 仅供单测注入或重置自定义刷新实现 */
export function setCustomRefreshExecutor(fn: (() => Promise<string | null>) | null): void {
  customRefreshExecutor = fn;
}

/**
 * 同一宿主内将 refresh / switch-tenant / logout 串行结算：
 * 1. 入口同步递增作用域代数、上锁阻止新发刷新并通知跨标签页；
 * 2. 等待已有在途刷新完成后再执行 switch-tenant / logout，确保最终浏览器的 HttpOnly Refresh Cookie 恒定为最新会话。
 */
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

    // 关键作用域代数守卫：提交令牌前再次核对，严禁租户切换/登出期间在途旧刷新回写令牌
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

/**
 * 统一响应解包（保留原始 HTTP 状态码、响应头、204 与非 JSON 流）
 */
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

/**
 * 宿主统一 Web Component 网络请求适配器（单一 401 重放层 + 每 WC 独立取消信号 + 作用域代数防回写）
 */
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
            // 以 AbortError 中止 WC 请求，由宿主 AppShell 集中渲染统一 Sudo 拦截页，避免 WC 弹出原生 alert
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

  // 认证类入口端点（登录、MFA、注册、改密）本身的 401 严禁执行刷新令牌或整页跳转，直接向表单暴露业务错误
  const isAuthEndpoint =
    url.includes('/auth/login') ||
    url.includes('/auth/register') ||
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
  // 仅当在明确的业务内页且不在根路径/登录页时才跳转，避免在根路径渲染 LoginPage 时被强跳 /login
  const currentPath = window.location.pathname;
  const isRootOrAuth =
    currentPath === '/' ||
    currentPath.startsWith('/login') ||
    currentPath.startsWith('/register');
  if (!isRootOrAuth) {
    const redirectParam = encodeURIComponent(currentPath + (window.location.search || ''));
    window.location.replace(`/login?redirect=${redirectParam}${reason === 'session-revoked' ? '&reason=session-revoked' : ''}`);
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
    // 兼容标准 ApiResponse: { code: 200, data, message }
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
