import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AiAdminHttpClient,
  AiHostAuthAdapter,
  AiPermissionCode,
} from '@supertoolmarket/ai-agent-core';
import { AiAdminProvider, createAiAdminApi } from '@supertoolmarket/ai-agent-ui';
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  getAccessToken,
  spaNavigate,
  useAuthStore,
} from '@supertoolmarket/admin-ui';

function buildQuerySuffix(query?: Record<string, unknown>): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function getAdmin2AuthHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function createAdmin2HttpClient(options?: { suppressSudoPrompt?: boolean }): AiAdminHttpClient {
  const reqConfig = options?.suppressSudoPrompt ? { suppressSudoPrompt: true } : undefined;
  return {
    get: <T = unknown>(path: string, query?: Record<string, unknown>) =>
      apiGet<T>(path, query, reqConfig),
    post: async <T = unknown>(path: string, body?: unknown): Promise<T> => {
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        const headers = getAdmin2AuthHeaders();
        const url = path.startsWith('/api/')
          ? path
          : `/api${path.startsWith('/') ? path : `/${path}`}`;
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body,
          credentials: 'include',
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          const msg =
            json?.error?.message ||
            json?.message ||
            (typeof json?.error === 'string' ? json.error : '') ||
            `上传请求失败 (HTTP ${res.status})`;
          throw new Error(String(msg));
        }
        return (json?.data ?? json) as T;
      }
      return apiPost<T>(path, body, reqConfig);
    },
    put: <T = unknown>(path: string, body?: unknown) => apiPut<T>(path, body, reqConfig),
    patch: <T = unknown>(path: string, body?: unknown) => apiPatch<T>(path, body, reqConfig),
    delete: <T = unknown>(path: string, query?: Record<string, unknown>) =>
      apiDelete<T>(`${path}${buildQuerySuffix(query)}`, undefined, reqConfig),
  };
}

export const admin2HttpClient = createAdmin2HttpClient();
export const admin2AiAdminApi = createAiAdminApi(admin2HttpClient, {
  apiBaseUrl: '/api',
  getHeaders: getAdmin2AuthHeaders,
});
export const admin2SilentAiAdminApi = createAiAdminApi(
  createAdmin2HttpClient({ suppressSudoPrompt: true }),
  {
    apiBaseUrl: '/api',
    getHeaders: getAdmin2AuthHeaders,
  },
);

export function Admin2AiAdminLayout({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const permissions = useAuthStore((s) => s.permissions);
  const roles = useAuthStore((s) => s.roles);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);

  const auth = useMemo<AiHostAuthAdapter>(() => {
    const isSuperAdmin =
      Boolean(isPlatformOperator) ||
      (Array.isArray(roles) && roles.some((r: any) => Boolean(r?.isSuperAdmin))) ||
      permissions.includes('*');
    const roleCodes = Array.isArray(roles)
      ? roles.map((r: any) => (typeof r === 'string' ? r : r?.code || r?.name || '')).filter(Boolean)
      : [];

    return {
      user: account
        ? {
            id: account.id,
            name: account.displayName || account.id,
            tenantId: currentTenant?.id,
            roleCodes,
            isSuperAdmin,
            isPlatformOperator: Boolean(isPlatformOperator),
          }
        : null,
      hasPermission: (required: AiPermissionCode | AiPermissionCode[]) => {
        if (isSuperAdmin || isPlatformOperator || permissions.includes('*')) return true;
        const list = Array.isArray(required) ? required : [required];
        return list.some((code) => permissions.includes(code));
      },
    };
  }, [account, currentTenant, permissions, roles, isPlatformOperator]);

  return (
    <AiAdminProvider
      auth={auth}
      httpClient={admin2HttpClient}
      apiBaseUrl="/api"
      getHeaders={getAdmin2AuthHeaders}
      onNavigate={(path) => spaNavigate(path)}
      locale={i18n.language}
    >
      {children}
    </AiAdminProvider>
  );
}
