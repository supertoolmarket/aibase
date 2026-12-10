import React, { createContext, useCallback, useContext, useMemo } from 'react';
import {
  AI_PERMISSION_NAME_MAP,
  createFetchAiAdminHttpClient,
  type AiAdminHttpClient,
  type AiHostAuthAdapter,
  type AiPermissionCode,
} from '@supertoolmarket/ai-agent-core';
import { ShieldAlert } from 'lucide-react';

export interface AiAdminContextValue {
  auth: AiHostAuthAdapter;
  httpClient: AiAdminHttpClient;
  apiBaseUrl: string;
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  hasPermission: (permission: AiPermissionCode | AiPermissionCode[]) => boolean;
  onNavigate: (path: string) => void;
  locale: string;
}

const AiAdminContext = createContext<AiAdminContextValue | null>(null);

export interface AiAdminProviderProps {
  auth: AiHostAuthAdapter;
  httpClient?: AiAdminHttpClient;
  apiBaseUrl?: string;
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  onNavigate?: (path: string) => void;
  locale?: string;
  children: React.ReactNode;
}

export function AiAdminProvider({
  auth,
  httpClient,
  apiBaseUrl = '/api',
  getHeaders,
  onNavigate,
  locale = 'zh-CN',
  children,
}: AiAdminProviderProps) {
  const resolvedClient = useMemo(
    () => httpClient ?? createFetchAiAdminHttpClient({ baseUrl: apiBaseUrl, getHeaders }),
    [httpClient, apiBaseUrl, getHeaders],
  );

  const hasPermission = useCallback(
    (permission: AiPermissionCode | AiPermissionCode[]): boolean => {
      if (auth.user?.isSuperAdmin || auth.user?.isPlatformOperator) {
        return true;
      }
      return Boolean(auth.hasPermission(permission));
    },
    [auth],
  );

  const resolvedNavigate = useCallback(
    (path: string) => {
      if (onNavigate) {
        onNavigate(path);
      } else if (typeof window !== 'undefined') {
        window.location.assign(path);
      }
    },
    [onNavigate],
  );

  const value = useMemo<AiAdminContextValue>(
    () => ({
      auth,
      httpClient: resolvedClient,
      apiBaseUrl,
      getHeaders,
      hasPermission,
      onNavigate: resolvedNavigate,
      locale,
    }),
    [auth, resolvedClient, apiBaseUrl, getHeaders, hasPermission, resolvedNavigate, locale],
  );

  return <AiAdminContext.Provider value={value}>{children}</AiAdminContext.Provider>;
}

export function useAiAdmin(): AiAdminContextValue {
  const ctx = useContext(AiAdminContext);
  if (!ctx) {
    throw new Error('useAiAdmin() must be used inside <AiAdminProvider>');
  }
  return ctx;
}

export function useOptionalAiAdmin(): AiAdminContextValue | null {
  return useContext(AiAdminContext);
}

export type AdminLocaleKey = 'zh' | 'en' | 'ja';

export function fmtCopy(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
}

export function useAdminLocale(): AdminLocaleKey {
  const ctx = useOptionalAiAdmin();
  const raw = (ctx?.locale || 'zh').slice(0, 2).toLowerCase();
  if (raw === 'en') return 'en';
  if (raw === 'ja') return 'ja';
  return 'zh';
}

const FORBIDDEN_COPY: Record<AdminLocaleKey, { title: string; desc: string; required: string }> = {
  zh: {
    title: '暂无访问权限',
    desc: '您当前账号未获得该管理模块的访问授权，请联系租户管理员分配对应权限。',
    required: '所需权限（满足任一即可）：',
  },
  en: {
    title: 'Access Denied',
    desc: 'Your account does not have permission to access this module. Contact your tenant administrator.',
    required: 'Required permission (any of):',
  },
  ja: {
    title: 'アクセス権限がありません',
    desc: '現在のアカウントにはこの管理モジュールへのアクセス権限がありません。テナント管理者にお問い合わせください。',
    required: '必要な権限（いずれか1つ）：',
  },
};

export interface AiPermissionGateProps {
  permission: AiPermissionCode | AiPermissionCode[];
  fallback?: React.ReactNode;
  children: React.ReactNode;
}

export function AiPermissionGate({
  permission,
  fallback = null,
  children,
}: AiPermissionGateProps) {
  const { hasPermission } = useAiAdmin();
  if (!hasPermission(permission)) {
    return <>{fallback}</>;
  }
  return <>{children}</>;
}

export interface AiForbiddenStateProps {
  requiredPermission?: AiPermissionCode | AiPermissionCode[];
  title?: string;
  description?: string;
}

export function AiForbiddenState({
  requiredPermission,
  title,
  description,
}: AiForbiddenStateProps) {
  const lang = useAdminLocale();
  const fCopy = FORBIDDEN_COPY[lang];
  const resolvedTitle = title ?? fCopy.title;
  const resolvedDescription = description ?? fCopy.desc;
  const codes = requiredPermission
    ? Array.isArray(requiredPermission)
      ? requiredPermission
      : [requiredPermission]
    : [];

  return (
    <div
      className="stm-agent-root p-6 flex items-center justify-center min-h-[320px]"
      data-testid="ai-forbidden-state"
    >
      <div className="max-w-md w-full rounded-xl border border-border bg-card text-card-foreground p-6 text-center space-y-3 shadow-xs">
        <div className="mx-auto w-11 h-11 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
          <ShieldAlert className="w-5 h-5" />
        </div>
        <h2 className="text-base font-semibold">{resolvedTitle}</h2>
        <p className="text-xs text-muted-foreground leading-relaxed">{resolvedDescription}</p>
        {codes.length > 0 && (
          <div className="pt-2 border-t border-border/60 space-y-1.5 text-left">
            <div className="text-[11px] font-medium text-muted-foreground">{fCopy.required}</div>
            <div className="flex flex-wrap gap-1.5">
              {codes.map((code) => (
                <span
                  key={code}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px]"
                >
                  <span className="font-mono text-foreground">{code}</span>
                  {AI_PERMISSION_NAME_MAP[code] && (
                    <span className="text-muted-foreground">({AI_PERMISSION_NAME_MAP[code]})</span>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
