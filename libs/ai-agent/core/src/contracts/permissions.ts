/**
 * Canonical AI Agent permission code constants SSOT (shared by backend and frontend)
 */
export const AI_PERMISSIONS = {
  /** Open and chat with the AI Assistant */
  ASSISTANT_USE: 'ai:assistant:use',
  /** Manage and share personal AI sessions */
  SESSION_MANAGE: 'ai:session:manage',
  /** View AI human handoff tickets */
  INTERVENTION_VIEW: 'ai:intervention:view',
  /** Handle, claim, and close AI human handoff tickets */
  INTERVENTION_MANAGE: 'ai:intervention:manage',
  /** View AI compliance audit logs and verify hash chains */
  AUDIT_VIEW: 'ai:audit:view',
  /** Export AI compliance audit logs */
  AUDIT_EXPORT: 'ai:audit:export',
  /** Manage AI audit epochs and retention policies */
  AUDIT_MANAGE: 'ai:audit:manage',
  /** View AI model provider configurations */
  PROVIDER_VIEW: 'ai:provider:view',
  /** Manage AI model providers and credentials */
  PROVIDER_MANAGE: 'ai:provider:manage',
  /** View and search AI knowledge bases */
  KNOWLEDGE_VIEW: 'ai:knowledge:view',
  /** Manage and maintain AI knowledge base documents and chunks */
  KNOWLEDGE_MANAGE: 'ai:knowledge:manage',
  /** Manage tenant AI skill guardrail policies and Skill Studio */
  SKILL_MANAGE: 'ai:skill:manage',
  /** View external MCP servers and the tool marketplace */
  MCP_VIEW: 'ai:mcp:view',
  /** Manage external MCP server connections, credentials, and plugin installs */
  MCP_MANAGE: 'ai:mcp:manage',
  /** View AiOps monitoring dashboard and trace waterfalls */
  OPS_VIEW: 'ai:ops:view',
  /** Manage tenant AI token quotas, rate limits, and monthly budget circuit breakers */
  QUOTA_MANAGE: 'ai:quota:manage',
} as const;

export type AiPermissionCode = (typeof AI_PERMISSIONS)[keyof typeof AI_PERMISSIONS];

/**
 * Permission metadata definitions (used for host plugin permission tree registration and 403 hints)
 */
export interface AiPermissionMetadata {
  readonly code: AiPermissionCode;
  readonly name: string;
  readonly category: 'assistant' | 'governance' | 'knowledge' | 'provider' | 'ops';
}

export const AI_PERMISSION_CATALOG: readonly AiPermissionMetadata[] = [
  { code: AI_PERMISSIONS.ASSISTANT_USE, name: '使用 AI 智能助手', category: 'assistant' },
  { code: AI_PERMISSIONS.SESSION_MANAGE, name: '管理个人 AI 会话', category: 'assistant' },
  { code: AI_PERMISSIONS.INTERVENTION_VIEW, name: '查看 AI 人工接管工单', category: 'governance' },
  { code: AI_PERMISSIONS.INTERVENTION_MANAGE, name: '处置 AI 人工接管工单', category: 'governance' },
  { code: AI_PERMISSIONS.AUDIT_VIEW, name: '查看 AI 全链路合规审计日志', category: 'governance' },
  { code: AI_PERMISSIONS.AUDIT_EXPORT, name: '导出 AI 合规审计日志', category: 'governance' },
  { code: AI_PERMISSIONS.AUDIT_MANAGE, name: '管理 AI 审计纪元与合规保留策略', category: 'governance' },
  { code: AI_PERMISSIONS.PROVIDER_VIEW, name: '查看 AI 模型供应商配置', category: 'provider' },
  { code: AI_PERMISSIONS.PROVIDER_MANAGE, name: '管理 AI 模型供应商与凭据', category: 'provider' },
  { code: AI_PERMISSIONS.KNOWLEDGE_VIEW, name: '查看与检索 AI 知识库', category: 'knowledge' },
  { code: AI_PERMISSIONS.KNOWLEDGE_MANAGE, name: '管理与维护 AI 知识库文档', category: 'knowledge' },
  { code: AI_PERMISSIONS.SKILL_MANAGE, name: '管理租户 AI 技能红线策略与工作室', category: 'governance' },
  { code: AI_PERMISSIONS.MCP_VIEW, name: '查看外部 MCP Server 与工具市场', category: 'governance' },
  { code: AI_PERMISSIONS.MCP_MANAGE, name: '管理外部 MCP Server 连接与工具安装', category: 'governance' },
  { code: AI_PERMISSIONS.OPS_VIEW, name: '查看 AiOps 运维监控与链路大盘', category: 'ops' },
  { code: AI_PERMISSIONS.QUOTA_MANAGE, name: '管理租户 AI 配额与月度预算熔断', category: 'ops' },
];

