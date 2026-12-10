/**
 * AI Agent 法定权限码常量 SSOT（前后端共用）
 */
export const AI_PERMISSIONS = {
  /** 唤醒并使用 AI 智能助手对话 */
  ASSISTANT_USE: 'ai:assistant:use',
  /** 管理与分享个人 AI 会话 */
  SESSION_MANAGE: 'ai:session:manage',
  /** 查看 AI 人工接管工单 */
  INTERVENTION_VIEW: 'ai:intervention:view',
  /** 处置/认领/关闭 AI 人工接管工单 */
  INTERVENTION_MANAGE: 'ai:intervention:manage',
  /** 查看 AI 合规审计日志与哈希链验签 */
  AUDIT_VIEW: 'ai:audit:view',
  /** 导出 AI 合规审计日志 */
  AUDIT_EXPORT: 'ai:audit:export',
  /** 管理 AI 审计纪元与保留策略 */
  AUDIT_MANAGE: 'ai:audit:manage',
  /** 查看 AI 模型供应商配置 */
  PROVIDER_VIEW: 'ai:provider:view',
  /** 管理 AI 模型供应商与凭据 */
  PROVIDER_MANAGE: 'ai:provider:manage',
  /** 查看与检索 AI 知识库 */
  KNOWLEDGE_VIEW: 'ai:knowledge:view',
  /** 管理与维护 AI 知识库文档与分块 */
  KNOWLEDGE_MANAGE: 'ai:knowledge:manage',
  /** 管理租户 AI 技能红线策略与技能工作室 */
  SKILL_MANAGE: 'ai:skill:manage',
  /** 查看外部 MCP Server 与工具市场 */
  MCP_VIEW: 'ai:mcp:view',
  /** 管理外部 MCP Server 连接、凭据与插件安装 */
  MCP_MANAGE: 'ai:mcp:manage',
  /** 查看 AiOps 运维监控大盘与链路追踪瀑布流 */
  OPS_VIEW: 'ai:ops:view',
  /** 管理租户 AI Token 配额、速率限制与月度预算熔断 */
  QUOTA_MANAGE: 'ai:quota:manage',
} as const;

export type AiPermissionCode = (typeof AI_PERMISSIONS)[keyof typeof AI_PERMISSIONS];

/**
 * 权限元数据定义（供宿主插件注册权限树与 UI 403 提示使用）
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
 * 权限码到中文名称的快捷索引
 */
export const AI_PERMISSION_NAME_MAP: Readonly<Record<AiPermissionCode, string>> =
  Object.fromEntries(AI_PERMISSION_CATALOG.map((item) => [item.code, item.name])) as Readonly<
    Record<AiPermissionCode, string>
  >;

/**
 * 前端宿主身份与权限适配器契约
 */
export interface AiHostAuthAdapter {
  /** 当前登录用户信息 */
  user?: {
    id: string;
    name?: string;
    tenantId?: string;
    roleCodes?: string[];
    isSuperAdmin?: boolean;
    isPlatformOperator?: boolean;
  } | null;
  /** 判断当前用户是否具备指定权限码（支持单码或任一满足） */
  hasPermission: (permission: AiPermissionCode | AiPermissionCode[]) => boolean;
}

/**
 * 前端宿主 HTTP 客户端适配器契约（抹平不同宿主 axios / fetch / apiClient 差异）
 */
export interface AiAdminHttpClient {
  get<T = unknown>(path: string, query?: Record<string, unknown>): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  put<T = unknown>(path: string, body?: unknown): Promise<T>;
  patch<T = unknown>(path: string, body?: unknown): Promise<T>;
  delete<T = unknown>(path: string, query?: Record<string, unknown>): Promise<T>;
}

export interface FetchAiAdminHttpClientOptions {
  /** API 前缀，默认 '/api' */
  baseUrl?: string;
  /** 动态请求头工厂（如注入 Authorization / X-Tenant-Id） */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  /** 自定义 fetch 实现（便于 SSR 或单测替换） */
  fetchImpl?: typeof fetch;
  /** credentials 策略，默认 'include' */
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
 * 默认基于标准 Fetch 的 AiAdminHttpClient 工厂：
 * 自动解包 `{ code, data, message }` 统一响应信封，非 2xx 或业务错误码直接抛出标准 Error。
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