/**
 * Quick lookup map from permission code to display name
 */
export const AI_PERMISSION_NAME_MAP: Readonly<Record<AiPermissionCode, string>> =
  Object.fromEntries(AI_PERMISSION_CATALOG.map((item) => [item.code, item.name])) as Readonly<
    Record<AiPermissionCode, string>
  >;

/**
 * Frontend host identity and permission adapter contract
 */
export interface AiHostAuthAdapter {
  /** Currently signed-in user info */
  user?: {
    id: string;
    name?: string;
    tenantId?: string;
    roleCodes?: string[];
    isSuperAdmin?: boolean;
    isPlatformOperator?: boolean;
  } | null;
  /** Check whether the current user holds the given permission code(s) */
  hasPermission: (permission: AiPermissionCode | AiPermissionCode[]) => boolean;
}

/**
 * Frontend host HTTP client adapter contract (abstracts axios / fetch / apiClient differences)
 */
export interface AiAdminHttpClient {
  get<T = unknown>(path: string, query?: Record<string, unknown>): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
  patch<T = unknown>(path: string, body?: unknown): Promise<T>;
  delete<T = unknown>(path: string, query?: Record<string, unknown>): Promise<T>;
}

export interface FetchAiAdminHttpClientOptions {
  /** API base prefix (default: '/api') */
  baseUrl?: string;
  /** Dynamic header factory (e.g. inject Authorization / X-Tenant-Id) */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Custom fetch implementation (useful for SSR or unit tests) */
  fetchImpl?: typeof fetch;
  /** Fetch credentials policy (default: 'include') */
  credentials?: RequestCredentials;
}

function buildRequestUrl(baseUrl: string, path: string, query?: Record<string, unknown>): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  let url = `${cleanBase}${cleanPath}`;
  if (query && Object.keys(query).length > 0) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        params.set(k, String(v));
      }
    }
    const qs = params.toString();
    if (qs) {
      url += (url.includes('?') ? '&' : '?') + qs;
    }
  }
  return url;
}

/**
 * Default Fetch-based AiAdminHttpClient factory:
 * Automatically unwraps `{ code, data, message }` envelopes and throws Error on non-2xx or business error codes.
 */
export function createFetchAiAdminHttpClient(
  options: FetchAiAdminHttpClientOptions = {},
): AiAdminHttpClient {
  const baseUrl = options.baseUrl ?? '/api';
  const fetchFn = options.fetchImpl ?? fetch;
  const credentials = options.credentials ?? 'include';

  async function request<T>(
    method: string,
    path: string,
    opts?: { query?: Record<string, unknown>; body?: unknown },
  ): Promise<T> {
    const url = buildRequestUrl(baseUrl, path, opts?.query);
    const dynamicHeaders = options.getHeaders ? await options.getHeaders() : {};
    const headers: Record<string, string> = { ...dynamicHeaders };
    const init: RequestInit = {
      method,
      headers,
      credentials,
    };

    if (opts?.body !== undefined) {
      if (typeof FormData !== 'undefined' && opts.body instanceof FormData) {
        init.body = opts.body;
      } else {
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
        init.body = JSON.stringify(opts.body);
      }
    }

    const res = await fetchFn(url, init);
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const payload: any = isJson ? await res.json().catch(() => null) : await res.text().catch(() => '');

    if (!res.ok) {
      const msg =
        (payload &&
          typeof payload === 'object' &&
          (payload.error?.message ||
            payload.message ||
            (typeof payload.error === 'string' ? payload.error : ''))) ||
        (typeof payload === 'string' && payload.trim()) ||
        `HTTP ${res.status}`;
      const err = new Error(String(msg)) as Error & { status?: number; code?: unknown };
      err.status = res.status;
      const errCode =
        payload && typeof payload === 'object' ? (payload.error?.code ?? payload.code) : undefined;
      if (errCode !== undefined) {
        err.code = errCode;
      }
      throw err;
    }

    if (payload && typeof payload === 'object' && 'code' in payload && 'data' in payload) {
      if (payload.code !== 0 && payload.code !== 200) {
        const err = new Error(String(payload.message || `业务错误 (${payload.code})`)) as Error & {
          code?: unknown;
        };
        err.code = payload.code;
        throw err;
      }
      return payload.data as T;
    }

    return payload as T;
  }

  return {
    get: <T = unknown>(path: string, query?: Record<string, unknown>) =>
      request<T>('GET', path, { query }),
    post: <T = unknown>(path: string, body?: unknown) => request<T>('POST', path, { body }),
    put: <T = unknown>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
    patch: <T = unknown>(path: string, body?: unknown) => request<T>('PATCH', path, { body }),
    delete: <T = unknown>(path: string, query?: Record<string, unknown>) =>
      request<T>('DELETE', path, { query }),
  };
}
